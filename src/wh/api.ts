import { allowsHours as canWh } from '../roles.ts'
import { appUrl } from '../basePath'
import { rememberReceipt } from '../pendingReceipts'
import { withResultSound } from '../work/appearance/soundService'

export const WH_CORE_KINDS = ['需求开发', '需求分析', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '其他'] as const
export const WH_ALL_KINDS = ['需求开发', '需求分析', '联调测试', '需求变更', '缺陷修复', '验收返工', '技术维护', '人工复核', '其他'] as const
export type WorkKind = (typeof WH_ALL_KINDS)[number]
export type TargetKind = 'requirement' | 'task' | 'bug' | 'maintenance' | 'other'
export const WH_SHEETS = ['月度汇总', '每日工时', '需求投入', '工时明细', 'Bug 与返工', '项目与版本'] as const
export type SheetName = (typeof WH_SHEETS)[number]
export const DETAIL_SHEETS = new Set<SheetName>(['工时明细', 'Bug 与返工'])
export const WH_DAYS = ['一', '二', '三', '四', '五', '六', '日'] as const

export class WhError extends Error {
  status: number
  code: string
  operationId?: string
  constructor(status: number, code: string, message: string, operationId?: string) {
    super(message)
    this.status = status
    this.code = code
    this.operationId = operationId
  }
}

