import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { fail, type Context } from '../core.ts'
import { transaction,type Database } from '../db.ts'
import { scope } from '../projects.ts'
import { aggregateAgentRuns,medianNumber } from '../run-metrics.ts'
import { lessons } from './learning.ts'
import {resolutionHold} from './incident-repair.ts'
import { attention } from './attention.ts'
import {loadRunnerStatus} from './runners.ts'
import {queueHealth} from './capacity.ts'
import {refreshTargets} from './delivery-authority.ts'
import { deliveryStatus,linkedIssues,recordedReview } from './autonomy.ts'
import {contributed} from '../../src/work/coverage.ts'
import {orderConsumption} from './order-limits.ts'
import { candidatesFor,manager,objects,readySince,slotWait,type Row } from './queue.ts'

// Record the first observed queue transition in the original transaction.
// This management projection only measures eligibility, never acts as a user.
export function recordReady(ctx:Context,command:string,subject?:unknown){
  if(['automation.renew','automation.signal','agent.heartbeat'].includes(command)||
    command==='automation.progress'&&ctx.data.runs.find(r=>r.id===subject)?.state==='运行中')return
  const orders=ctx.data.requirements.filter(r=>r.autonomy)
  if(!orders.length)return
  const viewer=ctx.data.members.find(actor=>manager({...ctx,actor}))
  if(!viewer)return
  const projection={...ctx,actor:viewer,dispatch:()=>{throw Error('只读队列')}}
  const work=[...objects(ctx)].filter(w=>w.req?.autonomy)
  const next=new Map<string,Record<string,string>>()
  for(const c of candidatesFor(projection,work,'develop')){
    const since=readySince(c,c.action)
    // Preserve an earlier offer while another job occupies the last slot.
    // Work first seen with no capacity has never been offered yet.
    if(c.reason&&!(since&&slotWait(c.reason))||c.autoAfter||c.rules.mode!=='auto'||!c.eligibleCount)continue
    const key=[c.kind,c.item.id,c.action].join('/')
    const times=next.get(c.req!.id)??{}
    times[key]=since??ctx.now
    next.set(c.req!.id,times)
  }
  for(const r of orders)r.autonomy.ready=next.get(r.id)??{}
}

