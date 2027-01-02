import { extractInlineAttachmentUrls } from '../attachments.ts'
import {contributed} from '../../src/work/coverage.ts'
import type { Context } from '../core.ts'
import { canAggregate, clauses, composition, coverage, currentPlanning, expiredLocalPreview, latestCandidate, linkedIssues, manualInput } from './autonomy.ts'
import {adjustable,conflictSources,coordination} from './coordination.ts'
import {repairStatus} from './incident-repair.ts'
import {commitId} from './contract.ts'
import {topics} from './learning.ts'
import {stepGuidance} from './template-versions.ts'
import { assurance } from './assurance.ts'
import { ordered } from './provider.ts'
import { activeAgent, candidates, digest, incidentAccess, inScope, planningDiscussion, rights, type Row, type Work } from './queue.ts'
import { executionKnowledge } from '../knowledge.ts'
import { evidenceCurrent } from '../work/basis.ts'
import { permits, policyForWork } from './limits.ts'
import { decisionView, installedGuides, pick, reproductionMedia, reproductionView, scenarioView, visibleDependencies } from './view.ts'
import { matchingSkills, workTopics } from './skill-match.ts'

// Historical evidence stays in the task. Only expose checks that still apply
// to the active build and terms, without identities, receipts or old verdicts.
function currentEvidence(req:Row, task:Row) {
  const d=task.rounds?.at(-1)
  if (!d || d.round!==task.round || d.code!==task.code || d.build!==task.build || !d.evidence ||
      d.evidence!==task.evidence || d.feedback?.length || d.pass===false || task.pendingImpact) return null
  const delivery={...pick(d,'round code build evidence time api schema environment risk'),
    basis:d.basis?.map((b:Row)=>pick(b,'criterion code build api schema environment')),
    tests:d.automatic?.tests ? pick(d.automatic.tests,'status summary') : null}
  const verification=(d.checks ?? []).flatMap((check:Row,index:number)=>{
    if (check.pass!==true || !check.by || !check.verdict || check.by===task.owner || check.by===d.by ||
        contributed(task.rounds,check.by,check.byId,check.issuedBy) ||
        (check.byId && check.byId===d.byId) || check.scopeRevision!==(req.scopeRevision ?? 1) || check.build!==d.build) return []
    const criteria=(check.criteria ?? []).filter((term:string)=>{
      if (task.needsReview?.includes(term) || d.invalidations?.some((i:Row)=>
        i.scopeRevision===check.scopeRevision && index<i.afterChecks && i.criteria.includes(term))) return false
      if (!d.basis || index<(d.basisFromCheck ?? 0)) return true
      const current=d.basis.find((b:Row)=>b.criterion===term)
      const checked=check.basis?.find((b:Row)=>b.criterion===term)
      return current && checked && ['code','build','api','schema','environment'].every(key=>current[key]===checked[key])
    })
    return criteria.length ? [{...pick(check,'build time pass verdict scopeRevision'),criteria}] : []
  })
  return {delivery,verification}
}

// A maintenance lease does not grant visibility into a separate repair.
// Resolve the exact round again on resume, before the completion snapshot.
function verifiedRepairFor(ctx:Context,item:Row,resolve:ReturnType<typeof policyForWork>){
  const i=item.incident
  if(!i?.resolution||!i.repair||!incidentAccess(ctx,item))return
  const {reason,verified}=repairStatus(ctx,i)
  if(reason||!verified||!commitId.safeParse(verified.code).success)return
  const bug=ctx.data.bugs.find(b=>b.id===verified.id&&b.req===i.repair.req)
  if(!bug)return
  const req=ctx.data.requirements.find(r=>r.id===bug.req)
  const w:Work={kind:'bug',item:bug,req,task:req?.tasks.find((t:Row)=>t.id===bug.task)}
  const policy=resolve(w,i.environment)
  if(policy.mode==='auto'&&!policy.paused&&inScope(w,policy)&&permits(policy,ctx.actor.id,'maintain'))return verified
}

