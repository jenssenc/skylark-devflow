import { useEffect, useState } from 'react'
import { useDevflow } from '../client'
import { useWork } from '../work/context'
import '../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时.css'
import { currentMonthStr } from './api'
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
  const { id, project, navigate } = useDevflow()
  const { go } = useWork()

  const [weekParam, setWeekParam] = useState('')
  const [detailProjectId, setDetailProjectId] = useState('')
  const [filters, setFilterState] = useState<WhReportFilters>(() => ({
    month: currentMonthStr(),
    projectId: project?.id || 'all',
    version: '',
    personId: '',
    direction: '',
    workKind: '',
  }))

  // Keep project filter aligned when switching top-bar project (never retain a revoked/old project!)
  useEffect(() => {
    if (project?.id) {
      setDetailProjectId('')
      setFilterState(cur => (cur.projectId === 'all' ? cur : { ...cur, projectId: project.id, version: '', personId: '' }))
    }
  }, [project?.id])

  // Honor direct version links such as #wh-versions/1.7.0 from the Versions page
  useEffect(() => {
    if (page === 'wh-versions' && id) {
      setFilterState(cur => ({ ...cur, version: id }))
    }
  }, [page, id])

  const setFilters = (patch: Partial<WhReportFilters>) =>
    setFilterState(cur => ({ ...cur, ...patch }))

  const resetFilters = () =>
    setFilterState(cur => ({
      month: cur.month,
      projectId: 'all',
      version: '',
      personId: '',
      direction: '',
      workKind: '',
    }))

  const goWh = (next: string, arg?: string, targetProjectId?: string) => {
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
      setDetailProjectId(targetProjectId || '')
    }
    navigate(next, arg)
  }

  switch (page) {
    case 'wh-week':
      return (
        <WhWeek
          weekStartParam={weekParam || (/^\d{4}-\d{2}-\d{2}$/.test(id) ? id : undefined)}
          onSetWeek={w => setWeekParam(w)}
          onGoWh={goWh}
          onBackMine={() => go('mine')}
        />
      )
    case 'wh-entry':
      return <WhEntry preset={id || undefined} onGoWh={goWh} />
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
          reqId={id}
          detailProjectId={detailProjectId || undefined}
          filters={filters}
          resetFilters={resetFilters}
          onGoWh={goWh}
          onOpenRequirement={reqId => go('detail', reqId)}
        />
      )
    case 'wh-estimate':
      return (
        <WhEstimate
          targetReqParam={id || undefined}
          detailProjectId={detailProjectId || undefined}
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
