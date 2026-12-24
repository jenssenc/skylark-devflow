import type { Context } from '../core.ts'
import { capacity } from './capacity.ts'
import { gate, planned, relevantBugs } from './gate.ts'
import { entity, invalid, optional, strings, type Row } from './shared.ts'

function manifest(r: Row) {
  const tasks: Row[] = (r.details ?? []).flatMap((req: Row) => req.tasks ?? [])
  return {
    id: r.id, version: r.version, build: r.build, requirements: r.requirements ?? [],
    flags: r.flags ?? '', migration: r.migration ?? '', rollbackEvidence: r.rollbackEvidence ?? '',
    time: r.time, visibleAt: r.visibleAt ?? null, audience: r.audience ?? '',
    commits: [...new Set([...tasks.map(t => t.delivery?.code ?? t.code), ...(r.bugs ?? []).map((b: Row) => b.fix?.code)].filter(Boolean))],
  }
}
function links(scope: Row[]) {
  return scope.flatMap(r => (r.tasks ?? []).flatMap((t: Row) => (t.dependsOn ?? [])
    .map((id: string) => ({ task: t.id as string, dependsOn: id }))))
}
function ids(items: string[]) { return items.length ? items.join('、') : '无' }
function dependencies(scope: Row[]) {
  if (scope.some(r => !r.tasks?.length || r.tasks.some((t: Row) => !Array.isArray(t.dependsOn)))) return '部分依赖未记录'
  return ids(links(scope).map(d => d.task + ' 依赖 ' + d.dependsOn))
}
function buildLabel(row?: ReturnType<typeof manifest>) {
  if (!row) return '未登记'
  return row.version + ' · ' + row.build + ' · 提交 ' + (row.commits.join('、') || '未知')
}
function retest(ctx: Context, scope: Row[], result: ReturnType<typeof gate>) {
  const missing = result.checks.find(c => c.key === 'evidence')!.ids
  const acceptance = result.checks.find(c => c.key === 'acceptance')!.ids
  const bugs = relevantBugs(ctx, scope).filter(b => !['已关闭','已撤销'].includes(b.state))
  // Product acceptance can require review while every task still has valid evidence.
  return [...new Set([...missing, ...acceptance, ...bugs.map(b => b.id)])]
}

