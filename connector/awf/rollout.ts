import {randomUUID} from 'node:crypto'
import {readdir,unlink} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {alias,commitId,id,operationId} from '../../server/automation/contract.ts'
import {checksum} from '../../server/automation/provider.ts'
import {ApiError,checkedReceipt,type Config} from '../api.ts'
import {protocolConflict} from '../runner.ts'
import type {Session} from '../session.ts'
import {absent,checkExternalDirectory,contains,digest,loadJson,missing,mutex,privateDir,saveJson} from './files.ts'
import {capacity,operationKey,reserve,settleReservation,type Reservation} from './capacity.ts'
import {absenceAfterStart,advanceEvents,canonical,eventClock,exact,when} from './observations.ts'
import {callProgram,checkProgram,inspectHosted,interruptedLocator,isHosted,reservationDenied,verifyHosted,
  type Locator,type Request,type Response} from './delivery-program.ts'
import {buildSnapshot,reviewSnapshot} from './hosted.ts'

// A release principal, registration, program identity and journal are separate
// from the test Worker. Only a human-approved, live action can be reserved.
const action=z.enum(['merge','release','rollback'])
const mode=z.enum(['inspect','execute','query','read','cancel'])
const file=z.string().refine(isAbsolute)
const until=z.iso.datetime({offset:true})
const registration=z.strictObject({enabled:z.literal(true),url:z.url(),project:z.uuid(),agentId:z.uuid(),
  automatic:z.boolean().default(false),intervalSeconds:z.int().min(15).max(1800).default(60),
  approvalIds:z.array(z.uuid()).min(1).max(1024).optional(),
  provider:alias,repository:alias,target:id,environment:alias,expiresAt:until,worker:alias,
  stateDir:file,program:file,identityFile:file,sha256:checksum,timeoutMs:z.int().min(1000).max(300000).default(60000),
  steps:z.array(z.strictObject({action,cancellable:z.boolean().default(false)})).min(1).max(3),
  previewOrigins:z.array(z.url().refine(t=>{const u=new URL(t);return u.protocol==='https:'&&u.origin===t})).max(32).default([]),
  capacity:capacity.optional()})
const reference=z.object({action,operationId,approvalId:z.uuid(),requestDigest:checksum})
const listing=z.object({runId:z.uuid(),approvalId:z.uuid(),action,state:z.enum(['active','waiting']),expiresAt:until,reason:z.string()})
const page=z.object({items:z.array(listing),nextCursor:z.int().positive().nullable()})
type Work=z.infer<typeof listing>
type Follow={policyHash:string,item:Work,listedForQuery:boolean,track:()=>Promise<void>,untrack:()=>Promise<void>}
const approval=z.object({project:z.uuid(),agentId:z.uuid(),runId:z.uuid(),workId:id,versionId:id,repository:alias,provider:alias,
  base:commitId,code:commitId,manifest:checksum,digest:checksum,build:id,target:id,environment:alias,pr:id,action,
  // An unreadable snapshot blocks a new hosted action, never a lookup of a
  // previously reserved operation. Other programs do not consume these fields.
  author:id.optional().catch(undefined),reviews:reviewSnapshot.optional().catch(undefined),ci:buildSnapshot.optional().catch(undefined),
  approvalId:z.uuid(),expiresAt:until,backup:z.union([id,z.literal('')]),rollbackBuild:z.union([id,z.literal('')]),
  rollbackCode:z.union([commitId,z.literal('')]),state:z.enum(['active','waiting','retired','complete']),reason:z.string(),
  intents:z.array(reference.extend({confirmedEvent:operationId.optional(),externalId:id.optional(),
    recheck:z.boolean().optional(),identityConflict:z.boolean().optional()}))})
const record=reference.extend({binding:checksum,program:checksum,request:z.record(z.string(),z.unknown()).optional(),phase:z.enum(['reserving','reserved','started','returned','unknown']),
  created:until,startedAt:until.optional(),readOnly:z.boolean(),cancelRequested:z.boolean().optional(),externalId:id.optional(),pid:z.int().positive().optional(),
  pipelineId:z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
  observations:eventClock.optional(),hostedDigest:checksum.optional(),
  last:z.strictObject({at:until,proof:checksum,outcome:z.enum(['confirmed','absent','unknown','cancelled'])}).optional()}).strict()
