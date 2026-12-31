import type {Context} from '../core.ts'
import {contributed} from '../../src/work/coverage.ts'
import {commitId,distinctBuild} from './contract.ts'
import {evidenceCurrent,reviewTerms} from '../work/basis.ts'
import {record, saveTask, type Requirement, type Task} from '../work/model.ts'
import {checkSupport, resume, validateDependencies} from '../work/tasks.ts'
import {dependencyWait, invalidHelper} from './continuity.ts'
import {permits, policyForWork} from './limits.ts'
import {activeAgent, conflict, deny, digest, inScope, invalid, policy, type Row} from './queue.ts'

// An adjustment is derived from the original open request or stopped job. A
// queue rescan never manufactures new work, a new lease or another retry.
export function adjustable(ctx:Context,t:Row){
  return t.state==='待领取'&&!t.direct&&!t.owner&&!t.assignedTo&&!t.claimedAt&&!t.helper&&!t.pendingDecisions?.length&&
    !t.rounds?.length&&!t.code&&!t.build&&!ctx.data.runs.some(r=>r.workId===t.id&&r.kind==='task')
}
// The integrator already selected one source on the rejected manifest. A
// first conflict can go straight back only if that author can replay every
// preceding input. Never hand out a partially visible set of commits.
export function conflictSources(ctx:Context,req:Row,run:Row,agentId:string):Row[]|null{
  if(!run._mergeSources?.length||run._scopeRevision!==(req.scopeRevision??1)||run._base!==req.autonomy.base||
      run._version!==req.version||!activeAgent(ctx,agentId)?.capabilities.includes('develop'))return null
  const resolve=policyForWork(ctx,policy(ctx)),sources:Row[]=[]
  for(const src of run._mergeSources){
    const task=req.tasks.find((t:Row)=>t.id===src.id)
    if(!task||task.revision!==src.revision||task.round!==src.round||task.code!==src.code||task.build!==src.build||
        task.state!=='已完成'||!evidenceCurrent(req,task))return null
    const link={kind:'task' as const,req,item:task,task},limits=resolve(link)
    if(limits.paused||limits.mode!=='auto'||!inScope(link,limits)||!permits(limits,agentId,'develop'))return null
    sources.push(task)
  }
  return sources
}

export function coordination(ctx:Context,req:Row):Row|undefined{
  if(!req.autonomy||!req.tasks.length||req.acceptance||req.hold||req.manualHold)return
  const history:Row[]=req.autonomy.adjustments??[]
  for(const t of req.tasks){
    const h=t.helper&&t.assists?.at(-1)
    if(h?.newTask&&!h.supportTask&&!h.resolvedAt&&!invalidHelper(ctx,{kind:'task',req,item:t,task:t})){
      const {title,end,criteria}=h.newTask
      return {id:h.id,task:t.id,kind:'change',reason:h.reason,helper:h.helper,newTask:{title,end,criteria}}
    }
  }
  const latest=new Map<string,Row>()
  for(const r of ctx.data.runs)if(r.orderId===req.id&&r.step!=='plan')latest.set(r.workId,r)
  for(const t of req.tasks){
    if(t.pendingDecisions?.length||t.helper||t.pendingImpact)continue
    if(t.dependsOn?.length&&adjustable(ctx,t)){
      const reason=dependencyWait(req,t)
      if(reason)return {id:digest(JSON.stringify([t.id,t.revision,t.dependsOn,reason])),kind:'dependency',task:t.id,reason}
    }
    if(!['进行中','待返工'].includes(t.state))continue
    const last=latest.get(t.id),parent=latest.get(req.id)
    const failed=last?.state==='已失败'&&last.retryAt&&last.workRevision===t.revision&&last.failures>=2&&
      ['compile','test','conflict'].includes(last.category)?last:undefined
    const round=t.rounds?.at(-1)
    const qa=last?.state==='已完成'&&last.command==='task.verify'&&last.outcome==='驳回'&&last.rejections>=2&&
      last.workRevision===t.revision&&t.state==='待返工'&&round?.pass===false?last:undefined
    const returned=parent&&parent.state==='已完成'&&parent.outcome==='驳回'&&t.state==='待返工'&&last?.state!=='运行中'&&
      (parent.step==='integrate'&&parent.resultId===t.id&&parent.endedAt>=round?.time&&
        (parent.rejections>=2||parent.category==='conflict'&&!conflictSources(ctx,req,parent,round.byId))||
       parent.step==='review'&&parent._returnTask===t.id&&parent._returnRound===t.round&&parent.rejections>=2)?parent:undefined
    const run=failed??qa??returned
    if(!run||run._scopeRevision!==(req.scopeRevision??1)||run._base!==req.autonomy.base||run._version!==req.version||history.some(a=>a.id===run.id))continue
    const review=run.step==='review'?req.autonomy.candidates.at(-1)?.review:undefined
    const evidence=review?.runId===run.id?review.checks.find((c:Row)=>c.pass===false)?.evidence:undefined
    const reason=run.reason||(qa&&round.verdict)||evidence||'组合多次退回，请调整修复方案'
    return {id:run.id,task:t.id,kind:'failure',reason}
  }
}

