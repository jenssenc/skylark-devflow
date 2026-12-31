import { hasWhSource, testModel, testHours as test } from './wh-mode.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { unzipEntries } from './wh-workbook.mjs'
import { fixture } from './fixture.mjs'
const { defaultRule, personDaysForEntries, round2 } = hasWhSource ? await import('../server/wh/model.ts') : {}

testModel('WH-04 · 人天按项目及月份合计后折算，交错、封存和生效前的规则不混用',()=>{
  const rules=new Map([['alpha',{...defaultRule('alpha'),minutesPerDay:420,effectiveMonth:'2026-02'}]])
  const locked=new Map([['alpha|2026-03',{locked:true,frozenMinutesPerDay:360}]])
  const calc=rows=>personDaysForEntries(rows,rules,locked)
  const entry=(month,minutes,projectId='alpha')=>({projectId,month,minutes})
  assert.equal(calc([]),0)
  assert.equal(calc([entry('2026-03',0)]),0)
  assert.equal(calc([entry('2026-02',15),entry('2026-02',15)]),round2(30/420))
  assert.equal(calc([entry('2026-02',15),entry('2026-01',45),entry('2026-03',90),entry('2026-02',45,'beta'),
    entry('2026-02',15),entry('2026-03',30)]),round2(30/420+45/480+120/360+45/480))
})

function isoTodayBeijing() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const g = t => parts.find(p => p.type === t).value
  return `${g('year')}-${g('month')}-${g('day')}`
}

function shiftIsoDate(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10)
}

function prevMonthDay(today) {
  const [y, m] = today.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 2, 15))
  return dt.toISOString().slice(0, 10)
}

test('WH-01/02/03 · 一天多笔、幂等重试、修订冲突、历史追溯与作废', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('wh-dev1', '张开发', 'dev')
  const ver = await f.act('version.create', { name: '1.0.0', date: '2030-06-01' })
  const req = await f.act('requirement.create', { title: '导出筛选列表', version: ver.name, ends: ['前端'] })
  const task = await f.act('task.create', { req: req.id, revision: req.revision, title: '列选择交互', end: '前端', owner: '张开发' })
  const today = isoTodayBeijing()

  // 1. Log 1.5h (90 min)
  const op1 = randomUUID()
  const r1 = (await f.call('/wh/entries', {
    action: 'create',
    projectId: f.project,
    operationId: op1,
    workDate: today,
    targetKind: 'task',
    targetId: task.id,
    workKind: '需求开发',
    minutes: 90,
    note: '上午完成列选择器',
  }, dev)).json.result
  assert.equal(r1.hours, 1.5)
  assert.equal(r1.reqId, req.id)
  assert.equal(r1.versionName, '1.0.0')

  // 2. Log 0.5h (30 min) with op2, then replay exact same op2 -> must NOT double-count!
  const op2 = randomUUID()
  const body2 = {
    action: 'create',
    projectId: f.project,
    operationId: op2,
    workDate: today,
    targetKind: 'task',
    targetId: task.id,
    workKind: '需求开发',
    minutes: 30,
    note: '下午补充边界处理',
  }
  const r2 = (await f.call('/wh/entries', body2, dev)).json.result
  const replay = (await f.call('/wh/entries', body2, dev)).json.result
  assert.equal(replay.id, r2.id)

  // Reusing op2 with different payload -> 409 IDEMPOTENCY_CONFLICT
  await f.call('/wh/entries', { ...body2, minutes: 45 }, dev, 409)

  // Receipt query returns saved result
  const receipt = (await f.call(`/wh/operations/${f.project}/${op2}`, undefined, dev)).json
  assert.equal(receipt.result.id, r2.id)

  // Weekly view shows 2 entries totaling 2.0h
  const wk1 = (await f.call(`/wh/week?projectId=${f.project}&date=${today}`, undefined, dev)).json
  assert.equal(wk1.dayEntries.length, 2)
  assert.equal(wk1.dayEntries.reduce((s, e) => s + e.minutes, 0), 120)

  // 3. Update second entry 0.5h -> 0.75h (45 min)
  const upd = (await f.call('/wh/entries', {
    action: 'update',
    projectId: f.project,
    operationId: randomUUID(),
    id: r2.id,
    revision: r2.revision,
    minutes: 45,
    reason: '复核实际耗时',
  }, dev)).json.result
  assert.equal(upd.hours, 0.75)
  assert.equal(upd.revision, 2)

  // Stale revision update fails with 409
  await f.call('/wh/entries', {
    action: 'update',
    projectId: f.project,
    operationId: randomUUID(),
    id: r2.id,
    revision: 1,
    minutes: 60,
  }, dev, 409)

  // History shows create (30 min) and update (30 -> 45 min)
  const histRes = (await f.call(`/wh/entries?projectId=${f.project}&mine=1&includeHistory=1`, undefined, dev)).json
  assert.equal(histRes.totalHours, 2.25)
  assert.equal(histRes.historyByEntry[r2.id].length, 2)
  assert.equal(histRes.historyByEntry[r2.id][0].before.minutes, 30)
  assert.equal(histRes.historyByEntry[r2.id][0].after.minutes, 45)
  assert.equal(histRes.historyByEntry[r2.id][0].reason, '复核实际耗时')

  // 4. Void first entry -> remaining 0.75h
  await f.call('/wh/entries', {
    action: 'void',
    projectId: f.project,
    operationId: randomUUID(),
    id: r1.id,
    revision: r1.revision,
    reason: '合并到其他记录',
  }, dev)
  const afterVoid = (await f.call(`/wh/entries?projectId=${f.project}&mine=1`, undefined, dev)).json
  assert.equal(afterVoid.totalHours, 0.75)
})

