import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { actions } from '../server/automation/contract.ts'
import { autoAttached } from '../server/automation/skill-match.ts'
import { ApiError, type Json } from './api.ts'
import { runAdapter, type Local } from './adapter.ts'
import type { Session } from './session.ts'
import { currentDecision } from './tools.ts'

// A receipt means this worker has received the answer. It is not a claim,
// progress milestone, or a statement that the adapter has implemented it.
async function consumeDecisions(session:Session, rows:Json[] | undefined, signal:AbortSignal) {
  for (const row of rows ?? []) {
    if (row.acknowledgedAt || !currentDecision(row)) continue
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
  ['decision.create','request_decision'], ['requirement.comment','comment_requirement'],
  ['skill.use','record_skill_use'],
])
async function job(session:Session, ticket:Json, local:Local, workspace:string, signal:AbortSignal, claimId:string) {
  let run = ticket.run
  let started = false
  const basis = ticket.context
  const changed = () => new ApiError(409,'CONTEXT_CHANGED','执行依据已变化，请核对当前任务和授权')
  // A heartbeat or progress receipt can advance the snapshot. A read must
  // never advance our write revision or replace the work the adapter saw.
  async function currentContext() {
    if (!basis?.contentId || !basis.snapshotId) throw changed()
    const {context} = await session.call('get_execution_context',{
      id:run.id, lease:ticket.lease, workId:run.workId, snapshotId:basis.snapshotId,
    })
    if (!context?.snapshotId || context.contentId!==basis.contentId || context.run?.id!==run.id ||
        context.run.revision!==run.revision || context.run.workId!==run.workId) throw changed()
    if (run.action==='develop' && (context.task?.id!==ticket.item.id || context.task.revision!==ticket.item.revision)) throw changed()
    return context
  }
  const controller = new AbortController()
  const timeout = AbortSignal.timeout(local.timeoutMs)
  const stop = AbortSignal.any([controller.signal,signal,timeout])
  let serial = Promise.resolve()
  let serialError: unknown
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let renewal: ReturnType<typeof setTimeout> | undefined
  let lost = false
  let paused = false
  // The adapter sees one immutable input. Carry forward only revisions caused
  // by this job's own acknowledged non-terminal commands, never a newer GET.
  const revisions = new Map<string,{initial:number, current:number}>()
  function schedule() {
    clearTimeout(renewal)
    clearTimeout(watchdog)
    if (stop.aborted) return
    const left = Date.parse(run.expiresAt) - Date.now()
    if (!(left > 0)) { lost = true; controller.abort(); return }
    watchdog = setTimeout(()=>{lost = true; controller.abort()},left)
    // Never overlap a heartbeat and a milestone. The server increments run.revision
    // for each write. Scale renewal interval proportionally to the lease window.
    renewal = setTimeout(()=>{
      if (stop.aborted) return
      void enqueue('renew_execution',{}).then(schedule,err=>{ serialError ??= err; lost = true; controller.abort() })
    },Math.max(250, Math.min(60000,Math.floor(left/3))))
  }
  async function write(name:string,p:Json) {
    // A renewal might already be queued behind the last progress report.
    if (paused) return
    if (lost || Date.parse(run.expiresAt) <= Date.now()) throw new ApiError(409,'LEASE_ENDED','执行权失效')
    // Stop local work immediately on a known threshold. Still send the full
    // reading using this lease, even if the policy changed during this job.
    if (name==='report_progress' && run.maxCost!=null && p.costUnit===run.costUnit && p.cost>=run.maxCost) {
      controller.abort()
    }
    const response = await session.write(name,{...p,id:run.id,revision:run.revision,lease:ticket.lease})
    run = response.run ?? response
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
  function enqueue(name:string,p:Json) {
    const next = serial.then(()=>write(name,p))
    serial = next.catch(err=>{ serialError ??= err })
    return next
  }
  async function send(event:Json) {
    const {type,...payload} = event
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
    let terminal: Json
    try {
      signal.throwIfAborted()
      const context = await session.call('get_work',{kind:run.kind,id:run.workId})
      for (const item of [context.item,context.requirement]) {
        if (item) revisions.set(item.id,{initial:item.revision,current:item.revision})
      }
      await consumeDecisions(session,context.decisions,stop)
      await enqueue('renew_execution',{})
      const execution = basis ? await currentContext() : undefined
      // Grants may change between reading a work item and renewing its lease.
      // Pass one copy of each current routed guide to the adapter.
      const {skills:matched,baseSkills, ...executionData}=execution ?? {}
      if(baseSkills)context.baseSkills=baseSkills
      if (execution && (matched || context.skills?.some(autoAttached))) {
        context.skills=[...(matched ?? []), ...(context.skills ?? []).filter((s:Json)=>!autoAttached(s))]
      }
      schedule()
      const input = { ...context, action:run.action, kind:run.kind, round:run.round, workspace,
        ...(execution && {context:executionData}),
        deadline:run.deadline, resources:run.resources, conflicts:run.conflicts,
        maxCost:run.maxCost ?? null,costUnit:run.costUnit ?? '',cost:run.cost ?? null }
      const materials=executionData.workflow?.materials
      if(local.profile && materials?.attachments?.length){
        const files=await session.readMaterials(materials,stop)
        materials.files=files
        await enqueue('report_progress',{progress:'已读取 '+files.length+' 份授权资料',
          next:files.map(file=>file.id+' '+file.sha256).join('\n').slice(0,1950)})
      }
      const serialized=JSON.stringify(input)
      if (hasPrivateKey(input) || serialized.includes(ticket.lease) || /dfa_[a-z0-9_-]{43}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(serialized)) {
        throw new ApiError(400,'PRIVATE_INPUT','执行输入包含私有字段，已停止传入适配器')
      }
      terminal = await runAdapter(local,workspace,input,stop,send,()=>{started=true})
    } catch(error) {
      if (paused) return
      if (lost && serialError) throw serialError
      if (lost || signal.aborted || (error instanceof ApiError && error.code !== 'ADAPTER_PROTOCOL')) throw error
      terminal = {type:'fail',retryable:false,reason:timeout.aborted ? '适配器执行超时，进程已停止，请核对工作区' :
        '适配器执行失败或未交付有效结果，进程已停止，请核对工作区'}
    } finally {
      clearTimeout(renewal)
      clearTimeout(watchdog)
      controller.abort()
      await serial
    }
    // Terminal transitions follow actual process exit and all prior heartbeats.
    if(local.profile&&(terminal.type==='command'||terminal.rework||terminal.draft)){
      const latest=await currentContext()
      // A sibling can advance the parent revision without changing these inputs.
      // Use the refreshed revision only for a question about this exact task.
      if(terminal.command==='decision.create' && run.kind==='task' && terminal.payload.task===run.workId &&
          terminal.payload.req===latest.requirement?.id && terminal.payload.revision===basis.requirement.revision){
        terminal.payload.revision=latest.requirement.revision
      }
    }
    await send(terminal)
  }
  try {
    await execute()
  } catch(error) {
    // A confirmed claim can outlive shutdown during preflight. Give the
    // caller the lookup key, but never obscure a later unsettled write.
    if (signal.aborted && !started && !(error instanceof ApiError && error.code==='OUTCOME_UNKNOWN')) {
      throw new ApiError(0,'CLAIM_NOT_STARTED','已领取，停机前未启动适配器。请查原领取回执并核对运行',claimId)
    }
    // A definite business rejection after local exit must not occupy a slot
    // until timeout. This failure report is guarded by the exact same lease
    // and run revision. Unconfirmed writes, expiry and takeover stay untouched.
    if (lost || signal.aborted || !(error instanceof ApiError) || ![400,403,409,413,422].includes(error.status)
        || ['IDEMPOTENCY_CONFLICT','LEASE_ENDED','OUTCOME_UNKNOWN','STALE_CONTEXT'].includes(error.code)) throw error
    await write('report_failure',{retryable:false,...(error.code==='MATERIAL_MISSING'&&{category:'approval'}),reason:['CONTEXT_CHANGED','MATERIAL_MISSING'].includes(error.code) ? error.message :
      '工作项请求被拒绝（HTTP '+error.status+'），请核对当前修订、权限和本轮产物'})
  }
  return {id:run.id,state:run.state,workId:run.workId,round:run.round,workspace,
    ...(run.cost!=null || run.maxCost!=null ? {cost:run.cost ?? null,costUnit:run.costUnit,maxCost:run.maxCost ?? null} : {})}
}
export function filters(env = process.env) {
  const requested = env.DEVFLOW_ACTIONS?.split(',').map(a=>a.trim()) ?? [...actions]
  if (!requested.length || !requested.every(a=>actions.some(k=>k===a))) throw new ApiError(400,'CONFIG','请核对 DEVFLOW_ACTIONS')
  return [...new Set(requested)]
}
type Runner = ReturnType<Session['runner']>
export async function runOnce(session:Session, local:Local, requested:string[], signal:AbortSignal, runner?:Runner) {
  signal.throwIfAborted()
  const {policy,agent,decisions} = await session.call('get_project_context',{includeRuns:false,includeBaseSkills:false,decisionActions:requested})
  if (policy.mode !== 'auto' || policy.paused) return null
  const allowed = requested.filter(a=>agent.capabilities.includes(a))
  if (!allowed.length) return null
  await consumeDecisions(session,decisions,signal)
  signal.throwIfAborted()
  const workspace = 'job-' + randomUUID()
  const claimId = randomUUID()
  const ticket = await session.write('claim_next',{actions:allowed,workspace,...(local.profile&&{profile:local.profile})},claimId)
  if (!ticket) return null
  await runner?.prepare('busy')
  return job(session,ticket,local,workspace,signal,claimId)
}
export async function loop(session:Session, local:Local, options:{ signal:AbortSignal, once:boolean, actions:string[], pollMs:number,
    emit:(row:Json)=>void }) {
  const {signal,once,actions,pollMs,emit} = options
  const runner=local.profile && !once ? session.runner?.(local.profile,signal) : undefined
  let idle=0, lastSeen=0, lastInspection=0, lastStatus=''
  let cursor:number|null=null
  while (!signal.aborted) {
    try {
      if (Date.now()-lastSeen >= 60000) {
        await session.write('client_heartbeat',{mode:once ? 'scheduled' : 'daemon'})
        lastSeen=Date.now()
      }
      await runner?.prepare()
      const result = await runOnce(session,local,actions,signal,runner)
      await runner?.settled()
      if (result) { emit(result); idle=0; lastInspection=0; cursor=null; lastStatus='' }
      // A single read per interval explains otherwise silent queues. Inspect only
      // after an empty poll, never call a model or infer a lease from this result.
      if(!result && !once && local.profile && Date.now()-lastInspection>=60000){
        lastInspection=Date.now()
        const page=await session.call('list_tasks',{inspection:{profile:local.profile,workspace:'inspection',actions,...(cursor!=null&&{cursor})}})
        cursor=page.nextCursor
        const state=page.items?.length?JSON.stringify(page.items):''
        if(state!==lastStatus)emit({inspection:page.items})
        lastStatus=state
      }
      if (once) return
      if (result) continue
    } catch(error) {
      if (signal.aborted) {
        // Preserve lookup keys for confirmed claims and unsettled writes.
        if (error instanceof ApiError && error.operationId) throw error
        return
      }
      if (once || !(error instanceof ApiError) || error.status === 401) throw error
      // A single paused run loses its lease. Keep polling unrelated work only
      // after a fresh read confirms that the delegation itself is still live.
      if (error.status === 403) await session.call('get_project_context',{includeRuns:false})
      if (local.profile) await runner?.prepare('blocked')
      emit({code:error.code,status:error.status,...(error.operationId && {operationId:error.operationId})})
    }
    const delay = Math.min(30000,pollMs * 2 ** Math.min(idle++,5))
    if(runner)await runner.wait(delay)
    else await sleep(delay,undefined,{signal}).catch(()=>undefined)
  }
}
