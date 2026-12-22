import type { Context } from '../core.ts'
import { allow, blockers, check, checkExecution, decisions, ensure, flag, human, instant, link, list, pm, refreshStage, required,
  stamp, text, touchTask, unblocked, type Delivery, type Input, type Requirement, type Task } from './model.ts'

export const criteria = (value: unknown) => list(value, '验收条款', 32, 4000)
const all = '整体复核'
const applicable = (r: Requirement, t: Task) => t.criteria?.length ? t.criteria : r.criteria ?? []
// New scope replaces inherited terms. Keep any additional checks promised in
// this build, even when the developer supplied them at delivery time only.
function reviewTerms(r: Requirement, t: Task, d: Delivery) {
  const current = [...new Set([...applicable(r, t), ...(d.extraCriteria ?? d.criteria ?? [])])]
  return current.length ? current : [all]
}

function current(t: Task, p: Input) {
  const d = t.rounds?.at(-1)
  ensure(d && t.code === d.code && t.build === d.build && d.evidence && d.evidence === t.evidence, '当前任务缺少有效交付')
  ensure((p.build === undefined || p.build === d.build) && (p.code === undefined || p.code === d.code) &&
    (p.round === undefined || p.round === d.round), '交付已变更，请核对最新构建和轮次', 'STALE_BUILD')
  return d
}

export function deliver(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(t.owner === ctx.actor.name, '仅任务执行人可提交交付')
  unblocked(r, t)
  ensure(['进行中', '待返工'].includes(t.state), '请先领取任务或核对返工状态')
  const code = required(p.code, '提交标识', 256)
  const terms = criteria(p.criteria)
  const assigned = applicable(r, t)
  check(!terms.length || assigned.every(term => terms.includes(term)), '交付不能遗漏任务的验收条款')
  const d: Delivery = { ...stamp(ctx), round: (t.rounds?.length ?? 0) + 1, code, build: text(p.build, '候选构建', 256) || code,
    reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1, evidence: required(p.evidence, '自测说明'),
    criteria: terms.length ? terms : [...assigned], extraCriteria: terms.filter(term => !assigned.includes(term)),
    preview: link(p.preview, '构建预览'), expiresAt: instant(p.expiresAt, '预览有效期'),
    environment: text(p.environment, '测试环境'), path: text(p.path, '操作路径'), device: text(p.device, '设备尺寸'),
    risk: text(p.risk, '遗留风险'), repo: text(p.repo, '仓库', 2048), checks: [] }
  t.rounds ??= []
  t.rounds.push(d)
  Object.assign(t, { state: '待联调', round: d.round, code, evidence: d.evidence, build: d.build, preview: d.preview, needsReview: [] })
}

export function verify(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(human(ctx, 'qa') || ctx.actor.kind === 'agent')
  unblocked(r, t)
  ensure(['待测试', '待联调'].includes(t.state), '任务尚未提测或已有验证结果')
  const d = current(t, p)
  allow(ctx.actor.name !== t.owner && ctx.actor.name !== d.by && ctx.actor.id !== d.byId, '请由独立测试人验证')
  const pass = flag(p.pass, '验证结果')
  const verdict = required(p.evidence, '验证证据')
  const pending = t.needsReview?.length ? t.needsReview : d.criteria?.length ? d.criteria : [all]
  const covered = p.criteria === undefined ? [...pending] : list(p.criteria, '验收条款', 64, 4000)
  check(covered.length && covered.every(c => pending.includes(c)), '请选择尚待验证的验收条款')
  const remaining = pending.filter(c => !covered.includes(c))
  d.checks ??= []
  d.checks.push({ ...stamp(ctx), pass, verdict, build: d.build, criteria: covered, scopeRevision: r.scopeRevision ?? 1 })
  t.needsReview = pass ? remaining : []
  if (pass && remaining.length) {
    t.state = '待测试'
  } else {
    Object.assign(d, { pass, verdict, tester: ctx.actor.name, testedAt: ctx.now })
    t.state = pass ? '已完成' : '待返工'
  }
}

