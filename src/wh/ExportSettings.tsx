import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays, Check, Clock3, Download, Eye, LockKeyhole, Save, Table2 } from 'lucide-react'
import { Alert, Checkbox, Input, Segmented, Select } from '../ui'
import { useDevflow } from '../client'
import { Btn, Count, Empty, Link, Tool, options } from '../work/controls'
import {
  DETAIL_SHEETS,
  WH_DAYS,
  WH_SHEETS,
  currentMonthStr,
  fmtHours,
  monthLabel,
  nextMonths,
  recentMonths,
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
  const { user, notify } = useDevflow()
  const [entire, setEntire] = useState(false)
  const [includeNotes, setIncludeNotes] = useState(true)
  const [sheets, setSheets] = useState<SheetName[]>([...WH_SHEETS])
  const [activeSheet, setActiveSheet] = useState<SheetName>('月度汇总')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const query = useQuery({
    queryKey: ['wh', 'export-preview', user?.id, filters, entire],
    queryFn: ({ signal }) =>
      whGetReport(
        {
          month: filters.month,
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

  const scopeLabel = entire
    ? '整月 · 全部授权范围'
    : [
        filters.projectId === 'all' ? '全部项目' : r.scopedProjects[0]?.name || '',
        filters.version,
        filters.personId ? r.filterOptions.people.find(p => p.id === filters.personId)?.name || '' : '',
        filters.direction,
        filters.workKind,
      ].filter(Boolean).join(' · ')

  async function download() {
    if (!r || !sheets.length || !r.kpis.entryCount || busy) return
    setBusy(true)
    setError('')
    try {
      const expectedReportVersions = Object.fromEntries(
        Object.entries(r.reportVersions).map(([pid, info]) => [pid, info.reportVersion]),
      )
      const expectedLocked = Object.fromEntries(
        Object.entries(r.reportVersions).map(([pid, info]) => [pid, info.locked]),
      )
      const name = await whDownloadExcel({
        month: filters.month,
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
      notify(`已导出 ${name}`)
    } catch (e: any) {
      setError(e.message)
      if (e.code === 'REPORT_VERSION_CHANGED') void query.refetch()
    } finally {
      setBusy(false)
    }
  }

  const reworkPreview = r.detailEntries.filter(e => ['缺陷修复', '验收返工', '需求变更'].includes(e.workKind))
  const isDetailSheet = DETAIL_SHEETS.has(activeSheet)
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
              onValueChange={v => setEntire(v === '整月')}
            />
            <Btn icon={ArrowLeft} onClick={() => onGoWh(returnPage || 'wh-people')}>返回统计</Btn>
          </>
        }
      />

      {error && <Alert tone="danger" title={error} />}
      {entire && removedFilters.length > 0 && (
        <Alert tone="info" title="整月导出将移除当前筛选">
          已移除：{removedFilters.join('；')}（仍仅限所选已授权项目与 {monthLabel(r.month)}）。
        </Alert>
      )}

      <div className="whExport">
        <WhCard title="选择工作表" more={<Count n={sheets.length} />}>
          <div className="whPad whStack">
            {WH_SHEETS.map(name => {
              const disabled = DETAIL_SHEETS.has(name) && !r.permissions.detail
              return (
                <div key={name} className="row">
                  <Checkbox
                    label={disabled ? `${name}（需明细权）` : name}
                    disabled={disabled}
                    checked={!disabled && sheets.includes(name)}
                    onCheckedChange={checked => {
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
                onCheckedChange={v => setIncludeNotes(v === true)}
              />
            )}
            <small>按所选范围导出全部匹配行，用户输入以纯文本写入，保留数值单元格、冻结表头、自动筛选与导出说明。</small>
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
                <span className="pill blue">{scopeLabel}</span>
                <span>{r.kpis.entryCount} 笔 · {r.kpis.totalHours} 小时 · {r.kpis.totalDays} 人天</span>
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
              <small>{isDetailSheet ? '最多预览前 6 行' : '按当前范围预览'}</small>
            </div>

            <div className="whSample">
              {activeSheet === '月度汇总' && (
                <div className="tableScroll">
                  <table className="data whNumbers">
                    <thead>
                      <tr><th>成员</th><th>方向</th>{r.activeKinds.map(k => <th key={k}>{k}</th>)}<th>总工时</th><th>人天</th><th>未填工作日</th></tr>
                    </thead>
                    <tbody>
                      {r.peopleRows.map(p => (
                        <tr key={p.principalId}>
                          <td>{p.personName}</td><td>{p.direction}</td>
                          {r.activeKinds.map(k => <td key={k}>{fmtHours(p.byKindMinutes[k] ?? 0) || '—'}</td>)}
                          <td><b>{p.totalHours}</b></td><td>{p.personDays}</td>
                          <td>{unfilteredExport ? (missingByPerson.get(p.principalId) ?? 0) : '—'}</td>
                        </tr>
                      ))}
                      <tr className="whTotal">
                        <td>合计</td><td />
                        {r.activeKinds.map(k => <td key={k}>{fmtHours(r.peopleTotalsByKind[k] ?? 0)}</td>)}
                        <td>{r.kpis.totalHours}</td><td>{r.kpis.totalDays}</td>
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
                      <tr><th>成员</th>{r.calendarDates.map(d => <th key={d.date}>{d.day}<small>{WH_DAYS[d.weekday - 1]}</small></th>)}<th>合计</th></tr>
                    </thead>
                    <tbody>
                      {r.calendarRows.map(row => (
                        <tr key={row.principalId}>
                          <td>{row.personName}</td>
                          {row.cells.map(c => (
                            <td key={c.date}>
                              {c.status === 'filled' ? c.hours : c.status === 'zero' ? 0 : c.status === 'weekend' ? '休' : c.status === 'missing' ? '未填' : ''}
                            </td>
                          ))}
                          <td><b>{row.totalHours}</b></td>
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
                      <tr><th>需求 / 工作事项</th><th>版本</th><th>参与人数</th><th>本月工时</th><th>累计工时</th><th>预估工时</th><th>累计偏差</th></tr>
                    </thead>
                    <tbody>
                      {r.requestRows.map(row => (
                        <tr key={`${row.projectId}|${row.reqId}`}>
                          <td><b>{row.title}</b><small>{row.reqId || '非需求工作'}</small></td>
                          <td>{row.versionName}</td><td>{row.memberCount}</td><td>{row.monthHours}</td>
                          <td>{row.cumulativeHours ?? '—'}</td><td>{row.estimateHours === null ? '未估时' : row.estimateHours === 0 ? '0 h' : row.estimateHours}</td>
                          <td>{row.reqId ? <WhDiff deviation={row.deviation} /> : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {(activeSheet === '工时明细' || activeSheet === 'Bug 与返工') && (
                (activeSheet === '工时明细' ? r.detailEntries : reworkPreview).length ? (
                  <div className="tableScroll">
                    <table className="data">
                      <thead>
                        <tr><th>编号</th><th>日期</th><th>成员</th><th>事项</th><th>类型</th><th>工时（h）</th>{includeNotes && <th>说明</th>}</tr>
                      </thead>
                      <tbody>
                        {(activeSheet === '工时明细' ? r.detailEntries : reworkPreview).slice(0, 6).map(e => (
                          <tr key={e.id}>
                            <td>{e.id}</td><td>{shortDate(e.workDate)}</td><td>{e.personName}</td>
                            <td>{e.targetId} · {e.targetTitle}</td><td>{e.workKind}</td><td><b>{e.hours}</b></td>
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
                      <tr><th>项目</th><th>版本</th><th>需求数</th><th>参与人数</th><th>开发</th><th>联调测试</th><th>变更</th><th>修复与返工</th><th>其他</th><th>合计（h）</th></tr>
                    </thead>
                    <tbody>
                      {r.versionRows.map(v => (
                        <tr key={`${v.projectId}|${v.versionName}`}>
                          <td>{v.projectName}</td><td><b>{v.versionName}</b></td><td>{v.reqCount}</td><td>{v.memberCount}</td>
                          <td>{fmtHours(v.devMinutes)}</td><td>{fmtHours(v.testMinutes)}</td><td>{fmtHours(v.changeMinutes)}</td>
                          <td>{fmtHours(v.reworkMinutes)}</td><td>{fmtHours(v.otherMinutes)}</td><td><b>{v.totalHours}</b></td>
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
  setFilters,
  onGoWh,
}: {
  filters: WhReportFilters
  setFilters: (patch: Partial<WhReportFilters>) => void
  onGoWh: (page: string, arg?: string) => void
}) {
  const { project, user, notify } = useDevflow()
  const qc = useQueryClient()
  const [projectId, setProjectId] = useState(filters.projectId !== 'all' ? filters.projectId : project?.id || '')
  const [month, setMonth] = useState(filters.month)
  const [mpd, setMpd] = useState('480')
  const [step, setStep] = useState('15')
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
    setStep(String(s.rule.stepMinutes))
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
          stepMinutes: Number(step) as 15 | 30,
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
          action="返回我的工时"
          onClick={() => onGoWh('wh-week')}
        />
      </main>
    )
  }

  const locked = s.monthStatus.locked
  const actionLabel = locked ? '重新开放' : '封存本月'
  const nowMonth = currentMonthStr(s.rule.timezone)
  const months = [...new Set([month, nowMonth, ...recentMonths(nowMonth, 12)])].sort().reverse()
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
            <Btn icon={ArrowLeft} onClick={() => onGoWh(s.canSummary ? 'wh-people' : s.canLog ? 'wh-week' : 'mine')}>
              {s.canSummary ? '返回统计' : s.canLog ? '返回我的工时' : '返回我的任务'}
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
                label="标准人天"
                options={[
                  { value: '420', label: '7 小时' },
                  { value: '450', label: '7.5 小时' },
                  { value: '480', label: '8 小时' },
                ]}
                value={mpd}
                onValueChange={setMpd}
              />
              <Select
                label="最小填报单位"
                options={[
                  { value: '15', label: '0.25 小时' },
                  { value: '30', label: '0.5 小时' },
                ]}
                value={step}
                onValueChange={setStep}
              />
            </div>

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

            <WhLine name="已登记" value={`${s.monthSummary.hours} h（${s.monthSummary.entryCount} 笔）`} />
            <WhLine name="核对范围" value={`${s.project.name} · ${s.monthSummary.memberCount} 人`} />
            <WhLine
              name="报表版本"
              value={`v${s.monthStatus.reportVersion}${locked && s.monthStatus.frozenMinutesPerDay ? ` · 冻结 ${fmtHours(s.monthStatus.frozenMinutesPerDay)} h/人天` : ''}`}
            />

            <p>
              {locked
                ? '本月已封存为只读状态。重新开放必须填写原因，原有封存版本和历史记录将保留。'
                : '封存后成员无法补录、更正或作废本月工时，并将锁定本月人天折算标准。请先核对未填日期。'}
            </p>

            {s.canSummary && (
              <Link
                icon={CalendarDays}
                onClick={() => {
                  setFilters({ month, projectId: s.project.id, version: '', personId: '', direction: '', workKind: '' })
                  onGoWh('wh-calendar')
                }}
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
                    v{h.reportVersion} · {h.action === 'lock' ? '封存' : '重开'} · {h.by} · {fmtHours(h.minutesPerDay)} h/天{h.reason ? ` · ${h.reason}` : ''}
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
