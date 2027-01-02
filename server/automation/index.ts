import { commitId,distinctBuild } from './contract.ts'
import {agentSignoff,coversDelivery,checkProductIntake,chooseTemplate,productQueue,templatePreview,checkTemplateStep} from './templates.ts'
import {boundTemplate,templateCheckpoints} from './template-versions.ts'
import {allocationReason,remainingTime} from './order-limits.ts'
import {improve} from './learning.ts'
import { followUp, independentTaskTester, workerReason, returnIntegration, orderMetadata, orderLimit, stepFor, validatePlan, workflowResult } from './autonomy.ts'
import { blockerIndex } from '../../src/work/blockers.ts'
import {unresolvedIntents,unsettledRollout} from './assurance.ts'
import {applyAdjustment,checkAdjustment,recheckable,takeSupport} from './coordination.ts'
import {invalidHelper,replaceablePlanner,restrictedReply} from './continuity.ts'
import {retestedRepair,reviewImpact} from '../work/evidence.ts'
import {contentRevision,record,refreshStage} from '../work/model.ts'
import { directExecution } from '../work/tasks.ts'
import { type Requirement } from '../work/model.ts'
import { randomUUID } from 'node:crypto'
import type { ZodType } from 'zod'
import { fail, uid, type Context } from '../core.ts'
import { append } from '../work/signals.ts'
import { executionContext } from './context.ts'
import {canWaitForMaterials} from './material-readiness.ts'
import { actions, agentCommands, commands, invalidField, management, STATELESS_AGENT_CAPABILITIES, type Capability, type Command, type Policy } from './contract.ts'
import { dispatch } from './guard.ts'
import {addressedComment,agentTargets,replyToMention} from './mentions.ts'
import { change, completeMaintenance,investigateIncident, event, handoff, manage, transfer } from './lifecycle.ts'
import { baseline, blockedByBug, candidates, checkRevision, conflict, deny, digest, findWork, incidentAccess,inScope, invalid, iso, liveReason, manager, activeAgent,
  now, policy, productInScope, readySince, rights, running, slotWait, verificationKey, type Candidate, type Row, type Work } from './queue.ts'
