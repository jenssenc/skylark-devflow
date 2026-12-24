import type { Actor, Context } from '../core.ts'
import { activeAgent, candidates, frozen, lastRuns, liveReason, policy, running, takenOver, workKey } from '../automation/queue.ts'
import { blockers, dependencies, type Requirement, type Task } from '../work/model.ts'
import { eligibleHuman, invalid, type Row } from './shared.ts'

type Slot = { req: Requirement, task: Task, action: '开发' | '验证' }
type Option = { person: Actor, slots: Slot[] }

function inactiveOwner(ctx: Context, name: string, verification: boolean) {
  const member = ctx.data.members.find(m => m.name === name)
  const action = verification ? '验证' : '开发'
  if (!member || member.example) return '原负责人不可用，需核对并交接' + action
  if (member.disabled) return '原负责人已停用，需核对并交接' + action
  if (!eligibleHuman(member, verification ? 'task.verify' : 'task.deliver') ||
      !['admin', verification ? 'qa' : 'dev'].includes(member.role)) return '原负责人没有' + action + '权限，需核对并交接'
  return ''
}

// A requirement-wide wait keeps the human owner and the task's current state.
// Apply the same waits to work already assigned and to prospective assignments.
function waitReason(ctx: Context, version: Row, req: Requirement, task: Task) {
  if (!['进行中','待发布'].includes(version.state)) return '版本未开放'
  if (req.state !== '已排期' || ['已验收','已上线'].includes(req.stage)) return '需求不在执行阶段'
  if (req.hold || ['受阻','待讨论','待完善'].includes(req.stage)) return '需求已暂停'
  if (task.pendingImpact) return '等待人工核对交付影响范围'
  if (req.pendingDecisions?.length || task.pendingDecisions?.length || ctx.data.decisions.some(d =>
    d.req === req.id && !d.informational && d.state === '待决策' && ((!d.task && !d.tasks?.length) || d.task === task.id || d.tasks?.includes(task.id)))) return '等待产品决定'
  if (task.helper || task.state === '待协助') return '任务等待协助'
  const unmet = dependencies(req, task)
  if (unmet.length) return '前置未完成 ' + unmet.join('、')
  return ''
}

function impediment(ctx: Context, version: Row, req: Requirement, task: Task, last?: Row) {
  const wait = waitReason(ctx, version, req, task)
  if (wait) return wait
  const bugs = blockers(ctx, req, task)
  if (bugs.length) return '阻塞缺陷 ' + bugs.map(b => b.id).join('、')
  if (last && (last.state === running || frozen.includes(last.state))) return '执行权尚未交回'
  if (last?.action === 'verify' && takenOver(last, task, ctx.data.events)) return '验证已由 ' + last.takenBy + ' 接管'
  if (['待联调','待测试'].includes(task.state)) {
    const d = task.rounds?.at(-1)
    if (!d?.build || !d.evidence || d.evidence !== task.evidence || d.build !== task.build || d.code !== task.code) return '缺少与当前构建一致的交付证据'
  } else if (!['待领取','待返工'].includes(task.state)) return '任务不在可领取状态'
  return ''
}

function options(ctx: Context, person: Actor, slots: Slot[], busy: Set<string>) {
  const agent = person.kind === 'agent' ? activeAgent(ctx, person.id) : undefined
  if (person.disabled) return { slots: [], reason: '成员已停用' }
  if (person.example) return { slots: [], reason: '示例成员无实际执行权限' }
  if (person.kind === 'agent' && !agent) return { slots: [], reason: '委托不存在、已撤销或已过期' }
  if (person.kind === 'human' && !['dev','qa','admin'].includes(person.role)) return { slots: [], reason: '当前角色不可领取开发或验证任务' }
  if (busy.has(person.name)) return { slots: [], reason: '已有进行中的工作或尚未交回的执行权' }
  if (!slots.length) return { slots: [], reason: '没有就绪且未占用的任务' }

  // Read the exact per-agent candidate set. This applies project, requirement
  // and task restrictions, delegation, concurrency, handoff and retry limits.
  const queue = agent && new Map(candidates({ ...ctx, actor: { ...person, capabilities: agent.capabilities, expiresAt: agent.expiresAt } })
    .filter(c => c.kind === 'task').map(c => [c.item.id, c]))
  const reasons = new Set<string>()
  const eligible = slots.filter(({ task, action }) => {
    const verify = action === '验证'
    const delivery = task.rounds?.at(-1)
    let reason = ''
    if (verify && (task.owner === person.name || delivery?.by === person.name || delivery?.byId === person.id)) reason = '不能验证本人的交付'
    else if (!verify && task.owner && task.owner !== person.name) reason = '已有指定负责人'
    else if (queue) {
      const offer = queue.get(task.id)
      if (!offer || offer.action !== (verify ? 'verify' : 'develop')) reason = '授权能力、项目范围或单项策略不匹配'
      else if (offer.reason) reason = offer.reason
      else if (offer.autoAfter && offer.rules.mode === 'auto') reason = '等待自动领取间隔结束'
    } else if (person.role !== 'admin' && person.role !== (verify ? 'qa' : 'dev')) reason = '任务与当前角色不匹配'
    else if (!eligibleHuman(person,verify ? 'task.verify' : 'task.claim')) reason = '当前角色未获该任务权限'
    if (reason) reasons.add(reason)
    return !reason
  })
  return { slots: eligible, reason: [...reasons].join('、') }
}

