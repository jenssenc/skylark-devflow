import { fail, nextId, type Context } from '../core.ts'
import { active, allow, check, dependencies, ensure, human, instant, list, member, pm, required, requirement,
  revision, saveTask, stamp, taskById, text, unblocked, type Input, type Requirement, type Task } from './model.ts'
import { criteria, deliver, feedback, invalidate, verify } from './evidence.ts'

function validateDependencies(r: Requirement, ids: string[], target?: string) {
  const rows = new Map(r.tasks.map(t => [t.id, t]))
  const seen = new Set<string>()
  const todo = [...ids]
  while (todo.length) {
    const id = todo.pop()!
    check(target !== id, '前置任务不可形成循环依赖')
    if (seen.has(id)) continue
    const t = rows.get(id)
    check(t, '前置任务须属于同一需求')
    seen.add(id)
    todo.push(...(t.dependsOn ?? []))
  }
}
function create(ctx: Context, p: Input) {
  const r = requirement(ctx, p.req)
  allow(pm(ctx) || r.owner === ctx.actor.name, '仅协调人或产品负责人可拆分任务')
  revision(r, p.revision)
  active(ctx, r)
  unblocked(r)
  const key = text(p.key, '拆分标识', 128)
  const title = required(p.title, '子任务名称', 256)
  const desc = text(p.desc, '验收说明')
  const end = required(p.end, '涉及端', 128)
  const owner = member(ctx, p.owner)
  allow(ctx.actor.kind === 'human' || !owner, '自动拆分不得指派他人')
  const dependsOn = list(p.dependsOn, '前置任务')
  validateDependencies(r, dependsOn)
  const terms = criteria(p.criteria)
  const resources = list(p.resources, '资源')
  const existing = key && r.tasks.find(t => t.key === key)
  if (existing) {
    ensure(existing.title === title && existing.desc === desc && existing.end === end &&
      (existing.assignedTo ?? '') === owner && existing.scopeRevision === (r.scopeRevision ?? 1) &&
      JSON.stringify(existing.assignedResources ?? []) === JSON.stringify(resources) &&
      JSON.stringify(existing.dependsOn) === JSON.stringify(dependsOn) && JSON.stringify(existing.criteria) === JSON.stringify(terms),
      '拆分标识已关联不同任务内容', 'SPLIT_CONFLICT')
    return existing
  }
  const assigned = ctx.data.members.find(m => m.name === owner)
  if (assigned) check(assigned.kind === 'agent'
    ? ctx.data.agents.some(a => a.id === assigned.id && a.capabilities?.includes('develop'))
    : ['dev', 'admin'].includes(assigned.role), '请指派给研发成员或开发执行端')
  const start = assigned?.kind === 'human' && dependsOn.every(id => r.tasks.some(t => t.id === id && t.state === '已完成'))
  const t: Task = { id: nextId(ctx.data, ctx.prefix), key, title, desc, end, owner, assignedTo: owner, state: start ? '进行中' : '待领取',
    revision: 1, updated: ctx.now, author: ctx.actor.name, reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1,
    criteria: terms, dependsOn, resources, assignedResources: [...resources], rounds: [], pendingDecisions: [],
    ...(start ? { claimedAt: ctx.now } : {}) }
  r.tasks.push(t)
  if (!r.ends.includes(end)) r.ends.push(end)
  return saveTask(ctx, r, t, 'task.create', '拆分子任务')
}
function claim(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(human(ctx, 'dev') || ctx.actor.kind === 'agent')
  unblocked(r, t)
  ensure(['待领取', '待返工'].includes(t.state) && (!t.owner || t.owner === ctx.actor.name),
    '任务已由其他成员领取或不再可领', 'CLAIM_CONFLICT')
  const resources = [...new Set([...(t.resources ?? []), ...list(p.resources, '资源')])]
  const resourceUntil = instant(p.resourceUntil, '预计占用截止时间')
  check(!resourceUntil || Date.parse(resourceUntil) > Date.parse(ctx.now), '占用截止时间须晚于当前时间')
  Object.assign(t, { owner: ctx.actor.name, claimedAt: ctx.now, state: '进行中', resources, resourceUntil })
}
export function suspend(t: Task) {
  if (t.state !== '待协助') t.resumeState = t.state
  t.state = '待协助'
}
export function resume(t: Task) {
  if (t.helper || t.pendingDecisions?.length || t.state !== '待协助') return
  t.state = t.resumeState ?? (t.owner ? '进行中' : '待领取')
  delete t.resumeState
}
function assist(ctx: Context, t: Task, p: Input) {
  allow(t.owner === ctx.actor.name)
  ensure(!t.helper && ['进行中', '待返工'].includes(t.resumeState ?? t.state), '当前任务不可再次发起协助')
  const helper = member(ctx, p.helper, '协作人')
  check(helper && helper !== ctx.actor.name, '请选择其他协作人')
  const reason = required(p.reason, '协助内容')
  suspend(t)
  t.assists ??= []
  t.assists.push({ ...stamp(ctx), helper, reason })
  Object.assign(t, { helper, reason })
}
function finishAssist(ctx: Context, t: Task, p: Input) {
  allow(pm(ctx) || t.owner === ctx.actor.name || t.helper === ctx.actor.name)
  ensure(t.state === '待协助' && t.helper, '当前没有可解除的协助请求')
  const result = text(p.reason, '协助结果')
  const entry = t.assists?.at(-1)
  if (entry) Object.assign(entry, { result, resolvedBy: ctx.actor.name, resolvedAt: ctx.now })
  delete t.helper
  delete t.reason
  resume(t)
}
export function handleTask(ctx: Context, type: string, p: Input) {
  if (type === 'task.create') return create(ctx, p)
  const { r, t } = taskById(ctx, p.id)
  revision(t, p.revision)
  active(ctx, r, type === 'task.feedback' || type === 'task.invalidate')
  let action: string
  switch (type) {
    case 'task.claim': claim(ctx, r, t, p); action = '领取任务'; break
    case 'task.assist': assist(ctx, t, p); action = '向 ' + t.helper + ' 请求协助'; break
    case 'task.resume': finishAssist(ctx, t, p); action = '解除协助请求'; break
    case 'task.deliver': deliver(ctx, r, t, p); action = '提交联调 · ' + t.code; break
    case 'task.integrate': {
      allow(human(ctx, 'dev', 'qa', 'pm') || ctx.actor.kind === 'agent')
      unblocked(r, t)
      ensure(t.state === '待联调' && t.rounds?.length, '任务尚未交付或已提测')
      const evidence = text(p.evidence, '联调说明')
      t.state = '待测试'
      action = '完成联调并提测' + (evidence ? ' · ' + evidence : '')
      break
    }
    case 'task.verify':
      verify(ctx, r, t, p)
      action = t.state === '已完成' ? '独立验证通过' : t.state === '待返工' ? '验证退回' : '部分条款验证通过'
      break
    case 'task.feedback': feedback(ctx, r, t, p); action = '预览反馈退回'; break
    case 'task.invalidate': invalidate(ctx, r, t, p); action = '要求复验'; break
    case 'task.dependencies': {
      allow(pm(ctx) || r.owner === ctx.actor.name)
      ensure((t.resumeState ?? t.state) === '待领取', '已经开工的任务不可更改前置关系')
      check(Array.isArray(p.dependsOn), '请提供前置任务列表')
      const ids = list(p.dependsOn, '前置任务')
      validateDependencies(r, ids, t.id)
      t.dependsOn = ids
      action = '调整前置任务，未完成 ' + dependencies(r, t).length + ' 项'
      break
    }
    default: return fail(400, '未支持的任务操作', 'UNKNOWN_COMMAND')
  }
  return saveTask(ctx, r, t, type, action)
}
