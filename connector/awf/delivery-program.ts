import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {constants} from 'node:fs'
import {lstat,mkdtemp,open,readdir,realpath,rmdir} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {z} from 'zod'
import {alias,id,operationId} from '../../server/automation/contract.ts'
import {checksum,providerEvent} from '../../server/automation/provider.ts'
import {ApiError} from '../api.ts'
import {absent,checkJobParent,contains,digest,loadJson,privateDir} from './files.ts'
import type {OrderConfig} from './settings.ts'
import {advanceEvents,canonical,type eventClock} from './observations.ts'
import type {Candidate} from './evidence.ts'

// An operator pins a pre-installed local bridge. The test-delivery policy and
// the separately approved rollout policy share only the process boundary.
export const stage=z.enum(['pr','build','deployment'])
export type Stage=z.infer<typeof stage>
const file=z.string().refine(isAbsolute)
const permission=z.strictObject({action:stage,idempotent:z.boolean(),cancellable:z.boolean().default(false),
  attempts:z.int().min(1).max(5).default(1)})
const policy=z.strictObject({enabled:z.literal(true),automatic:z.boolean().default(false),project:z.uuid(),agentId:z.uuid(),
  provider:alias,repository:alias,environment:alias,target:id,expiresAt:z.iso.datetime({offset:true}),
  program:file,sha256:checksum,identityFile:file.optional(),steps:z.array(permission).min(1).max(3),
  timeoutMs:z.int().min(1000).max(300000).default(60000),intervalSeconds:z.int().min(15).max(1800).default(60),
  takeoverFrom:z.uuid().optional()})
export type Policy=z.infer<typeof policy>&{hostedDigest?:string}
export type Program=Pick<Policy,'program'|'sha256'|'timeoutMs'|'identityFile'>
type RegisteredProgram=Program&{expiresAt:string,deadline?:number}
const hosted=fileURLToPath(new URL('./hosted.ts',import.meta.url))
export const isHosted=(p:Pick<Program,'program'>)=>p.program===hosted
const advisor=fileURLToPath(new URL('./advisor.mjs',import.meta.url))
export const response=z.strictObject({protocol:z.literal('awf-delivery/1'),operationId,requestDigest:checksum,
  outcome:z.enum(['confirmed','absent','unknown','cancelled']),externalId:id.optional(),
  pipelineId:z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
  at:z.iso.datetime({offset:true}),events:z.array(providerEvent).max(128),proof:checksum})
export type Response=z.infer<typeof response>
export type Locator=Pick<Response,'externalId'|'pipelineId'>&{at?:string,observations?:z.infer<typeof eventClock>}
// A crash can leave the bridge PID and a durable receipt but no updated
// operation row. Use the identifiers for lookup and the clocks to reject
// stale answers. Never infer success, absence or retry rights from the files.
export async function interruptedLocator(dir:string,prefix:string,op:string,requestDigest:string,
    prior:Locator,validate:(r:Response)=>void):Promise<Locator>{
  let {externalId,pipelineId,at,observations}=prior
  for(const name of await readdir(dir)){
    if(!name.startsWith(prefix+'-')||!name.endsWith('.receipt'))continue
    const receipt=response.parse(await loadJson(join(dir,name)))
    if(receipt.operationId!==op)continue
    if(name!==prefix+'-'+digest(canonical(receipt))+'.receipt'||receipt.requestDigest!==requestDigest)
      throw new Error('原操作回执摘要不符')
    if(prior.at&&Date.parse(receipt.at)<Date.parse(prior.at))continue
    // A lookup without an ID can still be the latest response. Keep its
    // timestamp without inferring an outcome from the interrupted lookup.
    if(!at||Date.parse(receipt.at)>Date.parse(at))at=receipt.at
    if(!receipt.externalId&&!receipt.pipelineId&&!receipt.events.length)continue
    validate(receipt)
    if(externalId&&receipt.externalId&&externalId!==receipt.externalId||pipelineId&&receipt.pipelineId&&pipelineId!==receipt.pipelineId)
      throw new Error('原操作回执的外部编号不一致')
    externalId??=receipt.externalId
    pipelineId??=receipt.pipelineId
    observations=advanceEvents(observations,receipt.events,'archive')
  }
  return {externalId,pipelineId,at,observations}
}
export const rejected=(reason:string,op?:string)=>new ApiError(409,'DELIVERY_BLOCKED',reason,op)
export const unknown=(op:string)=>new ApiError(409,'DELIVERY_UNKNOWN','外部结果未确认，只可按原操作号补查',op)
// Only a transactional refusal of this initial reservation rules out a
// grant. A lost reply, missing lookup or loss of access proves nothing.
export const reservationDenied=(error:unknown,op:string)=>error instanceof ApiError&&error.status===409&&
  error.code==='AUTOMATION_CONFLICT'&&(!error.operationId||error.operationId===op)
