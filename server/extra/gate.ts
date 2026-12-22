import { createHash } from 'node:crypto'
import type { Context } from '../core.ts'
import { entity, invalid, strings, type Row } from './shared.ts'

export function planned(ctx: Context, version: Row): Row[] {
  return ctx.data.requirements.filter(r => r.version === version.name)
}
function accepted(req: Row) {
  const sign = req.acceptance
  if (req.state !== '已排期' || req.stage !== '已验收' || req.hold || req.pendingDecisions?.length) return false
  if (!sign?.by || sign.version !== req.version || sign.scopeRevision !== (req.scopeRevision ?? 1)) return false
  const tasks: Row[] = req.tasks ?? []
  if (!tasks.length || sign.tasks?.length !== tasks.length) return false
  return tasks.every(task => {
    const current = task.rounds?.at(-1)
    return current && sign.tasks.some((s: Row) => s.id === task.id && s.code === current.code &&
      s.build === current.build && s.round === current.round && s.tester === current.tester)
  })
}
function verified(req: Row, task: Row) {
  const d = task.rounds?.at(-1)
  if (task.state !== '已完成' || task.needsReview?.length || task.pendingDecisions?.length || task.helper ||
      d?.pass !== true || !d.by || !d.tester || !d.verdict || d.feedback?.length || d.round !== task.round ||
      !d.code || !d.build || !d.evidence || d.code !== task.code || d.build !== task.build || d.evidence !== task.evidence) return false

  // A delivery can survive a scope edit. Only the checks for the current
  // scope count, and different reviewers can cover different terms.
  const scope = req.scopeRevision ?? 1
  const last = d.checks?.at(-1)
  if (last?.pass !== true || last.scopeRevision !== scope || last.by !== d.tester || last.build !== d.build ||
      last.verdict !== d.verdict) return false
  const assigned = task.criteria?.length ? task.criteria : req.criteria ?? []
  const required = new Set<string>([...assigned, ...(d.extraCriteria ?? d.criteria ?? [])])
  if (!required.size) required.add('整体复核')
  for (const check of d.checks) {
    if (check.scopeRevision !== scope) continue
    if (check.pass !== true || check.build !== d.build || !check.by || !check.verdict ||
        check.by === d.by || check.by === task.owner || (check.byId && check.byId === d.byId)) return false
    for (const criterion of check.criteria ?? []) required.delete(criterion)
  }
  return required.size === 0
}
export function relevantBugs(ctx: Context, scope: Row[]): Row[] {
  const reqs = new Set(scope.map(r => r.id))
  const tasks = new Set(scope.flatMap(r => r.tasks?.map((t: Row) => t.id) ?? []))
  return ctx.data.bugs.filter(b => (!b.req && !b.task) || reqs.has(b.req) || tasks.has(b.task))
}
function missingSignatures(ctx: Context, v: Row): string[] {
  const required: string[] = v.signers ?? []
  const current = ctx.data.members.filter(m => m.kind === 'human' && v.confirmations?.some((c: Row) =>
    c.noteRevision === v.noteRevision && c.by === m.name && (!c.byId || c.byId === m.id)))
  if (required.length) return required.filter(name => !current.some(m => m.name === name))
  return current.some(m => m.role === 'release' || m.role === 'admin') ? [] : ['发布负责人']
}

