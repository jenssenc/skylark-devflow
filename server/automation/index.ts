import { commitId } from './contract.ts'
import { followUp, workerReason, returnIntegration, orderMetadata, stepFor, validatePlan, workflowResult } from './autonomy.ts'
import { contentRevision } from '../work/model.ts'
import { directExecution } from '../work/tasks.ts'
import { type Requirement } from '../work/model.ts'
import { randomUUID } from 'node:crypto'
import type { ZodType } from 'zod'
import { fail, uid, type Context } from '../core.ts'
import { append } from '../work/signals.ts'
import { executionContext } from './context.ts'
import { agentCommands, commands, invalidField, management, STATELESS_AGENT_CAPABILITIES, type Capability, type Command, type Policy } from './contract.ts'
import { dispatch } from './guard.ts'
import {addressedComment,agentTargets,replyToMention} from './mentions.ts'
import { change, completeMaintenance, event, handoff, manage, transfer } from './lifecycle.ts'
import { baseline, blockedByBug, candidates, checkRevision, conflict, deny, digest, findWork, inScope, invalid, iso, liveReason,
  now, policy, rights, running, verificationKey, type Row, type Work } from './queue.ts'
import { itemView, overlaps, pick, runView } from './view.ts'
import { costLimit, permits, policyForWork } from './limits.ts'
import { materialize, schedule } from './maintenance.ts'
export { CAPABILITIES } from './contract.ts'
export { guard } from './guard.ts'
export { pauseAgentRuns, reconcile, revokeRuns } from './lifecycle.ts'
export { activeAgent } from './queue.ts'
export { publicData, toolData, taskData, workData } from './view.ts'