export async function checksumFile(path:string,executable=false){
  if(await realpath(path)!==path)throw rejected('不能通过符号链接选择交付程序或产物')
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const info=await file.stat()
    if(!info.isFile()||executable&&(!info.size||![hosted,advisor].includes(path)&&!(info.mode&0o111)||!!(info.mode&0o022)||
        ![process.getuid?.(),0].includes(info.uid)))throw rejected('请核对交付程序或产物的权限与归属')
    const hash=createHash('sha256')
    for await(const bytes of file.createReadStream({autoClose:false}))hash.update(bytes)
    return hash.digest('hex')
  }finally{await file.close()}
}
export async function checkProgram(p:Omit<Program,'timeoutMs'>,path:string,excluded:string[],executable=true){
  const paths=[path,p.program,...(p.identityFile?[p.identityFile]:[])]
  if(new Set(paths).size!==paths.length)throw rejected('程序、登记与独立凭据不得共用文件')
  for(const name of paths){
    if(await realpath(name)!==name||excluded.some(dir=>contains(dir,name)))throw rejected('请将适配程序、凭据和登记文件置于独立位置')
    await checkJobParent(name)
  }
  if(await checksumFile(p.program,executable)!==p.sha256)throw rejected('本机程序与管理员登记的版本不一致')
  if(p.identityFile){
    const st=await lstat(p.identityFile)
    if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||st.mode&0o077||!st.size)
      throw rejected('请核实登记程序的独立凭据文件及权限')
  }
}
export async function verifyHosted(p:Pick<Policy,'program'|'identityFile'|'provider'|'project'|'repository'|'target'|'environment'>&
    {steps:{action:string}[],previewOrigins?:string[]},kind:'test'|'rollout'){
  if(p.program===advisor)throw rejected('产品分析程序不能执行交付或发布')
  if(p.program!==hosted)return
  try{
    const {checkHosted}=await import('./hosted.ts')
    return checkHosted(await loadJson(p.identityFile!,true,65536),p,kind)
  }catch{throw rejected('请核对托管仓登记、有效期、动作、预览来源和流水线版本')}
}
export async function registration(c:OrderConfig,path:string,agent?:string){
  const cfg=policy.safeParse(await loadJson(file.parse(path),true,65536))
  if(!cfg.success)throw rejected('本机未启用交付或登记文件无效')
  const p=cfg.data,u=c.upstream
  if(p.program===hosted&&(!p.identityFile||p.steps.some(step=>step.idempotent||step.attempts!==1)))
    throw rejected('托管仓适配器需要独立的来源登记，仅允许执行一次，后续按原号查询')
  if(!u||p.project!==u.project||p.provider!==u.provider||p.target!==u.target||p.repository!==c.profile.repository||
    p.environment!==c.profile.environment||!c.profile.steps.includes('integrate')||agent&&p.agentId!==agent||
    Date.parse(p.expiresAt)<=Date.now()||Date.parse(u.expiresAt)<=Date.now()||new Set(p.steps.map(s=>s.action)).size!==p.steps.length)
    throw rejected('本机交付登记与当前项目、主体、仓库或环境不匹配，或授权已过期')
  await checkProgram(p,path,[c.source,c.root,c.store,...(c.capacity?[c.capacity.directory]:[])])
  const hostedDigest=await verifyHosted({...p,previewOrigins:u.previewOrigins},'test')
  return {...p,hostedDigest}
}
export function assertScope(c:OrderConfig,record:Candidate,runId:string){
  const {source}=record
  if(!c.upstream||runId!==record.runId||record.project!==c.upstream.project||source.provider!==c.upstream.provider||
    record.repository!==c.profile.repository||!c.upstream.approvedBases.includes(record.base)||source.base!==record.base||
    source.target!==c.upstream.target||record.environment!==c.profile.environment||source.production===record.environment)
    throw rejected('候选超出本机登记的测试交付范围')
}
export type Request={protocol:'awf-delivery/1',mode:'execute'|'query'|'cancel'|'read',operationId:string,
  requestDigest:string,externalId?:string,pipelineId?:string,hostedDigest?:string,request:unknown}

