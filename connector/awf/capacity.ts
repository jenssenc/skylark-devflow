import {randomUUID} from 'node:crypto'
import {join,isAbsolute} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {alias,id} from '../../server/automation/contract.ts'
import {ApiError} from '../api.ts'
import {absent,bindPrivateArea,digest,loadJson,mutex,privateDir,saveJson,serviceAddress,unsafe} from './files.ts'

export const capacity=z.strictObject({
  directory:z.string().refine(isAbsolute),machine:alias,slots:z.int().min(1).max(128),
  projectSlots:z.int().min(1).max(128).default(1),priority:z.int().min(0).max(10).default(0),
  exclusive:z.array(id).max(64).default([]),
  resources:z.array(z.strictObject({name:id,mode:z.enum(['parallel','coordinated','exclusive'])})).max(128).default([]),
})
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/)
const request=z.strictObject({worker:fingerprint,project:fingerprint,pid:z.int().positive(),
  priority:z.int().nonnegative(),queued:z.int().positive(),seen:z.int().positive(),
  maximum:z.int().positive(),exclusive:z.array(fingerprint).max(192),uses:z.array(fingerprint).max(128).optional(),sequence:z.uuid(),
  status:z.enum(['waiting','held','reconciling']),binding:fingerprint.optional(),group:z.int().positive().optional(),stopping:z.boolean().optional()})
const maxEntries=1024
const pool=z.strictObject({slots:z.int().min(1).max(128),entries:z.array(request).max(maxEntries)})
type Entry=z.infer<typeof request>
type Pool=z.infer<typeof pool>
// Preserve the on-disk numeric priority understood by existing workers. An
// explicitly urgent candidate starts above 0..10, but still ages normally.
const urgentOffset=11
const rank=(conf:PoolConfig,urgent=false)=>conf.priority+(urgent?urgentOffset:0)
const age=(r:Entry,now:number)=>Math.max(0,now-r.queued)
const score=(r:Entry,now:number)=>r.priority+Math.floor(age(r,now)/30000)
const waitingInfo=(r:Entry,now:number)=>({priority:r.priority%urgentOffset,urgent:r.priority>=urgentOffset,
  effectivePriority:score(r,now),queuedAt:new Date(r.queued).toISOString(),waitMs:age(r,now)})
const busy=()=>new ApiError(409,'CAPACITY_BUSY','本机执行槽、项目配额或独占资源正在使用')
const normalize=(resource:string)=>resource.trim().toLowerCase()
const resourceKey=(name:string)=>digest(normalize(name))
const runKey=(project:string,worker:string,runId:string)=>digest(JSON.stringify([project,worker,runId]))
export const operationKey=(kind:'delivery'|'rollout',agent:string,run:string,id:string,requestDigest:string)=>
  digest(JSON.stringify([kind,agent,run,id,requestDigest]))
// Either participant may require exclusivity. A later parallel request cannot
// defeat the earlier reservation (and the opposite order is just as binding).
const conflict=(a:Entry,b:Entry)=>a.worker===b.worker||a.exclusive.some(key=>b.exclusive.includes(key)||b.uses?.includes(key))||
  !!a.uses?.some(key=>b.exclusive.includes(key))
const unresolved=(state:Pool,row:Entry)=>state.entries.some(e=>e.status==='reconciling'&&e.binding!==row.binding&&conflict(row,e))
const eligible=(a:Entry,held:Entry[])=>!held.some(x=>conflict(x,a))&&held.filter(x=>x.project===a.project).length<a.maximum
const live=(r:Entry)=>r.status==='waiting'?r.seen>Date.now()-90000&&!absent(r.pid):
  !r.stopping&&!absent(r.pid)||!!r.group&&!absent(-r.group)