test('WH-04 · 跨月归集、PM-84 验收样例（38h/36h/+58.3%）与 Bug 双重关联去重', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('wh-dev2', '李研发', 'dev')
  const ver = await f.act('version.create', { name: '1.7.0', date: '2030-12-28' })
  const req = await f.act('requirement.create', { title: '列表导出保留筛选和列顺序', version: ver.name, ends: ['前端', '后端'] })
  const task = await f.act('task.create', { req: req.id, revision: req.revision, title: '导出列选择器', end: '前端', owner: '李研发' })
  const bug = await f.act('bug.create', { title: '导出后隐藏列重新出现', desc: '隐藏列仍导出', expect: '排除隐藏列', req: req.id, task: task.id, priority: '高', block: true })

  // Unsplit requirement can also log hours directly
  const unsplit = await f.act('requirement.create', { title: '尚未拆分子任务的需求', version: ver.name })

  const today = isoTodayBeijing()
  const month = today.slice(0, 7)
  const day1 = `${month}-01`
  const day2 = shiftIsoDate(day1, 1) <= today ? shiftIsoDate(day1, 1) : day1
  const prevDay = prevMonthDay(today)

  // Save 24h estimate on req
  await f.call('/wh/estimates', {
    projectId: f.project,
    operationId: randomUUID(),
    reqId: req.id,
    minutes: 24 * 60,
    basis: '原始估算',
    revision: 0,
  }, f.pm)

  // Log 38h total: dev 24h (split across 3 days: 10h + 12h + 2h), integration 4h, change 6h, bug fix 3h, rework 1h
  const logs = [
    { workDate: day1, targetKind: 'task', targetId: task.id, workKind: '需求开发', minutes: 10 * 60 },
    { workDate: day2, targetKind: 'task', targetId: task.id, workKind: '需求开发', minutes: 12 * 60 },
    { workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 2 * 60 },
    { workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '联调测试', minutes: 4 * 60 },
    { workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求变更', minutes: 6 * 60 },
    { workDate: today, targetKind: 'bug', targetId: bug.id, workKind: '缺陷修复', minutes: 3 * 60 },
    { workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '验收返工', minutes: 1 * 60 },
  ]
  const created = []
  for (const item of logs) {
    // Spread across dev and pm so no single user exceeds 24h on day1=today when running on 1st of month
    const actor = item.minutes >= 10 * 60 ? dev : f.pm
    const res = (await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), ...item }, actor)).json.result
    created.push({ entry: res, actor })
  }
  // Log 1h on unsplit req + 1h non-req meeting
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: unsplit.id, workKind: '需求开发', minutes: 60 }, f.pm)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'other', targetId: 'MEETING', workKind: '其他', minutes: 60, note: '周会评审' }, f.pm)

  const rep1 = (await f.call(`/wh/report?month=${month}&projectId=${f.project}&reqId=${req.id}&allTime=1`, undefined, f.pm)).json
  const reqRow = rep1.requestRows.find(r => r.reqId === req.id)
  assert.equal(reqRow.monthHours, 38)
  assert.equal(reqRow.cumulativeHours, 38)
  assert.equal(reqRow.cumulativeDays, 4.75)
  assert.equal(reqRow.monthDays, 4.75)
  assert.equal(reqRow.estimateDays, 3)
  assert.equal(reqRow.deviation.diffDays, 1.75)
  assert.equal(reqRow.estimateHours, 24)
  assert.equal(reqRow.deviation.diffHours, 14)
  assert.equal(reqRow.deviation.pct, 58.3)
  assert.equal(rep1.detail.bars.find(b => b.kind === '缺陷修复').hours, 3)
  assert.equal(rep1.detail.bars.find(b => b.kind === '缺陷修复').personDays, 0.38)
  assert.equal(rep1.detail.scopeDays, 4.75)
  assert.equal(rep1.detail.estimateDays, 3)
  assert.equal(rep1.detail.deviation.diffDays, 1.75)

  // Move the 2h dev entry to previous month -> current month becomes 36h, cumulative stays 38h!
  const twoHour = created[2]
  await f.call('/wh/entries', {
    action: 'update',
    projectId: f.project,
    operationId: randomUUID(),
    id: twoHour.entry.id,
    revision: twoHour.entry.revision,
    workDate: prevDay,
    reason: '更正实际发生日为上月',
  }, twoHour.actor)

  const rep2 = (await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, f.pm)).json
  const compactPath='/wh/report?month='+month+'&projectId='+f.project+'&includeEntries=0'
  const compact=(await f.call(compactPath,undefined,f.pm)).json
  assert.ok(rep2.detailEntries.some(entry=>entry.note==='周会评审'))
  assert.deepEqual(compact,{...rep2,detailEntries:[]})
  const bugEntry=rep2.detailEntries.find(entry=>entry.targetId===bug.id)
  const query=new URLSearchParams({projectId:f.project,month,version:bugEntry.versionName,direction:bugEntry.direction,
    workKind:bugEntry.workKind,targetKind:'bug',targetId:bug.id,includeHistory:'1'})
  const drilled=(await f.call('/wh/entries?'+query,undefined,f.pm)).json
  assert.deepEqual(drilled.entries,[bugEntry])
  assert.deepEqual(Object.keys(drilled.historyByEntry),[bugEntry.id])
  const detailPath='/wh/entries?projectId='+f.project+'&month='+month+'&includeHistory=1'
  for(const [filter,match] of [
    ['&onlyUnattributed=1',entry=>!entry.reqId],
    ['&groupKinds=缺陷修复,验收返工',entry=>['缺陷修复','验收返工'].includes(entry.workKind)],
    ['&groupKinds=技术维护,人工复核,其他&workKind=其他',entry=>entry.workKind==='其他'],
    ['&groupKinds=技术维护,人工复核,其他&workKind=需求开发',()=>false],
  ]){
    const rows=rep2.detailEntries.filter(match)
    const selected=(await f.call(detailPath+filter,undefined,f.pm)).json
    assert.deepEqual(selected.entries,rows)
    assert.deepEqual(Object.keys(selected.historyByEntry).sort(),rows.map(row=>row.id).sort())
    assert.equal(selected.totalMinutes,rows.reduce((sum,row)=>sum+row.minutes,0))
  }
  await f.call(detailPath+'&groupKinds=不存在',undefined,f.pm,400)
  await f.call(detailPath+'&onlyUnattributed=1&reqId='+req.id,undefined,f.pm,400)
  for(const key of ['direction','version','targetId','targetKind','workKind']){
    const different=new URLSearchParams(query)
    different.set(key,key==='workKind'?'需求开发':key==='targetKind'?'task':'不同条件')
    const empty=(await f.call('/wh/entries?'+different,undefined,f.pm)).json
    assert.deepEqual(empty.entries,[])
    assert.deepEqual(empty.historyByEntry,{})
  }
  const reqRow2 = rep2.requestRows.find(r => r.reqId === req.id)
  assert.equal(reqRow2.monthHours, 36)
  assert.equal(reqRow2.monthDays, 4.5)
  assert.equal(reqRow2.cumulativeDays, 4.75)
  assert.equal(reqRow2.cumulativeHours, 38)
  assert.equal(reqRow2.deviation.diffHours, 14)
  assert.equal(reqRow2.deviation.pct, 58.3)
  const rep2Detail = (await f.call(`/wh/report?month=${month}&projectId=${f.project}&reqId=${req.id}&allTime=1`, undefined, f.pm)).json
  const compactDetail=(await f.call(compactPath+'&reqId='+req.id+'&allTime=1',undefined,f.pm)).json
  assert.deepEqual(compactDetail,{...rep2Detail,detailEntries:[]})
  assert.deepEqual(compactDetail.filterOptions,compact.filterOptions)
  assert.deepEqual(compactDetail.activeKinds,compact.activeKinds)
  assert.equal(compactDetail.detail.bars.reduce((sum,row)=>sum+row.minutes,0),compactDetail.detail.scopeMinutes)
  const before=await f.view()
  const position=before.data.requirements.findIndex(row=>row.id===req.id)
  assert.ok(position>=0)
  await f.db.query("UPDATE df_project SET state=jsonb_set(state,ARRAY['requirements',$3::text,'title'],to_jsonb($1::text)) WHERE id=$2 AND state->'requirements'->$3::int->>'id'=$4",['修订不变的标题更新',f.project,position,req.id])
  const refreshed=(await f.call(compactPath,undefined,f.pm)).json
  assert.equal(refreshed.requestRows.find(row=>row.reqId===req.id).title,'修订不变的标题更新')
  const freshView=await f.view()
  assert.equal(freshView.revision,before.revision)
  assert.equal(freshView.data.requirements.find(row=>row.id===req.id).title,'修订不变的标题更新')
  assert.ok(rep2Detail.detail.historyByEntry[twoHour.entry.id]?.length >= 2, '单需求投入明细应携带修订历史以查看前后值')
  // Unsplit req and non-req row both preserved and accounted in total
  assert.equal(rep2.requestRows.find(r => r.reqId === unsplit.id).monthHours, 1)
  assert.equal(rep2.requestRows.find(r => r.reqId === '').monthHours, 1)
  assert.equal(rep2.kpis.totalHours, 38) // 36 + 1 + 1
  await f.db.query(
    "UPDATE df_work_hour SET direction='外包', version_name='补录版本', work_kind='人工复核' WHERE project_id=$1 AND req_id=$2",
    [f.project,unsplit.id],
  )
  const all=(await f.call(compactPath,undefined,f.pm)).json
  const filtered=(await f.call(compactPath+'&reqId='+req.id+'&allTime=0&workKind=缺陷修复',undefined,f.pm)).json
  assert.deepEqual(filtered.filterOptions,all.filterOptions)
  assert.ok(filtered.filterOptions.versions.includes('补录版本'))
  assert.ok(filtered.filterOptions.directions.includes('外包'))
  assert.ok(filtered.activeKinds.includes('人工复核'))
  assert.deepEqual(filtered.detail.entries,[bugEntry])
  assert.deepEqual(Object.keys(filtered.detail.historyByEntry),[bugEntry.id])
  assert.equal(filtered.detail.cumulativeHours,38)
  assert.equal(filtered.detail.scopeHours,3)
  assert.equal(filtered.detail.scopeDays,0.38)
  assert.equal(filtered.detail.cumulativeDays,4.75)
  assert.equal(filtered.detail.members[0].personDays,0.38)
  const whole=(await f.call(compactPath+'&reqId='+req.id+'&entire=1',undefined,f.pm)).json
  assert.deepEqual(whole.kpis,all.kpis)
  assert.equal(whole.detail.cumulativeHours,38)
  const both=(await f.call(compactPath+'&reqId='+req.id+'&targetReqId='+unsplit.id,undefined,f.pm)).json
  assert.deepEqual(both.detail,whole.detail)
  assert.equal(both.estimate.targetReqId,unsplit.id)
})

