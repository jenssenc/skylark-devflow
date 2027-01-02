import {z} from 'zod'
import {uid,type Context} from '../core.ts'
import {gate,planned} from '../extra/gate.ts'
import {agentCommands,commitId,id,revision} from './contract.ts'
import {sourceRegistrations} from './delivery-authority.ts'
import {aggregateGrant,latestCandidate,signedCandidate} from './autonomy.ts'
import {assurance,pairedProbe,rolloutIssue,sampledAt} from './assurance.ts'
import {liveApproval as live,publisher,rolloutHold,rolloutState} from './rollout-state.ts'
import {activeAgent,conflict,deny,inScope,rights,policy,type Row} from './queue.ts'
import {permits,policyForWork} from './limits.ts'
import type {ProviderEvent} from './provider.ts'

const approve=z.strictObject({id,revision,scopeRevision:commitId,runId:z.uuid(),action:z.enum(['merge','release','rollback']),
  expiresAt:z.iso.datetime({offset:true}),checked:z.literal(true),backup:id.optional(),rollbackBuild:id.optional(),rollbackCode:commitId.optional()})
const revoke=z.strictObject({id,revision,runId:z.uuid(),approvalId:z.uuid()})
const findOrder=(ctx:Context,runId:string)=>ctx.data.requirements.find(r=>r.autonomy?.candidates.some((c:Row)=>c.runId===runId))

// An independent, expiring registration is required even when the same
// principal was already allowed to run a test deployment for this project.
type Registrations=Awaited<ReturnType<typeof sourceRegistrations>>
function rolloutGrant(ctx:Context,r:Row,registrations:Registrations){
  const {source,repository}=r.autonomy
  const providers=registrations.filter(x=>x.project===ctx.projectId&&x.provider===source.provider&&
    x.repository===repository&&x.target===source.target&&x.rollout?.environment===source.production&&
    x.environments.includes(source.production)&&Date.parse(x.expiresAt)>Date.now()&&Date.parse(x.rollout!.expiresAt)>Date.now())
  if(providers.length!==1||!providers[0].rollout)return {reason:'请核对发布端登记、目标环境和有效期'}
  const grant=providers[0].rollout
  const actor=activeAgent(ctx,grant.agentId),w={kind:'requirement' as const,req:r,item:r}
  const limits=policyForWork(ctx,policy(ctx))(w,source.production)
  const items=aggregateGrant(ctx,r,'maintain',grant.agentId,source.production)
  if(!actor?.capabilities.includes('maintain')||limits.mode!=='auto'||limits.paused||!inScope(w,limits)||!permits(limits,grant.agentId,'maintain')||!items)
    return {reason:limits.restriction||'发布端缺少整单维护权限，请核对需求、子任务和修复授权'}
  const until=Math.min(Date.parse(providers[0].expiresAt),Date.parse(grant.expiresAt),Date.parse(actor.expiresAt),
    limits.expiresAt?Date.parse(limits.expiresAt):Infinity,items.until)
  if(!(until>Date.now()))return {reason:'发布委托已到期，请核对当前授权'}
  return {grant:{...grant,expiresAt:new Date(until).toISOString()}}
}
async function delegate(ctx:Context,file:string|undefined,r:Row,registrations?:Registrations){
  const {grant,reason}=rolloutGrant(ctx,r,registrations??await sourceRegistrations(file))
  return grant??deny(reason)
}

