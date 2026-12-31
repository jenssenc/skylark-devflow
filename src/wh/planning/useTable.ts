import { useEffect, useMemo, useState } from 'react'
import { useDevflow, usePageState } from '../../client'
import { axes, comparePlanDates, inPeriod, planFilter, report, schedule, type PeriodRow, type PlanData, type PlanFields, type PlanRequirement, type PlanRow } from '../plan'
import { useCells } from './Cells'
import type { Writes } from './data'
import { clearFilters, type PlanView } from './Period'
import type { InvalidDates } from './Details'

type Applied = { rowId: string; revision: number; settingsRevision: number; req: string; reqRevision: number; before: string; after: string }
function setShare(row: PlanRow, actor: string, axis: number, value: number | null): PlanRow {
  const entries = row.entries.slice()
  const shares = { ...entries[axis] }
  if (value === null) delete shares[actor]
  else shares[actor] = value
  entries[axis] = shares
  return { ...row, entries }
}

export function useTable(data: PlanData, writes: Writes, view: PlanView, updateView: (view: PlanView) => void) {
  const { user, notify } = useDevflow()
  const actor = user!.id
  const { current, pending, saved, failure, write } = writes
  const [draft, setDraft] = usePageState<PlanRow | null>('wh.plan.draft', null)
  const [expanded, expand] = usePageState('wh.plan.open', '')
  const [pinned, pin] = usePageState('wh.plan.pin', '')
  const [applied, setApplied] = usePageState<Applied | null>('wh.plan.applied', null)
  const [invalid, setInvalid] = useState<InvalidDates>()
  const members = useMemo(() => new Map(data.members.map(m => [m.id, m.name])), [data.members])
  const requirements = useMemo(() => new Map(data.requirements.map(r => [r.id, r])), [data.requirements])
  const results = useMemo(() => report(data.rows, data.settings, view.query), [data, view.query])
  const totals = useMemo(() => results.scoped ? report(data.rows, data.settings, { ...view.query, ...clearFilters }) : results,
    [data, view.query, results])

  // Pending values stay editable for fast Tab/Enter sequences. Project totals and the export
  // preview only include acknowledged edits. Failed writes are compared to the current server row.
  const rows = useMemo(() => {
    const map = new Map(data.rows.map(item => [item.id, item]))
    if (!failure) for (const { row } of pending) {
      if (row && (map.get(row.id)?.revision ?? 0) < row.revision) map.set(row.id, row)
    }
    if (draft) map.set(draft.id, draft)
    return map
  }, [data.rows, draft, pending, failure])

  function create(row: PlanRow) {
    if (!row.req && !row.title.trim()) { setDraft(row); return }
    const { id, kind, req, title, personId, anchor, until, manual, parallel } = row
    write({ row: { ...row, revision: 1 }, command: { action: 'create', id, kind, req, title, personId, anchor, until, manual, parallel,
      entries: row.entries.map(v => v[actor] ?? null) } })
    setDraft(null)
  }
  function patch(row: PlanRow, patch: Partial<PlanFields>) {
    if (failure || !row.canEdit || Object.entries(patch).every(([k, v]) => row[k as keyof PlanFields] === v)) return
    const updated = { ...row, ...patch }
    updated.person = members.get(updated.personId) || row.person
    if (updated.req) updated.title = requirements.get(updated.req)?.title || row.title
    if (!row.revision) return create(updated)
    write({ command: { action: 'patch', id: row.id, revision: row.revision, patch }, row: { ...updated, revision: row.revision + 1 } })
  }
  const cells = useCells(actor, !!failure, ({ row: initial, before, axis }, clean) => {
    const row = rows.get(initial.id)
    if (!row) return '这条预排已被移除。'
    if (failure) return '请先核对未保存的内容。'
    if (axis < 0) {
      // A changed title requires the same revision comparison as another metadata edit.
      const source = row.title !== before && row.title !== clean ? initial : row
      patch(source, { title: clean })
      return
    }
    const personDays = clean === '' ? null : Number(clean)
    const next = setShare(row, actor, axis, personDays)
    const { err } = schedule(next, data.settings.calendar)
    if (err) return err
    if (!row.revision) create(next)
    else write({ command: { action: 'cell', id: row.id, axis, before: before === '' ? null : Number(before), personDays },
      row: { ...next, revision: row.revision + 1 } })
  })
  useEffect(() => {
    if (!current && !cells.active?.dirty && !draft) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [current, cells.active?.dirty, draft])

  const focusedRow = cells.active?.row.id
  const outside = focusedRow && !results.rows.some(plan => plan.row.id === focusedRow) ? focusedRow : ''
  const { list, pinnedCount } = useMemo(() => {
    const visible = new Map(results.rows.map(plan => [plan.row.id, plan]))
    const project = (row: PlanRow) => inPeriod(schedule(row, data.settings.calendar), results.months)
    for (const [id, plan] of visible) {
      const row = rows.get(id)
      if (row && row !== plan.row) visible.set(id, project(row))
    }
    // 月初遇假期，人天可能全部排在上个月。保留看板上的提测目标，合计和导出仍按实际工作日。
    if (data.settings.apply) {
      const matches = planFilter(view.query)
      for (const row of rows.values()) {
        if (visible.has(row.id) || !row.followTestDate || row.manual || !row.targetDate ||
            row.targetDate < data.today || !results.months.includes(row.targetDate.slice(0, 7)) || !matches(row)) continue
        const req = requirements.get(row.req)
        if (!req || req.submitted || ['待测试', '已验收', '已上线'].includes(req.stage)) continue
        const plan = project(row)
        if (!plan.err && plan.total > 0 && plan.amount === 0) visible.set(row.id, plan)
      }
    }
    // Do not unmount a focused cell when a date or amount change moves its row into another month.
    const extra: PeriodRow[] = []
    for (const id of new Set([draft?.id || pinned, expanded, outside])) {
      if (!id || (visible.has(id) && id !== pinned)) continue
      const row = rows.get(id)
      if (row) { visible.delete(id); extra.push(project(row)) }
    }
    return { list: [...extra, ...[...visible.values()].sort(comparePlanDates)], pinnedCount: extra.length }
  }, [draft, pinned, expanded, outside, rows, results, data.settings, data.today, requirements, view.query])
  function change(delta: Partial<PlanView>) {
    if (delta.query) {
      expand(draft?.id || '')
      pin(draft?.id || '')
      setInvalid(undefined)
      cells.setError('')
    }
    updateView({ ...view, ...delta })
  }
  function toggle(id: string) {
    if (id === pinned && expanded === id && !draft) pin('')
    expand(expanded === id ? '' : id)
    setInvalid(undefined)
    cells.setError('')
  }
  function restore(row: PlanRow) {
    setDraft(row)
    expand(row.id)
    pin(row.id)
    setInvalid(undefined)
    cells.setError('')
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.wpOpen .wpTitleInput')?.focus())
  }
  function add() {
    const anchor = results.months.includes(data.today.slice(0, 7)) ? data.today : results.months[0] + '-01'
    const row: PlanRow = draft || { id: crypto.randomUUID(), title: '', req: '', kind: view.query.kind || '需求', anchor, until: '',
      manual: false, parallel: false, person: user!.name, personId: actor, creatorId: actor, revision: 0,
      canEdit: true, canRemove: true, history: [], entries: axes.map(() => ({})) }
    updateView({ ...view, detailed: true, query: { ...view.query, ...clearFilters } })
    restore(row)
  }
  function remove(row: PlanRow) {
    if (!row.revision) setDraft(null)
    else write({ command: { action: 'remove', id: row.id, revision: row.revision }, done: () => notify('已移除预排，需求和已登记工时保留。') })
    expand('')
    pin('')
    setInvalid(undefined)
  }
  function apply(plan: PeriodRow, req?: PlanRequirement) {
    if (!data.permissions.log || !data.settings.apply || !req?.canApply || current || !plan.total || !plan.end ||
      req.expectedTestDate === plan.end || invalid?.id === plan.row.id || !plan.row.revision) return
    const { id, revision } = plan.row
    const before = req.expectedTestDate, after = plan.end
    return () => write({ command: { action: 'apply', id, revision, reqRevision: req.revision, before, after },
      done: result => {
        if (result.reqRevision != null) setApplied({ rowId: id, settingsRevision: data.settings.revision, revision: result.row?.revision ?? revision, req: req.id, reqRevision: result.reqRevision, before, after })
      } })
  }
  const req = applied && requirements.get(applied.req)
  const undo = applied && applied.settingsRevision === data.settings.revision && data.permissions.log && data.settings.apply && req?.canApply && req.revision === applied.reqRevision &&
    req.expectedTestDate === applied.after && rows.get(applied.rowId)?.revision === applied.revision ? () => {
      write({ command: { action: 'undo', id: applied.rowId, revision: applied.revision, reqRevision: applied.reqRevision,
        before: applied.after, after: applied.before }, done: () => { setApplied(null); notify('已恢复原预计提测日。') } })
    } : undefined
  const lastRow = saved?.action === 'cell' ? rows.get(saved.id) : null
  const savedCell = lastRow && saved?.action === 'cell' && cells.active?.row.id === saved.id && cells.active.axis === saved.axis
    ? { id: saved.id, axis: saved.axis, amount: schedule(lastRow, data.settings.calendar).values[saved.axis] } : null
  const message = failure ? '有修改未保存，请核对' : cells.error || (cells.active?.dirty ? '输入中…' : current ? '保存中…'
    : draft ? '填写名称或关联需求后自动保存' : saved ? user!.name + ' · 已保存' + (savedCell ? ' · ' + axes[savedCell.axis] + '共 ' + savedCell.amount + ' 人天' : '')
    : data.permissions.log ? '点格填人天，自动保存' : '只读')
  return { applied, setApplied, undo, apply, results, totals, list, pinnedCount, requirements, members, change, add, restore,
    cells, savedCell, message, invalid, setInvalid, expanded, toggle, patch, remove }
}
