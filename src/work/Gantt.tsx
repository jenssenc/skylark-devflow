import {useEffect, useMemo, useState, type CSSProperties, type ReactNode} from 'react'
import {CalendarClock, ChevronLeft, ChevronRight, CircleCheck, Flag, Inbox, TriangleAlert, Zap} from 'lucide-react'
import '@design-gantt.css'
import {Btn, Count, Empty, Link, Toggle, Tool, Who} from './controls'
import type {Entity, Requirement} from './model'
import {
  autoGanttWeek,
  diffDays,
  ganttDayKey,
  ganttFacts,
  ganttWindow,
  isWeekend,
  locateWeekForDate,
  shortDay,
  sortGanttEntries,
  weekdayName,
  type GanttEntry,
} from './ganttModel'

type GanttProps = {
  filters: string
  total: number
  onClearFilters: () => void
  rows: Requirement[]
  filtered: Requirement[]
  versions: Entity[]
  version?: Entity
  today: string
  allVersions: boolean
  risks: boolean
  expanded: boolean
  week?: number
  onWeek: (week: number) => void
  onRisks: (risks: boolean) => void
  expandButton: ReactNode
  onOpen: (req: Requirement) => void
  onPool: () => void
}

function GanttRow({
  entry,
  first,
  last,
  cols,
  today,
  allVersions,
  onOpen,
  onLocate,
}: {
  entry: GanttEntry
  first: string
  last: string
  cols: 7 | 14
  today: string
  allVersions: boolean
  onOpen: (req: Requirement) => void
  onLocate: (day: string) => void
}) {
  const {req, start, target, actual, end, release, tone, tag, active} = entry
  const span = Boolean(end && start && start <= end)
  const from = span ? start : end
  const col = (day: string) => diffDays(day, first)
  const pct = (index: number) => `${(100 * index) / cols}%`
  const left = from ? Math.max(0, col(from)) : 0
  const right = end ? Math.min(cols - 1, col(end)) : 0
  const outside = Boolean(end && (end < first || from > last))
  const describe = [
    req.id,
    req.title,
    req.owner || '未指派',
    start ? `领取 ${start}` : '无领取记录',
    target ? `预计提测 ${target}` : '预计提测待确定',
    actual ? `实际提测 ${actual}` : '',
    tag,
    release ? `版本发布 ${release}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const point = (day: string): CSSProperties => ({left: pct(col(day) + 0.5)})
  const expected = target ? shortDay(target) : active ? '待确定' : '—'
  const jump = () => onOpen(req)

  return (
    <div className={`gx-row gx-${tone}`} role="row" data-req={req.id}>
      <div className="gx-info" role="rowheader">
        <button
          className="gx-name"
          type="button"
          data-work-id={req.id}
          title={describe}
          onClick={jump}
          aria-label={describe}
        >
          <b>{req.title}</b>
          <span>
            <span>{req.id}</span>
            {allVersions && <span>{req.version}</span>}
            {req.urgent && <Zap size={12} className="orange" aria-hidden />}
            <span className="gx-tag">{tag}</span>
            <span className="gx-mini">
              {req.owner || '未指派'}
              <span> · {expected}</span>
            </span>
          </span>
        </button>
        <div className="gx-who">
          <Who name={req.owner} />
        </div>
        <span className={'gx-target' + (active && target === today ? ' gx-current' : '')}>
          {active && target === today ? '今天' : expected}
        </span>
      </div>
      <div role="cell" className="gx-track">
        {allVersions && release && release >= first && release <= last && (
          <span style={point(release)} className="gx-flag" title={`${req.version} · ${release}`}>
            <Flag size={12} aria-hidden />
          </span>
        )}
        {!end ? <span className="gx-unknown">{tag}</span> : outside ? (
          <button
            type="button"
            className={'gx-jump' + (from > last ? ' gx-next' : '')}
            onClick={() => onLocate(end)}
            aria-label={`定位 ${req.id} 至 ${end}`}
          >
            {end < first && <ChevronLeft size={13} aria-hidden />}
            <span className="gx-outside">窗口外 · </span>{shortDay(end)}
            {from > last && <ChevronRight size={13} aria-hidden />}
          </button>
        ) : (
          <button
            type="button"
            className={
              'gx-bar' +
              (!span ? ' gx-point' : '') +
              (from < first ? ' gx-cut-start' : '') +
              (end > last ? ' gx-cut-end' : '')
            }
            style={{left: pct(left), width: pct(right - left + 1)}}
            title={describe}
            aria-label={`查看 ${req.id} · ${span ? `${start} 至 ` : ''}${end}`}
            onClick={jump}
          >
            {span && (
              <span className="gx-range">
                {cols === 14 && right - left >= 3
                  ? `${from < first ? '‹ ' : ''}${shortDay(from)} – ${shortDay(end)}${end > last ? ' ›' : ''}`
                  : ''}
              </span>
            )}
            {end <= last && (
              <span className="gx-mark" style={{width: `${100 / (right - left + 1)}%`}}>
                {actual ? <CircleCheck size={15} aria-hidden /> : <i />}
              </span>
            )}
          </button>
        )}
        {actual && target && target !== actual && target >= first && target <= last && (
          <span className="gx-baseline" style={point(target)} title={`原预计 ${target}`} />
        )}
      </div>
    </div>
  )
}

export function Gantt({
  filters, total, onClearFilters,
  rows,
  filtered,
  versions,
  version,
  today,
  allVersions,
  risks,
  expanded,
  week,
  onWeek,
  onRisks,
  expandButton,
  onOpen,
  onPool,
}: GanttProps) {
  const [small, setSmall] = useState(() => (typeof window !== 'undefined' ? window.innerWidth <= 940 : false))
  useEffect(() => {
    const media = window.matchMedia('(max-width:940px)')
    const update = () => setSmall(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const cols: 7 | 14 = small ? 7 : 14
  const effectiveWeek = week ?? autoGanttWeek(version, allVersions, today)
  const {first, last, days, monthLabel} = useMemo(
    () => ganttWindow(today, effectiveWeek, cols),
    [today, effectiveWeek, cols],
  )
  const scope = useMemo(() => filtered.map(req => ganttFacts(req, today, versions)), [filtered, today, versions])
  const riskCount = scope.filter(item => item.risk).length
  const unknown = scope.filter(item => !item.end).length
  const entries = useMemo(
    () => sortGanttEntries(rows.map(req => ganttFacts(req, today, versions))),
    [rows, today, versions],
  )
  const release = allVersions ? '' : ganttDayKey(version?.date)
  const releaseClosed = Boolean(version && ['已上线', '复盘'].includes(version.state))
  const pendingCount = useMemo(() => entries.filter(item => !item.end && item.active).length, [entries])

  const band = (day: string) =>
    day === today ? 'gx-today' : day === release ? 'gx-release' : isWeekend(day) ? 'gx-weekend' : ''

  return (
    <section
      className={'panel gx' + (expanded ? ' gx-expanded' : '')}
      aria-label="需求甘特表"
      data-expanded={expanded ? 'true' : undefined}
      style={{'--gx-cols': cols} as CSSProperties}
    >
        <div className="gx-tools row wrap">
          <div className="row gx-move">
            {expanded && (
              <span className="pill gray gx-exp-ver">{allVersions ? '全部版本' : version?.name || '需求甘特表'}</span>
            )}
            <Tool label="上一周" icon={ChevronLeft} onClick={() => onWeek(effectiveWeek - 1)} />
            <b aria-live="polite">{monthLabel}</b>
            <Tool label="下一周" icon={ChevronRight} onClick={() => onWeek(effectiveWeek + 1)} />
            <Btn size="sm" onClick={() => onWeek(0)}>
              今天
            </Btn>
          </div>
          {expanded && filters && <div className="gx-filter-summary row">
            <span title={filters}>匹配 {rows.length} / {total} · {filters}</span>
            <Link onClick={onClearFilters}>清除筛选</Link>
          </div>}
          <div className="gx-key row">
            <span>
              <i />
              开发中
            </span>
            <span>
              <i />
              已提测
            </span>
            <span>
              <i />
              逾期
            </span>
            <span>
              <i />
              晚于发版
            </span>
          </div>
          <span className="grow" />
          <div className="row gx-actions">
            <Toggle label={`只看风险 ${riskCount}`} icon={TriangleAlert} checked={risks} onClick={() => onRisks(!risks)} />
            {expandButton}
          </div>
        </div>
      {!rows.length ? (
        <Empty
          title="没有符合条件的风险需求"
          detail={'已识别风险 0 条。'+(unknown ? '另有 '+unknown+' 条缺少日期，无法判断。' : '')+'关闭风险筛选后可查看其他需求。'}
          action="显示全部需求"
          onClick={() => onRisks(false)}
        />
      ) : (
        <div className="gx-scroll" role="table" aria-label="按需求查看提测日期">
          <div className="gx-row gx-head" role="row">
            <div className="gx-info" role="columnheader">
              <span>
                需求 <Count n={rows.length} />
              </span>
              <span className="gx-who">负责人</span>
              <span className="gx-target">预计提测</span>
            </div>
            <div className="gx-days">
              {days.map(day => (
                <div role="columnheader" className={band(day)} key={day} title={`${day} 周${weekdayName(day)}`}>
                  <span>{day === today ? '今天' : day === release ? (releaseClosed ? '已发' : '发版') : weekdayName(day)}</span>
                  <b>{day.slice(8) === '01' ? `${Number(day.slice(5, 7))}/1` : Number(day.slice(8))}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="gx-body" role="rowgroup">
            <div className="gx-grid" aria-hidden="true">
              {days.map(day => (
                <div key={day} className={band(day)} />
              ))}
            </div>
            {entries.map(entry => (
              <GanttRow
                key={entry.req.id}
                entry={entry}
                first={first}
                last={last}
                cols={cols}
                today={today}
                allVersions={allVersions}
                onOpen={onOpen}
                onLocate={day => onWeek(locateWeekForDate(day, today, cols))}
              />
            ))}
          </div>
        </div>
      )}
      <div className="gx-bottom row wrap">
        <span>
          <CalendarClock size={14} aria-hidden /> 领取至提测
        </span>
        <span>
          <i /> 预计
        </span>
        <span>
          <CircleCheck size={14} className="jade" aria-hidden /> 实际
        </span>
        {allVersions && (
          <span>
            <Flag size={13} className="violet" aria-hidden /> 发版
          </span>
        )}
        <span className="grow" />
        <span>{pendingCount} 条待确定</span>
        {risks&&unknown>0?<span>{unknown} 条缺日期未计风险</span>:unknown>pendingCount&&<span>{unknown-pendingCount} 条未记录实际提测</span>}
        <Link icon={Inbox} onClick={onPool}>
          需求池
        </Link>
      </div>
    </section>
  )
}
