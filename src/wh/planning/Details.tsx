import { useState } from 'react'
import { ArrowUpRight, Trash2, X } from 'lucide-react'
import { Checkbox, Input, Segmented, Select } from '../../ui'
import { testDay } from '../../work/testDate'
import { Btn, Link, Tool, options } from '../../work/controls'
import { fmtNum } from '../api'
import { axes, kinds, schedule, type PeriodRow, type PlanData, type PlanFields, type PlanKind, type PlanRequirement } from '../plan'
import { shares } from './Cells'
import { memberOptions } from './Period'

export type Dates = Pick<PlanFields, 'anchor' | 'until' | 'manual'>
export type InvalidDates = Dates & { id: string; error: string }
const timestamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
export default function Details({ plan, data, members, req, change, invalid, setInvalid, apply, open, remove, blocked }: {
  plan: PeriodRow; data: PlanData; members: Map<string, string>; req?: PlanRequirement
  change: (patch: Partial<PlanFields>) => void; invalid?: InvalidDates; setInvalid: (dates?: InvalidDates) => void
  apply?: () => void; open?: () => void; remove: () => void; blocked: boolean
}) {
  const { row } = plan
  const [removing, setRemoving] = useState(false)
  const dates = invalid || (row.targetDate && row.followTestDate ? {...row,anchor:plan.start} : row)
  function updateDates(patch: Partial<Dates>) {
    const fields: Dates = { anchor: dates.anchor, until: dates.until, manual: dates.manual, ...patch }
    if (patch.manual !== undefined) fields.until = fields.manual ? plan.end || fields.anchor : ''
    const next = schedule({ ...row, ...fields }, data.settings.calendar)
    if (next.err) return setInvalid({ ...fields, id: row.id, error: next.err })
    setInvalid()
    change(fields)
  }
  const linked = new Set(data.rows.filter(item => item.id !== row.id && item.req).map(item => item.req))
  const available = data.requirements.filter(r => !linked.has(r.id))
  const owners = memberOptions(data)
  if (!members.has(row.personId)) owners.push({ label: row.person, value: row.personId })
  const contributors = axes.flatMap((role, axis) => shares(row, axis, members).map(v => role + ' ' + v))
  const allocation = Object.entries(plan.breakdown).sort(([left], [right]) => left.localeCompare(right))
    .map(([month, values]) => ({ month, total: fmtNum(values.reduce((a, b) => a + b, 0)) })).filter(v => v.total)
  const release = req?.release ? Date.parse(req.release) : NaN
  const releaseDay = Number.isFinite(release) ? testDay(release) : ''
  const split = allocation.map(({ month, total }) => month + '　' + total + ' 人天').join('　/　')
  return <div className="wpInside">
    {row.canEdit && !blocked && <div className="wpOptions">
      {!row.req && <Select label="事项类型" options={options([...kinds])} value={row.kind} onValueChange={v => change({ kind: v as PlanKind })} />}
      {row.kind === '需求' && <div className="wpLinkReq">
        <Select label="关联需求" options={[{ value: 'unlinked', label: '暂不关联' }, ...available.map(r => ({ value: r.id, label: r.id + ' · ' + r.title }))]}
          value={row.req || 'unlinked'} onValueChange={v => change(v === 'unlinked' ? { req: '', title: row.title } : { req: v })} />
      </div>}
      <Select label="负责人" options={owners} value={row.personId} onValueChange={personId => change({ personId })} />
      <Input type="date" label={dates.manual ? '开始日期' : '最早开始日'} value={dates.anchor} min="2000-01-01" max="2099-12-31"
        onChange={e => updateDates({ anchor: e.target.value })} />
      {dates.manual && <Input type="date" label="结束日期" value={dates.until} min="2000-01-01" max="2099-12-31"
        onChange={e => updateDates({ until: e.target.value })} />}
      <Segmented label="日期方式" className="segments" options={options(['自动排期', '手动指定'])} value={dates.manual ? '手动指定' : '自动排期'}
        onValueChange={v => updateDates({ manual: v === '手动指定' })} />
      {!dates.manual && <Checkbox label="各岗位并行" checked={row.parallel} onCheckedChange={v => change({ parallel: v === true })} />}
    </div>}
    {invalid ? <span className="red" role="alert">{invalid.error} 已保留原排期。 <Link onClick={() => setInvalid()}>恢复原日期</Link></span>
      : <div className="wpPreview row wrap">
        {!row.canEdit && <small>{row.manual ? '手动指定日期' : row.parallel ? '各岗位并行' : '按总量排期'}</small>}
        <small>{plan.total ? plan.days.length + ' 个工作日 · 每个工作日 1 人天' : '填完工时自动排期'}
          {allocation.length > 1 && allocation.length <= 3 && '　' + split}</small>
        {allocation.length > 3 && <small>分摊至 {allocation.length} 个月　{split}</small>}
        {row.followTestDate&&row.targetDate&&<small>按看板预计提测日倒排。手动改日期后独立排期。</small>}
        {plan.over && <small className="orange">预计需要 {plan.need} 个工作日</small>}
        {apply && req && <><small>预计提测 {req.expectedTestDate || '未设置'}</small>
          <Link onClick={apply}>改为 {plan.end}</Link>
          {releaseDay && plan.end > releaseDay && <small className="orange">晚于 {releaseDay} 计划发版</small>}</>}
      </div>}
    <div className="wpHistory row wrap">
      <small className="wpByWriter">{contributors.join('　·　') || '各自填本人的工时，同一岗位自动合计'}</small>
      {row.history[0]&&<small className="wpLatest">最近修改 · {row.history[0].writer}　{row.history[0].description}</small>}
      {!!row.history.length && <details><summary>查看 {row.history.length} 次修改</summary>
        {row.history.map(h => <div key={h.revision}><time dateTime={h.time}>{timestamp.format(new Date(h.time))}</time>　{h.writer}　{h.description}</div>)}
      </details>}
      <span className="grow" />
      {open && req && !blocked && <Link icon={ArrowUpRight} onClick={open}>查看需求</Link>}
      {!row.revision ? <Link icon={X} onClick={remove}>放弃新行</Link> : row.canRemove && !blocked && (removing
        ? <><span>仅移除本条预排？</span><Link onClick={() => setRemoving(false)}>取消</Link>
          <Btn className="red" onClick={remove}>确认移除</Btn></>
        : <Tool label="移除预排" icon={Trash2} onClick={() => setRemoving(true)} />)}
    </div>
  </div>
}