test('WH-01/05/07 · 规则边界、零工时、跨项目 24h 上限（不泄露他项）与封存冻结折算', async t => {
  const f = await fixture(t)
  const otherProjectId = f.projects.find(p => p.id !== f.project).id
  const reqA = await f.act('requirement.create', { title: '项目 A 需求' })
  const today = isoTodayBeijing()
  const prevDay = prevMonthDay(today)
  const prevMonth = prevDay.slice(0, 7)
  const curMonth = today.slice(0, 7)
  const tomorrow = shiftIsoDate(today, 1)

  // Reject negative, non-step, >24h, future date, and impossible calendar dates (no 500!)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: -15 }, f.pm, 400)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 10 }, f.pm, 400)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 1500 }, f.pm, 400)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: tomorrow, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 60 }, f.pm, 400)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: '2026-02-31', targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 60 }, f.pm, 400)
  await f.call(`/wh/entries?projectId=${f.project}&mine=1&dateFrom=2026-02-31`, undefined, f.pm, 400)

  // Explicit 0 minutes allowed & distinguished from missing in calendar
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: prevDay, targetKind: 'requirement', targetId: reqA.id, workKind: '其他', minutes: 0, note: '明确无投入' }, f.pm)
  const calRep = (await f.call(`/wh/report?month=${prevMonth}&projectId=${f.project}`, undefined, f.pm)).json
  const dayNum = Number(prevDay.slice(-2))
  const zeroCell = calRep.calendarRows[0].cells.find(c => c.day === dayNum)
  assert.equal(zeroCell.status, 'zero')
  assert.equal(zeroCell.personDays, 0)

  // Cross-project 24h cap: 16h in project A, then 9h in project B -> rejected without leaking project A name
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 16 * 60 }, f.pm)
  const capErr = (await f.call('/wh/entries', { action: 'create', projectId: otherProjectId, operationId: randomUUID(), workDate: today, targetKind: 'other', targetId: 'MEETING', workKind: '其他', minutes: 9 * 60 }, f.pm, 400)).json
  assert.equal(capErr.code, 'DAILY_CAP_EXCEEDED')
  assert.ok(!capErr.error.includes('新项目'), '跨项目超限提示不得泄露其他项目名称')
  // 8h succeeds (16 + 8 = 24h)
  await f.call('/wh/entries', { action: 'create', projectId: otherProjectId, operationId: randomUUID(), workDate: today, targetKind: 'other', targetId: 'MEETING', workKind: '其他', minutes: 8 * 60 }, f.pm)

  // Lock previous month at 8h/day with 8h entry (= 1.00 day), then change rule to 7h/day for open months
  const prevDay2 = shiftIsoDate(prevDay, 1)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: prevDay2, targetKind: 'requirement', targetId: reqA.id, workKind: '需求开发', minutes: 8 * 60 }, f.pm)
  await f.call('/wh/months', { projectId: f.project, operationId: randomUUID(), month: prevMonth, action: 'lock', revision: 0 }, f.pm)
  await f.call('/wh/rules', { projectId: f.project, operationId: randomUUID(), revision: 0, minutesPerDay: 420, stepMinutes: 15, requireOnDeliver: false, allowNonReq: true, effectiveMonth: curMonth }, f.pm)

  const lockedRep = (await f.call(`/wh/report?month=${prevMonth}&projectId=${f.project}`, undefined, f.pm)).json
  assert.equal(lockedRep.kpis.totalDays, 1) // frozen at 8h/day
  const openRep = (await f.call(`/wh/report?month=${curMonth}&projectId=${f.project}`, undefined, f.pm)).json
  assert.equal(openRep.kpis.totalDays, Number((16 / 7).toFixed(2))) // 7h/day for current open month
  for(const scope of [f.project,'all']){
    const path='/wh/report?month='+curMonth+'&projectId='+scope
    const full=(await f.call(path,undefined,f.pm)).json
    const reduced=(await f.call(path+'&includeEntries=0',undefined,f.pm)).json
    assert.deepEqual(reduced,{...full,detailEntries:[]})
    assert.equal(reduced.requestRows.find(row=>row.reqId===reqA.id && row.projectId===f.project).cumulativeDays,3.29)
  }
})

