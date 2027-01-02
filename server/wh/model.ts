export {hasWhPermission} from '../../src/roles.ts'
import {round2,isoToLocalTime,isoToLocalDate} from '../run-metrics.ts'
export {round2,isoToLocalTime,isoToLocalDate,todayInTimezone,aggregateAgentRuns,medianNumber,type AgentRunRow} from '../run-metrics.ts'
import type { Actor, ProjectData } from '../core.ts'
import { shareOwner, type PlanRow } from '../../src/wh/plan.ts'

export const WH_CORE_KINDS = ['需求开发', '需求分析', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '其他'] as const
export const WH_ALL_KINDS = ['需求开发', '需求分析', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '人工复核', '其他'] as const
export type WorkKind = (typeof WH_ALL_KINDS)[number]
export type TargetKind = 'requirement' | 'task' | 'bug' | 'maintenance' | 'other'
export const WH_SHEETS = ['月度汇总', '每日工时', '需求投入', '工时明细', 'Bug 与返工', '项目与版本'] as const
export type SheetName = (typeof WH_SHEETS)[number]
export const DETAIL_SHEETS = new Set<SheetName>(['工时明细', 'Bug 与返工'])

export const NON_REQ_ITEMS = [
  { targetKind: 'other' as const, targetId: 'MEETING', targetTitle: '需求评审与技术支持', defaultKind: '其他' as WorkKind },
  { targetKind: 'other' as const, targetId: 'MAINT', targetTitle: '构建与环境维护', defaultKind: '技术维护' as WorkKind },
  { targetKind: 'other' as const, targetId: 'OTHER', targetTitle: '其他非需求工作', defaultKind: '其他' as WorkKind },
]

export const ROLE_DIRECTION: Record<string, string> = {
  pm: '产品',
  dev: '研发',
  qa: '测试',
  release: '发布',
  admin: '管理',
  member: '协作',
}

export interface WorkRule {
  projectId: string
  minutesPerDay: number
  stepMinutes: number
  requireOnDeliver: boolean
  allowNonReq: boolean
  timezone: string
  workdays: number[]
  effectiveMonth: string
  revision: number
  updatedByName: string
  updatedAt: string
}

export interface MonthStatus {
  projectId: string
  month: string
  locked: boolean
  reportVersion: number
  frozenMinutesPerDay: number | null
  frozenStepMinutes: number | null
  revision: number
  lockedByName: string
  lockedAt: string | null
  reason: string
  history: Array<{
    action: 'lock' | 'reopen'
    by: string
    byId: string
    time: string
    reason: string
    reportVersion: number
    minutesPerDay: number
  }>
}

export interface WorkEntry {
  id: string
  projectId: string
  projectName: string
  principalId: string
  personName: string
  workDate: string // YYYY-MM-DD
  month: string // YYYY-MM
  targetKind: TargetKind
  targetId: string
  targetTitle: string
  reqId: string
  versionName: string
  direction: string
  workKind: WorkKind
  minutes: number
  centidays?: number | null
  hours: number
  note: string
  sourceRef: string
  runId: string
  revision: number
  voidedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface EstimateRecord {
  projectId: string
  reqId: string
  contributions?: PlanRow['entries']
  minutes: number
  centidays?: number | null
  basis: string
  samples: string[]
  revision: number
  updatedByName: string
  updatedAt: string
  history: Array<{
    revision: number
    minutes: number
    centidays?: number | null
    basis: string
    samples: string[]
    by: string
    time: string
  }>
}

// 改派只影响当前估时，原成员已经登记的实际投入按原账号保留。
export function currentShares(data: ProjectData) {
  const members = new Map(data.members.map(member => [member.name, member.id]))
  const owners = new Map<string, string>()
  for (const requirement of data.requirements) {
    for (const task of requirement.tasks ?? []) {
      const owner = members.get(task.owner)
      if (owner && !task.direct) owners.set(task.id, owner)
    }
  }
  return (entries: PlanRow['entries']) => entries.map(values => Object.fromEntries(
    Object.entries(values).filter(([key]) => {
      const { taskId, personId } = shareOwner(key)
      return !taskId || owners.get(taskId) === personId
    }),
  ))
}

export interface CatalogItem {
  projectId: string
  projectName: string
  targetKind: TargetKind
  targetId: string
  targetTitle: string
  reqId: string
  reqTitle: string
  versionName: string
  direction: string
  defaultKind: WorkKind
  stage: string
}

export function minutesToHours(minutes: number): number {
  return round2(minutes / 60)
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

// 1 = Monday ... 7 = Sunday
export function isoWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return day === 0 ? 7 : day
}

export function addDays(dateStr: string, offset: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + offset))
  return dt.toISOString().slice(0, 10)
}