function scopeKey(project:string,platform?:string){
  if(!platform)return digest(project)
  return digest(JSON.stringify([serviceAddress(platform),project]))
}
async function snapshot(path:string,slots:number){
  // The full queue can include 64 exclusive resource digests per request.
  const state=pool.parse(await loadJson(path,true,24*1024*1024)??{slots,entries:[]})
  state.entries=state.entries.filter(r=>{
    if(r.status==='reconciling'||live(r))return true
    if(!r.binding||r.status!=='held')return false
    // The process is gone, but nothing has yet confirmed its business result.
    // Keep only the affected names reserved, without consuming a physical slot.
    r.status='reconciling'
    return true
  })
  if(!state.entries.some(r=>r.status!=='reconciling'))state.slots=slots
  return state
}
function incompatible(state:Pool,conf:z.infer<typeof capacity>,id:string,scope:string){
  const legacy=digest(id)
  return state.slots!==conf.slots||state.entries.some(r=>r.status!=='reconciling'&&r.project===scope&&r.maximum!==conf.projectSlots||scope!==legacy&&r.project===legacy)
}

// The dry read and actual admission use the same aging and exclusion rules.
// Callers see only machine totals and their own project's counts and wait.
function turn(state:Pool,entry:Entry,now:number){
  const held=state.entries.filter(r=>r.status==='held')
  if(held.some(r=>r.project===entry.project&&r.worker===entry.worker&&r.stopping))return 'stopping'
  if(held.some(r=>r.worker===entry.worker))return 'worker'
  if(unresolved(state,entry))return 'reconciling'
  if(held.some(r=>conflict(r,entry)))return 'exclusive'
  if(!eligible(entry,held))return 'project'
  if(held.length>=state.slots)return 'machine'
  const queue=state.entries.filter(r=>r.status==='waiting').sort((a,b)=>score(b,now)-score(a,now)||a.queued-b.queued||
    a.worker.localeCompare(b.worker)||a.project.localeCompare(b.project))
  for(const row of queue){
    if(held.length>=state.slots)break
    if(unresolved(state,row)||!eligible(row,held))continue
    if(row===entry)return 'ready'
    held.push(row)
  }
  return 'queue'
}
const reasons={configuration:'调度配置与在用槽位不一致',stopping:'本端原作业组尚未退出',worker:'本端已有作业',
  exclusive:'等待独占资源',reconciling:'原作业结果仍待核对，相关资源暂不可用',project:'项目并发已满',machine:'整机并发已满',queue:'等待先到或优先级更高的可用请求',
  unbound:'尚未核实本项目绑定',ready:'当前有可用执行槽'}
export async function availability(conf:PoolConfig,worker:string,project?:string,platform?:string,urgent?:boolean){
  await bindPrivateArea(conf.directory,['capacity'],true)
  const now=Date.now(),machine=digest(conf.machine)
  const stored=await snapshot(join(conf.directory,machine+'.json'),conf.slots)
  const {entries,slots}=stored,held=entries.filter(r=>r.status==='held')
  const names=conf.exclusive.map(resourceKey),key=digest(worker),scope=project?scopeKey(project,platform):undefined
  const same=entries.filter(r=>r.project===scope),using=same.filter(r=>r.status==='held')
  const waiting=same.filter(r=>r.status==='waiting'),current=waiting.find(r=>r.worker===key)
  const free=Math.max(0,slots-held.length)
  const projectFree=scope?Math.max(0,conf.projectSlots-using.length):undefined
  const projectUrgentWaiting=waiting.filter(r=>r.priority>=urgentOffset).length
  // --capacity reports the actual queued request even if the configuration
  // file was edited since startup. A live --check models the next admission.
  const sample:Entry=current&&urgent===undefined?current:{project:scope??'',worker:key,exclusive:names,maximum:conf.projectSlots,priority:rank(conf,urgent),
    sequence:'',pid:process.pid,seen:now,queued:current?.queued??now,status:'waiting'}
  const reason=!project||!scope?'unbound':incompatible(stored,conf,project,scope)?'configuration':
    !current&&entries.length>=maxEntries?'queue':turn({slots,entries:[...entries.filter(r=>r!==current),sample]},sample,now)
  return {asOf:new Date(now).toISOString(),slots,used:held.length,free,waiting:entries.filter(r=>r.status==='waiting').length,
    ...(scope&&{projectSlots:conf.projectSlots,projectUsed:using.length,projectFree,projectWaiting:waiting.length,
      projectReconciling:same.filter(r=>r.status==='reconciling').length,
      projectUrgentWaiting,projectRegularWaiting:waiting.length-projectUrgentWaiting,
      ...waitingInfo(sample,now),...(!current&&{queuedAt:null,waitMs:null})}),
    available:reason==='ready',reason,detail:reasons[reason]}
}

