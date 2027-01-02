import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {readdir,unlink} from 'node:fs/promises'
import {z} from 'zod'
import {checksum,deliveryIdentityConflict} from '../../server/automation/provider.ts'
import {operationId} from '../../server/automation/contract.ts'
import {ApiError,checkedReceipt,definitiveRejection} from '../api.ts'
import type {Session} from '../session.ts'
import {absent,bindWorkspace,digest,loadJson,missing,mutex,privateDir,saveJson} from './files.ts'
import {operationKey,reserve,settleReservation,type Reservation} from './capacity.ts'
import {checkBase} from './preflight.ts'
import {localConfiguration,type OrderConfig,type OrderLocal} from './settings.ts'
import {advanceEvents,canonical,eventClock,exact,externalNumber,withoutPreview} from './observations.ts'
import {callProgram,inspectHosted,interruptedLocator,isHosted,registration,rejected,reservationDenied,response,stage,unknown,
  type Locator,type Policy,type Request,type Stage} from './delivery-program.ts'
import {authorization,inputs,prerequisites,resultOf,sealed,signedResult,type Authority} from './delivery-target.ts'

const requested=z.enum(['execute','query','read','retry','cancel','handover'])
export type Mode=z.infer<typeof requested>
const stateSchema=z.strictObject({
  action:stage,id:operationId,project:z.uuid(),agentId:z.uuid(),requestDigest:checksum,request:z.record(z.string(),z.unknown()),
  readOnly:z.boolean().optional(),reserved:z.boolean().optional(),priorAbsence:operationId.optional(),
  retryBasis:checksum.optional(),priorAbsenceAt:z.iso.datetime({offset:true}).optional(),
  startedAt:z.iso.datetime({offset:true}).optional(),
  owner:z.uuid(),created:z.string(),attempts:z.int().nonnegative(),idempotent:z.boolean(),maximum:z.int().nonnegative(),
  status:z.enum(['confirmed','unknown','absent','cancelled']),mode:z.enum(['execute','query','read','cancel']),
  pid:z.int().positive().optional(),externalId:z.string().optional(),last:response.optional(),
  observations:eventClock.optional(),hostedDigest:checksum.optional(),
  lastCheck:z.number().optional(),cancelRequested:z.boolean().optional(),history:z.array(z.strictObject({at:z.string(),actor:z.uuid(),mode:requested,proof:checksum.optional()})),
})
type State=z.infer<typeof stateSchema>
function report(state:State){
  const {action,id,status,externalId,attempts,requestDigest,last,owner}=state
  return {action,operationId:id,outcome:status,externalId,attempts,requestDigest,owner,
    ...(last&&{observed:last.at,proof:last.proof,events:last.events.map(withoutPreview),...(last.pipelineId&&{pipelineId:last.pipelineId})})}
}
const folder=async(store:string,runId:string)=>privateDir(join(await privateDir(join(store,'.awf-deliveries')),runId))
const hash=(value:unknown)=>digest(canonical(value))
// A new bridge may locate an old job. Its negative result cannot authorize
// the old binary to repeat a write after a restart or a configuration change.
const retryBasis=(s:State,program:string)=>hash([s.id,s.requestDigest,s.attempts,s.startedAt,program,s.last])
const attemptTime=(s:State)=>Date.parse(s.startedAt??s.history.findLast(e=>e.mode==='retry'||e.mode==='execute')?.at??s.created)
// The raw receipt is durable before the state file is replaced. An interruption
// between those writes must not hide a known effect from a later retry. Scan
// only on explicit retry, never on the periodic read path.
async function checkRetryHistory(dir:string,state:State){
  for(const name of await readdir(dir)){
    if(!name.startsWith(state.action+'-')||!name.endsWith('.receipt'))continue
    const parsed=response.safeParse(await loadJson(join(dir,name)))
    if(!parsed.success||name!==state.action+'-'+hash(parsed.data)+'.receipt')throw unknown(state.id)
    const r=parsed.data
    if(r.operationId!==state.id)continue
    if(r.requestDigest!==state.requestDigest||r.externalId||r.pipelineId||r.outcome==='confirmed'||r.outcome==='cancelled'||
       r.events.some(e=>e.kind===state.action||e.kind==='review'||e.kind==='recovery'&&e.outcome==='confirmed'))
      throw rejected('原回执中已有外部作业或相互矛盾的结果，禁止重试，请按原号核对',state.id)
  }
}
const actions:Stage[]=['pr','build','deployment']
// Only platform facts can authorize CI or deployment. Older local reviews
// identify a slot to re-read but never supply an approval to a write.
function pullSnapshot(current:Authority,last?:State['last']){
  const prior=last?.events??[]
  const pr=current.facts.findLast(e=>e.kind==='pr')??prior.findLast(e=>e.kind==='pr')
  if(!pr||!exact(pr,current)||pr.target!==current.target)return
  const reviews=new Map<string,{reviewer:string,reviewId:string,verdict:'approved'|'changes'|'pending'}>()
  const checks=new Set(current.requiredChecks)
  for(const row of [...prior,...current.facts]){
    if(row.kind!=='review'||row.pr!==pr.pr||row.author!==pr.author||row.target!==pr.target||!exact(row,current)||
      Date.parse(row.at)<Date.parse(pr.at))continue
    const {reviewer,reviewId,verdict}=row
    reviews.set(reviewer.toLowerCase(),{reviewer,reviewId,verdict})
    for(const name of row.requiredChecks)checks.add(name)
  }
  const build=current.facts.findLast(e=>e.kind==='build')
  return {pr:pr.pr,author:pr.author,reviews:[...reviews.values()],
    ...(build&&exact(build,current)&&build.status==='passed'&&{ci:{pipeline:build.pipeline,operationId:build.operationId,
      at:build.at,requiredChecks:[...checks].sort()}})}
}
function checkPrerequisites(current:Authority,step:Stage,policy:{program:string}){
  const ids=prerequisites(current,step)
  if(step!=='pr'&&isHosted(policy)){
    const snapshot=pullSnapshot(current)
    if(!snapshot||!/^[1-9][0-9]{0,15}$/.test(snapshot.pr)||step==='deployment'&&(!snapshot.ci||
      !/^[1-9][0-9]{0,15}$/.test(snapshot.ci.pipeline)||!snapshot.reviews.length||snapshot.reviews.length>127))
      throw rejected('当前托管交付缺少可核对的合并请求、审查或流水线编号')
  }
  return ids
}
async function reserveOperation(session:Session,row:State){
  const {runId,manifest}=row.request
  const params={runId,manifest,action:row.action,requestDigest:row.requestDigest}
  let reply
  try{reply=await session.write('reserve_delivery_action',params,row.id)}catch(error){
    if(error instanceof ApiError&&definitiveRejection(error))throw error
    throw unknown(row.id)
  }
  if(reply?.reserved!==true||reply.runId!==runId||reply.action!==row.action||reply.operationId!==row.id)throw unknown(row.id)
}

