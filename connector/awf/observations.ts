import {z} from 'zod'
import {digest} from './files.ts'
import {alias,commitId,id,operationId} from '../../server/automation/contract.ts'
import {checksum,deliveryIdentityConflict,ordered,providerEvent,type ProviderEvent} from '../../server/automation/provider.ts'

const reference={provider:alias,repository:alias,project:z.uuid(),eventId:operationId,at:z.iso.datetime({offset:true}),
  workId:id,runId:z.uuid(),code:commitId,base:commitId,manifest:checksum,digest:checksum}
// Local receipts are deliberately separate from providerEvent. They describe
// approved intents and observed consequences, never issue a PR or deployment.
export const intent=z.strictObject({...reference,kind:z.literal('intent'),operationId,
  action:z.enum(['pr','build','deployment','merge','release','rollback']),environment:alias.optional(),
  payloadDigest:checksum,idempotent:z.boolean(),expiresAt:z.iso.datetime({offset:true}),
  rollbackBuild:id.optional(),rollbackCode:commitId.optional(),backup:id.optional(),compatible:z.boolean().optional()})
export const observation=z.union([providerEvent,intent])
// Explicit opt-in on both sides of the offline export. A local intent is
// never a signed platform event. Cleanup is an observation, not an action.
export const topics=z.enum(['pr','review','build','deployment','recovery','monitor','merge','rollback','cleanup'])
export type Observation=z.infer<typeof observation>
export const canonical=(value:unknown)=>JSON.stringify(ordered(value))
export const exact=(a:Observation,b:{code:string,base:string,digest:string,manifest:string})=>
  a.code===b.code&&a.base===b.base&&a.digest===b.digest&&a.manifest===b.manifest
export const when=(event:Observation)=>Date.parse(event.at)
// A provider can sample the operation while it is still being dispatched.
// A negative lookup must be strictly later, even for second-resolution clocks.
export const absenceAfterStart=(at:string,registered:string,started=registered)=>
  Date.parse(at)>Math.max(Date.parse(registered),Date.parse(started))
export const deploymentKey=(e:Extract<ProviderEvent,{kind:'cleanup'|'deployment'}>)=>
  canonical([e.environment,e.deployment,e.operationId])
// A provider may only timestamp events to the second. Replay the deployment
// before its probe or cleanup even when files arrived in reverse order.
const sequence={intent:0,pr:1,review:2,build:3,merge:4,deployment:5,recovery:6,monitor:7,rollback:8,cleanup:9}
export const observationOrder=(a:Observation,b:Observation)=>when(a)-when(b)||sequence[a.kind]-sequence[b.kind]
export function slot(event:Observation){
  switch(event.kind){
    case 'review':return canonical([event.kind,event.pr,event.reviewer.trim().toLowerCase()])
    case 'intent':case 'recovery':return canonical([event.kind,event.operationId])
    case 'merge':case 'rollback':return canonical([event.kind,event.operationId])
    case 'monitor':return canonical([event.kind,event.environment,event.deployment,event.channel??'monitor',event.key,event.recoveryOf?.id,event.recoveryOf?.eventId])
    case 'cleanup':return canonical([event.kind,event.environment,event.deployment,event.operationId])
    case 'deployment':return canonical([event.kind,event.environment])
    default:return event.kind
  }
}
export function isProvider(event:Observation):event is ProviderEvent{return event.kind!=='intent'}

// Arrival time is not the provider's observation time. Preserve the last
// accepted identity even if an intervening poll returned no evidence.
export const eventClock=z.array(z.strictObject({slot:checksum,eventId:operationId,at:z.iso.datetime({offset:true}),hash:checksum})).max(1024)
export function advanceEvents(prior:z.infer<typeof eventClock>|undefined,events:ProviderEvent[],mode:'receive'|'archive'='receive'){
  const latest=new Map(prior?.map(item=>[item.slot,item]))
  const known=new Map(prior?.map(item=>[item.eventId,item.hash]))
  for(const e of events){
    const key=digest(slot(e)),last=latest.get(key),hash=digest(canonical(e))
    if(known.has(e.eventId)&&known.get(e.eventId)!==hash)throw new Error('同一来源事件号的回执内容不一致')
    known.set(e.eventId,hash)
    // Directory order is arbitrary. During recovery an older archived sample
    // cannot lower the clock or prevent a fresh lookup of the original job.
    if(mode==='archive'&&last&&when(e)<Date.parse(last.at))continue
    if(last&&(when(e)<Date.parse(last.at)||
      when(e)===Date.parse(last.at)&&last.hash!==hash))throw new Error('来源回读迟到或与原事件矛盾')
    latest.set(key,{slot:key,eventId:e.eventId,at:e.at,hash})
  }
  return eventClock.parse([...latest.values()])
}

