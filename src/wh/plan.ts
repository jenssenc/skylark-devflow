// 工时排期的接口和计算在前后端共用。工时量一律为人天。
export const kinds = ['需求','运维','其他'] as const
export const axes = ['前端','后端','测试','产品','未拆分'] as const
export const scopeNames = ['按月','上半年','下半年','全年'] as const
export type PlanKind = typeof kinds[number]
export type PlanScope = typeof scopeNames[number]
export interface PlanQuery {year:number; month:number; scope:PlanScope; kind:''|PlanKind; personId:string; query:string}
export interface PlanSettings {
  enabled:boolean; planning:boolean; apply:boolean; target:number; targets:Record<string,number>
  calendar:Record<string,boolean>; revision:number
}
export interface PlanFields {
  kind:PlanKind; title:string; req:string; personId:string; anchor:string; until:string; manual:boolean; parallel:boolean
}
export interface PlanChange {writer:string; description:string; revision:number; time:string}
export interface PlanRow extends PlanFields {
  id:string; person:string; creatorId:string; revision:number; canEdit:boolean; canRemove:boolean
  entries:Record<string,number>[]; history:PlanChange[]
}
export interface PlanRequirement {
  id:string; title:string; revision:number; stage:string; release:string; canApply:boolean; expectedTestDate:string
}
export interface PlanData {
  settings:PlanSettings; rows:PlanRow[]; permissions:{log:boolean; summary:boolean; export:boolean; admin:boolean}
  requirements:PlanRequirement[]; members:{id:string;name:string}[]; revision:number; today:string; projectName:string
}
export interface PlanResult {id?:string;row?:PlanRow;settings?:PlanSettings;reqRevision?:number}
export interface Schedule {
  row:PlanRow; start:string; end:string; days:string[]; values:number[]; total:number; need:number; over:boolean
  breakdown:Record<string,number[]>; err?:string; unknown:boolean
}
export interface PeriodRow extends Schedule {parts:number[];amount:number}
export interface PlanSummary {period:string;amount:number;goal:number;missing:number;count:number;byRole:number[]}
export interface PlanReport {
  months:string[]; rows:PeriodRow[]; summary:PlanSummary[]; byRole:number[]; goal:number; missing:number; sum:number; scoped:boolean; unknown:boolean
}
export interface PlanSheet {name:string; headers:string[]; rows:(string|number)[][]; footer:(string|number)[]}
