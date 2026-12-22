import {executionHeld, independent} from './relations.ts'
import type { Entity, Actor as Person } from '../types'
export type { Entity, Actor as Person } from '../types'

// 只对当前项目的快照做投影。所有变更都要经过 client.act。
export const stages = ['待领取', '待完善', '进行中', '待协作', '待发起人确认', '受阻', '待讨论', '联调中', '待测试', '已验收', '已上线']
export const waiting = ['待完善', '待协作', '待发起人确认', '受阻', '待讨论']
export const ends = ['前端', '后端', '数据', '移动端', '设计']
export const tags = ['数据管理', '协作流程', '通知', '使用体验', '权限', '项目设置']
export const roles: Record<string, string> = { admin: '管理员', pm: '产品负责人', dev: '研发', qa: '测试', release: '发布负责人', member: '项目成员', agent: '外部 Agent' }
export const tabs = ['全部待办', '待我领取', '我进行中', '协助请求', '待我确认', '待我联调', '待我返工', '待我修复', '待我复测', '待我复盘', '我发起的', '等我决定', '委托中', '待接管']
export type Task = Entity & {
  title: string, desc: string, end: string, owner: string, state: string, updated?: string,
  helper?: string, reason?: string, dependsOn?: string[], resources?: string[], resourceUntil?: string, needsReview?: string[], criteria?: string[], pendingDecisions?: string[],
  rounds?: Record<string, any>[], code?: string, evidence?: string, build?: string
}
export type Requirement = Entity & {
  title: string, desc: string, author: string, owner: string, source: string, stage: string, state: string, version: string,
  urgent: boolean, tag: string, ends: string[], updated: string, tasks: Task[], criteria?: string[],
  comments: {id: string, by: string, body: string, time: string}[], logs: {by: string, action: string, time: string}[],
  reads?: Record<string, number>, unread: number
}
export type Snapshot = {
  requirements: Requirement[], members: Person[], versions: Entity[], proposals: Entity[], bugs: Entity[], decisions: Entity[],
  runs: Entity[], agents: Entity[], handoffs: Entity[], maintenance: Entity[], events: Entity[], releases: Entity[]
}
export function unique(values: string[]) { return [...new Set(values.filter(Boolean))] }
export function lines(s = '') { return unique(s.split(/\r?\n/).map(s => s.trim())) }
export const ref = (item: Entity) => ({id: item.id, revision: item.revision})
export const isPM = (actor: Person) => actor.kind === 'human' && ['pm', 'admin'].includes(actor.role)
export const canDevelop = (actor: Person) => ['dev', 'admin'].includes(actor.role)
export const canTest = (actor: Person) => ['qa', 'admin'].includes(actor.role)
export const canPlan = (actor: Person, r: Requirement) => isPM(actor) || r.owner === actor.name
export const scheduled = (r: Requirement) => !!r.version && r.state === '已排期'
export const closed = (r: Requirement) => ['已验收', '已上线'].includes(r.stage)
export const completed = (r: Requirement) => r.tasks.filter(t => t.state === '已完成').length
export const due = (r: Requirement) => r.tasks.length ? '任务完成 ' + completed(r) + ' / ' + r.tasks.length : '未拆任务'
export const totals = (rows: Requirement[]) => {
  const counts = [0, 0, 0, 0, 0]
  for (const r of rows) counts[r.stage === '待领取' ? 0 : r.stage === '待测试' ? 2 : r.stage === '已验收' ? 3 : r.stage === '已上线' ? 4 : 1]++
  return counts
}
export function normalize(items: any[], user: Person): Requirement[] {
  return items.map(r => {
    const tasks: Task[] = r.tasks ?? []
    const comments: Requirement['comments'] = r.comments ?? []
    const read = Math.max(0, r.reads?.[user.id] ?? 0)
    return {...r, tasks, comments, logs: r.logs ?? [], ends: unique([...(r.ends ?? []), ...tasks.map(t => t.end)]),
      unread: comments.slice(read).filter(c => c.by !== user.name).length}
  })
}
export type Filters = Partial<{ q: string, end: string, tag: string, owner: string, by: string, status: string, hot: boolean, unread: boolean, version: string }>
export function hit(s = '', ...terms: unknown[]) { return terms.join(' ').toLowerCase().includes(s.trim().toLowerCase()) }
export function matched(rows: Requirement[], f: Filters) {
  return rows.filter(r => hit(f.q, r.id, r.title, r.author, r.owner, ...r.tasks.flatMap(t => [t.id, t.title, t.owner]))
    && (!f.end || r.ends.includes(f.end)) && (!f.tag || f.tag === r.tag) && (!f.by || f.by === r.author)
    && (!f.owner || f.owner === (r.owner || '未指派') || r.tasks.some(t => t.owner === f.owner))
    && (!f.status || f.status === r.state || f.status === r.stage) && (!f.hot || r.urgent) && (!f.unread || r.unread))
}
export function selectVersion(versions: Entity[], name?: string) {
  return versions.find(v => v.name === name) ?? versions.find(v => v.state === '进行中') ?? versions[0]
}
export function selectItem(rows: Requirement[], id: string) {
  const req = rows.find(r => r.id === id || r.tasks.some(t => t.id === id))
  return { req, task: req?.tasks.find(t => t.id === id) }
}
export function blockers(r: Requirement, bugs: Entity[]) {
  return bugs.filter(b => b.block && !['已关闭', '已撤销'].includes(b.state)
    && ((!b.req && !b.task) || b.req === r.id || r.tasks.some(t => t.id === b.task)))
}
export function dependencies(r: Requirement, t: Task) {
  return (t.dependsOn ?? []).filter(id => !r.tasks.some(s => s.id === id && s.state === '已完成'))
}
export function overlaps(reqs: Requirement[], id: string, resources: string[]) {
  const wanted = new Set(resources.map(r => r.trim().toLowerCase()))
  return reqs.filter(r => scheduled(r) && !closed(r)).flatMap(r => r.tasks.filter(t => t.id !== id && t.owner && t.state !== '已完成' && (!t.resourceUntil || Date.parse(t.resourceUntil)>Date.now()))
    .map(t => ({task: t, common: (t.resources ?? []).filter(s => wanted.has(s.trim().toLowerCase()))})).filter(x => x.common.length))
}
export function previewURL(text: unknown) {
  if (typeof text !== 'string') return ''
  try {
    const url = new URL(text)
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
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
  updated?: string, req?: Requirement, task?: Task, decision?: Entity, route?: string, version?: string, end?: string
}
export function inTab(item: QueueItem, tab: number) { return tab === 0 ? item.tab !== 10 : item.tab === tab }
export function filterQueue(rows: QueueItem[], f: Filters) {
  return rows.filter(x => hit(f.q, x.id, x.title, x.sub, x.owner, x.req?.title, x.req?.id)
    && (!f.hot || x.req?.urgent) && (!f.owner || f.owner === (x.owner || '未指派'))
    && (!f.version || (x.version ?? x.req?.version) === f.version) && (!f.end || (x.end ? x.end === f.end : x.req?.ends.includes(f.end))))
}
export function queue(data: Snapshot, user: Person): QueueItem[] {
  const items: QueueItem[] = []
  const pm = isPM(user), dev = canDevelop(user), qa = canTest(user), me = user.name
  const frozen = ['已暂停', '状态未知', '已撤销']
  const latest = new Map(data.runs.map(run => [run.workId, run]))
  const held = (id: string) => executionHeld(latest.get(id),me)
  for (const req of data.requirements) {
    const own = req.owner === me, mine = req.author === me
    const add = (tab: number, type = '需求') => items.push({type, req, tab, id: req.id, title: req.title,
      owner: req.owner, updated: req.updated, state: scheduled(req) ? req.stage : req.state, sub: [req.id, req.version || '未排期', due(req)].join('　')})
    if (mine) add(10)
    if (!scheduled(req) || closed(req)) continue
    if (req.hold?.owner === me || req.stage === '待发起人确认' && mine && !req.pendingDecisions?.length && !req.hold) add(4)
    else if (req.stage === '待领取' && (pm || dev) && (own || !req.owner) && !held(req.id)) add(1)
    else if (pm && !req.hold && !req.pendingDecisions?.length && req.tasks.length && completed(req) === req.tasks.length) add(4, '产品验收')
    else if (own && !held(req.id)) add(2)
    for (const task of req.tasks) {
      const self = task.owner === me
      const actionable = !held(task.id) && !req.hold && !req.pendingDecisions?.length && !task.pendingDecisions?.length && !task.helper && !dependencies(req, task).length
      let tab = 0
      if (task.state === '待领取' && dev && (!task.owner || self) && actionable) tab = 1
      else if (task.state === '待协助' && (task.helper === me || self)) tab = 3
      else if (self && task.state === '进行中') tab = 2
      else if (self && task.state === '待返工') tab = 6
      else if (task.state === '待联调' && actionable && (self || qa || own || pm)) tab = 5
      else if (task.state === '待测试' && qa && independent(task,user) && actionable) tab = 8
      if (tab) items.push({type: '开发任务', tab, req, task, id: task.id, title: task.title, state: task.state, owner: task.owner, end: task.end,
        updated: task.updated || req.updated, sub: [task.id, req.id, task.end, req.version, task.code || '未提交'].filter(Boolean).join('　')})
    }
  }
  for (const bug of data.bugs) {
    const req = data.requirements.find(r => r.id === bug.req)
    const retest = bug.state === '待复测' && bug.owner !== me && bug.rounds?.at(-1)?.by !== me && bug.rounds?.at(-1)?.byId !== user.id && (qa || bug.author === me)
    const fix = bug.state === '待领取' ? dev && (!bug.owner || bug.owner===me) : bug.owner === me && ['修复中', '复测驳回'].includes(bug.state)
    if ((!retest && !fix) || held(bug.id)) continue
    items.push({type: retest ? '缺陷复测' : '缺陷修复', id: bug.id, title: bug.title, state: bug.state, owner: bug.owner, route: 'bugs', req,
      tab: retest ? 8 : 7, updated: bug.updated, sub: [bug.id, req?.version, bug.req, bug.task, bug.block ? '阻塞' : ''].filter(Boolean).join('　')})
  }
  if (pm) {
    for (const p of data.proposals.filter(p => p.state === '待复盘')) {
      const req = data.requirements.find(r => r.id === p.req)
      items.push({type: '提案复盘', tab: 9, id: p.id, title: p.title, state: p.state, owner: p.author, route: 'ideas', req, updated: p.updated, sub: [p.id, p.req].join('　')})
    }
    for (const decision of data.decisions.filter(d => d.state === '待决策').sort((a,b) => (a.dueAt || '∞').localeCompare(b.dueAt || '∞') || (a.time || '').localeCompare(b.time || ''))) {
      const req = data.requirements.find(r => r.id === decision.req)
      if (req) items.push({type: '产品决策', tab: 11, id: decision.id, title: decision.title, state: decision.state, owner: decision.by, req, decision,
        updated: decision.time, sub: [req.id, ...(decision.tasks || []), decision.dueAt && '截止 ' + stamp(decision.dueAt)].filter(Boolean).join('　')})
    }
  }
  for(const m of data.maintenance){
    if(m.state!=='进行中'||m.owner!==me)continue
    items.push({type:'维护任务',route:'agents',id:m.id,tab:2,title:m.title,owner:m.owner,end:m.end,version:m.version,state:m.state,updated:m.updated,sub:[m.id,m.version,m.end].filter(Boolean).join('　')})
  }
  for (const run of latest.values()) {
    if (run.state !== '运行中' && !frozen.includes(run.state) && !(run.state==='已失败'&&!run.retryAt)) continue
    if (!pm && ![user.id, me].includes(run.issuedBy)) continue
    const {req, task} = selectItem(data.requirements, run.workId)
    items.push({type: 'Agent 运行', route: 'agents', tab: run.state === '运行中' ? 12 : 13, id: run.id, title: run.title || run.workId,
      owner: run.agent, req, end: task?.end, state: run.state, updated: run.updated, sub: [run.workId, run.progress || run.reason, run.next].filter(Boolean).join('　')})
  }
  return items
}
