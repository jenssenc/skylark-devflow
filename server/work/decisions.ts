import { fail, nextId, type Context } from '../core.ts'
import { decisionWorkBlocked, frozen, lastRuns, liveReason, policy, running, workKey, type Row, type Work } from '../automation/queue.ts'
import { policyForWork } from '../automation/limits.ts'
import { active, allow, blockers, canReceive, check, contentRevision, decisions, dependencies, ensure, instant, list, pm, record, refreshStage,
  required, requirement, revision, stamp, text, touchTask, type Decision, type Input, type Requirement, type Task } from './model.ts'
import { resume, suspend } from './tasks.ts'
import { reviewImpact } from './evidence.ts'
import { acknowledgeActorWork } from './notices.ts'

function affected(r: Requirement, ids: string[]) {
  const rows = r.tasks.filter(t => ids.includes(t.id))
  check(rows.length === ids.length, '关联任务必须同属当前需求')
  return rows
}
function create(ctx: Context, p: Input) {
  const r = requirement(ctx, p.req)
  contentRevision(r, p.revision)
  active(ctx, r)
  const first = text(p.task, '关联任务', 128)
  const ids = [...new Set([first, ...list(p.tasks, '关联任务')].filter(Boolean))]
  const tasks = affected(r, ids)
  allow(pm(ctx) || r.owner === ctx.actor.name || (tasks.length > 0 && tasks.every(t => t.owner === ctx.actor.name)), '仅负责人可为本项请求决定')
  ensure(tasks.every(t => t.state !== '已完成'), '已完成任务请先核对复验范围')
  const options = list(p.options, '候选方案', 12, 1000)
  check(options.length !== 1, '直接提问可留空，提供备选时请填写至少两个不同方案')
  check(p.informational === undefined || typeof p.informational === 'boolean', '等待范围无效')
  const informational = p.informational === true
  if (informational) check(!ids.length && !p.supersedes && ctx.actor.kind === 'human', '仅普通需求提问可不暂停开发')
  const supersedes = text(p.supersedes, '原决定编号', 128)
  if (supersedes) {
    allow(pm(ctx))
    ensure(decisions(ctx).some(d => d.id === supersedes && d.req === r.id && d.state === '已解决' && !d.supersededBy), '原决定不存在或已被替代')
    ensure(!decisions(ctx).some(d => d.supersedes === supersedes && d.state === '待决策'), '此决定已有待处理的改判请求')
  }
  const d: Decision = { ...stamp(ctx), req: r.id, task: ids[0] || '', tasks: ids, state: '待决策', revision: 1,
    ...(informational ? { informational } : {}), reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1, title: required(p.title, '决策问题', 256), options,
    reason: text(p.reason, '背景'), against: text(p.against, '反对意见'), evidence: text(p.evidence, '决策证据'),
    dueAt: instant(p.dueAt, '决策截止时间'), supersedes, id: nextId(ctx.data, 'D') }
  decisions(ctx).push(d)
  if (!tasks.length && !informational) {
    r.pendingDecisions ??= []
    r.pendingDecisions.push(d.id)
  }
  for (const t of tasks) {
    t.pendingDecisions ??= []
    t.pendingDecisions.push(d.id)
    suspend(t)
    touchTask(ctx, t)
  }
  refreshStage(r)
  record(ctx, r, 'decision.create', '提请决策 · ' + d.title, { id: d.id, revision: d.revision, tasks: ids, owner: r.owner })
  return d
}

