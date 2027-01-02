import {readFile} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {z} from 'zod'
import {fail,type Context} from '../core.ts'
import {agentCommands,alias,autonomousOrder,commitId,id} from './contract.ts'
import {ordered,reservationTime} from './provider.ts'
import {assurance,deliveryObservations,removedPreview,sampledAt,unresolvedIntents,unsettledRollout,type DeliveryAction} from './assurance.ts'
import {canAggregate,composition,orderBlock} from './autonomy.ts'
import {conflict,deny,inScope,rights,type Row,type Work} from './queue.ts'
import {permits,policyForWork} from './limits.ts'
import type {ProviderEvent} from './provider.ts'

const registration=z.strictObject({project:z.uuid(),agentId:z.uuid(),provider:alias,repository:alias,target:z.string().min(1).max(128),
  environments:z.array(alias).min(1).max(16),topics:z.array(z.enum(['pr','review','build','deployment','recovery','monitor','merge','rollback','cleanup'])).min(1),
  keyEnv:z.string().regex(/^DEVFLOW_SOURCE_[A-Z0-9_]+$/),expiresAt:z.iso.datetime({offset:true}),
  previewOrigins:z.array(z.url().refine(text=>{const u=new URL(text);return u.protocol==='https:'&&text===u.origin})).min(1).max(32).optional(),
  workflow:z.strictObject({environment:alias,base:commitId,requiredChecks:z.array(id).min(1).max(64),production:alias.optional()}).optional(),
  rollout:z.strictObject({agentId:z.uuid(),environment:alias,actions:z.array(z.enum(['merge','release','rollback'])).min(1).max(3),
    expiresAt:z.iso.datetime({offset:true})}).optional(),
  delivery:z.array(z.strictObject({agentId:z.uuid(),environment:alias,actions:z.array(z.enum(['pr','build','deployment'])).max(3),
    expiresAt:z.iso.datetime({offset:true})})).max(64).optional()})
export async function sourceRegistrations(file?:string){
  if(!file||!isAbsolute(file))return deny('未启用受托的交付来源')
  try{return z.array(registration).max(64).parse(JSON.parse(await readFile(file,'utf8')))}
  catch{return fail(503,'交付来源配置不可用','SOURCE_UNAVAILABLE')}
}

// Only the registered alias and the immutable requirements for this build are
// selectable. A runner's self-reported profile cannot create a hosted target.
export async function deliveryTargets(ctx:Context,file?:string){
  if(!file)return []
  const targets=(await sourceRegistrations(file)).filter(x=>x.project===ctx.projectId&&x.workflow&&Date.parse(x.expiresAt)>Date.now())
  return targets.flatMap(({provider,repository,target,workflow,environments})=>{
    if(!workflow||!environments.includes(workflow.environment)||workflow.production===workflow.environment||
      workflow.production&&!environments.includes(workflow.production))return []
    const {environment,...configuration}=workflow
    return [{repository,environment,source:{provider,target,...configuration}}]
  })
}
const targetKey=(t:Row)=>JSON.stringify(ordered({repository:t.repository,environment:t.environment,
  source:{...t.source,requiredChecks:[...t.source.requiredChecks??[]].sort()}}))
