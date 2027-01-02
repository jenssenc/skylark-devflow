import { z } from 'zod'
import { alias, commitId, id, incidentChannel, operationId } from './contract.ts'

export const checksum=z.string().regex(/^[0-9a-f]{64}$/)
const result=z.enum(['passed','failed','unknown'])
const status=z.enum(['passed','failed','pending','unknown'])
const at=z.iso.datetime({offset:true})
// Old snapshots can lack the original reservation clock. Never replace it
// with the takeover time, or let Date.parse guess a malformed date.
export const reservationTime=(value:unknown)=>at.safeParse(value).data
const common={provider:alias,project:z.uuid(),repository:alias,eventId:operationId,at,workId:id,runId:z.uuid(),
  code:commitId,base:commitId,manifest:checksum,digest:checksum}
const pull={...common,pr:id,target:id,author:id}
const check=z.strictObject({name:id,status})
export const providerEvent=z.discriminatedUnion('kind',[
  z.strictObject({...common,kind:z.literal('cleanup'),environment:alias,deployment:id,operationId,
    outcome:z.enum(['removed','retained','failed']),evidence:id}),
  z.strictObject({...common,kind:z.literal('monitor'),environment:alias,key:operationId,title:id,channel:incidentChannel.optional(),
    recoveryOf:z.strictObject({id,eventId:operationId}).optional(),
    deployment:id,runningBuild:id,signal:z.enum(['open','recovered','false_alarm']),probe:result,evidence:id}),
  z.strictObject({...pull,kind:z.literal('pr'),operationId:operationId.optional()}),
  z.strictObject({...common,kind:z.literal('merge'),operationId,pr:id,target:id,mergedCode:commitId}),
  z.strictObject({...common,kind:z.literal('rollback'),operationId,environment:alias,deployment:id,
    runningCode:commitId,runningBuild:id,health:result,probe:result}),
  z.strictObject({...pull,kind:z.literal('review'),reviewId:id,reviewer:id,verdict:z.enum(['approved','changes','pending']),
    unresolved:z.int().nonnegative(),requiredChecks:z.array(id).max(64),returnTo:id.optional(),evidence:id.optional()}),
  z.strictObject({...common,kind:z.literal('build'),pipeline:id,build:id,artifact:id,status,checks:z.array(check).max(128),
    operationId:operationId.optional(),returnTo:id.optional(),evidence:id.optional()}),
  z.strictObject({...common,kind:z.literal('deployment'),operationId:operationId.optional(),environment:alias,deployment:id,runningCode:commitId,runningBuild:id,
    health:result,preview:z.url().max(2048).refine(text=>{const u=new URL(text);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash}),expiresAt:at}),
  z.strictObject({...common,kind:z.literal('recovery'),operationId,externalId:id,outcome:z.enum(['confirmed','absent','unknown']),
    rollbackBuild:id,backup:id,compatible:z.boolean(),probe:result}),
])
export type ProviderEvent=z.infer<typeof providerEvent>
export type SourcePolicy=z.infer<typeof import('./contract.ts').autonomousOrder>['source']

// Some providers omit the operation ID on later polls. A separate recovery
// receipt must still refer to the actual PR or deployment. CI may allocate
// several pipeline IDs for one request, so only its operation ID is stable.
export function deliveryIdentityConflict(facts:readonly ProviderEvent[],action:'pr'|'build'|'deployment',
    operationId:string,environment:string,originalId?:string):boolean{
  const current=facts.findLast(e=>e.kind===action&&(e.kind!=='deployment'||e.environment===environment))
  if(current&&'operationId' in current&&current.operationId&&current.operationId!==operationId)return true
  const actual=current?.kind==='pr'?current.pr:current?.kind==='deployment'?current.deployment:undefined
  if(originalId&&actual&&actual!==originalId)return true
  const receipt=facts.findLast(e=>e.kind==='recovery'&&e.operationId===operationId)
  const expected=originalId??actual
  return !!expected&&receipt?.kind==='recovery'&&receipt.outcome==='confirmed'&&receipt.externalId!==expected
}

// Stable serialized input lets independent implementations authenticate the
// same JSON values, including after PostgreSQL changes object key ordering.
export function ordered(value:unknown):unknown{
  if(Array.isArray(value))return value.map(ordered)
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,ordered(v)]))
  return value
}
