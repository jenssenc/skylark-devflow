import {join} from 'node:path'
import {z} from 'zod'
import {providerEvent,checksum,deliveryIdentityConflict,type ProviderEvent} from '../../server/automation/provider.ts'
import {alias,commitId,id,operationId} from '../../server/automation/contract.ts'
import type {Session} from '../session.ts'
import {protocolConflict} from '../runner.ts'
import {canonical,exact,externalNumber,removedPreview,validReturn,when} from './observations.ts'
import {loadJson} from './files.ts'
import {readBundle,readSite} from './artifacts.ts'
import {assertScope,checksumFile,rejected,stage,type Policy,type Response,type Stage} from './delivery-program.ts'
import {candidate,type Candidate} from './evidence.ts'
import {checkBase} from './preflight.ts'
import type {OrderConfig} from './settings.ts'

const bound=z.object({project:z.uuid(),agentId:z.uuid(),workId:id,runId:z.uuid(),repository:alias,provider:alias,
  base:commitId,code:commitId,manifest:checksum,digest:checksum,build:z.string().min(1).max(256),target:id,environment:alias,
  state:z.enum(['active','waiting','retired','complete']),reason:z.string(),
  requiredChecks:z.array(id).min(1),allowedActions:z.array(stage),facts:z.array(providerEvent),
  intents:z.array(z.object({action:stage,operationId,requestDigest:checksum,confirmedEvent:operationId.optional(),
    reservedAt:z.iso.datetime({offset:true}).optional(),
    observedAt:z.iso.datetime({offset:true}).optional(),recoveryAt:z.iso.datetime({offset:true}).optional(),
    externalId:id.optional(),recoveryConfirmed:z.boolean().optional(),identityConflict:z.boolean().optional()})).max(3)})

// The platform compacts its observations. Even a matching latest ID cannot
// clear a contradiction recorded against the original reservation. Only a
// separately requested read of another step may proceed on this candidate.
type Selection={step:string,readOnly:boolean}
function checkIdentity(view:z.infer<typeof bound>,selection?:Selection){
  const conflict=view.intents.find(i=>i.identityConflict&&i.action===selection?.step)??
    (selection?.readOnly?undefined:view.intents.find(i=>i.identityConflict))
  if(conflict)throw rejected('同一交付操作曾对应多个外部编号，请按原操作号核对历史记录',conflict.operationId)
}

async function deliveryCandidate(session:Session,runId:string){
  const candidate=await session.call('get_delivery_candidate',{runId})
  const conflict=protocolConflict(candidate)
  if(conflict)throw conflict
  return candidate
}

export async function sealed(c:OrderConfig,runId:string,readOnly?:{session:Session,agentId:string,selection?:Selection}){
  if(!z.uuid().safeParse(runId).success)throw rejected('需要集成运行的 UUID')
  const local=await loadJson(join(c.store,'candidate-'+runId+'.json'))
  if(local===undefined&&readOnly){
    // A replacement on another machine can look up an existing reservation.
    // It has no bundle, intent body or authority to replay the original action.
    const view=bound.parse(await deliveryCandidate(readOnly.session,runId))
    if(view.agentId!==readOnly.agentId)throw rejected('原操作与本机登记的主体不符')
    if(!view.intents.length)throw rejected('此主体没有可查询的原预留')
    const {project,repository,workId,base,code,manifest,digest,build,provider,target,environment,requiredChecks}=view
    const ref={project,repository,workId,base,code,manifest,digest,build,environment,runId:view.runId,
      source:{provider,target,base,requiredChecks},sources:[],createdAt:new Date(0).toISOString()}
    assertScope(c,ref,runId)
    checkIdentity(view,readOnly.selection)
    return ref as Candidate
  }
  const v=candidate.safeParse(local)
  if(!v.success)throw rejected('本机没有与该集成运行匹配的候选')
  assertScope(c,v.data,runId)
  return v.data
}
const match=(c:Candidate,e:ProviderEvent)=>e.project===c.project&&e.workId===c.workId&&e.runId===c.runId&&
  e.provider===c.source.provider&&e.repository===c.repository&&e.manifest===c.manifest