export function mondayOf(dateStr: string): string {
  return addDays(dateStr, -(isoWeekday(dateStr) - 1))
}

export function monthEnd(month: string): string {
  return `${month}-${String(daysInMonth(month)).padStart(2, '0')}`
}

export function defaultRule(projectId: string): WorkRule {
  return {
    projectId,
    minutesPerDay: 480,
    stepMinutes: 15,
    requireOnDeliver: false,
    allowNonReq: true,
    timezone: 'Asia/Shanghai',
    workdays: [1, 2, 3, 4, 5],
    effectiveMonth: '',
    revision: 0,
    updatedByName: '',
    updatedAt: '',
  }
}

export function effectiveMinutesPerDay(rule: WorkRule, monthRow?: MonthStatus | null, month?: string): number {
  if (monthRow?.locked && monthRow.frozenMinutesPerDay) return monthRow.frozenMinutesPerDay
  if (rule.effectiveMonth && month && month < rule.effectiveMonth) return 480
  return rule.minutesPerDay || 480
}

export function effectiveStepMinutes(rule: WorkRule, monthRow?: MonthStatus | null, month?: string): number {
  if (monthRow?.locked && monthRow.frozenStepMinutes) return monthRow.frozenStepMinutes
  if (rule.effectiveMonth && month && month < rule.effectiveMonth) return 15
  return rule.stepMinutes || 15
}

export function buildProjectCatalog(projectId: string, projectName: string, data: ProjectData, allowNonReq: boolean): CatalogItem[] {
  const items: CatalogItem[] = []
  const reqMap = new Map<string, any>()
  const taskMap = new Map<string,{parent:any,task:any}>()
  for (const r of data.requirements || []) {
    reqMap.set(r.id, r)
    if (r.mergedInto) continue
    items.push({
      projectId,
      projectName,
      targetKind: 'requirement',
      targetId: r.id,
      targetTitle: r.title,
      reqId: r.id,
      reqTitle: r.title,
      versionName: r.version || '未排期',
      direction: r.ends?.[0] || '',
      defaultKind: r.version ? '需求开发' : '需求分析',
      stage: r.version ? (r.stage || '待领取') : (r.state || '待评估'),
    })
    for (const t of r.tasks || []) {
      taskMap.set(t.id,{parent:r,task:t})
      items.push({
        projectId,
        projectName,
        targetKind: 'task',
        targetId: t.id,
        targetTitle: t.title,
        reqId: r.id,
        reqTitle: r.title,
        versionName: r.version || '未排期',
        direction: t.end || r.ends?.[0] || '',
        defaultKind: t.state === '待返工' ? '验收返工' : t.state === '待联调' ? '联调测试' : '需求开发',
        stage: t.state || '待领取',
      })
    }
  }
  for (const b of data.bugs || []) {
    const linked = taskMap.get(b.task)
    const parent = reqMap.get(b.req) ?? linked?.parent
    const task = linked && linked.parent === parent ? linked.task : undefined
    items.push({
      projectId,
      projectName,
      targetKind: 'bug',
      targetId: b.id,
      targetTitle: b.title,
      reqId: parent?.id || '',
      reqTitle: parent?.title || '',
      versionName: parent ? (parent.version || '未排期') : '未关联',
      direction: task?.end || parent?.ends?.[0] || '',
      defaultKind: '缺陷修复',
      stage: b.state || '待领取',
    })
  }
  for (const m of data.maintenance || []) {
    items.push({
      projectId,
      projectName,
      targetKind: 'maintenance',
      targetId: m.id,
      targetTitle: m.title,
      reqId: '',
      reqTitle: '',
      versionName: m.version || '未关联',
      direction: m.end || '',
      defaultKind: '技术维护',
      stage: m.state || '待领取',
    })
  }
  if (allowNonReq) {
    for (const n of NON_REQ_ITEMS) {
      items.push({
        projectId,
        projectName,
        targetKind: n.targetKind,
        targetId: n.targetId,
        targetTitle: n.targetTitle,
        reqId: '',
        reqTitle: '',
        versionName: '未关联',
        direction: '',
        defaultKind: n.defaultKind,
        stage: '常规',
      })
    }
  }
  return items
}

