import {permitsDuty} from '../../src/roles.ts'
import { nextId, type Context } from '../core.ts'
import { permits,policyForWork,versionOpen } from './limits.ts'
import type {ProviderEvent} from './provider.ts'
import { selectedTemplate } from './template-versions.ts'
import {repairStatus} from './incident-repair.ts'
import { activeAgent, checkRevision, conflict, deny, incidentAccess, inScope, invalid, iso, manager, now, policy, type Row, type Work } from './queue.ts'

function validate(ctx:Context,p:Row) {
  if (p.version && !versionOpen(ctx,p.version)) invalid('请选择进行中或待发布的版本')
  if (p.dueAt && !Number.isFinite(Date.parse(p.dueAt))) invalid('首次到期时间无效')
}
const details = (p:Row) => ({source:p.source,key:p.key,title:p.title,desc:p.desc ?? '',version:p.version ?? '',end:p.end ?? ''})
const matching = (p:Row) => (row:Row) => row.source===p.source && row.key===p.key
// Keep the registered target on every occurrence. Re-enabling a rule never
// replaces a prior grant, changes its repository or broadens its repair scope.
function routineScope(p:Row){
  const r=p.routine
  return r&&{repository:r.repository,environment:r.environment,base:r.base,repair:r.repair,agentId:r.agentId}
}
function checkRoutine(ctx:Context,p:Row){
  if(!p.routine)return
  if(!p.version||!p.end||!p.desc?.trim())invalid('受托周期维护需指定版本、交付端、工作范围和停止条件')
  const rules=policy(ctx)
  if(rules.mode!=='auto'||rules.paused||!rules.capabilities.includes('maintain')||!inScope({kind:'maintenance',item:p},rules)||
      !activeAgent(ctx,p.routine.agentId)?.capabilities.includes('maintain'))deny('请核对周期维护执行端、项目授权范围和运行模式')
  validate(ctx,p)
}

// The original records only stored the unique project display name. New
// claims and takeovers pin the principal so a reused name cannot inherit work.
export function ownsMaintenance(ctx:Context,item:Row) {
  const a=ctx.actor
  if (!item.owner || item.owner!==a.name || (item.ownerId && item.ownerId!==a.id) || a.disabled || a.example) return false
  const owners=ctx.data.members.filter(m=>m.name===item.owner)
  const member=owners[0]
  return owners.length===1 && member.id===a.id && member.kind===a.kind && !member.disabled && !member.example
}

function create(ctx:Context, item:Row) {
  item.id=nextId(ctx.data,'MT')
  ctx.data.maintenance.push(item)
  ctx.emit('automation.maintenance',{id:item.id,revision:item.revision,ruleId:item.ruleId,occurrence:item.occurrence})
  return item
}

