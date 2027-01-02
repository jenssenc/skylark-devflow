import {hasDuty,permitted,permitsDuty,permitsParticipation} from '../roles.ts'
import {receivesComment,type DiscussionMention,type DiscussionReference} from '../types.ts'
import {executionIndex,activityText,latestRuns,type Activity} from './execution.ts'
import {blockerIndex,dependencyLookup,taskSelection} from './blockers.ts'
export {dependencies} from './blockers.ts'
import {bugRights,reviewable} from '../extra/model.ts'
import type {Scenario} from './scenario-data'
import type {Guide} from './guide'
import type {Agreement, Scope} from './scopes'
export {overlaps} from './scopes.ts'
import {decisionImpact,evidenceGap,executionHeld,independent} from './relations.ts'
import {testDay} from './testDate.ts'
import type { AssistanceRecord, Entity, Actor as Person } from '../types'
export type { Entity, Actor as Person } from '../types'

// 只对当前项目的快照做投影。所有变更都要经过 client.act。
export const stages = ['待领取', '待完善', '进行中', '待协作', '待发起人确认', '受阻', '待讨论', '联调中', '待测试', '已验收', '已上线']
export const waiting = ['待完善', '待协作', '待发起人确认', '受阻', '待讨论']
export const ends = ['前端', '后端', '数据', '移动端', '设计']
export const tags = ['数据管理', '协作流程', '通知', '使用体验', '权限', '项目设置']
export const roles: Record<string, string> = { admin: '管理员', pm: '产品', dev: '研发', qa: '测试', release: '发布负责人', member: '项目成员', agent: '外部 Agent' }
export const tabs = ['全部待办', '待我领取', '我进行中', '协助请求', '待我确认', '待我联调', '待我返工', '待我修复', '待我复测', '待我复盘', '我发起的', '等我决定', '委托中', '待接管']
export type Task = Entity & {
  verificationConflict?:boolean,
  expectedTestDate?:string, completedAt?:string,
  direct?: boolean, author?: string,
  title: string, desc: string, end: string, owner: string, state: string, updated?: string,
  worktree?: string, resources?: string[], resourceUntil?: string, resourceRevision?: number, negotiations?: Agreement[],
  resourceHistory?: (Scope & {by:string,time:string,owner:string,reason:string,resourceRevision:number})[],
  assists?: (Omit<AssistanceRecord,'id'|'recipientId'|'outcome'> & {id?:string,recipientId?:string,withdrawn?:boolean,declined?:boolean,
    replacement?:{from:string,reason:string,at:string},verifiedOnly?:{code:string,build:string,round:number},
    supportTask?:string,supportCode?:string,receivedAt?:string,newTask?:{end:string,title:string,criteria:string[]}})[],
  helper?: string, reason?: string, dependsOn?: string[], needsReview?: string[], criteria?: string[], pendingDecisions?: string[],
  rounds?: Record<string, any>[], code?: string, evidence?: string, build?: string
}
export type Attachment = { id?: string; name: string; url: string; size?: number; mime?: string }
export type PrototypeRow = {item:string, value:string}
export type Requirement = Entity & {
  mergedInto?: string, mergedFrom?: {id:string,source:string,title:string,revision:number}[], mergeRevision?:number,
  signingConflict?:boolean,
  completedAt?:string,
  bodyMarks?:import('../types').BodyMarks,
  executionSummary?:{state:string,active?:number,missing:string[],uncovered:string[],independent?:boolean,notice?:{workId:string,reason:string,runId:string},preview?:string,build?:string,verified?:boolean,checks?:number,repairs?:number,expiresAt?:string,
    repository?:string,environment?:string,production?:string,provider?:string,target?:string,consumption?:{spent:number,reserved:number,missing:number,active:number,failures:number,rework:number,same:number},
    budget?:{limit:number,unit:string,actual:number|null,history:{at:string,prior:number,limit:number,unit:string,reason:string,byId:string}[]},
    cleanup?:{at:string,build:string,deployment:string,outcome:'removed'|'retained'|'failed',evidence:string}[],
    repairRoute?:{revision:number,source?:string,release?:string,key?:string,channel?:'monitor'|'feedback'|'ticket',expiresAt?:string,consumed?:{id:string},revoked?:boolean},
    intake?:{at:string,detail:string},materialIssues?:string[],previewNotice?:{id:string,time:string},recheckSignoff?:boolean,previewRestored?:boolean,reviewRun?:string,
    coordination?:{id:string,task:string,reason:string,kind:'change'|'failure'|'dependency'},
    adjustments?:{id:string,at:string,task:string,by:string,reason:string,evidence:string,added:string[],reordered:string[],declined:boolean,supportTask?:string}[],
    sources?:{kind:'task'|'bug',id:string,title:string,round:number,build:string,code:string,tester?:string,verdict?:string}[],
    hosted?:{at:string,detail:string}[],hostedWait?:string,hasHostedRecords?:boolean,hasReviewHistory?:boolean,
    planning?:{runId:string,revision:number,scopeRevision:number,evidence:string,taskIds:string[]},
    coverage?:{id:string,term:string,work:{id:string,round?:number,verified:boolean}[]}[],
    code?:string,manifest?:string,providerStamp?:string,risk?:string,evidence?:string,results?:{id:string,term:string,evidence:string,pass?:boolean}[],
    pending?:{id:string,step:string,next:string,condition:string,reviewAt?:string,escalateAt?:string,waitingUpstream?:boolean,recipient:string,eligible:number}[]},
  assistance?:AssistanceRecord[],
  claimedAt?:string, expectedTestDate?:string, testSubmittedAt?:string,
  testDateNotice?:{revision:number,by:string,time:string,from:string,to:string,pending:string[]},
  authorId?:string, rejections?:{by:string,byId:string,time:string,revision:number,recipientId?:string,reason:string,readAt?:string,restoredAt?:string}[],
  title: string, desc: string, author: string, owner: string, source: string, stage: string, state: string, version: string,
  urgent: boolean, tag: string, ends: string[], updated: string, tasks: Task[], criteria?: string[],
  baseline?: string, design?: string, attachments?: Attachment[],
  prototypeBody?: string, prototypes?: Attachment[],
  prototypeTitle?: string, prototypeRules?: PrototypeRow[], prototypeCopy?: PrototypeRow[],
  comments: {id: string, by: string, byId?: string, body: string, time: string, replyTo?:string, mentions?:DiscussionMention[], references?:DiscussionReference[], links?: {id:string,key?:string,kind:string,by:string,requestId?:string,build?:string,version?:string,round?:number}[]}[], logs: {by: string, byId?:string, action: string, time: string}[],
  scenarios?: Scenario[], sourceScenario?: string,
  reads?: Record<string, number>, unread: number, guide?:Guide
}
export type Snapshot = {
  bodyNotices?:import('../types').BodyNotice[]
  taskNotices?:import('../types').TaskNotice[]
  policies?: {mode:string,paused?:boolean,costUnit?:string,maxCost?:number|null}[],
  executionReadiness?:{missing:string[],unseen:string[],independent:boolean},
  executionEnds?:string[],
  executionTargets?:{repository:string,environment:string,source:{provider:string,target:string,base:string,requiredChecks:string[],production?:string}}[],
  requirements: Requirement[], members: Person[], versions: Entity[], proposals: Entity[], bugs: Entity[], decisions: Entity[],
  automationQueue?: {kind:string,id:string,reason:string,claimable:boolean}[],
  runs: Entity[], agents: Entity[], handoffs: Entity[], maintenance: Entity[], events: Entity[], releases: Entity[]
}
export function unique(values: string[]) { return [...new Set(values.filter(Boolean))] }
export function unreadRejections(rows:Requirement[],actorId:string){
  return rows.flatMap(req=>closed(req)?[]:(req.rejections??[]).filter(n=>n.recipientId===actorId&&!n.readAt).map(notice=>({req,notice})))
    .sort((a,b)=>b.notice.time.localeCompare(a.notice.time))
}
export function lines(s = '') { return unique(s.split(/\r?\n/).map(s => s.trim())) }
export const ref = (item: Entity) => ({id: item.id, revision: item.revision})
export const isPM = (actor: Person) => actor.kind === 'human' && hasDuty(actor,'pm')
export function requirementAuthorId(r:Requirement){
  const creator=r.logs[0]
  return r.authorId??(creator&&creator.by===r.author&&creator.action.startsWith('创建需求')?creator.byId:undefined)
}
export const ownsRequirement=(actor:Person,r:Requirement)=>requirementAuthorId(r)===actor.id
export const permits=(actor:Person,key:string)=>permitted(actor,key)
// Participation is separate from planning, release, verification and bug repair.
export const canWork=(actor:Person)=>actor.kind==='human'&&!actor.disabled&&!actor.example
export const canSplit=(actor:Person,r:Requirement)=>canWork(actor)&&(r.owner===actor.name||permitsDuty(actor,'plan','pm'))
export const canDeliverRequirement=(actor:Person,r:Requirement)=>canWork(actor)&&r.owner===actor.name&&
  scheduled(r)&&r.stage==='进行中'&&!r.tasks.length&&!onHold(r)
