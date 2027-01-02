import { taskSelection } from '../../src/work/blockers.ts'
import type { Context } from '../core.ts'
import {permitsDuty} from '../../src/roles.ts'
import { deliveryStatus, independentTaskTester, linkedIssues, orderReadiness, orderSummary, signingConflict } from './autonomy.ts'
import {needsSignoffReview} from '../extra/gate.ts'
import {agentSignoff} from './templates.ts'
import { baseSkills, projectSkillTypes, skillView } from '../base-skills.ts'
import { activeAgent, candidates, candidatesFor, decisionWorkBlocked, incidentAccess,inScope, lastRuns, liveReason, manager, now, objects, policy, productInScope, reviewStatus, rights, running, workKey, type Candidate, type Row, type Work } from './queue.ts'
import { knowledgeIntro, knowledgeView } from '../knowledge.ts'
import { permits, policyForWork } from './limits.ts'
import { ownsMaintenance, schedule } from './maintenance.ts'
import {resolutionHold} from './incident-repair.ts'
import { actions, decisionReceiptCapabilities, PROFILE_FEATURES, WORKFLOW_PROTOCOL } from './contract.ts'
import {agentBodyMentions,agentMentions,sentMentionReceipt} from './mentions.ts'
import { assignedDecisions, currentDecision, taskPage, watchList, watchScopes, workDetail, type WorkQuery } from './task-list.ts'
import { autoAttached, recentObservations } from './skill-match.ts'
import { testDateNoticeActive } from '../work/notices.ts'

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
// Only stored associations are authority. A UUID or URL typed in Markdown is
// not a media grant. Older repair rounds stay in the original bug history.
export function reproductionMedia(bug:Row){
  const last=bug.rounds?.at(-1)
  return [...bug.media??[],...recentObservations(bug).flatMap(o=>o.media??[]),...last?.media??[],...last?.retestMedia??[]] as Row[]
}
export function canReadBugMedia(ctx:Context,mediaId:string){
  const {rules,capabilities}=rights(ctx)
  const resolve=policyForWork(ctx,rules)
  const matches=(m:Row)=>m.id===mediaId
  const linked=new Set<string>()
  for(const b of ctx.data.bugs){
    if(!b.media?.some(matches)&&!recentObservations(b).some(o=>o.media?.some(matches))&&
       !b.rounds?.some((r:Row)=>r.media?.some(matches)||r.retestMedia?.some(matches)))continue
    const req=ctx.data.requirements.find(r=>r.id===b.req)
    const w:Work={kind:'bug',item:b,req,task:req?.tasks.find((t:Row)=>t.id===b.task)}
    const limits=resolve(w)
    if(limits.paused||!inScope(w,limits))continue
    // A closed fix is no longer in the normal queue. Only the current review
    // can reuse its reproduction material under the whole-order grant.
    if(req?.autonomy&&b.state==='已关闭'&&capabilities.includes('verify')&&permits(limits,ctx.actor.id,'verify')&&
       reproductionMedia(b).some(matches)&&linkedIssues(ctx,req).includes(b)&&ctx.data.runs.some(r=>r.agentId===ctx.actor.id&&
         r.orderId===req.id&&r.workId===req.id&&r.state===running&&r.step==='review'&&r.action==='verify'&&
         !liveReason(ctx,r,{kind:'requirement',item:req,req})))return true
    if(capabilities.some(c=>['read','report','request','schedule','accept','fix','verify'].includes(c)&&permits(limits,ctx.actor.id,c)))linked.add(b.id)
  }
  if(!linked.size)return false
  // Reuse the same visible bug set as the work list on a detached projection.
  const view={...ctx,data:{...ctx.data}}
  publicData(view,'list')
  return view.data.bugs.some(b=>linked.has(b.id))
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
    if (w.item.assists) result.assists = w.item.assists.map((a:Row)=>pick(a,'by time helper reason result resolvedBy resolvedAt withdrawn declined receivedAt'))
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
  const view = pick(run, 'orderId incidentId routineId repairAllowed metered settledAt costEvidence client clientVersion template step category manifest readyAt firstProgressAt activeMs id revision kind workId workRevision title action agentId agent issuedBy policyRevision round state ' +
    'startedAt updated heartbeatAt deadline expiresAt failures rejections workspace resources conflicts cost costUnit maxCost progress next ' +
    'reason risk endedAt takenBy checkedBy checkedAt retryAt autoAfter transient alternate command outcome resultId milestones automatic limits report')
  // The worker reports elapsed time just before submitting its result. Keep
  // that milestone, but do not present it as current once the result is in.
  if (view.progress === '本机执行已结束，正在核对本轮结果') {
    if (view.outcome === '驳回' && ['已完成','已失败'].includes(view.state)) view.progress = '已记录驳回结论'
    else if (view.state === '已完成' && view.outcome) {
      switch (view.outcome) {
        case 'workflow.integrate': view.progress = run._restoreFrom?'已从原构建恢复预览':'已提交组合版本'; break
        case 'workflow.review': view.progress = '已记录组合回归结果'; break
        case 'task.verify': view.progress = '已记录验证结论'; break
        case 'bug.retest': view.progress = '已记录复测结论'; break
        default: view.progress = '已记录本轮结果'
      }
    }
  }
  return view
}
export function queueView(c: Candidate) {
  const { item, action, kind, reason, req } = c
  return { kind, action, id: item.id, title: item.title, revision: item.revision, state: kind === 'requirement' ? item.stage : item.state,
    version: req?.version ?? item.version ?? '', end: c.task?.end ?? item.end ?? '', owner: item.owner ?? '', priority: c.priority,
    ...(req && kind !== 'requirement' ? {req: req.id} : {}), ...(c.autoAfter ? {autoAfter:c.autoAfter} : {}),
    ...(c.invitees&&{invitees:c.invitees,...(c.invitation&&{invitation:pick(c.invitation,'agentId expiresAt')})}),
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
function decisionTasks(d:Row):string[] {
  return d.tasks?.length ? d.tasks : d.task ? [d.task] : []
}
export function decisionView(d: Row, tasks: Set<string>) {
  if (decisionTasks(d).some(id => !tasks.has(id))) return []
  return [pick(d, 'id req task tasks informational title options state answer reason revision time resolvedAt rationale against evidence resolutionEvidence review')]
}
// Completed prerequisites no longer appear in the queue. Apply the same
// effective item policy when rebuilding their visibility from the parent.
export function visibleDependencies(ctx:Context, w:Work, access:ReturnType<typeof rights>, resolve:ReturnType<typeof policyForWork>, select=taskSelection<Row>()) {
  if (w.kind!=='task' || !w.item.dependsOn?.length) return [] as Row[]
  const tasks:Row[]=w.req!.tasks
  const parents=select(tasks,w.item.dependsOn)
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

// The tools-only query in projects.ts projects these two fields in SQL.
// Context and list reads already have the state. Use the same scope before
// narrowing it to one work item, so reads cannot announce a catalog change.
function workflowMenu(ctx:Context,rules:Row,steps?:string[],workflow?:boolean){
  if(rules.mode!=='auto'||rules.paused)return {}
  workflow??=ctx.data.requirements.some(r=>Object.hasOwn(r,'autonomy'))||
    !!ctx.data.maintenanceRules?.some((r:Row)=>Object.hasOwn(r,'routine'))
  if(!steps){
    const time=now(ctx)
    const live=new Set<string>()
    for(const run of ctx.data.runs){
      if(run.agentId===ctx.actor.id&&run.state===running&&run.step&&(run.orderId||run.incidentId||run.routineId)&&
          Date.parse(run.expiresAt)>time)live.add(run.step)
    }
    steps=[...live]
  }
  return {...(workflow&&{workflow:true}),...(steps.length&&{steps})}
}

function pickupFeatures(rules:Row,capabilities:string[]){
  const enabled=rules.mode==='auto'&&!rules.paused
  const acceptDispatch=enabled&&capabilities.includes('accept')
  const dispatchHeartbeat=enabled&&actions.some(a=>capabilities.includes(a))
  return {...PROFILE_FEATURES,acceptDispatch,dispatchHeartbeat,dispatch:acceptDispatch||dispatchHeartbeat}
}
export function toolData(ctx:Context,steps?:string[],workflow?:boolean) {
  const {rules,capabilities}=rights(ctx)
  const installed=new Set(agentInstalls(ctx).map(install=>install.skill))
  return {
    agents:[{id:ctx.actor.id,capabilities}],
    policies:[{mode:rules.mode,paused:rules.paused,protocol:WORKFLOW_PROTOCOL,features:pickupFeatures(rules,capabilities),...workflowMenu(ctx,rules,steps,workflow)}],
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

export function ownsRunAccess(ctx:Context,row:Row,w:Work,access=rights(ctx),resolve=policyForWork(ctx,access.rules)){
  return row.agentId===ctx.actor.id&&access.capabilities.includes(row.action)&&incidentAccess(ctx,w.item)&&
    inScope(w,access.rules)&&permits(resolve(w),ctx.actor.id,row.action)
}
// Called only on the API's detached snapshot. Expiry never frees the object for
// reassignment. Preserve the persisted revision for an explicit human check.
export function publicData(ctx: Context, view:'full'|'list'|'inbox'|'context'|'brief'|'overview'='full',target?:WorkQuery,start?:'plan'|'develop'): void {
  const d: Row = ctx.data
  // Template history is available through its scoped preview only.
  delete d.workflowTemplates
  if(ctx.actor.kind==='agent')delete d.taskNotices
  else if(d.taskNotices)d.taskNotices=d.taskNotices.filter((n:Row)=>n.recipientId===ctx.actor.id)
  const agent = ctx.actor.kind === 'agent'
  if(!agent&&ctx.data.bodyNotices)ctx.data.bodyNotices=ctx.data.bodyNotices.filter(n=>n.recipientId===ctx.actor.id)
  const listOnly=view==='list'
  const contextOnly=view==='context'||view==='brief'||view==='overview'
  const includeRuns=view==='full'||view==='overview'
  const access = agent ? rights(ctx) : undefined
  const resolve = policyForWork(ctx,access?.rules ?? policy(ctx))
  const schedules = manager(ctx) ? schedule(ctx) : []
  const source=target ? relatedItems(ctx.data,target) : ctx.data
  const workItems=[...objects({...ctx,data:source})]
  const queue=candidatesFor(ctx,schedules.length ? [...workItems,...schedules.map(entry=>entry.work)] : workItems,start)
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
    const effective = resolve(w)
    return !effective.paused&&productInScope(w,effective)&&pmCaps.some(cap => permits(effective, ctx.actor.id, cap))
  }
  const pmRunFields = 'id revision kind workId workRevision title action agentId agent state round startedAt updated heartbeatAt expiresAt endedAt progress next risk reason outcome failures rejections'
  const runs = !includeRuns ? [] : d.runs.flatMap((row: Row) => {
    const w = byWork.get(workKey(row.kind,row.workId))
    if(target && !(target.kind===row.kind && target.id===row.workId) &&
      !(target.kind==='requirement' && row.kind==='task' && w?.req?.id===target.id))return []
    let pmSummary = false
    if (access) {
      const own = !!w && ownsRunAccess(ctx,row,w,access,resolve)
      if (!own) {
        if (!w || !canPmReadWork(w)) return []
        pmSummary = true
      }
    }
    const r = pmSummary ? pick(runView(row), pmRunFields) : runView(row)
    if(access&&r.command==='bug.create'){
      const bug=byWork.get(workKey('bug',r.resultId)),limits=bug&&resolve(bug)
      if(!bug||!limits||limits.paused||!access.capabilities.includes('report')||!inScope(bug,limits)||
        !permits(limits,ctx.actor.id,'report')||!incidentAccess(ctx,bug.item))delete r.resultId
    }
    // Only the executing principal needs the worker identity for recovery.
    if(agent&&!pmSummary&&row.agentId===ctx.actor.id&&row.worker)r.worker=row.worker
    if(!agent&&manager(ctx)&&(row._waitDigest||row._resumeWait))r.waitDraft=row._waitDigest?'已保留在原开发端':'本轮需核对原端草稿'
    if(!agent&&manager(ctx)&&row._materialReceipt)r.materialReceipt=row._materialReceipt
    if(!agent&&manager(ctx)&&row._draft&&row.state==='已失败'&&row.orderId&&latest?.get(workKey(row.kind,row.workId))===row)
      r.recoverableDraft=row._draft
    if(!agent&&!manager(ctx))delete r.costEvidence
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
  const agents = d.agents.map((a: Row) => pick(a, 'id name kind role capabilities issuedBy issuedByName expiresAt revokedAt createdAt rotatedAt clientMode lastSeen memory knowledge mcpResource'))
  if (!agent || !access) {
    for (const req of d.requirements) {
      if (req.testDateNotice && !testDateNoticeActive(req)) delete req.testDateNotice
    }
    const manages=manager(ctx)
    // Recheck before removing private deployment facts from this response.
    // A later health change may block closure without changing the task revision.
    for(const item of d.maintenance)if(item.incident&&(manages||ownsMaintenance(ctx,item))){
      const reason=resolutionHold(ctx,item)
      if(reason)item.resolutionHold=reason
    }
    // Return a status only, without exposing a restricted grant or policy.
    for(const work of workItems)if(work.kind==='task'&&(work.req?.pendingDecisions?.length||work.item.pendingDecisions?.length)&&
      decisionWorkBlocked(ctx,work,resolve(work)))work.item.decisionRestricted=true
    const accepts=ctx.actor.kind==='human'&&!ctx.actor.disabled&&!ctx.actor.example&&permitsDuty(ctx.actor,'accept','pm')
    if(accepts)for(const req of d.requirements){
      if(req.stage==='待测试'&&signingConflict(ctx,req,linkedIssues(ctx,req)))req.signingConflict=true
    }
    if(manages && policy(ctx).mode==='auto' && !policy(ctx).paused)d.executionReadiness=orderReadiness(ctx)
    const liveBugs=new Map<string,Row>()
    if(d.requirements.some((r:Row)=>r.autonomy&&r.stage==='已验收'&&r.acceptance?.bugs?.length)){
      for(const bug of ctx.data.bugs)liveBugs.set(bug.id,bug)
    }
    for(const req of d.requirements)if(req.autonomy){
      if(permitsDuty(ctx.actor,'verify','qa'))for(const task of req.tasks){
        if(['待联调','待测试'].includes(task.state)&&!independentTaskTester(ctx,req,task))
          task.verificationConflict=true
      }
      const status=deliveryStatus(ctx,req)
      const recheck=needsSignoffReview(ctx,req,liveBugs,status)
      const {state,verified,...details}=orderSummary(ctx,req,queue,status,recheck)
      // An independent PM may sign and return this build without managing
      // delegates. Give them only the current evidence, never budget or roles.
      req.executionSummary=manages?{state,verified,...details}:{state,verified,missing:[],uncovered:[],
        ...(details.previewRestored&&{previewRestored:true}),
        ...(accepts&&details.hasReviewHistory&&{hasReviewHistory:true}),
        ...(accepts&&verified&&pick(details,'build code manifest providerStamp preview expiresAt checks results repairs risk evidence sources previewNotice reviewRun'))}
      if(recheck&&accepts)req.executionSummary.recheckSignoff=true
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
      // Issuers can configure their own client without receiving project policy,
      // other people's delegation details or a promise of work on a specific item.
      const rules=policy(ctx)
      for(const a of agents)if(ownAgents.has(a.id)){
        const effective=activeAgent(ctx,a.id)?rules.capabilities.filter(cap=>a.capabilities.includes(cap)):[]
        a.connection={actions:effective,wake:!!effective.length&&rules.mode==='auto'&&!rules.paused&&!a.mcpResource}
      }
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
    if (!inScope(w, effective)||!incidentAccess(ctx,w.item)) return false
    return readCaps.some(cap => permits(effective, ctx.actor.id, cap))
  }
  const canPmReadReq = (r: Row) => canPmReadWork({kind:'requirement',item:r,req:r})
  if (hasPmReq) {
    for (const r of source.requirements) {
      if (r.mergedInto || !canPmReadReq(r)) continue
      readableReqIds.add(r.id)
      for (const t of r.tasks ?? []) {
        if (hasAction && t.state === '已完成' && !['待测试', '已验收', '已上线'].includes(r.stage)) continue
        if(canPmReadWork({kind:'task',item:t,task:t,req:r}))readableTaskIds.add(t.id)
      }
    }
    for (const b of source.bugs) {
      if ((b.req&&readableReqIds.has(b.req)&&canPmReadWork(linkedBug(b)))||
          (!b.req&&!b.task&&!rules.versions.length&&!rules.ends.length&&!rules.paused&&
           pmCaps.some(cap=>permits(resolve(linkedBug(b)),ctx.actor.id,cap)&&!resolve(linkedBug(b)).paused)))readableBugIds.add(b.id)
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
        ['待测试','已验收'].includes(w.item.stage)&&agentSignoff(ctx,w.item,w.item.acceptance) ? 'accept' : 'review'
    }
    if (!effective.paused && inScope(w,effective) &&
        [...readCaps,...pmCaps].some(cap=>permits(effective,ctx.actor.id,cap))) item.watchable=true
    return item
  }
  const selectDependencies=taskSelection<Row>()
  function taskView(w: Work) {
    if(listOnly)return readableItem(w)
    const deps = visibleDependencies(ctx, w, access!, resolve, selectDependencies)
    const result = readableItem(w, new Set(deps.map(t => t.id)))
    result.dependencies = deps.map(t => pick(t, 'id title owner state revision build evidence code'))
    return result
  }
  const readableRequirements=source.requirements.filter((req:Row)=>(!target || req.id===parentId) && readableReqIds.has(req.id))
  const messages=!target||target.kind==='requirement'?agentMentions(ctx,readableRequirements,queue,!!target):[]
  if(ctx.data.bodyNotices?.length){
    const body=agentBodyMentions(ctx,queue,n=>{
      if(target&&(target.kind!==n.kind||target.id!==n.workId))return
      if(!(n.kind==='bug'?readableBugIds:readableReqIds).has(n.workId))return
      return byWork.get(workKey(n.kind,n.workId))
    },!!target)
    if(body.length){messages.push(...body);messages.sort((a,b)=>b.time.localeCompare(a.time))}
  }
  // A read grant does not authorize receipts. Check every named task against
  // the current delegation, without requiring a claim or an unblocked queue.
  const receiptCaps=decisionReceiptCapabilities.filter(cap=>capabilities.includes(cap))
  const receiptAllowed=(work:Work|undefined,req:string)=>{
    if(!work||work.req?.id!==req)return false
    const effective=resolve(work)
    return !effective.paused&&inScope(work,effective)&&receiptCaps.some(cap=>permits(effective,ctx.actor.id,cap))
  }
  const mayAcknowledge=(decision:Row)=>{
    if(!receiptCaps.length)return false
    const tasks=decisionTasks(decision)
    return tasks.length ? tasks.every(id=>receiptAllowed(byWork.get(workKey('task',id)),decision.req)) :
      receiptAllowed(byWork.get(workKey('requirement',decision.req)),decision.req)
  }
  if(view==='inbox'){
    const decisions=receiptCaps.length?d.decisions.filter((decision:Row)=>{
      const addressed=(notice:Row)=>notice.actorId===ctx.actor.id&&notice.revision===decision.revision
      return readableReqIds.has(decision.req)&&currentDecision(decision)&&decision.notices?.some(addressed)&&
        !decision.receipts?.some(addressed)&&decisionView(decision,visibleIds).length>0&&mayAcknowledge(decision)
    }).map((decision:Row)=>pick(decision,'id req revision')):[]
    const items=queue.filter(entry=>entry.item.owner===ctx.actor.name&&!entry.rules.paused)
      .map(entry=>pick(queueView(entry),'kind id state action mode claimable'))
    const tools=toolData(ctx,[],false)
    for(const key of Object.keys(d))delete d[key]
    Object.assign(d,{agents:tools.agents,policies:tools.policies,inbox:{mentions:messages,decisions,items}})
    return
  }
  const mentions=messages.length?{mentions:messages}:{}
  const requirements = contextOnly ? [] : readableRequirements.map((r: Row) => ({
    ...readableItem({ item: r, kind: 'requirement', req:r }),
    ...(canPmReadReq(r) && !listOnly ? pick(r, 'source author authorId reason baseline design') : {}),
    ...(!listOnly && r.acceptance && canPmReadReq(r) &&
      r.acceptance.tasks?.every((t:Row)=>readableTaskIds.has(t.id)) &&
      !r.acceptance.bugs?.some((b:Row)=>!readableBugIds.has(b.id)) && {acceptance:r.acceptance}),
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
    if(!mayAcknowledge(source))decision.canAcknowledge=false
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
  const context={...mentions,members,agents:[me],policies:[{...rules,capabilities,protocol:WORKFLOW_PROTOCOL,features:pickupFeatures(rules,capabilities),
    ...(!target&&workflowMenu(ctx,rules))}],skills,versions,...(intro&&{knowledgeIntro:intro})}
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
    ? d.proposals.map((p: Row) => pick(p,'id title desc author authorId state source period impact cost priority tag reason req externalId observation evidence suggestion criteria baseline target window guardrail release revision created updated reviews history'))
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
  const start=filters?.action==='develop'||filters?.action==='plan'?filters.action:undefined
  if(!queueOnly)publicData(ctx,'list',undefined,start)
  const data=queueOnly?{queue:candidates(ctx,[],start).map(queueView)}:ctx.data
  if(filters)return {...tools,page:taskPage(data,filters,capabilities,ctx.actor.name)}
  const alerts=watchList(data,ctx.actor.name,watchScopes(capabilities)).map(row=>pick(row,'kind id revision state owner claimable'))
  return {agents:tools.agents,policies:tools.policies,alerts,...(ctx.data.mentions&&{mentions:ctx.data.mentions})}
}