// The platform, not the local journal, selects the current candidate and the
// actions a live principal can perform. No fallback to an earlier claim receipt.
export async function authorization(session:Session,c:Candidate,p:Policy,selection?:Selection){
  const result=bound.safeParse(await deliveryCandidate(session,c.runId))
  if(!result.success)throw rejected('服务端没有提供当前候选和执行资格')
  const v=result.data
  if(new Set(v.intents.map(row=>row.action)).size!==v.intents.length||new Set(v.intents.map(row=>row.operationId)).size!==v.intents.length)
    throw rejected('同一交付存在重复的平台预留')
  if(v.project!==c.project||v.agentId!==p.agentId||v.provider!==p.provider||v.repository!==c.repository||v.base!==c.base||
    v.workId!==c.workId||v.runId!==c.runId||v.code!==c.code||v.manifest!==c.manifest||v.digest!==c.digest||v.build!==c.build||
    v.target!==c.source.target||v.environment!==c.environment||v.facts.some(e=>!match(c,e)||
      (e.kind==='deployment'||e.kind==='cleanup')&&e.environment!==c.environment)||
    canonical(v.requiredChecks.toSorted())!==canonical(c.source.requiredChecks.toSorted()))throw rejected('项目、执行主体或交付候选已经变化')
  checkIdentity(v,selection)
  if(v.state!=='active'&&v.allowedActions.length)throw rejected('候选状态与操作资格不一致')
  return v
}
export type Authority=Awaited<ReturnType<typeof authorization>>

// A process receipt can locate a job, but only the platform's verified
// observation for the reserved key can settle it on another machine.
export function signedResult(current:Authority,action:Stage,operationId:string,
    attempt?:{started:number,priorAbsence?:string,priorAbsenceAt?:string}){
  const intent=current.intents.find(i=>i.action===action&&i.operationId===operationId)
  if(intent?.identityConflict)return 'unknown'
  // A later poll may omit the operation ID. Compare the latest signed object
  // with the original reservation before trusting even an earlier receipt.
  if(deliveryIdentityConflict(current.facts,action,operationId,current.environment,intent?.externalId))return 'unknown'
  // A provider can refresh an existing PR or pipeline without repeating the
  // operation ID. Its number alone cannot prove it still points at our build.
  const latest=current.facts.findLast(e=>e.kind===action&&(e.kind!=='deployment'||e.environment===current.environment))
  // A retired PR can have advanced to a newly approved base. The signed
  // original locator still closes the old reservation, never a new action.
  const retiredPull=current.state==='retired'&&latest?.kind==='pr'&&!!intent?.confirmedEvent&&
    intent.externalId===latest.pr&&latest.code===current.code&&latest.digest===current.digest&&latest.target===current.target
  if(latest&&!retiredPull&&(!exact(latest,current)||latest.kind==='pr'&&latest.target!==current.target||
     latest.kind==='build'&&latest.build!==current.build))return 'unknown'
  const recovery=current.facts.findLast(e=>e.kind==='recovery'&&e.operationId===operationId)
  // A CI request can spawn several pipelines. Preserve an earlier recovery
  // confirmation without pinning a pipeline or treating it as a passing build.
  const acknowledged=intent?.confirmedEvent||intent?.externalId||(action==='build'&&intent?.recoveryConfirmed)
  const matching=current.facts.findLast(e=>e.kind===action&&e.operationId===operationId)
  if(matching&&!(retiredPull&&matching===latest)&&(!exact(matching,current)||matching.kind==='pr'&&matching.target!==current.target||
     matching.kind==='build'&&matching.build!==current.build||matching.kind==='deployment'&&matching.environment!==current.environment))return 'unknown'
  if(recovery?.kind==='recovery'){
    if(!exact(recovery,current))return 'unknown'
    const actual=externalNumber(matching)
    if(recovery.outcome==='confirmed'&&actual!==undefined&&actual!==recovery.externalId)return 'unknown'
    const recoveryAt=Math.max(when(recovery),Date.parse(intent?.recoveryAt??recovery.at))
    if(recovery.outcome==='absent'&&(matching||acknowledged)){
      if(!matching)return 'unknown'
      // Repeated observations retain the original event IDs and timestamps.
      // Only a strictly later confirmation of this operation resolves absence.
      const observedAt=Math.max(when(matching),Date.parse(intent?.observedAt??matching.at))
      return observedAt>recoveryAt?'confirmed':'unknown'
    }
    // Both the original and replacement workers need the platform's own
    // reservation time. A local clock can only tighten this lower bound.
    if(recovery.outcome==='absent'&&(!intent?.reservedAt||!(recoveryAt>Date.parse(intent.reservedAt))))return
    // The provider may repeat the same negative observation after an explicit
    // retry. Its ID stays fixed. Only a strictly newer sample can close it.
    if(recovery.outcome==='absent'&&attempt){
      const before=Math.max(attempt.started,attempt.priorAbsenceAt?Date.parse(attempt.priorAbsenceAt):-Infinity,
        recovery.eventId===attempt.priorAbsence?when(recovery):-Infinity)
      if(!(recoveryAt>before))return
    }
    return recovery.outcome
  }
  if(intent?.confirmedEvent||matching)return 'confirmed'
}

