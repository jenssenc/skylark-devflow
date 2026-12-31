import {targetCode} from './plan'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, CalendarDays, History, LockKeyhole, Plus, Settings2, Table2 } from 'lucide-react'
import { Alert } from '../ui'
import { useDevflow } from '../client'
import { EffortPreview } from './EffortPreview'
import { Btn, Empty, Link, Tool } from '../work/controls'
import {
  WH_DAYS,
  canOpenPlanning,
  confirmedSuggestions,
  effectiveMinutesPerDay,
  fmtNum,
  parsePersonDays,
  sumPersonDays,
  shiftDate,
  shortDate,
  whGetEntries,
  whGetWeek,
  whMutate,
  type TargetKind,
  type WhCatalogItem,
  type WhEntry,
  type WhEntryHistory,
  type WorkKind,
} from './api'
import { WhCard, WhDrillDialog, WhHead, WhTitle } from './shared'

interface RowKey {
  key: string
  targetKind: TargetKind
  targetId: string
  targetTitle: string
  reqId: string
  workKind: WorkKind
  projectName: string
  direction: string
}

interface PendingPaste {
  range: string
  items: Array<
    | { mode: 'create'; workDate: string; targetKind: TargetKind; targetId: string; workKind: WorkKind; personDays: number }
    | { mode: 'update'; id: string; revision: number; personDays: number }
    | { mode: 'void'; id: string; revision: number; reason: string }
  >
  overwrites: number
  creates: number
  voids: number
}

// 固定事项列会遮住左侧半格，容易把 0.25 看成 25。定位到今天或键盘移格时，从完整日期列开始显示。
function revealWeekColumn(scroller: HTMLDivElement, cell: HTMLTableCellElement) {
  const row = cell.closest('tr')!
  const left = row.cells[0].getBoundingClientRect().right
  const right = scroller.getBoundingClientRect().left + scroller.clientWidth
  const target = cell.getBoundingClientRect()
  if (target.left >= left - 1 && target.right <= right + 1) return
  let first = cell.cellIndex
  while (target.right > right && first > 1 && target.right - row.cells[first - 1].getBoundingClientRect().left <= right - left + 1) {
    first--
  }
  scroller.scrollLeft += row.cells[first].getBoundingClientRect().left - left
}

