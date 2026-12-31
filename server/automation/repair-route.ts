import type {Context} from '../core.ts'
import {isAutomationManager} from '../permissions.ts'
import {eligibleHuman} from '../extra/shared.ts'
import {dispatch} from './guard.ts'
import {permits,policyForWork,versionOpen} from './limits.ts'
import {activeAgent,checkRevision,conflict,deny,digest,inScope,manager,now,policy,rights,type Row} from './queue.ts'
import {canAggregate,orderLimit} from './autonomy.ts'
import {unresolvedIntents,unsettledRollout} from './assurance.ts'

// Only a pre-approved signal from one shipped version may open a defect in a
// separate, already approved order. Neither the model nor a webhook picks it.
function eligible(ctx:Context,origin:Row,target:Row,agentId:string){
  const rules=policyForWork(ctx,policy(ctx))
  const source={kind:'requirement' as const,item:origin,req:origin},work={kind:'requirement' as const,item:target,req:target}
  const scoped=rules(work),prior=rules(source,origin.autonomy.source?.production)
  const grant=activeAgent(ctx,agentId)
  return origin.stage==='已上线'&&origin.release&&origin.autonomy.source?.production&&origin.id!==target.id&&
    target.autonomy?.source?.provider===origin.autonomy.source.provider&&target.autonomy.repository===origin.autonomy.repository&&
    !ctx.unavailableTargets?.has(target.id)&&target.autonomy.source.target===origin.autonomy.source.target&&
    target.autonomy.source.production===origin.autonomy.source.production&&target.state==='已排期'&&versionOpen(ctx,target.version)&&
    !target.hold&&!target.manualHold&&!target.acceptance&&!target.pendingDecisions?.length&&!['已验收','已上线'].includes(target.stage)&&
    target.ends.some((e:string)=>origin.ends.includes(e))&&grant?.capabilities.includes('maintain')&&grant.capabilities.includes('report')&&
    scoped.mode==='auto'&&!scoped.paused&&inScope(work,scoped)&&permits(scoped,agentId,'report')&&
    canAggregate(ctx,origin,'maintain',agentId,origin.autonomy.source.production)&&prior.mode==='auto'&&!prior.paused&&inScope(source,prior)&&permits(prior,agentId,'maintain')
}
export function repairRoute(ctx:Context,p:Row){
  if(!manager(ctx))deny()
  const req=ctx.data.requirements.find(r=>r.id===p.id&&r.autonomy)
  if(!req)deny()
  checkRevision(req,p.revision)
  const history:Row[]=req.autonomy.repairRoutes??=[]
  const last=history.at(-1)
  if((last?.revision??0)!==p.routeRevision)conflict('自动转修复规则已更新')
  const entry={revision:p.routeRevision+1,at:ctx.now,byId:ctx.actor.id}
  if(!p.approval){
    if(!last||last.revoked||last.consumed)conflict('没有待执行的批准')
    history.push({...entry,revoked:true})
  }else{
    if(last&&!last.revoked&&!last.consumed&&Date.parse(last.expiresAt)>now(ctx))conflict('请先撤销原批准')
    if(!eligibleHuman(ctx.actor,'bug.create'))deny('须同时具备缺陷登记权限')
    const approval=p.approval
    const origin=ctx.data.requirements.find(r=>r.id===approval.source&&r.autonomy)
    if(!origin||origin.release!==approval.release||!eligible(ctx,origin,req,approval.agentId)||
      !req.criteria?.includes(approval.criterion)||Date.parse(approval.expiresAt)<=now(ctx)||
      Date.parse(approval.expiresAt)>Date.parse(activeAgent(ctx,approval.agentId)!.expiresAt))deny('请核对已发布来源、修复范围、原条款、委托和有效期')
    if(ctx.data.requirements.some(r=>{
      const other=r.autonomy?.repairRoutes?.at(-1)
      return other&&!other.consumed&&!other.revoked&&Date.parse(other.expiresAt)>now(ctx)&&other.source===approval.source&&
        other.release===approval.release&&other.key===approval.key&&
        (other.channel??'monitor')===(approval.channel??'monitor')
    }))conflict('该版本和信号已有转修复规则，请先撤销原批准')
    history.push({...entry,...approval,scopeRevision:req.scopeRevision??1,version:req.version,base:req.autonomy.base,
      target:req.autonomy.source.target,environment:req.autonomy.source.production,provider:req.autonomy.source.provider})
  }
  ctx.emit('automation.repairRoute',{id:req.id,revision:req.revision})
  return {id:req.id,routeRevision:entry.revision,enabled:!!p.approval}
}

