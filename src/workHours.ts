import {createElement,use,type ComponentType,type ReactNode} from 'react'
import type {Actor} from './types'
import {allowsHours,permitsDuty} from './roles'

type Target = {targetKind:'task'|'requirement'|'bug'|'maintenance'; targetId:string; reqId?:string; optionalOnly?:boolean; disabled?:boolean; completedAt?:string}
export interface EstimateTarget {
  taskId?:string
  id:string
  title:string
  ends?:string[]
}
export interface QuickHoursTarget {
  targetKind:'requirement'|'task'|'bug'
  targetId:string
  title:string
  reqId?:string
  defaultKind?:'需求分析'|'需求开发'|'联调测试'|'需求变更'|'缺陷修复'|'验收返工'|'技术维护'|'其他'
}
interface Submission {
  targetKind:'task'|'requirement'|'bug'|'maintenance'
  targetId:string
  workKind:'技术维护'|'需求开发'|'联调测试'|'验收返工'|'缺陷修复'
  note:string
  sourceRef?:string
}
interface InlineEntry {
  submitHours:(entry:Submission)=>Promise<{skipped:boolean;personDays?:number}>
  validateBeforeParent:()=>string|null
  fields:(error?:string)=>ReactNode
}
interface ClaimEstimate {
  validate:()=>string|null
  payload:{workEstimate?:{personDays:number|null;before:(number|null)[]}}
  fields:()=>ReactNode
}
export interface HoursPlugin {
  Page:ComponentType<{page:string}>
  EffortLink:ComponentType<{reqId:string;req?:EstimateTarget}>
  EstimateField:ComponentType<{req:EstimateTarget}>
  RequirementEstimateModal:ComponentType<{req:EstimateTarget|null;close:()=>void}>
  QuickHoursModal:ComponentType<{target:QuickHoursTarget|null;close:()=>void}>
  useClaimEstimate:(req:EstimateTarget,enabled:boolean)=>ClaimEstimate
  useEntry:(value:string,set:(value:string)=>void,target:Target)=>InlineEntry
  operation:(projectId:string,operationId:string)=>Promise<{result:unknown}>
}
// Presence is fixed at build time. Only a mounted hours control loads the
// plugin. Forms wait for its actual validation hook before allowing submit.
const plugins:Partial<Record<string,()=>Promise<HoursPlugin>>>=import.meta.glob<HoursPlugin>('./wh/plugin*.tsx',{import:'default'})
const hours=plugins['./wh/plugin.tsx']
export const hoursInstalled=!!hours
let pending:Promise<HoursPlugin>|undefined
const load=()=>pending??=hours!()
// Page is already lazy in the plugin. Render it directly after resolution.
export const WorkHours:HoursPlugin['Page']|undefined=hours&&(props=>createElement(use(load()).Page,props))
export const EffortLink:HoursPlugin['EffortLink']=props=>hours?createElement(use(load()).EffortLink,props):null
export const EstimateField:HoursPlugin['EstimateField']=props=>hours?createElement(use(load()).EstimateField,props):null
export const RequirementEstimateModal:HoursPlugin['RequirementEstimateModal']=props=>
  hours&&props.req?createElement(use(load()).RequirementEstimateModal,props):null
export const QuickHoursModal:HoursPlugin['QuickHoursModal']=props=>
  hours&&props.target?createElement(use(load()).QuickHoursModal,props):null
export const whOperation:HoursPlugin['operation']|undefined=hours&& (async(...args)=>(await load()).operation(...args))
export const useClaimEstimate:HoursPlugin['useClaimEstimate']=hours?
  (...args)=>use(load()).useClaimEstimate(...args):()=>({validate:()=>null,payload:{},fields:()=>null})
export const useInlineHours:HoursPlugin['useEntry']=hours?
  (...args)=>use(load()).useEntry(...args):()=>({validateBeforeParent:()=>null,submitHours:async()=>({skipped:true}),fields:()=>null})
export function canWh(user:Actor|null|undefined,key:'wh_log'|'wh_summary'|'wh_detail'|'wh_export'|'wh_admin'){
  return !!hours && allowsHours(user,key)
}
export const canManageHours=(user:Actor)=>!!(hours&&user.kind==='human'&&user.workHours?.installed&&permitsDuty(user,'wh_admin'))

