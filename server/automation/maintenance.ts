import {permitsDuty} from '../../src/roles.ts'
import { nextId, type Context } from '../core.ts'
import { versionOpen } from './limits.ts'
import { checkRevision, conflict, deny, invalid, iso, manager, now, type Row, type Work } from './queue.ts'

function validate(ctx:Context,p:Row) {
  if (p.version && !versionOpen(ctx,p.version)) invalid('请选择进行中或待发布的版本')
  if (p.dueAt && !Number.isFinite(Date.parse(p.dueAt))) invalid('首次到期时间无效')
}
const details = (p:Row) => ({source:p.source,key:p.key,title:p.title,desc:p.desc ?? '',version:p.version ?? '',end:p.end ?? ''})
const matching = (p:Row) => (row:Row) => row.source===p.source && row.key===p.key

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

export function maintenance(ctx:Context,p:Row) {
  if (!manager(ctx) && !permitsDuty(ctx.actor,'develop','dev')) deny()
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
  const rules:Row[]=ctx.data.maintenanceRules ??= []
  const previous=rules.find(matching(p))
  if (previous) {
    if (JSON.stringify(details(previous))!==JSON.stringify(details(p)) || previous.intervalMinutes!==p.intervalMinutes ||
        (p.dueAt && Date.parse(p.dueAt)!==Date.parse(previous.dueAt))) conflict('已有同源同标识的不同维护规则')
    return previous
  }
  if (ctx.data.maintenance.some(matching(p))) conflict('该来源和标识已用于单次维护')
  validate(ctx,p)
  const dueAt=p.dueAt ? iso(Date.parse(p.dueAt)) : ctx.now
  const rule={...details(p),id:nextId(ctx.data,'MR'),revision:1,enabled:true,dueAt,nextDueAt:dueAt,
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
