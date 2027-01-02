import type { Context } from '../core.ts'
import { independentTaskTester, latestCandidate, repairConflict, requireCandidate, reviewed } from '../automation/autonomy.ts'
import { assurance } from '../automation/assurance.ts'
import { feedbackWait } from '../automation/guard.ts'
import { commitId,distinctBuild } from '../automation/contract.ts'
import { liveReason, running, verificationKey } from '../automation/queue.ts'
import { agentCap, allow, blockers, check, checkExecution, decisions, ensure, flag, human, instant, link, list, pm, refreshStage, required,
  saveTask, stamp, text, touchTask, unblocked, unclaimedRequirement, completionTime, type AutomaticDelivery, type BasisChange, type Delivery, type Input, type Requirement, type Task } from './model.ts'
import { applicable, basisFor, evidenceCurrent, overall, reviewTerms, submittedBasis, updateBasis } from './basis.ts'
import { clearRequirementLifecycleNotices } from './notices.ts'
export { evidenceCurrent } from './basis.ts'

export const criteria = (value: unknown) => list(value, '验收条款', 32, 4000)

function current(t: Task, p: Input) {
  const d = t.rounds?.at(-1)
  ensure(d && t.code === d.code && t.build === d.build && d.evidence && d.evidence === t.evidence, '当前任务缺少有效交付')
  ensure((p.build === undefined || p.build === d.build) && (p.code === undefined || p.code === d.code) &&
    (p.round === undefined || p.round === d.round), '交付已变更，请核对最新构建和轮次', 'STALE_BUILD')
  return d
}

// The automation dispatcher checks the lease and snapshot. Bind the report to
// this exact task before adding its self-test facts to the delivery history.
function reportedFacts(ctx: Context, r: Requirement, t: Task, value: unknown): AutomaticDelivery {
  allow(ctx.actor.kind === 'agent', '仅受托开发端可自动回报交付')
  check(value && typeof value === 'object' && !Array.isArray(value), '自动回报格式有误')
  const facts = value as Input
  const run = ctx.data.runs.findLast(row => row.kind === 'task' && row.workId === t.id)
  allow(facts.source === 'automation.report' && run && run.id === facts.runId && run.agentId === ctx.actor.id &&
    run.action === 'develop', '自动回报与本次开发运行不符')
  ensure(run.state === running && run.workRevision === t.revision && facts.time === ctx.now &&
    !liveReason(ctx, run, {kind:'task', item:t, task:t, req:r}), '当前执行权或任务已变化，请核对后重新提交')
  const tests = facts.tests as Input
  check(tests && (tests.status === 'passed' || tests.status === 'unknown'), '自测失败或结果无效，不能生成交付')
  const summary = text(tests.summary, '自测摘要', 2000)
  return { source:'automation.report', runId:run.id, time:ctx.now,
    tests:{status:tests.status, ...(summary ? {summary} : {})}, next:text(facts.next, '下一步', 2000) || null,
    risk:text(facts.risk, '遗留风险', 2000) || null, environment:text(facts.environment, '测试环境', 2000) || null }
}