// A stale PR must not leave a CI reservation that never reached the
// provider. This private bridge mode cannot dispatch or settle a job.
async function inspectPull(policy:Policy,config:OrderConfig,dir:string,row:State,signal:AbortSignal,platform?:string){
  const deadline=Math.min(Date.parse(config.upstream!.expiresAt),Date.parse((row.request.files as {expiresAt:string}).expiresAt))
  const slot=config.capacity&&await reserve(config.capacity,row.project,config.profile.worker,signal,false,platform)
  let inspector:number|undefined
  try{
    await inspectHosted({...policy,deadline},row.id,row.request,row.requestDigest,dir,signal,async pid=>{
      inspector=pid
      await slot?.started(pid)
    })
  }catch{
    signal.throwIfAborted()
    if(inspector&&!absent(-inspector))throw rejected('只读核查程序尚未确认停止，已暂停后续交付')
    throw Object.assign(rejected('合并请求、目标基线、审查或检查结果未核实，未预留新动作，请按原号补查'),{readPrior:true})
  }finally{await slot?.release()}
}

type Poll={readOnly:boolean,observe:(view:Authority)=>void,config:string}
// Only this machine's candidate records are locked. No platform transaction
// or execution lease is kept open while waiting for the upstream service.
export async function deliver(session:Session,file:string,policyPath:string,runId:string,step:string,command:Mode,
    signal:AbortSignal,poll?:Poll,platform?:string){
  let mode=requested.parse(command)
  const {settings:config,fingerprint}=await localConfiguration(file)
  const policy=await registration(config,policyPath)
  // Validate any existing binding before reading a candidate or creating
  // its lock. Only a subsequent authorized lookup can pin a new directory.
  await bindWorkspace(config,policy.project,platform,true)
  if(poll&&(!policy.automatic||poll.config!==fingerprint))throw rejected('本机未启用连续交付或配置已变化')
  const readOnly=!!poll?.readOnly||['read','query','handover'].includes(mode)
  const selection=poll?undefined:{step,readOnly}
  const record=await sealed(config,runId,readOnly||poll?{session,agentId:policy.agentId,selection}:undefined)
  const authorize=()=>authorization(session,record,policy,selection)
  const dir=await folder(config.store,record.runId)
  const unlock=await mutex(join(dir,'lock'))
  let slot:Reservation|undefined,checking:string|undefined,observed=false
  try{
    let current=await authorize()
    await bindWorkspace(config,record.project,platform)
    const all=new Map<Stage,State>()
    const mine=policy.agentId
    const registered=(a:Stage)=>policy.steps.some(p=>p.action===a)
    for(const action of actions){
      const input=await loadJson(join(dir,action+'.json'))
      if(input===undefined)continue
      const row=stateSchema.parse(input)
      if(row.action!==action||row.project!==record.project||!row.readOnly&&(row.agentId!==row.owner||!row.maximum||row.requestDigest!==hash(row.request))||
        row.request.runId!==record.runId||row.request.manifest!==record.manifest||row.request.action!==action||
        row.request.project!==record.project||row.request.workId!==record.workId||row.request.code!==record.code||
        row.request.provider!==policy.provider||row.request.repository!==record.repository||row.request.environment!==record.environment||
        row.request.base!==record.base||row.request.digest!==record.digest||row.request.build!==record.build||row.request.target!==policy.target)
        throw rejected('交付记录不完整，请保留原现场')
      if(row.pid&&!absent(-row.pid))throw row.owner===mine?unknown(row.id):rejected('同一候选仍有在途程序')
      if(row.last&&(row.last.operationId!==row.id||row.last.requestDigest!==row.requestDigest||
         row.last.externalId!==row.externalId)||!row.readOnly&&row.request.hostedDigest!==undefined&&
         row.request.hostedDigest!==row.hostedDigest)throw unknown(row.id)
      if(row.hostedDigest&&policy.steps.some(s=>s.action===action)&&row.hostedDigest!==policy.hostedDigest)
        throw rejected('原作业的托管仓库或流水线登记发生变化，请核对原来源')
      all.set(action,row)
    }
    // A crash can leave only the local reservation intent. A missing or
    // delayed projection is not proof that the reservation failed. Look up
    // that exact key, then still require the live, authorized projection.
    let unconfirmed:string|undefined
    for(const row of all.values()){
      if(!poll&&readOnly&&row.action!==step)continue
      if(row.owner!==mine||row.reserved!==false||current.intents.some(i=>i.action===row.action))continue
      const receipt=await session.call('get_operation_result',{operationId:row.id}).then(checkedReceipt).catch(error=>{
        if(error instanceof ApiError&&[401,403].includes(error.status))throw error
        return undefined
      })
      const result=receipt?.result
      if(result?.reserved===true&&result.operationId===row.id&&result.runId===runId&&result.action===row.action)
        current=await authorize()
      if(!current.intents.some(i=>i.action===row.action&&i.operationId===row.id&&i.requestDigest===row.requestDigest)){
        if(!poll)throw unknown(row.id)
        unconfirmed??=row.id
      }
    }
    poll?.observe(current)
    const closed=current.state==='complete'||current.state==='retired'
    const deployment=current.facts.findLast(event=>event.kind==='deployment'&&event.environment===record.environment)
    const waiting={runId,waiting:true,state:current.state,reason:current.reason}
    for(const ref of current.intents){
      const local=all.get(ref.action)
      if(local){
        if(local.owner!==mine&&!(mode==='handover'&&local.owner===policy.takeoverFrom&&local.id===ref.operationId&&
          local.requestDigest===ref.requestDigest))throw rejected('交付记录与当前执行主体不匹配')
        if(local.id===ref.operationId&&local.requestDigest===ref.requestDigest){local.reserved=true;continue}
        // Only the losing first reservation can be displaced. The program was
        // never allowed to start until reserved:true had been durably saved.
        if(local.reserved!==false||local.readOnly||local.pid||local.last||local.externalId||local.mode!=='execute'||
           local.attempts!==1||local.history.length!==1||local.id===ref.operationId)throw unknown(local.id)
        await saveJson(join(dir,'unreserved-'+hash(local)+'.json'),local,true)
      }
      if(poll||readOnly&&ref.action===step){
        const {runId,workId,project,repository,base,code,build,manifest,digest,environment}=record
        all.set(ref.action,{action:ref.action,id:ref.operationId,project,agentId:mine,owner:mine,
          readOnly:true,request:{action:ref.action,runId,workId,project,repository,base,code,build,manifest,digest,environment,
            provider:policy.provider,target:policy.target,program:policy.sha256},requestDigest:ref.requestDigest,
          created:record.createdAt,attempts:0,maximum:0,idempotent:false,mode:'query',status:'unknown',reserved:true,history:[]})
      }else if(ref.action===step)throw rejected('已有其他机器预留，请按平台原号只读接棒',ref.operationId)
    }
    // An expired or replaced candidate can only complete outstanding lookups.
    // A foreign local record never authorizes automatic query or cancellation.
    const mineOnly=[...all.values()].filter(s=>s.owner===mine)
    const recovered=new Map<Stage,Locator>()
    for(const row of mineOnly){
      if(!row.pid||!registered(row.action)||readOnly&&!poll&&row.action!==step)continue
      if(!current.intents.some(i=>i.action===row.action&&i.operationId===row.id&&i.requestDigest===row.requestDigest))continue
      try{
        const hint=await interruptedLocator(dir,row.action,row.id,row.requestDigest,
          {externalId:row.externalId,pipelineId:row.last?.pipelineId,at:row.last?.at,
            observations:row.observations??advanceEvents(undefined,row.last?.events??[])},receipt=>{
            resultOf(receipt,record,row.action,config,true,isHosted(policy)&&row.action==='pr')
          })
        recovered.set(row.action,hint)
      }catch{throw unknown(row.id)}
    }
    const absence=(s:State)=>current.facts.findLast(event=>event.kind==='recovery'&&event.operationId===s.id&&event.outcome==='absent')
    const settled=(s:State)=>{
      const outcome=signedResult(current,s.action,s.id,s.readOnly?undefined:{
        started:attemptTime(s),priorAbsence:s.priorAbsence,priorAbsenceAt:s.priorAbsenceAt})
      const hint=recovered.get(s.action)
      const externalId=s.externalId??hint?.externalId
      if(hint?.externalId&&s.externalId&&hint.externalId!==s.externalId||
         outcome==='absent'&&(s.last?.pipelineId||hint?.pipelineId))return 'unknown'
      if(externalId){
        const fact=current.facts.findLast(e=>e.kind===s.action&&(!e.operationId||e.operationId===s.id))
        const pinned=current.intents.find(i=>i.action===s.action&&i.operationId===s.id)?.externalId
        const recovery=current.facts.findLast(e=>e.kind==='recovery'&&e.operationId===s.id)
        const number=externalNumber(fact)
        if(outcome==='absent'||pinned&&pinned!==externalId||number&&number!==externalId||recovery?.kind==='recovery'&&
          recovery.outcome==='confirmed'&&recovery.externalId!==externalId)return 'unknown'
      }
      return outcome
    }
    const reservationOf=(s:State)=>current.intents.find(i=>i.action===s.action&&i.operationId===s.id&&i.requestDigest===s.requestDigest)
    const reserved=(s:State)=>!!reservationOf(s)
    // Recheck even a cached negative reply from an older worker. Only the
    // original bridge can prove absence locally. A successor needs a signed
    // observation too, and neither may override a pending signed check.
    const usableAbsence=(s:State,at:string,verified:ReturnType<typeof settled>)=>{
      const start=reservationOf(s)?.reservedAt
      if(!start||!(Date.parse(at)>Date.parse(start)))return false
      if(s.readOnly)return verified==='absent'
      if(verified!=='absent'&&(verified||absence(s)))return false
      return Date.parse(at)>Math.max(attemptTime(s),Date.parse(s.priorAbsenceAt??s.created))
    }
    const key=(s:State)=>operationKey('delivery',mine,runId,s.id,s.requestDigest)
    if(config.capacity){
      const cleared=mineOnly.filter(row=>{
        const outcome=settled(row)
        return reserved(row)&&(outcome==='confirmed'||outcome==='absent')
      })
      await settleReservation(config.capacity,record.project,config.profile.worker,cleared.map(key),platform)
    }
    const unresolved=mineOnly.filter(s=>{
      const outcome=settled(s)
      // A local locator is useful for reading details while the upstream
      // event is missing. It cannot close the reservation or unlock a write.
      return outcome!=='confirmed'&&outcome!=='absent'
    })
    const byTime=(a:State,b:State)=>(a.lastCheck??0)-(b.lastCheck??0)
    let action:Stage|undefined
    if(poll){
      const pending=unresolved.filter(s=>registered(s.action)&&reserved(s)).sort(byTime)[0]
      if(pending){
        action=pending.action
        mode=!closed&&pending.status==='confirmed'&&pending.externalId&&!settled(pending)?'read':'query'
      }else if(unconfirmed){
        // Drain other reserved jobs first, but never forget this key or
        // start a new action while its platform outcome is still unknown.
        throw unknown(unconfirmed)
      }else if(closed){
        return {...waiting,complete:!unresolved.some(s=>s.reserved!==false||reserved(s))}
      }else{
        if(!readOnly&&!unresolved.length&&current.state==='active'){
          action=actions.find(a=>current.allowedActions.includes(a)&&registered(a)&&!all.has(a)&&
            !current.facts.some(e=>e.kind===a)&&!current.intents.some(i=>i.action===a))
        }
        if(!action){
          // Re-read established approvals and CI too. A preview can be
          // extended while an approval is revoked or a build is rerun.
          const readable=mineOnly.filter(s=>registered(s.action)&&reserved(s)&&settled(s)!=='absent').sort(byTime)
          const expiring=deployment?.kind==='deployment'&&Date.parse(deployment.expiresAt)<=Date.now()+2*policy.intervalSeconds*1000
          const urgent=expiring&&readable.at(-1)?.action!=='deployment'&&readable.find(s=>s.action==='deployment'&&
            (!deployment.operationId||s.id===deployment.operationId)&&(!s.lastCheck||Date.now()-s.lastCheck>=2*policy.intervalSeconds*1000))
          const refresh=urgent||readable[0]
          if(!refresh)return waiting
          action=refresh.action
          mode=refresh.externalId?'read':'query'
        }
      }
    }else action=stage.parse(step)
    const blocked=unresolved.find(s=>s.action!==action)
    if(blocked&&['execute','retry'].includes(mode))throw unknown(blocked.id)
    if(closed&&!['read','query','handover'].includes(mode))throw rejected('原候选已结束，仅可核对原操作')
    const permission=policy.steps.find(p=>p.action===action)
    if(!permission)throw rejected('本机未登记该交付动作')
    let path=join(dir,action+'.json')
    let state=all.get(action)
    if(!state&&current.intents.some(i=>i.action===action))throw rejected('该动作已有跨机预留，请按原操作号只读补查')
    if(state&&state.owner!==policy.agentId){
      if(mode!=='handover'||policy.takeoverFrom!==state.owner||!reserved(state))throw rejected('平台没有向当前主体提供原预留，不能读取其他执行端的操作')
      path=join(dir,action+'-'+policy.agentId+'.handover')
      // Keep the original machine's immutable intent and private paths intact.
      // A delegated reader only needs the binding and original operation key.
      const {project,runId,workId,manifest,code,build,digest,base,environment,provider,repository,target}=state.request
      state={...state,owner:policy.agentId,readOnly:true,request:{project,runId,workId,manifest,code,build,digest,base,
        environment,provider,repository,target,action},last:undefined,history:[]}
    }
    if(state?.readOnly&&!['query','read','handover'].includes(mode))throw rejected('只读接棒不得重发或取消原作业',state.id)
    if(state&&(!state.reserved||!reserved(state)))throw unknown(state.id)
    if(state&&(closed||mode==='execute'||mode==='cancel')){
      const outcome=settled(state)
      if(outcome==='unknown'&&(mode==='execute'||mode==='cancel'))throw unknown(state.id)
      if(outcome==='confirmed'||outcome==='absent'){
        if(mode==='cancel')throw rejected('平台已有原操作的回读，不能重复请求取消',state.id)
        return {runId,action,operationId:state.id,outcome,source:'platform',state:current.state}
      }
    }
    let intent:Request['mode']='query'
    let retryReservation:string|undefined
    if(!state){
      if(mode!=='execute')throw rejected('找不到原操作，不会发起新的交付')
      const approvals=checkPrerequisites(current,action,policy)
      const files=await inputs(config,record)
      const {project,workId,repository,base,code,manifest,build,digest:artifact,source,sources,environment}=record
      const request={project,workId,runId,repository,base,code,manifest,build,digest:artifact,environment,
        provider:source.provider,target:source.target,requiredChecks:source.requiredChecks,hostedDigest:policy.hostedDigest,
        ...(isHosted(policy)&&action!=='pr'&&pullSnapshot(current)),
        sources,files,approvals,action,program:policy.sha256}
      // Persist before reserving. A failed or ambiguous reservation leaves no
      // permission to launch. The next read must reconcile this exact key.
      state={id:randomUUID(),action,project,agentId:policy.agentId,owner:policy.agentId,created:new Date().toISOString(),
        request,requestDigest:hash(request),status:'unknown',mode:'execute',idempotent:permission.idempotent,
        maximum:permission.attempts,attempts:0,history:[]}
      intent='execute'
      if(isHosted(policy)&&action!=='pr'){
        await inspectPull(policy,config,dir,state,signal,platform)
        current=await authorize()
        if(current.intents.some(i=>i.action===action)||canonical(checkPrerequisites(current,action,policy))!==canonical(approvals))
          throw rejected('核对期间原审查或交付预留已变化，请读取当前候选')
      }
    }else if(state.request.program!==policy.sha256&&!['read','handover','query'].includes(mode))throw rejected('原作业须由登记的同一版本程序核对',state.id)
    else if(mode==='read')intent='read'
    else if(mode==='cancel'){
      if(current.state!=='active'||!current.allowedActions.includes(action)||!permission.cancellable||
        !state.externalId&&!(isHosted(policy)&&state.last?.pipelineId)||
        state.cancelRequested||state.status==='cancelled'||state.status==='absent')
        throw rejected('缺少可取消作业的关联号或已请求停止，请按原号查询',state.id)
      state.cancelRequested=true
      intent='cancel'
    }else if(mode==='retry'){
      if(state.status!=='absent'||state.last?.outcome!=='absent'||state.mode!=='query'||!state.idempotent||!permission.idempotent||
          !usableAbsence(state,state.last.at,settled(state))||
          state.cancelRequested||state.externalId||state.attempts>=Math.min(state.maximum,permission.attempts))
        throw rejected('只有原号查询明确未发生且提供方支持幂等时才能重试',state.id)
      if(state.retryBasis!==retryBasis(state,policy.sha256))
        throw rejected('请先用原登记程序按原操作号重新查询本次执行结果',state.id)
      await checkRetryHistory(dir,state)
      retryReservation=reservationOf(state)?.reservedAt
      state.priorAbsence=absence(state)?.eventId
      state.priorAbsenceAt=state.last.at
      intent='execute'
    }else if(mode==='execute'&&(state.status==='confirmed'||state.status==='cancelled'||state.status==='absent')){
      if(state.status==='absent'&&(state.last?.outcome!=='absent'||!usableAbsence(state,state.last.at,settled(state))))throw unknown(state.id)
      return {runId,...report(state)}
    }
    // Reuse the original source attribution across PR, build and deployment.
    // An old operation remains queryable even if local provenance has drifted.
    if(intent==='execute'){
      const sources=canonical(record.sources)
      for(const prior of all.values())if(!prior.readOnly&&canonical(prior.request.sources)!==sources)
        throw rejected('交付来源与原操作不一致，请核对本轮任务和修复提交',prior.id)
    }
    if(intent==='execute'&&all.has(action)){
      const files=await inputs(config,record)
      const approvals=checkPrerequisites(await authorize(),action,policy)
      if(state.request.program!==policy.sha256||hash({...state.request,sources:record.sources,files,approvals})!==state.requestDigest)
        throw rejected('提交、程序、审批或构建发生变化，不能沿用旧操作',state.id)
    }
    if(intent==='execute'){
      state.attempts++
      delete state.startedAt
    }
    const mutating=intent==='execute'||intent==='cancel'
    const binding=key(state)
    // A permitted cancellation must be able to use the original unresolved
    // slot. It cannot create a second operation or release the reservation.
    if(config.capacity)slot=await reserve(config.capacity,record.project,config.profile.worker,signal,false,platform,
      intent==='execute'?undefined:binding)
    // Re-read the local registration and executable after potentially slow
    // artifact checks. No launch is permitted with a replaced program.
    if(hash(await registration(config,policyPath,policy.agentId))!==hash(policy)||
      (await localConfiguration(file)).fingerprint!==fingerprint)throw rejected('本机交付配置已变化',state.id)
    // Inspection and capacity waits can outlive the candidate or its branch.
    // Do not leave a reservation behind for a write already known to be stale.
    if(intent==='execute'){
      await checkBase(config.source,record.base,{PATH:process.env.PATH??''},policy.target)
      if(!(Date.parse((state.request.files as {expiresAt:string}).expiresAt)>Date.now()))throw rejected('候选已过期，未发起交付')
    }
    const wasConfirmed=state.status==='confirmed'
    state.hostedDigest??=policy.hostedDigest
    const priorCancelled=state.status==='cancelled'
    const at=new Date().toISOString()
    state.mode=intent
    state.lastCheck=Date.now()
    state.status='unknown'
    delete state.retryBasis
    // Keep the old, stopped PID marker until the next query actually starts.
    // A second interruption before spawn must still recover the raw receipt.
    const firstReservation=intent==='execute'&&!state.reserved
    if(firstReservation)state.reserved=false
    if(!state.history.length||state.history.at(-1)?.mode!==mode||intent==='execute')state.history.push({mode,actor:policy.agentId,at})
    await saveJson(path,state)
    if(intent==='execute'){
      const notSent=signal.aborted
      try{
        signal.throwIfAborted()
        await reserveOperation(session,state)
      }catch(error){
        // A pause racing the first reservation must not leave a phantom
        // external job. A retry, even if rejected, still has an original.
        if(firstReservation&&(notSent||reservationDenied(error,state.id))){
          await saveJson(join(dir,'unreserved-'+hash(state)+'.json'),state,true)
          await unlink(path)
        }
        throw error
      }
      state.reserved=true
      await saveJson(path,state)
    }else signal.throwIfAborted()
    const fixed=state
    const deadline=Math.min(Date.parse(policy.expiresAt),Date.parse(config.upstream!.expiresAt),
      intent==='execute'?Date.parse((fixed.request.files as {expiresAt:string}).expiresAt):Infinity)
    const ensureTime=()=>{
      if(!(deadline>Date.now()))throw rejected('来源、候选或本机执行资格已过期',fixed.id)
    }
    if(intent==='execute'){
      // The reservation can outlive local artifact checks. Reopen the sealed
      // candidate and verify the actual bytes before releasing the request.
      const latest=await sealed(config,runId)
      if(hash(latest)!==hash(record)||hash(await inputs(config,latest))!==hash(fixed.request.files))
        throw rejected('预留后候选或交付材料已变化，请按原操作号补查',fixed.id)
    }
    // Capacity and local hashing can outlast a grant. Queries need the live
    // original reservation too, but never need authority to start a new job.
    current=await authorize()
    const reservation=reservationOf(fixed)
    if(!reservation)throw unknown(fixed.id)
    const locator=reservation.externalId
    const hint=recovered.get(action)
    const localId=fixed.externalId??hint?.externalId
    if(locator&&(mutating||localId&&locator!==localId))throw unknown(fixed.id)
    if(hash(await registration(config,policyPath,policy.agentId))!==hash(policy)||
      (await localConfiguration(file)).fingerprint!==fingerprint)throw rejected('操作前本机交付配置已变化',fixed.id)
    if(mutating){
      const result=signedResult(current,action,fixed.id)
      if(!result&&absence(fixed))throw unknown(fixed.id)
      if(mode==='retry'&&(!retryReservation||reservation.reservedAt!==retryReservation||fixed.priorAbsence&&result!=='absent'))throw unknown(fixed.id)
      if(result==='confirmed'||result==='unknown'||result==='absent'&&(intent==='cancel'||fixed.attempts===1||
        current.facts.findLast(e=>e.kind==='recovery'&&e.operationId===fixed.id)?.eventId!==fixed.priorAbsence))
        throw rejected('预留后原操作已有来源回读或状态未核清，请按原号补查',fixed.id)
      // Persist the latest pre-launch sample with the PID. Even a provider
      // clock ahead of this machine cannot settle a retry before it started.
      if(result==='absent'&&reservation.recoveryAt&&Date.parse(reservation.recoveryAt)>Date.parse(fixed.priorAbsenceAt??fixed.created))
        fixed.priorAbsenceAt=reservation.recoveryAt
      if(current.state!=='active'||!current.allowedActions.includes(action)||
        intent==='execute'&&canonical(checkPrerequisites(current,action,policy))!==canonical(fixed.request.approvals))
        throw rejected('预留后交付前提已变化',fixed.id)
    }
    ensureTime()
    signal.throwIfAborted()
    try{
      const {project,runId:originalRun,workId,manifest,code,build,digest,base,action:originalAction,environment,provider,repository,target}=state.request
      const lookup=isHosted(policy)&&action==='pr'&&(intent==='read'||intent==='query')
      const originalPull=current.facts.findLast(e=>e.kind==='pr')??state.last?.events.find(e=>e.kind==='pr')
      const minimal={project,runId:originalRun,workId,manifest,code,build,digest,base,action:originalAction,environment,provider,repository,target,
        ...(lookup&&originalPull&&{pr:originalPull.pr,author:originalPull.author}),
        ...(lookup&&intent==='read'&&pullSnapshot(current,state.last))}
      checking=state.id
      const receipt=await callProgram({...policy,deadline},{protocol:'awf-delivery/1',mode:intent,operationId:state.id,
        requestDigest:state.requestDigest,request:intent==='execute'?state.request:minimal,externalId:mutating?state.externalId:localId??locator,
        pipelineId:state.last?.pipelineId??(!mutating?hint?.pipelineId:undefined),hostedDigest:state.hostedDigest},dir,signal,
        async pid=>{
          fixed.pid=pid
          // Pin this attempt before exchange can write the request to stdin.
          // A later read must not move the boundary of the original write.
          if(intent==='execute')fixed.startedAt=new Date().toISOString()
          await saveJson(path,fixed)
          await slot?.started(pid,mutating?binding:undefined)
          ensureTime()
        })
      const saved=join(dir,action+'-'+hash(receipt)+'.receipt')
      await saveJson(saved,receipt,true)
      let outcome=resultOf(receipt,record,action,config,intent==='read',lookup)
      const lastRead=hint?.at??state.last?.at
      if((priorCancelled||wasConfirmed||state.cancelRequested)&&outcome==='absent'||
        outcome==='absent'&&!state.readOnly&&!(Date.parse(receipt.at)>Math.max(attemptTime(state),Date.parse(state.priorAbsenceAt??state.created)))||
        lastRead&&Date.parse(receipt.at)<Date.parse(lastRead)||
        outcome==='cancelled'&&!state.cancelRequested||Date.parse(receipt.at)<Date.parse(state.created)-60000)throw unknown(state.id)
      // A slow bridge can outlive a grant, or a contradictory signed fact
      // can arrive while it runs. Keep the raw receipt but do not let the
      // pre-launch snapshot release capacity or establish retry eligibility.
      if(outcome==='confirmed'||outcome==='absent'){
        current=await authorize()
        if(!reserved(fixed)||hash(await registration(config,policyPath,policy.agentId))!==hash(policy)||
           (await localConfiguration(file)).fingerprint!==fingerprint)throw unknown(fixed.id)
      }
      const verified=settled({...state,externalId:receipt.externalId??state.externalId})
      // Keep the raw receipt for investigation. Do not pin a conflicting
      // external ID or replace the original locator with the new result.
      if(verified==='unknown'){
        // After the signed PR has moved, the original locator remains
        // readable. A local read can never settle or replace that intent.
        const pinned=current.intents.find(i=>i.action==='pr'&&i.operationId===fixed.id)?.externalId
        if(!lookup||!originalPull||originalPull.pr!==receipt.externalId||originalPull.target!==record.source.target||
          originalPull.digest!==record.digest||exact(originalPull,record)||
          deliveryIdentityConflict(current.facts,'pr',fixed.id,record.environment,pinned))throw unknown(state.id)
        outcome='unknown'
      }
      if(outcome==='confirmed'&&verified==='absent'||outcome==='absent'&&verified==='confirmed')throw unknown(state.id)
      if(outcome==='absent'&&!usableAbsence(state,receipt.at,verified))outcome='unknown'
      state.observations=advanceEvents(hint?.observations??state.observations??advanceEvents(undefined,state.last?.events??[]),receipt.events)
      if(receipt.externalId)state.externalId=receipt.externalId
      state.last=receipt
      if(intent==='query'&&outcome==='absent'&&state.idempotent&&permission.idempotent&&state.request.program===policy.sha256)
        state.retryBasis=retryBasis(state,policy.sha256)
      state.history.at(-1)!.proof=receipt.proof
      state.status=outcome
      delete state.pid
      await saveJson(path,state)
      // A definite local observation releases machine capacity only. It
      // must agree with any signed outcome and cannot authorize a next step.
      observed=outcome==='confirmed'||outcome==='absent'
      return {runId,...report(state)}
    }catch(err){
      if(err instanceof ApiError&&[401,403].includes(err.status))throw new ApiError(err.status,err.code,err.message,state.id)
      if(err instanceof ApiError&&err.code==='DELIVERY_BLOCKED')throw err
      throw unknown(state.id)
    }
  }finally{
    try{await slot?.release(observed)}
    catch(err){if(checking)throw unknown(checking);throw err}
    finally{await unlock()}
  }
}

