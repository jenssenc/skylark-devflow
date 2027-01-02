import {hasDuty} from '../../src/roles.ts'
import { fail, type Actor, type Context } from '../core.ts'
import type {AssistanceRecord,DiscussionMention,DiscussionReference} from '../../src/types.ts'
import { dependencies } from '../../src/work/blockers.ts'
export { dependencies }
import type {Scenario} from '../../src/work/scenario-data.ts'
import { authorize } from '../permissions.ts'
import { guard } from '../automation/index.ts'
import type { Capability } from '../automation/contract.ts'
import { activeAgent, reviewStatus } from '../automation/queue.ts'
import { isOpenVersion, versionOpen } from '../automation/limits.ts'
import { clearTestDateNotice } from './notices.ts'

export type Input = Record<string, unknown>
export type Stage = '待领取' | '进行中' | '待协作' | '待发起人确认' | '受阻' | '待讨论' | '待完善' | '联调中' | '待测试' | '已验收' | '已上线'
export type TaskState = '待领取' | '进行中' | '待协助' | '待联调' | '待测试' | '待返工' | '已完成'
export type Stamp = { by: string, byId: string, time: string, issuedBy?: string }
export type Resources = { worktree: string, resources: string[], resourceUntil: string }
export type Occupation = Resources & { id: string, resourceRevision: number, owner: string }
export type Negotiation = Stamp & { id: string, state: '协商中' | '已解除', reason: string, common: string[], left: Occupation, right: Occupation }
export type Basis = { criterion: string, code: string, build: string, api: string, schema: string, environment: string }
export type BasisChange = Stamp & {
  kind: 'api' | 'schema' | 'environment', from: string, to: string, reason: string, criteria: string[],
  state: '待人工复核' | '已确认影响' | '已人工复核', scopeRevision: number, build: string, round: number,
  before: Basis[], after: Basis[]
}
export type Verification = Stamp & { pass: boolean, verdict: string, build: string, criteria: string[], scopeRevision: number, basis?: Basis[] }
export type AutomaticDelivery = {
  source: 'automation.report', runId: string, time: string,
  tests: { status: 'passed' | 'failed' | 'unknown', summary?: string },
  next: string | null, risk: string | null, environment: string | null
}
export type Delivery = Stamp & {
  completedAt?: string,
  round: number, code: string, build: string, evidence: string, reqRevision: number, scopeRevision: number,
  criteria: string[], extraCriteria?: string[], preview: string, expiresAt: string, repo: string, environment: string, path: string,
  device: string, risk: string, checks: Verification[], pass?: boolean, verdict?: string, tester?: string, testedAt?: string,
  manualSubmission?: true, manualWorktree?: string, automatic?: AutomaticDelivery, api?: string, schema?: string, basis?: Basis[], basisFromCheck?: number, changes?: BasisChange[],
  feedback?: (Stamp & { candidateBuild?:string, manifest?:string, reviewRun?:string, reason: string, build: string, path: string, device: string, criterion: string, region: string,
    code: string, round: number, scopeRevision: number, basis: Basis, criterionNote?: string })[],
  invalidations?: (Stamp & { reason: string, criteria: string[], scopeRevision: number, afterChecks?: number })[]
}
export type Task = {
  expectedTestDate?: string, completedAt?: string,
  direct?: boolean,
  id: string, title: string, desc: string, end: string, owner: string, state: TaskState, revision: number,
  key?: string, batchSize?: number, assignedTo?: string, assignedToId?: string, assignedResources?: string[], updated?: string, claimedAt?: string,
  author?: string, authorId?: string, reqRevision?: number, scopeRevision?: number,
  code?: string, build?: string, evidence?: string, preview?: string, round?: number, rounds?: Delivery[], criteria?: string[],
  dependsOn?: string[], resources?: string[], resourceUntil?: string, pendingDecisions?: string[],
  worktree?: string, resourceRevision?: number, assignedWorktree?: string, assignedUntil?: string,
  resourceHistory?: (Stamp & Occupation & { reason: string })[], negotiations?: Negotiation[],
  helper?: string, reason?: string, resumeState?: TaskState, needsReview?: string[], pendingImpact?: BasisChange,
  assists?: (Stamp & { id?:string, helper: string, helperId?:string, kind?:'consult'|'change'|'conflict', newTask?:{title:string,end:string,criteria:string[]}, supportTask?:string, supportCode?:string,
    verifiedOnly?:{code:string,build:string,round:number}, declined?:boolean, withdrawn?:boolean, recipientId?:string, receivedAt?:string, reason: string, resolvedBy?: string, resolvedAt?: string, result?: string })[]
}
export type SignoffBug = { id: string, task?: string, code: string, build: string, round: number, tester: string, block: boolean }
export type Signoff = Stamp & { revision: number, scopeRevision: number, version: string, evidence: string,
  tasks: { id: string, code: string, build: string, round: number, tester: string }[],
  candidate?:string, candidateBuild?:string, manifest?:string, reviewRun?:string, bugs?: SignoffBug[] }
