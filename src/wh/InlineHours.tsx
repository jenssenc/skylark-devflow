import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock3, Plus } from 'lucide-react'
import { Alert, Input } from '../ui'
import { Btn, Link } from '../work/controls'
import { useDevflow } from '../client'
import {
  canWh, effectiveMinutesPerDay, fmtNum, maxDailyDays, parsePersonDays, sumPersonDays,
  whGetWeek, whMutate, WhError, type TargetKind, type WorkKind,
} from './api'
import './inline.css'

type InlineTarget = { targetKind: TargetKind; targetId: string }
type HoursDetails = InlineTarget & { workKind: WorkKind; note: string; sourceRef?: string }
type Submission = HoursDetails & { action: 'create'; projectId: string; operationId: string; workDate: string; personDays: number }

export interface InlineHoursState {
  value: string
  setValue: (v: string) => void
  ruleLoading: boolean
  locked: boolean
  required: boolean
  today: string
  workDate: string
  setDate: (v?: string) => void
  priorDays: number | null
  nextTotal: number | null
  error: string
  canLog: boolean
  checkingReceipt: boolean
  /** 在交付、修复或维护完成后单独登记。重试工时始终沿用自己的操作号。 */
  submitHours: (opts: HoursDetails) => Promise<{ skipped: boolean; personDays?: number }>
  validateBeforeParent: () => string | null
}

export function useInlineHours(value: string, setValue: (v: string) => void, target?: InlineTarget): InlineHoursState {
  const { project, user } = useDevflow()
  const qc = useQueryClient()
  const [date, setDate] = useState<string>()
  const [operationId] = useState(() => crypto.randomUUID())
  const [pending, setPending] = useState<Submission | null>(null)
  const enabled = Boolean(project?.id && canWh(user, 'wh_log'))
  const weekQuery = useQuery({
    queryKey: ['wh', 'inline', user?.id, project?.id],
    enabled,
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id }, signal),
    retry: false,
  })
  const week = enabled ? weekQuery.data : undefined
  const today = week?.today || ''
  const workDate = date ?? today
  const canLog = Boolean(week?.permissions.log)
  const locked = Boolean(week?.months[today.slice(0, 7)]?.locked)
  const required = Boolean(week?.rule.requireOnDeliver && !locked)
  const inWeek = week?.days.some(day => day.date === workDate)
  const dayQuery = useQuery({
    queryKey: ['wh', 'inline', user?.id, project?.id, workDate],
    enabled: canLog && !locked && Boolean(workDate && workDate <= today && !inWeek),
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: workDate }, signal),
    retry: false,
  })
  const day = inWeek ? week : dayQuery.data
  const entries = day?.entries.filter(entry => entry.workDate === workDate)
  const priorDays = entries && target ? sumPersonDays(entries.filter(e => e.targetKind === target.targetKind && e.targetId === target.targetId)) : null
  const month = workDate.slice(0, 7)
  const monthRow = day?.months[month]
  const minutesPerDay = day ? effectiveMinutesPerDay(day.rule, monthRow, month) : 480
  const raw = value.trim()
  const parsed = parsePersonDays(raw, minutesPerDay)

  const validateBeforeParent = (): string | null => {
    if (!enabled || pending) return null
    if (weekQuery.isLoading) return '正在核对工时规则，请稍后提交'
    if (!canLog || locked) return raw ? '无法登记本次工时，请清除后再提交' : null
    if (!raw) return required ? '当前项目要求提交时填写本次实际工时' : null
    if (!workDate || workDate > today) return '请选择今天或更早的实际工作日'
    if (!inWeek && dayQuery.error) return dayQuery.error.message
    if (!day) return '正在核对所选工作日，请稍后提交'
    if (monthRow?.locked) return month + ' 已封存，请选择其他工作日'
    if (!parsed.valid) return parsed.error
    if (parsed.personDays === 0) return '本次新增须大于 0 人天'
    if (entries && entries.reduce((n, e) => n + e.minutes, 0) + parsed.minutes > 1440) {
      return '当天累计不能超过 ' + maxDailyDays(minutesPerDay) + ' 人天'
    }
    return null
  }

  const submitHours: InlineHoursState['submitHours'] = async opts => {
    if (!enabled || !project || !raw) return { skipped: true }
    const error = validateBeforeParent()
    if (error) throw new Error(error)
    // 交付成功但工时回执未知时，保留原工作日及完整请求，避免切日或编辑后重复追加。
    const body: Submission = pending ?? {
      ...opts,
      action: 'create', projectId: project.id, operationId, workDate, personDays: parsed.personDays,
    }
    try {
      await whMutate('/wh/entries', body, user?.id)
    } catch (e) {
      setDate(body.workDate)
      if (e instanceof WhError && e.code === 'OUTCOME_UNKNOWN') setPending(body)
      throw e
    }
    await qc.invalidateQueries({ queryKey: ['wh'] })
    return { skipped: false, personDays: body.personDays }
  }
  const error = validateBeforeParent() || ''
  return {
    value, setValue, ruleLoading: enabled && weekQuery.isLoading, locked, required, today, workDate, setDate,
    priorDays, nextTotal: priorDays !== null && raw && !error && !pending ? fmtNum(priorDays + parsed.personDays) : null,
    error, canLog, checkingReceipt: Boolean(pending), submitHours, validateBeforeParent,
  }
}

