import { createHmac,timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { fail,type Context } from '../core.ts'
import { record,saveTask,type Requirement } from '../work/model.ts'
import { reviewImpact } from '../work/evidence.ts'
import { transaction,type Database } from '../db.ts'
import { scope,store } from '../projects.ts'
import { canAggregate,candidateScope,clauses,composition,linkedIssues,recordedReview,signedCandidate } from './autonomy.ts'
import { permitsDuty } from '../../src/roles.ts'
import { assurance,observationDetail,proofSlot,removedPreview,unresolvedIntents,unsettledRollout } from './assurance.ts'
import {id} from './contract.ts'
import { observeIncident } from './maintenance.ts'
import {rememberRecovery} from './incident-repair.ts'
import {refreshTargets,sourceRegistrations} from './delivery-authority.ts'
import {observeRollout} from './rollout.ts'
import {rolloutRisk} from './rollout-state.ts'
import {pinIdentity,restoreDeploymentProbe} from './operation-identity.ts'
import { ordered,providerEvent,reservationTime,type ProviderEvent } from './provider.ts'
import { conflict,deny,digest,inScope,manager,rights,type Row } from './queue.ts'
import { permits,policyForWork } from './limits.ts'

function substance({eventId,at,...data}:ProviderEvent){return JSON.stringify(ordered(data))}
function ingest(candidate:Row,event:ProviderEvent,environment:string){
  const facts:ProviderEvent[]=candidate.providerFacts??=[]
  const key=proofSlot(event),before=facts.find(e=>proofSlot(e)===key)
  const seen:Record<string,string>=candidate.lastObserved??={}
  const previous=seen[key]??before?.at
  if(previous&&Date.parse(event.at)<=Date.parse(previous))conflict('同一来源已有相同或更新的观察')
  pinIdentity(candidate,event)
  seen[key]=event.at
  // A fresh read of an unchanged deployment keeps the current incident proof.
  // Once it has actually failed or changed, a later green read must not revive
  // an older recovery signal, even after the compacted fact is replaced.
  const changedDeployment=event.kind==='deployment'&&event.environment!==environment&&
    (event.health!=='passed'||event.runningCode!==candidate.code||event.runningBuild!==candidate.build||
     before?.kind==='deployment'&&(before.operationId!==event.operationId||before.deployment!==event.deployment||
       before.runningCode!==event.runningCode||before.runningBuild!==event.runningBuild))
  const failedProbe=event.kind==='recovery'&&(event.outcome!=='confirmed'||event.probe!=='passed'||!event.compatible)&&
    candidate.rollouts?.some((a:Row)=>a.action==='release'&&a.intent?.operationId===event.operationId)
  if((changedDeployment||failedProbe)&&(!candidate.incidentBarrier||Date.parse(candidate.incidentBarrier)<Date.parse(event.at)))
    candidate.incidentBarrier=event.at
  if(event.kind==='pr'&&!candidate.pullOrigin){
    const original=before?.kind==='pr'?before:event
    if(original.code===candidate.code&&original.base===candidate.base&&original.digest===candidate.artifactDigest)
      candidate.pullOrigin={pr:original.pr,author:original.author,target:original.target}
  }
  if(event.kind==='pr'||event.kind==='review'){
    // A slot is replaced on withdrawal. Preserve only the fact that a
    // qualified approval existed, never its authority or reviewer identity.
    const pr=facts.find(f=>f.kind==='pr')
    if(pr&&!candidate.hadIndependentApproval&&[...facts,event].some(r=>r.kind==='review'&&r.pr===pr.pr&&
      r.author===pr.author&&r.target===pr.target&&Date.parse(r.at)>=Date.parse(pr.at)&&r.verdict==='approved'&&
      !r.unresolved&&r.code===candidate.code&&r.base===candidate.base&&r.digest===candidate.artifactDigest&&
      r.reviewer.trim().toLowerCase()!==pr.author.trim().toLowerCase()))candidate.hadIndependentApproval=true
  }
  if(event.kind==='pr'||event.kind==='build'||event.kind==='deployment'&&event.environment===environment){
    const intent=candidate.deliveryIntents?.find((i:Row)=>i.action===event.kind)
    if(intent&&event.operationId===intent.operationId&&Date.parse(event.at)>=Date.parse(intent.at)-60000&&
       event.code===candidate.code&&event.digest===candidate.artifactDigest&&
       (event.kind!=='build'||event.build===candidate.build)){
      // A subsequent read can refresh health or approval but cannot replace
      // the first confirmed resource under the same reservation.
      if(event.kind!=='build')intent.externalId??=event.kind==='pr'?event.pr:event.deployment
      intent.confirmedEvent??=event.eventId
    }
  }
  // Polls have their own event IDs. Re-observing identical facts must not
  // supersede a newer review or revoke signoff on the unchanged deployment.
  if(before&&substance(before)===substance(event)){
    // An identical verdict may be the first fresh read after the PR was
    // replaced. QA needs a deployment read after CI and rollback needs the
    // signed ID of the first matching recovery observation after deployment.
    // Keep the original stamp for every subsequent unchanged observation.
    const boundary=event.kind==='review'?facts.find(e=>e.kind==='pr'&&e.pr===event.pr):
      event.kind==='deployment'&&event.environment===environment?facts.find(e=>e.kind==='build'):
      event.kind==='recovery'?facts.find(e=>e.kind==='deployment'&&e.environment!==environment&&e.operationId===event.operationId):undefined
    if(!boundary||Date.parse(before.at)>=Date.parse(boundary.at)||Date.parse(event.at)<Date.parse(boundary.at))return
  }
  // Refreshing only the validity of the same healthy deployment must not
  // tear down a running QA job. Keep every signed event in provider history.
  if(event.kind==='deployment'&&event.environment===environment){
    const uninterrupted=before?.kind==='deployment'&&event.health==='passed'&&
      Date.parse(before.expiresAt)>=Date.parse(event.at)&&Date.parse(event.expiresAt)>Date.parse(event.at)&&
      substance({...before,expiresAt:event.expiresAt})===substance(event)
    if(uninterrupted){
      const first=candidate.continuousPreview?.latest===before.eventId?candidate.continuousPreview.first:before.eventId
      candidate.continuousPreview={first,latest:event.eventId}
    }else delete candidate.continuousPreview
  }
  if(before)facts.splice(facts.indexOf(before),1)
  facts.push(event)
}

function routeFailure(ctx:Context,order:Requirement,candidate:Row){
  if(!order.autonomy?.source||order.acceptance||unresolvedIntents(candidate,order.autonomy.environment).length||unsettledRollout(candidate))return
  const source=order.autonomy.source,facts:ProviderEvent[]=candidate.providerFacts
  const pr=facts.findLast(e=>e.kind==='pr')
  // A changed base is consumed atomically by the next integration claim.
  if(!pr||pr.target!==source.target||pr.code!==candidate.code||pr.digest!==candidate.artifactDigest||pr.base!==source.base)return
  for(const event of facts){
    if(event.kind!=='review'&&event.kind!=='build'||!event.returnTo||!event.evidence||event.code!==candidate.code||
      event.digest!==candidate.artifactDigest||event.base!==source.base)continue
    if(event.kind==='review'&&(event.verdict!=='changes'||event.pr!==pr.pr||event.author!==pr.author||
      event.target!==pr.target||Date.parse(event.at)<Date.parse(pr.at)))continue
    if(event.kind==='build'&&(event.status!=='failed'||event.build!==candidate.build))continue
    const task=order.tasks.find(t=>t.id===event.returnTo)
    if(!task||!candidate.sources.some((s:Row)=>s.kind==='task'&&s.id===task.id&&s.code===task.code))continue
    candidate.rejected=true
    candidate.providerReturn={id:task.id,kind:event.kind,eventId:event.eventId,evidence:event.evidence}
    task.state='待返工'
    reviewImpact(ctx,order,[task],'仓库审查或构建退回，等待前置返工')
    saveTask(ctx,order,task,'workflow.rework','托管候选退回 · '+event.evidence)
    return
  }
}

const historyQuery=z.strictObject({orderId:id,before:z.coerce.number().int().positive().optional(),
  digest:z.string().regex(/^[0-9a-f]{64}$/).optional()})
const pageSize=20
type EvidenceItem={revision:number,round:number,detail:string,at?:string,code?:string,build?:string,matches?:boolean,
  author?:string,reviewer?:string,reviewId?:string,failedChecks?:string[],expiresAt?:string,returnTo?:string,evidence?:string,
  artifact?:{digest:string,base:string,manifest:string,sources:{id:string,round:number,code:string,build:string}[]}}
export type EvidencePage={items:EvidenceItem[],nextCursor:number|null}
type ReviewItem={position:number,round:number,at:string,build:string,code:string,manifest:string,restoredFrom?:number,
  verdict:'回归通过'|'回归驳回'|'回归记录待核对'|'无回归结果',reviewRun?:string,returnTo?:string,feedbackTask?:string,signed?:boolean,
  checks:{id:string,term?:string,pass?:boolean,evidence?:string}[]}
export type ReviewPage={items:ReviewItem[],nextCursor:number|null}
// The same build can have several previews and several independent reviews.
// Read them by their original position, never by build name or today's terms.
// Historical URLs, provider messages and workspace material stay private.
function reviewPage(ctx:Context,req:Row,before?:number):ReviewPage{
  const candidates:Row[]=req.autonomy.candidates
  const rounds=new Map(candidates.map((c,i)=>[c.runId,i+1]))
  const rows=candidates.flatMap((c,i)=>[...c.reviewHistory??[],c.review].map((review:Row|undefined)=>({c,round:i+1,review})))
  const end=Math.min(rows.length,(before??Infinity)-1),start=Math.max(0,end-5)
  const runs=new Map(ctx.data.runs.filter(r=>r.orderId===req.id).map(r=>[r.id,r]))
  const sources=new Map<string,Row>([...req.tasks,...linkedIssues(ctx,req)].map(r=>[r.id,r]))
  const items=rows.slice(start,end).map<ReviewItem>(({c,round,review},i)=>{
    const scope=candidateScope(req,c)
    const terms=new Map<string,string>(scope?clauses({id:req.id,scopeRevision:scope.scopeRevision,criteria:scope.criteria})
      .map((term:Row)=>[term.id,term.text]):[])
    const qa=review&&runs.get(review.runId)
    const candidate={...c,review}
    const passed=review?.pass===true&&recordedReview(req,candidate,runs,sources)
    const rejected=review?.pass===false&&qa?.command==='workflow.review'&&qa._reviewId===c.runId&&qa.agentId===review.byId
    // A PM can return a technically passing delivery. Restored candidates
    // reuse the task revision, so never infer a return from its build alone.
    const returned:Row|undefined=passed?c.sources.find((s:Row)=>s.kind==='task'&&sources.get(s.id)?.rounds?.[s.round-1]?.feedback?.some((f:Row)=>
      f.reviewRun===review?.runId&&f.candidateBuild===c.build&&f.manifest===c.manifest&&f.round===s.round&&f.code===s.code&&f.build===s.build)):undefined
    const checks:Row[]=review?.checks??[]
    return {position:start+i+1,round,at:review?.time??c.time,build:c.build,code:c.code,
      manifest:c.manifest,restoredFrom:c.restoreFrom?rounds.get(c.restoreFrom):undefined,
      verdict:passed?'回归通过':rejected?'回归驳回':review?'回归记录待核对':'无回归结果',
      ...(review&&{reviewRun:review.runId}),
      ...(rejected&&{returnTo:qa?._returnTask}),
      ...(returned&&{feedbackTask:returned.id}),
      ...(passed&&signedCandidate(req.acceptance,candidate)&&{signed:true}),
      checks:checks.map(check=>({id:check.id,term:terms.get(check.id),pass:check.pass,evidence:check.evidence}))}
  }).reverse()
  return {items,nextCursor:start?start+1:null}
}
// Current facts deliberately replace older observations. Read the original
// receipts only on demand, never feed history back into a release decision.
function historyEntry(raw:unknown,revision:number,candidate:Row,round:number):EvidenceItem{
  const parsed=providerEvent.safeParse(raw)
  if(!parsed.success)return {revision,round,detail:'原回执格式待核对'}
  const e=parsed.data
  const matches=e.code===candidate.code&&e.base===candidate.base&&e.digest===candidate.artifactDigest&&
    (e.kind!=='build'||e.build===candidate.build)&&
    (e.kind!=='deployment'||e.runningBuild===candidate.build&&e.runningCode===candidate.code)
  const author=e.kind==='review'||e.kind==='pr'?e.author:undefined
  return {revision,round,detail:observationDetail(e),at:e.at,code:e.code,build:e.kind==='build'?e.build:candidate.build,matches,author,
    ...(e.kind==='deployment'&&{expiresAt:e.expiresAt}),
    ...((e.kind==='review'||e.kind==='build')&&{returnTo:e.returnTo,evidence:e.evidence}),
    ...(e.kind==='review'&&{reviewer:e.reviewer,reviewId:e.reviewId}),
    ...(e.kind==='build'&&matches&&{artifact:{digest:e.digest,base:e.base,manifest:e.manifest,
      sources:candidate.sources.map(({id,round,code,build}:Row)=>({id,round,code,build}))}}),
    ...(e.kind==='build'&&{failedChecks:e.checks.filter(c=>c.status!=='passed').map(c=>c.name)})}
}

// Neither an activity feed nor an agent's own narrative is proof of a build.
// The protected operator bridge needs both a live project grant and a source
// signature. The service never visits a callback-supplied host.
export function registerSources(api:FastifyInstance,db:Database,file?:string){
  api.get('/api/projects/:id/automation/evidence/reviews',req=>transaction(db,async conn=>{
    const {ctx}=await scope(conn,req,false,db)
    const actor=ctx.actor
    if(actor.kind!=='human'||actor.disabled||actor.example||!(manager(ctx)||permitsDuty(actor,'accept','pm')))
      deny('仅自动化管理者或有验收权限的产品负责人可查阅各轮回归')
    const {orderId,before}=historyQuery.omit({digest:true}).parse(req.query)
    const order=ctx.data.requirements.find(r=>r.id===orderId)
    if(!order?.autonomy)fail(404,'未找到自主交付记录','NOT_FOUND')
    return reviewPage(ctx,order,before)
  }))
  api.get('/api/projects/:id/automation/evidence/history',req=>transaction(db,async conn=>{
    const {ctx,revision}=await scope(conn,req,false,db)
    if(ctx.actor.kind!=='human'||!manager(ctx))deny('仅自动化管理者可查阅各轮交付记录')
    const {orderId,before,digest}=historyQuery.parse(req.query)
    const order=ctx.data.requirements.find(r=>r.id===orderId)?.autonomy
    if(!order?.source)fail(404,'未找到托管交付记录','NOT_FOUND')
    const candidates:Row[]=order.candidates
    // A source may be offline or replaced. Match the project's own recorded
    // rounds, independent of today's registry, and never return raw payloads.
    const {rows}=await conn.query(
      "SELECT e.revision,e.observed,c.round FROM df_provider_evidence e "+
      "JOIN unnest($4::text[],$5::text[]) WITH ORDINALITY c(run,manifest,round) "+
      "ON e.observed->>'runId'=c.run AND e.observed->>'manifest'=c.manifest "+
      "WHERE e.project_id=$1 AND e.provider=$2 AND e.observed @> $3::jsonb AND e.observed->>'kind'<>'monitor' "+
      'AND e.revision<$6 ORDER BY e.revision DESC LIMIT $7',
      [ctx.projectId,order.source.provider,JSON.stringify({workId:orderId,project:ctx.projectId,provider:order.source.provider,
        repository:order.repository,...(digest&&{kind:'build',digest})}),
        candidates.map(c=>c.runId),candidates.map(c=>c.manifest),Math.min(before??Infinity,revision+1),pageSize+1])
    const items=rows.slice(0,pageSize).map(r=>historyEntry(r.observed,Number(r.revision),candidates[Number(r.round)-1],Number(r.round)))
    return {items,nextCursor:rows.length>pageSize?items[pageSize-1].revision:null} satisfies EvidencePage
  }))
  if(!file)return
  if(!isAbsolute(file))throw Error('来源配置须是本机受控文件的绝对路径')
  api.post('/api/projects/:id/automation/evidence',async req=>{
    const event=providerEvent.parse(req.body)
    const cfg=await sourceRegistrations(file)
    const time=req.headers['x-devflow-time'],mac=req.headers['x-devflow-signature']
    const material=JSON.stringify(ordered(event))
    if(typeof time!=='string'||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>300000||
      typeof mac!=='string'||!/^[a-f0-9]{64}$/.test(mac))deny('来源签名不匹配或已过期')
    const signed=cfg.filter(x=>{
      if(x.project!==event.project||x.provider!==event.provider||x.repository!==event.repository||!x.topics.includes(event.kind)||
        'environment' in event&&!x.environments.includes(event.environment)||Date.parse(x.expiresAt)<=Date.now())return false
      const secret=process.env[x.keyEnv]
      return secret&&Buffer.byteLength(secret)>=32&&timingSafeEqual(Buffer.from(mac,'hex'),createHmac('sha256',secret).update(time+'.'+material).digest())
    })
    if(!signed.length)deny('来源签名不匹配或已过期')
    if(/dfa_[A-Za-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(material))fail(400,'来源记录不能包含凭据')
    return transaction(db,async conn=>{
      const {ctx,revision:priorRevision}=await scope(conn,req,true)
      const {capabilities,rules}=rights(ctx)
      const order=ctx.data.requirements.find(r=>r.id===event.workId)
      const policy=order?.autonomy?.source
      const origins=signed.filter(x=>x.agentId===ctx.actor.id&&x.target===policy?.target&&Date.parse(x.expiresAt)>Date.now())
      if(event.project!==ctx.projectId||origins.length!==1)deny('来源超出授权范围')
      const source=origins[0]
      const production=event.kind==='rollback'||event.kind==='merge'||event.kind==='deployment'&&event.environment===policy?.production
      const productionRead=event.kind==='recovery'&&order?.autonomy?.candidates.at(-1)?.rollouts?.some((a:Row)=>a.intent?.operationId===event.operationId)
      const capability=event.kind==='monitor'||production||productionRead?'maintain':'plan'
      const environment=capability==='maintain'?policy?.production:order?.autonomy?.environment
      // A recovery receipt carries no environment. Resolve it from the
      // original reservation, never from another registration for this repo.
      if(event.kind==='recovery'&&(!environment||!source.environments.includes(environment)))deny('来源未登记原操作的环境')
      const limit=order&&policyForWork(ctx,rules)({kind:'requirement',item:order,req:order},environment)
      if(!policy||policy.provider!==source.provider||policy.target!==source.target||order.autonomy.repository!==source.repository||
        !capabilities.includes(capability)||limit.paused||limit.mode!=='auto'||!permits(limit,ctx.actor.id,capability)||
        !inScope({kind:'requirement',item:order,req:order},limit)||
        !canAggregate(ctx,order,capability,ctx.actor.id,environment))deny()
      if((event.kind==='deployment'||event.kind==='monitor'||event.kind==='rollback')&&(!source.environments.includes(event.environment)||
        ![order.autonomy.environment,policy.production].includes(event.environment)))deny('运行环境不属于本次委托')
      if(event.kind==='deployment'&&!source.previewOrigins?.includes(new URL(event.preview).origin))deny('预览域名未获登记')
      const ref=[ctx.projectId,event.provider,event.eventId],fingerprint=digest(material)
      const {rows:[prior]}=await conn.query('SELECT principal_id,fingerprint,revision FROM df_provider_evidence WHERE project_id=$1 AND provider=$2 AND event_id=$3',ref)
      if(prior){
        if(prior.principal_id!==ctx.actor.id)deny()
        if(prior.fingerprint!==fingerprint)fail(409,'此事件号已用于其他结果','IDEMPOTENCY_CONFLICT')
        return {eventId:event.eventId,revision:Number(prior.revision)}
      }
      if(event.kind==='cleanup'){
        // An observation is not an instruction to destroy an environment.
        // Late cleanup may concern a retired candidate. Pin the original
        // deployment ID and operation, never a reused URL or environment.
        const archived=order.autonomy.candidates.find((c:Row)=>c.runId===event.runId)
        if(!archived||event.environment!==order.autonomy.environment||event.environment===policy.production||
           event.manifest!==archived.manifest||event.digest!==archived.artifactDigest||event.code!==archived.code||event.base!==archived.base||
           Date.parse(event.at)>Date.now()+60000){
          conflict('清理结果必须对应获准测试环境的原部署、版本和操作号')
        }
        const deployment=archived.providerFacts?.find((e:Row)=>e.kind==='deployment'&&e.environment===event.environment)
        const current=deployment?.deployment===event.deployment&&deployment.operationId===event.operationId
        // The project snapshot keeps only the latest deployment. A delayed
        // receipt for a previous deployment must only affect its own history.
        const {rows:[original]}=await conn.query(
          "SELECT event_id FROM df_provider_evidence WHERE project_id=$1 AND provider=$2 AND observed @> $3::jsonb "+
          "AND (observed->>'at')::timestamptz<=$4 LIMIT 1",[ctx.projectId,event.provider,JSON.stringify({kind:'deployment',
            workId:order.id,runId:event.runId,repository:event.repository,manifest:event.manifest,digest:event.digest,code:event.code,
            base:event.base,environment:event.environment,deployment:event.deployment,operationId:event.operationId}),event.at])
        if(!original)conflict('未收到对应原操作的测试部署回执，请先补查原部署')
        const previous=archived.providerFacts.find((e:ProviderEvent)=>proofSlot(e)===proofSlot(event))
        if(previous?.outcome==='removed'&&event.outcome!=='removed')conflict('已移除的原预览不能恢复为可用')
        ingest(archived,event,order.autonomy.environment)
        if(current&&event.outcome==='removed'&&archived===order.autonomy.candidates.at(-1)&&removedPreview(ctx,order,archived)){
          archived.superseded={at:ctx.now,eventId:event.eventId,base:event.base,reason:'预览已移除'}
          record(ctx,order as Requirement,'workflow.rebuild','原测试预览已移除，等待重建组合候选')
        }
        ctx.emit('automation.cleanup',{id:order.id,revision:order.revision})
        const revision=await store(conn,ctx,'automation.cleanup',order.id)
        await conn.query('INSERT INTO df_provider_evidence(project_id,provider,event_id,principal_id,fingerprint,revision,observed) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [...ref,ctx.actor.id,fingerprint,revision,event])
        return {eventId:event.eventId,revision}
      }
      const candidate=order.autonomy.candidates.at(-1)
      const reserved='operationId' in event&&event.operationId&&candidate&&(
        candidate.rollouts?.some((a:Row)=>a.intent?.operationId===event.operationId)||
        candidate.deliveryIntents?.some((i:Row)=>i.operationId===event.operationId))
      if((order.hold||order.manualHold)&&!reserved||!candidate||candidate.rejected||candidate.superseded||candidate.runId!==event.runId||
        candidate.manifest!==event.manifest||Date.parse(event.at)>Date.now()+60000||
        Date.parse(event.at)<Date.parse(candidate.time)-60000)conflict('来源与同一轮候选不匹配')
      if(event.kind==='monitor'){
        const item=observeIncident(ctx,order,candidate,event)
        const revision=await store(conn,ctx,'monitor.'+event.signal,item.id)
        await conn.query('INSERT INTO df_provider_evidence(project_id,provider,event_id,principal_id,fingerprint,revision,observed) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [...ref,ctx.actor.id,fingerprint,revision,event])
        return {eventId:event.eventId,revision}
      }
      const changed=candidate.manifest!==composition(ctx,order)?.manifest
      const approved='operationId' in event&&event.operationId&&candidate.rollouts?.find((a:Row)=>a.intent?.operationId===event.operationId)
      if(approved&&!production&&event.kind!=='recovery')conflict('发布操作号不能用于其他交付动作')
      const delivery='operationId' in event&&event.operationId&&candidate.deliveryIntents?.find((i:Row)=>i.operationId===event.operationId)
      if(delivery&&event.kind!=='recovery'&&(delivery.action!==event.kind||production))conflict('交付操作号与原动作不符')
      const reconcile=event.kind==='recovery'&&(approved||delivery)
      if(event.kind==='recovery'&&!reconcile&&!candidate.providerFacts?.some((e:Row)=>e.kind!=='recovery'&&e.operationId===event.operationId))
        conflict('恢复凭据缺少此前登记的外部动作，请核对原操作号')
      // After registration a read of the original production job may report
      // changed health. Never replace the registered deployment or sign-off.
      if(order.stage==='已上线'&&event.kind!=='rollback'&&!reconcile){
        const original=event.kind==='deployment'&&event.environment===policy.production&&approved?.action==='release'&&
          approved.observed?.permitted&&event.base===candidate.base&&candidate.providerFacts?.some((e:ProviderEvent)=>
            e.kind==='deployment'&&e.environment===event.environment&&e.operationId===event.operationId&&e.deployment===event.deployment)
        if(!original)conflict('当前候选已上线，仅可核对原生产部署')
      }
      if(changed&&!reconcile&&!approved)conflict('当前候选已变更或已上线')
      // Keep a negative observation so an older green check cannot survive a
      // later failure, change of head, rollback or an unresolved external write.
      if(event.kind==='deployment'&&event.environment===policy.production&&(!approved||Date.parse(event.at)<Date.parse(approved.at))){
        conflict('生产事实须对应原签收和部署批准')
      }
      // A repeated check of the same risk retains its original acknowledgement.
      // A new failure after recovery must wake the on-call recipient again.
      const priorRisk=approved&&rolloutRisk(ctx,order,candidate,Infinity)
      if(reconcile&&event.kind==='recovery'&&approved&&event.outcome==='absent'&&!approved.intent.externalId&&
        !approved.intent.identityConflict&&event.code===candidate.code&&event.digest===candidate.artifactDigest&&event.base===policy.base){
        // Keep the original signed events in history. If an older server
        // closed at reservation time, point the receipt to its first valid poll.
        const start=Date.parse(reservationTime(approved.intent.at)??''),prior=approved.observed
        if(Date.parse(event.at)>start&&(!prior||prior.absent&&!prior.reviewRequired&&Date.parse(prior.at)<=start))
          approved.observed={eventId:event.eventId,at:event.at,absent:true,permitted:false}
      }
      if(production){
        await refreshTargets(ctx,file)
        await observeRollout(ctx,order,candidate,event,file)
      }
      ingest(candidate,event,order.autonomy.environment)
      if(production&&event.kind==='deployment')await restoreDeploymentProbe(conn,ctx.projectId,priorRevision,candidate,event.environment)
      if(approved){
        if(approved.action==='release')rememberRecovery(candidate,approved.environment)
        const risk=rolloutRisk(ctx,order,candidate,Infinity)
        if(!risk)delete candidate.rolloutAlert
        else if(priorRisk?.reason!==risk.reason||priorRisk.approval!==risk.approval)candidate.rolloutAlert={eventId:event.eventId,at:event.at}
      }
      const proof=assurance(ctx,order,candidate)
      // Production recovery and rollback are new observations. Never reopen a
      // shipped order or erase the original release sign-off on their receipt.
      if(order.stage!=='已上线'&&order.acceptance&&(proof.reason||proof.stamp!==order.acceptance.providerStamp)){
        ;(candidate.revokedSignoffs??=[]).push(order.acceptance)
        delete order.acceptance
        order.stage='待测试';order.revision++;order.updated=ctx.now
      }
      if(!changed&&!order.hold&&!order.manualHold&&order.stage!=='已上线')routeFailure(ctx,order as Requirement,candidate)
      ctx.emit('automation.evidence',{id:order.id,revision:order.revision})
      const revision=await store(conn,ctx,'automation.evidence',order.id)
      await conn.query('INSERT INTO df_provider_evidence(project_id,provider,event_id,principal_id,fingerprint,revision,observed) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [...ref,ctx.actor.id,fingerprint,revision,event])
      return {eventId:event.eventId,revision}
    })
  })
}
