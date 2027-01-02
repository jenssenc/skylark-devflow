import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { actions,dispatchTarget,pickupProfile,WORKFLOW_PROTOCOL,type DispatchTarget } from '../server/automation/contract.ts'
import { autoAttached } from '../server/automation/skill-match.ts'
import { ApiError, supportsEmptyClaimReceipt, supportsPreviewRestore, type Json } from './api.ts'
import { runAdapter, type Local } from './adapter.ts'
import type { Session } from './session.ts'
import {checkProfile,protocolConflict,runnerReplaced} from './runner.ts'
import { currentDecision } from './tools.ts'
import { assistanceRefusal,checkDispatchClaim,hasJournal,openJournal,type Journal } from './awf/journal.ts'
import {inspectJob,inspectionPage,inspectQueue,lookupHeldJob,noPickupSteps,pickupActions,pickupScope,type InspectionTarget} from './awf/diagnostics.ts'
import { reserve,withdraw,type Reservation } from './awf/capacity.ts'
import {deliveryPump} from './awf/delivery.ts'
import {checkBase} from './awf/preflight.ts'
import {bindClientHome,checkMaintenance} from './awf/settings.ts'
import {validateRoutine} from './awf/routine-policy.ts'
import {newerIncident} from './awf/advisory.ts'
import {materialInputs,materialProgress,materialReceipt,type MaterialReceipt} from './awf/materials.ts'
import {importDraft} from './awf/drafts.ts'
import {suggestionFor} from './awf/workflow.ts'
import {checkMeterScope,matchesSettlement,pendingCost,startMeter,type JobMeter} from './awf/meter.ts'

// A receipt means this worker has received the answer. It is not a claim,
// progress milestone, or a statement that the adapter has implemented it.
async function consumeDecisions(session:Session, rows:Json[] | undefined, signal:AbortSignal) {
  for (const row of rows ?? []) {
    if (row.canAcknowledge===false || row.acknowledgedAt || !currentDecision(row)) continue
    signal.throwIfAborted()
    const {id,revision}=row
    await session.write('ack_decision',{id,revision},'decision:'+id+':'+revision)
  }
}