// An archived submission identifies the exact inputs even across a change of client.
// For an external write rehash the real bundle and artifact, not just their labels.
export async function inputs(settings:OrderConfig,c:Candidate){
  await checkBase(settings.source,c.base,{PATH:process.env.PATH??'',LANG:'C.UTF-8'},c.source.target)
  try{
    if(!c.bundleDigest||!c.previewKey)throw rejected('本机交付材料不完整')
    const {path:bundle}=await readBundle(settings.store,c.code,c.bundleDigest)
    const {root,expiresAt}=await readSite(settings.store,c.previewKey,c)
    const artifact=c.file?join(settings.store,'artifact-'+c.runId):root
    if((c.file?await checksumFile(artifact):c.build)!==c.digest)throw rejected('候选产物不符')
    return {bundle,artifact,format:c.file?'file':'static',bundleDigest:c.bundleDigest,expiresAt}
  }catch{throw rejected('候选已过期、缺失或与原提交和清单不一致')}
}
export function prerequisites(current:Authority,step:Stage){
  if(current.state!=='active'||!current.allowedActions.includes(step))throw rejected('当前项目未批准此步交付')
  // A replacement machine may have no local record of an earlier step.
  // Only writes check prerequisites. The original key stays queryable.
  for(const intent of current.intents){
    const result=signedResult(current,intent.action,intent.operationId)
    if(result==='unknown'||intent.action!==step&&!result)
      throw rejected('原交付操作的签名结果尚未核清，请按原号补查',intent.operationId)
  }
  const facts=current.facts
  const latest=facts.findLast(event=>event.kind==='deployment'&&event.environment===current.environment)
  if(latest?.kind==='deployment'&&removedPreview(facts,latest))throw rejected('测试预览已移除，请核对新候选')
  if(facts.some(e=>e.kind==='recovery'&&e.outcome==='unknown'))throw rejected('仍有外部动作结果未知')
  if(facts.some(e=>e.kind===step&&(e.kind!=='deployment'||e.environment===current.environment)))throw rejected('此步已有来源记录，不能另开同项')
  if(step==='pr')return []
  const pr=facts.findLast(e=>e.kind==='pr')
  if(!pr||!exact(pr,current)||pr.target!==current.target)throw rejected('当前候选尚无有效的合并请求')
  const reviews=facts.filter(e=>e.kind==='review').filter(e=>e.pr===pr.pr&&when(e)>=when(pr))
  const latestReviews=[...new Map(reviews.map(r=>[r.reviewer.trim().toLowerCase(),r])).values()]
  const approved=(r:typeof reviews[number])=>r.verdict==='approved'&&r.reviewer.trim().toLowerCase()!==pr.author.trim().toLowerCase()
  if((step!=='build'||reviews.some(approved))&&!latestReviews.some(approved)||
    latestReviews.some(r=>r.author!==pr.author||r.target!==pr.target||!exact(r,current)||r.verdict==='changes'||r.unresolved>0))throw rejected('缺少当前提交的非作者批准或仍有阻塞意见')
  const reviewIds=latestReviews.map(r=>r.eventId).sort()
  if(step==='build')return [pr.eventId,...reviewIds]
  const required=[...current.requiredChecks,...latestReviews.flatMap(r=>r.requiredChecks)]
  const build=facts.findLast(e=>e.kind==='build')
  if(!build||!exact(build,current)||build.build!==current.build||build.status!=='passed'||build.checks.some(c=>c.status!=='passed')||
      !required.length||required.some(k=>build.checks.filter(c=>c.name===k).length!==1))throw rejected('当前构建、产物摘要或必需检查不匹配')
  return [pr.eventId,build.eventId,...reviewIds]
}
export function resultOf(r:Response,c:Candidate,action:Stage,config:OrderConfig,reading=false,hostedLookup=false){
  const ids=new Set<string>()
  const pull=r.events.find(e=>e.kind==='pr')
  // Only the pinned built-in PR lookup may return a live ref change. No
  // review, positive receipt, other action or foreign digest may ride along.
  const drift=hostedLookup&&action==='pr'&&r.outcome==='unknown'&&r.events.length===1&&
    !r.pipelineId&&pull?.operationId===r.operationId&&pull.digest===c.digest
  let recovery=false
  for(const e of r.events){
    if(e.kind==='recovery'){
      if(recovery||!exact(e,c)||e.operationId!==r.operationId||
         e.outcome==='confirmed'&&r.externalId!==e.externalId||
         r.outcome==='confirmed'&&e.outcome!=='confirmed')
        throw rejected('恢复回执与本轮作业、外部编号或执行结果不符',r.operationId)
      recovery=true
    }
    // Validate every observation before advancing the local clock. A valid
    // final record cannot make an unrelated earlier one part of this job.
    if(!match(c,e)||!exact(e,c)&&!drift||ids.has(e.eventId)||when(e)>Math.min(Date.now(),Date.parse(r.at))+60000||when(e)<Date.parse(c.createdAt)-60000||
      !validReturn(e,c.sources.length?c.sources:undefined)||
      e.kind!==action&&e.kind!=='recovery'&&!(action==='pr'&&e.kind==='review')||
      (e.kind==='pr'||e.kind==='review')&&(e.target!==c.source.target||e.pr!==r.externalId||pull&&e.author!==pull.author)||
      e.kind==='build'&&(e.build!==c.build||new Set(e.checks.map(check=>check.name)).size!==e.checks.length)||
      e.kind==='build'&&r.pipelineId&&e.pipeline!==r.pipelineId||
      e.kind===action&&e.operationId!==undefined&&e.operationId!==r.operationId||
      e.kind===action&&externalNumber(e)!==undefined&&externalNumber(e)!==r.externalId||
      e.kind==='deployment'&&(e.environment!==c.environment||!config.upstream!.previewOrigins.includes(new URL(e.preview).origin)))
      throw rejected('适配程序返回的观察超出当前候选或环境范围',r.operationId)
    ids.add(e.eventId)
  }
  if(r.outcome==='absent'&&(r.externalId||r.pipelineId||r.events.length))throw rejected('外部未执行证明与返回的事实冲突',r.operationId)
  if(r.outcome!=='confirmed')return r.outcome
  const primary=r.events.findLast(e=>e.kind===action)
  if(reading&&!primary&&r.externalId&&action==='pr'&&r.events.length&&r.events.every(e=>e.kind==='review'&&e.pr===r.externalId&&exact(e,c)))return 'confirmed' as const
  if(!primary||!r.externalId||!exact(primary,c)||
    primary.kind==='pr'&&(primary.pr!==r.externalId||primary.target!==c.source.target)||
    primary.kind==='build'&&primary.build!==c.build||
    primary.kind==='deployment'&&primary.deployment!==r.externalId)throw rejected('外部作业与原候选或关联号不一致',r.operationId)
  return 'confirmed' as const
}