type Policy=z.infer<typeof registration>&{hostedDigest?:string}
type View=z.infer<typeof approval>
type Intent=View['intents'][number]
type State=z.infer<typeof record>
const hash=(v:unknown)=>digest(canonical(v))
const blocked=(msg:string,op?:string)=>new ApiError(409,'ROLLOUT_BLOCKED',msg,op)
const unknown=(op:string)=>new ApiError(409,'ROLLOUT_UNKNOWN','发布动作未核清，请仅按原操作号核对来源和现场',op)

// The platform may already have the deployment but still need its business
// probe. The newest approval's state never settles an older reservation.
const received=(v:View,i:Intent)=>!i.identityConflict&&(!!i.confirmedEvent||i.approvalId===v.approvalId&&i.action===v.action&&v.state==='complete')
const settled=(v:View,i:Intent)=>received(v,i)&&!i.recheck
// Only a losing reservation that never reached the bridge may be displaced.
function originalMatches(v:View,i:Intent,row?:State){
  if(i.externalId&&i.action==='merge'&&i.externalId!==v.pr)throw unknown(i.operationId)
  if(!row)return true
  if(row.approvalId!==i.approvalId||row.action!==i.action||row.pid&&!absent(-row.pid))throw unknown(i.operationId)
  if(row.operationId!==i.operationId){
    if(row.phase==='reserving'&&!row.pid&&!row.last&&!row.externalId&&!row.pipelineId)return false
    throw unknown(row.operationId)
  }
  if(row.requestDigest!==i.requestDigest||i.externalId&&row.externalId&&i.externalId!==row.externalId)throw unknown(i.operationId)
  return true
}

async function lookupAfterExit(dir:string,p:Policy,v:View,i:Intent,row?:State):Promise<Locator|undefined>{
  if(!row?.pid)return
  try{
    const hint=await interruptedLocator(dir,row.approvalId,row.operationId,row.requestDigest,
      {externalId:row.externalId,pipelineId:row.pipelineId,at:row.last?.at,observations:row.observations},receipt=>validate(receipt,p,v,row))
    if(i.externalId&&hint.externalId&&i.externalId!==hint.externalId)throw unknown(i.operationId)
    return hint
  }catch{throw unknown(i.operationId)}
}

const allowed=(p:Policy,item:Pick<Work,'action'|'approvalId'>)=>p.steps.some(s=>s.action===item.action)&&(!p.approvalIds||p.approvalIds.includes(item.approvalId))
async function discover(session:Session,p:Policy,signal:AbortSignal){
  const {project,agentId,provider,repository,target,environment}=p
  const auth=await session.call('get_workflow_contract',{})
  const conflict=protocolConflict(auth,session)
  if(conflict)throw conflict
  if(auth.project!==project||auth.principal!==agentId||auth.mode!=='auto'||auth.paused||!auth.capabilities?.includes('maintain'))
    throw new ApiError(403,'ROLLOUT_SCOPE','当前主体没有该项目的发布委托')
  const result=new Map<string,Work>()
  let offset=0
  for(;;){
    signal.throwIfAborted()
    const {items,nextCursor}=page.parse(await session.call('list_rollout_work',{provider,repository,target,environment,offset}))
    for(const row of items){
      if(!allowed(p,row))continue
      const previous=result.get(row.approvalId)
      if(previous&&hash(previous)!==hash(row))throw blocked('批准列表已变化，等待重新核对')
      result.set(row.approvalId,row)
    }
    if(nextCursor===null)return result
    if(!items.length||nextCursor!==offset+items.length)throw blocked('发布待办分页未确认')
    offset=nextCursor
  }
}

// Keep only the reference needed to drain a reservation after it disappears
// from discovery. This index can request a lookup but never a new execution.
const tracked=listing.pick({runId:true,approvalId:true,action:true,expiresAt:true})
async function restore(dir:string,items:Map<string,Work>,p:Policy){
  for(const name of await readdir(dir)){
    if(!name.endsWith('.json'))continue
    const saved=tracked.parse(await loadJson(join(dir,name)))
    if(name!==saved.approvalId+'.json')throw blocked('原批准记录与本机跟踪编号不符')
    const row:Work={...saved,state:'waiting',reason:'按原批准补查'}
    if(!allowed(p,row))continue
    const current=items.get(row.approvalId)
    if(current&&hash(tracked.parse(current))!==hash(saved))throw blocked('原批准关联的目标已变化')
    items.set(row.approvalId,row)
  }
}

