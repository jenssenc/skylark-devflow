import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {lstat,realpath} from 'node:fs/promises'
import {z} from 'zod'
import {actions as allActions,executionProfile,operationId,pickupProfile} from '../../server/automation/contract.ts'
import type {Session} from '../session.ts'
import {ApiError,checkedReceipt,supportsPreviewRestore,unknownOutcome,type Json} from '../api.ts'
import {checkProfile,protocolConflict} from '../runner.ts'
import {absent,bindWorkspace,checkJobParent,checkPrivateDir,loadJson,missing,privateDir,unsafe} from './files.ts'
import {checkMaintenance,localConfiguration,readConfig,type OrderConfig,type OrderLocal} from './settings.ts'
import {availability} from './capacity.ts'
import {checkMeterScope,meterStatus} from './meter.ts'

const status=z.object({version:z.literal(1),project:z.uuid(),agent:z.uuid(),worker:executionProfile.shape.worker,
  workspace:z.string().regex(/^job-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/),run:z.uuid().optional(),
  workId:z.string().optional(),round:z.int().positive().optional(),
  step:executionProfile.shape.steps.element.optional(),revision:z.int().positive().optional(),
  phase:z.enum(['claim','reserved','starting','running','stopped']),pid:z.int().min(2).optional(),
  state:z.enum(['运行中','已完成','已交回','已失败','已接管','等待中','已暂停','已撤销','状态未知']).optional(),
  pool:z.string().optional(),shared:z.boolean().optional(),claimId:operationId,
  pending:z.object({id:operationId,method:z.string().regex(/^[a-z_]{1,64}$/)}).optional(),
  reported:z.object({id:operationId}).optional(),
  qaDelivery:z.string().regex(/^[0-9a-f]{64}$/).optional(),
  unsent:z.object({id:operationId,verification:z.literal(true).optional()}).optional(),
  ready:z.object({id:operationId}).optional(),metered:z.boolean().optional(),settledAt:z.iso.datetime({offset:true}).optional(),
  stoppedAt:z.iso.datetime().optional(),updated:z.iso.datetime().optional()})
