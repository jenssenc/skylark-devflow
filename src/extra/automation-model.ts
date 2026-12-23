import {capabilities,iso,type Revision} from './model.ts'
import type {ProjectData} from '../types.ts'

export const workLabels={requirement:'需求',task:'子任务',bug:'Bug',maintenance:'维护任务'}
export type Kind=keyof typeof workLabels
export type Target={kind:Kind;id:string}
export type Work=Target & {title:string;state:string;req?:string;task?:string;version?:string}
export type QueueRow=Work & {action:string;owner:string;end:string;mode:string;paused:boolean;reason:string;eligibleCount:number;claimable:boolean}
export type Rule=Revision & {
  source:string;key:string;title:string;desc:string;version:string;end:string;enabled:boolean;intervalMinutes:number
  dueAt:string;nextDueAt:string;lastDueAt?:string;lastWorkId?:string;queueReason?:string;author:string;updated:string
}
export type Limits=Revision & Target & {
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
  return {type:'automation.maintenanceRule',payload:{...payload,intervalMinutes}}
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
  return !!(p.paused || p.mode || p.agentIds || p.capabilities || p.maxMinutes!=null || p.leaseSeconds!=null || p.maxRetries!=null)
}
export function itemPayload(p:Limits,f:Record<string,string>,form:FormData,reset=false):Limits {
  const out:Limits={kind:p.kind,id:p.id,revision:p.revision}
  if (reset) return out
  if (f.paused) out.paused=true
  if (f.mode) out.mode=f.mode
  if (f.limitAgents) out.agentIds=form.getAll('agentIds').map(String)
  if (f.limitActions) out.capabilities=form.getAll('capabilities').map(String).filter(c=>Object.hasOwn(capabilities,c))
  for (const key of ['leaseSeconds','maxMinutes','maxRetries'] as const) {
    if (f[key]?.trim()) out[key]=Number(f[key])
  }
  return out
}