export interface WhRule {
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

export interface WhMonthStatus {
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

export interface WhCatalogItem {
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

export interface WhEntry {
  id: string
  projectId: string
  projectName: string
  principalId: string
  personName: string
  workDate: string
  month: string
  targetKind: TargetKind
  targetId: string
  targetTitle: string
  reqId: string
  versionName: string
  direction: string
  workKind: WorkKind
  minutes: number
  centidays: number | null
  hours: number
  personDays: number
  rawPersonDays: number
  note: string
  sourceRef: string
  runId: string
  revision: number
  voidedAt: string | null
  createdAt: string
  updatedAt: string
}

export type WhEntryHistory = Record<string, Array<{
  revision: number
  action: 'create' | 'update' | 'void'
  by: string
  reason: string
  before: Pick<WhEntry, 'workDate' | 'minutes' | 'personDays'> | null
  after: Pick<WhEntry, 'workDate' | 'minutes' | 'personDays'> | null
  time: string
}>>

export interface WhSuggestion {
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
  loggedDays: number
  sourceRef: string
}

export interface WhWeekResponse {
  project: { id: string; name: string; prefix: string; role: string }
  actor: { id: string; name: string; role: string }
  permissions: { log: boolean; summary: boolean; detail: boolean; export: boolean; admin: boolean; summaryAny: boolean; adminAny: boolean }
  today: string
  anchorDate: string
  weekStart: string
  weekEnd: string
  days: Array<{ date: string; month: string; weekday: number; isToday: boolean; isFuture: boolean; isWeekend: boolean; locked: boolean }>
  rule: WhRule
  months: Record<string, WhMonthStatus>
  catalog: WhCatalogItem[]
  entries: WhEntry[]
  dayEntries: WhEntry[]
  suggestions: WhSuggestion[]
}

// 只认本人当天仍有效、且来自同一活动的补录。手填时长和后续新活动分别核对。
export function confirmedSuggestions(day: WhWeekResponse) {
  const identity = (item: WhEntry | WhSuggestion) => JSON.stringify([item.targetKind, item.targetId, item.sourceRef])
  const sources = new Set(day.dayEntries.filter(e => e.sourceRef && !e.voidedAt).map(identity))
  return new Set(day.suggestions.filter(s => sources.has(identity(s))).map(s => s.key))
}

export interface WhReportResponse {
  month: string
  today: string
  daysInMonth: number
  hasCalendar: boolean
  standardDailyMinutes: number
  standardDailyHours: number
  timezone: string
  lockedAll: boolean
  lockedSome: boolean
  reportVersions: Record<string, { locked: boolean; reportVersion: number; minutesPerDay: number }>
  permissions: { log: boolean; summary: boolean; detail: boolean; export: boolean; admin: boolean }
  filterOptions: {
    months: string[]
    projects: Array<{ id: string; name: string; canDetail: boolean; canExport: boolean; canAdmin: boolean; planning: boolean }>
    versions: string[]
    people: Array<{ id: string; name: string; direction: string }>
    directions: string[]
    kinds: WorkKind[]
  }
  activeKinds: WorkKind[]
  kpis: {
    totalMinutes: number
    totalHours: number
    totalDays: number
    memberCount: number
    reqCount: number
    reworkMinutes: number
    reworkHours: number
    reworkDays: number
    reworkPct: number
    entryCount: number
  }
  peopleRows: Array<{
    principalId: string
    personName: string
    direction: string
    byKindMinutes: Record<string, number>
    byKindDays: Record<string, number>
    totalMinutes: number
    totalHours: number
    personDays: number
    entryCount: number
  }>
  peopleTotalsByKind: Record<string, number>
  peopleTotalsByKindDays: Record<string, number>
  calendarDates: Array<{ day: number; date: string; weekday: number; isWeekend: boolean; isToday: boolean; isFuture: boolean }>
  calendarRows: Array<{
    principalId: string
    personName: string
    totalMinutes: number
    totalHours: number
    personDays: number
    cells: Array<{
      day: number
      date: string
      minutes: number
      hours: number
      personDays: number
      entryCount: number
      status: 'filled' | 'zero' | 'weekend' | 'missing' | 'future' | 'filtered_empty' | 'no_calendar'
      overStandard: boolean
    }>
  }>
  requestRows: Array<{
    projectId: string
    projectName: string
    workStart: string
    workEnd: string
    reqId: string
    title: string
    versionName: string
    memberCount: number
    monthMinutes: number
    monthHours: number
    monthDays: number
    cumulativeMinutes: number | null
    cumulativeHours: number | null
    cumulativeDays: number | null
    estimateMinutes: number | null
    estimateHours: number | null
    estimateDays: number | null
    estimateRevision: number
    estimateBasis: string
    deviation: { status: 'unestimated' | 'zero_estimate' | 'estimated'; diffMinutes: number | null; diffHours: number | null; diffDays: number | null; pct: number | null } | null
    filterNarrowed: boolean
    entryCount: number
  }>
  versionRows: Array<{
    projectId: string
    projectName: string
    versionName: string
    reqCount: number
    memberCount: number
    devMinutes: number
    testMinutes: number
    changeMinutes: number
    reworkMinutes: number
    otherMinutes: number
    devDays: number
    testDays: number
    changeDays: number
    reworkDays: number
    otherDays: number
    totalMinutes: number
    totalHours: number
    personDays: number
    entryCount: number
  }>
  versionTotal: {
    reqCount: number
    memberCount: number
    devMinutes: number
    testMinutes: number
    changeMinutes: number
    reworkMinutes: number
    otherMinutes: number
    devDays: number
    testDays: number
    changeDays: number
    reworkDays: number
    otherDays: number
    totalMinutes: number
    totalHours: number
    personDays: number
  }
  analysis: {
    kindBars: Array<{ kind: WorkKind; minutes: number; hours: number; personDays: number; pct: number; entryCount: number }>
    agentRuns: {
      rows: Array<{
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
        cost: number | null
        costUnit: string | null
        startedAt: string
        crossMonth?: boolean
      }>
      totalRuns: number
      totalExecMinutes: number
      wallMinutes: number
      unknownDurationRuns: number
      missingCostRuns: number
      costByUnit: Array<{ unit: string; total: number; runs: number; zeroRuns: number }>
    }
    humanReviewMinutes: number
    humanReviewHours: number
    humanReviewDays: number
    humanReviewWithRunCount: number
  }
  detail: {
    projectId: string
    projectName: string
    reqId: string
    title: string
    versionName: string
    stage: string
    estimateMinutes: number | null
    estimateHours: number | null
    estimateDays: number | null
    estimateRevision: number
    estimateBasis: string
    estimateHistory: Array<{ revision: number; minutes: number; personDays: number; basis: string; samples: string[]; by: string; time: string }>
    cumulativeMinutes: number
    cumulativeHours: number
    cumulativeDays: number
    deviation: { status: 'unreported' | 'unestimated' | 'zero_estimate' | 'estimated'; diffMinutes: number | null; diffHours: number | null; diffDays: number | null; pct: number | null }
    scopeMinutes: number
    scopeHours: number
    scopeDays: number
    directDays?: number
    subtaskDays?: number
    bugDays?: number
    scopeMemberCount: number
    workItems: Array<{
      targetId: string; targetKind: TargetKind; title: string; principalId: string; personName: string
      workStart: string; workEnd: string; estimateDays: number | null; actualDays: number | null
    }>
    allTime: boolean
    bars: Array<{ kind: WorkKind; minutes: number; hours: number; personDays: number; pct: number }>
    members: Array<{ principalId: string; personName: string; minutes: number; hours: number; personDays: number; entryCount: number }>
    entries: WhEntry[]
    historyByEntry?: WhEntryHistory
    canDetail: boolean
  } | null
  estimate: {
    targetProjectId: string
    targetProjectName: string
    targets: Array<{ id: string; title: string }>
    targetReqId: string
    targetReqTitle: string
    targetEnds: string[]
    currentEstimate: {
      minutes: number
      hours: number
      personDays: number
      basis: string
      samples: string[]
      revision: number
      updatedByName: string
      updatedAt: string
      history: Array<{ revision: number; minutes: number; personDays: number; basis: string; samples: string[]; by: string; time: string }>
    } | null
    samples: Array<{
      key: string
      projectId: string
      projectName: string
      reqId: string
      title: string
      versionName: string
      stage: string
      ends: string[]
      tag: string
      completedAt: string
      devMinutes: number
      devHours: number
      devDays: number
      reworkMinutes: number
      reworkHours: number
      reworkDays: number
      totalMinutes: number
      totalHours: number
      totalDays: number
      entryCount: number
      recommended: boolean
    }>
    excluded: Array<{ projectId: string; projectName: string; reqId: string; title: string; reason: string }>
  } | null
  detailEntries: WhEntry[]
  scopedProjects: Array<{ id: string; name: string }>
}

export interface WhSettingsResponse {
  project: { id: string; name: string; prefix: string }
  months: string[]
  adminProjects: Array<{ id: string; name: string }>
  canSummary: boolean
  canLog: boolean
  rule: WhRule
  monthStatus: WhMonthStatus
  monthSummary: { minutes: number; hours: number; personDays: number; entryCount: number; memberCount: number }
}

function ambiguous(err: unknown) {
  return err instanceof TypeError || (err instanceof WhError && (err.status >= 500 || err.status === 408 || err.code === 'SERVICE_ERROR'))
}

export async function rawJson<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(appUrl('/api' + path), {
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new WhError(res.status, data?.code ?? 'SERVICE_ERROR', data?.error ?? '服务暂时不可用，请重试')
  return data
}

export async function whMutate<T>(
  path: string,
  payload: Record<string, any> & { projectId: string; operationId: string },
  userId?: string,
): Promise<{ result: T; revision: number }> {
  const opId = payload.operationId
  const body = { ...payload, ...(userId ? { expectedActorId: userId } : {}) }
  const send = async () => {
    try {
      return await rawJson<{ result: T; revision: number }>(path, body)
    } catch (e) {
      if (!ambiguous(e)) throw e
      try {
        const recovered = await rawJson<{ result: T; revision: number }>(`/wh/operations/${encodeURIComponent(payload.projectId)}/${encodeURIComponent(opId)}`)
        rememberReceipt(userId, payload.projectId, opId, false)
        return recovered
      } catch (check) {
        if (check instanceof WhError && check.status === 404 && check.code === 'NOT_FOUND') {
          return await rawJson<{ result: T; revision: number }>(path, body)
        }
        throw check
      }
    }
  }
  try {
    const reply = await withResultSound(send, opId)
    rememberReceipt(userId, payload.projectId, opId, false)
    return reply
  } catch (e) {
    if (ambiguous(e)) {
      rememberReceipt(userId, payload.projectId, opId, true)
      throw new WhError(503, 'OUTCOME_UNKNOWN', '工时提交结果暂时未知，请先核对原操作回执，避免重复登记', opId)
    }
    throw e
  }
}

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? '?' + s : ''
}

export async function whGetWeek(params: { projectId: string; week?: string; date?: string }, signal?: AbortSignal) {
  const week = await rawJson<WhWeekResponse>('/wh/week' + qs(params), undefined, signal)
  // 周表可跨月。旧响应仅含分钟，各笔用原工作月的封存值或生效基准换算，保留未舍入的合计依据。
  const standard = (month: string) => effectiveMinutesPerDay(week.rule, week.months[month], month)
  for (const rows of [week.entries, week.dayEntries]) {
    for (const row of rows) {
      row.rawPersonDays ??= row.centidays != null ? row.centidays / 100 : row.minutes / standard(row.month)
      row.personDays ??= fmtNum(row.rawPersonDays)
    }
  }
  for (const suggestion of week.suggestions) {
    suggestion.loggedDays ??= fmtNum(suggestion.loggedMinutes / standard(week.anchorDate.slice(0, 7)))
  }
  return week
}

export interface WhItemSummary {
  team: boolean
  reqId: string
  myItemDays: number
  myItemCount: number
  directDays: number
  subtaskDays: number
  bugDays: number
  reqTotalDays: number
  myReqDays: number
  mySubtaskDays: number
  estimateDays: number | null
}

export const whGetEntries = (params: Record<string, string | undefined>, signal?: AbortSignal) =>
  rawJson<{ entries: WhEntry[]; historyByEntry: WhEntryHistory; totalMinutes: number; totalHours: number; totalDays: number }>(
    '/wh/entries' + qs(params),
    undefined,
    signal,
  )

export const whGetItemSummary = (params: { projectId: string; targetKind: TargetKind; targetId: string; reqId?: string }, signal?: AbortSignal) =>
  rawJson<WhItemSummary>('/wh/item-summary' + qs(params), undefined, signal)

export const whGetReport = (params: Record<string, string | undefined>, signal?: AbortSignal) =>
  rawJson<WhReportResponse>('/wh/report' + qs(params), undefined, signal)

export const whGetSettings = (params: { projectId: string; month: string }, signal?: AbortSignal) =>
  rawJson<WhSettingsResponse>('/wh/settings' + qs(params), undefined, signal)

export async function whDownloadExcel(body: Record<string, unknown>, path = '/wh/export', signal?: AbortSignal): Promise<string> {
  const res = await fetch(appUrl('/api' + path), {
    method: 'POST',
    signal,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new WhError(res.status, data?.code ?? 'EXPORT_FAILED', data?.error ?? '导出失败，请稍后重试')
  }
  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') || ''
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  const fallback = path === '/wh/export' ? `DevFlow-研发工时统计-${String(body.month || '')}.xlsx` : '云雀-工时排期.xlsx'
  const filename = match ? decodeURIComponent(match[1]) : fallback
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
  return filename
}

export function fmtNum(n: number): number {
  return Math.round((n + Number.EPSILON * Math.max(1, Math.abs(n))) * 100) / 100
}

// 旧记录保留原分钟的完整换算值，新增记录以提交的人天为准。先加总，再按两位小数展示。
export function sumPersonDays(entries: WhEntry[]): number {
  let centidays = 0
  let legacyDays = 0
  for (const entry of entries) {
    if (entry.centidays != null) centidays += entry.centidays
    else legacyDays += entry.rawPersonDays
  }
  return centidays / 100 + legacyDays
}

// 按百分之一分钟核对当日上限（仅兼容旧分钟口径）。新按事项人天登记放开单日上限，单笔上限 1250 人天。
export const DAILY_LIMIT = 1440 * 100
export const MAX_ENTRY_DAYS = 1250
export function minuteHundredths(entries: WhEntry[], minutesPerDay: number) {
  return entries.reduce((total, e) => total + (e.centidays == null ? e.minutes * 100 : e.centidays * minutesPerDay), 0)
}

export function maxDailyDays(minutesPerDay: number): number {
  return Math.floor(DAILY_LIMIT / minutesPerDay) / 100
}

export function personDayValue(raw: string): number | null {
  const text = raw.trim()
  const value = Number(text)
  return /^(?:\d+|\d*\.\d{1,2})$/.test(text) && Number.isFinite(value) ? value : null
}

export function parsePersonDays(raw: string, minutesPerDay: number) {
  if (!raw.trim()) return { valid: false, personDays: 0, hundredths: 0, error: '请输入人天数' }
  const personDays = personDayValue(raw)
  if (personDays === null) {
    return { valid: false, personDays: 0, hundredths: 0, error: '请输入非负人天数，最多保留两位小数' }
  }
  if (personDays > MAX_ENTRY_DAYS) {
    return { valid: false, personDays: 0, hundredths: 0, error: `单笔工时不能超过 ${MAX_ENTRY_DAYS} 人天` }
  }
  const hundredths = Math.round(personDays * 100) * minutesPerDay
  return { valid: true, personDays, hundredths, error: '' }
}

export function shiftDate(dateStr: string, offset: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + offset))
  return dt.toISOString().slice(0, 10)
}

export function validWorkDate(date: string): boolean {
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) && shiftDate(date, 0) === date
}

export function currentMonthStr(tz = 'Asia/Shanghai'): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).formatToParts(new Date())
  const y = parts.find(p => p.type === 'year')?.value ?? '2026'
  const m = parts.find(p => p.type === 'month')?.value ?? '12'
  return `${y}-${m}`
}