const filters=z.strictObject({from:z.iso.datetime({offset:true}),until:z.iso.datetime({offset:true}),compare:z.literal('previous').optional()})
const ratio=(part:number,total:number)=>({part,total,value:total?part/total:null})
function times(values:number[]){
  const sorted=values.filter(n=>Number.isFinite(n)&&n>=0).sort((a,b)=>a-b)
  return {n:sorted.length,medianMs:medianNumber(sorted),p95Ms:sorted[Math.ceil(sorted.length*0.95)-1]??null}
}
// Each counted user action has a readable label. Receipts, acknowledgements,
// decisions and sign-off do not become interventions by appearing in the log.
const materials:Record<string,string>={
  'requirement.edit':'更改需求材料，影响自动执行','requirement.prototype':'更改原型材料，影响自动执行','bug.edit':'更改缺陷复现材料，影响自动执行',
}
const manual:Record<string,string>={
  ...materials,
  'automation.takeover':'接管执行','automation.requeue':'交回队列','automation.pause':'暂停执行','automation.invite':'优先邀请执行端',
  'requirement.move':'调整需求阶段','requirement.schedule':'调整排期','requirement.claim':'领取需求','requirement.unschedule':'撤回需求池',
  'requirement.assist':'请求协助','requirement.resume':'处理协助请求','requirement.finish':'完成需求开发','requirement.deliver':'提交需求交付',
  'task.claim':'领取任务','task.create':'拆分任务','task.edit':'编辑子任务','task.plan':'调整任务计划','task.handoff':'交回开发任务','task.deliver':'提交联调',
  'task.resume':'处理协助','task.assist':'请求协助','task.negotiate':'协商重叠范围','task.resources':'更新工作范围','task.verify':'提交验证结论',
  'task.feedback':'预览退回','task.dependencies':'调整依赖','task.invalidate':'要求复验','task.reviewImpact':'核对复验范围',
  'task.changeBasis':'更新交付依据','task.integrate':'完成联调','task.reassign':'调整任务指派',
  'bug.create':'提交缺陷','bug.fix':'提交修复','bug.claim':'领取缺陷','bug.retest':'复测缺陷','bug.handoff':'交回缺陷',
  'bug.suspend':'挂起缺陷','bug.resume':'恢复缺陷','bug.reopen':'重开缺陷','bug.cancel':'撤销缺陷',
}
function count(items:Row[],predicate:(r:Row)=>boolean){return items.filter(predicate).length}
// A claim records receipt before work starts. Only the receiving run can
// prove this handoff. A later delivery may belong to a different request.
function continuedAssistance(work:Row[],task:Row,reply:Row){
  if(!reply.receivedAt||reply.declined||reply.withdrawn||reply.resolvedBy!==reply.helper)return false
  const received=work.filter(j=>j.workId===task.id&&j.step==='develop'&&j.startedAt===reply.receivedAt)
  if(received.length!==1)return false
  const [run]=received
  return !!run.automatic&&!!(run.firstProgressAt||['task.deliver','task.assist','decision.create'].includes(run.command))
}
export function registerInsights(api:FastifyInstance,db:Database,sourceFile?:string){
  api.get('/api/projects/:id/automation/insights',req=>transaction(db,async conn=>{
    const {from,until,compare}=filters.parse(req.query)
    const {ctx,project,revision}=await scope(conn,req,false,db)
    if(ctx.actor.kind!=='human'||!manager(ctx))fail(403,'需要自动化管理权限','FORBIDDEN')
    await refreshTargets(ctx,sourceFile)
    const start=Date.parse(from),end=Date.parse(until)
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)fail(400,'观察窗的起点须早于终点')
    const earliest=compare?start-(end-start):start
    if(new Date(earliest).getUTCFullYear()<1)fail(400,'请缩短对照范围')
    // Cohort membership is fixed by approval. Results are current as of this
    // snapshot. Cancelled, failed and still-running orders stay in the sample.
    const orders=ctx.data.requirements.filter(r=>r.autonomy)
    if(orders.length)await loadRunnerStatus(conn,ctx)
    const approved=(lo:number,hi:number)=>orders.filter(r=>{const at=Date.parse(r.autonomy.approvedAt);return at>=lo&&at<hi})
    const sample=approved(start,end)
    const withdrawn=ctx.data.requirements.flatMap(r=>(r.history??[]).flatMap((h:Row)=>{
      const at=Date.parse(h.withdrawnApproval)
      return at>=earliest&&at<end?[{id:r.id as string,at:h.time as string,approvedAt:h.withdrawnApproval as string}]:[]
    }))
    const {rows:events}=await conn.query(
      "SELECT e.revision,e.command,e.subject,e.created_at FROM df_event e JOIN df_principal a ON a.id=e.principal_id AND a.kind='human' "+
      'WHERE e.project_id=$1 AND e.revision<=$2 AND e.created_at>=$3 AND e.command=ANY($4) ORDER BY e.revision',
      [ctx.projectId,revision,new Date(earliest).toISOString(),Object.keys(manual)])
    const {rows:closed}=await conn.query<Closed>(
      'SELECT requirement AS id,work_id AS "workId",recipient,due_at AS "dueAt",acknowledged_at AS "acknowledgedAt",'+
      'closed_at AS "closedAt",resolution FROM df_work_attention WHERE project_id=$1 AND closed_at IS NOT NULL '+
      'AND closed_revision<=$2 AND requirement=ANY($3) ORDER BY closed_at DESC LIMIT 100',[ctx.projectId,revision,sample.map(r=>r.id)])
    // pg returns Date objects. Date.parse(Date) implicitly formats them to
    // whole seconds and can lose the first intervention or miscount a retry.
    const actions=events.map(e=>({revision:Number(e.revision),command:e.command as string,subject:e.subject as string,
      at:(e.created_at as Date).toISOString()}))
    // Both periods use one project snapshot. The cut-off applies to approval,
    // not to late results. Do not send the preceding period's work details.
    const report=summarize(ctx,project.name,revision,sample,orders,from,until,actions,closed,
      withdrawn.filter(w=>Date.parse(w.approvedAt)>=start))
    const comparison=compare?{
      current:period(ctx,project.name,report),
      previous:period(ctx,project.name,summarize(ctx,project.name,revision,approved(earliest,start),orders,new Date(earliest).toISOString(),from,
        actions,[],withdrawn.filter(w=>Date.parse(w.approvedAt)<start)))
    }:undefined
    return {...report,comparison,health:await queueHealth(conn,ctx,revision)}
  }))
}
export type AutomationInsights=ReturnType<typeof summarize>&{health:Awaited<ReturnType<typeof queueHealth>>,
  comparison?:{current:ReturnType<typeof period>,previous:ReturnType<typeof period>}}