export function deliver(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(t.owner === ctx.actor.name, '仅任务执行人可提交交付')
  unblocked(r, t)
  ensure(['进行中', '待返工'].includes(t.state), '请先领取任务或核对返工状态')
  const automatic = p.automatic === undefined ? undefined : reportedFacts(ctx, r, t, p.automatic)
  const code = required(p.code, '提交标识', 256)
  if(r.autonomy){
    if(ctx.actor.kind!=='human')ensure(automatic?.tests.status==='passed','自主执行须通过本轮回报提交明确通过的自测证据')
    check(commitId.safeParse(code).success,'请提交完整的 Git 提交标识')
  }
  const build = automatic ? required(p.build, '候选构建', 256) : text(p.build, '候选构建', 256) || code
  if(r.autonomy)check(distinctBuild(code,build),'请分别提交源码和实际构建标识')
  if(r.autonomy&&(t.code===code||t.build===build)&&ctx.data.bugs.some(b=>b.req===r.id&&b.task===t.id&&b.state==='已关闭'&&
      b.rounds?.at(-1)?.pass&&(t.code===code&&b.code!==code||t.build===build&&b.reportedBuild===build&&b.build!==build))){
    ensure(false,'有已验证的独立修复，请先合入并重测，不能交回原提交或原构建')
  }
  const terms = criteria(p.criteria)
  const assigned = applicable(r, t)
  check(!terms.length || assigned.every(term => terms.includes(term)), '交付不能遗漏任务的验收条款')
  const d: Delivery = { ...stamp(ctx), round: (t.rounds?.length ?? 0) + 1, code, build,
    reqRevision: r.revision, scopeRevision: r.scopeRevision ?? 1, evidence: required(p.evidence, '自测说明'),
    criteria: terms.length ? terms : [...assigned], extraCriteria: terms.filter(term => !assigned.includes(term)),
    preview: link(p.preview, '构建预览'), expiresAt: instant(p.expiresAt, '预览有效期'),
    api: text(p.api, '接口版本'), schema: text(p.schema, '数据结构版本'),
    environment: text(p.environment ?? automatic?.environment, '测试环境'), path: text(p.path, '操作路径'), device: text(p.device, '设备尺寸'),
    risk: text(p.risk ?? automatic?.risk, '遗留风险'), repo: text(p.repo, '仓库', 2048), checks: [] }
  // Preserve the real submitting identity. A manual handoff is not a passed
  // automation report, and still needs an independent check of this round.
  if(r.autonomy && ctx.actor.kind==='human'){
    d.manualSubmission=true
    if(t.worktree)d.manualWorktree=t.worktree
  }
  if (automatic) {
    check(d.environment === (automatic.environment ?? '') && d.risk === (automatic.risk ?? ''), '自动回报与交付的环境或风险不一致')
    d.automatic = automatic
  }
  d.basis = submittedBasis(d, p.basis)
  d.completedAt = completionTime(ctx,p.completedAt)
  t.completedAt = d.completedAt
  if (t.direct) r.completedAt = d.completedAt
  else delete r.completedAt
  t.rounds ??= []
  t.rounds.push(d)
  Object.assign(t, { state: '待联调', round: d.round, code, evidence: d.evidence, build: d.build, preview: d.preview, needsReview: [] })
}

// An issue disappearing from the open queue is not proof of a repair. The
// interrupted tester and the developer must both see the same retested build.
export function retestedRepair(bug:Record<string,any>,delivery:Record<string,any>){
  const last=bug.rounds?.at(-1)
  return bug.state==='已关闭'&&last?.pass===true&&!!last.byId&&!!last.testerId&&!!last.tester&&
    !repairConflict(bug)&&last.tester!==last.by&&!!last.evidence&&!!last.verdict&&Number.isFinite(Date.parse(last.testedAt))&&
    last.round===bug.round&&last.code===bug.code&&last.build===bug.build&&commitId.safeParse(last.code).success&&
    distinctBuild(last.code,last.build)&&last.code!==delivery.code&&last.build!==delivery.build
}

// Either the verified repair or the handback of the interrupted QA lease can
// arrive first. Resume only their exact shared round, without inventing a verdict.
export function resumeAfterRepair(ctx:Context,reqId:string,taskId:string){
  if(!reqId||!taskId)return
  const req=ctx.data.requirements.find(r=>r.id===reqId) as Requirement|undefined
  if(!req?.autonomy||req.state!=='已排期'||req.acceptance)return
  // Do not advance the parent revision underneath another active repair.
  if(ctx.data.bugs.some(b=>b.task===taskId&&b.block&&!['已关闭','已撤销'].includes(b.state)))return
  const task=req.tasks.find(t=>t.id===taskId),d=task?.rounds?.at(-1)
  if(!task||!d||d.pass!==undefined||!['待联调','待测试'].includes(task.state)||task.pendingImpact||
     d.build!==task.build||d.code!==task.code||d.round!==task.round)return
  const run=ctx.data.runs.findLast(r=>r.kind==='task'&&r.workId===taskId)
  if(!run||run.orderId!==reqId||run.action!=='verify'||run.state!=='已交回'||run._verification!==verificationKey(task)||
     run._base!==req.autonomy.base||run._version!==req.version||run._scopeRevision!==(req.scopeRevision??1))return
  const reports=run._reportedBlocks??(run.command==='bug.create'?[run.resultId]:[])
  const bug=ctx.data.bugs.find(b=>reports.includes(b.id)&&b.req===reqId&&b.task===taskId&&b.authorId===run.agentId&&
    b.source==='devflow/'+taskId&&b.block&&b.reportedBuild===d.build&&retestedRepair(b,d))
  if(!bug)return
  task.state='待返工'
  reviewImpact(ctx,req,[task],'独立修复已复测，等待原任务重新构建')
  saveTask(ctx,req,task,'workflow.rework','原验证未完成，合入已复测的修复后重新交付')
}

