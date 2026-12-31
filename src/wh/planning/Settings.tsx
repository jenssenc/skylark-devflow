import { useMemo, useState } from 'react'
import { ArrowLeft, Check, RotateCcw } from 'lucide-react'
import { useDevflow } from '../../client'
import { Input } from '../../ui'
import { Btn, Link } from '../../work/controls'
import { useWork } from '../../work/context'
import { personDayValue, WH_DAYS } from '../api'
import { holiday, schedule, work, type PlanData, type PlanSettings } from '../plan'
import { WhCard, WhHead } from '../shared'
import { monthKey, PeriodPicker, type Period } from './Period'
import { Recovery } from './Recovery'
import type { Writes } from './data'

function draft(settings: PlanSettings) {
  return { ...settings, target: String(settings.target), targets: Object.fromEntries(Object.entries(settings.targets).map(([month, value]) => [month, String(value)])) }
}
const validTarget = (raw: string) => personDayValue(raw) !== null && Number(raw) > 0 && Number(raw) <= 1095

export default function Settings({ data, writes, period, leave }: { data: PlanData; writes: Writes; period: Period; leave: () => void }) {
  const { returnLabel, origin, notify, back } = useDevflow()
  const { go } = useWork()
  const [cfg, setCfg] = useState(() => draft(data.settings))
  const [view, setView] = useState<Period>({ ...period, scope: '按月' })
  const [error, setError] = useState('')
  const month = monthKey(view)
  const active = cfg.enabled && cfg.planning
  const knownCalendar = view.year === 2026 || view.year === 2027
  const stale = cfg.revision !== data.settings.revision
  const busy = !!writes.current
  const set = (patch: Partial<typeof cfg>) => { if (!busy) { setCfg({ ...cfg, ...patch }); setError('') } }
  const days = Array.from({ length: new Date(Date.UTC(view.year, view.month, 0)).getUTCDate() }, (_, i) => month + '-' + String(i + 1).padStart(2, '0'))
  const lead = (new Date(days[0] + 'T00:00:00Z').getUTCDay() + 6) % 7
  const changes = useMemo(() => {
    let count = 0, error = ''
    if (cfg.calendar !== data.settings.calendar) for (const row of data.rows) {
      const before = schedule(row, data.settings.calendar), after = schedule(row, cfg.calendar)
      if (after.err) { error = '「' + row.title + '」' + after.err; break }
      if (before.start !== after.start || before.end !== after.end || JSON.stringify(before.breakdown) !== JSON.stringify(after.breakdown)) count++
    }
    return { count, error }
  }, [data, cfg.calendar])

  function save() {
    if (busy || stale) return
    if (active) {
      const invalid = Object.entries(cfg.targets).find(([, value]) => !validTarget(value))
      if (!validTarget(cfg.target) || invalid) {
        setError((invalid ? invalid[0] + ' 的' : '每月') + '目标需在 0.01～1,095 人天之间，最多两位小数。')
        return
      }
      if (changes.error) return setError(changes.error)
    }
    const settings: PlanSettings = {
      ...data.settings, enabled: cfg.enabled, planning: cfg.enabled ? cfg.planning : data.settings.planning,
      ...(active ? { apply: cfg.apply, target: Number(cfg.target), calendar: cfg.calendar,
        targets: Object.fromEntries(Object.entries(cfg.targets).map(([month, value]) => [month, Number(value)])) } : {}),
    }
    writes.write({ command: { action: 'settings', settings }, done: () => {
      if (!settings.enabled) {
        notify('已关闭工时。可从个人中心的当前项目恢复。')
        go('mine', undefined, true)
      } else if (!settings.planning) {
        notify('已关闭预排，实际工时仍可登记。')
        go(data.permissions.log ? 'wh-week' : 'account', undefined, true)
      } else {
        notify('已更新排期设置，预计提测日保持不变。')
        if (origin && origin.page !== 'account' && back()) return
        if (data.permissions.log || data.permissions.summary) go('wh-plan', month, true)
        else go('account', undefined, true)
      }
    } })
  }
  function toggle(key: 'enabled' | 'planning' | 'apply', label: string, copy: string, disabled = false) {
    return <div className="wpFeature row"><div><b>{label}</b><small>{copy}</small></div><span className="grow" />
      <button type="button" role="switch" disabled={disabled || busy} aria-label={label} className="mine-tab-switch"
        aria-checked={!disabled && cfg[key]} onClick={() => set({ [key]: !cfg[key] })}><span aria-hidden="true" /></button></div>
  }
  function dayCell(date: string) {
    const on = work(date, cfg.calendar)
    const adjusted = Object.hasOwn(cfg.calendar, date)
    const weekend = new Date(date + 'T00:00:00Z').getUTCDay() % 6 === 0
    const label = adjusted ? '已调' : holiday(date) || (weekend && on ? '补班' : !on ? '休' : '')
    function toggleDay() {
      const calendar = { ...cfg.calendar }
      if (adjusted) delete calendar[date]
      else calendar[date] = !on
      set({ calendar })
    }
    return <button key={date} type="button" aria-pressed={on} aria-label={date + (on ? ' 工作日' : ' 休息日')}
      title={(label || '工作日') + ' · 切为' + (on ? '休息日' : '工作日')} className={(on ? '' : 'wpOff ') + (adjusted ? 'wpChange' : '')}
      disabled={busy} onClick={toggleDay}><span>{Number(date.slice(-2))}</span><small>{label}</small></button>
  }
  const reset = () => set({ calendar: Object.fromEntries(Object.entries(cfg.calendar).filter(([date]) => !date.startsWith(month))) })
  return <div className="wpSettings whStack">
    <WhHead title="工作日历与开关" actions={<>
      <Btn icon={ArrowLeft} onClick={leave} disabled={busy}>{returnLabel || '返回排期表'}</Btn>
      <Btn variant="primary" icon={Check} loading={busy && !writes.failure} disabled={busy || stale} onClick={save}>保存设置</Btn>
    </>} />
    {error && <div role="alert" className="red">{error}</div>}
    <Recovery writes={writes} data={data} />
    {stale && !busy && <div className="wpNotice" role="alert">设置已由其他窗口更新，请重新核对日历和目标。
      <Link onClick={() => { setCfg(draft(data.settings)); setError('') }}>载入最新设置</Link></div>}
    <div className={active ? 'wpSettingsCols' : 'wpSwitches'}>
      <div className="whStack">
        <WhCard title="项目功能" more={<span className="pill gray">{data.projectName}</span>}>
          <div className="wpToggles">
            {toggle('enabled', '工时模块', '关闭后隐藏工时和预排，保留原有记录。')}
            {toggle('planning', '估时与预排', '岗位估时、历史估时参考、工作日历和排期表导出。', !cfg.enabled)}
            {toggle('apply', '应用为预计提测日', '允许手动应用预排结束日。', !active)}
          </div>
        </WhCard>
        {!active ? <small>领取、交付、修复 Bug 和手动修改提测日照常使用。</small> : <WhCard title="排期规则">
          <div className="whPad whStack">
            <div className="wpFormGrid">
              <Input label="每月目标（人天）" inputMode="decimal" maxLength={12} value={cfg.target} disabled={busy} onChange={e => set({ target: e.target.value })} />
              <Input label={view.month + ' 月单独设置（人天）'} inputMode="decimal" maxLength={12} value={cfg.targets[month] ?? ''}
                placeholder={cfg.target || '沿用默认目标'} disabled={busy} onChange={e => {
                  const targets = { ...cfg.targets }
                  if (e.target.value === '') delete targets[month]
                  else targets[month] = e.target.value
                  set({ targets })
                }} />
            </div>
            <small>1 个工作日按 1 人天排期。单月目标随日历切换，留空沿用每月目标。</small>
            {!!changes.count && <div role="status" className="wpChangeHint">保存后重新计算 {changes.count} 项预排，已有预计提测日不变。</div>}
          </div>
        </WhCard>}
      </div>
      {active && <WhCard title="工作日历" more={knownCalendar && <Link onClick={() => setView({ ...view, month: 10 })}>查看国庆调休</Link>}>
        <div className="whPad whStack">
          <div className="row wrap"><PeriodPicker single period={view} change={patch => setView({ ...view, ...patch })} />
            <span className="grow" /><span>{days.filter(d => work(d, cfg.calendar)).length} 个工作日</span></div>
          <div className="wpCalendar">{WH_DAYS.map(d => <small key={d}>{d}</small>)}
            {Array.from({ length: lead }, (_, i) => <span key={i} />)}{days.map(dayCell)}</div>
          <div className="row wrap"><small>点击日期切换休息日与工作日。</small><span className="grow" />
            <Link icon={RotateCcw} onClick={reset}>恢复本月默认</Link></div>
          <small className={knownCalendar ? '' : 'orange'}>{knownCalendar
            ? '已预置中国大陆 ' + view.year + ' 年节假日和调休。' : '本年仅预置元旦和双休，请补充其他假期与调休。'}</small>
        </div>
      </WhCard>}
    </div>
  </div>
}
