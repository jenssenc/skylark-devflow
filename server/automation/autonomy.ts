import type { z } from 'zod'
import type { Context } from '../core.ts'
import { contentRevision, pm, record, saveTask, type Requirement } from '../work/model.ts'
import { change } from './lifecycle.ts'
import { reviewImpact } from '../work/evidence.ts'
import { evidenceCurrent } from '../work/basis.ts'
import { autonomousOrder, commitId, type executionProfile } from './contract.ts'
import { permits, policyForWork, versionOpen } from './limits.ts'
import { activeAgent, conflict, deny, digest, inScope, invalid, now, policy, samePersonOrIssuer, type Candidate, type Row, type Work } from './queue.ts'

type Profile = z.infer<typeof executionProfile>
export type Order = z.infer<typeof autonomousOrder> & {base?:string, candidates:Row[], approvedBy:string}
export function enableOrder(ctx:Context, req:Requirement, raw:unknown) {
  const parsed=autonomousOrder.safeParse(raw)
  if(!parsed.success) invalid('请核对自主执行的仓库和环境别名')
  const rules=policy(ctx)
  if(!pm(ctx) || rules.mode!=='auto' || rules.paused) deny('只有获权产品负责人可在已启用的全自动项目中选择自主执行')
  if(!req.version || !req.criteria?.length || !req.desc.trim() || !req.ends.length) invalid('自主执行需要排期、需求说明、涉及端和验收条款，仍可按原方式保存')
  if(req.owner) invalid('请保留已有负责人，只有未指派的需求可启用自主执行')
  if(!inScope({kind:'requirement',item:req,req},rules)) deny('需求超出当前授权范围')
  req.autonomy={...parsed.data,candidates:[],approvedBy:ctx.actor.id}
}

