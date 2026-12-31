import {capabilities,iso,terms,runBudget,type Revision,type OrderLimits} from './model.ts'
import type {ProjectData} from '../types.ts'

export const workLabels={requirement:'需求',task:'子任务',bug:'Bug',maintenance:'维护任务'}
export const incidentChannels=[{value:'monitor',label:'监控告警'},{value:'feedback',label:'用户反馈'},{value:'ticket',label:'外部工单'}]
export const channelLabel=(value?:string)=>incidentChannels.find(item=>item.value===(value??'monitor'))?.label??'未核实来源'
export type Kind=keyof typeof workLabels
export type Target={kind:Kind;id:string}
export type Work=Target & {title:string;state:string;req?:string;task?:string;version?:string}
export type QueueRow=Work & {action:string;owner:string;end:string;mode:string;paused:boolean;reason:string;eligibleCount:number;claimable:boolean;
  revision:number;maxMinutes:number;invitees?:string[];invitation?:{agentId:string;expiresAt:string}}
export type Rule=Revision & {
  routine?:{agentId:string,repository:string,environment:string,base:string,repair:boolean}
  source:string;key:string;title:string;desc:string;version:string;end:string;enabled:boolean;intervalMinutes:number
  dueAt:string;nextDueAt:string;lastDueAt?:string;lastWorkId?:string;queueReason?:string;author:string;updated:string
}
export type Limits=Revision & Target & {
  humanAcceptance?:boolean;pauseDelivery?:boolean
  expiresAt?:string;environments?:string[];maxCost?:number;costUnit?:string
  paused?:boolean;mode?:string;agentIds?:string[];capabilities?:string[];leaseSeconds?:number;maxMinutes?:number;maxRetries?:number;by?:string;updated?:string
}
export const frequencies=[{value:'once',label:'仅一次'},{value:'daily',label:'每天'},{value:'weekly',label:'每周'},{value:'custom',label:'自定义间隔'}]
export function cadence(minutes:number) {
  return minutes===1440?'每天':minutes===10080?'每周':minutes%1440===0?'每 '+minutes/1440+' 天':minutes%60===0?'每 '+minutes/60+' 小时':'每 '+minutes+' 分钟'
}
export function maintenanceRequest(f:Record<string,string>) {
  const payload={title:f.title,desc:f.desc,source:f.source,key:f.key,end:f.end,version:f.version,dueAt:f.dueAt?iso(f.dueAt):undefined}
  if (!f.frequency || f.frequency==='once') return {type:'automation.maintenance',payload}
  const intervalMinutes=f.frequency==='daily'?1440:f.frequency==='weekly'?10080:Number(f.intervalMinutes)
  if (!Number.isInteger(intervalMinutes) || intervalMinutes<1 || intervalMinutes>525600) throw new Error('请填写 1 到 525600 之间的整数分钟')
  if(f.routine==='yes'&&(!f.agentId||!f.end||!f.version||!f.desc||!f.repository||!f.environment||!f.base)){
    throw new Error('请选择维护端和版本，补齐范围说明、交付端、仓库、环境及基线')
  }
  return {type:'automation.maintenanceRule',payload:{...payload,intervalMinutes,...(f.routine==='yes'&&{routine:{
    agentId:f.agentId,repository:f.repository,environment:f.environment,base:f.base,repair:f.repair==='yes',
  }})}}
}

