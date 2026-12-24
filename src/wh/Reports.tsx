import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Clock3, Download, History, LockKeyhole, RotateCcw, Settings2 } from 'lucide-react'
import { Select } from '../ui'
import { useDevflow } from '../client'
import { Btn, Empty, Link, Strip, Tool, Who, useTabPanel } from '../work/controls'
import {
  WH_DAYS,
  fmtHours,
  monthLabel,
  recentMonths,
  whGetEntries,
  whGetReport,
  type WhEntry,
  type WhReportResponse,
  type WorkKind,
} from './api'
import { WhBars, WhCard, WhDiff, WhDrillDialog, WhHead, WhMetrics } from './shared'

export interface WhReportFilters {
  month: string
  projectId: string // 'all' or project uuid
  version: string
  personId: string
  direction: string
  workKind: string
}

const REPORT_TABS = ['人员汇总', '工时日历', '需求投入', '项目与版本', '投入分析'] as const
const REPORT_PAGES = ['wh-people', 'wh-calendar', 'wh-requests', 'wh-versions', 'wh-analysis'] as const

export function WhReports({
  page,
  filters,
  setFilters,
  resetFilters,
  onGoWh,
}: {
  page: string
  filters: WhReportFilters
  setFilters: (patch: Partial<WhReportFilters>) => void
  resetFilters: () => void
  onGoWh: (page: string, arg?: string, targetProjectId?: string) => void
}) {
  const { user, project } = useDevflow()
  const [drill, setDrill] = useState<{ label: string; rows: WhEntry[]; historyByEntry?: Record<string, any[]>; loading?: boolean } | null>(null)
  const tabIndex = Math.max(0, REPORT_PAGES.indexOf(page as any))
  const panel = useTabPanel(tabIndex)

  const reportQuery = useQuery({
    queryKey: ['wh', 'report', user?.id, filters],
    queryFn: ({ signal }) =>
      whGetReport(
        {
          month: filters.month,
          projectId: filters.projectId,
          version: filters.version || undefined,
          personId: filters.personId || undefined,
          direction: filters.direction || undefined,
          workKind: filters.workKind || undefined,
        },
        signal,
      ),
  })

  const r = reportQuery.data

  async function openDrill(label: string, extra: Record<string, string | undefined>) {
    if (!r?.permissions.detail) return
    setDrill({ label, rows: [], loading: true })
    try {
      const res = await whGetEntries({
        month: filters.month,
        projectId: extra.projectId ?? filters.projectId,
        version: extra.version ?? (filters.version || undefined),
        personId: extra.personId ?? (filters.personId || undefined),
        direction: extra.direction ?? (filters.direction || undefined),
        workKind: extra.workKind ?? (filters.workKind || undefined),
        reqId: extra.reqId,
        dateFrom: extra.dateFrom,
        dateTo: extra.dateTo,
        includeHistory: '1',
      })
      let rows = res.entries
      if (extra.groupKinds) {
        const allow = new Set(extra.groupKinds.split(','))
        rows = rows.filter(e => allow.has(e.workKind))
      }
      if (extra.onlyUnattributed === '1') {
        rows = rows.filter(e => !e.reqId)
      }
      setDrill({ label, rows, historyByEntry: res.historyByEntry })
    } catch (e: any) {
      setDrill(null)
    }
  }

  function cellNum(minutes: number, label: string, extra: Record<string, string | undefined>) {
    if (minutes <= 0 && !extra.allowZero) return '—'
    const val = fmtHours(minutes)
    if (!r?.permissions.detail) return <span>{val}</span>
    return (
      <button type="button" className="whNum" onClick={() => void openDrill(label, extra)}>
        {val}
      </button>
    )
  }

  if (reportQuery.isLoading) {
    return <main className="workspace wh" data-wh={page}><div className="skeleton" role="status">正在汇总月度工时…</div></main>
  }

  if (reportQuery.error) {
    const err = reportQuery.error as any
    const denied = err.status === 403 || err.status === 404
    return (
      <main className="workspace wh" data-wh={page}>
        <WhHead title="工时统计" actions={<Btn icon={Clock3} onClick={() => onGoWh('wh-week')}>我的工时</Btn>} />
        <section className="panel">
          <Empty
            icon={denied ? LockKeyhole : undefined}
            title={denied ? '当前角色无权查看团队工时统计' : '工时统计暂时无法加载'}
            detail={err.message}
            action={denied ? '返回我的工时' : '重新加载'}
            onClick={() => (denied ? onGoWh('wh-week') : void reportQuery.refetch())}
          />
        </section>
      </main>
    )
  }

  if (!r) return null

  const months = [...new Set([filters.month, ...recentMonths(r.today.slice(0, 7), 12)])].sort().reverse()
  const scopeText = [
    filters.projectId === 'all' ? '' : r.filterOptions.projects.find(p => p.id === filters.projectId)?.name || '',
    filters.version,
    filters.personId ? r.filterOptions.people.find(p => p.id === filters.personId)?.name || '' : '',
    filters.direction,
    filters.workKind,
  ].filter(Boolean).join(' · ') || '全部授权范围'

  const filtered = scopeText !== '全部授权范围'

  return (
    <main className="workspace wh" data-wh={page}>
      <WhHead
        title="工时统计"
        actions={
          <>
            {r.permissions.log && <Btn icon={Clock3} onClick={() => onGoWh('wh-week')}>我的工时</Btn>}
            {r.permissions.admin && (
              <Tool label="工时规则与月度封存" icon={Settings2} onClick={() => onGoWh('wh-settings')} />
            )}
            {r.permissions.export && (
              <Btn
                variant="primary"
                icon={Download}
                disabled={!r.kpis.entryCount}
                onClick={() => onGoWh('wh-export', page)}
              >
                导出 Excel
              </Btn>
            )}
          </>
        }
      />

      <section className="panel inset">
        <Strip
          panelId={panel.id}
          labels={[...REPORT_TABS]}
          active={tabIndex}
          onChange={i => onGoWh(REPORT_PAGES[i])}
        />

        <div className="toolbar">
          <div className="compact pick" style={{ width: 150 }}>
            <Select
              label="统计月份"
              options={months.map(m => ({ value: m, label: monthLabel(m) }))}
              value={filters.month}
              onValueChange={month => setFilters({ month })}
            />
          </div>
          <div className="compact pick" style={{ width: 132 }}>
            <Select
              label="全部项目"
              options={[{ value: 'all', label: '全部项目' }, ...r.filterOptions.projects.map(p => ({ value: p.id, label: p.name }))]}
              value={filters.projectId}
              onValueChange={projectId => setFilters({ projectId, version: '', personId: '' })}
            />
          </div>
          <div className="compact pick" style={{ width: 118 }}>
            <Select
              label="全部版本"
              options={[{ value: '__all__', label: '全部版本' }, ...r.filterOptions.versions.map(v => ({ value: v, label: v }))]}
              value={filters.version || '__all__'}
              onValueChange={v => setFilters({ version: v === '__all__' ? '' : v })}
            />
          </div>
          <div className="compact pick" style={{ width: 118 }}>
            <Select
              label="全部人员"
              options={[{ value: '__all__', label: '全部人员' }, ...r.filterOptions.people.map(p => ({ value: p.id, label: p.name }))]}
              value={filters.personId || '__all__'}
              onValueChange={v => setFilters({ personId: v === '__all__' ? '' : v })}
            />
          </div>
          <div className="compact pick" style={{ width: 115 }}>
            <Select
              label="全部方向"
              options={[{ value: '__all__', label: '全部方向' }, ...r.filterOptions.directions.map(d => ({ value: d, label: d }))]}
              value={filters.direction || '__all__'}
              onValueChange={v => setFilters({ direction: v === '__all__' ? '' : v })}
            />
          </div>
          <div className="compact pick" style={{ width: 118 }}>
            <Select
              label="全部类型"
              options={[{ value: '__all__', label: '全部类型' }, ...r.filterOptions.kinds.map(k => ({ value: k, label: k }))]}
              value={filters.workKind || '__all__'}
              onValueChange={v => setFilters({ workKind: v === '__all__' ? '' : v })}
            />
          </div>
          {filtered && <Link icon={RotateCcw} onClick={resetFilters}>重置</Link>}
          <span className="grow" />
          <span className={'pill ' + (r.lockedAll ? 'gray' : r.lockedSome ? 'amber' : 'blue')}>
            {r.lockedAll ? '已封存' : r.lockedSome ? '部分封存' : '填报中'}
          </span>
        </div>

        <div {...panel}>
          {!r.kpis.entryCount && tabIndex !== 1 && !(tabIndex === 4 && r.analysis.agentRuns.totalRuns > 0) ? (
            <Empty
              title="当前范围没有工时"
              detail={filtered ? '请调整筛选条件，或切换到其他月份。' : '本月尚无已保存的研发工时记录。'}
              action={filtered ? '重置筛选' : r.permissions.log ? '登记工时' : undefined}
              onClick={filtered ? resetFilters : r.permissions.log ? () => onGoWh('wh-entry') : undefined}
            />
          ) : (
            <>
              <WhMetrics
                items={[
                  ['真人工时', `${r.kpis.totalHours} h`, `${r.kpis.totalDays} 人天`],
                  ['参与成员', `${r.kpis.memberCount} 人`, '按成员去重'],
                  ['涉及需求', `${r.kpis.reqCount} 项`, '不含日常维护和会议'],
                  ['修复与返工', `${r.kpis.reworkHours} h`, r.kpis.totalMinutes ? `占比 ${r.kpis.reworkPct.toFixed(1)}%` : '暂无占比'],
                ]}
              />

              {tabIndex === 2 && (
                <div className="whFoot row wrap">
                  <small>
                    当月按上方条件汇总。累计与偏差按整条需求的全部投入计算{r.requestRows.some(x => x.filterNarrowed) ? '（当前已按人员/方向/类型筛选，不以局部贡献计算整条需求偏差）' : ''}。
                  </small>
                  <span className="grow" />
                  <Link icon={History} onClick={() => onGoWh('wh-estimate')}>历史估时参考</Link>
                </div>
              )}

              {tabIndex === 0 && <PeopleView r={r} cellNum={cellNum} />}
              {tabIndex === 1 && <CalendarView r={r} cellNum={cellNum} />}
              {tabIndex === 2 && <RequestsView r={r} cellNum={cellNum} onOpenDetail={(reqId, projectId) => onGoWh('wh-detail', reqId, projectId)} onOpenUnattr={(projId) => void openDrill('非需求工作', { projectId: projId, onlyUnattributed: '1' })} />}
              {tabIndex === 3 && <VersionsView r={r} cellNum={cellNum} />}
              {tabIndex === 4 && (
                <AnalysisView
                  r={r}
                  onDrillKind={kind => void openDrill(`${monthLabel(r.month)} · ${kind}`, { workKind: kind })}
                  onOpenDetail={(reqId, projectId) => onGoWh('wh-detail', reqId, projectId)}
                />
              )}

              <div className="whFoot row wrap">
                <small>
                  {monthLabel(r.month)} · {scopeText} · {r.kpis.entryCount} 笔　每人天 {r.standardDailyHours} 小时
                  {!r.permissions.detail && '　·　当前角色仅查看汇总'}
                </small>
                <span className="grow" />
                <b>{r.kpis.totalHours} 小时　{r.kpis.totalDays} 人天</b>
                {r.permissions.detail && r.kpis.entryCount > 0 && (
                  <Link icon={ArrowRight} onClick={() => void openDrill(`${monthLabel(r.month)} · ${scopeText}`, {})}>
                    查看明细
                  </Link>
                )}
              </div>
            </>
          )}
        </div>
      </section>

      {drill && !drill.loading && (
        <WhDrillDialog
          label={drill.label}
          rows={drill.rows}
          historyByEntry={drill.historyByEntry}
          onClose={() => setDrill(null)}
          onOpenReq={reqId => {
            const matched = drill.rows.find(row => row.reqId === reqId)
            setDrill(null)
            onGoWh('wh-detail', reqId, matched?.projectId)
          }}
        />
      )}
    </main>
  )
}

