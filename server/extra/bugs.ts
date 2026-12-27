import {permitsDuty} from '../../src/roles.ts'
import {lookupScenario} from '../work/scenarios.ts'
import {scenarioText} from '../../src/work/scenario-data.ts'
import { nextId, uid, type Context } from '../core.ts'
import { readResolvedMedia } from '../media.ts'
import { commitId } from '../automation/contract.ts'
import { activeAgent, frozen, lastRuns, reviewStatus, running, samePersonOrIssuer, takenOver, workKey } from '../automation/queue.ts'
import { bool, change, choice, conflict, denied, eligibleHuman, entity, event, expected, human, invalid, isSelf, optional, required, stamp, state, unsupported, type Row } from './shared.ts'

const capabilities = new Map([
  ['bug.create', 'report'], ['bug.claim', 'fix'], ['bug.fix', 'fix'], ['bug.retest', 'verify'],
])

export function canRetest(ctx: Context, bug: Row) {
  if (samePersonOrIssuer(ctx, bug, ctx.actor.id, ctx.actor.name)) return false
  return ctx.actor.kind === 'agent' || (eligibleHuman(ctx.actor,'bug.retest') &&
    (permitsDuty(ctx.actor,'verify','qa') || isSelf(ctx, bug.authorId, bug.author)))
}

export function canRepair(actor: Context['actor']) {
  return permitsDuty(actor,'develop','dev') && eligibleHuman(actor,'bug.claim') && eligibleHuman(actor,'bug.fix')
}

// A completed repair can require manual handoff if the assigned agent loses
// its grant after a human rejects the fix. Use the same status as the project view.
function locked(ctx: Context, bug: Row, run?: Row) {
  if (!run) return false
  const status = reviewStatus(ctx, run, bug)?.state ?? run.state
  return status === running || frozen.includes(status)
}

// A reservation is not a claim. Only a human manager can reserve a repair,
// and the execution queue still checks the live policy when an agent claims it.
function reservation(ctx: Context, requested: unknown) {
  const name = ctx.actor.kind === 'human' ? optional(requested, '预指派修复人', 128) : ''
  if (!name) return { owner: '' }
  human(ctx, 'pm')
  const member = ctx.data.members.find(m => m.name === name)
  const eligible = member?.kind === 'agent' ? activeAgent(ctx, member.id)?.capabilities?.includes('fix') :
    member && canRepair(member)
  if (!member || member.example || member.disabled || !eligible) invalid('请选择有修复权限的真人成员或有效修复委托')
  return { owner: name, assignedTo: name, assignedToId: member.id }
}

function claimableBy(ctx: Context, bug: Row) {
  if (!bug.owner) return true
  if (bug.owner !== ctx.actor.name) return false
  return bug.state !== '待领取' || ((!bug.assignedTo || bug.assignedTo === bug.owner) &&
    (!bug.assignedToId || bug.assignedToId === ctx.actor.id))
}