// An old selection is not an ongoing grant. An absent or broken optional
// registration only stops the affected hosted orders, not ordinary work.
export async function refreshTargets(ctx:Context,file?:string){
  const controlled=ctx.data.requirements.filter(r=>r.autonomy?.source&&r.stage!=='已上线')
  ctx.rebuildTargets=undefined
  ctx.unavailableTargets=undefined
  if(!controlled.length)return
  const keys=(await deliveryTargets(ctx,file).catch(()=>[])).map(targetKey)
  ctx.unavailableTargets=new Set()
  for(const r of controlled){
    const a=r.autonomy,source=a.source,key=targetKey(a)
    if(keys.filter(k=>k===key).length!==1)ctx.unavailableTargets.add(r.id)
    const c=a.candidates.at(-1),original=c?.pullOrigin
    const pr=c?.providerFacts?.find((e:ProviderEvent)=>e.kind==='pr')
    // The signed PR and the registered workflow can arrive in either order.
    // A read only offers a rebuild. It cannot change a candidate or its base.
    if(!pr||pr.base===source.base||!original||pr.pr!==original.pr||pr.author!==original.author||
      pr.target!==source.target||pr.target!==original.target||pr.code!==c.code||pr.digest!==c.artifactDigest||
      c.base!==source.base||c.rejected||c.superseded||r.acceptance||r.hold||r.manualHold||
      c.manifest!==composition(ctx,r)?.manifest||unresolvedIntents(c,a.environment).length||unsettledRollout(c)||
      c.providerFacts.some((e:ProviderEvent)=>e.kind==='recovery'&&e.outcome==='unknown'||e.kind==='merge'||
        e.kind==='rollback'||e.kind==='deployment'&&e.environment===source.production)||
      c.rollouts?.some((a:Row)=>a.intent&&!a.observed?.absent)||
      ctx.data.runs.some(run=>run.orderId===r.id&&['运行中','状态未知','已暂停','已撤销'].includes(run.state)))continue
    const next=targetKey({...a,source:{...source,base:pr.base}})
    if(keys.filter(k=>k===next).length===1){
      ctx.rebuildTargets??=new Map()
      ctx.rebuildTargets.set(r.id,{base:pr.base,eventId:pr.eventId,runId:c.runId})
    }
  }
}
export async function checkDeliveryTarget(ctx:Context,file:string|undefined,raw:unknown){
  const {repository,environment,source}=autonomousOrder.parse(raw)
  if(!source)return
  const approved=await deliveryTargets(ctx,file)
  const key=targetKey({repository,environment,source})
  if(approved.filter(a=>targetKey(a)===key).length!==1)deny('托管仓库、环境或必需检查与当前登记不一致')
}

