import { fail, nextId, type Context } from '../core.ts'
import { active, allow, blockers, check, decisions, dependencies, ensure, instant, list, pm, record, refreshStage,
  required, requirement, revision, stamp, text, touchTask, type Decision, type Input, type Requirement, type Task } from './model.ts'
import { resume, suspend } from './tasks.ts'
import { reviewImpact } from './evidence.ts'

function affected(r: Requirement, ids: string[]) {
  const rows = r.tasks.filter(t => ids.includes(t.id))
  check(rows.length === ids.length, '关联任务必须同属当前需求')
  return rows
}
function create(ctx: Context, p: Input) {
  const r = requirement(ctx, p.req)
  revision(r, p.revision)
  active(ctx, r)
  const first = text(p.task, '关联任务', 128)
  const ids = [...new Set([first, ...list(p.tasks, '关联任务')].filter(Boolean))]
  const tasks = affected(r, ids)
  allow(pm(ctx) || r.owner === ctx.actor.name || (tasks.length > 0 && tasks.every(t => t.owner === ctx.actor.name)), '仅负责人可为本项请求决定')
  ensure(tasks.every(t => t.state !== '已完成'), '已完成任务请先核对复验范围')
  const options = list(p.options, '候选方案', 12, 1000)
  check(options.length >= 2, '请提供至少两个不同的候选方案')
  const supersedes = text(p.supersedes, '原决定编号', 128)
  if (supersedes) {
    allow(pm(ctx))
    ensure(decisions(ctx).some(d => d.id === supersedes && d.req === r.id && d.state === '已解决' && !d.supersededBy), '原决定不存在或已被替代')
    ensure(!decisions(ctx).some(d => d.supersedes === supersedes && d.state === '待决策'), '此决定已有待处理的改判请求')
  }
  const d: Decision = { ...stamp(ctx), req: r.id, task: ids[0] || '', tasks: ids, state: '待决策', revision: 1,
    reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1, title: required(p.title, '决策问题', 256), options,
    reason: text(p.reason, '背景'), against: text(p.against, '反对意见'), evidence: text(p.evidence, '决策证据'),
    dueAt: instant(p.dueAt, '决策截止时间'), supersedes, id: nextId(ctx.data, 'D') }
  decisions(ctx).push(d)
  if (!tasks.length) {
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
function canContinue(ctx: Context, r: Requirement, t: Task) {
  return !r.hold && !r.pendingDecisions?.length && !t.pendingDecisions?.length && !t.helper && t.state !== '待协助' &&
    !dependencies(r, t).length && !blockers(ctx, r, t).length
}
function resolve(ctx: Context, p: Input) {
  allow(pm(ctx))
  const d = decisions(ctx).find(row => row.id === p.id)
  if (!d) fail(404, '未找到决定', 'NOT_FOUND')
  revision(d, p.revision)
  ensure(d.state === '待决策', '决定已经处理')
  const r = requirement(ctx, d.req)
  active(ctx, r)
  ensure(d.scopeRevision === (r.scopeRevision ?? 1), '需求范围已变更，请刷新后核对')
  const answer = required(p.answer, '所选方案', 1000)
  check(d.options.includes(answer), '请从当前候选方案中选择')
  const rationale = text(p.reason, '裁决理由')
  const resolutionEvidence = text(p.evidence, '裁决依据')
  const review = text(p.review, '复看条件')
  const tasks = affected(r, d.tasks)
  let revised = new Set<Task>()
  if (d.supersedes) {
    const previous = decisions(ctx).find(row => row.req === r.id && row.id === d.supersedes)
    ensure(previous && !previous.supersededBy, '原决定已变更')
    if (previous.answer !== answer) {
      const scope = d.tasks.length && previous.tasks.length
        ? affected(r, [...new Set([...d.tasks, ...previous.tasks])]) : r.tasks
      revised = reviewImpact(ctx, r, scope, '产品改判 ' + previous.id + ' → ' + d.id, true)
    }
    previous.supersededBy = d.id
    previous.revision++
  }
  r.pendingDecisions = (r.pendingDecisions ?? []).filter(id => id !== d.id)
  for (const t of tasks) {
    t.pendingDecisions = (t.pendingDecisions ?? []).filter(id => id !== d.id)
    resume(t)
    if (!revised.has(t)) touchTask(ctx, t)
  }
  const ready: string[] = [], blocked: string[] = []
  for (const t of tasks.length ? tasks : r.tasks.filter(t => t.state !== '已完成')) {
    if (canContinue(ctx, r, t)) ready.push(t.id)
    else blocked.push(t.id)
  }
  Object.assign(d, { answer, rationale, resolutionEvidence, review, resolvedBy: ctx.actor.name, resolvedById: ctx.actor.id, resolvedAt: ctx.now,
    ready, blocked, revision: d.revision + 1, state: '已解决' })
  refreshStage(r)
  record(ctx, r, 'decision.resolve', '决定 · ' + d.title + ' · ' + answer,
    { id: d.id, revision: d.revision, tasks: d.tasks, ready, blocked, requester: d.by })
  return d
}
export function handleDecision(ctx: Context, type: string, p: Input) {
  if (type === 'decision.create') return create(ctx, p)
  if (type === 'decision.resolve') return resolve(ctx, p)
  fail(400, '未支持的决定操作', 'UNKNOWN_COMMAND')
}
