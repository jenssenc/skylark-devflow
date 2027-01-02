import { createHash } from 'node:crypto'
import type { Context } from '../core.ts'
import type { Row } from './queue.ts'
import { deliveryIdentityConflict,reservationTime,type ProviderEvent } from './provider.ts'
export type DeliveryAction='pr'|'build'|'deployment'
type ApprovalBasis={author:string,reviews:Pick<Extract<ProviderEvent,{kind:'review'}>,'reviewer'|'reviewId'|'verdict'>[],
  ci:Pick<Extract<ProviderEvent,{kind:'build'}>,'pipeline'|'operationId'|'at'>&{requiredChecks:string[]}}
type Proof={reason:string,stamp?:string,preview?:string,until?:string,next?:DeliveryAction,basis?:ApprovalBasis}

// A blocked review describes a prerequisite. Its reminder cannot issue a
// delivery action or ask QA to run before the upstream evidence is current.
const waits={
  paused:['已暂停新的托管交付和上线','请管理者在需求的「单项限制」中核对风险，已有操作仍按原号查回'],
  registration:['托管基线、环境或必需检查已变化，等待核对登记','核对仓库、分支、环境、必需检查及登记有效期，匹配后重新检查'],
  unknown:['外部动作结果未核清，暂停推进','按原操作号查回上游结果，未核清前不得重试'],
  identity:['同一交付操作出现多个外部编号，暂停推进','按原操作号核对每次回执和上游记录，不得以最后一次回执覆盖冲突'],
  receipt:['等待原交付操作号的上游回执','按原操作号核对交付结果，不重复发起'],
  pr:['等待托管仓库核实合并候选','由受托交付端核对当前合并请求和来源提交'],
  base:['目标基线、来源提交或产物已变化，须重新集成','核对目标分支和当前提交，按已登记基线重新集成'],
  mismatch:['审查依据与当前合并请求不一致','核对当前合并请求及提交对应的审查记录'],
  changes:['代码审查仍有阻塞意见','处理阻塞意见并重新读取当前提交的审查结果'],
  withdrawn:['原审查批准已失效，等待当前提交的非作者复审','由非作者重新审查当前提交'],
  build:['等待托管构建和检查','由受托交付端核对当前提交的构建与必需检查'],
  approval:['需要当前提交的非作者批准','由非作者审查当前提交'],
  checks:['等待同一组合的全部必需检查和产物摘要','核对同一提交的流水线、必需检查和产物摘要'],
  deployment:['等待目标环境部署及健康回读','由受托交付端核对部署、运行版本和健康检查结果'],
  health:['部署、运行版本或健康回读不一致','核对部署对应的运行版本和健康结果，恢复一致后再回归'],
  expired:['运行环境回读已过期，等待重新核实','重新读取原部署的运行版本、健康结果和有效期'],
} as const
export const registrationWait=waits.registration[0]
export function deliveryHold(ctx:Context,req:Row){
  return ctx.data.itemPolicies?.some((p:Row)=>p.kind==='requirement'&&p.id===req.id&&p.pauseDelivery)?waits.paused[0]:undefined
}
const recoveryByReason=new Map<string,string>(Object.values(waits))
export const hostedFollowUp=(reason:string)=>recoveryByReason.get(reason)

// Identical signed samples keep the original evidence ID and approval time.
// Use the latest sample only when comparing two observations of the same job.
export function sampledAt(candidate:Row,e:ProviderEvent){
  return Date.parse(candidate.lastObserved?.[proofSlot(e)]??e.at)
}

// A polling clock alone has no signed event ID. Use the very same receipt
// for the release gate, rollback reservation, incident and publisher view.
export function pairedProbe(deploy:Extract<ProviderEvent,{kind:'deployment'}>,probe?:ProviderEvent):probe is Extract<ProviderEvent,{kind:'recovery'}>{
  return probe?.kind==='recovery'&&probe.outcome==='confirmed'&&probe.operationId===deploy.operationId&&
    probe.externalId===deploy.deployment&&probe.runId===deploy.runId&&probe.manifest===deploy.manifest&&
    probe.project===deploy.project&&probe.workId===deploy.workId&&probe.repository===deploy.repository&&probe.provider===deploy.provider&&
    probe.base===deploy.base&&probe.code===deploy.code&&probe.digest===deploy.digest&&Date.parse(probe.at)>=Date.parse(deploy.at)
}

