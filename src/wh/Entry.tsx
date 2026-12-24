import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, LockKeyhole } from 'lucide-react'
import { Alert, Input, Select, Textarea } from '../ui'
import { useDevflow } from '../client'
import { Btn, Count, Empty, Fact, Link, Who, options } from '../work/controls'
import {
  WH_ALL_KINDS,
  effectiveStepMinutes,
  fmtHours,
  parseHoursInput,
  whGetEntries,
  whGetWeek,
  whMutate,
  type WhCatalogItem,
  type WhEntry,
  type WorkKind,
} from './api'
import { WhCard, WhDrillDialog, WhHead, WhLine, WhTitle } from './shared'

export function WhEntry({
  preset,
  onGoWh,
}: {
  preset?: string
  onGoWh: (page: string, arg?: string) => void
}) {
  const { project, user, notify, data: projectData } = useDevflow()
  const qc = useQueryClient()
  const [date, setDate] = useState('')
  const [selectedKey, setSelectedKey] = useState('')
  const [workKind, setWorkKind] = useState<WorkKind>('需求开发')
  const [hours, setHours] = useState('')
  const [note, setNote] = useState('')
  const [direction, setDirection] = useState('')
  const [runId, setRunId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manageDialog, setManageDialog] = useState<{ rows: WhEntry[]; historyByEntry?: Record<string, any[]> } | null>(null)
  const opRef = useRef(crypto.randomUUID())
  const lastPresetRef = useRef<string | undefined>(undefined)

  const weekQuery = useQuery({
    queryKey: ['wh', 'entry', user?.id, project?.id, date || 'today'],
    enabled: Boolean(project?.id),
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: date || undefined }, signal),
  })
  const w = weekQuery.data

  // Initialize date & target item from preset once loaded or when preset changes
  useEffect(() => {
    if (!w) return
    if (!date) setDate(w.today)
    const presetChanged = lastPresetRef.current !== preset
    if ((presetChanged || !selectedKey) && w.catalog.length) {
      lastPresetRef.current = preset
      let picked: WhCatalogItem | undefined
      let presetKind: WorkKind | undefined
      if (preset) {
        const parts = preset.split(':')
        if (parts.length >= 2) {
          picked = w.catalog.find(c => c.targetKind === parts[0] && c.targetId === parts[1])
          if (parts[2] && (WH_ALL_KINDS as readonly string[]).includes(parts[2])) presetKind = parts[2] as WorkKind
        } else {
          picked = w.catalog.find(c => c.targetId === preset || c.reqId === preset)
        }
      }
      picked ??= w.catalog[0]
      if (picked) {
        setSelectedKey(`${picked.targetKind}:${picked.targetId}`)
        setWorkKind(presetKind ?? picked.defaultKind)
        setNote(picked.targetTitle)
        setDirection(picked.direction)
      }
    }
  }, [w, preset, date, selectedKey])

  const selectedItem = useMemo(
    () => w?.catalog.find(c => `${c.targetKind}:${c.targetId}` === selectedKey) ?? w?.catalog[0],
    [w, selectedKey],
  )

  const activeDate = date || w?.today || ''
  const activeMonth = activeDate.slice(0, 7)
  const activeMonthRow = activeMonth ? w?.months?.[activeMonth] : undefined
  const monthLocked = Boolean(activeMonthRow?.locked)
  const stepMinutes = w ? effectiveStepMinutes(w.rule, activeMonthRow, activeMonth) : 15
  const dateSynced = Boolean(w && (!date || w.anchorDate === activeDate))

  const priorEntries = useMemo(
    () => (dateSynced ? (w?.dayEntries ?? []).filter(e => selectedItem && e.targetKind === selectedItem.targetKind && e.targetId === selectedItem.targetId) : []),
    [dateSynced, w?.dayEntries, selectedItem],
  )
  const priorMinutes = priorEntries.reduce((s, e) => s + e.minutes, 0)
  const dayTotalMinutes = dateSynced ? (w?.dayEntries ?? []).reduce((s, e) => s + e.minutes, 0) : 0

  const parsed = hours.trim() ? parseHoursInput(hours, stepMinutes) : { valid: false, minutes: 0, error: '' }
  const isFuture = Boolean(w && activeDate > w.today)
  const exceeds24 = parsed.valid && dayTotalMinutes + parsed.minutes > 1440
  const canSubmit = Boolean(w && dateSynced && !weekQuery.isFetching && selectedItem && !monthLocked && !isFuture && parsed.valid && !exceeds24 && !busy)

  const catalogOptions = useMemo(
    () => (w?.catalog ?? []).map(c => ({ value: `${c.targetKind}:${c.targetId}`, label: `${c.targetId} · ${c.targetTitle}` })),
    [w?.catalog],
  )

  async function save() {
    if (!w || !selectedItem || !canSubmit) return
    setBusy(true)
    setError('')
    try {
      await whMutate(
        '/wh/entries',
        {
          action: 'create',
          projectId: w.project.id,
          operationId: opRef.current,
          workDate: activeDate,
          targetKind: selectedItem.targetKind,
          targetId: selectedItem.targetId,
          workKind,
          minutes: parsed.minutes,
          note: note.trim() || undefined,
          direction: direction.trim() || undefined,
          runId: runId.trim() || undefined,
        },
        user?.id,
      )
      opRef.current = crypto.randomUUID()
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(`已登记 ${fmtHours(parsed.minutes)} 小时`)
      onGoWh('wh-week', activeDate)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') opRef.current = crypto.randomUUID()
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (weekQuery.isLoading) {
    return <main className="workspace wh" data-wh="wh-entry"><div className="skeleton" role="status">正在加载登记表单…</div></main>
  }
  if (weekQuery.error || !w) {
    return <main className="workspace wh" data-wh="wh-entry"><Empty title="无法打开登记工时" detail={(weekQuery.error as Error)?.message} action="返回周表" onClick={() => onGoWh('wh-week')} /></main>
  }

  const runs = (projectData.runs || []).filter(r => !selectedItem?.reqId || r.workId === selectedItem.targetId || r.workId === selectedItem.reqId)

  return (
    <main className="workspace wh" data-wh="wh-entry">
      {monthLocked && (
        <div className="row wrap">
          <LockKeyhole size={15} />
          <span>{activeMonth} 已封存，无法新增工时记录。</span>
          {w.permissions.admin && <Link onClick={() => onGoWh('wh-settings')}>查看规则</Link>}
        </div>
      )}
      <WhHead title="登记工时" actions={<Btn icon={ArrowLeft} onClick={() => onGoWh('wh-week')}>返回周表</Btn>} />

      <div className="whSplit">
        <WhCard title="本次投入" more={<span className="pill blue">{workKind}</span>}>
          <div className="whPad whStack">
            {error && <Alert tone="danger" title={error} />}
            <div className="whPair">
              <Select
                label="工作事项"
                options={catalogOptions}
                value={selectedKey}
                onValueChange={val => {
                  setSelectedKey(val)
                  const next = w.catalog.find(c => `${c.targetKind}:${c.targetId}` === val)
                  if (next) {
                    setWorkKind(next.defaultKind)
                    setNote(next.targetTitle)
                    setDirection(next.direction)
                  }
                }}
              />
              <Select
                label="工作类型"
                options={options([...WH_ALL_KINDS])}
                value={workKind}
                onValueChange={v => setWorkKind(v as WorkKind)}
              />
            </div>

            <div className="whPair">
              <Input
                label="工作日期"
                type="date"
                max={w.today}
                value={activeDate}
                onChange={e => setDate(e.target.value)}
              />
              <Input
                label="本次新增（小时）"
                inputMode="decimal"
                placeholder={`按 ${fmtHours(stepMinutes)} 小时递增`}
                value={hours}
                onChange={e => { setHours(e.target.value); setError('') }}
              />
            </div>

            <div className="row wrap">
              <small>快捷填写</small>
              {[0.5, 1, 2, 4, 8, 0].map(n => (
                <Btn
                  key={n}
                  size="sm"
                  className={hours.trim() === String(n) ? 'chosen' : ''}
                  onClick={() => { setHours(String(n)); setError('') }}
                >
                  {n === 0 ? '0 h（确认无投入）' : `${n} h`}
                </Btn>
              ))}
            </div>

            <Textarea
              label="工作说明"
              rows={3}
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="可沿用交付说明，仅记录实际投入内容"
            />

            <details className="work-more">
              <summary>方向与关联运行（可选）</summary>
              <div className="fields">
                <div className="whPair">
                  <Input label="方向" value={direction} onChange={e => setDirection(e.target.value)} placeholder="前端 / 后端 / 数据 / 测试 / 产品" />
                  {runs.length > 0 ? (
                    <Select
                      label="关联 Agent 运行（人工复核可选）"
                      options={[{ value: '__none__', label: '不关联' }, ...runs.map(r => ({ value: r.id, label: `${r.id} · ${r.agent} · ${r.workId}` }))]}
                      value={runId || '__none__'}
                      onValueChange={v => setRunId(v === '__none__' ? '' : v)}
                    />
                  ) : (
                    <Input label="关联运行编号" value={runId} onChange={e => setRunId(e.target.value)} placeholder="如 RUN-..." />
                  )}
                </div>
              </div>
            </details>

            <small>可沿用交付说明。仅登记实际投入，等待时间不用填写；0 h 用于记录已确认当日无投入。</small>

            {isFuture && <p className="red">不能登记未来日期的实际工时，请放入预计工时。</p>}
            {!isFuture && hours.trim() && !parsed.valid && <p className="red">{parsed.error}</p>}
            {exceeds24 && <p className="red">当天总计不能超过 24 小时（本项日期当前已记 {fmtHours(dayTotalMinutes)} h）。</p>}

            <div className="row wrap">
              <span>
                当天此项　{fmtHours(priorMinutes)} h　→　<b>{parsed.valid && !exceeds24 ? `${fmtHours(priorMinutes + parsed.minutes)} h` : '—'}</b>
              </span>
              <span className="grow" />
              <Btn onClick={() => onGoWh('wh-week')}>取消</Btn>
              <Btn variant="primary" icon={Check} loading={busy} disabled={!canSubmit} onClick={() => void save()}>
                确认登记
              </Btn>
            </div>
          </div>
        </WhCard>

        <div className="whStack">
          {selectedItem && (
            <WhCard title="所属事项">
              <div className="whPad whStack">
                <WhTitle id={selectedItem.targetId} title={selectedItem.targetTitle} kind={workKind} project={selectedItem.projectName} />
                <Fact label="所属需求">
                  {selectedItem.reqId ? (
                    w.permissions.summary ? (
                      <Link onClick={() => onGoWh('wh-detail', selectedItem.reqId)}>
                        {selectedItem.reqId} · {selectedItem.reqTitle}
                      </Link>
                    ) : (
                      <span>{selectedItem.reqId} · {selectedItem.reqTitle}</span>
                    )
                  ) : (
                    '非需求工作'
                  )}
                </Fact>
                <Fact label="登记人员"><Who name={w.actor.name} avatar /></Fact>
                <Fact label="版本">{selectedItem.versionName}</Fact>
              </div>
            </WhCard>
          )}

          <WhCard
            title="当天已登记"
            more={
              <div className="row">
                <Count n={priorEntries.length} />
                {priorEntries.length > 0 && !monthLocked && (
                  <Link
                    onClick={async () => {
                      setManageDialog({ rows: priorEntries })
                      try {
                        const res = await whGetEntries({
                          projectId: w.project.id,
                          mine: '1',
                          dateFrom: activeDate,
                          dateTo: activeDate,
                          includeHistory: '1',
                        })
                        const ids = new Set(priorEntries.map(e => e.id))
                        setManageDialog({ rows: res.entries.filter(e => ids.has(e.id)), historyByEntry: res.historyByEntry })
                      } catch { /* keep initial rows */ }
                    }}
                  >
                    更正
                  </Link>
                )}
              </div>
            }
          >
            <div className="whPad">
              {priorEntries.length ? (
                priorEntries.map(row => (
                  <WhLine
                    key={row.id}
                    name={
                      <>
                        {row.note}
                        <small>{row.workKind} · {row.id}</small>
                      </>
                    }
                    value={`${row.hours} h`}
                  />
                ))
              ) : (
                <small>这天还没有登记此项。</small>
              )}
            </div>
          </WhCard>
        </div>
      </div>

      {manageDialog && (
        <WhDrillDialog
          label={`${activeDate} · ${selectedItem?.targetId || ''} 已登记记录`}
          rows={manageDialog.rows}
          historyByEntry={manageDialog.historyByEntry}
          editable={!monthLocked}
          stepMinutes={stepMinutes}
          userId={user?.id}
          onClose={() => setManageDialog(null)}
          onChanged={() => { setManageDialog(null); void qc.invalidateQueries({ queryKey: ['wh'] }) }}
        />
      )}
    </main>
  )
}

export function WhDraft({ onGoWh }: { onGoWh: (page: string, arg?: string) => void }) {
  const { project, user, notify } = useDevflow()
  const qc = useQueryClient()
  const [date, setDate] = useState('')
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [ignored, setIgnored] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manageDialog, setManageDialog] = useState<{ rows: WhEntry[]; historyByEntry?: Record<string, any[]> } | null>(null)
  const opRef = useRef(crypto.randomUUID())
  const lastPresetRef = useRef<string | undefined>(undefined)

  const weekQuery = useQuery({
    queryKey: ['wh', 'draft', user?.id, project?.id, date || 'today'],
    enabled: Boolean(project?.id),
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: date || undefined }, signal),
  })
  const w = weekQuery.data
  const activeDate = date || w?.today || ''
  const skipStorageKey = w ? `devflow.wh.skip.${w.project.id}.${w.actor.id}.${activeDate}` : ''

  useEffect(() => {
    if (!skipStorageKey) return
    try {
      const saved: string[] = JSON.parse(localStorage.getItem(skipStorageKey) || '[]')
      setIgnored(Object.fromEntries(saved.map(k => [k, true])))
    } catch { setIgnored({}) }
  }, [skipStorageKey])

  function ignoreItem(key: string) {
    const next = { ...ignored, [key]: true }
    setIgnored(next)
    setInputs(cur => { const copy = { ...cur }; delete copy[key]; return copy })
    try { localStorage.setItem(skipStorageKey, JSON.stringify(Object.keys(next).filter(k => next[k]))) } catch {}
  }

  function restoreItem(key: string) {
    const next = { ...ignored }
    delete next[key]
    setIgnored(next)
    try { localStorage.setItem(skipStorageKey, JSON.stringify(Object.keys(next).filter(k => next[k]))) } catch {}
  }

  if (weekQuery.isLoading) {
    return <main className="workspace wh" data-wh="wh-draft"><div className="skeleton" role="status">正在汇总当日活动…</div></main>
  }
  if (weekQuery.error || !w) {
    return <main className="workspace wh" data-wh="wh-draft"><Empty title="无法读取工作记录" detail={(weekQuery.error as Error)?.message} action="返回周表" onClick={() => onGoWh('wh-week')} /></main>
  }

  const activeMonth = activeDate.slice(0, 7)
  const activeMonthRow = w.months?.[activeMonth]
  const locked = Boolean(activeMonthRow?.locked)
  const stepMinutes = effectiveStepMinutes(w.rule, activeMonthRow, activeMonth)
  const dayLoggedMin = w.dayEntries.reduce((s, e) => s + e.minutes, 0)
  const todo = w.suggestions.filter(s => !ignored[s.key])

  let addedMinutes = 0
  let invalid = false
  const validItems: Array<{
    mode: 'create'
    workDate: string
    targetKind: any
    targetId: string
    workKind: WorkKind
    minutes: number
    note: string
    sourceRef: string
  }> = []

  for (const s of todo) {
    const raw = (inputs[s.key] || '').trim()
    if (!raw) continue
    const parsed = parseHoursInput(raw, stepMinutes)
    if (!parsed.valid || parsed.minutes <= 0) {
      invalid = true
    } else {
      addedMinutes += parsed.minutes
      validItems.push({
        mode: 'create',
        workDate: activeDate,
        targetKind: s.targetKind,
        targetId: s.targetId,
        workKind: s.workKind,
        minutes: parsed.minutes,
        note: s.note,
        sourceRef: s.sourceRef,
      })
    }
  }
  if (dayLoggedMin + addedMinutes > 1440) invalid = true

  async function confirmBatch() {
    if (!w || invalid || !validItems.length || locked || busy) return
    setBusy(true)
    setError('')
    try {
      await whMutate(
        '/wh/entries',
        { action: 'batch', projectId: w.project.id, operationId: opRef.current, items: validItems },
        user?.id,
      )
      opRef.current = crypto.randomUUID()
      setInputs({})
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(`本次补录 ${fmtHours(addedMinutes)} 小时`)
      onGoWh('wh-week', activeDate)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') opRef.current = crypto.randomUUID()
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="workspace wh" data-wh="wh-draft">
      {locked && (
        <div className="row wrap">
          <LockKeyhole size={15} />
          <span>{activeMonth} 已封存，无法补录工时。</span>
        </div>
      )}
      <WhHead
        title="核对工作记录"
        sub={`${activeDate}　·　${w.actor.name}`}
        actions={
          <>
            <div className="compact pick" style={{ width: 152 }}>
              <Input
                label="核对日期"
                type="date"
                max={w.today}
                value={activeDate}
                onChange={e => { setDate(e.target.value); setInputs({}) }}
              />
            </div>
            <Btn icon={ArrowLeft} onClick={() => onGoWh('wh-week')}>返回周表</Btn>
          </>
        }
      />

      <WhCard title="当日待核对" more={<Count n={todo.length} />}>
        <div className="whPad whStack">
          <p>以下事项来自领取、提交、联调、修复与维护记录。事件与草稿不计入总工时，只有本人填写并确认后才会入账。</p>
          {error && <Alert tone="danger" title={error} />}
          {w.suggestions.length ? (
            w.suggestions.map(s => (
              <div key={s.key} className="whDraft">
                <div>
                  <b>{s.time}</b>
                  <small>{s.event}</small>
                </div>
                <div>
                  <WhTitle id={s.targetId} title={s.targetTitle} kind={s.workKind} project={w.project.name} />
                  <small>{s.note}</small>
                </div>
                <span>已填 {fmtHours(s.loggedMinutes)} h</span>
                {ignored[s.key] ? (
                  <div className="row">
                    <span className="pill gray">已忽略</span>
                    <Link onClick={() => restoreItem(s.key)}>恢复</Link>
                  </div>
                ) : (
                  <div className="row">
                    <input
                      className="whBox"
                      inputMode="decimal"
                      disabled={locked}
                      placeholder="新增小时"
                      aria-label={`${s.targetId} 新增工时`}
                      value={inputs[s.key] ?? ''}
                      onChange={e => setInputs(cur => ({ ...cur, [s.key]: e.target.value }))}
                    />
                    <Link onClick={() => ignoreItem(s.key)}>忽略</Link>
                  </div>
                )}
              </div>
            ))
          ) : (
            <Empty title="当日暂无待核对活动" detail="可以直接前往「登记工时」或周表填报。" action="登记工时" onClick={() => onGoWh('wh-entry')} />
          )}

          {invalid && <p className="red">请按 {fmtHours(stepMinutes)} 小时递增填写正数，且当日总工时不能超过 24 小时。</p>}
          <div className="row wrap">
            <span>
              已填 {fmtHours(dayLoggedMin)} h　·　新增 {invalid ? '—' : fmtHours(addedMinutes)} h
            </span>
            <span className="grow" />
            <Btn
              variant="primary"
              icon={Check}
              loading={busy}
              disabled={invalid || !validItems.length || locked}
              onClick={() => void confirmBatch()}
            >
              确认补录
            </Btn>
          </div>
        </div>
      </WhCard>
    </main>
  )
}
