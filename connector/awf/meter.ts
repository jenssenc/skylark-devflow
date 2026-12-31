import {randomUUID} from 'node:crypto'
import {lstat,readdir,realpath} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {tmpdir} from 'node:os'
import {z} from 'zod'
import {alias,id,operationId,reportedCost} from '../../server/automation/contract.ts'
import {checksum} from '../../server/automation/provider.ts'
import {ApiError,type Json} from '../api.ts'
import type {Local} from '../adapter.ts'
import type {OrderLocal} from './settings.ts'
import {absent,bindPrivateArea,contains,digest,loadJson,missing,saveJson,serviceAddress} from './files.ts'
import {canonical} from './observations.ts'
import {checkProgram,checksumFile,exchange} from './delivery-program.ts'

// No model output, token count, host-wide counter or projected price is a
// reading. The approved provider must bind an isolated client to this job,
// enforce its cap even without the Worker, and be able to return final usage.
const path=z.string().refine(isAbsolute)
const unit=reportedCost.costUnit.unwrap(),amount=reportedCost.cost.unwrap()
const instant=z.iso.datetime({offset:true})
const scope=z.strictObject({project:z.uuid(),agentId:z.uuid(),worker:alias,provider:alias,
  client:z.enum(['codex','claude']),clientSha256:checksum,costUnit:unit})
const registration=scope.extend({enabled:z.literal(true),url:z.url(),program:path,sha256:checksum,
  identityFile:path,clientRoot:path,maxCost:z.number().positive(),expiresAt:instant,
  intervalSeconds:z.int().min(1).max(60).default(10),timeoutMs:z.int().min(500).max(30000).default(5000)})
export type MeterPolicy=z.infer<typeof registration>
const job=z.strictObject({runId:z.uuid(),workId:id,round:z.int().positive(),workspace:z.string().regex(/^job-[a-f0-9-]{36}$/),
  deadline:instant,maxCost:z.number().positive()})
const base=z.strictObject({protocol:z.literal('awf-meter/1'),operationId,requestDigest:checksum,challenge:z.uuid(),
  scope,at:instant,proof:checksum,actual:z.literal(true),perRun:z.literal(true),hardLimit:z.literal(true),
  isolated:z.literal(true),lookup:z.literal(true),autoSettle:z.literal(true)})
const probe=base.extend({mode:z.literal('check'),status:z.literal('ready')})
const reading=base.extend({mode:z.enum(['open','read','settle','query']),status:z.enum(['active','settled']),
  job,providerJob:operationId,cost:amount})
const record=z.strictObject({operationId,binding:checksum,scope,job,
  phase:z.enum(['opening','active','closing','settled']),pid:z.int().positive().optional(),last:reading.optional()})
export type MeterRecord=z.infer<typeof record>
const hash=(v:unknown)=>digest(canonical(v))
const denied=()=>new ApiError(409,'METER_UNAVAILABLE','独立计量登记、按作业实报或硬上限未核实，已停止启动')
export const pendingCost=(runId:string)=>new ApiError(409,'METER_PENDING','原作业费用待核，保留现场并按原运行号查回','meter:'+runId)
const subject=(p:MeterPolicy)=>scope.parse({project:p.project,agentId:p.agentId,worker:p.worker,provider:p.provider,
  client:p.client,clientSha256:p.clientSha256,costUnit:p.costUnit})
const binding=(p:MeterPolicy)=>hash([subject(p),p.url,p.program,p.sha256,p.identityFile,p.clientRoot])
const checkHome=(p:MeterPolicy,readOnly:boolean)=>
  bindPrivateArea(p.clientRoot,['meter',serviceAddress(p.url),p.project,p.client],readOnly)

