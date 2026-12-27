import type { Context } from '../core.ts'
import { orderReadiness, orderSummary } from './autonomy.ts'
import { baseSkills, projectSkillTypes, skillView } from '../base-skills.ts'
import { candidates, candidatesFor, inScope, lastRuns, liveReason, manager, now, objects, policy, reviewStatus, rights, running, workKey, type Candidate, type Row, type Work } from './queue.ts'
import { knowledgeIntro, knowledgeView } from '../knowledge.ts'
import { permits, policyForWork } from './limits.ts'
import { ownsMaintenance, schedule } from './maintenance.ts'
import { actions } from './contract.ts'
import {agentMentions,sentMentionReceipt} from './mentions.ts'
import { assignedDecisions, currentDecision, taskPage, watchList, watchScopes, workDetail, type WorkQuery } from './task-list.ts'
import { autoAttached, recentObservations } from './skill-match.ts'

const projections=new Map<string,string[]>()
export function pick(row: Row, fields: string) {
  let keys=projections.get(fields)
  if(!keys){
    keys=fields.split(' ')
    if(projections.size<128)projections.set(fields,keys)
  }
  const selected:Row={}
  for(const key of keys)if(Object.hasOwn(row,key))selected[key]=row[key]
  return selected
}
// Keep the record tied to this work item. An issue grant never exposes
// unrelated scenarios, other tasks, identities or project-wide notes.
export function scenarioView(req:Row|undefined,item:Row,kind:string){
  if(kind!=='task'&&kind!=='bug')return []
  const ids=kind==='bug'?new Set([item.scenario,...(item.observations??[]).map((o:Row)=>o.scenario)]):null
  return (req?.scenarios??[]).filter((s:Row)=>ids?ids.has(s.id)&&s.task===item.task:s.task===item.id).slice(-5)
    .map((s:Row)=>({...pick(s,'id task code build round scopeRevision criterion path device'),steps:s.steps.map((step:Row)=>pick(step,'action label'))}))
}
export function reproductionView(bug:Row){
  const observations=recentObservations(bug).map(o=>pick(o,'time build detail scenario media'))
  return observations?.length?{observations}:{}
}
const common = 'id title desc owner state revision updated'
const workFields = common + ' end criteria needsReview resources code build evidence preview environment risk repo round fix expect block priority req task verdict dueAt source key reportedBuild reportEvidence ruleId occurrence version media'
const basisView = (entries?:Row[]) => entries?.map(entry=>pick(entry,'criterion code build api schema environment'))
export function itemView(w: Work, visible?: Set<string>): Row {
  if (w.kind === 'requirement') return pick(w.item, common + ' version stage urgent tag ends criteria expectedTestDate testSubmittedAt')
  const result = pick(w.item, workFields)
  const scenes=scenarioView(w.req,w.item,w.kind)
  if(scenes.length)result.scenarios=scenes
  if(w.kind==='bug')Object.assign(result,reproductionView(w.item))
  if (w.kind === 'task') {
    result.req = w.req!.id
    if(w.item.signals?.length)result.signals=w.item.signals.slice(-20).map((s:Row)=>pick(s,'by time revision event'))
    Object.assign(result,pick(w.item,'worktree resourceUntil'))
    if (w.item.pendingImpact) result.pendingImpact = pick(w.item.pendingImpact,'kind from to reason by time')
    if (w.item.assists) result.assists = w.item.assists.map((a:Row)=>pick(a,'by time helper reason result resolvedBy resolvedAt'))
    const deps: string[] = w.item.dependsOn ?? []
    result.dependsOn = deps.filter(id => visible?.has(id))
    result.hiddenDependencies = deps.length - result.dependsOn.length
  }
  if (w.item.rounds) result.rounds = w.item.rounds.map((r: Row) => ({
    ...pick(r, 'round code build fix evidence by time pass verdict tester testedAt environment preview expiresAt criteria repo risk path device reqRevision scopeRevision media retestMedia'),
    ...pick(r, 'api schema'),
    basis:basisView(r.basis),
    changes:r.changes?.map((c:Row)=>pick(c,'by time kind from to reason criteria state')),
    checks:r.checks?.map((c:Row)=>({...pick(c,'by time build pass verdict criteria scopeRevision'),basis:basisView(c.basis)})),
    feedback:r.feedback?.map((f:Row)=>pick(f,'reason build path device criterion region time')),
    invalidations:r.invalidations?.map((i:Row)=>pick(i,'reason criteria scopeRevision time')),
  }))
  return result
}
export function runView(run: Row) {
  return pick(run, 'orderId step category manifest id revision kind workId workRevision title action agentId agent issuedBy policyRevision round state ' +
    'startedAt updated heartbeatAt deadline expiresAt failures rejections workspace resources conflicts cost costUnit maxCost progress next ' +
    'reason risk endedAt takenBy checkedBy checkedAt retryAt autoAfter command outcome resultId milestones automatic limits report')
}
export function queueView(c: Candidate) {
  const { item, action, kind, reason, req } = c
  return { kind, action, id: item.id, title: item.title, revision: item.revision, state: kind === 'requirement' ? item.stage : item.state,
    version: req?.version ?? item.version ?? '', end: c.task?.end ?? item.end ?? '', owner: item.owner ?? '', priority: c.priority,
    ...(req && kind !== 'requirement' ? {req: req.id} : {}), ...(c.autoAfter ? {autoAfter:c.autoAfter} : {}),
    mode:c.rules.mode,paused:c.rules.paused,maxMinutes:c.rules.maxMinutes,maxRetries:c.rules.maxRetries,leaseSeconds:c.rules.leaseSeconds,
    maxCost:c.rules.maxCost,costUnit:c.rules.costUnit,
    ...(c.eligibleCount!==undefined ? {eligibleCount:c.eligibleCount} : {}),claimable: !reason,reason:reason || c.availability || '' }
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
  return [pick(d, 'id req task tasks informational title options state answer reason revision time resolvedAt rationale against evidence resolutionEvidence review')]
}
// Completed prerequisites no longer appear in the queue. Apply the same
// effective item policy when rebuilding their visibility from the parent.
export function visibleDependencies(ctx:Context, w:Work, access:ReturnType<typeof rights>, resolve:ReturnType<typeof policyForWork>, indexes?:WeakMap<Row[], Map<string,number>>) {
  if (w.kind!=='task' || !w.item.dependsOn?.length) return [] as Row[]
  const tasks:Row[]=w.req!.tasks
  const requested=new Set<string>(w.item.dependsOn)
  let positions=indexes?.get(tasks)
  if(indexes && !positions){
    positions=new Map()
    for(const [position,task] of tasks.entries())positions.set(task.id,position)
    indexes.set(tasks,positions)
  }
  const parents=positions && positions.size===tasks.length && requested.size<tasks.length
    ? [...requested].map(id=>positions.get(id)).filter(position=>position!==undefined)
      .sort((left,right)=>left-right).map(position=>tasks[position])
    : tasks.filter(task=>requested.has(task.id))
  return parents.filter(t => {
    const work:Work={kind:'task',task:t,item:t,req:w.req}
    const limits=resolve(work)
    return inScope(work,limits) && (['read','develop','verify'] as const).some(action=>
      access.capabilities.includes(action) && permits(limits,ctx.actor.id,action))
  })
}
function agentInstalls(ctx:Context) {
  const {installs,skills}=ctx.data
  const current=now(ctx)
  return installs.filter(install=>install.state==='已安装' && install.kind==='agent' && install.userId===ctx.actor.id && install.projectId===ctx.projectId &&
    (!install.expiresAt || Date.parse(install.expiresAt)>current) && (!install.maxUses || (install.uses?.length ?? 0)<install.maxUses) &&
    skills.some(skill=>skill.id===install.skill && skill.state!=='已下架' && skill.version===install.version && skill.scope===install.scope &&
      install.permissions?.length===skill.permissions?.length && skill.permissions?.every((permission:string)=>install.permissions.includes(permission))))
}

