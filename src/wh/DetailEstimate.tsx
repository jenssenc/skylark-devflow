import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowLeft, ExternalLink, History, Plus, Save } from 'lucide-react'
import { Alert, Checkbox, Input, Segmented, Select } from '../ui'
import { useDevflow } from '../client'
import { Btn, Count, Empty, Link, Who, options } from '../work/controls'
import { fmtHours, fmtNum, monthLabel, whGetReport, whMutate, type WhEntry } from './api'
import type { WhReportFilters } from './Reports'
import { WhBars, WhCard, WhDiff, WhDrillDialog, WhHead, WhLine, WhMetrics, WhRecordsTable } from './shared'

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
  const { user, project } = useDevflow()
  const [allTime, setAllTime] = useState(true)
  const [drill, setDrill] = useState<{ label: string; rows: WhEntry[] } | null>(null)

  const query = useQuery({
    queryKey: ['wh', 'detail', user?.id, reqId, detailProjectId || '', filters, allTime],
    enabled: Boolean(reqId),
    queryFn: ({ signal }) =>
      whGetReport(
        {
          month: filters.month,
          projectId: filters.projectId,
          detailProjectId,
          version: filters.version || undefined,
          personId: filters.personId || undefined,
          direction: filters.direction || undefined,
          workKind: filters.workKind || undefined,
          reqId,
          allTime: allTime ? '1' : '0',
        },
        signal,
      ),
  })

  if (query.isLoading) {
    return <main className="workspace wh" data-wh="wh-detail"><div className="skeleton" role="status">正在读取需求投入…</div></main>
  }
  if (query.error || !query.data?.detail) {
    return (
      <main className="workspace wh" data-wh="wh-detail">
        <WhHead title="需求投入" actions={<Btn icon={ArrowLeft} onClick={() => onGoWh('wh-requests')}>需求投入表</Btn>} />
        <section className="panel">
          <Empty
            title="无法读取该需求投入"
            detail={(query.error as Error)?.message || '请从需求投入表重新选择需求。'}
            action="返回需求投入表"
            onClick={() => onGoWh('wh-requests')}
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
            <Btn icon={ArrowLeft} onClick={() => onGoWh('wh-requests')}>需求投入表</Btn>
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
            ['预估工时', d.estimateHours === null ? '未估时' : `${d.estimateHours} h`, d.estimateBasis || (d.estimateRevision ? `修订 ${d.estimateRevision}` : '尚未设置预估')],
            ['累计投入', `${d.cumulativeHours} h`, `${d.cumulativeDays} 人天（截至 ${monthLabel(filters.month)}末）`],
            ['累计偏差', <WhDiff key="diff" deviation={d.deviation} />, '按完整需求计算'],
            ['当前范围', `${d.scopeHours} h`, `${d.scopeMemberCount} 名参与者`],
          ]}
        />

        <div className="whPair whPad">
          <WhCard title="投入构成" more={<small>小时 / 占比</small>}>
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
                            {m.hours} h
                          </button>
                        ) : (
                          `${m.hours} h`
                        )
                      }
                    />
                  ))}
                  <WhLine name="合计" value={`${d.scopeHours} h`} />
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
  const { user, project, data: projectData, notify } = useDevflow()
  const qc = useQueryClient()
  const [reqId, setReqId] = useState(targetReqParam || projectData.requirements?.[0]?.id || '')
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [hours, setHours] = useState('')
  const [basis, setBasis] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const opRef = useRef(crypto.randomUUID())

  useEffect(() => {
    if (targetReqParam) setReqId(targetReqParam)
    else if (!reqId && projectData.requirements?.[0]?.id) setReqId(projectData.requirements[0].id)
  }, [targetReqParam, projectData.requirements, reqId])

  const targetProjId = detailProjectId || (filters.projectId !== 'all' ? filters.projectId : project?.id) || ''
  const query = useQuery({
    queryKey: ['wh', 'estimate', user?.id, targetProjId, reqId, filters.month],
    enabled: Boolean(targetProjId),
    queryFn: ({ signal }) =>
      whGetReport(
        {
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
    setHours(est.currentEstimate ? String(est.currentEstimate.hours) : '')
    setBasis(est.currentEstimate?.basis || '')
    setErr('')
  }, [est?.targetReqId, est?.currentEstimate?.revision, est?.samples.length])

  const includedSamples = useMemo(
    () => (est?.samples ?? []).filter(s => checked[s.key]),
    [est?.samples, checked],
  )

  const stats = useMemo(() => {
    const mins = includedSamples.map(s => s.totalMinutes).sort((a, b) => a - b)
    if (!mins.length) return { medianHours: null, minHours: null, maxHours: null }
    const mid = Math.floor(mins.length / 2)
    const medMin = mins.length % 2 ? mins[mid] : (mins[mid - 1] + mins[mid]) / 2
    return {
      medianHours: fmtNum(medMin / 60),
      minHours: fmtHours(mins[0]),
      maxHours: fmtHours(mins[mins.length - 1]),
    }
  }, [includedSamples])

  const parsedNum = hours.trim() === '' ? NaN : Number(hours.trim())
  const validHours = hours.trim() !== '' && /^\d+(\.\d{1,2})?$/.test(hours.trim()) && Number.isFinite(parsedNum) && parsedNum >= 0 && parsedNum <= 10000

  async function saveEstimate() {
    if (!est || !reqId || !validHours || busy) return
    setBusy(true)
    setErr('')
    try {
      const minutes = Math.round(parsedNum * 60)
      await whMutate(
        '/wh/estimates',
        {
          projectId: est.targetProjectId,
          operationId: opRef.current,
          reqId,
          minutes,
          basis: basis.trim() || (includedSamples.length ? `参考 ${includedSamples.map(s => s.reqId).join('、')} 中位数` : '人工评估'),
          samples: includedSamples.map(s => s.reqId),
          revision: est.currentEstimate?.revision ?? 0,
        },
        user?.id,
      )
      opRef.current = crypto.randomUUID()
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(`已保存 ${reqId} 预估工时 ${fmtHours(minutes)} 小时`)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') opRef.current = crypto.randomUUID()
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const baseReqOptions = (projectData.requirements || []).map(r => ({
    value: r.id,
    label: `${r.id} · ${r.title}`,
  }))
  const reqOptions = est?.targetReqId && !baseReqOptions.some(o => o.value === est.targetReqId)
    ? [{ value: est.targetReqId, label: `${est.targetReqId} · ${est.targetReqTitle}` }, ...baseReqOptions]
    : baseReqOptions

  return (
    <main className="workspace wh" data-wh="wh-estimate">
      <WhHead
        title="历史估时参考"
        sub={est?.targetReqId ? `需求评估　/　${est.targetReqId} · ${est.targetReqTitle}` : '选择要评估的需求并参考同类历史投入'}
        actions={<Btn icon={ArrowLeft} onClick={() => onGoWh('wh-requests')}>返回需求投入</Btn>}
      />

      {reqOptions.length > 0 && (
        <div className="toolbar">
          <div className="compact pick" style={{ width: 320 }}>
            <Select
              label="评估需求"
              options={reqOptions}
              value={reqId}
              onValueChange={setReqId}
            />
          </div>
          {est?.currentEstimate && (
            <small>
              当前已保存：{est.currentEstimate.hours} h（修订 {est.currentEstimate.revision} · {est.currentEstimate.updatedByName}）
            </small>
          )}
        </div>
      )}

      {query.isLoading ? (
        <div className="skeleton" role="status">正在检索历史样本…</div>
      ) : query.error ? (
        <Empty title="无法读取历史估时样本" detail={(query.error as Error).message} action="返回需求投入" onClick={() => onGoWh('wh-requests')} />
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
                      <th>实际（h）</th>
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
                        <td>{s.devHours}</td>
                        <td>{s.reworkHours}</td>
                        <td><b>{s.totalHours}</b></td>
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
                <details className="work-more">
                  <summary>已排除的已完成需求 · {est.excluded.length}</summary>
                  <div className="fields">
                    {est.excluded.map(ex => (
                      <small key={`${ex.projectId}-${ex.reqId}`}>{ex.reqId} · {ex.title} — {ex.reason}</small>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </WhCard>

          <WhCard title="本次预估">
            <div className="whPad whStack">
              {err && <Alert tone="danger" title={err} />}
              <WhLine name="历史中位数" value={stats.medianHours !== null ? `${stats.medianHours} h` : '暂无样本'} />
              <WhLine name="实际范围" value={stats.minHours !== null ? `${stats.minHours} – ${stats.maxHours} h` : '—'} />
              <Btn
                icon={ArrowDown}
                disabled={stats.medianHours === null}
                onClick={() => { if (stats.medianHours !== null) setHours(String(stats.medianHours)) }}
              >
                带入中位数
              </Btn>
              <Input
                label="预估工时（小时，允许 0）"
                inputMode="decimal"
                placeholder="例如 24"
                value={hours}
                onChange={e => setHours(e.target.value)}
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
                disabled={!reqId || !validHours}
                onClick={() => void saveEstimate()}
              >
                保存预估工时
              </Btn>
              {!!est.currentEstimate?.history?.length && (
                <details className="work-more">
                  <summary>估时历史修订 · {est.currentEstimate.history.length}</summary>
                  <div className="fields">
                    {est.currentEstimate.history.map(h => (
                      <small key={h.revision}>
                        r{h.revision} · {fmtHours(h.minutes)} h · {h.by} · {h.basis || '—'}
                      </small>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </WhCard>
        </div>
      ) : null}
    </main>
  )
}