test('WH-04/05/07 · 旧分钟与新百分之一人天混合时，封存、跨项目、明细和导出按原值复算', async t => {
  const f = await fixture(t)
  const projectId = f.project
  const other = f.projects.find(p => p.id !== projectId).id
  const req = await f.act('requirement.create', { title: '混合记录的累计投入' })
  const today = isoTodayBeijing()
  const month = today.slice(0, 7)
  const priorDate = prevMonthDay(today)
  const priorMonth = priorDate.slice(0, 7)
  const write = async (path, data) => (await f.call('/wh/' + path, { projectId, operationId: randomUUID(), ...data }, f.pm)).json.result
  const log = data => write('entries', { action: 'create', workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', ...data })
  const read = async (scope, suffix = '') => (await f.call(`/wh/report?month=${month}&projectId=${scope}${suffix}`, undefined, f.pm)).json

  // 上月封存时 60 / 480 + 2 × 0.01 = 0.145。与本月同一需求，不能把百分之一人天再从兼容分钟折回。
  const moved = await log({ minutes: 60 })
  await write('entries', { action: 'update', id: moved.id, revision: moved.revision, workDate: priorDate })
  for (let i = 0; i < 2; i++) await log({ workDate: priorDate, personDays: 0.01 })
  await write('months', { month: priorMonth, action: 'lock', revision: 0 })
  await write('rules', { revision: 0, minutesPerDay: 420, stepMinutes: 15, requireOnDeliver: false, allowNonReq: true })
  const prior = (await f.call(`/wh/report?month=${priorMonth}&projectId=${projectId}`, undefined, f.pm)).json
  assert.equal(prior.reportVersions[projectId].minutesPerDay, 480)
  assert.equal(prior.kpis.totalDays, 0.15)

  // 本月 A 项目 210 / 420 + 3 × 0.01 + 0.23 = 0.76，另一个项目同日 120 / 480 = 0.25。
  await log({ minutes: 210 })
  for (let i = 0; i < 3; i++) await log({ personDays: 0.01 })
  await log({ workKind: '验收返工', personDays: 0.23 })
  await log({ projectId: other, targetKind: 'other', targetId: 'MEETING', workKind: '其他', minutes: 120 })
  await write('estimates', { reqId: req.id, revision: 0, personDays: 0.58 })
  const report = await read('all')
  assert.deepEqual(await read('all', '&includeEntries=0'), { ...report, detailEntries: [] })
  assert.deepEqual(await read('all', '&preview=1'), report)
  assert.equal(report.kpis.totalDays, 1.01)
  assert.equal(report.kpis.totalMinutes, 439)
  assert.equal(report.kpis.totalHours, 7.32)
  assert.equal(report.kpis.reworkDays, 0.23)
  assert.equal(report.kpis.reworkPct, 22.8)
  assert.equal(report.peopleRows[0].byKindDays['需求开发'], 0.53)
  assert.equal(report.peopleTotalsByKindDays['其他'], 0.25)
  assert.equal(report.peopleRows[0].personDays, 1.01)
  const cell = report.calendarRows[0].cells.find(c => c.date === today)
  assert.equal(cell.personDays, 1.01)
  assert.equal(cell.overStandard, true)
  assert.equal(report.versionTotal.personDays, 1.01)
  assert.equal(report.versionRows.find(v => v.projectId === projectId).personDays, 0.76)
  assert.deepEqual(report.detailEntries.map(e => e.rawPersonDays).sort((a,b) => a-b), [0.01, 0.01, 0.01, 0.23, 0.25, 0.5])

  const row = report.requestRows.find(r => r.projectId === projectId)
  assert.equal(row.monthDays, 0.76)
  assert.equal(row.cumulativeDays, 0.91)
  assert.equal(row.cumulativeMinutes, 389)
  assert.equal(row.estimateDays, 0.58)
  assert.equal(row.deviation.diffDays, 0.33)
  assert.equal(row.deviation.pct, 56) // 以 0.905 计算，不能先取成 0.91。
  const single = await read(projectId, '&reqId=' + req.id + '&allTime=1')
  assert.deepEqual(single.requestRows[0], row)
  assert.equal(single.detail.scopeDays, 0.91)
  assert.deepEqual(single.detail.deviation, row.deviation)
  assert.equal(single.detail.historyByEntry[moved.id][0].before.personDays, 0.14)
  assert.equal(single.detail.historyByEntry[moved.id][0].after.personDays, 0.13)
  const filtered = await read(projectId, '&reqId=' + req.id + '&allTime=0&workKind=验收返工')
  assert.equal(filtered.detail.scopeDays, 0.23)
  assert.deepEqual(filtered.detail.deviation, row.deviation)

  const res = await fetch(f.url + '/api/wh/export', {
    method: 'POST', headers: { ...f.pm, 'content-type': 'application/json' },
    body: JSON.stringify({ month, projectId: 'all', sheets: ['需求投入', '工时明细', 'Bug 与返工'] }),
  })
  assert.equal(res.status, 200)
  const files = unzipEntries(Buffer.from(await res.arrayBuffer()))
  const requests = files.get('xl/worksheets/sheet1.xml')
  assert.match(requests, /r="F2" t="n"[^>]*><v>0\.76<\/v>/)
  assert.match(requests, /r="G2" t="n"[^>]*><v>0\.91<\/v>/)
  assert.match(requests, /r="H2" t="n"[^>]*><v>0\.58<\/v>/)
  assert.match(requests, /\+0\.33 人天 \(\+56%\)/)
  const detail = files.get('xl/worksheets/sheet2.xml')
  assert.equal(detail.match(/r="J\d+" t="n"[^>]*><v>0\.01<\/v>/g)?.length, 3)
  assert.match(files.get('xl/worksheets/sheet3.xml'), /r="H2" t="n"[^>]*><v>0\.23<\/v>/)
})

test('WH-07 · 预览独立取前六笔与前六笔返工，汇总、筛选、空月与更正保持一致',async t=>{
  const app=await fixture(t)
  const owner=(await app.view()).user
  const path='/wh/report?month=2026-01&projectId='+app.project
  const read=async suffix=>(await app.call(path+suffix,undefined,app.pm)).json
  const previews=async suffix=>{
    const all=await read(suffix)
    const preview=await read(suffix+'&preview=1')
    const first=all.detailEntries.slice(0,6)
    const rework=all.detailEntries.filter(row=>['需求变更','验收返工','缺陷修复'].includes(row.workKind)).slice(0,6)
    assert.deepEqual(preview,{...all,detailEntries:[...new Set([...first,...rework])]})
    return preview
  }
  assert.equal((await previews('')).kpis.entryCount,0)
  await app.db.query(`INSERT INTO df_work_hour(id,project_id,principal_id,person_name,work_date,target_kind,target_id,target_title,work_kind,minutes,note)
    SELECT 'p-'||num,$1,$2,$3,date '2026-01-01'+num,'other','test','测试',
    CASE WHEN num < 9 THEN '验收返工' ELSE '其他' END,15,'明细-'||num FROM generate_series(0,15) num`,[app.project,owner.id,owner.name])
  const first=await previews('')
  assert.equal(first.detailEntries.length,12)
  assert.equal(first.kpis.entryCount,16)
  assert.equal((await previews('&workKind=验收返工')).detailEntries.length,6)
  assert.deepEqual((await read('&preview=1&includeEntries=0')).detailEntries,[])
  await app.db.query("UPDATE df_work_hour SET minutes=0, note='更正' WHERE id='p-15'")
  const latest=await previews('&entire=1&workKind=验收返工')
  assert.equal(latest.kpis.totalMinutes,225)
  assert.equal(latest.detailEntries[0].note,'更正')
  await app.call('/wh/report?month=0000-01&projectId='+app.project,undefined,app.pm,400)
  await app.call('/wh/entries?dateFrom=2026-02-01&dateTo=2026-01-01&projectId='+app.project,undefined,app.pm,400)
})

test('WH-01/04/05/07 · 多身份、自定义细粒度授权、撤权即时生效与外部 Agent 拒绝', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('wh-rbac-dev', '研发甲', 'dev')
  const outsider = await f.newUser('wh-rbac-out', '项目内暂用', 'member')
  const req = await f.act('requirement.create', { title: '权限测试需求' })
  const today = isoTodayBeijing()
  const month = today.slice(0, 7)

  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 120, note: '私密明细说明' }, dev)

  // Dev cannot view team report, team entries, export, or settings
  await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, dev, 403)
  await f.call(`/wh/entries?projectId=${f.project}`, undefined, dev, 403)
  await f.call('/wh/export', { month, projectId: f.project, sheets: ['月度汇总'] }, dev, 403)
  await f.call(`/wh/settings?projectId=${f.project}&month=${month}`, undefined, dev, 403)

  // External Agent rejected with 403 on all WH endpoints
  const agent = await f.grant('研发助手', ['develop', 'plan'])
  await f.call(`/wh/week?projectId=${f.project}`, undefined, agent.headers, 403)
  await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, agent.headers, 403)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 60 }, agent.headers, 403)

  // Create custom profiles via platform admin API
  const dir = (await f.call('/admin', undefined, f.pm)).json
  const createAccount = async (username, name, permissions) => {
    const pw = randomUUID()
    const u = (await f.call('/admin', { action: 'create', username, password: pw, name }, f.pm)).json
    const p = (await f.call('/admin', { action: 'profile', name: '角色-' + username, base: 'pm', permissions }, f.pm)).json
    await f.call('/admin', { action: 'access', id: u.id, projectId: f.project, previous: null, next: { role: 'pm', profileId: p.id, profileRevision: 1 } }, f.pm)
    return { headers: await f.login(username, pw), profileId: p.id, userId: u.id }
  }

  const summaryOnly = await createAccount('wh-sum', '仅汇总PM', ['wh_summary'])
  const exportPm = await createAccount('wh-exp', '可导出PM', ['wh_summary', 'wh_detail', 'wh_export'])
  const adminOnly = await createAccount('wh-adm', '仅规则管理', ['wh_admin'])

  // Summary-only PM sees aggregate hours, zero detailEntries, and 403 on /entries & /export
  const sumRes = (await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, summaryOnly.headers)).json
  assert.equal(sumRes.kpis.totalHours, 2)
  assert.equal(sumRes.kpis.totalDays, 0.25)
  assert.equal(sumRes.permissions.detail, false)
  assert.deepEqual(sumRes.detailEntries, [])
  const preview=(await f.call('/wh/report?month='+month+'&projectId='+f.project+'&preview=1',undefined,summaryOnly.headers)).json
  assert.deepEqual(preview,sumRes)
  const aggregate=(await f.call('/wh/report?month='+month+'&projectId='+f.project+'&reqId='+req.id,undefined,summaryOnly.headers)).json
  assert.equal(aggregate.detail.scopeHours,2)
  assert.deepEqual(aggregate.detail.entries,[])
  assert.deepEqual(aggregate.detail.historyByEntry,{})
  const prefix=f.projects.find(project=>project.id===f.project).prefix
  const second=(await f.call('/projects',{name:'同编号另一项目',prefix},f.pm)).json
  const secondReq=(await f.call('/projects/'+second.id+'/commands',{
    type:'requirement.create',payload:{title:'另一项目的工时'},operationId:randomUUID(),
  },f.pm)).json.result
  assert.equal(secondReq.id,req.id)
  const estimatePath='/wh/report?month='+month+'&projectId='+second.id+'&targetReqId='+req.id+'&detailProjectId='
  const estimate=(await f.call(estimatePath+second.id,undefined,f.pm)).json.estimate
  assert.deepEqual(estimate.targets,[{id:secondReq.id,title:secondReq.title}])
  await f.call(estimatePath+f.project,undefined,f.pm,404)
  await f.call('/admin',{action:'access',id:summaryOnly.userId,projectId:second.id,previous:null,
    next:{role:'pm',profileId:exportPm.profileId,profileRevision:1}},f.pm)
  await f.call('/wh/entries',{action:'create',projectId:second.id,operationId:randomUUID(),workDate:today,
    targetKind:'requirement',targetId:secondReq.id,workKind:'需求开发',minutes:45,note:'另一项目可见说明'},f.pm)
  const sharedPath='/wh/report?month='+month+'&projectId=all&includeEntries=0&allTime=0&reqId='+req.id+'&detailProjectId='
  const visible=(await f.call(sharedPath+second.id,undefined,summaryOnly.headers)).json
  assert.equal(visible.permissions.detail,false)
  assert.equal(visible.kpis.totalMinutes,165)
  assert.deepEqual(visible.detailEntries,[])
  assert.deepEqual(visible.detail.entries.map(entry=>entry.note),['另一项目可见说明'])
  assert.deepEqual(Object.keys(visible.detail.historyByEntry),[visible.detail.entries[0].id])
  assert.doesNotMatch(JSON.stringify(visible),/私密明细说明/)
  const restricted=(await f.call(sharedPath+f.project,undefined,summaryOnly.headers)).json
  assert.equal(restricted.detail.scopeMinutes,120)
  assert.deepEqual(restricted.detail.entries,[])
  assert.deepEqual(restricted.detail.historyByEntry,{})
  assert.doesNotMatch(JSON.stringify(restricted),/私密明细说明|另一项目可见说明/)
  await f.call(`/wh/entries?projectId=${f.project}`, undefined, summaryOnly.headers, 403)
  await f.call('/wh/export', { month, projectId: f.project, sheets: ['月度汇总'] }, summaryOnly.headers, 403)

  // Admin-only PM can access settings & lock, gets 403 on team report/export
  const setRes = (await f.call(`/wh/settings?projectId=${f.project}&month=${month}`, undefined, adminOnly.headers)).json
  assert.equal(setRes.monthSummary.hours, 2)
  await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, adminOnly.headers, 403)
  await f.call('/wh/export', { month, projectId: f.project, sheets: ['月度汇总'] }, adminOnly.headers, 403)

  // Export PM succeeds, then revoke wh_export -> immediately 403!
  const expOk = await fetch(f.url + '/api/wh/export', {
    method: 'POST',
    headers: { ...exportPm.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ month, projectId: f.project, sheets: ['月度汇总', '工时明细'] }),
  })
  assert.equal(expOk.status, 200)

  await f.call('/admin', { action: 'profile', id: exportPm.profileId, revision: 1, name: '角色-wh-exp', base: 'pm', permissions: ['wh_summary', 'wh_detail'] }, f.pm)
  await f.call('/wh/export', { month, projectId: f.project, sheets: ['月度汇总'] }, exportPm.headers, 403)

  // Remove outsider from project -> 404 on week
  const outUser = dir.users.find(u => u.username === 'wh-rbac-out') || (await f.call('/admin', undefined, f.pm)).json.users.find(u => u.username === 'wh-rbac-out')
  await f.call('/admin', { action: 'access', id: outUser.id, projectId: f.project, previous: { role: 'member', profileId: null }, next: null }, f.pm)
  await f.call(`/wh/week?projectId=${f.project}`, undefined, outsider, 404)
})

