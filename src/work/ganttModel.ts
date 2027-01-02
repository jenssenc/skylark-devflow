import type {Entity, Requirement} from './model.ts'
import {testDay} from './testDate.ts'

const dayMs = 86400000
const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const slashDateOnly = /^(\d{4})\/(\d{2})\/(\d{2})$/
const weekdays = '日一二三四五六'
const doneStages = new Set(['待测试', '已验收', '已上线'])

export type GanttTone = 'plan' | 'done' | 'late' | 'after' | 'none'

export type GanttEntry = {
  req: Requirement
  start: string
  target: string
  actual: string
  end: string
  release: string
  tone: GanttTone
  risk: boolean
  late: number
  after: boolean
  tag: string
  active: boolean
}

// Convert ISO timestamps to UTC+8 natural days; keep date-only strings untouched.
export function ganttDayKey(value?: string): string {
  if (!value) return ''
  const trimmed = value.trim()
  if (dateOnly.test(trimmed)) return trimmed
  const slash = slashDateOnly.exec(trimmed)
  if (slash) return `${slash[1]}-${slash[2]}-${slash[3]}`
  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? testDay(ms) : ''
}

export function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(day) + delta * dayMs).toISOString().slice(0, 10)
}

export function diffDays(later: string, earlier: string): number {
  return Math.round((Date.parse(later) - Date.parse(earlier)) / dayMs)
}

export function shortDay(day: string): string {
  return day.slice(5).replace('-', '/')
}

export function isWeekend(day: string): boolean {
  const weekday = new Date(day).getUTCDay()
  return weekday === 0 || weekday === 6
}

export function weekdayName(day: string): string {
  return weekdays[new Date(day).getUTCDay()]
}

export function ganttFacts(req: Requirement, today: string, versions: Entity[]): GanttEntry {
  // Never fabricate claimedAt from version start, work hours, or edit timestamps.
  const start = ganttDayKey(req.claimedAt)
  const target = ganttDayKey(req.expectedTestDate)
  const actual = ganttDayKey(req.testSubmittedAt)
  const active = !doneStages.has(req.stage) && !actual
  const end = actual || (active ? target : '')
  const version = versions.find(item => item.name === req.version)
  const release = ganttDayKey(version?.date)
  const late = active && target && target < today ? diffDays(today, target) : 0
  const after = Boolean(active && target && release && target > release)
  const tone: GanttTone = actual ? 'done' : late ? 'late' : after ? 'after' : end ? 'plan' : 'none'
  const risk = Boolean(late || after)
  const note = [late ? `逾期 ${late} 天` : '', after ? '晚于发版' : ''].filter(Boolean).join(' · ')
  const tag = actual ? '已提测' : !active ? '未记录实际提测' : !end ? '提测日待定' : note || (target === today ? '今天提测' : req.stage)
  return { req, start, target, actual, end, release, tone, risk, late, after, tag, active }
}

export function sortGanttEntries(entries: GanttEntry[]): GanttEntry[] {
  const priority = (entry: GanttEntry) => (!entry.end ? 2 : entry.actual ? 1 : 0)
  return [...entries].sort(
    (left, right) =>
      priority(left) - priority(right) ||
      left.end.localeCompare(right.end) ||
      left.req.id.localeCompare(right.req.id),
  )
}

export function autoGanttWeek(version: Entity | undefined, allVersions: boolean, today: string): number {
  if (allVersions || !version?.date) return 0
  const anchor = ganttDayKey(version.date)
  if (!anchor) return 0
  if (['已上线', '复盘'].includes(version.state) || diffDays(anchor, today) < -7) {
    return Math.round(diffDays(anchor, today) / 7)
  }
  return 0
}

export function locateWeekForDate(day: string, today: string, cols: 7 | 14): number {
  return Math.floor((diffDays(day, today) + (cols === 7 ? 3 : 7)) / 7)
}

export function ganttWindow(today: string, week: number, cols: 7 | 14) {
  const small = cols === 7
  const first = shiftDay(today, week * 7 - (small ? 3 : 7))
  const last = shiftDay(first, cols - 1)
  const days = Array.from({ length: cols }, (_, index) => shiftDay(first, index))
  const sameMonth = first.slice(0, 7) === last.slice(0, 7)
  const year = first.slice(0, 4)
  const monthLabel =
    (small && year === today.slice(0, 4) ? '' : `${year}年`) +
    `${Number(first.slice(5, 7))}月${Number(first.slice(-2))}日 – ` +
    (year !== last.slice(0, 4) ? `${last.slice(0, 4)}年` : '') +
    (sameMonth ? '' : `${Number(last.slice(5, 7))}月`) +
    `${Number(last.slice(-2))}日`
  return { first, last, days, monthLabel }
}