function previousOwner(ctx: Context, bug: Row) {
  const { data } = ctx
  const reserved = bug.state === '待领取'
  const name = bug.owner
  if (reserved || name !== ctx.actor.name) human(ctx, 'pm')
  state(bug, '待领取', '修复中', '复测驳回')
  if (!name) conflict('此缺陷没有待交接的修复人')
  const run = data.runs.findLast(r => r.kind === 'bug' && r.workId === bug.id)
  if (reserved && (run || bug.claimedAt || bug.round || bug.rounds?.length || bug.code || bug.build || bug.fix ||
      (bug.assignedTo && bug.assignedTo !== name))) {
    conflict('仅可解除尚未领取且没有运行记录的预指派')
  }
  // An ended verification takeover may still be present in the audit history.
  if (run && !['已完成', '已交回'].includes(reviewStatus(ctx, run, bug)?.state ?? run.state)) {
    conflict('此缺陷仍有关联执行权，请先在运行记录中核对并交回')
  }
  const member = data.members.find(m => m.name === name)
  const agent = data.agents.find(a => a.name === name)
  const knownId = member?.id ?? agent?.id
  if ((agent && member && (member.kind !== 'agent' || member.id !== agent.id)) ||
      (reserved && bug.assignedToId && knownId && bug.assignedToId !== knownId)) {
    conflict('预指派身份已变更，请核对原始记录')
  }
  if (member?.kind !== 'human') {
    human(ctx, 'pm')
    const hasRepairRun = data.runs.some(r => r.kind === 'bug' && r.workId === bug.id && r.action === 'fix')
    const canContinue = agent && activeAgent(ctx, agent.id)?.capabilities?.includes('fix')
    if (((member || agent) && hasRepairRun) || (!reserved && canContinue)) conflict('请先核对修复执行权和运行记录')
  }
  // Legacy snapshots can lack the member. Use persisted identity evidence,
  // never the request or the identity of the manager recording the handoff.
  const claim = bug.logs?.findLast((l: Row) => l.action === 'bug.claim' && l.by === name)
  const last = bug.rounds?.at(-1)
  const id = knownId ?? claim?.byId ?? (last?.by === name ? last.byId : undefined) ??
    (bug.assignedTo === name ? bug.assignedToId : undefined) ?? ''
  return { name, id }
}

export function myBugs(ctx: Context, rows: Row[]) {
  const latest = lastRuns(ctx)
  return rows.filter(b => {
    const run = latest.get(workKey('bug', b.id))
    if (locked(ctx, b, run)) return false
    if (b.state === '待复测') {
      if (run?.action === 'verify' && takenOver(run, b, ctx.data.events) && run.takenBy !== ctx.actor.name) return false
      return canRetest(ctx, b)
    }
    if (!canRepair(ctx.actor)) return false
    if (b.state === '待领取' || (b.state === '复测驳回' && !b.owner)) return claimableBy(ctx, b)
    return ['修复中', '复测驳回'].includes(b.state) && b.owner === ctx.actor.name
  })
}

function create(ctx: Context, p: Row) {
  const { actor, data, now } = ctx
  const task = optional(p.task, '任务编号', 128)
  let req = optional(p.req, '需求编号', 128)
  if (task) {
    const parent = data.requirements.find(r => r.tasks?.some((t: Row) => t.id === task))
    if (!parent || (req && req !== parent.id)) invalid('关联任务不存在或不属于该需求')
    req = parent.id
  }
  if (req) entity(data.requirements, req, '关联需求')
  if (!req && actor.kind === 'agent') denied('自动报告需关联授权的需求或任务')
  const fields = {
    title: required(p.title, '缺陷标题', 240), desc: required(p.desc, '复现步骤和实际表现'),
    expect: required(p.expect, '预期结果'), req, task,
    priority: choice(p.priority ?? '中', '优先级', ['高', '中', '低']),
    block: p.block === undefined ? false : bool(p.block, '阻塞标记'),
    source: optional(p.source, '问题来源', 120), key: optional(p.key, '来源编号', 200),
    reportedBuild: optional(p.build, '报告构建', 256), reportEvidence: optional(p.evidence, '报告依据'),
  }
  if (fields.key) {
    if (!fields.source) invalid('请提供问题来源')
    const prior = data.bugs.find(b => b.source === fields.source && b.key === fields.key)
    if (prior) {
      if (prior.req !== req || prior.task !== task) conflict('该来源编号已关联其他工作项')
      return prior
    }
  }
  const scenario=p.scenario===undefined?undefined:lookupScenario(ctx,p.scenario)
  if(scenario&&(scenario.req!==req||scenario.task!==task||scenario.build!==fields.reportedBuild))invalid('场景必须与原需求、任务和构建一致')
  const media = readResolvedMedia(ctx, p.mediaIds)
  const assigned = reservation(ctx, p.owner)
  const bug = {
    ...fields, ...assigned, ...(scenario&&{scenario:scenario.id}), ...(media.length && { media }), id: nextId(data, 'BUG'), author: actor.name, authorId: actor.id, state: '待领取',
    revision: 1, created: now, updated: now, fix: '', verdict: '', round: 0, rounds: [],
    logs: [{ ...stamp(ctx), action: 'bug.create', revision: 1, from: '', to: '待领取', reason: '' }],
  }
  data.bugs.unshift(bug)
  return event(ctx, 'bug.create', bug, { req, task, block: bug.block })
}