function status(ctx:Context,v:Row,r:Row,c:Row,result:ReturnType<typeof gate>,receiving?:string){
  const source=r.autonomy.source,history:Row[]=c.rollouts??[],facts:ProviderEvent[]=c.providerFacts??[]
  const latest=history.at(-1)
  const state=rolloutState(ctx,r,c)
  const {deploy,release,mismatch,restore,restored,failed,recoverable}=state
  const pr=facts.findLast(e=>e.kind==='pr'),merged=facts.findLast(e=>e.kind==='merge')
  // An unknown poll may precede the original receipt. Validate that receipt
  // against its approval, but keep the gate closed until the poll is resolved.
  const uncertain=facts.some(e=>e.kind==='recovery'&&e.outcome==='unknown'&&e.operationId!==receiving)
  const action=failed?'rollback':!merged?'merge':'release'
  const stamped=assurance(ctx,r,c,'approval')
  let reason=''
  if(!source.production||!pr||!r.acceptance||!signedCandidate(r.acceptance,c)||r.hold||r.manualHold||r.version!==v.name||
    c!==latestCandidate(ctx,r))reason='签收、候选或版本发生变化'
  else if(ctx.unavailableTargets?.has(r.id))reason='原交付环境或仓库登记已变化'
  else if(mismatch)reason=mismatch.reason
  else if(uncertain)reason='仍有结果未明的外部动作'
  else if(restore)reason=restored?'已核实回退结果，停止本次发布':state.restoreReason+'，停止并升级'
  else if(deploy){
    if(!recoverable)reason='恢复条件尚未核清，停止推广并升级'
    else if(!failed)reason=assurance(ctx,r,c,true).reason||'已核实运行版本、健康检查和业务探针，无需重复发布'
  }else if(stamped.reason||stamped.stamp!==r.acceptance.providerStamp||result.checks.some(check=>check.key!=='runtime'&&!check.ok))reason='发布前置检查尚未通过'
  else if(merged&&(merged.pr!==pr.pr||merged.target!==source.target||merged.mergedCode!==c.code||
    !history.some(a=>a.action==='merge'&&a.intent?.operationId===merged.operationId&&a.observed?.permitted&&a.providerStamp===r.acceptance.providerStamp)))reason='合入结果和获准提交不一致'
  else if(planned(ctx,v).some(w=>w.autonomy?.source&&w.acceptance?.candidateBuild!==c.build))reason='同一版本的托管候选尚未统一构建'
  const pending=latest&&!latest.observed&&(latest.intent||live(ctx,latest))?latest:undefined
  // A pause blocks starts, not original receipts or a separately approved
  // recovery. The publisher can always revoke an unstarted approval.
  if(!reason&&!receiving&&action!=='rollback')reason=rolloutHold(ctx,r,c,action)||
    (pending?.heldAt?'该批准在暂停前签发，请撤销后重新批准':'')
  return {action,reason,pending,pr:pr?.pr,release,scopeRevision:result.scopeRevision,basis:stamped.basis,mismatch,state}
}

// Show the publisher what was observed, independently of permission to act.
// Never borrow a probe from a different deployment or a registration from a
// previous candidate that happened to have the same build name.
function observations(ctx:Context,v:Row,r:Row,c:Row,state:ReturnType<typeof rolloutState>){
  const {deploy,probe,release,restore}=state
  const record=ctx.data.releases.find(x=>x.versionId===v.id&&x.id===r.release&&x.build===c.build&&
    x.details?.some((d:Row)=>d.id===r.id&&signedCandidate(d.acceptance,c)))
  const paired=deploy&&release&&pairedProbe(deploy,probe)&&probe.code===c.code&&probe.digest===c.artifactDigest
  const sample=(e:Extract<ProviderEvent,{kind:'deployment'|'rollback'}>)=>({
    at:new Date(sampledAt(c,e)).toISOString(),build:e.runningBuild,health:e.health})
  return {
    ...(signedCandidate(r.acceptance,c)&&{acceptedAt:r.acceptance.time}),
    ...(deploy&&{deployment:{...sample(deploy),probe:paired?probe.probe:'unknown'}}),
    ...(restore&&restore.environment===r.autonomy.source.production&&{rollback:{...sample(restore),probe:restore.probe}}),
    ...(record&&{registeredAt:record.time,visibleAt:record.visibleAt??undefined})
  }
}

export async function rolloutOptions(ctx:Context,v:Row,result:ReturnType<typeof gate>,file?:string){
  if(!publisher(ctx.actor))return []
  const requirements=planned(ctx,v).filter(r=>r.autonomy?.source?.production&&r.autonomy.candidates.length)
  if(!requirements.length)return []
  // A broken registration blocks a new approval, never a revocation or lookup.
  const registrations=file?await sourceRegistrations(file).catch((error:unknown)=>{
    if((error as {code?:string}).code!=='SOURCE_UNAVAILABLE')throw error
    return []
  }):[]
  const current=['已上线','复盘'].includes(v.state)?gate(ctx,v):result
  return requirements.flatMap(r=>{
    const c=r.autonomy?.candidates.at(-1)
    // Losing sign-off or the source registration cannot undo an external
    // write. Keep its original lookup key visible only to current publishers.
    const history:Row[]=c.rollouts??[]
    if(!r.acceptance&&!history.some(x=>x.versionId===v.id&&(x.intent||!x.observed&&live(ctx,x))))return []
    const s=status(ctx,v,r,c,current),a=s.pending
    const last=s.mismatch?history.find(x=>x.id===s.mismatch!.approvalId&&x.observed):history.findLast(entry=>entry.observed)
    const action=a?.action??s.action
    const {grant,reason:unavailable}=rolloutGrant(ctx,r,registrations)
    const reason=!r.acceptance?'当前签收已失效，请核对原批准和作业':
      a&&!live(ctx,a)?'批准已失效，须核对原作业':a&&(approvalChanged(r,c,a,s)||action!==s.action)?'批准依据已变化，请核对原作业和当前候选':
      s.reason||unavailable||(a&&(a.agentId!==grant?.agentId||a.environment!==grant?.environment)?'发布端或环境已变更，请核对原批准':
        !grant?.actions.includes(action)?'发布端未获此操作的委托，请核对授权范围':'')
    return [{id:r.id,runId:c.runId,scopeRevision:s.scopeRevision,action,reason,build:c.build,code:c.code,
      observations:observations(ctx,v,r,c,s.state),
      ...(!reason&&grant&&{grantExpiresAt:grant.expiresAt}),
      ...(last&&{lastResult:{action:last.action,at:s.mismatch?.at??last.observed.at,operationId:last.intent?.operationId,state:s.mismatch||last.observed.reviewRequired?'review':
        last.observed.absent?'absent':last.observed.permitted?'confirmed':'review'}}),
      environment:r.autonomy.source.production,target:r.autonomy.source.target,rollbackBuild:s.release?.rollbackBuild,
      ...(a&&{approval:{id:a.id,expiresAt:a.expiresAt,started:!!a.intent,operationId:a.intent?.operationId,revoked:!!a.revokedAt}})}]
  })
}