export const canDiscussRequirement=(actor:Person,r:Requirement)=>permits(actor,'discuss')&&(permitsDuty(actor,'discuss','pm')||actor.name===r.owner)
export const canDecide=(actor:Person)=>isPM(actor)&&!actor.example&&permits(actor,'decide')
export const decisionAssignedTo=(d:Entity,user:Person)=>canDecide(user)&&(!d.assignedId||d.assignedId===user.id||user.role==='admin')
export function needsTransfer(d:Entity,members:Person[]){
  return d.state==='待决策'&&!!d.assignedId&&!members.some(m=>m.id===d.assignedId&&canDecide(m))
}
export const canDevelop = (actor: Person) => permits(actor,'develop')&&hasDuty(actor,'dev')
export function canHandoff(data:Snapshot,user:Person,req:Requirement,task:Task) {
  if(closed(req)||!task.owner||!scheduled(req)||!(permitsDuty(user,'plan','pm')||task.owner===user.name))return false
  const state=task.state==='待协助'?task.resumeState:task.state
  const assigned=data.members.find(p=>p.name===task.owner)
  if(assigned?.example||!['待领取','进行中','待返工'].includes(state))return false
  const run=data.runs.findLast(run=>run.workId===task.id&&(!run.kind||run.kind==='task'))
  if(run&&!['已交回','已完成'].includes(run.state))return false
  const grant=data.agents.find(a=>a.name===task.owner)
  if(assigned?.kind==='human'&&!grant)return true
  if(!permitsDuty(user,'plan','pm'))return false
  // Revocation can remove the member. Check the identity recorded at split
  // against the historical grant, including any prior execution of this task.
  if(grant)return !!grant.id&&!grant.example&&grant.kind==='agent'&&
    (!assigned||assigned.kind==='agent'&&assigned.id===grant.id)&&task.assignedTo===task.owner&&
    (!task.assignedToId||task.assignedToId===grant.id)&&state==='待领取'&&!run&&!task.claimedAt&&
    !task.rounds?.length&&!task.round&&!task.code&&!task.build
  const last=task.rounds?.at(-1)
  return !assigned&&state==='待返工'&&last?.by===task.owner&&!!last?.byId&&!last.issuedBy&&
    !data.agents.some(a=>a.id===last.byId)&&!data.members.some(m=>m.id===last.byId)
}
export function taskAuthorId(r: Requirement, t: Task) {
  if (t.authorId) return t.authorId
  const created = r.logs.find(l => l.action === '拆分子任务 · ' + t.id && (!t.author || l.by === t.author))
  return created?.byId
}
export function canEditTask(data: Snapshot, user: Person, r: Requirement, t: Task) {
  if (!canWork(user) || closed(r) || !scheduled(r) || t.direct || t.state === '已完成') return false
  if (user.platformAdmin === true || hasDuty(user, 'admin')) return true
  const authorId = taskAuthorId(r, t)
  if (authorId) return authorId === user.id
  return !!t.author && t.author === user.name && !data.agents.some(a => a.name === t.author)
}
export function canRedirect(data:Snapshot,user:Person,r:Requirement,t:Task){
  if(!canSplit(user,r)||closed(r)||!scheduled(r)||t.direct||t.rounds?.length||t.code||t.build||
    t.helper||t.pendingDecisions?.length||!['待领取','进行中'].includes(t.state))return false
  if(t.owner&&(!data.members.some(m=>m.name===t.owner&&m.kind==='human'&&!m.example)||data.agents.some(a=>a.name===t.owner)))return false
  const run=data.runs.findLast(run=>run.kind==='task'&&run.workId===t.id)
  return !run||['已交回','已完成'].includes(run.state)
}
export const canTest = (actor: Person) => permits(actor,'verify')&&permitsDuty(actor,'verify','qa')
export const canPlan = (actor: Person, r: Requirement) => permits(actor,'plan')&&(permitsDuty(actor,'plan','pm') || permitsDuty(actor,'plan','dev')&&r.owner===actor.name)
export const scheduled = (r: Requirement) => !!r.version && r.state === '已排期'
export const canUnschedule = (r: Requirement, runs: Entity[] = []) =>
  scheduled(r) && r.stage === '待领取' && !r.claimedAt && !r.hold && !r.pendingDecisions?.length &&
  r.tasks.every(t => t.state === '待领取' && !t.rounds?.length && !t.build && !t.code) &&
  !runs.some(run => run.orderId===r.id || (run.workId === r.id && run.kind === 'requirement') ||
    r.tasks.some(t => run.workId === t.id && (!run.kind || run.kind === 'task')))
