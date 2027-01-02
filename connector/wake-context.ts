import {access,constants,lstat,readdir,realpath,unlink} from 'node:fs/promises'
import {homedir} from 'node:os'
import {isAbsolute,join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {dispatchNotice,dispatchRequest,id,WORKFLOW_PROTOCOL} from '../server/automation/contract.ts'
import {ApiError,type Api,type Json} from './api.ts'
import {absent,checkPrivateDir,contains,digest,loadJson,missing,mutex,privateDir,saveJson,serviceAddress} from './awf/files.ts'

const absolute=z.string().min(1).refine(isAbsolute)
const subscription=dispatchRequest.pick({actions:true,ends:true,afterParallelDelivery:true})
export const wakeBinding=z.strictObject({
  version:z.literal(1),url:z.url(),project:z.uuid(),principal:z.uuid(),threadId:z.uuid(),cwd:absolute,codex:absolute,
  until:z.iso.datetime({offset:true}),maxTurns:z.int().min(1).max(1000),keepAlive:z.boolean().optional(),
  mentions:z.boolean().optional(),onboarding:z.boolean().optional(),review:z.boolean().optional(),
  subscriptions:z.array(subscription).max(6).default([]),
}).refine(b=>!!(b.subscriptions.length||b.mentions||b.onboarding||b.review))
export type WakeBinding=z.infer<typeof wakeBinding>
export const fingerprint=z.string().regex(/^[a-f0-9]{64}$/)
export const reviewKeys=z.array(fingerprint).min(1).max(12)
const message=z.strictObject({id,kind:z.enum(['requirement','bug']),comment:z.uuid(),
  source:z.enum(['description','observation']).optional(),canReply:z.boolean()})
export type Mention=z.infer<typeof message>
export const wakeTarget=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('dispatch'),dispatch:dispatchNotice,ends:subscription.shape.ends,keepAlive:z.boolean()}),
  z.strictObject({kind:z.literal('mention'),mention:message}),
  z.strictObject({kind:z.literal('onboarding'),riskKeys:reviewKeys.optional()}),
  z.strictObject({kind:z.literal('review'),riskKeys:reviewKeys}),
])
export type WakeTarget=z.infer<typeof wakeTarget>
export const forbidden=()=>new ApiError(403,'CHAT_BINDING','请核对本机绑定、授权主体、方向、期限与自动化策略')
const hash=(...parts:string[])=>digest(JSON.stringify(parts))
const address=(url:string,project:string,principal:string)=>hash(serviceAddress(url),project,principal)
const entry=z.strictObject({scope:fingerprint,directory:fingerprint,thread:fingerprint,pid:z.int().positive(),until:z.int().positive(),
  preparing:z.uuid().optional(),active:z.strictObject({request:z.uuid(),target:wakeTarget}).optional()})

// The CLI may be run by a host which filters inherited variables. Give it an
// exact local rendezvous, never a search of working trees or login files.
// Both names are opaque. No location, token, lease or business text is stored.
// MCP stdio inherits HOME, but normally drops TMPDIR. Resolve the same
// private location for the host, the CLI and a separately launched MCP.
async function root(){
  const home=homedir()
  if(!isAbsolute(home))throw forbidden()
  return join(await realpath(home),'.skylark-wake-v1')
}

// A new item can shift the last risk onto another page during a turn. Pin
// the actual subset shown to the reader, never the risk text or the brief.
// A per-request file cannot replace a newer handoff, even on simultaneous
// MCP and CLI reads. It survives a restart until the turn is accounted for.
function reviewRead(dir:string,owner:{directory:string,thread:string},request:string){
  const file=join(dir,hash(owner.directory,owner.thread,request)+'.review')
  const keys=()=>loadJson(file,true,2048).then(value=>reviewKeys.optional().parse(value))
  return {keys,async pin(page:string[]){
    if(await saveJson(file,page,true))return page
    const pinned=await keys()
    return page.filter(key=>pinned?.includes(key))
  },async remove(){await unlink(file).catch(error=>{if(!missing(error))throw error})}}
}
async function routes(b:WakeBinding,file:string){
  const dir=await root()
  if(!isAbsolute(file)||await realpath(b.cwd)!==b.cwd||contains(b.cwd,dir)||contains(dir,b.cwd))throw forbidden()
  const scope=address(b.url,b.project,b.principal)
  const directory=hash(scope,b.cwd),key=hash(directory,resolve(file))
  const index=join(dir,directory+'.route'),record=join(dir,key+'.json')
  const owner={scope,directory,thread:digest(b.threadId),pid:process.pid,until:Date.parse(b.until)}
  return {dir,owner,index,key,record,threadLock:join(dir,owner.thread+'.thread.lock'),routeLock:index+'.lock'}
}