// Only the registered observation route can supply a service incident. Keep
// repeated events on one maintenance item and preserve the release reference.
export function observeIncident(ctx:Context,req:Row,candidate:Row,signal:Extract<ProviderEvent,{kind:'monitor'}>){
  const release=ctx.data.releases.find(r=>r.id===req.release&&r.requirements?.includes(req.id))
  const deploy=candidate.providerFacts?.findLast((e:Row)=>e.kind==='deployment'&&e.environment===signal.environment)
  if(!release||req.stage!=='已上线'||!deploy||deploy.deployment!==signal.deployment||deploy.runningBuild!==signal.runningBuild||
    candidate.providerFacts.some((f:Row)=>f.kind==='rollback')||
    release.build!==signal.runningBuild||candidate.code!==signal.code||candidate.artifactDigest!==signal.digest||
    req.autonomy.source.production!==signal.environment||req.autonomy.base!==signal.base||Date.parse(signal.at)<Date.parse(release.time)){
    conflict('监控来源与实际登记的运行版本不符')
  }
  const source='monitor/'+signal.provider,channel=signal.channel??'monitor'
  const description=({monitor:'运行版本',feedback:'用户反馈 · 运行版本',ticket:'外部工单 · 运行版本'})[channel]+' '+signal.runningBuild+' · '+signal.evidence
  // A repair can ship on another approved requirement. The incoming envelope
  // describes the *new* deployment, never a fabricated probe of the old one.
  const origin=signal.recoveryOf
  const prior=ctx.data.maintenance.find(m=>m.source===source&&m.key===signal.key&&(m.incident?.channel??'monitor')===channel&&
    (origin?m.id===origin.id&&m.incident?.eventId===origin.eventId:m.incident?.release===release.id&&m.incident?.req===req.id))
  if(origin){
    if(!prior||signal.signal!=='recovered'||signal.probe!=='passed'||prior.incident.repair?.req!==req.id||
      prior.incident.repository!==signal.repository||prior.incident.environment!==signal.environment||
      deploy.health!=='passed'||deploy.runningCode!==candidate.code)
      conflict('请核对原故障、关联的修复发布与实际恢复版本')
    const job:Work={kind:'maintenance',item:prior}
    const limit=policyForWork(ctx,policy(ctx))(job)
    if(limit.mode!=='auto'||limit.paused||!inScope(job,limit)||!permits(limit,ctx.actor.id,'maintain')||!incidentAccess(ctx,prior))deny()
  }
  if(prior&&Date.parse(prior.incident.observed)>=Date.parse(signal.at))conflict('已有更新的监控观察')
  if(!prior){
    if(signal.signal!=='open')conflict('未找到关联的原始故障')
    return create(ctx,{source,key:signal.key,title:signal.title,desc:description,
      dueAt:ctx.now,version:'',end:'',priority:'高',author:ctx.actor.name,authorId:ctx.actor.id,template:selectedTemplate(ctx,'incident'),
      revision:1,updated:ctx.now,state:'待领取',owner:'',incident:{channel,req:req.id,release:release.id,version:req.version,openedAt:signal.at,observed:signal.at,
        eventId:signal.eventId,evidence:signal.evidence,environment:signal.environment,deployment:signal.deployment,occurrences:1,
        repository:req.autonomy.repository,base:req.autonomy.base,ends:req.ends,code:signal.code,build:signal.runningBuild}})
  }
  const incident=prior.incident,priorRevision=prior.revision
  if(prior.state==='已完成'){
    if(signal.signal!=='open')conflict('该次故障已有终态')
    ;(incident.history??=[]).push({title:prior.title,desc:prior.desc,eventId:incident.eventId,openedAt:incident.openedAt,resolution:incident.resolution,investigation:incident.investigation,
      previousInvestigations:incident.previousInvestigations,
      repair:incident.repair,previousRepairs:incident.previousRepairs,verifiedRepair:incident.verifiedRepair,previousProbes:incident.previousProbes,
      ownerId:prior.ownerId,at:prior.updated,evidence:prior.evidence})
    incident.openedAt=signal.at
    delete incident.investigation;delete incident.previousInvestigations
    delete incident.repair;delete incident.previousRepairs;delete incident.verifiedRepair;delete incident.previousProbes
    delete incident.resolution
    Object.assign(prior,{owner:'',ownerId:'',evidence:'',state:'待领取',revision:prior.revision+1,updated:ctx.now})
  }
  if(signal.signal==='open'){
    if(incident.resolution)(incident.previousProbes??=[]).push(incident.resolution)
    // Repeating the same symptom does not start another investigation. A
    // changed symptom can be picked up again, without replacing a linked Bug.
    if(incident.investigation&&!incident.repair&&(prior.title!==signal.title||prior.desc!==description)){
      ;(incident.previousInvestigations??=[]).push(incident.investigation)
      delete incident.investigation
      if(prior.state==='等待恢复')prior.state='待领取'
    }
    incident.occurrences++
    // Keep the diagnosis inputs together. Replays of one provider event are
    // deduplicated before this handler. A new event may change the symptoms.
    prior.title=signal.title;prior.desc=description
    incident.eventId=signal.eventId
    incident.evidence=signal.evidence
    delete incident.resolution
  }else{
    if(signal.probe!=='passed')conflict('尚未核实恢复探针或误报依据')
    // The original deployment can still emit healthy samples. Store those
    // signed receipts without replacing a repair probe or advancing its clock.
    // A new open above always invalidates the previous recovery.
    const hostedRepair=incident.repair&&ctx.data.requirements.some(r=>r.id===incident.repair.req&&r.autonomy?.source)
    if(!origin&&(incident.resolution?.fixed||hostedRepair)){
      ctx.emit('monitor.observed',{id:prior.id,revision:prior.revision})
      return prior
    }
    const resolution={kind:signal.signal,eventId:signal.eventId,at:signal.at,evidence:signal.evidence,
      ...(origin&&{fixed:{req:req.id,release:release.id,version:req.version,runId:candidate.runId,build:signal.runningBuild,
        deployment:signal.deployment,original:origin.eventId}})}
    // Do not advance the incident clock on a stale probe. A new valid alert
    // or the real recovery must still be able to follow the last accepted one.
    const status=repairStatus(ctx,{...incident,resolution})
    if(status.reason&&(origin||!incident.repair))conflict(status.reason)
    if(incident.resolution)(incident.previousProbes??=[]).push(incident.resolution)
    incident.resolution=resolution
    if(prior.state==='等待恢复'&&!status.reason)Object.assign(prior,{state:'待领取',revision:prior.revision+1,updated:ctx.now})
  }
  incident.observed=signal.at
  // Human forms rely on the item revision. A live external lease instead
  // pins the observation in its input digest so it can still settle and return.
  const leased=prior.state==='进行中'&&prior.ownerId&&ctx.data.agents.some(a=>a.id===prior.ownerId)
  if(!leased&&prior.revision===priorRevision)prior.revision++
  prior.updated=ctx.now
  ctx.emit('monitor.'+signal.signal,{id:prior.id,revision:prior.revision})
  return prior
}

