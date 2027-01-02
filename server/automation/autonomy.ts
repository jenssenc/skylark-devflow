import { z } from 'zod'
import {uid,type Context} from '../core.ts'
import {sumReported} from '../run-metrics.ts'
import {permitsDuty} from '../../src/roles.ts'
import {contributed,repeatedCriteria} from '../../src/work/coverage.ts'
import { blockers, contentRevision, pm, record, saveTask, type Requirement } from '../work/model.ts'
import { change } from './lifecycle.ts'
import { reviewImpact } from '../work/evidence.ts'
import { evidenceCurrent } from '../work/basis.ts'
import { assurance,hostedFollowUp,hostedHistory,registrationWait,removedPreview,unresolvedIntents,unsettledRollout } from './assurance.ts'
import {selectedTemplate,type Binding} from './template-versions.ts'
import {awaitingReplacement,documentFormat,unreadMedia} from './material-readiness.ts'
import {coordination,supportRecipient,supportAssignment} from './coordination.ts'
import {invalidHelper,pendingDependency,pendingEvidence,pendingSupport,pendingWorktree} from './continuity.ts'
import {allocationReason,balanceInUse,cumulativeStop,exclusiveWait,orderConsumption} from './order-limits.ts'
import { autonomousOrder, commitId, distinctBuild, type executionProfile } from './contract.ts'
import { permits, policyForWork, versionOpen } from './limits.ts'
import { activeAgent, conflict, deny, digest, inScope, invalid, now, policy, readySince, samePersonOrIssuer, slotWait, type Candidate, type Row, type Work } from './queue.ts'

type Profile = z.infer<typeof executionProfile>
export type Order = z.infer<typeof autonomousOrder> & {base?:string, candidates:Row[], approvedBy:string, approvedAt:string, invitations?:Row[],template?:Binding,bugTemplate?:Binding,
  approvedRevision?:number,intake?:string,materialIssues?:string[],
  documents?:string[],repairRoutes?:Row[],adjustments?:Row[],ready?:Record<string,string>,observations?:Row[],attention?:Row[],budgetHistory?:Row[]}
export function enableOrder(ctx:Context, req:Requirement, raw:unknown) {
  const parsed=autonomousOrder.safeParse(raw)
  if(!parsed.success) invalid('请核对自主执行的仓库和环境别名')
  const rules=policy(ctx)
  if(!pm(ctx) || rules.mode!=='auto' || rules.paused) deny('只有获权产品负责人可在已启用的全自动项目中选择自主执行')
  if(!req.version || !req.criteria?.length || !req.desc.trim() || !req.ends.length) invalid('自主执行需要排期、需求说明、涉及端和验收条款，仍可按原方式保存')
  if(repeatedCriteria(req.criteria).length)invalid(ambiguousTerms)
  if(req.owner) invalid('请保留已有负责人，只有未指派的需求可启用自主执行')
  const work:Work={kind:'requirement',item:req,req}
  const limit=policyForWork(ctx,rules)(work,parsed.data.environment)
  if(!inScope(work,limit)||limit.mode!=='auto'||limit.paused||limit.restriction)deny('需求超出当前自动执行范围')
  if(parsed.data.budget&&limit.maxCost!=null&&limit.costUnit!==parsed.data.budget.unit)invalid('整单和单轮费用单位不一致')
  const source=parsed.data.source
  if(source?.production===parsed.data.environment)invalid('测试环境和生产环境必须分开')
  req.autonomy={...parsed.data,...(source&&{base:source.base}),candidates:[],approvedBy:ctx.actor.id,approvedAt:ctx.now,
    template:selectedTemplate(ctx,'requirement'),bugTemplate:selectedTemplate(ctx,'bug')}
}

export function clauses(req:Row) {
  return (req.criteria??[]).map((text:string,index:number)=>({id:req.id+'@'+(req.scopeRevision??1)+'/'+(index+1),text}))
}
const ambiguousTerms='验收条款同名，等待产品负责人在原需求中区分'
const missingInputs='缺少执行依据或验收条款'
const materialWait='需求材料暂不可读，等待补齐后重新检查'
const sharedScope=new Set([materialWait,ambiguousTerms,missingInputs])
const waitingForPlan='等待补齐需求的涉及端和验收条款'
const adjustingPlan='等待协调端调整技术计划'
const awaitsPlanning=(reason:string)=>reason===waitingForPlan||reason===adjustingPlan
const awaitsDependency=(reason:string)=>reason===pendingDependency||reason===pendingEvidence
const budgetExhausted='整单费用已达上限'
const pendingCost='整单费用未核实'
const pendingSettlement='等待受托执行端核实原轮结算'
const budgetRecovery=new Map([
  [budgetExhausted,'自动化管理者在「限额与单项限制」核对实报，决定是否追加额度'],
  [pendingCost,'核对原作业的累计实报和费用单位'],
  [pendingSettlement,'受托执行端按原运行和轮次补齐最终结算'],
  [balanceInUse,'等待在途作业交回并结算后重算余额'],
])
const rebuilding='等待按已核对的新基线重建组合候选'
const pendingDelivery='原候选仍有未核清的外部动作'
const pendingRollout='发布端仍有未核清的外部动作'
export function orderFollowUp(reason:string){
  if(reason===workerUnresolved)return '在运行记录核对原作业，确认停止或隔离后交回，或改用独立的空闲执行端和工作区'
  if(reason===workerOccupied)return '等待执行端和工作区空闲后重新检查'
  if(reason===pendingDelivery||reason===pendingRollout)return '按原操作号核对外部结果，未核清前不得重试'
  if(reason===rebuilding)return '协调端按已核对的基线重建组合版本'
  return budgetRecovery.get(reason)??hostedFollowUp(reason)
}

