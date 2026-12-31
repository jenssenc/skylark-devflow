import {grants,type RoleUser} from '../roles.ts'
export const kinds = ['需求','运维','其他'] as const
export const axes = ['前端','后端','测试','产品','未拆分'] as const
export function workAxis(actor:RoleUser,ends:string[]=[],pool=false) {
  const roles=grants(actor)
  if(pool&&roles.some(grant=>['admin','pm'].includes(grant.role)))return 3
  const profiles=roles.map(grant=>grant.profileName||'').join(' ')
  const front=/前端|frontend|front-end/i.test(profiles)
  const back=/后端|backend|back-end/i.test(profiles)
  if(front!==back)return front?0:1
  const primary=roles[0]?.role
  if(primary==='qa')return 2
  if(primary==='pm')return 3
  const matching=axes.slice(0,3).filter(label=>ends.includes(label))
  return matching.length===1?axes.indexOf(matching[0]):axes.length-1
}
export const taskShare=(task:string,actor:string)=>'task:'+task+':'+actor
export function shareOwner(key: string) {
  const separator = key.lastIndexOf(':')
  return key.startsWith('task:') && separator > 5
    ? { personId: key.slice(separator + 1), taskId: key.slice(5, separator) }
    : { personId: key, taskId: '' }
}
export function personalAxis(entries:PlanRow['entries']|undefined,key:string,preferred:number) {
  const existing=axes.map((_,index)=>index).filter(index=>entries?.[index]?.[key]!==undefined)
  return existing.includes(preferred)?preferred:existing[0]??preferred
}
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
  followTestDate?:boolean; targetDate?:string
  id:string; person:string; creatorId:string; revision:number; canEdit:boolean; canRemove:boolean
  entries:Record<string,number>[]; history:PlanChange[]
}
export interface PlanRequirement {
  owner?:string; submitted?:boolean
  id:string; title:string; revision:number; stage:string; release:string; canApply:boolean; expectedTestDate:string; estimateDays?:number|null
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


type Calendar = PlanSettings['calendar']
const pad = (n:number) => String(n).padStart(2,'0')
const dayNo = (value:string) => Date.parse(value+'T00:00:00Z')/86400000
const iso = (n:number) => new Date(n*86400000).toISOString().slice(0,10)
export const validDate = (value:string) => /^20\d{2}-\d\d-\d\d$/.test(value)&&Number.isFinite(dayNo(value))&&iso(dayNo(value))===value
export const offset = (value:string,n:number) => iso(dayNo(value)+n)
export const rangeName = ({year,month,scope}:PlanQuery) => year+' 年'+(scope==='按月'?' '+month+' 月':scope)
// Ad-hoc plan items have internal UUIDs. Show the item name or a short label in work logs.
export const targetCode = (id:string,label='预排') => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)?label:id
export const planFilename = (name:string,q:PlanQuery) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_')+'-'+rangeName(q).replaceAll(' ','')+'排期表.xlsx'
export function defaultSettings():PlanSettings {
  return {enabled:true,planning:true,apply:true,target:20,targets:{},calendar:{},revision:0}
}
// 中国大陆调休依据国务院办公厅 2026、2027 年部分节假日安排通知。项目例外优先。
const holidays=new Map<string,string>()
const swaps=new Set<string>()
function calendarYear(year:number,ranges:number[][],working:string[]){
  const names=['元旦','春节','清明节','劳动节','端午节','中秋节','国庆节']
  ranges.forEach(([m,start,end],index)=>{
    for(let d=start;d<=end;d++)holidays.set(year+'-'+pad(m)+'-'+pad(d),names[index])
  })
  for(const day of working)swaps.add(year+'-'+day)
}
calendarYear(2026,[[1,1,3],[2,15,23],[4,4,6],[5,1,5],[6,19,21],[9,25,27],[10,1,7]],['01-04','02-14','02-28','05-09','09-20','10-10'])
calendarYear(2027,[[1,1,3],[2,5,13],[4,3,5],[5,1,5],[6,9,9],[9,15,15],[10,1,7]],['01-31','02-14','05-08','09-26','10-09'])
export const holiday=(date:string)=>holidays.get(date)??(date.endsWith('-01-01')?'元旦':'')
const unknown=(date:string)=>!/^202[67]-/.test(date)
export function work(date:string,calendar:Calendar={}){
  return calendar[date]??(swaps.has(date)||(!holiday(date)&&![0,6].includes(new Date(date+'T00:00:00Z').getUTCDay())))
}
const sum=(a:number[])=>a.reduce((s,n)=>s+n,0)
const units=(n:number)=>Math.round(n*100)
const daysTotal=(a:number[])=>sum(a.map(units))/100
const zero=()=>axes.map(()=>0)
// 整数分配后，余下的 0.01 人天按岗位余数从大到小分发。跨月前后总量守恒。
function share(all:number[],take:number){
  const total=sum(all)
  if(total===take)return all.slice()
  if(!total||!take)return all.map(()=>0)
  const parts=all.map(n=>Math.floor(n*take/total))
  const order=all.map((n,i)=>({i,rem:n*take%total})).sort((a,b)=>b.rem-a.rem)
  for(let i=0,left=take-sum(parts);i<left;i++)parts[order[i].i]++
  return parts
}
export function schedule(row:PlanRow,calendar:Calendar={}):Schedule {
  const values=axes.map((_,axis)=>daysTotal(Object.values(row.entries[axis])))
  const total=daysTotal(values),parallel=row.parallel&&!row.manual
  const need=Math.ceil(parallel?Math.max(...values):total)
  const days:string[]=[],breakdown:Record<string,number[]>={}
  const plan:Schedule={row,values,total,days,breakdown,need,start:row.anchor,end:row.manual?row.until:'',over:false,unknown:unknown(row.anchor)}
  const invalid=(err:string)=>({...plan,err})
  if(!validDate(row.anchor))return invalid('请选择有效的开始日期。')
  if(row.manual&&(!validDate(row.until)||row.until<row.anchor))return invalid('结束日不能早于开始日。')
  if(!Number.isFinite(total)||total>1095||values.some(n=>n<0))return invalid('单项合计不能超过 1,095 人天。')
  const target=!row.manual&&row.followTestDate&&row.targetDate&&validDate(row.targetDate)?row.targetDate:''
  const first=dayNo(target||row.anchor),limit=row.manual?dayNo(row.until)-first:1830
  if(limit>1830)return invalid('请选择五年以内的排期区间。')
  if(!total&&!row.manual)return target?{...plan,start:target,end:target}:plan
  for(let n=0;n<=limit&&(row.manual||days.length<need);n++){
    const date=iso(first+(target?-n:n))
    if(date>='2100-01-01'||date<'2000-01-01')break
    if(work(date,calendar))days.push(date)
  }
  if(!days.length)return invalid('这段时间没有工作日，请调整日期或工作日历。')
  if(!row.manual&&days.length<need)return invalid('排期超过可用范围，请缩短工期。')
  if(target)days.reverse()
  if(!row.manual){plan.start=days[0];plan.end=target||days.at(-1)!}
  plan.over=days.length<need
  plan.unknown=plan.unknown||unknown(plan.end)
  const rest=values.map(units)
  const allocation=target?days.toReversed():days
  allocation.forEach((date,i)=>{
    const take=(n:number)=>row.manual?Math.round(n/(days.length-i)):Math.min(n,100)
    const allot=parallel?rest.map(take):share(rest,take(sum(rest)))
    const part=breakdown[date.slice(0,7)]??=zero()
    allot.forEach((n,k)=>{rest[k]-=n;part[k]+=n})
  })
  for(const period of Object.keys(breakdown))breakdown[period]=breakdown[period].map(n=>n/100)
  return plan
}
export function inPeriod(plan:Schedule,months:string[]):PeriodRow {
  const parts=axes.map((_,i)=>daysTotal(months.map(m=>plan.breakdown[m]?.[i]??0)))
  return {...plan,parts,amount:daysTotal(parts)}
}
export function comparePlanDates(left: PeriodRow, right: PeriodRow) {
  return left.start.localeCompare(right.start) || left.end.localeCompare(right.end) ||
    (left.row.req || left.row.title).localeCompare(right.row.req || right.row.title, 'zh-CN', { numeric: true }) || left.row.id.localeCompare(right.row.id)
}