// A first receipt closes the reservation, not the investigation. A late
// probe may require a read of the same job, never another production write.
export function rolloutIssue(candidate:Row,a:Row){
  if(!a.intent)return
  // Two reconciliation receipts can disagree before the deployment arrives.
  if(a.intent.identityConflict)return {action:a.action,approvalId:a.id,at:a.intent.identityConflict.at,
    reason:'同一发布操作出现多个外部编号，停止推广并核对原记录',recheck:false}
  if(!a.observed)return
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  const id=a.intent.operationId
  const recovery=facts.findLast(e=>e.kind==='recovery'&&e.operationId===id)
  const result=facts.findLast(e=>e.kind===(a.action==='release'?'deployment':a.action)&&
    'operationId' in e&&e.operationId===id&&(!('environment' in e)||e.environment===a.environment))
  const external=result?.kind==='merge'?result.pr:result?.kind==='deployment'||result?.kind==='rollback'?result.deployment:undefined
  const observedAt=Date.parse(a.observed.at)
  const latest=Math.max(observedAt,result?sampledAt(candidate,result):observedAt,recovery?sampledAt(candidate,recovery):observedAt)
  const at=Number.isFinite(latest)?new Date(latest).toISOString():a.observed.at??a.intent.at
  const issue={action:a.action,approvalId:a.id,at,reason:'发布回执与批准或后续核查不符，请核对原操作号',recheck:false}
  if(!Number.isFinite(latest)||!reservationTime(a.intent.at))return issue
  if(a.observed.reviewRequired||!a.observed.absent&&!a.observed.permitted)return issue
  if(a.observed.absent){
    // Older snapshots could close an operation on an absent poll even after
    // an earlier confirmation had pinned its external ID.
    if(a.intent.externalId)return {...issue,recheck:!result}
    if(result||recovery?.kind!=='recovery'||recovery.outcome!=='absent'||recovery.code!==candidate.code||
       recovery.digest!==candidate.artifactDigest||candidate.base&&candidate.base!==recovery.base)return issue
    // A lookup at the reservation boundary cannot rule out a concurrent
    // write. Older snapshots may have closed on that first observation.
    if(!(sampledAt(candidate,recovery)>Date.parse(a.intent.at)))
      return {...issue,recheck:true,reason:'未发生的依据不晚于原预留，请按原操作号重新核对'}
    return
  }
  const query={...issue,recheck:true}
  if(!result||!external||a.observed.externalId&&a.observed.externalId!==external)return query
  if(result.kind==='merge'&&result.mergedCode!==candidate.code)return issue
  if(recovery?.kind==='recovery'&&(recovery.outcome==='unknown'||recovery.code!==candidate.code||
     recovery.digest!==candidate.artifactDigest||candidate.base&&candidate.base!==recovery.base||
     sampledAt(candidate,recovery)<Date.parse(a.intent.at)||
     recovery.outcome==='absent'&&sampledAt(candidate,recovery)>=sampledAt(candidate,result)||
     recovery.outcome==='confirmed'&&recovery.externalId!==external))return query
  if(result.kind==='deployment'&&(result.health==='unknown'||!pairedProbe(result,recovery)||recovery.probe==='unknown')||
     result.kind==='rollback'&&(result.health==='unknown'||result.probe==='unknown')){
    return {...query,reason:'已收到操作回执，等待同一部署的健康检查和业务探针'}
  }
}

export function rolloutConflict(candidate:Row){
  for(const a of candidate.rollouts??[]){
    const issue=rolloutIssue(candidate,a)
    if(issue)return issue
  }
}

export function unsettledRollout(candidate:Row){
  return candidate.rollouts?.some((a:Row)=>a.intent&&!a.observed)||!!rolloutConflict(candidate)
}

// Release registration and later incident closure must agree on the same
// deployment, backup and business check. A late sample can change the result.
export function confirmsDeployment(candidate:Row,deploy:Extract<ProviderEvent,{kind:'deployment'}>,launch:Row,probe?:ProviderEvent){
  return pairedProbe(deploy,probe)&&deploy.code===candidate.code&&deploy.digest===candidate.artifactDigest&&
    probe.probe==='passed'&&probe.compatible&&probe.backup===launch.backup&&
    probe.rollbackBuild===launch.rollbackBuild&&probe.rollbackBuild!==deploy.runningBuild
}

// A signed matching event can acknowledge the exact original action. A new
// observation without the original key can never clear an uncertain write.
export function deliveryObservations(facts:readonly ProviderEvent[],intent:Row){
  const recovery=facts.findLast(e=>e.kind==='recovery'&&e.operationId===intent.operationId)
  const realized=facts.findLast(e=>e.kind===intent.action&&'operationId' in e&&e.operationId===intent.operationId)
  return {recovery,realized}
}

