import type {Context} from '../core.ts'
import {orderFollowUp,deliveryStatus,downstreamWaits,followUp} from './autonomy.ts'
import {policyForWork} from './limits.ts'
import {evidenceCurrent} from '../work/basis.ts'
import {candidatesFor,digest,manager,objects,policy,type Candidate,type Row} from './queue.ts'
import {publisher,rolloutRisk} from './rollout-state.ts'
import {awaitingReplacement} from './material-readiness.ts'

// Production observations can arrive after sign-off. Never reopen a finished
// task or expose deployment details in order to surface an unresolved write.
export function rolloutAttention(ctx:Context){
  const rules=policy(ctx)
  if(rules.mode!=='auto'||rules.paused||!manager(ctx)&&!publisher(ctx.actor))return []
  const resolve=policyForWork(ctx,rules)
  return ctx.data.requirements.flatMap(req=>{
    const environment=req.autonomy?.source?.production,c=req.autonomy?.candidates.at(-1)
    if(!environment||!c?.rollouts?.length)return []
    const limit=resolve({kind:'requirement',req,item:req},environment)
    if(limit.mode!=='auto'||limit.paused)return []
    const risk=rolloutRisk(ctx,req,c,(limit.orderLimits?.stallMinutes??limit.maxMinutes)*60000)
    if(!risk)return []
    const {reason,next}=risk,step='rollout',at=c.rolloutAlert?.at??risk.at
    const original=c.rollouts.find((a:Row)=>a.id===risk.approval)?.versionId
    const versionId=ctx.data.versions.find(v=>v.id===original)?.id
    const key=digest(JSON.stringify([req.id,c.runId,step,risk.approval,risk.incident,reason,c.rolloutAlert?.eventId]))
    return [{id:req.id,workId:req.id,revision:req.revision,key,step,recipient:'发布值班人',reason,next,at,versionId,
      acknowledgedAt:req.autonomy.attention?.find((a:Row)=>a.key===key)?.at as string|undefined}]
  })
}

// Time alone can make a wait actionable. Recompute from the authoritative
// queue at read/send/ack time. A heartbeat never moves the progress anchor.
export function attention(ctx:Context,queue?:Candidate[]){
  const rules=policy(ctx)
  if(!manager(ctx)||rules.mode!=='auto'||rules.paused)return []
  const work=queue??candidatesFor(ctx,[...objects(ctx)].filter(w=>w.req?.autonomy))
  const deferred=downstreamWaits(work)
  const now=Date.parse(ctx.now)
  const issues=work.flatMap(c=>{
    const {req,item,reason,last}=c
    if(!req?.autonomy||req.hold||req.manualHold||c.rules.paused||c.rules.mode!=='auto'||['已上线','已验收'].includes(req.stage))return []
    if(reason==='等待产品决定'||c.autoAfter&&Date.parse(c.autoAfter)>now||last?.retryAt&&Date.parse(last.retryAt)>now)return []
    const follow=followUp(ctx,c,reason||c.availability||'')
    const running=last?.state==='运行中'
    const frozen=last&&(['已撤销','状态未知','已暂停'].includes(last.state)||running&&Date.parse(last.expiresAt)<=now||last.state==='已失败'&&!last.retryAt&&!awaitingReplacement(reason))
    if(deferred.has(c))return []
    const anchor=follow.anchor
    const due=frozen?Date.parse(last!.endedAt??last!.expiresAt??anchor):Date.parse(follow.escalateAt??'')
    if(!Number.isFinite(due)||due>now)return []
    const recipient=frozen?'自动化管理者':follow.recipient
    // A new recovery condition needs a new acknowledgement. Routine heartbeats
    // and the ordering of individual profiles must not create new alerts.
    const wait=!running&&!frozen&&!reason?c.runnerWait:undefined
    const key=digest(JSON.stringify([req.id,item.id,c.action,follow.step,last?.id,last?.state,anchor,reason||wait||'',c.rules.revision,recipient]))
    const ack=req.autonomy.attention?.find((a:Row)=>a.key===key)
    return [{id:req.id as string,workId:item.id as string,revision:req.revision as number,key,step:follow.step,
      recipient,reason:frozen?'核清原执行端、未决操作和已完成的成果':running?'超过巡检时限未见新进展':reason||wait&&c.availability||'超过巡检时限仍未领取',
      next:running&&!frozen?follow.condition:follow.next,at:new Date(due).toISOString(),acknowledgedAt:ack?.at as string|undefined}]
  })
  // An unfinished requirement can disappear from the action queue entirely
  // when imported results lack a reusable test or delivery. Never synthesize
  // a passing check or invalidate a historical submission on a clock tick.
  const seen=new Set(work.map(c=>c.req?.id))
  const resolve=policyForWork(ctx,rules)
  for(const req of ctx.data.requirements){
    if(!req.autonomy||seen.has(req.id)||req.hold||req.manualHold||req.state!=='已排期'||['已上线','已验收'].includes(req.stage))continue
    const limit=resolve({kind:'requirement',req,item:req})
    if(limit.mode!=='auto'||limit.paused)continue
    const status=deliveryStatus(ctx,req)
    if(status.ready||status.stop==='等待产品决定')continue
    const task=req.tasks.find((t:Row)=>t.state==='已完成'&&!evidenceCurrent(req,t))
    const workId=task?.id??req.id,step=task?'verify':'integrate'
    const reason=status.stop||(task?'已完成任务缺少当前条款的有效复验':status.reason)
    const anchor=req.logs?.findLast((l:Row)=>l.action!=='发表讨论')?.time??req.autonomy.approvedAt
    const window=(limit.orderLimits?.stallMinutes??limit.maxMinutes)*60000
    const due=Date.parse(anchor)+window
    if(!Number.isFinite(due)||due>now)continue
    const recipient=status.stop||now>=due+window?'自动化管理者':'协调负责人'
    const key=digest(JSON.stringify([req.id,workId,step,req.scopeRevision,task?.round,anchor,reason,limit.revision,recipient]))
    issues.push({id:req.id,workId,revision:req.revision,step,recipient,key,reason,at:new Date(due).toISOString(),
      next:orderFollowUp(reason)??(task?'核对本轮交付依据，按原条款要求复验':'核对提交、修复与候选组成，补齐缺少的原始依据'),
      acknowledgedAt:req.autonomy.attention?.find((a:Row)=>a.key===key)?.at})
  }
  return [...issues,...rolloutAttention(ctx)]
}
