import { hasDuty } from '../../src/roles.ts'
import { activeAgent, inScope, policy } from '../automation/queue.ts'
import {commands} from '../automation/contract.ts'
import {canShareSupport,invalidHelper,verifiedWhileOffline} from '../automation/continuity.ts'
import {previewNotice} from '../automation/autonomy.ts'
import { permits, policyForWork } from '../automation/limits.ts'
import { singleScope } from '../../src/work/direct.ts'
import { fail, nextId, uid, type Context } from '../core.ts'
import { active, allow, check, checkOwnerChange, contentRevision, dependencies, ensure, human, list, member, noteTestSubmission, pm, required, requirement,
  revision, saveTask, stamp, taskById, text, unblocked, plannedDay, checkExecution, type Input, type Requirement, type Task } from './model.ts'
import { changeBasis, criteria, deliver, feedback, invalidate, verify } from './evidence.ts'
import { basisFor, evidenceCurrent, reviewTerms, updateBasis } from './basis.ts'
import { completeResources, declaration, negotiate, noteDeclaration, updateResources } from './resources.ts'
import { acknowledgeActorWork, clearTaskNotices } from './notices.ts'

// One current personal reminder per task. A delayed read must never dismiss
// a new request, or change the task revision underneath an open editor.
export function remind(ctx:Context,t:Task|Requirement,recipientId:string|undefined,label:import('../../src/types.ts').TaskNotice['label'],sourceId?:string){
  if(!recipientId)return
  if(ctx.data.taskNotices)ctx.data.taskNotices=ctx.data.taskNotices.filter(n=>n.workId!==t.id||n.recipientId!==recipientId)
  if(recipientId===ctx.actor.id||!ctx.data.members.some(m=>m.kind==='human'&&m.id===recipientId&&!m.disabled&&!m.example))return
  ctx.data.taskNotices??=[]
  ctx.data.taskNotices.push({id:uid(),workId:t.id,recipientId,label,by:ctx.actor.name,time:ctx.now,
    ...(sourceId&&(label==='子任务已交回'?{handoffId:sourceId}:{requestId:sourceId}))})
}