// --check is an observation only. In particular never call mutex here:
// that would take the slot or remove a marker left by a stopped process.
export async function checkWakeRoute(b:WakeBinding,file:string,bindingLock:string){
  const {dir,threadLock,routeLock}=await routes(b,file)
  const exists=async(p:string)=>lstat(p).catch(error=>{if(!missing(error))throw error})
  const created=await exists(dir)
  if(created)await checkPrivateDir(dir)
  await access(created?dir:await realpath(homedir()),constants.W_OK|constants.X_OK)
  for(const lock of [bindingLock,threadLock,routeLock]){
    if(!await exists(lock))continue
    await checkPrivateDir(lock)
    const markers=await readdir(lock)
    if(markers.length!==1||!/^\d+-[0-9a-f-]{36}$/.test(markers[0])||!absent(Number(markers[0].split('-')[0])))return true
  }
  return false
}

export async function openWakeContext(b:WakeBinding,file:string){
  const {dir,owner,index,key,record,threadLock,routeLock}=await routes(b,file)
  await privateDir(dir)
  // Two chats sharing one identity and directory must not read each other's
  // current order. Hold the directory reservation even while the chat is idle.
  // Different configuration folders or project credentials can still point
  // at the same host conversation. Serialize both the chat and its route.
  const unlockThread=await mutex(threadLock)
  const unlockRoute=await mutex(routeLock).catch(async error=>{await unlockThread();throw error})
  async function release(){try{await unlockRoute()}finally{await unlockThread()}}
  const clear=()=>saveJson(record,owner)
  async function close(){
    try{await Promise.all([unlink(index),unlink(record)])}finally{await release()}
  }
  try{
    await clear()
    await saveJson(index,key)
  }catch(error){
    try{await unlink(record).catch(()=>{})}finally{await release()}
    throw error
  }
  return {clear,close,review:(request:string)=>reviewRead(dir,owner,request),
    prepare:(request:string)=>saveJson(record,entry.parse({...owner,preparing:request})),
    publish:(request:string,work:WakeTarget)=>saveJson(record,entry.parse({...owner,active:{request,target:work}}))}
}

// No arbitrary paths are opened, even when an explicit binding is supplied.
// A missing or stale local handoff cannot authorize a generic pickup.
async function localEntry(scope:string,file?:string){
  try{
    const dir=await checkPrivateDir(await root())
    if(file&&!isAbsolute(file))return
    const directory=hash(scope,await realpath(process.cwd()))
    const key=file?hash(directory,resolve(file)):fingerprint.parse(await loadJson(join(dir,directory+'.route'),true,128))
    const row=entry.parse(await loadJson(join(dir,key+'.json'),true,65_536))
    if(row.scope!==scope||row.directory!==directory||Date.now()>=row.until||absent(row.pid))return
    if(process.env.CODEX_THREAD_ID&&row.thread!==digest(process.env.CODEX_THREAD_ID))return
    if(await loadJson(join(dir,row.directory+'.route'),true,128)!==key)return
    return {row,dir}
  }catch{return}
}

// Route only an unread mention in this exact work projection. An answer from
// another agent, a description or a reproduction note may only be acknowledged.
export async function currentMention(client:Api,principal:string,m:Omit<Mention,'canReply'>):Promise<Mention|undefined>{
  const view=await client.snapshot('work',{kind:m.kind,id:m.id}).catch(error=>{
    if(!(error instanceof ApiError&&error.status===404))throw error
  })
  if(!view)return
  if(view.project?.id!==client.project||view.user?.id!==principal)throw forbidden()
  const detail=view.data?.detail
  if(detail?.item?.id!==m.id)return
  const row=detail.mentions?.find((x:Json)=>x.id===m.id&&(x.kind??'requirement')===m.kind&&x.comment===m.comment&&x.source===m.source)
  if(!row||typeof row.body!=='string'||!row.body.trim())return
  return {kind:m.kind,id:m.id,comment:m.comment,...(m.source&&{source:m.source}),
    canReply:m.kind==='requirement'&&!m.source&&row.canReply===true}
}

export function riskKeys(brief:Json):string[]{
  if(brief.canPropose!==true||!brief.roles.includes('pm')||!brief.riskKey)return []
  return [...new Set<string>(brief.risks.filter((r:Json)=>!r.proposalId&&r.externalId&&r.operationId&&fingerprint.safeParse(r.key).success)
    .map((r:Json)=>r.key))].slice(0,12)
}