import { itemView, overlaps, ownsRunAccess, pick, reproductionMedia, runView } from './view.ts'
import { costLimit, permits, policyForWork } from './limits.ts'
import { materialize, schedule } from './maintenance.ts'
export { CAPABILITIES } from './contract.ts'
export { guard } from './guard.ts'
export { pauseAgentRuns, reconcile, revokeRuns } from './lifecycle.ts'
export {recheckMaterials} from './lifecycle.ts'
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
function automaticWait(ctx:Context,c:Candidate,p:Row){
  const reason=workerReason(ctx,c,p)
  if(reason||c.invitation||!c.req?.autonomy||!p.profile||c.action==='verify')return reason
  return ctx.pickupWait?.(c,p.profile.worker,p.profile.base)??''
}
// An explicit action filter wins over an invitation when projecting work.
// When both starts are usable, the queue can follow this actor's invitation.
function startAction(p:Row,automatic:boolean){
  if(!automatic)return p.action==='plan'||p.action==='develop'?p.action:undefined
  const requested=(action:string)=>!p.actions||p.actions.includes(action)
  if(!requested('develop'))return 'plan'
  if(!requested('plan')||p.profile?.steps.includes('develop')&&!p.profile.steps.includes('plan'))return 'develop'
  if(p.profile?.steps.includes('plan')&&!p.profile.steps.includes('develop'))return 'plan'
}
// Both the read-only dispatch stream and the locked pickup use the same
// queue. Rechecking the exact target prevents a stale push taking another job.
function automaticCandidate(ctx:Context,p:Row,skip?:(candidate:Candidate)=>boolean){
  const {rules,capabilities}=rights(ctx)
  const due=!rules.paused&&capabilities.includes('maintain')&&(!p.actions||p.actions.includes('maintain'))
    ? schedule(ctx).filter(s=>!s.reason).map(s=>s.work):[]
  const target=p.dispatch
  const queue=candidates(ctx,due,startAction(target?{actions:[target.action]}:p,true))
  const initial=queue.find(c=>c.rules.mode==='auto'&&!c.reason&&!c.autoAfter&&
    (!p.actions||p.actions.includes(c.action))&&(!p.ends?.length||inScope(c,{...c.rules,ends:p.ends}))&&
    (!target||target.kind===c.kind&&target.id===c.item.id&&target.revision===c.item.revision&&target.action===c.action)&&
    !skip?.(c)&&!automaticWait(ctx,c,p))
  return {queue,initial}
}
export function dispatchOffer(ctx:Context,p:Row,skip:(candidate:Work)=>boolean){
  const {rules,capabilities}=rights(ctx)
  if(rules.mode!=='auto'||rules.paused)fail(409,'项目未开放主动派工','DISPATCH_PAUSED')
  if(!p.actions.some((a:Capability)=>capabilities.includes(a)))deny('当前委托不含所选的派工职责')
  if(p.actions.includes('accept')&&capabilities.includes('accept')&&!p.profile){
    const [row]=productQueue(ctx,0,w=>!skip(w)&&(!p.ends?.length||inScope(w,{...rules,ends:p.ends}))).items
    if(row)return {dispatch:{kind:'requirement',id:row.id,revision:row.revision,action:'accept'}}
  }
  if(!actions.some(a=>p.actions.includes(a)&&capabilities.includes(a)))return
  // A team can wait for the first parallel batch. Never delay a prerequisite,
  // a repair, or a recheck behind work which may itself depend on that check.
  const {initial:c}=automaticCandidate(ctx,p,w=>skip(w)||p.afterParallelDelivery&&w.action==='verify'&&
    w.kind==='task'&&!w.req?.autonomy&&w.item.round===1&&!w.item.rounds?.[0]?.checks?.length&&
    w.req?.tasks.every((t:Row)=>!t.dependsOn?.length&&!t.helper)&&
    w.req.tasks.some((t:Row)=>!t.rounds?.length&&['待领取','进行中'].includes(t.state)))
  if(!c)return
  const end=c.task?.end||c.item.end
  return {dispatch:{kind:c.kind,id:c.item.id,revision:c.item.revision,action:c.action},...(end&&{end})}
}
function claim(ctx: Context, p: Row, automatic: boolean) {
  const { agent, rules:project, capabilities } = rights(ctx)
  // Empty polling is for delegated executors. A reader cannot start work,
  // regardless of whether the project currently has a matching candidate.
  if (!actions.some(action=>capabilities.includes(action))) deny('当前委托未包含执行动作')
  if (automatic && project.mode !== 'auto') deny('项目未开放持续取活')
  if (p.keepEmptyReceipt&&(!p.profile||!p.workspace))invalid('保留空领取回执须同时提供执行档案与工作区')
  const automaticPick=automatic?automaticCandidate(ctx,p):undefined
  const queue=automaticPick?.queue??candidates(ctx,[],startAction(p,false))
  const initial=automatic?automaticPick?.initial:queue.find(c=>c.kind===p.kind&&c.item.id===p.id&&(!p.action||c.action===p.action))
  if(!initial&&p.dispatch)fail(409,'派工已失效，请重新等待当前可领工作','DISPATCH_STALE')
  if (!initial) return automatic ? null : deny('工作项不可领取')
  if (!automatic) {
    const reason=workerReason(ctx,initial,p)
    // Match the queue's primary blocker. A resume explicitly resolves the help wait.
    if(reason)conflict(p.resumeReason ? reason : initial.reason || reason)
  }
  if (!automatic) checkRevision(initial.item,p.revision)
  // A direct claim creates its first task, ending the single-end queue entry.
  const readyAt=readySince(initial,initial.action)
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
  const baselineBeforeClaim=baseline(selected)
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
  const expired=invalidHelper(ctx,selected)
  if(expired){
    if(action!=='develop'||item.owner!==ctx.actor.name)deny('仅原请求人可续办失效的协助')
    dispatch(ctx,'task.resume',{id:item.id,revision:item.revision,requestId:item.assists.at(-1).id,reason:expired,autoWithdraw:true})
    const next=candidates(ctx).find(c=>c.kind===kind&&c.item.id===item.id)
    if(!next||next.action!==action||next.reason)conflict(next?.reason||'协助状态已变化，请重新核对')
  }
  if (selected.rule) materialize(ctx,selected)
  const resources = [...new Set<string>([...(item.resources ?? []), ...(p.resources ?? [])])]
  const unavailable=allocationReason(ctx,selected,rules,resources)
  if(unavailable)conflict(unavailable)
  if (action !== 'verify' && !['assist','integrate'].includes(stepFor(ctx,selected)??'')) {
    if (kind === 'maintenance') {
      Object.assign(item,{owner:ctx.actor.name,ownerId:ctx.actor.id, state:'进行中', revision:item.revision + 1, updated:ctx.now})
    } else if(kind==='requirement'&&item.autonomy&&item.tasks?.length&&action==='plan'&&
        (!item.owner||item.owner!==ctx.actor.name&&replaceablePlanner(ctx,selected))){
      // A reviewed handback can leave a parent in progress without a
      // coordinator. Reclaim only the missing plan, keeping all task owners.
      dispatch(ctx,'requirement.claim',{id:item.id,revision:item.revision,supplement:true})
    } else if ((kind === 'requirement' ? item.stage === '待领取' : ['待领取','待返工','复测驳回'].includes(item.state))) {
      if(kind==='task'&&selected.req?.autonomy)takeSupport(ctx,selected.req as Requirement,selected.task as import('../work/model.ts').Task)
      dispatch(ctx,kind + '.claim',{id:item.id, revision:item.revision,
        ...(kind === 'task' ? {resources,...(p.workspace && {worktree:p.workspace})} : {})})
    }
    if (item.owner !== ctx.actor.name) conflict('领取结果与委托身份不一致')
  }
  // Renew missing verification only as part of the independent QA claim.
  // Inspection and the watch process cannot write a human decision or a pass.
  if(kind==='task'&&action==='verify'&&recheckable(selected.req,item)){
    const parent=selected.req as Requirement
    reviewImpact(ctx,parent,[item as import('../work/model.ts').Task],'巡检发现当前条款缺少有效复验，重新核实原构建',true)
    refreshStage(parent)
    record(ctx,parent,'workflow.recheck','按原提交补充独立复验 · '+item.id,{task:item.id})
  }
  const receipt=item.assists?.at(-1)
  if(selected.req?.autonomy && action==='develop' && item.owner===ctx.actor.name && receipt?.helperId && receipt.resolvedAt&&!receipt.withdrawn)receipt.receivedAt??=ctx.now
  const lease = randomUUID()
  const deadline = Math.min(now(ctx) + rules.maxMinutes * 60000, Date.parse(agent.expiresAt),
    rules.expiresAt?Date.parse(rules.expiresAt):Infinity,
    selected.req?.autonomy?now(ctx)+remainingTime(ctx,selected.req,rules):Infinity,
    ctx.actor.expiresAt ? Date.parse(ctx.actor.expiresAt) : Infinity)
  const visible = new Set(queue.map(c => c.item.id))
  visible.add(item.id)
  // A verified change of base increments the requirement revision. Freeze
  // the ticket and the worker's input only after that change is recorded.
  const metadata=orderMetadata(ctx,selected,p.profile,action)
  const run = {
    id:uid(), revision:1, kind, workId:item.id, workRevision:item.revision, title:item.title, action,
    agentId:ctx.actor.id, agent:ctx.actor.name, issuedBy:agent.issuedBy ?? '', policyRevision:rules.revision,
    automatic, limits:rules.limits ?? [],
    round:selected.nextRound, state:running, startedAt:ctx.now, updated:ctx.now, heartbeatAt:ctx.now,
    deadline:iso(deadline), expiresAt:iso(Math.min(deadline,now(ctx) + rules.leaseSeconds * 1000)),
    failures:last?.failures ?? 0, rejections:last?.rejections ?? 0, workspace:p.workspace ?? '', resources,
    conflicts:overlaps(ctx,resources,visible), cost:null, costUnit:rules.costUnit, maxCost:rules.maxCost,
    progress:'', next:'', reason:'', risk:'',
    ...metadata,
    ...((selected.req?.autonomy||item.incident)&&{_basisVersion:2}),
    ...(selected.req?.autonomy&&{_inputBuilds:true}),
    ...(p.profile?.metered&&p.profile.costUnit&&{metered:true,costUnit:p.profile.costUnit}),
    ...(initial.req?.autonomy&&{readyAt}),
    ...((selected.req?.autonomy||kind==='maintenance')&&{template:boundTemplate(selected)}),
    ...(selected.req?.autonomy && last?._draft && last.state==='已失败' && last.retryAt && last.agentId===ctx.actor.id &&
      last.action===action && last._baseline===baseline(selected) && {_retryDraft:last._draft}),
    ...(selected.req?.autonomy&&last?.state==='已交回'&&last._carryDraft&&last.action===action&&
      last._handback===baselineBeforeClaim&&last._base===selected.req.autonomy.base&&{_retryDraft:last._carryDraft}),
    _leaseHash:digest(lease), _baseline:baseline(selected),
    ...(automatic&&p.dispatch&&{_dispatch:p.dispatch}),
    ...(kind==='bug' && selected.task && {_linkedRevision:selected.task.revision}),
    ...(action === 'verify' ? {_verification:verificationKey(item)} : {}),
  }
  checkTemplateStep(run,selected)
  ctx.data.runs.push(run)
  if(initial.invitation)Object.assign(initial.invitation,{endedAt:ctx.now,runId:run.id,
    outcome:initial.invitation.agentId===ctx.actor.id?'已领取':'已由其他端领取'})
  event(ctx,'automation.claim',run)
  const context=executionContext(ctx,run,selected)
  if(run._basisVersion===2)Object.assign(run,{_inputId:context.contentId})
  // Bind new leases to the original file set. Reporting a bug or joining a
  // test can advance _inputId without changing the materials already read.
  if(selected.req?.autonomy&&context.workflow?.materials?.attachments.length)
    Object.assign(run,{_materialBasis:context.contentId})
  return {run:runView(run),lease,item:itemView(selected,visible),context}
}
function liveLease(ctx: Context, p: Row, read:boolean) {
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
  return {r,work,rules}
}
// A split QA report can block the reporter's own context. Only a lookup of
// the original claim can recover its lease for closing the interrupted round.
// A separate report is never a verdict. Rejection needs its own QA evidence.
export function verificationHandback(ctx:Context,claim:Row,lease:string) {
  const active=liveLease(ctx,{id:claim.id,lease,workId:claim.workId},true)
  const {r}=active
  if(r.workspace!==claim.workspace||r.round!==claim.round||r.workRevision!==claim.workRevision)return
  return interruptedReview(ctx,active)
}
function interruptedReview(ctx:Context,{r,work,rules}:ReturnType<typeof liveLease>,reported?:string){
  const {item,req}=work,delivery=item.rounds?.at(-1)
  if(!req?.autonomy||work.kind!=='task'||r.action!=='verify'||r.step!=='verify'||!r.worker||
    item.revision!==r.workRevision||
    r.orderId!==req.id||r._base!==req.autonomy.base||r._version!==req.version||r._scopeRevision!==(req.scopeRevision??1)||
    !delivery||delivery.pass!==undefined||delivery.round!==item.round||delivery.build!==item.build||delivery.code!==item.code||
    !['待联调','待测试'].includes(item.state)||item.pendingImpact||r._verification!==verificationKey(item)||
    !r._reportedBlocks?.length||!rights(ctx).capabilities.includes('report')||!permits(rules,r.agentId,'report')||
    !independentTaskTester(ctx,req,item))return
  const blocks=blockerIndex(ctx.data.bugs).forTask(req.id,item.id)
  const reports=new Set<string>(r._reportedBlocks)
  if(r.command!=='bug.create'||!reports.has(r.resultId)||reported!==undefined&&r.resultId!==reported||
    blocks.some(b=>!reports.has(b.id)))return
  const issues=ctx.data.bugs.filter(b=>reports.has(b.id))
  const resolve=policyForWork(ctx,policy(ctx))
  if(issues.length!==reports.size||!issues.every(b=>{
    if(!b.block||b.req!==req.id||b.task!==item.id||b.authorId!==r.agentId||
      b.reportedBuild!==item.build||b.source!=='devflow/'+item.id||
      !blocks.includes(b)&&!retestedRepair(b,delivery))return false
    const bug:Work={kind:'bug',item:b,req,task:item},limits=resolve(bug)
    return !limits.paused&&limits.mode!=='manual'&&inScope(bug,limits)&&permits(limits,r.agentId,'report')
  }))return
  // Closed fixes leave the task's open-issue list. Compare the original
  // review inputs so that an unrelated change still stops the handback.
  const expected=!blocks.length&&r._beforeReportId||r._inputId
  if(!expected||expected!==executionContext(ctx,r,work).contentId)return
  return pick(item,'id revision build round')
}
function current(ctx: Context, p: Row, read=false, closing?:'decline'|'settle') {
  const {r,work,rules}=liveLease(ctx,p,read)
  if ((read || p.snapshotId) && blockedByBug(ctx,work)) fail(409,'等待关联阻塞缺陷解除','STALE_CONTEXT')
  if(read&&r.step==='verify'&&r.command==='bug.create'&&r._reportedBlocks?.includes(r.resultId))
    fail(409,'本轮已报告阻塞缺陷，请核对原作业后交回','STALE_CONTEXT')
  const restricted=restrictedReply(ctx,work,r)
  if(restricted){
    const settlement=closing==='settle'&&r.metered&&!r.settledAt&&p.costFinal===true&&p.cost!=null&&
      p.costUnit===r.costUnit&&/^meter-[a-f0-9]{64}$/.test(p.costEvidence)
    if(!settlement&&closing!=='decline')fail(403,'关联任务授权已变化，请停止作业并拒绝本次协助','ASSISTANCE_RESTRICTED')
    if(!settlement&&r.metered&&!r.settledAt)conflict('请先核实本轮实际消耗')
  }
  return {r,work,rules,restricted}
}
function plan(ctx: Context, req: Row, p: Row,run:Row) {
  if(req.autonomy) contentRevision(req as Requirement,p.revision)
  else checkRevision(req,p.revision)
  if (req.tasks?.length && !(req.autonomy && stepFor(ctx,{kind:'requirement',item:req,req})==='plan')) conflict('已有拆分，请复用现有子任务')
  const request=checkAdjustment(ctx,req,p)
  validatePlan(req,p.tasks,!!request)
  const list: Row[] = p.tasks
  const byKey = new Map(list.map(t => [t.key,t]))
  if (byKey.size !== list.length) invalid('计划中的任务 key 重复')
  // When a parent gains a new clause, the missing work may depend on a task
  // from an earlier split. Only use this parent's unambiguous references.
  const resolved = new Map<string,string>()
  if(req.autonomy)for(const prior of req.tasks){
    for(const key of [prior.id,prior.key].filter(Boolean)){
      if(byKey.has(key))conflict('拆分标识与已有任务重复')
      resolved.set(key,resolved.has(key)&&resolved.get(key)!==prior.id?'':prior.id)
    }
  }
  const order: Row[] = []
  const visited = new Set<string>()
  const path = new Set<string>()
  const ends = policy(ctx).ends
  function visit(key: string) {
    if (visited.has(key)) return
    if(resolved.has(key)){
      if(!resolved.get(key))invalid('前置任务标识不唯一，请核对原任务编号')
      return
    }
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
  const result=order.map(t => {
    const dependsOn = (t.dependsOn ?? []).map((k:string) => resolved.get(k))
    const created = dispatch(ctx,'task.create',{...t, req:req.id, revision:req.revision, dependsOn})
    resolved.set(t.key,created.id)
    return pick(created,'id key title end state revision dependsOn criteria')
  })
  if(request)applyAdjustment(ctx,req as Requirement,p,request,resolved,run)
  return result
}
function postComment(ctx:Context,req:Row,input:Row){
  const updated=dispatch(ctx,'requirement.comment',addressedComment(ctx,req,input))
  return {...pick(updated,'id revision'),comment:updated.comments.at(-1).id}
}
// Completing a maintenance item grants no access to linked repair work.
// Apply the same projection on the first reply and on older saved receipts.
function maintenanceReceipt(item:Row){
  return pick(item,'id revision state evidence ruleId occurrence routineResult')
}
function perform(ctx: Context, r: Row, w: Work, command: Command, payload: Row, automatic?:Row) {
  const { item, req, kind } = w
  const p = parse(commands[command],payload)
  // Both delivery tools converge here. A refusal, a request for clarification
  // or a safe handback must remain possible when the material cannot be read.
  if(r._materialBasis&&r._materialReceipt?.contentId!==r._materialBasis&&
    ['plan','task.deliver','task.integrate','task.verify','bug.create','bug.fix','bug.retest',
      'workflow.integrate','workflow.review','task.resume'].includes(command)&&!(command==='task.resume'&&p.declined))
    fail(409,'请先读取本轮全部授权材料，并用 report_progress 提交原件清单','MATERIAL_MISSING')
  if(p.waitDigest){
    if(!r._waitEnabled||!req?.autonomy||r.step!=='develop'||r.action!=='develop'||kind!=='task'||
      item.owner!==ctx.actor.name||!['task.assist','decision.create'].includes(command))deny('仅本轮获准的开发端可保留等待草稿')
    // This is a local reference only. It grants no delivery, approval or access to files.
    r._waitDigest=p.waitDigest
    delete p.waitDigest
  }
  if(command==='workflow.improve')return improve(ctx,w,r,p)
  if(command.startsWith('workflow.'))return workflowResult(ctx,w,r,command,p)
  if(r.step==='assist'){
    if(command!=='task.resume'||p.id!==item.id||item.assists?.at(-1)?.helperId!==ctx.actor.id)deny()
    dispatch(ctx,command,p)
    return itemView(w)
  }
  if (command === 'plan' && r.action === 'plan' && kind==='requirement') {
    if(p.evidence&&!req?.autonomy)invalid('协调依据仅限自主需求的拆分或补项')
    const created=plan(ctx,item,p,r)
    // Keep the analysis on this successful plan. Never publish it as a PM
    // decision, or return raw evidence in the general run/receipt projection.
    if(req?.autonomy && r.step==='plan' && p.evidence)r._planning={
      revision:req.revision,scopeRevision:req.scopeRevision??1,version:req.version,base:req.autonomy.base,
      evidence:p.evidence,taskIds:created.map(t=>t.id),
    }
    return created
  }
  if (command === 'skill.use') {
    if (r.action!=='develop' || kind!=='task' || item.owner!==ctx.actor.name) deny('仅当前开发任务可登记受托技能')
    return pick(dispatch(ctx,command,{...p,task:item.id}),'skill version task')
  }
  if (command === 'maintenance.investigate' && r.action==='maintain' && p.id===item.id)return investigateIncident(ctx,item,p)
  if (command === 'maintenance.complete' && r.action === 'maintain' && p.id === item.id) return maintenanceReceipt(completeMaintenance(ctx,p,r))
  if (command === 'requirement.comment' && req && req.id === p.id) {
    return postComment(ctx,req,p)
  }
  if (command === 'decision.create' && req && p.req === req.id && ['plan','develop'].includes(r.action) &&
      (kind === 'task' ? p.task === item.id : !p.task)) return pick(dispatch(ctx,command,p),'id req task state revision title options')
  if (command === 'bug.create' && req && rights(ctx).capabilities.includes('report') &&
      permits(policyForWork(ctx,policy(ctx))(w),ctx.actor.id,'report')) {
    if ((p.req && p.req !== req.id) || (p.task && p.task !== w.task?.id)) deny()
    const checking=req.autonomy&&kind==='task'&&r.action==='verify'&&p.block===true
    if(checking&&p.build&&p.build!==item.build)conflict('报告构建与当前验证轮次不一致')
    const result = reportIssue(ctx,{...p,...(checking&&{build:item.build}),req:req.id,task:w.task?.id ?? '',source:'devflow/' + item.id,
      key:p.key ?? digest(JSON.stringify([item.build ?? '',p.title,p.expect]))})
    // Keep the association through subsequent progress and handoff commands.
    // A separate bug report never supplies the missing QA verdict.
    if(checking&&result.block&&result.reportedBuild===item.build&&result.authorId===r.agentId&&result.state!=='已关闭'){
      if(!r._reportedBlocks?.length)r._beforeReportId=r._inputId
      r._reportedBlocks=[...new Set([...(r._reportedBlocks??[]),result.id])]
      r._reportedRevision=result.revision
    }
    return pick(result,'id req task title state revision')
  }
  if (p.id !== item.id) deny('命令目标与租约不一致')
  const allowed = (r.action === 'develop' && ['task.deliver','task.assist'].includes(command)) ||
    (r.action === 'verify' && (kind === 'task' ? ['task.verify','task.integrate'].includes(command) : command === 'bug.retest')) ||
    (r.action === 'fix' && command === 'bug.fix')
  if (!allowed) deny('命令与本轮执行职责不匹配')
  if(command==='bug.fix' && req?.autonomy && (!commitId.safeParse(p.code).success||!distinctBuild(p.code,p.build)))invalid('修复需要完整提交和对应的独立产物标识')
  // Keep a QA rejection and its blocking bug in one transaction and receipt.
  if(command==='task.verify' && p.defect){
    if(!req || p.pass!==false || kind!=='task' || !rights(ctx).capabilities.includes('report') ||
      !permits(policyForWork(ctx,policy(ctx))(w),ctx.actor.id,'report'))deny('仅已获报告权限的独立测试端可随本轮驳回登记缺陷')
    const {defect,...check}=p
    dispatch(ctx,command,check)
    const issue=reportIssue(ctx,{...defect,req:req.id,task:item.id,block:true,build:item.build,evidence:p.evidence,
      source:'devflow/'+item.id,key:digest(JSON.stringify([item.build,defect.title,defect.expect]))})
    if(!issue.block||issue.reportedBuild!==item.build||['已关闭','已撤销'].includes(issue.state))
      conflict('同一来源的问题已处理或改动，请核对本轮构建与缺陷')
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
  const keep = ['requirement.comment','bug.create','task.integrate','skill.use','workflow.improve'].includes(command)
  const wait = ['decision.create','task.assist','maintenance.investigate'].includes(command)
  const rejected = (['task.verify','bug.retest'].includes(command) && payload.pass === false) || (command==='workflow.review' && work.req?.autonomy?.candidates.at(-1)?.rejected===true)
  const verified = ['task.verify','bug.retest'].includes(command) && ['已完成','已关闭'].includes(work.item.state)
  const rejections = verified ? 0 : r.rejections + Number(rejected)
  const exceeded = rejected && rejections > policyForWork(ctx,policy(ctx))(work).maxRetries
  const state = keep ? running : wait ? '等待中' : exceeded ? '已失败' : '已完成'
  // A combined review returns the parent as its public result. Keep the
  // rejected task and round separately so only that branch is replanned.
  const returned=rejected&&command==='workflow.review'&&work.req?.tasks.find((t:Row)=>t.id===payload.returnTo)
  const patch = { state, workRevision:work.item.revision, _baseline:baseline(work), command, rejections,
    ...(returned&&{_returnTask:returned.id,_returnRound:returned.round}),
    ...(r.template?.version===2&&{templateCheckpoints:templateCheckpoints(r.template.kind,command,payload)}),
    failures:keep ? r.failures : 0, reason:exceeded ? '返工次数超过项目上限，请核对历史证据' : wait ? payload.title || payload.reason || payload.next : '',
    outcome:rejected ? '驳回' : command, resultId:result?.id ?? work.item.id }
  const updated=change(ctx,'automation.execute',r,patch)
  if(keep&&r._basisVersion===2&&['bug.create','task.integrate'].includes(command))r._inputId=executionContext(ctx,r,work).contentId
  return {run:updated,result}
}
// One retry decision for the delivery and failure tools. A report cannot
// turn an unknown result into a safe retry, or reset the root order limits.
function failRun(ctx:Context,r:Row,work:Work,p:Row,maxRetries:number,report?:Row){
  const failures=r.failures+1
  const transient=p.transient
  if(transient){
    if(!r.orderId||!r.automatic||p.category!=='environment'||!p.retryable||p.rework||p.draft)
      invalid('临时故障只适用于已确认停止且没有副作用的自主作业')
    const prefix='awf:'+r.id+':'+r.round+':'
    if(!transient.evidence.startsWith(prefix)||!/^[0-9a-f]{64}$/.test(transient.evidence.slice(prefix.length)))
      invalid('请引用本轮执行器核对后的停机记录和摘要')
    if(r.metered&&!r.settledAt)conflict('请先核实本轮实际消耗')
    if(work.req!.autonomy.candidates.some((c:Row)=>unresolvedIntents(c,work.req!.autonomy.environment).length||unsettledRollout(c)))
      conflict('仍有未核清的外部操作，请按原操作号核实')
  }
  const retryable=p.retryable&&!r.routineId&&(!r.orderId||transient||['compile','test','coverage'].includes(p.category))
  const wait=Math.max((transient?.delaySeconds??0)*1000,Math.min(300000,1000*2**failures))
  const retryAt=retryable&&failures<=maxRetries?iso(now(ctx)+wait):''
  const draft=p.draft??r._retryDraft
  change(ctx,'automation.fail',r,{state:'已失败',failures,reason:p.reason,retryAt,
    ...(report&&{report}),...(p.category&&{category:p.category}),...(transient&&{transient}),...(draft&&{_draft:draft})})
  if(!retryAt||!r.orderId)return runView(r)
  const stop=orderLimit(ctx,work.req!)
  if(stop){
    delete r.scheduledRetryAt
    return change(ctx,'automation.limit',r,{retryAt:'',reason:stop+' · '+p.reason})
  }
  // Only a checked, already stopped runner can give up the assignment.
  // Explicit assignments, an outstanding assist and local drafts stay put.
  const {item,req}=work
  if(transient&&ctx.confirmedRunner===r.id&&!draft&&!item.helper&&r.step!=='assist'&&
      (r.action==='verify'||r.step==='integrate'||!item.assignedTo&&item.owner===r.agent)&&
      !ctx.data.runs.some(j=>j.orderId===r.orderId&&['运行中','已暂停','状态未知','已撤销'].includes(j.state))&&
      !req!.tasks.some((t:Row)=>t.helper&&t.assists?.at(-1)?.supportTask===item.id)){
    transfer(ctx,work,r,'')
    r.alternate=true
    r.autoAfter=iso(Date.parse(retryAt)+30000)
  }
  return runView(r)
}
function report(ctx:Context,r:Row,work:Work,p:Row,maxRetries:number) {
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
    const failed=!!r.orderId&&tests.status==='failed'
    const failure={reason:failed&&tests.summary?'自测失败 · '+tests.summary:reason,retryable:failed,...(failed&&{category:'test'})}
    if(failed)handoff(ctx,r,{...failure,summary:failure.reason,evidence:p.evidence,next:facts.next})
    return {run:failRun(ctx,r,work,failure,maxRetries,report),result:null}
  }
  const payload={id:r.workId,revision:p.workRevision,...pick(p,'code build evidence environment risk api schema basis')}
  return execute(ctx,r,work,{command:'task.deliver',payload},facts)
}
function update(ctx: Context, type: string, p: Row) {
  const decline=type==='automation.execute'&&p.command==='task.resume'&&p.payload.declined===true
  const {r,work,rules,restricted} = current(ctx,p,type==='automation.context',decline?'decline':type==='automation.progress'?'settle':undefined)
  if(p.verificationBlock!==undefined){
    // A separate report can change the blockers without advancing the run
    // revision. Check again inside the write transaction, even after a lookup.
    if(!interruptedReview(ctx,{r,work,rules},p.verificationBlock))
      fail(409,'验证依据或阻塞缺陷已变化，请核对原作业','STALE_CONTEXT')
    if(type==='automation.progress'){
      if(!r.metered||r.settledAt||!p.costFinal||p.cost==null||p.costUnit!==r.costUnit||
        !/^meter-[a-f0-9]{64}$/.test(p.costEvidence)||p.materialReceipt)invalid('中断验证只能核实本轮最终费用')
      p={cost:p.cost,costUnit:p.costUnit,costEvidence:p.costEvidence,costFinal:true,progress:'验证已停止，已核实本轮最终费用'}
    }else if(type==='automation.release'){
      if(r.metered&&!r.settledAt)conflict('请先核实本轮实际消耗')
      p={reason:'验证端已停止，本轮阻塞缺陷已登记，尚未提交验证结论'}
    }else if(type==='automation.execute'){
      // Only the original negative finding can close this round. Do not
      // infer a verdict from the report or open another defect on recovery.
      const issue=ctx.data.bugs.find(b=>b.id===p.verificationBlock)
      if(p.command!=='task.verify'||p.payload.pass!==false||p.payload.defect!==undefined)
        deny('中断验证只能续交原构建的驳回结论，不能通过或再次报障')
      if(!issue||issue.state!=='待领取'||issue.claimedAt||issue.round!==0||issue.revision!==r._reportedRevision||
        r._reportedBlocks.length!==1||r._inputId!==executionContext(ctx,r,work).contentId)
        fail(409,'原报障或验证依据已变化，请核对后交回','STALE_CONTEXT')
      if(r.metered&&!r.settledAt)conflict('请先核实本轮实际消耗')
      // Fall through to the ordinary delivery, round and criteria checks.
    }else invalid('中断验证仅支持结算、交回或续交原驳回结论')
  }
  if(restricted&&decline){
    // Only an explicit refusal on the original live lease is still valid.
    // Preserve the work revision checks and discard any client-supplied text.
    const payload=parse(commands['task.resume'],p.payload)
    return execute(ctx,r,work,{command:'task.resume',payload:{...payload,reason:'协助工作授权已变化，未交回关联成果'}})
  }
  if (type==='automation.context') {
    const context=executionContext(ctx,r,work)
    return {context,stale:p.snapshotId!==undefined && p.snapshotId!==context.snapshotId}
  }
  if (type==='automation.signal') {
    if (work.kind!=='task'||r.action!=='develop'||work.item.owner!==ctx.actor.name) deny()
    checkRevision(work.item,p.workRevision)
    const result=append(ctx,work.item,[p.event],r.id)
    if(result.added&&r.orderId){r.firstProgressAt??=ctx.now;r.lastProgressAt=ctx.now}
    return {run:runView(r),result}
  }
  // Legacy execute commands have no client snapshot field. Pin the inputs
  // in the lease as well, so a direct API caller cannot submit stale results.
  if(work.item.incident&&type==='automation.execute'&&['maintenance.investigate','maintenance.complete'].includes(p.command)&&!r._inputId)
    fail(409,'本轮未绑定原告警和恢复依据，请核对后交回并重新领取','STALE_CONTEXT')
  if(r._inputId&&(type==='automation.report'||type==='automation.execute'&&!['requirement.comment','workflow.improve'].includes(p.command))&&
      r._inputId!==executionContext(ctx,r,work).contentId)
    fail(409,'执行依据有实质变化，请核对成果并重新领取','STALE_CONTEXT')
  if (type==='automation.report') return report(ctx,r,work,p,rules.maxRetries)
  if (type === 'automation.execute') return execute(ctx,r,work,p)
  if (type === 'automation.renew') {
    rights(ctx).agent.lastSeen = ctx.now
    const until = Math.min(Date.parse(r.deadline), now(ctx) + rules.leaseSeconds * 1000)
    if(p.dispatchHeartbeat){
      // The observer holds the original lease. Compare both the business
      // revision (in current) and the observed expiry under the project lock.
      const h=p.dispatchHeartbeat,original=r._dispatch
      if(!r.automatic||!original||['kind','id','action','revision'].some(k=>original[k]!==h.dispatch[k]))
        deny('续期须对应原派工领取')
      const end=Math.min(until,Date.parse(h.until))
      if(r.expiresAt!==h.expiresAt||end<=Date.parse(r.expiresAt)||blockedByBug(ctx,work))conflict('派工执行权或工作已变化，请核对原运行')
      // A host heartbeat never rewrites the revision held by the working
      // chat. A regular renewal still updates it, as do all business writes.
      r._snapshotExpiry??=r.expiresAt
      Object.assign(r,{heartbeatAt:ctx.now,expiresAt:iso(end),updated:ctx.now})
      event(ctx,type,r)
      return runView(r)
    }
    delete r._snapshotExpiry
    return change(ctx,type,r,{expiresAt:iso(until),heartbeatAt:ctx.now})
  }
  if (type === 'automation.progress') {
    // Restricted helpers can close a measured run, but cannot submit their
    // old answer via a progress field, refresh activity or extend the lease.
    if(restricted)p={cost:p.cost,costUnit:p.costUnit,costEvidence:p.costEvidence,costFinal:true,progress:'协助已停止，已核实本轮最终费用'}
    if(p.activeMs!==undefined&&(!r.orderId&&!r.incidentId&&!r.routineId||p.activeMs<(r.activeMs??0)||p.activeMs>now(ctx)-Date.parse(r.startedAt)))invalid('实际执行时间须单调累计且不超过本轮时长')
    if ((p.cost===undefined)!==(p.costUnit===undefined)) invalid('请一起提交本轮累计费用与单位')
    const expected=r.costUnit || rules.costUnit
    if (p.costUnit && expected && p.costUnit!==expected) conflict('费用单位与本轮约定不一致')
    if (p.cost!==undefined && r.cost!=null && p.cost<r.cost) conflict('本轮累计费用不能减少')
    if(r.settledAt&&p.cost!==undefined&&(r.cost!==p.cost||p.costEvidence&&r.costEvidence!==p.costEvidence))conflict('本轮已完成结算')
    if(p.costFinal&&(!r.metered||p.cost===undefined||!p.costEvidence)||p.costEvidence&&!p.costFinal)invalid('最终实报需对应计量轮、金额、单位和结算引用')
    const cost=p.cost ?? r.cost ?? null
    const {maxCost,costUnit,reason}=costLimit({cost,costUnit:p.costUnit ?? expected,maxCost:r.maxCost},rules)
    return change(ctx,type,r,{progress:p.progress, next:p.next ?? r.next, risk:p.risk ?? r.risk, cost,costUnit,maxCost,
      ...(p.costFinal&&{settledAt:r.settledAt??ctx.now,costEvidence:p.costEvidence}),
      ...(p.activeMs!==undefined&&{activeMs:p.activeMs}),...(r.orderId&&!p.costFinal&&p.progress!==r.progress&&
        !r.milestones?.some((m:Row)=>m.progress===p.progress)&&(p.activeMs!=null?p.activeMs>(r.activeMs??0):p.cost==null)&&{
        firstProgressAt:r.firstProgressAt??ctx.now,lastProgressAt:ctx.now}),
      ...(reason ? {state:'已暂停',reason,retryAt:''} : {})})
  }
  // A voluntary release supplies only a reason. Keep the public work evidence
  // with the same handoff, without borrowing a prior round or a stale summary.
  if(type==='automation.release'&&r.orderId&&r.step==='develop'){
    const note=ctx.data.handoffs.findLast(h=>h.runId===r.id)
    if(note?.evidence&&note.workRevision===r.workRevision&&note.summary===r.progress&&
       note.next===r.next&&note.risk===r.risk)p={...p,evidence:note.evidence}
  }
  if(type==='automation.fail'&&p.unreadMaterials){
    if(p.retryable!==false||p.category!=='approval'||p.transient||p.draft||p.rework||!canWaitForMaterials(r))
      invalid('仅首次读取材料且尚未开工作业可等待更换原件')
    const {position,contentId}=p.unreadMaterials
    const current=executionContext(ctx,r,work)
    if(contentId!==r._materialBasis||contentId!==current.contentId)
      fail(409,'原件或工作依据已变化，请核对本轮读取结果','STALE_CONTEXT')
    // Use only the server manifest. A specific read error is not resolved
    // by replacing a sibling or by reordering duplicate inline references.
    const files:Row[]=current.workflow?.materials?.attachments??[]
    if(!files.length||position>files.length)invalid('请核对本轮资料清单中的位置')
    const failed=position?[files[position-1]]:files
    const attachments=[...new Set(failed.filter(f=>f.kind!=='bugMedia').map(f=>f.url))]
    // Editing a bug cannot replace historical observations, closed repairs
    // or a previous retest. Such evidence needs an explicit handback.
    const historical=new Set(r.kind==='bug'?reproductionMedia({...work.item,media:[]}).map(f=>f.id):[])
    const media=[...new Set(failed.filter(f=>f.kind==='bugMedia'&&r.kind==='bug'&&!historical.has(f.id)).map(f=>f.id))]
    if((attachments.length||media.length)&&r.failures<rules.maxRetries)r._unreadMaterials={attachments,media}
  }
  handoff(ctx,r,p.transient?{...p,summary:p.reason,evidence:p.transient.evidence}:p)
  if (type === 'automation.handoff') return change(ctx,type,r,{progress:p.summary, next:p.next, risk:p.risk ?? r.risk})
  if (type === 'automation.release') {
    transfer(ctx,work,r,'')
    return change(ctx,type,r,{state:'已交回',reason:p.reason,autoAfter:iso(now(ctx)+30000)})
  }
  // A failed local test can leave a draft, never a delivery. Resume only on
  // the same subject, work item, repository baseline and current authorization.
  if(p.draft && (!r.orderId||!['develop','fix'].includes(r.step)||p.category!=='test'||p.rework))deny()
  if(p.rework&&!p.transient)return returnIntegration(ctx,work,r,p,rules.maxRetries)
  if(p.category==='coverage' && (!r.orderId||r.step!=='plan'))deny()
  return failRun(ctx,r,work,p,rules.maxRetries)
}
function checkStatelessScope(ctx: Context, project: Policy, cap: Capability|Capability[], targetReq?: Row, targetTask?: Row) {
  if (!targetReq) deny('请核对可见工作项')
  const work: Work = targetTask
    ? { kind: 'task', item: targetTask, req: targetReq, task: targetTask }
    : { kind: 'requirement', item: targetReq, req: targetReq }
  const rules = policyForWork(ctx, project)(work)
  if (rules.paused) conflict('单项策略已暂停自动化')
  const alternatives=Array.isArray(cap)?cap:[cap]
  if (!productInScope(work,rules)||!alternatives.some(c=>permits(rules,ctx.actor.id,c))) deny('目标超出单项授权范围')
  if(cap==='accept'&&rules.humanAcceptance)deny('本需求由真人产品负责人验收、撤回和退回')
}
// A saved result is still a read of the original object. A grant to a
// different task or a broad read-only role cannot restore this permission.
export function statelessReceipt(ctx:Context,type:string,result:Row){
  const {capabilities,rules}=rights(ctx)
  const allowed=STATELESS_AGENT_CAPABILITIES[type].filter(cap=>capabilities.includes(cap))
  if(rules.paused||!allowed.length)deny('当前授权无法读取此操作')
  if(type==='automation.proposalCreate'||type==='automation.proposalImport'){
    const rows=type==='automation.proposalCreate'?[result]:result.proposals??[]
    if(!rows.length||rows.some((row:Row)=>!ctx.data.proposals.some(p=>p.id===row.id)))deny()
    return
  }
  const kind=type==='automation.reportBug'?'bug':type==='automation.taskFeedback'?'task':'requirement'
  const work=findWork(ctx,{kind,workId:result.id})
  const effective=policyForWork(ctx,rules)(work)
  if(effective.paused||!productInScope(work,effective)||!allowed.some(cap=>permits(effective,ctx.actor.id,cap)))deny()
  if(kind==='bug'&&(!incidentAccess(ctx,work.item)||result.req&&work.item.req!==result.req||
    result.task!==undefined&&(work.item.task||'')!==result.task))deny()
  if(effective.humanAcceptance&&['automation.requirementAccept','automation.requirementReopenAccept','automation.taskFeedback'].includes(type))deny()
  if(type==='automation.requirementAccept'&&!agentSignoff(ctx,work.item,result.acceptance))deny('当前授权无法读取完整的验收回执')
  // Recheck the original version/ends as well as today's object before
  // returning fields that may no longer belong to the permitted scope.
  if(result.version&&rules.versions.length&&!rules.versions.includes(result.version)||
    result.ends&&rules.ends.length&&result.ends.some((end:string)=>!rules.ends.includes(end)))deny()
  if(type==='automation.requirementCreate'&&(result.version||result.owner||result.urgent||result.expectedTestDate)&&
    (!capabilities.includes('schedule')||!permits(effective,ctx.actor.id,'schedule')))deny()
}
// Deduplication may return an existing issue with its own narrower grant.
// Verify it before committing either a report or the accompanying verdict.
function reportIssue(ctx:Context,p:Row){
  const bug=dispatch(ctx,'bug.create',p)
  statelessReceipt(ctx,'automation.reportBug',bug)
  return bug
}
export function executionReceipt(ctx:Context,live:Row,type:string,saved:Row){
  // Access to an abbreviated PM timeline never grants the original receipt.
  if(!ownsRunAccess(ctx,live,findWork(ctx,live)))deny('当前授权无法读取此操作')
  if(type!=='automation.execute')return
  // The same run may have since posted a comment or recorded a verdict.
  const command=saved.run?.command
  if(command==='maintenance.complete'&&saved.result)saved.result=maintenanceReceipt(saved.result)
  const bug=command==='bug.create'?saved.result:command==='task.verify'?saved.result?.defect:undefined
  if(bug)statelessReceipt(ctx,'automation.reportBug',bug)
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
    const result = reportIssue(ctx, {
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
    if(project.ends.length&&(!rest.ends?.length||rest.ends.some((e:string)=>!project.ends.includes(e))))deny('涉及端超出自动化授权范围')
    const created = dispatch(ctx, 'requirement.create', { ...rest })
    if (expectedTestDate) {
      dispatch(ctx, 'requirement.testDate', { id: created.id, revision: created.revision, expectedTestDate })
    }
    return pick(created, 'id title desc state stage version owner urgent tag ends criteria expectedTestDate source author revision updated')
  }
  if (type === 'automation.requirementEdit') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'request', targetReq)
    if(targetReq?.autonomy)deny('自主执行已批准的范围由真人产品负责人维护，请通过讨论提交建议')
    if(p.ends&&project.ends.length&&(!p.ends.length||p.ends.some((e:string)=>!project.ends.includes(e))))deny('涉及端超出自动化授权范围')
    if(p.urgent!==undefined&&p.urgent!==targetReq?.urgent)checkStatelessScope(ctx,project,'schedule',targetReq)
    checkProductIntake(ctx,targetReq!,p,'requirement.edit')
    const {productKey,...edit}=p
    // A label-only edit keeps the original acceptance. Reuse the domain's
    // change classification and roll back a forbidden invalidation atomically.
    const protect=targetReq!.acceptance&&!coversDelivery(ctx,targetReq!,'request',targetReq!.acceptance)
    const updated = dispatch(ctx, 'requirement.edit', edit)
    if(protect&&!updated.acceptance)deny('修改涉及未获授权的签收内容')
    return pick(updated, 'id title desc state stage version owner urgent tag ends criteria expectedTestDate revision scopeRevision updated')
  }
  if (type === 'automation.requirementSchedule') {
    const { expectedTestDate, productKey, ...rest } = p
    if (project.versions.length && !project.versions.includes(rest.version)) {
      deny('目标版本超出项目自动化范围')
    }
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === rest.id)
    checkStatelessScope(ctx, project, 'schedule', targetReq)
    if(targetReq?.autonomy)deny('自主执行的版本和负责人须由真人产品负责人重新核准')
    checkProductIntake(ctx,targetReq!,p,'requirement.schedule')
    if(targetReq?.acceptance&&rest.version!==targetReq.version&&!coversDelivery(ctx,targetReq,'schedule',targetReq.acceptance))deny('改期涉及未获授权的签收内容')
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
    checkStatelessScope(ctx,project,requiredCaps.filter(c=>capabilities.includes(c)),targetReq)
    return postComment(ctx,targetReq,p)
  }
  if (type === 'automation.requirementAccept') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq)
    const {dispatched,...acceptance}=p
    if(!agentSignoff(ctx,targetReq!,undefined,!!dispatched))deny('须由独立且具有完整验收权限的产品负责人签收')
    const updated = dispatch(ctx, 'requirement.accept', acceptance)
    return pick(updated, 'id title version stage acceptance revision updated')
  }
  if (type === 'automation.requirementReopenAccept') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq)
    if(targetReq?.autonomy)deny('自主交付的签收和退回须由真人产品负责人办理')
    if(!targetReq?.acceptance||!coversDelivery(ctx,targetReq,'accept',targetReq.acceptance))deny('撤回须有原签收范围的完整验收权限')
    const updated = dispatch(ctx, 'requirement.move', { id: p.id, revision: p.revision, stage: '待测试', reason: p.reason })
    return pick(updated, 'id title version stage revision updated')
  }
  if (type === 'automation.taskFeedback') {
    const targetReq = ctx.data.requirements.find((r: Row) => r.tasks?.some((t: Row) => t.id === p.id))
    const targetTask = targetReq?.tasks?.find((t: Row) => t.id === p.id)
    checkStatelessScope(ctx, project, 'accept', targetReq, targetTask)
    if(targetReq?.acceptance&&!coversDelivery(ctx,targetReq,'accept',targetReq.acceptance))deny('反馈涉及未获授权的签收内容')
    const updated = dispatch(ctx, 'task.feedback', { ...p })
    return pick(updated, 'id title state revision updated')
  }
  deny()
}
function invite(ctx:Context,p:Row){
  if(!manager(ctx))deny()
  const c=candidates(ctx,[],startAction(p,false)).find(row=>row.kind===p.kind&&row.item.id===p.id&&row.action===p.action)
  if(!c?.req?.autonomy||c.reason||!c.invitees?.includes(p.agentId))conflict('该步骤、受邀端或执行条件已变化')
  checkRevision(c.item,p.revision)
  const until=Date.parse(p.expiresAt),agent=activeAgent(ctx,p.agentId)
  if(!agent||until<=now(ctx)||until>Math.min(Date.parse(agent.expiresAt),now(ctx)+c.rules.maxMinutes*60000))invalid('邀约须在授权期和本轮执行时限内')
  if(c.invitation)conflict('已有有效邀约，请等待受理、拒绝或到期')
  const row={id:uid(),kind:c.kind,workId:p.id,revision:c.item.revision,agentId:p.agentId,action:c.action,
    issuedBy:ctx.actor.id,createdAt:ctx.now,expiresAt:iso(until)}
  ;(c.req.autonomy.invitations??=[]).push(row)
  ctx.emit('automation.invite',{id:p.id,revision:p.revision})
  return row
}
function decline(ctx:Context,p:Row){
  const c=candidates(ctx).find(row=>row.kind===p.kind&&row.item.id===p.id&&row.invitation?.id===p.invitation)
  // Declining reserves no slot. A sibling filling the pool cannot force the
  // recipient to retain a live invitation until its expiry.
  if(!c?.invitation||c.invitation.agentId!==ctx.actor.id||c.reason&&!slotWait(c.reason)||c.rules.mode!=='auto')deny('邀约已失效或不属于当前执行端')
  checkRevision(c.item,p.revision)
  Object.assign(c.invitation,{endedAt:ctx.now,outcome:'已拒绝',reason:p.reason})
  ctx.emit('automation.decline',{id:p.id,revision:p.revision})
  return {id:p.invitation,declined:true}
}
// Ended jobs have no usable lease. The original principal can only close a
// missing meter reading. Settlement never resumes a job or changes its result.
function settleCost(ctx:Context,p:Row){
  const {rules,capabilities}=rights(ctx)
  const run=ctx.data.runs.find(r=>r.id===p.id&&r.round===p.round&&r.agentId===ctx.actor.id)
  if(!run?.metered||!capabilities.includes(run.action))return deny('无法核对该计量轮')
  const work=findWork(ctx,run),effective=policyForWork(ctx,rules)(work)
  if(effective.paused||effective.mode!=='auto'||!permits(effective,ctx.actor.id,run.action)||!inScope(work,effective)||!incidentAccess(ctx,work.item))deny()
  if(run.state===running||!run.endedAt)conflict('运行中的作业请用进度回报实际费用')
  if(p.costUnit!==run.costUnit||p.cost<(run.cost??0))conflict('结算单位不同或金额小于累计实报')
  if(run.settledAt){
    if(p.evidence!==run.costEvidence||p.cost!==run.cost)conflict('原计量轮已完成结算')
  }else{
    const reached=run.maxCost!=null&&p.cost>=run.maxCost
    change(ctx,'automation.settleCost',run,{settledAt:ctx.now,cost:p.cost,costEvidence:p.evidence,
      ...(reached&&run.retryAt&&{retryAt:'',reason:'本轮实报已达上限，请核对费用后再处理'})})
  }
  return {id:run.id,round:run.round,cost:run.cost,costUnit:run.costUnit,settled:true}
}
// The detached preview and the template tool share the same discovery scope.
// Each proposed command still checks its own live grant and work revision.
export function requireWorkflowAccess(ctx:Context){
  const {rules,capabilities}=rights(ctx)
  if(!capabilities.length||rules.mode!=='auto'||rules.paused)deny()
}
export function handle(ctx: Context, type: string, raw: any): any {
  if (Object.hasOwn(management,type)) {
    if (ctx.actor.kind !== 'human') deny()
    const p = parse(management[type as keyof typeof management],raw)
    checkPublicFields(p)
    if(type==='automation.invite')return invite(ctx,p)
    if(type==='automation.selectTemplate')return chooseTemplate(ctx,p)
    return manage(ctx,type,p)
  }
  if (!Object.hasOwn(agentCommands,type) || ctx.actor.kind !== 'agent') deny()
  const p = parse(agentCommands[type as keyof typeof agentCommands],raw)
  if(type==='automation.template'){
    requireWorkflowAccess(ctx)
    return templatePreview(ctx,p.kind,p.version,p.runId)
  }
  if(type==='automation.productQueue')return productQueue(ctx,p.offset)
  if(type==='automation.preview')invalid('请在隔离预演入口核对当前动作')
  checkPublicFields(p)
  if(type==='automation.decline')return decline(ctx,p)
  if(type==='automation.settleCost')return settleCost(ctx,p)
  if(type==='automation.inspect'){
    // Use the same subject-filtered queue as next. This read neither reserves nor acknowledges work.
    const {capabilities,rules}=rights(ctx)
    if(!actions.some(action=>capabilities.includes(action)))deny('当前委托未包含执行动作')
    const due=p.profile.routine&&capabilities.includes('maintain')&&p.actions.includes('maintain')&&rules.mode==='auto'&&!rules.paused?
      schedule(ctx).filter(s=>!s.reason&&s.rule.id===p.profile.routine.ruleId).map(s=>s.work):[]
    const rows=candidates(ctx,due,startAction(p,true))
      .filter(c=>(c.req?.autonomy||c.kind==='maintenance'&&(c.item.incident||c.item.routine))&&p.actions.includes(c.action))
    const start=p.cursor??0
    const items=rows.slice(start,start+50).map(c=>{
      const reason=c.reason||(c.rules.mode!=='auto'?'未开放自动领取':c.autoAfter?
        c.availability||'等待自动领取间隔':ctx.inspection?.reason||automaticWait(ctx,c,p))
      return {id:c.item.id,revision:c.item.revision,kind:c.kind,action:c.action,...followUp(ctx,c,reason),
        ...(c.invitation?.agentId===ctx.actor.id&&{invitation:pick(c.invitation,'id expiresAt')}),
        reason,claimable:!reason,...(c.autoAfter&&{autoAfter:c.autoAfter})}
    })
    // A revoked registration is actionable even when no work is visible.
    const {code,reason,instanceRequired}=ctx.inspection??{}
    return {items,nextCursor:rows.length>start+50?start+50:null,...(instanceRequired&&{instanceRequired}),...(code&&{code,reason})}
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
      const allowed=STATELESS_AGENT_CAPABILITIES['automation.requirementComment'].filter(cap=>capabilities.includes(cap))
      if(!allowed.length||rules.paused)deny()
      checkStatelessScope(ctx,rules,allowed,req)
    }
    return agentTargets(ctx,req,p.name,p.withRoles)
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
