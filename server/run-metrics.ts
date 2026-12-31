import type {ProjectData} from './core.ts'

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON * Math.max(1,Math.abs(n))) * 100) / 100
}

// A provider may report fractions of a cent. Add the decimals it actually
// supplied, including scientific notation, and convert once at the boundary.
// Only callers that have checked the units may combine these readings.
export function sumReported(values:readonly number[]):number {
  let units=0n,scale=0
  for(const value of values){
    if(!Number.isFinite(value))throw new Error('费用实报值无效')
    const [coefficient,power='0']=String(value).split('e')
    const [integer,fraction='']=coefficient.split('.')
    const places=fraction.length-Number(power)
    if(places>scale){
      units*=10n**BigInt(places-scale)
      scale=places
    }
    units+=BigInt(integer+fraction)*10n**BigInt(scale-places)
  }
  return Number(String(units)+'e-'+scale)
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
      if (month && !localDate.startsWith(month)) continue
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
        durationMinutes = round2((endMs - startMs) / 60000)
        interval = [startMs, endMs]
      }
      const endLocalDate = isoToLocalDate(endIso, tz)
      const crossMonth = Boolean(localDate && endLocalDate && endLocalDate.slice(0, 7) !== localDate.slice(0, 7))

      // A metered job may stop after a partial progress reading. WH and the
      // workflow report count only its confirmed settlement, including zero.
      const cost = (!run.metered||run.settledAt) && typeof run.cost === 'number' && Number.isFinite(run.cost) ? run.cost : null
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
  let wallMs = 0,executionMs = 0
  let curStart = -1
  let curEnd = -1
  for (const [s, e] of intervals) {
    executionMs += e - s
    if (curStart < 0) { curStart = s; curEnd = e }
    else if (s <= curEnd) { curEnd = Math.max(curEnd, e) }
    else { wallMs += curEnd - curStart; curStart = s; curEnd = e }
  }
  if (curStart >= 0) wallMs += curEnd - curStart

  const rows: AgentRunRow[] = deduped.map(({ _interval: _, ...rest }) => rest)

  const costByUnit = new Map<string, number[]>()
  let missingCostRuns = 0
  let unknownDurationRuns = 0
  for (const r of rows) {
    if (r.durationMinutes === null) unknownDurationRuns++
    if (r.cost === null || !r.costUnit) {
      missingCostRuns++
    } else {
      const bucket = costByUnit.get(r.costUnit) ?? []
      bucket.push(r.cost)
      costByUnit.set(r.costUnit, bucket)
    }
  }

  return {
    rows,
    totalRuns: rows.length,
    totalExecMinutes:round2(executionMs / 60000),
    wallMinutes:round2(wallMs / 60000),
    unknownDurationRuns,
    missingCostRuns,
    costByUnit: [...costByUnit].map(([unit,values])=>({unit,total:sumReported(values),
      runs:values.length,zeroRuns:values.filter(n=>n===0).length})),
  }
}

export function medianNumber(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : round2((sorted[mid - 1] + sorted[mid]) / 2)
}