// One prospective assignment per person, and one person per job. Move a
// flexible candidate to another task when it frees a specialist's only option.
function match(option: Option, assigned: Map<Slot, Option>, seen = new Set<Slot>()): boolean {
  for (const slot of option.slots) {
    if (seen.has(slot)) continue
    seen.add(slot)
    const other = assigned.get(slot)
    if (!other || match(other, assigned, seen)) {
      assigned.set(slot, option)
      return true
    }
  }
  return false
}

export function capacity(ctx: Context, version: Row, names: string[], defer: Set<string>, replace: Set<string>) {
  const latest = lastRuns(ctx)
  const slots: Slot[] = [], blocked: { task: string, reason: string }[] = []
  const excluded: { name: string, reason: string }[] = []
  const busy = new Set<string>()
  let before = 0, retained = 0, available = policy(ctx).maxConcurrent
  for (const run of latest.values()) {
    if (run.state === running && Date.parse(run.expiresAt) > Date.parse(ctx.now)) available--
    if (run.state === running || frozen.includes(run.state)) busy.add(run.agent)
  }
  for (const bug of ctx.data.bugs) if (bug.state === '修复中') busy.add(bug.owner)
  for (const item of ctx.data.maintenance) if (item.state === '进行中') busy.add(item.owner)
  for (const req of ctx.data.requirements as Requirement[]) {
    for (const task of req.tasks ?? []) {
      const run = latest.get(workKey('task', task.id))
      const held = run?.action === 'verify' && takenOver(run, task, ctx.data.events)
      if (held) busy.add(run.takenBy)
      if (task.state === '进行中' && task.owner) busy.add(task.owner)
      if (req.version !== version.name) continue
      const guarded = run && (run.state === running || frozen.includes(run.state))
      const currentOwner = held ? run.takenBy : task.state === '进行中' ? task.owner : ''
      const unavailable = !guarded && currentOwner
        ? inactiveOwner(ctx, currentOwner, !!held) || waitReason(ctx, version, req, task) : ''
      const executing = guarded
        ? run.state === running && !liveReason(ctx, run, { kind: 'task', item: task, req, task })
        : !!currentOwner && !unavailable
      if (executing) before++
      if (defer.has(req.id)) continue
      if (replace.has(req.id)) {
        blocked.push({ task: task.id, reason: '替换方案需重新确定交付与验证范围' })
        continue
      }
      if (executing) { retained++; continue }
      // Waiting or losing permission does not release the original assignment.
      if (unavailable) { blocked.push({ task: task.id, reason: unavailable }); continue }
      if (task.state === '已完成') continue
      const reason = impediment(ctx, version, req, task, run)
      if (reason) blocked.push({ task: task.id, reason })
      else slots.push({ req, task, action: ['待测试','待联调'].includes(task.state) ? '验证' : '开发' })
    }
  }
  const choices: Option[] = []
  for (const name of names) {
    const person = ctx.data.members.find(m => m.name === name)
    if (!person) invalid('执行者不在本项目')
    const result = options(ctx, person, slots, busy)
    if (result.slots.length) choices.push({ person, slots: result.slots })
    else excluded.push({ name, reason: result.reason })
  }
  // Humans do not consume an automation slot. Process them first so an agent
  // cannot displace one when the project has reached its concurrency ceiling.
  choices.sort((a, b) => Number(a.person.kind === 'agent') - Number(b.person.kind === 'agent') || a.slots.length - b.slots.length)
  const assigned = new Map<Slot, Option>()
  for (const choice of choices) {
    const { name, kind } = choice.person
    if (kind === 'agent' && available <= 0) excluded.push({ name, reason: '项目自动化并发已满' })
    else if (!match(choice, assigned)) excluded.push({ name, reason: '可做的任务已在本次试算中分配' })
    else if (kind === 'agent') available--
  }
  const assignments = [...assigned].map(([slot, { person }]) => ({
    name: person.name, task: slot.task.id, req: slot.req.id, action: slot.action,
  }))
  return { before, after: retained + assignments.length, assignments, excluded, blocked }
}
