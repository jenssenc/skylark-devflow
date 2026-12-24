import { useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Input } from '../ui'
import { Btn } from '../work/controls'
import { useDevflow } from '../client'
import { effectiveStepMinutes, fmtHours, parseHoursInput, whGetWeek, whMutate, type TargetKind, type WorkKind } from './api'

export interface InlineHoursState {
  value: string
  setValue: (v: string) => void
  ruleLoading: boolean
  locked: boolean
  required: boolean
  today: string
  stepMinutes: number
  error: string
  canLog: boolean
  /**
   * Call ONLY AFTER the parent workflow command (delivery / fix / maintenance) succeeds.
   * Uses a stable operationId per mount/draft so retrying work-hours NEVER re-submits delivery!
   */
  submitHours: (opts: {
    targetKind: TargetKind
    targetId: string
    workKind: WorkKind
    note: string
    sourceRef?: string
  }) => Promise<{ skipped: boolean; hours?: number }>
  validateBeforeParent: () => string | null
}

export function useInlineHours(value: string, setValue: (v: string) => void): InlineHoursState {
  const { project, user } = useDevflow()
  const qc = useQueryClient()
  const opRef = useRef(crypto.randomUUID())

  const weekQuery = useQuery({
    queryKey: ['wh', 'inline', user?.id, project?.id],
    enabled: Boolean(project?.id && user?.kind === 'human'),
    queryFn: ({ signal }) => whGetWeek({ projectId: project!.id }, signal),
    staleTime: 15000,
  })

  const data = weekQuery.data
  const today = data?.today || ''
  const month = today.slice(0, 7)
  const monthRow = month ? data?.months?.[month] : undefined
  const locked = Boolean(monthRow?.locked)
  const required = Boolean(data?.rule?.requireOnDeliver && !locked)
  const stepMinutes = data ? effectiveStepMinutes(data.rule, monthRow, month) : 15
  const canLog = data ? data.permissions.log : false

  const validateBeforeParent = (): string | null => {
    const raw = value.trim()
    if (weekQuery.isLoading) {
      return raw ? '正在核对工时规则，请稍候再提交' : null
    }
    if (!canLog || locked) return null
    if (!raw) {
      if (required) return '当前项目要求提交时填写本次实际工时'
      return null
    }
    const parsed = parseHoursInput(raw, stepMinutes)
    if (!parsed.valid) return parsed.error || '请检查本次工时格式'
    if (parsed.minutes <= 0) return '顺手登记工时需大于 0 小时'
    return null
  }

  const submitHours: InlineHoursState['submitHours'] = async opts => {
    const raw = value.trim()
    if (!project?.id || !raw) return { skipped: true }
    const snapshot = data ?? (await whGetWeek({ projectId: project.id }))
    const liveToday = snapshot.today
    const liveMonth = liveToday.slice(0, 7)
    const liveMonthRow = snapshot.months?.[liveMonth]
    if (!snapshot.permissions.log || liveMonthRow?.locked) return { skipped: true }
    const liveStep = effectiveStepMinutes(snapshot.rule, liveMonthRow, liveMonth)
    const parsed = parseHoursInput(raw, liveStep)
    if (!parsed.valid || parsed.minutes <= 0) {
      throw new Error(parsed.error || '请检查本次工时格式')
    }
    await whMutate(
      '/wh/entries',
      {
        action: 'create',
        projectId: project.id,
        operationId: opRef.current,
        workDate: liveToday,
        targetKind: opts.targetKind,
        targetId: opts.targetId,
        workKind: opts.workKind,
        minutes: parsed.minutes,
        note: opts.note,
        sourceRef: opts.sourceRef,
      },
      user?.id,
    )
    opRef.current = crypto.randomUUID()
    await qc.invalidateQueries({ queryKey: ['wh'] })
    return { skipped: false, hours: fmtHours(parsed.minutes) }
  }

  return {
    value,
    setValue,
    ruleLoading: weekQuery.isLoading,
    locked,
    required,
    today,
    stepMinutes,
    error: validateBeforeParent() || '',
    canLog,
    submitHours,
    validateBeforeParent,
  }
}

export function InlineHoursField({ state, hoursError }: { state: InlineHoursState; hoursError?: string }) {
  if (!state.canLog && !state.ruleLoading) return null
  if (state.locked) {
    return <small>{state.today.slice(0, 7)} 已封存，本次交付仍可正常提交（不登记工时）。</small>
  }
  return (
    <div className="fields">
      <Input
        label={state.required ? '本次工时（小时，必填）' : '本次工时（小时，可选）'}
        inputMode="decimal"
        placeholder={`按 ${fmtHours(state.stepMinutes)} 小时递增填写，留空稍后补录`}
        value={state.value}
        required={state.required}
        onChange={e => state.setValue(e.target.value)}
      />
      <div className="row wrap">
        <small>{state.today || '今日'}</small>
        {[0.5, 1, 2, 4, 8].map(n => (
          <Btn
            key={n}
            size="sm"
            className={state.value.trim() === String(n) ? 'chosen' : ''}
            onClick={() => state.setValue(String(n))}
          >
            {n} h
          </Btn>
        ))}
      </div>
      {hoursError && <Alert tone="warning" title="交付已提交，但工时保存未完成">{hoursError}</Alert>}
    </div>
  )
}