function matchingRoute(ctx:Context,item:Row){
  const i=item.incident
  if(!i||i.resolution||i.repair)return
  const target=ctx.data.requirements.find(r=>{
    const a=r.autonomy?.repairRoutes?.at(-1)
    return a&&!a.revoked&&!a.consumed&&a.release===i.release&&a.source===i.req&&a.key===item.key&&
      (a.channel??'monitor')===(i.channel??'monitor')&&
      Date.parse(a.expiresAt)>now(ctx)&&Date.parse(a.at)<=Date.parse(i.openedAt??'')
  })
  if(!target)return
  const route=target.autonomy.repairRoutes.at(-1),origin=ctx.data.requirements.find(r=>r.id===i.req&&r.autonomy)
  const issuer=ctx.data.members.find(m=>m.id===route.byId)
  const scope=policyForWork(ctx,policy(ctx))({kind:'maintenance',item})
  if(!issuer||!isAutomationManager(issuer)||!eligibleHuman(issuer,'bug.create')||!origin||origin.release!==route.release||!eligible(ctx,origin,target,route.agentId)||
    i.repository!==target.autonomy.repository||i.environment!==route.environment||item.source!=='monitor/'+route.provider||
    route.provider!==target.autonomy.source?.provider||route.target!==target.autonomy.source?.target||route.environment!==target.autonomy.source?.production||
    scope.mode!=='auto'||scope.paused||!inScope({kind:'maintenance',item},scope)||!permits(scope,route.agentId,'maintain')||!permits(scope,route.agentId,'report')||route.version!==target.version||
    route.scopeRevision!==(target.scopeRevision??1)||route.base!==target.autonomy.base||!target.criteria?.includes(route.criterion)||
    orderLimit(ctx,target)||target.autonomy.candidates.some((c:Row)=>unresolvedIntents(c,target.autonomy.environment).length||unsettledRollout(c))||
    ctx.data.runs.some(r=>r.orderId===target.id&&['状态未知','已暂停','已撤销'].includes(r.state)))return
  return {target,route}
}

// While a matching approval is active only its named investigator can turn
// this occurrence into a repair. Revocation still leaves ordinary diagnosis.
export function repairRecipient(ctx:Context,item:Row){
  if(item.state!=='待领取'||item.owner||!item.incident||item.incident.investigation)return
  return matchingRoute(ctx,item)?.route.agentId as string|undefined
}
export function routeInvestigation(ctx:Context,item:Row){
  const i=item.incident
  // A version comparison or a recommendation alone is not evidence of a defect.
  if(!i?.investigation?.repairBasis||ctx.actor.kind!=='agent')return
  const match=matchingRoute(ctx,item)
  if(!match||match.route.agentId!==ctx.actor.id||!rights(ctx).capabilities.includes('report'))return
  const {target,route}=match
  const source='incident/'+item.id,key=digest(JSON.stringify([i.release,i.eventId,item.key]))
  if(ctx.data.bugs.some(b=>b.source===source&&b.key===key)||item.title.length>240||
      item.desc.length+1+i.investigation.next.length>8000)return
  const bug=dispatch(ctx,'bug.create',{source,key,req:target.id,title:item.title,desc:item.desc+'\n'+i.investigation.next,
    expect:route.criterion,evidence:i.investigation.repairBasis,priority:'高',block:true,build:i.build})
  route.consumed={id:bug.id,at:ctx.now,eventId:i.eventId}
  i.repair={id:bug.id,req:target.id,revision:bug.revision,eventId:i.eventId,at:ctx.now,byId:ctx.actor.id,reason:'根据已批准来源和代码缺陷依据自动转修复',routeRevision:route.revision}
  ctx.emit('automation.incidentRepair',{id:item.id,revision:item.revision})
}
