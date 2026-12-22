import { nextId, type Context } from '../core.ts'
import { activeAgent, frozen, lastRuns, reviewStatus, running, takenOver, workKey } from '../automation/queue.ts'
import { bool, change, choice, conflict, denied, entity, event, expected, human, invalid, isSelf, optional, required, stamp, state, unsupported, type Row } from './shared.ts'

const capabilities = new Map([
  ['bug.create', 'report'], ['bug.claim', 'fix'], ['bug.fix', 'fix'], ['bug.retest', 'verify'],
])

function canRetest(ctx: Context, bug: Row) {
  const last = bug.rounds?.at(-1)
  if (bug.owner === ctx.actor.name || (last && (last.by === ctx.actor.name || last.byId === ctx.actor.id))) return false
  return ctx.actor.kind === 'agent' || ['qa', 'admin'].includes(ctx.actor.role) || isSelf(ctx, bug.authorId, bug.author)
}

// A completed repair can require manual handoff if the assigned agent loses
// its grant after a human rejects the fix. Use the same status as the project view.
function locked(ctx: Context, bug: Row, run?: Row) {
  if (!run) return false
  const status = reviewStatus(ctx, run, bug)?.state ?? run.state
  return status === running || frozen.includes(status)
}

export function myBugs(ctx: Context, rows: Row[]) {
  const latest = lastRuns(ctx)
  return rows.filter(b => {
    const run = latest.get(workKey('bug', b.id))
    if (locked(ctx, b, run)) return false
    if (b.state === '待复测') {
      if (run?.action === 'verify' && takenOver(run, b) && run.takenBy !== ctx.actor.name) return false
      return canRetest(ctx, b)
    }
    if (b.state === '待领取' || (b.state === '复测驳回' && !b.owner)) return ['dev', 'admin'].includes(ctx.actor.role)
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
    reportedBuild: optional(p.build, '报告构建', 240), reportEvidence: optional(p.evidence, '报告依据'),
  }
  if (fields.key) {
    if (!fields.source) invalid('请提供问题来源')
    const prior = data.bugs.find(b => b.source === fields.source && b.key === fields.key)
    if (prior) {
      if (prior.req !== req || prior.task !== task) conflict('该来源编号已关联其他工作项')
      return prior
    }
  }
  const bug = {
    ...fields, id: nextId(data, 'BUG'), author: actor.name, authorId: actor.id, owner: '', state: '待领取',
    revision: 1, created: now, updated: now, fix: '', verdict: '', round: 0, rounds: [],
    logs: [{ ...stamp(ctx), action: 'bug.create', from: '', to: '待领取', reason: '' }],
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
  if (['bug.suspend', 'bug.resume', 'bug.cancel', 'bug.reopen'].includes(type)) {
    human(ctx, 'pm', 'qa')
    const run = data.runs.findLast(r => r.kind === 'bug' && r.workId === bug.id)
    if (locked(ctx, bug, run)) conflict('请先核对并交回当前执行权')
  }
  const by = actor.name
  const rounds: Row[] = bug.rounds ?? []
  const last = rounds.at(-1)
  function transition(next: string, patch: Row = {}, reason = '') {
    const log = { ...stamp(ctx), action: type, from: bug.state, to: next, reason }
    return change(ctx, type, bug, { ...patch, state: next, reason, logs: [...(bug.logs ?? []), log] }, {
      req: bug.req, task: bug.task, state: next, round: patch.round ?? bug.round ?? rounds.length,
    })
  }
  switch (type) {
    case 'bug.claim': {
      if (!agent) human(ctx, 'dev')
      state(bug, '待领取', '复测驳回')
      if (bug.owner && bug.owner !== by) conflict('此缺陷已有修复人')
      return transition('修复中', { owner: by, claimedAt: now })
    }
    case 'bug.fix': {
      state(bug, '修复中', '复测驳回')
      if (bug.owner !== by) denied('只能由当前修复人提交')
      const fix = required(p.fix, '修复变更和自测说明')
      const code = optional(p.code, '修复提交', 240)
      const build = optional(p.build, '修复构建', 240) || code
      const evidence = p.evidence === undefined ? fix : required(p.evidence, '修复依据')
      const round = rounds.length + 1
      const submission = { round, fix, code, build, evidence, ...stamp(ctx) }
      return transition('待复测', { fix, code, build, evidence, round, verdict: '', tester: '', rounds: [...rounds, submission] })
    }
    case 'bug.retest': {
      if (!canRetest(ctx, bug)) denied('请由修复人之外的报告人或测试人员复测')
      state(bug, '待复测')
      if (!last || last.pass !== undefined || !last.by || !last.fix || !last.evidence) conflict('当前轮次缺少修复证据或已复测')
      for (const key of ['round', 'code', 'build']) {
        if ((p[key] !== undefined && p[key] !== last[key]) || (bug[key] !== undefined && bug[key] !== last[key])) {
          conflict('修复轮次或构建已变化，请按最新修复重新验证')
        }
      }
      const pass = bool(p.pass, '复测结论')
      const verdict = required(p.verdict, '复测结果与依据')
      const tested = { ...last, pass, verdict, tester: by, testerId: actor.id, testedAt: now, testerIssuedBy: stamp(ctx).issuedBy }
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
