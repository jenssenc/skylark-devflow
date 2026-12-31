import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock3, Plus } from 'lucide-react'
import { Alert, Input } from '../ui'
import { Btn, Link } from '../work/controls'
import { useDevflow } from '../client'
import { rememberReceipt } from '../pendingReceipts'
import {
  canWh, effectiveMinutesPerDay, fmtNum, parsePersonDays, sumPersonDays, validWorkDate,
  whGetItemSummary, whGetOperation, whGetWeek, whMutate, WhError,
  type TargetKind, type WhItemSummary, type WorkKind,
} from './api'
import './inline.css'

type InlineTarget = {
  completedAt?: string
  targetKind: TargetKind
  targetId: string
  reqId?: string
  optionalOnly?: boolean
  disabled?: boolean
}
type HoursDetails = { targetKind: TargetKind; targetId: string; workKind: WorkKind; note: string; sourceRef?: string }
type Submission = HoursDetails & { action: 'create'; projectId: string; operationId: string; workDate: string; personDays: number }

export interface InlineHoursState {
  value: string
  setValue: (v: string) => void
  target?: InlineTarget
  ruleLoading: boolean
  locked: boolean
  required: boolean
  today: string
  workDate: string
  setDate: (v?: string) => void
  priorDays: number | null
  nextTotal: number | null
  itemSummary?: WhItemSummary
  nextItemTotal: number | null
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
  const [pending, setPending] = useState<{ body: Submission; actorId: string } | null>(null)
  const enabled = Boolean(!target?.disabled && project?.id && canWh(user, 'wh_log'))
  const weekQuery = useQuery({
    queryKey: ['wh', 'inline', user?.id, project?.id],
    enabled,
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id }, signal),
    retry: false,
  })
  const week = enabled ? weekQuery.data : undefined
  const today = week?.today || ''
  const finishDay = target?.completedAt && Number.isFinite(Date.parse(target.completedAt)) && week ? new Intl.DateTimeFormat('sv-SE', {
    timeZone: week.rule.timezone || 'Asia/Shanghai',
  }).format(new Date(target.completedAt)) : ''
  const workDate = date ?? (finishDay || today)
  const canLog = Boolean(week?.permissions.log)
  const locked = Boolean(week?.months[workDate.slice(0, 7)]?.locked)
  const required = Boolean(!target?.optionalOnly && week?.rule.requireOnDeliver && !locked)
  const validDate = validWorkDate(workDate) && workDate <= today
  const inWeek = validDate && week?.days.some(day => day.date === workDate)
  const dayQuery = useQuery({
    queryKey: ['wh', 'inline', user?.id, project?.id, workDate],
    enabled: canLog && !locked && validDate && !inWeek,
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id, date: workDate }, signal),
    retry: false,
  })
  const summaryQuery = useQuery({
    queryKey: ['wh', 'item-summary', user?.id, project?.id, target?.targetKind, target?.targetId, target?.reqId || ''],
    enabled: Boolean(enabled && canLog && target?.targetId),
    queryFn: ({ signal }) =>
      whGetItemSummary(
        { projectId: project!.id, targetKind: target!.targetKind, targetId: target!.targetId, reqId: target?.reqId },
        signal,
      ),
    retry: false,
  })
  const day = inWeek ? week : validDate ? dayQuery.data : undefined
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
    if (!validDate) return '请选择今天或更早的实际工作日'
    if (!inWeek && dayQuery.error) return dayQuery.error.message
    if (!day) return '正在核对所选工作日，请稍后提交'
    if (monthRow?.locked) return month + ' 已封存，请选择其他工作日'
    if (!parsed.valid) return parsed.error
    if (parsed.personDays === 0) return '本次实际工时须大于 0 人天'
    return null
  }

  const submitHours: InlineHoursState['submitHours'] = async opts => {
    if (!enabled || !project || !user || !raw) return { skipped: true }
    const error = validateBeforeParent()
    if (error) throw new Error(error)
    // 交付成功但工时回执未知时，保留原工作日及完整请求，避免切日或编辑后重复追加。
    const body: Submission = pending?.body ?? {
      ...opts,
      action: 'create', projectId: project.id, operationId, workDate, personDays: parsed.personDays,
    }
    if (pending) {
      if (pending.actorId !== user.id || body.projectId !== project.id) throw new Error('账号或项目已切换，请回原项目核对工时回执')
      try {
        await whGetOperation(body.projectId, body.operationId)
        rememberReceipt(user.id, body.projectId, body.operationId, false)
        await qc.invalidateQueries({ queryKey: ['wh'] })
        return { skipped: false, personDays: body.personDays }
      } catch (e) {
        if (!(e instanceof WhError && e.status === 404 && e.code === 'NOT_FOUND')) {
          throw new Error('暂时无法核对原工时回执，请稍后重试')
        }
      }
    }
    try {
      await whMutate('/wh/entries', body, user.id)
    } catch (e) {
      setDate(body.workDate)
      if (e instanceof WhError && e.code === 'OUTCOME_UNKNOWN') setPending({ body, actorId: user.id })
      throw e
    }
    await qc.invalidateQueries({ queryKey: ['wh'] })
    return { skipped: false, personDays: body.personDays }
  }
  const error = validateBeforeParent() || ''
  const itemSummary = summaryQuery.data
  const baseItemDays = itemSummary ? itemSummary.myItemDays : priorDays
  return {
    value, setValue, target, ruleLoading: enabled && weekQuery.isLoading, locked, required, today, workDate, setDate,
    priorDays,
    nextTotal: priorDays !== null && raw && !error && !pending ? fmtNum(priorDays + parsed.personDays) : null,
    itemSummary,
    nextItemTotal: baseItemDays !== null && raw && !error && !pending ? fmtNum(baseItemDays + parsed.personDays) : null,
    error, canLog, checkingReceipt: Boolean(pending), submitHours, validateBeforeParent,
  }
}