// Only the process and configuration that queued an entry may remove it.
// If a process dies, the normal liveness check removes its waiting entry.
type PoolConfig=z.infer<typeof capacity>
type Waiter={sequence:string,signal:AbortSignal,abort:()=>void}
const queued=new WeakMap<PoolConfig,Map<string,Waiter>>()
function forget(waiting:Map<string,Waiter>,key:string){
  const prior=waiting.get(key)
  prior?.signal.removeEventListener('abort',prior.abort)
  waiting.delete(key)
}
export async function withdraw(conf?:PoolConfig,signal?:AbortSignal){
  const waiting=conf&&queued.get(conf)
  if(!conf||!waiting?.size)return
  const mine=[...waiting].filter(([,row])=>!signal||row.signal===signal)
  if(!mine.length)return
  const ids=new Set(mine.map(([,row])=>row.sequence))
  await modifyPool(conf)(state=>{
    const length=state.entries.length
    state.entries=state.entries.filter(r=>r.status!=='waiting'||r.pid!==process.pid||!ids.has(r.sequence))
    return length!==state.entries.length
  },changed=>changed)
  for(const [key,row] of mine)if(waiting.get(key)===row)forget(waiting,key)
}

function modifyPool(conf:PoolConfig){
  const dir=conf.directory,key=digest(conf.machine),path=join(dir,key+'.json')
  return async function update<T>(fn:(state:Pool)=>T,changed?:(result:T)=>boolean){
    await privateDir(dir)
    await bindPrivateArea(dir,['capacity'],false)
    let unlock:(()=>Promise<void>)|undefined
    for(let i=0;i<30&&!unlock;i++){
      try{unlock=await mutex(join(dir,key+'.lock'))}catch(err){
        if(!(err instanceof ApiError&&err.code==='WORKER_BUSY'))throw err
        await delay(15+Math.floor(Math.random()*15))
      }
    }
    if(!unlock)throw busy()
    try{
      const state=await snapshot(path,conf.slots)
      const result=fn(state)
      if(!changed||changed(result))await saveJson(path,state)
      return result
    }finally{await unlock()}
  }
}
export const poolKey=(conf:PoolConfig)=>digest(JSON.stringify([conf.directory,conf.machine]))
// Release only the exact reservation after a confirmed terminal receipt or
// an authorized reconciliation, even when a new Worker process owns the lock.
export async function settleReservation(conf:PoolConfig,projectId:string,workerId:string,runId:string|string[],platform?:string){
  const project=scopeKey(projectId,platform),worker=digest(workerId)
  const bindings=new Set((Array.isArray(runId)?runId:[runId]).map(id=>runKey(project,worker,id)))
  if(!bindings.size)return
  await modifyPool(conf)(state=>{
    let changed=false
    state.entries=state.entries.filter(row=>{
      if(!row.binding||!bindings.has(row.binding))return true
      if(row.group&&!absent(-row.group))throw busy()
      changed=true
      if(row.status==='reconciling')return false
      if(row.pid!==process.pid)throw busy()
      delete row.binding
      return true
    })
    return changed
  },changed=>changed)
}