// Scope is indexed independently of the current queue. A parent still controls its children after planning.
export function workItems(data:Pick<ProjectData,'requirements'|'bugs'|'maintenance'>):Work[] {
  const rows:Work[]=[]
  for (const r of data.requirements) {
    rows.push({kind:'requirement',id:r.id,title:r.title,state:r.stage || r.state,version:r.version})
    for (const t of r.tasks ?? []) rows.push({kind:'task',id:t.id,title:t.title,state:t.state,version:r.version,req:r.id})
  }
  for (const b of data.bugs) rows.push({kind:'bug',id:b.id,title:b.title,state:b.state,req:b.req,task:b.task})
  for (const m of data.maintenance) rows.push({kind:'maintenance',id:m.id,title:m.title,state:m.state,version:m.version})
  return rows
}
export const sameTarget=(a:Target,b:Target)=>a.kind===b.kind && a.id===b.id
export function restrictions(rows:Limits[],target:Target) {
  return rows.find(p=>sameTarget(p,target)) ?? {kind:target.kind,id:target.id,revision:0} as Limits
}
export function limited(p:Limits) {
  return !!(p.humanAcceptance || p.pauseDelivery || p.paused || p.mode || p.agentIds || p.capabilities || p.maxMinutes!=null || p.leaseSeconds!=null || p.maxRetries!=null ||
    p.environments||p.expiresAt||p.maxCost!=null)
}
export const orderFields=[
  ['totalMinutes','整单累计占用（分钟）',1,525600],['maxConcurrent','整单并发',1,128],
  ['maxFailures','执行失败后允许重试的次数',0,1000],['maxRework','允许质量返工的次数',0,1000],
  ['sameFailure','相同错误停止次数',1,1000],['stallMinutes','无进展提醒（分钟）',1,1440],
] as const
export function orderPayload(f:Record<string,string>){
  const limits:OrderLimits={}
  for(const [key] of orderFields){
    if(f['order-'+key]?.trim())limits[key]=Number(f['order-'+key])
  }
  const exclusive=terms(f.exclusive??'')
  if(exclusive.length)limits.exclusive=exclusive
  return Object.keys(limits).length?limits:null
}
export const itemExpiryValue=(at?:string)=>at?new Date(Date.parse(at)+28800000).toISOString().slice(0,16):''
type ItemPolicyChange=Limits & {inherit?:('expiresAt'|'environments'|'maxCost')[]}
export function itemPayload(p:Limits,f:Record<string,string>,form:FormData,reset=false):ItemPolicyChange {
  const out:Limits={kind:p.kind,id:p.id,revision:p.revision}
  // Clear only conditions which were actually presented or explicitly reset.
  const change=():ItemPolicyChange=>{
    if(!reset&&!form.has('itemExpiry'))return out
    const inherit=(['expiresAt','environments','maxCost'] as const).filter(key=>p[key]!=null&&out[key]==null)
    return inherit.length?{...out,inherit}:out
  }
  if(p.kind==='requirement'&&(p.humanAcceptance||f.humanAcceptance))out.humanAcceptance=!reset&&!!f.humanAcceptance
  if(p.kind==='requirement'&&(reset&&p.pauseDelivery||form.has('deliveryControl')&&(p.pauseDelivery||f.pauseDelivery)))
    out.pauseDelivery=!reset&&!!f.pauseDelivery
  if (reset) return change()
  if (f.paused) out.paused=true
  if (f.mode) out.mode=f.mode
  if (f.limitAgents) out.agentIds=form.getAll('agentIds').map(String)
  if (f.limitActions) out.capabilities=form.getAll('capabilities').map(String).filter(c=>Object.hasOwn(capabilities,c))
  if(form.has('itemExpiry')){
    // The minute picker must not truncate seconds on an unrelated edit.
    if(f.itemExpiry)out.expiresAt=f.itemExpiry===itemExpiryValue(p.expiresAt)?p.expiresAt:iso(f.itemExpiry)
    const env=form.getAll('environments').map(String)
    if(env.length)out.environments=env
    const budget=runBudget(f.maxCost,f.costUnit)
    if(budget.maxCost!=null)Object.assign(out,budget)
  }else{
    if(p.expiresAt)out.expiresAt=p.expiresAt
    if(p.environments)out.environments=p.environments
    if(p.maxCost!=null)Object.assign(out,{maxCost:p.maxCost,costUnit:p.costUnit})
  }
  for (const key of ['leaseSeconds','maxMinutes','maxRetries'] as const) {
    if (f[key]?.trim()) out[key]=Number(f[key])
  }
  return change()
}
