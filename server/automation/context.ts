import type { Context } from '../core.ts'
import { candidates, digest, rights, type Row, type Work } from './queue.ts'
import { policyForWork } from './limits.ts'
import { decisionView, pick, reproductionView, scenarioView, visibleDependencies } from './view.ts'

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
  const target=new Set<string>(task ? [task.id] : [])
  const decisions=req ? ctx.data.decisions.flatMap(d=>{
    if (d.req!==req.id || d.supersededBy || d.state!=='已解决' || (d.task && !target.has(d.task))) return []
    return decisionView(d,target).map(x=>pick(x,'id revision title answer rationale resolvedAt resolutionEvidence'))
  }) : []
  const bugs=kind==='bug' ? [item] : !req || !ctx.data.bugs.length ? [] : candidates(ctx)
    .filter(c=>c.kind==='bug' && c.req?.id===req.id && (!c.item.task || target.has(c.item.task)))
    .map(c=>c.item)
  const scenarios=scenarioView(req,item,kind)
  const body={
    ...(scenarios.length&&{scenarios}),
    project:{id:ctx.projectId,prefix:ctx.prefix},
    version:version ? pick(version,'name state date revision') : null,
    requirement:req ? pick(req,'id revision title desc criteria design baseline stage version scopeRevision') : null,
    task:task ? pick(task,'id revision title desc criteria end state needsReview') : null,
    dependencies:deps.map(t=>pick(t,'id revision title state build')),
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
    title:req.executionTitle ?? req.title,discussionCount:req.comments?.length ?? 0,
    ...(kind==='bug' && {linkedRevision:work.task.revision,pending:req.pendingDecisions ?? [],
      hold:req.hold ? pick(req.hold,'stage time') : null}),
  } : body.requirement
  const contentId=digest(JSON.stringify({...body,requirement}))
  const ref=pick(run,'id revision workId workRevision kind action expiresAt deadline')
  return structuredClone({...body,run:ref,contentId,snapshotId:digest(JSON.stringify([contentId,ref])),stale:false})
}