test('WH-05/07 · 真实六表 Excel (.xlsx) 生成、公式前缀纯文本安全、复算对账与封存冲突', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('wh-xls-dev', '王测试', 'dev')
  const ver = await f.act('version.create', { name: '2.0.0', date: '2030-08-01' })
  const req = await f.act('requirement.create', { title: '长标题含特殊符号 <&>"\' 与报表核对', version: ver.name })
  const bug = await f.act('bug.create', { title: '=HYPERLINK("http://evil","点我")', desc: '测试注入', expect: '纯文本展示', req: req.id, priority: '高' })
  const today = isoTodayBeijing()
  const month = today.slice(0, 7)

  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 150, note: '=SUM(A1:A9) + 特殊字符 <&>' }, dev)
  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'bug', targetId: bug.id, workKind: '缺陷修复', minutes: 90, note: '+1+1 @IMPORTXML' }, dev)

  const res = await fetch(f.url + '/api/wh/export', {
    method: 'POST',
    headers: { ...f.pm, 'content-type': 'application/json' },
    body: JSON.stringify({
      month,
      projectId: f.project,
      sheets: ['月度汇总', '每日工时', '需求投入', '工时明细', 'Bug 与返工', '项目与版本'],
      expectedReportVersions: { [f.project]: 1 },
    }),
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /spreadsheetml\.sheet/)
  const buf = Buffer.from(await res.arrayBuffer())
  const files = unzipEntries(buf)

  assert.ok(files.has('xl/workbook.xml'))
  const wb = files.get('xl/workbook.xml')
  for (const name of ['月度汇总', '每日工时', '需求投入', '工时明细', 'Bug 与返工', '项目与版本']) {
    assert.ok(wb.includes(name), `缺少工作表 ${name}`)
  }

  // Verify sheet 4 (工时明细) has frozen header, autoFilter, NO <f> formula elements, and escaped formula text
  const detailXml = files.get('xl/worksheets/sheet4.xml')
  assert.ok(detailXml.includes('state="frozen"'))
  assert.ok(detailXml.includes('<autoFilter '))
  assert.ok(!detailXml.includes('<f>'), '用户输入绝不能生成 Excel 公式节点')
  assert.ok(detailXml.includes('=SUM(A1:A9) + 特殊字符 &lt;&amp;&gt;'))
  assert.ok(detailXml.includes('+1+1 @IMPORTXML'))

  // 旧记录逐笔保留未截断的人天，复算后与按人、日期、需求和版本的合计相符。
  const sheets = Array.from({length: 6}, (_,i) => files.get(`xl/worksheets/sheet${i+1}.xml`))
  for (const sheet of sheets) {
    assert.match(sheet, /人天/)
    assert.doesNotMatch(sheet, /小时|（h）|\d\s*h\b|undefined|NaN/)
  }
  const numericVals = [...detailXml.matchAll(/<c r="[A-Z]+\d+" t="n"[^>]*><v>([^<]+)<\/v><\/c>/g)].map(m => Number(m[1]))
  assert.deepEqual(numericVals.sort((a,b) => a-b), [90/480, 150/480])
  assert.equal(numericVals.reduce((a, b) => a + b, 0), 0.5)
  const summaryXml = files.get('xl/worksheets/sheet1.xml')
  assert.ok(summaryXml.includes('<v>0.5</v>'))
  assert.match(summaryXml, /r="J2" t="n"[^>]*><v>0\.5<\/v>/)
  assert.match(summaryXml, /r="J3" t="n"[^>]*><v>0\.5<\/v>/)
  assert.equal(sheets[1].match(/<v>0\.5<\/v>/g)?.length, 2)
  assert.match(sheets[2], /r="F2" t="n"[^>]*><v>0\.5<\/v>/)
  assert.match(sheets[2], /r="F3" t="n"[^>]*><v>0\.5<\/v>/)
  assert.match(sheets[4], /r="H2" t="n"[^>]*><v>0\.1875<\/v>/)
  assert.match(sheets[5], /r="J2" t="n"[^>]*><v>0\.5<\/v>/)
  assert.match(sheets[5], /r="J3" t="n"[^>]*><v>0\.5<\/v>/)
  assert.ok(summaryXml.includes('未填工作日'))
  assert.ok(summaryXml.includes('报表版本'))
  assert.ok(summaryXml.includes('<autoFilter ref="A1:K2"/>'), '合计行不应被包含在自动筛选范围内')
  const reqSheetXml = files.get('xl/worksheets/sheet3.xml')
  assert.ok(reqSheetXml.includes('合计'))

  // Export with includeNotes=false omits free-text note column from 工时明细
  const noNotesRes = await fetch(f.url + '/api/wh/export', {
    method: 'POST',
    headers: { ...f.pm, 'content-type': 'application/json' },
    body: JSON.stringify({
      month,
      projectId: f.project,
      includeNotes: false,
      sheets: ['工时明细'],
    }),
  })
  assert.equal(noNotesRes.status, 200)
  const noNotesXml = unzipEntries(Buffer.from(await noNotesRes.arrayBuffer())).get('xl/worksheets/sheet1.xml')
  assert.ok(!noNotesXml.includes('工作说明') && !noNotesXml.includes('=SUM(A1:A9)'), '取消勾选说明列时不应导出说明内容')

  // Empty workdays rule marks empty past days as no_calendar instead of weekend/missing
  await f.call('/wh/rules', { projectId: f.project, operationId: randomUUID(), revision: 0, minutesPerDay: 480, stepMinutes: 15, workdays: [], requireOnDeliver: false, allowNonReq: true }, f.pm)
  const noCalRep = (await f.call(`/wh/report?month=${month}&projectId=${f.project}`, undefined, f.pm)).json
  assert.equal(noCalRep.hasCalendar, false)
  assert.ok(noCalRep.calendarRows[0].cells.every(c => c.status !== 'weekend' && c.status !== 'missing'))

  // Entire-month export MUST clear active personId/workKind filters from calendarRows too!
  const devUserId = (await f.view(dev)).user.id
  const entireRes = await fetch(f.url + '/api/wh/export', {
    method: 'POST',
    headers: { ...f.pm, 'content-type': 'application/json' },
    body: JSON.stringify({
      month,
      projectId: f.project,
      personId: devUserId,
      workKind: '缺陷修复',
      entire: true,
      sheets: ['月度汇总', '每日工时'],
      expectedReportVersions: { [f.project]: 1 },
      expectedLocked: { [f.project]: false },
    }),
  })
  assert.equal(entireRes.status, 200)
  const entireFiles = unzipEntries(Buffer.from(await entireRes.arrayBuffer()))
  const entireCalXml = entireFiles.get('xl/worksheets/sheet2.xml')
  assert.ok(entireCalXml.includes('林悦') && entireCalXml.includes('王测试'), '整月导出每日工时应包含全部授权成员')

  // Lock month & verify write rejection, first-lock expectedLocked conflict, reopen validation, and stale reportVersion rejection on export
  const locked = (await f.call('/wh/months', { projectId: f.project, operationId: randomUUID(), month, action: 'lock', revision: 0 }, f.pm)).json.result
  assert.equal(locked.locked, true)
  assert.equal(locked.reportVersion, 1)

  // First lock keeps reportVersion=1, so expectedLocked=false MUST still trigger 409 REPORT_VERSION_CHANGED!
  const lockStaleExp = (await f.call('/wh/export', {
    month,
    projectId: f.project,
    sheets: ['月度汇总'],
    expectedReportVersions: { [f.project]: 1 },
    expectedLocked: { [f.project]: false },
  }, f.pm, 409)).json
  assert.equal(lockStaleExp.code, 'REPORT_VERSION_CHANGED')

  await f.call('/wh/entries', { action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 60 }, dev, 409)

  // Reopen without reason rejected
  await f.call('/wh/months', { projectId: f.project, operationId: randomUUID(), month, action: 'reopen', revision: locked.revision, reason: '   ' }, f.pm, 400)
  const reopened = (await f.call('/wh/months', { projectId: f.project, operationId: randomUUID(), month, action: 'reopen', revision: locked.revision, reason: '补录遗漏修复工时' }, f.pm)).json.result
  assert.equal(reopened.locked, false)
  assert.equal(reopened.reportVersion, 2)

  // Export using stale reportVersion 1 is rejected with 409 REPORT_VERSION_CHANGED
  const staleExp = (await f.call('/wh/export', { month, projectId: f.project, sheets: ['月度汇总'], expectedReportVersions: { [f.project]: 1 } }, f.pm, 409)).json
  assert.equal(staleExp.code, 'REPORT_VERSION_CHANGED')

  // Concurrent entry create + month lock serialize cleanly without 500 or partial state
  const [resEntry, resLock] = await Promise.all([
    fetch(f.url + '/api/wh/entries', {
      method: 'POST',
      headers: { ...dev, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create', projectId: f.project, operationId: randomUUID(), workDate: today, targetKind: 'requirement', targetId: req.id, workKind: '需求开发', minutes: 30 }),
    }),
    fetch(f.url + '/api/wh/months', {
      method: 'POST',
      headers: { ...f.pm, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: f.project, operationId: randomUUID(), month, action: 'lock', revision: reopened.revision }),
    }),
  ])
  assert.equal(resLock.status, 200)
  assert.ok([200, 409].includes(resEntry.status), '并发写入与封存只能按先后顺序有一方成功或冲突')
})