function approvalChanged(r:Row,c:Row,a:Row,s:ReturnType<typeof status>){
  return s.scopeRevision!==a.scopeRevision||r.acceptance?.providerStamp!==a.providerStamp||
    a.pr!==s.pr||a.code!==c.code||a.digest!==c.artifactDigest||a.manifest!==c.manifest||a.build!==c.build
}

export async function changeRollout(ctx:Context,file:string|undefined,type:string,raw:unknown){
  if(!publisher(ctx.actor))return deny()
  const p=type==='version.approveRollout'?approve.parse(raw):revoke.parse(raw)
  const v=ctx.data.versions.find(x=>x.id===p.id),r=findOrder(ctx,p.runId)
  const c=r?.autonomy?.candidates.find((a:Row)=>a.runId===p.runId)
  if(!v||v.revision!==p.revision||!r?.autonomy?.source?.production||!c||r.version!==v.name)return conflict('版本或候选已变化')
  const history:Row[]=c.rollouts??=[]
  if('approvalId' in p){
    const a=history.find(x=>x.id===p.approvalId)
    if(!a||a.revokedAt||a.observed)return conflict('批准已结束')
    a.revokedAt=ctx.now;a.revokedBy=ctx.actor.id
    ctx.emit(type,{id:r.id,revision:r.revision})
    return {id:r.id,approvalId:a.id,revoked:true,pending:!!a.intent}
  }
  const g=gate(ctx,v),s=status(ctx,v,r,c,g)
  if(s.reason||s.pending||s.action!==p.action||s.scopeRevision!==p.scopeRevision)return conflict(s.reason||'该批准已存在或发布条件已变化')
  const grant=await delegate(ctx,file,r)
  if(!grant.actions.includes(p.action)||Date.parse(p.expiresAt)<=Date.now()||Date.parse(p.expiresAt)>Date.parse(grant.expiresAt))return deny('动作或有效期超出发布委托')
  if(p.action==='release'&&(!p.rollbackBuild||!p.rollbackCode||!p.backup||p.rollbackBuild===c.build||p.rollbackCode===c.code)){
    return conflict('生产批准须先冻结备份和可恢复的旧版本')
  }
  const restore=p.action==='rollback'?s.release:p.action==='release'?p:undefined
  const approval={id:uid(),byId:ctx.actor.id,at:ctx.now,agentId:grant.agentId,action:p.action,runId:p.runId,versionId:v.id,
    expiresAt:p.expiresAt,scopeRevision:g.scopeRevision,providerStamp:r.acceptance.providerStamp,manifest:c.manifest,code:c.code,build:c.build,
    digest:c.artifactDigest,pr:s.pr,environment:grant.environment,backup:restore?.backup??'',rollbackBuild:restore?.rollbackBuild??'',rollbackCode:restore?.rollbackCode??''}
  history.push(approval)
  ctx.emit(type,{id:r.id,revision:r.revision})
  return {id:r.id,approvalId:approval.id,action:p.action,expiresAt:p.expiresAt}
}

