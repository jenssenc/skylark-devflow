import {Section} from '../work/Section'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowLeft, ExternalLink, History, Plus, Save } from 'lucide-react'
import { Alert, Checkbox, Input, Segmented, Select } from '../ui'
import { useDevflow, usePageState } from '../client'
import { Btn, Count, Empty, Link, Who, options } from '../work/controls'
import { currentMonthStr, fmtNum, monthLabel, whGetReport, whMutate, type WhEntry } from './api'
import type { WhReportFilters } from './Reports'
import { WhBars, WhCard, WhDiff, WhDrillDialog, WhHead, WhLine, WhMetrics, WhRecordsTable } from './shared'

function useEffort(reqId: string, detailProjectId: string | undefined, filters: WhReportFilters, allTime: boolean) {
  const { user } = useDevflow()
  return useQuery({
    queryKey: ['wh', 'detail', user?.id, reqId, detailProjectId || '', filters, allTime],
    enabled: Boolean(reqId),
    queryFn: ({ signal }) => whGetReport({
      includeEntries: '0',
      month: filters.month,
      projectId: detailProjectId || filters.projectId,
      detailProjectId,
      version: filters.version || undefined,
      personId: filters.personId || undefined,
      direction: filters.direction || undefined,
      workKind: filters.workKind || undefined,
      reqId,
      allTime: allTime ? '1' : '0',
    }, signal),
  })
}

export function EffortSummary({ reqId }: { reqId: string }) {
  const { project } = useDevflow()
  const [allTime, setAllTime] = useState(true)
  const month = currentMonthStr()
  const query = useEffort(reqId, project?.id, {
    month, projectId: project!.id, version: '', personId: '', direction: '', workKind: '',
  }, allTime)
  const detail = query.data?.detail
  return <div className="whStack">
    <div className="whQuickTitle row wrap">
      <b>{reqId}　{detail?.title}</b>
      <Segmented label="投入范围" className="segments" options={options(['累计', '本月'])}
        value={allTime ? '累计' : '本月'} onValueChange={value => setAllTime(value === '累计')} />
    </div>
    {query.isLoading ? <div role="status">正在读取需求投入…</div>
      : query.error || !detail || detail.projectId !== project?.id || detail.reqId !== reqId ? (
        <div role="alert" className="row wrap">
          <span>{query.error?.message || '无法查看这条需求的投入，请核对当前项目和权限。'}</span>
          <Btn size="sm" onClick={() => void query.refetch()}>重试</Btn>
        </div>
      ) : <>
        <WhMetrics items={[
          [allTime ? '累计投入' : '本月投入', detail.scopeDays + ' 人天', (allTime ? '截至 ' : '') + monthLabel(month)],
          ['参与成员', detail.scopeMemberCount + ' 人'],
          ['预估工时', detail.estimateDays === null ? '未估时' : detail.estimateDays + ' 人天'],
          ['累计偏差', detail.estimateDays === null ? '—' : <WhDiff deviation={detail.deviation} />],
        ]} />
        {detail.scopeDays ? <>
          <div className="whPair">
            <WhCard title="投入构成" more={<small>人天 / 占比</small>}>
              <WhBars bars={detail.bars.filter(bar => bar.personDays > 0)} />
            </WhCard>
            <WhCard title="成员投入">
              <div className="whPad">{detail.members.map(member => (
                <WhLine key={member.principalId} name={<Who name={member.personName} avatar />} value={member.personDays + ' 人天'} />
              ))}</div>
            </WhCard>
          </div>
          {detail.canDetail ? <details className="whQuickRecords" key={String(allTime)}>
            <summary>逐笔记录 · {detail.entries.length} 笔</summary>
            <WhRecordsTable rows={detail.entries} historyByEntry={detail.historyByEntry} />
          </details> : <small>当前权限仅可查看汇总。</small>}
        </> : <small className="whQuickEmpty">{allTime ? '这条需求还没有工时记录' : '本月暂无工时记录'}</small>}
      </>}
  </div>
}

