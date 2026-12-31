import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, FileText } from 'lucide-react'
import { useDevflow } from '../../client'
import { Checkbox, Segmented } from '../../ui'
import { Btn, Empty, Strip, Table, options, useTabPanel } from '../../work/controls'
import { WhError, whDownloadExcel } from '../api'
import { planFilename, report, sheetsFor, type PlanData } from '../plan'
import { WhHead } from '../shared'
import { clearFilters, filtersLabel, PeriodPicker, type PlanView } from './Period'

export default function Export({ data, view, leave, reload }: {
  data: PlanData; view: PlanView; leave: () => void; reload: () => Promise<unknown>
}) {
  const { project, user } = useDevflow()
  const [period, setPeriod] = useState(view.query)
  const [filtered, setFiltered] = useState(true)
  const [expand, setExpand] = useState(view.detailed)
  const [sheetIndex, setSheetIndex] = useState(1)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ error?: string; file?: string; revision?: number }>({})
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const panel = useTabPanel(sheetIndex)
  const query = useMemo(() => filtered ? period : { ...period, ...clearFilters }, [period, filtered])
  const result = useMemo(() => report(data.rows, data.settings, query), [data, query])
  const sheets = useMemo(() => sheetsFor(data, query, expand), [data, query, expand])
  const sheet = sheets[sheetIndex]
  const filename = planFilename(data.projectName, query)
  const filter = filtersLabel(period, data)
  async function download() {
    if (busy || !result.rows.length || !project || !user) return
    setBusy(true)
    setOutcome({})
    const controller = new AbortController()
    request.current = controller
    try {
      const file = await whDownloadExcel({ projectId: project.id, expectedActorId: user.id, revision: data.revision, query, expand }, '/wh/plan/export', controller.signal)
      setOutcome({ file, revision: data.revision })
    } catch (err) {
      if (controller.signal.aborted) return
      setOutcome({ error: err instanceof WhError ? err.message : '下载失败，请检查连接后重试。' })
      if (err instanceof WhError && [401, 403, 409].includes(err.status)) await reload()
    } finally { setBusy(false) }
  }
  return <div className="wpExport whStack">
    <WhHead title="导出排期表" actions={<>
      <Btn icon={ArrowLeft} onClick={leave}>返回排期表</Btn>
      <Btn icon={Download} variant="primary" loading={busy} disabled={busy || !result.rows.length} onClick={() => void download()}>下载 Excel</Btn>
    </>} />
    <section className="panel inset">
      <div className="wpStrip row wrap">
        <PeriodPicker period={period} change={patch => { if (!busy) { setPeriod({ ...period, ...patch }); setOutcome({}) } }} />
        <span className="grow" />
        {filter && <Segmented label="导出范围" className="segments" options={options(['当前筛选', '全部事项'])} value={filtered ? '当前筛选' : '全部事项'}
          onValueChange={v => { if (!busy) { setFiltered(v === '当前筛选'); setOutcome({}) } }} />}
        <Checkbox label="包含岗位工时" checked={expand} disabled={busy} onCheckedChange={v => { setExpand(v === true); setOutcome({}) }} />
      </div>
      <div className="wpFile row wrap"><FileText size={17} aria-hidden /><b>{filename}</b><span className="grow" />
        <span>{result.rows.length} 项 · {result.sum} 人天</span></div>
      {result.scoped && <div className="wpNotice">{filter}　筛选后仅统计对应事项，导出全部事项可对照项目目标。</div>}
      {outcome.error && <div className="wpNotice red" role="alert">{outcome.error}</div>}
      {outcome.file && outcome.revision === data.revision && <div className="wpNotice" role="status">已下载 {outcome.file}</div>}
      <Strip labels={sheets.map(s => s.name)} active={sheetIndex} onChange={setSheetIndex} panelId={panel.id} />
      <div {...panel}>
        {result.rows.length ? <Table cls="wpSheet" cols={sheet.headers} rows={[...sheet.rows, sheet.footer].map((line, index) =>
          <tr key={index} className={line === sheet.footer ? 'whTotal' : ''}>{line.map((value, i) =>
            <td key={i} className={typeof value === 'number' ? 'wpNum' : ''}>{value}</td>)}</tr>)} />
          : <Empty title="没有可导出的排期" detail="选择其他周期，或先补充事项。" action="返回排期表" onClick={leave} />}
      </div>
      <div className="whFoot"><small>两张工作表会一起下载。{query.scope !== '按月' && '月度缺口按月累加，超额月份不抵扣其他月份。'}
        {expand && '岗位工时只计所选周期，'}起止日期保留完整排期。{result.unknown && '2026、2027 年以外仅预置元旦和双休。'}</small></div>
    </section>
  </div>
}
