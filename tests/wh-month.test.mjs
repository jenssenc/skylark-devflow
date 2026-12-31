import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { hasWhSource, testModel, testHours } from './wh-mode.mjs'
import { monthlyWork } from './wh-month.mjs'
import { unzipEntries } from './wh-workbook.mjs'

const plans = hasWhSource ? await import('../src/wh/plan.ts') : {}

testModel('工时月表按工作日排序，跨月同岗、同人和子任务的分摊与合计一致', () => {
  const settings = plans.defaultSettings()
  const query = { year: 2027, month: 3, scope: '按月', personId: '', kind: '', query: '' }
  const early = { id: 'early', req: 'PM-1', kind: '需求', title: '月初', person: '主责', personId: 'owner', anchor: '2027-02-25',
    entries: [{ owner: 1.23, 'task:PM-2:owner': 0.77, 'task:PM-3:helper': 0.55 }, { helper: 0.45 }, {}, {}, {}] }
  const late = { ...early, id: 'late', req: 'PM-4', title: '月末', anchor: '2027-03-29', entries: [{}, {}, {}, { pm: 0.55 }, {}] }
  const report = plans.report([late, early], settings, query)
  assert.deepEqual(report.rows.map(plan => plan.row.id), ['early', 'late'])
  assert.equal(report.sum, 1.55)
  const previous = plans.report([late, early], settings, { ...query, month: 2 })
  const totals = new Map()
  for (const period of [previous, report]) {
    const shares = plans.memberEstimates(period)
    assert.equal(shares.reduce((total, share) => total + Math.round(share.total * 100), 0), Math.round(period.sum * 100))
    for (const share of shares) totals.set(share.personId, (totals.get(share.personId) ?? 0) + Math.round(share.total * 100))
  }
  assert.deepEqual(Object.fromEntries(totals), { owner: 200, helper: 100, pm: 55 })
})

