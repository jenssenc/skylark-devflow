import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Pencil, Trash2 } from 'lucide-react'
import { Alert, Dialog, DialogContent, Input, Select, Textarea } from '../ui'
import { Btn, Empty, Who, options } from '../work/controls'
import { WH_ALL_KINDS, fmtHours, parseHoursInput, shortDate, whMutate, type WhEntry, type WorkKind } from './api'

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
        {id}　·　{kind}　·　{project}
      </small>
    </>
  )
}

export function WhDiff({ deviation }: { deviation: { status: string; diffHours: number | null; pct: number | null } | null }) {
  if (!deviation || deviation.status === 'unestimated') return <>未估时</>
  const over = (deviation.diffHours ?? 0) > 0
  const sign = over ? '+' : ''
  return (
    <span className={over ? 'orange' : ''}>
      {sign}{deviation.diffHours} h
      {deviation.pct !== null && <>　{sign}{deviation.pct.toFixed(1)}%</>}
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
  bars: Array<{ kind: WorkKind; minutes: number; hours: number; pct: number }>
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
            {b.minutes > 0 && onClickKind ? (
              <button type="button" className="whNum" onClick={() => onClickKind(b.kind)}>
                {b.hours}
              </button>
            ) : (
              b.hours || '—'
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
  stepMinutes = 15,
  userId,
  onChanged,
  onOpenReq,
}: {
  rows: WhEntry[]
  historyByEntry?: Record<string, any[]>
  editable?: boolean
  stepMinutes?: number
  userId?: string
  onChanged?: () => void
  onOpenReq?: (reqId: string) => void
}) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState<WhEntry | null>(null)
  const [hours, setHours] = useState('')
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
    setHours(String(entry.hours))
    setKind(entry.workKind)
    setWorkDate(entry.workDate)
    setNote(entry.note)
    setReason('')
    setErr('')
  }

  async function saveEdit() {
    if (!editing || busy) return
    const parsed = parseHoursInput(hours, stepMinutes)
    if (!parsed.valid) {
      setErr(parsed.error || '小时数无效')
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
          minutes: parsed.minutes,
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
    ? ['工作日期', '成员', '工作事项', '类型', '工时（h）', '工作说明', '操作']
    : ['工作日期', '成员', '工作事项', '类型', '工时（h）', '工作说明']

  return (
    <div className="whStack">
      {err && <Alert tone="danger" title={err} />}
      {editing && (
        <section className="panel whPad whStack">
          <div className="row wrap">
            <b>更正工时 · {editing.id}（修订 {editing.revision}）</b>
            <span className="grow" />
            <small>{editing.targetId} · {editing.targetTitle}</small>
          </div>
          <div className="whPair">
            <Input label="工作日期" type="date" value={workDate} onChange={e => setWorkDate(e.target.value)} />
            <Select label="工作类型" options={options([...WH_ALL_KINDS])} value={kind} onValueChange={v => setKind(v as WorkKind)} />
          </div>
          <div className="whPair">
            <Input label="工时（小时）" inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} />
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
          <small>{voiding.workDate} · {voiding.targetId} · {voiding.hours} h · {voiding.note}</small>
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
                <tr key={w.id}>
                  <td>
                    {shortDate(w.workDate)}
                    <small>{w.id} · r{w.revision}</small>
                  </td>
                  <td><Who name={w.personName} /></td>
                  <td>
                    {w.reqId && onOpenReq ? (
                      <button type="button" className="whSubject" onClick={() => onOpenReq(w.reqId)}>
                        <b>{w.targetId} · {w.targetTitle}</b>
                        <small>{w.projectName} · {w.versionName}</small>
                      </button>
                    ) : (
                      <>
                        <b>{w.targetId} · {w.targetTitle}</b>
                        <small>{w.projectName} · {w.versionName}</small>
                      </>
                    )}
                  </td>
                  <td>{w.workKind}</td>
                  <td><b>{w.hours}</b></td>
                  <td className="whMemo">
                    {w.note}
                    {w.sourceRef && <small>来源依据 {w.sourceRef}</small>}
                    {w.runId && <small>关联运行 {w.runId}</small>}
                    {hist.length > 1 && (
                      <details>
                        <summary>修订记录 · {hist.length}</summary>
                        {hist.map((h: any, idx: number) => (
                          <small key={idx}>
                            r{h.revision} {h.action === 'create' ? '创建' : h.action === 'update' ? '更正' : '作废'} · {h.by}
                            {h.before ? `（${fmtHours(h.before.minutes)} h → ${h.after ? fmtHours(h.after.minutes) + ' h' : '已作废'}）` : ''}
                            {h.reason ? ` · ${h.reason}` : ''}
                          </small>
                        ))}
                      </details>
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
  historyByEntry,
  editable,
  stepMinutes,
  userId,
  onClose,
  onChanged,
  onOpenReq,
}: {
  label: string
  rows: WhEntry[]
  historyByEntry?: Record<string, any[]>
  editable?: boolean
  stepMinutes?: number
  userId?: string
  onClose: () => void
  onChanged?: () => void
  onOpenReq?: (reqId: string) => void
}) {
  const totalMinutes = rows.reduce((s, r) => s + r.minutes, 0)
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent title={label} className="modal whDialog" aria-describedby={undefined}>
        <div className="whStack">
          <div className="row wrap">
            <span>{rows.length} 笔记录　<b>{fmtHours(totalMinutes)} 小时</b></span>
            <span className="grow" />
            <small>按工作日期倒序</small>
          </div>
          <WhRecordsTable
            rows={rows}
            historyByEntry={historyByEntry}
            editable={editable}
            stepMinutes={stepMinutes}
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
