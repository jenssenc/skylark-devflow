import {permitsDuty} from '../../src/roles.ts'
import type {Actor,Context} from '../core.ts'
import {deliveryHold,pairedProbe,rolloutConflict,rolloutIssue} from './assurance.ts'
import {resolutionHold} from './incident-repair.ts'
import type {ProviderEvent} from './provider.ts'
import type {Row} from './queue.ts'

export const publisher=(a:Actor)=>a.kind==='human'&&!a.disabled&&!a.example&&permitsDuty(a,'publish','release')
export const liveApproval=(ctx:Context,x:Row)=>!x.revokedAt&&Date.parse(x.expiresAt)>Date.parse(ctx.now)&&
  ctx.data.members.some(m=>m.id===x.byId&&publisher(m))

// Two orders can authorize the very same upstream change. A version or build
// label alone is insufficient to identify that change.
function sameAction(r:Row,c:Row,action:string,held:Row){
  if(action!=='merge'&&action!=='release')return false
  if(r.id===held.id)return true
  const a=r.autonomy,b=held.autonomy,peer=b?.candidates.at(-1)
  if(!r.version||held.version!==r.version||!b?.source||!peer||peer.rejected||peer.superseded||
    a.repository!==b.repository||a.source.provider!==b.source.provider)return false
  return action==='merge'?a.source.target===b.source.target&&!!c.code&&c.code===peer.code:
    a.source.production===b.source.production&&!!c.artifactDigest&&c.artifactDigest===peer.artifactDigest
}

export function rolloutHold(ctx:Context,r:Row,c:Row,action:string){
  if(action==='rollback')return
  const own=deliveryHold(ctx,r)
  if(own)return own
  for(const p of ctx.data.itemPolicies??[]){
    if(p.kind!=='requirement'||!p.pauseDelivery)continue
    const held=ctx.data.requirements.find(x=>x.id===p.id)
    if(held&&sameAction(r,c,action,held))return '同一版本有需求暂停了这次合入或上线，请核对单项限制'
  }
  // One order's approval cannot clear an uncertain write on another. The
  // project transaction serializes reservations. Never reveal peer details
  // or use their receipts to certify this order.
  for(const peer of ctx.data.requirements){
    if(peer.id===r.id||!sameAction(r,c,action,peer))continue
    const other=peer.autonomy.candidates.at(-1)
    const history:Row[]=other.rollouts??[]
    const related=history.filter(a=>a.intent&&(a.action===action||action==='release'&&a.action==='rollback'))
    if(!related.length)continue
    if(related.some(a=>!a.observed||rolloutIssue(other,a)))return '同一版本的这次操作仍有未核清的回执，请按原操作号查询'
    if(action==='release'){
      const state=rolloutState(ctx,peer,other)
      if(state.restore||related.some(a=>a.action==='rollback'&&!a.observed.absent))return '同一产物已进入回退，停止本次上线'
      if(state.failed||state.deploy&&!state.recoverable)return '同一产物的运行或恢复检查未通过，停止推广并核对原部署'
    }
    if(related.some(a=>a.action===action&&!a.observed.absent))return action==='merge'?
      '同一提交已合入目标分支，请核对原合入记录，勿重复合入':'同一产物已部署到目标环境，请核对原发布记录，勿重复上线'
  }
}

// A pause retires unused approvals, including a matching approval on another
// order. Keep reservations for lookup and keep rollback separately authorized.
export function holdApprovals(ctx:Context,held:Row){
  for(const r of ctx.data.requirements){
    if(!r.autonomy?.source||r.version!==held.version)continue
    for(const c of r.autonomy.candidates)for(const a of c.rollouts??[]){
      if(!a.intent&&!a.observed&&!a.revokedAt&&sameAction(r,c,a.action,held))a.heldAt??=ctx.now
    }
  }
}

// Later samples replace the current probe. Pin the signed observations that
// were already available when rollback was reserved, without copying payloads.
type RecoveryBasis={releaseId:string,operationId:string,deployment:string,deployEvent:string,probeEvent:string,
  deployedAt:string,observedAt:string}
function beforeRollback(a:Row,release:Row,current:RecoveryBasis){
  // Legacy operations have no pin. Only a still-verifiable pre-rollback
  // observation can prove their basis. A later green probe cannot supply it.
  const basis:RecoveryBasis=a.intent.recoveryBasis??current
  const start=Date.parse(release.intent.at),deploy=Date.parse(basis.deployedAt),observed=Date.parse(basis.observedAt)
  return !!basis.deployEvent&&!!basis.probeEvent&&basis.releaseId===release.id&&basis.operationId===release.intent.operationId&&
    basis.deployment===current.deployment&&start<=deploy&&deploy<=observed&&observed<=Date.parse(a.intent.at)
}