const EVENT_LABEL: Record<string, { label: string; kind: WorkKind }> = {
  'task.claim': { label: '领取任务', kind: '需求开发' },
  'task.deliver': { label: '提交联调', kind: '需求开发' },
  'task.integrate': { label: '完成联调', kind: '联调测试' },
  'task.verify': { label: '独立验证', kind: '联调测试' },
  'task.assist': { label: '协作处理', kind: '需求开发' },
  'task.resume': { label: '解除协助', kind: '需求开发' },
  'task.signal': { label: '开发提交', kind: '需求开发' },
  'requirement.claim': { label: '领取需求', kind: '需求开发' },
  'requirement.comment': { label: '需求讨论', kind: '其他' },
  'requirement.accept': { label: '产品验收', kind: '联调测试' },
  'bug.claim': { label: '领取缺陷', kind: '缺陷修复' },
  'bug.fix': { label: '提交修复', kind: '缺陷修复' },
  'bug.retest': { label: '缺陷复测', kind: '联调测试' },
  'automation.complete': { label: '完成维护', kind: '技术维护' },
}

export interface ActivitySuggestion {
  key: string
  time: string
  event: string
  targetKind: TargetKind
  targetId: string
  targetTitle: string
  reqId: string
  versionName: string
  workKind: WorkKind
  note: string
  loggedMinutes: number
  sourceRef: string
}

export function buildDailySuggestions(
  projectId: string,
  projectName: string,
  data: ProjectData,
  actor: Actor,
  dateStr: string,
  entriesForDay: WorkEntry[],
  tz = 'Asia/Shanghai',
  catalog = buildProjectCatalog(projectId, projectName, data, true),
): ActivitySuggestion[] {
  const byId = new Map<string, CatalogItem>()
  for (const item of catalog) byId.set(item.targetId, item)
  const minutesByTarget=new Map<string,number>()
  for(const entry of entriesForDay){
    const key=entry.targetKind+':'+entry.targetId
    minutesByTarget.set(key,(minutesByTarget.get(key)??0)+entry.minutes)
  }

  const merged = new Map<string, ActivitySuggestion>()
  const push = (
    item: CatalogItem | undefined,
    iso: string,
    eventLabel: string,
    kind: WorkKind,
    note: string,
    sourceRef: string,
  ) => {
    if (!item) return
    if (isoToLocalDate(iso, tz) !== dateStr) return
    const key = `${item.targetKind}:${item.targetId}`
    const time = isoToLocalTime(iso, tz) || '09:00'
    const loggedMinutes = minutesByTarget.get(key) ?? 0
    const prev = merged.get(key)
    if (!prev || time >= prev.time) {
      merged.set(key, {
        key,
        time,
        event: prev && !prev.event.includes(eventLabel) ? `${prev.event} / ${eventLabel}` : eventLabel,
        targetKind: item.targetKind,
        targetId: item.targetId,
        targetTitle: item.targetTitle,
        reqId: item.reqId,
        versionName: item.versionName,
        workKind: kind,
        note: note || prev?.note || item.targetTitle,
        loggedMinutes,
        sourceRef: sourceRef || prev?.sourceRef || '',
      })
    }
  }

  for (const ev of data.events || []) {
    const info = EVENT_LABEL[ev.type]
    if (!info) continue
    if (ev.actorId !== actor.id && ev.by !== actor.name) continue
    const item = byId.get(ev.subject)
    push(item, ev.time, info.label, info.kind, item?.targetTitle || '', ev.id || ev.type)
  }

  for (const r of data.requirements || []) {
    for (const t of r.tasks || []) {
      const item = byId.get(t.id)
      for (const rd of t.rounds || []) {
        if (rd.byId === actor.id || rd.by === actor.name) {
          push(item, rd.time, '提交联调', '需求开发', rd.evidence || t.title, `${t.id}#r${rd.round}`)
        }
        for (const chk of rd.checks || []) {
          if (chk.byId === actor.id || chk.by === actor.name) {
            push(item, chk.time, '独立验证', '联调测试', chk.verdict || t.title, `${t.id}#r${rd.round}`)
          }
        }
      }
    }
  }

  for (const b of data.bugs || []) {
    const item = byId.get(b.id)
    for (const rd of b.rounds || []) {
      if (rd.byId === actor.id || rd.by === actor.name) {
        push(item, rd.time, '提交修复', '缺陷修复', rd.fix || rd.evidence || b.title, `${b.id}#r${rd.round}`)
      }
      if (rd.tester === actor.name && rd.retestAt) {
        push(item, rd.retestAt, '缺陷复测', '联调测试', rd.verdict || b.title, `${b.id}#r${rd.round}`)
      }
    }
  }

  return [...merged.values()].sort((a, b) => a.time.localeCompare(b.time))
}

