import {targetCode} from './plan'
import {Section} from '../work/Section'
import { useCallback, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Pencil, Trash2 } from 'lucide-react'
import { Alert, Dialog, DialogContent, Input, Select, Textarea } from '../ui'
import { Btn, Empty, Who, options } from '../work/controls'
import { useWork } from '../work/context'
import {
  WH_ALL_KINDS, effectiveMinutesPerDay, fmtNum, parsePersonDays, shortDate, sumPersonDays, validWorkDate, whMutate,
  type WhEntry, type WhEntryHistory, type WhRule, type WorkKind,
} from './api'

export function useOpenRequirement() {
  const { show, execution, go } = useWork()
  return useCallback((id: string) => {
    const row = execution.reqs.get(id)
    if (row) show(row)
    else go('detail', id)
  }, [execution, show, go])
}

export function WhHead({ title, actions, sub }: { title: string; actions?: ReactNode; sub?: string }) {
  return (
    <div className="heading wrap">
      <div>
        <h1>{title}</h1>
        {sub && <small>{sub}</small>}
      </div>
      <div className="row wrap">{actions}</div>
    </div>
  )
}

export function WhCard({ title, children, more }: { title: string; children: ReactNode; more?: ReactNode }) {
  return (
    <section className="panel inset">
      <div className="whHead row wrap">
        <h3>{title}</h3>
        <span className="grow" />
        {more}
      </div>
      {children}
    </section>
  )
}

export function WhLine({ name, value }: { name: ReactNode; value: ReactNode }) {
  return (
    <div className="whLine row">
      <span>{name}</span>
      <span className="grow" />
      <b>{value}</b>
    </div>
  )
}

export function WhMetrics({ items }: { items: Array<[string, ReactNode, string?]> }) {
  return (
    <div className="whMetrics">
      {items.map(([label, value, sub]) => (
        <div key={label}>
          <small>{label}</small>
          <strong>{value}</strong>
          {sub && <small>{sub}</small>}
        </div>
      ))}
    </div>
  )
}

export function WhTitle({ id, title, kind, project }: { id: string; title: string; kind: string; project: string }) {
  return (
    <>
      <b>{title}</b>
      <small>
        {targetCode(id)}　·　{kind}　·　{project}
      </small>
    </>
  )
}

export function WhDiff({ deviation }: { deviation: { status: string; diffDays: number | null; pct: number | null } | null }) {
  if (deviation?.status === 'unreported') return <>—</>
  if (!deviation || deviation.status === 'unestimated') return <>未估时</>
  const over = (deviation.diffDays ?? 0) > 0
  const sign = over ? '+' : ''
  return (
    <span className={over ? 'whDifference orange' : 'whDifference'}>
      <span>{sign}{deviation.diffDays} 人天</span>
      {deviation.pct !== null && <span>　{sign}{deviation.pct.toFixed(1)}%</span>}
    </span>
  )
}

const BAR_COLORS: Record<string, string> = {
  需求开发: 'var(--blue)',
  联调测试: 'var(--jade)',
  需求变更: 'var(--violet)',
  缺陷修复: 'var(--orange)',
  验收返工: 'var(--amber)',
  技术维护: 'var(--text-muted)',
  人工复核: 'var(--green)',
  其他: 'var(--border-strong)',
}

export function WhBars({
  bars,
  onClickKind,
}: {
  bars: Array<{ kind: WorkKind; personDays: number; pct: number }>
  onClickKind?: (kind: WorkKind) => void
}) {
  return (
    <div className="whPad whStack">
      {bars.map(b => (
        <div className="whBar" key={b.kind}>
          <span>{b.kind}</span>
          <div>
            <i style={{ width: `${b.pct}%`, background: BAR_COLORS[b.kind] || 'var(--blue)' }} />
          </div>
          <b>
            {b.personDays > 0 && onClickKind ? (
              <button type="button" className="whNum" onClick={() => onClickKind(b.kind)}>
                {b.personDays}
              </button>
            ) : (
              b.personDays || '—'
            )}
          </b>
          <small>{b.pct.toFixed(1)}%</small>
        </div>
      ))}
    </div>
  )
}