// Answering a decision releases only the matching wait. Availability is not an
// acknowledgement by a client and cannot start work or clear another blocker.
function canContinue(ctx: Context, r: Requirement, t: Task, resolve: ReturnType<typeof policyForWork>, run?: Row) {
  if (r.hold || r.pendingDecisions?.length || t.pendingDecisions?.length || t.helper || t.state === '待协助' ||
      t.pendingImpact || dependencies(r, t).length || blockers(ctx, r, t).length) return false
  // A reservation can lose its owner before the first run. Once delivered,
  // the next action belongs to an independent verifier, not the developer.
  if (t.owner && ['待领取','进行中','待返工'].includes(t.state)) {
    const owner = ctx.data.members.find(m => m.name === t.owner)
    if (!owner) return false
    if (owner.kind !== 'agent'&&!canReceive(owner,'task.deliver')) return false
  }
  const work:Work={kind:'task',item:t,task:t,req:r}
  const limits=resolve(work)
  if(decisionWorkBlocked(ctx,work,limits))return false
  // A decision does not return an invalid lease. Keep it in the blocked
  // count until the execution owner or manager reconciles the run.
  return !run || (!frozen.includes(run.state) &&
    (run.state !== running || !liveReason(ctx,run,work,limits)))
}
// Validate each decision and its parent before releasing any of the waits.
function pending(ctx: Context, ref: Input) {
  const d = decisions(ctx).find(row => row.id === ref?.id)
  if (!d) fail(404, '未找到决定', 'NOT_FOUND')
  revision(d, ref.revision)
  ensure(d.state === '待决策', '决定已经处理')
  const r = requirement(ctx, d.req)
  active(ctx, r)
  ensure(d.scopeRevision === (r.scopeRevision ?? 1), '需求范围已变更，请刷新后核对')
  return { d, r, tasks: affected(r, d.tasks) }
}
function resolve(ctx: Context, p: Input, group: boolean) {
  allow(pm(ctx))
  const refs = group ? p.decisions : [p]
  check(Array.isArray(refs) && (!group || (refs.length >= 2 && refs.length <= 50)), '请选 2 至 50 条请求')
  const requests = refs.map(ref => pending(ctx, ref))
  const rows = requests.map(request => request.d)
  const ids = rows.map(d => d.id)
  const { d: primary, r: parent } = requests[0]
  if (group) {
    ensure(rows.every(d => !d.supersedes), '改判的请求需要单独核对')
    check(new Set(ids).size === ids.length, '不能重复选择请求')
    check(rows.every(d => d.title === primary.title && d.options.length === primary.options.length &&
      d.options.every(option => primary.options.includes(option))), '合并答复仅适用于问题和方案相同的请求')
  }
  const answer = required(p.answer, '所选方案', 1000)
  check(!primary.options.length || primary.options.includes(answer), '请从当前候选方案中选择')
  const rationale = group ? required(p.reason, '共同裁决理由') : text(p.reason, '裁决理由')
  const resolutionEvidence = text(p.evidence, '裁决依据')
  const review = text(p.review, '复看条件')
  let revised = new Set<Task>()
  if (primary.supersedes) {
    const previous = decisions(ctx).find(row => row.req === parent.id && row.id === primary.supersedes)
    ensure(previous && !previous.supersededBy, '原决定已变更')
    if (previous.answer !== answer) {
      const scope = primary.tasks.length && previous.tasks.length
        ? affected(parent, [...new Set([...primary.tasks, ...previous.tasks])]) : parent.tasks
      revised = reviewImpact(ctx, parent, scope, '产品改判 ' + previous.id + ' → ' + primary.id, true)
    }
    previous.supersededBy = primary.id
    previous.revision++
  }
  const waiting = (id: string) => !ids.includes(id)
  for (const { r, tasks } of requests) {
    r.pendingDecisions = (r.pendingDecisions ?? []).filter(waiting)
    for (const t of tasks) {
      t.pendingDecisions = (t.pendingDecisions ?? []).filter(waiting)
      resume(t)
      if (!revised.has(t)) touchTask(ctx, t)
      revised.add(t)
    }
  }
  // Emit only final results. A task waiting on two selected requests cannot
  // appear blocked on the first receipt and ready on the second.
  for (const { d, r } of requests) {
    Object.assign(d, { answer, rationale, resolutionEvidence, review, resolvedBy: ctx.actor.name, resolvedById: ctx.actor.id,
      resolvedAt: ctx.now, revision: d.revision + 1, state: '已解决', ...(group ? { grouped: ids } : {}) })
    refreshStage(r)
  }
  const latest = lastRuns(ctx)
  const limits=policyForWork(ctx,policy(ctx))
  const ready = new Set<string>(), blocked = new Set<string>()
  for (const { d, r, tasks } of requests) {
    const available: string[] = [], held: string[] = []
    for (const t of tasks.length || d.informational ? tasks : r.tasks.filter(t => t.state !== '已完成')) {
      if (canContinue(ctx, r, t, limits, latest.get(workKey('task',t.id)))) { available.push(t.id); ready.add(t.id) }
      else { held.push(t.id); blocked.add(t.id) }
    }
    Object.assign(d, { ready: available, blocked: held })
    acknowledgeActorWork(ctx, r)
    record(ctx, r, 'decision.resolve', '决定 · ' + d.title + ' · ' + answer,
      { id: d.id, revision: d.revision, tasks: d.tasks, ready: available, blocked: held, requester: d.by })
  }
  return group ? { decisions: rows, ready: [...ready], blocked: [...blocked] } : primary
}
export function handleDecision(ctx: Context, type: string, p: Input) {
  if (type === 'decision.create') return create(ctx, p)
  if (type === 'decision.resolveGroup' || type === 'decision.resolve') return resolve(ctx, p, type === 'decision.resolveGroup')
  fail(400, '未支持的决定操作', 'UNKNOWN_COMMAND')
}