export function preview(ctx: Context, version: Row, p: Row) {
  const scope = planned(ctx, version)
  const defer = strings(p.defer, '延期需求', 500)
  const replace = strings(p.replace, '替换方案的需求', 500)
  const executors = strings(p.addExecutors, '新增执行者')
  for (const id of [...defer, ...replace]) entity(scope, id, '版本内需求')
  if (replace.some(id => defer.includes(id))) invalid('同一条需求不能同时延期和替换')
  const deferred = new Set(defer), replaced = new Set(replace)
  const proposed = scope.filter(r => !deferred.has(r.id)).map(r => replaced.has(r.id)
    ? { ...r, acceptance: null, tasks: (r.tasks ?? []).map((t: Row) => ({ ...t, state: '待测试' })) } : r)
  const before = gate(ctx, version, scope), after = gate(ctx, version, proposed)
  const staffing = capacity(ctx, version, executors, deferred, replaced)
  const actual = ctx.data.releases.filter(r => r.versionId === version.id).map(manifest)
  const current = actual.find(r => r.id === version.release) ?? actual[0]
  const target = p.rollback ? entity(ctx.data.releases, p.rollback, '回退目标') : null
  const rollback = target ? {
    ...manifest(target), removed: before.requirements.filter(id => !target.requirements.includes(id)),
    restored: target.requirements.filter((id: string) => !before.requirements.includes(id)),
  } : null
  const comparison: {key: string, label: string, before: string, after: string, detail: string}[] = []
  const unknown = new Set<string>()
  function compare(key: string, label: string, left: string, right: string, detail: string) {
    comparison.push({ key, label, before: left, after: right, detail })
  }
  compare('scope', '计划范围', ids(before.requirements), ids(after.requirements),
    '延期 ' + ids(defer) + '，替换 ' + ids(replace) + (replace.length ? '，替换后需重新验收' : ''))
  compare('capacity', '并行任务', String(staffing.before), String(staffing.after),
    '保留未受影响的执行中任务，新增试配 ' + staffing.assignments.length + ' 项。每人只试配一项，不推算提前天数。')
  if (staffing.assignments.length) unknown.add('执行者可用工时')
  if (!current?.commits.length) unknown.add('当前构建的提交明细')
  const changingPlan = defer.length > 0 || replace.length > 0
  const build = rollback ? buildLabel(rollback) : changingPlan ? '调整后构建未登记' : buildLabel(current)
  if (changingPlan && !rollback) unknown.add('调整后的实际构建')
  if (rollback && !rollback.commits.length) unknown.add('回退目标的提交明细')
  compare('build', '实际构建', buildLabel(current), build,
    '提交来自发布归档的任务、修复明细。预演不产生构建。')
  const plannedDeps = dependencies(proposed)
  let dependencyDetail = '仅比较已记录的前置任务。'
  if (target) dependencyDetail += '回退目标依赖 ' + (target.details?.length ? dependencies(target.details) : '未知') + '。'
  compare('dependencies', '任务依赖', dependencies(scope), plannedDeps, dependencyDetail)
  if (plannedDeps.includes('未记录') || dependencyDetail.includes('未记录') || dependencyDetail.includes('未知')) unknown.add('未记录的任务依赖')

  // Keep simulated values separate from the archived release and rollback
  // target. Missing evidence on a target is never filled from another build.
  const simulated = {
    flags: optional(p.flags, '开关', 1000), migration: optional(p.migration, '迁移依据'),
    rollbackEvidence: optional(p.rollbackEvidence, '回退依据'),
  }
  let runtimeChanged = false
  for (const [key, label] of [['flags','开关状态'],['migration','迁移依据'],['rollbackEvidence','回退依据']] as const) {
    const left = current?.[key] || ''
    const right = simulated[key] || (rollback ? rollback[key] : changingPlan ? '' : left)
    const source = simulated[key] ? '本次试填' : rollback ? '回退目标登记' : '当前登记'
    if (!left) unknown.add('当前' + label)
    if (!right) unknown.add('预演' + label)
    if (key !== 'rollbackEvidence' && left !== right) runtimeChanged = true
    compare(key, label, left || '未知', right || '未知', !right ? '没有可用依据' : source + (left === right ? '，与当前登记一致' : left ? '，与当前登记不同' : '，原值未知'))
  }
  const prior = retest(ctx, scope, before), pending = retest(ctx, proposed, after)
  const retestReason = ['含尚未验证的交付、待验收或需复核的需求及未结缺陷']
  if (runtimeChanged) retestReason.push('开关或迁移条件不同，需核对受影响条款')
  if (rollback) retestReason.push('回退后需核对目标构建和当前环境')
  const affected = runtimeChanged || rollback ? rollback?.requirements ?? after.requirements : []
  compare('retest', '复测与复核', ids(prior), ids(pending) + (affected.length ? '，需核对 ' + ids(affected) : ''), retestReason.join('。'))
  if (rollback) {
    compare('rollback', '回退范围', ids(before.requirements), ids(rollback.requirements),
      '移除 ' + ids(rollback.removed) + '，恢复 ' + ids(rollback.restored) + '。按目标归档对照原计划，回退可行性需人工确认。')
    if (!current?.migration || !rollback.migration) unknown.add('跨构建迁移兼容性')
    if (!rollback.rollbackEvidence && !simulated.rollbackEvidence) unknown.add('回退目标的演练依据')
  }
  return { before, after, defer, replace, executors, dependencies: links(scope), actual, rollback,
    capacity: staffing, comparison, unknown: [...unknown] }
}
