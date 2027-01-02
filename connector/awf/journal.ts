import {randomUUID} from 'node:crypto'
import {lstat,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'
import {commands,operationId,runRef,WORKFLOW_PROTOCOL,type DispatchTarget} from '../../server/automation/contract.ts'
import {ApiError,checkedReceipt,definitiveRejection,unknownOutcome,type Json} from '../api.ts'
import type {Session} from '../session.ts'
import type {OrderLocal} from './settings.ts'
import {absent,bindWorkspace,checkoutIdentity,digest,loadJson,missing,mutex,privateDir,saveJson,unsafe} from './files.ts'
import {matchesSettlement,pendingCost,readMeter,recoverCost,settlement} from './meter.ts'
import {localEvidence,verifyRejection,verifyResult,type LocalRecord} from './handoff.ts'
import {materialInputs,materialReceipt,materialStamp,type MaterialReceipt} from './materials.ts'
import {canonical} from './observations.ts'
import {poolKey,settleReservation} from './capacity.ts'

type Operation={id:string,method:string,hash:string,revision?:number,dispatch?:DispatchTarget,materialHash?:string,verificationHash?:string,blockingReport?:boolean,
  verificationBlock?:string,candidateHash?:string,reworkHash?:string,maintenanceHash?:string,investigationDigest?:string,reasonHash?:string}
// A verification lease can also report a blocking issue. Its receipt is not
// a verdict. The delivery round is distinct from the worker's lease round.
const verification=(method:string)=>method==='submit_verification'||method==='submit_retest'
const verificationHash=(item:Json,pass:boolean)=>digest(JSON.stringify([item.id,item.round,item.build,pass,!!item.defect]))
const qaDelivery=(run:Json,item:Json)=>digest(JSON.stringify([run.orderId,run.id,run.round,item.id,item.revision,item.round,item.build]))
const candidateHash=(item:Json,pass:boolean)=>digest(JSON.stringify([item.id,item.build,pass]))
const reworkHash=(category:string,task:string,manifest:string)=>digest(JSON.stringify([category,task,manifest]))
// A completed routine includes server attribution. Compare just the original
// proof, independently of the JSON key order in the stored receipt.
const maintenanceHash=(text:string,proof?:Json)=>digest(canonical([text,proof?.ruleId,proof?.occurrence,
  proof?.check,proof?.checkEvidence,proof?.repair,proof?.regression]))
type RecordState={
  version:1,project:string,agent:string,config:string,worker:string,workspace:string,claimId:string,created:string,
  run?:string,workId?:string,round?:number,contentId?:string,revision?:number,state?:string,step?:string,base?:string,
  pending?:Operation,last?:Operation,rejectedIncident?:Operation,phase:'claim'|'reserved'|'starting'|'running'|'stopped',
  unsent?:{id:string,hash:string,verification?:true},
  reconciled?:Operation,suggestion?:Operation,materials?:Operation,
  qaDelivery?:string,reported?:{id:string,issue:string,revision:number},
  routine?:{ruleId:string,occurrence:number},
  ready?:{id:string,hash:string,terminal?:Json,submitted?:true},metered?:boolean,settledAt?:string,
  evidenceHash?:string,checkout?:string,template?:LocalRecord['template'],pool?:string,shared?:boolean,browser?:boolean,
  pid?:number,stoppedAt?:string,updated?:string,client?:string,finished?:string,
}
const stopped=new Set(['已完成','已交回','等待中','已失败','已接管'])
const uncertain=(op?:string)=>new ApiError(409,'RECOVERY_REQUIRED','原作业尚未核清，请核对本机进程、保留的工作区和原操作回执',op)
// The locked pickup checks the offered revision before applying the claim.
// It can advance the revision, create a direct task, or materialize a rule.
// Check the resulting identity both on the wire and on original-key lookup.
export function checkDispatchClaim(target:DispatchTarget,ticket:Json,agent:string,workspace:string,claimId:string){
  const {run,item}=ticket
  if(!run?.id||!ticket.lease||run.agentId!==agent||run.workspace!==workspace||run.action!==target.action||
    item?.id!==run.workId||item?.revision!==run.workRevision||!Number.isSafeInteger(run.workRevision))throw uncertain(claimId)
  if(run.kind===target.kind&&run.workId===target.id&&run.workRevision>=target.revision)return
  if(target.kind==='requirement'&&target.action==='develop'&&run.kind==='task'&&item.req===target.id&&
    ticket.context?.requirement?.id===target.id&&ticket.context.requirement.revision>=target.revision)return
  if(target.kind==='maintenance'&&run.kind==='maintenance'&&target.action==='maintain'&&item.ruleId===target.id&&
    Number.isSafeInteger(item.occurrence)&&item.occurrence>0)return
  throw uncertain(claimId)
}
function maintenanceIntent(method:string,input:Json,id:string){
  if(method==='complete_maintenance'){
    const parsed=commands['maintenance.complete'].safeParse(input.payload)
    if(!parsed.success)throw uncertain(id)
    return {maintenanceHash:maintenanceHash(parsed.data.evidence,parsed.data.routine)}
  }
  if(method==='investigate_maintenance'){
    // Match the server's trimmed tuple without persisting the investigation.
    const parsed=commands['maintenance.investigate'].safeParse(input.payload)
    if(!parsed.success)throw uncertain(id)
    const {evidence,next,repairBasis}=parsed.data
    return {reasonHash:digest(next),investigationDigest:digest(JSON.stringify([evidence,next,repairBasis??null]))}
  }
  if(method==='release_execution'&&typeof input.reason==='string')return {reasonHash:digest(input.reason.trim())}
  return {}
}
function verifyMaintenanceReceipt(row:RecordState,op:Operation,run:Json,item?:Json){
  const incident=row.template?.kind==='incident'
  if(run.kind!=='maintenance'||run.action!=='maintain'||run.step!=='maintain'||
     (incident?run.incidentId!==row.workId:!run.routineId||row.routine&&run.routineId!==row.routine.ruleId))throw uncertain(op.id)
  if(op.reasonHash&&run.reason!==undefined&&(typeof run.reason!=='string'||digest(run.reason)!==op.reasonHash))throw uncertain(op.id)
  if(op.method==='release_execution'&&run.state!=='已交回')throw uncertain(op.id)
  const done=op.method==='complete_maintenance'
  if(!done&&op.method!=='investigate_maintenance')return
  if(run.command!==(done?'maintenance.complete':'maintenance.investigate')||run.outcome!==undefined&&run.outcome!==run.command||
     run.state!==(done?'已完成':'等待中')||run.resultId!==row.workId||!item||item.id!==row.workId||
     !Number.isSafeInteger(item.revision)||item.revision<1||item.revision!==run.workRevision||
     item.state!==(done?'已完成':incident?'等待恢复':'待核对'))throw uncertain(op.id)
  // Older investigations returned only id, revision and state. An old
  // journal also lacks the digest. Never learn one from a receipt.
  const {investigationDigest:stamp,ruleId,occurrence,routineResult:proof}=item
  if(stamp!==undefined&&(done||typeof stamp!=='string'||!/^[a-f0-9]{64}$/.test(stamp)||
     op.investigationDigest!==undefined&&op.investigationDigest!==stamp))throw uncertain(op.id)
  const hasPeriod=ruleId!==undefined||occurrence!==undefined
  if(incident&&hasPeriod)throw uncertain(op.id)
  if(!incident&&(done||stamp!==undefined||hasPeriod)&&(ruleId!==run.routineId||
     !Number.isSafeInteger(occurrence)||occurrence<1||row.routine&&row.routine.occurrence!==occurrence))throw uncertain(op.id)
  if(done&&!incident){
    if(proof?.ruleId!==run.routineId||proof.occurrence!==occurrence||proof.runId!==run.id||proof.byId!==row.agent)throw uncertain(op.id)
  }else if(proof!==undefined)throw uncertain(op.id)
  if(done&&op.maintenanceHash&&op.maintenanceHash!==maintenanceHash(item.evidence,proof))throw uncertain(op.id)
}
// For an active journal, a visible group takes precedence over an older
// stop timestamp, just as in --status, --handoff and shared-slot release.
function confirmGroupExit(record:RecordState){
  if(record.pid!==undefined&&(!Number.isSafeInteger(record.pid)||record.pid<2||!absent(-record.pid)))
    throw uncertain(record.pending?.id??record.ready?.id??record.claimId)
}
const exists=async(path:string)=>{try{await lstat(path);return true}catch(err){if(missing(err))return false;throw err}}
// Only a read of the original claim can produce this restricted receipt.
// It grants no material, previous answer or executable context.
const restrictedAssistance=z.strictObject({restricted:z.literal('ASSISTANCE_RESTRICTED'),lease:runRef.lease,
  context:z.strictObject({stale:z.literal(true)}),item:z.strictObject({id:z.string().min(1),revision:z.int().positive()}),
  run:z.strictObject({id:z.uuid(),agentId:z.uuid(),workspace:z.string(),worker:z.string().min(1),workId:z.string().min(1),
    workRevision:z.int().positive(),round:z.int().positive(),kind:z.literal('task'),action:z.literal('develop'),step:z.literal('assist'),
    state:z.literal('运行中'),revision:z.int().positive(),metered:z.boolean().optional(),orderId:z.string().min(1)})})
const restrictedVerification=restrictedAssistance.extend({restricted:z.literal('VERIFICATION_BLOCKED'),
  item:commands['task.verify'].pick({id:true,revision:true,build:true,round:true}),
  run:restrictedAssistance.shape.run.extend({action:z.literal('verify'),step:z.literal('verify')})})
const restrictedClaim=z.discriminatedUnion('restricted',[restrictedAssistance,restrictedVerification])
const qaReleaseReason='验证端已停止，本轮阻塞缺陷已登记，尚未提交验证结论'
// Include the blocker in both write intents. Reconstruct the exact same
// envelope from local facts on receipt lookup, without persisting a lease.
const qaClosure=(id:string,revision:number,verificationBlock:string,final?:ReturnType<typeof settlement>)=>({
  id,revision,verificationBlock,...(final?{progress:'验证已停止，已核实本轮最终费用',...final}:{reason:qaReleaseReason})})
const qaRejection=(id:string,revision:number,verificationBlock:string,payload:Json)=>({id,revision,verificationBlock,payload})
export const assistanceRefusal=(run:Json)=>({id:run.workId,revision:run.workRevision,declined:true,reason:'关联任务授权已变化，无法交回'})

// A recovery-only start with no journal has no claim to a workspace. An
// existing journal still goes through all scope checks under the worker lock.
export const hasJournal=({settings:{root,profile}}:OrderLocal)=>exists(join(root,'.awf',profile.worker,'active.json'))

// Scope the private journal to the approved repository, server project and physical
// worker. Never persist the platform token or lease. A sealed QA verdict
// stays private and lookup-only while its original submission is pending.
export async function openJournal(local:OrderLocal,project:string,agent:string){
  const {root,store,profile}=local.settings
  if(!project||!agent||local.project&&project!==local.project)throw unsafe()
  await bindWorkspace(local.settings,project,local.platform)
  const dir=await privateDir(join(await privateDir(join(root,'.awf')),profile.worker))
  const worker=profile.worker,path=join(dir,'active.json')
  const pendingOutput=(workspace:string)=>join(dir,workspace+'.outcome')
  const close=await mutex(join(dir,'lock'))
  let row:RecordState|undefined
  let incidentRefusal:ApiError|undefined
  // Hold only the current item fields used to verify a sealed result. A
  // restarted worker must obtain them again under the current grant.
  let sourceItem:Pick<Json,'code'|'build'|'round'>&{description?:string}|undefined
  function rememberItem({code,build,round,title,desc}:Json){
    sourceItem={code,build,round,...(local.settings.incident&&{description:digest(JSON.stringify([title,desc]))})}
  }
  let recovery:{id:string,round:number,resumed:false,settled?:true,held?:true,declined?:true,state?:string,workId?:string,
    operationId?:string,receipt?:true,reconciled?:true,workspace?:string,unsentId?:string,
    next?:'review-lease'|'verify-outcome',reportOperationId?:string,settlementPending?:boolean,
    outcome?:'驳回',verification?:{round:number,pass:boolean}}|undefined
  try{
    row=await loadJson<RecordState>(path)
    if(row&&(row.version!==1||row.project!==project||row.agent!==agent||row.worker!==worker||
      !/^job-[a-f0-9-]{36}$/.test(row.workspace)||!row.claimId))throw unsafe()
  }catch(error){await close();throw error}
  // A lease restored from disk cannot attest that this process saw the
  // original pickup, even if no adapter PID or receipt was recorded.
  const freshClaim=!row
  async function persist(){
    if(!row)throw unsafe()
    row.updated=new Date().toISOString()
    await saveJson(path,row)
  }
  function begin(workspace:string,claimId:string){
    if(row)throw uncertain(row.pending?.id)
    row={version:1,project,agent,config:local.fingerprint,worker,workspace,claimId,created:new Date().toISOString(),
      phase:'claim',client:local.version,base:profile.base,browser:profile.browser,...(local.settings.capacity&&{shared:true})}
  }
  async function sealed(record:RecordState){
    const ready=record.ready
    if(!ready)throw uncertain(record.claimId)
    // An invalid inline result must never fall back to an older side file.
    const terminal=Object.hasOwn(ready,'terminal')?ready.terminal:await loadJson<Json>(pendingOutput(record.workspace))
    if(!terminal||digest(JSON.stringify(terminal))!==ready.hash)throw uncertain(ready.id)
    return terminal
  }
  // A verifier can lose its lease after the adapter exited but before its
  // result was accepted. Keep a non-executable local copy, never a new write.
  async function retainVerdict(record:RecordState,terminal:Json,ref:{id:string,hash:string}){
    if(record.step!=='verify'||!record.run||record.phase!=='stopped'||!record.stoppedAt||
       terminal.type!=='command'||terminal.command!=='task.verify'||terminal.payload?.id!==record.workId||
       !commands['task.verify'].safeParse(terminal.payload).success)throw uncertain(ref.id)
    const file=join(dir,record.workspace+'.unsent-qa.json')
    if(!await saveJson(file,terminal,true)){
      const prior=await loadJson<Json>(file)
      if(!prior||digest(JSON.stringify(prior))!==ref.hash)throw uncertain(ref.id)
    }
    return {id:ref.id,hash:ref.hash,verification:true as const}
  }
  async function retainSubmission(record:RecordState,operation:Operation){
    if(operation.method!=='submit_verification'||!record.ready)return
    if(record.ready.id!==operation.id)throw uncertain(operation.id)
    record.unsent=await retainVerdict(record,await sealed(record),record.ready)
    delete record.ready
  }
  // Only this exact, sealed result may be sent. Never synthesize a negative
  // verdict from the bug, a failed check or a stored copy for human review.
  async function rejection(record:RecordState,run:Json,receipt=false){
    const ready=record.ready,report=record.reported
    if(!ready||!report||!record.qaDelivery||record.reconciled||record.unsent||record.phase!=='stopped'||!record.stoppedAt||
      !operationId.safeParse(ready.id).success||[report.id,record.claimId,record.last?.id].includes(ready.id)||
      (receipt?ready.submitted!==true:ready.submitted!==undefined||record.pending))throw uncertain(ready?.id??record.claimId)
    const terminal=await sealed(record),p=terminal.payload
    if(terminal.type!=='command'||terminal.command!=='task.verify'||!commands['task.verify'].safeParse(p).success||
      p.pass!==false||p.defect!==undefined||!p.criteria?.length||p.id!==record.workId||
      qaDelivery(run,p)!==record.qaDelivery)throw uncertain(ready.id)
    return terminal
  }
  async function finish(){
    if(!row||row.pending)throw uncertain(row?.pending?.id)
    if(row.run&&row.metered&&!row.settledAt)throw pendingCost(row.run)
    confirmGroupExit(row)
    let unsent:RecordState['unsent']=row.ready?{id:row.ready.id,hash:row.ready.hash}:row.unsent
    if(row.run&&row.step==='verify'&&row.ready){
      const terminal=await sealed(row)
      if(terminal.type==='command'&&terminal.command==='task.verify')unsent=await retainVerdict(row,terminal,row.ready)
    }
    if(recovery&&unsent?.verification)Object.assign(recovery,{workspace:row.workspace,unsentId:unsent.id})
    if(row.pool&&row.run){
      const conf=local.settings.capacity
      if(!conf||poolKey(conf)!==row.pool)throw uncertain(row.claimId)
      await settleReservation(conf,project,worker,row.run,local.platform)
    }
    if(row.run)await saveJson(join(dir,row.workspace+'.json'),{...row,ready:undefined,unsent,finished:new Date().toISOString()})
    if(local.delivery&&row.step==='integrate'&&row.state==='已完成'&&row.last?.method==='submit_candidate'&&
       row.run&&await exists(join(store,'candidate-'+row.run+'.json'))){
      const queue=await privateDir(join(dir,'deliveries'))
      await saveJson(join(queue,row.run+'.json'),{project,agent,runId:row.run,config:row.config,created:row.created},true)
    }
    await unlink(path)
    await unlink(pendingOutput(row.workspace)).catch(err=>{if(!missing(err))throw err})
    row=undefined
  }
  async function receipt(result:Json|null,lookup=false){
    if(!row?.pending)throw unsafe()
    const operation=row.pending
    if(operation.method==='settle_execution_cost'){
      if(!row.run||!row.metered)throw unsafe()
      const meter=await readMeter(dir,row.run,row)
      if(!meter)throw pendingCost(row.run)
      const final=settlement(meter)
      if(result?.id!==row.run||result?.round!==row.round||result?.settled!==true||
          result.cost!==final.cost||result.costUnit!==final.costUnit)throw pendingCost(row.run)
      // The short settlement receipt doesn't contain the platform timestamp.
      // Leave it unconfirmed until the original subject can read the run back.
      row.last=operation
      delete row.pending
      await persist()
      return
    }
    if(operation.method==='claim_next'){
      if(result===null){
        // Only the original, unassigned reservation may end with no work.
        if(operation.id!==row.claimId||row.phase!=='claim'||row.run||row.pid||row.ready)throw uncertain(operation.id)
        delete row.pending
        await finish()
        return
      }
      if(!result)throw uncertain(operation.id)
      if(operation.dispatch)checkDispatchClaim(operation.dispatch,result,agent,row.workspace,operation.id)
      const {run,context}=result
      const restricted=lookup&&operation.id===row.claimId&&row.phase==='claim'&&!row.run&&!row.pid&&!row.ready&&
        restrictedAssistance.safeParse(result).success
      if(!run?.id||run.workspace!==row.workspace||run.agentId!==agent||!result.lease||
        result.item?.id!==run.workId||result.item.revision!==run.workRevision||run.worker!==undefined&&run.worker!==worker)
        throw uncertain(operation.id)
      if(!restricted&&(result.restricted!==undefined||!context?.contentId||context.stale||
        context.project?.id!==row.project||context.scope?.actorId!==row.agent||context.scope?.workspace!==row.workspace||
        context.scope?.round!==run.round||context.run?.id!==run.id||context.run.workId!==run.workId||
        context.run.workRevision!==run.workRevision||context.run.revision!==run.revision||context.workflow?.step!==run.step))throw uncertain(operation.id)
      rememberItem(result.item)
      // Only the original, unrestricted pickup can pin a QA delivery. Never
      // learn its build from the later, restricted handback response.
      if(run.orderId&&run.kind==='task'&&run.step==='verify'&&run.action==='verify'){
        const {id,revision,build,round}=result.item
        if(!restrictedVerification.shape.item.safeParse({id,revision,build,round}).success)throw uncertain(operation.id)
        row.qaDelivery=qaDelivery(run,result.item)
      }
      if(run.step==='maintain'&&run.template?.kind==='maintenance'){
        const {ruleId,occurrence}=result.item
        if(!ruleId||ruleId!==run.routineId||!Number.isSafeInteger(occurrence)||occurrence<1||
           context.workflow?.routine?.ruleId!==ruleId||context.workflow.routine.occurrence!==occurrence)throw uncertain(operation.id)
        row.routine={ruleId,occurrence}
      }
      Object.assign(row,{run:run.id,workId:run.workId,round:run.round,contentId:context.contentId,phase:'reserved',step:run.step,template:run.template,
        ...(run.metered===true&&{metered:true})})
    }
    const run=result?.run??result
    if(!run||run.id!==row.run||run.workId!==row.workId||run.workspace!==row.workspace||run.round!==row.round||
      run.agentId!==agent||!Number.isSafeInteger(run.revision)||operation.revision!=null&&run.revision<=operation.revision)throw uncertain(operation.id)
    if(operation.method==='resolve_assistance'&&row.step==='assist'&&
      (run.state!=='已完成'||run.command!=='task.resume'||run.resultId!==row.workId))throw uncertain(operation.id)
    if(row.step==='maintain'&&(row.template?.kind==='incident'||row.template?.kind==='maintenance'))
      verifyMaintenanceReceipt(row,operation,run,result?.result)
    if(operation.method==='report_bug'&&row.step==='verify'){
      const issue=result?.result
      if(run.action!=='verify'||run.command!=='bug.create'||run.state!=='运行中'||!issue?.id||
        run.resultId!==issue.id||run.kind==='task'&&issue.task!==row.workId)throw uncertain(operation.id)
      // Progress, renewals and the final meter reading will overwrite last.
      // Keep the report key separately, without the description or lease.
      if(operation.blockingReport){
        if(!row.qaDelivery||run.kind!=='task'||run.step!=='verify'||!run.orderId||issue.req!==run.orderId)
          throw uncertain(operation.id)
        row.reported={id:operation.id,issue:issue.id,revision:run.revision}
      }
    }
    const qaRelease=operation.method==='release_execution'&&operation.id==='qa-release:'+row.run
    if(qaRelease||operation.verificationBlock!==undefined){
      if(!row.reported||operation.verificationBlock!==row.reported.issue||operation.revision!==row.revision||
         !operation.revision||run.action!=='verify'||run.kind!=='task'||run.step!=='verify')throw uncertain(operation.id)
      if(operation.method==='submit_verification'){
        const original=await rejection(row,run,true)
        if(run.outcome!=='驳回'||row.ready?.id!==operation.id||!operation.verificationHash||
          operation.hash!==digest(JSON.stringify(qaRejection(run.id,operation.revision,row.reported.issue,original.payload))))
          throw uncertain(operation.id)
      }else if(run.command!=='bug.create'||run.resultId!==row.reported.issue)throw uncertain(operation.id)
      else if(qaRelease){
        if(run.state!=='已交回'||run.reason!==qaReleaseReason||
           operation.hash!==digest(JSON.stringify(qaClosure(run.id,operation.revision,row.reported.issue))))throw uncertain(operation.id)
      }else if(operation.method!=='report_progress'||operation.id!=='cost-final:'+row.run||
          !run.metered||!run.settledAt||!['运行中','已暂停'].includes(run.state))throw uncertain(operation.id)
    }
    if(verification(operation.method)){
      const task=operation.method==='submit_verification',command=task?'task.verify':'bug.retest'
      const item=result?.result,pass=run.outcome===command
      // A rejected verdict may itself exhaust the retry allowance. A pass
      // on some criteria can leave further work on the original delivery.
      const ended=run.state==='已完成'||run.state==='已失败'&&run.outcome==='驳回'
      if(run.action!=='verify'||run.kind!==(task?'task':'bug')||run.command!==command||
        !ended||!pass&&run.outcome!=='驳回'||
        !item||item.id!==row.workId||run.resultId!==item.id||item.revision!==run.workRevision||
        item.defect&&(!task||pass||!item.defect.id||item.defect.task!==item.id)||
        operation.verificationHash!==undefined&&operation.verificationHash!==verificationHash(item,pass))throw uncertain(operation.id)
      if(task&&row.ready){
        if(row.ready.id!==operation.id)throw uncertain(operation.id)
        // The server confirmed this exact verification. Do not archive it
        // as an unsent result or offer it to the next execution round.
        delete row.ready
      }
    }
    // A rejection from the integration lease is a finished run too. It must
    // never be archived as the successful candidate of this same workspace.
    if(operation.method==='submit_candidate'||operation.method==='review_candidate'){
      const integrate=operation.method==='submit_candidate',item=result?.result
      const command=integrate?'workflow.integrate':'workflow.review',pass=run.outcome===command
      if(run.step!==(integrate?'integrate':'review')||run.action!==(integrate?'plan':'verify')||
         run.kind!=='requirement'||run.command!==command||!pass&&(integrate||run.outcome!=='驳回')||
         run.state!=='已完成'&&(pass||run.state!=='已失败')||!item||item.id!==row.workId||run.resultId!==item.id||
         !item.build||item.revision!==run.workRevision||operation.candidateHash!==undefined&&
         operation.candidateHash!==candidateHash(item,pass))throw uncertain(operation.id)
    }
    if(operation.reworkHash!==undefined&&(operation.method!=='report_failure'||run.step!=='integrate'||run.action!=='plan'||
       run.kind!=='requirement'||run.outcome!=='驳回'||!['已完成','已失败'].includes(run.state)||
       operation.reworkHash!==reworkHash(run.category,run.resultId,run.manifest)))throw uncertain(operation.id)
    if(!!row.metered!==(run.metered===true)||row.settledAt&&row.settledAt!==run.settledAt)throw pendingCost(run.id)
    if(row.metered&&run.settledAt){
      const meter=await readMeter(dir,run.id,row)
      if(!meter)throw pendingCost(run.id)
      const final=settlement(meter)
      if(!matchesSettlement(run,final))throw pendingCost(run.id)
      if(operation.method==='report_progress'&&operation.verificationBlock&&operation.revision&&
        operation.hash!==digest(JSON.stringify(qaClosure(run.id,operation.revision,operation.verificationBlock,final))))throw uncertain(operation.id)
      row.settledAt=run.settledAt
    }
    Object.assign(row,{last:operation,revision:run.revision,state:run.state})
    if(operation.method==='suggest_improvement')row.suggestion=operation
    // Renewals and subsequent milestones overwrite last. Keep only the
    // confirmed operation and its original-file digest across restarts.
    if(operation.method==='report_progress'&&operation.materialHash)row.materials=operation
    delete row.pending
    // Until the archive is durable, keep the original pending key on disk.
    // A crash during finish must still recover the actual terminal receipt.
    if(stopped.has(run.state)&&(!row.metered||row.settledAt))await finish()
    else await persist()
  }
  function materialsReported(value?:MaterialReceipt){
    if(!row?.materials)return false
    if(!value||value.contentId!==row.contentId||row.materials.materialHash!==digest(JSON.stringify(value)))
      throw uncertain(row.materials.id)
    return true
  }
  function canReportUnread(run:Json,contentId:string){
    return freshClaim&&!!row&&row.phase==='reserved'&&!row.pid&&!row.materials&&!row.pending&&!row.metered&&
      row.contentId===contentId&&row.run===run.id&&row.revision===run.revision&&row.round===run.round&&
      run.state==='运行中'&&!run.endedAt&&!run.metered&&run.cost==null&&!run.settledAt
  }
  async function write(session:Session,method:string,input:Json,id?:string):Promise<Json>{
    if(!row||row.pending)throw uncertain(row?.pending?.id)
    // A cost confirmation is never the prepared product result. Its own key
    // must survive disconnection without consuming that terminal operation.
    const progress=method==='report_progress',final=progress&&input.costFinal===true
    const settle=method==='settle_execution_cost'
    const separate=progress||settle||method==='renew_execution'||method==='suggest_improvement'
    id??=final?'cost-final:'+row.run:settle?'cost-settle:'+row.run:(!separate&&row.ready?row.ready.id:randomUUID())
    const verdict=method==='submit_verification'&&row.step==='verify'&&row.ready?.id===id
    if(method==='submit_verification'&&row.reported&&!input.verificationBlock)throw uncertain(id)
    if(verdict){
      const terminal=await sealed(row)
      if(row.ready?.submitted!==undefined||terminal.command!=='task.verify'||terminal.payload?.id!==row.workId||
        verificationHash(terminal.payload,terminal.payload.pass)!==verificationHash(input.payload,input.payload.pass)||
        input.verificationBlock!==undefined&&JSON.stringify(terminal.payload)!==JSON.stringify(input.payload))throw uncertain(id)
    }
    const incidentResult=local.settings.incident&&row.ready?.id===id&&row.step==='maintain'&&row.template?.kind==='incident'&&
      (method==='complete_maintenance'||method==='investigate_maintenance')&&
      input.id===row.run&&input.revision===row.revision&&input.payload?.id===row.workId
    const {lease,...body}=input
    if(input.verificationBlock!==undefined&&(!row.reported||input.verificationBlock!==row.reported.issue||
      input.id!==row.run||input.revision!==row.revision||row.phase!=='stopped'||!row.stoppedAt||
      !final&&method!=='release_execution'&&!verdict))throw uncertain(id)
    const originals=progress&&input.materialReceipt
    if(originals&&(row.materials||originals.contentId!==row.contentId||input.id!==row.run||input.revision!==row.revision||
      row.phase!=='reserved'&&!(row.phase==='stopped'&&row.ready)))throw uncertain(row.materials?.id??row.claimId)
    const operation:Operation={method,id,revision:input.revision,hash:digest(JSON.stringify(body)),
      ...(method==='claim_next'&&input.dispatch&&{dispatch:input.dispatch}),
      ...(input.verificationBlock!==undefined&&{verificationBlock:input.verificationBlock}),
      ...(method==='report_bug'&&row.qaDelivery&&input.payload?.block===true&&input.id===row.run&&input.revision===row.revision&&
         (!input.payload.build||input.payload.build===sourceItem?.build)&&{blockingReport:true}),
      ...(verification(method)&&{verificationHash:verificationHash(input.payload,input.payload.pass)}),
      ...((method==='submit_candidate'||method==='review_candidate')&&{candidateHash:candidateHash(input.payload,
        method==='submit_candidate'||input.payload.checks.every((check:Json)=>check.pass===true))}),
      ...(method==='report_failure'&&input.rework&&{reworkHash:reworkHash(input.category,input.rework.task,input.rework.manifest)}),
      ...(row.step==='maintain'&&maintenanceIntent(method,input,id)),
      ...(originals&&{materialHash:digest(JSON.stringify(originals))})}
    row.pending=operation
    // Persist the intent and original verdict together. A crash between
    // this save and the network call must not discard the only copy.
    if(verdict&&row.ready)row.ready.submitted=true
    else if(!separate){
      if(row.ready&&row.ready.id!==id)row.unsent={id:row.ready.id,hash:row.ready.hash}
      delete row.ready
    }
    await persist()
    let result:Json
    try{
      // The generic transport may replay once after a disconnect + 404.
      // A sealed verdict instead stays pending for lookup only.
      result=verdict?checkedReceipt(await session.call(method,{...input,operationId:id})).result:await session.write(method,input,id)
    }catch(err){
      // A gateway timeout can race a successful commit. Retain the exact
      // pending key and never turn it into a second claim or a failure.
      const qaWrite=verdict||operation.blockingReport||operation.verificationBlock!==undefined
      if(err instanceof ApiError&&(err.status===408||err.operationId!==undefined&&err.operationId!==id||
        err.code==='OPERATION_EXISTS'))throw unknownOutcome(id)
      // A replay can find the original operation after the grant changed.
      // Losing access to its receipt must not clear even a pending pickup.
      if(err instanceof ApiError&&['IDEMPOTENCY_CONFLICT','RECEIPT_EXPIRED'].includes(err.code)){
        if(qaWrite)throw unknownOutcome(id)
        throw new ApiError(err.status,err.code,err.message,id)
      }
      if(qaWrite&&(!(err instanceof ApiError)||!definitiveRejection(err)))throw unknownOutcome(id)
      if(err instanceof ApiError&&definitiveRejection(err)){
        // Only a definite refusal of this exact submission may be marked
        // unaccepted. An unknown outcome must keep the original pending ID.
        if(verdict)await retainSubmission(row,operation)
        if(incidentResult&&err.status===409&&err.code==='STALE_CONTEXT'){
          // Keep the rejected attempt for audit. Only this synchronous,
          // definite refusal may trigger a fresh read of the original lease.
          row.rejectedIncident=row.pending
          incidentRefusal=err
        }
        delete row.pending
        if(!row.run)await finish()
        else await persist()
      }
      throw err
    }
    await receipt(result)
    return result
  }
  async function starting(){
    if(!row||row.phase!=='reserved'||row.pending)throw unsafe()
    row.phase='starting'
    if(row.metered&&local.settings.capacity)row.pool=poolKey(local.settings.capacity)
    await persist()
  }
  async function started(pid:number){
    if(!row||row.phase!=='starting'||pid<=1)throw unsafe()
    Object.assign(row,{pid,phase:'running'})
    if(local.settings.capacity)row.pool=poolKey(local.settings.capacity)
    await persist()
  }
  // The client may be interrupted before evidence.json exists. Pin the
  // freshly created checkout outside the job before allowing any edits.
  async function pinCheckout(){
    if(!row||row.phase!=='running'||!row.pid||row.checkout||row.pending||!['develop','fix'].includes(row.step??''))throw unsafe()
    row.checkout=await checkoutIdentity(root,row.workspace)
    await persist()
    return row.checkout
  }
  async function exited(terminal?:Json,reviewOnly=false){
    if(!row)throw uncertain()
    confirmGroupExit(row)
    Object.assign(row,{phase:'stopped',stoppedAt:new Date().toISOString()})
    // A heartbeat, measurement or separate blocking report can still be
    // awaiting lookup. Preserve an actual verdict independently. Recovery
    // resolves the earlier receipt first and never infers a verdict from it.
    const awaitingReport=row.pending?.method==='report_bug'&&row.pending.blockingReport&&row.step==='verify'&&
      terminal?.type==='command'&&terminal.command==='task.verify'
    if(terminal&&(!row.pending||awaitingReport||['renew_execution','report_progress'].includes(row.pending.method))){
      if(row.ready)throw uncertain(row.ready.id)
      const entry=await localEvidence(root,row.workspace).catch(()=>undefined)
      if(entry)row.evidenceHash=entry.hash
      if(terminal.type==='fail'&&entry?.value.id===row.run&&entry?.value.workspace===row.workspace){
        const reason=entry.value.blockReason
        if(reason==='interactive'||reason==='startup')local.blockReason=reason
      }
      const text=JSON.stringify(terminal)
      if(/dfa_[a-z0-9_-]{43}|Bearer +[a-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text))throw unsafe()
      // One fsync + rename seals the stop, result, evidence and operation ID.
      // A restart cannot see a result file without its matching journal entry.
      if(Buffer.byteLength(text)>768*1024||await exists(pendingOutput(row.workspace)))throw unsafe()
      const ref={id:randomUUID(),hash:digest(text)}
      if(reviewOnly)row.unsent=await retainVerdict(row,terminal,ref)
      else row.ready={...ref,terminal:structuredClone(terminal)}
    }
    await persist()
  }
  async function verify(terminal:Json,context:Json,recovered:boolean){
    if(!row||row.pending||!row.ready||!row.stoppedAt||row.phase!=='stopped')throw uncertain(row?.pending?.id??row?.claimId)
    if(!sourceItem)throw uncertain(row.claimId)
    return verifyResult(local,row,terminal,context,recovered,sourceItem)
  }
  // A missing receipt is not a negative acknowledgement. Never guess that an
  // operation failed or restart a client that could have touched its workspace.
  async function recover(session:Session,signal:AbortSignal,recoveryOnly=false,reconcileOnly=false,
    beforeResume?:(view:Json,run:Json,operationId:string)=>Promise<void>){
    if(!row)return
    // The report can be confirmed during this recovery. Keep the same
    // record through finish(), which clears the active journal reference.
    const record=row
    const {workspace,claimId,pid}=record
    if(row.ready?.submitted&&(row.pending?.method!=='submit_verification'||row.ready.id!==row.pending.id))
      throw uncertain(row.ready.id)
    // Distinguish a confirmed terminal write from an empty journal, a
    // billing-only lookup and a human reconciliation of an unknown write.
    const completed=(run:Json,op?:Pick<Operation,'id'|'method'>,reconciled?:Operation,item?:Json)=>{
      if(!run?.id||!stopped.has(run.state))return
      recovery={id:run.id,workId:run.workId,round:run.round,state:run.state,resumed:false,
        ...(run.outcome==='驳回'&&{outcome:run.outcome}),
        ...(run.metered&&run.settledAt&&{settled:true}),
        ...(record.reported&&{reportOperationId:record.reported.id}),
        ...(op&&verification(op.method)&&Number.isSafeInteger(item?.round)&&item!.round>0&&
          {verification:{round:item!.round,pass:run.outcome!=='驳回'}}),
        ...(op?{operationId:op.id,receipt:true}:reconciled?{operationId:reconciled.id,reconciled:true}:{})}
    }
    confirmGroupExit(row)
    const lookup=async(operationId:string,original=false)=>{
      try{return checkedReceipt(await session.call('get_operation_result',{operationId})).result}
      catch(err){
        if(err instanceof ApiError&&([401,403].includes(err.status)||err.code==='LEASE_ENDED'||original&&err.status===404))
          throw new ApiError(err.status,err.code,err.message,operationId)
        throw uncertain(operationId)
      }
    }
    const authorizedRun=async()=>{
      const view=await session.call('get_project_context',{includeRuns:true,includeBaseSkills:false})
      if(view.project?.id!==project||view.agent?.id!==agent)throw unsafe()
      const matches=view.runs?.filter((r:Json)=>r.agentId===agent&&r.workspace===workspace&&(!r.worker||r.worker===worker)&&
        (!row!.run||r.id===row!.run&&r.workId===row!.workId&&r.round===row!.round))
      if(matches?.length!==1)throw uncertain(row?.pending?.id??claimId)
      return {view,live:matches[0] as Json}
    }
    let ticket:Json|undefined
    const originalLease=async(live:Json)=>{
      ticket??=await lookup(claimId)
      const claim=ticket?.run
      // The old context may have been redacted after renewal. Only reuse
      // the lease of this exact job, never its previous context or revision.
      if(!ticket?.lease||claim?.id!==live.id||claim.workspace!==workspace||claim.agentId!==agent||
        claim.workId!==live.workId||claim.round!==live.round||claim.kind!==live.kind||claim.action!==live.action||
        claim.step!==live.step||ticket.restricted!==undefined&&row?.step!=='assist'&&!row?.reported)throw uncertain(claimId)
      return ticket.lease as string
    }
    if(row.pending){
      const op=row.pending
      let prior
      try{prior=await lookup(op.id,true)}catch(err){
        // A lost write remains unknown, even on 404. An authorized human may
        // have checked and retired this exact run in the meantime. Preserve
        // the unresolved reference, never replay it or mark it received.
        if(!(err instanceof ApiError&&(err.status===404||err.code==='LEASE_ENDED'&&op.method==='claim_next')))throw err
        const {live:ended}=await authorizedRun()
        if(!['已接管','已交回'].includes(ended.state)||!ended.checkedAt||!ended.checkedBy||op.method==='settle_execution_cost'||
          op.revision!=null&&!(ended.revision>op.revision))throw uncertain(op.id)
        if(row.run&&!!row.metered!==(ended.metered===true))throw pendingCost(ended.id)
        await retainSubmission(row,op)
        Object.assign(row,{run:ended.id,workId:ended.workId,revision:ended.revision,round:ended.round,state:ended.state,
          reconciled:op,metered:ended.metered})
        delete row.pending
        await persist()
        if(!row.metered){completed(ended,undefined,op);await finish();return}
      }
      if(row.pending){
        if(op.method==='claim_next')ticket=prior
        await receipt(prior,true)
        if(!row){completed(prior?.run??prior,op,undefined,prior?.result);return}
      }
    }
    const current=await authorizedRun()
    let live=current.live
    if(row.state!==live.state){row.state=live.state;await persist()}
    if(!!row.metered!==(live.metered===true))throw pendingCost(live.id)
    if(row.step==='verify'&&live.action==='verify'&&live.kind==='task'&&(row.qaDelivery||row.reported)){
      // An expired lease is still open on the platform. No provider lookup
      // can make it writable. Keep the meter and sealed result until the
      // owner has checked the original job and recorded a terminal state.
      if(row.phase==='running'&&(stopped.has(live.state)||live.state==='状态未知')){
        if(!pid||!Number.isSafeInteger(pid)||pid<2||!absent(-pid))throw uncertain(claimId)
        await exited()
      }
      if(live.state==='状态未知'&&!live.endedAt){
        recovery={id:live.id,workId:live.workId,workspace,round:live.round,state:live.state,resumed:false,held:true,
          next:'review-lease',operationId:claimId,...(row.reported&&{reportOperationId:row.reported.id}),
          ...((row.ready||row.unsent)&&{unsentId:row.ready?.id??row.unsent?.id}),
          ...(row.metered&&(!row.settledAt||row.settledAt!==live.settledAt)&&{settlementPending:true})}
        return
      }
    }
    // Keep receipt lookup independent of new protocol features. Even a
    // reconciliation can settle charges, so check before doing that work.
    if(row.metered||!reconcileOnly&&!stopped.has(live.state))await beforeResume?.(current.view,live,row.ready?.id??claimId)
    // A limited claim closes a stopped job only. It cannot authorize a
    // client launch or supply even one missing field of a QA verdict.
    if((!reconcileOnly||row.metered)&&(row.step==='assist'||row.reported)&&live.state==='运行中')await originalLease(live)
    const parsed=ticket?.restricted!==undefined?restrictedClaim.safeParse(ticket):undefined
    if(parsed&&!parsed.success)throw uncertain(claimId)
    const restricted=parsed?.data
    const qa=restricted?.restricted==='VERIFICATION_BLOCKED'?restricted:undefined
    // A legacy or newly unblocked claim is not permission to retry the
    // blocked review without its transaction guard, including a final fee.
    if(row.reported&&live.state==='运行中'&&(!reconcileOnly||row.metered)&&!qa)
      throw new ApiError(409,'RECOVERY_REQUIRED','未取得原验证的受限交回凭据，请核对原报障、修复复测及执行权，必要时由有权人员交回',claimId)
    if(qa){
      const report=row.reported
      if(!report||!operationId.safeParse(report.id).success||report.id===claimId||row.phase!=='running'&&row.phase!=='stopped'||
         !pid||!Number.isSafeInteger(pid)||pid<2||!absent(-pid)||!current.view.agent.capabilities?.includes('report')||
         !live.metered&&(local.settings.meter||live.cost!=null||live.maxCost!=null||live.settledAt)||
         !row.qaDelivery||row.qaDelivery!==qaDelivery(qa.run,qa.item))throw uncertain(claimId)
      // Re-read the exact bug operation. The latest milestone can be a
      // heartbeat or a settlement and is never proof that this report landed.
      const prior=await lookup(report.id),bug=prior?.result,reported=prior?.run
      if(!bug?.id||bug.id!==report.issue||bug.task!==row.workId||bug.req!==qa.run.orderId||
         reported?.id!==row.run||reported.agentId!==agent||reported.workspace!==workspace||reported.round!==row.round||
         reported.workId!==row.workId||reported.workRevision!==qa.item.revision||reported.orderId!==qa.run.orderId||
         reported.kind!=='task'||reported.action!=='verify'||reported.step!=='verify'||reported.state!=='运行中'||
         reported.command!=='bug.create'||reported.resultId!==bug.id||reported.revision!==report.revision||
         !(report.revision>qa.run.revision&&report.revision<=live.revision)||!!reported.metered!==!!row.metered)
        throw uncertain(report.id)
      if(row.phase==='running')await exited()
    }
    // Before even looking up a charge, require the exact stopped job and the
    // server's limited claim. A restricted receipt never authorizes a launch.
    const closingLease=(run:Json)=>{
      if(!restricted||!beforeResume||!canCloseRestricted(run,restricted.run)||run.worker!==worker||
        restricted.run.worker!==worker||restricted.item.id!==run.workId||restricted.item.revision!==run.workRevision||
        qa&&(run.command!=='bug.create'||run.resultId!==row?.reported?.issue||row?.phase!=='stopped')||
        !(Math.min(Date.parse(run.expiresAt),Date.parse(run.deadline))>Date.now()))throw uncertain(claimId)
      signal.throwIfAborted()
      return restricted.lease
    }
    if(restricted){
      closingLease(live)
      if(row.phase==='reserved'&&await exists(join(root,workspace)))throw uncertain(claimId)
      if(row.metered&&row.phase!=='stopped')throw pendingCost(live.id)
    }
    if(row.metered){
      if(!live.settledAt&&(row.settledAt||row.last?.method==='settle_execution_cost'))throw pendingCost(live.id)
      const billing=await recoverCost(local,dir,live,project,agent,signal)
      if(!billing){
        if(restricted||live.endedAt||live.state!=='运行中'||row.phase!=='reserved'||row.pid||live.cost!=null||live.settledAt)throw pendingCost(live.id)
      }else{
        const {final,limit}=billing
        if(!live.settledAt){
          if(live.endedAt&&live.state!=='运行中'){
            await write(session,'settle_execution_cost',{id:live.id,round:live.round,cost:final.cost,costUnit:final.costUnit,evidence:final.costEvidence})
            live=(await authorizedRun()).live
          }else if(live.state==='运行中'&&live.revision===row.revision&&Date.parse(live.expiresAt)>Date.now()){
            const lease=restricted?closingLease(live):await originalLease(live)
            const charge=qa?qaClosure(live.id,live.revision,row.reported!.issue,final):{id:live.id,revision:live.revision,
              progress:restricted?'协助已停止，已核实本轮最终费用':live.progress||'已核实本轮最终费用',...final}
            const updated=await write(session,'report_progress',{...charge,lease})
            live=updated.run??updated
            // The write response doesn't expose worker identity. Check the
            // current grant and the new revision again before closing.
            if(restricted){
              if(!matchesSettlement(live,final))throw pendingCost(live.id)
              const refreshed=await authorizedRun()
              live=refreshed.live
              await beforeResume?.(refreshed.view,live,claimId)
            }
          }
        }
        if(!matchesSettlement(live,final))throw pendingCost(live.id)
        row.settledAt=live.settledAt
        recovery={id:live.id,round:live.round,settled:true,resumed:false}
        await persist()
        if(!stopped.has(live.state)&&live.endedAt){
          // Billing can finish while a paused run still requires a human check.
          // A daemon must not advance the queue or resume this work.
          if(!recoveryOnly)throw uncertain(claimId)
          recovery.held=true
          return
        }
        if(!stopped.has(live.state)&&(final.cost>=Math.min(limit,live.maxCost??Infinity)||!row.ready&&!restricted))throw uncertain(claimId)
      }
    }
    if(stopped.has(live.state)){
      Object.assign(row,{state:live.state,revision:live.revision})
      completed(live,undefined,row.reconciled)
      await finish()
      return
    }
    // A failed preflight may still reconcile original receipts and measured
    // fees. Never start an adapter or send prepared work from that path.
    if(reconcileOnly){
      if(recovery)recovery.held=true
      return
    }
    if(restricted){
      if(qa){
        if(row.unsent||row.reconciled||row.pending||await exists(pendingOutput(workspace))||
          await exists(join(dir,workspace+'.unsent-qa.json')))throw uncertain(row.unsent?.id??row.ready?.id??claimId)
        if(live.metered&&(!live.settledAt||row.settledAt!==live.settledAt))throw pendingCost(live.id)
        const ready=row.ready
        let verdict:Json|undefined
        if(ready){
          verdict=await rejection(row,live)
          const contract=await session.call('get_workflow_contract',{}).catch(error=>{
            if(error instanceof ApiError&&[404,405].includes(error.status))return undefined
            throw error
          })
          if(contract?.protocol!==WORKFLOW_PROTOCOL||contract.features?.recoverRejection!==true||
             contract.project!==project||contract.principal!==agent||contract.mode!=='auto'||contract.paused!==false||
             !contract.capabilities?.includes('verify')||!contract.capabilities?.includes('report'))
            throw new ApiError(409,'RECOVERY_REQUIRED','当前服务或委托不支持续交原驳回结论，已保留原件待核对',ready.id)
          await verifyRejection(local,row,verdict)
        }else if(await exists(join(root,workspace,'evidence.json'))){
          // The adapter may have written evidence just before losing stdout.
          // A remnant cannot authorize a verdict or be discarded as no result.
          throw uncertain(row.reported?.id??claimId)
        }
        // Settlement, capability and file checks can outlive a grant. Read
        // the original restricted claim last, then use its transaction guard.
        const latest=restrictedVerification.safeParse(await lookup(claimId))
        if(!latest.success||latest.data.lease!==qa.lease||latest.data.run.worker!==worker||
           latest.data.run.revision!==qa.run.revision||!canCloseRestricted(live,latest.data.run)||
           qaDelivery(latest.data.run,latest.data.item)!==row.qaDelivery)throw uncertain(claimId)
        const lease=closingLease(live),issue=row.reported!.issue
        const id=ready?.id??'qa-release:'+live.id
        const method=verdict?'submit_verification':'release_execution'
        const data=verdict?qaRejection(live.id,live.revision,issue,verdict.payload):qaClosure(live.id,live.revision,issue)
        const result=await write(session,method,{...data,lease},id)
        completed(result.run??result,{id,method},undefined,result.result)
        return
      }
      const lease=closingLease(live)
      if(!canDecline(live,restricted.run))throw uncertain(claimId)
      const id=randomUUID()
      const reply=await write(session,'resolve_assistance',{id:live.id,revision:live.revision,lease,payload:assistanceRefusal(live)},id)
      const ended=reply.run??reply
      recovery={id:ended.id,workId:ended.workId,round:ended.round,state:ended.state,resumed:false,declined:true,operationId:id,receipt:true}
      return
    }
    let terminal:Json|undefined
    if(row.phase==='stopped'&&row.stoppedAt&&row.ready){
      terminal=await sealed(row)
    }else if(!['reserved','starting'].includes(row.phase)||await exists(join(root,workspace)))throw uncertain(claimId)
    if(live.state!=='运行中'||row.config!==local.fingerprint||
       live.revision!==row.revision||!(Math.min(Date.parse(live.expiresAt),Date.parse(live.deadline))>Date.now()))throw uncertain(claimId)
    if(!terminal){
      await local.refresh(true)
      if(row.client!==local.version||row.base&&row.base!==profile.base)throw uncertain(claimId)
      // The lease does not distinguish browser-required verification from
      // ordinary verification. Never silently drop a previously offered check.
      if(!profile.steps.includes(live.step)||live.action==='verify'&&!profile.browser&&
        (row.browser??local.requestedBrowser))throw uncertain(claimId)
      row.phase='reserved'
    }
    const lease=await originalLease(live)
    const {context}=await session.call('get_execution_context',{id:live.id,workId:live.workId,lease})
    if(!context?.snapshotId||!context.contentId||context.stale||context.contentId!==row.contentId||context.run?.revision!==live.revision||
       context.scope?.actorId!==agent||context.project?.id!==project||context.scope.workspace!==workspace||context.scope.round!==live.round||
       !Array.isArray(context.scope.capabilities)||!context.scope.capabilities.includes(live.action)||
       context.run.id!==live.id||context.run.workId!==live.workId||context.run.workRevision!==live.workRevision||
       context.run.kind!==live.kind||context.run.action!==live.action||
       live.kind==='task'&&(context.task?.id!==live.workId||context.task.revision!==live.workRevision)||
       context.workflow?.step!==row.step||live.step!==row.step||row.base&&context.workflow.base!==row.base)throw uncertain(claimId)
    // Prior progress and renewal can redact the original snapshot on replay.
    // Only an untouched reservation may start a client. An unsent, sealed
    // outcome can go directly to its guarded write without starting a client.
    let {item}=await session.call('get_work',{kind:live.kind,id:live.workId})
    if(item?.id!==live.workId||row.qaDelivery&&qaDelivery(live,item)!==row.qaDelivery)throw uncertain(claimId)
    if(live.kind==='requirement'&&live.orderId===live.workId){
      // The service pins the discussion-independent contentId and permits a
      // tail of ordinary comments. Keep the original write revision and do
      // not turn a full get_work response (tasks, comments) into client input.
      const req=context.requirement
      if(req?.id!==live.workId||!Number.isSafeInteger(req.revision)||req.revision<live.workRevision||
        req.revision!==item.revision)throw uncertain(claimId)
      const {id,title,desc,criteria,stage,version}=req
      const {owner,state,updated,urgent,tag,ends,expectedTestDate,testSubmittedAt}=item
      item={id,revision:live.workRevision,title,desc,criteria,stage,version,owner,state,updated,urgent,tag,ends,expectedTestDate,testSubmittedAt}
    }else if(item.revision!==live.workRevision)throw uncertain(claimId)
    // A reserved job will read the bytes in the usual launch path. A sealed
    // result skips that path, so re-open its inputs under the current grant.
    // Receipt lookup above must never depend on a still-readable attachment.
    let verifiedMaterials:MaterialReceipt|undefined
    if(!terminal||terminal.type!=='fail'||terminal.draft||terminal.rework||terminal.interruption){
      const op=row.ready?.id??claimId
      try{
        const materials=materialInputs(context,live,profile.documents)
        if(row.materials&&materials?.receiptVersion!==1)throw uncertain(row.materials.id)
        if(terminal&&materials){
          const proof=await localEvidence(root,workspace)
          if(!proof||proof.hash!==row.evidenceHash||!proof.value.materials?.length)throw uncertain(op)
          const files=await session.readMaterials(materials,signal)
          if(materialStamp(files)!==materialStamp(proof.value.materials))
            throw new ApiError(409,'MATERIAL_MISSING','附件或提取的正文与原作业不一致，请按原单提示核对')
          verifiedMaterials=materialReceipt(context,files)
        }
      }catch(error){
        if(error instanceof ApiError&&error.code==='MATERIAL_MISSING')throw new ApiError(409,error.code,error.message,op)
        throw error
      }
    }
    rememberItem(item)
    return {ticket:{run:live,item,lease,context},workspace,claimId,terminal,verifiedMaterials}
  }
  // A denied reply can only be replaced by a refusal once all writes have
  // definite outcomes and the original adapter is known to be stopped.
  function canCloseRestricted(run:Json,original:Json){
    return !!row&&row.config===local.fingerprint&&row.step===run.step&&row.run===run.id&&row.workId===run.workId&&row.round===run.round&&
      run.kind==='task'&&run.state==='运行中'&&!run.endedAt&&
      run.workspace===row.workspace&&run.agentId===agent&&run.id===original.id&&run.agentId===original.agentId&&
      run.workspace===original.workspace&&run.workId===original.workId&&run.workRevision===original.workRevision&&
      run.orderId===original.orderId&&run.round===original.round&&run.step===original.step&&run.kind===original.kind&&
      run.action===original.action&&original.revision<=run.revision&&!!run.metered===!!original.metered&&
      row.revision===run.revision&&!row.pending&&!!row.metered===!!run.metered&&
      (row.phase==='reserved'&&!row.pid||row.phase==='stopped'&&!!row.stoppedAt&&(!row.pid||absent(-row.pid)))
  }
  function canCloseAssistance(run:Json,original:Json){
    return run.step==='assist'&&run.action==='develop'&&canCloseRestricted(run,original)
  }
  function canDecline(run:Json,original:Json){
    return canCloseAssistance(run,original)&&(!run.metered||!!run.settledAt&&row?.settledAt===run.settledAt&&
      run.cost!=null&&run.cost<(run.maxCost??Infinity))
  }
  function canReturnIncident(error:unknown,run:Json){
    return !!incidentRefusal&&incidentRefusal===error&&!!row?.rejectedIncident&&row.phase==='stopped'&&row.state==='运行中'&&
      !!row.stoppedAt&&!!row.pid&&absent(-row.pid)&&!!row.evidenceHash&&!row.pending&&!row.ready&&!row.unsent&&
      row.config===local.fingerprint&&row.run===run.id&&row.round===run.round&&row.workId===run.workId&&
      row.revision===run.revision&&row.rejectedIncident.revision===run.revision&&row.workspace===run.workspace&&
      run.agentId===agent&&run.incidentId===run.workId&&run.state==='运行中'&&!run.endedAt&&
      !row.metered&&!run.metered&&run.cost==null&&run.maxCost==null&&!run.settledAt
  }
  function shutdownError(error:unknown){
    // Look up the exact in-flight write first. An unsent result has no
    // receipt of its own, so point to the original pickup instead.
    if(row?.pending)return unknownOutcome(row.pending.id)
    if(!freshClaim&&row?.ready&&!(error instanceof ApiError&&error.operationId))
      return new ApiError(409,'RECOVERY_REQUIRED','续交已封存结果时停机，请按原领取号核对作业和待交结果',row.claimId)
    return error
  }
  return {begin,write,starting,started,pinCheckout,exited,verify,recover,close,dir,canCloseAssistance,canDecline,canReturnIncident,materialsReported,canReportUnread,
    get qaReportId(){return row?.reported?.id},
    shutdownError,
    get pending(){return !!row},get suggested(){return !!row?.suggestion},get recovery(){return recovery}}
}
export type Journal=Awaited<ReturnType<typeof openJournal>>