// Compute from the locked project snapshot on both check and release. Never use
// client counts, a prior check result or the proposal's state as release approval.
export function gate(ctx: Context, version: Row, scope = planned(ctx, version)) {
  const ids = scope.map(r => r.id)
  const tasks: Row[] = scope.flatMap(r => r.tasks ?? [])
  const waiting = new Set(ctx.data.decisions.filter(d => d.state === '待决策').map(d => d.req))
  const pending = scope.filter(r => !accepted(r) || waiting.has(r.id)).map(r => r.id)
  const missing = scope.flatMap(r => r.tasks?.length
    ? r.tasks.filter((t: Row) => !verified(r, t)).map((t: Row) => t.id) : [r.id])
  const related = relevantBugs(ctx, scope)
  const blocked = related.filter(b => b.block && !['已关闭', '已撤销'].includes(b.state)).map(b => b.id)
  const unsigned = missingSignatures(ctx, version)
  const hasNotes = Boolean(version.note?.trim() && version.noteRevision > 0)
  const open = ['进行中', '待发布'].includes(version.state)
  function check(key: string, label: string, ok: boolean, detail: string, ids: string[] = []) {
    return { key, label, ok, detail, ids }
  }
  const checks = [
    check('scope', '发布范围', open && ids.length > 0, !open ? '版本已关闭或尚未开放' : ids.length ? '共 ' + ids.length + ' 条需求' : '没有已排期的需求', ids),
    check('acceptance', '产品验收', !!ids.length && !pending.length, pending.length ? '待验收或签收已失效 ' + pending.join('、') : ids.length ? '范围内需求均已验收' : '还没有需求', pending),
    check('evidence', '交付与独立验证', !!tasks.length && !missing.length, missing.length ? '缺少有效验证 ' + missing.join('、') : tasks.length ? '已核对 ' + tasks.length + ' 项交付' : '还没有交付记录', missing),
    check('bugs', '阻塞缺陷', !blocked.length, blocked.length ? '尚未解除 ' + blocked.join('、') : '没有未解除的阻塞', blocked),
    check('notes', '发布须知', hasNotes, hasNotes ? '当前修订 ' + version.noteRevision : '请填写发布须知'),
    check('confirmations', '须知确认', hasNotes && !unsigned.length, unsigned.length ? '等待确认 ' + unsigned.join('、') : hasNotes ? '已确认当前修订' : '请先填写须知'),
  ]
  const blockers = checks.filter(c => !c.ok).map(c => c.detail)
  const scopeRevision = createHash('sha256').update(JSON.stringify([
    version.id, version.revision, scope.map(r => [r.id, r.revision]),
    tasks.map(t => [t.id, t.revision]), related.map(b => [b.id, b.revision]),
  ])).digest('hex')
  return { ready: !blockers.length, checks, blockers, requirements: ids, scopeRevision, noteRevision: version.noteRevision }
}

export function preview(ctx: Context, version: Row, p: Row) {
  const scope = planned(ctx, version)
  const defer = strings(p.defer, '延期需求', 500)
  const replace = strings(p.replace, '替换方案的需求', 500)
  const executors = strings(p.addExecutors, '新增执行者')
  for (const id of [...defer, ...replace]) entity(scope, id, '版本内需求')
  if (replace.some(id => defer.includes(id))) invalid('同一条需求不能同时延期和替换')
  if (executors.some(name => !ctx.data.members.some(m => m.name === name))) invalid('执行者不在本项目')
  const proposed = scope.filter(r => !defer.includes(r.id)).map(r => replace.includes(r.id)
    ? { ...r, acceptance: null, tasks: (r.tasks ?? []).map((t: Row) => ({ ...t, state: '待测试' })) } : r)
  const actual = ctx.data.releases.filter(r => r.versionId === version.id)
  const rollback = p.rollback ? entity(ctx.data.releases, p.rollback, '回退目标') : null
  const dependencies = scope.flatMap(r => (r.tasks ?? []).flatMap((t: Row) => (t.dependsOn ?? [])
    .map((id: string) => ({ task: t.id, dependsOn: id }))))
  return {
    before: gate(ctx, version, scope), after: gate(ctx, version, proposed), defer, replace, executors, dependencies,
    actual: actual.map(r => ({ id: r.id, build: r.build, requirements: r.requirements })),
    rollback: rollback ? { build: rollback.build, requirements: rollback.requirements,
      removed: scope.filter(r => !rollback.requirements.includes(r.id)).map(r => r.id),
      restored: rollback.requirements.filter((id: string) => !scope.some(r => r.id === id)) } : null,
    unknown: ['实际构建包含的代码', '开关状态', '数据迁移兼容性', '回退可行性', '执行者可用工时'],
  }
}