// The issued program receives only a sealed input on stdin and, if configured,
// its own credential file on descriptor 3. It must return exactly one receipt.
export async function exchange(p:RegisteredProgram,request:{operationId:string},dir:string,signal:AbortSignal,started?:(pid:number)=>Promise<void>):Promise<unknown>{
  // A timeout bounds elapsed work. An authorization deadline is absolute,
  // including time spent checking the binary or waiting for the child's PID.
  const deadline=Math.min(Date.parse(p.expiresAt),p.deadline??Infinity,Date.now()+p.timeoutMs)
  const remaining=deadline-Date.now()
  if(!(remaining>0))throw unknown(request.operationId)
  const stop=AbortSignal.any([signal,AbortSignal.timeout(remaining)])
  const checkTime=()=>{
    stop.throwIfAborted()
    if(Date.now()>=deadline)throw unknown(request.operationId)
  }
  checkTime()
  const home=await privateDir(await mkdtemp(join(dir,'bridge-')))
  let identity
  try{
    if(p.identityFile)identity=await open(p.identityFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    if(identity){
      const st=await identity.stat()
      if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||st.mode&0o077||!st.size)throw rejected('适配程序的独立凭据文件不可用')
    }
    if(await checksumFile(p.program,true)!==p.sha256)throw rejected('执行前交付程序已变化',request.operationId)
    checkTime()
    const builtIn=p.program===hosted||p.program===advisor
    if(builtIn&&(!identity||!('protocol' in request)||request.protocol!==(p.program===hosted?'awf-delivery/1':'awf-product/1')))
      throw rejected('适配程序缺少登记或协议不匹配')
    const child=spawn(builtIn?process.execPath:p.program,builtIn?[p.program]:[],{shell:false,detached:true,cwd:home,
      stdio:['pipe','pipe','ignore',identity?.fd??'ignore'],env:{PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8',HOME:home,TMPDIR:home,CI:'1'}})
    const done=once(child,'close').then(([status])=>status,()=>null)
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{/* Confirm below. */}}
    const abort=()=>{kill();child.stdout!.destroy();child.stdin!.destroy()}
    stop.addEventListener('abort',abort,{once:true})
    child.once('exit',kill)
    child.stdin!.on('error',kill)
    try{
      await once(child,'spawn')
      if(!child.pid)throw unknown(request.operationId)
      await started?.(child.pid)
      checkTime()
      child.stdin!.end(canonical(request)+'\n')
      const chunks:Buffer[]=[]
      let size=0
      for await(const chunk of child.stdout!){
        if((size+=chunk.length)>512*1024)throw unknown(request.operationId)
        chunks.push(chunk)
      }
      if(await done!==0)throw unknown(request.operationId)
      checkTime()
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
      if(/dfa_[a-z0-9_-]{20,}|Bearer +[\w.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(raw))throw unknown(request.operationId)
      return JSON.parse(raw)
    }finally{
      stop.removeEventListener('abort',abort)
      abort()
      if(await Promise.race([done,delay(2000,'timeout',{ref:false})])==='timeout')throw unknown(request.operationId)
      for(let i=0;child.pid&&i<20&&!absent(-child.pid);i++)await delay(50)
      if(child.pid&&!absent(-child.pid))throw unknown(request.operationId)
    }
  }finally{
    await identity?.close()
    // Keep unexpected bridge output for reconciliation, but do not accumulate
    // an empty working directory on each read-only poll.
    await rmdir(home).catch(()=>undefined)
  }
}

export async function callProgram(p:RegisteredProgram,request:Request,dir:string,signal:AbortSignal,started:(pid:number)=>Promise<void>){
  if((request.pipelineId||request.hostedDigest)&&!isHosted(p))throw unknown(request.operationId)
  const receipt=response.parse(await exchange(p,request,dir,signal,started))
  if(receipt.operationId!==request.operationId||receipt.requestDigest!==request.requestDigest||Date.parse(receipt.at)>Date.now()+60000||
      receipt.pipelineId&&(!isHosted(p)||receipt.outcome==='absent')||request.pipelineId&&receipt.pipelineId!==request.pipelineId||
      request.externalId&&receipt.externalId!==request.externalId)throw unknown(request.operationId)
  return receipt
}

// The private inspector cannot dispatch or return a write receipt. Keep the
// same operation and payload digest when rechecking inside the eventual write.
export async function inspectHosted(p:RegisteredProgram&{hostedDigest?:string},op:string,request:unknown,
    fingerprint:string,dir:string,signal:AbortSignal,started:(pid:number)=>Promise<void>){
  if(!isHosted(p)||!p.hostedDigest)throw rejected('本机未登记托管来源')
  const message={protocol:'awf-delivery/1',mode:'inspect',operationId:op,requestDigest:fingerprint,request,hostedDigest:p.hostedDigest}
  const result=await exchange(p,message,dir,signal,started)
  z.strictObject({protocol:z.literal(message.protocol),operationId:z.literal(op),
    requestDigest:z.literal(fingerprint),inspected:z.literal(true)}).parse(result)
}
