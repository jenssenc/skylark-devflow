import { Fragment, useMemo } from 'react'
import { ArrowLeft, ArrowUpRight, CalendarDays, Check, CircleCheck, Download, ListFilter, Plus, Settings, X } from 'lucide-react'
import { useDevflow } from '../../client'
import { testDay } from '../../work/testDate'
import { useWork } from '../../work/context'
import { Btn, Empty, Link, Table, Tool } from '../../work/controls'
import { axes, memberEstimates, upcoming, type PeriodRow, type PlanData } from '../plan'
import { useOpenRequirement } from '../shared'
import { DayCell, rowName } from './Cells'
import type { Writes } from './data'
import Details from './Details'
import { clearFilters, Filters, Goals, monthKey, Months, PeriodPicker, type Period, type PlanView } from './Period'
import { Recovery } from './Recovery'
import { useTable } from './useTable'

export default function PlanTable({ data, writes, view, setView }: { data: PlanData; writes: Writes; view: PlanView; setView: (view: PlanView) => void }) {
  const { returnLabel, back, navigate } = useDevflow()
  const { go } = useWork()
  const openRequirement = useOpenRequirement()
  const { query, detailed, filters } = view
  const table = useTable(data, writes, view, setView)
  const { results, totals, cells, change, applied, undo, savedCell } = table
  const { admin, log, summary } = data.permissions
  const knownCalendar = query.year === 2026 || query.year === 2027
  const monthly = query.scope === '按月'
  const label = monthly ? '本月' : '本期'
  const showDue = data.settings.apply
  const busy = !!writes.current, blocked = !!writes.failure
  const settings = () => go('wh-plan-settings')
  const reset = () => change({ query: { ...query, ...clearFilters } })
  function period(patch: Partial<Period>) {
    const next = { ...query, ...patch }
    change({ query: next })
    if (next.scope === '按月') navigate('wh-plan', monthKey(next), 'replace')
    else navigate('wh-plan-year', '', 'replace')
  }
  function date(value: string) {
    return value.slice(0, 4) === String(query.year) ? value.slice(5).replace('-', '/') : value.replaceAll('-', '/')
  }
  const included = useMemo(() => new Set(results.rows.map(p => p.row.id)), [results])
  const visible = detailed ? axes.map((_, i) => i) : [axes.length - 1]
  const columns = ['事项 / 负责人', '预排日期', ...visible.map(i => axes[i] === '产品' ? '产品 PM' : axes[i]),
    label + '工时', ...(showDue ? ['预计提测'] : []), '']
  function line(plan: PeriodRow, active?: typeof cells.active) {
    const { row } = plan
    const req = table.requirements.get(row.req)
    const open = table.expanded === row.id
    const expand = () => table.toggle(row.id)
    const apply = table.apply(plan, req)
    const at = req?.release ? Date.parse(req.release) : NaN
    const releaseDay = Number.isFinite(at) ? testDay(at) : ''
    const late = releaseDay && plan.end > releaseDay ? (Date.parse(plan.end)-Date.parse(releaseDay))/86400000 : 0
    const target = plan.end ? date(plan.end) : ''
    const title = rowName(row)
    const input = !row.req && row.canEdit && (open || !row.revision)
    return <Fragment key={row.id}>
      <tr className={open ? 'wpOpen' : ''} data-pre={row.req || row.id} data-return-key={row.id}>
        <td className="wpSubject">
          {input ? <input className="wpTitleInput" aria-label="事项名称" placeholder={row.kind === '需求' ? '填写名称或关联需求' : '填写事项名称'}
            maxLength={96} {...cells.props(row, -1, row.title, active?.axis === -1 ? active : undefined)} />
            : req ? <button type="button" className="wpReqLink" disabled={blocked} onClick={()=>openRequirement(req.id)} title={row.title}>{row.title}</button>
            : <span className="wpLabel" title={row.title}>{row.title}</span>}
          <small title={row.person}>{row.req || row.kind}<span>·</span>{row.person}{!included.has(row.id) && !busy && <><span>·</span>{row.revision ? '未计入本期' : '待保存'}</>}</small>
        </td>
        <td className="wpRange">
          <button type="button" title="调整排期" onClick={expand}><span className="wpDateRange">{date(plan.start)}{plan.end
            ? plan.end !== plan.start && ' – ' + date(plan.end) : ' 起'}</span></button>
          {plan.over && <small className="orange">工期不足</small>}
        </td>
        {visible.map(axis => <DayCell key={axis} axis={axis} plan={plan} cells={cells} members={table.members} editable={log}
          personal={active?.axis === axis ? active : undefined} saved={!busy && savedCell?.id === row.id && savedCell.axis === axis} />)}
        <td className="wpNum wpAmount" data-label={label + '工时'}><b>{plan.amount}</b> 人天
          {plan.total !== plan.amount && <small className="wpTotal">共 {plan.total} 人天</small>}</td>
        {showDue && <td className="wpDue" data-label="预计提测">{!req ? '—' : ['待测试', '已提测', '已验收', '已上线'].includes(req.stage) ? '已提测'
          : <div className="wpTest">
            <span>{req.expectedTestDate ? date(req.expectedTestDate) : '未设置'}</span>
            {apply && <Btn size="sm" variant="ghost" className="wpApply" onClick={apply} aria-label={req.id + ' 应用为预计提测日'}
              aria-describedby={'wp-date-'+row.id} title={'改为 ' + plan.end}>改为 {target}</Btn>}
            {apply && <span className="work-sr-input" id={'wp-date-'+row.id}>预计提测日改为 {plan.end}{late ? '，晚于计划发版 '+releaseDay+' '+late+' 天' : ''}</span>}
            {late > 0 && <small className="orange">晚于发版 {late} 天（{date(releaseDay)}）</small>}
          </div>}</td>}
        <td className="wpAction"><Btn size="sm" variant="ghost" onClick={expand}
          aria-expanded={open} aria-label={(open ? '收起 ' : '展开 ') + title} title={open ? '收起' : '排期设置与填报明细'}>{open?'收起':row.canEdit?'调排期':'看明细'}</Btn></td>
      </tr>
      {open && <tr className="wpDetail"><td colSpan={columns.length}>
        <Details data={data} plan={plan} req={req} members={table.members} change={patch => table.patch(row, patch)}
          invalid={table.invalid?.id === row.id ? table.invalid : undefined} setInvalid={table.setInvalid} apply={apply}
          open={undo && applied?.req === row.req ? undefined : () => openRequirement(row.req)} remove={() => table.remove(row)} blocked={blocked} />
      </td></tr>}
    </Fragment>
  }
  // Typing in a year with many items should only render the edited row. Cell handlers keep
  // the current writer in a ref, so the inactive rows still commit against the latest snapshot.
  const inactive = useMemo(() => table.list.map(plan => line(plan)),
    [table.list, data, view, table.expanded, table.invalid, included, busy, blocked, applied, openRequirement])
  const scheduled = inactive.slice()
  if (cells.active) {
    const index = table.list.findIndex(plan => plan.row.id === cells.active!.row.id)
    if (index >= 0) scheduled[index] = line(table.list[index], cells.active)
  }
  const upcomingRows=useMemo(()=>upcoming(data,query,results.months),[data,query,results.months])
  const people = useMemo(() => summary ? memberEstimates(results) : [], [summary, results])
  const lines = scheduled.slice(0, table.pinnedCount)
  let cursor = table.pinnedCount
  for(const row of upcomingRows){
    while (cursor < scheduled.length && table.list[cursor].start <= row.expectedTestDate) lines.push(scheduled[cursor++])
    lines.push(<tr className="wpUpcoming" key={'future-'+row.id} data-pre={'future-'+row.id} data-return-key={row.id}>
    <td className="wpSubject"><button type="button" onClick={()=>openRequirement(row.id)}>{row.title}</button>
      <small>{row.id} · {row.owner||'待领取'}</small></td>
    <td className="wpRange">待估时</td>
    {visible.map(axis=><td className="wpRole" key={axis} data-label={axes[axis]}>—</td>)}
    <td className="wpNum wpAmount" data-label={label+'工时'}>—</td>
    <td className="wpDue" data-label="预计提测">{date(row.expectedTestDate)}</td>
    <td className="wpAction"><Tool icon={ArrowUpRight} label={row.id+' 查看需求'} onClick={()=>openRequirement(row.id)}/></td>
    </tr>)
  }
  lines.push(...scheduled.slice(cursor))
  if (lines.length) lines.push(<tr className="whTotal" key="sum">
    <td colSpan={2}>{results.scoped ? '筛选合计' : label + '合计'} · {results.rows.length} 项</td>
    {visible.map(i => <td key={i} className="wpRole">{results.byRole[i] || <span className="muted">—</span>}</td>)}
    <td className="wpNum">{results.sum} 人天</td>{showDue && <td />}<td />
  </tr>)
  const empty = results.scoped ? <Empty title="未找到排期" detail="调整事项、负责人或关键词。" action="清除筛选" onClick={reset} />
    : <Empty title="本期还没有排期" detail={log ? '可添加需求、运维或其他事项。' : '选择其他周期查看已排事项。'} icon={CalendarDays}
      action="添加第一项" onClick={log && !blocked ? table.add : undefined} />
  return <div className="wpHome whStack">
    <div className="heading wpHeading">
      <div className="row"><Tool icon={ArrowLeft} label={returnLabel || '我的工时'} disabled={busy}
        onClick={() => { if (!back()) go(log ? 'wh-week' : 'wh-people', undefined, true) }} /><h1>工时排期</h1></div>
      <div className="row wpActions">
        <span role="status" aria-live="polite" className={'wpSave' + (blocked || cells.error ? ' red' : '')}>
          {table.message.includes('已保存') && !blocked && <Check size={14} aria-hidden />}{table.message}</span>
        {admin && <Tool icon={Settings} label="排期设置" onClick={settings} disabled={busy} />}
        {data.permissions.export && <Btn icon={Download} aria-label="导出排期表" onClick={() => go('wh-plan-export')} disabled={busy}>导出</Btn>}
        {log && <Btn variant="primary" icon={Plus} onClick={table.add} disabled={blocked}>新增事项</Btn>}
      </div>
    </div>
    <Recovery writes={writes} data={data} restore={table.restore} />
    {applied && undo && <div className="wpNotice panel" role="status"><CircleCheck size={16} aria-hidden />
      {applied.req} 预计提测日已从 {applied.before || '未设置'} 改为 {applied.after}。
      {!busy && <><Link onClick={undo}>撤销</Link><Link icon={ArrowUpRight} onClick={() => openRequirement(applied.req)}>查看需求</Link></>}
      <span className="grow" /><Tool icon={X} label="收起提测提醒" onClick={() => table.setApplied(null)} /></div>}
    <section className="panel inset wpReport">
      <div className="wpStrip row wrap">
        <PeriodPicker period={query} change={period} />
        <span className="grow" /><Goals report={totals} settings={admin && !busy ? settings : undefined} />
        <Btn icon={ListFilter} aria-label="筛选" title="筛选" aria-expanded={filters} className={'iconbtn wpFilterToggle' + (filters || results.scoped ? ' chosen' : '')}
          onClick={() => change({ filters: !filters })} />
      </div>
      {!monthly && <Months report={totals} change={period} />}
      {!knownCalendar && <div className="wpNotice"><CalendarDays size={15} aria-hidden /> {query.year} 年仅预置元旦和双休。
        {admin && !busy && <Link onClick={settings}>维护日历</Link>}</div>}
      <Filters view={view} data={data} results={results} change={change} />
      <Table cls={'wpTable' + (detailed ? ' wpByRole' : '')} cols={columns} rows={lines} empty={empty} />
      {people.length > 0 && <details className="whMemberPlan">
        <summary>查看{people.length} 人{label}预估 · {results.sum} 人天</summary>
        <Table cls="whNumbers" cols={['投入人', '需求本体', '子任务', '运维与其他', '合计（人天）']}
          rows={people.map(person => <tr key={person.personId}>
            <td>{table.members.get(person.personId) || '原成员'}</td>
            <td>{person.direct || '—'}</td><td>{person.tasks || '—'}</td><td>{person.other || '—'}</td><td>{person.total}</td>
          </tr>)} />
      </details>}
      <div className="whFoot row wrap"><small>单位为人天。{upcomingRows.length>0&&'待估时需求按看板提测日展示，暂不计入合计和导出。'}{results.rows.some(p => p.amount !== p.total) && '岗位填整项估时，合计只计本期工作日。'}
        {results.scoped && '目标以全部事项为准。'}{results.unknown && knownCalendar && '2026、2027 年以外仅预置元旦和双休。'}</small>
        <span className="grow" />{monthly && summary && !busy && <Link icon={ArrowUpRight} onClick={() => go('wh-people', monthKey(query))}>查看实际工时</Link>}
      </div>
    </section>
  </div>
}
