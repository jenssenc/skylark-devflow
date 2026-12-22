import { createHash } from 'node:crypto'
import { fail, type Context } from '../core.ts'
import { CAPABILITIES, defaults, type Action, type Kind, type Policy } from './contract.ts'

export type Row = Record<string, any>
export type Work = { kind: Kind, item: Row, req?: Row, task?: Row }
export type Candidate = Work & { action: Action, reason: string, last?: Row, nextRound: number, priority: number, autoAfter?: string }
export const running = '运行中'
export const frozen = ['已暂停', '状态未知', '已撤销']
export const now = (ctx: Context) => Date.parse(ctx.now)
export const iso = (time: number) => new Date(time).toISOString()
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export const policy = (ctx: Context): Policy => ({ ...defaults, ...ctx.data.policies[0] })
export const manager = (ctx: Context) => ctx.actor.kind === 'human' && ['admin', 'pm'].includes(ctx.actor.role)
export function deny(message = '当前身份无此权限'): never { return fail(403, message, 'FORBIDDEN') }
export function conflict(message: string): never { return fail(409, message, 'AUTOMATION_CONFLICT') }
export function invalid(message: string): never { return fail(400, message, 'INVALID_ARGUMENT') }
export function checkRevision(item: Row, revision: number) {
  if (item.revision !== revision) conflict('记录已变化，请刷新后重试')
}

// The token is validated by the API. Check live project membership and delegation again
// for each transaction, including reads and nested domain commands.
export function activeAgent(ctx: Context, id: string): Row | undefined {
  const agent: Row | undefined = ctx.data.agents.find((a: Row) => a.id === id)
  if (!agent || agent.revokedAt || !(Date.parse(agent.expiresAt) > now(ctx))) return
  const member = ctx.data.members.find((m: Row) => m.id === id && m.kind === 'agent' && m.role === 'agent')
  if (!member || member.name !== agent.name) return
  if (agent.issuedBy && !ctx.data.members.some((m: Row) => m.id === agent.issuedBy &&
    m.kind === 'human' && ['pm','admin'].includes(m.role))) return
  return agent
}
export function rights(ctx: Context) {
  const agent = activeAgent(ctx, ctx.actor.id)
  if (ctx.actor.kind !== 'agent' || ctx.actor.role !== 'agent' || !agent || agent.name !== ctx.actor.name ||
      (ctx.actor.expiresAt && !(Date.parse(ctx.actor.expiresAt) > now(ctx)))) deny('委托已失效')
  const rules = policy(ctx)
  const capabilities = CAPABILITIES.filter(c => rules.capabilities.includes(c) &&
    agent.capabilities?.includes(c) && ctx.actor.capabilities?.includes(c))
  return { agent, rules, capabilities }
}