export function unresolvedIntents(candidate:Row,environment?:string){
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  return (candidate.deliveryIntents as Row[]??[]).filter(intent=>{
    if(intent.identityConflict)return true
    if(deliveryIdentityConflict(facts,intent.action,intent.operationId,environment??intent.environment,intent.externalId))return true
    const {recovery,realized}=deliveryObservations(facts,intent)
    if(realized&&(realized.code!==candidate.code||realized.digest!==candidate.artifactDigest||
      realized.kind==='build'&&realized.build!==candidate.build))return true
    if(recovery?.kind==='recovery'){
      if(recovery.outcome==='unknown'||recovery.code!==candidate.code||recovery.digest!==candidate.artifactDigest||
        candidate.base&&recovery.base!==candidate.base)return true
      if(recovery.outcome!=='absent')return Date.parse(recovery.at)<Date.parse(intent.at)-60000
      // Identical polls keep the original event. Only a fresh observation
      // may clear the reservation. A known effect still needs a later read.
      const checked=sampledAt(candidate,recovery),reservedAt=reservationTime(intent.at)
      if(!reservedAt||checked<Date.parse(reservedAt)-60000)return true
      if(realized||intent.confirmedEvent||intent.externalId||intent.recoveryConfirmed)
        return !realized||!(sampledAt(candidate,realized)>checked)
      return !(checked>Date.parse(reservedAt))
    }
    return !intent.confirmedEvent
  })
}

// A cleanup may arrive before the final receipt or while the PM's sign-off
// is still valid. Re-evaluate on the original facts after either one changes.
// An expired URL alone never establishes removal or permits a second write.
export function removedPreview(ctx:Context,req:Row,candidate:Row){
  const order=req.autonomy
  if(!order?.source||req.acceptance||req.stage==='已上线'||candidate.rejected||candidate.superseded)return
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  const deploy=facts.findLast(e=>e.kind==='deployment'&&e.environment===order.environment)
  if(deploy?.kind!=='deployment'||!deploy.operationId||deploy.environment===order.source.production)return
  const same=(e:ProviderEvent)=>e.project===ctx.projectId&&e.workId===req.id&&e.runId===candidate.runId&&
    e.provider===order.source.provider&&e.repository===order.repository&&e.base===candidate.base&&
    e.code===candidate.code&&e.digest===candidate.artifactDigest&&e.manifest===candidate.manifest
  const removal=facts.find(e=>e.kind==='cleanup'&&e.outcome==='removed'&&e.environment===deploy.environment&&
    e.deployment===deploy.deployment&&e.operationId===deploy.operationId&&same(e))
  if(!removal||!same(deploy)||unresolvedIntents(candidate,order.environment).length||rolloutConflict(candidate)||
      facts.some(e=>e.kind==='recovery'&&e.outcome==='unknown'||e.kind==='merge'||e.kind==='rollback'||
        e.kind==='deployment'&&e.environment===order.source.production)||
      candidate.rollouts?.some((a:Row)=>a.intent&&!a.observed?.absent))return
  return removal
}