function parse(schema: ZodType, input: unknown): Row {
  const result = schema.safeParse(input)
  if (!result.success) invalid('输入不符合命令约定，请核对 ' + invalidField(result.error.issues[0] as any))
  return result.data as Row
}
// Guard against accidentally pasting a live credential into public evidence.
function checkPublicFields(p:Row) {
  const {lease,...fields} = p
  const text = JSON.stringify(fields)
  if ((lease?.length >= 16 && text.includes(lease)) || /dfa_[A-Za-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) {
    invalid('请移除凭据或执行权标识，只提交可共享的事实和证据')
  }
}
function claim(ctx: Context, p: Row, automatic: boolean) {
  const { agent, rules:project, capabilities } = rights(ctx)
  if (automatic && project.mode !== 'auto') deny('项目未开放持续取活')
  const due = automatic && !project.paused && capabilities.includes('maintain') && (!p.actions || p.actions.includes('maintain'))
    ? schedule(ctx).filter(s=>!s.reason).map(s=>s.work) : []
  // A client that requests only development can skip the planning lease.
  const direct = automatic ? p.actions?.includes('develop') && !p.actions.includes('plan') : p.action === 'develop'
  const queue = candidates(ctx,due,direct)
  const initial = automatic ? queue.find(c => c.rules.mode==='auto' && !c.reason && !c.autoAfter && !workerReason(ctx,c,p) && (!p.actions || p.actions.includes(c.action))) :
    queue.find(c => c.kind === p.kind && c.item.id === p.id && (!p.action || c.action === p.action))
  if (!initial) return automatic ? null : deny('工作项不可领取')
  if (!automatic) {
    const reason=workerReason(ctx,initial,p)
    if(reason)conflict(reason)
  }
  if (!automatic) checkRevision(initial.item,p.revision)
  let selected = initial
  if (initial.kind === 'requirement' && initial.action === 'develop') {
    if (p.resumeReason) deny()
    if (initial.reason) conflict(initial.reason)
    // Claim and bind a single execution record in the same project transaction.
    // Re-evaluate scope and policy on that exact record before issuing its lease.
    const req = initial.item as Requirement
    if (req.stage === '待领取') dispatch(ctx,'requirement.claim',{id:req.id,revision:req.revision})
    const task = directExecution(ctx,req)
    const next = candidates(ctx).find(c => c.kind === 'task' && c.item.id === task.id)
    if (!next || next.action !== 'develop' || (automatic && next.rules.mode !== 'auto')) conflict('当前需求不可直接领取')
    selected = next
  }
  const { item, kind, action, last, reason, rules } = selected
  // Asking for help ends a lease. Only the original owner can explicitly
  // acknowledge receipt and resume through a fresh, revision-checked claim.
  if (p.resumeReason) {
    if (kind !== 'task' || action !== 'develop' || item.owner !== ctx.actor.name) deny()
    if (item.assists?.at(-1)?.helperId) conflict('指定执行端须先交回协助结果')
    if (!item.helper) conflict('任务当前没有可解除的协助请求')
    if (reason !== '等待协助') conflict(reason || '任务当前没有可解除的协助请求')
    dispatch(ctx,'task.resume',{id:item.id,revision:item.revision,reason:p.resumeReason})
    const resumed = candidates(ctx).find(c => c.kind === kind && c.item.id === item.id)
    if (!resumed || resumed.reason) conflict(resumed?.reason || '任务仍不可执行')
  } else if (reason) conflict(reason)
  if (selected.rule) materialize(ctx,selected)
  const resources = [...new Set<string>([...(item.resources ?? []), ...(p.resources ?? [])])]
  if (action !== 'verify' && !['assist','integrate'].includes(stepFor(ctx,selected)??'')) {
    if (kind === 'maintenance') {
      Object.assign(item,{owner:ctx.actor.name,ownerId:ctx.actor.id, state:'进行中', revision:item.revision + 1, updated:ctx.now})
    } else if ((kind === 'requirement' ? item.stage === '待领取' : ['待领取','待返工','复测驳回'].includes(item.state))) {
      dispatch(ctx,kind + '.claim',{id:item.id, revision:item.revision,
        ...(kind === 'task' ? {resources,...(p.workspace && {worktree:p.workspace})} : {})})
    }
    if (item.owner !== ctx.actor.name) conflict('领取结果与委托身份不一致')
  }
  const receipt=item.assists?.at(-1)
  if(selected.req?.autonomy && action==='develop' && item.owner===ctx.actor.name && receipt?.helperId && receipt.resolvedAt)receipt.receivedAt??=ctx.now
  const lease = randomUUID()
  const deadline = Math.min(now(ctx) + rules.maxMinutes * 60000, Date.parse(agent.expiresAt),
    ctx.actor.expiresAt ? Date.parse(ctx.actor.expiresAt) : Infinity)
  const visible = new Set(queue.map(c => c.item.id))
  visible.add(item.id)
  const run = {
    id:uid(), revision:1, kind, workId:item.id, workRevision:item.revision, title:item.title, action,
    agentId:ctx.actor.id, agent:ctx.actor.name, issuedBy:agent.issuedBy ?? '', policyRevision:rules.revision,
    automatic, limits:rules.limits ?? [],
    round:selected.nextRound, state:running, startedAt:ctx.now, updated:ctx.now, heartbeatAt:ctx.now,
    deadline:iso(deadline), expiresAt:iso(Math.min(deadline,now(ctx) + rules.leaseSeconds * 1000)),
    failures:last?.failures ?? 0, rejections:last?.rejections ?? 0, workspace:p.workspace ?? '', resources,
    conflicts:overlaps(ctx,resources,visible), cost:null, costUnit:rules.costUnit, maxCost:rules.maxCost,
    progress:'', next:'', reason:'', risk:'',
    ...orderMetadata(ctx,selected,p.profile,action),
    ...(selected.req?.autonomy && last?._draft && last.state==='已失败' && last.retryAt && last.agentId===ctx.actor.id &&
      last.action===action && last._baseline===baseline(selected) && {_retryDraft:last._draft}),
    _leaseHash:digest(lease), _baseline:baseline(selected),
    ...(kind==='bug' && selected.task && {_linkedRevision:selected.task.revision}),
    ...(action === 'verify' ? {_verification:verificationKey(item)} : {}),
  }
  ctx.data.runs.push(run)
  event(ctx,'automation.claim',run)
  return { run:runView(run), lease, item:itemView(selected,visible), context:executionContext(ctx,run,selected) }
}
function current(ctx: Context, p: Row, read=false) {
  const { capabilities } = rights(ctx)
  const r = ctx.data.runs.find((r:Row) => r.id === p.id && r.agentId === ctx.actor.id)
  if (!r || !capabilities.includes(r.action) || r._leaseHash !== digest(p.lease)) deny('执行权不可用，请重新核对运行')
  if (r.state !== running) conflict('运行已结束')
  if (p.workId!==undefined && p.workId!==r.workId) deny('工作项与执行权不一致')
  if (!read) checkRevision(r,p.revision)
  const work = findWork(ctx,r)
  const rules = policyForWork(ctx,policy(ctx))(work)
  const reason = liveReason(ctx,r,work,rules)
  if (reason && (read || p.snapshotId)) fail(409,reason,'STALE_CONTEXT')
  if (reason) conflict(reason)
  if ((read || p.snapshotId) && blockedByBug(ctx,work)) fail(409,'等待关联阻塞缺陷解除','STALE_CONTEXT')
  return {r,work,rules}
}
function plan(ctx: Context, req: Row, p: Row) {
  if(req.autonomy) contentRevision(req as Requirement,p.revision)
  else checkRevision(req,p.revision)
  if (req.tasks?.length && !(req.autonomy && stepFor(ctx,{kind:'requirement',item:req,req})==='plan')) conflict('已有拆分，请复用现有子任务')
  validatePlan(req,p.tasks)
  const list: Row[] = p.tasks
  const byKey = new Map(list.map(t => [t.key,t]))
  if (byKey.size !== list.length) invalid('计划中的任务 key 重复')
  const order: Row[] = []
  const visited = new Set<string>()
  const path = new Set<string>()
  const ends = policy(ctx).ends
  function visit(key: string) {
    if (visited.has(key)) return
    if (path.has(key)) invalid('任务依赖形成环')
    const t = byKey.get(key)
    if (!t) invalid('找不到计划中的前置任务')
    if ((ends.length && !ends.includes(t.end)) || (req.ends?.length && !req.ends.includes(t.end))) deny('子任务超出授权范围')
    path.add(key)
    t.dependsOn?.forEach(visit)
    path.delete(key)
    visited.add(key)
    order.push(t)
  }
  list.forEach(t => visit(t.key))
  if (p.expectedTestDate !== undefined) {
    dispatch(ctx,'requirement.testDate',{id:req.id,revision:req.revision,expectedTestDate:p.expectedTestDate})
  }
  const resolved = new Map<string,string>()
  return order.map(t => {
    const dependsOn = (t.dependsOn ?? []).map((k:string) => resolved.get(k))
    const created = dispatch(ctx,'task.create',{...t, req:req.id, revision:req.revision, dependsOn})
    resolved.set(t.key,created.id)
    return pick(created,'id key title end state revision dependsOn criteria')
  })
}
function postComment(ctx:Context,req:Row,input:Row){
  const updated=dispatch(ctx,'requirement.comment',addressedComment(ctx,req,input))
  return {...pick(updated,'id revision'),comment:updated.comments.at(-1).id}
}
function perform(ctx: Context, r: Row, w: Work, command: Command, payload: Row, automatic?:Row) {
  const { item, req, kind } = w
  const p = parse(commands[command],payload)
  if(command.startsWith('workflow.'))return workflowResult(ctx,w,r,command,p)
  if(r.step==='assist'){
    if(command!=='task.resume'||p.id!==item.id||item.assists?.at(-1)?.helperId!==ctx.actor.id)deny()
    dispatch(ctx,command,p)
    return itemView(w)
  }
  if (command === 'plan' && r.action === 'plan') return plan(ctx,item,p)
  if (command === 'skill.use') {
    if (r.action!=='develop' || kind!=='task' || item.owner!==ctx.actor.name) deny('仅当前开发任务可登记受托技能')
    return pick(dispatch(ctx,command,{...p,task:item.id}),'skill version task')
  }
  if (command === 'maintenance.complete' && r.action === 'maintain' && p.id === item.id) return completeMaintenance(ctx,p)
  if (command === 'requirement.comment' && req && req.id === p.id) {
    return postComment(ctx,req,p)
  }
  if (command === 'decision.create' && req && p.req === req.id && ['plan','develop'].includes(r.action) &&
      (kind === 'task' ? p.task === item.id : !p.task)) return pick(dispatch(ctx,command,p),'id req task state revision title options')
  if (command === 'bug.create' && req && rights(ctx).capabilities.includes('report') &&
      policyForWork(ctx,policy(ctx))(w).capabilities.includes('report')) {
    if ((p.req && p.req !== req.id) || (p.task && p.task !== w.task?.id)) deny()
    const result = dispatch(ctx,command,{...p,req:req.id,task:w.task?.id ?? '',source:'devflow/' + item.id,
      key:p.key ?? digest(JSON.stringify([item.build ?? '',p.title,p.expect]))})
    return pick(result,'id req task title state revision')
  }
  if (p.id !== item.id) deny('命令目标与租约不一致')
  const allowed = (r.action === 'develop' && ['task.deliver','task.assist'].includes(command)) ||
    (r.action === 'verify' && (kind === 'task' ? ['task.verify','task.integrate'].includes(command) : command === 'bug.retest')) ||
    (r.action === 'fix' && command === 'bug.fix')
  if (!allowed) deny('命令与本轮执行职责不匹配')
  if(command==='bug.fix' && req?.autonomy && (!commitId.safeParse(p.code).success||p.build===p.code))invalid('修复需要完整提交和对应的独立产物标识')
  // Keep a QA rejection and its blocking bug in one transaction and receipt.
  if(command==='task.verify' && p.defect){
    if(!req?.autonomy || p.pass!==false || kind!=='task' || !rights(ctx).capabilities.includes('report') ||
      !permits(policyForWork(ctx,policy(ctx))(w),ctx.actor.id,'report'))deny('仅已获报告权限的独立测试端可随本轮驳回登记缺陷')
    const {defect,...check}=p
    dispatch(ctx,command,check)
    const issue=dispatch(ctx,'bug.create',{...defect,req:req.id,task:item.id,block:true,build:item.build,evidence:p.evidence,
      source:'devflow/'+item.id,key:digest(JSON.stringify([item.build,defect.title,defect.expect]))})
    return {...itemView(w),defect:pick(issue,'id task state revision')}
  }
  if (command==='task.deliver' && blockedByBug(ctx,w)) conflict('等待关联阻塞缺陷解除')
  dispatch(ctx,command,automatic ? {...p,automatic} : p)
  if (automatic) return pick(item,'id revision state round code build evidence')
  return itemView(w)
}
function execute(ctx: Context, r: Row, work: Work, p: Row, automatic?:Row) {
  const { command, payload } = p
  const result = perform(ctx,r,work,command,payload,automatic)
  const keep = ['requirement.comment','bug.create','task.integrate','skill.use'].includes(command)
  const wait = ['decision.create','task.assist'].includes(command)
  const rejected = (['task.verify','bug.retest'].includes(command) && payload.pass === false) || (command==='workflow.review' && work.req?.autonomy?.candidates.at(-1)?.rejected===true)
  const verified = ['task.verify','bug.retest'].includes(command) && ['已完成','已关闭'].includes(work.item.state)
  const rejections = verified ? 0 : r.rejections + Number(rejected)
  const exceeded = rejected && rejections > policyForWork(ctx,policy(ctx))(work).maxRetries
  const state = keep ? running : wait ? '等待中' : exceeded ? '已失败' : '已完成'
  const patch = { state, workRevision:work.item.revision, _baseline:baseline(work), command, rejections,
    failures:keep ? r.failures : 0, reason:exceeded ? '返工次数超过项目上限，请核对历史证据' : wait ? payload.title || payload.reason : '',
    outcome:rejected ? '驳回' : command, resultId:result?.id ?? work.item.id }
  return { run:change(ctx,'automation.execute',r,patch), result }
}
function report(ctx:Context,r:Row,work:Work,p:Row) {
  if (work.kind!=='task' || r.action!=='develop' || work.item.owner!==ctx.actor.name) deny('仅当前开发执行端可回写交付')
  checkRevision(work.item,p.workRevision)
  if (p.snapshotId!==executionContext(ctx,r,work).snapshotId) fail(409,'执行依据已变化，请重新核对当前工作','STALE_CONTEXT')
  const tests=p.tests ?? {status:'unknown'}
  const facts={source:'automation.report',runId:r.id,time:ctx.now,tests,
    next:p.next || null,risk:p.risk || null,environment:p.environment || null}
  const missing=[!p.code && '提交标识',!p.build && '构建',!p.evidence && '证据'].filter(Boolean)
  const reason=[work.req?.autonomy && tests.status==='unknown' && '自主执行缺少明确自测结果', tests.status==='failed' && '自测失败',missing.length && '缺少'+missing.join('、')].filter(Boolean).join('，')
  // Same transaction as task.deliver. Missing facts never trigger the legacy
  // manual fallback that reuses the commit identifier as the build.
  const progress=p.progress || (reason ? '自动回写未交付' : '已提交联调')
  change(ctx,'automation.progress',r,{progress,next:facts.next ?? '',risk:facts.risk ?? ''})
  if (reason) {
    const report={...facts,code:p.code ?? null,build:p.build ?? null,evidence:p.evidence ?? null}
    return {run:change(ctx,'automation.fail',r,{report,state:'已失败',reason,retryAt:'',failures:r.failures+1}),result:null}
  }
  const payload={id:r.workId,revision:p.workRevision,...pick(p,'code build evidence environment risk')}
  return execute(ctx,r,work,{command:'task.deliver',payload},facts)
}
function update(ctx: Context, type: string, p: Row) {
  const {r,work,rules} = current(ctx,p,type==='automation.context')
  if (type==='automation.context') {
    const context=executionContext(ctx,r,work)
    return {context,stale:p.snapshotId!==undefined && p.snapshotId!==context.snapshotId}
  }
  if (type==='automation.signal') {
    if (work.kind!=='task'||r.action!=='develop'||work.item.owner!==ctx.actor.name) deny()
    checkRevision(work.item,p.workRevision)
    const result=append(ctx,work.item,[p.event],r.id)
    return {run:runView(r),result}
  }
  if (type==='automation.report') return report(ctx,r,work,p)
  if (type === 'automation.execute') return execute(ctx,r,work,p)
  if (type === 'automation.renew') {
    rights(ctx).agent.lastSeen = ctx.now
    const until = Math.min(Date.parse(r.deadline), now(ctx) + rules.leaseSeconds * 1000)
    return change(ctx,type,r,{expiresAt:iso(until),heartbeatAt:ctx.now})
  }
  if (type === 'automation.progress') {
    if ((p.cost===undefined)!==(p.costUnit===undefined)) invalid('请一起提交本轮累计费用与单位')
    const expected=r.costUnit || rules.costUnit
    if (p.costUnit && expected && p.costUnit!==expected) conflict('费用单位与本轮约定不一致')
    if (p.cost!==undefined && r.cost!=null && p.cost<r.cost) conflict('本轮累计费用不能减少')
    const cost=p.cost ?? r.cost ?? null
    const {maxCost,costUnit,reason}=costLimit({cost,costUnit:p.costUnit ?? expected,maxCost:r.maxCost},rules)
    return change(ctx,type,r,{progress:p.progress, next:p.next ?? r.next, risk:p.risk ?? r.risk, cost,costUnit,maxCost,
      ...(reason ? {state:'已暂停',reason,retryAt:''} : {})})
  }
  handoff(ctx,r,p)
  if (type === 'automation.handoff') return change(ctx,type,r,{progress:p.summary, next:p.next, risk:p.risk ?? r.risk})
  if (type === 'automation.release') {
    transfer(ctx,work,r,'')
    return change(ctx,type,r,{state:'已交回',reason:p.reason,autoAfter:iso(now(ctx)+30000)})
  }
  // A failed local test can leave a draft, never a delivery. Resume only on
  // the same subject, work item, repository baseline and current authorization.
  if(p.draft && (!r.orderId||!['develop','fix'].includes(r.step)||p.category!=='test'||p.rework))deny()
  if(p.rework)return returnIntegration(ctx,work,r,p,rules.maxRetries)
  const failures = r.failures + 1
  if(p.category==='coverage' && (!r.orderId||r.step!=='plan'))deny()
  const retryable=p.retryable && (!r.orderId||['compile','test','coverage'].includes(p.category))
  const retryAt = retryable && failures <= rules.maxRetries ? iso(now(ctx) + Math.min(300000,1000 * 2 ** failures)) : ''
  return change(ctx,type,r,{ state:'已失败', failures, reason:p.reason, retryAt,...(p.category&&{category:p.category}),...(retryAt&&p.draft&&{_draft:p.draft}) })
}
function checkStatelessScope(ctx: Context, project: Policy, cap: Capability, targetReq?: Row, targetTask?: Row) {
  if (!targetReq) return
  if (targetReq.version && project.versions.length && !project.versions.includes(targetReq.version)) {
    deny('目标超出项目自动化版本范围')
  }
  const work: Work = targetTask
    ? { kind: 'task', item: targetTask, req: targetReq, task: targetTask }
    : { kind: 'requirement', item: targetReq, req: targetReq }
  const rules = policyForWork(ctx, project)(work)
  if (rules.paused) conflict('单项策略已暂停自动化')
  if (!permits(rules, ctx.actor.id, cap)) deny('目标超出单项授权范围')
}
function handleStateless(ctx: Context, type: string, p: Row) {
  const { rules: project, capabilities } = rights(ctx)
  const requiredCaps = STATELESS_AGENT_CAPABILITIES[type]
  const matchedCap = requiredCaps?.find(c => capabilities.includes(c))
  if (!matchedCap) deny('当前执行端未获得该动作授权')
  if (project.paused) conflict('项目自动化已暂停')
  if (type === 'automation.reportBug') {
    const targetTask = p.task ? ctx.data.requirements.flatMap((r: Row) => r.tasks ?? []).find((t: Row) => t.id === p.task) : undefined
    if (p.task && !targetTask) invalid('关联任务不存在')
    const targetReq = p.req
      ? ctx.data.requirements.find((r: Row) => r.id === p.req)
      : targetTask
        ? ctx.data.requirements.find((r: Row) => r.tasks?.some((t: Row) => t.id === targetTask.id))
        : undefined
    if (!targetReq || targetReq.state !== '已排期' || !targetReq.version || ['已验收', '已上线'].includes(targetReq.stage)) {
      deny('仅可为授权范围内已排期的需求或任务报告 Bug')
    }
    if (targetTask && !targetReq.tasks?.some((t: Row) => t.id === targetTask.id)) invalid('关联任务不属于该需求')
    const work: Work = targetTask
      ? { kind: 'task', item: targetTask, req: targetReq, task: targetTask }
      : { kind: 'requirement', item: targetReq, req: targetReq }
    const rules = policyForWork(ctx, project)(work)
    if (rules.paused) conflict('单项策略已暂停自动化')
    if (!inScope(work, rules) || !permits(rules, ctx.actor.id, 'report')) deny('目标超出报告 Bug 授权范围')
    const result = dispatch(ctx, 'bug.create', {
      ...p,
      req: targetReq.id,
      task: targetTask?.id ?? '',
      source: 'devflow/' + (targetTask?.id ?? targetReq.id),
      key: p.key ?? digest(JSON.stringify([p.build ?? '', p.title, p.expect])),
    })
    return pick(result, 'id req task title state revision')
  }
  if (type === 'automation.proposalCreate') {
    const created = dispatch(ctx, 'proposal.create', { ...p })
    return pick(created, 'id title state period source impact cost priority tag externalId author revision created')
  }
  if (type === 'automation.proposalImport') {
    const content = p.content ?? JSON.stringify({ period: String(p.period), items: p.items })
    const imported = dispatch(ctx, 'proposal.import', { ...p, content })
    return {
      duplicate: imported.duplicate,
      file: pick(imported.file, 'id name period count revision sourceId author time'),
      proposals: imported.proposals.map((row: Row) => pick(row, 'id title state period source impact cost priority tag externalId revision')),
    }
  }
  if (type === 'automation.requirementCreate') {
    const { expectedTestDate, ...rest } = p
    if (expectedTestDate && !rest.version) invalid('仅已排期需求可设置预计提测日')
    if ((rest.version || rest.owner || rest.urgent || expectedTestDate) && !capabilities.includes('schedule')) {
      deny('需同时具备「需求排期」授权才可直接排期、指派、加急或设预计提测日')
    }
    if (rest.version && project.versions.length && !project.versions.includes(rest.version)) {
      deny('目标版本超出项目自动化范围')
    }
    const created = dispatch(ctx, 'requirement.create', { ...rest })
    if (expectedTestDate) {
      dispatch(ctx, 'requirement.testDate', { id: created.id, revision: created.revision, expectedTestDate })
    }
    return pick(created, 'id title desc state stage version owner urgent tag ends criteria expectedTestDate source author revision updated')
  }
  if (type === 'automation.requirementEdit') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'request', targetReq)
    const updated = dispatch(ctx, 'requirement.edit', { ...p })
    return pick(updated, 'id title desc state stage version owner urgent tag ends criteria expectedTestDate revision scopeRevision updated')
  }
  if (type === 'automation.requirementSchedule') {
    const { expectedTestDate, ...rest } = p
    if (project.versions.length && !project.versions.includes(rest.version)) {
      deny('目标版本超出项目自动化范围')
    }
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === rest.id)
    checkStatelessScope(ctx, project, 'schedule', targetReq)
    const scheduled = dispatch(ctx, 'requirement.schedule', { ...rest })
    if (expectedTestDate !== undefined) {
      dispatch(ctx, 'requirement.testDate', { id: scheduled.id, revision: scheduled.revision, expectedTestDate })
    }
    return pick(scheduled, 'id title state stage version owner urgent expectedTestDate revision scopeRevision updated')
  }
  if (type === 'automation.requirementTestDate') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'schedule', targetReq)
    const updated = dispatch(ctx, 'requirement.testDate', { ...p })
    return pick(updated, 'id title version stage expectedTestDate revision updated')
  }
  if (type === 'automation.requirementComment') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    if(!targetReq)deny()
    checkStatelessScope(ctx, project, matchedCap, targetReq)
    return postComment(ctx,targetReq,p)
  }
  if (type === 'automation.requirementAccept') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq)
    const updated = dispatch(ctx, 'requirement.accept', { ...p })
    return pick(updated, 'id title version stage acceptance revision updated')
  }
  if (type === 'automation.requirementReopenAccept') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq)
    const updated = dispatch(ctx, 'requirement.move', { id: p.id, revision: p.revision, stage: '待测试', reason: p.reason })
    return pick(updated, 'id title version stage revision updated')
  }
  if (type === 'automation.taskFeedback') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.tasks?.some((t: Row) => t.id === p.id))
    const targetTask = targetReq?.tasks?.find((t: Row) => t.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq, targetTask)
    const updated = dispatch(ctx, 'task.feedback', { ...p })
    return pick(updated, 'id title state revision updated')
  }
  deny()
}
export function handle(ctx: Context, type: string, raw: any): any {
  if (Object.hasOwn(management,type)) {
    if (ctx.actor.kind !== 'human') deny()
    const p = parse(management[type as keyof typeof management],raw)
    checkPublicFields(p)
    return manage(ctx,type,p)
  }
  if (!Object.hasOwn(agentCommands,type) || ctx.actor.kind !== 'agent') deny()
  const p = parse(agentCommands[type as keyof typeof agentCommands],raw)
  checkPublicFields(p)
  if(type==='automation.inspect'){
    // Use the same subject-filtered queue as next. This read neither reserves nor acknowledges work.
    rights(ctx)
    const rows=candidates(ctx,[],p.actions.includes('develop')&&!p.actions.includes('plan'))
      .filter(c=>c.req?.autonomy && p.actions.includes(c.action))
    const start=p.cursor??0
    const items=rows.slice(start,start+50).map(c=>{
      const reason=c.reason||(c.rules.mode!=='auto'?'未开放自动领取':c.autoAfter?'等待交回冷却':workerReason(ctx,c,p))
      return {id:c.item.id,kind:c.kind,action:c.action,...followUp(ctx,c,reason),
        reason,claimable:!reason,...(c.autoAfter&&{autoAfter:c.autoAfter})}
    })
    return {items,nextCursor:rows.length>start+50?start+50:null}
  }
  if (type === 'agent.heartbeat') {
    const { agent } = rights(ctx)
    Object.assign(agent,{clientMode:p.mode,lastSeen:ctx.now})
    return null
  }
  if(type==='agent.discussionTargets'){
    const req=ctx.data.requirements.find(row=>row.id===p.id)
    if(!req)deny()
    if(p.run){
      if(current(ctx,p.run).work.req?.id!==req.id)deny()
    }else{
      const {rules,capabilities}=rights(ctx)
      const capability=STATELESS_AGENT_CAPABILITIES['automation.requirementComment'].find(cap=>capabilities.includes(cap))
      if(!capability||rules.paused)deny()
      checkStatelessScope(ctx,rules,capability,req)
    }
    return agentTargets(ctx,req,p.name)
  }
  if(type==='agent.replyMention'){
    const {payload,targets}=replyToMention(ctx,p)
    const updated=dispatch(ctx,'requirement.comment',payload)
    for(const target of targets)target.readAt=ctx.now
    return {...pick(updated,'id revision'),comment:updated.comments.at(-1).id,replyTo:p.comment}
  }
  if (Object.hasOwn(STATELESS_AGENT_CAPABILITIES, type)) return handleStateless(ctx, type, p)
  if (type === 'automation.claim' || type === 'automation.next') return claim(ctx,p,type === 'automation.next')
  return update(ctx,type,p)
}