// Only observations of the approved production deployment can establish a
// recovery path. The gate and the on-call reminder read the same facts.
export function rolloutState(ctx:Context,r:Row,c:Row){
  const source=r.autonomy.source,history:Row[]=c.rollouts??[],facts:ProviderEvent[]=c.providerFacts??[]
  const deploy=facts.findLast((e):e is Extract<ProviderEvent,{kind:'deployment'}>=>e.kind==='deployment'&&e.environment===source.production)
  const release=deploy?.operationId?history.findLast(a=>a.action==='release'&&a.intent?.operationId===deploy.operationId&&
    a.observed?.permitted&&a.environment===deploy.environment):undefined
  const probe=release?facts.findLast((e):e is Extract<ProviderEvent,{kind:'recovery'}>=>e.kind==='recovery'&&e.operationId===release.intent.operationId):undefined
  const paired=deploy&&pairedProbe(deploy,probe)
  const incident=ctx.data.maintenance.find(m=>m.incident?.req===r.id&&m.incident?.release===r.release&&
    (!m.incident.resolution||resolutionHold(ctx,m)))
  const failed=!!deploy&&(deploy.health==='failed'||deploy.runningBuild!==c.build||deploy.runningCode!==c.code||paired&&probe.probe==='failed'||!!incident)
  const exact=(e:ProviderEvent)=>e.project===ctx.projectId&&e.workId===r.id&&e.runId===c.runId&&e.repository===r.autonomy.repository&&
    e.provider===source.provider&&e.code===c.code&&e.digest===c.artifactDigest&&e.base===source.base&&e.manifest===c.manifest
  let recoveryBasis:RecoveryBasis|undefined
  if(release?.backup&&release.rollbackBuild&&release.rollbackCode&&release.rollbackBuild!==c.build&&release.rollbackCode!==c.code&&
    deploy&&exact(deploy)&&deploy.health!=='unknown'&&paired&&probe.compatible&&
    probe.probe!=='unknown'&&probe.backup===release.backup&&probe.rollbackBuild===release.rollbackBuild){
    if(Date.parse(deploy.at)>=Date.parse(release.intent.at)&&Date.parse(probe.at)<=Date.parse(ctx.now)){
      recoveryBasis={releaseId:release.id,operationId:release.intent.operationId,deployment:deploy.deployment,
        deployEvent:deploy.eventId,probeEvent:probe.eventId,deployedAt:deploy.at,observedAt:probe.at}
    }
  }
  const recoverable=!!recoveryBasis
  const restore=facts.findLast(e=>e.kind==='rollback')
  const back=restore&&history.find(a=>a.action==='rollback'&&a.intent?.operationId===restore.operationId)
  const basisKnown=!!(back&&release&&recoveryBasis&&beforeRollback(back,release,recoveryBasis))
  const restored=!!(basisKnown&&back?.observed?.permitted&&restore&&exact(restore)&&release&&
    restore.health==='passed'&&restore.probe==='passed'&&restore.environment===source.production&&back.environment===restore.environment&&
    restore.runningCode===release.rollbackCode&&restore.runningBuild===release.rollbackBuild&&
    back.backup===release.backup&&back.rollbackCode===release.rollbackCode&&back.rollbackBuild===release.rollbackBuild&&
    Date.parse(restore.at)>=Date.parse(back.intent.at))
  const restoreReason=restore&&!basisKnown?'缺少回退前有效的恢复依据，请核对原部署和备份':'回退版本、授权或探针不符'
  return {deploy,release,probe,failed,recoverable,recoveryBasis,restore,restored,restoreReason,incident,mismatch:rolloutConflict(c)}
}

// Explicit conflicts and failed health checks are urgent. Allow ordinary
// in-flight operations and paired probe callbacks their existing stall window.
export function rolloutRisk(ctx:Context,r:Row,c:Row,stallMs:number){
  const history:Row[]=c.rollouts??[]
  if(!history.some(a=>a.intent))return
  const now=Date.parse(ctx.now)
  const {deploy,release,probe,failed,recoverable,restore,restored,restoreReason,incident,mismatch}=rolloutState(ctx,r,c)
  const pending=history.find(a=>a.intent&&!a.observed)
  const lookup='在版本管理核对原操作号和上游回执，未核清前不要重复执行'
  const stop='停止推广，由发布负责人核对运行版本、备份、数据兼容性及业务探针'
  if(pending&&!pending.intent.identityConflict){
    const recovery=(c.providerFacts as ProviderEvent[]??[]).find(e=>e.kind==='recovery'&&e.operationId===pending.intent.operationId)
    const due=Date.parse(pending.intent.at)+stallMs
    if(recovery||!liveApproval(ctx,pending)||due<=now)return {approval:pending.id,reason:'受托发布操作尚未核清',next:lookup,
      at:recovery?.at??pending.revokedAt??(due<=now?new Date(due).toISOString():pending.intent.at)}
  }
  if(mismatch){
    if(failed&&mismatch.recheck&&release?.id===mismatch.approvalId)return {approval:mismatch.approvalId,
      reason:'当前发布异常，恢复依据尚未核清',next:stop,at:mismatch.at}
    // A healthy first deployment read often precedes its business probe.
    if(mismatch.recheck&&!failed&&deploy?.health==='passed'&&release&&release.id===mismatch.approvalId&&!probe&&
       release.observed.externalId===deploy.deployment&&Date.parse(release.observed.at)+stallMs>now)return
    return {approval:mismatch.approvalId,reason:mismatch.reason,next:lookup,at:mismatch.at}
  }
  if(restore){
    if(!restored)return {approval:history.find(a=>a.intent?.operationId===restore.operationId)?.id,reason:restoreReason,next:stop,at:restore.at}
    return
  }
  if(!deploy)return
  if(!recoverable)return {approval:release?.id,reason:'生产部署的恢复条件尚未核清',next:stop,at:probe?.at??deploy.at}
  if(failed)return {approval:release?.id,reason:'当前发布的运行版本、健康检查或业务探针异常',
    next:'停止推广，在版本管理核对原部署和回退批准，核实恢复结果',
    at:incident?.incident.observed??probe?.at??deploy.at,incident:incident?.incident.eventId}
}