export const requirementStatus = (row: Requirement) => scheduled(row) ? row.stage : row.state
export const closed = (r: Requirement) => ['已验收', '已上线'].includes(r.stage)
// A single task requesting help also sets 待协作. Only an explicit hold
// or a requirement-wide decision pauses the other tasks in that case.
export const onHold=(r:Requirement)=>!!(r.hold||r.pendingDecisions?.length||['受阻','已暂停','待讨论','待完善','待发起人确认'].includes(r.stage))
export function moveStages(user:Person,r:Requirement){
  if(r.stage==='已上线')return []
  if(r.hold?.assistanceId)return []
  if(r.hold)return canPlan(user,r)||(permitsParticipation(user,'plan')&&r.hold.owner===user.name)?[r.hold.from as string]:[]
  if(r.stage==='已验收')return isPM(user)&&permits(user,'accept')?['待测试']:[]
  const choices=canPlan(user,r)?waiting.filter(s=>s!==r.stage):[]
  if(r.stage==='联调中'&&permits(user,'verify')&&(permitsDuty(user,'verify','pm','qa')||permitsDuty(user,'verify','dev')&&r.owner===user.name))choices.push('待测试')
  return choices
}
export function ownMaintenance(data:Snapshot,user:Person,item:Entity){
  if(user.kind!=='human'||user.example||user.disabled||item.state!=='进行中'||!item.owner||item.owner!==user.name||item.ownerId&&item.ownerId!==user.id)return false
  const owners=data.members.filter(m=>m.name===item.owner)
  return owners.length===1&&owners[0].kind==='human'&&owners[0].id===user.id&&!owners[0].disabled&&!owners[0].example
}
export const completed = (r: Requirement) => r.tasks.filter(t => t.state === '已完成').length
export function previewExpired(summary:Requirement['executionSummary'],now=Date.now()){
  return !!summary?.preview&&!(Date.parse(summary.expiresAt??'')>now)
}
export function acceptanceStep(req:Requirement,hasBlocker:boolean,hasDecision:boolean,now=Date.now()){
  if(req.executionSummary && (!req.executionSummary.verified||previewExpired(req.executionSummary,now)))return ''
  if(!scheduled(req)||closed(req)||onHold(req)||hasBlocker||hasDecision||!req.tasks.length||
    req.tasks.some(task=>task.state!=='已完成'||task.helper||task.pendingDecisions?.length))return ''
  return req.tasks.some(task=>evidenceGap(task,req.scopeRevision??1,req))?'核对验收依据':'产品验收'
}
export const due = (r: Requirement) => r.tasks.length===1&&r.tasks[0].direct ? '直接交付 · '+r.tasks[0].state : r.tasks.length ? '任务完成 ' + completed(r) + ' / ' + r.tasks.length : '未拆任务'
export const totals = (rows: Requirement[]) => {
  const counts = [0, 0, 0, 0, 0]
  for (const r of rows) counts[r.stage === '待领取' ? 0 : r.stage === '待测试' ? 2 : r.stage === '已验收' ? 3 : r.stage === '已上线' ? 4 : 1]++
  return counts
}
export function unreadComments(row: Pick<Requirement,'reads'|'comments'>, user: Person, start=0) {
  return row.comments.slice(Math.max(0, start, row.reads?.[user.id] ?? 0))
    .filter(comment => receivesComment(comment,user))
}
export function normalize(items: any[], user: Person): Requirement[] {
  return items.map(r => {
    const tasks: Task[] = r.tasks ?? []
    const comments: Requirement['comments'] = r.comments ?? []
    return {...r, tasks, comments, logs: r.logs ?? [], ends: unique([...(r.ends ?? []), ...tasks.map(t => t.end)]),
      unread: unreadComments({comments, reads:r.reads},user).length}
  })
}
export type Filters = Partial<{ testDateSort:1|-1, testFrom:string, testTo:string, q: string, queueType: string, end: string, tag: string, owner: string, by: string, status: string, hot: boolean, unread: boolean, version: string, agent:string, takeover:boolean, allVersions:boolean, risks:boolean, week:number }>
export function hit(s = '', ...terms: unknown[]) { return terms.join(' ').toLowerCase().includes(s.trim().toLowerCase()) }
export function inTestDateRange(row: Requirement, from?: string, to?: string) {
  if (!from && !to) return true
  const lo = from && to && from > to ? to : from
  const hi = from && to && from > to ? from : to
  const days: string[] = []
  if (row.expectedTestDate) days.push(row.expectedTestDate)
  if (row.testSubmittedAt) {
    const ms = Date.parse(row.testSubmittedAt)
    if (Number.isFinite(ms)) days.push(testDay(ms))
  }
  for (const t of row.tasks) {
    if (t.expectedTestDate) days.push(t.expectedTestDate)
  }
  if (!days.length) return false
  return days.some(day => (!lo || day >= lo) && (!hi || day <= hi))
}
export function formatTestRangeLabel(from?: string, to?: string, today?: string) {
  if (!from && !to) return ''
  const year = today?.slice(0, 4)
  const short = (d: string) => (year && d.slice(0, 4) === year ? d.slice(5) : d).replaceAll('-', '/')
  const lo = from && to && from > to ? to : from
  const hi = from && to && from > to ? from : to
  if (lo && hi) return lo === hi ? `提测 ${short(lo)}` : `提测 ${short(lo)}–${short(hi)}`
  if (lo) return `提测 ${short(lo)} 起`
  return `提测 至 ${short(hi!)}`
}
function searchRequirement(row:Requirement, query:string, index?:WeakMap<Requirement,string>){
  let text=index?.get(row)
  if(text===undefined){
    text=[row.id,row.title,row.author,row.owner,...(row.mergedFrom??[]).flatMap(old=>[old.id,old.title,old.source]),
      ...row.tasks.flatMap(task=>[task.id,task.title,task.owner])].join(' ').toLowerCase()
    index?.set(row,text)
  }
  return text.includes(query)
}
export function matched(rows: Requirement[], f: Filters, index?:WeakMap<Requirement,string>) {
  const query=f.q?.trim().toLowerCase()
  if(!query&&!f.end&&!f.tag&&!f.by&&!f.owner&&!f.status&&!f.hot&&!f.unread&&!f.testFrom&&!f.testTo)return rows.slice()
  return rows.filter(r => (!query || searchRequirement(r,query,index))
    && (!f.end || r.ends.includes(f.end)) && (!f.tag || f.tag === r.tag) && (!f.by || f.by === r.author)
    && (!f.owner || f.owner === (r.owner || '未指派') || r.tasks.some(t => t.owner === f.owner))
    && (!f.status || f.status === requirementStatus(r)) && (!f.hot || r.urgent) && (!f.unread || r.unread)
    && inTestDateRange(r, f.testFrom, f.testTo))
}
export const schedulingVersions = (versions: Entity[]): string[] => versions.filter(v => ['进行中','待发布'].includes(v.state)).map(v => v.name)
export function selectVersion(versions: Entity[], name?: string) {
  return versions.find(v => v.name === name) ?? versions.find(v => v.state === '进行中') ?? versions.find(v => v.state === '待发布') ?? versions[0]
}
export function selectItem(rows: Requirement[], id: string) {
  const req = rows.find(r => r.id === id || r.tasks.some(t => t.id === id))
  return { req, task: req?.tasks.find(t => t.id === id) }
}
export function blockers(r: Requirement, bugs: Entity[]) {
  const tasks=new Set(r.tasks.map(t=>t.id))
  return bugs.filter(b => b.block && !['已关闭', '已撤销'].includes(b.state)
    && ((!b.req && !b.task) || b.req === r.id || tasks.has(b.task)))
}
export function previewURL(text: unknown) {
  if (typeof text !== 'string') return ''
  try {
    const url = new URL(text)
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}
const LOCAL_ATTACHMENT_RE = /^\/api\/projects\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isLocalAttachmentUrl(text: unknown): text is string {
  return typeof text === 'string' && LOCAL_ATTACHMENT_RE.test(text)
}
export function formatBytes(bytes?: number) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
export function stamp(value?: string, year = false) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  const iso = new Date(date.valueOf() + 8 * 3600_000).toISOString()
  return iso.slice(year ? 0 : 5, 16).replace('T', ' ').replaceAll('-', '/')
}
export type QueueItem = {
  type: string, id: string, title: string, state: string, owner: string, sub: string, tab: number,
  blocking?:boolean, activity?:Activity, updated?: string, req?: Requirement, task?: Task, decision?: Entity, route?: string, version?: string, end?: string
}
export function inTab(item: QueueItem, tab: number) { return tab === 0 ? item.tab !== 10 : item.tab === tab }
export function filterQueue(rows: QueueItem[], f: Filters) {
  const query=f.q?.trim().toLowerCase()
  if(!query&&!f.queueType&&!f.agent&&!f.hot&&!f.owner&&!f.version&&!f.end)return rows.slice()
  return rows.filter(x => (!f.queueType||x.type===f.queueType)
    && (!query || [x.id,x.title,x.sub,x.owner,x.req?.title,x.req?.id].join(' ').toLowerCase().includes(query))
    && (!f.agent || x.activity?.agentId===f.agent)
    && (!f.hot || x.req?.urgent) && (!f.owner || f.owner === (x.owner || '未指派'))
    && (!f.version || (x.version ?? x.req?.version) === f.version) && (!f.end || (x.end ? x.end === f.end : x.req?.ends.includes(f.end))))
}
const dateRank=(value:unknown)=>{
  const time=typeof value==='string'?Date.parse(value):NaN
  return Number.isFinite(time)?time:Infinity
}
// Reuse one snapshot of current assignments for the dialog and queue counts.
export function decisionContext(data:Snapshot, now=Date.now(), latest=latestRuns(data.runs)){
  const grants=new Map(data.agents.map(a=>[a.id,a]))
  const canDelegateDev=new Set(data.members.filter(m=>m.kind==='human'&&!m.disabled&&!m.example&&
    (m.role==='admin'||(hasDuty(m,'pm')&&permits(m,'delegate'))||(hasDuty(m,'dev')&&permits(m,'develop')))).map(m=>m.id))
  const developers=new Set(data.members.filter(m=>{
    if(m.disabled||m.example)return false
    if(m.kind==='human')return canWork(m)
    const a=grants.get(m.id)
    return a&&m.role==='agent'&&a.name===m.name&&!a.revokedAt&&!a.disabled&&!a.example&&
      Date.parse(a.expiresAt)>now&&a.capabilities?.includes('develop')&&(!a.issuedBy||canDelegateDev.has(a.issuedBy))
  }).map(m=>m.name))
  return {latest,now,developers}
}
export function pendingDecisions(data:Snapshot,user:Person,now=Date.now(),latest=latestRuns(data.runs),requirements?:Map<string,Requirement>){
  if(!canDecide(user)||!data.decisions.length)return []
  const parents=requirements??new Map(data.requirements.map(r=>[r.id,r]))
  const context={...decisionContext(data,now,latest),blocks:blockerIndex(data.bugs),lookup:dependencyLookup(),select:taskSelection<Task>()}
  return data.decisions.flatMap(d=>{
    const req=parents.get(d.req)
    if(!req||closed(req)||d.state!=='待决策'||d.supplement||Date.parse(d.revisitAt)>now||
      !decisionAssignedTo(d,user))return []
    const ready=decisionImpact([req],data.bugs,[d],context).filter(x=>!x.reasons.length).length
    return [{decision:d,req,ready,pin:Number(!!d.pinned),due:dateRank(d.dueAt),since:dateRank(d.time)}]
  }).sort((a,b)=>b.pin-a.pin||a.due-b.due||b.ready-a.ready||a.since-b.since)
}
// 协助只跟进本人答复过的这一项、本次交付。代解除、拒绝和撤回都不算答复。
function answeredForDelivery(task: Task, user: Person) {
  const previous = task.rounds?.at(-2)
  return task.assists?.some(a => !!a.recipientId && a.recipientId === user.id &&
    !a.withdrawn && !a.declined && a.resolvedBy === a.helper && !!a.result?.trim() && !!a.resolvedAt &&
    (!previous || Date.parse(a.resolvedAt) > Date.parse(previous.time)))
}
export function queue(data: Snapshot, user: Person, index=executionIndex(data)): QueueItem[] {
  const items: QueueItem[] = []
  if(!canWork(user))return items
  const pm = isPM(user), qa = canTest(user), me = user.name
  const acceptanceBlocks=pm&&permits(user,'accept')?blockerIndex(data.bugs):undefined
  const lookup=dependencyLookup()
  const undecided=new Set(data.decisions.filter(item=>item.state==='待决策').map(item=>item.req))
  const held = (id: string,kind='task') => executionHeld(index.latest.get(kind+'/'+id),me)
  for (const req of data.requirements) {
    if (req.mergedInto) continue
    const own = req.owner === me, mine = ownsRequirement(user,req)
    const add = (tab: number, type = '需求') => items.push({type, req, tab, id: req.id, title: req.title,
      owner: tab===4 && req.hold ? req.hold.owner : req.owner, updated: req.updated, state: requirementStatus(req),
      sub: [req.id,req.version||'未排期',due(req),type==='需求'&&req.author&&'发起人 '+req.author].filter(Boolean).join('　')})
    if (mine) add(10)
    if(acceptanceBlocks&&scheduled(req)&&req.stage==='已验收'&&req.executionSummary?.recheckSignoff)add(4,'复核签收')
    if (!scheduled(req) || closed(req)) continue
    const paused=onHold(req)
    if (paused) {
      const request=req.assistance?.at(-1)
      if(req.hold?.assistanceId){
        const incoming=request?.recipientId===user.id&&permits(user,'discuss')
        if(request&&(incoming||request.byId===user.id))items.push({type:incoming?'待我协助':'我发出的',req,tab:3,id:req.id,
          title:req.title,owner:req.owner,updated:req.updated,state:'待协助',
          sub:[req.id,req.version,incoming?request.by+' 请我协助':'等待 '+request.helper+' 协助',request.reason].join('　')})
      }else if (permitsParticipation(user,'plan')&&(req.hold?.owner===me||req.stage==='待发起人确认'&&mine&&!req.pendingDecisions?.length&&!req.hold))add(4)
    } else if (req.stage==='待领取') {
      if ((own||!req.owner)&&!held(req.id,'requirement'))add(1)
      continue
    } else if (acceptanceBlocks && req.tasks.length && completed(req) === req.tasks.length) {
      const step=acceptanceStep(req,req.tasks.some(task=>acceptanceBlocks.has(req.id,task.id)),undecided.has(req.id))
      if(step&&!req.signingConflict)add(4,step)
    } else if (own && !held(req.id,'requirement') && (!req.tasks.some(t=>t.direct) || req.tasks.length>1)) add(2)
    const involved = own || req.tasks.some(other => other.owner === me)
    for (const task of req.tasks) {
      const self = task.owner === me
      const actionable = !paused && !held(task.id) && !task.pendingDecisions?.length && !task.helper &&
        !task.dependsOn?.some(id=>lookup(req.tasks,id)?.state!=='已完成')
      const assist=task.assists?.at(-1)
      const incoming=task.helper===me&&(!assist?.recipientId||assist.recipientId===user.id)
      const outgoing=assist?.byId?assist.byId===user.id:self&&permits(user,'discuss')
      let tab = 0
      if (task.pendingImpact) {
        if ((permitsDuty(user,'verify','pm')||qa)&&permits(user,'verify')&&!held(task.id)&&task.state==='待测试')items.push({type:'影响复核',tab:4,req,task,id:task.id,title:task.title,owner:task.owner,end:task.end,
          state:'待人工复核',updated:task.pendingImpact.time,sub:[task.id,req.id,task.build,task.pendingImpact.reason].filter(Boolean).join('　')})
        continue
      }
      if (task.state === '待领取' && (!task.owner || self) && actionable) tab = 1
      else if (task.state === '待协助' && task.helper && !held(task.id) && (outgoing||incoming&&permits(user,'discuss'))) tab = 3
      else if (self && actionable && task.state === '进行中') tab = 2
      else if (self && actionable && task.state === '待返工') tab = 6
      else if (task.state === '待联调' && actionable && permits(user,'verify') && permitsDuty(user,'verify','dev','qa','pm') &&
        (involved || (qa && answeredForDelivery(task,user) && independent(task,user)))) tab = 5
      else if (task.state === '待测试' && qa && independent(task,user) && actionable) tab = 8
      if (!tab) continue
      const direction=incoming?(assist?.by||task.owner)+' 请我协助':'等待 '+task.helper+' 协助'
      const note=tab===3?[direction,task.reason].join(' · '):self&&assist?.resolvedAt&&['进行中','待返工'].includes(task.state)
        ?(assist.withdrawn?'已撤回协助':assist.resolvedBy+(assist.declined?' 无法协助':' 已回复'))+' · '+(assist.result||'可继续处理'):task.code||'未提交'
      const type=tab===3?(incoming?'待我协助':'我发出的'):task.direct?'需求交付':'开发任务'
      const meta=type==='开发任务'
        ? [task.id,task.end,req.version,task.author&&'创建人 '+task.author,tab!==1&&note,'所属需求 '+req.id+(req.title?' · '+req.title:'')]
        : [task.id,req.id,task.end,req.version,note]
      items.push({type,tab,req,task,id:task.id,title:task.title,state:task.state,owner:task.owner,end:task.end,
        updated:task.updated||req.updated,sub:meta.filter(Boolean).join('　')})
    }
  }
  const permit=(key:string)=>permits(user,key)
  for (const bug of data.bugs) {
    const {mine,retest}=bugRights(bug,user,me,index.latest.get('bug/'+bug.id),user.id,permit)
    if (!mine) continue
    const req=index.reqs.get(bug.req)
    items.push({type: retest ? '缺陷复测' : '缺陷修复', id: bug.id, blocking:!!bug.block, title: bug.title, state: bug.state, owner: bug.owner, route: 'bugs', req, end:index.tasks.get(bug.task)?.task.end,
      tab: retest ? 8 : 7, updated: bug.updated, sub: [bug.id, req?.version, bug.req, bug.task, bug.block ? '阻塞' : ''].filter(Boolean).join('　')})
  }
  if (pm&&permits(user,'decide')) {
    for (const p of data.proposals.filter(p => p.state === '待复盘')) {
      if(!reviewable({author:p.author,authorId:p.authorId},user,user))continue
      const req=index.reqs.get(p.req)
      items.push({type: req&&p.release?'提案复盘':'核对发布记录', tab: 9, id: p.id, title: p.title, state: p.state, owner: p.author, route: 'ideas', req, updated: p.updated, sub: [p.id, p.req].join('　')})
    }
    for (const {decision,req,ready,due} of pendingDecisions(data,user,Date.now(),index.latest,index.reqs)) {
      items.push({type:'产品决策',tab:11,id:decision.id,title:decision.title,state:decision.state,owner:decision.assignedName||decision.by,req,decision,
        updated:decision.time,sub:[decision.pinned&&'置顶',req.id,...decision.tasks||[],Number.isFinite(due)&&'截止 '+stamp(decision.dueAt),decision.informational?'开发可继续':'可解锁 '+ready+' 项'].filter(Boolean).join('　')})
    }
  }
  for(const m of data.maintenance){
    if(!ownMaintenance(data,user,m))continue
    items.push({type:'维护任务',route:'mine',id:m.id,tab:2,title:m.title,owner:m.owner,end:m.end,version:m.version,state:m.state,updated:m.updated,sub:[m.id,m.version,m.end].filter(Boolean).join('　')})
  }
  const managesAutomation=pm&&permits(user,'delegate')
  const ownAgents=managesAutomation?null:new Set(data.agents.filter(a=>a.issuedBy===user.id).map(a=>a.id))
  if(!managesAutomation&&!ownAgents?.size)return items
  for (const a of index.all) {
    const {run,tab,req,version,end}=a
    if(!tab||(ownAgents&&!ownAgents.has(run.agentId)))continue
    items.push({type:'Agent 运行',route:'agents',tab,id:run.id,title:run.title||run.workId,owner:a.agent,req,end,version,activity:a,
      state:a.state,updated:a.time,sub:activityText(a)})
  }
  return items
}
