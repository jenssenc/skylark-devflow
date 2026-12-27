import {Section} from '../work/Section'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, LockKeyhole } from 'lucide-react'
import { Alert, Input, Select, Textarea } from '../ui'
import { useDevflow, usePageState } from '../client'
import { Btn, Count, Empty, Fact, Link, Who, options } from '../work/controls'
import {
  WH_ALL_KINDS,
  confirmedSuggestions,
  effectiveMinutesPerDay,
  fmtNum,
  maxDailyDays,
  parsePersonDays,
  sumPersonDays,
  shiftDate,
  whGetEntries,
  whGetWeek,
  whMutate,
  type WhCatalogItem,
  type WhEntry,
  type WhWeekResponse,
  type WorkKind,
} from './api'
import { WhCard, WhDrillDialog, WhHead, WhLine, WhTitle } from './shared'
import { EffortLink } from './EffortPreview'

function emptyEntry() {
  return {
    date: undefined as string | undefined, selectedKey: '', workKind: '需求开发' as WorkKind, personDays: '', note: '', direction: '', runId: '',
    operationId: crypto.randomUUID(),
  }
}

function validWorkDate(date: string) {
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date) && shiftDate(date, 0) === date
}

export function WhEntry({
  preset,
  initialDate,
  period,
  onGoWh,
}: {
  preset?: string
  initialDate?: string
  period?: { start: string; end: string; label: string }
  onGoWh: (page: string, arg?: string) => void
}) {
  const { project, user, notify, data: projectData, origin, back, returnLabel } = useDevflow()
  const [draft, setDraft] = usePageState('wh.entry', emptyEntry)
  const { date = initialDate, selectedKey, workKind, personDays, note, direction, runId } = draft
  function change(patch: Partial<typeof draft>) {
    setDraft(current => ({ ...current, ...patch }))
  }
  const leave = (savedDate?: string) => {
    setDraft(emptyEntry())
    if (savedDate && origin?.page === 'wh-week') origin.values.set('wh.week', savedDate)
    if (savedDate && origin?.page === 'wh-draft') origin.values.set('wh.draftDate', savedDate)
    if (!back()) onGoWh('wh-week', savedDate)
  }
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manageDialog, setManageDialog] = useState<{ rows: WhEntry[]; historyByEntry?: Record<string, any[]> } | null>(null)

  // 用补录范围的首日加载规则，不把它当作实际工作日期。
  const dateError = date && !validWorkDate(date)
    ? '请填写有效的工作日期。'
    : date && period && (date < period.start || date > period.end) ? '请选择补录范围内的日期。' : undefined
  const queryDate = date && !dateError ? date : period?.start
  const weekQuery = useQuery<WhWeekResponse>({
    queryKey: ['wh', 'entry', user?.id, project?.id, queryDate || 'today'],
    enabled: Boolean(project?.id),
    placeholderData: prev => prev && prev.project.id === project?.id && prev.actor.id === user?.id ? prev : undefined,
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: queryDate }, signal),
  })
  const w = weekQuery.data

  // 只有未指定事项时才默认选第一项，避免原事项不可用时误记到另一项。
  useEffect(() => {
    if (!w) return
    if (!selectedKey && w.catalog.length) {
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
      if (!preset) picked = w.catalog[0]
      if (picked) {
        change({
          selectedKey: `${picked.targetKind}:${picked.targetId}`,
          workKind: presetKind ?? picked.defaultKind,
          note: picked.targetTitle,
          direction: picked.direction,
        })
      }
    }
  }, [w, preset, selectedKey])

  const selectedItem = useMemo(
    () => w?.catalog.find(c => `${c.targetKind}:${c.targetId}` === selectedKey),
    [w, selectedKey],
  )

  const activeDate = date ?? (period ? '' : w?.today ?? '')
  const activeMonth = dateError ? '' : activeDate.slice(0, 7)
  const activeMonthRow = activeMonth ? w?.months?.[activeMonth] : undefined
  const monthLocked = Boolean(activeMonthRow?.locked)
  const minutesPerDay = w ? effectiveMinutesPerDay(w.rule, activeMonthRow, activeMonth) : 480
  const dateSynced = Boolean(w && !dateError && activeDate && w.anchorDate === activeDate)

  const priorEntries = useMemo(
    () => (dateSynced ? (w?.dayEntries ?? []).filter(e => selectedItem && e.targetKind === selectedItem.targetKind && e.targetId === selectedItem.targetId) : []),
    [dateSynced, w?.dayEntries, selectedItem],
  )
  const priorDays = sumPersonDays(priorEntries)
  const dayTotalMinutes = dateSynced ? (w?.dayEntries ?? []).reduce((s, e) => s + e.minutes, 0) : 0

  const parsed = parsePersonDays(personDays, minutesPerDay)
  const isFuture = Boolean(w && !dateError && activeDate > w.today)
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
          operationId: draft.operationId,
          workDate: activeDate,
          targetKind: selectedItem.targetKind,
          targetId: selectedItem.targetId,
          workKind,
          personDays: parsed.personDays,
          note: note.trim() || undefined,
          direction: direction.trim() || undefined,
          runId: runId.trim() || undefined,
        },
        user?.id,
      )
      await qc.invalidateQueries({ queryKey: ['wh'] })
      notify(`已登记 ${parsed.personDays} 人天`)
      leave(activeDate)
    } catch (e: any) {
      if (e.code !== 'OUTCOME_UNKNOWN') change({ operationId: crypto.randomUUID() })
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (weekQuery.isLoading) {
    return <main className="workspace wh" data-wh="wh-entry"><div className="skeleton" role="status">正在加载登记表单…</div></main>
  }
  if (weekQuery.error || !w) {
    return <main className="workspace wh" data-wh="wh-entry"><Empty title="无法打开登记工时" detail={(weekQuery.error as Error)?.message} action={returnLabel || '返回周表'} onClick={() => leave()} /></main>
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
      <WhHead title="登记工时" actions={<Btn icon={ArrowLeft} disabled={busy} onClick={() => leave()}>{returnLabel || '返回周表'}</Btn>} />

      <div className="whSplit">
        <WhCard title="本次投入" more={<span className="pill blue">{workKind}</span>}>
          <div className="whPad whStack">
            {error && <Alert tone="danger" title={error} />}
            {!selectedItem && (preset || selectedKey) && <Alert tone="warning" title="原工作事项不可用，请重新选择后登记。" />}
            <div className="whPair">
              <Select
                label="工作事项"
                options={catalogOptions}
                value={selectedKey}
                onValueChange={val => {
                  const next = w.catalog.find(c => `${c.targetKind}:${c.targetId}` === val)
                  if (next) {
                    change({ selectedKey: val, workKind: next.defaultKind, note: next.targetTitle, direction: next.direction, runId: '' })
                  }
                }}
              />
              <Select
                label="工作类型"
                options={options([...WH_ALL_KINDS])}
                value={workKind}
                onValueChange={value => change({ workKind: value as WorkKind })}
              />
            </div>

            {period && <small>补录 {period.label} 工时，请选择实际工作日期。</small>}
            <div className="whPair">
              <Input
                label="工作日期"
                type="date"
                min={period?.start}
                max={period && period.end < w.today ? period.end : w.today}
                error={dateError}
                value={activeDate}
                onChange={event => change({ date: event.target.value })}
              />
              <Input
                label="本次新增（人天）"
                inputMode="decimal"
                placeholder="按 0.01 人天递增"
                value={personDays}
                onChange={event => { change({ personDays: event.target.value }); setError('') }}
              />
            </div>

            <div className="row wrap">
              <small>快捷填写</small>
              {[0.25, 0.5, 1, 0].map(n => (
                <Btn
                  key={n}
                  size="sm"
                  className={personDays.trim() === String(n) ? 'chosen' : ''}
                  onClick={() => { change({ personDays: String(n) }); setError('') }}
                >
                  {n === 0 ? '0 人天（确认无投入）' : `${n} 人天`}
                </Btn>
              ))}
            </div>

            <Textarea
              label="工作说明"
              rows={3}
              value={note}
              onChange={event => change({ note: event.target.value })}
              placeholder="可沿用交付说明，仅记录实际投入内容"
            />

            <Section title="方向与关联运行" hint="选填">
                <div className="whPair">
                  <Input label="方向" value={direction} onChange={event => change({ direction: event.target.value })} placeholder="前端 / 后端 / 数据 / 测试 / 产品" />
                  {runs.length > 0 ? (
                    <Select
                      label="关联 Agent 运行（人工复核可选）"
                      options={[{ value: '__none__', label: '不关联' }, ...runs.map(r => ({ value: r.id, label: `${r.id} · ${r.agent} · ${r.workId}` }))]}
                      value={runId || '__none__'}
                      onValueChange={value => change({ runId: value === '__none__' ? '' : value })}
                    />
                  ) : (
                    <Input label="关联运行编号" value={runId} onChange={event => change({ runId: event.target.value })} placeholder="如 RUN-..." />
                  )}
                </div>
            </Section>

            <small>可沿用交付说明。只登记实际投入，等待时间不用填写。填 0 人天表示已确认当日无投入。</small>

            {isFuture && <p className="red">不能登记未来日期的实际工时，请放入预计工时。</p>}
            {!isFuture && personDays.trim() && !parsed.valid && <p className="red">{parsed.error}</p>}
            {exceeds24 && <p className="red">当天总计不能超过 {maxDailyDays(minutesPerDay)} 人天，已记 {fmtNum(sumPersonDays(w.dayEntries))} 人天。</p>}

            <div className="row wrap">
              <span>
                当天此项　{dateSynced ? fmtNum(priorDays) + ' 人天' : '—'}　→　<b>{dateSynced && parsed.valid && !exceeds24 ? `${fmtNum(priorDays + parsed.personDays)} 人天` : '—'}</b>
              </span>
              <span className="grow" />
              <Btn disabled={busy} onClick={() => leave()}>取消</Btn>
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
                      <EffortLink reqId={selectedItem.reqId}>
                        {selectedItem.reqId} · {selectedItem.reqTitle}
                      </EffortLink>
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
                      const opened = { rows: priorEntries }
                      setManageDialog(opened)
                      try {
                        const res = await whGetEntries({
                          projectId: w.project.id,
                          mine: '1',
                          dateFrom: activeDate,
                          dateTo: activeDate,
                          includeHistory: '1',
                        })
                        const ids = new Set(priorEntries.map(e => e.id))
                        setManageDialog(current => current === opened
                          ? { rows: res.entries.filter(e => ids.has(e.id)), historyByEntry: res.historyByEntry }
                          : current)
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
                    value={`${row.personDays} 人天`}
                  />
                ))
              ) : (
                <small>{dateSynced ? '这天还没有登记此项。' : '选择工作日期后查看当天记录。'}</small>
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
          rule={w.rule}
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
  const [date, setDate] = usePageState<string | undefined>('wh.draftDate', undefined)
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [ignored, setIgnored] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const opRef = useRef(crypto.randomUUID())
  const queryDate = date && validWorkDate(date) ? date : undefined
  const weekQuery = useQuery<WhWeekResponse>({
    queryKey: ['wh', 'draft', user?.id, project?.id, queryDate || 'today'],
    enabled: Boolean(project?.id),
    placeholderData: prev => prev && prev.project.id === project?.id && prev.actor.id === user?.id ? prev : undefined,
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: queryDate }, signal),
  })
  const w = weekQuery.data
  const activeDate = date ?? w?.today ?? ''
  const dateError = date !== undefined && !queryDate ? '请填写有效的核对日期。'
    : w && activeDate > w.today ? '核对日期不能晚于今天。' : undefined
  const ready = w && !dateError && w.anchorDate === activeDate
  const skipStorageKey = ready ? `devflow.wh.skip.${w.project.id}.${w.actor.id}.${activeDate}` : ''

  useEffect(() => {
    if (!skipStorageKey) return
    try {
      const saved: string[] = JSON.parse(localStorage.getItem(skipStorageKey) || '[]')
      setIgnored(Object.fromEntries(saved.map(k => [k, true])))
    } catch { setIgnored({}) }
  }, [skipStorageKey])

  function discardInput(key: string) {
    setInputs(cur => { const copy = { ...cur }; delete copy[key]; return copy })
  }

  function ignoreItem(key: string) {
    const next = { ...ignored, [key]: true }
    setIgnored(next)
    discardInput(key)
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
  const minutesPerDay = effectiveMinutesPerDay(w.rule, activeMonthRow, activeMonth)
  const dayLoggedDays = fmtNum(sumPersonDays(w.dayEntries))
  const dayLoggedMin = w.dayEntries.reduce((s, e) => s + e.minutes, 0)
  const confirmed = confirmedSuggestions(w)
  const pending = w.suggestions.filter(s => !confirmed.has(s.key) && !ignored[s.key])
  // 追加单独起草，避免另一个窗口核对后沿用原输入再次提交。
  const inputKey = (key: string) => confirmed.has(key) ? 'append:' + key : key
  const editing = w.suggestions.filter(s => confirmed.has(s.key) ? inputs[inputKey(s.key)] !== undefined : !ignored[s.key])
  const canEdit = !locked && editing.length > 0

  let addedMinutes = 0
  let addedDays = 0
  let invalid = false
  const validItems: Array<{
    mode: 'create'
    workDate: string
    targetKind: any
    targetId: string
    workKind: WorkKind
    personDays: number
    note: string
    sourceRef: string
  }> = []

  for (const s of editing) {
    const raw = (inputs[inputKey(s.key)] || '').trim()
    if (!raw) continue
    const parsed = parsePersonDays(raw, minutesPerDay)
    if (!parsed.valid || parsed.minutes <= 0) {
      invalid = true
    } else {
      addedMinutes += parsed.minutes
      addedDays += parsed.personDays
      validItems.push({
        mode: 'create',
        workDate: activeDate,
        targetKind: s.targetKind,
        targetId: s.targetId,
        workKind: s.workKind,
        personDays: parsed.personDays,
        note: s.note,
        sourceRef: s.sourceRef,
      })
    }
  }
  if (dayLoggedMin + addedMinutes > 1440) invalid = true

  async function confirmBatch() {
    if (!w || !ready || invalid || !validItems.length || locked || busy) return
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
      notify(`本次补录 ${fmtNum(addedDays)} 人天`)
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
      {ready && locked && (
        <div className="row wrap">
          <LockKeyhole size={15} />
          <span>{activeMonth} 已封存，无法补录工时。</span>
        </div>
      )}
      <WhHead
        title="核对工作记录"
        sub={ready ? `${activeDate}　·　${w.actor.name}` : w.actor.name}
        actions={
          <>
            <div className="compact pick" style={{ width: 152 }}>
              <Input
                label="核对日期"
                type="date"
                max={w.today}
                error={dateError}
                disabled={busy}
                value={activeDate}
                onChange={e => { setDate(e.target.value); setInputs({}); setError('') }}
              />
            </div>
            <Btn icon={ArrowLeft} disabled={busy} onClick={() => onGoWh('wh-week', ready ? date : undefined)}>返回周表</Btn>
          </>
        }
      />

      {!ready && !dateError && <div className="skeleton" role="status">正在汇总当日活动…</div>}
      {ready && !w.suggestions.length && (
        <WhCard title="当日暂无待核对活动">
          <div className="whPad row wrap">
            <span>已填 {dayLoggedDays} 人天</span>
            <span className="grow" />
            {!locked && <Btn variant="primary" onClick={() => onGoWh('wh-entry', 'day:' + activeDate)}>登记工时</Btn>}
          </div>
        </WhCard>
      )}
      {ready && w.suggestions.length > 0 && <WhCard title="当日待核对" more={<Count n={pending.length} />}>
        <div className="whPad whStack">
          {canEdit && <p>只填还没登记的时长，确认后计入当天工时。</p>}
          {error && <Alert tone="danger" title={error} />}
          {w.suggestions.map(s => {
            const checked = confirmed.has(s.key)
            const key = inputKey(s.key)
            return (
              <div key={s.key} className="whDraft">
                <div>
                  <b>{s.time}</b>
                  <small>{s.event}</small>
                </div>
                <div>
                  <WhTitle id={s.targetId} title={s.targetTitle} kind={s.workKind} project={w.project.name} />
                  {s.note && s.note !== s.targetTitle && <small>{s.note}</small>}
                </div>
                <span>已填 {s.loggedDays} 人天</span>
                {checked && (locked || inputs[key] === undefined) ? (
                  <div className="row wrap">
                    <span className="pill green">已补录</span>
                    {!locked && !busy && <Link onClick={() => setInputs(cur => ({ ...cur, [key]: '' }))}>继续补录</Link>}
                  </div>
                ) : ignored[s.key] && !checked ? (
                  <div className="row">
                    <span className="pill gray">已忽略</span>
                    {!locked && !busy && <Link onClick={() => restoreItem(s.key)}>恢复</Link>}
                  </div>
                ) : !locked && (
                  <div className="row">
                    <input
                      className="whBox"
                      inputMode="decimal"
                      disabled={busy}
                      autoFocus={checked}
                      placeholder="新增人天"
                      aria-label={`${s.targetId} 新增工时`}
                      value={inputs[key] ?? ''}
                      onChange={e => setInputs(cur => ({ ...cur, [key]: e.target.value }))}
                    />
                    {!busy && (checked ? <Link onClick={() => discardInput(key)}>取消</Link> : <Link onClick={() => ignoreItem(s.key)}>忽略</Link>)}
                  </div>
                )}
              </div>
            )
          })}

          {invalid && <p className="red">请按 0.01 人天递增填写正数，当天累计不能超过 {maxDailyDays(minutesPerDay)} 人天。</p>}
          <div className="row wrap">
            <span>
              已填 {dayLoggedDays} 人天{canEdit && <>　·　新增 {invalid ? '—' : fmtNum(addedDays)} 人天</>}
            </span>
            <span className="grow" />
            {canEdit && <Btn
              variant="primary"
              icon={Check}
              loading={busy}
              disabled={invalid || !validItems.length}
              onClick={() => void confirmBatch()}
            >
              确认补录
            </Btn>}
          </div>
        </div>
      </WhCard>}
    </main>
  )
}