export function supportRecipient(req:Row,t:Row){
  if(!req.autonomy||t.owner||t.state!=='待领取')return
  const source=req.tasks.find((s:Row)=>s.helper&&s.assists?.at(-1)?.newTask&&s.assists.at(-1).supportTask===t.id)
  return source?.assists.at(-1).helperId as string|undefined
}

// Both principals need access to both tasks, including the preferred helper.
// Replacing that helper is only possible before any work has started.
export function supportAssignment(ctx:Context,req:Row,task:Row,id:string){
  if(!req.autonomy||task.pendingImpact)return
  const origin=req.tasks.find((s:Row)=>s.helper&&s.assists?.at(-1)?.supportTask===task.id)
  const h=origin?.assists?.at(-1)
  if(!h?.helperId||!h.newTask||h.resolvedAt||id===h.byId||origin.state!=='待协助'||
    origin.pendingDecisions?.length||origin.pendingImpact||origin.helper!==h.helper||origin.owner!==h.by)return
  if(!activeAgent(ctx,id)?.capabilities.includes('develop'))return
  const work={kind:'task' as const,req,item:origin,task:origin}
  const resolve=policyForWork(ctx,policy(ctx)),limits=resolve(work)
  const target={kind:'task' as const,req,item:task,task},other=resolve(target)
  if(!activeAgent(ctx,h.byId)?.capabilities.includes('develop')||[work,target].some(w=>{
    const rules=w===work?limits:other
    return rules.mode!=='auto'||rules.paused||rules.maxCost===0||!inScope(w,rules)||
      ![h.byId,id].every(agent=>permits(rules,agent,'develop'))
  }))return
  if(id===h.helperId)return {origin,h,limits,reason:''}
  if(!adjustable(ctx,task))return
  const grant=activeAgent(ctx,h.helperId)
  const linked=req.autonomy.adjustments?.findLast((a:Row)=>a.id===h.id&&a.supportTask===task.id)
  const previous=ctx.data.runs.findLast(r=>r.orderId===req.id&&r.kind==='task'&&r.workId===origin.id)
  if(!linked||linked.scopeRevision!==(req.scopeRevision??1)||!previous?.automatic||previous.state!=='等待中'||
    previous.command!=='task.assist'||previous.agentId!==h.byId||previous._scopeRevision!==linked.scopeRevision||
    previous._version!==req.version||previous._base!==req.autonomy.base)return
  // Revocation is conclusive for an unclaimed task. Do not require another
  // heartbeat or a ready timestamp from the former recipient. A scheduled
  // worker with a valid grant, however, is not offline between invocations.
  if(!grant?.capabilities.includes('develop')||!permits(limits,h.helperId,'develop')||!permits(other,h.helperId,'develop'))
    return {origin,h,limits,reason:'原协助端授权已失效且未领取'}
  const ready=req.autonomy.ready?.['task/'+task.id+'/develop']
  if(grant.clientMode!=='daemon'||!ready)return
  const since=Math.max(Date.parse(ready),Date.parse(linked.at),Date.parse(grant.lastSeen??linked.at))
  if(!(since+Math.max(2,limits.orderLimits?.stallMinutes??limits.maxMinutes)*60000<=Date.parse(ctx.now)))return
  return {origin,h,limits,reason:'原常驻执行端离线且未领取'}
}

