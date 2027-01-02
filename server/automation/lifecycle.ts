import {permitsDuty} from '../../src/roles.ts'
import { uid, type Context } from '../core.ts'
import {resumeAfterRepair} from '../work/evidence.ts'
import {sumReported} from '../run-metrics.ts'
import {independentTaskTester,linkedIssues} from './autonomy.ts'
import {orderFiles} from './material-readiness.ts'
import {distinctBuild} from './contract.ts'
import { canRepair, canRetest } from '../extra/bugs.ts'
import { baseline, checkRevision, conflict, deny, digest, findWork, frozen, invalid, iso, lastRuns, liveReason, lostOwner, manager, now, objects, policy, reviewStatus, running, verificationKey, workKey, type Row, type Work } from './queue.ts'
import { costLimit, policyForWork } from './limits.ts'
import { maintenance, maintenanceRule, ownsMaintenance, ruleStatus } from './maintenance.ts'
import { reproductionMedia, runView } from './view.ts'
import {attention} from './attention.ts'
import {orderConsumption} from './order-limits.ts'
import {holdApprovals} from './rollout-state.ts'
import {repairRoute,routeInvestigation} from './repair-route.ts'
import {incidentRepair,repairStatus} from './incident-repair.ts'

export function event(ctx: Context, type: string, r: Row) {
  ctx.emit(type, { id:r.id, revision:r.revision, kind:r.kind, workId:r.workId, state:r.state, round:r.round,
    agentId:r.agentId, by:ctx.actor.name, progress:r.progress, next:r.next, risk:r.risk, reason:r.reason,
    cost:r.cost, costUnit:r.costUnit, maxCost:r.maxCost })
}
export function change(ctx: Context, type: string, run: Row, patch: Row) {
  // Keep failure facts across manual checks and requeues. The per-lease
  // retry counter may be reset by a manager, the order total may not.
  if(run.orderId&&!run.failedAt&&(run.state==='已失败'||patch.state==='已失败')){
    const failure=run.state==='已失败'?run:patch
    if((failure.outcome??run.outcome)!=='驳回'){
      const reason=String(failure.reason??'').trim().replace(/\s+/g,' ').toLowerCase()
      run.failedAt=run.endedAt??ctx.now
      run.failureKey=digest(JSON.stringify([run.workId,run.step,failure.category??'',failure.transient?.cause??reason]))
      if(failure.retryAt)run.scheduledRetryAt=failure.retryAt
    }
  }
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
  if(run.orderId&&run.kind==='task'&&run.action==='verify'&&run.state==='已交回'&&
    (type==='automation.requeue'||type==='automation.release'))resumeAfterRepair(ctx,run.orderId,run.workId)
  return runView(run)
}
// A material edit can unblock a fresh read, never a previous execution.
// Keep the failure, assignment and budgets. The ordinary queue still checks
// the current grant, blockers and all limits before creating a new lease.
export function recheckMaterials(ctx:Context,req:Row){
  const files=new Set(orderFiles(req))
  let changed=false
  for(const r of lastRuns(ctx).values()){
    const waiting=r._unreadMaterials
    if(!waiting||r.state!=='已失败'||r.orderId!==req.id||r._version!==req.version||r.checkedAt)continue
    const issues=waiting.media.length?linkedIssues(ctx,req).filter(b=>
      r.kind==='bug'?b.id===r.workId:r.step==='review'&&b.state==='已关闭'):[]
    if(waiting.media.length&&r.kind==='bug'&&!issues.length)continue
    const media=new Set(issues.flatMap(b=>reproductionMedia(b).map(file=>file.id)))
    const replaced=waiting.attachments.some((url:string)=>!files.has(url))||waiting.media.some((id:string)=>!media.has(id))
    // Restoring the unread original before pickup cancels the retry again.
    const ready=replaced&&!req.autonomy.materialIssues?.length
    if(ready===!!r.retryAt)continue
    change(ctx,'automation.materials',r,{retryAt:ready?ctx.now:''})
    changed=true
  }
  return changed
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
      if (to && kind==='task' && (!req || !permitsDuty(ctx.actor,'verify','qa') || !independentTaskTester(ctx,req,item)))
        deny('请由有验证权限且未参与本项开发或关联修复的测试人接管')
      if (!['待复测','待联调','待测试'].includes(item.state)) conflict('待验证工作已变化')
      return
    }
  } else if (item.owner && item.owner !== (r.takenBy || r.agent)) conflict('负责人已更换，请核对最新归属')
  if (kind === 'requirement') {
    const supplement=item.autonomy&&r.orderId===item.id&&r.step==='plan'
    if (item.tasks?.length&&!supplement || item.state !== '已排期' || ['已验收','已上线'].includes(item.stage)) conflict('需求当前不能重新分配')
    // A missing clause reopens coordination only. Preserve existing authors,
    // deliveries and the parent stage while handing that responsibility over.
    if (!item.tasks?.length&&!item.hold && !item.pendingDecisions?.length) item.stage = to ? '进行中' : '待领取'
  } else if (kind === 'bug') {
    if (!['待领取','修复中','复测驳回'].includes(item.state)) conflict('缺陷已不在修复队列')
    item.state = to ? '修复中' : '待领取'
  } else {
    if (!(kind==='maintenance'&&item.routine&&item.state==='待核对')&&!['待领取','进行中','待返工','待协助'].includes(item.state)) conflict('请先核对任务状态和其他等待')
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
function configureItem(ctx: Context,input:Row) {
  if (!manager(ctx)) deny()
  const {inherit=[],...p}=input
  const work=findWork(ctx,{kind:p.kind,workId:p.id})
  const policies:Row[]=ctx.data.itemPolicies ??= []
  const i=policies.findIndex(row=>row.kind===p.kind && row.id===p.id)
  const previous=policies[i]
  checkRevision(previous ?? {revision:0},p.revision)
  // Older editors omit conditions they cannot display. Only an explicit
  // reset may lift one. The reset instruction is never a stored permission.
  for(const key of inherit)if(p[key]!==undefined||key==='maxCost'&&p.costUnit!==undefined)
    invalid('同一项限制不能同时设置和恢复继承')
  if(p.humanAcceptance!==undefined&&p.kind!=='requirement')invalid('请在父需求设置真人验收')
  if(p.humanAcceptance===undefined&&previous?.humanAcceptance)p.humanAcceptance=true
  if(p.humanAcceptance===false)delete p.humanAcceptance
  if(p.pauseDelivery!==undefined&&(p.kind!=='requirement'||!work.item.autonomy?.source))invalid('请在托管需求上设置交付限制')
  if(p.pauseDelivery===undefined&&previous?.pauseDelivery)p.pauseDelivery=true
  if(p.pauseDelivery===false)delete p.pauseDelivery
  if(p.pauseDelivery&&!previous?.pauseDelivery)holdApprovals(ctx,work.item)
  if(p.expiresAt||p.environments||p.maxCost!=null||p.costUnit){
    const a=work.req?.autonomy??work.item.incident??work.item.routine
    if(!a)invalid('环境、期限与费用限制仅适用于自主执行和受托维护')
    if(p.expiresAt&&Date.parse(p.expiresAt)<=now(ctx)&&p.expiresAt!==previous?.expiresAt)invalid('请选择将来的授权截止时间')
    const environments=[a.environment,a.source?.production].filter(Boolean)
    if(p.environments?.some((e:string)=>!environments.includes(e)))invalid('只能限定已获准的环境')
    if((p.maxCost==null)!==(!p.costUnit))invalid('请同时填写单轮费用上限和费用单位')
    const inherited=policyForWork({...ctx,data:{...ctx.data,itemPolicies:policies.filter((_,n)=>n!==i)}},policy(ctx))(work)
    if(p.expiresAt&&inherited.expiresAt&&Date.parse(p.expiresAt)>Date.parse(inherited.expiresAt))invalid('授权截止不能晚于上级期限')
    if(p.maxCost!=null&&(inherited.maxCost!=null&&(p.maxCost>inherited.maxCost||p.costUnit!==inherited.costUnit)||
      a.budget&&(p.costUnit!==a.budget.unit||p.maxCost>a.budget.limit)))invalid('请使用上级费用单位，单轮费用不得超过上级限额')
  }
  for(const key of ['expiresAt','environments','maxCost']){
    if(p[key]!==undefined||inherit.includes(key)||previous?.[key]===undefined)continue
    p[key]=previous[key]
    if(key==='maxCost')p.costUnit=previous.costUnit
  }
  if (p.agentIds?.some((id:string)=>!ctx.data.agents.some(a=>a.id===id))) invalid('请选择本项目的执行端')
  const record={...p,revision:p.revision+1,by:ctx.actor.name,updated:ctx.now}
  if (i<0) policies.push(record)
  else policies[i]=record
  reconcile(ctx,w=>w.kind===p.kind && w.item.id===p.id || p.kind==='requirement' && w.req?.id===p.id ||
    p.kind==='task' && w.task?.id===p.id)
  ctx.emit('automation.itemPolicy',{id:p.id,kind:p.kind,revision:record.revision})
  return record
}
function raiseBudget(ctx:Context,p:Row){
  if(!manager(ctx))deny()
  const req=ctx.data.requirements.find(r=>r.id===p.id&&r.autonomy?.budget)
  if(!req||req.state!=='已排期'||['已验收','已上线'].includes(req.stage))conflict('请核对原自主需求及预算')
  checkRevision(req,p.revision)
  const {budget}=req.autonomy
  if(p.unit!==budget.unit||p.prior!==budget.limit||p.limit<=budget.limit)conflict('只能按原单位追加当前额度，请核对最新授权')
  const runs=ctx.data.runs.filter(r=>r.orderId===req.id)
  if(runs.some(r=>[running,...frozen].includes(r.state)||r.cost==null||r.costUnit!==p.unit||r.metered&&!r.settledAt)){
    conflict('请先核清在途作业与各轮实报，追加额度不会续开原执行权')
  }
  if(sumReported(runs.map(r=>r.cost))>=p.limit)invalid('新额度须高于已核实的费用')
  ;(req.autonomy.budgetHistory??=[]).push({prior:p.prior,limit:p.limit,unit:p.unit,reason:p.reason,byId:ctx.actor.id,at:ctx.now,revision:req.revision})
  budget.limit=p.limit
  touch(ctx,req,'追加自主执行额度至 '+p.limit+' '+p.unit)
  ctx.emit('automation.orderBudget',{id:req.id,revision:req.revision,by:ctx.actor.name,prior:p.prior,limit:p.limit,unit:p.unit})
  return {id:req.id,revision:req.revision,limit:p.limit,unit:p.unit}
}
export function reconcile(ctx:Context, affected?:(work:Work)=>boolean) {
  // Lowering budgets never extends an existing grant or deadline.
  const resolve=policyForWork(ctx,policy(ctx))
  const entries=new Map([...objects(ctx)].map(w=>[workKey(w.kind,w.item.id),w]))
  const shares=new Map<string,number>()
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
    const outside=liveReason(ctx,r,work,rule)
    const {maxCost,costUnit}=costLimit(r,rule)
    Object.assign(r,{maxCost,costUnit})
    // Shrink simultaneous reservations proportionally. Lowering the number
    // of available slots only blocks new claims, it cannot reassign live work.
    if(work.req?.autonomy&&rule.orderLimits?.totalMinutes&&!shares.has(work.req.id)){
      const used=orderConsumption(ctx.data.runs.filter(n=>n.orderId===work.req!.id),work.req,now(ctx))
      const left=rule.orderLimits.totalMinutes*60000-used.spent
      shares.set(work.req.id,used.missing?0:Math.min(1,Math.max(0,left)/Math.max(1,used.reserved)))
    }
    const share=shares.get(r.orderId)??1
    const deadline = Math.min(Date.parse(r.deadline), Date.parse(r.startedAt) + rule.maxMinutes * 60000,
      rule.expiresAt?Date.parse(rule.expiresAt):Infinity,now(ctx)+Math.floor((Date.parse(r.deadline)-now(ctx))*share))
    const until = Math.min(Date.parse(r.expiresAt), now(ctx) + rule.leaseSeconds * 1000, deadline)
    const reason = outside || (until <= now(ctx) ? '执行预算已耗尽' :
      !affected && ++slots > rule.maxConcurrent ? '并发额度已变更' : '')
    if (reason) change(ctx, 'automation.pause', r, {state:'已暂停', reason})
    else if (until < Date.parse(r.expiresAt) || deadline < Date.parse(r.deadline)) {
      change(ctx,'automation.limit',r,{expiresAt:iso(until), deadline:iso(deadline)})
    }
  }
}
export function investigateIncident(ctx:Context,item:Row,p:Row){
  if(!ownsMaintenance(ctx,item)||!item.incident&&!item.routine)deny('仅本次受托维护执行人可以提交诊断')
  checkRevision(item,p.revision)
  if(item.state!=='进行中'||item.incident?.resolution)conflict('当前维护项已有新的状态，请核对最新记录')
  const finding={evidence:p.evidence,next:p.next,at:ctx.now,byId:ctx.actor.id}
  if(item.routine){
    if(p.repairBasis)invalid('周期维护只接受检查结果和建议')
    ;(item.suggestions??=[]).push(finding)
    touch(ctx,item,'保存周期维护建议，等待核对')
    item.state='待核对'
  }else{
    item.incident.investigation={...finding,eventId:item.incident.eventId,...(p.repairBasis&&{repairBasis:p.repairBasis})}
    touch(ctx,item,'保存调查结果并等待恢复')
    item.state='等待恢复'
    routeInvestigation(ctx,item)
  }
  item.owner='';delete item.ownerId
  ctx.emit('maintenance.investigate',{id:item.id,revision:item.revision})
  // Let the originating worker verify its own submission after a lost reply
  // without returning the incident history or linked repair to this lease.
  return {id:item.id,revision:item.revision,state:item.state,
    investigationDigest:digest(JSON.stringify([p.evidence,p.next,p.repairBasis??null])),
    ...(item.routine&&{ruleId:item.ruleId,occurrence:item.occurrence})}
}
export function completeMaintenance(ctx: Context, p: Row, run?:Row) {
  const item = ctx.data.maintenance.find((m:Row) => m.id === p.id)
  if (!item || !ownsMaintenance(ctx,item)) deny('仅当前维护执行人可提交完成依据')
  checkRevision(item,p.revision)
  if (item.state !== '进行中') conflict('当前维护项不可完成')
  if(item.incident&&!item.incident.resolution)conflict('监控事件仍未收到获准来源的恢复或误报依据')
  if(item.incident){
    const status=repairStatus(ctx,item.incident)
    if(status.reason)conflict(status.reason)
    if(status.verified)item.incident.verifiedRepair=status.verified
  }
  if(p.routine&&(!item.routine||ctx.actor.kind!=='agent'))deny('仅限已登记的本期维护执行端提交自动检查结果')
  if(item.routine&&ctx.actor.kind==='agent'){
    const proof=p.routine
    if(!proof||run?.routineId!==item.ruleId||proof.ruleId!==item.ruleId||proof.occurrence!==item.occurrence||
      ctx.actor.id!==item.routine.agentId)conflict('请核对周期维护的执行端、原规则和期次')
    const {repair,regression}=proof
    if(proof.check==='passed'){
      if(repair||regression)invalid('未发现问题时不得附带修复')
    }else{
      if(!item.routine.repair||!run?.repairAllowed)deny('本期只允许检查，有问题时请提交处理建议')
      if(!repair||repair.code===item.routine.base||!distinctBuild(repair.code,repair.build)||!regression?.pass||
          regression.code!==repair.code||regression.build!==repair.build)conflict('修复须交回新提交、产物及同一版本通过的回归依据')
    }
    item.routineResult={...proof,runId:run!.id,byId:ctx.actor.id,at:ctx.now}
  }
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
  if (type === 'automation.orderBudget') return raiseBudget(ctx,p)
  if (type === 'automation.repairRoute')return repairRoute(ctx,p)
  if (type === 'automation.incidentRepair') return incidentRepair(ctx,p)
  if(type==='automation.ackAttention'){
    if(!manager(ctx))deny()
    const req=ctx.data.requirements.find(r=>r.id===p.id&&r.autonomy)
    if(!req)invalid('请核对原需求')
    checkRevision(req,p.revision)
    const issue=attention(ctx).find(i=>i.id===p.id&&i.key===p.key)
    if(!issue)conflict('当前卡点已变化，请重新查询')
    if(!issue.acknowledgedAt){
      ;(req.autonomy.attention??=[]).push({key:p.key,byId:ctx.actor.id,at:ctx.now,workId:issue.workId,step:issue.step})
      ctx.emit(type,{id:req.id,revision:req.revision})
    }
    return {id:req.id,key:p.key,acknowledged:true}
  }
  if(type==='automation.observe'){
    if(!manager(ctx))deny()
    const req=ctx.data.requirements.find(r=>r.id===p.id&&r.autonomy)
    if(!req)invalid('请核对自主执行需求')
    checkRevision(req,p.revision)
    if(['regression','noRegression'].includes(p.kind)&&req.stage!=='已上线')conflict('请先核实实际发布记录')
    if(p.severity&&p.kind!=='regression')invalid('仅已确认的回归可登记严重程度')
    const release=ctx.data.releases.find(r=>r.id===req.release&&r.requirements?.includes(req.id))
    if(['regression','noRegression'].includes(p.kind)&&(!release||!(Date.parse(release.time)<=now(ctx))))conflict('请核实当前发布及观察起点')
    const observations:Row[]=req.autonomy.observations??=[]
    const prior=observations.find(r=>r.key===p.key)
    if(prior){
      if(prior.kind!==p.kind||prior.evidence!==p.evidence||prior.byId!==ctx.actor.id||prior.severity!==p.severity||prior.release!==(req.release??null))conflict('原测量标识已用于其他记录')
      return prior
    }
    const row={...p,byId:ctx.actor.id,at:ctx.now,release:req.release??null,
      ...(['regression','noRegression'].includes(p.kind)&&{observedFrom:release!.time,observedUntil:ctx.now})}
    observations.push(row)
    ctx.emit(type,{id:req.id,revision:req.revision})
    return row
  }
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
  if((r.orderId||r.routineId||r.incidentId) && !p.evidence?.trim())conflict('自主执行须记录原作业已经停止或隔离及现场核对的依据')
  if (take && work.kind === 'bug' && !(r.action === 'verify' ? canRetest(ctx,work.item) : canRepair(ctx.actor))) {
    deny('接管人须有本轮修复或独立复测权限，可核对后交回队列')
  }
  if(p.carryDraft){
    if(!manager(ctx)||take||!work.req?.autonomy||r.state!=='已失败'||!['develop','fix'].includes(r.step)||
      p.carryDraft!==r._draft||r._baseline!==baseline(work)||r._base!==work.req.autonomy.base||r.metered&&!r.settledAt)
      conflict('仅可交接当前任务、基线和原失败轮次下已核实的自测草稿')
  }
  const to = take ? ctx.actor.name : ''
  if (take && r.action === 'verify') r._verification = verificationKey(work.item)
  transfer(ctx,work,r,to)
  handoff(ctx,r,p)
  return change(ctx,type,r,{ state:take ? '已接管' : '已交回', ...(take ? {takenBy:to} : {}),
    ...(p.carryDraft&&{_carryDraft:p.carryDraft,_handback:baseline(work)}),
    checkedBy:ctx.actor.name, checkedAt:ctx.now, reason:p.reason, retryAt:'', autoAfter:'', failures:0, rejections:0 })
}
