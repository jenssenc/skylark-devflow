import {permitsDuty} from '../../src/roles.ts'
import { uid, type Context } from '../core.ts'
import { canRepair, canRetest } from '../extra/bugs.ts'
import { checkRevision, conflict, deny, findWork, frozen, invalid, iso, lastRuns, liveReason, lostOwner, manager, now, objects, policy, reviewStatus, running, verificationKey, workKey, type Row, type Work } from './queue.ts'
import { costLimit, policyForWork } from './limits.ts'
import { maintenance, maintenanceRule, ownsMaintenance, ruleStatus } from './maintenance.ts'
import { runView } from './view.ts'

export function event(ctx: Context, type: string, r: Row) {
  ctx.emit(type, { id:r.id, revision:r.revision, kind:r.kind, workId:r.workId, state:r.state, round:r.round,
    agentId:r.agentId, by:ctx.actor.name, progress:r.progress, next:r.next, risk:r.risk, reason:r.reason,
    cost:r.cost, costUnit:r.costUnit, maxCost:r.maxCost })
}
export function change(ctx: Context, type: string, run: Row, patch: Row) {
  Object.assign(run, patch, { revision: run.revision + 1, updated:ctx.now })
  if (type === 'automation.progress') {
    run.milestones = [...(run.milestones ?? []), {time:ctx.now, revision:run.revision,
      progress:run.progress, next:run.next, risk:run.risk, cost:run.cost ?? null, costUnit:run.costUnit ?? ''}].slice(-20)
  }
  if (run.state !== running) {
    delete run._leaseHash
    run.endedAt ??= ctx.now
  }
  event(ctx, type, run)
  return runView(run)
}
export function revokeRuns(ctx: Context, agentId: string) {
  for (const r of ctx.data.runs) {
    if (r.agentId === agentId && r.state === running) change(ctx, 'automation.revoked', r, { state:'已撤销', reason:'授权已撤销，外部停止状态待核对' })
  }
}
export function pauseAgentRuns(ctx: Context, agentId: string, reason: string) {
  for (const r of ctx.data.runs) {
    if (r.agentId === agentId && r.state === running) change(ctx, 'automation.pause', r, { state:'已暂停', reason })
  }
}
export function handoff(ctx: Context, r: Row, p: Row) {
  const row = { id:uid(), runId:r.id, kind:r.kind, action:r.action, workId:r.workId, by:ctx.actor.name,
    round:r.round, workRevision:r.workRevision, time:ctx.now, summary:p.summary || r.progress || p.reason,
    next:p.next || r.next || '', risk:p.risk || r.risk || '', evidence:p.evidence ?? '', reason:p.reason ?? '' }
  ctx.data.handoffs.push(row)
  ctx.emit('automation.handoff', { id:row.id, workId:r.workId, runId:r.id, by:row.by })
}
function touch(ctx: Context, row: Row, log: string) {
  row.revision++
  row.updated = ctx.now
  if (Array.isArray(row.logs)) row.logs.push({ by:ctx.actor.name, time:ctx.now, action:log })
}
// Ownership changes must not manufacture a delivery, an approval, or a verification.
// The original developer remains attached to every independent verification round.
export function transfer(ctx: Context, w: Work, r: Row, to: string) {
  const { item, kind, req } = w
  // These are leases on a follow-up, never a reassignment of the original author.
  if (['integrate','review','assist'].includes(r.step)) {
    if (to) conflict('请核对后交回该步骤，不改变原负责人的归属')
    return
  }
  if (r.action === 'verify') {
    // An escalated rejection has already returned the object to its developer.
    // A reviewed requeue resets the retry budget without changing authorship.
    if (r.state === '已失败' && r.outcome === '驳回' && ['待返工','复测驳回'].includes(item.state)) {
      if (to) conflict('验证已退回修复人，请核对后交回队列')
      if (!lostOwner(ctx,item)) return
      // Only the lapsed assignment is released. The previous submission
      // and the independent tester remain on the original round.
    } else {
      if (to && (to === item.owner || item.rounds?.at(-1)?.by === to)) deny('不能接管本人工作的独立验证')
      if (!['待复测','待联调','待测试'].includes(item.state)) conflict('待验证工作已变化')
      return
    }
  } else if (item.owner && item.owner !== (r.takenBy || r.agent)) conflict('负责人已更换，请核对最新归属')
  if (kind === 'requirement') {
    if (item.tasks?.length || item.state !== '已排期' || ['已验收','已上线'].includes(item.stage)) conflict('需求当前不能重新分配')
    if (!item.hold && !item.pendingDecisions?.length) item.stage = to ? '进行中' : '待领取'
  } else if (kind === 'bug') {
    if (!['待领取','修复中','复测驳回'].includes(item.state)) conflict('缺陷已不在修复队列')
    item.state = to ? '修复中' : '待领取'
  } else {
    if (!['待领取','进行中','待返工','待协助'].includes(item.state)) conflict('请先核对任务状态和其他等待')
    if (item.state === '待协助') item.resumeState = to ? '进行中' : '待领取'
    else item.state = to ? '进行中' : '待领取'
  }
  item.owner = to
  if (kind==='maintenance') {
    if (to) item.ownerId=ctx.actor.id
    else delete item.ownerId
  }
  if (to) item.claimedAt = ctx.now
  else delete item.claimedAt
  const log = to ? '接管 ' + item.id : '交回 ' + item.id
  touch(ctx,item,log)
  if (req && kind === 'task') touch(ctx,req,log)
  ctx.emit('automation.owner', {id:item.id, revision:item.revision, owner:to, by:ctx.actor.name, kind})
}
function configure(ctx: Context, p: Row) {
  if (!manager(ctx)) deny()
  const before = policy(ctx)
  checkRevision(before,p.revision)
  if (p.maxCost===null) {
    if (p.costUnit) invalid('清除费用上限时请同时清空单位')
    p.costUnit=''
  } else if ((p.maxCost===undefined && p.costUnit!==undefined) || (p.maxCost!==undefined && !p.costUnit)) {
    invalid('设置费用上限时请同时填写非负金额与单位')
  }
  const rule = { ...before, ...p, revision: before.revision + 1, by:ctx.actor.name, updated:ctx.now }
  ctx.data.policies[0] = rule
  reconcile(ctx)
  ctx.emit('automation.policy', {id:rule.id, revision:rule.revision, mode:rule.mode, paused:rule.paused, by:ctx.actor.name})
  return rule
}
function configureItem(ctx: Context,p:Row) {
  if (!manager(ctx)) deny()
  findWork(ctx,{kind:p.kind,workId:p.id})
  const policies:Row[]=ctx.data.itemPolicies ??= []
  const i=policies.findIndex(row=>row.kind===p.kind && row.id===p.id)
  checkRevision(policies[i] ?? {revision:0},p.revision)
  if (p.agentIds?.some((id:string)=>!ctx.data.agents.some(a=>a.id===id))) invalid('请选择本项目的执行端')
  const record={...p,revision:p.revision+1,by:ctx.actor.name,updated:ctx.now}
  if (i<0) policies.push(record)
  else policies[i]=record
  reconcile(ctx,w=>w.kind===p.kind && w.item.id===p.id || p.kind==='requirement' && w.req?.id===p.id ||
    p.kind==='task' && w.task?.id===p.id)
  ctx.emit('automation.itemPolicy',{id:p.id,kind:p.kind,revision:record.revision})
  return record
}
export function reconcile(ctx:Context, affected?:(work:Work)=>boolean) {
  // Lowering budgets never extends an existing grant or deadline.
  const resolve=policyForWork(ctx,policy(ctx))
  const entries=new Map([...objects(ctx)].map(w=>[workKey(w.kind,w.item.id),w]))
  let slots = 0
  for (const [key,r] of lastRuns(ctx)) {
    const work = entries.get(key)
    if (!work || (affected && !affected(work))) continue
    const rule = resolve(work)
    if (r.state==='已失败' && r.retryAt && r.failures>rule.maxRetries) {
      change(ctx,'automation.limit',r,{retryAt:'',reason:'故障次数超过当前重试上限，请核对后交回'})
    }
    if (r.state !== running) continue
    // The delegated caller can still submit its next report under the same
    // revision when only the project ceiling changes below its previous cap.
    const {maxCost,costUnit}=costLimit(r,rule)
    Object.assign(r,{maxCost,costUnit})
    const deadline = Math.min(Date.parse(r.deadline), Date.parse(r.startedAt) + rule.maxMinutes * 60000)
    const until = Math.min(Date.parse(r.expiresAt), now(ctx) + rule.leaseSeconds * 1000, deadline)
    const reason = liveReason(ctx,r,work,rule) || (until <= now(ctx) ? '执行预算已耗尽' :
      !affected && ++slots > rule.maxConcurrent ? '并发额度已变更' : '')
    if (reason) change(ctx, 'automation.pause', r, {state:'已暂停', reason})
    else if (until < Date.parse(r.expiresAt) || deadline < Date.parse(r.deadline)) {
      change(ctx,'automation.limit',r,{expiresAt:iso(until), deadline:iso(deadline)})
    }
  }
}
export function completeMaintenance(ctx: Context, p: Row) {
  const item = ctx.data.maintenance.find((m:Row) => m.id === p.id)
  if (!item || !ownsMaintenance(ctx,item)) deny('仅当前维护执行人可提交完成依据')
  checkRevision(item,p.revision)
  if (item.state !== '进行中') conflict('当前维护项不可完成')
  touch(ctx,item,'完成维护')
  item.evidence = p.evidence
  item.state = '已完成'
  ctx.emit('automation.complete', {id:item.id, revision:item.revision, by:ctx.actor.name})
  return item
}
export function manage(ctx: Context, type: string, p: Row) {
  if (ctx.actor.kind !== 'human' || ctx.actor.disabled || ctx.actor.example) deny()
  // Completion is the original assignee's duty even after a change of role.
  // No other automation operation inherits this ownership exception.
  if (type === 'automation.complete') return completeMaintenance(ctx,p)
  if (type === 'automation.policy') return configure(ctx,p)
  if (type === 'automation.itemPolicy') return configureItem(ctx,p)
  if (type === 'automation.maintenance') return maintenance(ctx,p)
  if (type === 'automation.maintenanceRule') return maintenanceRule(ctx,p)
  if (type === 'automation.ruleStatus') {
    const rule=ruleStatus(ctx,p)
    if (!rule.enabled) reconcile(ctx,w=>w.kind==='maintenance' && w.item.ruleId===rule.id)
    return rule
  }
  const r = ctx.data.runs.find((r: Row) => r.id === p.id)
  if (!r) deny()
  const issuerPause = type === 'automation.pause' && ctx.data.agents.some((a: Row) => a.id === r.agentId && a.issuedBy === ctx.actor.id)
  const roleAllowed = r.action === 'verify'
    ? permitsDuty(ctx.actor,'verify','qa')
    : r.action === 'plan'
      ? permitsDuty(ctx.actor,'plan','dev')
      : permitsDuty(ctx.actor,'develop','dev')
  if (!manager(ctx) && !roleAllowed && !issuerPause) deny()
  checkRevision(r,p.revision)
  if (lastRuns(ctx).get(workKey(r.kind,r.workId)) !== r) conflict('已有后续运行')
  if (type === 'automation.pause') {
    if (r.state !== running) conflict('只有运行中的工作可暂停')
    if (!(Date.parse(r.expiresAt) > now(ctx))) conflict('执行权已过期，请核对后接管或交回队列')
    return change(ctx,type,r,{state:'已暂停', reason:p.reason})
  }
  const take = type === 'automation.takeover'
  const work = findWork(ctx,r)
  const status = reviewStatus(ctx,r,work.item)
  if (status?.state === '已交回') conflict(status.reason)
  if (status) Object.assign(r,status)
  if (r.state === '已接管' && (take || (r.takenBy !== ctx.actor.name && !manager(ctx)))) deny()
  if (![running,...frozen,'已接管','已失败','等待中'].includes(r.state)) conflict('此轮次已经结束')
  if (!take && !manager(ctx) && r.takenBy !== ctx.actor.name) deny('仅管理员或当前接管人可以交回')
  if(r.orderId && !p.evidence?.trim())conflict('自主执行须记录原作业已经停止或隔离及现场核对的依据')
  if (take && work.kind === 'bug' && !(r.action === 'verify' ? canRetest(ctx,work.item) : canRepair(ctx.actor))) {
    deny('接管人须有本轮修复或独立复测权限，可核对后交回队列')
  }
  const to = take ? ctx.actor.name : ''
  if (take && r.action === 'verify') r._verification = verificationKey(work.item)
  transfer(ctx,work,r,to)
  handoff(ctx,r,p)
  return change(ctx,type,r,{ state:take ? '已接管' : '已交回', ...(take ? {takenBy:to} : {}),
    checkedBy:ctx.actor.name, checkedAt:ctx.now, reason:p.reason, retryAt:'', failures:0, rejections:0 })
}