// Keep a single escalation on the work that can actually unblock the queue.
// Missing prerequisites, cycles and unresolved leases still need attention.
export function downstreamWaits(work:Candidate[]){
  const live=new Map(work.filter(c=>!c.rules.paused&&c.rules.mode==='auto').map(c=>[c.item.id,c]))
  // Shared limits and a missing registration can block an entire split.
  // Keep every interrupted job that needs a separate handback.
  const shared=new Set<string>()
  const running=new Set([...live.values()].filter(c=>c.last?.state==='运行中').map(c=>c.req?.id))
  return new Set(work.filter(c=>{
    if(!c.req?.autonomy||c.last&&(['运行中','已撤销','状态未知','已暂停'].includes(c.last.state)||
       c.last.state==='已失败'&&!c.last.retryAt))return false
    if((budgetRecovery.has(c.reason)||sharedScope.has(c.reason)||c.reason===registrationWait||c.reason===pendingDelivery||c.reason===pendingRollout)&&live.has(c.item.id)){
      if(c.reason===balanceInUse&&running.has(c.req.id))return true
      const key=c.req.id+'/'+c.reason
      if(shared.has(key))return true
      if(!c.autoAfter&&!c.last?.retryAt)shared.add(key)
    }
    if(c.kind!=='task')return false
    if(awaitsPlanning(c.reason))return live.get(c.req.id)?.action==='plan'
    const refs:string[]=c.reason===pendingSupport?[c.item.assists?.at(-1)?.supportTask]:
      awaitsDependency(c.reason)?c.item.dependsOn??[]:[]
    return refs.some(id=>{
      const parent=live.get(id)
      return parent?.kind==='task'&&parent.req?.id===c.req!.id&&id!==c.item.id
    })
  }))
}
export function uncovered(req:Row, tasks:Row[]=req.tasks) {
  const covered=new Set(tasks.flatMap(t=>t.direct ? req.criteria : t.criteria??[]))
  const ambiguous=new Set(repeatedCriteria(req.criteria))
  return clauses(req).filter((c:Row,i:number)=>ambiguous.has(i+1)||!covered.has(c.text))
}
// A manual split can arrive one task at a time. A scope edit can reopen a
// previously complete split. Offer the missing plan before any new task lease.
function planGap(req:Row,tasks:Row[]=req.tasks){
  const missing=uncovered(req,tasks)
  if(missing.length)return '计划遗漏验收条款 '+missing.map((c:Row)=>c.id).join('、')
  if(req.ends.some((end:string)=>!tasks.some(t=>t.end===end)))return '计划未覆盖全部涉及端'
  return ''
}
// Parent references are tied to the approved revision. Work coverage and
// an independently verified build are deliberately separate observations.
export function coverage(req:Row){
  const ambiguous=new Set(repeatedCriteria(req.criteria))
  const mapped=req.tasks.map((t:Row)=>({id:t.id,round:t.round,verified:evidenceCurrent(req as Requirement,t),
    terms:new Set<string>(t.direct?req.criteria:t.criteria??[])}))
  return clauses(req).map((c:Row,i:number)=>({id:c.id,term:c.text,work:ambiguous.has(i+1)?[]:mapped.filter((m:Row)=>m.terms.has(c.text))
    .map((m:Row)=>({id:m.id,round:m.round,verified:m.verified}))}))
}
export function validatePlan(req:Row, tasks:Row[],adjusting=false) {
  if(!req.autonomy)return
  const gap=planGap(req,[...req.tasks,...tasks])
  if(gap)conflict(gap)
  if(tasks.some(t=>!t.criteria?.length || !t.criteria.every((c:string)=>req.criteria.includes(c)))) invalid('请逐项引用父需求当前的验收条款')
  if(req.tasks.length){
    const gaps=new Set(uncovered(req).map((term:Row)=>term.text))
    const existing=new Set(req.tasks.map((t:Row)=>t.key))
    const ends=new Set(req.tasks.map((t:Row)=>t.end))
    if(tasks.some(t=>existing.has(t.key)||!adjusting&&ends.has(t.end)&&!t.criteria.some((c:string)=>gaps.has(c))))
      conflict('请保留已有拆分，只补充缺少的涉及端或验收条款')
  }
}
export function linkedIssues(ctx:Context,req:Row) {
  const ids=new Set(req.tasks.map((t:Row)=>t.id))
  return ctx.data.bugs.filter(b=>b.req===req.id||ids.has(b.task))
}
// A reassigned fix can have several authors. Only an independent retest
// of the signed repair can back a new acceptance or deployment.
export function repairConflict(bug:Row){
  const last=bug.rounds?.at(-1)
  return !!last?.tester&&contributed(bug.rounds,last.tester,last.testerId,last.testerIssuedBy)
}
// This provenance is issued on the human write path only. Never infer it
// from an absent agent artifact, a previous round or an unverified tag.
export function manualInput(item:Row){
  const d=item.rounds?.at(-1)
  return d?.manualSubmission===true&&!d.automatic&&!!d.byId&&!!d.evidence&&
    d.round===item.round&&d.code===item.code&&d.build===item.build&&distinctBuild(d.code,d.build)&&commitId.safeParse(d.code).success
}
// Bind the entire candidate to the current task rounds and every accepted repair.
// No wall clock, comment, unrelated progress or JSONB object ordering in the key.
export function composition(ctx:Context,req:Row) {
  const issues=linkedIssues(ctx,req)
  const sources:Row[]=[]
  for(const t of req.tasks){
    const d=t.rounds?.at(-1)
    if(t.state!=='已完成'||!d?.pass||!evidenceCurrent(req as Requirement,t))return
    if(d.manualSubmission===true){
      if(!manualInput(t)||!d.checks?.length)return
    }else if(d.automatic?.tests?.status!=='passed')return
    sources.push({kind:'task',id:t.id,code:t.code,build:t.build,round:t.round,revision:t.revision,...(d.manualSubmission===true&&{manualSubmission:true})})
  }
  for(const b of issues){
    if(b.state==='已撤销') continue
    const d=b.rounds?.at(-1)
    if(b.state!=='已关闭'||!d?.pass||!d.code||!d.build||!d.tester||req.stage!=='已上线'&&repairConflict(b))return
    if(d.manualSubmission===true&&!manualInput(b))return
    sources.push({kind:'bug',id:b.id,code:d.code,build:d.build,round:d.round,revision:b.revision,...(d.manualSubmission===true&&{manualSubmission:true})})
  }
  if(!req.tasks.length || !req.criteria?.length || planGap(req) || sources.some(s=>!commitId.safeParse(s.code).success||!distinctBuild(s.code,s.build)))return
  return {sources,manifest:sourceManifest(req.id,req,req.autonomy.base,sources)}
}
function sourceManifest(id:string,scope:Row,base:string|undefined,sources:Row[]){
  return digest(JSON.stringify([id,scope.version,scope.scopeRevision,scope.criteria,base,
    sources.map(s=>[s.kind,s.id,s.code,s.build,s.round,s.revision])]))
}
// Rebuilding the same commit can change the artifact or the set of verified inputs.
// A signed record outlives its preview only for that exact reviewed candidate.
export function signedCandidate(sign:Row|undefined,candidate:Row){
  return !!sign && !!candidate.review?.pass && sign.candidate===candidate.code &&
    sign.candidateBuild===candidate.build && sign.manifest===candidate.manifest && sign.reviewRun===candidate.review.runId&&
    sign.providerStamp===candidate.review.providerStamp
}
export function latestCandidate(ctx:Context,req:Row) {
  const last=req.autonomy?.candidates.at(-1)
  if(last && last.manifest===composition(ctx,req)?.manifest && !last.rejected && !last.superseded && !removedPreview(ctx,req,last) &&
      (req.autonomy.source&&(last.providerFacts?.length||last.deliveryIntents?.length)||signedCandidate(req.acceptance,last)||Date.parse(last.expiresAt)>now(ctx)))return last
}
// Only the local Worker seals sites under this exact address format. Hosted
// targets and third-party preview URLs retain their own lifecycles.
function localPreviewKey(preview:string){
  const match=/^http:\/\/127\.0\.0\.1:\d+\/([a-f0-9]{32})\/$/.exec(preview)
  if(match&&URL.parse(preview)?.href===preview)return match[1]
}
export function expiredLocalPreview(ctx:Context,req:Row){
  const order=req.autonomy,last=order?.candidates.at(-1)
  if(!last||order.source||req.acceptance||['已验收','已上线'].includes(req.stage)||last.rejected||last.superseded||
    !(Date.parse(last.expiresAt)<=now(ctx))||!localPreviewKey(last.preview)||!/^[a-f0-9]{64}$/.test(last.build))return
  if(last.manifest&&last.manifest===composition(ctx,req)?.manifest)return last as Row
}
function sealedIntegration(ctx:Context,req:Row,prior:Row){
  return z.uuid().safeParse(prior.runId).success&&commitId.safeParse(prior.code).success&&distinctBuild(prior.code,prior.build)&&
    !!prior.evidence?.trim()&&ctx.data.runs.some(r=>r.id===prior.runId&&r.orderId===req.id&&r.workId===req.id&&r.kind==='requirement'&&
      r.agentId===prior.byId&&r.action==='plan'&&r.step==='integrate'&&r.command==='workflow.integrate'&&r.state==='已完成'&&
      r._base===req.autonomy.base&&r._restoreFrom===prior.restoreFrom)
}
const previewRecovery='预览已过期，等待从原构建恢复'
const missingIntegration='原预览的集成记录不完整，请核对原件和交付记录'
export function reviewed(ctx:Context,req:Row,c:Row){
  const review=c.review
  if(!allChecksPassed(req,c)||c.restoreFrom&&!sealedIntegration(ctx,req,c))return false
  // A restored site shares the original digest. Only its own pinned review
  // can release it. Older, never-restored deliveries may predate the pin.
  return ctx.data.runs.some(r=>r.orderId===req.id&&r.id===review.runId&&r.agentId===review.byId&&r.command==='workflow.review'&&
    r.state==='已完成'&&((!r._reviewId&&!c.restoreFrom)||r._reviewId===c.runId))
}
function allChecksPassed(req:Row,c:Row){
  const review=c.review,terms=clauses(req)
  return review?.pass===true&&!!review.byId&&!!c.byId&&review.byId!==c.byId&&terms.length>0&&!repeatedCriteria(req.criteria).length&&
    review.checks?.length===terms.length&&terms.every((t:Row)=>review.checks.some((v:Row)=>v.id===t.id&&v.pass===true&&v.evidence?.trim()))
}
// A later scope or a fresh preview cannot validate an older review. Rebuild
// its original manifest and match both runs, without making it releasable.
export function candidateScope(req:Row,c:Row){
  if(!c.sources?.length||!c.manifest)return
  return [req,...req.history??[]].find(r=>sourceManifest(req.id,r,c.base??req.autonomy.base,c.sources)===c.manifest)
}
export function recordedReview(req:Row,c:Row,runs:ReadonlyMap<string,Row>,items:ReadonlyMap<string,Row>){
  const build=runs.get(c.runId),review=runs.get(c.review?.runId)
  if(!build||!review||build.agentId!==c.byId||review.agentId!==c.review.byId||build.state!=='已完成'||review.state!=='已完成'||
    build.orderId!==req.id||review.orderId!==req.id||build._restoreFrom!==c.restoreFrom||
    build.command!=='workflow.integrate'||review.command!=='workflow.review'||(review._reviewId||c.restoreFrom)&&review._reviewId!==c.runId||
    !distinctBuild(c.code,c.build)||!commitId.safeParse(c.code).success||!c.manifest||!c.sources?.length||!c.evidence?.trim()||
    req.autonomy.source&&!c.review.providerStamp)return false
  if(!c.sources.every((s:Row)=>{
    const original=items.get(s.id)?.rounds?.[s.round-1]
    return original?.round===s.round&&original?.code===s.code&&original?.build===s.build&&
      original?.byId&&original.byId!==review.agentId&&distinctBuild(s.code,s.build)&&commitId.safeParse(s.code).success
  }))return false
  const scope=candidateScope(req,c)
  return !!scope&&allChecksPassed({id:req.id,scopeRevision:scope.scopeRevision,criteria:scope.criteria},c)
}
// All consumers use the same current evidence, operating limits and holds.
export const signoffWait='需求已验收，等待产品负责人复核签收'
export const releasedWait='原需求已上线，保留发布记录'
export function deliveryStatus(ctx:Context,req:Row){
  const candidate=latestCandidate(ctx,req)
  const proof=assurance(ctx,req,candidate)
  const jobs=orderRuns(ctx,req)
  const stop=orderLimit(ctx,req)||(req.hold||req.manualHold?'需求已暂停':
    repeatedCriteria(req.criteria).length?ambiguousTerms:
    req.autonomy.materialIssues?.length?materialWait:
    ctx.data.decisions.some(d=>d.req===req.id&&!d.informational&&d.state==='待决策')?'等待产品决定':
    blockers(ctx,req as Requirement).length?'等待关联阻塞缺陷解除':
    jobs.some(r=>['已暂停','状态未知','已撤销'].includes(r.state)||r.state==='运行中'&&Date.parse(r.expiresAt)<=now(ctx))?'等待核对外部作业':'')
  const reason=stop||(jobs.some(r=>r.state==='运行中')?'仍有执行中的工作':
    !candidate?expiredLocalPreview(ctx,req)?previewRecovery:'缺少有效的组合候选':proof.reason||(!reviewed(ctx,req,candidate)?'缺少同一组合的全部条款、修复和独立回归证据':
    candidate.review.providerStamp!==proof.stamp?'环境凭据已更新，须重新回归':''))
  return {candidate,proof,stop,reason,ready:!reason}
}
// One unread reminder for the PM who opted in, bound to the exact successful
// review. A later build, a revoked role or an expired preview retires it.
export function previewNotice(ctx:Context,req:Row,status?:ReturnType<typeof deliveryStatus>){
  const actor=ctx.actor,order=req.autonomy
  if(!order||order.approvedBy!==actor.id||actor.kind!=='human'||actor.example||actor.disabled||
    !permitsDuty(actor,'accept','pm')||req.acceptance||['已验收','已上线'].includes(req.stage))return
  const latest=order.candidates.at(-1)?.review
  if(!latest?.noticeId||latest.seenAt)return
  const {candidate,ready,proof}=status??deliveryStatus(ctx,req)
  if(!ready||candidate?.review!==latest||!(order.source?proof.preview:candidate.preview)||
    !(Date.parse(order.source?proof.until??'':candidate.expiresAt)>now(ctx)))return
  return {id:latest.noticeId as string,time:latest.time as string}
}
export function stepFor(ctx:Context,w:Work) {
  const {req,item,kind}=w
  if(!req?.autonomy)return
  if(kind==='requirement'){
    if(!req.tasks.length||planGap(req)||coordination(ctx,req))return 'plan'
    if(!composition(ctx,req))return
    if(ctx.rebuildTargets?.has(req.id))return 'integrate'
    const last=latestCandidate(ctx,req)
    return !last?'integrate':!reviewed(ctx,req,last)||req.autonomy.source&&last.review.providerStamp!==assurance(ctx,req,last).stamp?'review':undefined
  }
  if(kind==='task' && item.helper && item.assists?.at(-1)?.newTask&&!item.assists.at(-1).supportTask)return
  if(kind==='task' && item.state==='待协助' && item.helper && item.assists?.at(-1)?.helperId&&!invalidHelper(ctx,w))return 'assist'
}
export function orderRuns(ctx:Context,req:Row){return ctx.data.runs.filter(r=>r.orderId===req.id)}
// A plan is an observation of one scope and repository base. Do not let a
// later split without evidence, or a change of scope, resurrect an older one.
export function currentPlanning(ctx:Context,req:Row){
  if(!req.autonomy)return
  const run=ctx.data.runs.findLast(r=>r.orderId===req.id&&r.step==='plan'&&r.command==='plan'&&r.state==='已完成')
  const last=run?._planning
  if(!last||last.scopeRevision!==(req.scopeRevision??1)||last.base!==req.autonomy.base||last.version!==req.version)return
  const known=new Set(req.tasks.map((t:Row)=>t.id))
  if(!last.taskIds.every((id:string)=>known.has(id)))return
  return {runId:run!.id,revision:last.revision,scopeRevision:last.scopeRevision,evidence:last.evidence,taskIds:last.taskIds}
}
export function independent(ctx:Context,req:Row,profile:Profile|undefined,workspace:string|undefined,work:Work,review:boolean,subject:Row=ctx.actor) {
  const issues=linkedIssues(ctx,req)
  const items:Row[]=review?[...req.tasks,...issues]:work.kind==='bug'?[work.item]:
    [work.item,...issues.filter(issue=>issue.task===work.item.id&&issue.state==='已关闭')]
  if(items.some(t=>samePersonOrIssuer(ctx,t,subject.id,subject.name)))return false
  // Worktree aliases are case insensitive in the resource register. Include
  // manual submissions too, as those need not have a development run.
  const alias=workspace?.normalize().toLowerCase()
  const shared=(value?:string)=>!!alias&&value?.normalize().toLowerCase()===alias
  if(items.some(t=>shared(t.worktree)||t.rounds?.some((d:Row)=>shared(d.manualWorktree))))return false
  return !orderRuns(ctx,req).some(r=>r.action!=='verify' && (review||items.some(t=>t.id===r.workId)) &&
    (r.agentId===subject.id || profile&&r.worker===profile.worker || shared(r.workspace)))
}
// A manual takeover must be completable by its recipient. Check the same
// authors as the actual submission, including linked repairs for auto orders.
export function independentTaskTester(ctx:Context,req:Row,task:Row,person:Row=ctx.actor){
  return req.autonomy
    ? independent(ctx,req,undefined,undefined,{kind:'task',req,item:task,task},false,person)
    : !samePersonOrIssuer(ctx,task,person.id,person.name)
}
export function canAggregate(ctx:Context,req:Row,action:'plan'|'verify'|'maintain',agentId=ctx.actor.id,environment?:string) {
  return !!aggregateGrant(ctx,req,action,agentId,environment)
}
// A delegated approval must not outlast an earlier limit on a contributing task or fix.
export function aggregateGrant(ctx:Context,req:Row,action:'plan'|'verify'|'maintain',agentId:string,environment?:string) {
  const resolve=policyForWork(ctx,policy(ctx))
  let until=Infinity
  function visible(w:Work){
    const rules=resolve(w,environment)
    if(rules.expiresAt)until=Math.min(until,Date.parse(rules.expiresAt))
    return rules.mode==='auto' && !rules.paused && inScope(w,rules) && permits(rules,agentId,action)
  }
  const allowed=req.tasks.every((item:Row)=>visible({kind:'task',req,item,task:item})) &&
    linkedIssues(ctx,req).every(item=>visible({kind:'bug',req,item,task:req.tasks.find((t:Row)=>t.id===item.task)}))
  return allowed?{until}:undefined
}
export function orderBlock(ctx:Context,w:Work,action:string) {
  const req=w.req
  if(!req?.autonomy)return ''
  const rebuild=ctx.rebuildTargets?.has(req.id)
  if(rebuild&&(w.kind!=='requirement'||action!=='plan'||stepFor(ctx,w)!=='integrate'))return rebuilding
  if(!rebuild&&ctx.unavailableTargets?.has(req.id))return registrationWait
  if(!req.version || !versionOpen(ctx,req.version) || req.hold || req.manualHold || req.state!=='已排期')return '需求或版本未开放'
  const last=req.autonomy.candidates.at(-1)
  if(last&&unresolvedIntents(last,req.autonomy.environment).length&&last.manifest!==composition(ctx,req)?.manifest)return pendingDelivery
  if(last&&unsettledRollout(last))return pendingRollout
  if(!req.desc?.trim()||!req.criteria?.length||!req.ends?.length)return missingInputs
  if(repeatedCriteria(req.criteria).length)return ambiguousTerms
  if(req.autonomy.materialIssues?.length)return materialWait
  if(w.kind==='task'){
    if(planGap(req))return waitingForPlan
    if(action==='develop'&&coordination(ctx,req)?.task===w.item.id)return adjustingPlan
  }
  if(ctx.actor.kind==='agent' && w.kind==='requirement' && req.tasks.length && !canAggregate(ctx,req,action==='verify'?'verify':'plan'))return '缺少组合所需的分项授权'
  if(w.kind==='requirement'&&action==='plan'){
    const prior=expiredLocalPreview(ctx,req)
    if(prior&&!sealedIntegration(ctx,req,prior))return missingIntegration
  }
  if(req.autonomy.source&&w.kind==='requirement'&&action==='verify'){
    const reason=assurance(ctx,req,latestCandidate(ctx,req)).reason
    if(reason)return reason
  }
  return orderLimit(ctx,req)
}
export function orderLimit(ctx:Context,req:Row){
  const runs=orderRuns(ctx,req),budget=req.autonomy.budget
  if(runs.some(r=>r.metered&&r.state!=='运行中'&&!r.settledAt))return pendingSettlement
  if(budget){
    if(runs.some(r=>r.cost==null?r.state!=='运行中':r.costUnit!==budget.unit))return pendingCost
    if(sumReported(runs.map(r=>r.cost??0))>=budget.limit)return budgetExhausted
  }
  const rules=policy(ctx),l=rules.orderLimits
  const consumed=orderConsumption(runs,req,now(ctx))
  const stop=cumulativeStop(rules,consumed)
  if(stop)return stop
  if(l?.maxFailures!=null||l?.maxRework!=null){
    if(consumed.failures>(l.maxFailures??rules.maxRetries))return '整单执行失败次数超限，等待人工核对'
    if(consumed.rework>(l.maxRework??rules.maxRetries))return '整单质量返工次数超限，等待人工核对'
  }else if(consumed.failures+consumed.rework>rules.maxRetries)return '整单返工次数超限，等待人工核对'
  return ''
}
// These are hardware and client requirements only. Both the advisory preview
// and the transactional claim check the same profile against the actual step.
// While a verified rebuild is awaiting pickup, both the coordinator and its
// independent reviewer must match the new base. Leave the saved order alone.
export function executionOrder(ctx:Context,req:Row){
  const target=ctx.rebuildTargets?.get(req.id)
  return target?{...req.autonomy,base:target.base}:req.autonomy
}
export function profileReason(ctx:Context,a:Row,profile:Profile,step:string,ends:string[],unit?:string,action='develop'){
  if(!profile.steps.includes(step as Profile['steps'][number]))return '执行端未就绪于当前步骤'
  if(step==='assist'&&profile.assistAction&&profile.assistAction!==action)return '执行端未启用本类协助'
  if(a.repository!==profile.repository||a.environment!==profile.environment)return '仓库或环境不匹配'
  if(a.base&&a.base!==profile.base)return '执行基线已变化'
  // Only integration and final review consume the hosted target. A matching
  // local Git checkout cannot prove the runner knows which branch to use.
  if(a.source&&(step==='integrate'||step==='review')){
    const target=profile.hosted
    if(!target)return '执行端尚未确认托管仓和目标分支'
    if(target.project!==ctx.projectId||target.provider!==a.source.provider||target.target!==a.source.target)
      return '执行端的托管项目、来源或目标分支不匹配'
    if(!(Date.parse(target.expiresAt)>now(ctx)))return '执行端的托管仓登记已到期'
  }
  if((step==='verify'||step==='review') && a.browser && !profile.browser)return '验证需要浏览器'
  if(unit!=null && !profile.metered)return '当前执行端不支持实际费用计量'
  if(unit&&profile.costUnit&&unit!==profile.costUnit)return '本机计量单位与获准费用单位不一致'
  if(step!=='assist' && !ends.every(e=>profile.ends.includes(e)))return '涉及端不匹配'
  return ''
}
export const workerOccupied='执行端或工作区正在使用'
export const workerUnresolved='执行端或工作区仍有待核对的作业'
export function runOccupancy(r:Row,time:number){
  if(r.state==='运行中'&&Date.parse(r.expiresAt)>time)return workerOccupied
  if(['运行中','已暂停','已撤销','状态未知'].includes(r.state))return workerUnresolved
}
// Removing a lease never stops an external process. Keep its machine and
// workspace reserved until takeover or a checked handback, even on another order.
function occupancy(ctx:Context,worker:string,workspace?:string){
  const time=now(ctx)
  let busy=false
  for(const r of ctx.data.runs){
    if(r.worker!==worker&&(!workspace||r.workspace!==workspace))continue
    const reason=runOccupancy(r,time)
    if(reason===workerUnresolved)return reason
    if(reason)busy=true
  }
  return busy?workerOccupied:''
}
export function workerReason(ctx:Context,w:Work & {action:string},p:Row,inspecting?:Row) {
  const req=w.req,profile:Profile=p.profile
  const limit=policyForWork(ctx,policy(ctx))(w)
  const unavailable=allocationReason(ctx,w,limit,p.resources)
  if(unavailable)return unavailable
  const unit=req?.autonomy?.budget?.unit||(limit.maxCost!=null?limit.costUnit:undefined)
  if(profile?.metered&&unit&&profile.costUnit&&unit!==profile.costUnit)return '本机计量单位与获准费用单位不一致'
  if(req?.autonomy?.budget&&limit.maxCost!=null&&unit!==limit.costUnit)return '整单与单轮费用单位不一致'
  if(profile?.routine||w.kind==='maintenance'&&w.item.routine){
    const target=w.item.routine
    if(!target||w.kind!=='maintenance'||!profile?.routine||profile.client!=='routine-worker'||profile.steps.length!==1||
        !profile.steps.includes('maintain')||profile.routine.ruleId!==w.item.ruleId||target.agentId!==(inspecting??ctx.actor).id||
        limit.mode!=='auto'||!inspecting&&!p.workspace)return '仅已登记的周期维护端可领取对应规则'
    if(profile.routine.repair&&!target.repair)return '本期只允许检查，请关闭执行端的修复选项'
    if(profile.metered||unit!=null)return '周期维护端未接入实际费用计量'
    const mismatch=profileReason(ctx,target,profile,'maintain',[w.item.end])
    if(mismatch)return mismatch
    return occupancy(ctx,profile.worker,p.workspace)
  }
  if(w.kind==='maintenance'&&w.item.incident){
    const i=w.item.incident
    if(!profile||!inspecting&&!p.workspace||!profile.steps.includes('maintain')||i.repository!==profile.repository||i.environment!==profile.environment||
       i.base!==profile.base||!i.ends?.every((e:string)=>profile.ends.includes(e)))return '执行端与监控来源或运行环境不匹配'
    if(limit.maxCost!=null&&!profile.metered)return '当前执行端不支持实际费用计量'
    return occupancy(ctx,profile.worker,p.workspace)
  }
  // Workers bound to an isolated repository cannot accidentally execute unrelated work.
  if(!req?.autonomy)return profile?'普通工作使用原领取入口':''
  const a=req.autonomy,step=w.kind==='requirement' && w.action==='develop'?'develop':stepFor(ctx,w)??w.action
  if(!profile||!inspecting&&!p.workspace)return '请提供自主执行能力和独立工作区'
  const pending=step==='develop'&&pendingWorktree(ctx,w)
  if(pending&&(!profile.waitDraft||profile.worker!==pending.worker||(inspecting??ctx.actor).id!==pending.agentId))
    return '原开发端有未交付草稿，等待原端恢复或核对后接管'
  const prior=(w as Partial<Candidate>).last
  if(prior?.state==='已失败'&&prior.transient&&!prior.alternate&&prior.worker!==profile.worker)return '等待原执行实例恢复或核对后交回'
  const gap=profileReason(ctx,executionOrder(ctx,req),profile,step,w.task?[w.task.end]:req.ends,unit,w.action)
  if(gap)return gap
  if(step==='integrate'&&!profile.previewRestore&&expiredLocalPreview(ctx,req))return '请使用支持原构建预览恢复的集成端'
  if(step==='develop'&&w.kind==='task'){
    const preferred=supportRecipient(req,w.item),id=(inspecting??ctx.actor).id
    if(preferred){
      const fallback=supportAssignment(ctx,req,w.item,id)
      if(!fallback)return '等待指定执行端接办协助'
      const {limits}=fallback
      const replyUnit=a.budget?.unit??(limits.maxCost!=null?limits.costUnit:undefined)
      if(preferred!==id&&(profileReason(ctx,a,profile,'assist',[],replyUnit)||a.budget&&limits.maxCost!=null&&replyUnit!==limits.costUnit))
        return '替补端须能在原任务交回协助结果'
    }
  }
  const formats=req.autonomy.documents??[...new Set<string>([...req.attachments??[],...req.prototypes??[]].map(f=>documentFormat(f.mime)).filter((v):v is string=>!!v))]
  if(formats.some((format:string)=>!profile.documents?.some(f=>f===format)))return '等待具备文档读取能力的执行端 · '+formats.join('、').toUpperCase()
  if(w.action==='verify' && !independent(ctx,req,profile,p.workspace,w,step==='review',inspecting))return '缺少独立验证资格'
  return occupancy(ctx,profile.worker,p.workspace)
}
export function orderMetadata(ctx:Context,w:Work,profile:Profile,action:string){
  if(w.kind==='maintenance'&&w.item.routine&&profile?.routine)return {routineId:w.item.ruleId,worker:profile.worker,step:'maintain',
    client:profile.client,clientVersion:profile.clientVersion,repairAllowed:!!w.item.routine.repair&&profile.routine.repair}
  if(w.kind==='maintenance'&&w.item.incident&&profile)return {incidentId:w.item.id,worker:profile.worker,step:'maintain',
    client:profile.client,clientVersion:profile.clientVersion}
  const req=w.req
  if(!req?.autonomy)return {}
  const rebuild=ctx.rebuildTargets?.get(req.id)
  if(rebuild){
    const candidate=req.autonomy.candidates.at(-1)
    if(w.kind!=='requirement'||action!=='plan'||stepFor(ctx,w)!=='integrate'||profile.base!==rebuild.base||
      candidate?.runId!==rebuild.runId)conflict('须按重新核对的基线领取集成任务')
    candidate.superseded={at:ctx.now,eventId:rebuild.eventId,base:candidate.base,newBase:rebuild.base}
    req.autonomy.base=req.autonomy.source.base=rebuild.base
    ctx.rebuildTargets!.delete(req.id)
    ctx.unavailableTargets?.delete(req.id)
    record(ctx,req as Requirement,'workflow.rebuild','已核对新的目标基线，重建组合候选')
  }
  req.autonomy.base??=profile.base
  const budget=req.autonomy.budget
  const remaining=budget&&sumReported([budget.limit,...orderRuns(ctx,req).map(r=>-(r.cost??0))])
  const limit=policyForWork(ctx,policy(ctx))(w)
  if(budget && limit.maxCost!=null && budget.unit!==limit.costUnit) conflict('整单与单轮费用单位不一致')
  const step=stepFor(ctx,w)??action
  const restore=step==='integrate'&&expiredLocalPreview(ctx,req)
  if(restore&&(!profile.previewRestore||!sealedIntegration(ctx,req,restore)))conflict(missingIntegration)
  const pending=step==='develop'&&pendingWorktree(ctx,w)
  if(pending&&(!profile.waitDraft||profile.worker!==pending.worker||pending.agentId!==ctx.actor.id))conflict('等待核对原开发端草稿')
  return {orderId:req.id,worker:profile.worker,step,
    ...(restore&&{_restoreFrom:restore.runId}),
    ...(profile.waitDraft&&step==='develop'&&{_waitEnabled:true}),
    ...(pending&&{_resumeWait:{id:pending.id,digest:pending._waitDigest,round:pending.round}}),
    _scopeRevision:req.scopeRevision??1,_version:req.version,_base:req.autonomy.base,
    ...(w.kind==='requirement'&&action==='verify'&&{_reviewId:latestCandidate(ctx,req)?.runId}),
    ...(profile.client&&{client:profile.client,clientVersion:profile.clientVersion}),
    ...(req.autonomy.source&&w.kind==='requirement'&&action==='verify'&&{providerStamp:assurance(ctx,req,latestCandidate(ctx,req)).stamp}),
    ...(budget&&{maxCost:Math.min(remaining!,limit.maxCost??Infinity),costUnit:budget.unit})}
}