// Reports are observations, never authority to merge or publish. Recompute
// against the same candidate when reviewing, accepting and registering it.
export function assurance(ctx:Context,req:Row,candidate:Row|undefined,purpose:boolean|'approval'=false):Proof{
  const release=purpose===true
  const rules=req.autonomy?.source
  if(!rules)return {reason:'',stamp:undefined,preview:undefined,until:undefined}
  // Pause only new operations. Signed history, QA and lookup of an already
  // reserved action must still see the original evidence and conflicts.
  const blocked=(reason:string,next?:DeliveryAction)=>{
    const hold=next&&deliveryHold(ctx,req)
    return hold?{reason:hold}:{reason,next}
  }
  if(ctx.rebuildTargets?.has(req.id))return blocked('目标基线已核对，等待按新基线重建并独立复验')
  if(ctx.unavailableTargets?.has(req.id))return blocked(waits.registration[0])
  if(!candidate)return blocked('等待集成候选')
  const conflict=release&&rolloutConflict(candidate)
  if(conflict)return blocked(conflict.reason)
  const events:ProviderEvent[]=candidate.providerFacts??[]
  const current=events.filter(e=>e.kind!=='monitor'&&e.runId===candidate.runId&&e.manifest===candidate.manifest&&e.workId===req.id&&
    e.project===ctx.projectId&&e.repository===req.autonomy.repository&&e.provider===rules.provider)
  const exact=(e:ProviderEvent)=>e.base===rules.base&&e.code===candidate.code&&e.digest===candidate.artifactDigest
  const recovery=new Map<string,Extract<ProviderEvent,{kind:'recovery'}>>()
  for(const e of current)if(e.kind==='recovery'&&(release||!candidate.rollouts?.some((a:Row)=>a.intent?.operationId===e.operationId)))recovery.set(e.operationId,e)
  if([...recovery.values()].some(e=>!exact(e)||e.outcome==='unknown'))return blocked(waits.unknown[0])
  const pending=unresolvedIntents(candidate,req.autonomy.environment)
  if(pending.some(i=>i.identityConflict))return blocked(waits.identity[0])
  // The first positive recovery may precede the PR, build or deployment.
  // A contradictory negative lookup cannot issue the original step again.
  if(pending.some(i=>recovery.get(i.operationId)?.outcome==='absent'))return blocked(waits.unknown[0])
  if(pending.some(i=>current.some(e=>e.kind===i.action&&
      (e.kind!=='deployment'||e.environment===req.autonomy.environment))))return blocked(waits.receipt[0])
  const pr=current.findLast(e=>e.kind==='pr')
  if(!pr)return blocked(waits.pr[0],'pr')
  if(!exact(pr)||pr.target!==rules.target)return blocked(waits.base[0])
  const reviews=new Map<string,Extract<ProviderEvent,{kind:'review'}>>()
  for(const e of current)if(e.kind==='review'&&e.pr===pr.pr&&Date.parse(e.at)>=Date.parse(pr.at)){
    if(e.target!==pr.target||e.author!==pr.author||!exact(e))return blocked(waits.mismatch[0])
    reviews.set(e.reviewer.trim().toLowerCase(),e)
  }
  const conclusions=[...reviews.values()]
  if(conclusions.some(e=>e.unresolved||e.verdict==='changes'))return blocked(waits.changes[0])
  const approved=conclusions.some(e=>e.verdict==='approved'&&e.reviewer.trim().toLowerCase()!==pr.author.trim().toLowerCase())
  // CI can supply evidence for a first review. Once approval was withdrawn,
  // do not issue a fresh build under that earlier decision.
  if(!approved&&candidate.hadIndependentApproval)return blocked(waits.withdrawn[0])
  const build=current.findLast(e=>e.kind==='build')
  if(!build)return blocked(waits.build[0],'build')
  if(!approved)return blocked(waits.approval[0])
  const required=new Set<string>([...rules.requiredChecks,...conclusions.flatMap(e=>e.requiredChecks)])
  // A name must identify one successful job, both here and when the hosted
  // client checks the signed pipeline again before a write.
  if(!exact(build)||build.build!==candidate.build||build.status!=='passed'||build.checks.some(c=>c.status!=='passed')||
      !required.size||[...required].some(name=>build.checks.filter(c=>c.name===name).length!==1))return blocked(waits.checks[0])
  const environment=release?rules.production:req.autonomy.environment
  if(!environment)return blocked('尚未给此候选登记可核对的目标环境')
  if(release&&(current.some(e=>e.kind==='rollback')||candidate.rollouts?.some((a:Row)=>a.action==='rollback'&&a.intent)))
    return blocked('已开始回退，停止当前版本的发布登记')
  const deploy=current.findLast((e):e is Extract<ProviderEvent,{kind:'deployment'}>=>e.kind==='deployment'&&e.environment===environment)
  if(!deploy)return blocked(waits.deployment[0],release?undefined:'deployment')
  if(!exact(deploy)||deploy.runningCode!==candidate.code||deploy.runningBuild!==build.build||deploy.health!=='passed'||
    Date.parse(deploy.at)<Date.parse(build.at))return blocked(waits.health[0])
  const deploymentStamp=!release&&candidate.continuousPreview?.latest===deploy.eventId?candidate.continuousPreview.first:deploy.eventId
  const proof=[pr.eventId,...conclusions.map(e=>e.eventId).sort(),build.eventId,deploymentStamp]
  const stamp=()=>createHash('sha256').update(JSON.stringify(proof)).digest('hex')
  const signed=!release&&req.acceptance?.providerStamp===stamp()&&req.acceptance.reviewRun===candidate.review?.runId
  const removed=!release&&current.some(e=>e.kind==='cleanup'&&e.environment===environment&&e.deployment===deploy.deployment&&
    e.operationId===deploy.operationId&&e.outcome==='removed'&&exact(e))
  // Only the release delegate needs identities. Use the same filtered facts
  // that produced the accepted stamp, even after a signed preview is retired.
  const basis=purpose==='approval'&&signed?{author:pr.author,
    reviews:conclusions.map(({reviewer,reviewId,verdict})=>({reviewer,reviewId,verdict})),
    ci:{pipeline:build.pipeline,at:build.at,requiredChecks:[...required].sort(),...(build.operationId&&{operationId:build.operationId})}}:undefined
  if(removed)return signed?{reason:'',stamp:stamp(),...(basis&&{basis})}:blocked('测试预览已移除，请核对后重新生成候选')
  if(!signed&&Date.parse(deploy.expiresAt)<=Date.parse(ctx.now))return blocked(waits.expired[0])
  if(release){
    const approvals:Row[]=candidate.rollouts??[]
    const merged=current.findLast(e=>e.kind==='merge')
    const approved=(action:string,operationId:string|undefined)=>approvals.find(a=>a.action===action&&operationId&&a.intent?.operationId===operationId&&
      a.observed?.permitted&&a.providerStamp===req.acceptance?.providerStamp&&a.manifest===candidate.manifest&&a.build===candidate.build)
    if(!merged||!exact(merged)||merged.target!==rules.target||merged.pr!==pr.pr||merged.mergedCode!==candidate.code||
      !approved('merge',merged.operationId))return blocked('尚未核实同一批准下的实际合入提交')
    const launch=approved('release',deploy.operationId)
    if(!launch||Date.parse(deploy.at)<Date.parse(merged.at))return blocked('未核实当前部署的生产批准和执行顺序')
    const record=deploy.operationId&&recovery.get(deploy.operationId)
    if(!record||!confirmsDeployment(candidate,deploy,launch,record))return blocked('缺少当前部署的备份、回退版本、兼容性或业务探针依据')
    proof.push(merged.eventId,record.eventId,launch.id)
  }
  return {reason:'',stamp:stamp(),preview:deploy.preview,until:deploy.expiresAt,...(basis&&{basis})}
}

