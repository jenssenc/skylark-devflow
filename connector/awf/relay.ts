import {constants} from 'node:fs'
import {lstat,open,opendir,realpath,unlink} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {isAbsolute,join} from 'node:path'
import {z} from 'zod'
import {checksum} from '../../server/automation/provider.ts'
import {alias,operationId} from '../../server/automation/contract.ts'
import {ApiError,definitiveRejection} from '../api.ts'
import {workflow} from '../sdk.ts'
import {authority,candidate,readEvidence} from './evidence.ts'
import {bindWorkspace,checkExternalDirectory,checkJobParent,digest,loadJson,missing,mutex,privateDir,saveJson} from './files.ts'
import {canonical,slot,topics,when} from './observations.ts'
import {contains,readConfig} from './settings.ts'

const path=z.string().refine(isAbsolute)
const registration=z.strictObject({
  enabled:z.literal(true),url:z.string().url(),project:z.uuid(),agentId:z.uuid(),provider:alias,repository:alias,
  expiresAt:z.iso.datetime({offset:true}),tokenFile:path,keyFile:path,authorityDigest:checksum,
  automatic:z.boolean().default(false),discoverFrom:z.iso.datetime({offset:true}).optional(),intervalSeconds:z.int().min(15).max(1800).default(60),
  topics:z.array(topics).min(1).max(topics.options.length),
})
const blocked=()=>new ApiError(403,'RELAY_DENIED','未获当前来源的独立转发权限或证据已变化')
async function secret(path:string){
  const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const info=await f.stat()
    if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid?.()||info.mode&0o077||info.size>16384||!info.size)throw blocked()
    return (await f.readFile('utf8')).trimEnd()
  }finally{await f.close()}
}

// This entry point is separate from the model, Worker and upstream program.
// Only a pinned public-key export can supply a fact to the SDK. It accepts no
// event body from argv, stdin, local command stdout or a job's evidence file.
async function settings(env:NodeJS.ProcessEnv){
  const file=path.parse(env.DEVFLOW_AWF_CONFIG),config=await readConfig(file)
  const sourceFile=path.parse(env.DEVFLOW_AWF_EVIDENCE),relayFile=path.parse(env.DEVFLOW_AWF_RELAY)
  await Promise.all([checkJobParent(sourceFile),checkJobParent(relayFile)])
  const p=registration.parse(await loadJson(relayFile,true,65536))
  const src=authority.parse(await loadJson(sourceFile))
  if(!config.upstream||config.upstream.project!==p.project||config.upstream.provider!==p.provider||
      config.profile.repository!==p.repository||config.upstream.target!==src.target||Date.parse(config.upstream.expiresAt)<=Date.now()||
      Date.parse(src.expiresAt)<=Date.now()||p.project!==src.project||p.provider!==src.provider||p.repository!==src.repository||
      new Set([file,sourceFile,relayFile,p.keyFile,p.tokenFile]).size!==5||
      p.topics.some(t=>!src.topics.includes(t))||Date.parse(p.expiresAt)<=Date.now()||digest(canonical(src))!==p.authorityDigest)throw blocked()
  const excluded=await Promise.all([config.root,config.source,config.store,src.inbox,src.state,
    ...(config.capacity?[config.capacity.directory]:[])].map(dir=>realpath(dir)))
  const [root,,store,inbox,state,pool]=excluded
  if(pool&&[inbox,state].some(dir=>contains(pool,dir)||contains(dir,pool)))throw blocked()
  for(const name of [file,sourceFile,relayFile,p.tokenFile,p.keyFile])if(await realpath(name)!==name||excluded.some(dir=>contains(dir,name)))throw blocked()
  await Promise.all([checkJobParent(p.tokenFile),checkJobParent(p.keyFile),checkExternalDirectory(inbox),checkExternalDirectory(state)])
  // A separately provisioned read-only mirror may have no markers. A
  // positive mismatch, however, cannot be overridden by a matching UUID.
  await bindWorkspace({root,store,profile:config.profile},p.project,p.url,'mirror')
  return {file,sourceFile,config,p,src,pin:digest(canonical([config,p,src]))}
}