export function WhWeek({
  weekStartParam,
  onSetWeek,
  onGoWh,
  onBackMine,
}: {
  weekStartParam?: string
  onSetWeek: (w: string) => void
  onGoWh: (page: string, arg?: string, projectId?: string) => void
  onBackMine: () => void
}) {
  const { project, user, notify, data: projectData, origin, returnLabel } = useDevflow()
  const qc = useQueryClient()
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState('')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [pendingVoid, setPendingVoid] = useState<{ entry: WhEntry; label: string } | null>(null)
  const [pendingPaste, setPendingPaste] = useState<PendingPaste | null>(null)
  const [conflict, setConflict] = useState<{ row: RowKey; date: string; typed: string; oldDays: number; error: string } | null>(null)
  const [drill, setDrill] = useState<{ label: string; rows: WhEntry[]; historyByEntry?: WhEntryHistory } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const confirmFrom = useRef<HTMLInputElement | null>(null)
  const [rowOrder, setRowOrder] = useState<Map<string, number>>(() => new Map())

  const weekQuery = useQuery({
    queryKey: ['wh', 'week', user?.id, project?.id, weekStartParam || 'current'],
    enabled: Boolean(project?.id),
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, week: weekStartParam || undefined }, signal),
  })

  const w = weekQuery.data

  // 以事项列后的可用宽度排整列，避免窄屏两端只露出人天数的一部分。保存刷新时不重置滚动位置。
  useLayoutEffect(() => {
    const container = scrollRef.current
    const table = container?.querySelector('table')
    if (!container || !table) return
    let lastWidth = 0
    function fitColumns() {
      if (!container || !table || container.clientWidth === lastWidth) return
      lastWidth = container.clientWidth
      if (lastWidth >= 760) {
        table.style.removeProperty('min-width')
        return
      }
      const fixed = table.rows[0].cells[0].getBoundingClientRect().width
      const available = lastWidth - fixed
      if (available <= 0) return
      const count = table.rows[0].cells.length - 1 // 七天和一列合计
      const visible = Math.max(1, Math.min(count, Math.floor(available / 67)))
      const width = available / visible
      table.style.minWidth = fixed + width * count + 'px'
      container.scrollLeft = Math.round(container.scrollLeft / width) * width
      const target = table.querySelector<HTMLTableCellElement>('td:focus-within') ?? table.querySelector<HTMLTableCellElement>('th.whToday')
      if (target && target.cellIndex) revealWeekColumn(container, target)
    }
    fitColumns()
    const resize = new ResizeObserver(fitColumns)
    resize.observe(container)
    return () => resize.disconnect()
  }, [w?.weekStart])

  // Build weekly grid rows: every (target, workKind) logged this week + active items assigned to current user
  const rows: RowKey[] = useMemo(() => {
    if (!w) return []
    const map = new Map<string, RowKey>()
    const addRow = (r: RowKey) => { if (!map.has(r.key)) map.set(r.key, r) }

    // 1. Entries already logged in this week
    for (const e of w.entries) {
      addRow({
        key: `${e.targetKind}:${e.targetId}:${e.workKind}`,
        targetKind: e.targetKind,
        targetId: e.targetId,
        targetTitle: e.targetTitle,
        reqId: e.reqId,
        workKind: e.workKind,
        projectName: e.projectName,
        direction: e.direction,
      })
    }

    // 2. Active tasks/requirements/bugs owned by current user in this project (so user has ready rows even on empty week!)
    const myName = user?.name || ''
    const byTarget = new Map<string, WhCatalogItem>()
    for (const c of w.catalog) byTarget.set(`${c.targetKind}:${c.targetId}`, c)

    for (const req of projectData.requirements || []) {
      for (const t of req.tasks || []) {
        if (t.owner === myName && t.state !== '已完成') {
          const c = byTarget.get(`task:${t.id}`)
          if (c) addRow({ key: `task:${c.targetId}:${c.defaultKind}`, targetKind: 'task', targetId: c.targetId, targetTitle: c.targetTitle, reqId: c.reqId, workKind: c.defaultKind, projectName: c.projectName, direction: c.direction })
        }
      }
      if (req.owner === myName && req.stage !== '已上线' && (!req.tasks?.length || req.stage === '进行中')) {
        const c = byTarget.get(`requirement:${req.id}`)
        if (c) addRow({ key: `requirement:${c.targetId}:${c.defaultKind}`, targetKind: 'requirement', targetId: c.targetId, targetTitle: c.targetTitle, reqId: c.reqId, workKind: c.defaultKind, projectName: c.projectName, direction: c.direction })
      }
    }
    for (const b of projectData.bugs || []) {
      if (b.owner === myName && !['已关闭', '已撤销'].includes(b.state)) {
        const c = byTarget.get(`bug:${b.id}`)
        if (c) addRow({ key: `bug:${c.targetId}:${c.defaultKind}`, targetKind: 'bug', targetId: c.targetId, targetTitle: c.targetTitle, reqId: c.reqId, workKind: c.defaultKind, projectName: c.projectName, direction: c.direction })
      }
    }

    // 空表给出四项起点。写入首格后仍保留已显示且仍在本次授权目录里的行。
    if (map.size === 0 || rowOrder.size) {
      const empty = map.size === 0
      for (const c of empty ? w.catalog.slice(0, 4) : w.catalog) {
        const key = `${c.targetKind}:${c.targetId}:${c.defaultKind}`
        if (!empty && !rowOrder.has(key)) continue
        addRow({
          key,
          targetKind: c.targetKind,
          targetId: c.targetId,
          targetTitle: c.targetTitle,
          reqId: c.reqId,
          workKind: c.defaultKind,
          projectName: c.projectName,
          direction: c.direction,
        })
      }
    }

    // 接口按录入时间倒序返回。连续使用方向键时，下一行不能被上一格的保存回包挤走。
    const rank = (row: RowKey) => rowOrder.get(row.key) ?? rowOrder.size
    return [...map.values()].sort((a, b) => rank(a) - rank(b))
  }, [w, projectData, user?.name, rowOrder])

  function beginSave() {
    setRowOrder(new Map(rows.map((row, i) => [row.key, i])))
    setSaveState('saving')
  }

  const inRow = (e: WhEntry, row: RowKey) => e.targetKind === row.targetKind && e.targetId === row.targetId && e.workKind === row.workKind
  const cellEntries = (row: RowKey, date: string) => (w?.entries ?? []).filter(e => e.workDate === date && inRow(e, row))

  const dayEntries = (date: string) => (w?.entries ?? []).filter(e => e.workDate === date)

  const ignoredKeys = useMemo(() => {
    if (!w) return new Set<string>()
    try {
      const raw = localStorage.getItem(`devflow.wh.skip.${w.project.id}.${w.actor.id}.${w.anchorDate}`)
      return new Set<string>(raw ? JSON.parse(raw) : [])
    } catch { return new Set<string>() }
  }, [w?.project.id, w?.actor.id, w?.anchorDate])

  async function refreshWeek() {
    await qc.invalidateQueries({ queryKey: ['wh'] })
  }

  async function openCellDrill(label: string, list: WhEntry[]) {
    const opened = { label, rows: list }
    setDrill(opened)
    if (!w || !list.length) return
    try {
      const res = await whGetEntries({
        projectId: w.project.id,
        mine: '1',
        dateFrom: w.weekStart,
        dateTo: w.weekEnd,
        includeHistory: '1',
      })
      const ids = new Set(list.map(e => e.id))
      // 关闭、切换格子或再次打开同一格后，旧请求不能替换本次明细。
      setDrill(current => current === opened
        ? { label, rows: res.entries.filter(e => ids.has(e.id)), historyByEntry: res.historyByEntry }
        : current)
    } catch { /* keep initial rows */ }
  }

  async function commitSingleCell(row: RowKey, date: string, rawText: string) {
    if (!w) return
    setPendingPaste(null)
    setPendingVoid(null)
    const dayInfo = w.days.find(d => d.date === date)
    if (!dayInfo || dayInfo.locked || dayInfo.isFuture) return
    const existing = cellEntries(row, date)
    if (existing.length > 1) {
      setNotice('该格存在多笔工时记录，请点击数字进入明细逐条更正。')
      return
    }
    const trimmed = rawText.trim()
    if (!trimmed) {
      if (existing.length === 1) {
        setPendingVoid({ entry: existing[0], label: `${targetCode(row.targetId,row.targetTitle)} · ${shortDate(date)}（${existing[0].personDays} 人天）` })
      }
      return
    }
    const minutesPerDay = effectiveMinutesPerDay(w.rule, w.months[dayInfo.month], dayInfo.month)
    const parsed = parsePersonDays(trimmed, minutesPerDay)
    if (!parsed.valid) {
      setNotice(parsed.error || '请检查输入的人天数')
      setSaveState('error')
      return
    }
    const oldDays = existing[0]?.personDays ?? 0
    if (existing.length === 1 && oldDays === parsed.personDays) return

    setNotice('')
    setConflict(null)
    beginSave()
    try {
      if (existing.length === 1) {
        await whMutate(
          '/wh/entries',
          {
            action: 'update',
            projectId: w.project.id,
            operationId: crypto.randomUUID(),
            id: existing[0].id,
            revision: existing[0].revision,
            personDays: parsed.personDays,
            reason: '周表更正',
          },
          user?.id,
        )
      } else {
        await whMutate(
          '/wh/entries',
          {
            action: 'create',
            projectId: w.project.id,
            operationId: crypto.randomUUID(),
            workDate: date,
            targetKind: row.targetKind,
            targetId: row.targetId,
            workKind: row.workKind,
            personDays: parsed.personDays,
          },
          user?.id,
        )
      }
      await refreshWeek()
      setSaveState('saved')
    } catch (e: any) {
      if (e.code === 'REVISION_CONFLICT') {
        setConflict({ row, date, typed: trimmed, oldDays, error: e.message })
        void refreshWeek()
      } else {
        setNotice(e.message)
      }
      setSaveState('error')
    }
  }

  function preparePaste(rowIndex: number, dayIndex: number, text: string) {
    if (!w) return
    // 新一轮粘贴即使校验失败，也不能留下上一次的覆盖和清除操作。
    setPendingPaste(null)
    setPendingVoid(null)
    setNotice('')
    const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
    const items: PendingPaste['items'] = []
    let overwrites = 0
    let creates = 0
    let voids = 0
    const touchedDates = new Set<string>()

    for (let r = 0; r < lines.length; r++) {
      const cols = lines[r].split('\t')
      for (let c = 0; c < cols.length; c++) {
        const row = rows[rowIndex + r]
        const dayInfo = w.days[dayIndex + c]
        if (!row || !dayInfo) {
          setNotice('粘贴区域超出当前周表范围，本次未写入。')
          return
        }
        if (dayInfo.locked) {
          setNotice(`${dayInfo.month} 已封存，无法粘贴修改，本次未写入。`)
          return
        }
        if (dayInfo.isFuture) {
          setNotice(`${dayInfo.date} 为未来日期，不能粘贴实际工时，本次未写入。`)
          return
        }
        const existing = cellEntries(row, dayInfo.date)
        if (!existing.length && row.targetKind==='other' && cols[c].trim() && !w.catalog.some(x=>x.targetKind==='other'&&x.targetId===row.targetId)) {
          setNotice('该事项已移除或关闭，不能追加记录。本次未写入。')
          return
        }
        if (existing.length > 1) {
          setNotice(`${targetCode(row.targetId,row.targetTitle)} 在 ${shortDate(dayInfo.date)} 有多笔记录，需点开明细逐条处理，本次未写入。`)
          return
        }
        const minutesPerDay = effectiveMinutesPerDay(w.rule, w.months[dayInfo.month], dayInfo.month)
        const val = cols[c].trim()
        if (!val) {
          if (existing.length === 1) {
            items.push({ mode: 'void', id: existing[0].id, revision: existing[0].revision, reason: '周表批量清除' })
            touchedDates.add(dayInfo.date)
            voids++
          }
          continue
        }
        const parsed = parsePersonDays(val, minutesPerDay)
        if (!parsed.valid) {
          setNotice(`第 ${r + 1} 行第 ${c + 1} 列（${val}）：${parsed.error}，本次未写入。`)
          return
        }
        if (existing.length === 1) {
          if (existing[0].personDays !== parsed.personDays) {
            items.push({ mode: 'update', id: existing[0].id, revision: existing[0].revision, personDays: parsed.personDays })
            touchedDates.add(dayInfo.date)
            overwrites++
          }
        } else {
          items.push({
            mode: 'create',
            workDate: dayInfo.date,
            targetKind: row.targetKind,
            targetId: row.targetId,
            workKind: row.workKind,
            personDays: parsed.personDays,
          })
          touchedDates.add(dayInfo.date)
          creates++
        }
      }
    }

    if (!items.length) return

    // If overwriting or clearing existing entries, require explicit user confirmation first!
    if (overwrites > 0 || voids > 0) {
      const dates = [...touchedDates].sort()
      const range = dates.length === 1 ? dates[0] : dates[0] + ' 至 ' + dates.at(-1)
      setPendingPaste({ range, items, overwrites, creates, voids })
      return
    }
    void executeBatch(items)
  }

  async function executeBatch(items: PendingPaste['items']) {
    if (!w) return
    setPendingPaste(null)
    beginSave()
    setNotice('')
    try {
      await whMutate(
        '/wh/entries',
        { action: 'batch', projectId: w.project.id, operationId: crypto.randomUUID(), items },
        user?.id,
      )
      await refreshWeek()
      setSaveState('saved')
      notify(`已保存 ${items.length} 个单元格`)
    } catch (e: any) {
      setNotice(e.message)
      setSaveState('error')
    }
  }

  async function confirmPendingVoid() {
    if (!w || !pendingVoid) return
    beginSave()
    try {
      await whMutate(
        '/wh/entries',
        {
          action: 'void',
          projectId: w.project.id,
          operationId: crypto.randomUUID(),
          id: pendingVoid.entry.id,
          revision: pendingVoid.entry.revision,
          reason: '周表清除记录',
        },
        user?.id,
      )
      setPendingVoid(null)
      await refreshWeek()
      setSaveState('saved')
      notify('已作废该条工时记录')
    } catch (e: any) {
      setNotice(e.message)
      setSaveState('error')
    }
  }

  function cancelCellChange() {
    setPendingVoid(null)
    setPendingPaste(null)
    confirmFrom.current?.focus()
  }

  function handleConfirmationKey(e: React.KeyboardEvent) {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    cancelCellChange()
  }

  // 浏览器的默认滚动会把固定列下方的输入框也当成可见。按实际列宽补齐横向位移。
  function revealCell(e: React.FocusEvent<HTMLDivElement>) {
    const cell = e.target.closest('td')
    if (!cell?.cellIndex) return
    revealWeekColumn(e.currentTarget, cell)
  }

  function handleCellKey(e: React.KeyboardEvent<HTMLInputElement>, r: number, c: number, origVal: string) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' || e.key === 'Escape') {
      // Enter 触发失焦时，避免同一次按键继续激活刚获得焦点的确认栏按钮。
      e.preventDefault()
      if (e.key === 'Escape') e.currentTarget.value = origVal
      e.currentTarget.blur()
      return
    }
    const move: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }
    const step = move[e.key]
    if (!step) return
    const next = scrollRef.current?.querySelector<HTMLInputElement>(`input[data-wh-cell="${r + step[0]}-${c + step[1]}"]`)
    if (next && !next.disabled) {
      e.preventDefault()
      e.currentTarget.blur()
      next.focus()
    }
  }

  if (weekQuery.isLoading) {
    return <main className="workspace wh" data-wh="wh-week"><div className="skeleton" role="status">正在读取我的工时…</div></main>
  }
  if (weekQuery.error || !w) {
    return (
      <main className="workspace wh" data-wh="wh-week">
        <Empty
          title="无法读取我的工时"
          detail={(weekQuery.error as Error)?.message || '请检查当前项目与权限。'}
          action={returnLabel || '返回我的任务'}
          onClick={onBackMine}
        />
      </main>
    )
  }

  const lockedMonths = Object.values(w.months).filter(m => m.locked && w.days.some(d => d.month === m.month))
  const closedWeek = w.weekEnd < w.today && w.days.every(d => d.locked)
  const confirmed = confirmedSuggestions(w)
  const pendingSuggestions = w.suggestions.filter(s => !confirmed.has(s.key) && !ignoredKeys.has(s.key))
  const weekDays = fmtNum(sumPersonDays(w.entries))
  const planningMonth = (weekStartParam || w.today).slice(0, 7)
  const firstYear = w.weekStart.slice(0, 4)
  const endYear = w.weekEnd.slice(0, 4)
  const rangeLabel = firstYear === endYear
    ? `${firstYear} 年 ${shortDate(w.weekStart).replace('/', ' 月 ')} 日 – ${shortDate(w.weekEnd).replace('/', ' 月 ')} 日`
    : `${firstYear} 年 ${shortDate(w.weekStart).replace('/', ' 月 ')} 日 – ${endYear} 年 ${shortDate(w.weekEnd).replace('/', ' 月 ')} 日`
  const canGoNext = shiftDate(w.weekStart, 7) <= w.today
  const enter = (item = '') => onGoWh('wh-entry', w.weekEnd < w.today ? 'week:' + w.weekStart + ':' + item : item)

  const conflictLatest = conflict ? cellEntries(conflict.row, conflict.date) : []
  const conflictLatestDays = conflictLatest.length ? fmtNum(sumPersonDays(conflictLatest)) : null

  return (
    <main className="workspace wh" data-wh="wh-week">
      {notice && (
        <div role="alert">
          <Alert tone="warning" title="未保存修改">{notice}</Alert>
        </div>
      )}
      {conflict && (
        <div className="panel whPad row wrap" role="alert">
          <span>
            <b>{targetCode(conflict.row.targetId,conflict.row.targetTitle)}（{shortDate(conflict.date)}）已在其他窗口更新</b>：原值 {conflict.oldDays} 人天，当前最新{' '}
            {conflictLatestDays !== null ? `${conflictLatestDays} 人天` : '已作废'}，你刚输入的是 <b>{conflict.typed} 人天</b>。
          </span>
          <span className="grow" />
          <Btn size="sm" onClick={() => setConflict(null)}>保留最新值</Btn>
          {conflictLatest.length <= 1 && (
            <Btn
              size="sm"
              variant="primary"
              onClick={() => {
                const c = conflict
                setConflict(null)
                void commitSingleCell(c.row, c.date, c.typed)
              }}
            >
              按 {conflict.typed} 人天 覆盖
            </Btn>
          )}
        </div>
      )}
      {lockedMonths.length > 0 && (
        <div className="row wrap">
          <LockKeyhole size={15} />
          <span>{lockedMonths.map(m => m.month).join('、')} 已封存，仅可查看。</span>
          {w.permissions.admin && <Link onClick={() => onGoWh('wh-settings', lockedMonths.find(item => item.month === planningMonth)?.month ?? lockedMonths[0].month)}>查看规则</Link>}
        </div>
      )}
      {pendingVoid && (
        <div className="panel whPad row wrap" role="alert" onKeyDown={handleConfirmationKey}>
          <span>确认作废 <b>{pendingVoid.label}</b> 这条工时记录吗？若当天无投入，请填写 0。</span>
          <span className="grow" />
          <Btn size="sm" autoFocus onClick={cancelCellChange}>保留原值</Btn>
          <Btn size="sm" variant="danger" onClick={() => void confirmPendingVoid()}>确认作废</Btn>
        </div>
      )}
      {pendingPaste && (
        <div className="panel whPad row wrap" role="alert" onKeyDown={handleConfirmationKey}>
          <span>
            <b>{pendingPaste.range}</b>，将新增 {pendingPaste.creates} 格
            {pendingPaste.overwrites > 0 && `、覆盖 ${pendingPaste.overwrites} 格`}
            {pendingPaste.voids > 0 && `、作废 ${pendingPaste.voids} 格`}
            。确认写入？
          </span>
          <span className="grow" />
          <Btn size="sm" autoFocus onClick={cancelCellChange}>取消</Btn>
          <Btn size="sm" variant="primary" onClick={() => void executeBatch(pendingPaste.items)}>确认写入</Btn>
        </div>
      )}

      <WhHead
        title="我的工时"
        actions={
          <>
            <Btn icon={ArrowLeft} onClick={onBackMine}>{returnLabel || '返回我的任务'}</Btn>
            {canOpenPlanning(user) && !origin?.page.startsWith('wh-plan') && (
              <Btn icon={CalendarDays} onClick={() => onGoWh('wh-plan', planningMonth)}>工时排期</Btn>
            )}
            {w.permissions.summaryAny && !['wh-people','wh-requests','wh-calendar','wh-versions','wh-analysis'].includes(origin?.page ?? '') && (
              <Btn icon={Table2} onClick={() => onGoWh('wh-people', planningMonth, w.permissions.summary ? w.project.id : 'all')}>工时统计</Btn>
            )}
            {!w.permissions.summaryAny && w.permissions.adminAny && (
              <Btn icon={Settings2} onClick={() => onGoWh('wh-settings')}>工时规则</Btn>
            )}
            {!closedWeek && <Btn variant="primary" icon={Plus} onClick={() => enter()}>登记工时</Btn>}
          </>
        }
      />

      <section className="panel inset">
        <div className="toolbar">
          <div className="row whWeekNav">
            <Tool label="上一周" icon={ChevronLeft} onClick={() => { setNotice(''); onSetWeek(shiftDate(w.weekStart, -7)) }} />
            <b>
              <span className="whFullDates">{rangeLabel}</span>
              <span className="whShortDates">{firstYear === endYear
                ? <><small>{firstYear} 年</small>{shortDate(w.weekStart)} – {shortDate(w.weekEnd)}</>
                : <>{firstYear}/{shortDate(w.weekStart)}<br />– {endYear}/{shortDate(w.weekEnd)}</>}</span>
            </b>
            <Tool label="下一周" icon={ChevronRight} disabled={!canGoNext} onClick={() => { setNotice(''); onSetWeek(shiftDate(w.weekStart, 7)) }} />
            <Btn onClick={() => { setNotice(''); onSetWeek('') }}>本周</Btn>
          </div>
          <span className="grow" />
          <small>
            {saveState === 'saving'
              ? '正在保存…'
              : saveState === 'saved'
                ? '本页修改已保存'
                : lockedMonths.length > 0
                  ? '含已封存月份'
                  : '按 0.01 人天填写，可粘贴多格'}
          </small>
          <Link icon={History} onClick={() => onGoWh('wh-draft')}>{w.weekEnd < w.today && '今日'}待核对 {pendingSuggestions.length} 项</Link>
        </div>

        <div className="tableScroll" ref={scrollRef} onFocus={revealCell}>
          <table className="data whGrid">
            <thead>
              <tr>
                <th>工作事项</th>
                {w.days.map((d, idx) => (
                  <th key={d.date} className={d.isToday ? 'whToday' : d.isWeekend ? 'whRest' : ''}>
                    周{WH_DAYS[idx]}
                    <small>{shortDate(d.date)}{d.isToday ? '·今天' : ''}</small>
                  </th>
                ))}
                <th>合计</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => {
                const rowEntries = w.entries.filter(e => inRow(e, row))
                const rowDays = sumPersonDays(rowEntries)
                const retired = row.targetKind === 'other' && !w.catalog.some(c=>c.targetKind===row.targetKind&&c.targetId===row.targetId)
                return (
                  <tr key={row.key}>
                    <td>
                      {closedWeek || retired ? <WhTitle id={row.targetId} title={row.targetTitle} kind={row.workKind} project={row.projectName} /> : (
                        <button
                          type="button"
                          className="whSubject"
                          onClick={() => enter(`${row.targetKind}:${row.targetId}:${row.workKind}`)}
                        >
                          <WhTitle id={row.targetId} title={row.targetTitle} kind={row.workKind} project={row.projectName} />
                        </button>
                      )}
                    </td>
                    {w.days.map((d, cIdx) => {
                      const list = rowEntries.filter(entry => entry.workDate === d.date)
                      const val = list.length ? String(fmtNum(sumPersonDays(list))) : ''
                      const disabled = d.locked || d.isFuture || (retired && !list.length)
                      const cls = d.isToday ? 'whToday' : d.isWeekend ? 'whRest' : ''
                      return (
                        <td key={d.date} className={cls}>
                          {list.length > 1 ? (
                            <button
                              type="button"
                              className="whNum"
                              title="该格包含多笔记录，点击查看与更正"
                              onClick={() => void openCellDrill(`${shortDate(d.date)} · ${row.targetTitle}`, list)}
                            >
                              {val}
                            </button>
                          ) : (
                            <input
                              data-wh-cell={`${rIdx}-${cIdx}`}
                              aria-label={`${targetCode(row.targetId,row.targetTitle)} ${shortDate(d.date)}`}
                              aria-description={row.workKind + '，单位为人天，最多两位小数'}
                              inputMode="decimal"
                              disabled={disabled}
                              key={`${row.key}-${d.date}-${val}-${list[0]?.revision ?? 0}`}
                              defaultValue={val}
                              placeholder={disabled ? '' : '—'}
                              onFocus={e => e.target.select()}
                              onBlur={e => {
                                const next = e.target.value.trim()
                                if (next !== val) {
                                  if (!next) confirmFrom.current = e.currentTarget
                                  e.target.value = val
                                  void commitSingleCell(row, d.date, next)
                                }
                              }}
                              onKeyDown={e => handleCellKey(e, rIdx, cIdx, val)}
                              onPaste={e => {
                                const clip = e.clipboardData.getData('text/plain')
                                if (clip.includes('\t') || clip.includes('\n')) {
                                  e.preventDefault()
                                  // 由批量操作接管此格，阻止失焦先写入未提交的手输值。
                                  confirmFrom.current = e.currentTarget
                                  e.currentTarget.value = val
                                  e.currentTarget.blur()
                                  preparePaste(rIdx, cIdx, clip)
                                }
                              }}
                            />
                          )}
                        </td>
                      )
                    })}
                    <td><b>{fmtNum(rowDays)}</b></td>
                  </tr>
                )
              })}
              <tr className="whTotal">
                <td>每日合计（人天）</td>
                {w.days.map(d => {
                  const list = dayEntries(d.date)
                  return (
                    <td key={d.date}>
                      {list.length ? (
                        <button
                          type="button"
                          className="whNum"
                          onClick={() => void openCellDrill(`${d.date} · 我的当日工时`, list)}
                        >
                          {fmtNum(sumPersonDays(list))}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  )
                })}
                <td>{weekDays}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="whFoot row wrap">
          {!closedWeek && w.rule.allowNonReq && <Link icon={Plus} onClick={() => enter('other:MEETING')}>添加其他事项</Link>}
          <span className="grow" />
          <span>本周已填 <b>{weekDays} 人天</b></span>
        </div>
      </section>

      <WhCard
        title="今日工作记录"
        more={<Link icon={ArrowRight} onClick={() => onGoWh('wh-draft')}>核对记录</Link>}
      >
        {w.suggestions.length ? (
          <div className="whPad whEvents">
            {w.suggestions.slice(0, 6).map(s => (
              <div key={s.key}>
                <small>{s.time}　{s.event}</small>
                <b>{s.targetId} · {s.note}</b>
              </div>
            ))}
          </div>
        ) : (
          <div className="whPad">
            <small>今日暂无领取、提交或修复活动。</small>
          </div>
        )}
      </WhCard>

      {drill && (
        <WhDrillDialog
          label={drill.label}
          rows={drill.rows}
          historyByEntry={drill.historyByEntry}
          editable={!lockedMonths.some(m => drill.rows.some(r => r.month === m.month))}
          rule={w.rule}
          userId={user?.id}
          onClose={() => setDrill(null)}
          onChanged={() => { setDrill(null); void refreshWeek() }}
          onOpenReq={w.permissions.summary ? setPreview : undefined}
        />
      )}
      {preview && w.permissions.summary && <EffortPreview reqId={preview} onClose={() => setPreview('')} />}
    </main>
  )
}
