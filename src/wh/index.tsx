import { useDevflow, usePageState } from '../client'
import { useWork } from '../work/context'
import '../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时.css'
import { currentMonthStr, monthLabel, nextMonths, shiftDate } from './api'
import WhPlanning from './planning'
import { WhWeek } from './Week'
import { WhEntry, WhDraft } from './Entry'
import { WhReports, REPORT_PAGES, type DrillScope, type WhReportFilters } from './Reports'
import { WhDetail, WhEstimate } from './DetailEstimate'
import { WhExport, WhSettings } from './ExportSettings'
import { useOpenRequirement } from './shared'

export const WH_PAGES = new Set([
  'wh-plan','wh-plan-year','wh-plan-settings','wh-plan-export',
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
  'wh-plan':'工时排期','wh-plan-year':'半年与全年排期','wh-plan-settings':'工作日历与开关','wh-plan-export':'导出排期表',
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
  return page.startsWith('wh-plan') ? <WhPlanning page={page} /> : <WorkHoursActual page={page} />
}

function WorkHoursActual({ page }: {page: string}) {
  const { id, project, navigate, origin, back } = useDevflow()
  const { go } = useWork()
  const openRequirement = useOpenRequirement()

  const [weekParam, setWeekParam] = usePageState<string | undefined>('wh.week', undefined)
  const selectedWeek = weekParam ?? (/^\d{4}-\d{2}-\d{2}$/.test(id) ? id : '')
  const target = /^([a-f0-9-]{36}):(.*)$/i.exec(id)
  const detailProjectId = target?.[1] || project?.id
  const reqId = target?.[2] ?? id
  const [filters, setFilterState] = usePageState<WhReportFilters>('wh.filters', () => ({
    month: page!=='wh-versions' && /^20\d\d-(0[1-9]|1[0-2])$/.test(id) ? id : currentMonthStr(),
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

  const goWh = (next: string, arg?: string, targetProjectId?: string, scope?: DrillScope) => {
    if (next === 'wh-settings' && arg) {
      const target = navigate(next, arg, 'related')
      target?.values.set('wh.rules.month', arg)
      target?.values.set('wh.rules.project', project?.id)
      return
    }
    if (page === 'wh-settings' && next === 'wh-calendar' && targetProjectId && arg) {
      const target = navigate(next, arg, 'related')
      target?.values.set('wh.filters', { month: arg, projectId: targetProjectId, version: '', personId: '', direction: '', workKind: '' })
      return
    }
    if (origin && next === origin.page && !targetProjectId) {
      if (next === 'wh-week' && arg) origin.values.set('wh.week', arg)
      if ((!arg || next === 'wh-week') && back()) return
    }
    if (next === 'mine') {
      go('mine')
      return
    }
    if (next === 'wh-week' && arg && /^\d{4}-\d{2}-\d{2}$/.test(arg)) {
      navigate('wh-week', arg)?.values.set('wh.week', arg)
      return
    }
    if (page === 'wh-week' && next === 'wh-people' && arg) {
      const target = navigate(next, arg)
      target?.values.set('wh.filters', { ...filters, month: arg, projectId: targetProjectId || project?.id || 'all' })
      return
    }
    if (next === 'wh-detail' || next === 'wh-estimate') {
      const source = targetProjectId || (!arg && filters.projectId !== 'all' ? filters.projectId : project?.id)
      const fromReport = next === 'wh-detail' && REPORT_PAGES.some(report => report === page)
      // 同一条需求可以从个人、单日或整月进入，地址相同也要按这次点击的范围打开。
      const target = navigate(next, source && source !== project?.id ? source + ':' + (arg ?? '') : arg, fromReport ? 'related' : 'link')
      if (target && fromReport) {
        target.values.set('wh.detail.allTime', false)
        target.values.set('wh.detail.slice', scope ?? {})
      }
      return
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
      const monthly = /^month:([1-9][0-9]{3}-(?:0[1-9]|1[0-2]))(?::(.+))?$/.exec(id)
      const month = monthly?.[1]
      const week = /^week:([1-9][0-9]{3}-[0-9]{2}-[0-9]{2}):(.*)$/.exec(id)
      const day = /^day:([1-9][0-9]{3}-[0-9]{2}-[0-9]{2})$/.exec(id)?.[1]
      const initialDate = day && shiftDate(day, 0) === day ? day : undefined
      const start = week?.[1]
      const period = month
        ? { start: month + '-01', end: shiftDate(nextMonths(month, 1)[0] + '-01', -1), label: monthLabel(month) }
        : start && shiftDate(start, 0) === start
          ? { start, end: shiftDate(start, 6), label: start + ' 至 ' + shiftDate(start, 6) }
          : undefined
      const preset = period || initialDate ? monthly?.[2] ?? week?.[2] : id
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
          onOpenRequirement={openRequirement}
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
      return <WhExport returnPage={REPORT_PAGES.find(report => report === id) || 'wh-people'} filters={filters} onGoWh={goWh} />
    case 'wh-settings':
      return <WhSettings filters={filters} onGoWh={goWh} />
    default:
      return null
  }
}