type Closed={id:string,workId:string,recipient:string,dueAt:string,acknowledgedAt:string|null,closedAt:string,resolution:string}
type Withdrawal={id:string,at:string,approvedAt:string}
type Intervention={revision:number,command:string,subject:string,at:string}
function period(ctx:Context,projectName:string,report:ReturnType<typeof summarize>){
  const {from,until,samples,autonomy,strict,withdrawn,missingRelay,wait,firstProgress,handoffs,firstPass,rework,
    recovery,evidence,utilization,regression,pendingObservation,pendingHandoffs,pendingFirst,unstartedFirst,pendingIncidents}=report
  const total=(f:(sample:typeof samples[number])=>number)=>samples.reduce((n,s)=>n+f(s),0)
  // Only an unclaimed requirement can be withdrawn. If it is later approved
  // in the same period its withdrawal already appears in its action history.
  const current=new Set(samples.map(s=>s.id))
  const removed=withdrawn.filter(w=>!current.has(w.id))
  // Combine original intervals across orders. Adding their elapsed times
  // would count the same minute twice when two requirements run together.
  const runs=ctx.data.runs.filter(j=>current.has(j.orderId))
  const usage=aggregateAgentRuns([{id:ctx.projectId,name:projectName,data:{...ctx.data,runs}}],'',{})
  return {from,until,autonomy,strict,wait,firstProgress,handoffs,firstPass,rework,recovery,evidence,utilization,
    pendingHandoffs,pendingFirst,unstartedFirst,pendingIncidents,missingTime:total(s=>s.missingTime),
    regression,pendingObservation,missingRelay,relays:total(s=>s.relays??0),interventions:total(s=>s.interventions)+removed.length,
    decisions:total(s=>s.requiredDecisions),signoffs:total(s=>s.signoffs),approvals:total(s=>s.approvals+s.rolloutApprovals),
    withdrawn:withdrawn.length,unfinished:count(samples,s=>!s.delivered),
    previouslyVerified:count(samples,s=>!s.delivered&&s.verifiedRounds>0),failed:total(s=>s.failed),
    waiting:total(s=>s.waitingMs.length),cancelledBugs:total(s=>s.cancelled),missingCost:usage.missingCostRuns,
    runs:usage.totalRuns,cost:usage.costByUnit,missingDuration:usage.unknownDurationRuns,
    executionMinutes:usage.totalExecMinutes,wallMinutes:usage.wallMinutes}
}
function summarize(ctx:Context,projectName:string,revision:number,sample:Row[],orders:Row[],from:string,until:string,events:Intervention[],closed:Closed[],withdrawn:Withdrawal[]){
    const overdue=attention(ctx)
    // One requirement per approval window. Re-approving the same item in
    // this window does not erase its earlier manual withdrawal.
    const cohort=new Set([...sample,...withdrawn].map(r=>r.id))
    const samples=sample.map(r=>{
      const work=ctx.data.runs.filter(j=>j.orderId===r.id)
      const bugs=linkedIssues(ctx,r),items:Row[]=[...r.tasks,...bugs]
      const keys=new Set([r.id,...items.map(i=>i.id),...work.map(j=>j.id)])
      const approvedAt=withdrawn.filter(w=>w.id===r.id).reduce((first,w)=>Date.parse(w.approvedAt)<Date.parse(first)?w.approvedAt:first,r.autonomy.approvedAt as string)
      const approvedRevision=approvedAt===r.autonomy.approvedAt?r.autonomy.approvedRevision:undefined
      const changes=new Set<number>(r.autonomy._materialChanges??[])
      const touches=events.filter(e=>(Object.hasOwn(materials,e.command)?changes.has(e.revision):keys.has(e.subject))&&(approvedRevision?e.revision>approvedRevision:
        Date.parse(e.at)>Date.parse(approvedAt)||e.at===approvedAt&&e.command!=='requirement.schedule'))
      const decisions=ctx.data.decisions.filter(d=>d.req===r.id&&!d.informational&&d.resolvedById&&Date.parse(d.resolvedAt)>=Date.parse(approvedAt))
      // One grouped answer resolves several records. Withdrawing sign-off
      // changes current status, but cannot undo the original human action.
      const answers=new Set(decisions.map(d=>JSON.stringify(d.grouped?.length?[...d.grouped].sort():[d.id])))
      const signed=(r.acceptances??[]).filter((s:Row)=>Date.parse(s.time)>=Date.parse(approvedAt)).length
      // Keep human policy decisions distinct from technical intervention.
      // Revocation or replacement of a candidate cannot erase an approval.
      const rolloutApprovals=r.autonomy.candidates.reduce((n:number,c:Row)=>n+(c.rollouts?.length??0),0) as number
      const observations:Row[]=r.autonomy.observations??[]
      const relays=observations.filter(o=>o.kind==='relay')
      const latestAction=work.reduce((at,j)=>Math.max(at,Date.parse(j.endedAt??j.startedAt)),Date.parse(r.autonomy.approvedAt))
      const declared=relays.length>0||observations.some(o=>o.kind==='noRelay'&&Date.parse(o.at)>=latestAction)
      const regression=observations.filter(o=>o.release===r.release&&['regression','noRegression'].includes(o.kind))
      const confirmedIssues=regression.filter(o=>o.kind==='regression')
      const incidents=ctx.data.maintenance.filter(m=>m.incident?.release===r.release&&m.incident?.req===r.id&&
        (m.incident.resolution?.kind!=='false_alarm'||resolutionHold(ctx,m)))
      const consumed=orderConsumption(work,r,Date.parse(ctx.now))
      const {ready:delivered,reason:deliveryBlock}=deliveryStatus(ctx,r)
      const first=items.filter(t=>t.rounds?.[0])
      const runById=new Map(work.map(j=>[j.id,j]))
      const itemById=new Map(items.map(t=>[t.id,t]))
      // Waiting for a person to replace an original is a manual recovery.
      // retryAt then records eligibility to read it again, not an automatic retry.
      const attempts=work.filter(j=>!j._unreadMaterials&&j.outcome!=='驳回'&&(j.failedAt||j.state==='已失败')&&(j.scheduledRetryAt||j.retryAt))
      const automatic=attempts.filter(a=>!a.checkedAt&&work.some(j=>j.workId===a.workId&&j.action===a.action&&j.automatic&&j.step===a.step&&
        j.round>a.round&&j.state==='已完成'&&!j.checkedAt&&j.outcome!=='驳回'&&Date.parse(j.startedAt)>=Date.parse(a.scheduledRetryAt??a.retryAt)&&
        !work.some(x=>x.workId===a.workId&&x.round>a.round&&x.round<j.round&&(!x.automatic||x.checkedAt||!x.retryAt))&&
        !touches.some(e=>Date.parse(e.at)>=Date.parse(a.startedAt)&&Date.parse(e.at)<=Date.parse(j.endedAt))))
      // Each actual submission opens one independent handoff. A re-read of
      // its receipt does not create another round. Bind a receiving run to
      // this submission window so later retries cannot fill an earlier gap.
      const handovers:boolean[]=r.tasks.flatMap((t:Row)=>t.assists?.filter((a:Row)=>a.helperId)
        .map((a:Row)=>continuedAssistance(work,t,a))??[])
      let rework=0,reviewedFirst=0,passedFirst=0,pendingFirst=0,unstartedFirst=0
      for(const t of items){
        const rounds:Row[]=t.rounds??[]
        for(const [i,d] of rounds.entries()){
          if(d.pass===false||d.feedback?.length)rework++
          const until=rounds[i+1]?.time
          const verifiers=work.filter(j=>j.workId===t.id&&j.action==='verify'&&j.agentId!==d.byId&&
            j.startedAt>=d.time&&(!until||j.startedAt<until))
          handovers.push(verifiers.some(j=>j.automatic&&
            (j.firstProgressAt||['task.verify','bug.retest'].includes(j.command)||j._reportedBlocks?.length)))
          if(i===0){
            // A partial check has already entered verification. Count it in
            // the denominator, separately from work still waiting for QA.
            if(!verifiers.length&&!d.checks?.length&&typeof d.pass!=='boolean'){unstartedFirst++;continue}
            reviewedFirst++
            if(typeof d.pass!=='boolean'){pendingFirst++;continue}
            if(!d.pass||!d.tester||!d.verdict)continue
            if(d.fix){
              if(!contributed([d],d.tester,d.testerId,d.testerIssuedBy))passedFirst++
            }else{
              const covered=new Set((d.checks??[]).flatMap((v:Row)=>v.pass===true&&v.by&&v.verdict&&v.build===d.build&&
                v.scopeRevision===d.scopeRevision&&!contributed([d],v.by,v.byId,v.issuedBy)?v.criteria??[]:[]))
              if(covered.size&&d.criteria?.every((term:string)=>covered.has(term)))passedFirst++
            }
          }
        }
      }
      for(const c of r.autonomy.candidates){
        if(c.providerReturn||c.review?.pass===false)rework++
        if(c.providerReturn||c.superseded)continue
        handovers.push(work.some(j=>j.step==='review'&&j.automatic&&j.agentId!==c.byId&&j.startedAt>=c.time&&
          (j.id===c.review?.runId||c.reviewHistory?.some((h:Row)=>h.runId===j.id))))
      }
      rework+=count(work,j=>j.step==='integrate'&&j.outcome==='驳回')
      const finished=work.filter(j=>j.endedAt&&Number.isFinite(j.activeMs)&&j.activeMs>=0&&j.activeMs<=Date.parse(j.endedAt)-Date.parse(j.startedAt))
      const verified:Row[]=r.autonomy.candidates.flatMap((c:Row)=>[...(c.reviewHistory??[]),c.review]
        .filter((review:Row)=>review?.pass).map((review:Row)=>({...c,review})))
      const confirmed=verified.filter(c=>recordedReview(r,c,runById,itemById))
      // Reuse WH's run-ID/round deduplication and unit buckets. The cohort
      // is already filtered by approval time, so include all of its months.
      const costs=aggregateAgentRuns([{id:ctx.projectId,name:projectName,data:{...ctx.data,runs:work}}],'',{})
      const ready=Object.values(r.autonomy.ready??{}) as string[]
      // Past reviews survive feedback and expired previews. They describe
      // history only, never qualify a build for a new sign-off.
      return {id:r.id as string,revision:r.revision as number,approvedAt,stage:r.stage,delivered,
        verifiedRounds:confirmed.length,deliveryBlock,interventions:touches.length,
        coordination:(r.autonomy.adjustments??[]).length as number,
        handoverRuns:work.flatMap((job,index)=>{
          const previous=work.slice(0,index).findLast(prior=>prior.workId===job.workId&&prior.step===job.step&&prior.action===job.action)
          return previous&&(previous.client!==job.client||previous.agentId!==job.agentId)?[{id:job.id,workId:job.workId,from:previous.agent,to:job.agent,
            previousClient:previous.client,client:job.client,at:job.startedAt,round:job.round,state:job.state}]:[]
        }),
        attention:overdue.filter(i=>i.id===r.id),closed:closed.filter(i=>i.id===r.id),suggestions:lessons(ctx,r),
        clients:[...new Set(work.map(j=>j.client?[j.client,j.clientVersion].filter(Boolean).join(' '):'版本未上报'))],
        observations:observations.map(o=>({at:o.at,kind:o.kind,evidence:o.evidence,release:o.release,severity:o.severity,
          observedFrom:o.observedFrom,observedUntil:o.observedUntil})),
        actions:touches.map(e=>({...e,label:manual[e.command]})),
        requiredDecisions:answers.size,signoff:!!r.acceptance,signoffs:Math.max(signed,r.acceptance?1:0),
        approvals:r.autonomy.budgetHistory?.length??0,rolloutApprovals,relays:declared?relays.length:null,
        waitingMs:ready.map(at=>Date.parse(ctx.now)-Date.parse(at)),claims:work.filter(j=>j.automatic).map(j=>({
          wait:j.readyAt?Date.parse(j.startedAt)-Date.parse(j.readyAt):null,
          first:j.readyAt&&(j.firstProgressAt||j.command&&j.endedAt)?Date.parse(j.firstProgressAt??j.endedAt)-Date.parse(j.readyAt):null})),
        handoffs:ratio(declared&&!relays.length?handovers.filter(Boolean).length:0,handovers.length),
        firstPass:ratio(passedFirst,reviewedFirst),pendingFirst,unstartedFirst,
        rework:ratio(rework,first.length),recovery:ratio(automatic.length,attempts.length),
        evidence:ratio(confirmed.length,verified.length),failed:consumed.failures,manualRecovery:consumed.failures-attempts.length,
        cancelled:count(bugs,b=>b.state==='已撤销'),blocked:count(bugs,b=>b.block&&!['已撤销','已关闭'].includes(b.state)),
        severity:confirmedIssues.map(o=>(o.severity??'待核实') as string),
        unresolvedIncidents:incidents.filter(m=>m.state!=='已完成').map(m=>m.id as string),
        pendingHandoffs:declared?0:handovers.length,
        utilization:ratio(finished.reduce((sum,j)=>sum+j.activeMs,0),finished.reduce((sum,j)=>sum+Date.parse(j.endedAt)-Date.parse(j.startedAt),0)),
        missingTime:work.length-finished.length,cost:costs.costByUnit,missingCost:costs.missingCostRuns,
        timing:{runs:costs.totalRuns,missing:costs.unknownDurationRuns,executionMinutes:costs.totalExecMinutes,
          wallMinutes:costs.wallMinutes},
        regression:r.stage==='已上线'&&regression.length?regression.some(o=>o.kind==='regression'):null}
    })
    const claims=samples.flatMap(s=>s.claims)
    const autonomous=samples.filter(s=>s.delivered&&!s.interventions&&s.relays===0&&!withdrawn.some(w=>w.id===s.id))
    const sum=(field:'handoffs'|'firstPass'|'rework'|'recovery'|'evidence'|'utilization')=>ratio(
      samples.reduce((n,s)=>n+s[field].part,0),samples.reduce((n,s)=>n+s[field].total,0))
    return {from,until,revision,asOf:ctx.now,unknownApproval:count(orders,r=>!r.autonomy.approvedAt),
      withdrawn,autonomy:ratio(autonomous.length,cohort.size),strict:ratio(count(autonomous,r=>!r.requiredDecisions&&!r.signoffs&&!r.approvals&&!r.rolloutApprovals),cohort.size),
      pendingFirst:samples.reduce((n,s)=>n+s.pendingFirst,0),unstartedFirst:samples.reduce((n,s)=>n+s.unstartedFirst,0),
      pendingObservation:count(samples,s=>s.stage==='已上线'&&s.regression===null),
      pendingHandoffs:samples.reduce((n,s)=>n+s.pendingHandoffs,0),
      severity:['高','中','低','待核实'].map(label=>({label,total:samples.reduce((n,s)=>n+s.severity.filter(v=>v===label).length,0)})),
      pendingIncidents:samples.reduce((n,s)=>n+s.unresolvedIncidents.length,0),
      missingRelay:count(samples,s=>s.relays===null),wait:times(claims.map(j=>j.wait??NaN)),firstProgress:times(claims.map(j=>j.first??NaN)),
      handoffs:sum('handoffs'),firstPass:sum('firstPass'),rework:sum('rework'),recovery:sum('recovery'),evidence:sum('evidence'),
      utilization:sum('utilization'),regression:ratio(count(samples,s=>s.regression===true),count(samples,s=>s.regression!==null)),samples}
}
