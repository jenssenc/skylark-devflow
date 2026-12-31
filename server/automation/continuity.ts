import type {Context} from '../core.ts'
import {activeAgent,inScope,now,policy,readySince,type Work,type Row} from './queue.ts'
import {canAggregate} from './autonomy.ts'
import {permits,policyForWork} from './limits.ts'
import {evidenceCurrent} from '../work/basis.ts'

// The request and the supporting change are different authorization scopes.
// Both parties must still be allowed to exchange this particular change.
export function canShareSupport(ctx:Context,req:Row,task:Row,helperId:string,requesterId:string){
  const link:Work={kind:'task',req,item:task,task}
  const rules=policyForWork(ctx,policy(ctx))(link)
  const requester=ctx.data.members.find(m=>m.id===requesterId)
  return !!requester&&!requester.disabled&&!requester.example&&
    (requester.kind==='human'||!!activeAgent(ctx,requesterId)?.capabilities.includes('develop'))&&
    !!activeAgent(ctx,helperId)?.capabilities.includes('develop')&&
    !rules.paused&&rules.mode==='auto'&&inScope(link,rules)&&
    permits(rules,helperId,'develop')&&permits(rules,requesterId,'develop')
}

// A helper who already claimed the reply may close the original request
// without sending any of the now restricted material to the requester.
export function restrictedReply(ctx:Context,w:Work,run:Row){
  const {req,item}=w
  if(!req?.autonomy||w.kind!=='task'||run.step!=='assist'||run.action!=='develop'||item.state!=='待协助')return false
  const h=item.assists?.at(-1)
  if(h?.kind!=='change'||!h.supportTask||h.resolvedAt||h.by!==item.owner||h.helper!==item.helper||
     h.helperId!==run.agentId||h.recipientId!==run.agentId||!h.byId)return false
  const task=req.tasks.find((t:Row)=>t.id===h.supportTask)
  return !!task&&task.owner===h.helper&&!canShareSupport(ctx,req,task,h.helperId,h.byId)
}

// The requester can stop waiting for a reply only after the linked work
// was independently checked. Never impersonate the missing helper.
export function verifiedWhileOffline(ctx:Context,req:Row,item:Row){
  const h=item.assists?.at(-1)
  if(!req.autonomy||!h?.supportTask||h.kind!=='change'||h.resolvedAt||item.state!=='待协助'||
    h.helper!==item.helper||h.by!==item.owner||!h.byId||!h.helperId)return
  const agent=activeAgent(ctx,h.helperId)
  const support=req.tasks.find((t:Row)=>t.id===h.supportTask)
  if(!support||agent?.clientMode!=='daemon'||agent.name!==h.helper||!agent.capabilities.includes('develop')||
     support.owner!==h.helper||!evidenceCurrent(req,support)||support.pendingDecisions?.length||support.helper)return
  const prior=ctx.data.runs.findLast(r=>r.orderId===req.id&&r.kind==='task'&&r.workId===item.id)
  if(!prior?.automatic||prior.state!=='等待中'||prior.command!=='task.assist'||prior.agentId!==h.byId||
    prior._version!==req.version||prior._scopeRevision!==(req.scopeRevision??1)||prior._base!==req.autonomy.base)return
  const resolve=policyForWork(ctx,policy(ctx))
  const policies=[item,support].map(task=>{
    const w={kind:'task' as const,item:task,req,task},rules=resolve(w)
    if(rules.mode!=='auto'||rules.paused||!inScope(w,rules)||!permits(rules,h.byId,'develop')||!permits(rules,h.helperId,'develop'))return Infinity
    return rules.orderLimits?.stallMinutes??rules.maxMinutes
  })
  // completedAt is the developer's submission time. The helper could not
  // reply before QA, even when that submission spent a long time in review.
  const verifiedAt=support.rounds.at(-1).checks.at(-1).time??support.updated
  const after=Math.max(Date.parse(h.time),Date.parse(agent.lastSeen??h.time),Date.parse(verifiedAt))
  if(after+Math.max(2,...policies)*60000<=now(ctx))return support
}