export type Requirement = {
  completedAt?: string,
  bodyMarks?:import('../../src/types.ts').BodyMarks,
  autonomy?: import('../automation/autonomy.ts').Order,
  id: string, title: string, desc: string, author: string, owner: string, version: string, stage: Stage,
  expectedTestDate?: string, testSubmittedAt?: string,
  testDateNotice?: Stamp & { revision: number, from: string, to: string, pending: string[] },
  authorId?: string, rejections?: (Stamp & { revision: number, recipientId?: string, reason: string, readAt?: string, restoredAt?: string })[],
  guide?: { why: string, points: string[], heading: string, change: string, cases: string[][], acceptance: string },
  state: '待评估' | '已否决' | '已排期' | '已并入', urgent: boolean, tag: string, ends: string[], source: string,
  mergedInto?: string, mergedFrom?: {id:string,source:string,title:string,revision:number}[], mergeRevision?:number,
  discussionBase?: number, executionTitle?: string, revision: number, updated: string, tasks: Task[], comments: (Stamp & { id: string, body: string, replyTo?:string, mentions?:DiscussionMention[], references?:DiscussionReference[], links?: (Stamp & {key:string,kind:string,id:string,revision:number,requestId?:string,build?:string,round?:number})[] })[],
  logs: (Stamp & { action: string })[], reads?: Record<string, number>, reason?: string, criteria?: string[],
  claimedAt?: string, scopeRevision?: number, hold?: Stamp & { stage: Stage, from: Stage, owner: string, reason: string, assistanceId?:string },
  assistance?: AssistanceRecord[],
  pendingDecisions?: string[], acceptance?: Signoff, acceptances?: Signoff[],
  scenarios?: Scenario[], sourceScenario?: string,
  baseline?: string, design?: string, attachments?: { name: string, url: string, id?: string, size?: number, mime?: string }[],
  prototypeBody?: string, prototypes?: Requirement['attachments'],
  prototypeTitle?: string, prototypeRules?: {item:string, value:string}[], prototypeCopy?: {item:string, value:string}[],
  history?: (Stamp & Pick<Requirement, 'revision' | 'scopeRevision' | 'version' | 'owner' | 'title' | 'desc' | 'bodyMarks' | 'criteria' |
    'ends' | 'tag' | 'urgent' | 'baseline' | 'design' | 'attachments' | 'prototypeBody' | 'prototypes' |
    'prototypeTitle' | 'prototypeRules' | 'prototypeCopy' | 'guide'> & {withdrawnApproval?:string})[]
}
export type Decision = Stamp & {
  informational?: boolean, id: string, req: string, task?: string, tasks: string[], title: string, options: string[], state: '待决策' | '已解决',
  revision: number, scopeRevision: number, reqRevision: number, reason: string, evidence: string, against: string, dueAt: string,
  answer?: string, resolvedBy?: string, resolvedById?: string, resolvedAt?: string, rationale?: string, resolutionEvidence?: string, review?: string,
  ready?: string[], blocked?: string[], grouped?: string[], supersedes?: string, supersededBy?: string
}
export const requirements = (ctx: Context) => ctx.data.requirements as Requirement[]
export const decisions = (ctx: Context) => ctx.data.decisions as Decision[]
// A deferred decision still blocks its original work. Only prompt for an
// answer when the same scope is open and the evidence wait has ended.
export function decisionDue(ctx:Context,req:Record<string,any>,d:Record<string,any>){
  return d.req===req.id&&d.state==='待决策'&&!d.informational&&!d.supersededBy&&!d.supplement&&
    !(Date.parse(d.revisitAt)>Date.parse(ctx.now))&&d.scopeRevision===(req.scopeRevision??1)&&
    req.state==='已排期'&&!['已验收','已上线'].includes(req.stage)&&versionOpen(ctx,req.version)
}
export function stamp(ctx: Context): Stamp {
  const issuedBy = ctx.actor.kind === 'agent' && ctx.data.agents.find(a => a.id === ctx.actor.id)?.issuedBy
  return { by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, ...(issuedBy ? { issuedBy } : {}) }
}
export const pm = (ctx: Context) => human(ctx, 'pm')
export function agentCap(ctx: Context, capability: Capability) {
  if (ctx.actor.kind !== 'agent') return false
  const grant = activeAgent(ctx, ctx.actor.id)
  return !!grant && grant.capabilities?.includes(capability) && ctx.actor.capabilities?.includes(capability)
}
export function human(ctx: Context, ...roles: string[]) {
  return ctx.actor.kind === 'human' && hasDuty(ctx.actor,...roles)
}
export function allow(ok: boolean, message = '当前身份无权执行此操作'): asserts ok {
  if (!ok) fail(403, message, 'FORBIDDEN')
}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) fail(400, message, 'INVALID_INPUT')
}
export function ensure(ok: unknown, message: string, code = 'INVALID_STATE'): asserts ok {
  if (!ok) fail(409, message, code)
}
export function text(value: unknown, label: string, max = 8000): string {
  if (value == null) return ''
  check(typeof value === 'string' && !value.includes('\0') && value.length <= max, label + '格式或长度有误')
  return value.trim()
}
export function required(value: unknown, label: string, max?: number): string {
  const result = text(value, label, max)
  check(result, '请填写' + label)
  return result
}
export function flag(value: unknown, label: string) {
  check(typeof value === 'boolean', label + '必须为布尔值')
  return value
}
export function list(value: unknown, label: string, max = 64, size = 256): string[] {
  if (value == null) return []
  check(Array.isArray(value) && value.length <= max, label + '格式或数量有误')
  return [...new Set(value.map(v => required(v, label, size)))]
}
export function plannedDay(value: unknown) {
  check(typeof value === 'string' && (value === '' || (/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value)), '请填写有效的预计提测日')
  return value
}
export function completionTime(ctx:Context, value:unknown) {
  const time = value === undefined ? ctx.now : instant(value,'实际完成时间')
  check(time && time <= ctx.now, '请填写不晚于当前时间的实际完成时间')
  return time
}
export function instant(value: unknown, label: string) {
  const s = text(value, label, 64)
  if (!s) return ''
  const date = s.slice(0, 10)
  check(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(date).toISOString().slice(0, 10) === date, label + '需包含有效日期、时间和时区')
  return new Date(s).toISOString()
}
export function link(value: unknown, label: string) {
  const s = text(value, label, 2048)
  if (!s) return ''
  check(URL.canParse(s), label + '地址无效')
  const url = new URL(s)
  check(!url.username && !url.password && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))), label + '需使用 HTTPS 或本机预览地址')
  return url.href
}
// A new assignment must be actionable under the recipient's current profile.
// Historical owners stay addressable separately for a checked handoff.
export function canReceive(person: Actor, command: string, payload: Input = {}) {
  if (person.disabled || person.example || person.kind !== 'human') return false
  try {
    authorize(person, command, payload)
    return true
  } catch (error) {
    if ((error as {code?:string}).code === 'ROLE_PERMISSION') return false
    throw error
  }
}
export function member(ctx: Context, value: unknown, label = '负责人', duty?: 'plan' | 'develop' | 'assist' | 'direct') {
  const name = text(value, label, 128)
  if (!name) return ''
  const person = ctx.data.members.find(m => m.name === name)
  check(person, label + '不在本项目')
  check(!person.example, label + '不能使用演示身份')
  check(!person.disabled, label + '账号已停用')
  if (person.kind === 'agent') {
    check(duty !== 'assist', '请选择有权处理协助请求的真人成员')
    const agent = activeAgent(ctx,person.id)
    check(agent && agent.name === name, label + '授权不可用')
    if (duty === 'direct') check(agent.capabilities?.some((c: string) => c === 'plan' || c === 'develop'), label + '缺少开发或拆分委托')
    if (duty === 'plan' || duty === 'develop') check(agent.capabilities?.includes(duty), label + '缺少对应委托')
  } else {
    // Active human members can take requirements or tasks in any role.
    if (!duty || duty === 'assist') {
      check(canReceive(person, duty === 'assist' ? 'task.resume' : 'requirement.move'), label + '当前角色无权处理此项工作')
    }
  }
  return person.name
}
export function revision(record: { revision: number }, value: unknown) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, '请提供当前修订号')
  ensure(record.revision === value, '内容或归属已变更，请刷新后重试', 'REVISION_CONFLICT')
}
// Reads still pin the exact revision. Only a contiguous tail of comments
// may be skipped by commands that do not consume the discussion.
export function contentRevision(r: Requirement, value: unknown) {
  // A discussion-only tail permits a previously opened editor to save. Any
  // subsequent domain transition, including an execution handoff that writes
  // the parent log outside record(), closes that compatibility window.
  if (r.discussionBase != null && r.logs.at(-1)?.action === '发表讨论' && typeof value === 'number' &&
      Number.isSafeInteger(value) && value >= r.discussionBase && value <= r.revision) return
  revision(r, value)
}
export function requirement(ctx: Context, id: unknown) {
  const r = requirements(ctx).find(row => row.id === id)
  if (!r) fail(404, '未找到需求', 'NOT_FOUND')
  return r
}
export function taskById(ctx: Context, id: unknown) {
  for (const r of requirements(ctx)) {
    const t = r.tasks.find(row => row.id === id)
    if (t) return { r, t }
  }
  fail(404, '未找到任务', 'NOT_FOUND')
}
export function openVersion(ctx: Context, name: string) {
  const v = ctx.data.versions.find(row => row.name === name)
  check(v, '请选择本项目的版本')
  ensure(isOpenVersion(v), '仅进行中或待发布的版本可接收工作')
}
// Batch actions reuse the per-item execution and verification-round checks.
export function checkExecution(ctx: Context, work: Task) {
  if (work.state !== '已完成') guard(ctx, 'task.integrate', work)
}
// Changing ownership must not bypass a pending automation reconciliation.
// A completed QA takeover may still have its original state in run history.
export function checkOwnerChange(ctx: Context, item: Requirement | Task) {
  const kind = 'tasks' in item ? 'requirement' : 'task'
  const run = ctx.data.runs.findLast(row => row.kind === kind && row.workId === item.id)
  if (!run || ['已交回','已完成'].includes(run.state)) return
  ensure('rounds' in item && item.rounds?.length && run.action === 'verify' && reviewStatus(ctx, run, item)?.state === '已交回',
    '当前有未交回的执行记录，请先核对运行和工作区，再通过执行管理交回', 'RUN_REVIEW_REQUIRED')
}
export function active(ctx: Context, r: Requirement, allowAccepted = false) {
  ensure(r.state === '已排期' && r.version, '请先将需求排期')
  ensure(r.stage !== '已上线' && (allowAccepted || r.stage !== '已验收'), '需求已验收或上线')
  openVersion(ctx, r.version)
}
export function unblocked(r: Requirement, t?: Task) {
  ensure(!r.hold && !r.pendingDecisions?.length, '需求仍在等待处理', 'BLOCKED')
  if (t) {
    ensure(!t.helper && !t.pendingDecisions?.length, '任务仍在等待协助或决策', 'BLOCKED')
    ensure(dependencies(r, t).length === 0, '前置任务尚未完成', 'BLOCKED')
  }
}
export function blockers(ctx: Context, r: Requirement, task?: Task) {
  return ctx.data.bugs.filter(b => b.block && !['已关闭', '已撤销'].includes(b.state) &&
    (!b.task ? !b.req || b.req === r.id : task ? b.task === task.id : b.req === r.id || r.tasks.some(t => t.id === b.task)))
}
export function refreshStage(r: Requirement) {
  if (r.hold) r.stage = r.hold.stage
  else if (r.pendingDecisions?.length) r.stage = '待发起人确认'
  else if (r.tasks.some(t => t.state === '待协助')) r.stage = '待协作'
  else if (r.tasks.some(t => ['待领取', '进行中', '待返工'].includes(t.state))) r.stage = '进行中'
  else if (r.tasks.some(t => t.state === '待联调')) r.stage = '联调中'
  else if (r.tasks.length) r.stage = '待测试'
  else r.stage = r.claimedAt ? '进行中' : '待领取'
}
export function unclaimedRequirement(r: Requirement) {
  return r.stage === '待领取' && !r.claimedAt && !r.hold && !r.pendingDecisions?.length &&
    r.tasks.every(t => t.state === '待领取' && !t.rounds?.length && !t.build && !t.code)
}
// WH-10: only a real integration command may stamp the whole requirement.
// A partial handoff, ordinary status refresh or a later verification is not a submission.
export function noteTestSubmission(ctx: Context, r: Requirement) {
  if (!r.tasks.length || !r.tasks.every(t => t.state === '待测试' || t.state === '已完成')) return
  r.testSubmittedAt = ctx.now
  clearTestDateNotice(r)
  r.logs.push({ ...stamp(ctx), action: '整条需求已提测' + (r.expectedTestDate ? ' · 预计 ' + r.expectedTestDate : '') })
}
export function touchTask(ctx: Context, t: Task) {
  t.revision++
  t.updated = ctx.now
}
export function record(ctx: Context, r: Requirement, type: string, action: string, detail: Input = {}) {
  if (type === 'requirement.comment') r.discussionBase ??= r.revision
  else delete r.discussionBase
  if (type !== 'requirement.create') r.revision++
  r.updated = ctx.now
  r.logs.push({ ...stamp(ctx), action })
  ctx.emit(type, { id: r.id, req: r.id, revision: r.revision, stage: r.stage, ...detail })
}
export function saveTask(ctx: Context, r: Requirement, t: Task, type: string, action: string, handoffId?: string) {
  if (type !== 'task.create') touchTask(ctx, t)
  refreshStage(r)
  record(ctx, r, type, action + ' · ' + t.id, { id: t.id, task: t.id, revision: t.revision, reqRevision: r.revision + 1,
    owner: t.owner, state: t.state, helper: t.helper || '', round: t.rounds?.length ?? 0,
    ...(handoffId ? { handoffId } : {}) })
  return t
}
