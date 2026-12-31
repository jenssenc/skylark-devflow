import test from 'node:test'
import assert from 'node:assert/strict'
import {
  autoGanttWeek,
  diffDays,
  ganttDayKey,
  ganttFacts,
  ganttWindow,
  locateWeekForDate,
  sortGanttEntries,
} from '../src/work/ganttModel.ts'

const versions = [
  { id: 'v17', name: '1.7.0', state: '进行中', date: '2026-12-28T18:00:00+08:00' },
  { id: 'v16', name: '1.6.0', state: '已上线', date: '2026-12-10T18:00:00+08:00' },
]
const today = '2026-12-24'
const makeReq = overrides => ({
  id: 'PM-1',
  title: '样例需求',
  version: '1.7.0',
  stage: '进行中',
  state: '已排期',
  owner: '徐朗',
  urgent: false,
  unread: 0,
  ends: ['后端'],
  tasks: [],
  logs: [],
  comments: [],
  ...overrides,
})

test('WH-11 · 北京时间自然日与不倒推领取时间', () => {
  assert.equal(ganttDayKey('2026-12-23T18:30:00.000Z'), '2026-12-24')
  assert.equal(ganttDayKey('2026-12-24'), '2026-12-24')
  assert.equal(ganttDayKey('2026/12/24'), '2026-12-24')
  assert.equal(ganttDayKey('invalid'), '')
  assert.equal(diffDays('2026-12-28', '2026-12-24'), 4)

  const noClaim = ganttFacts(makeReq({ id: 'PM-10', expectedTestDate: '2026-12-26' }), today, versions)
  assert.equal(noClaim.start, '')
  assert.equal(noClaim.end, '2026-12-26')
  assert.equal(noClaim.tone, 'plan')
  assert.equal(noClaim.risk, false)
})

test('WH-11 · 风险口径、已提测不累计逾期与缺省排序', () => {
  const lateAndAfter = ganttFacts(
    makeReq({ id: 'PM-11', claimedAt: '2026-12-18T02:00:00Z', expectedTestDate: '2026-12-22' }),
    today,
    [{ id: 'v17', name: '1.7.0', state: '进行中', date: '2026-12-20T18:00:00+08:00' }],
  )
  assert.equal(lateAndAfter.risk, true)
  assert.equal(lateAndAfter.tone, 'late')
  assert.equal(lateAndAfter.tag, '逾期 2 天 · 晚于发版')

  const afterOnly = ganttFacts(
    makeReq({ id: 'PM-12', claimedAt: '2026-12-21T02:00:00Z', expectedTestDate: '2026-12-29' }),
    today,
    versions,
  )
  assert.equal(afterOnly.risk, true)
  assert.equal(afterOnly.tone, 'after')
  assert.equal(afterOnly.tag, '晚于发版')

  const submitted = ganttFacts(
    makeReq({
      id: 'PM-13',
      stage: '待测试',
      claimedAt: '2026-12-16T02:00:00Z',
      expectedTestDate: '2026-12-21',
      testSubmittedAt: '2026-12-22T08:00:00Z',
    }),
    today,
    versions,
  )
  assert.equal(submitted.tone, 'done')
  assert.equal(submitted.risk, false)
  assert.equal(submitted.actual, '2026-12-22')
  assert.equal(submitted.target, '2026-12-21')
  assert.equal(submitted.tag, '已提测')

  const pending = ganttFacts(makeReq({ id: 'PM-14', stage: '待领取', owner: '' }), today, versions)
  assert.equal(pending.tone, 'none')
  assert.equal(pending.end, '')
  assert.equal(pending.active, true)

  const doneMissing = ganttFacts(makeReq({ id: 'PM-15', stage: '已上线' }), today, versions)
  assert.equal(doneMissing.active, false)
  assert.equal(doneMissing.end, '')

  const ordered = sortGanttEntries([pending, submitted, afterOnly, lateAndAfter])
  assert.deepEqual(ordered.map(x => x.req.id), ['PM-11', 'PM-12', 'PM-13', 'PM-14'])
})

test('WH-11 · 历史版本自动锚定与窗口定位', () => {
  assert.equal(autoGanttWeek(versions[0], false, today), 0)
  assert.equal(autoGanttWeek(versions[1], false, today), -2)
  assert.equal(autoGanttWeek(versions[1], true, today), 0)

  const week = locateWeekForDate('2026-12-10', today, 14)
  const win = ganttWindow(today, week, 14)
  assert.ok('2026-12-10' >= win.first && '2026-12-10' <= win.last)
  assert.equal(win.days.length, 14)
  const narrow = ganttWindow(today, 0, 7)
  assert.equal(narrow.days.length, 7)
})