type CellNumFn = (minutes: number, label: string, extra: Record<string, string | undefined>) => React.ReactNode

function PeopleView({ r, cellNum }: { r: WhReportResponse; cellNum: CellNumFn }) {
  return (
    <div className="tableScroll">
      <table className="data whNumbers">
        <thead>
          <tr>
            <th>成员</th>
            <th>方向</th>
            {r.activeKinds.map(k => <th key={k}>{k}</th>)}
            <th>总工时</th>
            <th>人天</th>
          </tr>
        </thead>
        <tbody>
          {r.peopleRows.map(p => (
            <tr key={p.principalId}>
              <td><Who name={p.personName} avatar /></td>
              <td>{p.direction}</td>
              {r.activeKinds.map(k => (
                <td key={k}>{cellNum(p.byKindMinutes[k] ?? 0, `${p.personName} · ${k}`, { personId: p.principalId, workKind: k })}</td>
              ))}
              <td className="blue">{cellNum(p.totalMinutes, `${p.personName} · 工时明细`, { personId: p.principalId })}</td>
              <td>{p.personDays}</td>
            </tr>
          ))}
          <tr className="whTotal">
            <td>合计</td>
            <td />
            {r.activeKinds.map(k => (
              <td key={k}>{cellNum(r.peopleTotalsByKind[k] ?? 0, `合计 · ${k}`, { workKind: k })}</td>
            ))}
            <td className="blue">{cellNum(r.kpis.totalMinutes, '合计 · 工时明细', {})}</td>
            <td>{r.kpis.totalDays}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function CalendarView({ r, cellNum }: { r: WhReportResponse; cellNum: CellNumFn }) {
  return (
    <>
      <div className="tableScroll">
        <table className="data whCalendar">
          <thead>
            <tr>
              <th>成员</th>
              {r.calendarDates.map(d => (
                <th key={d.date} className={d.isToday ? 'whToday' : d.isWeekend ? 'whRest' : ''}>
                  {d.day}
                  <small>{WH_DAYS[d.weekday - 1]}</small>
                </th>
              ))}
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            {r.calendarRows.map(row => (
              <tr key={row.principalId}>
                <td>{row.personName}</td>
                {row.cells.map(c => {
                  const dateMeta = r.calendarDates[c.day - 1]
                  const cls = c.overStandard ? 'whHigh' : dateMeta.isToday ? 'whToday' : dateMeta.isWeekend ? 'whRest' : ''
                  return (
                    <td key={c.date} className={cls}>
                      {c.status === 'filled' ? (
                        cellNum(c.minutes, `${row.personName} · ${c.date}`, { personId: row.principalId, dateFrom: c.date, dateTo: c.date })
                      ) : c.status === 'zero' ? (
                        cellNum(0, `${row.personName} · ${c.date}（确认无投入）`, { personId: row.principalId, dateFrom: c.date, dateTo: c.date, allowZero: '1' })
                      ) : c.status === 'future' ? (
                        ''
                      ) : c.status === 'weekend' ? (
                        '休'
                      ) : c.status === 'missing' ? (
                        <span className="orange">未填</span>
                      ) : (
                        '—'
                      )}
                    </td>
                  )
                })}
                <td><b>{row.totalHours}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="whFoot row wrap">
        <small>
          {r.hasCalendar
            ? '0 已确认无投入　·　休 休息日　·　未填 尚未登记　·　— 筛选内无记录'
            : '未配置工作日历，仅显示已登记事实　·　0 已确认无投入'}
        </small>
        <span className="grow" />
        <span className="orange">橙色数字超过 {r.standardDailyHours} 小时</span>
      </div>
    </>
  )
}

function RequestsView({
  r,
  cellNum,
  onOpenDetail,
  onOpenUnattr,
}: {
  r: WhReportResponse
  cellNum: CellNumFn
  onOpenDetail: (reqId: string, projectId: string) => void
  onOpenUnattr: (projectId: string) => void
}) {
  return (
    <div className="tableScroll">
      <table className="data whNumbers">
        <thead>
          <tr>
            <th>需求 / 工作事项</th>
            <th>版本</th>
            <th>参与人数</th>
            <th>当月工时</th>
            <th>累计工时</th>
            <th>预估工时</th>
            <th>累计偏差</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {r.requestRows.map(row => (
            <tr key={`${row.projectId}|${row.reqId}`}>
              <td>
                <button
                  type="button"
                  className="whSubject"
                  onClick={() => (row.reqId ? onOpenDetail(row.reqId, row.projectId) : onOpenUnattr(row.projectId))}
                >
                  <b>{row.title}</b>
                  <small>{row.reqId || '维护、评审与其他'}　·　{row.projectName}</small>
                </button>
              </td>
              <td>{row.versionName}</td>
              <td>{row.memberCount}</td>
              <td>
                {cellNum(row.monthMinutes, row.title, {
                  projectId: row.projectId,
                  ...(row.reqId ? { reqId: row.reqId } : { onlyUnattributed: '1' }),
                })}
              </td>
              <td>{row.cumulativeHours ?? '—'}</td>
              <td>{row.estimateHours === null ? '未估时' : row.estimateHours === 0 ? '0 h' : row.estimateHours}</td>
              <td>{row.reqId ? <WhDiff deviation={row.deviation} /> : '—'}</td>
              <td>
                {row.reqId ? (
                  <Link icon={ArrowRight} onClick={() => onOpenDetail(row.reqId, row.projectId)}>明细</Link>
                ) : r.permissions.detail ? (
                  <Link icon={ArrowRight} onClick={() => onOpenUnattr(row.projectId)}>明细</Link>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function VersionsView({ r, cellNum }: { r: WhReportResponse; cellNum: CellNumFn }) {
  return (
    <div className="tableScroll">
      <table className="data whNumbers">
        <thead>
          <tr>
            <th>项目</th>
            <th>版本</th>
            <th>需求数</th>
            <th>参与人数</th>
            <th>开发</th>
            <th>联调测试</th>
            <th>变更</th>
            <th>修复与返工</th>
            <th>其他投入</th>
            <th>合计（h）</th>
          </tr>
        </thead>
        <tbody>
          {r.versionRows.map(v => (
            <tr key={`${v.projectId}|${v.versionName}`}>
              <td>{v.projectName}</td>
              <td><b>{v.versionName}</b></td>
              <td>{v.reqCount}</td>
              <td>{v.memberCount}</td>
              <td>{cellNum(v.devMinutes, `${v.versionName} · 需求开发`, { projectId: v.projectId, version: v.versionName, workKind: '需求开发' })}</td>
              <td>{cellNum(v.testMinutes, `${v.versionName} · 联调测试`, { projectId: v.projectId, version: v.versionName, workKind: '联调测试' })}</td>
              <td>{cellNum(v.changeMinutes, `${v.versionName} · 需求变更`, { projectId: v.projectId, version: v.versionName, workKind: '需求变更' })}</td>
              <td>{cellNum(v.reworkMinutes, `${v.versionName} · 修复与返工`, { projectId: v.projectId, version: v.versionName, groupKinds: '缺陷修复,验收返工' })}</td>
              <td>{cellNum(v.otherMinutes, `${v.versionName} · 其他投入`, { projectId: v.projectId, version: v.versionName, groupKinds: '技术维护,人工复核,其他' })}</td>
              <td className="blue">{cellNum(v.totalMinutes, `${v.versionName} · 全部记录`, { projectId: v.projectId, version: v.versionName })}</td>
            </tr>
          ))}
          <tr className="whTotal">
            <td>合计（跨版本去重）</td>
            <td />
            <td>{r.versionTotal.reqCount}</td>
            <td>{r.versionTotal.memberCount}</td>
            <td>{cellNum(r.versionTotal.devMinutes, '合计 · 需求开发', { workKind: '需求开发' })}</td>
            <td>{cellNum(r.versionTotal.testMinutes, '合计 · 联调测试', { workKind: '联调测试' })}</td>
            <td>{cellNum(r.versionTotal.changeMinutes, '合计 · 需求变更', { workKind: '需求变更' })}</td>
            <td>{cellNum(r.versionTotal.reworkMinutes, '合计 · 修复与返工', { groupKinds: '缺陷修复,验收返工' })}</td>
            <td>{cellNum(r.versionTotal.otherMinutes, '合计 · 其他投入', { groupKinds: '技术维护,人工复核,其他' })}</td>
            <td className="blue">{cellNum(r.versionTotal.totalMinutes, '合计 · 全部记录', {})}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function AnalysisView({
  r,
  onDrillKind,
  onOpenDetail,
}: {
  r: WhReportResponse
  onDrillKind: (kind: WorkKind) => void
  onOpenDetail: (reqId: string, projectId: string) => void
}) {
  const { agentRuns } = r.analysis
  return (
    <div className="whPair whPad">
      <WhCard title="真人工时分布" more={<small>小时 / 占比</small>}>
        <WhBars bars={r.analysis.kindBars} onClickKind={r.permissions.detail ? onDrillKind : undefined} />
        {r.analysis.humanReviewMinutes > 0 && (
          <div className="whFoot row wrap">
            <small>
              其中人工复核 {r.analysis.humanReviewHours} h（{r.analysis.humanReviewWithRunCount} 笔关联运行），已计入真人工时总计且仅计一次。
            </small>
          </div>
        )}
      </WhCard>

      <WhCard title="外部 Agent 运行" more={<small>{agentRuns.totalRuns} 轮</small>}>
        {agentRuns.rows.length ? (
          <div className="tableScroll">
            <table className="data">
              <thead>
                <tr>
                  <th>需求 / 对象</th>
                  <th>执行端 / 运行</th>
                  <th>执行时长</th>
                  <th>费用</th>
                </tr>
              </thead>
              <tbody>
                {agentRuns.rows.map(run => (
                  <tr key={`${run.projectId}-${run.runId}-${run.round}`}>
                    <td>
                      {run.reqId ? (
                        <Link onClick={() => onOpenDetail(run.reqId, run.projectId)}>{run.reqId}</Link>
                      ) : (
                        run.workId || '—'
                      )}
                    </td>
                    <td>
                      <Who name={run.agent} />
                      <small>{run.runId} · 第 {run.round} 轮 · {run.state}{run.crossMonth ? ' · 跨月未摊派' : ''}</small>
                    </td>
                    <td>{run.durationMinutes === null ? '未知' : `${fmtHours(run.durationMinutes)} h`}</td>
                    <td>{run.cost === null || !run.costUnit ? '未回传' : `${run.cost} ${run.costUnit}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="无关联运行" detail="该范围暂无已关联的外部 Agent 执行记录。" />
        )}
        <div className="whPad whStack">
          <small>
            累计执行时长 {fmtHours(agentRuns.totalExecMinutes)} h · 并行自然历时 {fmtHours(agentRuns.wallMinutes)} h
            {agentRuns.costByUnit.length > 0 &&
              ' · 已回报费用 ' + agentRuns.costByUnit.map(c => `${c.total} ${c.unit}（${c.runs} 轮）`).join(' / ')}
            {agentRuns.missingCostRuns > 0 && ` · 未回传费用 ${agentRuns.missingCostRuns} 轮`}
          </small>
          <small>机器运行时长单列，不折算为真人工时；不同单位费用分组统计，缺失费用保留为未回传。</small>
        </div>
      </WhCard>
    </div>
  )
}