export async function inspectJob(settings:OrderConfig,project?:string,platform?:string,agent?:string){
  const base=await realpath(settings.root),dir=join(base,'.awf',settings.profile.worker)
  if(!await checkPrivateDir(dir).catch(err=>{if(!missing(err))throw err}))return {pending:false}
  const active=join(dir,'active.json'),scope=settings.routine??settings.incident
  const expected=project||scope?.project||settings.upstream?.project
  const missingScope=()=>new ApiError(409,'WORKSPACE_SCOPE','查看共享执行端的待核作业须指定原项目 DEVFLOW_PROJECT 和服务地址 DEVFLOW_URL')
  // Do not derive the caller's project from the very journal it wants to read.
  if(settings.capacity){
    if(!await lstat(active).catch(err=>{if(!missing(err))throw err}))return {pending:false}
    if(!expected||!platform)throw missingScope()
    if(!await bindWorkspace(settings,expected,platform,true))throw unsafe()
  }
  const data=await loadJson(active)
  if(data===undefined)return {pending:false}
  const parsed=status.safeParse(data)
  if(!parsed.success)throw unsafe()
  const row=parsed.data
  if((row.pool||row.shared)&&(!expected||!platform))throw missingScope()
  if(expected&&row.project!==expected||agent&&row.agent!==agent||!settings.capacity&&platform&&!await bindWorkspace(settings,row.project,platform,true)||
    row.worker!==settings.profile.worker||scope&&(scope.agentId!==row.agent||scope.project!==row.project)||
      settings.upstream&&settings.upstream.project!==row.project)throw unsafe()
  const root=join(base,row.workspace)
  await checkPrivateDir(root).catch(err=>{if(!missing(err))throw err})
  const found=async(name:string)=>lstat(join(root,name)).then(s=>s.isFile()||s.isDirectory()).catch(err=>{
    if(!missing(err))throw err
    return false
  })
  const inUse=row.pid&&!absent(-row.pid)
  // Discovery must still reach the original operation when the provider
  // ledger is unreadable. Only journal.recover may reconcile that ledger.
  const meter=row.metered?await meterStatus(dir,row):undefined
  const verifyCost=meter&&!meter.settled&&(meter.needsCheck||row.phase!=='reserved'||row.state!=='运行中')
  const reviewLease=row.state==='状态未知'&&row.step==='verify'&&(row.reported||row.qaDelivery)
  const next=inUse?'wait-for-stop':row.pending?'lookup':reviewLease?'review-lease':verifyCost?'verify-cost':row.ready||row.unsent?.verification?'verify-outcome':row.reported?'verify-report':
    ['reserved','starting'].includes(row.phase)&&!await found('')?'verify-reservation':'hold'
  return {pending:true,runId:row.run,phase:row.phase,workspace:row.workspace,revision:row.revision,state:row.state,step:row.step,next,
    ...(row.reported&&{reportOperationId:row.reported.id}),
    ...(row.unsent?.verification&&{unsentId:row.unsent.id}),
    ...(meter&&{meter:{phase:meter.phase,settled:meter.settled,operationId:meter.operationId}}),
    operationId:row.pending?.id??row.ready?.id??row.claimId,method:row.pending?.method??(row.ready?'unsent':'claim_next'),
    stopScope:'local-group',remote:'unchecked',
    stopped:inUse?'unconfirmed':row.stoppedAt?'confirmed':row.pid?'group-exited':'unknown',
    workspacePreserved:await found('work'),evidence:await found('evidence.json'),updated:row.updated}
}
export async function localStatus(file:string,project?:string,platform?:string){
  const c=await readConfig(file)
  await checkJobParent(c.root)
  return {worker:c.profile.worker,provider:c.incident?'incident-reader':c.routine?'routine-worker':c.provider,job:await inspectJob(c,project,platform)}
}
// When the wire format has changed, only the receipt envelope is known.
// Do not apply its payload, clear active.json or start the meter / adapter.
export async function lookupHeldJob(session:Session,local:OrderLocal,view:Json,conflict:ApiError){
  if(!view.project?.id||!view.agent?.id)throw conflict
  const job=await inspectJob(local.settings,view.project.id,local.platform,view.agent.id)
  if(!('operationId' in job)||job.method==='unsent')throw conflict
  const operationId=job.operationId
  try{
    const receipt=checkedReceipt(await session.call('get_operation_result',{operationId}))
    if(receipt.result==null)throw unknownOutcome(operationId)
    return {held:true,resumed:false,operationId,receipt:true,revision:receipt.revision,code:conflict.code,reason:conflict.message}
  }catch(error){
    if(error instanceof ApiError&&[401,403].includes(error.status))
      throw new ApiError(error.status,error.code,error.message,operationId)
    throw unknownOutcome(operationId)
  }
}
// This path never connects, probes a client, registers a binding, takes a slot
// or cleans up the ledger. An unbound machine can show only global totals.
export async function localCapacity(file:string,project:string,platform:string){
  const {settings:c}=await localConfiguration(file)
  if(!c.capacity)return {configured:false,detail:'本机未配置共享执行槽'}
  const registered=c.incident?.project??c.routine?.project??c.upstream?.project
  const bound=!!project&&!!platform&&(!registered||project===registered)&&await bindWorkspace(c,project,platform,true)
  const current=await availability(c.capacity,c.profile.worker,bound?project:undefined,platform)
  return {configured:true,bound,...current}
}
export const noPickupSteps='本机启用的动作与当前可用步骤没有交集，请核对 DEVFLOW_ACTIONS 和执行端配置'
export function pickupActions(profile:OrderConfig['profile']|undefined,requested:readonly string[]){
  return requested.filter(action=>!profile||pickupProfile(profile,[action]))
}
// Publish only restrictions belonging to a surviving step. Keep the original
// machine profile intact for the next grant change or preflight refresh.
export function pickupScope(full:OrderConfig['profile']|undefined,requested:readonly string[],restore=!!full?.previewRestore){
  const actions=pickupActions(full,requested)
  const profile=full&&pickupProfile(full,actions)
  if(profile){
    if(!profile.steps.includes('assist'))delete profile.assistAction
    if(!profile.steps.includes('integrate')&&!profile.steps.includes('review'))delete profile.hosted
    if(!profile.steps.includes('develop'))delete profile.waitDraft
    // Only the negotiated copy is published. Never persist a capability from
    // this platform into a machine profile reused for another session.
    if(restore&&profile.steps.includes('integrate'))profile.previewRestore=true
    else delete profile.previewRestore
  }
  return {actions,profile}
}
// Pin pagination and the idle diagnostic to the same prospective claim.
// No resources are declared before pickup. Local pool exclusions and names
// on a previous ticket are not resource requests for a new assignment.
export type InspectionTarget={workspace:string,instance?:string,validate:()=>void}
export async function inspectionPage(session:Session,profile:OrderConfig['profile'],actions:string[],target:InspectionTarget,cursor?:number|null){
  const {workspace,instance,validate}=target
  validate()
  const page=await session.call('list_tasks',{inspection:{actions,workspace,profile,...(instance&&{instance}),...(cursor&&{cursor})}})
  // This result concerns the bound instance, even on an empty page. A
  // replacement takes precedence over a simultaneous local TTL expiry.
  if(instance&&(page?.code==='RUNNER_REPLACED'||page?.code==='RUNNER_NOT_READY')){
    const reason=typeof page.reason==='string'&&page.reason.trim()?page.reason:
      page.code==='RUNNER_REPLACED'?'执行端已停止或更换，请核对原作业':'请重新核对当前实例的就绪状态'
    throw new ApiError(409,page.code,reason)
  }
  validate()
  if(!Array.isArray(page?.items)||page.nextCursor!=null&&(!Number.isSafeInteger(page.nextCursor)||page.nextCursor<=(cursor??0)||page.items.length===0))
    throw new ApiError(409,'INSPECTION_INVALID','执行队列分页无效，稍后重新核对')
  return page
}
// An authorized later page can contain the only match. Polling and the
// operator's readiness check must make the same admission decision.
export async function inspectQueue(session:Session,local:OrderConfig['profile'],requested:string[],signal?:AbortSignal,
    target:InspectionTarget={workspace:'job-'+randomUUID(),validate:()=>signal?.throwIfAborted()}){
  const {actions,profile}=pickupScope(local,requested)
  if(!profile)return {available:false,page:null}
  let cursor=0,first:Json|undefined
  for(;;){
    const page=await inspectionPage(session,profile,actions,target,cursor)
    first??=page
    const firstMatch=page.items.find((row:Json)=>row.claimable===true)
    if(firstMatch){
      // awf/1 inspection lists only incident or routine maintenance. The
      // dedicated incident profile cannot claim a routine. A blocked item
      // or an urgent item later in the queue must never boost the first.
      const incident=profile.steps.length===1&&profile.steps[0]==='maintain'&&!profile.routine&&
        ['incident-reader','incident-codex','incident-claude'].includes(profile.client??'')&&
        firstMatch.kind==='maintenance'&&firstMatch.action==='maintain'&&firstMatch.step==='maintain'
      return {available:true,page,urgent:firstMatch.urgent===undefined?incident:firstMatch.urgent===true}
    }
    if(page.nextCursor==null)return {available:false,page:first}
    cursor=page.nextCursor
  }
}
export async function check(local:OrderLocal,session?:Session,actions:readonly string[]=allActions){
  const {profile:full,provider}=local.settings
  const view=session?await session.call('get_project_context',{includeRuns:false,includeBaseSkills:false}):undefined
  if(view&&local.project&&view.project.id!==local.project)throw unsafe()
  const job=await inspectJob(local.settings,view?.project.id??local.project,local.platform,view?.agent.id)
  const granted=actions.filter(a=>!view||view.agent.capabilities.includes(a))
  const {actions:allowed,profile}=pickupScope(full,granted,supportsPreviewRestore(view?.policy))
  const result={profile:profile??null,provider:local.settings.incident?'incident-reader':local.settings.routine?'routine-worker':provider,version:local.version,controlled:local.controlled,
    expiresAt:new Date(local.validUntil).toISOString(),job,documents:local.documents,...(local.unavailable?.length&&{unavailable:local.unavailable})}
  const ledger=local.settings.capacity
  if(!session||!view){
    const capacity=ledger?await availability(ledger,full.worker):undefined
    const reason=job.pending?'本机仍有待核作业':!profile?noPickupSteps:!(Date.now()<local.validUntil)?'体检已过期，请重新核对':''
    return {...result,platform:'unchecked',...(reason&&{ready:false,reason}),...(capacity&&{capacity})}
  }
  const {agent,policy,project}=view
  checkMaintenance(local.settings,project.id,agent.id)
  if(local.meter)checkMeterScope(local.meter,project.id,agent.id)
  const mode=policy.mode,paused=policy.paused
  const scope={...result,project:project.id,agent:agent.id,capabilities:allowed,mode,paused}
  let inspected
  try{
    const conflict=protocolConflict(policy,session)
    if(conflict)throw conflict
    // An idle machine has no active.json. It can still be pinned to a
    // different project or service and would fail before claim_next.
    if(!job.pending)await bindWorkspace(local.settings,project.id,local.platform,true)
    if(profile&&!job.pending&&!paused&&mode==='auto'){
      await checkProfile(session,view,profile)
      inspected=await inspectQueue(session,profile,allowed)
    }
  }catch(error){
    if(!(error instanceof ApiError)||!['WORKFLOW_PROTOCOL','WORKSPACE_SCOPE'].includes(error.code))throw error
    return {...scope,inspection:null,ready:false,code:error.code,reason:error.message}
  }
  const inspection=inspected?.page??null
  const capacity=ledger?await availability(ledger,full.worker,project.id,local.platform,inspected?.urgent):undefined
  const reason=paused?'项目已暂停':mode!=='auto'?'未开放自动领取':job.pending?'本机仍有待核作业':
    !granted.length?'当前委托没有匹配的动作':!profile?noPickupSteps:!(Date.now()<local.validUntil)?'体检已过期，请重新核对':
    inspection?.instanceRequired===true?'请由已登记的常驻实例领取，单次检查不占用该实例':
    !inspected?.available?'当前没有可领取的匹配项':capacity&&!capacity.available?capacity.detail:''
  return {...scope,inspection,capacity,ready:!reason,reason}
}