export function maintenance(ctx:Context,p:Row) {
  if (!manager(ctx) && !permitsDuty(ctx.actor,'develop','dev')) deny()
  if(p.source.startsWith('monitor/'))deny('监控来源仅允许已登记的服务写入')
  if (ctx.data.maintenanceRules?.some(matching(p))) conflict('该来源和标识已用于周期维护')
  const prior=ctx.data.maintenance.find(matching(p))
  if (prior) {
    // Deduplication must not return another assignee's record to a creator.
    const ownRequest=!prior.owner && prior.authorId===ctx.actor.id
    if (!manager(ctx) && !ownRequest && !ownsMaintenance(ctx,prior)) conflict('该来源和标识已用于其他维护任务')
    return prior
  }
  validate(ctx,p)
  return create(ctx,{...details(p),dueAt:p.dueAt ? iso(Date.parse(p.dueAt)) : ctx.now,
    owner:'',state:'待领取',revision:1,author:ctx.actor.name,authorId:ctx.actor.id,updated:ctx.now})
}

export function maintenanceRule(ctx:Context,p:Row) {
  if (!manager(ctx)) deny()
  if(p.source.startsWith('monitor/'))deny('监控来源不可用于周期规则')
  const rules:Row[]=ctx.data.maintenanceRules ??= []
  const previous=rules.find(matching(p))
  if (previous) {
    if (JSON.stringify(details(previous))!==JSON.stringify(details(p)) || previous.intervalMinutes!==p.intervalMinutes ||
        JSON.stringify(routineScope(previous))!==JSON.stringify(routineScope(p)) ||
        (p.dueAt && Date.parse(p.dueAt)!==Date.parse(previous.dueAt))) conflict('已有同源同标识的不同维护规则')
    return previous
  }
  if (ctx.data.maintenance.some(matching(p))) conflict('该来源和标识已用于单次维护')
  validate(ctx,p)
  checkRoutine(ctx,p)
  const dueAt=p.dueAt ? iso(Date.parse(p.dueAt)) : ctx.now
  const rule={...details(p),id:nextId(ctx.data,'MR'),revision:1,enabled:true,dueAt,nextDueAt:dueAt,
    ...(p.routine&&{routine:routineScope(p),approvedBy:ctx.actor.id,approvedAt:ctx.now,template:selectedTemplate(ctx,'maintenance')}),
    intervalMinutes:p.intervalMinutes,author:ctx.actor.name,updated:ctx.now}
  rules.push(rule)
  ctx.emit('automation.maintenanceRule',{id:rule.id,revision:rule.revision})
  return rule
}