export async function relayEvidence(env:NodeJS.ProcessEnv,runId:string,signal:AbortSignal,pin?:string,discovered?:string){
  z.uuid().parse(runId)
  const {file,sourceFile,config,p,src,pin:current}=await settings(env)
  if(pin&&(!p.automatic||pin!==current))throw blocked()
  const dir=await privateDir(join(await privateDir(await realpath(src.state)),'receipts-'+digest(canonical([p.url,p.agentId]))))
  const unlock=await mutex(join(dir,'lock'))
  try{
    const cursor=join(dir,digest(canonical([p.project,p.provider,runId]))+'.pending')
    const pending=z.object({eventId:operationId,fingerprint:checksum}).optional().parse(await loadJson(cursor))
    const report=await readEvidence(file,sourceFile,runId,p.authorityDigest,pending?.eventId)
    if(discovered&&discovered!==report.manifest)throw blocked()
    const events=report.events.filter(e=>p.topics.includes(e.kind)).sort((left,right)=>
      Number(right.eventId===pending?.eventId)-Number(left.eventId===pending?.eventId)||Number(left.kind==='cleanup')-Number(right.kind==='cleanup'))
    if(pending&&(events[0]?.eventId!==pending.eventId||digest(canonical(events[0]))!==pending.fingerprint))throw blocked()
    if(!events.length)return {runId,submitted:[]}
    const client=workflow({url:p.url,project:p.project,token:await secret(p.tokenFile)},signal)
    const key=await secret(p.keyFile)
    const auth=await client.contract()
    if(auth.principal!==p.agentId||auth.mode!=='auto'||auth.paused||Buffer.byteLength(key)<32)throw blocked()
    const submitted=[],superseded:string[]=[]
    // A fresh alert can invalidate the original alert ID between export and
    // delivery. Only an acknowledged later probe of the same maintenance
    // item and deployment can retire a rejected link. Keep both signed rows.
    const recoveryKey=(e:typeof events[number])=>e.kind==='monitor'&&e.recoveryOf?
      canonical([e.environment,e.deployment,e.channel??'monitor',e.key,e.recoveryOf.id]):undefined
    const recovered=new Map<string,number>(),conflicts:{key:string,eventId:string,at:number}[]=[]
    // A late export must not displace a newer acknowledged state. Keep its
    // signed bytes locally. Never compact monitor events across incidents.
    const acknowledged=new Set<string>(),latest=new Map<string,number>()
    const receiptPath=(id:string)=>join(dir,digest(canonical([p.project,p.provider,id]))+'.json')
    const first=new Map<string,number>()
    for(const e of events)if(e.kind!=='monitor')first.set(slot(e),Math.min(first.get(slot(e))??Infinity,when(e)))
    for(const e of report.history??events){
      if(!p.topics.includes(e.kind))continue
      const recovery=recoveryKey(e)
      if(e.kind==='monitor'?!recovery:when(e)<(first.get(slot(e))??Infinity))continue
      const prior=await loadJson<{fingerprint:string,revision?:number}>(receiptPath(e.eventId))
      if(prior&&prior.fingerprint!==digest(canonical(e)))throw blocked()
      if(prior?.revision){
        acknowledged.add(e.eventId)
        if(recovery)recovered.set(recovery,Math.max(recovered.get(recovery)??-Infinity,when(e)))
        else latest.set(slot(e),Math.max(latest.get(slot(e))??-Infinity,when(e)))
      }
    }
    for(const e of events){
      signal.throwIfAborted()
      if(acknowledged.has(e.eventId)){
        if(pending?.eventId===e.eventId)await unlink(cursor)
        continue
      }
      const recovery=recoveryKey(e)
      const outdated=recovery?(recovered.get(recovery)??-Infinity)>when(e):
        e.kind!=='monitor'&&(latest.get(slot(e))??-Infinity)>=when(e)
      if(outdated&&pending?.eventId!==e.eventId){
        superseded.push(e.eventId)
        continue
      }
      const production=e.kind==='merge'||e.kind==='rollback'||e.kind==='monitor'||e.kind==='deployment'&&e.environment!==config.profile.environment
      const allowed=e.kind==='recovery'?auth.capabilities.some((c:string)=>['maintain','plan'].includes(c)):
        auth.capabilities.includes(production?'maintain':'plan')
      if(Math.min(Date.parse(p.expiresAt),Date.parse(src.expiresAt),Date.parse(config.upstream!.expiresAt))<=Date.now()||
        !allowed)throw blocked()
      const file=receiptPath(e.eventId)
      const fingerprint=digest(canonical(e))
      const prior=await loadJson<{fingerprint:string,revision?:number}>(file)
      if(prior&&prior.fingerprint!==fingerprint)throw blocked()
      if(prior?.revision){
        if(pending?.eventId===e.eventId)await unlink(cursor)
        continue
      }
      // The service deduplicates the same principal, event ID and canonical
      // payload. On interruption repeat only that exact signed observation.
      await saveJson(file,{fingerprint,eventId:e.eventId,runId})
      if((await settings(env)).pin!==current)throw blocked()
      await saveJson(cursor,{fingerprint,eventId:e.eventId})
      const receipt=await client.submitEvidence(e,key).catch(async error=>{
        if(error instanceof ApiError&&definitiveRejection(error)&&error.code!=='IDEMPOTENCY_CONFLICT')await unlink(cursor)
        if(recovery&&error instanceof ApiError&&error.status===409&&error.code==='AUTOMATION_CONFLICT'){
          conflicts.push({key:recovery,eventId:e.eventId,at:when(e)})
          return
        }
        throw error
      })
      if(!receipt)continue
      await saveJson(file,{fingerprint,eventId:e.eventId,runId,revision:receipt.revision})
      await unlink(cursor)
      if(recovery)recovered.set(recovery,Math.max(recovered.get(recovery)??-Infinity,when(e)))
      if(e.kind!=='monitor')latest.set(slot(e),Math.max(latest.get(slot(e))??-Infinity,when(e)))
      submitted.push({eventId:e.eventId,revision:receipt.revision})
    }
    for(const conflict of conflicts){
      if((recovered.get(conflict.key)??-Infinity)<=conflict.at)
        throw new ApiError(409,'AUTOMATION_CONFLICT','原告警或修复版本已变化，请核对跨版本恢复探针',conflict.eventId)
      superseded.push(conflict.eventId)
    }
    return {runId,submitted,...(superseded.length&&{superseded})}
  }finally{await unlock()}
}