export function removedPreview(rows:Observation[],deployment:Extract<ProviderEvent,{kind:'deployment'}>){
  return rows.some(e=>e.kind==='cleanup'&&e.outcome==='removed'&&e.environment===deployment.environment&&
    e.deployment===deployment.deployment&&e.operationId===deployment.operationId&&exact(e,deployment)&&
    e.runId===deployment.runId&&e.project===deployment.project&&e.provider===deployment.provider&&
    e.repository===deployment.repository&&e.workId===deployment.workId)
}
// Only the checked summary can expose a usable URL. Preserve the signed
// event bytes in the private archive and the dedicated relay unchanged.
export function withoutPreview(e:ProviderEvent){
  if(e.kind!=='deployment')return e
  const {preview,...facts}=e
  return facts
}

// Routing is optional. When supplied, the reference is a member of the
// original manifest, never a task inferred from the wording of a review.
export function validReturn(event:Observation,sources?:{kind:string,id:string}[]){
  if(event.kind!=='review'&&event.kind!=='build'||!event.returnTo)return true
  return !!event.evidence&&(event.kind==='review'?event.verdict==='changes':event.status==='failed')&&
    (!sources||sources.some(s=>s.kind==='task'&&s.id===event.returnTo))
}

// These event kinds carry the provider's object number. A build's external
// job ID need not be the pipeline or artifact ID on a custom provider.
export function externalNumber(event:Observation|undefined){
  if(event?.kind==='pr'||event?.kind==='merge')return event.pr
  if(event?.kind==='deployment'||event?.kind==='rollback')return event.deployment
}

// Return the original operation reference even for an unconfirmed upstream result.
// An absence is not permission for the connector to initiate any external write.
export function reconcile(rows:Observation[]){
  const intents=rows.filter(r=>r.kind==='intent')
  const facts=rows.filter(isProvider)
  const byOperation=new Map<string,ProviderEvent[]>()
  for(const event of facts)if('operationId' in event&&event.operationId){
    const list=byOperation.get(event.operationId)??[]
    list.push(event)
    byOperation.set(event.operationId,list)
  }
  return intents.map(intent=>{
    const {operationId,action,environment}=intent
    const since=when(intent)
    const history=byOperation.get(operationId)?.filter(e=>when(e)>=since)??[]
    const receipt=history.findLast(e=>e.kind==='recovery')
    // A release is observed as a deployment. Pin its first external ID as
    // well as the operation ID, including when the first export was offline.
    const kind=action==='release'?'deployment':action
    const matches=(r:ProviderEvent)=>r.kind===kind&&(!environment||!('environment' in r)||r.environment===environment)
    const observed=history.findLast(matches)
    const actual=externalNumber(observed)
    // A -> B -> A is still two different resources under one operation.
    // CI can allocate multiple pipelines for a single request. An absent
    // or unknown probe is not a confirmed external resource either.
    const identities=new Set<string>()
    if(action!=='build')for(const event of history){
      const number=event.kind==='recovery'&&event.outcome==='confirmed'?event.externalId:
        matches(event)?externalNumber(event):undefined
      if(number)identities.add(number)
    }
    const original=identities.values().next().value
    // A signed recovery may reach us before the actual PR, pipeline or
    // deployment. A later negative poll cannot erase that earlier effect.
    const acknowledged=receipt?.outcome==='absent'&&history.some(e=>e.kind==='recovery'&&e.outcome==='confirmed')
    const conflict=identities.size>1||
      (action==='pr'||action==='build'||action==='deployment')&&
      deliveryIdentityConflict(facts.filter(e=>when(e)>=since),action,operationId,environment??'',original)
    const outcome=conflict||observed&&!exact(observed,intent)||receipt&&!exact(receipt,intent)?'unknown':
      (observed||acknowledged)&&receipt?.outcome==='absent'?observed&&when(observed)>when(receipt)?'confirmed':'unknown':
      receipt?.outcome==='absent'&&!absenceAfterStart(receipt.at,intent.at)?'unknown':
      receipt?.outcome??(observed?'confirmed':'unknown')
    const next=outcome==='confirmed'?'reuse':outcome==='absent'&&['pr','build','deployment'].includes(action)&&intent.idempotent&&Date.parse(intent.expiresAt)>Date.now()
      ?'recheck-authorization':'hold'
    const externalId=outcome==='confirmed'?actual??(receipt?.outcome==='confirmed'?receipt.externalId:undefined):receipt?.externalId
    return {operationId,action,environment,outcome,externalId,observed:observed?.eventId,next}
  })
}