export function verify(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(human(ctx, 'qa') || ctx.actor.kind === 'agent')
  unblocked(r, t)
  ensure(['待测试', '待联调'].includes(t.state), '任务尚未提测或已有验证结果')
  const d = current(t, p)
  allow(independentTaskTester(ctx,r,t),'请由未参与开发或关联修复的独立测试人验证')
  const pass = flag(p.pass, '验证结果')
  if(pass&&r.autonomy){
    check(distinctBuild(d.code,d.build),'需要独立的构建标识，请先重新提交交付')
    ensure(!ctx.data.bugs.some(b=>b.req===r.id&&b.task===t.id&&b.block&&b.reportedBuild===d.build&&b.state!=='已撤销'),
      '当前构建存在阻塞缺陷，请核对修复后重新交付')
  }
  const verdict = required(p.evidence, '验证证据')
  ensure(!t.pendingImpact, '影响范围尚待人工复核', 'IMPACT_PENDING')
  const pending = t.needsReview?.length ? t.needsReview : reviewTerms(r, t, d)
  if(r.autonomy)check(Array.isArray(p.criteria)&&p.criteria.length>0&&!!p.build&&!!p.round,'自主执行需要明确填写构建、轮次及实测验收条款')
  const covered = p.criteria === undefined ? [...pending] : list(p.criteria, '验收条款', 64, 4000)
  check(covered.length && covered.every(c => pending.includes(c)), '请选择尚待验证的验收条款')
  const remaining = pending.filter(c => !covered.includes(c))
  d.checks ??= []
  if (!d.basis) updateBasis(d, basisFor(d, reviewTerms(r,t,d)))
  d.checks.push({ ...stamp(ctx), pass, verdict, build: d.build, criteria: covered, scopeRevision: r.scopeRevision ?? 1,
    basis: basisFor(d, covered) })
  t.needsReview = pass ? remaining : []
  if (pass && remaining.length) {
    t.state = '待测试'
  } else {
    Object.assign(d, { pass, verdict, tester: ctx.actor.name, testedAt: ctx.now })
    t.state = pass ? '已完成' : '待返工'
  }
}

// Invalidation keeps the submission and every prior verdict. A new check must
// cover affected terms before the round can support a new product signoff.
function markReview(ctx: Context, r: Requirement, t: Task, reason: string, selected?: string[]) {
  const d = t.rounds?.at(-1)
  if (!d || !['已完成', '待测试', '待联调'].includes(t.resumeState ?? t.state)) return
  const terms = selected?.length ? selected : reviewTerms(r, t, d)
  d.invalidations ??= []
  d.invalidations.push({ ...stamp(ctx), scopeRevision: r.scopeRevision ?? 1, reason, criteria: terms, afterChecks: d.checks?.length ?? 0 })
  t.needsReview = [...terms]
  if (t.resumeState) t.resumeState = '待测试'
  else t.state = '待测试'
}
// A verified code handoff is an input to the receiving task. Propagate a
// change to that input without making a one-time request a scheduling edge.
export function reviewImpact(ctx: Context, r: Requirement, sources: Task[], reason: string, includeSources = false) {
  const children = new Map<string, Task[]>()
  const current=new Map(r.tasks.map(t=>[t.id,t]))
  for (const t of r.tasks) {
    const inputs=new Set(t.dependsOn)
    if(r.autonomy)for(const h of t.assists??[]){
      if(h.kind!=='change'||!h.supportTask||h.declined||!h.resolvedAt)continue
      const source=current.get(h.supportTask)
      if(!source?.code||source.owner!==h.helper)continue
      const pin=h.verifiedOnly
      if(pin?pin.code===source.code&&pin.build===source.build&&pin.round===source.round:
        !h.withdrawn&&h.receivedAt&&h.supportCode===source.code)inputs.add(source.id)
    }
    for (const id of inputs) {
      if (!children.has(id)) children.set(id, [])
      children.get(id)!.push(t)
    }
  }
  const affected = new Set(sources)
  for (const row of affected) {
    for (const child of children.get(row.id) ?? []) affected.add(child)
  }
  if (!includeSources) for (const source of sources) affected.delete(source)
  for (const t of affected) {
    markReview(ctx, r, t, reason)
    touchTask(ctx, t)
  }
  return affected
}
export function scopeChanged(ctx: Context, r: Requirement, reason: string, _descriptionOnly = false) {
  delete r.acceptance
  r.scopeRevision = (r.scopeRevision ?? 1) + 1
  for (const t of r.tasks) {
    const current = t.rounds?.at(-1)
    if (current && ['已完成','待测试','待联调'].includes(t.resumeState ?? t.state)) {
      updateBasis(current, basisFor(current, reviewTerms(r, t, current)))
    }
    markReview(ctx, r, t, reason)
    touchTask(ctx, t)
  }
  for (const d of decisions(ctx)) {
    if (d.req === r.id && d.state === '待决策') {
      d.revision++
      d.scopeRevision = r.scopeRevision
      d.reqRevision = r.revision + 1
    }
  }
  if (!unclaimedRequirement(r)) refreshStage(r)
}
export function invalidate(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(human(ctx, 'pm', 'qa'))
  ensure(t.state === '已完成', '只能重新验证已完成任务')
  const d = current(t, p)
  const reason = required(p.reason, '复验原因')
  const selected = list(p.criteria, '复验条款', 64, 4000)
  const terms = reviewTerms(r, t, d)
  check(selected.every(c => terms.includes(c)), '条款不在当前交付范围内')
  markReview(ctx, r, t, reason, selected)
  reviewImpact(ctx, r, [t], '前置任务 ' + t.id + ' 的交付需重新确认')
  delete r.acceptance
}

