import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { fmtNum, personDayValue } from '../api'
import { axes, type PeriodRow, type PlanRow } from '../plan'

export const rowName = (row: PlanRow) => row.req || row.title || '新事项'
const mine = (row: PlanRow, axis: number, actor: string) => axis < 0 ? row.title : String(row.entries[axis][actor] ?? '')
type Cell = { row: PlanRow; axis: number; before: string; raw: string; dirty: boolean; error: string }
type Save = (cell: Cell, clean: string) => string | undefined

// Capture the personal value on focus. Live updates can change other shares and totals,
// but they must not silently change the comparison value under the current editor.
export function useCells(actor: string, blocked: boolean, commit: Save) {
  const [active, setActive] = useState<Cell>()
  const current = useRef<Cell | undefined>(undefined)
  const [error, setError] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const save = useRef(commit)
  save.current = commit
  function activate(cell?: Cell) {
    current.current = cell
    setActive(cell)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function flush() {
    window.clearTimeout(timer.current)
    const cell = current.current
    if (!cell?.dirty) return true
    if (blocked) return false
    const raw = cell.raw.trim()
    let error = ''
    if (cell.axis < 0 && !raw && cell.row.revision) error = '请填写事项名称。'
    if (cell.axis >= 0 && raw && (personDayValue(raw) === null || Number(raw) > 1095)) {
      error = '请填 0～1,095 人天，按 0.01 人天递增，最多两位小数。'
    }
    const clean = cell.axis < 0 || !raw ? raw : String(Number(raw))
    if (!error && clean !== cell.before) error = save.current(cell, clean) || ''
    setError(error)
    activate(error ? { ...cell, error } : { ...cell, before: clean, dirty: false, error: '' })
    return !error
  }
  function fieldKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    const el = event.currentTarget
    if (event.key === 'Escape') {
      event.preventDefault()
      window.clearTimeout(timer.current)
      setError('')
      activate()
      el.blur()
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'Enter' ? event.shiftKey ? -1 : 1 : 0
    if (!step) return
    event.preventDefault()
    if (!flush()) return
    const column = Array.from(el.closest('table')!.querySelectorAll<HTMLInputElement>('input[data-axis="' + el.dataset.axis + '"]:enabled'))
    const next = column[column.indexOf(el) + step]
    if (next) next.focus()
    else el.blur()
  }
  function props(row: PlanRow, axis: number, display: string, focused?: Cell) {
    const initial = (): Cell => {
      const before = mine(row, axis, actor)
      return { row, axis, before, raw: before, dirty: false, error: '' }
    }
    const input = (raw: string, composing: boolean) => {
      window.clearTimeout(timer.current)
      activate({ ...(current.current || initial()), raw, dirty: true, error: '' })
      setError('')
      if (!composing) timer.current = window.setTimeout(flush, 360)
    }
    return {
      value: focused ? focused.raw : display,
      readOnly: blocked, 'data-axis': axis, spellCheck: false, autoComplete: 'off', 'aria-invalid': !!focused?.error,
      onFocus: (event: React.FocusEvent<HTMLInputElement>) => {
        const el = event.currentTarget
        const cell = initial()
        activate(cell)
        setError('')
        if (axis >= 0) queueMicrotask(() => {
          if (current.current === cell && document.activeElement === el) el.select()
        })
      },
      onBlur: () => {
        if (current.current?.row.id !== row.id || current.current.axis !== axis) return
        flush()
        activate()
      },
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => input(e.target.value, (e.nativeEvent as InputEvent).isComposing),
      onCompositionStart: () => window.clearTimeout(timer.current),
      onCompositionEnd: (e: React.CompositionEvent<HTMLInputElement>) => input(e.currentTarget.value, false),
      onKeyDown: fieldKeys,
    }
  }
  return { active, props, error, setError, actor }
}

export function shares(row: PlanRow, axis: number, members: Map<string, string>) {
  return Object.entries(row.entries[axis]).map(([id, value]) =>
    (id === 'others' ? '其他成员' : (members.get(id.split(':').at(-1)!) || '原成员') +
      (id.startsWith('task:') ? ' · '+id.split(':')[1] : '')) + ' ' + value + ' 人天')
}
export function DayCell({ plan, axis, cells, members, editable, saved, personal }: {
  plan: PeriodRow; axis: number; cells: ReturnType<typeof useCells>; members: Map<string, string>; editable: boolean; saved: boolean; personal?: Cell
}) {
  const { row, values, amount, total, parts } = plan
  const role = axes[axis]
  const others = fmtNum(values[axis] - (row.entries[axis][cells.actor] ?? 0))
  const people = shares(row, axis, members)
  const value = people.length ? String(values[axis]) : ''
  const note = personal?.error ? '请核对' : others ? '另有 ' + others : saved && !personal?.dirty ? '已存' : '本人'
  const description = role + ' · ' + (people.join('、') || '未填') + '。' + (amount !== total ? '本期 ' + parts[axis] + ' 人天。' : '')
    + (editable ? '只修改本人的估时，按 0.01 人天递增。' : '')
  return <td className="wpRole" data-label={role} title={description}>
    {editable ? <label className={'wpCell' + (personal ? ' wpFocus' : '') + (personal?.error ? ' wpInvalid' : '')}>
      <input type="text" inputMode="decimal" className={(personal?.raw ?? value).length > 5 ? 'wpLongNumber' : undefined} aria-label={rowName(row) + ' ' + role + '估时'} aria-description={personal?.error || description}
        placeholder={personal ? '我填' : '—'} {...cells.props(row, axis, value, personal)} />
      {personal && <small aria-hidden="true">{note}</small>}
    </label> : <span>{value || '—'}</span>}
  </td>
}