// An invitation to check a single approval. This read cannot reserve or
// authorize work. An outstanding intent never appears as a fresh action.
export async function rolloutQueue(ctx:Context,file:string|undefined,raw:unknown){
  const {provider,repository,target,environment,offset=0}=agentCommands['automation.rolloutQueue'].parse(raw)
  const {rules,capabilities}=rights(ctx)
  if(rules.mode!=='auto'||rules.paused||!capabilities.includes('maintain'))return deny()
  const sources=await sourceRegistrations(file)
  const grants=sources.filter(s=>s.project===ctx.projectId&&s.provider===provider&&s.repository===repository&&
    s.target===target&&s.rollout?.environment===environment&&s.environments.includes(environment)&&
    Date.parse(s.expiresAt)>Date.now()&&Date.parse(s.rollout!.expiresAt)>Date.now())
  if(grants.length!==1||grants[0].rollout?.agentId!==ctx.actor.id)return deny('须由受托发布端核对指定目标')
  const entries=[]
  for(const r of ctx.data.requirements){
    const order=r.autonomy,source=order?.source
    if(order?.repository!==repository||source?.provider!==provider||source.target!==target||source.production!==environment)continue
    for(const c of order.candidates){
      const a=c.rollouts?.at(-1)
      if(!a||!c.rollouts.some((x:Row)=>x.agentId===ctx.actor.id&&
        (x===a&&!x.observed&&(x.intent||live(ctx,x))||rolloutIssue(c,x)?.recheck)))continue
      // Revalidate the order and every contributing item before disclosure.
      const v=await readCandidate(ctx,file,c.runId,r,c,sources).catch((e:unknown)=>{
        if((e as {status?:number}).status!==403)throw e
      })
      if(!v)continue
      // A later approval may exist when a previous receipt is contradicted.
      // Only request a lookup. Never offer the previous approval for execution.
      for(const past of v.intents){
        if(!past.recheck)continue
        const original=c.rollouts.find((x:Row)=>x.id===past.approvalId)
        entries.push({runId:v.runId,approvalId:original.id,action:original.action,expiresAt:original.expiresAt,
          state:'waiting',reason:'核对原操作回执和运行结果'})
      }
      if(v.approvalId!==a.id||a.observed||a.intent?.identityConflict||!a.intent&&v.state!=='active')continue
      entries.push({runId:v.runId,approvalId:v.approvalId,action:v.action,expiresAt:v.expiresAt,
        state:a.intent?'waiting':'active',reason:a.intent?'已有操作号，仅核对原操作':''})
    }
  }
  entries.sort((a,b)=>Date.parse(a.expiresAt)-Date.parse(b.expiresAt)||a.approvalId.localeCompare(b.approvalId))
  return {items:entries.slice(offset,offset+50),nextCursor:offset+50<entries.length?offset+50:null}
}
export async function rolloutCandidate(ctx:Context,file:string|undefined,runId:string){
  if(!rights(ctx).capabilities.includes('maintain'))return deny()
  const r=findOrder(ctx,runId),c=r?.autonomy?.candidates.find((x:Row)=>x.runId===runId)
  return readCandidate(ctx,file,runId,r,c)
}
async function readCandidate(ctx:Context,file:string|undefined,runId:string,r:Row|undefined,c:Row|undefined,
    registrations?:Awaited<ReturnType<typeof sourceRegistrations>>){
  if(!r?.autonomy?.source?.production||!c)return deny('找不到获权的发布委托')
  const grant=await delegate(ctx,file,r,registrations)
  if(grant.agentId!==ctx.actor.id)return deny()
  const history:Row[]=c.rollouts??[]
  const scoped=history.filter(x=>x.agentId===ctx.actor.id&&grant.actions.includes(x.action)&&grant.environment===x.environment)
  const a=scoped.at(-1)
  const v=a&&ctx.data.versions.find(x=>x.id===a.versionId)
  if(!a||!v)return deny('当前发布端没有对应的单项批准')
  const s=status(ctx,v,r,c,gate(ctx,v))
  const stale=a!==history.at(-1)||!live(ctx,a)||approvalChanged(r,c,a,s)
  const unconfirmed=(x:Row)=>(x.intent?.identityConflict||x.observed?.absent)?rolloutIssue(c,x):undefined
  const issue=unconfirmed(a)
  const state=issue?'waiting':a.observed?'complete':stale?'retired':s.reason||s.action!==a.action?'waiting':'active'
  const {source,repository}=r.autonomy
  const readable=(x:Row)=>x.pr===a.pr&&x.versionId===v.id&&x.code===a.code&&x.build===a.build&&
    x.digest===a.digest&&x.manifest===a.manifest
  const recheck=(x:Row)=>x.observed?.eventId&&c===r.autonomy.candidates.at(-1)&&!c.rejected&&!c.superseded&&
    !ctx.unavailableTargets?.has(r.id)&&rolloutIssue(c,x)?.recheck
  return {project:ctx.projectId,agentId:a.agentId,runId,workId:r.id,versionId:v.id,repository,provider:source.provider,
    base:c.base??source.base,code:a.code,manifest:a.manifest,digest:a.digest,build:a.build,target:source.target,environment:a.environment,
    pr:a.pr,action:a.action,approvalId:a.id,expiresAt:a.expiresAt,backup:a.backup,rollbackBuild:a.rollbackBuild,rollbackCode:a.rollbackCode,
    ...(state==='active'&&a.action!=='rollback'&&s.basis),
    state,reason:issue?issue.reason:a.observed?'原操作已收到来源回读，请核对门禁':stale?'批准已结束或依据变化':s.reason,
    // Keep the lookup key on a conflict, but never advertise the first
    // receipt as confirmation to clients that only read compacted facts.
    intents:scoped.filter(x=>x.intent&&readable(x)).map(x=>({action:x.action,approvalId:x.id,operationId:x.intent.operationId,
      requestDigest:x.intent.requestDigest,...(x.intent.identityConflict?{identityConflict:true}:!unconfirmed(x)&&x.observed?.eventId&&{
        confirmedEvent:x.observed.eventId,...(x.observed.externalId&&{externalId:x.observed.externalId})}),
      ...(recheck(x)&&{recheck:true})}))}
}