export function WhDetail({
  reqId,
  detailProjectId,
  filters,
  resetFilters,
  onGoWh,
  onOpenRequirement,
}: {
  reqId: string
  detailProjectId?: string
  filters: WhReportFilters
  resetFilters: () => void
  onGoWh: (page: string, arg?: string, targetProjectId?: string) => void
  onOpenRequirement: (reqId: string) => void
}) {
  const { project, back, origin, returnLabel } = useDevflow()
  const [allTime, setAllTime] = usePageState('wh.detail.allTime', true)
  const leave = () => { if (!back()) onGoWh('wh-requests') }
  const [drill, setDrill] = useState<{ label: string; rows: WhEntry[] } | null>(null)
  const query = useEffort(reqId, detailProjectId, filters, allTime)

  if (query.isLoading) {
    return <main className="workspace wh" data-wh="wh-detail"><div className="skeleton" role="status">正在读取需求投入…</div></main>
  }
  if (query.error || !query.data?.detail) {
    return (
      <main className="workspace wh" data-wh="wh-detail">
        <WhHead title="需求投入" />
        <section className="panel">
          <Empty
            title="无法读取该需求投入"
            detail={(query.error as Error)?.message || '请从需求投入表重新选择需求。'}
            action={returnLabel || '返回需求投入表'}
            onClick={leave}
          />
        </section>
      </main>
    )
  }

  const d = query.data.detail
  const monthNum = Number(filters.month.split('-')[1])
  const cumLabel = `截至 ${monthNum} 月末`
  const monLabel = `${monthNum} 月筛选结果`
  const activeFilterTags = [
    filters.version && `版本：${filters.version}`,
    filters.personId && `人员：${query.data.filterOptions.people.find(p => p.id === filters.personId)?.name || filters.personId}`,
    filters.direction && `方向：${filters.direction}`,
    filters.workKind && `类型：${filters.workKind}`,
  ].filter(Boolean) as string[]

  return (
    <main className="workspace wh" data-wh="wh-detail">
      <WhHead
        title="需求投入"
        actions={
          <>
            <Btn icon={ArrowLeft} onClick={leave}>{returnLabel || '返回需求投入表'}</Btn>
            {origin && origin.page !== 'wh-requests' && <Btn onClick={() => onGoWh('wh-requests')}>需求投入表</Btn>}
            <Btn icon={History} onClick={() => onGoWh('wh-estimate', d.reqId, d.projectId)}>历史估时</Btn>
            {query.data.permissions.log && d.projectId === project?.id && (
              <Btn variant="primary" icon={Plus} onClick={() => onGoWh('wh-entry', `requirement:${d.reqId}`)}>登记工时</Btn>
            )}
          </>
        }
      />

      <section className="panel inset">
        <div className="whHead row wrap">
          <b>{d.reqId}　{d.title}</b>
          <small>{d.projectName}</small>
          {d.projectId === project?.id && (
            <Link icon={ExternalLink} onClick={() => onOpenRequirement(d.reqId)}>查看需求详情</Link>
          )}
          <span className="grow" />
          <Segmented
            label="投入范围"
            className="segments"
            options={options([cumLabel, monLabel])}
            value={allTime ? cumLabel : monLabel}
            onValueChange={v => setAllTime(v === cumLabel)}
          />
        </div>
        {!allTime && activeFilterTags.length > 0 && (
          <div className="whFoot row wrap">
            <small>当前仅展示筛选条件内记录：{activeFilterTags.join(' · ')}</small>
            <span className="grow" />
            <Link onClick={resetFilters}>清除筛选</Link>
          </div>
        )}

        <WhMetrics
          items={[
            ['预估工时', d.estimateDays === null ? '未估时' : `${d.estimateDays} 人天`, d.estimateBasis || (d.estimateRevision ? `修订 ${d.estimateRevision}` : '尚未设置预估')],
            ['累计投入', `${d.cumulativeDays} 人天`, `截至 ${monthLabel(filters.month)}末`],
            ['累计偏差', <WhDiff key="diff" deviation={d.deviation} />, '按完整需求计算'],
            ['当前范围', `${d.scopeDays} 人天`, `${d.scopeMemberCount} 名参与者`],
          ]}
        />

        <div className="whPair whPad">
          <WhCard title="投入构成" more={<small>人天 / 占比</small>}>
            <WhBars
              bars={d.bars}
              onClickKind={
                d.canDetail
                  ? kind => setDrill({ label: `${d.reqId} · ${kind}`, rows: d.entries.filter(e => e.workKind === kind) })
                  : undefined
              }
            />
          </WhCard>

          <WhCard title="按成员核对">
            <div className="whPad">
              {d.members.length ? (
                <>
                  {d.members.map(m => (
                    <WhLine
                      key={m.principalId}
                      name={<Who name={m.personName} avatar />}
                      value={
                        d.canDetail ? (
                          <button
                            type="button"
                            className="whNum"
                            onClick={() => setDrill({ label: `${m.personName} · ${d.reqId}`, rows: d.entries.filter(e => e.principalId === m.principalId) })}
                          >
                            {m.personDays} 人天
                          </button>
                        ) : (
                          `${m.personDays} 人天`
                        )
                      }
                    />
                  ))}
                  <WhLine name="合计" value={`${d.scopeDays} 人天`} />
                </>
              ) : (
                <small>当前范围暂无成员投入。</small>
              )}
            </div>
          </WhCard>
        </div>
      </section>

      <WhCard title="逐笔记录" more={<Count n={d.entries.length} />}>
        {d.canDetail ? (
          <WhRecordsTable rows={d.entries} historyByEntry={d.historyByEntry} />
        ) : (
          <div className="whPad">
            <small>当前角色仅获汇总权限，未授权查看逐笔工时明细。</small>
          </div>
        )}
      </WhCard>

      {drill && (
        <WhDrillDialog
          label={drill.label}
          rows={drill.rows}
          historyByEntry={d.historyByEntry}
          onClose={() => setDrill(null)}
        />
      )}
    </main>
  )
}