export function WhRecordsTable({
  rows,
  historyByEntry,
  editable,
  rule,
  userId,
  onChanged,
  onOpenReq,
}: {
  rows: WhEntry[]
  historyByEntry?: WhEntryHistory
  editable?: boolean
  rule?: WhRule
  userId?: string
  onChanged?: () => void
  onOpenReq?: (reqId: string, projectId: string) => void
}) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState<WhEntry | null>(null)
  const [days, setDays] = useState('')
  const [kind, setKind] = useState<WorkKind>('需求开发')
  const [workDate, setWorkDate] = useState('')
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [voiding, setVoiding] = useState<WhEntry | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  function startEdit(entry: WhEntry) {
    setEditing(entry)
    setVoiding(null)
    setDays(String(entry.personDays))
    setKind(entry.workKind)
    setWorkDate(entry.workDate)
    setNote(entry.note)
    setReason('')
    setErr('')
  }

  async function saveEdit() {
    if (!editing || busy) return
    if (!validWorkDate(workDate)) {
      setErr('请填写有效的工作日期。')
      return
    }
    const parsed = parsePersonDays(days, rule ? effectiveMinutesPerDay(rule, undefined, workDate.slice(0, 7)) : 480)
    // 历史记录按两位展示后有可能高于新增上限，例如 1440 分钟按 420 分钟折算显示为 3.43。
    const unchanged = days.trim() === String(editing.personDays) || (parsed.valid && parsed.personDays === editing.personDays)
    if (!unchanged && !parsed.valid) {
      setErr(parsed.error || '人天数无效')
      return
    }
    setBusy(true)
    setErr('')
    try {
      await whMutate(
        '/wh/entries',
        {
          action: 'update',
          projectId: editing.projectId,
          operationId: crypto.randomUUID(),
          id: editing.id,
          revision: editing.revision,
          workDate,
          workKind: kind,
          ...(unchanged ? {} : { personDays: parsed.personDays }),
          note,
          reason,
        },
        userId,
      )
      setEditing(null)
      await qc.invalidateQueries({ queryKey: ['wh'] })
      onChanged?.()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function confirmVoid() {
    if (!voiding || busy) return
    setBusy(true)
    setErr('')
    try {
      await whMutate(
        '/wh/entries',
        {
          action: 'void',
          projectId: voiding.projectId,
          operationId: crypto.randomUUID(),
          id: voiding.id,
          revision: voiding.revision,
          reason: voidReason.trim() || '本人清除记录',
        },
        userId,
      )
      setVoiding(null)
      await qc.invalidateQueries({ queryKey: ['wh'] })
      onChanged?.()
    } catch (e: any) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (!rows.length) {
    return <Empty title="暂无工时记录" detail="调整范围后查看。" />
  }

  const cols = editable
    ? ['工作日期', '成员', '工作事项', '类型', '工时（人天）', '工作说明', '操作']
    : ['工作日期', '成员', '工作事项', '类型', '工时（人天）', '工作说明']

  return (
    <div className="whStack">
      {err && <Alert tone="danger" title={err} />}
      {editing && (
        <section className="panel whPad whStack">
          <div className="row wrap">
            <b>更正工时 · {editing.id}（修订 {editing.revision}）</b>
            <span className="grow" />
            <small>{targetCode(editing.targetId)} · {editing.targetTitle}</small>
          </div>
          <div className="whPair">
            <Input label="工作日期" type="date" value={workDate} onChange={e => setWorkDate(e.target.value)} />
            <Select label="工作类型" options={options([...WH_ALL_KINDS])} value={kind} onValueChange={v => setKind(v as WorkKind)} />
          </div>
          <div className="whPair">
            <Input label="工时（人天）" inputMode="decimal" value={days} onChange={e => setDays(e.target.value)} />
            <Input label="更正原因（可选）" value={reason} onChange={e => setReason(e.target.value)} placeholder="例如 核对后修正为实际时长" />
          </div>
          <Textarea label="工作说明" rows={2} value={note} onChange={e => setNote(e.target.value)} />
          <div className="row wrap">
            <span className="grow" />
            <Btn onClick={() => setEditing(null)}>取消</Btn>
            <Btn variant="primary" loading={busy} onClick={() => void saveEdit()}>保存更正</Btn>
          </div>
        </section>
      )}
      {voiding && (
        <section className="panel whPad whStack">
          <b>确认作废记录 · {voiding.id}</b>
          <small>{voiding.workDate} · {targetCode(voiding.targetId,voiding.targetTitle)} · {voiding.personDays} 人天 · {voiding.note}</small>
          <Input label="作废原因" value={voidReason} onChange={e => setVoidReason(e.target.value)} placeholder="例如 登记重复或日期填错" />
          <div className="row wrap">
            <span className="grow" />
            <Btn onClick={() => setVoiding(null)}>取消</Btn>
            <Btn variant="danger" loading={busy} onClick={() => void confirmVoid()}>确认作废</Btn>
          </div>
        </section>
      )}
      <div className="tableScroll">
        <table className="data whRecords">
          <thead>
            <tr>{cols.map(c => <th key={c}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(w => {
              const hist = historyByEntry?.[w.id] ?? []
              return (
                <tr key={w.id} data-return-key={w.projectId+'/'+w.id}>
                  <td>
                    {shortDate(w.workDate)}
                    <small>{w.id} · r{w.revision}</small>
                  </td>
                  <td><Who name={w.personName} /></td>
                  <td>
                    {w.reqId && onOpenReq ? (
                      <button type="button" className="whSubject" onClick={() => onOpenReq(w.reqId, w.projectId)}>
                        <b>{targetCode(w.targetId)} · {w.targetTitle}</b>
                        <small>{w.projectName} · {w.versionName}</small>
                      </button>
                    ) : (
                      <>
                        <b>{targetCode(w.targetId)} · {w.targetTitle}</b>
                        <small>{w.projectName} · {w.versionName}</small>
                      </>
                    )}
                  </td>
                  <td>{w.workKind}</td>
                  <td><b>{w.personDays}</b></td>
                  <td className="whMemo">
                    {w.note}
                    {w.sourceRef && <small>来源依据 {w.sourceRef}</small>}
                    {w.runId && <small>关联运行 {w.runId}</small>}
                    {hist.length > 1 && (
                      <Section className="df-compact" title={<>修订记录 · {hist.length}</>}>
                        {hist.map(h => (
                          <small key={h.revision}>
                            r{h.revision} {h.action === 'create' ? '创建' : h.action === 'update' ? '更正' : '作废'} · {h.by}
                            {h.before ? `（${h.before.personDays} 人天 → ${h.after ? h.after.personDays + ' 人天' : '已作废'}）` : ''}
                            {h.reason ? ` · ${h.reason}` : ''}
                          </small>
                        ))}
                      </Section>
                    )}
                  </td>
                  {editable && (
                    <td>
                      <div className="row">
                        <Btn size="sm" icon={Pencil} onClick={() => startEdit(w)}>更正</Btn>
                        <Btn size="sm" variant="ghost" icon={Trash2} onClick={() => { setVoiding(w); setEditing(null); setVoidReason(''); setErr('') }}>作废</Btn>
                      </div>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function WhDrillDialog({
  label,
  rows,
  total,
  historyByEntry,
  editable,
  rule,
  userId,
  onClose,
  onChanged,
  onOpenReq,
}: {
  label: string
  rows: WhEntry[]
  total?: number
  historyByEntry?: WhEntryHistory
  editable?: boolean
  rule?: WhRule
  userId?: string
  onClose: () => void
  onChanged?: () => void
  onOpenReq?: (reqId: string, projectId: string) => void
}) {
  const totalDays = total ?? fmtNum(sumPersonDays(rows))
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent title={label} className="modal whDialog" aria-describedby={undefined}>
        <div className="whStack">
          <div className="row wrap">
            <span>{rows.length} 笔记录　<b>{totalDays} 人天</b></span>
            <span className="grow" />
            <small>按工作日期倒序</small>
          </div>
          <WhRecordsTable
            rows={rows}
            historyByEntry={historyByEntry}
            editable={editable}
            rule={rule}
            userId={userId}
            onChanged={onChanged}
            onOpenReq={onOpenReq}
          />
          <div className="row">
            <span className="grow" />
            <Btn onClick={onClose}>关闭</Btn>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