// Construct a detached allowlist from the active lease. Nothing here is
// persisted on the run, and callers cannot supply a project or a parent ID.
export function executionContext(ctx:Context, run:Row, work:Work) {
  const {kind,item,req}=work
  const access=rights(ctx)
  const resolve=policyForWork(ctx,access.rules)
  const rules=resolve(work)
  const version=ctx.data.versions.find(v=>v.name===(req?.version || item.version))
  const task=kind==='task' ? item : null
  const deps=visibleDependencies(ctx,work,access,resolve)
  const evidence=task && req ? currentEvidence(req,task) : null
  const order=req?.autonomy
  const aggregate=order && (run.step==='integrate'||run.step==='review')
  const whole=order && kind==='requirement' && (aggregate||run.step==='plan')
  const related=task ?? (order && kind==='bug' ? work.task : undefined)
  const target=new Set<string>(related ? [related.id] : [])
  let visibleTasks:Set<string>|undefined
  const visible=()=>visibleTasks??=new Set<string>(req!.tasks.flatMap((t:Row)=>{
    const link={kind:'task' as const,req,item:t,task:t},limits=resolve(link)
    return !limits.paused && limits.mode==='auto' && inScope(link,limits)&&permits(limits,ctx.actor.id,run.action)?[t.id]:[]
  }))
  const adjustment=order&&task&&run.step==='develop'&&order.adjustments?.findLast((entry:Row)=>entry.task===item.id&&
    entry.scopeRevision===(req!.scopeRevision??1)&&entry.kind==='failure')
  const planning=whole && visible().size===req!.tasks.length?currentPlanning(ctx,req!):undefined
  const decisions=req ? ctx.data.decisions.flatMap(d=>{
    // Informational replies remain in get_work without changing the basis of a running job.
    if (d.req!==req.id || d.supersededBy || d.state!=='已解决' || (order && d.informational)) return []
    const ids:string[]=d.tasks?.length?d.tasks:d.task?[d.task]:[]
    if(ids.length && !whole && (!related || !ids.includes(related.id)))return []
    // A shared decision applies to every named task. Check the whole scope
    // against this lease, independently of siblings advancing in the queue.
    const allowed=order && (whole||ids.length>1)?visible():target
    return decisionView(d,allowed).map(x=>({...pick(x,'id revision title answer rationale resolvedAt resolutionEvidence'),
      ...(whole&&ids.length&&{tasks:ids})}))
  }) : []
  // The queue intentionally drops closed issues. Rebuild the regression
  // inputs from the same authorized fixes used to compose this candidate.
  const review=aggregate && run.step==='review' && canAggregate(ctx,req!,'verify')
  const bugs=kind==='bug' ? [item] : !req || !ctx.data.bugs.length ? [] : review ?
    linkedIssues(ctx,req).filter(b=>b.state==='已关闭') : candidates(ctx)
    .filter(c=>c.kind==='bug' && c.req?.id===req.id && (!c.item.task || target.has(c.item.task)))
    .map(c=>c.item)
  const scenarios=scenarioView(req,item,kind)
  const knowledge=executionKnowledge(ctx,access.agent,work)
  const issueFiles=order && (kind==='bug'||review)?bugs.flatMap(b=>reproductionMedia(b).map(file=>({
    ...pick(file,'id mime size'),kind:'bugMedia',bug:b.id,url:'/api/projects/'+ctx.projectId+'/media/'+file.id,
  }))):[]
  const materials=order ? {
    scopeRevision:req!.scopeRevision,prototype:pick(req!,'prototypeBody prototypeTitle'),
    rules:req!.prototypeRules?.map((v:Row)=>pick(v,'item value')),
    copy:req!.prototypeCopy?.map((v:Row)=>pick(v,'item value')),
    attachments:[
      ...[...req!.attachments??[],...req!.prototypes??[]].map((v:Row)=>pick(v,'id name url mime size')),
      ...extractInlineAttachmentUrls(req!.desc).map(url=>({url})),
      ...extractInlineAttachmentUrls(req!.prototypeBody).map(url=>({url})),
      ...issueFiles,
    ],
  } : undefined
  // A repair starts at the failed delivery. Rework also consumes every in-scope closed repair.
  const previous:string[]=[]
  const manual=new Set<string>()
  const inputBuilds:Row[]=[]
  function input(source:Row){
    const human=manualInput(source)
    if(human)manual.add(source.code)
    // Bind the exact bundle to new claims without changing in-flight hashes.
    if(run._inputBuilds&&source.code&&source.build)inputBuilds.push({code:source.code,build:source.build,...(human&&{manualSubmission:true})})
  }
  function addPrevious(source:Row){
    if(!previous.includes(source.code))previous.push(source.code)
    input(source)
  }
  if(order && kind==='bug' && work.task?.code){
    const parent={kind:'task' as const,req,item:work.task,task:work.task}
    const parentRules=resolve(parent)
    if(!parentRules.paused&&parentRules.mode==='auto'&&inScope(parent,parentRules)&&permits(parentRules,ctx.actor.id,run.action))addPrevious(work.task)
  }
  if(order && task && run.action==='develop')for(const issue of ctx.data.bugs){
    if(issue.task!==task.id || issue.req!==req!.id || issue.state!=='已关闭' || !issue.rounds?.at(-1)?.pass)continue
    const link={kind:'bug' as const,req,item:issue,task}
    const limits=resolve(link)
    if(!limits.paused&&limits.mode==='auto'&&inScope(link,limits)&&permits(limits,ctx.actor.id,run.action))addPrevious(issue)
  }
  function supportFacts(row:Row,support:Row){
    row.supportTask=support.id
    row.supportCode=support.code
    if(!run._inputBuilds)return
    row.supportRound=support.round
    const basis=support.rounds.at(-1).basis?.map((b:Row)=>pick(b,'criterion api schema environment'))
    if(basis?.some((b:Row)=>b.api||b.schema||b.environment))row.basis=basis
  }
  const assistance=order && task?.assists?.map((entry:Row)=>{
    const row=pick(entry,'kind reason result helper declined withdrawn receivedAt')
    if(!entry.supportTask||entry.declined||entry.withdrawn&&!entry.verifiedOnly||run.action!=='develop')return row
    const support=req!.tasks.find((t:Row)=>t.id===entry.supportTask)
    if(!support||support.owner!==entry.helper||!evidenceCurrent(req!,support))return row
    const link={kind:'task' as const,req,item:support,task:support},limits=resolve(link)
    if(limits.paused||limits.mode!=='auto'||!inScope(link,limits)||!permits(limits,ctx.actor.id,'develop'))return row
    // A time-out is a withdrawal, never a reply. The original developer
    // can use only the precise verified submission retained at withdrawal.
    if(entry.withdrawn){
      const pin=entry.verifiedOnly
      if(run.step==='develop'&&ctx.actor.id===entry.byId&&pin.code===support.code&&pin.build===support.build&&pin.round===support.round){
        row.verifiedOnly=true
        supportFacts(row,support)
        addPrevious(support)
      }
      return row
    }
    if(!entry.resolvedAt&&entry.helperId===ctx.actor.id){
      supportFacts(row,support)
      if(run.step==='assist')input(support)
    }
    if(entry.supportCode && entry.supportCode===support.code){
      supportFacts(row,support)
      if(run.step==='develop')addPrevious(support)
    }
    return row
  })
  const returned=order && task && run.action==='develop' && ctx.data.runs.findLast(r=>r.orderId===req!.id &&
    r.step==='integrate' && r.outcome==='驳回' && r.resultId===task.id && r.endedAt>=task.rounds?.at(-1)?.time)
  const mergeInputs=returned?.category==='conflict'?conflictSources(ctx,req!,returned,ctx.actor.id):undefined
  if(mergeInputs)for(const source of mergeInputs)input(source)
  const candidate=aggregate && run.step==='review'?latestCandidate(ctx,req!):undefined
  const restore=aggregate&&run.step==='integrate'&&run._restoreFrom?expiredLocalPreview(ctx,req!):undefined
  const incident=kind==='maintenance'?item.incident:undefined
  const verifiedRepair=incident&&verifiedRepairFor(ctx,item,resolve)
  const routine=kind==='maintenance'&&run.routineId===item.ruleId?item.routine:undefined
  // JSONB can reorder keys between claim and recovery. Hash only the fixed
  // template reference, in the same order as the initial lease projection.
  const template=run.template&&pick(run.template,'kind version selection')
  // Forward only a public handoff for this exact action and approved scope.
  // Do not copy previous leases, workspace paths or private client journals.
  const prior=order&&ctx.data.runs.findLast(r=>r.orderId===req!.id&&r.kind===kind&&r.workId===item.id&&r.round<run.round)
  const note=prior&&prior.step===run.step&&prior.action===run.action&&prior._scopeRevision===(req!.scopeRevision??1)&&
    prior._version===req!.version&&prior._base===order.base&&prior._reviewId===run._reviewId&&prior._restoreFrom===run._restoreFrom&&
    (!prior._verification||prior._verification===run._verification)&&
    ctx.data.handoffs.findLast(h=>h.runId===prior.id&&h.kind===kind&&h.workId===item.id&&h.action===run.action)
  const guidance=stepGuidance(run)
  const body={
    ...(guidance&&{templateSteps:guidance}),
    ...(routine&&{workflow:{step:'maintain',template,base:routine.base,repository:routine.repository,
      environment:routine.environment,routine:{...pick(item,'ruleId occurrence dueAt version end'),repair:run.repairAllowed===true}}}),
    ...(incident&&{workflow:{step:'maintain',template,base:incident.base,repository:incident.repository,
      environment:incident.environment,incident:{...pick(incident,'req release deployment code build eventId evidence occurrences openedAt observed channel'),
        ...(verifiedRepair&&{verifiedRepair}),
        ...(incident.resolution&&{resolution:{...pick(incident.resolution,'kind eventId at evidence'),
          ...(incident.resolution.fixed&&{fixed:pick(incident.resolution.fixed,'req release version runId build deployment original')})}}),
        ...(incident.investigation&&{investigation:pick(incident.investigation,'evidence next at repairBasis')})}}}),
    ...(order && {workflow:{step:run.step,template,base:order.base,repository:order.repository,environment:order.environment,
      ...(note&&{resume:{...pick(prior,'round step category'),...pick(note,'summary next risk evidence'),
        ...(prior.transient&&{cause:prior.transient.cause})}}),
      ...(run._resumeWait&&{waitDraft:pick(run._resumeWait,'id round digest')}),
      clauses:clauses(req!),materials,previous,...(planning&&{planning}),...(run._retryDraft&&{failedTestDraft:run._retryDraft}),
      ...(returned&&{integrationFailure:pick(returned,'category reason manifest')}),
      ...(mergeInputs!==undefined&&{mergeInputs:mergeInputs?.map(source=>source.code)??null}),
      ...(inputBuilds.length&&{inputBuilds}),
      ...(manual.size&&{manualInputs:[...manual].sort()}),
      ...(run.step==='plan'&&{coordination:coordination(ctx,req!)}),
      ...(adjustment&&{repairGuidance:pick(adjustment,'kind evidence at')}),
      ...(run.step==='plan' && run.failures>0 && {planningRetry:run.failures}),
      ...((run.step==='plan'||aggregate)&&{ends:req!.ends,coverage:coverage(req!),tasks:req!.tasks.map((v:Row)=>({
        ...pick(v,'id key end title criteria dependsOn'),
        // Only active assistance edges block a plan. Do not turn a temporary
        // dependency into a permanent prerequisite or expose the exchange.
        ...(run.step==='plan'&&{state:v.state,revision:v.revision,adjustable:adjustable(ctx,v),
          ...(v.helper&&v.assists?.at(-1)?.supportTask&&{supportTask:v.assists.at(-1).supportTask})}),
        ...(v.direct&&{criteria:req!.criteria})}))}),
      ...(manualInput(item)&&{manualSubmission:true}),
      ...(task&&{feedback:task.rounds?.at(-1)?.feedback?.map((v:Row)=>pick(v,'reason criterion path device region candidateBuild')),
        rejection:order.candidates.at(-1)?.providerReturn?.id===task.id?order.candidates.at(-1).providerReturn.evidence:
          task.rounds?.at(-1)?.pass===false?task.rounds.at(-1).verdict:undefined}),...(aggregate&&composition(ctx,req!)),
      ...(candidate && {candidate:pick(candidate,'code build preview expiresAt evidence risk')}),
      ...(restore&&run._restoreFrom===restore.runId&&{restorePreview:pick(restore,'runId code build manifest preview expiresAt')}),
      ...(order.source&&aggregate&&{source:order.source,...(candidate&&{external:assurance(ctx,req!,candidate)})}),
      ...(task && {assistance,
        returnChecks:order.candidates.at(-1)?.rejected&&order.candidates.at(-1)?.review?.checks?.filter((c:Row)=>!c.pass&&
          clauses(req!).some((t:Row)=>t.id===c.id&&(task.direct||task.criteria?.includes(t.text)))).map((c:Row)=>pick(c,'id evidence'))}),
    }}),
    ...(knowledge.length&&{knowledge}),
    ...(scenarios.length&&{scenarios}),
    project:{id:ctx.projectId,prefix:ctx.prefix},
    version:version ? pick(version,'name state date revision') : null,
    requirement:req ? pick(req,'id revision title desc criteria design baseline stage version scopeRevision') : null,
    task:task ? pick(task,'id revision title desc criteria end state needsReview') : null,
    dependencies:deps.map(t=>{
      const row=pick(t,order?'id revision title state build code':'id revision title state build')
      // An interface can change without rebuilding. Only the latest verified
      // per-criterion basis is authoritative, not the original round's API.
      if(order && req && evidenceCurrent(req,t)){
        const lastRound=t.rounds.at(-1)
        const basis=lastRound.basis?.map((b:Row)=>pick(b,'criterion api schema environment'))
        if(basis?.some((b:Row)=>b.api||b.schema||b.environment))row.basis=basis
        if(manualInput(t))row.manualSubmission=true
      }
      return row
    }),
    hiddenDependencies:(task?.dependsOn?.length ?? 0)-deps.length,
    bugs:bugs.map(b=>({...pick(b,'id revision title desc expect state block build'),...reproductionView(b),
      ...(review&&{...pick(b,'task code round reportedBuild reportEvidence fix verdict'),scenarios:scenarioView(req,b,'bug')})})),
    decisions, delivery:evidence?.delivery ?? null, verification:evidence?.verification ?? [],
    scope:{actorId:ctx.actor.id,grantExpiresAt:access.agent.expiresAt,policyRevision:rules.revision,
      capabilities:access.capabilities.filter(a=>(a===run.action || (a==='report' && !!req)) && rules.capabilities.includes(a)),
      limits:rules.limits?.map(l=>pick(l,'kind id revision')) ?? [],
      ...pick(run,'id kind action workId workRevision round resources workspace deadline maxCost'),
      // The first uncapped meter reading supplies a unit, not a new grant.
      costUnit:run.maxCost==null ? null : run.costUnit},
  }
  const discussionBase=planningDiscussion(work,run)
  if(discussionBase!==undefined&&body.requirement)body.requirement.discussionBase=discussionBase
  // Only fixed-order projections go into these IDs. PG JSONB can reorder
  // object keys. Lease renewal changes the snapshot, never the work content.
  // Sibling activity updates the parent's display revision and stage. Keep
  // these visible, but bind a task or its repair to the shared inputs only.
  const requirement=work.task && req ? {
    ...pick(req,'id desc criteria design baseline version scopeRevision state owner urgent tag ends'),
    title:req.executionTitle ?? req.title,...(!order&&{discussionCount:req.comments?.length ?? 0}),
    ...(kind==='bug' && {linkedRevision:work.task.revision,pending:req.pendingDecisions ?? [],
      hold:req.hold ? pick(req.hold,'stage time') : null}),
  } : order && req ? {...body.requirement,revision:req.discussionBase??req.revision} : body.requirement
  const core={...body,requirement}
  // A continuous extension of a healthy URL can arrive mid-review. The
  // evidence stamp still changes if the service, checks or validity lapse.
  const workflow:Row|undefined=core.workflow
  const inputs=run._basisVersion===2&&workflow?.external?.stamp?
    {...core,workflow:{...workflow,external:pick(workflow.external,'stamp preview reason')}}:core
  const contentId=digest(JSON.stringify(run._basisVersion===2?ordered(inputs):inputs))
  const ref=pick(run,'id revision workId workRevision kind action expiresAt deadline')
  const parent=kind==='requirement'?undefined:req
  const handoff=ctx.data.handoffs.some(h=>h.kind===kind && h.workId===item.id && h.action===run.action)
  const guideTopics=workTopics(kind,run.action,item,parent,handoff || !!run.conflicts?.length,run.step)
  for(const node of guidance??[]){
    if(node.role===run.action&&node.skill&&!guideTopics.includes(node.skill))guideTopics.push(node.skill)
  }
  const skills=matchingSkills(installedGuides(ctx),item,parent,run.action,guideTopics)
  // Revocation invalidates replay of the old instructions. Consuming the last
  // allowed use does not change the business inputs or invalidate the work.
  // A concurrent host heartbeat changes the displayed expiry only. Pin the
  // working snapshot to its prior expiry without freezing any business field.
  const basisRef=run._snapshotExpiry?{...ref,expiresAt:run._snapshotExpiry}:ref
  const snapshotId=digest(JSON.stringify(skills.length ? [contentId,basisRef,skills] : [contentId,basisRef]))
  // Only the public topic keys travel with the receipt. Never persist guide text
  // or roll a change to public instructions into the business revision.
  // Other owners and their availability are advisory. Recheck both grants on
  // request and receipt, without making sibling claims invalidate local work.
  const contacts=order && task && run.step==='develop'?req!.tasks.flatMap((row:Row)=>{
    if(row.id===task.id||!row.claimedAt||!row.owner||row.owner===ctx.actor.name)return []
    const link={kind:'task' as const,req,item:row,task:row}, limits=resolve(link)
    const member=ctx.data.members.find(m=>m.kind==='agent'&&m.name===row.owner)
    if(!member||!activeAgent(ctx,member.id)?.capabilities.includes('develop')||!inScope(link,limits)||limits.paused||limits.mode!=='auto'||
       !permits(limits,ctx.actor.id,'develop')||!permits(limits,member.id,'develop')||!permits(rules,member.id,'develop'))return []
    return [pick(row,'id owner end')]
  }):[]
  const changeTargets=order && task && run.step==='develop'?ctx.data.agents.flatMap(a=>{
    if(a.id===ctx.actor.id||!permits(rules,a.id,'develop')||!activeAgent(ctx,a.id)?.capabilities.includes('develop'))return []
    const parent=resolve({kind:'requirement',item:req!,req})
    if(parent.mode!=='auto'||parent.paused||!permits(parent,a.id,'develop')||!permits(parent,ctx.actor.id,'develop'))return []
    return req!.ends.filter((end:string)=>!parent.ends.length||parent.ends.includes(end)).map((end:string)=>({owner:a.name,end}))
  }):[]
  const coordinators=order && task && run.step==='develop'?ctx.data.agents.flatMap(a=>{
    if(a.id===ctx.actor.id||!permits(rules,a.id,'plan')||!activeAgent(ctx,a.id)?.capabilities.includes('plan'))return []
    return [{owner:a.name}]
  }):[]
  const improvementTopics=topics(ctx,work)
  return structuredClone({...body,...(improvementTopics.length&&{improvementTopics}),...(contacts.length&&{assistanceTargets:contacts}),...(changeTargets.length&&{changeTargets}),...(coordinators.length&&{coordinationTargets:coordinators}),
    ...(skills.length && {skills}),...(guideTopics.length && {guideTopics}),run:ref,contentId,snapshotId,stale:false})
}