export function ruleStatus(ctx:Context,p:Row) {
  if (!manager(ctx)) deny()
  const rule=ctx.data.maintenanceRules?.find((row:Row)=>row.id===p.id)
  if (!rule) conflict('维护规则不存在')
  checkRevision(rule,p.revision)
  if (rule.enabled===p.enabled) return rule
  if(p.enabled)checkRoutine(ctx,rule)
  // Disabled windows do not accumulate work. Preserve the original cadence.
  if (p.enabled && Date.parse(rule.nextDueAt)<now(ctx)) {
    const interval=rule.intervalMinutes*60000
    const start=Date.parse(rule.dueAt)
    rule.nextDueAt=iso(start+Math.ceil((now(ctx)-start)/interval)*interval)
  }
  Object.assign(rule,{enabled:p.enabled,updated:ctx.now,revision:rule.revision+1,by:ctx.actor.name})
  ctx.emit('automation.ruleStatus',{id:rule.id,revision:rule.revision,enabled:p.enabled})
  return rule
}

// Read-only projection. No allocation, cursor advance or event until a matching
// worker actually wins the project row lock and selects this occurrence.
export function schedule(ctx:Context) {
  const open=new Set(ctx.data.maintenance.filter(m=>m.ruleId && m.state!=='已完成').map(m=>m.ruleId))
  return (ctx.data.maintenanceRules ?? []).map((rule:Row) => {
    const due=Date.parse(rule.nextDueAt), step=rule.intervalMinutes*60000
    const reason=!rule.enabled ? '规则已停用' : open.has(rule.id) ? '上一期尚未完成' :
      rule.version && !versionOpen(ctx,rule.version) ? '维护版本不可执行' : due>now(ctx) ? '尚未到期' : ''
    const time=due+Math.max(0,Math.floor((now(ctx)-due)/step))*step
    const occurrence=1+Math.round((time-Date.parse(rule.dueAt))/step)
    const work:Work={kind:'maintenance',rule,item:{...details(rule),id:rule.id,ruleId:rule.id,occurrence,
      ...(rule.routine&&{routine:routineScope(rule),ruleRevision:rule.revision,template:rule.template}),
      dueAt:iso(time),state:'待领取',owner:'',revision:1,author:rule.author,updated:ctx.now}}
    return {rule,reason,work}
  }) as {rule:Row,reason:string,work:Work}[]
}

export function materialize(ctx:Context,{rule,item}:Work) {
  if (!rule) return
  if (!rule.enabled || Date.parse(rule.nextDueAt)>now(ctx) || ctx.data.maintenance.some(m=>m.ruleId===rule.id &&
    (m.state!=='已完成' || m.occurrence===item.occurrence))) conflict('该期维护已处理或规则已变更')
  create(ctx,item)
  Object.assign(rule,{lastDueAt:item.dueAt,lastWorkId:item.id,updated:ctx.now,revision:rule.revision+1,
    nextDueAt:iso(Date.parse(item.dueAt)+rule.intervalMinutes*60000)})
  ctx.emit('automation.occurrence',{id:rule.id,revision:rule.revision,workId:item.id})
}
