import {permitsDuty} from '../../src/roles.ts'
import type {Actor,Context} from '../core.ts'
import {rolloutConflict,sampledAt} from './assurance.ts'
import type {ProviderEvent} from './provider.ts'
import type {Row} from './queue.ts'

export const publisher=(a:Actor)=>a.kind==='human'&&!a.disabled&&!a.example&&permitsDuty(a,'publish','release')
export const liveApproval=(ctx:Context,x:Row)=>!x.revokedAt&&Date.parse(x.expiresAt)>Date.parse(ctx.now)&&
  ctx.data.members.some(m=>m.id===x.byId&&publisher(m))

// Only observations of the approved production deployment can establish a
// recovery path. The gate and the on-call reminder read the same facts.
export function rolloutState(ctx:Context,r:Row,c:Row){
  const source=r.autonomy.source,history:Row[]=c.rollouts??[],facts:ProviderEvent[]=c.providerFacts??[]
  const deploy=facts.findLast((e):e is Extract<ProviderEvent,{kind:'deployment'}>=>e.kind==='deployment'&&e.environment===source.production)
  const release=deploy?.operationId?history.findLast(a=>a.action==='release'&&a.intent?.operationId===deploy.operationId&&
    a.observed?.permitted&&a.environment===deploy.environment):undefined
  const probe=facts.findLast((e):e is Extract<ProviderEvent,{kind:'recovery'}>=>e.kind==='recovery'&&e.operationId===release?.intent?.operationId)
  const incident=ctx.data.maintenance.find(m=>m.incident?.req===r.id&&m.incident?.release===r.release&&!m.incident.resolution)
  const failed=!!deploy&&(deploy.health==='failed'||deploy.runningBuild!==c.build||deploy.runningCode!==c.code||probe?.probe==='failed'||!!incident)
  const recoverable=!!(release?.backup&&release.rollbackBuild&&release.rollbackCode&&release.rollbackBuild!==c.build&&
    release.rollbackCode!==c.code&&deploy&&probe?.compatible&&probe.outcome==='confirmed'&&probe.externalId===deploy.deployment&&
    probe.backup===release.backup&&probe.rollbackBuild===release.rollbackBuild&&sampledAt(c,probe)>=Date.parse(deploy.at))
  const restore=facts.findLast(e=>e.kind==='rollback')
  const restored=!!restore&&restore.health==='passed'&&restore.probe==='passed'&&restore.environment===source.production&&
    restore.runningCode===release?.rollbackCode&&restore.runningBuild===release?.rollbackBuild&&history.some(a=>
      a.action==='rollback'&&a.intent?.operationId===restore.operationId&&a.observed?.permitted&&a.environment===restore.environment)
  return {deploy,release,probe,failed,recoverable,restore,restored,incident,mismatch:rolloutConflict(c)}
}

// Explicit conflicts and failed health checks are urgent. Allow ordinary
// in-flight operations and paired probe callbacks their existing stall window.
export function rolloutRisk(ctx:Context,r:Row,c:Row,stallMs:number){
  const history:Row[]=c.rollouts??[]
  if(!history.some(a=>a.intent))return
  const now=Date.parse(ctx.now)
  const {deploy,release,probe,failed,recoverable,restore,restored,incident,mismatch}=rolloutState(ctx,r,c)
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
    if(!restored)return {approval:history.find(a=>a.intent?.operationId===restore.operationId)?.id,reason:'回退版本、授权或探针不符',next:stop,at:restore.at}
    return
  }
  if(!deploy)return
  if(!recoverable)return {approval:release?.id,reason:'生产部署的恢复条件尚未核清',next:stop,at:probe?.at??deploy.at}
  if(failed)return {approval:release?.id,reason:'当前发布的运行版本、健康检查或业务探针异常',
    next:'停止推广，在版本管理核对原部署和回退批准，核实恢复结果',
    at:incident?.incident.observed??probe?.at??deploy.at,incident:incident?.incident.eventId}
}