// A failed merge or build has no candidate. Only the holder of the current
// integration lease may route this exact combination back to one of its sources.
export function returnIntegration(ctx:Context,w:Work,run:Row,p:Row,maxRetries:number){
  const req=w.req as Requirement
  if(!req?.autonomy || w.kind!=='requirement'||run.step!=='integrate'||run.action!=='plan'||run._restoreFrom||
    !['compile','test','conflict'].includes(p.category))deny('仅限本轮组合失败后退回来源任务')
  const inputs=composition(ctx,req)
  const task=req.tasks.find(t=>t.id===p.rework.task)
  if(!task || !inputs || inputs.manifest!==p.rework.manifest)conflict('组合或返工对象已经变化')
  const rejections=run.rejections+1
  const exceeded=rejections>maxRetries
  // Reproduce a conflict from the exact, already verified inputs. An adapter
  // cannot inject another repository, commit or work item into the retry.
  const before=inputs.sources.slice(0,inputs.sources.findIndex(s=>s.kind==='task' && s.id===task.id))
  task.state='待返工'
  reviewImpact(ctx,req,[task],'组合失败，等待前置返工')
  saveTask(ctx,req,task,'workflow.rework','组合失败 · '+p.reason.slice(0,200))
  return change(ctx,'automation.fail',run,{state:exceeded?'已失败':'已完成',category:p.category,reason:p.reason,
    rejections,outcome:'驳回',resultId:task.id,manifest:inputs.manifest,workRevision:req.revision,retryAt:'',
    ...(p.category==='conflict'&&{_mergeSources:before})})
}