// Discover only sealed local integrations, never enumerate an upstream inbox
// or use a model-supplied identifier. Each export still needs its own proof.
type Settings=Awaited<ReturnType<typeof settings>>
async function* integrations(initial:Settings,id:string|undefined,signal:AbortSignal){
  if(id){yield id;return}
  const {p,config}=initial
  if(!p.discoverFrom||Date.parse(p.discoverFrom)>=Date.parse(p.expiresAt))throw blocked()
  for await(const file of await opendir(config.store)){
    signal.throwIfAborted()
    if(!file.isFile()||!file.name.startsWith('candidate-')||!file.name.endsWith('.json'))continue
    const run=file.name.slice(10,-5)
    if(z.uuid().safeParse(run).success)yield run
  }
}
async function localStamp(path:string){
  const info=await lstat(path,{bigint:true}).catch(error=>{if(!missing(error))throw error})
  if(!info)return ''
  if(!info.isFile())throw new ApiError(409,'LOCAL_STATE','来源文件不符合要求')
  return [info.ino,info.size,info.mtimeNs,info.ctimeNs].join('/')
}
export async function relayRegistration(env:NodeJS.ProcessEnv){
  const result=await settings(env),{p}=result
  if(!p.automatic||!p.discoverFrom||Date.parse(p.discoverFrom)>=Date.parse(p.expiresAt))throw blocked()
  return result
}
export async function followEvidence(env:NodeJS.ProcessEnv,id:string|undefined,signal:AbortSignal,emit:(value:unknown)=>void,expected?:string){
  if(id!==undefined)z.uuid().parse(id)
  const initial=await settings(env)
  const {config,p,src,pin}=initial
  if(expected&&expected!==pin||!p.automatic||!id&&!p.discoverFrom)throw blocked()
  const archive=join(src.state,digest(canonical([p.project,p.provider])))
  const checked=new Map<string,{stamp:string,next:number,errors:number}>()
  while(!signal.aborted){
    if((await settings(env)).pin!==pin)throw blocked()
    const seen=new Set<string>()
    for await(const runId of integrations(initial,id,signal)){
      seen.add(runId)
      const last=checked.get(runId)
      if(last?.errors&&Date.now()<last.next)continue
      try{
        const input=await localStamp(join(src.inbox,runId+'.json'))
        const record=join(config.store,'candidate-'+runId+'.json')
        const stamp=id?input:input+'|'+await localStamp(record)
        if(last?.stamp===stamp&&Date.now()<last.next)continue
        let manifest:string|undefined
        if(!id){
          // A previous process may have archived a signed event just before
          // losing the receipt. Revisit this run even after inbox rotation.
          if(!input&&!await localStamp(join(archive,runId+'.json')))continue
          const item=candidate.parse(await loadJson(record))
          if(item.project!==p.project||item.repository!==p.repository||item.environment!==config.profile.environment||
            item.source.provider!==p.provider||item.source.target!==src.target||item.runId!==runId||
            Date.parse(item.createdAt)<Date.parse(p.discoverFrom!)||Date.parse(item.createdAt)>Date.now())continue
          manifest=item.manifest
        }
        const result=await relayEvidence(env,runId,signal,pin,manifest)
        if(!last||result.submitted.length)emit(result)
        checked.set(runId,{stamp,next:Date.now()+900000,errors:0})
      }catch(error){
        if(signal.aborted)return
        if(error instanceof ApiError&&([401,403].includes(error.status)||error.code==='IDEMPOTENCY_CONFLICT'))throw error
        if(id&&!(error instanceof ApiError))throw error
        // Keep a malformed export isolated from unrelated deliveries.
        emit({runId,...(error instanceof ApiError?{code:error.code,eventId:error.operationId}:{code:'LOCAL_STATE'})})
        const errors=Math.min(5,(last?.errors??0)+1)
        checked.set(runId,{stamp:'',errors,next:Date.now()+Math.min(1800000,p.intervalSeconds*1000*2**errors)})
      }
    }
    for(const run of checked.keys())if(!seen.has(run))checked.delete(run)
    const wait=Math.min(p.intervalSeconds*1000,Date.parse(p.expiresAt)-Date.now())
    if(wait<=0)throw blocked()
    await delay(wait,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error})
  }
}