// Pool entries contain no work IDs, endpoints, credentials, logs or paths.
export async function reserve(conf:PoolConfig,projectId:string,workerId:string,signal:AbortSignal,queueIfBusy=true,platform?:string,
    lookup?:string,urgent=false){
  const project=scopeKey(projectId,platform),worker=digest(workerId),sequence=randomUUID()
  const now=Date.now(),update=modifyPool(conf)
  const entry:Entry={project,worker,sequence,pid:process.pid,maximum:conf.projectSlots,priority:rank(conf,urgent),
    seen:now,queued:now,status:'waiting',exclusive:conf.exclusive.map(resourceKey)}
  signal.throwIfAborted()
  let waitingHere:keyof typeof reasons|undefined
  const acquired=await update(state=>{
    signal.throwIfAborted()
    if(incompatible(state,conf,projectId,project))throw unsafe()
    // A lookup or approved stop can borrow its own unresolved reservation. Keep the
    // original resource set even if a later configuration no longer names it.
    const binding=lookup&&!queueIfBusy?runKey(project,worker,lookup):undefined
    const prior=binding&&state.entries.find(r=>r.status==='reconciling'&&r.binding===binding)
    if(prior){
      entry.binding=binding
      entry.exclusive=[...new Set([...entry.exclusive,...prior.exclusive])]
      if(entry.exclusive.length>192)throw unsafe()
      entry.uses=prior.uses
    }
    const waiting=state.entries.find(r=>r.status==='waiting'&&r.project===project&&r.worker===worker)
    if(waiting&&!prior){
      if(waiting.pid!==process.pid||!queueIfBusy)return false
      entry.queued=waiting.queued
      state.entries.splice(state.entries.indexOf(waiting),1)
    }
    if(!prior&&state.entries.length>=maxEntries)throw busy()
    state.entries.push(entry)
    const reason=turn(state,entry,now)
    if(reason==='ready'){
      if(prior)state.entries.splice(state.entries.indexOf(prior),1)
      entry.status='held'
      return true
    }
    if(!queueIfBusy||reason==='reconciling')state.entries.splice(state.entries.indexOf(entry),1)
    else waitingHere=reason
    return false
  })
  if(queueIfBusy){
    const waiting=queued.get(conf)??new Map<string,Waiter>(),key=project+worker
    forget(waiting,key)
    if(waitingHere){
      const abort=()=>{void withdraw(conf,signal).catch(()=>{/* The loop also awaits cleanup on exit. */})}
      waiting.set(key,{sequence,signal,abort})
      queued.set(conf,waiting)
      if(signal.aborted){await withdraw(conf,signal);signal.throwIfAborted()}
      signal.addEventListener('abort',abort,{once:true})
      throw Object.assign(busy(),{capacity:{...waitingInfo(entry,Date.now()),reason:waitingHere}})
    }
  }
  if(!acquired)throw busy()
  const locate=(state:Pool)=>{
    const row=state.entries.find(x=>x.sequence===sequence&&x.pid===process.pid)
    if(!row)throw unsafe()
    return row
  }
  async function resources(names:string[],overlaps:{resources?:string[]}[],projectExclusive:string[]=[]){
    const labels=new Set(names.map(normalize)),rules=conf.resources.filter(r=>labels.has(normalize(r.name)))
    const conflicts=new Set(overlaps.flatMap(o=>o.resources??[]).map(normalize))
    if(labels.size>128||rules.some(r=>r.mode==='coordinated'&&conflicts.has(normalize(r.name))))return false
    return update(state=>{
      const row=locate(state)
      const exclusive=[...new Set([...row.exclusive,...rules.filter(r=>r.mode==='exclusive').map(r=>resourceKey(r.name)),
        ...projectExclusive.filter(name=>labels.has(normalize(name))).map(resourceKey)])]
      const uses=[...labels].map(digest)
      const next={...row,exclusive,uses}
      if(unresolved(state,next)||state.entries.some(other=>other!==row&&other.status==='held'&&conflict(next,other)))return false
      Object.assign(row,{exclusive,uses})
      return true
    })
  }
  // Opening a metered provider job precedes spawning the local client. A
  // lost response must preserve this reservation even without an adapter PID.
  const bind=(runId:string)=>update(state=>{
    const row=locate(state),binding=runKey(project,worker,runId)
    if(row.binding&&row.binding!==binding)throw unsafe()
    row.binding=binding
  })
  const started=(pid:number,runId?:string)=>update(state=>{
    const row=locate(state)
    if(!Number.isSafeInteger(pid)||pid<2||row.group||row.binding&&runId&&row.binding!==runKey(project,worker,runId))throw unsafe()
    row.group=pid
    if(runId)row.binding=runKey(project,worker,runId)
  })
  async function release(observed=false){
    const removed=await update(state=>{
      const row=locate(state)
      if(row.group&&!absent(-row.group)){row.stopping=true;return false}
      if(row.binding&&!observed)row.status='reconciling'
      else state.entries.splice(state.entries.indexOf(row),1)
      return true
    })
    if(!removed)throw new ApiError(409,'RECOVERY_REQUIRED','原作业组尚未退出，本机槽位继续保留')
  }
  return {resources,bind,started,release,waitMs:now-entry.queued}
}
export type Reservation=Awaited<ReturnType<typeof reserve>>
