import { useLayoutEffect } from 'react'
import { useDevflow, usePageState } from '../../client'
import { LockKeyhole } from 'lucide-react'
import { Btn, Empty } from '../../work/controls'
import { useWork } from '../../work/context'
import { currentMonthStr, WhError } from '../api'
import { clearFilters, monthKey, type PlanView } from './Period'
import { usePlan, usePlanWrites } from './data'
import PlanTable from './Table'
import Settings from './Settings'
import Export from './Export'
import '../../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时排期.css'
import './planning.css'

export default function WhPlanning({ page }: { page: string }) {
  const { id, back } = useDevflow()
  const { go } = useWork()
  // Read the writer and the query together. An acknowledgement must not clear
  // the pending row in a child that still has the previous query snapshot.
  const query = usePlan()
  const writes = usePlanWrites()
  const data = query.data
  const settings = page === 'wh-plan-settings'
  const exporting = page === 'wh-plan-export'
  const [view, setView] = usePageState<PlanView>('wh.plan.view', () => {
    const month = /^20\d{2}-(0[1-9]|1[012])$/.test(id) ? id : currentMonthStr()
    return { query: { ...clearFilters, year: Number(month.slice(0, 4)), month: Number(month.slice(-2)), scope: page === 'wh-plan-year' ? '全年' : '按月' },
      filters: false, detailed: true }
  })
  // Hash links can change the month without remounting the WH workspace.
  useLayoutEffect(() => {
    if (page === 'wh-plan' && /^20\d{2}-(0[1-9]|1[012])$/.test(id) && (id !== monthKey(view.query) || view.query.scope !== '按月')) {
      setView({ ...view, query: { ...view.query, year: Number(id.slice(0, 4)), month: Number(id.slice(-2)), scope: '按月' } })
    } else if (page === 'wh-plan-year' && view.query.scope === '按月') {
      setView({ ...view, query: { ...view.query, scope: '全年' } })
    }
  }, [id, page, view, setView])
  const inactive = data && (!data.settings.enabled || !data.settings.planning)
  const denied = query.error instanceof WhError && [401, 403, 404, 409].includes(query.error.status)
  const leave = () => { if (!back()) go(inactive || denied || !data?.permissions.log && !data?.permissions.summary ? 'mine' : 'wh-plan', undefined, true) }
  function content() {
    if (query.isPending) return <div className="skeleton" role="status" aria-busy="true">正在读取排期…</div>
    if (denied || !data) return <Empty title={denied ? '当前角色无权查看工时排期' : '排期暂时无法加载'}
      detail={query.error?.message} action={denied ? '返回我的任务' : '重新加载'} icon={denied ? LockKeyhole : undefined}
      onClick={denied ? () => go('mine', undefined, true) : () => void query.refetch()} />
    const { permissions } = data
    if (settings && permissions.admin) return <Settings data={data} writes={writes} period={view.query} leave={leave} />
    if (inactive) return <Empty title={data.settings.enabled ? '估时与预排已关闭' : '工时模块已关闭'}
      detail="项目管理者可在个人中心重新开启，原有记录会保留。" action={permissions.admin ? '查看项目设置' : '返回我的任务'}
      onClick={permissions.admin ? () => go('wh-plan-settings') : () => go('mine', undefined, true)} />
    if (settings || (exporting && !permissions.export) || (!permissions.log && !permissions.summary)) {
      return <Empty title={settings ? '当前角色无权调整排期设置' : exporting ? '当前角色无权导出排期表' : '当前角色无权查看工时排期'}
        detail="请联系项目管理员核对权限。" action="返回" icon={LockKeyhole} onClick={leave} />
    }
    if (exporting) return <Export data={data} view={view} leave={leave} reload={query.refetch} />
    return <PlanTable data={data} writes={writes} view={view} setView={setView} />
  }
  return <main className="workspace wh" data-wh={page}>
    {query.error && data && !denied && <div role="alert" className="wpNotice">排期刷新失败，当前显示上次加载的内容。
      <Btn size="sm" onClick={() => void query.refetch()}>重新加载</Btn></div>}
    {content()}
  </main>
}