// Match a change to the active build. Unmapped terms require an explicit
// human selection, even when some other terms were matched automatically.
export function changeBasis(ctx: Context, r: Requirement, t: Task, p: Input, manual: boolean) {
  allow(human(ctx, 'pm', 'qa'))
  ensure(['已完成', '待联调', '待测试'].includes(t.state), '当前任务没有可复核的交付')
  checkExecution(ctx, t)
  check(p.build && Number.isSafeInteger(p.round), '请指定当前构建和交付轮次')
  const d = current(t,p)
  const pending = t.pendingImpact
  ensure(manual ? !!pending : !pending, manual ? '没有待确认的变化' : '请先完成人工复核')
  const kind = pending?.kind ?? p.kind
  check(kind === 'api' || kind === 'schema' || kind === 'environment', '请选择接口、数据结构或环境')
  const from = pending?.from ?? text(p.from, '原依据')
  const to = pending?.to ?? required(p.to, '新依据')
  check(from !== to, '交付依据没有变化')
  const reason = required(p.reason, manual ? '复核结论' : '变化原因')
  const terms = reviewTerms(r, t, d)
  const before = basisFor(d, terms)
  const matched = before.filter(row => from && row[kind] === from).map(row => row.criterion)
  const uncertain = !pending && (!matched.length || before.some(row => !row[kind]))
  const selected = manual ? list(p.criteria, '受影响条款', 64, 4000) : []
  if (manual) check(selected.length && selected.every(term => terms.includes(term)), '请选择受影响的有效条款')
  const affected = [...new Set([...matched, ...selected])]
  const after = before.map(row => !uncertain && affected.includes(row.criterion) ? { ...row, [kind]: to } : row)
  const change: BasisChange = { ...stamp(ctx), kind, from, to, build: d.build, round: d.round, scopeRevision: r.scopeRevision ?? 1,
    reason, criteria: affected, before, after, state: uncertain ? '待人工复核' : manual ? '已人工复核' : '已确认影响' }
  // A second change cannot clear terms awaiting their first test or an earlier recheck.
  const outstanding = t.state === '已完成' ? [] : (t.needsReview?.length || manual) ? t.needsReview ?? [] : terms
  d.changes ??= []
  d.changes.push(change)
  if (uncertain) {
    t.pendingImpact = change
    t.state = '待测试'
  } else {
    delete t.pendingImpact
    updateBasis(d, after)
    markReview(ctx, r, t, reason, affected)
  }
  t.needsReview = [...new Set([...outstanding, ...affected])]
  if (!manual) reviewImpact(ctx, r, [t], '前置任务 ' + t.id + ' 的交付依据已变化')
  delete r.acceptance
}

