import {permitsDuty} from '../../src/roles.ts'
import { uid, type Actor, type Context } from '../core.ts'
import { activeAgent, manager } from '../automation/queue.ts'
import { authorize } from '../permissions.ts'
import { catalog, projectSkillTypes } from '../base-skills.ts'
import { workRoles } from '../../src/skill-topics.ts'
import { z } from 'zod'
import { bool, change, choice, conflict, denied, entity, event, expected, human, invalid, isSelf, optional, record, required, state, strings, unsupported, type Row } from './shared.ts'

// An installation is a project-local reference to a reviewed definition. There
// is no credential, command or remote execution channel in this data model.
function publicText(input: string) {
  // Public steps can reference local variable names, but must not carry their values.
  const assigned = /(?:(?:\b|_)(?:api[_ -]?key|token|secret|password(?:_encrypted)?|authorization|cookie|access[_ -]?key)|密码|密碼|口令|密钥|令牌)['"]?\s*[:：=]/i
  if (assigned.test(input) || /(?:\bBearer\s+\S|\b(?:dfa_|sk-|ghp_)\S{8,}|-----BEGIN [^]*PRIVATE KEY-----|:\/\/[^\s/]+@)/i.test(input)) {
    invalid('请移除凭据，只填写公开的说明和授权范围')
  }
  return input
}
function versionName(input: unknown) {
  const version = required(input, 'Skill 版本号', 80)
  if (!/^\d+(?:\.\d+){1,3}(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) invalid('请输入版本号，例如 1.0.0')
  return version
}
function manage(ctx: Context, skill: Row) {
  if (ctx.actor.role !== 'admin' && !isSelf(ctx, skill.authorId, skill.author)) denied('仅技能维护者或管理员可操作')
}
// Match whole steps, never keywords or similar titles. Previously published
// text must remain recoverable even if a built-in later adopts that wording.
const stepKey = (step:string) => step.normalize('NFKC').replace(/\s+/g,'').replace(/[。.]+$/u,'')
const builtInSteps = new Map(catalog.flatMap(g=>g.instructions.map(s=>[stepKey(s),g.name] as const)))
function checkSupplement(fields:Row, previous?:Row) {
  if(fields.scope!=='项目' || !fields.instructions?.length)return
  const retained=new Set(previous?.instructions?.map(stepKey))
  for(const step of fields.instructions){
    const key=stepKey(step),guide=builtInSteps.get(key)
    if(guide && !retained.has(key))invalid('这一步已在通用 Skill「'+guide+'」中提供，请只填写项目特有的要求')
  }
}
function definition(ctx: Context, input: Row) {
  const type = publicText(choice(input.type, '类型', projectSkillTypes(ctx.data.skillTypes,ctx.data.skills)))
  const scope = choice(input.scope ?? '项目', '可见范围', ['项目', '全局'])
  if (scope === '全局') human(ctx, 'admin')
  const instructions = input.instructions === undefined ? [] : z.array(z.string()).max(16).parse(input.instructions)
    .map(step => publicText(required(step, '操作步骤', 800)))
  const triggers = strings(input.triggers, '适用关键词', 40).map(publicText)
  const workRole = input.workRole === undefined || input.workRole === '' ? undefined : choice(input.workRole, '工作环节', Object.keys(workRoles))
  if (workRole && (triggers.length || !instructions.length)) invalid('按工作环节附带时请填写操作步骤并清空关键词')
  if (instructions.join('').length > 6000) invalid('操作步骤合计不能超过 6000 字')
  if (triggers.length && !instructions.length) invalid('请为适用关键词补充操作步骤')
  if (triggers.includes('*') && triggers.length > 1) invalid('通用匹配请只填写 *')
  if (scope !== '项目' && instructions.length) invalid('项目步骤仅限本项目使用，不能随定义发布到全局')
  const source = publicText(optional(input.source, '来源', 500))
  if (source.includes('://') && (!URL.canParse(source) || new URL(source).protocol !== 'https:' || /[?#]/.test(source))) {
    invalid('来源请填写公开标识或无参数的 HTTPS 地址')
  }
  return {
    name: publicText(required(input.name, 'Skill 名称', 120)), desc: publicText(required(input.desc, 'Skill 说明')),
    source, type, scope, version: versionName(input.version), permissions: strings(input.permissions, '授权项').map(publicText),
    ...(instructions.length && {instructions, triggers}), ...(workRole && {workRole}),
  }
}
function snapshot(skill: Row) {
  const { name, desc, type, scope, version, permissions, source } = skill
  return { name, desc, type, scope, version, permissions: [...(permissions ?? [])], source: source ?? '',
    ...(skill.instructions?.length && {instructions:[...skill.instructions],triggers:[...(skill.triggers??[])]}),
    ...(skill.workRole && {workRole:skill.workRole}) }
}
function create(ctx: Context, p: Row) {
  human(ctx, 'dev', 'pm', 'qa', 'release')
  const slug = publicText(required(p.slug, '来源标识', 100)).toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) invalid('来源标识需使用字母、数字、点、短横线或下划线')
  if (ctx.data.skills.some(s => s.slug.toLowerCase() === slug)) conflict('来源标识已存在')
  const fields = definition(ctx, { ...p, version: p.version || '1.0.0' })
  checkSupplement(fields)
  const skill = {
    ...fields, id: uid(), slug, revision: 1, author: ctx.actor.name, authorId: ctx.actor.id, state: '已发布',
    created: ctx.now, updated: ctx.now, history: [],
  }
  ctx.data.skills.unshift(skill)
  return event(ctx, 'skill.create', skill)
}
function category(ctx: Context, p: Row) {
  human(ctx, 'dev', 'pm', 'qa', 'release')
  const name = publicText(required(p.name, '类型名称', 60))
  if (projectSkillTypes(ctx.data.skillTypes,ctx.data.skills).some(t => t.toLowerCase() === name.toLowerCase())) conflict('类型已经存在')
  ctx.data.skillTypes.push(name)
  ctx.emit('skill.type', { by: ctx.actor.name, name })
  return { name }
}
function available(skill: Row) {
  if (skill.state === '已下架') conflict('该技能已下架')
}
function samePermissions(a: string[] = [], b: string[] = []) {
  return a.length === b.length && a.every(value => b.includes(value))
}
function grant(ctx: Context, type: string, skill: Row, p: Row) {
  authorize(ctx.actor,type,p,ctx.data)
  available(skill)
  let subject: Actor = ctx.actor
  if (type === 'skill.grant') {
    const agent = entity(ctx.data.agents, p.agentId, '执行端')
    const isOwnIssuer = ctx.actor.kind === 'human' && !ctx.actor.disabled && !ctx.actor.example && agent.issuedBy === ctx.actor.id
    if (!manager(ctx) && !isOwnIssuer) denied('仅管理员、具备委托权限的产品负责人或该执行端的授权人可分配技能')
    const member = ctx.data.members.find(m => m.id === agent.id && m.kind === 'agent' && m.name === agent.name)
    if (!member || !activeAgent(ctx, agent.id)) denied('执行端委托已失效')
    subject = member
  } else if (p.agentId || (p.user && p.user !== ctx.actor.name) || (p.userId && p.userId !== ctx.actor.id)) {
    denied('只能为本人安装')
  }
  if (p.version !== skill.version) conflict('请确认当前版本')
  const limit = subject.kind==='agent' ? activeAgent(ctx,subject.id)!.expiresAt : undefined
  const expiresAt = p.expiresAt ? z.iso.datetime({offset:true}).parse(p.expiresAt) : limit
  const maxUses = z.int().positive().max(1_000_000).optional().parse(p.maxUses)
  if (expiresAt && Date.parse(expiresAt) <= Date.parse(ctx.now)) invalid('请选择未来的授权截止时间')
  if (limit && expiresAt && Date.parse(expiresAt) > Date.parse(limit)) invalid('技能授权不能超过执行端委托期限')
  if (!samePermissions(skill.permissions, strings(p.permissions, '授权项'))) conflict('权限列表已变化，请核对后重新授权')
  const existing = ctx.data.installs.find(i => i.skill === skill.id && i.userId === subject.id && i.state === '已安装')
  if (existing) {
    if (existing.version !== skill.version || !samePermissions(existing.permissions, skill.permissions)) conflict('请撤销旧授权后重新安装')
    if (p.expiresAt && p.expiresAt !== existing.expiresAt) conflict('请先撤销原授权再变更期限')
    if (maxUses!==undefined && existing.maxUses!==maxUses) conflict('请先撤销原授权再变更额度')
    return existing
  }
  const install = {
    id: uid(), revision: 1, skill: skill.id, projectId: ctx.projectId, user: subject.name, userId: subject.id,
    kind: subject.kind, grantedBy: ctx.actor.name, grantedById: ctx.actor.id, time: ctx.now, updated: ctx.now,
    state: '已安装', version: skill.version, permissions: [...(skill.permissions ?? [])], scope: skill.scope,
    ...(skill.shared?{catalogRevision:skill.revision}:{}),
    ...(expiresAt?{expiresAt}:{}),
    ...(maxUses?{maxUses}:{}),
  }
  ctx.data.installs.unshift(install)
  return event(ctx, type, install, { skill: skill.id, userId: subject.id })
}
function personal(ctx: Context, p: Row) {
  const install = entity(ctx.data.installs, p.id, '安装记录')
  if (install.userId !== ctx.actor.id || install.projectId !== ctx.projectId) denied()
  if (install.state !== '已安装' || (install.expiresAt && Date.parse(install.expiresAt)<=Date.parse(ctx.now)) ||
      (install.maxUses && (install.uses?.length ?? 0)>=install.maxUses)) denied('安装授权已失效')
  const skill = entity(ctx.data.skills, install.skill, '技能')
  if (skill.state === '已下架' || install.version !== skill.version || install.scope !== skill.scope ||
    !samePermissions(install.permissions, skill.permissions)) denied('请重新核对版本和授权')
  if (p.permission !== undefined && !install.permissions.includes(required(p.permission, '授权项', 120))) denied('超出授权范围')
  return { install, skill }
}
function revoke(ctx: Context, p: Row) {
  const install = entity(ctx.data.installs, p.id, '安装记录')
  const ownAgent = install.kind === 'agent' && ctx.data.agents.some(a => a.id === install.userId && a.issuedBy === ctx.actor.id)
  if (install.projectId !== ctx.projectId || (install.userId !== ctx.actor.id && !manager(ctx) && !ownAgent)) denied()
  expected(install, p, install.state === '已撤销')
  if (install.state === '已撤销') return install
  return change(ctx, 'skill.revoke', install, { state: '已撤销', revokedBy: ctx.actor.name, revokedById: ctx.actor.id, revokedAt: ctx.now }, { skill: install.skill })
}
function invalidate(ctx: Context, skill: Row) {
  for (const install of ctx.data.installs) {
    if (install.skill === skill.id && install.state === '已安装') {
      change(ctx, 'skill.invalidated', install, { state: '需重新授权', invalidatedAt: ctx.now }, { skill: skill.id })
    }
  }
}
function publish(ctx: Context, type: string, skill: Row, p: Row) {
  available(skill)
  const history: Row[] = skill.history ?? []
  const version = versionName(p.version)
  const old = history.find(row => row.version === version)
  if (version === skill.version) conflict('请选择不同版本')
  if (type === 'skill.rollback' && !old) conflict('没有可恢复的历史版本')
  if (type !== 'skill.rollback' && old) conflict('该版本号已使用，请更新版本号或选择回退')
  const fields = definition(ctx, old ?? { ...snapshot(skill), ...p })
  if(type!=='skill.rollback')checkSupplement(fields,skill)
  const previous = { ...snapshot(skill), by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, action: type }
  invalidate(ctx, skill)
  // Rolling back to a plain description must also remove later matching rules.
  if (!fields.instructions) { delete skill.instructions; delete skill.triggers }
  if (!fields.workRole) delete skill.workRole
  return change(ctx, type, skill, { ...fields, history: [...history, previous] }, { version })
}

function use(ctx: Context, p: Row) {
  const { install, skill } = personal(ctx, p)
  expected(install, p)
  const task = entity(ctx.data.requirements.flatMap(r => r.tasks ?? []), p.task, '任务')
  if (task.owner !== ctx.actor.name) denied('只能在本人负责的任务中登记使用')
  state(task, '进行中', '待返工')
  const round = (task.rounds?.length ?? 0) + 1
  const uses: Row[] = install.uses ?? []
  if (uses.some(u => u.task === task.id && u.round === round)) return install
  if (ctx.data.installs.some(i => i.skill === skill.id && i.version === skill.version && i.userId === install.userId &&
      i.uses?.some((u: Row) => u.task === task.id && u.round === round))) conflict('本轮任务已经登记过该版本技能')
  const cost = p.cost ?? null
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) invalid('使用成本需为非负数')
  if (cost === null && p.costUnit !== undefined && String(p.costUnit).trim() !== '') invalid('请同时填写非负成本和成本单位，或同时留空')
  const costUnit = cost === null ? '' : publicText(required(p.costUnit, '成本单位', 32))
  const usage = { task: task.id, round, version: skill.version, time: ctx.now, permission: optional(p.permission, '授权项', 120), cost, costUnit }
  const exhausted=install.maxUses && uses.length+1>=install.maxUses
  return change(ctx, 'skill.use', install, { uses: [...uses, usage],
    ...(exhausted?{state:'额度已用完',exhaustedAt:ctx.now}:{}) }, { skill: skill.id, task: task.id })
}
function stats(ctx: Context, skill: Row, p: Row) {
  const version = versionName(p.version ?? skill.version)
  const tasks = new Map<string, Row>()
  for (const r of ctx.data.requirements) for (const t of r.tasks ?? []) tasks.set(t.id, t)
  const uses: Row[] = ctx.data.installs.filter(i => i.projectId === ctx.projectId && i.skill === skill.id && i.version === version)
    .flatMap(i => i.uses ?? []).filter(u => tasks.has(u.task))
  const costs = new Map<string, number>()
  const rounds = new Set<string>()
  let verified = 0, firstPass = 0, reworked = 0, unknownCost = 0
  let firstPassBase = 0, reworkBase = 0, pendingReview = 0, pendingResult = 0
  for (const u of uses) {
    if (u.cost == null) unknownCost++
    else costs.set(u.costUnit, (costs.get(u.costUnit) ?? 0) + u.cost)
    // A handoff may produce two usage charges for one delivery outcome.
    const key = u.task + '/' + u.round
    if (rounds.has(key)) continue
    rounds.add(key)
    const task = tasks.get(u.task)!
    const d = task.rounds?.[u.round - 1]
    if (!d) { pendingResult++; continue }
    if (task.rounds.at(-1) === d && (task.needsReview?.length || task.pendingImpact)) {
      pendingReview++
      continue
    }
    // A PM return is conclusive even before independent verification.
    const returned = d.pass === false || !!d.feedback?.length
    if (typeof d.pass === 'boolean') verified++
    else if (!returned) { pendingResult++; continue }
    reworkBase++
    if (returned) reworked++
    if (u.round === 1) {
      firstPassBase++
      if (!returned && d.pass) firstPass++
    }
  }
  return { projectId: ctx.projectId, skill: skill.id, version, uses: uses.length, verified, firstPass, reworked,
    firstPassBase, firstPassRate: firstPassBase ? firstPass / firstPassBase : null,
    reworkBase, reworkRate: reworkBase ? reworked / reworkBase : null, pendingReview, pendingResult,
    tasks: [...new Set(uses.map(u => u.task))], costs: Object.fromEntries(costs), unknownCost }
}
function improvement(ctx: Context, type: string, skill: Row, p: Row) {
  available(skill)
  const suggestions: Row[] = skill.suggestions ?? []
  const stamp = { by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now }
  if (type === 'skill.suggest') {
    const bugs = strings(p.bugs, '回放缺陷')
    if (!bugs.length) invalid('请关联需要改进的缺陷')
    for (const id of bugs) entity(ctx.data.bugs, id, '回放缺陷')
    const version = versionName(p.version)
    if (version === skill.version || skill.history?.some((h: Row) => h.version === version)) conflict('请填写新的候选版本')
    let steps: string[] | undefined
    if (p.instructions !== undefined) {
      if (skill.scope !== '项目') invalid('项目步骤仅限本项目使用，不能随定义发布到全局')
      steps = z.array(z.string()).max(16).parse(p.instructions).map(step => publicText(required(step, '操作步骤', 800)))
      if (steps.join('').length > 6000) invalid('操作步骤合计不能超过 6000 字')
      if ((skill.workRole || skill.triggers?.length) && !steps.length) invalid('已设置自动附带条件时不能清空操作步骤')
      checkSupplement({ scope: skill.scope, instructions: steps }, skill)
    }
    const candidate = { version, desc: publicText(required(p.desc ?? skill.desc, '候选说明')),
      permissions: strings(p.permissions ?? skill.permissions, '候选授权项').map(publicText),
      ...(steps !== undefined && { instructions: steps }) }
    const suggestion = { id: uid(), bugs, ...stamp, base: skill.version, candidate,
      reason: publicText(required(p.reason, '改进依据')), state: '待回放', replays: [] }
    return change(ctx, type, skill, { suggestions: [...suggestions, suggestion] }, { suggestion: suggestion.id })
  }
  const suggestion = entity(suggestions, p.suggestion, '改进建议')
  state(suggestion, '待回放', '待审批')
  if (type !== 'skill.replay' || !permitsDuty(ctx.actor,'author','qa')) manage(ctx, skill)
  if (type === 'skill.reject') {
    const reason = publicText(required(p.reason, '退回依据'))
    Object.assign(suggestion, { state: '已退回', decision: { ...stamp, reason } })
    return change(ctx, type, skill, {}, { suggestion: suggestion.id })
  }
  if (suggestion.base !== skill.version) conflict('技能版本已变更，请重新提交建议')
  if (type === 'skill.replay') {
    if (!Array.isArray(p.cases) || p.cases.length !== suggestion.bugs.length) invalid('请逐一比较所有关联案例')
    const cases = p.cases.map((value: unknown) => {
      const item = record(value)
      const bug = entity(ctx.data.bugs, item.bug, '回放缺陷')
      return { bug: bug.id, before: bool(item.before, '原版本结论'), after: bool(item.after, '候选版本结论'),
        evidence: publicText(required(item.evidence, '回放证据')) }
    })
    if (!suggestion.bugs.every((id: string) => cases.some((c: Row) => c.bug === id))) invalid('回放案例与改进建议不符')
    suggestion.replays.push({ ...stamp, cases })
    suggestion.state = '待审批'
    return change(ctx, type, skill, {}, { suggestion: suggestion.id })
  }
  state(suggestion, '待审批')
  const reason = publicText(required(p.reason, '批准依据'))
  const published = publish(ctx, type, skill, suggestion.candidate)
  Object.assign(suggestion, { state: '已批准', decision: { ...stamp, reason } })
  return published
}

export function skillCommand(ctx: Context, type: string, p: Row) {
  // A worker only gets the current, reviewed installation for its own task.
  // Direct Agent calls are rejected by the execution guard before dispatch.
  if(type==='skill.use'&&ctx.actor.kind==='agent'){
    const install=ctx.data.installs.find(i=>i.skill===p.skill&&i.version===p.version&&i.state==='已安装'&&
      i.projectId===ctx.projectId&&i.userId===ctx.actor.id&&i.kind==='agent')
    if(!install||!activeAgent(ctx,ctx.actor.id))denied('技能授权不可用，请核对版本和授权范围')
    use(ctx,{...p,id:install.id,revision:install.revision})
    return {skill:install.skill,version:install.version,task:p.task}
  }
  human(ctx)
  if (type === 'skill.type') return category(ctx, p)
  if (type === 'skill.create') return create(ctx, p)
  if (type === 'skill.revoke') return revoke(ctx, p)
  if (type === 'skill.check') {
    // Read-only checks must also honor a profile change since installation.
    authorize(ctx.actor,type,p)
    return personal(ctx, p).install
  }
  if (type === 'skill.use') return use(ctx, p)
  const skill = entity(ctx.data.skills, p.id, '技能')
  if (type === 'skill.stats') return stats(ctx, skill, p)
  expected(skill, p)
  if (type === 'skill.install' || type === 'skill.grant') return grant(ctx, type, skill, p)
  if (skill.shared) denied('请在发布项目中维护此全局技能')
  if (['skill.suggest','skill.replay','skill.approve','skill.reject'].includes(type)) return improvement(ctx, type, skill, p)
  manage(ctx, skill)
  if (type === 'skill.update' || type === 'skill.rollback') return publish(ctx, type, skill, p)
  if (type === 'skill.disable') {
    available(skill)
    invalidate(ctx, skill)
    return change(ctx, type, skill, { state: '已下架' })
  }
  if (type === 'skill.enable') {
    if (skill.state !== '已下架') conflict('该技能未下架')
    return change(ctx, type, skill, { state: '已发布' })
  }
  return unsupported()
}