export function proofSlot(e:ProviderEvent){
  switch(e.kind){
    case 'review':return JSON.stringify([e.kind,e.pr,e.reviewer.trim().toLowerCase()])
    case 'recovery':return JSON.stringify([e.kind,e.operationId])
    case 'cleanup':return JSON.stringify([e.kind,e.environment,e.deployment,e.operationId])
    case 'deployment':return JSON.stringify([e.kind,e.environment])
    default:return e.kind
  }
}

// A compact, read-only projection of upstream observations. Authorization,
// freshness and the final decision always come from assurance() above.
export function observationDetail(f:ProviderEvent){
  const result={passed:'通过',failed:'失败',pending:'进行中',unknown:'待核实'}
  switch(f.kind){
    case 'pr':return '合并请求 '+f.pr+' → '+f.target
    case 'review':return '审查 '+f.pr+' · '+({approved:'已同意',changes:'需修改',pending:'待审查'})[f.verdict]+(f.unresolved?' · '+f.unresolved+' 条待处理':'')
    case 'build':return '流水线 '+f.pipeline+' · '+result[f.status]+' · '+f.checks.filter(c=>c.status==='passed').length+'/'+f.checks.length+' 项通过'
    case 'deployment':return f.environment+' 部署 '+f.deployment+' · 运行 '+f.runningBuild+' · 健康检查'+result[f.health]
    case 'merge':return '合入 '+f.target+' · '+f.mergedCode.slice(0,12)
    case 'recovery':return '动作核对 · '+({confirmed:'已发生',absent:'未发生',unknown:'待核实'})[f.outcome]+' · 业务探针'+result[f.probe]
    case 'rollback':return f.environment+' 回退至 '+f.runningBuild+' · 健康检查'+result[f.health]+' · 业务探针'+result[f.probe]
    case 'cleanup':return f.environment+' 清理 · '+({removed:'已移除',retained:'已保留',failed:'清理失败'})[f.outcome]
    case 'monitor':return '环境监测'
  }
}
export function hostedHistory(req:Row,candidate:Row){
  if(!req.autonomy?.source)return
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  return facts.filter(f=>f.kind!=='monitor'&&f.kind!=='cleanup'&&f.runId===candidate.runId&&
    f.workId===req.id&&f.manifest===candidate.manifest).slice(-24).map(f=>({at:f.at,detail:observationDetail(f)}))
}
