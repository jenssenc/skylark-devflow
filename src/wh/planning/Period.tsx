import type { CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, CircleCheck } from 'lucide-react'
import { Checkbox, SearchField, Segmented, Select } from '../../ui'
import { Btn, Link, options } from '../../work/controls'
import { kinds, scopeNames, type PlanKind, type PlanData, type PlanQuery, type PlanReport, type PlanScope } from '../plan'

export const clearFilters = { query: '', kind: '', personId: '' } as const
export type PlanView = { query: PlanQuery; detailed: boolean; filters: boolean }
export type Period = Pick<PlanQuery, 'year' | 'month' | 'scope'>
export const monthKey = ({ year, month }: Pick<Period, 'year' | 'month'>) => year + '-' + String(month).padStart(2, '0')

export function PeriodPicker({ period, change, single }: {
  period: Period; change: (patch: Partial<Period>) => void; single?: boolean
}) {
  const { year, month, scope } = period
  const monthly = scope === '按月'
  const years = [...new Set([year - 1, year, year + 1, 2026, 2027])].filter(y => y >= 2000 && y <= 2099).sort((a, b) => a - b)
  function move(delta: number) {
    if (!monthly) return change({ year: year + delta })
    const date = new Date(Date.UTC(year, month - 1 + delta, 1))
    change({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 })
  }
  return <div className="wpPeriod row wrap">
    {!single && <Segmented className="segments" label="报表周期" options={options([...scopeNames])} value={scope}
      onValueChange={value => change({ scope: value as PlanScope })} />}
    <div className="wpDates row">
      <Btn icon={ChevronLeft} variant="ghost" className="iconbtn" aria-label={monthly ? '上个月' : '上一年'}
        disabled={year === 2000 && (!monthly || month === 1)} onClick={() => move(-1)} />
      <div className="pick compact" style={{ width: 106 }}>
        <Select label="年份" options={years.map(y => ({ value: String(y), label: y + ' 年' }))}
          value={String(year)} onValueChange={v => change({ year: Number(v) })} />
      </div>
      {monthly && <div className="pick compact" style={{ width: 84 }}>
        <Select label="月份" options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: i + 1 + ' 月' }))}
          value={String(month)} onValueChange={v => change({ month: Number(v) })} />
      </div>}
      <Btn icon={ChevronRight} variant="ghost" className="iconbtn" aria-label={monthly ? '下个月' : '下一年'}
        disabled={year === 2099 && (!monthly || month === 12)} onClick={() => move(1)} />
    </div>
  </div>
}

export function Goals({ report, settings }: { report: PlanReport; settings?: () => void }) {
  const { summary, sum, goal, missing } = report
  const annual = summary.length > 1
  const target = (annual ? '合计目标 ' : '目标 ') + goal + ' 人天'
  return <div className="wpGoals row wrap" data-goal="">
    <span>{annual ? '已排合计' : '本月已排'} <b>{sum}</b> 人天</span>
    {settings ? <button type="button" className="wpGoalLink" title="调整每月工时目标" onClick={settings}>{target}</button>
      : <span className="wpGoalLink">{target}</span>}
    <span className={missing ? 'orange' : 'wpDone'}>{missing ? annual
      ? summary.filter(m => m.missing).length + ' 个月未达标' : '还差 ' + missing + ' 人天'
      : <><CircleCheck size={15} aria-hidden /> {annual ? '每月均达标' : '已达标'}</>}</span>
  </div>
}

export function Months({ report, change }: { report: PlanReport; change: (period: Partial<Period>) => void }) {
  return <div className="wpMonths" style={{ '--wp-months': report.summary.length } as CSSProperties}>
    {report.summary.map(({ period, amount, goal, missing }) => {
      const month = Number(period.slice(-2))
      return <button type="button" key={period} aria-label={'查看 ' + month + ' 月排期'} title={'目标 ' + goal + ' 人天'}
        onClick={() => change({ scope: '按月', month })}>
        <small>{month} 月</small><b>{amount} <small>人天</small></b>
        <span className="wpBar" aria-hidden="true"><i style={{ width: Math.min(100, 100 * amount / goal) + '%' }} /></span>
        <small className={missing ? 'orange' : ''}>{missing ? '差 ' + missing + ' 人天' : '达标'}</small>
      </button>
    })}
  </div>
}

export function memberOptions(data: PlanData) {
  return data.members.map(person => ({ value: person.id, label: person.name }))
}
export function filtersLabel(query: PlanQuery, data: PlanData) {
  const owner = data.members.find(m => m.id === query.personId)?.name ?? data.rows.find(r => r.personId === query.personId)?.person
  return [query.query.trim(), query.kind, query.personId ? owner || '原负责人' : ''].filter(Boolean).join(' · ')
}
export function Filters({ view, change, data, results }: {
  view: PlanView; change: (patch: Partial<PlanView>) => void; data: PlanData; results: PlanReport
}) {
  const { query, filters, detailed } = view
  const filter = (patch: Partial<PlanQuery>) => change({ query: { ...query, ...patch } })
  const people = new Map(data.rows.map(row => [row.personId, row.person]))
  for (const member of data.members) people.set(member.id, member.name)
  return <>
    {filters && <div className="toolbar wpFilters">
      <div className="search compact"><SearchField label="搜索排期" aria-keyshortcuts="/" placeholder="事项或需求编号"
        value={query.query} maxLength={96} onValueChange={query => filter({ query })} /></div>
      <div className="pick compact" style={{ width: 116 }}>
        <Select label="事项类型筛选" options={[{ value: '*', label: '全部类型' }, ...options([...kinds])]}
          value={query.kind || '*'} onValueChange={v => filter({ kind: v === '*' ? '' : v as PlanKind })} />
      </div>
      <div className="pick compact" style={{ width: 127 }}>
        <Select label="负责人筛选" options={[{ value: '*', label: '全部负责人' }, ...Array.from(people, ([value, label]) => ({ value, label }))]}
          value={query.personId || '*'} onValueChange={v => filter({ personId: v === '*' ? '' : v })} />
      </div>
      <span className="grow" />
      <Checkbox label="显示岗位工时" checked={detailed} onCheckedChange={v => change({ detailed: v === true })} />
    </div>}
    {results.scoped && <div className="wpTally row wrap">{filtersLabel(query, data)}　{results.rows.length} 项 · {results.sum} 人天
      <Link onClick={() => filter(clearFilters)}>清除筛选</Link></div>}
  </>
}