export function clauses(req:Row) {
  return (req.criteria??[]).map((text:string,index:number)=>({id:req.id+'@'+(req.scopeRevision??1)+'/'+(index+1),text}))
}
export function uncovered(req:Row, tasks:Row[]=req.tasks) {
  const covered=new Set(tasks.flatMap(t=>t.direct ? req.criteria : t.criteria??[]))
  return clauses(req).filter((c:Row)=>!covered.has(c.text))
}
export function validatePlan(req:Row, tasks:Row[]) {
  if(!req.autonomy)return
  const all=[...req.tasks,...tasks]
  const missing=uncovered(req,all)
  if(missing.length) conflict('计划遗漏验收条款 '+missing.map((c:Row)=>c.id).join('、'))
  if(req.ends.some((e:string)=>!all.some(t=>t.end===e))) conflict('计划未覆盖全部涉及端')
  if(tasks.some(t=>!t.criteria?.length || !t.criteria.every((c:string)=>req.criteria.includes(c)))) invalid('请逐项引用父需求当前的验收条款')
}
export function linkedIssues(ctx:Context,req:Row) {
  const ids=new Set(req.tasks.map((t:Row)=>t.id))
  return ctx.data.bugs.filter(b=>b.req===req.id||ids.has(b.task))
}
// Bind the entire candidate to the current task rounds and every accepted repair.
// No wall clock, comment, unrelated progress or JSONB object ordering in the key.
export function composition(ctx:Context,req:Row) {
  const issues=linkedIssues(ctx,req)
  const sources:Row[]=[]
  for(const t of req.tasks){
    const d=t.rounds?.at(-1)
    if(t.state!=='已完成'||!d?.pass||!evidenceCurrent(req as Requirement,t))return
    if(d.manualSubmission===true && !d.automatic){
      if(!d.byId||!d.evidence||!d.build||d.build===d.code||!d.checks?.length)return
    }else if(d.automatic?.tests?.status!=='passed')return
    sources.push({kind:'task',id:t.id,code:t.code,build:t.build,round:t.round,revision:t.revision})
  }
  for(const b of issues){
    if(b.state==='已撤销') continue
    const d=b.rounds?.at(-1)
    if(b.state!=='已关闭'||!d?.pass||!d.code||!d.build||!d.tester)return
    sources.push({kind:'bug',id:b.id,code:d.code,build:d.build,round:d.round,revision:b.revision})
  }
  if(!req.tasks.length || !req.criteria?.length || req.ends.some((end:string)=>!req.tasks.some((t:Row)=>t.end===end)) || uncovered(req).length || sources.some(s=>!commitId.safeParse(s.code).success))return
  const manifest=digest(JSON.stringify([req.id,req.version,req.scopeRevision,req.criteria,req.autonomy.base,
    sources.map(s=>[s.kind,s.id,s.code,s.build,s.round,s.revision])]))
  return {sources,manifest}
}
// Rebuilding the same commit can change the artifact or the set of verified inputs.
// A signed record outlives its preview only for that exact reviewed candidate.
export function signedCandidate(sign:Row|undefined,candidate:Row){
  return !!sign && !!candidate.review?.pass && sign.candidate===candidate.code &&
    sign.candidateBuild===candidate.build && sign.manifest===candidate.manifest && sign.reviewRun===candidate.review.runId
}
export function latestCandidate(ctx:Context,req:Row) {
  const last=req.autonomy?.candidates.at(-1)
  if(last && last.manifest===composition(ctx,req)?.manifest && !last.rejected &&
      (signedCandidate(req.acceptance,last) || Date.parse(last.expiresAt)>now(ctx)))return last
}
export function stepFor(ctx:Context,w:Work) {
  const {req,item,kind}=w
  if(!req?.autonomy)return
  if(kind==='requirement'){
    if(!req.tasks.length)return 'plan'
    if(uncovered(req).length||req.ends.some((end:string)=>!req.tasks.some((t:Row)=>t.end===end)))return 'plan'
    if(!composition(ctx,req))return
    const last=latestCandidate(ctx,req)
    return !last?'integrate':!last.review?'review':undefined
  }
  if(kind==='task' && item.state==='待协助' && item.helper && item.assists?.at(-1)?.helperId)return 'assist'
}
export function orderRuns(ctx:Context,req:Row){return ctx.data.runs.filter(r=>r.orderId===req.id)}
function independent(ctx:Context,req:Row,profile:Profile,workspace:string,work:Work,review:boolean) {
  const issues=linkedIssues(ctx,req)
  const items:Row[]=review?[...req.tasks,...issues]:work.kind==='bug'?[work.item]:
    [work.item,...issues.filter(issue=>issue.task===work.item.id&&issue.state==='已关闭')]
  const issuer=ctx.data.agents.find(a=>a.id===ctx.actor.id)?.issuedBy
  if(items.some(t=>samePersonOrIssuer(ctx,t,ctx.actor.id,ctx.actor.name)||t.rounds?.some((d:Row)=>
    d.byId===ctx.actor.id||issuer&&d.byId===issuer)))return false
  return !orderRuns(ctx,req).some(r=>r.action!=='verify' && (review||items.some(t=>t.id===r.workId)) &&
    (r.agentId===ctx.actor.id || r.worker===profile.worker || r.workspace===workspace))
}
function canAggregate(ctx:Context,req:Row,action:'plan'|'verify') {
  const resolve=policyForWork(ctx,policy(ctx))
  function visible(w:Work){
    const rules=resolve(w)
    return rules.mode==='auto' && !rules.paused && inScope(w,rules) && permits(rules,ctx.actor.id,action)
  }
  return req.tasks.every((item:Row)=>visible({kind:'task',req,item,task:item})) &&
    linkedIssues(ctx,req).every(item=>visible({kind:'bug',req,item,task:req.tasks.find((t:Row)=>t.id===item.task)}))
}
export function orderBlock(ctx:Context,w:Work,action:string) {
  const req=w.req
  if(!req?.autonomy)return ''
  if(!req.version || !versionOpen(ctx,req.version) || req.hold || req.manualHold || req.state!=='已排期')return '需求或版本未开放'
  if(!req.desc?.trim()||!req.criteria?.length||!req.ends?.length)return '缺少执行依据或验收条款'
  if(w.kind!=='requirement' && w.kind!=='bug' && uncovered(req).length)return '等待协调端补齐父条款'
  if(ctx.actor.kind==='agent' && w.kind==='requirement' && req.tasks.length && !canAggregate(ctx,req,action==='verify'?'verify':'plan'))return '缺少组合所需的分项授权'
  return orderLimit(ctx,req)
}
function orderLimit(ctx:Context,req:Row){
  const runs=orderRuns(ctx,req),budget=req.autonomy.budget
  if(budget){
    if(runs.some(r=>r.state!=='运行中' && (r.cost==null || r.costUnit!==budget.unit)))return '整单费用未核实'
    if(runs.reduce((sum,r)=>sum+(r.cost??0),0)>=budget.limit)return '整单费用已达上限'
  }
  const retries=runs.filter(r=>r.state==='已失败'||r.outcome==='驳回').length
  if(retries>policy(ctx).maxRetries)return '整单返工次数超限，等待人工核对'
  return ''
}
export function workerReason(ctx:Context,w:Work & {action:string},p:Row) {
  const req=w.req,profile:Profile=p.profile
  // Workers bound to an isolated repository cannot accidentally execute unrelated work.
  if(!req?.autonomy)return profile?'普通工作使用原领取入口':''
  const a=req.autonomy,step=w.kind==='requirement' && w.action==='develop'?'develop':stepFor(ctx,w)??w.action
  if(!profile||!p.workspace)return '请提供自主执行能力和独立工作区'
  if(!profile.steps.includes(step as Profile['steps'][number]))return '执行端未就绪于当前步骤'
  if(a.repository!==profile.repository||a.environment!==profile.environment)return '仓库或环境不匹配'
  if(a.base&&a.base!==profile.base)return '执行基线已变化'
  if((step==='verify'||step==='review') && a.browser && !profile.browser)return '验证需要浏览器'
  if((a.budget||policy(ctx).maxCost!=null) && profile.metered!==true)return '当前执行端不支持实际费用计量'
  if(w.action==='verify' && !independent(ctx,req,profile,p.workspace,w,step==='review'))return '缺少独立验证资格'
  const ends=w.task?[w.task.end]:req.ends
  if(step!=='assist' && !ends.every((e:string)=>profile.ends.includes(e)))return '涉及端不匹配'
  if(ctx.data.runs.some(r=>r.state==='运行中' && (r.worker===profile.worker || r.workspace===p.workspace)))return '执行端或工作区正在使用'
  // No competing reservations against a single cumulative meter.
  if(a.budget && orderRuns(ctx,req).some(r=>r.state==='运行中'))return '等待核对上一步实际费用'
  return ''
}
export function orderMetadata(ctx:Context,w:Work,profile:Profile,action:string){
  const req=w.req
  if(!req?.autonomy)return {}
  req.autonomy.base??=profile.base
  const budget=req.autonomy.budget
  const prior=orderRuns(ctx,req).reduce((sum,r)=>sum+(r.cost??0),0)
  const limit=policy(ctx)
  if(budget && limit.maxCost!=null && budget.unit!==limit.costUnit) conflict('整单与单轮费用单位不一致')
  return {orderId:req.id,worker:profile.worker,step:stepFor(ctx,w)??action,
    ...(budget&&{maxCost:Math.min(budget.limit-prior,limit.maxCost??Infinity),costUnit:budget.unit})}
}