export function memberEstimates(period: PlanReport) {
  const members = new Map<string, { personId: string; direct: number; tasks: number; other: number; total: number }>()
  for (const plan of period.rows) {
    const months = Object.keys(plan.breakdown).sort()
    plan.row.entries.forEach((contributors, axis) => {
      const keys = Object.keys(contributors).sort()
      if (!keys.length) return
      const remaining = keys.map(key => units(contributors[key]))
      // 每月从同一份岗位余额分配，避免跨月单独四舍五入后，同一人的合计偏差 0.01 人天。
      for (const month of months) {
        const allocation = share(remaining, units(plan.breakdown[month][axis]))
        allocation.forEach((amount, index) => {
          remaining[index] -= amount
          if (!amount || !period.months.includes(month)) return
          const { personId, taskId } = shareOwner(keys[index])
          const record = members.get(personId) ?? { personId, direct: 0, tasks: 0, other: 0, total: 0 }
          record[taskId ? 'tasks' : plan.row.kind === '需求' ? 'direct' : 'other'] += amount
          record.total += amount
          members.set(personId, record)
        })
      }
    })
  }
  return [...members.values()].sort((left, right) => right.total - left.total || left.personId.localeCompare(right.personId))
    .map(({ personId, direct, tasks, other, total }) => ({ personId, direct: direct / 100, tasks: tasks / 100, other: other / 100, total: total / 100 }))
}
export function planFilter({kind,personId,query}:PlanQuery){
  const term=query.trim().toLowerCase()
  return (row:PlanRow)=>(!kind||kind===row.kind)&&(!personId||personId===row.personId)&&
    (!term||[row.req,row.title,row.person].join(' ').toLowerCase().includes(term))
}
export function report(rows:PlanRow[],settings:PlanSettings,q:PlanQuery):PlanReport {
  const {year,month,scope,kind,personId}=q,query=q.query.trim().toLowerCase()
  const months=Array.from({length:scope==='全年'?12:scope==='按月'?1:6},(_,i)=>year+'-'+pad(i+(scope==='按月'?month:scope==='下半年'?7:1)))
  const plans=rows.filter(planFilter(q))
    .map(r=>inPeriod(schedule(r,settings.calendar),months))
    .filter(p=>!p.err&&(p.amount>0||(!p.total&&months.includes(p.start.slice(0,7)))))
  plans.sort(comparePlanDates)
  const summary=months.map(period=>{
    const active=plans.filter(p=>p.total?sum(p.breakdown[period]??[])>0:p.start.startsWith(period))
    const byRole=axes.map((_,i)=>daysTotal(active.map(p=>p.breakdown[period]?.[i]??0)))
    const amount=daysTotal(byRole),goal=settings.targets[period]??settings.target
    return {period,amount,goal,missing:Math.max(0,units(goal)-units(amount))/100,count:active.length,byRole}
  })
  const byRole=axes.map((_,i)=>daysTotal(plans.map(p=>p.parts[i])))
  return {rows:plans,months,summary,byRole,sum:daysTotal(byRole),goal:daysTotal(summary.map(m=>m.goal)),missing:daysTotal(summary.map(m=>m.missing)),
    scoped:!!(kind||personId||query),unknown:unknown(months[0])||plans.some(p=>p.unknown)}
}
export function upcoming(data:PlanData,query:PlanQuery,months:string[]) {
  if(!data.settings.apply||query.kind&&query.kind!=='需求')return []
  const linked=new Set(data.rows.map(row=>row.req))
  const owner=query.personId?data.members.find(member=>member.id===query.personId)?.name:''
  const term=query.query.trim().toLowerCase()
  return data.requirements.filter(row=>!linked.has(row.id)&&!row.submitted&&row.expectedTestDate>=data.today&&
    !['待测试','已验收','已上线'].includes(row.stage)&&months.includes(row.expectedTestDate.slice(0,7))&&
    (!query.personId||!!owner&&row.owner===owner)&&[row.id,row.title,row.owner].join(' ').toLowerCase().includes(term))
    .sort((left,right)=>left.expectedTestDate.localeCompare(right.expectedTestDate)||left.id.localeCompare(right.id))
}
export function sheetsFor(data:PlanData,q:PlanQuery,expand:boolean):PlanSheet[]{
  const {summary,months,rows,byRole,scoped,goal,missing,sum:total}=report(data.rows,data.settings,q)
  const monthly=months.length===1,gap=summary.filter(m=>m.missing>0).length
  const roles=expand?[...axes]:[]
  const split=(values:number[])=>expand?values:[]
  const due=data.settings.apply,req=new Map(data.requirements.map(r=>[r.id,r]))
  return [{name:'月度汇总',headers:['月份','事项数','计划人天',...(scoped?[]:['最低目标','缺口','达标']),...roles],
    rows:summary.map(m=>[m.period,m.count,m.amount,...(scoped?[]:[m.goal,m.missing,m.missing?'否':'是']),...split(m.byRole)]),
    footer:['合计（去重）',rows.length,total,...(scoped?[]:[goal,missing,gap?'未达标 '+gap+' 月':'全部达标']),...split(byRole)]
  },{name:'事项明细',headers:['编号','事项名称','类型','负责人','开始日期','结束日期','总人天',monthly?'本月人天':'本期人天',...roles,
    ...(monthly?[]:months.map(m=>Number(m.slice(5))+' 月')),...(due?['预计提测日']:[])],
    rows:rows.map(p=>[p.row.req,p.row.title,p.row.kind,p.row.person,p.start,p.end,p.total,p.amount,...split(p.parts),
      ...(monthly?[]:months.map(m=>daysTotal(p.breakdown[m]??[]))),...(due?[req.get(p.row.req)?.expectedTestDate??'']:[])]),
    footer:['合计',rows.length+' 项','','','','','',total,...split(byRole),...(monthly?[]:summary.map(m=>m.amount)),...(due?['']:[])]}]
}