export function reportMonths(anchorMonth: string, selected: string, recorded: string[] = []) {
  return [...new Set([selected, ...recentMonths(anchorMonth), ...recorded])].sort().reverse()
}

export function recentMonths(anchorMonth: string, count = 12): string[] {
  const [y, m] = anchorMonth.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const dt = new Date(Date.UTC(y, m - 1 - i, 1))
    out.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

export function monthLabel(month: string): string {
  const [y, m] = month.split('-')
  return `${y} 年 ${Number(m)} 月`
}

export const whGetOperation = (projectId: string, operationId: string, signal?: AbortSignal) =>
  rawJson<{ result: any; revision: number }>(`/wh/operations/${encodeURIComponent(projectId)}/${encodeURIComponent(operationId)}`, undefined, signal)

export { canWh }

export function canOpenPlanning(user: Parameters<typeof canWh>[0]) {
  return user?.workHours?.planning !== false && (canWh(user, 'wh_log') || canWh(user, 'wh_summary'))
}

export function effectiveMinutesPerDay(rule: WhRule, monthRow?: WhMonthStatus | null, month?: string): number {
  if (monthRow?.locked && monthRow.frozenMinutesPerDay) return monthRow.frozenMinutesPerDay
  if (rule.effectiveMonth && month && month < rule.effectiveMonth) return 480
  return rule.minutesPerDay || 480
}

export function nextMonths(anchorMonth: string, count = 2): string[] {
  const [y, m] = anchorMonth.split('-').map(Number)
  const out: string[] = []
  for (let i = count; i >= 1; i--) {
    const dt = new Date(Date.UTC(y, m - 1 + i, 1))
    out.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

export function shortDate(dateStr: string): string {
  const [, m, d] = dateStr.split('-')
  return `${Number(m)}/${Number(d)}`
}