// Update the reply target in the same transaction as the real support claim.
// Keep the request, approved task, original recipient and independent QA intact.
export function takeSupport(ctx:Context,req:Requirement,task:Task){
  const assignee=supportRecipient(req,task)
  if(!assignee||assignee===ctx.actor.id)return
  const change=supportAssignment(ctx,req,task,ctx.actor.id)
  if(!change)conflict('协助任务仍需指定执行端领取')
  const {origin,h,reason}=change
  h.replacement={from:h.helper,fromId:h.helperId,at:ctx.now,reason}
  h.helper=origin.helper=ctx.actor.name
  h.helperId=h.recipientId=ctx.actor.id
  saveTask(ctx,req,origin,'task.supportReassigned',reason+'，'+ctx.actor.name+' 接续 '+task.id+' 并负责回复')
}

export function checkAdjustment(ctx:Context,req:Row,p:Row){
  const request=coordination(ctx,req),change=p.adjustment
  if(!request){
    if(change)conflict('协调请求已处理或已失效')
    if(!p.tasks.length)invalid('请提供拆分任务')
    return
  }
  if(change?.id!==request.id||!p.evidence)conflict('请按本轮协调请求提交调整依据')
  if(p.expectedTestDate!==undefined)deny('补充技术计划不能改排期')
  if(change.decline){
    if(request.kind!=='change'||p.tasks.length||change.supportTask||change.reorder?.length)invalid('拒绝协助不能同时修改计划')
  }else if(request.kind==='change'){
    if(!change.supportTask)invalid('请关联本轮协助任务')
  }else if(change.supportTask)invalid('非代码协助不能绑定工作')
  if(request.kind==='dependency'&&!change.reorder?.some((edit:Row)=>edit.id===request.task))invalid('请先修正发生循环或失效的依赖')
  if(p.tasks.some((add:Row)=>req.tasks.some((prior:Row)=>prior.title.trim()===add.title&&prior.end===add.end))||
    new Set(p.tasks.map((t:Row)=>JSON.stringify([t.title,t.end]))).size!==p.tasks.length)conflict('已有同端同名任务，请复用原工作')
  return request
}

