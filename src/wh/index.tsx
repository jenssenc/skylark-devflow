import { useDevflow, usePageState } from '../client'
import { useWork } from '../work/context'
import '../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时.css'
import { currentMonthStr, monthLabel, nextMonths, shiftDate } from './api'
import { WhWeek } from './Week'
import { WhEntry, WhDraft } from './Entry'
import { WhReports, type WhReportFilters } from './Reports'
import { WhDetail, WhEstimate } from './DetailEstimate'
import { WhExport, WhSettings } from './ExportSettings'

export const WH_PAGES = new Set([
  'wh-week',
  'wh-entry',
  'wh-draft',
  'wh-people',
  'wh-calendar',
  'wh-requests',
  'wh-detail',
  'wh-versions',
  'wh-analysis',
  'wh-estimate',
  'wh-export',
  'wh-settings',
])

export const WH_TITLES: Record<string, string> = {
  'wh-week': '我的工时',
  'wh-entry': '登记工时',
  'wh-draft': '核对工作记录',
  'wh-people': '工时统计',
  'wh-calendar': '工时日历',
  'wh-requests': '需求投入',
  'wh-detail': '需求投入明细',
  'wh-versions': '项目与版本投入',
  'wh-analysis': '投入分析',
  'wh-estimate': '历史估时参考',
  'wh-export': '导出 Excel',
  'wh-settings': '工时规则与月度封存',
}

export default function WorkHours({ page }: { page: string }) {
  const { id, project, navigate, origin, back } = useDevflow()
  const { go } = useWork()

  const [weekParam, setWeekParam] = usePageState<string | undefined>('wh.week', undefined)
  const selectedWeek = weekParam ?? (/^\d{4}-\d{2}-\d{2}$/.test(id) ? id : '')
  const target = /^([a-f0-9-]{36}):(.*)$/i.exec(id)
  const detailProjectId = target?.[1] || project?.id
  const reqId = target?.[2] ?? id
  const [filters, setFilterState] = usePageState<WhReportFilters>('wh.filters', () => ({
    month: currentMonthStr(),
    projectId: project?.id || 'all',
    version: page === 'wh-versions' ? id : '',
    personId: '',
    direction: '',
    workKind: '',
  }))

  const setFilters = (patch: Partial<WhReportFilters>) =>
    setFilterState(cur => ({ ...cur, ...patch }))

  const resetFilters = () =>
    setFilters({
      version: '',
      personId: '',
      direction: '',
      workKind: '',
    })

  const goWh = (next: string, arg?: string, targetProjectId?: string) => {
    if (origin && next === origin.page && !targetProjectId) {
      if (next === 'wh-week' && arg) origin.values.set('wh.week', arg)
      if ((!arg || next === 'wh-week') && back()) return
    }
    if (next === 'mine') {
      go('mine')
      return
    }
    if (next === 'wh-week' && arg && /^\d{4}-\d{2}-\d{2}$/.test(arg)) {
      setWeekParam(arg)
      navigate('wh-week')
      return
    }
    if (next === 'wh-detail' || next === 'wh-estimate') {
      const source = targetProjectId || (!arg && filters.projectId !== 'all' ? filters.projectId : project?.id)
      if (source && source !== project?.id) return navigate(next, source + ':' + (arg ?? ''))
    }
    navigate(next, arg)
  }

  switch (page) {
    case 'wh-week':
      return (
        <WhWeek
          key={selectedWeek}
          weekStartParam={selectedWeek || undefined}
          onSetWeek={w => setWeekParam(w)}
          onGoWh={goWh}
          onBackMine={() => { if (!back()) go('mine', undefined, true) }}
        />
      )
    case 'wh-entry': {
      const month = /^month:([1-9][0-9]{3}-(?:0[1-9]|1[0-2]))$/.exec(id)?.[1]
      const week = /^week:([1-9][0-9]{3}-[0-9]{2}-[0-9]{2}):(.*)$/.exec(id)
      const day = /^day:([1-9][0-9]{3}-[0-9]{2}-[0-9]{2})$/.exec(id)?.[1]
      const initialDate = day && shiftDate(day, 0) === day ? day : undefined
      const start = week?.[1]
      const period = month
        ? { start: month + '-01', end: shiftDate(nextMonths(month, 1)[0] + '-01', -1), label: monthLabel(month) }
        : start && shiftDate(start, 0) === start
          ? { start, end: shiftDate(start, 6), label: start + ' 至 ' + shiftDate(start, 6) }
          : undefined
      const preset = period || initialDate ? week?.[2] : id
      return <WhEntry key={id} preset={preset || undefined} initialDate={initialDate} period={period} onGoWh={goWh} />
    }
    case 'wh-draft':
      return <WhDraft onGoWh={goWh} />
    case 'wh-people':
    case 'wh-calendar':
    case 'wh-requests':
    case 'wh-versions':
    case 'wh-analysis':
      return (
        <WhReports
          page={page}
          filters={filters}
          setFilters={setFilters}
          resetFilters={resetFilters}
          onGoWh={goWh}
        />
      )
    case 'wh-detail':
      return (
        <WhDetail
          key={id}
          reqId={reqId}
          detailProjectId={detailProjectId}
          filters={filters}
          resetFilters={resetFilters}
          onGoWh={goWh}
          onOpenRequirement={reqId => go('detail', reqId)}
        />
      )
    case 'wh-estimate':
      return (
        <WhEstimate
          key={id}
          targetReqParam={reqId || undefined}
          detailProjectId={detailProjectId}
          filters={filters}
          onGoWh={goWh}
        />
      )
    case 'wh-export':
      return <WhExport returnPage={id || 'wh-people'} filters={filters} onGoWh={goWh} />
    case 'wh-settings':
      return <WhSettings filters={filters} setFilters={setFilters} onGoWh={goWh} />
    default:
      return null
  }
}