// A failed merge or build has no candidate. Only the holder of the current
// integration lease may route this exact combination back to one of its sources.
export function returnIntegration(ctx:Context,w:Work,run:Row,p:Row,maxRetries:number){
  const req=w.req as Requirement
  if(!req?.autonomy || w.kind!=='requirement'||run.step!=='integrate'||run.action!=='plan'||
    !['compile','test','conflict'].includes(p.category))deny('仅限本轮组合失败后退回来源任务')
  const inputs=composition(ctx,req)
  const task=req.tasks.find(t=>t.id===p.rework.task)
  if(!task || !inputs || inputs.manifest!==p.rework.manifest)conflict('组合或返工对象已经变化')
  const rejections=run.rejections+1
  const exceeded=rejections>maxRetries
  // Reproduce a conflict from the exact, already verified inputs. An adapter
  // cannot inject another repository, commit or work item into the retry.
  const before=inputs.sources.slice(0,inputs.sources.findIndex(s=>s.kind==='task' && s.id===task.id))
  task.state='待返工'
  reviewImpact(ctx,req,[task],'组合失败，等待前置返工')
  saveTask(ctx,req,task,'workflow.rework','组合失败 · '+p.reason.slice(0,200))
  return change(ctx,'automation.fail',run,{state:exceeded?'已失败':'已完成',category:p.category,reason:p.reason,
    rejections,outcome:'驳回',resultId:task.id,manifest:inputs.manifest,workRevision:req.revision,retryAt:'',
    ...(p.category==='conflict'&&{_mergeSources:before})})
}