async function policy(local:OrderLocal,verifyClient=false){
  const c=local.settings,file=c.meter
  if(!file||!c.client||c.incident)throw denied()
  try{
    const p=registration.parse(await loadJson(file,true,65536))
    const reserved=[await realpath(local.file),local.serviceFile,local.tokenFile,local.delivery]
    if(p.url!==local.platform||p.worker!==c.profile.worker||p.client!==c.provider||Date.parse(p.expiresAt)<=Date.now()||
       c.upstream&&p.project!==c.upstream.project||[file,p.identityFile,p.program].some(f=>reserved.includes(f))||
       reserved.some(f=>f&&contains(p.clientRoot,f))||(await lstat(p.identityFile)).nlink!==1)throw denied()
    const excluded=[c.root,c.store,c.source,...(c.capacity?[c.capacity.directory]:[])]
    if(excluded.some(d=>contains(d,p.clientRoot)||contains(p.clientRoot,d)))throw denied()
    const home=await lstat(p.clientRoot)
    if(!home.isDirectory()||home.uid!==process.getuid?.()||home.mode&0o077||await realpath(p.clientRoot)!==p.clientRoot)throw denied()
    await checkProgram(p,file,[...excluded,p.clientRoot])
    if(verifyClient){
      await checkHome(p,true)
      const client=await realpath(c.client)
      if([file,p.program,p.identityFile].includes(client)||p.clientSha256===p.sha256||await checksumFile(client,true)!==p.clientSha256||contains(p.clientRoot,client)||
         excluded.some(d=>contains(d,client)))throw denied()
    }
    return p
  }catch{throw denied()}
}
export function checkMeterScope(p:MeterPolicy,project:string,agent:string){
  if(p.project!==project||p.agentId!==agent||Date.parse(p.expiresAt)<=Date.now())throw denied()
}
function sameReceipt(request:{challenge:string,operationId:string,requestDigest:string,scope:unknown},receipt:z.infer<typeof base>){
  return request.challenge===receipt.challenge&&request.operationId===receipt.operationId&&request.requestDigest===receipt.requestDigest&&
    hash(request.scope)===hash(receipt.scope)&&Math.abs(Date.now()-Date.parse(receipt.at))<=60000
}
// check is a local, non-billable capabilities query. No job profile is created.
export async function preflightMeter(local:OrderLocal,project?:string){
  const p=await policy(local,true)
  if(project&&p.project!==project)throw denied()
  const who=subject(p)
  const request={protocol:'awf-meter/1',mode:'check',scope:who,challenge:randomUUID(),operationId:randomUUID(),
    requestDigest:hash(who)}
  try{
    const response=probe.parse(await exchange(p,request,await realpath(tmpdir()),AbortSignal.timeout(p.timeoutMs)))
    if(!sameReceipt(request,response)||Date.parse(p.expiresAt)<=Date.now())throw denied()
    return p
  }catch{throw denied()}
}
function verifyRun(p:MeterPolicy,run:Json){
  if(run.metered!==true||run.agentId!==p.agentId||run.costUnit!==p.costUnit||
    run.maxCost!=null&&(!Number.isFinite(run.maxCost)||run.maxCost<=0))throw denied()
}
const meterFile=(dir:string,runId:string)=>join(dir,'meter-'+z.uuid().parse(runId)+'.json')
type MeterBinding={project:string,agent:string,worker:string,workspace:string,round?:number,workId?:string}
export async function readMeter(dir:string,runId:string,expected?:MeterBinding){
  const parsed=record.optional().safeParse(await loadJson(meterFile(dir,runId)))
  if(!parsed.success)throw pendingCost(runId)
  const row=parsed.data
  if(row&&expected&&(row.scope.agentId!==expected.agent||row.scope.project!==expected.project||row.scope.worker!==expected.worker||
    row.job.workspace!==expected.workspace||row.job.round!==expected.round||row.job.workId!==expected.workId))throw pendingCost(runId)
  if(row&&(row.job.runId!==runId||row.operationId!=='meter:'+runId||!row.last&&row.phase!=='opening'||row.last&&(
    row.last.operationId!==row.operationId||hash(row.last.scope)!==hash(row.scope)||hash(row.last.job)!==hash(row.job)||
    row.last.requestDigest!==hash([row.scope,row.job])||(row.last.status==='settled')!==(row.phase==='settled'))))throw pendingCost(runId)
  return row
}
// Local status and handoff are read-only. Missing or unreadable accounting
// must not hide a pending operation or advertise a settled, reusable result.
export async function meterStatus(dir:string,row:MeterBinding&{run?:string,settledAt?:string}){
  const meter=row.run?await readMeter(dir,row.run,row).catch(()=>null):null
  const settled=!!row.settledAt&&meter?.phase==='settled'&&!!meter.last
  return {phase:meter?.phase??'unconfirmed',settled,operationId:meter?.operationId,
    needsCheck:!settled&&(meter!==undefined||!!row.settledAt)}
}
export function settlement(row:MeterRecord){
  const {job,last}=row
  if(row.phase!=='settled'||last?.status!=='settled')throw pendingCost(job.runId)
  // A stable, opaque reference only. Provider credentials and raw responses
  // cannot enter progress, the platform receipt, or the model prompt.
  return {cost:last.cost,costUnit:row.scope.costUnit,costFinal:true as const,costEvidence:'meter-'+last.proof}
}
export function matchesSettlement(run:Json,final:ReturnType<typeof settlement>){
  return !!run.settledAt&&run.cost===final.cost&&run.costUnit===final.costUnit&&run.costEvidence===final.costEvidence
}