test('WH-08/09 · 外部 Agent 多币种/未知费用分析与历史估时中位数', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('wh-est-dev', '赵研发', 'dev')
  const ver = await f.act('version.create', { name: '1.0.0', date: '2030-05-01' })
  const today = isoTodayBeijing()
  const month = today.slice(0, 7)

  const makeDoneReq = async (title, hours, dateOffset) => {
    const r = await f.act('requirement.create', { title, version: ver.name, ends: ['前端'] })
    const task = await f.act('task.create', { req: r.id, revision: r.revision, title: '实现' + title, end: '前端', owner: '赵研发' })
    const d = await f.act('task.deliver', { id: task.id, revision: task.revision, code: 'c-' + r.id, evidence: '自测通过' }, dev)
    await f.act('task.verify', { id: d.id, revision: d.revision, round: 1, code: 'c-' + r.id, build: 'c-' + r.id, pass: true, evidence: '独立验证通过' }, f.pm)
    const fresh = (await f.view()).data.requirements.find(x => x.id === r.id)
    await f.act('requirement.accept', { id: fresh.id, revision: fresh.revision, evidence: '验收通过' }, f.pm)
    if (hours > 0) {
      // Split across days if > 24h
      let rem = hours * 60
      let off = dateOffset
      while (rem > 0) {
        const chunk = Math.min(rem, 16 * 60)
        await f.call('/wh/entries', {
          action: 'create',
          projectId: f.project,
          operationId: randomUUID(),
          workDate: shiftIsoDate(today, -off),
          targetKind: 'requirement',
          targetId: r.id,
          workKind: '需求开发',
          minutes: chunk,
        }, dev)
        rem -= chunk
        off++
      }
    }
    return r
  }

  await makeDoneReq('历史样本32h', 32, 40)
  await makeDoneReq('历史样本38h', 38, 50)
  await makeDoneReq('历史样本40h', 40, 60)
  await makeDoneReq('无工时已完成需求', 0, 0)
  const targetReq = await f.act('requirement.create', { title: '待估时新需求', version: ver.name, ends: ['前端'] })

  // Inject representative Agent runs (using real `updated` field + cross-month run) for WH-08 analysis verification
  const nowIso = new Date().toISOString()
  const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString()
  const oneHourAgo = new Date(Date.now() - 1 * 3600000).toISOString()
  const nextMonthIso = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1, 2, 0, 0)).toISOString()
  await f.db.query(
    `UPDATE df_project SET state = jsonb_set(state, '{runs}', $2::jsonb) WHERE id = $1`,
    [f.project, JSON.stringify([
      { id: 'RUN-A', round: 1, agent: '前端助手', workId: targetReq.id, state: '已完成', startedAt: twoHoursAgo, endedAt: oneHourAgo, cost: 2, costUnit: '元' },
      { id: 'RUN-A', round: 1, agent: '前端助手', workId: targetReq.id, state: '已完成', startedAt: twoHoursAgo, endedAt: oneHourAgo, cost: 5, costUnit: '元' }, // same run+round latest cost = 5
      { id: 'RUN-B', round: 1, agent: '后端助手', workId: targetReq.id, state: '运行中', startedAt: twoHoursAgo, updated: nowIso, cost: 0, costUnit: '元' },
      { id: 'RUN-C', round: 1, agent: '测试助手', workId: targetReq.id, state: '已完成', startedAt: oneHourAgo, endedAt: nextMonthIso, cost: 1.5, costUnit: 'USD' },
      { id: 'RUN-D', round: 1, agent: '审查助手', workId: targetReq.id, state: '已暂停', startedAt: oneHourAgo, updated: nowIso }, // missing cost
    ])],
  )

  // Log 1h human review tagged with RUN-A -> counted once in human total!
  await f.call('/wh/entries', {
    action: 'create',
    projectId: f.project,
    operationId: randomUUID(),
    workDate: today,
    targetKind: 'requirement',
    targetId: targetReq.id,
    workKind: '人工复核',
    minutes: 60,
    runId: 'RUN-A',
    note: '复核前端助手产出',
  }, f.pm)

  const rep = (await f.call(`/wh/report?month=${month}&projectId=${f.project}&targetReqId=${targetReq.id}`, undefined, f.pm)).json
  assert.equal(rep.estimate.samples.length, 3)
  assert.deepEqual(rep.estimate.samples.map(s => s.totalHours).sort((a, b) => a - b), [32, 38, 40])
  assert.equal(rep.estimate.excluded.length, 1)
  assert.deepEqual(rep.estimate.samples.map(s => s.totalDays).sort((a,b) => a-b), [4, 4.75, 5])
  assert.ok(rep.estimate.samples.every(s => s.reworkDays === 0 && s.devDays === s.totalDays))

  const ar = rep.analysis.agentRuns
  assert.equal(ar.totalRuns, 4) // RUN-A deduplicated!
  assert.equal(ar.missingCostRuns, 1) // RUN-D
  assert.equal(ar.rows.find(r => r.runId === 'RUN-B').durationMinutes, 120) // real `updated` field parsed!
  assert.equal(ar.rows.find(r => r.runId === 'RUN-C').crossMonth, true) // cross-month run flagged!
  const rmb = ar.costByUnit.find(c => c.unit === '元')
  const usd = ar.costByUnit.find(c => c.unit === 'USD')
  assert.equal(rmb.total, 5) // 5 + 0
  assert.equal(rmb.zeroRuns, 1)
  assert.equal(usd.total, 1.5)
  assert.equal(rep.analysis.humanReviewHours, 1)
  assert.equal(rep.analysis.humanReviewDays, 0.13)
  assert.equal(rep.kpis.totalDays, 0.13)
  assert.equal(rep.analysis.humanReviewWithRunCount, 1)
  assert.equal(rep.kpis.totalHours, 1) // human review counted once, agent hours NOT mixed into human total!

  // Save estimate and verify revision history
  const e1 = (await f.call('/wh/estimates', { projectId: f.project, operationId: randomUUID(), reqId: targetReq.id, minutes: 38 * 60, basis: '取三项中位数', samples: rep.estimate.samples.map(s => s.reqId), revision: 0 }, f.pm)).json.result
  assert.equal(e1.revision, 1)
  const e2 = (await f.call('/wh/estimates', { projectId: f.project, operationId: randomUUID(), reqId: targetReq.id, minutes: 35 * 60, basis: '剔除 40h 异常样本后重算', revision: 1 }, f.pm)).json.result
  assert.equal(e2.revision, 2)
  assert.equal(e2.history.length, 2)
  const saved = (await f.call('/wh/report?month=' + month + '&projectId=' + f.project + '&targetReqId=' + targetReq.id + '&reqId=' + targetReq.id, undefined, f.pm)).json
  assert.equal(saved.estimate.currentEstimate.personDays, 4.38)
  assert.deepEqual(saved.estimate.currentEstimate.history.map(h => h.personDays), [4.38, 4.75])
  assert.deepEqual(saved.detail.estimateHistory, saved.estimate.currentEstimate.history)
  assert.equal(saved.detail.estimateDays, 4.38)
  assert.equal(saved.detail.scopeDays, 0.13)
  assert.equal(saved.detail.deviation.diffDays, -4.25)
  assert.equal(saved.detail.deviation.pct, -97.1)
  assert.deepEqual(saved.requestRows[0].deviation, saved.detail.deviation)
})