export function InlineHoursField({ state, hoursError }: { state: InlineHoursState; hoursError?: string }) {
  const [expanded, setExpanded] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  if (!state.canLog) return state.ruleLoading ? <small>正在核对工时规则…</small> : null
  if (state.locked && !state.value) {
    return <small>{state.today.slice(0, 7)} 已封存，本次交付仍可正常提交。</small>
  }
  const open = expanded || state.required || Boolean(state.value)
  const label = state.workDate === state.today ? '今天' : state.workDate
  function expand() {
    setExpanded(true)
    requestAnimationFrame(() => {
      body.current?.querySelector<HTMLInputElement>('input[inputmode=decimal]')?.focus({ preventScroll: true })
      body.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  function collapse() {
    state.setValue('')
    state.setDate()
    setExpanded(false)
  }
  return (
    <div className="whInline">
      <div className="row wrap">
        <Clock3 size={15} aria-hidden />
        <span>{label}此项已记 {state.priorDays === null ? '—' : fmtNum(state.priorDays) + ' 人天'}</span>
        <span className="grow" />
        {!open ? <Link icon={Plus} onClick={expand}>记本次工时</Link>
          : state.required ? <span className="pill orange">本次必填</span>
          : !state.checkingReceipt && <Link onClick={collapse}>稍后补记</Link>}
      </div>
      {open ? (
        <div ref={body} className="whInlineBody">
          <div className="whInlineFields">
            <Input label="实际工作日" type="date" max={state.today} disabled={state.checkingReceipt} value={state.workDate} onChange={e => state.setDate(e.target.value)} />
            <Input label="本次新增工时（人天）" inputMode="decimal" placeholder="如 0.25" value={state.value}
              required={state.required} disabled={state.checkingReceipt} onChange={e => state.setValue(e.target.value)} />
          </div>
          <div className="row wrap">
            {[0.25, 0.5, 1].map(n => (
              <Btn key={n} size="sm" disabled={state.checkingReceipt} aria-pressed={Number(state.value) === n}
                className={Number(state.value) === n ? 'chosen' : ''} onClick={() => state.setValue(String(n))}>
                +{n} 人天
              </Btn>
            ))}
          </div>
          <small role="status" className={state.value && state.error ? 'red' : ''}>
            {state.checkingReceipt ? '重试将核对原工时记录。' : state.value && state.error ? state.error
              : state.nextTotal !== null ? <>随提交新增 {Number(state.value)} 人天，此项当天合计 {state.nextTotal} 人天。</>
              : '只填本次新增的实际投入，最小填写单位为 0.01 人天。'}
          </small>
        </div>
      ) : <small>可在「我的工时」补记。</small>}
      {hoursError && <Alert tone="warning" title="工作已提交，工时尚未确认">{hoursError}</Alert>}
    </div>
  )
}
