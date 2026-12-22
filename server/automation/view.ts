import type { Context } from '../core.ts'
import { candidates, inScope, lastRuns, liveReason, now, objects, reviewStatus, rights, running, workKey, type Candidate, type Row, type Work } from './queue.ts'

export function pick(row: Row, fields: string) {
  return Object.fromEntries(fields.split(' ').filter(k => Object.hasOwn(row,k)).map(k => [k,row[k]]))
}
const common = 'id title desc owner state revision updated'
const workFields = common + ' end criteria needsReview resources code build evidence preview environment risk repo round fix expect block priority req task verdict dueAt source key reportedBuild reportEvidence'
export function itemView(w: Work, visible?: Set<string>): Row {
  if (w.kind === 'requirement') return pick(w.item, common + ' version stage urgent tag ends criteria')
  const result = pick(w.item, workFields)
  if (w.kind === 'task') {
    result.req = w.req!.id
    if (w.item.assists) result.assists = w.item.assists.map((a:Row)=>pick(a,'by time helper reason result resolvedBy resolvedAt'))
    const deps: string[] = w.item.dependsOn ?? []
    result.dependsOn = deps.filter(id => visible?.has(id))
    result.hiddenDependencies = deps.length - result.dependsOn.length
  }
  if (w.item.rounds) result.rounds = w.item.rounds.map((r: Row) => ({
    ...pick(r, 'round code build fix evidence by time pass verdict tester testedAt environment preview expiresAt criteria repo risk path device reqRevision scopeRevision'),
    checks:r.checks?.map((c:Row)=>pick(c,'by time build pass verdict criteria scopeRevision')),
    feedback:r.feedback?.map((f:Row)=>pick(f,'reason build path device criterion region time')),
    invalidations:r.invalidations?.map((i:Row)=>pick(i,'reason criteria scopeRevision time')),
  }))
  return result
}
export function runView(run: Row) {
  return pick(run, 'id revision kind workId workRevision title action agentId agent issuedBy policyRevision round state ' +
    'startedAt updated heartbeatAt deadline expiresAt failures rejections workspace resources conflicts cost progress next ' +
    'reason risk endedAt takenBy checkedBy checkedAt retryAt autoAfter command outcome resultId milestones')
}
export function queueView(c: Candidate) {
  const { item, action, kind, reason, req } = c
  return { kind, action, id: item.id, title: item.title, revision: item.revision, state: kind === 'requirement' ? item.stage : item.state,
    version: req?.version ?? item.version ?? '', end: item.end ?? '', owner: item.owner ?? '', priority: c.priority,
    ...(req && kind !== 'requirement' ? {req: req.id} : {}), ...(c.autoAfter ? {autoAfter:c.autoAfter} : {}), claimable: !reason, reason }
}
export function overlaps(ctx: Context, resources: string[], visible?: Set<string>) {
  if (!resources.length) return []
  return ctx.data.runs.flatMap((run: Row) => {
    if (run.state !== running || !(Date.parse(run.expiresAt) > now(ctx))) return []
    const shared = resources.filter(label => run.resources?.includes(label))
    if (!shared.length) return []
    return [visible?.has(run.workId) ? { resources: shared, workId: run.workId, agent: run.agent } : { resources: shared }]
  })
}
export function decisionView(d: Row, tasks: Set<string>) {
  const ids = (d.tasks ?? (d.task ? [d.task] : [])) as string[]
  if (ids.some(id => !tasks.has(id))) return []
  return [pick(d, 'id req task tasks title options state answer reason revision time resolvedAt rationale against evidence resolutionEvidence review')]
}
// Called only on the API's detached snapshot. Expiry never frees the object for
// reassignment. Preserve the persisted revision for an explicit human check.
export function publicData(ctx: Context): void {
  const d: Row = ctx.data
  const agent = ctx.actor.kind === 'agent'
  const access = agent ? rights(ctx) : undefined
  const queue = agent ? candidates(ctx) : []
  const ids = new Set(queue.map(c => c.item.id))
  const reqIds = new Set(queue.flatMap(c => c.req ? [c.req.id] : []))
  const byWork = new Map([...objects(ctx)].map(w => [workKey(w.kind,w.item.id),w]))
  const latest = lastRuns(ctx)
  const runs = d.runs.flatMap((row: Row) => {
    const w = byWork.get(workKey(row.kind,row.workId))
    if (agent && (!w || !inScope(w,access!.rules) || row.agentId !== ctx.actor.id || !access!.capabilities.includes(row.action))) return []
    const r = runView(row)
    if (w && latest.get(workKey(row.kind,row.workId)) === row) Object.assign(r,reviewStatus(ctx,row,w.item))
    if (r.state === running) {
      const reason = w ? liveReason(ctx,row,w) : '工作项已移除，须核对成果'
      if (reason) {
        r.state = reason === '委托已失效' ? '已撤销' : Date.parse(r.expiresAt) <= now(ctx) ? '状态未知' : '已暂停'
        r.reason = reason
      }
    }
    return [r]
  })
  const agents = d.agents.map((a: Row) => pick(a, 'id name kind role capabilities issuedBy issuedByName expiresAt revokedAt createdAt clientMode lastSeen'))
  if (!agent || !access) {
    d.runs = runs
    d.agents = agents
    return
  }
  const { rules, capabilities } = access
  const me = { ...agents.find((a: Row) => a.id === ctx.actor.id), capabilities }
  const tasks = queue.filter(c => c.kind === 'task')
  function taskView(c: Candidate) {
    const deps = (c.req!.tasks as Row[]).filter(t => c.item.dependsOn?.includes(t.id) &&
      inScope({kind:'task',task:t,item:t,req:c.req},rules))
    const result = itemView(c, new Set(deps.map(t=>t.id)))
    result.dependencies = deps.map(t => pick(t,'id title owner state revision build evidence code'))
    return result
  }
  const requirements = d.requirements.filter((r: Row) => reqIds.has(r.id)).map((r: Row) => ({
    ...itemView({ item:r, kind:'requirement' }),
    tasks: tasks.filter(c => c.req?.id === r.id).map(taskView),
  }))
  const decisions = d.decisions.filter((q: Row) => reqIds.has(q.req)).flatMap((q: Row) => decisionView(q,ids))
  const decisionIds = new Set(decisions.map((row: Row) => row.id))
  const originals = new Map<string, Row>(d.decisions.map((row: Row) => [row.id, row]))
  for(const decision of decisions){
    const source = originals.get(decision.id)!
    for(const key of ['supersedes','supersededBy'])if(decisionIds.has(source[key]))decision[key] = source[key]
    if(source.supersededBy)decision.obsolete = true
  }
  const visibleActions = new Map(queue.map(c=>[workKey(c.kind,c.item.id),c.action]))
  const handoffs = d.handoffs.filter((h: Row) => h.action && visibleActions.get(workKey(h.kind,h.workId)) === h.action)
    .map((h: Row) => pick(h,'id runId workId workRevision round action kind by time summary next risk evidence reason'))
  const installs = d.installs.filter((i: Row) => i.state === '已安装' && i.userId === ctx.actor.id && i.projectId === ctx.projectId &&
    d.skills.some((s: Row) => s.id === i.skill && s.state !== '已下架' && s.version === i.version && s.scope === i.scope &&
      i.permissions?.length === s.permissions?.length && s.permissions?.every((permission:string)=>i.permissions.includes(permission))))
  const skills = d.skills.filter((s: Row) => installs.some((i: Row) => i.skill === s.id))
    .map((s: Row) => pick(s,'id name slug desc scope type version permissions'))
  const versionNames = new Set(requirements.map((r: Row) => r.version))
  const clean = {
    requirements, decisions, runs, handoffs, skills, queue: queue.map(queueView),
    members: [pick(me,'id name kind role')], agents: [me], policies: [{...rules, capabilities}],
    maintenance: queue.filter(c => c.kind === 'maintenance').map(c => itemView(c)),
    bugs: queue.filter(c => c.kind === 'bug').map(c => itemView(c)),
    versions: d.versions.filter((v: Row) => versionNames.has(v.name)).map((v: Row) => pick(v,'name state date revision')),
    installs: installs.map((i: Row) => pick(i,'skill version permissions state')),
    files: [], events: [], releases: [], proposals: [], skillTypes: [],
  }
  // Deny by default, including future root-level datasets and nested audit records.
  for (const k of Object.keys(d)) delete d[k]
  Object.assign(d, clean)
}