export function validateDependencies(r: Requirement, ids: string[], target?: string) {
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
function splitEnd(r:Requirement,value:unknown){
  const end=required(value,'涉及端',128)
  // Changing the parent through its editor invalidates previous reviews. A
  // split must not silently add another direction to an approved order.
  ensure(!r.autonomy||r.ends.includes(end),'请先在原需求中确认新增的涉及端，再调整自主任务')
  return end
}
function splitCriteria(r:Requirement,value:unknown,prior?:Task){
  const terms=criteria(value)
  // Inherit only this revision. A replay of a legacy split or an unrelated
  // edit must not bind an old, unassigned row to today's acceptance terms.
  if(!r.autonomy||terms.length||prior&&!prior.criteria?.length)return terms
  return [...(r.criteria??[])]
}
function create(ctx: Context, r: Requirement, p: Input, batchSize?: number) {
  const key = text(p.key, '拆分标识', 128)
  const title = required(p.title, '子任务名称', 256)
  const desc = text(p.desc, '验收说明')
  const end = splitEnd(r,p.end)
  allow(ctx.actor.kind === 'human' || !p.owner, '自动拆分不得指派他人')
  const owner = member(ctx, p.owner, '子任务负责人', 'develop')
  const dependsOn = list(p.dependsOn, '前置任务')
  validateDependencies(r, dependsOn)
  const { resources, worktree, resourceUntil } = declaration(ctx,p)
  const existing = key ? r.tasks.find(t => t.key === key) : undefined
  const terms = splitCriteria(r,p.criteria,existing)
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
    revision: 1, updated: ctx.now, author: ctx.actor.name, authorId: ctx.actor.id, reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1,
    criteria: terms, dependsOn, resources, worktree, resourceUntil, assignedWorktree: worktree, assignedUntil: resourceUntil,
    assignedResources: [...resources], rounds: [], pendingDecisions: [],
    ...(batchSize ? { batchSize } : {}),
    ...(assigned ? { assignedToId: assigned.id } : {}),
    ...(start ? { claimedAt: ctx.now } : {}) }
  noteDeclaration(ctx,t,'拆分任务，声明工作范围')
  r.tasks.push(t)
  delete r.completedAt
  remind(ctx,t,assigned?.id,'子任务指派')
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
  ensure(r.stage !== '待领取', '请先领取所属需求，再领取子任务', 'INVALID_STATE')
  unblocked(r, t)
  ensure(['待领取', '待返工'].includes(t.state) && (!t.owner || t.owner === ctx.actor.name),
    '任务已由其他成员领取或不再可领', 'CLAIM_CONFLICT')
  const scope = declaration(ctx, p, t, true)
  if (p.expectedTestDate !== undefined) t.expectedTestDate = plannedDay(p.expectedTestDate)
  Object.assign(t, scope, { owner: ctx.actor.name, claimedAt: ctx.now, state: '进行中' })
  noteDeclaration(ctx,t,'领取任务，确认工作范围')
}
function handoffOwner(ctx: Context, t: Task, parent?:Requirement) {
  allow((parent?.owner===ctx.actor.name && parent.tasks.includes(t) && ctx.actor.kind==='human') || pm(ctx) || (ctx.actor.kind === 'human' && t.owner === ctx.actor.name), '仅本人或产品负责人可交回任务')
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
function handoff(ctx: Context, t: Task, p: Input, parent?:Requirement) {
  const owner = handoffOwner(ctx, t, parent)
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
  delete t.expectedTestDate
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
export function checkSupport(ctx:Context,r:Requirement,support:Task,helperId:string,requesterId:string){
  allow(canShareSupport(ctx,r,support,helperId,requesterId),'协助工作超出当前授权')
}
function assist(ctx: Context, r:Requirement, t: Task, p: Input) {
  allow(t.owner === ctx.actor.name)
  ensure(!t.helper && ['进行中', '待返工'].includes(t.resumeState ?? t.state), '当前任务不可再次发起协助')
  const target=r.autonomy && ctx.data.members.find(m=>m.name===p.helper && m.kind==='agent')
  const kind=p.kind??'consult',capability=kind==='conflict'?'plan':'develop'
  check(kind==='consult'||kind==='change'||kind==='conflict','协助类型无效')
  const newTask=commands['task.assist'].shape.newTask.parse(p.newTask)
  if(newTask){
    check(ctx.actor.kind==='agent'&&target&&kind==='change'&&!p.supportTask,'新增协助须交由协调端核对')
    check(r.ends.includes(newTask.end)&&newTask.criteria.every((term:string)=>r.criteria?.includes(term)), '请引用需求内的涉及端和当前条款')
    check(new Set(newTask.criteria).size===newTask.criteria.length,'协助条款不可重复')
  }
  if(p.kind!==undefined||p.supportTask!==undefined)check(target,'技术协助限获权执行端')
  const helper = member(ctx, p.helper, '协作人',target?capability:'assist')
  if(target){
    const limits=policyForWork(ctx,policy(ctx))
    const work={kind:'task' as const,item:t,req:r,task:t}
    const rule=limits(work)
    allow(!!activeAgent(ctx,target.id)&&!rule.paused&&rule.mode==='auto'&&inScope(work,rule)&&permits(rule,target.id,capability),'该执行端不可受理协助')
    if(kind==='change'&&!p.newTask){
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
  const recipientId=ctx.data.members.find(m=>m.name===helper)?.id
  const id=uid()
  remind(ctx,t,recipientId,'请求协助',id)
  t.assists.push({ ...stamp(ctx), id, helper, recipientId, reason,...(target&&{helperId:target.id,kind,...(kind==='change'&&(newTask?{newTask}:{supportTask:required(p.supportTask,'协助工作',128)}))}) })
  Object.assign(t, { helper, reason })
}
function finishAssist(ctx: Context, r:Requirement,t: Task, p: Input) {
  const entry = t.assists?.at(-1)
  if(p.requestId!==undefined)ensure(p.requestId===entry?.id,'协助请求已变化，请重新打开')
  const from=entry?.byId ? entry.byId===ctx.actor.id : t.owner===ctx.actor.name
  const to=t.helper===ctx.actor.name && (!entry?.recipientId||entry.recipientId===ctx.actor.id)
  const expired=ctx.actor.kind==='agent'&&p.autoWithdraw===true&&from&&t.owner===ctx.actor.name&&
    !!invalidHelper(ctx,{kind:'task',req:r,item:t,task:t})
  const withdraw=p.outcome==='withdraw'||expired
  const recovered=expired&&verifiedWhileOffline(ctx,r,t)
  if(entry&&recovered){
    checkSupport(ctx,r,recovered,entry.helperId!,entry.byId)
    entry.verifiedOnly={code:recovered.code,build:recovered.build,round:recovered.round}
  }
  const decline=p.outcome==='decline'||p.declined===true
  check(p.outcome===undefined||typeof p.outcome==='string'&&['withdraw','decline','reply'].includes(p.outcome),'请选择有效的协助操作')
  if(p.outcome!==undefined)check(ctx.actor.kind==='human'&&p.declined===undefined,'协助操作不匹配')
  allow(withdraw ? expired||ctx.actor.kind==='human'&&from : decline||p.outcome==='reply' ? to : pm(ctx)||t.owner===ctx.actor.name||to)
  ensure(t.state === '待协助' && t.helper, '当前没有可解除的协助请求')
  const result = text(p.reason, '协助结果') || (withdraw?'发起人撤回请求':decline&&!entry?.helperId?'暂时无法协助':'')
  if(p.outcome==='reply')check(result,'请填写处理结果')
  if(entry?.helperId&&!withdraw){
    if(ctx.actor.kind==='agent')allow(ctx.actor.id===entry.helperId&&!!ctx.actor.capabilities?.includes(entry.kind==='conflict'?'plan':'develop'),'仅指定协助端可交回')
    check(result,'请提供协助结果或拒绝原因')
    if(!decline&&entry.newTask)ensure(entry.supportTask,'新协助工作尚未完成协调')
    if(!decline&&entry.supportTask){
      const support=r.tasks.find(row=>row.id===entry.supportTask)
      ensure(support && support.owner===entry.helper && evidenceCurrent(r,support),'代码协助尚未独立验证或归属已变更')
      checkSupport(ctx,r,support,entry.helperId,entry.byId)
      entry.supportCode=support.code
    }
  }
  if (entry) Object.assign(entry, { result, resolvedBy: ctx.actor.name, resolvedAt: ctx.now,
    ...(withdraw?{withdrawn:true}:decline?{declined:true}:{}) })
  const recipient=entry?.recipientId??ctx.data.members.find(m=>m.name===t.helper)?.id
  if(ctx.data.taskNotices)ctx.data.taskNotices=ctx.data.taskNotices.filter(n=>n.workId!==t.id||n.label!=='请求协助')
  if(withdraw)remind(ctx,t,recipient,'协助已撤回',entry?.id)
  else remind(ctx,t,entry?.byId,decline?'无法协助':'协助已回复',entry?.id)
  delete t.helper
  delete t.reason
  resume(t)
  return expired?'原协助未能接续，交回原请求人':withdraw?'撤回协助请求':decline?'暂时无法协助':to?'回复协助请求':'解除协助请求'
}

// A requirement owner may redirect unfinished human work. Agent reservations,
// retained execution rights and submitted work keep their checked handoff paths.
function reassign(ctx:Context,r:Requirement,t:Task,p:Input){
  allow(ctx.actor.kind==='human'&&(r.owner===ctx.actor.name||pm(ctx)))
  ensure(!t.direct&&!t.rounds?.length&&!t.code&&!t.build&&!t.helper&&!t.pendingDecisions?.length&&
    ['待领取','进行中'].includes(t.state),'请先核对交付、协助或决策，当前任务不能改派')
  checkOwnerChange(ctx,t)
  const old=ctx.data.members.find(m=>m.name===t.owner)
  ensure(!t.owner||old?.kind==='human'&&!old.example&&!ctx.data.agents.some(a=>a.name===t.owner),'执行端任务请先核对执行权并交回')
  check(typeof p.owner==='string','请指定新负责人或退回待领取')
  const name=member(ctx,p.owner,'新负责人','develop')
  const next=ctx.data.members.find(m=>m.name===name)
  check(!name||next?.kind==='human','改派对象须为真人成员')
  check(name!==t.owner,'负责人未变化')
  const before=t.owner
  let handoffId:string|undefined
  if(old){
    check(p.checked===true,'请先核对原负责人的工作和未提交成果')
    const reason=text(p.reason,'交接说明',4000)|| (name?'调整子任务分工':'撤回指派，开放领取')
    handoffId=handoff(ctx,t,{checked:true,reason,summary:t.id+' · '+t.title+' · '+t.state,
      next:name?'由 '+name+' 继续处理':'待项目成员领取'},r).handoffId
    remind(ctx,t,old.id,'指派已撤回')
  }
  t.owner=name
  if(name&&!dependencies(r,t).length){
    t.state='进行中'
    t.claimedAt=ctx.now
    noteDeclaration(ctx,t,'调整负责人，确认工作范围')
  }
  if (name) clearTaskNotices(ctx, [t.id], { labels: ['子任务已交回', '子任务指派'] })
  remind(ctx,t,next?.id,'子任务指派')
  acknowledgeActorWork(ctx, r, t)
  return saveTask(ctx,r,t,'task.reassign',(before?'撤回 '+before+' 的指派':'调整分工')+(name?'，指派给 '+name:'，开放领取'),handoffId)
}
function taskAuthorId(r: Requirement, t: Task) {
  if (t.authorId) return t.authorId
  const created = r.logs.find(l => l.action === '拆分子任务 · ' + t.id && (!t.author || l.by === t.author))
  return created?.byId
}
function canEditTask(ctx: Context, r: Requirement, t: Task) {
  const actor = ctx.actor
  if (actor.kind !== 'human' || actor.disabled || actor.example) return false
  if (actor.platformAdmin === true || hasDuty(actor, 'admin')) return true
  const authorId = taskAuthorId(r, t)
  if (authorId) return authorId === actor.id
  return !!t.author && t.author === actor.name && !ctx.data.agents.some(a => a.name === t.author)
}
function edit(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(canEditTask(ctx, r, t), '仅子任务创建人、项目管理员或平台管理员可编辑子任务')
  ensure(!t.direct, '直接交付任务请通过编辑所属需求调整')
  ensure(t.state !== '已完成', '已完成并验证通过的子任务不可再编辑，如需重做请先发起复验')
  const title = p.title === undefined ? t.title : required(p.title, '子任务名称', 256)
  const end = p.end === undefined ? t.end : splitEnd(r,p.end)
  const desc = p.desc === undefined ? t.desc : text(p.desc, '验收说明')
  const terms = p.criteria === undefined ? (t.criteria ?? []) : splitCriteria(r,p.criteria,t)
  const dependsOn = p.dependsOn === undefined ? (t.dependsOn ?? []) : list(p.dependsOn, '前置任务')
  const expectedTestDate = p.expectedTestDate === undefined ? (t.expectedTestDate ?? '') : plannedDay(p.expectedTestDate)

  const depsChanged = JSON.stringify(dependsOn) !== JSON.stringify(t.dependsOn ?? [])
  if (depsChanged) {
    ensure((t.resumeState ?? t.state) === '待领取', '已经开工的任务不可更改前置关系')
    validateDependencies(r, dependsOn, t.id)
  }
  const dateChanged = expectedTestDate !== (t.expectedTestDate ?? '')
  if (dateChanged) {
    ensure(!['待测试', '已完成'].includes(t.resumeState ?? t.state), '已提测或已完成的子任务不可修改预计提测日')
  }

  const changed: string[] = []
  if (title !== t.title) changed.push('名称')
  if (end !== t.end) changed.push('方向')
  if (desc !== t.desc) changed.push('说明')
  if (JSON.stringify(terms) !== JSON.stringify(t.criteria ?? [])) changed.push('验收条款')
  if (depsChanged) changed.push('前置任务')
  if (dateChanged) changed.push('预计提测日')
  check(changed.length > 0, '子任务内容没有变化')

  t.title = title
  t.end = end
  t.desc = desc
  t.criteria = terms
  if (depsChanged) t.dependsOn = dependsOn
  if (dateChanged) {
    if (expectedTestDate) t.expectedTestDate = expectedTestDate
    else delete t.expectedTestDate
  }
  if (!r.ends.includes(end)) r.ends.push(end)

  // Keep delivery basis aligned if criteria changed while awaiting integration or verification.
  const currentRound = t.rounds?.at(-1)
  if (currentRound && changed.includes('验收条款') && ['待联调', '待测试'].includes(t.resumeState ?? t.state)) {
    const updatedTerms = reviewTerms(r, t, currentRound)
    updateBasis(currentRound, basisFor(currentRound, updatedTerms))
    if (t.needsReview?.length) {
      const kept = t.needsReview.filter(term => updatedTerms.includes(term))
      const added = updatedTerms.filter(term => !currentRound.checks?.some(c => c.pass && c.criteria?.includes(term)))
      t.needsReview = [...new Set([...kept, ...added])]
    }
  }
  return '编辑子任务 · ' + changed.join('、')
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
    if(data.taskNotices)ctx.data.taskNotices=data.taskNotices
    acknowledgeActorWork(ctx, parent)
    for (const [event, detail] of events) ctx.emit(event, detail)
    return {...created[0], createdIds: created.map(t => t.id)}
  }
  if (type === 'task.create') {
    const parent = splitParent(ctx, p)
    const created = create(ctx, parent, p)
    acknowledgeActorWork(ctx, parent)
    return created
  }
  if(type==='task.read'){
    allow(ctx.actor.kind==='human')
    const id=required(p.id,'工作项编号',128)
    const noticeId=required(p.noticeId,'通知标识',128)
    const order=ctx.data.requirements.find(r=>r.id===id&&r.autonomy)
    if(order&&previewNotice(ctx,order)?.id===noticeId)order.autonomy.candidates.at(-1).review.seenAt=ctx.now
    if(ctx.data.taskNotices)ctx.data.taskNotices=ctx.data.taskNotices.filter(n=>n.workId!==id||n.id!==noticeId||n.recipientId!==ctx.actor.id)
    return {id}
  }
  const { r, t } = taskById(ctx, p.id)
  revision(t, p.revision)
  active(ctx, r, ['task.feedback', 'task.invalidate', 'task.changeBasis'].includes(type))
  let action: string
  switch (type) {
    case 'task.edit': action = edit(ctx, r, t, p); break
    case 'task.reassign': return reassign(ctx,r,t,p)
    case 'task.claim':
      claim(ctx, r, t, p)
      clearTaskNotices(ctx, [t.id], { labels: ['子任务已交回'] })
      action = '领取任务'
      break
    case 'task.plan': {
      allow(ctx.actor.kind==='human' && t.owner===ctx.actor.name,'仅子任务领取人可调整自己的计划')
      ensure(!t.direct && ['进行中','待返工'].includes(t.state),'请核对子任务的当前状态')
      checkExecution(ctx,t)
      if (p.expectedTestDate !== undefined) t.expectedTestDate=plannedDay(p.expectedTestDate)
      action='调整子任务计划 · 预计提测 '+(t.expectedTestDate||'待确定')
      break
    }
    case 'task.handoff': {
      const owner=ctx.data.members.find(m=>m.name===t.owner)
      const entry = handoff(ctx, t, p)
      if(ctx.data.taskNotices)ctx.data.taskNotices=ctx.data.taskNotices.filter(n=>n.workId!==t.id||n.label!=='子任务指派')
      remind(ctx,t,owner?.id,'指派已撤回')
      // A voluntary return needs a new assignee. Preserve any outstanding
      // request addressed to the coordinator instead of replacing its alert.
      if(owner?.id===ctx.actor.id){
        const coordinator=ctx.data.members.find(m=>m.name===r.owner)?.id??t.authorId
        if(!ctx.data.taskNotices?.some(n=>n.workId===t.id&&n.recipientId===coordinator&&n.label==='请求协助'))
          remind(ctx,t,coordinator,'子任务已交回',entry.handoffId)
      }
      acknowledgeActorWork(ctx, r, t)
      return saveTask(ctx, r, t, type, entry.action, entry.handoffId)
    }
    case 'task.resources': updateResources(ctx,r,t,p); action = '更新工作范围'; break
    case 'task.negotiate': {
      const result = negotiate(ctx,r,t,p)
      acknowledgeActorWork(ctx, r, t)
      return result
    }
    case 'task.assist': assist(ctx, r, t, p); action = '向 ' + t.helper + ' 请求协助'; break
    case 'task.resume': action = finishAssist(ctx, r, t, p); break
    case 'task.deliver':
      deliver(ctx, r, t, p)
      clearTaskNotices(ctx, [t.id], { labels: ['子任务指派', '子任务已交回', '协助已回复', '无法协助'] })
      action = '提交联调 · ' + t.code
      break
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
      if (t.state === '已完成') clearTaskNotices(ctx, [t.id])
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
  acknowledgeActorWork(ctx, r, t)
  return saveTask(ctx, r, t, type, action)
}
