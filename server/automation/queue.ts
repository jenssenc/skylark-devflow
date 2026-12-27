import { orderBlock, stepFor } from './autonomy.ts'
import { singleScope } from '../../src/work/direct.ts'
import { blockerIndex, dependencyLookup, isBlocking } from '../../src/work/blockers.ts'
import { createHash } from 'node:crypto'
import { fail, type Context } from '../core.ts'
import { delegatableCapabilities, isAutomationManager } from '../permissions.ts'
import { CAPABILITIES, defaults, type Action, type Kind, type Policy } from './contract.ts'
import { costLimit, isOpenVersion, permits, policyForWork, versionOpen, type EffectivePolicy } from './limits.ts'

export type Row = Record<string, any>
export type Work = { kind: Kind, item: Row, req?: Row, task?: Row, rule?: Row }
export type Candidate = Work & { action: Action, reason: string, last?: Row, nextRound: number, priority: number,
  rules:EffectivePolicy, autoAfter?: string, eligibleCount?:number, availability?:string }
export const running = '运行中'
export const frozen = ['已暂停', '状态未知', '已撤销']
export const now = (ctx: Context) => Date.parse(ctx.now)
export const iso = (time: number) => new Date(time).toISOString()
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export const policy = (ctx: Context): Policy => ({ ...defaults, ...ctx.data.policies[0] })
export const manager = (ctx: Context) => isAutomationManager(ctx.actor)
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
  if (!agent || agent.example || agent.disabled || agent.revokedAt || !(Date.parse(agent.expiresAt) > now(ctx))) return
  const member = ctx.data.members.find((m: Row) => m.id === id && m.kind === 'agent' && m.role === 'agent')
  if (!member || member.example || member.disabled || member.name !== agent.name) return
  if (agent.issuedBy) {
    const issuer = ctx.data.members.find((m: Row) => m.id === agent.issuedBy)
    if (!issuer) return
    const ceiling = delegatableCapabilities(issuer)
    if (!ceiling.length || !agent.capabilities?.length || !agent.capabilities.every((c: string) => ceiling.includes(c as any))) return
  }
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
  const revision=req?.autonomy && item===req ? req.discussionBase??item.revision : item.revision
  return digest(JSON.stringify([revision, item.owner, item.state, item.build,
    req?.executionTitle ?? req?.title, req?.desc, req?.version, req?.criteria, req?.ends,...(req?.autonomy?[req.scopeRevision]:[])]))
}
// A QA takeover covers the submitted build through integration and partial
// checks. A new submission or an explicit demand for revalidation is new work.
export function verificationKey(item: Row) {
  const current = item.rounds?.at(-1)
  return digest(JSON.stringify([current?.round, current?.build, current?.code, current?.invalidations?.length ?? 0]))
}
// Old observations advanced revision without a log. Prefer the recorded
// transition revision and keep the suffix fallback for older snapshots.
function bugActionSince(run: Row, item: Row, action: 'bug.reopen' | 'bug.fix'): boolean {
  if (run.kind !== 'bug' || !Number.isSafeInteger(run.workRevision) || run.workRevision < 1) return false
  const changes = item.revision - run.workRevision
  return changes > 0 && !!item.logs?.slice(-changes).some((entry:Row)=>entry.action === action &&
    (!Number.isSafeInteger(entry.revision) || entry.revision > run.workRevision))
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
export function lostOwner(ctx: Context, item: Row, known?:Work, resolved?:EffectivePolicy) {
  if (!item.owner || !['待返工','复测驳回'].includes(item.state)) return false
  const grant = ctx.data.agents.find(a=>a.name===item.owner)
  if (!grant) return false
  const action=item.state==='待返工' ? 'develop' : 'fix'
  if (!activeAgent(ctx,grant.id)?.capabilities?.includes(action)) return true
  const work=known ?? findWork(ctx,{kind:action==='develop'?'task':'bug',workId:item.id})
  const limits=resolved ?? policyForWork(ctx,policy(ctx))(work)
  return !permits(limits,grant.id,action) || !inScope(work,limits)
}
// Planning and integration share the plan capability, but a human takeover
// of planning stops reserving that step once the complete split exists.
function completedPlan(ctx:Context,run:Row,item:Row) {
  return run.state==='已接管' && run.kind==='requirement' && run.step==='plan' &&
    run.orderId===item.id && item.autonomy && item.tasks.length>0 &&
    stepFor(ctx,{kind:'requirement',req:item,item})!=='plan'
}
// Reconcile human decisions with the latest execution record on the detached
// view and on management commands. Stored history is unchanged until review.
export function reviewStatus(ctx: Context, r: Row, item: Row) {
  if(completedPlan(ctx,r,item))return {state:'已交回',reason:'人工拆分已完整，保留原负责人，后续按步骤领取',retryAt:''}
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
type QueueChecks = {
  lookup: ReturnType<typeof dependencyLookup>, decisions: Map<string, Row[]>,
  blocks: ReturnType<typeof blockerIndex>, versions: Set<string>, active: number
}
function waiting(ctx: Context, w: Work, checks?: QueueChecks): string {
  const { kind, req, item } = w
  if (kind === 'maintenance') {
    if (item.ruleId && !ctx.data.maintenanceRules?.some((r:Row)=>r.id===item.ruleId && r.enabled)) return '周期维护规则已停用'
    if (item.version && !(checks?.versions.has(item.version) ?? versionOpen(ctx,item.version))) return '维护版本不可执行'
    return Date.parse(item.dueAt) > now(ctx) ? '尚未到期' : ''
  }
  if (kind === 'bug' && (item.state==='已挂起'||!req?.autonomy)) return item.state==='已挂起' ? '缺陷已挂起' : ''
  if (!req || req.state !== '已排期' || !req.version || ['已验收','已上线'].includes(req.stage)) return '需求不可执行'
  if (!(checks?.versions.has(req.version) ?? versionOpen(ctx,req.version))) return '版本不可执行'
  const decisions=checks ? checks.decisions.get(req.id) : ctx.data.decisions
  if (kind==='task' && item.pendingImpact) return '等待人工核对交付影响范围'
  if (['受阻','待讨论','待完善','待发起人确认'].includes(req.stage) || req.manualHold || req.hold) return '需求已暂停'
  // A fix and its retest consume the decision for the linked task. They
  // must not wait on a different branch or on the bug they are resolving.
  const subject=kind==='bug' ? w.task : item
  if (req.pendingDecisions?.length || subject?.pendingDecisions?.length || decisions?.some((d: Row) => d.req === req.id && !d.informational && d.state === '待决策' &&
      ((!d.task && !d.tasks?.length) || (subject && (d.task === subject.id || d.tasks?.includes(subject.id)))))) return '等待产品决定'
  if(kind==='bug')return ''
  if(stepFor(ctx,w)==='assist'){
    const help=item.assists.at(-1)
    if(help.supportTask && !req.tasks.some((t:Row)=>t.id===help.supportTask&&t.state==='已完成'&&t.owner===item.helper))return '等待协助任务独立验证'
  }
  if ((item.state === '待协助' || item.helper) && stepFor(ctx,w)!=='assist') return '等待协助'
  if (item.dependsOn?.length) {
    const lookup=checks?.lookup ?? dependencyLookup()
    if(item.dependsOn.some((id:string)=>lookup(req.tasks,id)?.state!=='已完成'))return '前置任务未完成'
  }
  return ''
}
export function liveReason(ctx: Context, run: Row, w: Work, rules=policyForWork(ctx,policy(ctx))(w)): string {
  if (!activeAgent(ctx, run.agentId)?.capabilities?.includes(run.action)) return '委托已失效'
  if (!(Date.parse(run.expiresAt) > now(ctx))) return '执行权到期，须核对外部进程及成果'
  const cost=costLimit(run,rules)
  if (cost.reason) return cost.reason
  if (rules.mode === 'manual' || rules.paused || (run.automatic && rules.mode!=='auto') ||
      !permits(rules,run.agentId,run.action) || !inScope(w, rules)) return '自动化规则已收紧，须核对后交回'
  if (run._baseline !== baseline(w)) return '工作目标或修订已变化，须核对成果'
  // A bug submission must still refer to the task reviewed at claim time.
  // Older leases predate this field and retain their original checks.
  if (w.kind==='bug' && run._linkedRevision!=null && run._linkedRevision!==w.task?.revision) return '关联任务已变化，须核对成果'
  if(w.req?.autonomy && (run.step!==(stepFor(ctx,w)??run.action) || (run.step==='assist' && w.item.assists.at(-1).helperId!==run.agentId)))return '执行步骤已变化'
  return orderBlock(ctx,w,run.action)||waiting(ctx, w)
}
function actionFor(w: Work): Action | undefined {
  const { kind, item } = w
  if (kind === 'requirement') {
    if (!item.tasks?.length && item.state==='已排期' && item.version && !['已验收','已上线'].includes(item.stage)) return 'plan'
  } else if (kind === 'task') {
    if (['待联调','待测试'].includes(item.resumeState || item.state)) return 'verify'
    if (['待领取','进行中','待返工','待协助'].includes(item.state)) return 'develop'
  } else if (kind === 'bug') {
    const stage=item.state==='已挂起' ? item.previousState : item.state
    if (stage === '待复测') return 'verify'
    if (['待领取','复测驳回','修复中'].includes(stage)) return 'fix'
  } else if (item.state !== '已完成') return 'maintain'
}
// A human developer cannot bypass independent verification by using a verify
// agent they personally issued. Distinct agents issued by one PM may verify each other.
export function samePersonOrIssuer(ctx: Context, item: Row, actorId: string | undefined, name: string): boolean {
  const last = item.rounds?.at(-1)
  if (item.owner === name || last?.by === name || (actorId && last?.byId === actorId)) return true
  if (!actorId) return false
  const grant = ctx.data.agents.find((a: Row) => a.id === actorId)
  if (!grant?.issuedBy) return false
  if (last?.byId && last.byId === grant.issuedBy) return true
  const issuer = ctx.data.members.find((m: Row) => m.id === grant.issuedBy && m.kind === 'human')
  return !!issuer && (item.owner === issuer.name || last?.by === issuer.name)
}
function assignment(ctx: Context, item: Row, action: Action, name: string, actorId?: string) {
  if (action === 'verify') return samePersonOrIssuer(ctx, item, actorId, name) ? '需要独立验证人' : ''
  return item.owner && item.owner !== name ? '已有其他负责人' : ''
}
export function blockedByBug(ctx:Context,w:Work,action?:Action,blocks?:ReturnType<typeof blockerIndex>) {
  if(w.kind!=='task' && !(w.kind==='requirement' && action==='develop'))return false
  if(blocks)return blocks.has(w.req!.id,w.item.id)
  return ctx.data.bugs.some(b => isBlocking(b) && (b.task ? b.task===w.item.id : !b.req || b.req===w.req?.id))
}
function blocked(ctx: Context, w: Work, action: Action, last: Row | undefined, rules: EffectivePolicy, checks: QueueChecks) {
  if (rules.paused || rules.mode === 'manual') {
    const project=policy(ctx)
    return project.paused || project.mode==='manual' ? '项目自动化已暂停' : '单项策略已暂停自动化'
  }
  if (!inScope(w,rules)) return '不在项目授权版本或交付端范围内'
  if (!rules.capabilities.includes(action)) return '项目或单项策略未开放该动作'
  if (last && [running, ...frozen].includes(last.state)) return last.state === running && Date.parse(last.expiresAt) > now(ctx) ? '执行权已占用' : '等待人工核对'
  if (rules.maxCost===0) return '单轮费用上限为 0，暂不领取'
  if (lostOwner(ctx,w.item,w,rules)) return '等待人工核对'
  if (last?.action === action && takenOver(last,w.item,ctx.data.events) && !completedPlan(ctx,last,w.item)) return '人工已接管'
  if (last?.state === '已失败' && (!last.retryAt || last.failures > rules.maxRetries)) return '等待人工处理'
  if (last?.retryAt && Date.parse(last.retryAt) > now(ctx)) return '故障退避中'
  const { item } = w
  if (blockedByBug(ctx,w,action,checks.blocks)) return '等待关联阻塞缺陷解除'
  if (action==='verify' && w.kind!=='requirement' && (!item.build || !item.rounds?.length)) return '缺少候选构建或交付轮次'
  const orderReason=orderBlock(ctx,w,action)
  if(orderReason)return orderReason
  if (ctx.actor.kind==='agent') {
    const reason=stepFor(ctx,w)==='integrate'?'':stepFor(ctx,w)==='assist' ? item.assists.at(-1).helperId===ctx.actor.id?'':'等待指定协助端' : assignment(ctx,item,action,ctx.actor.name,ctx.actor.id)
    if (reason) return reason
  }
  if (checks.active >= rules.maxConcurrent) return '项目执行槽位已满'
  return waiting(ctx, w, checks)
}
// The human queue and the command handler evaluate the same limits against
// the same project revision. A valid grant does not imply an online worker.
export function candidates(ctx: Context, pending:Work[]=[], preferDevelopment=false): Candidate[] {
  const work=objects(ctx)
  return candidatesFor(ctx,pending.length ? [...work,...pending] : work,preferDevelopment)
}

export function candidatesFor(ctx:Context, work:Iterable<Work>, preferDevelopment=false): Candidate[] {
  const access=ctx.actor.kind==='agent' ? rights(ctx) : undefined
  const grants=access ? [] : ctx.data.agents.filter(a=>activeAgent(ctx,a.id))
  const resolve=policyForWork(ctx,access?.rules ?? policy(ctx))
  const latest = lastRuns(ctx)
  // Back off per actor, including when several clients successively give the
  // same item back. Manual claims and a fresh human requeue remain immediate.
  const yielded = new Map<string,Map<string,Row>>()
  for (const r of ctx.data.runs) {
    const key = workKey(r.kind,r.workId)
    if (!r.autoAfter) yielded.delete(key)
    else if ((!access || r.agentId===ctx.actor.id) && Date.parse(r.autoAfter)>now(ctx)) {
      const actors=yielded.get(key) ?? new Map<string,Row>()
      actors.set(r.agentId,r)
      yielded.set(key,actors)
    }
  }
  const active = [...latest.values()].filter(r => r.state === running && Date.parse(r.expiresAt) > now(ctx)).length
  const queue: Candidate[] = []
  const blocks=blockerIndex(ctx.data.bugs)
  const decisions = new Map<string,Row[]>()
  for(const decision of ctx.data.decisions){
    if(decision.informational||decision.state!=='待决策')continue
    const related=decisions.get(decision.req)
    if(related)related.push(decision)
    else decisions.set(decision.req,[decision])
  }
  const availableGrants = new Map<Action,Row[]>()
  const versions=new Set<string>(ctx.data.versions.filter(isOpenVersion).map(version=>version.name))
  const checks={active,blocks,decisions,versions,lookup:dependencyLookup()}
  const seenSince=now(ctx)-120000
  for (const w of work) {
    const { item, kind, req } = w
    const step=stepFor(ctx,w)
    let action:Action|undefined = step==='integrate'||step==='plan'||step==='assist'&&item.assists.at(-1).kind==='conflict'?'plan':step==='review'?'verify':actionFor(w)
    if (!action) continue
    const rules=resolve(w)
    if (kind === 'requirement' && action === 'plan' && step!=='integrate' && !item.tasks?.length && singleScope(item.ends, item.tasks)) {
      // Prefer the established planning contract for dual-purpose clients unless
      // they explicitly ask to develop. An assigned developer needs no plan grant.
      const available = (a: 'develop' | 'plan') => access
        ? access.capabilities.includes(a) && permits(rules, ctx.actor.id, a)
        : grants.some(g => (!item.owner || item.owner === g.name) && g.capabilities.includes(a) && permits(rules, g.id, a))
      if (available('develop') && (preferDevelopment || !available('plan'))) action = 'develop'
    }
    if (access && (!access.capabilities.includes(action) || !inScope(w,rules) || !permits(rules,ctx.actor.id,action))) continue
    if (kind !== 'bug' && req && (req.state !== '已排期' || !req.version || ['已验收','已上线'].includes(req.stage))) continue
    const key = workKey(kind,item.id)
    const prior = latest.get(key)
    let last = prior && !reopenedSince(prior,item) ? prior : undefined
    if (last && endedVerification(last,item,ctx.data.events)) {
      // Carry the rejection count across rework. A technical failure belongs
      // to the previous verification and cannot delay the next assignment.
      last = {...last,state:'已交回',failures:0,retryAt:''}
    }
    function cooldown(agentId:string):string|undefined {
      const release=yielded.get(key)?.get(agentId)
      if (!release) return
      return release.action===action && !reopenedSince(release,item) &&
        (action!=='verify' || sameVerification(release,item,ctx.data.events)) ? release.autoAfter : undefined
    }
    let autoAfter=access ? cooldown(ctx.actor.id) : undefined
    let reason = blocked(ctx, w, action, last, rules, checks)
    // A verifier can report the defect before committing the task verdict.
    // Do not lease that new bug against a parent revision about to change.
    if (!reason && kind==='bug' && action==='fix' && item.task && item.state==='待领取') {
      const review=latest.get(workKey('task',item.task))
      if (review?.action==='verify' && review.state===running && review.agentId===item.authorId &&
          item.created>=review.startedAt && Date.parse(review.expiresAt)>now(ctx)) reason='等待本轮任务验证结束'
    }
    let eligibleCount:number|undefined, availability:string|undefined
    if (!access) {
      let capable=availableGrants.get(action)
      if(!capable){
        capable=grants.filter(grant=>grant.capabilities?.includes(action))
        availableGrants.set(action,capable)
      }
      const allowed=!inScope(w,rules)||!rules.capabilities.includes(action) ? [] :
        rules.agentIds ? capable.filter(grant=>permits(rules,grant.id,action)) : capable
      const eligible=step==='integrate'?allowed:step==='assist'?allowed.filter(a=>a.id===item.assists.at(-1).helperId):action==='verify'||item.owner ? allowed.filter(a=>!assignment(ctx,item,action,a.name,a.id)) : allowed
      eligibleCount=eligible.length
      if (!reason && !eligibleCount) {
        const assigned=action!=='verify' && item.owner && ctx.data.agents.find(a=>a.name===item.owner)
        if (assigned && !activeAgent(ctx,assigned.id)) reason='原负责人的委托已失效，等待管理者核对交回'
        else if (assigned && !permits(rules,assigned.id,action)) reason='原负责人不在单项授权范围，等待管理者核对'
        else if (!allowed.length) reason=rules.agentIds ? '单项范围内没有获授权的执行端' : '没有获授权的执行端'
        else reason=action==='verify' ? '需要独立验证人' : '已有其他负责人'
      }
      if (!reason) {
        const ready=yielded.has(key)?eligible.filter(a=>!cooldown(a.id)):eligible
        const seen=ready.some(a=>['daemon','scheduled'].includes(a.clientMode) && Date.parse(a.lastSeen)>seenSince)
        if (rules.mode==='mixed') availability='仅可按编号领取'
        else if (!ready.length) {
          autoAfter=eligible.map(a=>cooldown(a.id)!).sort()[0]
          availability='等待主动交回后的自动领取间隔，可按编号领取'
        } else availability=seen ? '等待执行端领取' : '可领取，近两分钟无自动执行端联系'
      }
    }
    const priority = item.block ? 0 : item.priority === '高' || req?.urgent ? 1 : item.priority === '低' ? 3 : 2
    queue.push({ ...w, action, reason, last, priority, autoAfter, rules, eligibleCount, availability, nextRound:(prior?.round ?? 0) + 1 })
  }
  return queue.sort((a,b) => a.priority - b.priority ||
    String(a.item.dueAt ?? a.item.updated ?? '').localeCompare(String(b.item.dueAt ?? b.item.updated ?? '')) ||
    a.item.id.localeCompare(b.item.id))
}