export function bugCommand(ctx: Context, type: string, p: Row) {
  const { actor, data, now } = ctx
  const agent = actor.kind === 'agent'
  // The automation guard also verifies live delegation, work scope and lease.
  if (agent) {
    const needed = capabilities.get(type)
    const grant = activeAgent(ctx, actor.id)
    if (!needed || !actor.capabilities?.includes(needed) || !grant?.capabilities?.includes(needed) ||
        (actor.expiresAt && !(Date.parse(actor.expiresAt) > Date.parse(now)))) denied()
  }
  if (type === 'bug.create') return create(ctx, p)
  const bug = entity(data.bugs, p.id, '缺陷')
  expected(bug, p)
  if(type==='bug.observe'){
    if(agent)denied('仅项目成员可补充复现事实')
    const scenario=p.scenario===undefined?undefined:lookupScenario(ctx,p.scenario)
    const build=optional(p.build,'复现构建',256)
    if(scenario&&(scenario.req!==bug.req||scenario.task!==bug.task||scenario.build!==build))invalid('场景必须与原需求、任务和构建一致')
    const detail=required(p.detail??(scenario?scenarioText(scenario):undefined),'复现依据')
    const media = readResolvedMedia(ctx, p.mediaIds)
    const mediaKey = media.map(m => m.id).join(',')
    const observations:Row[]=bug.observations??[]
    if(observations.some(x=>x.byId===actor.id&&x.build===build&&x.detail===detail&&x.scenario===scenario?.id&&((x.media??[]).map((m:Row)=>m.id).join(',')===mediaKey)))return bug
    if(observations.length>=100)conflict('此缺陷已有 100 条复现记录')
    // Advancing the issue revision protects an open retest draft. The build,
    // independent verdict and original issue state are left unchanged.
    const log={...stamp(ctx),action:type,revision:bug.revision+1,from:bug.state,to:bug.state,reason:''}
    return change(ctx,type,bug,{logs:[...(bug.logs??[]),log],observations:[...observations,{...stamp(ctx),build,detail,...(scenario&&{scenario:scenario.id}),...(media.length&&{media})}]})
  }
  if (['bug.suspend', 'bug.resume', 'bug.cancel', 'bug.reopen'].includes(type)) {
    human(ctx, 'pm', 'qa')
    const run = data.runs.findLast(r => r.kind === 'bug' && r.workId === bug.id)
    if (locked(ctx, bug, run)) conflict('请先核对并交回当前执行权')
  }
  const by = actor.name
  const rounds: Row[] = bug.rounds ?? []
  const last = rounds.at(-1)
  function transition(next: string, patch: Row = {}, reason = '', handoffId?: string) {
    const log = { ...stamp(ctx), action: type, revision: bug.revision + 1, from: bug.state, to: next, reason, ...(handoffId ? { handoffId } : {}) }
    return change(ctx, type, bug, { ...patch, state: next, reason, logs: [...(bug.logs ?? []), log] }, {
      req: bug.req, task: bug.task, state: next, round: patch.round ?? bug.round ?? rounds.length,
    })
  }
  switch (type) {
    case 'bug.handoff': {
      const owner = previousOwner(ctx, bug)
      if (!bool(p.checked, '现场核对')) invalid('请核对现场、已有变更和未提交成果')
      const handoff = {
        id: uid(), runId: '', kind: 'bug', action: 'fix', workId: bug.id, workRevision: bug.revision + 1,
        round: rounds.length, fromOwner: owner.name, previousOwner: owner.name, fromOwnerId: owner.id, ...stamp(ctx), checked: true,
        reason: required(p.reason, '交回原因', 4000), summary: required(p.summary, '接续摘要', 4000),
        next: required(p.next, '下一步', 4000), evidence: required(p.evidence, '交接证据', 4000), risk: optional(p.risk, '风险', 2000),
      }
      const text = [handoff.reason, handoff.summary, handoff.next, handoff.evidence, handoff.risk].join('\n')
      if (/dfa_[A-Za-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text)) {
        invalid('请移除凭据，只提交可共享的交接资料')
      }
      data.handoffs.push(handoff)
      return transition('待领取', { owner: '', claimedAt: '' }, handoff.reason, handoff.id)
    }
    case 'bug.claim': {
      if (!agent && !canRepair(actor)) denied('当前成员没有修复权限')
      state(bug, '待领取', '复测驳回')
      if (!claimableBy(ctx, bug)) conflict('此缺陷已有修复人')
      return transition('修复中', { owner: by, claimedAt: now })
    }
    case 'bug.fix': {
      if (!agent && !canRepair(actor)) denied('当前成员没有修复权限')
      state(bug, '修复中', '复测驳回')
      if (bug.owner !== by) denied('只能由当前修复人提交')
      const fix = required(p.fix, '修复变更和自测说明')
      const code = optional(p.code, '修复提交', 240)
      const build = optional(p.build, '修复构建', 240) || code
      const autonomous=!!data.requirements.find(r=>r.id===bug.req)?.autonomy
      if(autonomous&&(!commitId.safeParse(code).success||!build||code===build))invalid('自主单修复请提供试验仓的完整提交号和独立构建标识')
      const evidence = p.evidence === undefined ? fix : required(p.evidence, '修复依据')
      const media = readResolvedMedia(ctx, p.mediaIds)
      const round = rounds.length + 1
      const submission = { round, fix, code, build, evidence, ...(media.length && { media }), ...stamp(ctx),
        ...(autonomous&&!agent&&{manualSubmission:true}) }
      return transition('待复测', { fix, code, build, evidence, round, verdict: '', tester: '', rounds: [...rounds, submission] })
    }
    case 'bug.retest': {
      if (!canRetest(ctx, bug)) denied('请由修复人之外的报告人或测试人员复测')
      state(bug, '待复测')
      if(data.requirements.find(r=>r.id===bug.req)?.autonomy&&(!p.build||!p.round))invalid('自主单复测需要当前构建和修复轮次')
      if (!last || last.pass !== undefined || !last.by || !last.fix || !last.evidence) conflict('当前轮次缺少修复证据或已复测')
      for (const key of ['round', 'code', 'build']) {
        if ((p[key] !== undefined && p[key] !== last[key]) || (bug[key] !== undefined && bug[key] !== last[key])) {
          conflict('修复轮次或构建已变化，请按最新修复重新验证')
        }
      }
      const pass = bool(p.pass, '复测结论')
      const verdict = required(p.verdict, '复测结果与依据')
      const retestMedia = readResolvedMedia(ctx, p.mediaIds)
      const tested = { ...last, pass, verdict, ...(retestMedia.length && { retestMedia }), tester: by, testerId: actor.id, testedAt: now, testerIssuedBy: stamp(ctx).issuedBy }
      return transition(pass ? '已关闭' : '复测驳回', { verdict, tester: by, rounds: [...rounds.slice(0, -1), tested] })
    }
    case 'bug.suspend':
      state(bug, '待领取', '修复中', '待复测', '复测驳回')
      return transition('已挂起', { previousState: bug.state }, required(p.reason, '挂起原因'))
    case 'bug.resume':
      state(bug, '已挂起')
      return transition(choice(bug.previousState, '原状态', ['待领取', '修复中', '待复测', '复测驳回']), { previousState: '' })
    case 'bug.cancel':
      state(bug, '待领取', '修复中', '待复测', '复测驳回', '已挂起')
      return transition('已撤销', {}, required(p.reason, '撤销原因'))
    case 'bug.reopen':
      state(bug, '已关闭', '已撤销')
      return transition('待领取', { owner: '', claimedAt: '', previousState: '', fix: '', code: '', build: '',
        evidence: '', verdict: '', tester: '' }, required(p.reason, '重开原因'))
    default: return unsupported()
  }
}
