import {targetCode} from './plan'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays, Check, Clock3, Download, Eye, LockKeyhole, Save, Table2 } from 'lucide-react'
import { Alert, Checkbox, Input, Segmented, Select } from '../ui'
import { useDevflow, usePageState } from '../client'
import { Btn, Count, Empty, Link, Tool, options } from '../work/controls'
import {
  DETAIL_SHEETS,
  WH_DAYS,
  WH_SHEETS,
  currentMonthStr,
  fmtNum,
  monthLabel,
  nextMonths,
  reportMonths,
  shortDate,
  whDownloadExcel,
  whGetReport,
  whGetSettings,
  whMutate,
  type SheetName,
} from './api'
import type { WhReportFilters } from './Reports'
import { WhCard, WhDiff, WhHead, WhLine } from './shared'

export function WhExport({
  returnPage,
  filters,
  onGoWh,
}: {
  returnPage?: string
  filters: WhReportFilters
  onGoWh: (page: string, arg?: string) => void
}) {
  const { user } = useDevflow()
  const qc = useQueryClient()
  const [entire, setEntire] = useState(false)
  const [includeNotes, setIncludeNotes] = useState(true)
  const [sheets, setSheets] = useState<SheetName[]>([...WH_SHEETS])
  const [activeSheet, setActiveSheet] = useState<SheetName>('月度汇总')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ error?: string; file?: string }>({})

  const query = useQuery({
    queryKey: ['wh', 'export-preview', user?.id, filters, entire],
    queryFn: ({ signal }) =>
      whGetReport(
        {
          preview: '1',
          month: filters.month,
          requestOrder: filters.requestOrder,
          projectId: filters.projectId,
          version: filters.version || undefined,
          personId: filters.personId || undefined,
          direction: filters.direction || undefined,
          workKind: filters.workKind || undefined,
          entire: entire ? '1' : '0',
        },
        signal,
      ),
  })

  const r = query.data

  // If actor lacks detail permission, automatically deselect detail sheets
  useEffect(() => {
    if (!r || r.permissions.detail) return
    setSheets(prev => prev.filter(s => !DETAIL_SHEETS.has(s)))
    if (DETAIL_SHEETS.has(activeSheet)) setActiveSheet('月度汇总')
  }, [r?.permissions.detail])

  if (query.isLoading) {
    return <main className="workspace wh" data-wh="wh-export"><div className="skeleton" role="status">正在准备导出预览…</div></main>
  }
  if (query.error || !r) {
    return (
      <main className="workspace wh" data-wh="wh-export">
        <WhHead title="导出 Excel" actions={<Btn icon={ArrowLeft} onClick={() => onGoWh(returnPage || 'wh-people')}>返回统计</Btn>} />
        <Empty title="无法预览导出范围" detail={(query.error as Error)?.message} action="返回统计" onClick={() => onGoWh(returnPage || 'wh-people')} />
      </main>
    )
  }

  if (!r.permissions.export) {
    return (
      <main className="workspace wh" data-wh="wh-export">
        <WhHead title="导出 Excel" actions={<Btn icon={ArrowLeft} onClick={() => onGoWh(returnPage || 'wh-people')}>返回统计</Btn>} />
        <Empty icon={LockKeyhole} title="当前角色无权导出工时 Excel" detail="请联系平台管理员核对导出授权。" action="返回统计" onClick={() => onGoWh(returnPage || 'wh-people')} />
      </main>
    )
  }

  const [yr, mo] = r.month.split('-')
  const filename = `DevFlow-研发工时统计-${yr}年${Number(mo)}月.xlsx`
  const removedFilters = [
    filters.version && `版本：${filters.version}`,
    filters.personId && `人员：${r.filterOptions.people.find(p => p.id === filters.personId)?.name || filters.personId}`,
    filters.direction && `方向：${filters.direction}`,
    filters.workKind && `类型：${filters.workKind}`,
  ].filter(Boolean) as string[]

  const projectScope = filters.projectId === 'all' ? '全部授权项目' : r.scopedProjects[0].name
  const scopeLabel = entire
    ? '整月 · ' + projectScope
    : [
        projectScope,
        filters.version,
        filters.personId ? r.filterOptions.people.find(p => p.id === filters.personId)?.name || '' : '',
        filters.direction,
        filters.workKind,
      ].filter(Boolean).join(' · ')

  async function download() {
    if (!r || !sheets.length || !r.kpis.entryCount || busy) return
    setBusy(true)
    setResult({})
    try {
      const expectedReportVersions = Object.fromEntries(
        Object.entries(r.reportVersions).map(([pid, info]) => [pid, info.reportVersion]),
      )
      const expectedLocked = Object.fromEntries(
        Object.entries(r.reportVersions).map(([pid, info]) => [pid, info.locked]),
      )
      const name = await whDownloadExcel({
        month: filters.month,
        requestOrder: filters.requestOrder,
        projectId: filters.projectId,
        version: filters.version || undefined,
        personId: filters.personId || undefined,
        direction: filters.direction || undefined,
        workKind: filters.workKind || undefined,
        entire,
        includeNotes,
        sheets,
        expectedReportVersions,
        expectedLocked,
      })
      setResult({ file: name })
    } catch (e: any) {
      setResult({ error: e.message })
      if (e.code === 'REPORT_VERSION_CHANGED') {
        // 核对后返回统计、切换导出范围，都应重新读取这次已变化的项目列表。
        qc.removeQueries({ queryKey: ['wh', 'report', user?.id], type: 'inactive' })
        qc.removeQueries({ queryKey: ['wh', 'export-preview', user?.id], type: 'inactive' })
        await query.refetch()
      }
    } finally {
      setBusy(false)
    }
  }

  const reworkPreview = r.detailEntries.filter(e => ['缺陷修复', '验收返工', '需求变更'].includes(e.workKind))
  const isDetailSheet = DETAIL_SHEETS.has(activeSheet)
  const previewRows = (activeSheet === 'Bug 与返工' ? reworkPreview : r.detailEntries).slice(0, 6)
  const roundedPreview = isDetailSheet && previewRows.some(row => row.rawPersonDays !== row.personDays)
  const hasDetailSelected = sheets.some(s => DETAIL_SHEETS.has(s))
  const previewStamp = query.dataUpdatedAt
    ? new Intl.DateTimeFormat('zh-CN', { timeZone: r.timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(query.dataUpdatedAt))
    : ''
  const unfilteredExport = entire || (!filters.version && !filters.personId && !filters.direction && !filters.workKind)
  const missingByPerson = new Map(r.calendarRows.map(cr => [cr.principalId, cr.cells.filter(c => c.status === 'missing').length]))

  return (
    <main className="workspace wh" data-wh="wh-export">
      <WhHead
        title="导出 Excel"
        actions={
          <>
            <Segmented
              label="导出范围"
              className="segments"
              options={options(['当前筛选', '整月'])}
              value={entire ? '整月' : '当前筛选'}
              onValueChange={v => { if (!busy) { setResult({}); setEntire(v === '整月') } }}
            />
            <Btn icon={ArrowLeft} onClick={() => onGoWh(returnPage || 'wh-people')}>返回统计</Btn>
          </>
        }
      />

      <div className="whExport">
        <WhCard title="选择工作表" more={<Count n={sheets.length} />}>
          <div className="whPad whStack">
            {WH_SHEETS.map(name => {
              const disabled = DETAIL_SHEETS.has(name) && !r.permissions.detail
              return (
                <div key={name} className="row">
                  <Checkbox
                    label={disabled ? `${name}（需明细权）` : name}
                    disabled={disabled || busy}
                    checked={!disabled && sheets.includes(name)}
                    onCheckedChange={checked => {
                      setResult({})
                      const next = WH_SHEETS.filter(s => (s === name ? checked === true : sheets.includes(s)))
                      setSheets(next)
                      if (next.length && !next.includes(activeSheet)) setActiveSheet(next[0])
                    }}
                  />
                  <span className="grow" />
                  <Tool
                    label={`预览 ${name}`}
                    icon={Eye}
                    disabled={disabled}
                    onClick={() => setActiveSheet(name)}
                  />
                </div>
              )
            })}
            {r.permissions.detail && hasDetailSelected && (
              <Checkbox
                label="明细表包含「工作说明」列"
                checked={includeNotes}
                disabled={busy}
                onCheckedChange={v => { setResult({}); setIncludeNotes(v === true) }}
              />
            )}
            <div className="whExportScope" aria-live="polite">
              <span className="pill blue">{scopeLabel}</span>
              <small>{monthLabel(r.month)} · {r.scopedProjects.length} 个项目 · {r.kpis.entryCount} 笔</small>
              {entire && removedFilters.length > 0 && <small>已取消筛选　{removedFilters.join('、')}</small>}
              {!sheets.length && <small>请至少选择一张工作表。</small>}
              {result.file && <small role="status" className="green">已导出 {result.file}</small>}
            </div>
            {result.error && <Alert tone="danger" title={result.error} />}
            <Btn
              variant="primary"
              icon={Download}
              loading={busy}
              disabled={!sheets.length || !r.kpis.entryCount}
              onClick={() => void download()}
            >
              导出 Excel
            </Btn>
          </div>
        </WhCard>

        <div className="whStack">
          <WhCard title={filename} more={<span className="pill gray"><Table2 size={13} />工作簿预览</span>}>
            <div className="whPad whStack">
              <div className="row wrap">
                <span>{r.kpis.entryCount} 笔 · {r.kpis.totalDays} 人天</span>
                <span className="grow" />
                <small>
                  {r.scopedProjects.map(p => `${p.name} v${r.reportVersions[p.id]?.reportVersion ?? 1}`).join(' · ')}
                  {previewStamp ? ` · 核对时间 ${previewStamp}` : ''} · 仅含当前可见字段
                </small>
              </div>
            </div>

            <div className="whHead row wrap">
              <h3>{activeSheet}</h3>
              <span className="pill gray">{sheets.includes(activeSheet) ? '已选' : '未选'}</span>
              <span className="grow" />
              <small>{isDetailSheet ? '最多预览前 6 行' : '按当前范围预览'}{roundedPreview && ' · 预览取两位小数，下载保留原换算精度'}</small>
            </div>

            <div className="whSample">
              {activeSheet === '月度汇总' && (
                <div className="tableScroll">
                  <table className="data whNumbers">
                    <thead>
                      <tr><th>成员</th><th>方向</th>{r.activeKinds.map(k => <th key={k}>{k}</th>)}<th>合计（人天）</th><th>未填工作日</th></tr>
                    </thead>
                    <tbody>
                      {r.peopleRows.map(p => (
                        <tr key={p.principalId}>
                          <td>{p.personName}</td><td>{p.direction}</td>
                          {r.activeKinds.map(k => <td key={k}>{p.byKindDays[k] || '—'}</td>)}
                          <td><b>{p.personDays}</b></td>
                          <td>{unfilteredExport ? (missingByPerson.get(p.principalId) ?? 0) : '—'}</td>
                        </tr>
                      ))}
                      <tr className="whTotal">
                        <td>合计</td><td />
                        {r.activeKinds.map(k => <td key={k}>{r.peopleTotalsByKindDays[k] ?? 0}</td>)}
                        <td>{r.kpis.totalDays}</td>
                        <td>{unfilteredExport ? r.peopleRows.reduce((acc, p) => acc + (missingByPerson.get(p.principalId) ?? 0), 0) : '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              {activeSheet === '每日工时' && (
                <div className="tableScroll">
                  <table className="data whCalendar">
                    <thead>
                      <tr><th>成员</th>{r.calendarDates.map(d => <th key={d.date}>{d.day}<small>{WH_DAYS[d.weekday - 1]}</small></th>)}<th>合计（人天）</th></tr>
                    </thead>
                    <tbody>
                      {r.calendarRows.map(row => (
                        <tr key={row.principalId}>
                          <td>{row.personName}</td>
                          {row.cells.map(c => (
                            <td key={c.date}>
                              {c.status === 'filled' ? c.personDays : c.status === 'zero' ? 0 : c.status === 'weekend' ? '休' : c.status === 'missing' ? '未填' : ''}
                            </td>
                          ))}
                          <td><b>{row.personDays}</b></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {activeSheet === '需求投入' && (
                <div className="tableScroll">
                  <table className="data whNumbers">
                    <thead>
                      <tr><th>需求 / 工作事项</th><th>工作日期</th><th>版本</th><th>参与人数</th><th>本月（人天）</th><th>累计工时</th><th>预估工时</th><th>累计偏差</th></tr>
                    </thead>
                    <tbody>
                      {r.requestRows.map(row => (
                        <tr key={`${row.projectId}|${row.reqId}`}>
                          <td><b>{row.title}</b><small>{row.reqId || '非需求工作'}</small></td>
                          <td>{shortDate(row.workStart)}{row.workEnd !== row.workStart && ' – ' + shortDate(row.workEnd)}</td>
                          <td>{row.versionName}</td><td>{row.memberCount}</td><td>{row.monthDays}</td>
                          <td>{row.cumulativeDays ?? '—'}</td><td>{row.estimateDays === null ? '未估时' : fmtNum(row.estimateDays)}</td>
                          <td>{row.reqId ? <WhDiff deviation={row.deviation} /> : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {(activeSheet === '工时明细' || activeSheet === 'Bug 与返工') && (
                previewRows.length ? (
                  <div className="tableScroll">
                    <table className="data">
                      <thead>
                        <tr><th>编号</th><th>日期</th><th>成员</th><th>事项</th><th>类型</th><th>工时（人天）</th>{includeNotes && <th>说明</th>}</tr>
                      </thead>
                      <tbody>
                        {previewRows.map(e => (
                          <tr key={e.id}>
                            <td>{e.id}</td><td>{shortDate(e.workDate)}</td><td>{e.personName}</td>
                            <td>{targetCode(e.targetId)} · {e.targetTitle}</td><td>{e.workKind}</td><td><b>{e.personDays}</b></td>
                            {includeNotes && <td className="whMemo">{e.note}</td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty title="没有匹配记录" detail="当前工作表仅含表头。" />
                )
              )}

              {activeSheet === '项目与版本' && (
                <div className="tableScroll">
                  <table className="data whNumbers">
                    <thead>
                      <tr><th>项目</th><th>版本</th><th>需求数</th><th>参与人数</th><th>开发</th><th>联调测试</th><th>变更</th><th>修复与返工</th><th>其他</th><th>合计（人天）</th></tr>
                    </thead>
                    <tbody>
                      {r.versionRows.map(v => (
                        <tr key={`${v.projectId}|${v.versionName}`}>
                          <td>{v.projectName}</td><td><b>{v.versionName}</b></td><td>{v.reqCount}</td><td>{v.memberCount}</td>
                          <td>{v.devDays}</td><td>{v.testDays}</td><td>{v.changeDays}</td>
                          <td>{v.reworkDays}</td><td>{v.otherDays}</td><td><b>{v.personDays}</b></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </WhCard>
        </div>
      </div>
    </main>
  )
}

export function WhSettings({
  filters,
  onGoWh,
}: {
  filters: WhReportFilters
  onGoWh: (page: string, arg?: string, projectId?: string) => void
}) {
  const { project, user, notify, origin, back, returnLabel } = useDevflow()
  const qc = useQueryClient()
  const [projectId, setProjectId] = usePageState('wh.rules.project', filters.projectId !== 'all' ? filters.projectId : project?.id || '')
  const [month, setMonth] = usePageState('wh.rules.month', filters.month)
  const [mpd, setMpd] = useState('480')
  const [workdaysKey, setWorkdaysKey] = useState('1,2,3,4,5')
  const [requireOnDeliver, setRequire] = useState(false)
  const [allowNonReq, setAllowNonReq] = useState(true)
  const [effectiveMonth, setEffectiveMonth] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const ruleOp = useRef(crypto.randomUUID())
  const monthOp = useRef(crypto.randomUUID())

  const query = useQuery({
    queryKey: ['wh', 'settings', user?.id, projectId, month],
    enabled: Boolean(projectId),
    queryFn: ({ signal }) => whGetSettings({ projectId, month }, signal),
  })
  const s = query.data

  useEffect(() => {
    if (!s) return
    setMpd(String(s.rule.minutesPerDay))
    setWorkdaysKey(s.rule.workdays.length ? s.rule.workdays.join(',') : 'none')
    setRequire(s.rule.requireOnDeliver)
    setAllowNonReq(s.rule.allowNonReq)
    setEffectiveMonth(s.rule.effectiveMonth)
    setConfirming(false)
    setReason('')
    setErr('')
  }, [s?.project.id, s?.rule.revision, s?.monthStatus.revision, s?.monthStatus.month])

  async function saveRule() {
    if (!s || busy) return
    setBusy('rule')
    setErr('')
    try {
      await whMutate(
        '/wh/rules',
        {
          projectId: s.project.id,
          operationId: ruleOp.current,
          revision: s.rule.revision,
          minutesPerDay: Number(mpd) as 420 | 450 | 480,
          stepMinutes: s.rule.stepMinutes, // 兼容原分钟接口，保留该项目已有步长。
          workdays: workdaysKey === 'none' ? [] : workdaysKey.split(',').map(Number).filter(n => n >= 1 && n <= 7),
          requireOnDeliver,
          allowNonReq,
          effectiveMonth,
        },
        user?.id,
      )
      ruleOp.current = crypto.randomUUID()
      qc.removeQueries({ queryKey: ['wh', 'week'] })
      qc.removeQueries({ queryKey: ['wh', 'entry'] })
      qc.removeQueries({ queryKey: ['wh', 'draft'] })
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify('已保存项目工时规则')
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') ruleOp.current = crypto.randomUUID()
      setErr(e.message)
    } finally {
      setBusy('')
    }
  }

  async function submitMonthAction() {
    if (!s || busy) return
    const action = s.monthStatus.locked ? 'reopen' : 'lock'
    if (action === 'reopen' && !reason.trim()) return
    setBusy('month')
    setErr('')
    try {
      await whMutate(
        '/wh/months',
        {
          projectId: s.project.id,
          operationId: monthOp.current,
          month: s.monthStatus.month,
          action,
          revision: s.monthStatus.revision,
          reason: reason.trim() || undefined,
        },
        user?.id,
      )
      monthOp.current = crypto.randomUUID()
      setConfirming(false)
      setReason('')
      qc.removeQueries({ queryKey: ['wh', 'week'] })
      qc.removeQueries({ queryKey: ['wh', 'entry'] })
      qc.removeQueries({ queryKey: ['wh', 'draft'] })
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(action === 'lock' ? `${monthLabel(s.monthStatus.month)} 已封存` : `${monthLabel(s.monthStatus.month)} 已重新开放`)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') monthOp.current = crypto.randomUUID()
      setErr(e.message)
    } finally {
      setBusy('')
    }
  }

  if (query.isLoading) {
    return <main className="workspace wh" data-wh="wh-settings"><div className="skeleton" role="status">正在读取工时规则…</div></main>
  }
  if (query.error || !s) {
    return (
      <main className="workspace wh" data-wh="wh-settings">
        <WhHead title="工时规则与月度封存" actions={<Btn icon={Clock3} onClick={() => onGoWh('wh-week')}>我的工时</Btn>} />
        <Empty
          icon={LockKeyhole}
          title="无权配置工时规则"
          detail={(query.error as Error)?.message || '需要项目工时管理权限。'}
          action={returnLabel || '返回我的工时'}
          onClick={() => { if (!back()) onGoWh('wh-week') }}
        />
      </main>
    )
  }

  const locked = s.monthStatus.locked
  const actionLabel = locked ? '重新开放' : '封存本月'
  const nowMonth = currentMonthStr(s.rule.timezone)
  const months = reportMonths(nowMonth, month, s.months)
  const ruleMonths = [...new Set([...nextMonths(nowMonth, 2), ...months, ...(effectiveMonth ? [effectiveMonth] : [])])].sort().reverse()

  return (
    <main className="workspace wh" data-wh="wh-settings">
      <WhHead
        title="工时规则与月度封存"
        sub={`${s.project.name}（规则修订 ${s.rule.revision}）`}
        actions={
          <>
            {s.adminProjects.length > 1 && (
              <div className="compact pick" style={{ width: 150 }}>
                <Select
                  label="管理项目"
                  options={s.adminProjects.map(p => ({ value: p.id, label: p.name }))}
                  value={projectId}
                  onValueChange={setProjectId}
                />
              </div>
            )}
            {s.project.id === project?.id && (
              <Btn icon={CalendarDays} onClick={() => onGoWh('wh-plan-settings')}>工作日历与开关</Btn>
            )}
            <Btn icon={ArrowLeft} onClick={() => { if (!back()) onGoWh(s.canSummary ? 'wh-people' : s.canLog ? 'wh-week' : 'mine') }}>
              {origin && !['wh-people','wh-calendar','wh-requests','wh-versions','wh-analysis'].includes(origin.page) ? returnLabel : s.canSummary ? '返回统计' : s.canLog ? '返回我的工时' : '返回我的任务'}
            </Btn>
          </>
        }
      />

      {err && <Alert tone="danger" title={err} />}

      <div className="whPair">
        <WhCard title="填报规则">
          <div className="whPad whStack">
            <div className="whPair">
              <Select
                label="旧记录折算基准（每人天）"
                options={[
                  { value: '420', label: '420 分钟' },
                  { value: '450', label: '450 分钟' },
                  { value: '480', label: '480 分钟' },
                ]}
                value={mpd}
                onValueChange={setMpd}
              />
              <Input label="最小填报单位" value="0.01 人天" readOnly />
            </div>

            <small>此基准仅用于将历史分钟记录折算为人天，新填报的工时按原人天数保留。</small>

            <Select
              label="规则生效月份"
              options={[{ value: '__all__', label: '全部未封存月份' }, ...ruleMonths.map(m => ({ value: m, label: `${monthLabel(m)} 起生效` }))]}
              value={effectiveMonth || '__all__'}
              onValueChange={v => setEffectiveMonth(v === '__all__' ? '' : v)}
            />

            <Select
              label="工作日历"
              options={[
                { value: '1,2,3,4,5', label: '周一至周五（默认）' },
                { value: '1,2,3,4,5,6', label: '周一至周六' },
                { value: '1,2,3,4,5,6,7', label: '每日均计工作日' },
                { value: 'none', label: '暂不配置（仅显示已登记事实）' },
              ]}
              value={workdaysKey}
              onValueChange={setWorkdaysKey}
            />
            <WhLine
              name="日期口径"
              value={`${s.rule.timezone === 'Asia/Shanghai' ? '北京时间' : s.rule.timezone} · 实际工作日`}
            />

            <Checkbox
              label="提交交付时必须登记工时"
              checked={requireOnDeliver}
              onCheckedChange={v => setRequire(v === true)}
            />
            <Checkbox
              label="允许登记非需求类别（会议、维护、其他）"
              checked={allowNonReq}
              onCheckedChange={v => setAllowNonReq(v === true)}
            />

            <small>默认仅提醒，不阻塞交付。规则变更仅影响未封存月份，已封存月份保留封存时的折算标准。</small>
            <Btn variant="primary" icon={Save} loading={busy === 'rule'} onClick={() => void saveRule()}>
              保存项目规则
            </Btn>
          </div>
        </WhCard>

        <WhCard title="月度核对">
          <div className="whPad whStack">
            <div className="row wrap">
              <div className="compact pick" style={{ width: 155 }}>
                <Select
                  label="核对月份"
                  options={months.map(m => ({ value: m, label: monthLabel(m) }))}
                  value={month}
                  onValueChange={m => { setMonth(m); setConfirming(false); setReason('') }}
                />
              </div>
              <span className="grow" />
              <span className={'pill ' + (locked ? 'gray' : 'blue')}>{locked ? '已封存' : '填报中'}</span>
            </div>

            <WhLine name="已登记" value={`${s.monthSummary.personDays} 人天（${s.monthSummary.entryCount} 笔）`} />
            <WhLine name="核对范围" value={`${s.project.name} · ${s.monthSummary.memberCount} 人`} />
            <WhLine
              name="报表版本"
              value={`v${s.monthStatus.reportVersion}${locked && s.monthStatus.frozenMinutesPerDay ? ` · 冻结 1 人天为 ${s.monthStatus.frozenMinutesPerDay} 分钟` : ''}`}
            />

            <p>
              {locked
                ? '本月已封存为只读状态。重新开放必须填写原因，原有封存版本和历史记录将保留。'
                : '封存后成员无法补录、更正或作废本月工时，并将锁定本月人天折算标准。请先核对未填日期。'}
            </p>

            {s.canSummary && (
              <Link
                icon={CalendarDays}
                onClick={() => onGoWh('wh-calendar', month, s.project.id)}
              >
                查看完整日历
              </Link>
            )}

            {confirming ? (
              <div className="whStack">
                {locked && (
                  <Input
                    label="重新开放原因"
                    required
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    placeholder="说明重新开放的原因与待补录范围"
                  />
                )}
                <div className="row wrap">
                  <Btn onClick={() => setConfirming(false)}>取消</Btn>
                  <Btn
                    variant="primary"
                    icon={Check}
                    loading={busy === 'month'}
                    disabled={locked && !reason.trim()}
                    onClick={() => void submitMonthAction()}
                  >
                    确认{actionLabel}
                  </Btn>
                </div>
              </div>
            ) : (
              <Btn icon={LockKeyhole} onClick={() => setConfirming(true)}>{actionLabel}</Btn>
            )}

            {s.monthStatus.history.length > 0 && (
              <div className="whStack">
                <small><b>封存与重开记录</b></small>
                {s.monthStatus.history.map((h, i) => (
                  <small key={i}>
                    v{h.reportVersion} · {h.action === 'lock' ? '封存' : '重开'} · {h.by} · 1 人天按 {h.minutesPerDay} 分钟折算{h.reason ? ` · ${h.reason}` : ''}
                  </small>
                ))}
              </div>
            )}
          </div>
        </WhCard>
      </div>
    </main>
  )
}
