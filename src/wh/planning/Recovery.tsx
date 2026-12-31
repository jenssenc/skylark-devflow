import { OperationNumber } from '../../ReceiptStatus'
import { useDevflow } from '../../client'
import { Btn, Link } from '../../work/controls'
import { axes, type PlanData, type PlanFields, type PlanRow } from '../plan'
import type { Writes } from './data'

const amount = (v: number | null) => v === null ? '未填' : v + ' 人天'
function describe(fields: Partial<PlanFields>, data: PlanData) {
  const parts: string[] = []
  if (fields.title) parts.push(fields.title)
  if (fields.kind) parts.push(fields.kind)
  if (fields.req !== undefined) parts.push(fields.req || '解除需求关联')
  if (fields.personId) parts.push('负责人 ' + (data.members.find(p => p.id === fields.personId)?.name || '原成员'))
  if (fields.manual !== undefined) parts.push(fields.manual ? '手动指定' : '自动排期')
  if (fields.anchor) parts.push(fields.anchor + (fields.until ? ' 至 ' + fields.until : ' 起'))
  if (fields.parallel !== undefined) parts.push(fields.parallel ? '各岗位并行' : '按总量排期')
  return parts.join(' · ')
}
export function Recovery({ writes, data, restore }: { writes: Writes; data: PlanData; restore?: (draft: PlanRow) => void }) {
  const { user } = useDevflow()
  const { current, failure, recover, resolve } = writes
  if (!failure || !current) return null
  const { command } = current
  const row = 'id' in command && data.rows.find(r => r.id === command.id)
  if (failure.recovery !== 'resolve') return <div className="wpNotice" role="alert">
    <span>{failure.error}</span><OperationNumber id={current.operationId} />
    {command.action === 'cell' && row && <span>{row.req || row.title} · {axes[command.axis]}　我的输入 {command.personDays === null ? '清除' : amount(command.personDays)}</span>}
    <Btn onClick={recover}>{failure.recovery === 'retry' ? '按原内容重试' : '核对原操作回执'}</Btn>
  </div>
  if (command.action === 'cell' && row && user) {
    const latest = row.entries[command.axis][user.id] ?? null
    const desired = command.personDays
    return <div className="wpNotice" role="alert"><span>{failure.error}</span>
      <span>{row.req || row.title} · {axes[command.axis]}　原值 {amount(command.before)}，最新值 {amount(latest)}，
        我的输入 {desired === null ? '清除' : amount(desired)}</span>
      <Link onClick={() => resolve()}>使用最新值</Link>
      {failure.conflict && latest !== desired && data.permissions.log &&
        <Btn onClick={() => resolve({ command: { ...command, before: latest } })}>保存我的输入</Btn>}
    </div>
  }
  if (command.action === 'patch' && row) {
    const latest = Object.fromEntries(Object.keys(command.patch).map(key => [key, row[key as keyof PlanFields]]))
    return <div className="wpNotice" role="alert"><span>{failure.error}</span>
      <span>{row.req || row.title}　最新值 {describe(latest, data)}，我的输入 {describe(command.patch, data)}</span>
      <Link onClick={() => resolve()}>使用最新值</Link>
      {failure.conflict && row.canEdit && command.revision !== row.revision &&
        <Btn onClick={() => resolve({ command: { ...command, revision: row.revision } })}>保存我的输入</Btn>}
    </div>
  }
  return <div className="wpNotice" role="alert"><span>{failure.error}</span>
    <Link onClick={() => {
      if (command.action === 'create' && !row && current.row) restore?.({ ...current.row, revision: 0 })
      resolve()
    }}>{command.action === 'create' && !row ? '返回修改' : '知道了'}</Link>
  </div>
}