export function* objects(ctx: Context): Generator<Work> {
  const requirements = new Map<string, Row>()
  const tasks = new Map<string, Row>()
  for (const req of ctx.data.requirements) {
    requirements.set(req.id, req)
    yield { kind: 'requirement', item: req, req }
    for (const task of req.tasks ?? []) {
      tasks.set(task.id, task)
      yield { kind: 'task', item: task, req, task }
    }
  }
  for (const item of ctx.data.bugs) yield { kind: 'bug', item, req: requirements.get(item.req), task: tasks.get(item.task) }
  for (const item of ctx.data.maintenance) yield { kind: 'maintenance', item }
}
export function findWork(ctx: Context, run: Row): Work {
  for (const w of objects(ctx)) if (run.kind === w.kind && run.workId === w.item.id) return w
  return conflict('执行目标已变更，请先核对')
}
export const workKey = (kind: string, id: string) => kind + '/' + id
export function lastRuns(ctx: Context): Map<string, Row> {
  const result = new Map<string, Row>()
  for (const run of ctx.data.runs) result.set(workKey(run.kind, run.workId), run)
  return result
}
export function inScope(w: Work, rules: Policy): boolean {
  const version = w.req?.version || w.item.version
  if (rules.versions.length && !rules.versions.includes(version)) return false
  if (w.kind === 'bug' && ((w.item.req && !w.req) || (w.item.task && !w.task))) return false
  if (!rules.ends.length) return true
  const end = w.task?.end || w.item.end
  if (end) return rules.ends.includes(end)
  const ends = w.req?.ends ?? []
  return ends.length > 0 && ends.every((e: string) => rules.ends.includes(e))
}
// A sibling's progress may change the parent revision without changing this job's
// objective. Pin the actual target and acceptance inputs, not the activity log.
export function baseline({ item, req }: Work) {
  return digest(JSON.stringify([item.revision, item.owner, item.state, item.build,
    req?.title, req?.desc, req?.version, req?.criteria, req?.ends]))
}
// A QA takeover covers the submitted build through integration and partial
// checks. A new submission or an explicit demand for revalidation is new work.
export function verificationKey(item: Row) {
  const current = item.rounds?.at(-1)
  return digest(JSON.stringify([current?.round, current?.build, current?.code, current?.invalidations?.length ?? 0]))
}
// Each bug transition, including an ownership transfer, appends one log entry
// and increments revision. The suffix also covers equal timestamps.
function bugActionSince(run: Row, item: Row, action: 'bug.reopen' | 'bug.fix'): boolean {
  if (run.kind !== 'bug' || !Number.isSafeInteger(run.workRevision) || run.workRevision < 1) return false
  const changes = item.revision - run.workRevision
  return changes > 0 && !!item.logs?.slice(-changes).some((entry:Row)=>entry.action === action)
}
function reopenedSince(run: Row, item: Row): boolean {
  return run.state !== running && !frozen.includes(run.state) && bugActionSince(run,item,'bug.reopen')
}
function sameVerification(run: Row, item: Row, events?: Row[]) {
  const state = item.resumeState || (item.state === '已挂起' ? item.previousState : item.state)
  if (!['待联调','待测试','待复测'].includes(state)) return false
  if (run._verification) return run._verification === verificationKey(item)

  // Older runs had no verification key. A revision bump alone could be a
  // partial check, integration or suspend/resume. Require a later submission
  // or an explicit recheck. Never release a hold from missing evidence.
  if (!Number.isSafeInteger(run.workRevision) || run.workRevision < 1 || !(item.revision > run.workRevision)) return true
  if (bugActionSince(run,item,'bug.fix')) return false
  const delivery = item.rounds?.at(-1)
  const end = Date.parse(run.checkedAt || run.endedAt || run.updated)
  if (Date.parse(delivery?.time) > end || Date.parse(delivery?.invalidations?.at(-1)?.time) > end) return false
  if (run.kind !== 'task') return true
  // Project activity is capped. It can prove a transition within the same
  // millisecond, but its absence says nothing about the original assignment.
  return !events?.some(e => e.subject === item.id && Number.isSafeInteger(e.revision) &&
    e.revision > run.workRevision && e.revision <= item.revision &&
    (e.type === 'task.deliver' || e.type === 'task.invalidate'))
}
export function takenOver(run: Row, item: Row, events?: Row[]) {
  return run.state === '已接管' && !reopenedSince(run,item) && (run.action !== 'verify' || sameVerification(run,item,events))
}
// A failed verifier may be replaced by a human verdict on the submitted
// build. Escalated rejections still require explicit human review.
function endedVerification(run: Row, item: Row, events: Row[]) {
  return run.action === 'verify' && (run.state === '已接管' || (run.state === '已失败' && run.outcome !== '驳回')) &&
    !sameVerification(run,item,events)
}
export function lostOwner(ctx: Context, item: Row) {
  if (!item.owner || !['待返工','复测驳回'].includes(item.state)) return false
  const grant = ctx.data.agents.find(a=>a.name===item.owner)
  return !!grant && !activeAgent(ctx,grant.id)
}
// Reconcile human decisions with the latest execution record on the detached
// view and on management commands. Stored history is unchanged until review.
export function reviewStatus(ctx: Context, r: Row, item: Row) {
  if (['已失败','已接管'].includes(r.state) && reopenedSince(r,item)) {
    return {state:'已交回',reason:'缺陷已重开，原执行轮次已结束',retryAt:''}
  }
  // A human may reject a delivery after the verifier already handed it back.
  // Keep the original assignment frozen but give managers a review action.
  const returnedReview = r.state === '已交回' && r.action === 'verify' && !reopenedSince(r,item)
  if ((returnedReview || ['已完成','已接管','已失败'].includes(r.state)) && lostOwner(ctx,item)) {
    const reason = '返工负责人的授权已失效，请核对后交回队列'
    if (r.action === 'verify') return {state:'已失败',outcome:'驳回',reason,retryAt:''}
    if (r.agent === item.owner) return {state:'已撤销',reason}
  }
  if (endedVerification(r,item,ctx.data.events)) {
    return {state:'已交回',reason:'原验证轮次已结束',retryAt:''}
  }
  return undefined
}
function waiting(ctx: Context, w: Work): string {
  const { kind, req, item } = w
  if (kind === 'maintenance') {
    if (item.version && ctx.data.versions.some(v => v.name === item.version && v.state === '已上线')) return '维护版本已上线'
    return Date.parse(item.dueAt) > now(ctx) ? '尚未到期' : ''
  }
  if (kind === 'bug') return ''
  if (!req || req.state !== '已排期' || !req.version || ['已验收','已上线'].includes(req.stage) ||
      !ctx.data.versions.some((v: Row) => v.name === req.version && !['已上线','已归档','复盘','已关闭','已发布'].includes(v.state))) return '需求不可执行'
  if (['受阻','待讨论','待完善','待发起人确认'].includes(req.stage) || req.manualHold || req.hold) return '需求已暂停'
  if (req.pendingDecisions?.length || item.pendingDecisions?.length || ctx.data.decisions.some((d: Row) => d.req === req.id && d.state === '待决策' &&
      ((!d.task && !d.tasks?.length) || d.task === item.id || d.tasks?.includes(item.id)))) return '等待产品决定'
  if (item.state === '待协助' || item.helper) return '等待协助'
  if (item.dependsOn?.some((id: string) => !req.tasks.some((t: Row) => t.id === id && t.state === '已完成'))) return '前置任务未完成'
  return ''
}
export function liveReason(ctx: Context, run: Row, w: Work): string {
  const rules = policy(ctx)
  if (!activeAgent(ctx, run.agentId)?.capabilities?.includes(run.action)) return '委托已失效'
  if (!(Date.parse(run.expiresAt) > now(ctx))) return '执行权到期，须核对外部进程及成果'
  if (rules.mode === 'manual' || rules.paused || !rules.capabilities.includes(run.action) || !inScope(w, rules)) return '项目规则已暂停执行'
  if (run._baseline !== baseline(w)) return '工作目标或修订已变化，须核对成果'
  return waiting(ctx, w)
}
function actionFor(w: Work): Action | undefined {
  const { kind, item } = w
  if (kind === 'requirement') {
    if (!item.tasks?.length && ['待领取','进行中','待协作'].includes(item.stage)) return 'plan'
  } else if (kind === 'task') {
    if (['待联调','待测试'].includes(item.state)) return 'verify'
    if (['待领取','进行中','待返工','待协助'].includes(item.state)) return 'develop'
  } else if (kind === 'bug') {
    if (item.state === '待复测') return 'verify'
    if (['待领取','复测驳回','修复中'].includes(item.state)) return 'fix'
  } else if (item.state !== '已完成') return 'maintain'
}
function blocked(ctx: Context, w: Work, action: Action, last: Row | undefined, rules: Policy, count: number) {
  if (rules.paused || rules.mode === 'manual') return '项目自动化已暂停'
  if (last && [running, ...frozen].includes(last.state)) return last.state === running && Date.parse(last.expiresAt) > now(ctx) ? '执行权已占用' : '等待人工核对'
  if (lostOwner(ctx,w.item)) return '等待人工核对'
  if (last?.action === action && takenOver(last,w.item,ctx.data.events)) return '人工已接管'
  if (last?.state === '已失败' && (!last.retryAt || last.failures > rules.maxRetries)) return '等待人工处理'
  if (last?.retryAt && Date.parse(last.retryAt) > now(ctx)) return '故障退避中'
  const { item } = w
  if (w.kind === 'task' && ctx.data.bugs.some((b:Row) => b.block && !['已关闭','已撤销'].includes(b.state) &&
    (b.task ? b.task === item.id : !b.req || b.req === w.req?.id))) return '等待关联阻塞缺陷解除'
  if (action === 'verify') {
    if (item.owner === ctx.actor.name || item.rounds?.at(-1)?.by === ctx.actor.name) return '需要独立验证人'
    if (!item.build || !item.rounds?.length) return '缺少候选构建或交付轮次'
  } else if (item.owner && item.owner !== ctx.actor.name) return '已有其他负责人'
  if (count >= rules.maxConcurrent) return '项目执行槽位已满'
  return waiting(ctx, w)
}
export function candidates(ctx: Context): Candidate[] {
  const { rules, capabilities } = rights(ctx)
  const latest = lastRuns(ctx)
  // Back off per actor, including when several clients successively give the
  // same item back. Manual claims and a fresh human requeue remain immediate.
  const yielded = new Map<string,Row>()
  for (const r of ctx.data.runs) {
    const key = workKey(r.kind,r.workId)
    if (!r.autoAfter) yielded.delete(key)
    else if (r.agentId === ctx.actor.id && Date.parse(r.autoAfter) > now(ctx)) yielded.set(key,r)
  }
  const active = [...latest.values()].filter(r => r.state === running && Date.parse(r.expiresAt) > now(ctx)).length
  const queue: Candidate[] = []
  for (const w of objects(ctx)) {
    const { item, kind, req } = w
    const action = actionFor(w)
    if (!action || !capabilities.includes(action) || !inScope(w, rules)) continue
    if (kind !== 'bug' && req && (req.state !== '已排期' || !req.version || ['已验收','已上线'].includes(req.stage))) continue
    const key = workKey(kind,item.id)
    const prior = latest.get(key)
    let last = prior && !reopenedSince(prior,item) ? prior : undefined
    if (last && endedVerification(last,item,ctx.data.events)) {
      // Carry the rejection count across rework. A technical failure belongs
      // to the previous verification and cannot delay the next assignment.
      last = {...last,state:'已交回',failures:0,retryAt:''}
    }
    const released = yielded.get(key)
    const autoAfter = released?.action === action && !reopenedSince(released,item) &&
      (action !== 'verify' || sameVerification(released,item,ctx.data.events)) ? released.autoAfter : undefined
    const reason = blocked(ctx, w, action, last, rules, active)
    const priority = item.block ? 0 : item.priority === '高' || req?.urgent ? 1 : item.priority === '低' ? 3 : 2
    queue.push({ ...w, action, reason, last, priority, autoAfter, nextRound:(prior?.round ?? 0) + 1 })
  }
  return queue.sort((a,b) => a.priority - b.priority ||
    String(a.item.dueAt ?? a.item.updated ?? '').localeCompare(String(b.item.dueAt ?? b.item.updated ?? '')) ||
    a.item.id.localeCompare(b.item.id))
}