type DayEntry = Pick<WorkEntry, 'projectId' | 'month' | 'minutes' | 'centidays'>
type Rules = Map<string,WorkRule>
type Months = Map<string,MonthStatus>

// Newly entered amounts are exact hundredths. Only legacy durations use the project's monthly divisor.
export function rawDays(row:DayEntry,rules:Rules,months:Months) {
  if (row.centidays != null) return row.centidays / 100
  const {projectId,month}=row
  return row.minutes / effectiveMinutesPerDay(rules.get(projectId) ?? defaultRule(projectId), months.get(projectId+'|'+month), month)
}
export function withDays<T extends DayEntry>(row:T,rules:Rules,months:Months) {
  const rawPersonDays=rawDays(row,rules,months)
  return {...row,rawPersonDays,personDays:round2(rawPersonDays)}
}
export function historyDays(h:{project_id:string; before_data:any; after_data:any},rules:Rules,months:Months) {
  const value = (row:any) => row == null ? null : withDays({...row, projectId:h.project_id, month:row.workDate.slice(0,7)},rules,months)
  return {before:value(h.before_data),after:value(h.after_data)}
}
export function estimateDays(est:Pick<EstimateRecord,'projectId'|'updatedAt'|'minutes'|'centidays'>,rules:Rules,months:Months) {
  const month=isoToLocalDate(est.updatedAt,rules.get(est.projectId)?.timezone).slice(0,7)
  return rawDays({...est,month},rules,months)
}
export function estimateHistory(est:EstimateRecord,rules:Rules,months:Months) {
  return est.history.map(row=>({...row,personDays:round2(estimateDays({...row,projectId:est.projectId,updatedAt:row.time},rules,months))}))
}
export function personDaysForEntries(entries:DayEntry[], rules:Rules, months:Months, round=true): number {
  // Convert once per project-month. Rounding each historical entry would lose fractions on every row.
  let centidays=0
  const legacy=new Map<string,DayEntry>()
  for(const row of entries){
    if(row.centidays!=null){centidays+=row.centidays;continue}
    const key=row.projectId+'|'+row.month
    const group=legacy.get(key)
    if(group)group.minutes+=row.minutes
    else legacy.set(key,{projectId:row.projectId,month:row.month,minutes:row.minutes})
  }
  let days=centidays/100
  for(const group of legacy.values())days+=rawDays(group,rules,months)
  return round?round2(days):days
}

export function deviationFor(cumulativeMinutes:number,estimateMinutes:number|null,cumulativeDays=cumulativeMinutes/480,estimatedDays:number|null=estimateMinutes===null?null:estimateMinutes/480){
  if(estimateMinutes===null || estimatedDays===null){
    return {status:'unestimated' as const,diffMinutes:null,diffHours:null,diffDays:null,pct:null}
  }
  const diffMinutes=cumulativeMinutes-estimateMinutes
  const diffHours=minutesToHours(diffMinutes)
  const diffDays=round2(cumulativeDays-estimatedDays)
  if(estimatedDays===0)return {status:'zero_estimate' as const,diffMinutes,diffHours,diffDays,pct:null}
  const pct=Math.round((cumulativeDays-estimatedDays)*1000/estimatedDays)/10
  return {status:'estimated' as const,diffMinutes,diffHours,diffDays,pct}
}