// Pending product reviews precede informational entries. Stay on the first
// matching page: the receiving conversation must see those exact sources.
export async function reviewPage(client:Api,principal:string,wanted:(key:string)=>boolean,exhausted?:string){
  for(let attempt=0;attempt<2;attempt++){
    const first=await client.brief()
    let brief=first,offset=0
    for(;;){
      if(brief.projectId!==client.project||brief.principal!==principal||brief.mode!=='auto'||brief.paused!==false||
         brief.canPropose!==true||!brief.roles.includes('pm'))throw forbidden()
      if(offset&&(brief.revision!==first.revision||brief.riskKey!==first.riskKey||brief.reviewCount!==first.reviewCount||
        brief.riskCount!==first.riskCount||JSON.stringify(brief.roles)!==JSON.stringify(first.roles)))break
      if(!brief.riskKey||brief.riskKey===exhausted)return {brief:first,keys:[]}
      const keys=riskKeys(brief).filter(wanted)
      if(keys.length)return {brief,keys}
      const {reviewCount,nextRiskOffset}=brief
      // An older project brief has just one page. Never invent a cursor.
      if(reviewCount===undefined||offset+brief.risks.length>=reviewCount)return {brief:first,keys:[]}
      if(!Number.isSafeInteger(reviewCount)||reviewCount>brief.riskCount||!Number.isSafeInteger(nextRiskOffset)||
        nextRiskOffset<=offset||nextRiskOffset!==offset+brief.risks.length||brief.risks.length>12)
        throw new ApiError(409,'WORKFLOW_PROTOCOL','项目简报的下一页与当前范围不符，请核对连接器和服务版本')
      offset=nextRiskOffset
      brief=await client.brief({riskOffset:offset})
    }
    // A revision or permission change while paging invalidates the offset.
  }
  throw new ApiError(0,'TRANSPORT','项目简报仍在更新，请从最新简报重新核对')
}

// Local stdio/CLI only. The caller supplies the environment binding, never a
// path from tool arguments. Consult the live grant before exposing a route.
export async function readWakeContext(client:Api,file?:string):Promise<Json>{
  let info=await client.contract()
  const principal=info.principal,projectId=client.project
  const unbound={state:'unbound'},idle={state:'idle'}
  const allowed=()=>info.protocol===WORKFLOW_PROTOCOL&&info.project===projectId&&principal&&info.principal===principal&&info.mode==='auto'&&info.paused===false
  if(!allowed())return unbound
  const scope=address(client.serviceAddress,projectId,principal)
  let entry=await localEntry(scope,file)
  if(!entry)return unbound
  // The chat can ask for its handoff while the host is still acknowledging
  // turn/start. Wait briefly for this request only, never expose an intent.
  if(entry.row.preparing){
    const request=entry.row.preparing
    for(const ms of [25,50,100,200,400,800,1000]){
      await delay(ms)
      entry=await localEntry(scope,file)
      if(!entry)return unbound
      if(entry.row.preparing!==request)break
    }
    if(entry.row.preparing===request)throw new ApiError(409,'CHAT_STARTING','本轮交接仍在确认，请稍后重新查看。请勿自行领取其他工作')
    if(entry.row.active?.request!==request)return idle
    info=await client.contract()
    if(!allowed())return unbound
    entry=await localEntry(scope,file)
    if(entry?.row.active?.request!==request)return idle
  }
  const {row,dir}=entry
  if(!row.active)return idle
  const {request:operationId,target:t}=row.active
  const result={state:'available',kind:t.kind,projectId,principal}
  if(t.kind==='dispatch'){
    const {dispatch,ends,keepAlive}=t
    if(info.features?.dispatch!==true)return idle
    if(dispatch.action==='accept')return info.features.acceptDispatch===true?
      {...result,accept:{id:dispatch.id,revision:dispatch.revision,dispatched:true,operationId}}:idle
    if(!info.actions?.includes(dispatch.action)||keepAlive&&info.features.dispatchHeartbeat!==true)return idle
    return {...result,keepAlive,claim:{dispatch,actions:[dispatch.action],...(ends&&{ends}),operationId}}
  }
  if(info.features?.projectBrief!==true||!info.capabilities?.length)return idle
  if(t.kind==='onboarding'&&!t.riskKeys)return result
  let detail:Json
  if(t.kind==='mention'){
    const mention=await currentMention(client,principal,t.mention)
    if(!mention)return idle
    detail={mention:{...mention,canReply:mention.canReply&&t.mention.canReply},operationId}
  }else{
    if(!info.capabilities.includes('propose'))return idle
    const read=reviewRead(dir,row,operationId),pinned=await read.keys()
    const {brief,keys}=await reviewPage(client,principal,key=>t.riskKeys!.includes(key)&&(!pinned||pinned.includes(key)))
      .catch(error=>{if(error instanceof ApiError&&error.code==='CHAT_BINDING')return {brief:undefined,keys:[]};throw error})
    if(!brief)return idle
    if((await localEntry(scope,file))?.row.active?.request!==operationId)return idle
    const fresh=keys.length&&!pinned?await read.pin(keys):keys
    if(!fresh.length&&t.kind==='review')return idle
    detail={brief,...(fresh.length&&{riskKeys:fresh})}
  }
  if((await localEntry(scope,file))?.row.active?.request!==operationId)return idle
  return {...result,...detail}
}