export async function followRollouts(session:Session,client:Config,path:string,mode:'check'|'once'|'daemon',
    signal:AbortSignal,emit:(value:unknown)=>void,pin?:string){
  const p=await policy(path,client),policyHash=hash(p)
  if(pin&&pin!==policyHash)throw blocked('发布端托管登记已变化')
  if(mode==='check')return emit({automatic:p.automatic,items:[...(await discover(session,p,signal)).values()]})
  if(!p.automatic)throw blocked('本机未显式启用已批准动作的自动接续')
  const scope=hash([p.url,p.project,p.agentId,p.provider,p.repository,p.target,p.environment])
  const dir=await privateDir(join(await privateDir(p.stateDir),'follow-'+scope))
  const unlock=await mutex(join(dir,'lock'))
  let last='',idle=0
  const backoff=new Map<string,{signature:string,delay:number,due:number,recheck:boolean}>()
  const coolDown=(key:string,signature:string,recheck=false)=>{
    const prior=backoff.get(key)
    const seconds=Math.min(Math.max(900,p.intervalSeconds),prior?.signature===signature?prior.delay*2:p.intervalSeconds)
    backoff.set(key,{signature,delay:seconds,due:Date.now()+seconds*1000,recheck})
  }
  try{
    do{
      if(hash(await policy(path,client))!==policyHash)throw blocked('发布登记有变化，请重新核对后启动')
      let key=''
      try{
        const items=await discover(session,p,signal)
        const waiting=new Set([...items.values()].filter(item=>item.state==='waiting').map(item=>item.approvalId))
        await restore(dir,items,p)
        // When a probe disappears from the live queue, reconcile the receipt
        // promptly. A local tracking file alone cannot authorize a probe.
        for(const [id,pause] of backoff)if(!items.has(id)||pause.recheck&&!waiting.has(id))backoff.delete(id)
        const rows=[...items.values()]
        const start=rows.findIndex(item=>item.approvalId===last)+1
        const item=[...rows.slice(start),...rows.slice(0,start)].find(item=>(backoff.get(item.approvalId)?.due??0)<=Date.now())
        if(!item){
          if(!idle)emit({state:'idle',waiting:items.size})
          idle=items.size?1:Math.min(5,idle+1)
        }else{
          idle=0
          const {approvalId,runId,action}=item
          key=last=approvalId
          const file=join(dir,approvalId+'.json')
          const track=async()=>{
            const data=tracked.parse(item)
            const saved=await loadJson(file)
            if(saved===undefined)await saveJson(file,data,true)
            else if(hash(saved)!==hash(data))throw blocked('本机批准关联记录已变化')
          }
          const command=item.state==='active'&&!item.reason&&Date.parse(item.expiresAt)>Date.now()?'execute':'query'
          const listedForQuery=waiting.has(approvalId)
          const untrack=async()=>{await unlink(file).catch(error=>{if(!missing(error))throw error})}
          const result=await rollout(session,client,path,[command,action,runId,approvalId],signal,{policyHash,item,listedForQuery,track,untrack})
          if('source' in result&&result.source==='platform'){
            await untrack()
            backoff.delete(key)
          }else{
            // A locally successful program still needs a signed observation.
            const signature=hash([result.operationId,result.recheck,'local' in result&&result.local.outcome,'readback' in result&&result.readback])
            coolDown(key,signature,listedForQuery&&result.recheck===true)
          }
          emit(result)
        }
      }catch(error){
        if(signal.aborted)return
        if(mode!=='daemon'||!(error instanceof ApiError)||error.status===401||error.status===403)throw error
        emit({code:error.code,operationId:error.operationId,approvalId:key||undefined,
          ...(error.code==='ROLLOUT_BLOCKED'&&{reason:error.message})})
        if(key)coolDown(key,error.code)
        else idle=Math.min(5,idle+1)
      }
      if(mode==='once'||signal.aborted)return
      const wait=Math.min(1800000,p.intervalSeconds*1000*2**Math.max(0,idle-1),Date.parse(p.expiresAt)-Date.now())
      if(wait<=0)throw blocked('发布登记已到期')
      await delay(wait,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error})
    }while(!signal.aborted)
  }finally{await unlock()}
}

