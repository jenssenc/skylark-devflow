import {contributed,unchecked,withFallback} from './coverage.ts'
import {blockerIndex,dependencyLookup,taskSelection} from './blockers.ts'
import type {Entity, Person, Requirement, Task} from './model'

// Edges point from the prerequisite to every consumer. Keep resource matches
// separate, they are advisory and never change a hard dependency.
export function relations(tasks: Task[], selected: string) {
  const nodes = new Map(tasks.map(t => [t.id, t]))
  const incoming = new Map<string, string[]>()
  const outgoing = new Map<string, string[]>()
  for (const task of tasks) {
    const parents = [...new Set(task.dependsOn ?? [])]
    incoming.set(task.id, parents)
    for (const id of parents) {
      const children = outgoing.get(id) ?? []
      children.push(task.id)
      outgoing.set(id, children)
    }
  }
  const descend = (edges: Map<string, string[]>) => {
    const visited = new Set(edges.get(selected))
    for (const id of visited) for (const next of edges.get(id) ?? []) visited.add(next)
    return visited
  }
  const before = descend(incoming), after = descend(outgoing)
  const missing = [...before].filter(id => !nodes.has(id))
  const cycle = after.has(selected)
  after.delete(selected)
  before.delete(selected)
  const direct=new Set(incoming.get(selected))
  const children=new Set(outgoing.get(selected))
  return {before, after, missing, cycle,
    prerequisites: tasks.filter(t => direct.has(t.id)),
    dependents: tasks.filter(t => children.has(t.id)),
    // Only an existing submission can need another check. In-progress children
    // wait for their prerequisites but do not gain synthetic evidence.
    recheck: tasks.filter(t => after.has(t.id) && t.rounds?.length &&
      ['已完成','待测试','待联调'].includes(t.resumeState ?? t.state))}
}

export function executionHeld(run: Entity | undefined, member: string) {
  return !!run && (['运行中','已暂停','状态未知','已撤销'].includes(run.state) ||
    run.state === '已接管' && run.action === 'verify' && run.takenBy !== member)
}
export function independent(task: Task, user: Person) {
  return !task.verificationConflict && task.owner !== user.name && !contributed(task.rounds,user.name,user.id)
}
// A changed requirement replaces inherited terms. Additional commitments stay
// with the delivered build. Older rounds stored a single combined list.
export function reviewCriteria(r: Requirement, t: Task) {
  const d = t.rounds?.at(-1)
  const inherited = t.criteria?.length ? t.criteria : r.criteria ?? []
  return withFallback([...new Set<string>([...inherited, ...(d?.extraCriteria ?? d?.criteria ?? [])])])
}
export function evidenceGap(t: Task, scopeRevision = 1, req?:Requirement) {
  if(t.pendingImpact)return '待人工复核交付依据'
  const d = t.rounds?.at(-1)
  if (t.needsReview?.length) return '需复验 · ' + t.needsReview.join('、')
  if (t.state !== '已完成') return t.state
  if (!d || !d.code || !d.build || !d.evidence || d.code !== t.code || d.build !== t.build || d.evidence !== t.evidence) return '缺少当前构建的交付证据'
  if (!d.pass || !d.tester || !d.verdict || d.tester === t.owner || d.tester === d.by) return '缺少独立验证结论'
  const check = d.checks?.at(-1)
  if (!check?.pass || check.by !== d.tester || check.build !== d.build || check.scopeRevision !== scopeRevision) return '缺少当前范围与构建的独立验证'
  if(req){
    if(t.round!==d.round||d.feedback?.length||!d.by||check.verdict!==d.verdict)return '当前轮次验证依据不完整'
    const gaps=unchecked(t,reviewCriteria(req,t),scopeRevision,req.stage==='已上线')
    if(gaps.length)return '缺少当前依据的验证 · '+gaps.join('、')
  }
  return ''
}

function executionWait(run:Entity|undefined, task:Task, named:boolean, answeringParent:boolean, now:number) {
  if (!run) return ''
  if (run.state==='已撤销'||run.state==='状态未知') return '执行权'+run.state+'，待核对'
  if (run.state!=='运行中'&&run.state!=='已暂停') return ''
  // publicData also shows a live run as paused during a requirement-wide
  // question. Only that hold can clear without revising the task itself.
  const temporary=answeringParent&&!run.endedAt&&['需求已暂停','等待产品决定'].includes(run.reason)
  if (run.state==='已暂停'&&!temporary) return '执行权已暂停，待核对'
  if (!(Date.parse(run.expiresAt)>now)) return '执行权已到期，待核对成果'
  if (named||run.workRevision!==task.revision) return '任务修订变化，待核对执行权'
  return ''
}

// Calculate the union *after* all selected requests are answered. Multiple
// requests on one dependency must neither double count nor block each other.
export function decisionImpact(reqs: Requirement[], bugs: Entity[], decisions: Entity[],
  {latest,now=Date.now(),developers,blocks=blockerIndex(bugs),lookup=dependencyLookup(),select=taskSelection<Task>()}: {
    latest?:ReadonlyMap<string,Entity>,now?:number,developers?:ReadonlySet<string>,blocks?:ReturnType<typeof blockerIndex>,
    lookup?:ReturnType<typeof dependencyLookup>,select?:ReturnType<typeof taskSelection<Task>>
  }={}) {
  const answering = new Set(decisions.map(d => d.id))
  const named = new Set(decisions.flatMap(d=>d.tasks??[]))
  const rows = new Map<string, {req: Requirement, task: Task, reasons: string[]}>()
  const byId = new Map(reqs.map(req => [req.id, req]))
  for (const d of decisions) {
    if (d.informational) continue
    const req = byId.get(d.req)
    if (!req) continue
    const answeringParent = !!req.pendingDecisions?.some((id:string)=>answering.has(id))
    for (const task of select(req.tasks,d.tasks)) {
      if (!d.tasks?.length && task.state === '已完成') continue
      if (rows.has(task.id)) continue
      const reasons = new Set<string>()
      if (req.hold) reasons.add(req.hold.reason || req.hold.stage)
      if (task.helper) reasons.add('等待 ' + task.helper)
      if (task.decisionRestricted) reasons.add('自动执行已暂停或授权受限，需核对后接续')
      if (task.pendingImpact) reasons.add('待人工复核交付依据')
      const state=task.state==='待协助' ? task.resumeState??(task.owner?'进行中':'待领取') : task.state
      if (developers&&task.owner&&['待领取','进行中','待返工'].includes(state)&&!developers.has(task.owner)) {
        reasons.add('原负责人无法继续开发，待核对交接')
      }
      const wait=executionWait(latest?.get('task/'+task.id),task,named.has(task.id),answeringParent,now)
      if (wait) reasons.add(wait)
      for (const pending of [...(req.pendingDecisions ?? []), ...(task.pendingDecisions ?? [])]) {
        if (!answering.has(pending)) reasons.add(pending)
      }
      for (const id of task.dependsOn ?? []) {
        if (lookup(req.tasks,id)?.state!=='已完成') reasons.add(id)
      }
      for (const bug of blocks.forTask(req.id,task.id))reasons.add(bug.id)
      rows.set(task.id, {req, task, reasons:[...reasons]})
    }
  }
  return [...rows.values()]
}
