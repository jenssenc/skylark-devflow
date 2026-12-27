import { extractInlineAttachmentUrls } from '../attachments.ts'
import type { Context } from '../core.ts'
import { clauses, composition, latestCandidate } from './autonomy.ts'
import { activeAgent, candidates, digest, inScope, rights, type Row, type Work } from './queue.ts'
import { executionKnowledge } from '../knowledge.ts'
import { evidenceCurrent } from '../work/basis.ts'
import { permits, policyForWork } from './limits.ts'
import { decisionView, installedGuides, pick, reproductionView, scenarioView, visibleDependencies } from './view.ts'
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
  const related=task ?? (order && kind==='bug' ? work.task : undefined)
  const target=new Set<string>(related ? [related.id] : [])
  let visibleTasks:Set<string>|undefined
  const decisions=req ? ctx.data.decisions.flatMap(d=>{
    // Informational replies remain in get_work without changing the basis of a running job.
    if (d.req!==req.id || d.supersededBy || d.state!=='已解决' || (order && d.informational)) return []
    const ids:string[]=d.tasks?.length?d.tasks:d.task?[d.task]:[]
    if(ids.length && (!related || !ids.includes(related.id)))return []
    // A shared decision applies to every named task. Check the whole scope
    // against this lease, independently of siblings advancing in the queue.
    if(order && ids.length>1)visibleTasks??=new Set(req.tasks.flatMap((t:Row)=>{
      const link={kind:'task' as const,req,item:t,task:t},limits=resolve(link)
      return inScope(link,limits)&&permits(limits,ctx.actor.id,run.action)?[t.id]:[]
    }))
    return decisionView(d,visibleTasks??target).map(x=>pick(x,'id revision title answer rationale resolvedAt resolutionEvidence'))
  }) : []
  const bugs=kind==='bug' ? [item] : !req || !ctx.data.bugs.length ? [] : candidates(ctx)
    .filter(c=>c.kind==='bug' && c.req?.id===req.id && (!c.item.task || target.has(c.item.task)))
    .map(c=>c.item)
  const scenarios=scenarioView(req,item,kind)
  const knowledge=executionKnowledge(ctx,access.agent,work)
  const aggregate=order && (run.step==='integrate'||run.step==='review')
  const materials=order ? {
    scopeRevision:req!.scopeRevision,prototype:pick(req!,'prototypeBody prototypeTitle'),
    rules:req!.prototypeRules?.map((v:Row)=>pick(v,'item value')),
    copy:req!.prototypeCopy?.map((v:Row)=>pick(v,'item value')),
    attachments:[...req!.attachments??[],...req!.prototypes??[],
      ...extractInlineAttachmentUrls(req!.desc).map(url=>({url})),
      ...extractInlineAttachmentUrls(req!.prototypeBody).map(url=>({url}))].map((v:Row)=>pick(v,'id name url mime size')),
  } : undefined
  // A repair starts at the failed delivery. Rework also consumes every in-scope closed repair.
  const previous:string[]=[]
  if(order && kind==='bug' && work.task?.code){
    const parent={kind:'task' as const,req,item:work.task,task:work.task}
    const parentRules=resolve(parent)
    if(inScope(parent,parentRules)&&permits(parentRules,ctx.actor.id,run.action))previous.push(work.task.code)
  }
  if(order && task && run.action==='develop')for(const issue of ctx.data.bugs){
    if(issue.task!==task.id || issue.req!==req!.id || issue.state!=='已关闭' || !issue.rounds?.at(-1)?.pass)continue
    const link={kind:'bug' as const,req,item:issue,task}
    const limits=resolve(link)
    if(inScope(link,limits)&&permits(limits,ctx.actor.id,run.action))previous.push(issue.code)
  }
  const assistance=order && task?.assists?.map((entry:Row)=>{
    const row=pick(entry,'kind reason result helper declined receivedAt')
    if(!entry.supportTask||entry.declined||run.action!=='develop')return row
    const support=req!.tasks.find((t:Row)=>t.id===entry.supportTask)
    if(!support||support.owner!==entry.helper||!evidenceCurrent(req!,support))return row
    const link={kind:'task' as const,req,item:support,task:support},limits=resolve(link)
    if(limits.paused||limits.mode!=='auto'||!inScope(link,limits)||!permits(limits,ctx.actor.id,'develop'))return row
    // The helper sees what to check. Only a returned, still-current result
    // can become an input to the original developer's next run.
    if(!entry.resolvedAt&&entry.helperId===ctx.actor.id)row.supportTask=support.id
    if(entry.supportCode && entry.supportCode===support.code){
      row.supportTask=support.id
      row.supportCode=support.code
      if(run.step==='develop'&&!previous.includes(support.code))previous.push(support.code)
    }
    return row
  })
  const returned=order && task && run.action==='develop' && ctx.data.runs.findLast(r=>r.orderId===req!.id &&
    r.step==='integrate' && r.outcome==='驳回' && r.resultId===task.id && r.endedAt>=task.rounds?.at(-1)?.time)
  // Recheck the current grant and the exact delivery before sharing any
  // conflicting input. An incomplete replay must stop before local work.
  const mergeInputs=returned?._mergeSources?.flatMap((src:Row)=>{
    const other=req!.tasks.find((t:Row)=>t.id===src.id)
    if(!other||other.revision!==src.revision||other.code!==src.code||other.state!=='已完成'||!evidenceCurrent(req!,other))return []
    const link={kind:'task' as const,req,item:other,task:other},limits=resolve(link)
    if(limits.paused||limits.mode!=='auto'||!inScope(link,limits)||!permits(limits,ctx.actor.id,'develop'))return []
    return [src.code]
  })
  const candidate=aggregate && run.step==='review'?latestCandidate(ctx,req!):undefined
  const body={
    ...(order && {workflow:{step:run.step,base:order.base,repository:order.repository,environment:order.environment,
      clauses:clauses(req!),materials,previous,...(run._retryDraft&&{failedTestDraft:run._retryDraft}),
      ...(returned&&{integrationFailure:pick(returned,'category reason manifest')}),
      ...(mergeInputs&&{mergeInputs:mergeInputs.length===returned._mergeSources.length?mergeInputs:null}),
      ...(run.step==='plan' && run.failures>0 && {planningRetry:run.failures}),
      ...((run.step==='plan'||aggregate)&&{ends:req!.ends,tasks:req!.tasks.map((v:Row)=>pick(v,'id key end title criteria dependsOn'))}),
      ...(item.rounds?.at(-1)?.manualSubmission===true&&{manualSubmission:true}),
      ...(task&&{feedback:task.rounds?.at(-1)?.feedback?.map((v:Row)=>pick(v,'reason criterion path device region candidateBuild')),
        rejection:task.rounds?.at(-1)?.pass===false?task.rounds.at(-1).verdict:undefined}),...(aggregate&&composition(ctx,req!)),
      ...(candidate && {candidate:pick(candidate,'code build preview expiresAt evidence risk')}),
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
        const basis=t.rounds.at(-1).basis?.map((b:Row)=>pick(b,'criterion api schema environment'))
        if(basis?.some((b:Row)=>b.api||b.schema||b.environment))row.basis=basis
      }
      return row
    }),
    hiddenDependencies:(task?.dependsOn?.length ?? 0)-deps.length,
    bugs:bugs.map(b=>({...pick(b,'id revision title desc expect state block build'),...reproductionView(b)})),
    decisions, delivery:evidence?.delivery ?? null, verification:evidence?.verification ?? [],
    scope:{actorId:ctx.actor.id,grantExpiresAt:access.agent.expiresAt,policyRevision:rules.revision,
      capabilities:access.capabilities.filter(a=>(a===run.action || (a==='report' && !!req)) && rules.capabilities.includes(a)),
      limits:rules.limits?.map(l=>pick(l,'kind id revision')) ?? [],
      ...pick(run,'id kind action workId workRevision round resources workspace deadline maxCost'),
      // The first uncapped meter reading supplies a unit, not a new grant.
      costUnit:run.maxCost==null ? null : run.costUnit},
  }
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
  const contentId=digest(JSON.stringify({...body,requirement}))
  const ref=pick(run,'id revision workId workRevision kind action expiresAt deadline')
  const parent=kind==='requirement'?undefined:req
  const handoff=ctx.data.handoffs.some(h=>h.kind===kind && h.workId===item.id && h.action===run.action)
  const guideTopics=workTopics(kind,run.action,item,parent,handoff || !!run.conflicts?.length,run.step)
  const skills=matchingSkills(installedGuides(ctx),item,parent,run.action,guideTopics)
  // Revocation invalidates replay of the old instructions. Consuming the last
  // allowed use does not change the business inputs or invalidate the work.
  const snapshotId=digest(JSON.stringify(skills.length ? [contentId,ref,skills] : [contentId,ref]))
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
  return structuredClone({...body,...(contacts.length&&{assistanceTargets:contacts}),...(skills.length && {skills}),...(guideTopics.length && {guideTopics}),run:ref,contentId,snapshotId,stale:false})
}