export function InlineHoursField({ state, hoursError }: { state: InlineHoursState; hoursError?: string }) {
  const [expanded, setExpanded] = useState(() => !state.target?.optionalOnly &&
    (state.target?.targetKind === 'task' || state.target?.targetKind === 'requirement'))
  const [showDate, setShowDate] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  if (state.target?.disabled) return null
  if (!state.canLog) return state.ruleLoading ? <small>正在核对工时规则…</small> : null
  if (state.locked && !state.value) {
    return <small>{state.workDate.slice(0, 7)} 已封存，本次交付仍可正常提交。</small>
  }
  const open = expanded || state.required || Boolean(state.value)
  const dateVisible = showDate || Boolean(state.today && state.workDate !== state.today)
  const summary = state.itemSummary
  const kind = state.target?.targetKind
  const itemWord = kind === 'requirement' ? '此需求' : kind === 'task' ? '此子任务' : kind === 'bug' ? '此缺陷' : '此事项'
  const loggedText = summary
    ? `${itemWord}你已记 ${fmtNum(summary.myItemDays)} 人天` + (kind === 'requirement' && summary.subtaskDays > 0 ? ` · ${summary.team?'':'本人'}子任务合计 ${fmtNum(summary.subtaskDays)} 人天` : '')
    : `${itemWord}已记 ${state.priorDays === null ? '—' : fmtNum(state.priorDays) + ' 人天'}`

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
    setShowDate(false)
    setExpanded(false)
  }

  return (
    <div className="whInline">
      <div className="row wrap">
        <Clock3 size={15} aria-hidden />
        <span>{loggedText}</span>
        <span className="grow" />
        {!open ? <Link icon={Plus} onClick={expand}>记本次工时</Link>
          : state.required ? <span className="pill orange">本次必填</span>
          : !state.checkingReceipt && <Link onClick={collapse}>稍后补记</Link>}
      </div>
      {open ? (
        <div ref={body} className="whInlineBody">
          {kind === 'requirement' && summary && (summary.subtaskDays > 0 || summary.estimateDays !== null) && (
            <div className="whInlineSubtaskNote">
              {summary.subtaskDays > 0
                ? <>{summary.team?'':'本人'}子任务已记 <b>{fmtNum(summary.subtaskDays)}</b> 人天，已计入需求，勿重复填写</>
                : <>需求预估 <b>{fmtNum(summary.estimateDays!)}</b> 人天</>}
              {summary.subtaskDays > 0 && summary.estimateDays !== null && <>（需求预估 {fmtNum(summary.estimateDays)} 人天）</>}
              。
            </div>
          )}
          {kind === 'task' && summary?.reqId && (
            <div className="whInlineSubtaskNote">
              子任务工时会自动累加到所属需求（{summary.reqId}）的总工时中。
            </div>
          )}
          <div className={'whInlineFields' + (dateVisible ? ' has-date' : '')}>
            <Input
              label="本次实际工时（人天）"
              inputMode="decimal"
              placeholder="例如 1.5 或 3"
              value={state.value}
              required={state.required}
              disabled={state.checkingReceipt}
              onChange={e => state.setValue(e.target.value)}
            />
            {dateVisible && (
              <Input
                label="实际工作日"
                type="date"
                max={state.today}
                disabled={state.checkingReceipt}
                value={state.workDate}
                onChange={e => state.setDate(e.target.value)}
              />
            )}
          </div>
          <div className="row wrap">
            {[0.25, 0.5, 1].map(n => (
              <Btn key={n} size="sm" disabled={state.checkingReceipt} aria-pressed={Number(state.value) === n}
                className={Number(state.value) === n ? 'chosen' : ''} onClick={() => state.setValue(String(n))}>
                +{n} 人天
              </Btn>
            ))}
          </div>
          <div className="wh-date-bar">
            <span>记账日期：{state.workDate === state.today ? '今天（默认按当前月份统计）' : state.workDate}</span>
            {!state.checkingReceipt && (
              <Link onClick={() => {
                if (dateVisible) {
                  state.setDate(state.today)
                  setShowDate(false)
                } else {
                  setShowDate(true)
                }
              }}>
                {dateVisible ? '恢复今天' : '修改日期'}
              </Link>
            )}
          </div>
          <small role="status" className={state.value && state.error ? 'red' : ''}>
            {state.checkingReceipt ? '重试将核对原工时记录。' : state.value && state.error ? state.error
              : state.nextItemTotal !== null ? (
                <>
                  随提交登记 {Number(state.value)} 人天，{itemWord}你累计 {state.nextItemTotal} 人天
                  {kind === 'requirement' && summary && summary.subtaskDays > 0
                    ? `（${summary.team?'':'本人'}含子任务合计 ${fmtNum(summary.reqTotalDays + Number(state.value))} 人天）`
                    : ''}
                  。
                </>
              ) : '只填本人本次新增投入，已登记的工时无需重复填写。'}
          </small>
        </div>
      ) : <small>可在提测或交付时填写实际投入，也可随时补记。</small>}
      {hoursError && <Alert tone="warning" title="工作已提交，工时尚未确认">{hoursError}</Alert>}
    </div>
  )
}
