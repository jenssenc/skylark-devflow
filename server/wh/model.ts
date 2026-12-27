import {permitsDuty} from '../../src/roles.ts'
import type { Actor, ProjectData } from '../core.ts'

export const WH_CORE_KINDS = ['需求开发', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '其他'] as const
export const WH_ALL_KINDS = ['需求开发', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '人工复核', '其他'] as const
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
  minutes: number
  basis: string
  samples: string[]
  revision: number
  updatedByName: string
  updatedAt: string
  history: Array<{
    revision: number
    minutes: number
    basis: string
    samples: string[]
    by: string
    time: string
  }>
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

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export function minutesToHours(minutes: number): number {
  return round2(minutes / 60)
}

function localFormatters(timeZone:string){
  return {
    timeZone,
    date:new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}),
    time:new Intl.DateTimeFormat('en-GB',{timeZone,hour:'2-digit',minute:'2-digit',hour12:false}),
  }
}
let formatters=localFormatters('Asia/Shanghai')
export function todayInTimezone(tz = 'Asia/Shanghai', now = new Date()): string {
  if(formatters.timeZone!==tz)formatters=localFormatters(tz)
  const parts = formatters.date.formatToParts(now)
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function isoToLocalDate(iso: string | undefined | null, tz = 'Asia/Shanghai'): string {
  if (!iso) return ''
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  return todayInTimezone(tz, new Date(parsed))
}

export function isoToLocalTime(iso: string | undefined | null, tz = 'Asia/Shanghai'): string {
  if (!iso) return ''
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  if(formatters.timeZone!==tz)formatters=localFormatters(tz)
  const parts = formatters.time.formatToParts(new Date(parsed))
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  return `${get('hour')}:${get('minute')}`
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

export function hasWhPermission(actor: Actor, key: 'wh_log' | 'wh_summary' | 'wh_detail' | 'wh_export' | 'wh_admin'): boolean {
  if (actor.kind !== 'human') return false
  return permitsDuty(actor,key)
}

export function buildProjectCatalog(projectId: string, projectName: string, data: ProjectData, allowNonReq: boolean): CatalogItem[] {
  const items: CatalogItem[] = []
  const reqMap = new Map<string, any>()
  const taskMap = new Map<string,{parent:any,task:any}>()
  for (const r of data.requirements || []) {
    reqMap.set(r.id, r)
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
      defaultKind: '需求开发',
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

export interface AgentRunRow {
  projectId: string
  projectName: string
  runId: string
  round: number
  agent: string
  workId: string
  reqId: string
  versionName: string
  state: string
  durationMinutes: number | null
  wallMinutes: number | null
  cost: number | null
  costUnit: string | null
  startedAt: string
  crossMonth: boolean
}

export function aggregateAgentRuns(
  projects: Array<{ id: string; name: string; data: ProjectData }>,
  month: string,
  filters: { projectId?: string; version?: string; reqId?: string },
  tz = 'Asia/Shanghai',
) {
  const seen = new Map<string, AgentRunRow & { _interval?: [number, number] }>()

  for (const proj of projects) {
    if (!proj.data.runs?.length || (filters.projectId && filters.projectId !== proj.id)) continue
    const reqByWork = new Map<string, { reqId: string; version: string }>()
    for (const r of proj.data.requirements || []) {
      reqByWork.set(r.id, { reqId: r.id, version: r.version || '未排期' })
      for (const t of r.tasks || []) reqByWork.set(t.id, { reqId: r.id, version: r.version || '未排期' })
    }
    for (const b of proj.data.bugs || []) {
      const parent = b.req ? reqByWork.get(b.req) : b.task ? reqByWork.get(b.task) : undefined
      reqByWork.set(b.id, { reqId: parent?.reqId || '', version: parent?.version || '未关联' })
    }

    for (const run of proj.data.runs) {
      // DevFlow automation runs store `updated` / `checkedAt` (not `updatedAt`).
      const stamp = run.startedAt || run.createdAt || run.updated || run.updatedAt || run.endedAt
      const localDate = isoToLocalDate(stamp, tz)
      if (!localDate || !localDate.startsWith(month)) continue
      const info = reqByWork.get(run.workId) ?? { reqId: '', version: '未关联' }
      if (filters.version && info.version !== filters.version) continue
      if (filters.reqId && info.reqId !== filters.reqId) continue

      const round = Number(run.round || 1)
      const dedupKey = `${proj.id}:${run.id}:${round}`
      const startMs = run.startedAt ? Date.parse(run.startedAt) : NaN
      const endIso = run.endedAt || run.checkedAt || run.updated || run.updatedAt || run.heartbeatAt
      const endMs = endIso ? Date.parse(endIso) : NaN
      let durationMinutes: number | null = null
      let interval: [number, number] | undefined
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        durationMinutes = Math.round((endMs - startMs) / 60000)
        interval = [startMs, endMs]
      }
      const endLocalDate = isoToLocalDate(endIso, tz)
      const crossMonth = Boolean(endLocalDate && endLocalDate.slice(0, 7) !== localDate.slice(0, 7))

      const cost = typeof run.cost === 'number' && Number.isFinite(run.cost) ? run.cost : null
      const costUnit = cost !== null && typeof run.costUnit === 'string' && run.costUnit.trim() ? run.costUnit.trim() : null

      const prev = seen.get(dedupKey)
      // Keep the latest revision / highest reported cumulative cost for the same run + round
      if (!prev || (cost !== null && (prev.cost === null || cost >= prev.cost))) {
        seen.set(dedupKey, {
          projectId: proj.id,
          projectName: proj.name,
          runId: run.id,
          round,
          agent: run.agent || '外部执行端',
          workId: run.workId || '',
          reqId: info.reqId,
          versionName: info.version,
          state: run.state || '未知',
          durationMinutes,
          wallMinutes: durationMinutes,
          cost,
          costUnit,
          startedAt: stamp || '',
          crossMonth,
          _interval: interval,
        })
      }
    }
  }

  const deduped = [...seen.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  // Compute merged wall-clock duration strictly from deduplicated runs
  const intervals = deduped.flatMap(r => (r._interval ? [r._interval] : []))
  intervals.sort((a, b) => a[0] - b[0])
  let wallMs = 0
  let curStart = -1
  let curEnd = -1
  for (const [s, e] of intervals) {
    if (curStart < 0) { curStart = s; curEnd = e }
    else if (s <= curEnd) { curEnd = Math.max(curEnd, e) }
    else { wallMs += curEnd - curStart; curStart = s; curEnd = e }
  }
  if (curStart >= 0) wallMs += curEnd - curStart

  const rows: AgentRunRow[] = deduped.map(({ _interval: _, ...rest }) => rest)

  const costByUnit = new Map<string, { unit: string; total: number; runs: number; zeroRuns: number }>()
  let missingCostRuns = 0
  let totalExecMinutes = 0
  let unknownDurationRuns = 0
  for (const r of rows) {
    if (r.durationMinutes === null) unknownDurationRuns++
    else totalExecMinutes += r.durationMinutes
    if (r.cost === null || !r.costUnit) {
      missingCostRuns++
    } else {
      const bucket = costByUnit.get(r.costUnit) ?? { unit: r.costUnit, total: 0, runs: 0, zeroRuns: 0 }
      bucket.total = round2(bucket.total + r.cost)
      bucket.runs++
      if (r.cost === 0) bucket.zeroRuns++
      costByUnit.set(r.costUnit, bucket)
    }
  }

  return {
    rows,
    totalRuns: rows.length,
    totalExecMinutes,
    wallMinutes: Math.round(wallMs / 60000),
    unknownDurationRuns,
    missingCostRuns,
    costByUnit: [...costByUnit.values()],
  }
}

export function medianNumber(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : round2((sorted[mid - 1] + sorted[mid]) / 2)
}

export function personDaysForEntries(
  entries: Pick<WorkEntry, 'projectId' | 'month' | 'minutes'>[],
  rulesByProject: Map<string, WorkRule>,
  monthsByKey: Map<string, MonthStatus>,
): number {
  if (!entries.length) return 0
  const first = entries[0]
  const standard = (entry: typeof first) => effectiveMinutesPerDay(
    rulesByProject.get(entry.projectId) ?? defaultRule(entry.projectId),
    monthsByKey.get(entry.projectId + '|' + entry.month), entry.month,
  )
  let minutes = 0
  let other: Map<string, {minutes: number; standard: number}> | undefined
  for (const entry of entries) {
    if (entry.projectId === first.projectId && entry.month === first.month) {
      minutes += entry.minutes
      continue
    }
    other ??= new Map()
    const key = entry.projectId + '|' + entry.month
    const group = other.get(key)
    if (group) group.minutes += entry.minutes
    else other.set(key, {minutes: entry.minutes, standard: standard(entry)})
  }
  let days = minutes / standard(first)
  if (other) for (const group of other.values()) days += group.minutes / group.standard
  return round2(days)
}

export function deviationFor(cumulativeMinutes: number, estimateMinutes: number | null) {
  if (estimateMinutes === null) {
    return { status: 'unestimated' as const, diffMinutes: null, diffHours: null, pct: null }
  }
  const diffMinutes = cumulativeMinutes - estimateMinutes
  const diffHours = minutesToHours(diffMinutes)
  if (estimateMinutes === 0) {
    return { status: 'zero_estimate' as const, diffMinutes, diffHours, pct: null }
  }
  const pct = Math.round((diffMinutes * 1000) / estimateMinutes) / 10
  return { status: 'estimated' as const, diffMinutes, diffHours, pct }
}