testHours('按成员核对需求本体、改派前后和另一子任务，跨月、按人、按日及导出只取匹配记录', async context => {
  const service = await fixture(context)
  const { main, task, second, late, month, interim, interimPlan, owner, helper, report } = await monthlyWork(service)
  const page = await report()
  assert.deepEqual(page.filterOptions.months, ['2025-04', '2025-03', '2025-02'])
  const settings = (await service.call('/wh/settings?projectId=' + service.project + '&month=' + month, undefined, service.pm)).json
  assert.deepEqual(settings.months, page.filterOptions.months)
  assert.equal(page.kpis.totalDays, 4.55)
  assert.equal(page.versionTotal.personDays, 4.55)
  assert.deepEqual(page.peopleRows.map(person => [person.personName, person.personDays]), [['接口开发', 2.65], ['主开发', 1.55], ['林悦', 0.35]])
  assert.deepEqual(page.requestRows.map(row => [row.reqId, row.workStart, row.workEnd, row.monthDays]), [
    [main.id, '2025-03-01', '2025-03-15', 2.4], [late.id, '2025-03-28', '2025-03-28', 2], ['', '2025-03-02', '2025-03-02', 0.15],
  ])
  assert.equal(interim.detail.estimateDays, 2)
  assert.equal(plans.schedule(interimPlan.rows[0]).total, 2)
  assert.equal(interim.detail.scopeDays, 0.75)
  assert.equal(page.requestRows[0].cumulativeDays, 2.8)
  assert.equal(page.requestRows[0].estimateDays, 3.75)
  assert.equal((await report('&requestOrder=dateDesc')).requestRows[0].reqId, late.id)
  const scoped = await report('&personId=' + helper.id)
  assert.deepEqual(scoped.requestRows.map(row => [row.reqId, row.workStart, row.monthDays]), [[main.id, '2025-03-03', 0.65], [late.id, '2025-03-28', 2]])
  assert.deepEqual((await report('&personId=' + helper.id + '&requestOrder=daysDesc')).requestRows.map(row => row.reqId), [late.id, main.id])
  assert.equal(scoped.requestRows[0].cumulativeDays, 2.8)
  const detail = (await report('&allTime=0&reqId=' + main.id)).detail
  assert.deepEqual([detail.scopeDays, detail.directDays, detail.subtaskDays, detail.cumulativeDays], [2.4, 1.3, 1.1, 2.8])
  const parts = detail.workItems.map(item => [item.targetId, item.personName, item.estimateDays, item.actualDays])
  assert.deepEqual(parts.sort(), [[main.id, '林悦', 0.5, 0.2], [main.id, '主开发', 1.5, 1.1], [task.id, '接口开发', null, 0.35],
    [task.id, '主开发', 1.25, 0.45], [second.id, '接口开发', 0.5, 0.3]].sort())
  const day = (await report('&reqId=' + main.id + '&allTime=0&workDate=2025-03-03&personId=' + helper.id)).detail
  assert.equal(day.scopeDays, 0.35)
  assert.equal(day.workItems.length, 1)
  assert.equal(day.workItems[0].targetId, task.id)
  const { project, pm, base, url } = service
  const download = async (path, body, headers) => {
    const response = await fetch(url + '/api' + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal(response.status, 200)
    return unzipEntries(Buffer.from(await response.arrayBuffer()))
  }
  const sheets = await download('/wh/export', { month, projectId: project, sheets: ['月度汇总', '每日工时', '需求投入', '工时明细'], requestOrder: 'dateDesc' }, pm)
  const requests = sheets.get('xl/worksheets/sheet3.xml')
  assert.ok(requests.indexOf(late.title) < requests.indexOf(main.title))
  assert.match(requests, /首个工作日/)
  assert.ok(requests.includes('<v>4.55</v>'))
  const rowsOf = index => Array.from(sheets.get('xl/worksheets/sheet' + index + '.xml').matchAll(/<row [^>]*>(.*?)<\/row>/g), ([, row]) =>
    Array.from(row.matchAll(/<v>([^<]+)<\/v>|<t [^>]*>([^<]*)<\/t>/g), ([, number, text]) => number === undefined ? text : Number(number)))
  const summary = rowsOf(1), calendar = rowsOf(2), detailRows = rowsOf(4).filter(row => /^WH-[0-9]+$/.test(row[0]))
  for (const member of page.peopleRows) {
    const sameMember = row => row[0] === member.personName
    assert.equal(summary.find(sameMember).at(-2), member.personDays)
    assert.equal(calendar.find(sameMember).at(-1), member.personDays)
    const logged = detailRows.filter(row => row[2] === member.personName)
    assert.equal(logged.reduce((sum, row) => sum + Math.round(row[9] * 100), 0), Math.round(member.personDays * 100))
  }
  assert.deepEqual(detailRows.filter(row => row[6].startsWith(task.id + ' · ')).map(row => [row[2], row[9]]), [['主开发', 0.45], ['接口开发', 0.35]])
  assert.deepEqual(rowsOf(3).find(row => row[1] === main.id).slice(-2), ['2025-03-01', '2025-03-15'].map(day => Date.parse(day) / 86400000 + 25569))
  const self = await download(base + '/requirements/export', { source: 'board', ids: [main.id] }, owner.headers)
  const personal = self.get('xl/worksheets/sheet1.xml')
  assert.match(personal, /本人实际工时/)
  assert.ok(personal.includes('<v>4.55</v>'))
  assert.ok(!personal.includes('<v>5.8</v>'))
  const previous = page.detailEntries.find(entry => entry.targetId === task.id && entry.principalId === helper.id)
  await service.call('/wh/entries', { action: 'update', id: previous.id, revision: previous.revision, projectId: project,
    operationId: randomUUID(), workDate: '2025-02-28', reason: '还原实际工作日' }, helper.headers)
  const moved = await report('&personId=' + helper.id)
  assert.equal(moved.kpis.totalDays, 2.3)
  assert.equal(moved.requestRows[0].workStart, '2025-03-15')
  assert.equal(moved.requestRows[0].cumulativeDays, 2.8)
  assert.equal((await report()).kpis.totalDays, 4.2)
})