export async function reserveRollout(ctx:Context,file:string|undefined,raw:unknown,operationId:string){
  const {runId,manifest,action,approvalId,requestDigest}=agentCommands['automation.reserveRollout'].parse(raw)
  const view=await rolloutCandidate(ctx,file,runId)
  if(view.state!=='active'||approvalId!==view.approvalId||action!==view.action||manifest!==view.manifest)return conflict('请重新核对当前批准和候选')
  const order=findOrder(ctx,runId)!,c=order.autonomy.candidates.at(-1),a=c.rollouts.at(-1)
  if(a.id!==approvalId||a.intent||c.rollouts.some((row:Row)=>row.intent?.operationId===operationId)||
      c.deliveryIntents?.some((row:Row)=>row.operationId===operationId))return conflict('本次批准或操作号已登记，请核对原操作')
  const recoveryBasis=action==='rollback'?rolloutState(ctx,order,c).recoveryBasis:undefined
  if(action==='rollback'&&!recoveryBasis)return conflict('回退前须核清原部署、备份和恢复依据')
  a.intent={operationId,requestDigest,at:ctx.now,identityTracked:true,...(recoveryBasis&&{recoveryBasis})}
  ctx.emit('automation.reserveRollout',{id:view.workId})
  return {operationId,runId,action,reserved:true}
}

// A late result still describes an external effect. Preserve it for the
// original operation, but never let a late or revoked approval open the gate.
export async function observeRollout(ctx:Context,r:Row,c:Row,event:ProviderEvent,file:string){
  const action=event.kind==='merge'?'merge':event.kind==='rollback'?'rollback':
    event.kind==='deployment'&&event.environment===r.autonomy.source.production?'release':undefined
  if(!action||!('operationId' in event))return conflict('受托发布须携带原操作号')
  const a=c.rollouts?.find((x:Row)=>x.action===action&&x.intent&&x.intent.operationId===event.operationId)
  if(!a||!event.operationId||Date.parse(event.at)<Date.parse(a.intent.at)-60000||event.base!==r.autonomy.source.base||
    event.code!==a.code||event.digest!==a.digest||event.kind==='merge'&&(event.pr!==a.pr||event.target!==r.autonomy.source.target)||
    event.kind==='rollback'&&event.environment!==a.environment)conflict('来源与已批准的原操作或产物不符')
  const grant=await delegate(ctx,file,r).catch(()=>undefined)
  const version=ctx.data.versions.find(v=>v.id===a.versionId)
  const before=version&&status(ctx,version,r,c,gate(ctx,version),event.operationId)
  const permitted=!!grant&&grant.agentId===a.agentId&&grant.actions.includes(action)&&grant.environment===a.environment&&
    !!before&&!before.reason&&before.action===action&&!approvalChanged(r,c,a,before)&&a===c.rollouts.at(-1)&&
    live(ctx,a)&&Date.parse(event.at)>=Date.parse(a.intent.at)&&Date.parse(event.at)<=Date.parse(a.expiresAt)&&
    c===latestCandidate(ctx,r)&&!a.revokedAt
  const externalId=event.kind==='merge'?event.pr:'deployment' in event?event.deployment:undefined
  if(!a.observed)a.observed={at:event.at,eventId:event.eventId,permitted,externalId}
  if(!a.observed.permitted)a.observed.reviewRequired=true
}