const skillFields='id name slug desc scope type version permissions instructions triggers workRole builtin'

export function installedGuides(ctx:Context) {
  const ids=new Set(agentInstalls(ctx).map(i=>i.skill))
  return ctx.data.skills.filter(s=>s.scope==='项目' && autoAttached(s) && ids.has(s.id)).map(s=>pick(s,skillFields))
}

export function toolData(ctx:Context,steps?:string[]) {
  const {rules,capabilities}=rights(ctx)
  const installed=new Set(agentInstalls(ctx).map(install=>install.skill))
  return {
    agents:[{id:ctx.actor.id,capabilities}],
    policies:[{mode:rules.mode,paused:rules.paused,...(steps?.length && rules.mode==='auto' && !rules.paused && {steps})}],
    skills:ctx.data.skills.filter(skill=>installed.has(skill.id)).map(skill=>pick(skill,'id version')),
  }
}

function relatedItems(data:Context['data'], target:WorkQuery) {
  const {kind,id}=target
  const issue=kind==='bug' ? data.bugs.find(bug=>bug.id===id) : undefined
  const parent=kind==='task' ? data.requirements.find(req=>req.tasks?.some((task:Row)=>task.id===id))
    : kind==='requirement' || issue?.req ? data.requirements.find(req=>req.id===(issue?.req ?? id)) : undefined
  if(issue?.task && !parent?.tasks?.some((task:Row)=>task.id===issue.task))return data
  return {...data,
    requirements:parent ? [parent] : [],
    bugs:parent ? data.bugs.filter(bug=>bug.req===parent.id) : issue ? [issue] : [],
    maintenance:kind==='maintenance' ? data.maintenance.filter(item=>item.id===id) : [],
  }
}