// Invalidation keeps the submission and every prior verdict. A new check must
// cover affected terms before the round can support a new product signoff.
function markReview(ctx: Context, r: Requirement, t: Task, reason: string, selected?: string[]) {
  const d = t.rounds?.at(-1)
  if (!d || !['已完成', '待测试', '待联调'].includes(t.resumeState ?? t.state)) return
  const terms = selected?.length ? selected : reviewTerms(r, t, d)
  d.invalidations ??= []
  d.invalidations.push({ ...stamp(ctx), scopeRevision: r.scopeRevision ?? 1, reason, criteria: terms })
  t.needsReview = [...terms]
  if (t.resumeState) t.resumeState = '待测试'
  else t.state = '待测试'
}
// Follow explicit hard dependencies only. An unrelated sibling or a mere
// resource overlap is not sufficient evidence that a check is stale.
export function reviewImpact(ctx: Context, r: Requirement, sources: Task[], reason: string, includeSources = false) {
  const children = new Map<string, Task[]>()
  for (const t of r.tasks) {
    for (const id of t.dependsOn ?? []) {
      if (!children.has(id)) children.set(id, [])
      children.get(id)!.push(t)
    }
  }
  const affected = new Set(sources)
  for (const row of affected) {
    for (const child of children.get(row.id) ?? []) affected.add(child)
  }
  if (!includeSources) for (const source of sources) affected.delete(source)
  for (const t of affected) {
    markReview(ctx, r, t, reason)
    touchTask(ctx, t)
  }
  return affected
}
export function scopeChanged(ctx: Context, r: Requirement, reason: string) {
  delete r.acceptance
  r.scopeRevision = (r.scopeRevision ?? 1) + 1
  for (const t of r.tasks) {
    markReview(ctx, r, t, reason)
    touchTask(ctx, t)
  }
  for (const d of decisions(ctx)) {
    if (d.req === r.id && d.state === '待决策') {
      d.revision++
      d.scopeRevision = r.scopeRevision
      d.reqRevision = r.revision + 1
    }
  }
  refreshStage(r)
}
export function invalidate(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(human(ctx, 'pm', 'qa'))
  ensure(t.state === '已完成', '只能重新验证已完成任务')
  const d = current(t, p)
  const reason = required(p.reason, '复验原因')
  const selected = list(p.criteria, '复验条款', 64, 4000)
  const terms = [...new Set([...(d.criteria ?? []), ...applicable(r, t)])]
  check(selected.every(c => terms.includes(c)), '条款不在当前交付范围内')
  markReview(ctx, r, t, reason, selected)
  reviewImpact(ctx, r, [t], '前置任务 ' + t.id + ' 的交付需重新确认')
  delete r.acceptance
}
export function feedback(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(pm(ctx))
  checkExecution(ctx, t)
  ensure(['待联调', '待测试', '已完成'].includes(t.state), '当前无可退回的交付')
  const d = current(t, p)
  const item = { ...stamp(ctx), build: required(p.build, '构建标识', 256), reason: required(p.reason, '反馈说明'),
    path: required(p.path, '操作路径'), device: required(p.device, '设备尺寸'), criterion: required(p.criterion, '验收条款'),
    region: text(p.region, '问题区域') }
  d.feedback ??= []
  d.feedback.push(item)
  t.state = '待返工'
  t.needsReview = []
  reviewImpact(ctx, r, [t], '前置任务 ' + t.id + ' 的交付已被退回')
  delete r.acceptance
}

export function accept(ctx: Context, r: Requirement, p: Input) {
  allow(pm(ctx))
  unblocked(r)
  ensure(!decisions(ctx).some(d => d.req === r.id && d.state === '待决策'), '仍有待决策事项')
  ensure(!blockers(ctx, r).length, '仍有未解除的阻塞缺陷', 'BLOCKED')
  ensure(r.tasks.length, '请先拆分任务并提交独立验证证据')
  const tasks = r.tasks.map(t => {
    unblocked(r, t)
    ensure(t.state === '已完成' && !t.needsReview?.length, '仍有子任务未完成验证')
    const d = current(t, {})
    const last = d.checks?.at(-1)
    ensure(d.pass && d.verdict && d.tester && d.tester !== d.by && d.tester !== t.owner && t.evidence && d.code && d.build &&
      last?.pass && last.by === d.tester && last.build === d.build && last.scopeRevision === (r.scopeRevision ?? 1),
      '缺少有效的独立验证证据')
    return { id: t.id, code: d.code, build: d.build, round: d.round, tester: d.tester }
  })
  const acceptance = { ...stamp(ctx), version: r.version, tasks, revision: r.revision + 1,
    scopeRevision: r.scopeRevision ?? 1, evidence: text(p.evidence ?? p.note, '验收说明') }
  r.acceptances ??= []
  r.acceptances.push(acceptance)
  r.acceptance = acceptance
  r.stage = '已验收'
}