export function workflowResult(ctx:Context,work:Work,run:Row,command:string,p:Row) {
  const req=work.req as Requirement
  if(!req?.autonomy || work.kind!=='requirement' || req.id!==p.id || run.orderId!==req.id)deny()
  contentRevision(req,p.revision)
  const inputs=composition(ctx,req)
  if(!inputs || p.manifest!==inputs.manifest)conflict('组合来源已变化，请重新核对所有任务和修复')
  const step=stepFor(ctx,work)
  if(step!==run.step) conflict('候选状态已变化')
  if(command==='workflow.integrate' && step==='integrate' && run.action==='plan'){
    const url=new URL(p.preview)
    if(p.code===p.build || (url.protocol!=='https:' && !(url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash ||
      !(Date.parse(p.expiresAt)>now(ctx)))invalid('须提供无凭据且未过期的体验入口')
    if(req.autonomy.candidates.some(c=>c.build===p.build && (c.code!==p.code || c.manifest!==p.manifest))) conflict('构建标识已关联其他组合')
    if(inputs.sources.some(s=>s.kind==='bug') && inputs.sources.some(s=>s.kind==='task'&&s.code===p.code)
        && inputs.sources.some(s=>s.kind==='bug'&&s.code!==p.code))conflict('不能以原任务提交替代含修复的集成候选')
    req.autonomy.candidates.push({...inputs,code:p.code,build:p.build,preview:p.preview,expiresAt:p.expiresAt,
      evidence:p.evidence,risk:p.risk,byId:ctx.actor.id,time:ctx.now,runId:run.id})
    record(ctx,req,command,'生成组合候选，等待独立回归 · '+p.build)
  }else if(command==='workflow.review' && step==='review' && run.action==='verify'){
    const candidate=latestCandidate(ctx,req)
    if(!candidate || candidate.build!==p.build || candidate.code!==p.code || candidate.byId===ctx.actor.id) conflict('候选与当前验证不符')
    const terms=clauses(req)
    if(p.checks.length!==terms.length || !terms.every((t:Row)=>p.checks.some((c:Row)=>c.id===t.id)))conflict('须逐项核对全部父条款，未测不能通过')
    const failed=p.checks.filter((c:Row)=>!c.pass)
    candidate.review={checks:p.checks,byId:ctx.actor.id,runId:run.id,time:ctx.now,pass:!failed.length}
    if(failed.length){
      const task=req.tasks.find(t=>t.id===p.returnTo)
      if(!task || !failed.some((f:Row)=>task.direct||task.criteria?.includes(terms.find((t:Row)=>t.id===f.id).text)))invalid('请指定与失败条款相关的返工任务')
      candidate.rejected=true
      task.state='待返工'
      reviewImpact(ctx,req,[task],'组合回归未通过，等待前置返工')
      saveTask(ctx,req,task,'workflow.rework','组合回归未通过 · '+failed[0].evidence.slice(0,200))
    }else record(ctx,req,command,'组合回归通过，等待产品验收 · '+p.build)
  }else deny('动作与本轮工作不符')
  return {id:req.id,revision:req.revision,build:p.build}
}
export function requireCandidate(ctx:Context,req:Requirement){
  if(!req.autonomy)return
  const candidate=latestCandidate(ctx,req)
  if(orderRuns(ctx,req).some(r=>r.state==='运行中'||['已暂停','状态未知','已撤销'].includes(r.state)))conflict('仍有运行或未核清的外部作业')
  const reason=orderLimit(ctx,req)
  if(reason)conflict(reason)
  if(!candidate?.review?.pass)conflict('缺少同一组合的全部条款、修复和独立回归证据')
  const implementation:Row[]=[...req.tasks,...linkedIssues(ctx,req)]
  if(ctx.actor.kind!=='human'||orderRuns(ctx,req).some(r=>r.agentId===ctx.actor.id)||
    implementation.some(t=>t.rounds?.some((d:Row)=>d.byId?d.byId===ctx.actor.id:d.by===ctx.actor.name)||
      (t.owner===ctx.actor.name&&t.claimedAt)))deny('须由未参与实现和修复的产品负责人签收')
  return {candidate:candidate.code,candidateBuild:candidate.build,manifest:candidate.manifest,reviewRun:candidate.review.runId}
}

// A PM can see gaps before opting in. This projection cannot reserve work or
// guarantee that a connected client has the tools or capacity to run it.
export function orderReadiness(ctx:Context,req?:Row){
  const project=policy(ctx)
  const limits=req?policyForWork(ctx,project)({kind:'requirement',item:req,req}):project
  const agents=ctx.data.agents.map(a=>activeAgent(ctx,a.id)).filter((a):a is Row=>!!a)
  const roles=['develop','verify','plan'] as const
  const forRole=(role:typeof roles[number])=>agents.filter(a=>a.capabilities.includes(role)&&permits(limits,a.id,role))
  const missing=roles.filter(role=>!forRole(role).length)
  const unseen=roles.filter(role=>!missing.includes(role)&&!forRole(role).some(a=>
    ['daemon','scheduled'].includes(a.clientMode)&&Date.parse(a.lastSeen)>now(ctx)-120000))
  const independent=forRole('verify').some(qa=>['develop','plan'].every(role=>forRole(role as 'develop'|'plan').some(a=>a.id!==qa.id)))
  return {missing,unseen,independent}
}
const steps={plan:'协调端拆分或补齐条款',develop:'研发端提交交付',assist:'指定协助端交回结果',fix:'修复端提交修复',
  verify:'独立测试端复验',integrate:'协调端构建组合版本',review:'独立测试端回归组合版本',maintain:'维护端处理'}
// Queue entries are computed from business facts on every read and claim. An
// absent integration or retest therefore needs no second ticket or write path.
export function followUp(ctx:Context,c:Candidate,reason:string){
  const step=c.kind==='requirement'&&c.action==='develop'?'develop':stepFor(ctx,c)??c.action
  const run=c.last
  const live=run?.state==='运行中' && Date.parse(run.expiresAt)>now(ctx)
  const retryAt=run?.retryAt&&Date.parse(run.retryAt)>now(ctx)?run.retryAt:c.autoAfter
  const decision=reason==='等待产品决定'
  const subject=c.task?.id??c.item.id
  const pending=decision&&ctx.data.decisions.find(d=>d.req===c.req?.id&&!d.informational&&d.state==='待决策'&&
    (!d.task&&!d.tasks?.length||d.task===subject||d.tasks?.includes(subject)))
  const condition=live?'核对进度和执行权，未交回前不另派':decision?'产品负责人答复后重新检查其余阻塞':
    retryAt?'到期后重新核对领取资格':reason.includes('人工核对')||reason.includes('人工处理')?'核清原作业、现场与回执后接管或交回':
    reason||'按原工作项和当前授权领取'
  const reviewAt=live?run!.expiresAt:retryAt||pending?.dueAt
  // The project time limit is only a reminder for waiting work. Never expire
  // ownership or extend a running lease based on an inspection timestamp.
  const anchor=Date.parse(retryAt||run?.endedAt||c.item.updated)
  const due=live?run!.deadline:pending?.dueAt||(Number.isFinite(anchor)?new Date(anchor+c.rules.maxMinutes*60000).toISOString():undefined)
  return {step,next:steps[step],condition,reviewAt,escalateAt:due,
    recipient:decision?'产品负责人':live||run?.state==='已失败'||!c.eligibleCount&&reason?'自动化管理者':'协调负责人'}
}
// Computed on the detached human view. An online heartbeat alone is not proof of readiness.
export function orderSummary(ctx:Context,req:Row,queue:Candidate[]){
  const candidate=latestCandidate(ctx,req)
  const entries=queue.filter(c=>c.req?.id===req.id)
  const jobs=orderRuns(ctx,req)
  const active=jobs.filter(r=>r.state==='运行中'&&Date.parse(r.expiresAt)>now(ctx))
  const open=entries.find(c=>!c.reason)
  const reason=entries.find(c=>c.reason)?.reason
  const waiting=jobs.findLast(r=>['已暂停','状态未知','已撤销'].includes(r.state))
  const {missing,independent}=orderReadiness(ctx,req)
  const stopped=entries.find(c=>c.last?.state==='已失败' && !c.last.retryAt)?.last
  const notice=stopped?{workId:stopped.workId,reason:stopped.reason,runId:stopped.id}:undefined
  const stop=orderLimit(ctx,req) || (req.hold||req.manualHold?'需求已暂停':
    ctx.data.decisions.some(d=>d.req===req.id&&!d.informational&&d.state==='待决策')?'等待产品决定':
    jobs.some(r=>['已暂停','状态未知','已撤销'].includes(r.state)||r.state==='运行中'&&Date.parse(r.expiresAt)<=now(ctx))?'等待核对外部作业':'')
  const ready=!!candidate?.review?.pass && !stop && !active.length
  const state=req.acceptance?(candidate && signedCandidate(req.acceptance,candidate)?'已签收':'签收依据已变化，等待复核'):ready?'技术交付完成，等待产品验收':active.length?'执行中':stop?stop:
    open?open.availability||'等待匹配的执行端':reason||waiting?.reason||'等待协调核对'
  const pending=entries.map(c=>({id:c.item.id,eligible:c.eligibleCount,reason:c.reason||c.availability,
    ...followUp(ctx,c,c.reason)}))
  if(!pending.length&&!ready&&!req.acceptance){
    // An incomplete or historical record is never synthesized into a pass.
    pending.push({id:req.id,eligible:0,reason:state,step:'plan',next:'核对缺少的交付或复验依据',
      condition:'补齐可核对的原始证据后重新检查',recipient:'协调负责人',reviewAt:req.updated,escalateAt:req.updated})
  }
  return {state,missing,independent,notice,pending,uncovered:uncovered(req).map((c:Row)=>c.id),active:active.length,
    ...(candidate&&{build:candidate.build,code:candidate.code,manifest:candidate.manifest,preview:candidate.preview,expiresAt:candidate.expiresAt,
      verified:ready,risk:candidate.risk,evidence:candidate.evidence,
      results:candidate.review?.checks.map((result:Row)=>({...result,term:clauses(req).find((term:Row)=>term.id===result.id)?.text})),
      checks:candidate.review?.checks?.length??0,repairs:candidate.sources.filter((s:Row)=>s.kind==='bug').length})}
}