type DeliveryLocal=Pick<OrderLocal,'settings'|'file'|'delivery'|'fingerprint'|'platform'>
const queueItem=z.strictObject({project:z.uuid(),agent:z.uuid(),runId:z.uuid(),config:checksum,created:z.string(),
  readOnly:z.boolean().optional(),manifest:checksum.optional(),changed:checksum.optional(),next:z.int().nonnegative().optional(),
  unchanged:z.int().min(0).max(8).optional(),state:z.enum(['active','waiting','retired','complete']).optional()})
const queuePath=(cfg:OrderConfig)=>join(cfg.root,'.awf',cfg.profile.worker,'deliveries')
async function queueDirectory(cfg:OrderConfig){
  const base=await privateDir(join(cfg.root,'.awf'))
  const dir=await privateDir(join(base,cfg.profile.worker))
  return privateDir(join(dir,'deliveries'))
}
// Attaching a second Worker requires explicit local enrollment. A read-only
// follower never receives a write body, even if a local bundle appears later.
export async function followDelivery(session:Session,local:DeliveryLocal,mode:'watch'|'follow'|'unfollow',runId:string){
  const cfg=local.settings
  if(!z.uuid().safeParse(runId).success)throw rejected('请指定集成运行号')
  const policy=await registration(cfg,local.delivery!)
  await bindWorkspace(cfg,policy.project,local.platform,true)
  const dir=await queueDirectory(cfg),path=join(dir,runId+'.json')
  const unlock=await mutex(path+'.lock')
  try{
    const prior=queueItem.optional().parse(await loadJson(path))
    if(prior&&(prior.agent!==policy.agentId||prior.project!==policy.project||prior.runId!==runId))throw rejected('排队记录属于其他执行端')
    if(mode==='unfollow'){
      if(prior)await unlink(path)
      return {runId,following:false}
    }
    if(!policy.automatic)throw rejected('未启用本机持续交付')
    const readOnly=mode==='watch'
    const record=await sealed(cfg,runId,readOnly?{session,agentId:policy.agentId}:undefined)
    const current=await authorization(session,record,policy)
    if(readOnly&&!current.intents.some(i=>policy.steps.some(p=>p.action===i.action)))throw rejected('无已登记的原操作可补查')
    if(!readOnly){
      if(['retired','complete'].includes(current.state))throw rejected('候选已结束，仅可按原号查询')
      await inputs(cfg,record)
    }
    await bindWorkspace(cfg,record.project,local.platform)
    await saveJson(path,{project:record.project,agent:policy.agentId,runId,config:local.fingerprint,manifest:record.manifest,
      created:prior?.created??new Date().toISOString(),readOnly,state:current.state})
    return {runId,following:true,readOnly,state:current.state}
  }finally{await unlock()}
}

