import { useState } from 'react'
import { Alert, Input, Select, Textarea } from '../ui'
import { Btn, Link, Reference, Sheet } from '../work/controls'
import { useDevflow } from '../client'
import { fmtNum, WH_CORE_KINDS, type WorkKind } from './api'
import { useInlineHours } from './InlineHours'
import type { QuickHoursTarget } from '../workHours'

const QUICK_DAYS = [0.25, 0.5, 1, 2, 3, 5]

function defaultKindFor(target: QuickHoursTarget): WorkKind {
  if (target.defaultKind) return target.defaultKind
  return target.targetKind === 'bug' ? '缺陷修复' : '需求开发'
}

function QuickHoursDialog({ target, close }: { target: QuickHoursTarget; close: () => void }) {
  const { navigate, notify } = useDevflow()
  const [days, setDays] = useState('')
  const [workKind, setWorkKind] = useState<WorkKind>(() => defaultKindFor(target))
  const [note, setNote] = useState('')
  const [showDate, setShowDate] = useState(false)
  const state = useInlineHours(days, setDays, {
    targetKind: target.targetKind,
    targetId: target.targetId,
    reqId: target.reqId,
  })

  async function submit() {
    if (!days.trim()) throw new Error('请输入实际工时（人天）')
    const preErr = state.validateBeforeParent()
    if (preErr) throw new Error(preErr)
    const res = await state.submitHours({
      targetKind: target.targetKind,
      targetId: target.targetId,
      workKind,
      note: note.trim() || target.title,
    })
    if (!res.skipped) notify('已登记 ' + target.targetId + ' · ' + fmtNum(res.personDays ?? 0) + ' 人天')
    close()
  }

  const disabled = state.ruleLoading || state.locked || !state.canLog || !days.trim() || Boolean(state.error)
  const summary = state.itemSummary
  const dateVisible = showDate || Boolean(state.today && state.workDate !== state.today)
  const isReq = target.targetKind === 'requirement'

  return (
    <Sheet
      title="登记工时"
      close={close}
      label="保存工时"
      disabled={disabled}
      submit={submit}
      other={
        <Link onClick={() => { close(); navigate('wh-entry', target.targetKind + ':' + target.targetId) }}>
          完整登记页
        </Link>
      }
    >
      <Reference item={{ id: target.targetId, title: target.title }} />
      {state.locked && <Alert tone="warning" title="当月工时已封存">当前月份已封存，无法新增工时记录。</Alert>}
      {!state.ruleLoading && !state.canLog && !state.locked && <Alert tone="warning" title="暂无登记权限">当前账号未开通工时登记权限。</Alert>}
      {summary && (summary.myItemDays > 0 || (isReq && summary.subtaskDays > 0) || (target.targetKind === 'task' && summary.reqId)) && (
        <div className="whInlineSubtaskNote">
          {isReq ? (
            <>
              此需求你已登记 <b>{fmtNum(summary.myItemDays)}</b> 人天
              {summary.subtaskDays > 0 && <> · {summary.team?'':'本人'}子任务已记 <b>{fmtNum(summary.subtaskDays)}</b> 人天</>}
              {summary.estimateDays !== null && <> · 需求预估 {fmtNum(summary.estimateDays)} 人天</>}
            </>
          ) : target.targetKind === 'task' ? (
            <>
              此子任务你已登记 <b>{fmtNum(summary.myItemDays)}</b> 人天
              {summary.reqId && <> · 将自动计入所属需求（{summary.reqId}）总工时</>}
            </>
          ) : (
            <>此缺陷你已登记 <b>{fmtNum(summary.myItemDays)}</b> 人天</>
          )}
        </div>
      )}
      <div className="fields">
        <Input
          label="实际工时（人天）"
          placeholder="例如 0.5、2 或 5"
          inputMode="decimal"
          value={days}
          disabled={state.locked || !state.canLog}
          onChange={e => setDays(e.target.value)}
          autoFocus
        />
        <div className="row wrap">
          {QUICK_DAYS.map(step => (
            <Btn
              key={step}
              size="sm"
              variant={days.trim() === String(step) ? 'primary' : 'secondary'}
              disabled={state.locked || !state.canLog}
              onClick={() => setDays(String(step))}
            >
              {step} 人天
            </Btn>
          ))}
        </div>
        {state.nextItemTotal !== null && (
          <small>
            保存后此事项你累计 {fmtNum(state.nextItemTotal)} 人天
            {isReq && summary && summary.subtaskDays > 0
              ? `（${summary.team?'':'本人'}含子任务合计 ${fmtNum(summary.reqTotalDays + Number(days.trim()))} 人天）`
              : ''}
          </small>
        )}
        {state.error && <small className="red">{state.error}</small>}
      </div>
      <Select
        label="工作类型"
        options={WH_CORE_KINDS.map(value => ({ value, label: value }))}
        value={workKind}
        disabled={state.locked || !state.canLog}
        onValueChange={v => { if (v) setWorkKind(v as WorkKind) }}
      />
      <div className="wh-date-bar">
        <span>记账日期：{state.workDate === state.today ? '今天（默认按当前月份统计）' : state.workDate}</span>
        {!state.locked && state.canLog && (
          <Link onClick={() => {
            if (dateVisible) {
              state.setDate()
              setShowDate(false)
            } else {
              setShowDate(true)
            }
          }}>
            {dateVisible ? '恢复今天' : '补录其他日期'}
          </Link>
        )}
      </div>
      {dateVisible && (
        <Input
          type="date"
          label="工作日期"
          value={state.workDate}
          max={state.today || undefined}
          disabled={state.locked || !state.canLog}
          onChange={e => state.setDate(e.target.value)}
        />
      )}
      <Textarea
        label="备注（选填）"
        rows={2}
        maxLength={500}
        placeholder="简述本次处理内容"
        value={note}
        disabled={state.locked || !state.canLog}
        onChange={e => setNote(e.target.value)}
      />
    </Sheet>
  )
}

export function QuickHoursModal({ target, close }: { target: QuickHoursTarget | null; close: () => void }) {
  if (!target) return null
  return <QuickHoursDialog key={target.targetKind + ':' + target.targetId} target={target} close={close} />
}