// A separate, explicitly configured local command can check browser availability,
// toolchains and workspace permissions without launching a model or claiming work.
export async function probe(local:OrderLocal,signal:AbortSignal,actions:readonly string[]=allActions){
  const {root,probe}=local.settings
  if(!probe)throw new ApiError(400,'LOCAL_CONFIG','请单独指定本机隔离试运行命令 probe')
  const project=local.project??local.settings.upstream?.project
  if(local.settings.capacity&&!project)throw new ApiError(409,'WORKSPACE_SCOPE','共享执行机试运行须指定 DEVFLOW_PROJECT')
  // Unlike --check, --probe actually creates a persistent directory. In a
  // shared pool it must win admission before creating any project files.
  signal.throwIfAborted()
  if(project)await bindWorkspace(local.settings,project,local.platform,!local.settings.capacity)
  signal.throwIfAborted()
  const cwd=await privateDir(join(root,'probe-'+randomUUID()))
  const stop=AbortSignal.any([signal,AbortSignal.timeout(30000)])
  stop.throwIfAborted()
  const child=spawn(probe[0],probe.slice(1),{cwd,detached:true,stdio:'ignore',shell:false,
    env:{PATH:process.env.PATH,LANG:'C.UTF-8',HOME:cwd,TMPDIR:cwd,AWF_STEP:'probe',PORT:'0',CI:'1'}})
  function kill(){if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{/* Confirm below. */}}
  stop.addEventListener('abort',kill,{once:true})
  try{
    const [code]=await once(child,'close')
    if(stop.aborted||code!==0)throw new ApiError(409,'PROBE_FAILED','隔离试运行未通过，已保留现场')
  }finally{
    stop.removeEventListener('abort',kill)
    kill()
    if(child.pid&&!absent(-child.pid))throw new ApiError(409,'RECOVERY_REQUIRED','试运行进程组状态未确认')
  }
  return {...await check(local,undefined,actions),probe:'passed'}
}