// The parent lease owns only this plan revision. Newly created code work must
// be claimed separately. Recheck both ends and the final graph in the same transaction.
export function applyAdjustment(ctx:Context,req:Requirement,p:Row,request:Row,refs:Map<string,string>,run:Row){
  const change=p.adjustment,updates=change.reorder??[]
  const edited=new Set<string>()
  const resolve=(key:string)=>refs.get(key)||invalid('找不到唯一的前置任务')
  const rules=policyForWork(ctx,policy(ctx))
  for(const edit of updates){
    const t=req.tasks.find(t=>t.id===edit.id)
    if(!t||t.revision!==edit.revision||edited.has(edit.id)||!adjustable(ctx,t))conflict('只能调整同一修订、未指派且未开工的任务')
    const next=[...new Set<string>(edit.dependsOn.map(resolve))]
    if(JSON.stringify(next)===JSON.stringify(t.dependsOn??[]))invalid('任务前置没有变化')
    t.dependsOn=next
    edited.add(t.id)
  }
  const origin=req.tasks.find(t=>t.id===request.task)
  if(!origin||!req.autonomy)conflict('原协调请求已失效')
  let linked:Task|undefined
  if(request.kind==='change'){
    const h=origin.assists?.at(-1)
    if(!h?.newTask||!h.helperId||h.id!==request.id||h.resolvedAt||h.supportTask||origin.helper!==h.helper)conflict('协助请求已变化')
    if(change.decline){
      Object.assign(h,{declined:true,result:p.evidence,resolvedBy:ctx.actor.name,resolvedAt:ctx.now})
      delete origin.helper
      delete origin.reason
      resume(origin)
    }else{
      const ref=resolve(change.supportTask)
      linked=req.tasks.find(t=>t.id===ref)
      if(!linked||linked===origin||linked.end!==h.newTask.end||
          !h.newTask.criteria.every(term=>linked!.direct?req.criteria?.includes(term):linked!.criteria?.includes(term))||
          !(linked.owner===h.helper&&linked.claimedAt||adjustable(ctx,linked)&&!supportRecipient(req,linked)))
        conflict('协助任务须符合原端、条款和协作者归属')
      checkSupport(ctx,req,linked,h.helperId,h.byId)
      h.supportTask=linked.id
      validateDependencies(req,[linked.id],origin.id)
    }
    saveTask(ctx,req,origin,'task.coordinated',linked?'关联协助任务 '+linked.id:'协调端退回补项请求')
  }
  for(const t of req.tasks){
    if(!edited.has(t.id)&&!p.tasks.some((a:Row)=>a.key===t.key))continue
    const work={kind:'task' as const,item:t,req,task:t},scope=rules(work)
    if(scope.mode!=='auto'||scope.paused||!inScope(work,scope)||!permits(scope,ctx.actor.id,'plan')||!activeAgent(ctx,ctx.actor.id))deny('计划超出当前委托')
    validateDependencies(req,t.dependsOn??[],t.id)
    if(edited.has(t.id))saveTask(ctx,req,t,'task.dependencies','协调端更新前置任务')
  }
  const entry={id:request.id,task:origin.id,kind:request.kind,reason:request.reason,runId:run.id,by:ctx.actor.name,at:ctx.now,
    evidence:p.evidence,added:p.tasks.map((t:Row)=>resolve(t.key)),reordered:[...edited],supportTask:linked?.id,declined:!!change.decline,
    scopeRevision:req.scopeRevision??1}
  ;(req.autonomy.adjustments??=[]).push(entry)
  record(ctx,req,'workflow.adjust','协调端更新技术计划 · '+origin.id)
}

// A missing check can be collected again. Missing authorship, a disputed
// conclusion, a changed build or an unknown self-test require reconciliation.
export function recheckable(req:Row|undefined,t:Row){
  if(!req?.autonomy||req.acceptance||t.state!=='已完成'||t.helper||t.pendingImpact||t.needsReview?.length||
    t.pendingDecisions?.length||t.resumeState||evidenceCurrent(req as Requirement,t))return false
  const d=t.rounds?.at(-1),scope=req.scopeRevision??1
  if(!d?.byId||!d.by||d.pass!==true||!d.evidence||d.evidence!==t.evidence||d.feedback?.length||d.round!==t.round||
    d.code!==t.code||d.build!==t.build||!distinctBuild(d.code,d.build)||!commitId.safeParse(t.code).success||
    d.automatic?.tests?.status!=='passed'||d.scopeRevision!==scope||!Array.isArray(d.checks))return false
  if(d.checks.some((check:Row)=>check.scopeRevision===scope&&(!check.pass||check.build!==d.build||!check.verdict||
    !check.by||check.by===d.by||check.byId===d.byId||check.by===t.owner)))return false
  const terms=reviewTerms(req as Requirement,t as Task,d)
  if(!terms.length||d.basis&&terms.some(term=>!d.basis.some((b:Row)=>b.criterion===term&&b.code===d.code&&b.build===d.build)))return false
  return terms.some(term=>!d.checks.some((check:Row)=>check.scopeRevision===scope&&check.criteria?.includes(term)&&
    !contributed(t.rounds,check.by,check.byId,check.issuedBy)))
}