export async function rolloutRegistration(path:string){
  const p=await policy(path)
  if(!p.automatic)throw blocked('发布端未授权自动接续')
  return p
}
async function policy(path:string,client?:Pick<Config,'project'|'url'>){
  if(!path||!isAbsolute(path))throw blocked('未指定本机独立发布端登记')
  const result=registration.safeParse(await loadJson(path,true,65536))
  if(!result.success)throw blocked('未启用独立发布端或登记无效')
  const p=result.data
  if(process.platform==='win32'||client&&(p.url!==client.url||p.project!==client.project)||new Set(p.steps.map(s=>s.action)).size!==p.steps.length||
     Date.parse(p.expiresAt)<=Date.now()||p.capacity&&(p.capacity.projectSlots>p.capacity.slots||
       contains(p.capacity.directory,p.stateDir)||contains(p.stateDir,p.capacity.directory))||
     p.steps.some(s=>s.action==='release')&&!p.previewOrigins.length)throw blocked('请核对本机发布端、项目、环境和有效期')
  await checkExternalDirectory(p.stateDir,true)
  await checkProgram(p,path,[p.stateDir,...(p.capacity?[p.capacity.directory]:[])])
  const hostedDigest=await verifyHosted(p,'rollout')
  return {...p,hostedDigest}
}
async function current(session:Session,p:Policy,runId:string){
  const candidate=await session.call('get_rollout_candidate',{runId})
  const conflict=protocolConflict(candidate)
  if(conflict)throw conflict
  const result=approval.safeParse(candidate)
  if(!result.success)throw blocked('平台未返回有效的单项批准')
  const v=result.data
  if(v.runId!==runId||v.agentId!==p.agentId||v.project!==p.project||v.provider!==p.provider||v.repository!==p.repository||
    v.target!==p.target||v.environment!==p.environment||v.intents.some(i=>i.approvalId===v.approvalId&&i.action!==v.action)||
    new Set(v.intents.map(i=>i.approvalId)).size!==v.intents.length||
    new Set(v.intents.map(i=>i.operationId)).size!==v.intents.length)throw blocked('发布委托、候选或原操作号不匹配')
  return v
}
function active(v:View,wanted:View['action']){
  if(v.action!==wanted||v.state!=='active'||v.reason||Date.parse(v.expiresAt)<=Date.now())throw blocked('本次批准未生效、依据已变、已结束或已过期')
  if(v.intents.some(intent=>intent.recheck||intent.approvalId!==v.approvalId&&!intent.confirmedEvent))throw blocked('原批准仍有未核清的操作，请先按原操作号补查')
  if(wanted!=='merge'&&(!v.backup||!v.rollbackCode||v.rollbackCode===v.code||!v.rollbackBuild||v.rollbackBuild===v.build))
    throw blocked('须先核实已冻结的备份及恢复版本')
}
function requireHostedBasis(v:View){
  const missing:string[]=[]
  const number=/^[1-9][0-9]{0,15}$/
  if(!number.test(v.pr))missing.push('PR 或 MR 编号')
  if(!v.author)missing.push('原作者')
  if(!v.ci||!number.test(v.ci.pipeline))missing.push('CI 流水线编号和检查时间')
  if(!v.ci?.requiredChecks?.length)
    missing.push('原签收的必需 CI 作业清单（ci.requiredChecks，请核对平台版本和批准依据）')
  // Merge compares individual reviews with the open PR. Release already
  // checks the actual merged commit and the original CI run.
  if(v.action==='merge'){
    const reviews=v.reviews??[]
    if(!reviews.some(r=>r.verdict==='approved'&&r.reviewer.toLowerCase()!==v.author?.toLowerCase())||
      reviews.some(r=>r.verdict==='changes'||!number.test(r.reviewId))||
      new Set(reviews.map(r=>r.reviewer.toLowerCase())).size!==reviews.length)missing.push('含非作者批准的审查快照')
  }
  if(missing.length)throw blocked('原签收依据缺失或无法核实，未预留操作。请核对'+missing.join('、'))
}
function target(v:View){
  const {project,agentId,runId,workId,versionId,repository,provider,base,code,manifest,digest,build,target,environment,pr}=v
  return {project,agentId,runId,workId,versionId,repository,provider,base,code,manifest,digest,build,target,environment,pr}
}
function request(v:View,p:Policy){
  const {action,approvalId,expiresAt,backup,rollbackBuild,rollbackCode}=v
  return {...target(v),action,approvalId,expiresAt,backup,rollbackBuild,rollbackCode,program:p.sha256,hostedDigest:p.hostedDigest,
    ...(isHosted(p)&&action!=='rollback'&&{author:v.author,ci:v.ci,...(action==='merge'&&{reviews:v.reviews})})}
}

