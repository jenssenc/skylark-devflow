import { activeAgent, inScope, policy } from '../automation/queue.ts'
import { permits, policyForWork } from '../automation/limits.ts'
import { singleScope } from '../../src/work/direct.ts'
import { fail, nextId, uid, type Context } from '../core.ts'
import { active, allow, check, checkOwnerChange, contentRevision, dependencies, ensure, human, list, member, noteTestSubmission, pm, required, requirement,
  revision, saveTask, stamp, taskById, text, unblocked, type Input, type Requirement, type Task } from './model.ts'
import { changeBasis, criteria, deliver, feedback, invalidate, verify } from './evidence.ts'
import { evidenceCurrent } from './basis.ts'
import { completeResources, declaration, negotiate, noteDeclaration, updateResources } from './resources.ts'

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
    const support=t.helper && t.assists?.at(-1)?.supportTask
    todo.push(...(t.dependsOn ?? []),...(support?[support]:[]))
  }
}
function splitParent(ctx: Context, p: Input) {
  const r = requirement(ctx, p.req)
  allow(pm(ctx) || r.owner === ctx.actor.name, '仅需求负责人或产品负责人可拆分任务')
  contentRevision(r, p.revision)
  active(ctx, r)
  unblocked(r)
  return r
}
function create(ctx: Context, r: Requirement, p: Input, batchSize?: number) {
  const key = text(p.key, '拆分标识', 128)
  const title = required(p.title, '子任务名称', 256)
  const desc = text(p.desc, '验收说明')
  const end = required(p.end, '涉及端', 128)
  allow(ctx.actor.kind === 'human' || !p.owner, '自动拆分不得指派他人')
  const owner = member(ctx, p.owner, '子任务负责人', 'develop')
  const dependsOn = list(p.dependsOn, '前置任务')
  validateDependencies(r, dependsOn)
  const terms = criteria(p.criteria)
  const { resources, worktree, resourceUntil } = declaration(ctx,p)
  const existing = key && r.tasks.find(t => t.key === key)
  if (existing) {
    ensure((existing.batchSize === undefined || existing.batchSize === batchSize) &&
      existing.title === title && existing.desc === desc && existing.end === end &&
      (existing.assignedTo ?? '') === owner && existing.scopeRevision === (r.scopeRevision ?? 1) &&
      (existing.assignedWorktree ?? '') === worktree && (existing.assignedUntil ?? '') === resourceUntil &&
      JSON.stringify(existing.assignedResources ?? []) === JSON.stringify(resources) &&
      JSON.stringify(existing.dependsOn) === JSON.stringify(dependsOn) && JSON.stringify(existing.criteria) === JSON.stringify(terms),
      '拆分标识已关联不同任务内容', 'SPLIT_CONFLICT')
    return existing
  }
  // The editor switches to a plain title for a single remaining line. An
  // earlier multi-line submission still owns the original key in this parent.
  if (key && !batchSize && ctx.actor.kind === 'human') {
    const first = r.tasks.find(t => t.key === key + ':0')
    ensure(!first || (!first.batchSize && !r.tasks.some(t => t.key === key + ':1')),
      '拆分标识已关联批量任务，请核对原计划', 'SPLIT_CONFLICT')
  }
  const assigned = ctx.data.members.find(m => m.name === owner)
  const start = assigned?.kind === 'human' && dependsOn.every(id => r.tasks.some(t => t.id === id && t.state === '已完成'))
  const t: Task = { id: nextId(ctx.data, ctx.prefix), key, title, desc, end, owner, assignedTo: owner, state: start ? '进行中' : '待领取',
    revision: 1, updated: ctx.now, author: ctx.actor.name, reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1,
    criteria: terms, dependsOn, resources, worktree, resourceUntil, assignedWorktree: worktree, assignedUntil: resourceUntil,
    assignedResources: [...resources], rounds: [], pendingDecisions: [],
    ...(batchSize ? { batchSize } : {}),
    ...(assigned ? { assignedToId: assigned.id } : {}),
    ...(start ? { claimedAt: ctx.now } : {}) }
  noteDeclaration(ctx,t,'拆分任务，声明工作范围')
  r.tasks.push(t)
  if (!r.ends.includes(end)) r.ends.push(end)
  return saveTask(ctx, r, t, 'task.create', '拆分子任务')
}
// A human needs an execution record only at submission. An external developer
// needs its ID when the lease starts, for progress, handoff and evidence.
export function directExecution(ctx: Context, r: Requirement) {
  active(ctx, r)
  unblocked(r)
  ensure(!r.tasks.length, '已有子任务，请按分工交付')
  if (ctx.actor.kind === 'agent') ensure(singleScope(r.ends), '涉及多个端，请先按分工拆分')
  allow(r.owner === ctx.actor.name && r.stage === '进行中', '请先领取本需求')
  const t: Task = {
    id: nextId(ctx.data, ctx.prefix), title: r.title, desc: '', end: r.ends[0] || '通用', direct: true,
    author: ctx.actor.name, owner: ctx.actor.name, state: ctx.actor.kind === 'agent' ? '待领取' : '进行中',
    claimedAt: r.claimedAt, revision: 1, updated: ctx.now, reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1,
    criteria: [], dependsOn: [], rounds: [], pendingDecisions: [],
  }
  r.tasks.push(t)
  return t
}
function claim(ctx: Context, r: Requirement, t: Task, p: Input) {
  unblocked(r, t)
  ensure(['待领取', '待返工'].includes(t.state) && (!t.owner || t.owner === ctx.actor.name),
    '任务已由其他成员领取或不再可领', 'CLAIM_CONFLICT')
  const scope = declaration(ctx, p, t, true)
  Object.assign(t, scope, { owner: ctx.actor.name, claimedAt: ctx.now, state: '进行中' })
  noteDeclaration(ctx,t,'领取任务，确认工作范围')
}
function handoffOwner(ctx: Context, t: Task) {
  allow(pm(ctx) || (ctx.actor.kind === 'human' && t.owner === ctx.actor.name), '仅本人或产品负责人可交回任务')
  checkOwnerChange(ctx, t)
  const state = t.state === '待协助' ? t.resumeState : t.state
  ensure(state === '待领取' || state === '进行中' || state === '待返工', '已交付或已完成的任务不能交回开发队列')
  const person = ctx.data.members.find(m => m.name === t.owner)
  ensure(t.owner && !person?.example, '无主任务或演示身份不可交回')
  const grant = ctx.data.agents.find(a => a.name === t.owner)
  if (person?.kind === 'human' && !grant) return person
  allow(pm(ctx), '仅产品负责人可解除预指派或交回已离开成员的任务')

  // A reservation is not an execution. A revoked or expired grant still
  // identifies the assignee even if its public membership is no longer listed.
  if (grant) {
    const { id } = grant
    ensure(typeof id === 'string' && id && grant.kind === 'agent' && !grant.example &&
      (!person || (person.kind === 'agent' && person.id === id)) &&
      t.assignedTo === t.owner && (!t.assignedToId || t.assignedToId === id), '无法核对原执行端的预指派身份')
    ensure(state === '待领取' && !t.claimedAt && !t.rounds?.length && !t.round && !t.code && !t.build &&
      !ctx.data.runs.some(run => run.workId === t.id && (!run.kind || run.kind === 'task')),
      '仅可解除首次领取前的预指派，已有执行记录请先核对运行', 'RUN_REVIEW_REQUIRED')
    return { id, name: t.owner }
  }
  // Members can leave after completion. A subsequent rejection reopens the
  // original task. Only its last server-stamped human delivery proves identity.
  const last = t.rounds?.at(-1)
  ensure(!person && state === '待返工' && last?.by === t.owner && last.byId && !last.issuedBy &&
    !ctx.data.agents.some(a => a.id === last.byId) && !ctx.data.members.some(m => m.id === last.byId),
    '无法核对已离开成员的原始交付身份')
  return { id: last.byId, name: last.by }
}
function handoff(ctx: Context, t: Task, p: Input) {
  const owner = handoffOwner(ctx, t)
  check(p.checked === true, '请核对工作区及未提交成果后确认交回')
  const reason = required(p.reason, '交回原因', 4000)
  const summary = required(p.summary, '接续摘要', 4000)
  const next = required(p.next, '下一步', 4000)
  const evidence = text(p.evidence, '交接证据', 4000)
  const risk = text(p.risk, '交接风险', 4000)
  const notes = [reason, summary, next, evidence, risk].join('\n')
  check(!/dfa_[A-Za-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(notes),
    '请移除凭据，只提交可共享的交接资料')
  // A human handoff is not an execution run. Reuse the project receipt shape
  // consumed by get_work so a future worker can pick up the original task.
  const handoffId = uid()
  ctx.data.handoffs.push({ ...stamp(ctx), id: handoffId, runId: '', kind: 'task', action: 'develop', checked: true,
    workId: t.id, workRevision: t.revision + 1, round: t.rounds?.length ?? 0,
    previousOwner: owner.name, fromOwner: owner.name, fromOwnerId: owner.id,
    reason, summary, next, evidence, risk })
  t.owner = ''
  delete t.claimedAt
  if (t.state === '待协助') t.resumeState = '待领取'
  else t.state = '待领取'
  // The original planning labels remain suggestions. The next developer
  // does not inherit a personal worktree, occupation window, or agreement.
  t.worktree = ''
  t.resourceUntil = ''
  t.resources = [...(t.assignedResources ?? [])]
  noteDeclaration(ctx, t, '交回共享队列，解除原负责人的占用')
  return { handoffId, action: '交回共享队列 · ' + owner.name + ' · ' + reason }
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
// The assistance lease covers the requesting task. The linked implementation
// has its own policy, which can narrow while the helper is working.
function checkSupport(ctx:Context,r:Requirement,support:Task,helperId:string,requesterId:string){
  const work={kind:'task' as const,item:support,req:r,task:support}
  const rules=policyForWork(ctx,policy(ctx))(work)
  const requester=ctx.data.members.find(m=>m.id===requesterId)
  allow(requester&&!requester.disabled&&!requester.example&&
    (requester.kind==='human'||activeAgent(ctx,requesterId)?.capabilities.includes('develop'))&&
    activeAgent(ctx,helperId)?.capabilities.includes('develop')&&
    !rules.paused&&rules.mode==='auto'&&inScope(work,rules)&&
    permits(rules,helperId,'develop')&&permits(rules,requesterId,'develop'),'协助工作超出当前授权')
}
function assist(ctx: Context, r:Requirement, t: Task, p: Input) {
  allow(t.owner === ctx.actor.name)
  ensure(!t.helper && ['进行中', '待返工'].includes(t.resumeState ?? t.state), '当前任务不可再次发起协助')
  const target=r.autonomy && ctx.data.members.find(m=>m.name===p.helper && m.kind==='agent')
  const kind=p.kind??'consult',capability=kind==='conflict'?'plan':'develop'
  check(kind==='consult'||kind==='change'||kind==='conflict','协助类型无效')
  if(p.kind!==undefined||p.supportTask!==undefined)check(target,'技术协助限获权执行端')
  const helper = member(ctx, p.helper, '协作人',target?capability:'assist')
  if(target){
    const limits=policyForWork(ctx,policy(ctx))
    const work={kind:'task' as const,item:t,req:r,task:t}
    const rule=limits(work)
    allow(!!activeAgent(ctx,target.id)&&!rule.paused&&rule.mode==='auto'&&inScope(work,rule)&&permits(rule,target.id,capability),'该执行端不可受理协助')
    if(kind==='change'){
      // A request can wait for a separately authorized task, never create extra write access.
      const support=r.tasks.find(row=>row.id===p.supportTask)
      check(support && support.claimedAt && support.owner===target.name && support.id!==t.id,'代码协助须绑定对方已领取的本需求任务')
      checkSupport(ctx,r,support,target.id,ctx.actor.id)
      validateDependencies(r,[support.id],t.id)
    }else check(p.supportTask===undefined,'仅代码协助可关联工作')
  }
  check(helper && helper !== ctx.actor.name, '请选择其他协作人')
  const reason = required(p.reason, '协助内容')
  suspend(t)
  t.assists ??= []
  // An answer can lead to a code request on a separately claimed task.
  if(target)ensure(!t.assists.some(a=>a.helperId===target.id && a.reason===reason &&
    (a.kind??'consult')===kind && a.supportTask===p.supportTask),'同一协助已有回执，请先核对上次结果')
  t.assists.push({ ...stamp(ctx), helper, reason,...(target&&{helperId:target.id,kind,...(kind==='change'&&{supportTask:required(p.supportTask,'协助工作',128)})}) })
  Object.assign(t, { helper, reason })
}
function finishAssist(ctx: Context, r:Requirement,t: Task, p: Input) {
  allow(pm(ctx) || t.owner === ctx.actor.name || t.helper === ctx.actor.name)
  ensure(t.state === '待协助' && t.helper, '当前没有可解除的协助请求')
  const result = text(p.reason, '协助结果')
  const entry = t.assists?.at(-1)
  if(entry?.helperId){
    if(ctx.actor.kind==='agent')allow(ctx.actor.id===entry.helperId&&!!ctx.actor.capabilities?.includes(entry.kind==='conflict'?'plan':'develop'),'仅指定协助端可交回')
    check(result,'请提供协助结果或拒绝原因')
    if(p.declined===true)entry.declined=true
    else if(entry.supportTask){
      const support=r.tasks.find(row=>row.id===entry.supportTask)
      ensure(support && support.owner===entry.helper && evidenceCurrent(r,support),'代码协助尚未独立验证或归属已变更')
      checkSupport(ctx,r,support,entry.helperId,entry.byId)
      entry.supportCode=support.code
    }
  }
  if (entry) Object.assign(entry, { result, resolvedBy: ctx.actor.name, resolvedAt: ctx.now })
  delete t.helper
  delete t.reason
  resume(t)
}
export function handleTask(ctx: Context, type: string, p: Input) {
  if (type === 'task.create' && p.items !== undefined) {
    allow(ctx.actor.kind === 'human')
    const { items, ...shared } = p
    check(Array.isArray(items) && items.length > 0 && items.length <= 64, '每次可添加 1 至 64 个子任务')
    const key = required(p.key, '拆分标识', 120)
    const parent = splitParent(ctx, p)
    // Per-row comparisons alone accept a shorter prefix or append extra rows.
    // Use the original indexed keys, including batches created before this check.
    const keys = new Set(parent.tasks.map(t => t.key))
    const reused = items.map((_, i) => keys.has(key + ':' + i))
    ensure(!keys.has(key) && (!reused.some(Boolean) || (reused.every(Boolean) && !keys.has(key + ':' + items.length))),
      '拆分标识已关联不同行数的任务，请核对原计划', 'SPLIT_CONFLICT')
    // Stage the full batch, including events, so a bad line creates no tasks.
    const draft = {...parent, tasks: [...parent.tasks], logs: [...parent.logs], ends: [...parent.ends]}
    const events: [string, Input][] = []
    const data = {...ctx.data, requirements: ctx.data.requirements.map(r => r === parent ? draft : r)}
    const staged: Context = {...ctx, data, emit: (type, detail) => events.push([type, detail])}
    const created = items.map((row, i) => create(staged, draft, {...shared,
      title: row?.title, end: row?.end, key: key + ':' + i}, items.length))
    // Object.assign does not propagate a deletion made by record() on the draft.
    if (draft.discussionBase == null) delete parent.discussionBase
    Object.assign(parent, draft)
    ctx.data.nextNumber = data.nextNumber
    for (const [event, detail] of events) ctx.emit(event, detail)
    return {...created[0], createdIds: created.map(t => t.id)}
  }
  if (type === 'task.create') return create(ctx, splitParent(ctx,p), p)
  const { r, t } = taskById(ctx, p.id)
  revision(t, p.revision)
  active(ctx, r, ['task.feedback', 'task.invalidate', 'task.changeBasis'].includes(type))
  let action: string
  switch (type) {
    case 'task.claim': claim(ctx, r, t, p); action = '领取任务'; break
    case 'task.handoff': {
      const entry = handoff(ctx, t, p)
      return saveTask(ctx, r, t, type, entry.action, entry.handoffId)
    }
    case 'task.resources': updateResources(ctx,r,t,p); action = '更新工作范围'; break
    case 'task.negotiate': return negotiate(ctx,r,t,p)
    case 'task.assist': assist(ctx, r, t, p); action = '向 ' + t.helper + ' 请求协助'; break
    case 'task.resume': finishAssist(ctx, r, t, p); action = '解除协助请求'; break
    case 'task.deliver': deliver(ctx, r, t, p); action = '提交联调 · ' + t.code; break
    case 'task.integrate': {
      allow(human(ctx, 'dev', 'qa', 'pm') || ctx.actor.kind === 'agent')
      unblocked(r, t)
      ensure(t.state === '待联调' && t.rounds?.length, '任务尚未交付或已提测')
      const evidence = text(p.evidence, '联调说明')
      t.state = '待测试'
      noteTestSubmission(ctx, r)
      action = '完成联调并提测' + (evidence ? ' · ' + evidence : '')
      break
    }
    case 'task.verify':
      verify(ctx, r, t, p)
      completeResources(ctx,t)
      action = t.state === '已完成' ? '独立验证通过' : t.state === '待返工' ? '验证退回' : '部分条款验证通过'
      break
    case 'task.feedback': feedback(ctx, r, t, p); action = '预览反馈退回'; break
    case 'task.invalidate': invalidate(ctx, r, t, p); action = '要求复验'; break
    case 'task.changeBasis':
      changeBasis(ctx, r, t, p, false)
      action = t.pendingImpact ? '交付依据变化，待人工复核' : '交付依据变化，需复验'
      break
    case 'task.reviewImpact': changeBasis(ctx, r, t, p, true); action = '人工核对复验条款'; break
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