export function WhEstimate({
  targetReqParam,
  detailProjectId,
  filters,
  onGoWh,
}: {
  targetReqParam?: string
  detailProjectId?: string
  filters: WhReportFilters
  onGoWh: (page: string, arg?: string, targetProjectId?: string) => void
}) {
  const { user, project, data: projectData, notify, back, returnLabel } = useDevflow()
  const leave = () => { if (!back()) onGoWh('wh-requests') }
  const backLabel = returnLabel || '返回需求投入表'
  const qc = useQueryClient()
  const targetProjId = detailProjectId || (filters.projectId !== 'all' ? filters.projectId : project?.id) || ''
  const reqId = targetReqParam || (targetProjId === project?.id ? projectData.requirements?.[0]?.id : '') || ''
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [days, setDays] = useState('')
  const [basis, setBasis] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const opRef = useRef(crypto.randomUUID())

  const query = useQuery({
    queryKey: ['wh', 'estimate', user?.id, targetProjId, reqId, filters.month],
    enabled: Boolean(targetProjId),
    queryFn: ({ signal }) =>
      whGetReport(
        {
          includeEntries: '0',
          month: filters.month,
          projectId: targetProjId,
          detailProjectId: targetProjId,
          targetReqId: reqId || '',
        },
        signal,
      ),
  })

  const est = query.data?.estimate

  // Sync checked samples & current estimate input whenever target changes
  useEffect(() => {
    if (!est) return
    setChecked(Object.fromEntries(est.samples.map(s => [s.key, s.recommended])))
    setDays(est.currentEstimate ? String(est.currentEstimate.personDays) : '')
    setBasis(est.currentEstimate?.basis || '')
    setErr('')
  }, [est?.targetProjectId, est?.targetReqId, est?.currentEstimate?.revision, est?.samples.length])

  const includedSamples = useMemo(
    () => (est?.samples ?? []).filter(s => checked[s.key]),
    [est?.samples, checked],
  )

  const stats = useMemo(() => {
    const totals = includedSamples.map(s => s.totalDays).sort((a, b) => a - b)
    if (!totals.length) return { median: null, min: null, max: null }
    const mid = Math.floor(totals.length / 2)
    const median = totals.length % 2 ? totals[mid] : fmtNum((totals[mid - 1] + totals[mid]) / 2)
    return { median, min: totals[0], max: totals[totals.length - 1] }
  }, [includedSamples])

  const personDays = Number(days.trim())
  const validDays = /^(?:\d+|\d*\.\d{1,2})$/.test(days.trim()) && personDays <= 1250

  async function saveEstimate() {
    if (!est || !reqId || !validDays || busy) return
    setBusy(true)
    setErr('')
    try {
      await whMutate(
        '/wh/estimates',
        {
          projectId: est.targetProjectId,
          operationId: opRef.current,
          reqId,
          personDays,
          basis: basis.trim() || (includedSamples.length ? `参考 ${includedSamples.map(s => s.reqId).join('、')} 中位数` : '人工评估'),
          samples: includedSamples.map(s => s.reqId),
          revision: est.currentEstimate?.revision ?? 0,
        },
        user?.id,
      )
      opRef.current = crypto.randomUUID()
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(`已保存 ${reqId} 预估工时 ${personDays} 人天`)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') opRef.current = crypto.randomUUID()
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const reqOptions = (est?.targets ?? []).map(r => ({
    value: r.id,
    label: `${r.id} · ${r.title}`,
  }))

  return (
    <main className="workspace wh" data-wh="wh-estimate">
      <WhHead
        title="历史估时参考"
        sub={est?.targetReqId ? `需求评估　/　${est.targetReqId} · ${est.targetReqTitle}` : '选择要评估的需求并参考同类历史投入'}
        actions={<Btn icon={ArrowLeft} onClick={leave}>{backLabel}</Btn>}
      />

      {reqOptions.length > 0 && (
        <div className="toolbar">
          <div className="compact pick" style={{ width: 320 }}>
            <Select
              label="评估需求"
              options={reqOptions}
              value={reqId}
              onValueChange={value => onGoWh('wh-estimate', value, targetProjId)}
            />
          </div>
          {est?.currentEstimate && (
            <small>
              当前已保存：{est.currentEstimate.personDays} 人天（修订 {est.currentEstimate.revision} · {est.currentEstimate.updatedByName}）
            </small>
          )}
        </div>
      )}

      {query.isLoading ? (
        <div className="skeleton" role="status">正在检索历史样本…</div>
      ) : query.error ? (
        <Empty title="无法读取历史估时样本" detail={(query.error as Error).message} action="重试" onClick={() => void query.refetch()} />
      ) : est ? (
        <div className="whSplit">
          <WhCard title="相似的已完成需求" more={<Count n={includedSamples.length} />}>
            {est.samples.length ? (
              <div className="tableScroll">
                <table className="data">
                  <thead>
                    <tr>
                      <th>纳入</th>
                      <th>需求</th>
                      <th>开发与联调</th>
                      <th>修复与返工</th>
                      <th>实际（人天）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {est.samples.map(s => (
                      <tr key={s.key}>
                        <td>
                          <Checkbox
                            aria-label={`纳入 ${s.reqId}`}
                            checked={Boolean(checked[s.key])}
                            onCheckedChange={v => setChecked(cur => ({ ...cur, [s.key]: v === true }))}
                          />
                        </td>
                        <td>
                          <b>{s.title}</b>
                          <small>{s.reqId} · {s.projectName} · {s.ends.join('、') || s.stage}</small>
                        </td>
                        <td>{s.devDays}</td>
                        <td>{s.reworkDays}</td>
                        <td><b>{s.totalDays}</b></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="whPad">
                <small>当前授权范围内暂无已验收且含实际工时的同类历史需求，可直接手动填写右侧预估工时。</small>
              </div>
            )}
            <div className="whPad whStack">
              <p>勾选范围相近的已完成需求。历史实际工时包含修复与返工，已剔除等待时长；仅作估算参考，不直接认定为 Agent 节省的工时。</p>
              {est.excluded.length > 0 && (
                <Section title={<>已排除的已完成需求 · {est.excluded.length}</>}>
                  <div className="fields">
                    {est.excluded.map(ex => (
                      <small key={`${ex.projectId}-${ex.reqId}`}>{ex.reqId} · {ex.title} — {ex.reason}</small>
                    ))}
                  </div>
                </Section>
              )}
            </div>
          </WhCard>

          <WhCard title="本次预估">
            <div className="whPad whStack">
              {err && <Alert tone="danger" title={err} />}
              <WhLine name="历史中位数" value={stats.median !== null ? `${stats.median} 人天` : '暂无样本'} />
              <WhLine name="实际范围" value={stats.min !== null ? `${stats.min} – ${stats.max} 人天` : '—'} />
              <Btn
                icon={ArrowDown}
                disabled={stats.median === null}
                onClick={() => { if (stats.median !== null) setDays(String(stats.median)) }}
              >
                带入中位数
              </Btn>
              <Input
                label="预估工时（人天，允许 0）"
                inputMode="decimal"
                placeholder="例如 3.25"
                value={days}
                error={days.trim() && !validDays ? '请输入 0 至 1250 人天，最多保留两位小数' : undefined}
                onChange={e => setDays(e.target.value)}
              />
              <Input
                label="估时依据"
                placeholder="记录变更或采样说明，保留历史修订"
                value={basis}
                onChange={e => setBasis(e.target.value)}
              />
              <small>估算由负责人确认保存，保留历次估时版本与依据，不会改动历史需求基线。</small>
              <Btn
                variant="primary"
                icon={Save}
                loading={busy}
                disabled={!reqId || !validDays}
                onClick={() => void saveEstimate()}
              >
                保存预估工时
              </Btn>
              {!!est.currentEstimate?.history?.length && (
                <Section title={<>估时历史修订 · {est.currentEstimate.history.length}</>}>
                  <div className="fields">
                    {est.currentEstimate.history.map(h => (
                      <small key={h.revision}>
                        r{h.revision} · {h.personDays} 人天 · {h.by} · {h.basis || '—'}
                      </small>
                    ))}
                  </div>
                </Section>
              )}
            </div>
          </WhCard>
        </div>
      ) : null}
    </main>
  )
}