async function observe(local:OrderLocal,dir:string,row:MeterRecord,mode:'open'|'read'|'settle'|'query',signal:AbortSignal){
  const {operationId,scope,job}=row,fail=()=>pendingCost(job.runId)
  const path=meterFile(dir,job.runId)
  if(row.pid&&!absent(-row.pid)||row.phase==='settled'&&mode!=='query')throw fail()
  try{
    const p=await policy(local,mode==='open')
    if(binding(p)!==row.binding||hash(scope)!==hash(subject(p))||
      (mode==='open'||mode==='read')&&(p.maxCost<job.maxCost||Date.parse(job.deadline)>Date.parse(p.expiresAt)||Date.parse(job.deadline)<=Date.now()))throw fail()
    const request={protocol:'awf-meter/1',mode,operationId,scope,job,challenge:randomUUID(),requestDigest:hash([scope,job]),
      ...(row.last&&{providerJob:row.last.providerJob}),...(mode==='open'&&{clientHome:join(p.clientRoot,job.runId)})}
    if(mode==='open'){
      // Keep the provider's per-run directories inside this project's home.
      // Never require a fresh home binding to query or settle an old charge.
      if(local.settings.capacity)await checkHome(p,false)
      const home=await lstat(join(p.clientRoot,job.runId)).catch(e=>{if(!missing(e))throw e})
      if(home||row.last||!await saveJson(path,row,true))throw fail()
    }
    if(mode==='settle'){
      if(row.phase!=='active')throw fail()
      row.phase='closing'
      await saveJson(path,row)
    }
    // Closing or looking up the provider job remains necessary after a job
    // timeout, under a still-current meter registration. Never reopen it.
    const deadline=mode==='open'||mode==='read'?Date.parse(job.deadline):undefined
    const reply=reading.parse(await exchange({...p,deadline},request,dir,signal,async pid=>{
      row.pid=pid
      await saveJson(path,row)
      if(Date.parse(p.expiresAt)<=Date.now()||mode==='open'&&Date.parse(job.deadline)<=Date.now())throw fail()
    }))
    if(!sameReceipt(request,reply)||reply.mode!==mode||hash(reply.job)!==hash(job)||
      row.last&&(reply.providerJob!==row.last.providerJob||reply.cost<row.last.cost||Date.parse(reply.at)<Date.parse(row.last.at))||
      row.last?.status==='settled'&&(reply.status!=='settled'||reply.cost!==row.last.cost||reply.proof!==row.last.proof)||
      mode==='open'&&reply.status!=='active'||mode==='settle'&&reply.status!=='settled')throw fail()
    row.last=reply
    if(reply.status==='settled')row.phase='settled'
    else if(mode==='open')row.phase='active'
    delete row.pid
    await saveJson(path,row)
    return reply
  }catch{throw fail()}
}
// Only the first, fresh reservation can open a provider job. Recovery never
// reissues open/settle, even after a missing response or power loss.
export async function startMeter(local:OrderLocal,dir:string,run:Json,context:Json,signal:AbortSignal){
  if(!local.meter||local.controlled||run.settledAt||!local.settings.profile.metered||local.settings.profile.costUnit!==local.meter.costUnit)throw denied()
  const p=local.meter
  verifyRun(p,run)
  checkMeterScope(p,context.project?.id,context.scope?.actorId)
  if(run.state!=='运行中'||run.id!==context.run?.id||run.id!==context.scope.id||run.workId!==context.run.workId||
    run.round!==context.scope.round||run.workId!==context.scope.workId||run.workspace!==context.scope.workspace||
    run.revision!==context.run.revision||run.maxCost!==context.scope.maxCost||run.deadline!==context.scope.deadline||
    run.maxCost!=null&&context.scope.costUnit!==p.costUnit||!(Date.parse(run.expiresAt)>Date.now()))throw denied()
  const row=meterIntent(p,local,run)
  const first=await observe(local,dir,row,'open',signal)
  if(run.cost!=null&&first.cost<run.cost)throw pendingCost(run.id)
  const home=join(p.clientRoot,run.id)
  async function client(original:Local){
    const info=await lstat(home).catch(()=>undefined)
    if(!info?.isDirectory()||info.uid!==process.getuid?.()||info.mode&0o077||await realpath(home)!==home||!(await readdir(home)).length||
       Date.parse(row.job.deadline)<=Date.now()||
       await checksumFile(await realpath(local.settings.client!),true)!==p.clientSha256)throw pendingCost(run.id)
    const env={...original.env,HOME:home,AWF_METER_RUN:run.id,AWF_METER_JOB:first.providerJob,
      [p.client==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR']:home}
    return {...original,env}
  }
  return {row,client,interval:p.intervalSeconds*1000,
    async read(){return observe(local,dir,row,'read',signal)},
    async close(){
      if(row.phase!=='settled')await observe(local,dir,row,'settle',AbortSignal.timeout(p.timeoutMs))
      return settlement(row)
    }}
}
export type JobMeter=Awaited<ReturnType<typeof startMeter>>

function meterIntent(p:MeterPolicy,local:OrderLocal,run:Json):MeterRecord{
  const maxCost=Math.min(run.maxCost??Infinity,p.maxCost)
  const deadline=new Date(Math.min(Date.parse(run.deadline),Date.parse(p.expiresAt),Date.parse(run.startedAt)+local.settings.timeoutMs,
    local.settings.upstream?Date.parse(local.settings.upstream.expiresAt):Infinity)).toISOString()
  return {operationId:'meter:'+run.id,binding:binding(p),phase:'opening',scope:subject(p),
    job:job.parse({runId:run.id,workId:run.workId,round:run.round,workspace:run.workspace,deadline,maxCost})}
}

export async function recoverCost(local:OrderLocal,dir:string,run:Json,project:string,agent:string,signal:AbortSignal){
  let row=await readMeter(dir,run.id)
  if(!row&&run.endedAt&&run.state!=='运行中'){
    // The platform may have released the reservation before the adapter
    // started. Only a final provider lookup can establish a measured zero.
    const p=await policy(local)
    checkMeterScope(p,project,agent)
    verifyRun(p,run)
    row=meterIntent(p,local,run)
    if(!await saveJson(meterFile(dir,run.id),row,true))throw pendingCost(run.id)
  }
  if(!row)return
  if(row.scope.agentId!==agent||row.scope.project!==project||row.scope.worker!==local.settings.profile.worker||
    run.agentId!==agent||run.workId!==row.job.workId||run.workspace!==row.job.workspace||run.round!==row.job.round||
    run.costUnit!==row.scope.costUnit||!run.metered||row.pid&&!absent(-row.pid))throw pendingCost(run.id)
  // A local file alone is never authority to credit a final amount. If the
  // platform hasn't confirmed it, reconcile even a cached final statement.
  if(!run.settledAt||row.phase!=='settled')await observe(local,dir,row,'query',signal)
  const final=settlement(row)
  if(run.cost!=null&&final.cost<run.cost||run.settledAt&&!matchesSettlement(run,final))throw pendingCost(run.id)
  return {final,limit:row.job.maxCost}
}
