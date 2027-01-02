import type {ProjectData} from '../core.ts'
import type {Connection,Database} from '../db.ts'
import {pairedProbe,proofSlot} from './assurance.ts'
import type {ProviderEvent} from './provider.ts'
import type {Row} from './queue.ts'

// The compact facts below replace older observations. Pin contradictions on
// the original operation so that a later return to the first ID cannot hide
// an intervening second PR or deployment. CI may have multiple pipeline IDs.
export function pinIdentity(candidate:Row,event:ProviderEvent){
  if(!('operationId' in event)||!event.operationId)return
  const id=event.operationId
  const approval=candidate.rollouts?.find((a:Row)=>a.intent?.operationId===id)
  const intent=approval?.intent??candidate.deliveryIntents?.find((i:Row)=>i.operationId===id)
  if(!intent||intent.identityConflict)return
  const action=approval?.action??intent.action
  // A build can fan out to multiple pipelines. Remember that an effect was
  // confirmed without treating any one pipeline ID as the identity of CI.
  if(action==='build'){
    if(event.kind==='recovery'&&event.outcome==='confirmed')intent.recoveryConfirmed=true
    return
  }
  const identity=(e:ProviderEvent)=>{
    if(!('operationId' in e)||e.operationId!==id)return
    if(e.kind==='recovery')return e.outcome==='confirmed'?e.externalId:undefined
    if(e.kind==='pr'||e.kind==='merge')return e.kind===action?e.pr:undefined
    if((e.kind==='deployment'||e.kind==='rollback')&&e.kind===(action==='release'?'deployment':action)&&
        e.environment===(approval?.environment??intent.environment))return e.deployment
  }
  const incoming=identity(event)
  if(!incoming)return
  const ids=new Set([approval?.observed?.externalId,intent.externalId,...(candidate.providerFacts??[]).map(identity),incoming].filter(Boolean))
  if(ids.size>1)intent.identityConflict={eventId:event.eventId,at:event.at}
  else intent.externalId??=incoming
}

// A deployment receipt can arrive after several identical probes. Only if
// their compacted time window straddles deployment, recover the first signed
// copy inside that window. Never restore an older verdict or trust a clock
// without its matching receipt. Call under the same project revision.
export async function restoreDeploymentProbe(db:Connection|Database,project:string,revision:string|number,candidate:Row,production:string){
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  const deploy=facts.findLast(e=>e.kind==='deployment'&&e.environment===production)
  if(deploy?.kind!=='deployment'||!deploy.operationId||deploy.project!==project)return
  const probe=facts.findLast(e=>e.kind==='recovery'&&e.operationId===deploy.operationId)
  if(probe?.kind!=='recovery'||probe.outcome!=='confirmed'||probe.externalId!==deploy.deployment)return
  const until=candidate.lastObserved?.[proofSlot(probe)]
  if(!(Date.parse(probe.at)<Date.parse(deploy.at)&&Date.parse(deploy.at)<=Date.parse(until)))return
  const {eventId,at,...content}=probe
  const {rows:[match]}=await db.query<{observed:ProviderEvent}>(
    `SELECT observed FROM df_provider_evidence WHERE project_id=$1 AND provider=$2 AND revision<=$3
       AND observed - 'at' - 'eventId' = $4::jsonb
       AND (observed->>'at')::timestamptz BETWEEN $5::timestamptz AND $6::timestamptz
     ORDER BY revision LIMIT 1`,[project,deploy.provider,revision,JSON.stringify(content),deploy.at,until])
  if(match&&pairedProbe(deploy,match.observed))facts[facts.indexOf(probe)]=match.observed
}

// Older snapshots compacted A → B → A to just A. Read the original evidence
// at the same project revision, independent of today's operator registration.
// Only a subsequent normal snapshot write persists this derived information.
export async function restoreIdentities(db:Connection|Database,project:string,revision:string|number,state:ProjectData){
  const legacy:{candidate:Row,intent:Row,scope:Row}[]=[]
  for(const req of state.requirements){
    const order=req.autonomy
    if(!order?.source)continue
    const current=order.candidates?.at(-1)
    if(current&&order.source.production)await restoreDeploymentProbe(db,project,revision,current,order.source.production)
    for(const candidate of order.candidates??[]){
      const collect=(intent:Row|undefined)=>{
        if(!intent?.operationId||intent.identityConflict)return
        // Older builds already carried identityTracked but skipped recovery.
        if(intent.action==='build'?intent.recoveryTracked||intent.confirmedEvent:intent.identityTracked)return
        legacy.push({candidate,intent,scope:{project,provider:order.source.provider,repository:order.repository,
          workId:req.id,runId:candidate.runId,manifest:candidate.manifest,operationId:intent.operationId}})
      }
      for(const i of candidate.deliveryIntents??[])collect(i)
      for(const a of candidate.rollouts??[])collect(a.intent)
    }
  }
  if(!legacy.length)return
  // Collapse repeated polls of the same external resource in PostgreSQL.
  // Do not fold independent pipelines sharing a CI operation into this check.
  const {rows}=await db.query<{slot:number,observed:ProviderEvent}>(
    `SELECT slot, observed FROM (
       SELECT DISTINCT ON (slot, observed->>'kind', observed->>'environment',
         coalesce(observed->>'externalId',observed->>'pr',observed->>'deployment'))
         (k.ord-1)::int AS slot, e.revision, e.observed
       FROM df_provider_evidence e JOIN jsonb_array_elements($3::jsonb) WITH ORDINALITY k(binding,ord)
         ON e.observed->>'operationId'=k.binding->>'operationId' AND e.observed @> k.binding
       WHERE e.project_id=$1 AND e.revision<=$2 AND e.provider=k.binding->>'provider'
         AND (observed->>'kind' IN ('pr','merge','deployment','rollback') OR
              observed->>'kind'='recovery' AND observed->>'outcome'='confirmed')
       ORDER BY slot, observed->>'kind', observed->>'environment',
         coalesce(observed->>'externalId',observed->>'pr',observed->>'deployment'), e.revision
     ) first_seen ORDER BY revision`,[project,revision,JSON.stringify(legacy.map(l=>l.scope))])
  for(const {slot,observed} of rows)pinIdentity(legacy[slot].candidate,observed)
  for(const {intent} of legacy){
    if(intent.action==='build')intent.recoveryTracked=true
    else intent.identityTracked=true
  }
}