// Called only on the API's detached snapshot. Expiry never frees the object for
// reassignment. Preserve the persisted revision for an explicit human check.
export function publicData(ctx: Context, view:'full'|'list'|'inbox'|'context'|'brief'|'overview'='full',target?:WorkQuery): void {
  const d: Row = ctx.data
  const agent = ctx.actor.kind === 'agent'
  const listOnly=view==='list'
  const contextOnly=view==='context'||view==='brief'||view==='overview'
  const includeRuns=view==='full'||view==='overview'
  const access = agent ? rights(ctx) : undefined
  const resolve = policyForWork(ctx,access?.rules ?? policy(ctx))
  const schedules = manager(ctx) ? schedule(ctx) : []
  const source=target ? relatedItems(ctx.data,target) : ctx.data
  const workItems=[...objects({...ctx,data:source})]
  const queue=candidatesFor(ctx,schedules.length ? [...workItems,...schedules.map(entry=>entry.work)] : workItems)
  const ids = new Set<string>()
  const readableReqIds = new Set<string>()
  const readableTaskIds = new Set<string>()
  const readableBugIds = new Set<string>()
  if(agent)for(const candidate of queue){
    ids.add(candidate.item.id)
    if(candidate.req)readableReqIds.add(candidate.req.id)
    if(candidate.kind==='task')readableTaskIds.add(candidate.item.id)
    if(candidate.kind==='bug')readableBugIds.add(candidate.item.id)
  }
  const byWork = new Map<string,Work>()
  if(agent||d.runs.length)for(const work of workItems)byWork.set(workKey(work.kind,work.item.id),work)
  function linkedBug(item:Row):Work {
    const req=byWork.get(workKey('requirement',item.req))?.item
    const linked=byWork.get(workKey('task',item.task))
    return {kind:'bug',item,req,task:req&&linked?.req===req?linked.item:undefined}
  }
  const latest = includeRuns ? lastRuns(ctx) : undefined
  const parentId=target && byWork.get(workKey(target.kind,target.id))?.req?.id
  const pmCaps = access ? (['request', 'schedule', 'accept'] as const).filter(c => access.capabilities.includes(c)) : []
  const hasPmReq = pmCaps.length > 0
  const canPmReadWork = (w: Work) => {
    if (!hasPmReq || w.kind === 'maintenance') return false
    if (w.req?.version && access!.rules.versions.length && !access!.rules.versions.includes(w.req.version)) return false
    const effective = resolve(w)
    return pmCaps.some(cap => permits(effective, ctx.actor.id, cap))
  }
  const pmRunFields = 'id revision kind workId workRevision title action agentId agent state round startedAt updated heartbeatAt expiresAt endedAt progress next risk reason outcome failures rejections'
  const runs = !includeRuns ? [] : d.runs.flatMap((row: Row) => {
    const w = byWork.get(workKey(row.kind,row.workId))
    if(target && !(target.kind===row.kind && target.id===row.workId) &&
      !(target.kind==='requirement' && row.kind==='task' && w?.req?.id===target.id))return []
    let pmSummary = false
    if (access) {
      const own = !!w && inScope(w,access.rules) && row.agentId === ctx.actor.id &&
        access.capabilities.includes(row.action) && permits(resolve(w),ctx.actor.id,row.action)
      if (!own) {
        if (!w || !canPmReadWork(w)) return []
        pmSummary = true
      }
    }
    const r = pmSummary ? pick(row, pmRunFields) : runView(row)
    if (agent && !pmSummary && r.conflicts) r.conflicts=r.conflicts.map((c:Row)=>ids.has(c.workId) ? c : {resources:c.resources})
    if (w && latest?.get(workKey(row.kind,row.workId)) === row) Object.assign(r,reviewStatus(ctx,row,w.item))
    if (r.state === running) {
      const reason = w ? liveReason(ctx,row,w,resolve(w)) : '工作项已移除，须核对成果'
      if (reason) {
        r.state = reason === '委托已失效' ? '已撤销' : Date.parse(r.expiresAt) <= now(ctx) ? '状态未知' : '已暂停'
        r.reason = reason
      }
    }
    return [r]
  })
  const agents = d.agents.map((a: Row) => pick(a, 'id name kind role capabilities issuedBy issuedByName expiresAt revokedAt createdAt rotatedAt clientMode lastSeen memory knowledge'))
  if (!agent || !access) {
    if(manager(ctx) && policy(ctx).mode==='auto' && !policy(ctx).paused)d.executionReadiness=orderReadiness(ctx)
    for(const req of d.requirements)if(req.autonomy){
      const {state,verified,...details}=orderSummary(ctx,req,queue)
      req.executionSummary=manager(ctx)?{state,verified,...details}:{state,verified,missing:[],uncovered:[]}
      // Raw approval, older links and underlying assignment metadata stay server-side.
      delete req.autonomy
    }
    d.knowledge=knowledgeView(ctx)
    d.skills = d.skills.map(skillView)
    d.skillTypes = projectSkillTypes(d.skillTypes,d.skills)
    if (!manager(ctx)) {
      // Keep the project board's execution status and assignment checks, plus full
      // management details for agents personally issued by the current user,
      // without exposing project-level automation rules or other people's maintenance.
      d.maintenance=d.maintenance.filter((m:Row)=>ownsMaintenance(ctx,m))
      const mine=new Set(d.maintenance.map((m:Row)=>m.id))
      const ownAgents=new Set(d.agents.filter((a:Row)=>a.issuedBy===ctx.actor.id).map((a:Row)=>a.id))
      const visible=(r:Row)=>r.kind!=='maintenance' || mine.has(r.workId) || ownAgents.has(r.agentId)
      d.policies=[]
      d.itemPolicies=[]
      d.maintenanceRules=[]
      d.automationQueue=queue.filter(c=>c.kind!=='maintenance' || mine.has(c.item.id))
        .map(c=>pick(queueView(c),'kind id reason claimable'))
      d.runs=runs.filter(visible).map((r:Row)=>{
        const {limits,maxCost,policyRevision,...activity}=r
        return activity
      })
      d.handoffs=d.handoffs.filter(visible)
      d.agents=agents.map((a:Row)=>a.issuedBy===ctx.actor.id
        ? a
        : pick(a,'id name kind role capabilities issuedBy issuedByName expiresAt revokedAt'))
      return
    }
    const pending=new Map(queue.filter(c=>c.rule).map(c=>[c.item.id,queueView(c)]))
    d.maintenanceRules=schedules.map(({rule,reason})=>({...rule,queueReason:reason ||
      (pending.get(rule.id)?.mode==='mixed' ? '周期维护需启用全自动模式' : pending.get(rule.id)?.reason || '等待执行端领取')}))
    d.itemPolicies ??= []
    d.automationQueue=queue.filter(c=>!c.rule).map(queueView)
    d.runs = runs
    d.agents = agents
    return
  }
  const { rules, capabilities } = access
  const me = { ...agents.find((a: Row) => a.id === ctx.actor.id), capabilities }
  const hasProposalRead = capabilities.includes('propose')
  const readCaps = (['read', 'report'] as const).filter(c => capabilities.includes(c))
  const hasAction = (['plan', 'develop', 'fix', 'verify', 'maintain'] as const).some(c => capabilities.includes(c))
  const canReadWork = (w: Work) => {
    if (!readCaps.length) return false
    const effective = resolve(w)
    if (!inScope(w, effective)) return false
    return readCaps.some(cap => permits(effective, ctx.actor.id, cap))
  }
  const canPmReadReq = (r: Row) => {
    if (!hasPmReq) return false
    if (r.version && rules.versions.length && !rules.versions.includes(r.version)) return false
    const effective = resolve({ kind: 'requirement', item: r, req: r })
    return pmCaps.some(cap => permits(effective, ctx.actor.id, cap))
  }
  if (hasPmReq) {
    for (const r of source.requirements) {
      if (!canPmReadReq(r)) continue
      readableReqIds.add(r.id)
      for (const t of r.tasks ?? []) {
        if (hasAction && t.state === '已完成' && !['待测试', '已验收', '已上线'].includes(r.stage)) continue
        readableTaskIds.add(t.id)
      }
    }
    for (const b of source.bugs) {
      if (!b.req || readableReqIds.has(b.req)) readableBugIds.add(b.id)
    }
  }
  if (readCaps.length) {
    for (const r of source.requirements) {
      if (r.state !== '已排期' || !r.version || ['已验收', '已上线'].includes(r.stage)) continue
      const reqWork: Work = { kind: 'requirement', item: r, req: r }
      if (canReadWork(reqWork)) readableReqIds.add(r.id)
      for (const t of r.tasks ?? []) {
        if (hasAction && t.state === '已完成') continue
        const taskWork: Work = { kind: 'task', item: t, req: r, task: t }
        if (canReadWork(taskWork)) {
          readableTaskIds.add(t.id)
          readableReqIds.add(r.id)
        }
      }
    }
    for (const b of source.bugs) {
      if (hasAction && ['已关闭', '已撤销'].includes(b.state)) continue
      const work=linkedBug(b)
      if (canReadWork(work)) {
        readableBugIds.add(b.id)
        if (work.req) readableReqIds.add(work.req.id)
      }
    }
  }
  const visibleIds = new Set<string>([...ids, ...readableReqIds, ...readableTaskIds, ...readableBugIds])
  // A parent may only be visible as context for a child. Only a direct read
  // grant can add non-queue items to alerts, and inherited pauses still apply.
  function readableItem(w: Work, visible?: Set<string>) {
    const item = listOnly ? pick(w.item,'id title owner state stage revision version end req') : itemView(w,visible)
    const effective = resolve(w)
    if(!listOnly && w.kind==='requirement' && hasPmReq && !effective.paused && canPmReadReq(w.item)){
      item.reviewStep=capabilities.includes('accept') && permits(effective,ctx.actor.id,'accept') &&
        ['待测试','已验收'].includes(w.item.stage) ? 'accept' : 'review'
    }
    if (!effective.paused && inScope(w,effective) &&
        [...readCaps,...pmCaps].some(cap=>permits(effective,ctx.actor.id,cap))) item.watchable=true
    return item
  }
  const dependencyIndexes=new WeakMap<Row[], Map<string,number>>()
  function taskView(w: Work) {
    if(listOnly)return readableItem(w)
    const deps = visibleDependencies(ctx, w, access!, resolve, dependencyIndexes)
    const result = readableItem(w, new Set(deps.map(t => t.id)))
    result.dependencies = deps.map(t => pick(t, 'id title owner state revision build evidence code'))
    return result
  }
  const readableRequirements=source.requirements.filter((req:Row)=>(!target || req.id===parentId) && readableReqIds.has(req.id))
  const messages=!target||target.kind==='requirement'?agentMentions(ctx,readableRequirements,queue,!!target):[]
  if(view==='inbox'){
    const allowed=new Set(readableRequirements.filter(req=>!resolve({kind:'requirement',item:req,req}).paused).map(req=>req.id))
    const decisions=capabilities.some(cap=>['plan','develop','fix','verify'].includes(cap))?d.decisions.filter((decision:Row)=>{
      const addressed=(notice:Row)=>notice.actorId===ctx.actor.id&&notice.revision===decision.revision
      return allowed.has(decision.req)&&currentDecision(decision)&&decision.notices?.some(addressed)&&
        !decision.receipts?.some(addressed)&&decisionView(decision,visibleIds).length>0
    }).map((decision:Row)=>pick(decision,'id req revision')):[]
    const items=queue.filter(entry=>entry.item.owner===ctx.actor.name&&!entry.rules.paused)
      .map(entry=>pick(queueView(entry),'kind id state action mode claimable'))
    const tools=toolData(ctx)
    for(const key of Object.keys(d))delete d[key]
    Object.assign(d,{agents:tools.agents,policies:tools.policies,inbox:{mentions:messages,decisions,items}})
    return
  }
  const mentions=messages.length?{mentions:messages}:{}
  const requirements = contextOnly ? [] : readableRequirements.map((r: Row) => ({
    ...readableItem({ item: r, kind: 'requirement', req:r }),
    ...(hasPmReq && !listOnly ? pick(r, 'source author authorId reason baseline design acceptance') : {}),
    tasks: (r.tasks ?? []).filter((t: Row) => readableTaskIds.has(t.id) &&
      (!target || target.kind==='requirement' || (target.kind==='task' && target.id===t.id)))
      .map((t: Row) => taskView({ kind: 'task', item: t, req: r, task: t })),
  }))
  const bugs=contextOnly ? [] : source.bugs.filter((bug:Row)=>readableBugIds.has(bug.id) &&
    (!target || (target.kind==='bug' && target.id===bug.id))).map((bug:Row)=>readableItem(linkedBug(bug)))
  if(listOnly){
    for(const key of Object.keys(d))delete d[key]
    Object.assign(d,{...mentions,requirements,bugs,queue:queue.map(queueView),policies:[{paused:rules.paused}]})
    return
  }
  const decisions = d.decisions.filter((q: Row) => readableReqIds.has(q.req)).flatMap((q: Row) => decisionView(q, visibleIds))
  const decisionIds = new Set(decisions.map((row: Row) => row.id))
  const originals = new Map<string, Row>(d.decisions.map((row: Row) => [row.id, row]))
  for(const decision of decisions){
    const source = originals.get(decision.id)!
    const receipt = source.receipts?.find((r:Row)=>r.actorId===ctx.actor.id && r.revision===source.revision)
    if (receipt?.time) decision.acknowledgedAt=receipt.time
    for(const key of ['supersedes','supersededBy'])if(decisionIds.has(source[key]))decision[key] = source[key]
    if(source.supersededBy)decision.obsolete = true
  }
  const installs = agentInstalls(ctx)
  const installed = new Set(installs.map(install=>install.skill))
  const skills = d.skills.filter((skill:Row)=>installed.has(skill.id))
    .map((skill:Row)=>pick(skillView(skill),contextOnly?'id name version':skillFields))
  const versionNames = new Set(readableRequirements.map((r: Row) => r.version))
  const versions = d.versions
    .filter((v: Row) => hasPmReq ? (!rules.versions.length || rules.versions.includes(v.name)) : versionNames.has(v.name))
    .map((v: Row) => pick(v,'name state date revision'))
  const members = capabilities.includes('schedule')
    ? d.members.filter((m: Row) => !m.disabled && !m.example).map((m: Row) => pick(m,'id name kind role'))
    : [pick(me,'id name kind role')]
  const intro=knowledgeIntro(ctx,access.agent)
  const context={...mentions,members,agents:[me],policies:[{...rules,capabilities}],skills,versions,...(intro&&{knowledgeIntro:intro})}
  if(contextOnly){
    const owned=decisions.length ? queue.filter(candidate=>candidate.item.owner===ctx.actor.name &&
      (candidate.action==='plan'||candidate.action==='develop') && candidate.rules.mode==='auto' && !candidate.rules.paused)
      .map(candidate=>pick(queueView(candidate),'id req action owner mode paused')) : []
    const pending=assignedDecisions({queue:owned,decisions},ctx.actor.name,capabilities)
    const relevant=new Set(pending.map((decision:Row)=>decision.req))
    for(const key of Object.keys(d))delete d[key]
    Object.assign(d,context,{decisions:pending,queue:owned.filter(item=>relevant.has(item.req??item.id))})
    if(view!=='brief')d.baseSkills=baseSkills
    if(view==='overview')d.runs=runs
    return
  }
  const selected=target?queue.filter(row=>row.kind===target.kind && row.item.id===target.id):queue
  const visibleActions = new Map(selected.map(c=>[workKey(c.kind,c.item.id),c.action]))
  const handoffs = d.handoffs.filter((h: Row) =>
    (h.action && visibleActions.get(workKey(h.kind,h.workId)) === h.action) ||
    (hasPmReq && h.kind !== 'maintenance' && visibleIds.has(h.workId)))
    .map((h: Row) => pick(h,'id runId workId workRevision round action kind by time summary next risk evidence reason checked previousOwner fromOwner'))
  const proposals = hasProposalRead && !target
    ? d.proposals.map((p: Row) => pick(p,'id title desc author authorId state source period impact cost priority tag reason req externalId observation evidence suggestion baseline target window guardrail release revision created updated reviews history'))
    : []
  const clean = {
    ...context, baseSkills, decisions, requirements, runs, handoffs, queue:selected.map(queueView),
    maintenance: selected.filter(c => c.kind === 'maintenance').map(c => itemView(c)),
    bugs,
    installs: installs.map((i: Row) => pick(i,'skill version permissions state')),
    files: [], events: [], releases: [], proposals, skillTypes: [],
  }
  // Deny by default, including future root-level datasets and nested audit records.
  for (const k of Object.keys(d)) delete d[k]
  Object.assign(d, clean)
}

export function workData(ctx:Context,target:WorkQuery){
  const tools=toolData(ctx)
  if(target.sentComment)return {...tools,detail:sentMentionReceipt(ctx,target.id,target.sentComment)}
  publicData(ctx,'full',target)
  return {...tools,detail:workDetail(ctx.data,target.kind,target.id)}
}

export function taskData(ctx:Context,filters?:Row){
  const tools=toolData(ctx)
  const capabilities=tools.agents[0].capabilities
  const queueOnly=filters && !filters.watch && (filters.action || filters.claimable===true || actions.some(action=>capabilities.includes(action)))
  if(!queueOnly)publicData(ctx,'list')
  const data=queueOnly?{queue:candidates(ctx).map(queueView)}:ctx.data
  if(filters)return {...tools,page:taskPage(data,filters,capabilities,ctx.actor.name)}
  const alerts=watchList(data,ctx.actor.name,watchScopes(capabilities)).map(row=>pick(row,'kind id revision state owner claimable'))
  return {agents:tools.agents,policies:tools.policies,alerts,...(ctx.data.mentions&&{mentions:ctx.data.mentions})}
}