export function workflowResult(ctx:Context,work:Work,run:Row,command:string,p:Row) {
  const req=work.req as Requirement
  if(!req?.autonomy || work.kind!=='requirement' || req.id!==p.id || run.orderId!==req.id)deny()
  contentRevision(req,p.revision)
  const inputs=composition(ctx,req)
  if(!inputs || p.manifest!==inputs.manifest)conflict('组合来源已变化，请重新核对所有任务和修复')
  const step=stepFor(ctx,work)
  if(step!==run.step) conflict('候选状态已变化')
  if(command==='workflow.integrate' && step==='integrate' && run.action==='plan'){
    const url=new URL(p.preview)
    if(!distinctBuild(p.code,p.build))invalid('请分别提交组合源码和实际构建标识')
    if((url.protocol!=='https:' && !(url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash ||
      !(Date.parse(p.expiresAt)>now(ctx)))invalid('须提供无凭据且未过期的体验入口')
    if(req.autonomy.candidates.some(c=>c.build===p.build && (c.code!==p.code || c.manifest!==p.manifest))) conflict('构建标识已关联其他组合')
    if(inputs.sources.some(s=>s.kind==='bug') && inputs.sources.some(s=>s.kind==='task'&&s.code===p.code)
        && inputs.sources.some(s=>s.kind==='bug'&&s.code!==p.code))conflict('不能以原任务提交替代含修复的集成候选')
    const artifactDigest=p.artifactDigest??p.build
    if(req.autonomy.source&&!/^[0-9a-f]{64}$/.test(artifactDigest))invalid('托管候选须核对产物摘要')
    const restore=expiredLocalPreview(ctx,req)
    if(p.restoreFrom!==run._restoreFrom||run._restoreFrom!==restore?.runId)conflict('须按原集成运行恢复预览，请核对领取结果')
    if(restore){
      if(!sealedIntegration(ctx,req,restore)||restore.code!==p.code||restore.build!==p.build||artifactDigest!==restore.build||
        restore.manifest!==p.manifest)conflict('预览恢复只能使用原提交、原清单和原构建')
      const key=localPreviewKey(p.preview)
      if(!key||req.autonomy.candidates.some(c=>localPreviewKey(c.preview)===key))conflict('恢复预览须提供全新的本机站点地址')
    }
    const prior=req.autonomy.candidates.at(-1)
    const removed=prior&&removedPreview(ctx,req,prior)
    if(prior&&removed)prior.superseded={at:ctx.now,eventId:removed.eventId,base:prior.base,reason:'预览已移除'}
    req.autonomy.candidates.push({...inputs,code:p.code,build:p.build,preview:p.preview,expiresAt:p.expiresAt,
      ...(req.autonomy.source&&{artifactDigest,base:req.autonomy.base}),
      ...(restore&&{restoreFrom:restore.runId}),evidence:p.evidence,risk:restore?restore.risk:p.risk,byId:ctx.actor.id,time:ctx.now,runId:run.id})
    record(ctx,req,command,(restore?'已从原构建恢复预览':'生成组合候选')+'，等待独立回归 · '+p.build)
  }else if(command==='workflow.review' && step==='review' && run.action==='verify'){
    const candidate=latestCandidate(ctx,req)
    if(!candidate || candidate.build!==p.build || candidate.code!==p.code || candidate.byId===ctx.actor.id ||
      (run._reviewId||candidate.restoreFrom)&&candidate.runId!==run._reviewId) conflict('候选与当前验证不符')
    const terms=clauses(req)
    if(p.checks.length!==terms.length || !terms.every((t:Row)=>p.checks.some((c:Row)=>c.id===t.id)))conflict('须逐项核对全部父条款，未测不能通过')
    const failed=p.checks.filter((c:Row)=>!c.pass)
    const proof=assurance(ctx,req,candidate)
    if(proof.reason||proof.stamp!==run.providerStamp||p.providerStamp!==proof.stamp)conflict('受测环境或审查凭据已变化，请重新读取当前候选')
    if(candidate.review)(candidate.reviewHistory??=[]).push(candidate.review)
    candidate.review={checks:p.checks,byId:ctx.actor.id,runId:run.id,time:ctx.now,pass:!failed.length,
      ...(!failed.length&&{noticeId:uid()}),
      ...(proof.stamp&&{providerStamp:proof.stamp})}
    if(failed.length){
      const task=req.tasks.find(t=>t.id===p.returnTo)
      if(!task || !failed.some((f:Row)=>task.direct||task.criteria?.includes(terms.find((t:Row)=>t.id===f.id).text)))invalid('请指定与失败条款相关的返工任务')
      candidate.rejected=true
      task.state='待返工'
      reviewImpact(ctx,req,[task],'组合回归未通过，等待前置返工')
      saveTask(ctx,req,task,'workflow.rework','组合回归未通过 · '+failed[0].evidence.slice(0,200))
    }else record(ctx,req,command,'组合回归通过，等待产品验收 · '+p.build)
  }else deny('动作与本轮工作不符')
  return {id:req.id,revision:req.revision,build:p.build}
}
// Only submissions count on ordinary requirements. Delegating to distinct
// implementers does not disqualify the PM who granted their access.
export function signingConflict(ctx:Context,req:Row,issues:Row[]){
  const {id,name}=ctx.actor
  const issuer=ctx.actor.kind==='agent'?ctx.data.agents.find(a=>a.id===id):undefined
  const participated=(item:Row)=>contributed(item.rounds,name,id,issuer?.issuedBy,issuer?.issuedByName)||
    !!req.autonomy&&item.owner===name&&!!item.claimedAt
  return req.tasks.some(participated)||issues.some(item=>(req.autonomy||item.state==='已关闭')&&participated(item))||
    !!req.autonomy&&(ctx.actor.kind!=='human'||orderRuns(ctx,req).some(r=>r.agentId===id))
}
export function requireCandidate(ctx:Context,req:Requirement){
  const issues=linkedIssues(ctx,req)
  if(signingConflict(ctx,req,issues))deny('须由未参与实现和修复的产品负责人签收')
  if(issues.some(item=>item.state==='已关闭'&&repairConflict(item)))conflict('关联缺陷的复测人参与过修复，请重开后独立复测')
  if(!req.autonomy)return
  const {candidate,proof,reason}=deliveryStatus(ctx,req)
  if(reason||!candidate)conflict(reason||'缺少组合候选')
  return {candidate:candidate.code,candidateBuild:candidate.build,manifest:candidate.manifest,reviewRun:candidate.review.runId,
    ...(proof.stamp&&{providerStamp:proof.stamp})}
}

// A PM can see gaps before opting in. This projection cannot reserve work or
// guarantee that a connected client has the tools or capacity to run it.
export function orderReadiness(ctx:Context,req?:Row){
  const project=policy(ctx)
  const limits=req?policyForWork(ctx,project)({kind:'requirement',item:req,req}):project
  const agents=ctx.data.agents.map(a=>activeAgent(ctx,a.id)).filter((a):a is Row=>!!a)
  const roles=['develop','verify','plan'] as const
  const forRole=(role:typeof roles[number])=>agents.filter(a=>a.capabilities.includes(role)&&permits(limits,a.id,role))
  const missing=roles.filter(role=>!forRole(role).length)
  const unseen=roles.filter(role=>!missing.includes(role)&&!forRole(role).some(a=>
    ['daemon','scheduled'].includes(a.clientMode)&&Date.parse(a.lastSeen)>now(ctx)-120000))
  const independent=forRole('verify').some(qa=>['develop','plan'].every(role=>forRole(role as 'develop'|'plan').some(a=>a.id!==qa.id)))
  return {missing,unseen,independent}
}
const steps={plan:'协调端拆分或补齐条款',develop:'研发端提交交付',assist:'指定协助端交回结果',fix:'修复端提交修复',
  verify:'独立测试端复验',integrate:'协调端构建组合版本',review:'独立测试端回归组合版本',maintain:'维护端处理'}
const runnerRecovery={offline:'启动获授权的常驻执行端，完成预检后自动取活',check:'修复执行端预检问题，重新就绪后自动取活',
  profile:'核对执行端与本步骤的要求，匹配后自动取活',busy:'等待执行端空闲后自动取活'}
// Queue entries are computed from business facts on every read and claim. An
// absent integration or retest therefore needs no second ticket or write path.
export function followUp(ctx:Context,c:Candidate,reason:string){
  const step=c.kind==='requirement'&&c.action==='develop'?'develop':stepFor(ctx,c)??c.action
  const run=c.last
  const live=run?.state==='运行中' && Date.parse(run.expiresAt)>now(ctx)
  const replacement=awaitingReplacement(reason)
  const unresolved=!!run&&(['已撤销','状态未知','已暂停'].includes(run.state)||run.state==='运行中'&&!live||run.state==='已失败'&&!run.retryAt&&!replacement)
  const retryAt=run?.retryAt&&Date.parse(run.retryAt)>now(ctx)?run.retryAt:c.autoAfter
  const decision=reason==='等待产品决定'
  const materials=reason===materialWait||replacement
  const scopeIssue=reason===ambiguousTerms||reason===missingInputs
  const planning=awaitsPlanning(reason)
  const dependency=awaitsDependency(reason)
  const awaitingHelp=reason===pendingSupport
  const subject=c.task?.id??c.item.id
  const pending=decision&&ctx.data.decisions.find(d=>d.req===c.req?.id&&!d.informational&&d.state==='待决策'&&
    (!d.task&&!d.tasks?.length||d.task===subject||d.tasks?.includes(subject)))
  const condition=live?'核对进度和执行权，未交回前不另派':replacement?'保存后按最新授权和限额重新检查，重新领取时读取全部原件':
    materials?'在原需求中补齐材料，保存后自动重新检查':
    scopeIssue?'在原需求核对说明、涉及端和每条验收结果，保存后重新检查':decision?'产品负责人答复后重新检查其余阻塞':
    retryAt?'到期后重新核对领取资格':reason.includes('人工核对')||reason.includes('人工处理')?'核清原作业、现场与回执后接管或交回':
    reason||'按原工作项和当前授权领取'
  // A stalled lease remains exclusive. A reminder never extends or replaces it.
  const eligible=readySince(c,c.action)
  const anchor=live?run!.lastProgressAt??run!.startedAt:retryAt||eligible||run?.retryAt||run?.endedAt||c.item.updated||c.req?.autonomy?.approvedAt
  const window=(c.rules.orderLimits?.stallMinutes??c.rules.maxMinutes)*60000
  const first=Date.parse(anchor)+window
  const stalled=Number.isFinite(first)&&first<=now(ctx)
  const escalated=stalled&&now(ctx)>=first+window
  const due=live?Math.min(Date.parse(run!.deadline),first):first
  const reviewAt=live?new Date(Math.min(Date.parse(run!.expiresAt),due)).toISOString():retryAt||pending?.dueAt
  const waiting=!live&&!unresolved&&!c.reason&&!retryAt?c.runnerWait:undefined
  const recovery=orderFollowUp(reason||c.availability||'')
  // A completed sign-off cannot be undone by a repair agent. This queue
  // entry is informational and must not cause a timed retry or escalation.
  if(!live&&!unresolved&&(reason===signoffWait||reason===releasedWait)){
    const released=reason===releasedWait
    return {step,anchor,recipient:released?'发布负责人':'产品负责人',reviewAt:undefined,escalateAt:undefined,
      next:released?'从原缺陷核对修复和再次发布安排':'产品负责人复核原签收',
      condition:released?'保留已上线版本，按新构建独立复测':'如需修复或重新交付，先在需求详情撤回验收'}
  }
  const next=unresolved?'核清原作业、现场与回执后接管或交回':recovery?recovery:
    !live&&retryAt&&(!c.reason||reason==='故障退避中')?'到期后重新核对自动领取条件':
    slotWait(reason)?'等待在途作业交回后重新核对容量':
    reason===exclusiveWait?'核清在途作业并释放独占资源后重新检查':
    reason&&reason===ctx.inspection?.reason?'停止本次取活，核对原作业和执行端登记':
    !reason&&ctx.inspection?.instanceRequired?'请由已登记的执行端携带当前实例号领取':
    reason==='人工已接管'?'接管人继续处理，或核清现场后交回队列':
    replacement?reason===unreadMedia?'在原缺陷更换复现材料':'在原需求更换不可读的附件或原型':materials?'产品负责人补齐需求材料':
    scopeIssue?reason===ambiguousTerms?'产品负责人区分同名验收条款':'产品负责人补齐执行依据':
    planning?reason===waitingForPlan?'协调端补齐涉及端和验收条款':'协调端调整技术计划':
    dependency?'前置任务复验通过后再核对领取条件':awaitingHelp?'协助任务通过复验后再交回结果':
    decision?'产品负责人答复待决定事项':waiting?runnerRecovery[waiting]:
    !live&&c.rules.mode==='mixed'&&!c.reason?'按编号核对并领取该项':
    !live&&c.reason?'解除当前限制后重新核对领取资格':
    step==='integrate'&&c.req&&expiredLocalPreview(ctx,c.req)?'协调端核对封存件，恢复原构建的体验入口':steps[step]
  const recipient=unresolved||recovery?'自动化管理者':reason===unreadMedia?'缺陷提报人或测试负责人':decision||materials||scopeIssue?'产品负责人':escalated||waiting&&waiting!=='busy'||
    !planning&&!dependency&&!awaitingHelp&&!reason.includes('协调负责人')&&(run?.state==='已失败'||c.eligibleCount===0&&reason&&!live)?'自动化管理者':'协调负责人'
  return {step,next,condition,reviewAt,anchor,escalateAt:pending?.dueAt||(Number.isFinite(due)?new Date(due).toISOString():undefined),recipient}
}
// Computed on the detached human view. An online heartbeat alone is not proof of readiness.
export function orderSummary(ctx:Context,req:Row,queue:Candidate[],status=deliveryStatus(ctx,req),recheck=false){
  const {candidate,proof,stop,ready,reason:missingProof}=status
  const planning=currentPlanning(ctx,req)
  const entries=queue.filter(c=>c.req?.id===req.id)
  const deferred=downstreamWaits(entries)
  if(deferred.size)entries.sort((a,b)=>Number(deferred.has(a))-Number(deferred.has(b)))
  const jobs=orderRuns(ctx,req)
  const consumption=orderConsumption(jobs,req,now(ctx))
  const active=jobs.filter(r=>r.state==='运行中'&&Date.parse(r.expiresAt)>now(ctx))
  const open=entries.find(c=>!c.reason)
  const reason=entries.find(c=>c.reason)?.reason
  const waiting=jobs.findLast(r=>['已暂停','状态未知','已撤销'].includes(r.state))
  const {missing,independent}=orderReadiness(ctx,req)
  const stopped=entries.find(c=>c.last?.state==='已失败' && !c.last.retryAt)?.last
  const notice=stopped?{workId:stopped.workId,reason:stopped.reason,runId:stopped.id}:undefined
  const recovering=!candidate&&expiredLocalPreview(ctx,req)
  // Present the same recovery stage to an approver without queue access.
  // A policy/expense hold or an incomplete record must keep its real reason.
  const restored=candidate?.restoreFrom&&!candidate.review
  const state=req.acceptance||recheck?(!recheck && candidate && ready && signedCandidate(req.acceptance,candidate)?'已签收':'签收依据已变化，等待复核'):ready?'技术交付完成，等待产品验收':stop?stop:
    active.length?recovering&&active.some(r=>r._restoreFrom)?'正在从原构建恢复预览':
      restored&&active.some(r=>r.step==='review'&&r._reviewId===candidate.runId)?'原构建预览已恢复，正在独立回归':'执行中':
    recovering&&open?previewRecovery:
    restored&&open?.kind==='requirement'&&open.action==='verify'?'原构建预览已恢复，待独立回归'+(open.availability?' · '+open.availability:''):
    open?open.availability||'等待匹配的执行端':reason||waiting?.reason||missingProof||'等待协调核对'
  const pending=entries.map(c=>({id:c.item.id,eligible:c.eligibleCount,reason:c.reason||c.availability,
    ...followUp(ctx,c,c.reason||c.availability||''),...(deferred.has(c)&&{waitingUpstream:true,escalateAt:undefined})}))
  if(!pending.length&&!ready&&!req.acceptance){
    // An incomplete or historical record is never synthesized into a pass.
    const recovery=orderFollowUp(state)
    pending.push({id:req.id,eligible:0,reason:state,step:'plan',next:recovery??'核对缺少的交付或复验依据',
      condition:recovery?state:'补齐可核对的原始证据后重新检查',recipient:recovery?'自动化管理者':'协调负责人',anchor:req.updated,reviewAt:req.updated,escalateAt:req.updated})
  }
  const budget=req.autonomy.budget
  const costKnown=budget&&jobs.every(r=>r.cost!=null&&r.costUnit===budget.unit&&(!r.metered||r.settledAt))
  const cleanup=req.autonomy.candidates.flatMap((c:Row)=>c.providerFacts?.filter((e:Row)=>e.kind==='cleanup')
    .map((e:Row)=>({at:e.at,build:c.build,deployment:e.deployment,outcome:e.outcome,evidence:e.evidence}))??[])
  const request=coordination(ctx,req)
  return {state,missing,independent,notice,pending,consumption,previewNotice:previewNotice(ctx,req,status),...(request&&{coordination:request}),
    ...(req.autonomy.candidates.length&&(req.autonomy.candidates.length>1||!candidate||candidate.reviewHistory?.length)&&{hasReviewHistory:true}),
    ...(req.autonomy.intake&&{intake:{at:req.autonomy.approvedAt,detail:req.autonomy.intake}}),
    materialIssues:req.autonomy.materialIssues,
    repairRoute:req.autonomy.repairRoutes?.at(-1),adjustments:req.autonomy.adjustments?.slice(-12),repository:req.autonomy.repository,environment:req.autonomy.environment,production:req.autonomy.source?.production,
    provider:req.autonomy.source?.provider,target:req.autonomy.source?.target,
    ...(req.autonomy.source&&req.autonomy.candidates.some((c:Row)=>c.providerFacts?.length)&&{hasHostedRecords:true}),
    ...(cleanup.length&&{cleanup:cleanup.slice(-10)}),
    ...(budget&&{budget:{...budget,actual:costKnown?sumReported(jobs.map(r=>r.cost)):null,history:req.autonomy.budgetHistory??[]}}),
    ...(planning&&{planning}),coverage:coverage(req),uncovered:uncovered(req).map((c:Row)=>c.id),active:active.length,
    ...(candidate&&{hosted:hostedHistory(req,candidate),hostedWait:proof.reason,
      sources:candidate.sources.map((s:Row)=>{
        const item=(s.kind==='task'?req.tasks:ctx.data.bugs).find((row:Row)=>row.id===s.id)
        const round=item?.rounds?.at(-1)
        return {kind:s.kind,id:s.id,title:item?.title,code:s.code,build:s.build,round:s.round,tester:round?.tester,verdict:round?.verdict}
      }),build:candidate.build,code:candidate.code,manifest:candidate.manifest,providerStamp:proof.stamp,
      preview:req.autonomy.source?proof.preview:candidate.preview,expiresAt:req.autonomy.source?proof.until:candidate.expiresAt,
      verified:ready,risk:candidate.risk,evidence:candidate.evidence,
      ...(candidate.restoreFrom&&{previewRestored:true}),...(ready&&{reviewRun:candidate.review.runId}),
      results:candidate.review?.checks.map((result:Row)=>({...result,term:clauses(req).find((term:Row)=>term.id===result.id)?.text})),
      checks:candidate.review?.checks?.length??0,repairs:candidate.sources.filter((s:Row)=>s.kind==='bug').length})}
}