function pollDigest(view:Authority){
  // A repeated observation only breaks backoff if it changes the verdict for
  // this reservation. Evaluate against the full view before omitting clocks.
  const intents=view.intents.map(({observedAt,recoveryAt,...intent})=>({
    ...intent,result:signedResult(view,intent.action,intent.operationId)
  }))
  return hash([view.state,view.allowedActions,intents,view.facts.map(({at,eventId,...fact})=>fact)])
}

// One candidate per turn. Backoff follows platform facts, never process output,
// local timestamps or the review/build order. Restarts keep the retry deadline.
export function deliveryPump(session:Session,local:DeliveryLocal,signal:AbortSignal){
  const policyPath=local.delivery!,cfg=local.settings
  let due=0,cursor=''
  const waiting=new Map<string,number>()
  return async(lookupsOnly=false)=>{
    if(Date.now()<due)return
    due=Date.now()+15000
    const folder=queuePath(cfg)
    const names=(await readdir(folder).catch(err=>{if(missing(err))return [];throw err}))
      .filter(name=>name.endsWith('.json')&&z.uuid().safeParse(name.slice(0,-5)).success).sort()
    if(!names.length){waiting.clear();return}
    const alive=new Set(names)
    for(const name of waiting.keys())if(!alive.has(name))waiting.delete(name)
    const eligible=names.filter(n=>(waiting.get(n)??0)<=Date.now())
    if(!eligible.length)return
    const registered=await localConfiguration(local.file)
    if(registered.fingerprint!==local.fingerprint)throw rejected('跟踪配置已变化，请核对后重新登记')
    const policy=await registration(registered.settings,policyPath)
    if(!policy.automatic)return
    // Even a lookup error records a cooldown. A daemon pointed at another
    // installation must not move this installation's reconciliation cursor.
    await bindWorkspace(cfg,policy.project,local.platform,true)
    const interval=policy.intervalSeconds*1000
    due=Date.now()+interval
    cursor=eligible.find(n=>n>cursor)??eligible[0]
    const path=join(await queueDirectory(cfg),cursor)
    const unlock=await mutex(path+'.lock')
    try{
      const pending=queueItem.safeParse(await loadJson(path))
      if(!pending.success||pending.data.runId!==cursor.slice(0,-5)||pending.data.agent!==policy.agentId||pending.data.project!==policy.project){
        waiting.set(cursor,Date.now()+Math.max(900000,interval))
        throw rejected('请核对原集成记录和本机交付授权')
      }
      const row=pending.data
      if(row.next&&row.next>Date.now()){waiting.set(cursor,row.next);return}
      let changed=hash('unconfirmed'),finished=false,watchUntil:number|undefined,canReadPrior=false
      const observe=(view:Authority)=>{
        if(row.manifest&&row.manifest!==view.manifest)throw rejected('接续候选清单已变更')
        row.manifest=view.manifest
        row.state=view.state
        canReadPrior=view.intents.some(i=>policy.steps.some(step=>step.action===i.action))
        const deployment=view.facts.findLast(event=>event.kind==='deployment'&&event.environment===view.environment)
        if(view.state==='waiting'&&deployment?.kind==='deployment'&&policy.steps.some(step=>step.action==='deployment')&&
          view.intents.some(intent=>intent.action==='deployment'&&(!deployment.operationId||intent.operationId===deployment.operationId)))
          watchUntil=Date.parse(deployment.expiresAt)
        changed=pollDigest(view)
      }
      try{
        // Configuration changes cannot silently extend an earlier enrollment.
        // Keep the old run traceable, but require re-enrollment before writes.
        const poll={readOnly:lookupsOnly||!!row.readOnly||row.config!==local.fingerprint||!cfg.profile.steps.includes('integrate'),config:local.fingerprint,observe}
        const result=await deliver(session,local.file,policyPath,row.runId,'pr','execute',signal,poll,local.platform).catch(error=>{
          // Reuse the read-only poll order. A repeated deployment inspection
          // failure may be a CI rerun, not just a stale PR approval.
          if(!canReadPrior||!isHosted(policy)||!(error instanceof ApiError)||
             !(error.code==='PREFLIGHT'||'readPrior' in error))throw error
          return deliver(session,local.file,policyPath,row.runId,'pr','read',signal,{...poll,readOnly:true},local.platform)
        })
        if('complete' in result&&result.complete){await unlink(path);waiting.delete(cursor);finished=true}
        return result
      }finally{
        if(!finished){
          row.unchanged=row.changed===changed?Math.min((row.unchanged??0)+1,8):0
          row.changed=changed
          const backoff=Math.min(900000,interval*2**row.unchanged)
          const beforeExpiry=watchUntil&&watchUntil>Date.now()?Math.floor((watchUntil-Date.now())/2):Infinity
          row.next=Date.now()+Math.max(interval,Math.min(beforeExpiry,backoff))
          waiting.set(cursor,row.next)
          await saveJson(path,row)
        }
      }
    }finally{await unlock()}
  }
}