const PRIVATE_KEY = /^(?:lease|_leaseHash|token|DEVFLOW_TOKEN|authorization)$/i
function hasPrivateKey(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(hasPrivateKey)
  for (const [k, v] of Object.entries(value)) {
    if (PRIVATE_KEY.test(k) || hasPrivateKey(v)) return true
  }
  return false
}
const tools = new Map([
  ['workflow.integrate','submit_candidate'], ['workflow.review','review_candidate'], ['task.resume','resolve_assistance'],
  ['plan','plan_requirement'], ['task.deliver','submit_delivery'], ['task.assist','request_assistance'],
  ['task.integrate','transition_work'], ['task.verify','submit_verification'], ['bug.create','report_bug'],
  ['bug.fix','submit_fix'], ['bug.retest','submit_retest'], ['maintenance.complete','complete_maintenance'],
  ['maintenance.investigate','investigate_maintenance'],
  ['decision.create','request_decision'], ['requirement.comment','comment_requirement'],
  ['skill.use','record_skill_use'],
])
async function job(session:Session, ticket:Json, local:Local, workspace:string, signal:AbortSignal, claimId:string,
  journal?:Journal,slot?:Reservation,runner?:Runner,recovered?:Json,verifiedMaterials?:MaterialReceipt) {
  let run = ticket.run
  let started = false
  let unread:(ApiError&{materialPosition?:number})|undefined
  const basis = ticket.context
  const maintenance=local.awf?.settings.incident??local.awf?.settings.routine
  const incidentUpdated=new ApiError(409,'INCIDENT_UPDATED','维护信号已更新，保留本轮只读记录并重新核对')
  const changed = () => new ApiError(409,'CONTEXT_CHANGED','执行依据已变化，请核对当前任务和授权')
  async function confirmBase(){
    const cfg=local.awf?.settings
    if(cfg&&maintenance)checkMaintenance(cfg,basis.project?.id,basis.scope?.actorId)
    if(!cfg?.upstream)return
    const base=basis?.workflow?.base
    if(!cfg.upstream.approvedBases.includes(base)||Date.parse(cfg.upstream.expiresAt)<=Date.now())throw changed()
    try{await checkBase(cfg.source,base,{PATH:local.env?.PATH??process.env.PATH??'',LANG:'C.UTF-8'},cfg.upstream.target)}
    catch{local.awf!.validUntil=0;local.awf!.blockReason='config';throw changed()}
  }
  // A heartbeat or progress receipt can advance the snapshot. A read must
  // never advance our write revision or replace the work the adapter saw.
  async function currentContext() {
    if (!basis?.contentId || !basis.snapshotId) throw changed()
    const {context} = await session.call('get_execution_context',{
      id:run.id, lease:ticket.lease, workId:run.workId, snapshotId:basis.snapshotId,
    })
    if(local.awf?.settings.incident&&newerIncident(basis,context,run))throw incidentUpdated
    if (!context?.snapshotId || context.contentId!==basis.contentId || context.run?.id!==run.id ||
        context.run.revision!==run.revision || context.run.workId!==run.workId) throw changed()
    if(local.awf&&(context.stale||context.project?.id!==basis.project?.id||context.scope?.actorId!==run.agentId||
      !Array.isArray(context.scope?.capabilities)||!context.scope.capabilities.includes(run.action)||
      context.scope?.workspace!==workspace||context.scope?.round!==run.round||context.run.workRevision!==run.workRevision||
      context.run.kind!==run.kind||context.run.action!==run.action||context.workflow?.step!==run.step))throw changed()
    if (run.action==='develop' && (context.task?.id!==ticket.item.id || context.task.revision!==ticket.item.revision)) throw changed()
    if(local.awf?.settings.routine){
      const target=validateRoutine(local.awf.settings,context,run,workspace)
      if(run.routineId!==target.ruleId||run.repairAllowed!==target.repair||context.scope.round!==run.round||
        context.project.id!==basis.project.id||context.scope.actorId!==run.agentId)throw changed()
    }
    if(maintenance){
      const template=context.workflow?.template
      if(template?.kind!==(local.awf?.settings.routine?'maintenance':'incident')||![1,2].includes(template.version)||
         template.version!==run.template?.version||template.kind!==run.template.kind||run.kind!=='maintenance'||run.action!=='maintain'||
         run.workRevision!==ticket.item?.revision||run.workId!==ticket.item.id)throw changed()
    }
    return context
  }
  const controller = new AbortController()
  const elapsed=run.metered?Math.max(0,Date.now()-Date.parse(run.startedAt)):0
  if(!Number.isFinite(elapsed))throw pendingCost(run.id)
  const timeout = AbortSignal.timeout(Math.max(0,local.timeoutMs-elapsed))
  const stop = AbortSignal.any([controller.signal,signal,timeout])
  const registration=maintenance??local.awf?.settings.upstream
  // The optional analyst is separately registered. Its grant can end before
  // the incident lease. A signed recovery does not start an analyst.
  const analysisUntil=local.awf?.settings.incident?.analysis&&!basis?.workflow?.incident?.resolution?
    local.awf.analysisUntil:undefined
  const localExpiry=Math.min(registration?Date.parse(registration.expiresAt):Infinity,
    local.awf?.meter?Date.parse(local.awf.meter.expiresAt):Infinity,analysisUntil??Infinity)
  let meter:JobMeter|undefined,reading:Promise<void>|undefined,meterTimer:ReturnType<typeof setTimeout>|undefined
  let meterFault:unknown,atLimit=false,draining=false
  let serial = Promise.resolve()
  let serialError: unknown
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let renewal: ReturnType<typeof setTimeout> | undefined
  const restricted=(error:unknown)=>error instanceof ApiError&&error.status===403&&error.code==='ASSISTANCE_RESTRICTED'
  let lost = false
  let paused = false
  const leaseEnd=()=>Math.min(Date.parse(run.expiresAt),localExpiry,
    run.deadline==null&&!local.awf?Infinity:Date.parse(run.deadline))
  function checkLease(){
    if(lost||!(leaseEnd()>Date.now())){
      lost=true
      controller.abort()
      throw new ApiError(409,'LEASE_ENDED','执行权失效')
    }
  }
  // The adapter sees one immutable input. Carry forward only revisions caused
  // by this job's own acknowledged non-terminal commands, never a newer GET.
  const revisions = new Map<string,{initial:number, current:number}>()
  function schedule() {
    clearTimeout(renewal)
    clearTimeout(watchdog)
    if (stop.aborted) return
    const left = leaseEnd() - Date.now()
    if (!(left > 0)) { lost = true; controller.abort(); return }
    watchdog = setTimeout(()=>{lost = true; controller.abort()},left)
    // Never overlap a heartbeat and a milestone. The server increments run.revision
    // for each write. Scale renewal interval proportionally to the lease window.
    renewal = setTimeout(()=>{
      if (stop.aborted) return
      void sequence(async()=>{
        if(stop.aborted)return
        await write('renew_execution',{})
        if(local.awf&&!draining&&!paused&&!stop.aborted){
          await currentContext()
          await runner?.prepare('busy')
        }
      }).then(schedule,err=>{serialError??=err;lost=lost||!restricted(err)&&!(err instanceof ApiError&&err.code==='INCIDENT_UPDATED');controller.abort()})
    },Math.max(250, Math.min(60000,Math.floor(left/3))))
  }
  async function write(name:string,p:Json,operationId?:string) {
    // A renewal might already be queued behind the last progress report.
    if (paused) return
    checkLease()
    if(name==='report_progress'&&local.awf){
      // Accounting shares the progress command but must neither replace a
      // milestone nor increment active time. Compare inside the write queue.
      if(p.cost!=null&&run.progress&&!(p.costFinal&&run.step==='assist'))p={...p,progress:run.progress}
      if(!p.materialReceipt&&!p.costFinal&&p.progress===run.progress&&(p.next??run.next)===run.next&&(p.risk??run.risk)===run.risk&&
         (p.activeMs==null||p.activeMs===run.activeMs)&&(p.cost==null||p.cost===run.cost&&p.costUnit===run.costUnit))return
    }
    // Stop local work immediately on a known threshold. Still send the full
    // reading using this lease, even if the policy changed during this job.
    if (name==='report_progress' && run.maxCost!=null && p.costUnit===run.costUnit && p.cost>=run.maxCost) {
      controller.abort()
    }
    const input={...p,id:run.id,revision:run.revision,lease:ticket.lease}
    const response = journal ? await journal.write(session,name,input,operationId) : await session.write(name,input,operationId)
    run = response.run ?? response
    if(meter&&!run.settledAt&&(run.metered!==true||run.costUnit!==meter.row.scope.costUnit||
       run.maxCost!=null&&run.maxCost<meter.row.job.maxCost||!(Date.parse(run.deadline)>=Date.parse(meter.row.job.deadline)))){
      // Never let the provider continue with a higher ceiling after a policy
      // change. The original provider job must still be finalized or queried.
      controller.abort()
      meterFault=pendingCost(run.id)
    }
    if (run.state==='已暂停') {
      paused=true
      controller.abort()
      return
    }
    if (name === 'transition_work' || name === 'comment_requirement') {
      const target = revisions.get(response.result.id)
      if (target && response.result.id === p.payload.id) target.current = response.result.revision
    }
  }
  function sequence<T>(action:()=>Promise<T>) {
    const next = serial.then(()=>{if(serialError)throw serialError;return action()})
    serial = next.then(()=>{},err=>{ serialError ??= err })
    return next
  }
  const enqueue=(name:string,p:Json)=>sequence(()=>write(name,p))
  async function reportRead(files:Json[],receipt?:MaterialReceipt){
    // A re-read is required to resume the job. It is not a second milestone.
    if(journal?.materialsReported(receipt))return
    const milestone=materialProgress(files,!!receipt,!!recovered)
    if(!receipt)return enqueue('report_progress',milestone)
    await sequence(async()=>{
      // A large download can span several lease renewals. Serialize this
      // check with heartbeats and never downgrade a negotiated receipt.
      stop.throwIfAborted()
      checkLease()
      const context=await currentContext()
      if(context.workflow?.materials?.receiptVersion!==1||context.contentId!==receipt.contentId)throw changed()
      stop.throwIfAborted()
      await write('report_progress',{...milestone,materialReceipt:receipt})
    })
  }
  async function closeMeter(active:JobMeter,ledger:Journal,terminal?:Json){
    // Preserve a validated but unsent result before waiting for the provider.
    // A short lease may renew during settlement, serialized with this seal.
    const exited=serial.then(()=>seal(ledger,terminal))
    serial=exited.catch(err=>{serialError??=err})
    await exited
    try{return await active.close()}
    catch(error){
      const {last,scope}=active.row
      if(atLimit&&last?.status==='active'&&last.cost!==run.cost&&!lost&&!paused&&!signal.aborted&&!serialError){
        await enqueue('report_progress',{progress:'已达到作业费用上限，等待最终结算',cost:last.cost,costUnit:scope.costUnit})
      }
      throw error
    }
  }
  function seal(ledger:Journal,terminal?:Json){
    // The adapter has already returned and its process group has exited.
    // A lost progress/renewal response must not erase an unsent result.
    if(!paused&&!atLimit&&(!serialError&&!lost||serialError instanceof ApiError&&serialError.code==='OUTCOME_UNKNOWN'))
      return ledger.exited(terminal)
    // A definitive stop cannot turn a result into a resumable submission.
    // A valid original QA verdict is still needed for the human handback.
    if(run.step==='verify'&&run.kind==='task'&&terminal?.type==='command'&&terminal.command==='task.verify')
      return ledger.exited(terminal,true)
    return ledger.exited()
  }
  function scheduleMeter(active:JobMeter){
    if(draining||stop.aborted)return
    meterTimer=setTimeout(()=>{
      if(draining||stop.aborted)return
      reading=(async()=>{
        const observation=await active.read()
        if(observation.cost>=active.row.job.maxCost){atLimit=true;controller.abort();return}
        if(observation.status!=='active')throw pendingCost(run.id)
        if(stop.aborted||draining)return
        if(observation.cost!==run.cost)await enqueue('report_progress',{progress:'已核对本轮累计费用',
          cost:observation.cost,costUnit:observation.scope.costUnit})
        scheduleMeter(active)
      })().catch(error=>{
        // An explicit rejection of the intermediate progress write is not
        // a failed provider reading. Close the provider after process exit.
        if(!restricted(error)||error!==serialError)meterFault=error
        controller.abort()
      })
    },active.interval)
  }
  async function send(event:Json) {
    const {type,...payload} = event
    if(Object.hasOwn(event,'verificationBlock')||event.payload&&Object.hasOwn(event.payload,'verificationBlock'))
      throw new ApiError(400,'ADAPTER_PROTOCOL','阻塞缺陷交回只能依据已确认的原报障回执')
    if(Object.hasOwn(event,'materialReceipt')||event.payload&&Object.hasOwn(event.payload,'materialReceipt'))
      throw new ApiError(400,'ADAPTER_PROTOCOL','原件读取回执仅由执行器完整读取后提交')
    if(type==='fail'&&('transient' in payload||'interruption' in payload||'unreadMaterials' in payload))throw new ApiError(409,'RECOVERY_REQUIRED','故障依据未经执行器核实',claimId)
    if(local.awf&&['cost','costUnit','costFinal','costEvidence'].some(k=>Object.hasOwn(event,k)||event.payload&&Object.hasOwn(event.payload,k)))
      throw new ApiError(400,'ADAPTER_PROTOCOL','自主执行费用仅由独立计量端回报')
    if (type==='signal') {
      await enqueue('sync_activity',{workRevision:run.workRevision,event:payload.event})
    } else if (type === 'report') {
      if (run.kind!=='task' || run.action!=='develop') throw new ApiError(400,'UNSUPPORTED','仅开发任务可回报交付事实')
      const {snapshotId}=await currentContext()
      await enqueue('report_delivery',{...payload,workId:run.workId,workRevision:ticket.item.revision,snapshotId})
    } else if (type === 'command') {
      const name = tools.get(event.command)
      if (!name) throw new ApiError(400,'UNSUPPORTED','执行端不支持此动作')
      const body = event.payload
      const id = event.command === 'plan' ? run.workId : body.id ?? body.req
      const ref = revisions.get(id)
      await enqueue(name,{payload:ref && ref.initial === body.revision ? {...body,revision:ref.current} : body})
    } else {
      const name = {progress:'report_progress',handoff:'write_handoff',fail:'report_failure',release:'release_execution'}[String(type)]
      if (!name) throw new ApiError(400,'UNSUPPORTED','执行端不支持此事件')
      await enqueue(name,payload)
    }
  }
  async function execute() {
    let terminal: Json|undefined
    try {
      stop.throwIfAborted()
      checkLease()
      if(run.metered&&(!journal||!local.awf?.meter))throw pendingCost(run.id)
      if(local.awf&&!run.metered&&(local.awf.settings.meter||run.maxCost!=null))throw pendingCost(run.id)
      const context:Json = maintenance?{item:ticket.item}:await session.call('get_work',{kind:run.kind,id:run.workId})
      for (const item of [context.item,context.requirement]) {
        if (item) revisions.set(item.id,{initial:item.revision,current:item.revision})
      }
      if(!maintenance)await consumeDecisions(session,context.decisions,stop)
      stop.throwIfAborted()
      await enqueue('renew_execution',{})
      stop.throwIfAborted()
      const execution = basis ? await currentContext() : undefined
      // Grants may change between reading a work item and renewing its lease.
      // Pass one copy of each current routed guide to the adapter.
      const {skills:matched,baseSkills, ...executionData}=execution ?? {}
      if(baseSkills)context.baseSkills=baseSkills
      if (execution && (matched || context.skills?.some(autoAttached))) {
        context.skills=[...(matched ?? []), ...(context.skills ?? []).filter((s:Json)=>!autoAttached(s))]
      }
      schedule()
      await runner?.prepare('busy')
      stop.throwIfAborted()
      // The AWF client reads both fields from context. Avoid counting long
      // requirements and decision histories twice against its input limit.
      const detail=local.awf?{item:ticket.item,skills:context.skills,baseSkills:context.baseSkills,
        ...(local.awf.controlled&&{decisions:executionData.decisions,requirement:executionData.requirement})}:context
      const input = { ...detail, action:run.action, kind:run.kind, round:run.round, workspace,
        ...(execution && {context:executionData}),
        deadline:run.deadline, resources:run.resources, conflicts:run.conflicts,
        maxCost:run.maxCost ?? null,costUnit:run.costUnit ?? '',cost:run.cost ?? null }
      const incident=local.awf?.settings.incident
      if(incident&&(run.kind!=='maintenance'||run.action!=='maintain'||executionData.workflow?.step!=='maintain'||
        executionData.workflow?.template?.kind!=='incident'||!executionData.workflow.incident))throw changed()
      // Even an opted-in incident adviser receives only a bounded description
      // and metadata, never a deployment credential or arbitrary command.
      const adapterInput=maintenance?{kind:run.kind,action:run.action,round:run.round,workspace,
        item:{id:ticket.item.id,revision:ticket.item.revision,...(incident&&{title:ticket.item.title,desc:ticket.item.desc})},
        context:{project:executionData.project,run:executionData.run,scope:executionData.scope,
          contentId:executionData.contentId,workflow:executionData.workflow}}:input
      if(local.awf&&(!basis||basis.project.id!==executionData.project.id||!adapterInput.item||adapterInput.item.id!==run.workId||
        adapterInput.item.revision!==run.workRevision))throw changed()
      // A later refusal of a receipt or command is not an unread file.
      // Only failures from the original manifest, download or format check
      // can identify a clean round eligible for a replacement.
      function unreadOriginal(error:unknown):never{
        const source=executionData.workflow?.materials
        if(error instanceof ApiError&&error.code==='MATERIAL_MISSING'&&!stop.aborted&&
          source?.retryOnReplacement===true&&source.receiptVersion===1&&source.attachments?.length&&
          /^[a-f0-9]{64}$/.test(executionData.contentId))unread=error
        throw error
      }
      let materials
      try{materials=local.profile&&!maintenance?materialInputs(executionData,run,local.profile.documents):undefined}
      catch(error){unreadOriginal(error)}
      if(local.awf&&executionData.workflow?.failedTestDraft){
        Object.assign(adapterInput,{draftDigest:await importDraft(local.awf,executionData,stop)})
      }
      if(materials){
        const files=await session.readMaterials(materials,stop).catch(unreadOriginal)
        stop.throwIfAborted()
        // An inline reference may have no MIME hint until the download.
        // Do not pass a format this worker did not offer at pickup.
        const unsupported=local.awf&&files.find(file=>file.format&&!local.profile?.documents?.includes(file.format))
        if(unsupported){
          const index=materials.attachments.findIndex((ref:Json)=>ref.url==='/api/projects/'+executionData.project.id+'/attachments/'+unsupported.id)
          unreadOriginal(Object.assign(new ApiError(409,'MATERIAL_MISSING','本轮资料需要未通过体检的文档读取工具，请重新核对执行端能力'),
            index<0?{}:{materialPosition:index+1}))
        }
        await reportRead(files,materialReceipt(executionData,files))
        // Enrich only the adapter copy. The snapshot remains a read-only
        // list of references for the next authorization and revision check.
        executionData.workflow={...executionData.workflow,materials:{...materials,files}}
      }
      const serialized=JSON.stringify(adapterInput)
      if (hasPrivateKey(adapterInput) || serialized.includes(ticket.lease) || /dfa_[a-z0-9_-]{43}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(serialized)) {
        throw new ApiError(400,'PRIVATE_INPUT','执行输入包含私有字段，已停止传入适配器')
      }
      let adapter=local
      if(journal){
        if(local.awf&&local.awf.validUntil<=Date.now()){
          const previous={...local.awf.settings.profile}
          try{await local.awf.refresh(true)}catch(error){
            stop.throwIfAborted()
            if(!(error instanceof ApiError))throw error
            throw new ApiError(409,'RECOVERY_REQUIRED',error.message+'，已保留原领取',claimId)
          }
          stop.throwIfAborted()
          const current=local.awf.settings.profile
          // A different step can go offline while this job reads materials.
          // Preserve the reservation if this step itself can no longer start.
          if(!permittedRun(current,[run.action],run)||current.base!==previous.base||current.client!==previous.client||
            current.clientVersion!==previous.clientVersion||current.metered!==previous.metered||current.costUnit!==previous.costUnit||
            run.action==='verify'&&previous.browser&&!current.browser||
            executionData.workflow?.materials?.files?.some((f:Json)=>f.format&&!current.documents?.includes(f.format)))
            throw new ApiError(409,'RECOVERY_REQUIRED','当前步骤的执行条件已变化，已保留原领取和工作区',claimId)
        }
        await confirmBase()
        const launch=await sequence(async()=>{
          stop.throwIfAborted()
          const context=await currentContext()
          if(local.profile&&!local.profile.steps.includes(run.step))throw changed()
          stop.throwIfAborted()
          checkLease()
          // Base and lease validation can outlast the preflight TTL. Leave
          // the claim reserved for a fresh check before opening a meter.
          requirePreflight(local,claimId)
          // Seal the launch before the first provider call. Even if the
          // meter file is later unavailable, this isn't a fresh reservation.
          await journal.starting()
          return {run,context}
        })
        if(launch.run.metered){
          if(!local.awf||!launch.context)throw pendingCost(run.id)
          await slot?.bind(launch.run.id)
          stop.throwIfAborted()
          checkLease()
          meter=await startMeter(local.awf,journal.dir,launch.run,launch.context,stop)
          const {job,scope,last}=meter.row
          if(!last)throw pendingCost(run.id)
          if(last.cost>=job.maxCost){atLimit=true;controller.abort();throw pendingCost(run.id)}
          Object.assign(input,{deadline:job.deadline,maxCost:job.maxCost,cost:last.cost})
          adapter=await meter.client(local)
          // Opening an account may outlast a heartbeat. Read current rights
          // again without replacing the immutable work inputs of this job.
          await sequence(async()=>{
            stop.throwIfAborted()
            await currentContext()
            if(run.maxCost!=null&&run.maxCost<job.maxCost||Date.parse(job.deadline)<=Date.now()||
              !(Date.parse(run.deadline)>=Date.parse(job.deadline)))throw pendingCost(run.id)
            if(last.cost!==run.cost)await write('report_progress',{progress:'已核对本轮累计费用',cost:last.cost,costUnit:scope.costUnit})
          })
        }
        stop.throwIfAborted()
      }
      checkLease()
      requirePreflight(local,claimId)
      terminal = await runAdapter(adapter,workspace,adapterInput,stop,send,async pid=>{
        started=true
        if(journal)await sequence(()=>journal.started(pid))
        await slot?.started(pid,run.id)
        checkLease()
        if(meter)scheduleMeter(meter)
      },phase=>sequence(async()=>{
        stop.throwIfAborted()
        if(phase==='checkout'){
          if(!journal)throw changed()
          const identity=await journal.pinCheckout()
          checkLease()
          return identity
        }
        await confirmBase()
        const next=await currentContext()
        if(phase==='preview'){
          const current=next.workflow?.external,initial=basis.workflow?.external
          if(!current||!initial||current.reason||!current.preview||current.preview!==initial.preview||
            current.stamp!==initial.stamp||!(Date.parse(current.until)>Date.now())||next.workflow.step!=='review')throw changed()
          checkLease()
          return current.until as string
        }else if(!local.awf?.settings.routine||!next.workflow.routine.repair)throw changed()
        checkLease()
      }))
      // A client can start successfully and still require interactive
      // approval. Retire the previous readiness before the next pickup.
      if(local.awf&&terminal.type==='fail'&&['environment','approval'].includes(terminal.category))local.awf.validUntil=0
    } catch(error) {
      if (paused) return
      if (lost && serialError) throw serialError
      if (restricted(serialError)&&!(error instanceof ApiError&&error.code==='RECOVERY_REQUIRED')) throw serialError
      if(error instanceof ApiError&&error.code==='MATERIAL_MISSING'&&run.metered&&!meter&&!stop.aborted){
        // No provider job was opened. Surface the missing material without
        // reporting zero or inventing a final charge for this reservation.
        if(journal)await sequence(()=>journal.exited())
        await enqueue('report_progress',{progress:'等待核对本轮授权资料',risk:error.message})
      }
      if(meterFault)throw meterFault
      if(atLimit)return
      if (lost || signal.aborted || (error instanceof ApiError && error.code !== 'ADAPTER_PROTOCOL')) throw error
      // A split reporter can exit between the confirmed bug and its verdict.
      // A synthetic failure would close that lease before receipt recovery.
      if(journal?.qaReportId)throw new ApiError(409,'RECOVERY_REQUIRED',
        '缺陷已登记，未取得独立验证结论，待核对原报障和费用后交回',journal.qaReportId)
      if(local.awf)local.awf.validUntil=0
      terminal = {type:'fail',retryable:false,reason:(timeout.aborted?'适配器执行超时':'适配器执行失败或未交付有效结果')+
        '，请核对原工作区、子进程和外部作业结果'}
    } finally {
      draining=true
      clearTimeout(meterTimer)
      await reading
      let final
      try{
        if(meter&&journal)final=await closeMeter(meter,journal,terminal)
      }finally{
        clearTimeout(renewal)
        clearTimeout(watchdog)
        controller.abort()
        await serial
      }
      if(!meter&&started&&journal)await seal(journal,terminal)
      if(meter&&final){
        // Only a verified final meter statement can cross this particular
        // denial. No ordinary progress, adapter output or renewal is sent.
        const closing=restricted(serialError)&&!meterFault&&journal?.canCloseAssistance(run,ticket.run)&&
          run.workId===ticket.item.id&&run.workRevision===ticket.item.revision&&run.metered&&!run.settledAt
        // After an interrupted QA report, recover the original lease and
        // bind the provider's final statement to that issue before writing.
        if(!lost&&!paused&&!signal.aborted&&(!serialError||closing)&&!journal?.qaReportId){
          await write('report_progress',{progress:run.step==='assist'?'协助已停止，已核实本轮最终费用':'已核实本轮最终费用',...final})
          if(!matchesSettlement(run,final))throw pendingCost(run.id)
          if(!paused&&(atLimit||final.cost>=Math.min(meter.row.job.maxCost,run.maxCost??Infinity))){
            atLimit=true
            if(closing)throw new ApiError(409,'RECOVERY_REQUIRED','协助已达到费用上限，保留现场等待核对',claimId)
            await write('report_failure',{retryable:false,reason:'已达到本机作业硬上限，保留现场等待核对'})
            paused=true
          }
        }
      }
    }
    if(paused)return
    if(meterFault)throw meterFault
    if(serialError)throw serialError
    if(lost||signal.aborted)throw new ApiError(409,'LEASE_ENDED','执行权已中止，请按原操作核对',claimId)
    await submit(terminal)
  }
  async function submit(terminal:Json){
    // Terminal transitions follow actual process exit and all prior heartbeats.
    signal.throwIfAborted()
    checkLease()
    if(run.metered&&!run.settledAt)throw pendingCost(run.id)
    const validation=terminal.command==='workflow.review'&&basis?.workflow?.external?await currentContext():basis
    const sealed=journal&&(started||recovered)?await journal.verify(terminal,validation,!!recovered):undefined
    const notice=sealed?.notice
    // Seal the result before attempting the last timing update, including
    // maintenance. A lost progress reply must not discard a finished check.
    if(sealed?.activeMs&&sealed.activeMs>(run.activeMs??0)){
      signal.throwIfAborted()
      const progress=terminal.type==='fail'?'本机执行中断，已保留现场':
        local.awf?.settings.routine?(terminal.command==='maintenance.complete'?'本期检查已通过，正在核对本地证据':'本期存在待确认事项，已保留检查依据'):
        local.awf?.settings.incident?'已核实发布提交及告警来源':'本机执行已结束，正在核对本轮结果'
      await write('report_progress',{activeMs:sealed.activeMs,progress})
      if(paused)return
    }
    if(terminal.interruption){
      if(!notice||!run.orderId||!run.automatic||run.state!=='运行中'||paused||lost||serialError||meterFault||atLimit)
        throw new ApiError(409,'RECOVERY_REQUIRED','本轮执行依据或停止状态尚未核实，已保留现场',claimId)
      await confirmBase()
      await currentContext()
      signal.throwIfAborted()
      await write('report_failure',{category:'environment',...notice})
      return
    }
    if(local.profile&&terminal.type!=='fail')await confirmBase()
    if(terminal.improvement){
      const {improvement,...outcome}=terminal
      terminal=outcome
      if(journal&&!journal.suggested&&run.orderId){
        const next=await currentContext()
        const payload=suggestionFor(next,improvement)
        if(payload){
          signal.throwIfAborted()
          try{await write('suggest_improvement',{payload})}
          catch(error){
            if(!(error instanceof ApiError)||![400,409,422].includes(error.status)||
              ['IDEMPOTENCY_CONFLICT','OUTCOME_UNKNOWN','LEASE_ENDED','STALE_CONTEXT','RECOVERY_REQUIRED','LOCAL_STATE'].includes(error.code))throw error
          }
          if(paused)return
        }
      }
    }
    if(local.profile&&(terminal.type==='command'||terminal.rework||terminal.draft||recovered&&terminal.type!=='report')){
      const latest=await currentContext()
      // A sibling can advance the parent revision without changing these inputs.
      // Use the refreshed revision only for a question about this exact task.
      if(terminal.command==='decision.create' && run.kind==='task' && terminal.payload.task===run.workId &&
          terminal.payload.req===latest.requirement?.id && terminal.payload.revision<latest.requirement.revision &&
          (terminal.payload.revision===basis.requirement.revision||sealed&&run.step==='develop')){
        // After restart, basis is the fresh snapshot, not the one seen by
        // the adapter. The sealed result binds the original task and inputs.
        // Update the unsent envelope only. Never alter the sealed bytes.
        terminal={...terminal,payload:{...terminal.payload,revision:latest.requirement.revision}}
      }
    }
    signal.throwIfAborted()
    await send(terminal)
  }
  try {
    if(recovered){
      signal.throwIfAborted()
      if(verifiedMaterials)await reportRead(verifiedMaterials.files,verifiedMaterials)
      if(!paused)await submit(recovered)
    }else await execute()
  } catch(error) {
    // A sealed result has already run in the previous process.
    if (signal.aborted && !started && !recovered && !(error instanceof ApiError && error.operationId)) {
      throw new ApiError(0,'CLAIM_NOT_STARTED','已领取，停机前未启动适配器。请查原领取回执并核对运行',claimId)
    }
    if(runnerReplaced(error)||runner?.replaced)throw runner?.replaced??error
    // A changed wire contract is not a failure of the work itself. Do not
    // convert it to report_failure or attempt another command on this lease.
    if(error instanceof ApiError&&error.code==='WORKFLOW_PROTOCOL')throw error
    // A signal can arrive after submit's last read. Only the definitive
    // refusal of this sealed result permits a re-read. Never replay it,
    // borrow a newer revision or treat a failed lookup as permission.
    if(local.awf?.settings.incident&&error===serialError&&journal?.canReturnIncident(error,run)&&
       !lost&&!paused&&!signal.aborted&&!meter&&!meterFault&&!atLimit&&run.workId===ticket.item.id&&
       run.workRevision===ticket.item.revision){
      checkLease()
      await confirmBase()
      const {context}=await session.call('get_execution_context',{id:run.id,lease:ticket.lease,workId:run.workId})
      if(!newerIncident(basis,context,run)||!journal.canReturnIncident(error,run))throw error
      signal.throwIfAborted()
      if(runner?.replaced)throw runner.replaced
      await write('release_execution',{reason:incidentUpdated.message},randomUUID())
    // Only the specific server refusal leaves permission to decline. The
    // adapter has exited and the write queue has drained before this point.
    }else if(restricted(error)&&(!serialError||restricted(serialError))&&!lost&&!paused&&!signal.aborted&&!meterFault&&!atLimit&&
       run.kind==='task'&&run.action==='develop'&&run.step==='assist'&&run.state==='运行中'&&
       run.workId===ticket.item.id&&run.workRevision===ticket.item.revision&&journal?.canDecline(run,ticket.run)){
      // The declined response must never inherit an unsent answer's operation id.
      await write('resolve_assistance',{payload:assistanceRefusal(run)},randomUUID())
    }else{
      // Only a definite business rejection can release a slot. Unconfirmed
      // writes, expiry and takeover stay untouched.
      if (lost || paused || signal.aborted || recovered || run.metered&&!run.settledAt || !(error instanceof ApiError) || ![400,409,413,422].includes(error.status)
          || error.code.startsWith('METER_')
          || ['IDEMPOTENCY_CONFLICT','LEASE_ENDED','OUTCOME_UNKNOWN','STALE_CONTEXT','RECOVERY_REQUIRED','LOCAL_STATE'].includes(error.code)) throw error
      if(local.awf?.settings.incident&&error===incidentUpdated){
        await write('release_execution',{reason:error.message})
      }else{
        const replacement=error===unread&&!started&&!meter&&!meterFault&&!serialError&&!timeout.aborted&&
          journal?.canReportUnread(run,basis.contentId)
        await write('report_failure',{retryable:false,...(error.code==='MATERIAL_MISSING'&&{category:'approval'}),
          ...(replacement&&{unreadMaterials:{contentId:basis.contentId,notStarted:true,effects:'none',
            ...(unread?.materialPosition&&{position:unread.materialPosition})}}),
          reason:['CONTEXT_CHANGED','MATERIAL_MISSING'].includes(error.code) ? error.message :
          '工作项请求被拒绝（HTTP '+error.status+'），请核对当前修订、权限和本轮产物'})
      }
    }
  }
  return {id:run.id,state:run.state,workId:run.workId,round:run.round,workspace,
    ...(run.outcome==='驳回'&&{outcome:run.outcome}),
    ...(run.transient&&{cause:run.transient.cause,evidence:run.transient.evidence,retryAt:run.retryAt||null,alternate:run.alternate===true}),
    ...(run.cost!=null || run.maxCost!=null ? {cost:run.cost ?? null,costUnit:run.costUnit,maxCost:run.maxCost ?? null} : {})}
}
export function filters(env = process.env) {
  const requested = env.DEVFLOW_ACTIONS?.split(',').map(a=>a.trim()) ?? [...actions]
  if (!requested.length || !requested.every(a=>actions.some(k=>k===a))) throw new ApiError(400,'CONFIG','请核对 DEVFLOW_ACTIONS')
  return [...new Set(requested)]
}
type Runner = ReturnType<Session['runner']>
function requirePreflight(local:Local,claimId?:string){
  if(local.awf&&!(Date.now()<local.awf.validUntil)){
    if(claimId)throw new ApiError(409,'RECOVERY_REQUIRED','启动前体检已到期，已保留原领取，请重新核对',claimId)
    throw new ApiError(409,'PREFLIGHT_EXPIRED','取活前体检已到期，请重新核对')
  }
}
function permittedRun(profile:Local['profile'],allowed:string[],run:Json){
  // In particular, a developer and a coordinator can both offer 'assist',
  // but only the one matching this specific request may resume it.
  return allowed.includes(run.action)&&(!profile||!!pickupProfile(profile,[run.action])?.steps.includes(run.step))
}
// Keep a bounded turn for heartbeats, decisions, delivery lookups and idle
// inspection. A server timeout completes the read, never a claim attempt.
async function waitForTarget(session:Session,input:Json,principal:string,signal:AbortSignal,until?:number):Promise<DispatchTarget|undefined>{
  const remaining=until===undefined?20_000:Math.min(20_000,until-Date.now())
  if(remaining<1000){
    if(remaining>0)await sleep(remaining,undefined,{signal})
    return
  }
  const notice=await session.call('wait_for_dispatch',{...input,timeoutSeconds:Math.floor(remaining/1000)},signal)
  signal.throwIfAborted()
  if(!principal||notice?.principal!==principal)throw new ApiError(403,'FORBIDDEN','派工身份已变化，请重新核对当前委托')
  if(notice.type==='timeout')return
  const target=dispatchTarget.safeParse(notice.dispatch)
  if(notice.type!=='dispatch'||!target.success||notice.dispatch.id!==target.data.id||!input.actions.includes(target.data.action))
    throw new ApiError(409,'DISPATCH_INVALID','未收到符合当前职责的派工目标')
  return notice.dispatch
}
// A different worker may already have been offered the head of the queue.
// Neither its availability nor its priority belongs to our pushed target.
async function inspectTarget(session:Session,profile:NonNullable<Local['profile']>,allowed:string[],target:InspectionTarget,offer:DispatchTarget){
  let cursor=0,first:Json|undefined
  for(;;){
    const page=await inspectionPage(session,profile,allowed,target,cursor)
    first??=page
    const row=page.items.find((entry:Json)=>entry.kind===offer.kind&&entry.id===offer.id&&entry.action===offer.action&&entry.revision===offer.revision)
    if(row||page.nextCursor==null||page.instanceRequired){
      const incident=profile.steps.length===1&&profile.steps[0]==='maintain'&&!profile.routine&&
        ['incident-reader','incident-codex','incident-claude'].includes(profile.client??'')&&row?.step==='maintain'
      return {available:row?.claimable===true,page:page.instanceRequired?page:first,urgent:row?.urgent===undefined?incident:row.urgent===true}
    }
    cursor=page.nextCursor
  }
}
export async function runOnce(session:Session, local:Local, requested:string[], signal:AbortSignal, runner?:Runner,
    recoveryOnly:boolean|'reconcile'=false,admitted?:(allowed:string[],profile:Local['profile'],info?:Json)=>Promise<Runner|undefined>,
    onPolicy?:(conflict?:ApiError)=>Promise<void>,onInspection?:(target:InspectionTarget,emptyPage?:Json)=>void,dispatchOnly=false) {
  signal.throwIfAborted()
  if(!recoveryOnly)await local.awf?.refresh()
  const maintenance=local.awf?.settings.incident??local.awf?.settings.routine
  if(maintenance)requested=requested.filter(a=>a==='maintain')
  const selected=pickupActions(local.profile,requested)
  const view=await session.call('get_project_context',{includeRuns:false,includeBaseSkills:false,decisionActions:selected})
  const {policy,agent,decisions,project}=view
  if(local.awf?.project&&project.id!==local.awf.project)throw new ApiError(409,'WORKSPACE_SCOPE','当前服务返回的项目与本机登记不一致')
  const conflict=protocolConflict(policy,session)
  await onPolicy?.(conflict)
  if(conflict){
    if(local.awf)return lookupHeldJob(session,local.awf,view,conflict)
    throw conflict
  }
  if(local.awf)checkMaintenance(local.awf.settings,project.id,agent.id)
  if(local.awf?.meter)checkMeterScope(local.awf.meter,project.id,agent.id)
  if (policy.mode !== 'auto' || policy.paused) {
    await withdraw(local.awf?.settings.capacity,signal)
    if(recoveryOnly)throw new ApiError(409,'RECOVERY_REQUIRED','项目未启用自动执行或已暂停，现场已保留')
    return null
  }
  const scopeFor=(v:Json,actions=requested)=>pickupScope(local.profile,actions.filter(a=>v.agent.capabilities.includes(a)),
    local.awf?supportsPreviewRestore(v.policy):undefined)
  let scope=scopeFor(view)
  const authorizeProfile=async(current:Json,run:Json,operationId:string)=>{
    scope=scopeFor(current,scope.actions)
    if(current.policy?.mode!=='auto'||current.policy.paused||!scope.profile||!permittedRun(scope.profile,scope.actions,run))
      throw new ApiError(409,'RECOVERY_REQUIRED','原作业职责或策略已变化，已保留原回执和工作区',operationId)
    const resume=pickupScope({...scope.profile,steps:[run.step]},scope.actions)
    await checkProfile(session,current,resume.profile,local.awf)
  }
  signal.throwIfAborted()
  if(recoveryOnly&&local.awf&&!await hasJournal(local.awf))return null
  const journal=local.awf ? await openJournal(local.awf,project.id,agent.id) : undefined
  let slot:Reservation|undefined
  let failure:unknown
  try{
    // A narrower launch configuration may still look up a previous receipt.
    // It never authorizes new work or resubmission outside the current scope.
    const recovering=journal?.pending
    const prior=await journal?.recover(session,signal,!!recoveryOnly,recoveryOnly==='reconcile'||!scope.actions.length,authorizeProfile)
    if(!prior&&journal?.recovery)return journal.recovery
    // The journal can have gained an intent since the outer status check.
    // A confirmed empty receipt ends this pass, even for a direct runOnce.
    if(!prior&&(recoveryOnly||recovering)){
      if(journal?.pending&&!scope.actions.length)throw new ApiError(409,'RECOVERY_REQUIRED','已核对原操作，当前职责不能继续该作业')
      return null
    }
    // Recovery may have refreshed the machine after looking up the receipt.
    const {actions:allowed,profile}=prior?pickupScope(local.profile,scope.actions,!!scope.profile?.previewRestore):scope
    if(prior&&(!profile||!permittedRun(profile,allowed,prior.ticket.run)))
      throw new ApiError(409,'RECOVERY_REQUIRED','原作业职责已变化，已保留原回执和工作区',prior.claimId)
    if(!allowed.length||local.profile&&!profile){
      await withdraw(local.awf?.settings.capacity,signal)
      if(local.profile)throw new ApiError(409,'NO_PICKUP_STEPS',noPickupSteps)
      return null
    }
    const info=prior?undefined:await checkProfile(session,view,profile,local.awf)
    const listening=dispatchOnly&&!prior&&!recoveryOnly
    if(listening&&(policy.protocol!==WORKFLOW_PROTOCOL||policy.features?.dispatch!==true))
      throw new ApiError(409,'WORKFLOW_PROTOCOL','当前项目未开放 awf/1 主动派工，请核对接入版本和授权，或设 DEVFLOW_DISPATCH=0 后按原方式运行')
    if(!prior?.terminal&&local.awf)await bindClientHome(local.awf,project.id,false)
    if(!recoveryOnly&&admitted)runner=await admitted(allowed,profile,info)
    if(!recoveryOnly&&!maintenance)await consumeDecisions(session,decisions,signal)
    const workspace=prior?.workspace ?? 'job-'+randomUUID()
    const instance=prior?undefined:runner?.claimInstance
    // Read the live getter again after a slow inspection or pool handover.
    // A replacement, expired preflight or lost registration invalidates this
    // attempt, never its predecessor's receipt or an already leased ticket.
    const validate=()=>{
      signal.throwIfAborted()
      if(prior)return
      requirePreflight(local)
      if(runner?.claimInstance!==instance)throw new ApiError(409,'RUNNER_REPLACED','本轮执行端实例已变化，停止原实例取活')
    }
    const target:InspectionTarget={workspace,validate,...(info?.features?.inspectAllocation===true&&instance&&{instance})}
    const capacity=local.awf?.settings.capacity
    const pickup={actions:allowed,workspace,...(profile&&{profile}),...(instance&&{instance})}
    let dispatch:DispatchTarget|undefined
    if(listening){
      validate()
      dispatch=await waitForTarget(session,pickup,agent.id,signal,local.awf?.validUntil)
      if(!dispatch){
        if(profile)onInspection?.(target)
        await withdraw(capacity,signal)
        return null
      }
      validate()
    }
    // Idle polls need no operation. If another worker wins between inspection
    // and pickup, a negotiated empty receipt lets this journal settle by ID.
    let urgent:boolean|undefined
    let keepEmptyReceipt=false
    if(!prior&&profile){
      const inspectAllocation=info?.features?.inspectAllocation===true
      const inspection=!(capacity||journal&&inspectAllocation)?undefined:dispatch?
        await inspectTarget(session,profile,allowed,target,dispatch):await inspectQueue(session,profile,allowed,signal,target)
      if(!instance&&inspection?.page?.instanceRequired===true)throw new ApiError(409,'RUNNER_NOT_READY','请由已登记的常驻实例领取')
      onInspection?.(target,inspection&&!inspection.available?inspection.page??undefined:undefined)
      if(inspection&&!inspection.available){await withdraw(capacity,signal);return null}
      keepEmptyReceipt=!!journal&&inspection?.available===true&&inspectAllocation&&supportsEmptyClaimReceipt(info)
      urgent=inspection?.urgent
    }
    if(!prior?.terminal&&local.awf&&capacity){
      if(!profile)throw new ApiError(409,'NO_PICKUP_STEPS',noPickupSteps)
      slot=await reserve(capacity,project.id,local.awf.settings.profile.worker,signal,!!runner,local.awf.platform,undefined,urgent)
    }
    const claimId=prior?.claimId ?? randomUUID()
    const input={...pickup,...(dispatch&&{dispatch}),...(keepEmptyReceipt&&{keepEmptyReceipt:true})}
    validate()
    let ticket=prior?.ticket
    if(!prior){
      journal?.begin(workspace,claimId)
      try{ticket=journal?await journal.write(session,'claim_next',input,claimId):await session.write('claim_next',input,claimId)}
      catch(error){
        if(dispatch&&error instanceof ApiError&&error.status===409&&error.code==='DISPATCH_STALE'&&
            (!error.operationId||error.operationId===claimId))return null
        throw error
      }
    }
    if(!ticket)return null
    if(dispatch&&!journal)checkDispatchClaim(dispatch,ticket,agent.id,workspace,claimId)
    if(!permittedRun(profile,allowed,ticket.run))
      throw new ApiError(409,'RECOVERY_REQUIRED','原作业职责已变化，请核对领取结果',claimId)
    if(slot&&journal&&!await slot.resources(ticket.run.resources??[],ticket.run.conflicts??[],policy.orderLimits?.exclusive)){
      const run=await journal.write(session,'release_execution',{id:ticket.run.id,revision:ticket.run.revision,lease:ticket.lease,
        reason:'本轮资源需等待独占或协调，未启动外部作业'})
      if(ticket.run.metered)await journal.recover(session,signal)
      return {id:run.id,state:run.state,workId:run.workId,round:run.round,workspace}
    }
    const result=await job(session,ticket,local,workspace,signal,claimId,journal,slot,runner,prior?.terminal,prior?.verifiedMaterials)
    return slot?{...result,capacityWaitMs:slot.waitMs}:result
  }catch(error){
    // Include interruptions during receipt lookup and admission, before job().
    failure=signal.aborted&&journal&&!runnerReplaced(error)?journal.shutdownError(error):error
    throw failure
  }
  finally{
    try{try{await slot?.release()}finally{await journal?.close()}}
    catch(error){
      // The lookup key takes precedence over a concurrent cleanup failure.
      if(!(failure instanceof ApiError&&failure.operationId)&&!runnerReplaced(failure))throw error
    }
  }
}
export async function loop(session:Session, local:Local, options:{ signal:AbortSignal, once:boolean, actions:string[], pollMs:number,dispatch?:boolean,
    emit:(row:Json)=>void }) {
  const {signal,once,actions,pollMs,emit} = options
  const dispatchOnly=!once&&options.dispatch===true
  let runner:Runner|undefined,runnerSignal:AbortController|undefined,registered=''
  async function updateRunner(profile:Local['profile']){
    if(once||!profile||!session.runner)return
    const key=JSON.stringify(profile)
    if(key===registered)return
    cursor=null
    lastInspection=0
    lastStatus=''
    // Instance identity includes the immutable profile, including its Git
    // base. Preserve the platform's per-worker cursor across fresh instances.
    if(runner){await runner.prepare('stopped');runnerSignal?.abort();runner=undefined;registered=''}
    signal.throwIfAborted()
    runnerSignal=new AbortController()
    runner=session.runner(structuredClone(profile),AbortSignal.any([signal,runnerSignal.signal]))
    registered=key
  }
  const deliveries=local.awf?.delivery&&!once&&actions.includes('plan')?deliveryPump(session,local.awf,signal):undefined
  async function checkDeliveries(lookupsOnly=false){
    if(!deliveries||signal.aborted)return
    try{
      const receipt=await deliveries(lookupsOnly)
      // Provider observations stay private. Emit only the lookup references.
      if(receipt&&'operationId' in receipt)emit({runId:receipt.runId,action:receipt.action,
        operationId:receipt.operationId,outcome:receipt.outcome})
      else if(receipt&&'state' in receipt)emit({runId:receipt.runId,delivery:receipt.state})
    }catch(error){
      if(signal.aborted||error instanceof ApiError&&[401,403].includes(error.status))throw error
      if(error instanceof ApiError)emit({code:error.code,status:error.status,operationId:error.operationId})
      else emit({code:'DELIVERY_BLOCKED',status:409})
    }
  }
  let idle=0, lastSeen=0, lastInspection=0, lastStatus='', lastHeld=''
  let cursor:number|null=null
  async function leaveQueue(){
    try{await withdraw(local.awf?.settings.capacity,signal)}
    catch{emit({code:'CAPACITY_CLEANUP_PENDING',status:409})}
  }
  function reportResult(row:Json){
    const key=row.held?JSON.stringify(row):''
    if(!key||key!==lastHeld)emit(row)
    lastHeld=key
  }
  async function heartbeat(){
    if(Date.now()-lastSeen<60000)return
    await session.write('client_heartbeat',{mode:once?'scheduled':'daemon'})
    lastSeen=Date.now()
  }
  function retireRunner(){
    runnerSignal?.abort();runner=undefined;registered=''
  }
  async function onPolicy(conflict?:ApiError){
    if(conflict)retireRunner()
    else if(!local.profile)await heartbeat()
  }
  try{while (!signal.aborted) {
    try {
      // A refresh may itself wait for a client or a tool. Do not advertise
      // an expired capability while probing it again.
      if(local.awf&&local.awf.validUntil<=Date.now())await runner?.prepare('blocked',local.awf.blockReason??'expired')
      try{await local.awf?.refresh()}
      catch(error){
        // A client login or build dependency may be unavailable while an
        // already started external operation still needs a read-only lookup.
        await leaveQueue()
        await runner?.prepare('blocked',local.awf?.blockReason??'config')
        await checkDeliveries(true)
        if(local.awf&&(await inspectJob(local.awf.settings,local.awf.project,local.awf.platform)).pending){
          const prior=await runOnce(session,local,actions,signal,runner,'reconcile',undefined,onPolicy)
          if(prior)reportResult(prior)
        }
        throw error
      }
      const recovering=local.awf&&(await inspectJob(local.awf.settings,local.awf.project,local.awf.platform)).pending
      if(recovering)await runner?.prepare('blocked','reconcile')
      let permitted:string[]=[]
      let advertised:Local['profile']
      let inspection:InspectionTarget|undefined
      let idlePage:Json|undefined
      const result = await runOnce(session,local,actions,signal,runner,!!recovering,async (allowed,profile,info)=>{
        permitted=allowed
        advertised=profile
        if(profile)await heartbeat()
        await updateRunner(profile)
        if(local.awf)runner?.preflight(local.awf,info)
        requirePreflight(local)
        await runner?.prepare('ready')
        requirePreflight(local)
        return runner
      },onPolicy,(target,page)=>{inspection=target;idlePage=page},dispatchOnly)
      const pending=local.awf&&(await inspectJob(local.awf.settings,local.awf.project,local.awf.platform)).pending
      const held=result&&'held' in result&&result.held
      // A failed launch or long-running client invalidates the last local
      // preflight. Recheck before advertising readiness or starting delivery.
      const expired=local.awf&&!(local.awf.validUntil>Date.now())
      // Reading materials may have triggered another preflight. Never attach
      // that deadline to the old profile when the set of capabilities changed.
      const changed=runner&&local.awf&&advertised&&JSON.stringify(pickupScope(local.awf.settings.profile,permitted,!!advertised.previewRestore).profile)!==registered
      const blocked=!!(pending||recovering||!permitted.length||held||expired||changed)
      if(blocked){
        // Recovery and read-only receipt lookup can return before reserve.
        // A former wait must not continue to win an unattended slot.
        await leaveQueue()
        await runner?.prepare('blocked',local.awf?.blockReason??(pending||recovering||held?'reconcile':expired?'expired':undefined))
      }else {
        if(local.awf)runner?.preflight(local.awf)
        await runner?.settled()
      }
      if(result)reportResult(result)
      if(result&&!held){idle=0;lastInspection=0;cursor=null;lastStatus=''}
      await checkDeliveries(blocked||!permitted.includes('plan'))
      // A single read per interval explains otherwise silent queues. Inspect only
      // after an empty poll, never call a model or infer a lease from this result.
      if(!blocked && !result && !once && advertised && inspection && (!local.awf||local.awf.validUntil>Date.now()) && Date.now()-lastInspection>=60000){
        const page:Json=!cursor&&idlePage?idlePage:await inspectionPage(session,advertised,permitted,inspection,cursor)
        lastInspection=Date.now()
        cursor=page.nextCursor
        const state=page.items?.length?JSON.stringify(page.items):''
        if(state!==lastStatus)emit({inspection:page.items})
        lastStatus=state
      }
      if (once) return
      if(result&&!held&&!pending)continue
      // The stream already waited. Resume listening after normal housekeeping
      // instead of adding the polling delay or issuing a targetless pickup.
      if(dispatchOnly&&!blocked){idle=0;continue}
    } catch(error) {
      if(signal.aborted||!(error instanceof ApiError)||error.code!=='CAPACITY_BUSY')await leaveQueue()
      if (signal.aborted) {
        // Preserve lookup keys for confirmed claims and unsettled writes.
        if (error instanceof ApiError && error.operationId) throw error
        return
      }
      const replaced=runner?.replaced??runnerReplaced(error)
      if(replaced){retireRunner();throw replaced}
      if (once || !(error instanceof ApiError) || error.status === 401) throw error
      // A plain adapter has no durable AWF journal. If the original-key
      // lookup in session.write failed, stop with its ID before another offer.
      if(dispatchOnly&&!local.awf&&error.operationId)throw error
      // A single paused run loses its lease. Keep polling unrelated work only
      // after a fresh read confirms that the delegation itself is still live.
      if (error.status === 403) await session.call('get_project_context',{includeRuns:false})
      if(error.code==='WORKFLOW_PROTOCOL'){
        // This instance would send the same unsupported profile even for
        // 'blocked'. Retire it locally and negotiate again on the next poll.
        retireRunner()
      }else if(local.profile){
        const reconcile=['RECOVERY_REQUIRED','METER_PENDING','OUTCOME_UNKNOWN'].includes(error.code)
        const expired=error.code==='PREFLIGHT_EXPIRED'||error.code==='RUNNER_NOT_READY'&&local.awf&&local.awf.validUntil<=Date.now()
        await runner?.prepare('blocked',local.awf?.blockReason??(reconcile?'reconcile':expired?'expired':undefined))
      }
      if(dispatchOnly||['RECOVERY_REQUIRED','CAPACITY_BUSY','WORKER_BUSY','METER_PENDING','NO_PICKUP_STEPS','WORKFLOW_PROTOCOL'].includes(error.code))await checkDeliveries(true)
      emit({code:error.code,status:error.status,...(['NO_PICKUP_STEPS','WORKFLOW_PROTOCOL','RUNNER_NOT_READY','PREFLIGHT_EXPIRED'].includes(error.code)&&{reason:error.message}),
        ...(error.code==='CAPACITY_BUSY'&&'capacity' in error&&{capacity:error.capacity}),
        ...(error.operationId && {operationId:error.operationId})})
    }
    const delay = Math.min(30000,pollMs * 2 ** Math.min(idle++,5))
    if(runner)await runner.wait(delay,local.awf?.validUntil)
    else await sleep(delay,undefined,{signal}).catch(()=>undefined)
  }}finally{
    try{await runner?.prepare('stopped')}
    catch(error){if(!runnerReplaced(error))emit({code:'RUNNER_STOP_PENDING',status:409})}
    finally{runnerSignal?.abort();await leaveQueue()}
  }
}