export function feedback(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(pm(ctx) || agentCap(ctx, 'accept'))
  if(r.autonomy)allow(pm(ctx),'自主交付须由产品负责人反馈')
  const wait=feedbackWait(ctx,t)
  ensure(!wait,wait,'AUTOMATION_CONFLICT')
  ensure(['待联调', '待测试', '已完成'].includes(t.state), '当前无可退回的交付')
  const d = current(t, p)
  if(!r.autonomy)ensure(!d.expiresAt || Date.parse(d.expiresAt) > Date.parse(ctx.now), '当前预览已过期，仅可查看证据', 'PREVIEW_EXPIRED')
  ensure(!t.pendingImpact, '请先核对本次交付依据变化', 'IMPACT_PENDING')
  const requested = required(p.criterion, '验收条款', 4000)
  const terms = reviewTerms(r,t,d)
  // Older clients send a free-text note for a build with neither a preview nor
  // declared criteria. Bind it to the real fallback check, never a made-up term.
  const legacy = p.round === undefined && p.code === undefined && !d.preview &&
    !applicable(r,t).length && !(d.extraCriteria ?? d.criteria)?.length
  const criterion = legacy ? overall : requested
  check(terms.includes(criterion), '反馈条款不在当前交付范围内')
  const candidate=r.autonomy && latestCandidate(ctx,r)
  if(r.autonomy){
    const proof=assurance(ctx,r,candidate)
    ensure(!proof.reason&&proof.stamp===candidate?.review?.providerStamp&&proof.stamp===p.providerStamp,'请核对当前环境的回归依据','STALE_BUILD')
    // Recovery reuses both the artifact and task revision. Feedback opened
    // before expiry must not send the newly reviewed preview back to work.
    ensure(candidate&&reviewed(ctx,r,candidate) && Date.parse(proof.until??candidate.expiresAt)>Date.parse(ctx.now) &&
      ((!candidate.restoreFrom&&p.reviewRun===undefined)||p.reviewRun===candidate.review.runId)&&
      candidate.build===p.candidateBuild && candidate.manifest===p.manifest,
      '组合已过期或变化，请核对当前体验版本','STALE_BUILD')
  }
  const item = { ...stamp(ctx), ...(candidate&&{candidateBuild:candidate.build,manifest:candidate.manifest,providerStamp:candidate.review.providerStamp,reviewRun:candidate.review.runId}), build: required(p.build, '构建标识', 256), reason: required(p.reason, '反馈说明'),
    round: d.round, code: d.code, scopeRevision: r.scopeRevision ?? 1, basis: basisFor(d, [criterion])[0],
    criterion, ...(criterion !== requested ? { criterionNote: requested } : {}),
    path: required(p.path, '操作路径'), device: required(p.device, '设备尺寸'),
    region: text(p.region, '问题区域') }
  d.feedback ??= []
  d.feedback.push(item)
  t.state = '待返工'
  t.needsReview = []
  reviewImpact(ctx, r, [t], '前置任务 ' + t.id + ' 的交付已被退回')
  delete r.acceptance
}

export function accept(ctx: Context, r: Requirement, p: Input) {
  allow(pm(ctx) || agentCap(ctx, 'accept'))
  unblocked(r)
  ensure(!decisions(ctx).some(d => d.req === r.id && d.state === '待决策'), '仍有待决策事项')
  ensure(!blockers(ctx, r).length, '仍有未解除的阻塞缺陷', 'BLOCKED')
  ensure(r.tasks.length, '请先拆分任务并提交独立验证证据')
  const tasks = r.tasks.map(t => {
    unblocked(r, t)
    ensure(t.state === '已完成' && !t.needsReview?.length, '仍有子任务未完成验证')
    const d = current(t, {})
    ensure(d.tester && evidenceCurrent(r,t), '缺少有效的独立验证证据')
    return { id: t.id, code: d.code, build: d.build, round: d.round, tester: d.tester }
  })
  const taskIds = new Set(r.tasks.map(t => t.id))
  const bugs = ctx.data.bugs
    .filter(b => b.state === '已关闭' && (b.req === r.id || (b.task && taskIds.has(b.task))))
    .flatMap(b => {
      const last = b.rounds?.at(-1)
      // A manual fix can omit its commit. Keep the tested round in the
      // signoff so a later repair still requires a new product decision.
      if (!last || last.pass !== true || !last.tester || !last.round) return []
      return [{
        id: b.id,
        ...(b.task ? { task: b.task } : {}),
        code: last.code ?? '',
        build: last.build || last.code || '',
        round: last.round,
        tester: last.tester,
        block: !!b.block,
      }]
    })
  const candidate=requireCandidate(ctx,r)
  if(candidate&&(r.autonomy?.candidates.at(-1)?.restoreFrom||p.reviewRun!==undefined))
    ensure(p.reviewRun===candidate.reviewRun,'体验版本已重新回归，请查看本轮结果后验收','STALE_BUILD')
  if(r.autonomy?.source)ensure(candidate?.providerStamp&&p.providerStamp===candidate.providerStamp,'受测环境已变化，请重新查看候选','STALE_BUILD')
  const acceptance = { ...stamp(ctx), ...candidate, version: r.version, tasks, ...(bugs.length ? { bugs } : {}), revision: r.revision + 1,
    scopeRevision: r.scopeRevision ?? 1, evidence: text(p.evidence ?? p.note, '验收说明') }
  r.acceptances ??= []
  r.acceptances.push(acceptance)
  r.acceptance = acceptance
  r.stage = '已验收'
  clearRequirementLifecycleNotices(ctx, r)
}