// A technical request can lose its recipient before a helper starts. Keep
// the technical question open in the record. Never invent an answer or a fix.
export function invalidHelper(ctx:Context,w:Work){
  const {req,item}=w
  if(!req?.autonomy||w.kind!=='task'||!item.helper||item.state!=='待协助')return ''
  const help=item.assists?.at(-1)
  if(!help?.helperId||help.resolvedAt||help.helper!==item.helper||help.by!==item.owner)return ''
  const action=help.kind==='conflict'?'plan':'develop'
  const resolve=policyForWork(ctx,policy(ctx))
  const grant=activeAgent(ctx,help.helperId),limits=resolve(w)
  // Once a coordinator has attached new code work, a change of recipient
  // must not release the requesting developer ahead of the verified result.
  // A replacement takes the original task and reply in the same transaction.
  if(help.newTask&&help.supportTask&&req.tasks.some((t:Row)=>t.id===help.supportTask&&
    t.state==='待领取'&&!t.owner&&!t.claimedAt))return ''
  if(!grant?.capabilities.includes(action)||!permits(limits,help.helperId,action))
    return '指定协助端已失权，请重新选择协助方'
  if(help.supportTask){
    const task=req.tasks.find((t:Row)=>t.id===help.supportTask)
    if(!task||task.owner!==help.helper&&!(help.newTask&&!task.owner&&task.state==='待领取'&&!task.claimedAt))return '原协助工作归属已变化，请重新核对'
    if(!canShareSupport(ctx,req,task,help.helperId,help.byId))
      return '原协助工作不再可用，请核对授权后重新选择'
    if(verifiedWhileOffline(ctx,req,item))return '协助端离线超时，原请求人撤回等待并接续已独立复验的提交'
    // A linked task stays a dependency until independent verification.
    return ''
  }
  // Only the requester can withdraw on a new claim. Never infer that a
  // scheduled client is offline between runs or replace an active planner.
  if(grant.clientMode==='daemon'&&limits.mode==='auto'&&!limits.paused){
    const after=Math.max(Date.parse(help.time),Date.parse(grant.lastSeen??help.time))
    const delay=Math.max(2,limits.orderLimits?.stallMinutes??limits.maxMinutes)*60000
    if(after+delay<=now(ctx)){
      const prev=ctx.data.runs.findLast(r=>r.orderId===req.id&&r.kind==='task'&&r.workId===item.id)
      const planning=help.newTask&&ctx.data.runs.findLast(r=>r.orderId===req.id&&r.step==='plan')
      if(prev?.automatic&&prev.state==='等待中'&&prev.command==='task.assist'&&prev.agentId===help.byId&&
        (!planning||planning.endedAt&&planning.endedAt<help.time))return '常驻协助端已离线且未受理，请重新选择协助方'
    }
  }
  return ''
}

// A helper takes a separate read-only turn between request and reply. Find
// the last development turn, never an older draft or a helper's private work.
export function pendingWorktree(ctx:Context,w:Work){
  if(w.kind!=='task'||!w.req?.autonomy||!w.item.owner)return
  const row=ctx.data.runs.findLast(r=>r.orderId===w.req!.id&&r.kind==='task'&&r.workId===w.item.id&&r.step==='develop')
  if(!row?._waitDigest||row.state!=='等待中'||row.agent!==w.item.owner||
    row._version!==w.req.version||row._base!==w.req.autonomy.base||row._scopeRevision!==(w.req.scopeRevision??1))return
  return row
}

// Only a *finished* autonomous split permits a different qualified planner
// to address a later gap. An open lease, new assignment or human owner wins.
export function replaceablePlanner(ctx:Context,w:Work){
  const req=w.req
  if(w.kind!=='requirement'||!req?.autonomy||!req.owner||!req.tasks.length)return false
  const previous=ctx.data.runs.findLast(r=>r.orderId===req.id&&r.step==='plan')
  // A directly claimed task keeps its developer when a separate planner is needed.
  if(!previous&&req.tasks.some((t:Row)=>t.direct&&t.owner===req.owner)&&
    ctx.data.runs.some(r=>r.orderId===req.id&&r.agent===req.owner&&r.action==='develop'&&r.automatic))return true
  if(!previous?.automatic||previous.command!=='plan'||previous.state!=='已完成'||previous.agent!==req.owner||
    !previous.endedAt||!req.claimedAt||req.claimedAt>previous.endedAt)return false
  const grant=activeAgent(ctx,previous.agentId)
  const limits=policyForWork(ctx,policy(ctx))(w)
  if(limits.mode!=='auto'||limits.paused)return false
  if(!grant?.capabilities.includes('plan')||!permits(limits,previous.agentId,'plan')||
     !canAggregate(ctx,req,'plan',previous.agentId))return true
  const delay=(limits.orderLimits?.stallMinutes??limits.maxMinutes)*60000
  // A daemon may keep polling for a different repository or direction.
  // Heartbeats cannot renew its priority over a new, unclaimed plan gap.
  const offered=readySince(w,'plan')
  const lastContact=Date.parse(grant.lastSeen??previous.endedAt)
  const anchor=offered?Math.min(lastContact,Date.parse(offered)):lastContact
  return Math.max(Date.parse(previous.endedAt),anchor)+delay<=now(ctx)
}

export const pendingDependency='前置任务未完成'
export const pendingEvidence='等待前置任务补齐当前条款的独立复验'
export const pendingSupport='等待协助任务独立验证'

// Include code-assistance edges as well as hard prerequisites. Walk only
// affected tasks, never expose names or links outside the caller's scope.
export function dependencyWait(req:Row,item:Row){
  const tasks=new Map<string,Row>(req.tasks.map((t:Row)=>[t.id,t]))
  const seen=new Set<string>()
  const todo=[item]
  while(todo.length){
    const task=todo.pop()!
    if(seen.has(task.id))continue
    seen.add(task.id)
    const support=task.helper&&task.assists?.at(-1)?.supportTask
    for(const ref of [...task.dependsOn??[],...(support?[support]:[])]){
      const upstream=tasks.get(ref)
      if(!upstream)return '缺少前置工作，请协调负责人核对'
      if(ref===item.id)return '前置与协助形成循环等待，请协调负责人核对'
      if(upstream.state!=='已完成')todo.push(upstream)
    }
  }
  return ''
}