export function maintenance(rows:Observation[]){
  type Monitor=Extract<ProviderEvent,{kind:'monitor'}>
  type Deployment=Extract<ProviderEvent,{kind:'deployment'}>
  type Probe=Extract<ProviderEvent,{kind:'recovery'}>
  const incidents=new Map<string,{last:Monitor,occurrences:number,verified:boolean}>()
  const running=new Map<string,Deployment>(),changed=new Map<string,number>()
  const probes=new Map<string,Probe>(),failed=new Map<string,number>()
  const releases=new Map<string,Extract<Observation,{kind:'intent'}>>()
  // Recovery has no environment. Follow the actual deployment's operation
  // rather than a deployment number that staging and production can share.
  function verified(signal:Monitor){
    const live=running.get(signal.environment)
    if(!live?.operationId||!exact(live,signal)||live.health!=='passed'||live.runningCode!==signal.code||
      live.deployment!==signal.deployment||live.runningBuild!==signal.runningBuild)return false
    const proof=probes.get(live.operationId),release=releases.get(live.operationId)
    return !!proof&&when(proof)>=when(live)&&exact(proof,live)&&proof.externalId===live.deployment&&
      proof.outcome==='confirmed'&&proof.compatible&&proof.probe==='passed'&&proof.rollbackBuild!==live.runningBuild&&
      (!release||release.environment===live.environment&&release.compatible!==false&&
        (!release.backup||release.backup===proof.backup)&&(!release.rollbackBuild||release.rollbackBuild===proof.rollbackBuild))
  }
  for(const event of rows){
    if(event.kind==='intent'&&event.action==='release')releases.set(event.operationId,event)
    if(event.kind==='recovery'){
      probes.set(event.operationId,event)
      if(event.outcome!=='confirmed'||event.probe!=='passed'||!event.compatible)failed.set(event.operationId,when(event))
    }
    if(event.kind==='rollback')changed.set(event.environment,Infinity)
    if(event.kind==='deployment'){
      const {environment}=event,prior=running.get(environment)
      if(event.health!=='passed'||prior&&(prior.operationId!==event.operationId||prior.deployment!==event.deployment||prior.runningCode!==event.runningCode||
        prior.runningBuild!==event.runningBuild||!exact(prior,event)))
        changed.set(environment,Math.max(changed.get(environment)??-Infinity,when(event)))
      running.set(environment,event)
    }
    if(event.kind!=='monitor')continue
    const key=slot(event),prior=incidents.get(key)
    incidents.set(key,{last:event,occurrences:(prior?.occurrences??0)+Number(event.signal==='open'),verified:verified(event)})
  }
  return [...incidents.values()].map(({last,occurrences,verified:atSignal})=>{
    const {provider,environment,deployment,runningBuild,workId,signal,key,probe,eventId,recoveryOf,channel}=last
    const live=running.get(environment)
    // A monitor-only export can still describe its own signals. When runtime
    // evidence is present, require health both at the signal and now. A green
    // read after an interruption cannot revive an earlier or simultaneous signal.
    const barrier=Math.max(changed.get(environment)??-Infinity,failed.get(live?.operationId??'')??-Infinity)
    const stale=when(last)<=barrier||live&&(!atSignal||!verified(last))
    const disposition=signal==='open'?'investigate':probe!=='passed'||stale?'pending':
      recoveryOf?'verify-origin':occurrences?signal:'pending'
    return {eventId,workId,environment,deployment,runningBuild,disposition,probe,
      ...(recoveryOf?{recoveryOf}:{occurrences}),source:'monitor/'+provider,...(channel&&{channel}),key}
  })
}