// Preserve adverse observations as well. A local confirmation locates an
// external operation. It cannot sign a fact or release a subsequent action.
function validate(r:Response,p:Policy,v:View,row:State){
  // A takeover's local creation time is not the original operation's start.
  if(r.outcome==='absent'&&(r.externalId||r.events.length||row.last?.outcome==='confirmed'||row.cancelRequested||
     !row.readOnly&&!absenceAfterStart(r.at,row.created,row.startedAt)))throw unknown(row.operationId)
  if(row.last&&Date.parse(r.at)<Date.parse(row.last.at)||!row.readOnly&&Date.parse(r.at)<Date.parse(row.created)-60000||
     r.outcome==='cancelled'&&!row.cancelRequested)throw unknown(row.operationId)
  let observed=false,checked:boolean|undefined
  const frozen=row.request??(row.approvalId===v.approvalId?v:undefined)
  const probe=r.events.find(e=>e.kind==='recovery')
  if(probe&&r.events.filter(e=>e.kind==='recovery').length!==1)throw unknown(row.operationId)
  const seen=new Set<string>()
  for(const e of r.events){
    if(!('operationId' in e)||e.operationId!==row.operationId||!exact(e,v)||e.project!==v.project||e.runId!==v.runId||
       e.workId!==v.workId||e.repository!==p.repository||e.provider!==p.provider||seen.has(e.eventId)||when(e)>Date.now()+60000||
       !row.readOnly&&when(e)<Date.parse(row.created)-60000||when(e)>Date.parse(r.at)+60000)throw unknown(row.operationId)
    seen.add(e.eventId)
    if(e.kind==='recovery'&&e.externalId===r.externalId)continue
    if(e.kind==='merge'&&row.action==='merge'&&e.pr===v.pr&&e.target===v.target&&e.pr===r.externalId)checked=e.mergedCode===v.code
    else if(e.kind==='rollback'&&row.action==='rollback'&&e.deployment===r.externalId&&e.environment===v.environment){
      // A historical lookup cannot borrow a newer approval's backup target.
      checked=frozen&&e.health!=='unknown'&&e.probe!=='unknown'?e.runningCode===frozen.rollbackCode&&e.runningBuild===frozen.rollbackBuild&&
        e.health==='passed'&&e.probe==='passed':undefined
    }
    else if(e.kind==='deployment'&&row.action==='release'&&e.deployment===r.externalId&&e.environment===v.environment&&
      p.previewOrigins.includes(new URL(e.preview).origin)){
      checked=e.health==='unknown'?undefined:e.runningCode===v.code&&e.runningBuild===v.build&&e.health==='passed'&&Date.parse(e.expiresAt)>Date.now()
      // A healthy deployment alone does not verify rollback compatibility or
      // the business probe for this exact release approval.
      if(checked)checked=!frozen||!probe||probe.outcome==='unknown'||probe.probe==='unknown'||when(probe)<when(e)?undefined:
        probe.outcome==='confirmed'&&probe.probe==='passed'&&probe.compatible&&probe.externalId===e.deployment&&
        probe.backup===frozen.backup&&probe.rollbackBuild===frozen.rollbackBuild
    }
    else throw unknown(row.operationId)
    if(observed)throw unknown(row.operationId)
    if(!frozen||typeof frozen.expiresAt!=='string'||!(when(e)<=Date.parse(frozen.expiresAt)))checked=undefined
    observed=true
  }
  if(r.outcome==='confirmed'&&(!observed||!r.externalId||probe?.outcome==='absent'))throw unknown(row.operationId)
  if(probe?.outcome==='unknown')return 'unconfirmed'
  return r.outcome!=='confirmed'||checked===undefined?'unconfirmed':checked?'matched':'mismatch'
}