// Delivery is distinct from the right to plan. The bridge registration names
// the writer for each environment. A signing identity alone grants no writes.
export async function deliveryCandidate(ctx:Context,file:string|undefined,runId:string){
  const {rules,capabilities}=rights(ctx)
  const agentId=ctx.actor.id
  const order=ctx.data.requirements.find(r=>r.autonomy?.candidates.some((c:Row)=>c.runId===runId))
  if(!order?.autonomy?.source||!capabilities.includes('plan'))return deny('无法核对该候选的交付委托')
  const {repository,environment,source}=order.autonomy
  const candidate=order.autonomy.candidates.find((c:Row)=>c.runId===runId)
  const work:Work={kind:'requirement',item:order,req:order}
  const limit=policyForWork(ctx,rules)(work)
  if(limit.mode!=='auto'||limit.paused||!inScope(work,limit)||!permits(limit,agentId,'plan')||!canAggregate(ctx,order,'plan'))return deny()
  const entries=(await sourceRegistrations(file)).filter(x=>x.project===ctx.projectId&&x.provider===source.provider&&x.repository===repository&&
    x.target===source.target&&x.environments.includes(environment)&&Date.parse(x.expiresAt)>Date.now())
  const permissions=entries.flatMap(x=>x.delivery??[]).filter(g=>g.agentId===agentId&&g.environment===environment&&Date.parse(g.expiresAt)>Date.now())
  if(permissions.length!==1||environment===source.production)return deny('未获本次测试交付委托')
  const cannot=orderBlock(ctx,work,'plan')
  const changed=candidate!==order.autonomy.candidates.at(-1)||candidate.rejected||candidate.superseded||!!removedPreview(ctx,order,candidate)||
    candidate.manifest!==composition(ctx,order)?.manifest||!candidate.artifactDigest
  const closed=changed||!!cannot||order.acceptance||order.stage==='已上线'
  if(closed&&candidate.byId!==agentId&&!candidate.deliveryIntents?.some((i:Row)=>i.agentId===agentId))return deny('无法核对原作业')
  const facts=(candidate.providerFacts as ProviderEvent[]??[]).filter(e=>!['merge','rollback','monitor'].includes(e.kind)&&(e.kind!=='deployment'||e.environment===environment)&&
    (e.kind!=='recovery'||candidate.deliveryIntents?.some((i:Row)=>i.operationId===e.operationId)))
  const proof=assurance(ctx,order,candidate)
  const reservations:Row[]=candidate.deliveryIntents??[]
  const granted=permissions[0]
  const allowedActions:DeliveryAction[]=[]
  const expired=!(Date.parse(candidate.expiresAt)>Date.now())
  if(!closed&&!expired&&proof.next&&granted.actions.includes(proof.next)&&!reservations.some(i=>i.action===proof.next&&i.agentId!==agentId))allowedActions.push(proof.next)
  // An independently tested preview may still expire while the PM is away.
  // Retain the existing read-only watch until signoff or retirement.
  const state=changed?'retired':order.acceptance||order.stage==='已上线'?'complete':allowedActions.length?'active':'waiting'
  return {project:ctx.projectId,agentId,workId:order.id,runId,repository,provider:source.provider,base:candidate.base??candidate.superseded?.base??source.base,code:candidate.code,
    manifest:candidate.manifest,digest:candidate.artifactDigest,build:candidate.build,target:source.target,environment,
    requiredChecks:source.requiredChecks,allowedActions,facts,state,reason:changed?'原候选已被替换或退回':state==='complete'?'':cannot||
      (!proof.reason?'测试部署有效，等待独立回归或产品签收，只回读原部署':expired?'本地候选已过期，只允许核对原作业':proof.reason),
    intents:reservations.filter(i=>i.agentId===agentId).map(intent=>{
      const {operationId,action,requestDigest,confirmedEvent,externalId,identityConflict,recoveryConfirmed}=intent
      // Return only the clocks of this reservation. The original signed
      // events and their review timestamps must stay unchanged.
      const {realized,recovery}=deliveryObservations(facts,intent)
      const reservedAt=reservationTime(intent.at)
      return {operationId,action,requestDigest,...(reservedAt&&{reservedAt}),
        ...(identityConflict?{identityConflict:true}:{confirmedEvent}),...(externalId&&{externalId}),
        ...(recoveryConfirmed&&{recoveryConfirmed:true}),
        ...(realized&&sampledAt(candidate,realized)>Date.parse(realized.at)&&{observedAt:new Date(sampledAt(candidate,realized)).toISOString()}),
        ...(recovery&&sampledAt(candidate,recovery)>Date.parse(recovery.at)&&{recoveryAt:new Date(sampledAt(candidate,recovery)).toISOString()})}
    })}
}

// Serialized with every change to the candidate, including a takeover. A
// process restart, expiry or different machine must not mint a second intent.
export async function reserveDelivery(ctx:Context,file:string|undefined,raw:unknown,operationId:string){
  const input=agentCommands['automation.reserveDelivery'].parse(raw)
  const {runId,manifest,action}=input
  const view=await deliveryCandidate(ctx,file,runId)
  if(view.manifest!==manifest||!view.allowedActions.includes(action))return conflict('该候选或执行步骤已变化，请重新核对')
  const candidate=ctx.data.requirements.find(r=>r.id===view.workId)!.autonomy.candidates.at(-1)
  const intents:Row[]=candidate.deliveryIntents??=[]
  if(intents.some(i=>i.action===action||i.operationId===operationId)||candidate.rollouts?.some((a:Row)=>a.intent?.operationId===operationId))
    return conflict('该候选动作或操作号已登记，请核对原记录')
  intents.push({...input,operationId,agentId:ctx.actor.id,at:ctx.now,environment:view.environment,identityTracked:true,
    ...(action==='build'&&{recoveryTracked:true})})
  ctx.emit('automation.reserveDelivery',{id:view.workId})
  return {operationId,runId,action,reserved:true}
}