export async function rollout(session:Session,client:Config,path:string,argv:string[],signal:AbortSignal,follow?:Follow){
  const [command,step,runId,pin]=z.tuple([mode,action,z.uuid(),z.uuid().optional()]).parse(argv.length===3?[...argv,undefined]:argv)
  const p=await policy(path,client),permission=p.steps.find(s=>s.action===step)
  if(!permission)throw blocked('本机未单独登记该发布动作')
  if(follow&&(!p.automatic||hash(p)!==follow.policyHash||follow.item.approvalId!==pin||
    follow.item.runId!==runId||follow.item.action!==step||!['execute','query'].includes(command)))
    throw blocked('常驻发布登记或指定的批准已变化')
  const v=await current(session,p,runId)
  const newApproval=v.action===step&&(!pin||pin===v.approvalId)
  const prior=v.intents.findLast(i=>i.action===step&&(pin?pin===i.approvalId:!newApproval||i.approvalId===v.approvalId))
  if(!newApproval&&!prior)throw blocked('找不到对应的批准或可查回的原操作')
  const approvalId=prior?.approvalId??v.approvalId
  if(p.approvalIds&&!p.approvalIds.includes(approvalId))throw blocked('本机未登记该批准号')
  // A previous approval can be in conflict while a later approval is shown.
  // Keep its tracking file and slot, even after a complete or recheck reply.
  const checkIdentity=(view:View)=>{
    const conflict=view.intents.find(i=>i.approvalId===approvalId&&i.identityConflict)??
      (follow||command==='execute'||command==='cancel'?view.intents.find(i=>i.identityConflict):undefined)
    if(conflict)throw blocked('同一发布操作曾对应多个外部编号，请按原操作号核对历史记录',
      allowed(p,conflict)?conflict.operationId:undefined)
  }
  checkIdentity(v)
  const info=(view:View,ref?:Intent)=>({runId,action:step,approvalId,platformState:view.approvalId===approvalId?view.state:'historical',
    operationId:ref?.operationId,confirmedEvent:ref?.confirmedEvent,...(ref?.recheck&&{recheck:true})})
  if(command==='inspect')return {...info(v,prior),...target(v),...(newApproval&&{expiresAt:v.expiresAt,reason:v.reason}),reserved:!!prior}
  const key=(row:{operationId:string,requestDigest:string})=>operationKey('rollout',p.agentId,runId,row.operationId,row.requestDigest)
  if(!newApproval&&!follow&&command!=='query'&&command!=='read')throw blocked('历史批准只允许按原操作查回')
  // Discovery never upgrades a waiting item mid-pass. An unresolved local
  // attempt or a previously reserved approval is forever lookup-only here.
  const mayStart=!follow||command==='execute'&&follow.item.state==='active'&&!follow.item.reason&&
    follow.item.expiresAt===v.expiresAt&&newApproval&&v.state==='active'&&!v.reason&&Date.parse(v.expiresAt)>Date.now()
  const root=await privateDir(p.stateDir)
  const dir=await privateDir(join(root,hash([p.url,p.project,p.agentId,runId])))
  const unlock=await mutex(join(dir,'lock'))
  let slot:Reservation|undefined,checking:string|undefined,observed=false
  try{
    const file=join(dir,approvalId+'.json')
    const original={...target(v),approvalId,action:step}
    const binding=hash(original)
    let row=record.optional().parse(await loadJson(file))
    const saved=row?.request
    if(row&&(row.binding!==binding||row.action!==step||row.approvalId!==approvalId||row.pid&&!absent(-row.pid)||
       row.hostedDigest&&row.hostedDigest!==p.hostedDigest||
       !row.readOnly&&(!saved||hash(saved)!==row.requestDigest||
         Object.entries(original).some(([name,value])=>saved[name]!==value)||
         saved.hostedDigest!==undefined&&saved.hostedDigest!==row.hostedDigest)))throw unknown(row.operationId)
    // A confirmation can arrive while the bridge is still running, or
    // refer to a competing machine's intent. Check the local original before
    // releasing capacity or letting the daemon drop its tracking file.
    if(prior&&!originalMatches(v,prior,row)){
      await saveJson(join(dir,'unreserved-'+hash(row)+'.json'),row,true)
      row=undefined
    }
    const hint=prior&&await lookupAfterExit(dir,p,v,prior,row)
    // A later approval cannot clear a previous operation's local mismatch.
    // A manual lookup of an unrelated approval still reads only its own row.
    const cleared:string[]=[]
    for(const i of v.intents){
      if(!allowed(p,i)||!settled(v,i))continue
      if(i.approvalId!==approvalId){
        if(!follow&&command!=='execute'&&command!=='cancel')continue
        const old=record.optional().parse(await loadJson(join(dir,i.approvalId+'.json')))
        if(!originalMatches(v,i,old))continue
        await lookupAfterExit(dir,p,v,i,old)
      }
      cleared.push(key(i))
    }
    if(p.capacity)await settleReservation(p.capacity,p.project,p.worker,cleared,p.url)
    if(prior&&(received(v,prior)||prior.recheck)){
      if(follow&&!prior.recheck||!follow&&command==='execute')return {...info(v,prior),source:'platform',reserved:true}
      if(command==='cancel')throw blocked('平台已收到原操作的来源回读，请核对结果和门禁',prior.operationId)
      if(follow&&!follow.listedForQuery)return {...info(v,prior),mode:'waiting',reserved:true}
    }
    const body=request(v,p)
    let intent:Request['mode']='query'
    if(!prior){
      if(row){
        await follow?.track()
        if(row.phase==='reserving'){
          const receipt=await session.call('get_operation_result',{operationId:row.operationId}).then(checkedReceipt).catch(error=>{
            if(error instanceof ApiError&&[401,403].includes(error.status))throw error
            return undefined
          })
          const result=receipt?.result
          if(result?.operationId===row.operationId&&result.runId===runId&&result.action===step&&result.reserved===true)
            return {...info(v),operationId:row.operationId,mode:'query',reserved:true,readback:'unconfirmed'}
        }
        throw unknown(row.operationId)
      }
      if(!mayStart)return {...info(v),mode:'waiting',reserved:false}
      if(command!=='execute')throw blocked('没有平台原预留，不能查询、取消或补发')
      active(v,step)
      if(isHosted(p)&&step!=='rollback')requireHostedBasis(v)
      row={action:step,approvalId,operationId:randomUUID(),request:body,requestDigest:hash(body),binding,program:p.sha256,
        phase:'reserving',readOnly:false,created:new Date().toISOString()}
      if(isHosted(p)&&step!=='rollback'){
        // A failed recheck must not consume a one-shot approval or leave a
        // reservation for a pipeline we already know cannot be started.
        const inspection=p.capacity&&await reserve(p.capacity,p.project,p.worker,signal,false,p.url)
        try{
          if(hash(await policy(path,client))!==hash(p))throw blocked('本机发布登记已变化')
          await inspectHosted({...p,deadline:Date.parse(v.expiresAt)},row.operationId,body,row.requestDigest,dir,signal,
            async pid=>{await inspection?.started(pid)})
        }catch{
          signal.throwIfAborted()
          throw blocked('合入依据、组合检查或发布目标未核实，未预留新动作，请核对原签收和流水线')
        }finally{await inspection?.release()}
      }
      intent='execute'
    }else{
      await follow?.track()
      row??={...reference.parse(prior),phase:'reserved',binding,program:p.sha256,readOnly:true,created:new Date().toISOString()}
      row.externalId??=prior.externalId
      if(command==='cancel'){
        active(v,step)
        if(row.readOnly||row.cancelRequested||row.program!==p.sha256||row.requestDigest!==hash(body)||!permission.cancellable||
          !row.externalId&&!(isHosted(p)&&row.pipelineId))
          throw blocked('本次取消未获明确批准、缺少外部编号或已请求取消',row.operationId)
        row.cancelRequested=true
        intent='cancel'
      }else if(command==='read')intent='read'
    }
    const mutating=intent==='execute'||intent==='cancel',resource=key(row)
    row.hostedDigest??=p.hostedDigest
    if(p.capacity)slot=await reserve(p.capacity,p.project,p.worker,signal,false,p.url,intent==='execute'?undefined:resource)
    const {operationId,requestDigest}=row
    signal.throwIfAborted()
    if(intent==='execute'){
      if(isHosted(p)&&step!=='rollback'){
        const checked=await current(session,p,runId)
        checkIdentity(checked)
        active(checked,step)
        if(checked.intents.some(i=>i.approvalId===approvalId)||hash(request(checked,p))!==requestDigest)
          throw blocked('核对期间批准、候选或原预留已变化，请重新读取原操作')
      }
      // The approval, original payload and operation ID must survive as one
      // record, even if the process is lost before contacting the platform.
      if(!await saveJson(file,row,true))throw unknown(operationId)
      let receipt,sent=false,tracked=false
      try{
        await follow?.track()
        tracked=true
        if(hash(await policy(path,client))!==hash(p)||Date.parse(v.expiresAt)<=Date.now())throw blocked('本机登记或批准已失效',operationId)
        signal.throwIfAborted()
        sent=true
        receipt=await session.write('reserve_rollout_action',{runId,manifest:v.manifest,action:step,approvalId,requestDigest},operationId)
      }catch(error){
        // A rejected first reservation never reached the provider. Retire
        // only this attempt, including its lookup-only discovery marker.
        if(!sent||reservationDenied(error,operationId)){
          await saveJson(join(dir,'unreserved-'+hash(row)+'.json'),row,true)
          if(tracked)await follow?.untrack()
          await unlink(file)
          throw error
        }
        if(error instanceof ApiError&&[401,403].includes(error.status))throw error
        throw unknown(operationId)
      }
      if(receipt?.reserved!==true||receipt.operationId!==operationId||receipt.runId!==runId||receipt.action!==step)throw unknown(operationId)
      row.phase='reserved'
    }
    // A pending read can itself be interrupted before starting. Retain the
    // stopped PID marker until its successor or a verified response replaces it.
    await saveJson(file,row)
    const readReservation=async()=>{
      const latest=await current(session,p,runId)
      checkIdentity(latest)
      const reservation=latest.intents.find(i=>i.action===step&&i.approvalId===approvalId&&i.operationId===operationId&&i.requestDigest===requestDigest)
      if(!reservation||!originalMatches(latest,reservation,row)||
         hint?.externalId&&reservation.externalId&&hint.externalId!==reservation.externalId||
         hash({...target(latest),approvalId,action:step})!==binding||hash(await policy(path,client))!==hash(p))throw unknown(operationId)
      return {latest,reservation}
    }
    let {latest,reservation}=await readReservation()
    if(!mutating)row.externalId??=reservation.externalId
    if(follow&&intent==='query'){
      // A signed probe may arrive while waiting for capacity. Stop before
      // launching the bridge, even if discovery still listed the old approval.
      if(settled(latest,reservation)){
        observed=true
        return {...info(latest,reservation),source:'platform',reserved:true}
      }
      if(prior?.recheck&&!reservation.recheck)throw unknown(operationId)
      if(reservation.recheck&&!follow.listedForQuery)return {...info(latest,reservation),mode:'waiting',reserved:true}
    }
    if(intent==='execute'||intent==='cancel'){
      active(latest,step)
      if(latest.approvalId!==approvalId||reservation.confirmedEvent||reservation.externalId||requestDigest!==hash(request(latest,p)))throw unknown(operationId)
    }
    signal.throwIfAborted()
    const fixed=row
    const minimal={...target(latest),approvalId,action:step,...(isHosted(p)&&intent==='cancel'&&{expiresAt:latest.expiresAt})}
    try{
      checking=operationId
      // Expiry of an action approval stops a write, not a separately
      // authorized lookup of a historical operation.
      const deadline=mutating?Date.parse(latest.expiresAt):undefined
      const result=await callProgram({...p,deadline},{protocol:'awf-delivery/1',mode:intent,operationId,requestDigest,
        request:intent==='execute'?body:minimal,externalId:row.externalId??(!mutating?hint?.externalId:undefined),
        pipelineId:row.pipelineId??(!mutating?hint?.pipelineId:undefined),hostedDigest:row.hostedDigest},dir,signal,async pid=>{
        fixed.phase='started';fixed.pid=pid
        // Persist before the bridge receives stdin. A later query must not
        // reset the boundary against which an absence is checked.
        if(intent==='execute')fixed.startedAt=new Date().toISOString()
        await saveJson(file,fixed);await slot?.started(pid,mutating?resource:undefined)
        if(Date.parse(p.expiresAt)<=Date.now()||(intent==='execute'||intent==='cancel')&&Date.parse(latest.expiresAt)<=Date.now())throw unknown(operationId)
      })
      await saveJson(join(dir,approvalId+'-'+hash(result)+'.receipt'),result,true)
      if(hint?.at&&Date.parse(result.at)<Date.parse(hint.at))throw unknown(operationId)
      if(result.outcome==='confirmed'||result.outcome==='absent'){
        // Do not clear a slot under a previous grant, a late request for a
        // business probe, or a different deployment under the same key.
        const now=await readReservation()
        latest=now.latest
        reservation=now.reservation
        if(reservation.externalId&&result.externalId!==reservation.externalId)throw unknown(operationId)
      }
      const readback=validate(result,p,latest,row)
      row.observations=advanceEvents(hint?.observations??row.observations,result.events)
      row.phase='returned'
      if(result.externalId)row.externalId=result.externalId
      if(result.pipelineId)row.pipelineId=result.pipelineId
      row.last={at:result.at,proof:result.proof,outcome:result.outcome}
      delete row.pid
      await saveJson(file,row)
      // A program exit is not confirmation that the original deployment was
      // observed. Keep an indeterminate recovery tied to the original ID.
      // A read-only successor may inspect historical results, but without
      // the original start only the platform can clear a borrowed slot on absence.
      observed=!reservation.recheck&&(result.outcome==='confirmed'&&readback!=='unconfirmed'||
        result.outcome==='absent'&&(!row.readOnly||settled(latest,reservation)))
      return {...info(latest,reservation),mode:intent,externalId:row.externalId,...(row.pipelineId&&{pipelineId:row.pipelineId}),
        local:row.last,readback,events:result.events.map(e=>e.eventId)}
    }catch(error){
      row.phase='unknown'
      await saveJson(file,row)
      if(error instanceof ApiError&&[401,403].includes(error.status))throw new ApiError(error.status,error.code,error.message,operationId)
      if(error instanceof ApiError&&error.code==='ROLLOUT_BLOCKED')throw error
      throw unknown(operationId)
    }
  }finally{
    try{await slot?.release(observed)}
    catch(err){if(checking)throw unknown(checking);throw err}
    finally{await unlock()}
  }
}
