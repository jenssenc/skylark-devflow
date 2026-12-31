import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fixture, ref } from './fixture.mjs'
import { unzipEntries } from './wh-workbook.mjs'
import { withHours } from './wh-mode.mjs'
import { session, web } from '../src/work/workspace.fixture.mjs'
import { formatTestRangeLabel, inTestDateRange, matched } from '../src/work/model.ts'

function todayBeijing() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function excelSerial(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000)
}

test('提测时间区间匹配与标签格式化覆盖预计提测、实际提测与子任务提测日', () => {
  const mk = extra => ({
    id: 'R-1',
    title: '测试需求',
    desc: '',
    source: '人工',
    author: '林悦',
    owner: '林悦',
    stage: '进行中',
    state: '已排期',
    version: '1.0.0',
    ends: ['前端'],
    tag: '导出',
    urgent: false,
    tasks: [],
    updated: '2026-12-28T00:00:00.000Z',
    ...extra,
  })

  // 1. Expected test date inside / boundary / outside
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2026-12-30' }), '2026-12-30', '2027-01-05'), true)
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2027-01-05' }), '2026-12-30', '2027-01-05'), true)
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2027-01-06' }), '2026-12-30', '2027-01-05'), false)

  // 2. Actual testSubmittedAt converted to Beijing calendar day (UTC 16:30 on Dec 30 -> Dec 31 Beijing)
  const lateUtc = mk({ testSubmittedAt: '2026-12-30T16:30:00.000Z' })
  assert.equal(inTestDateRange(lateUtc, '2026-12-31', '2026-12-31'), true)
  assert.equal(inTestDateRange(lateUtc, '2026-12-30', '2026-12-30'), false)

  // 3. Subtask expectedTestDate match
  const withSub = mk({ tasks: [{ id: 'R-1-1', title: '子任务', end: '前端', owner: '周岚', state: '进行中', expectedTestDate: '2027-01-02' }] })
  assert.equal(inTestDateRange(withSub, '2027-01-01', '2027-01-03'), true)
  assert.equal(inTestDateRange(withSub, '2027-01-04', '2027-01-10'), false)

  // 4. Undated excluded when range active, included when empty
  assert.equal(inTestDateRange(mk({}), '2026-12-30', '2027-01-05'), false)
  assert.equal(inTestDateRange(mk({}), undefined, undefined), true)

  // 5. Open-ended & reversed range handling
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2027-01-10' }), '2027-01-01', undefined), true)
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2026-12-31' }), '2027-01-01', undefined), false)
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2026-12-31' }), undefined, '2027-01-01'), true)
  assert.equal(inTestDateRange(mk({ expectedTestDate: '2027-01-02' }), '2027-01-05', '2027-01-01'), true)

  // 6. matched() combines keyword + test date range
  const rows = [
    mk({ id: 'R-1', title: '订单导出', expectedTestDate: '2027-01-02' }),
    mk({ id: 'R-2', title: '订单筛选', expectedTestDate: '2027-01-20' }),
    mk({ id: 'R-3', title: '权限管理', expectedTestDate: '2027-01-02' }),
  ]
  assert.deepEqual(matched(rows, { q: '订单', testFrom: '2027-01-01', testTo: '2027-01-07' }).map(r => r.id), ['R-1'])

  // 7. Label formatting
  assert.equal(formatTestRangeLabel(undefined, undefined, '2026-12-29'), '')
  assert.equal(formatTestRangeLabel('2026-12-30', '2026-12-30', '2026-12-29'), '提测 12/30')
  assert.equal(formatTestRangeLabel('2026-12-29', '2026-12-31', '2026-12-29'), '提测 12/29–12/31')
  assert.equal(formatTestRangeLabel('2026-12-29', '2027-01-04', '2026-12-29'), '提测 12/29–2027/01/04')
  assert.equal(formatTestRangeLabel('2026-12-29', undefined, '2026-12-29'), '提测 12/29 起')
  assert.equal(formatTestRangeLabel(undefined, '2027-01-04', '2026-12-29'), '提测 至 2027/01/04')
})

test('后端 POST /requirements/export 导出需求看板与需求池真实 Excel（含排期、工时、提测范围、防公式注入与权限隔离）', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('exp-dev', '陈开发', 'dev')
  const agent = await f.grant('导出测试Agent', ['read'])
  const today = todayBeijing()

  const v1 = await f.act('version.create', { name: '2.1.0', date: '2030-06-15' })
  const v2 = await f.act('version.create', { name: '2.2.0', date: '2030-07-01' })

  const r1Raw = await f.act('requirement.create', {
    title: '支持需求导出 Excel',
    version: v1.name,
    ends: ['前端', '后端'],
    tag: '导出',
    urgent: true,
  })
  const r1 = await f.act('requirement.testDate', { ...ref(r1Raw), expectedTestDate: '2030-06-05' })
  const r2Raw = await f.act('requirement.create', {
    title: "=CMD|' /C calc'!A0",
    version: v2.name,
    ends: ['后端'],
  })
  await f.act('requirement.testDate', { ...ref(r2Raw), expectedTestDate: '2030-06-22' })
  const r3 = await f.act('requirement.create', {
    title: '尚未排期提测的需求',
    version: v1.name,
    ends: ['前端'],
  })
  const poolReq = await f.act('requirement.create', {
    title: '需求池候选导出项',
    desc: '**重点**：支持按模块汇总并导出排期表',
    ends: ['产品'],
    tag: '效率',
  })

  // Create two subtasks on r1 owned by PM and Dev respectively
  const tPm = await f.act('task.create', {
    req: r1.id,
    revision: r1.revision,
    title: '接口与表结构',
    end: '后端',
    owner: '林悦',
  })
  const latestR1 = (await f.view()).data.requirements.find(r => r.id === r1.id)
  const tDev = await f.act('task.create', {
    req: r1.id,
    revision: latestR1.revision,
    title: '前端筛选弹窗',
    end: '前端',
    owner: '陈开发',
  })

  // Add estimates & actual work hours when WH is enabled
  if (withHours) {
    // Estimate: r1 = 2.50 人天 (via /wh/plan estimate), poolReq = 1.25 人天 (via /wh/estimates)
    await f.call('/wh/plan', {
      projectId: f.project,
      operationId: randomUUID(),
      action: 'estimate',
      req: r1.id,
      entries: [2.5, null, null, null, null],
    }, dev)
    await f.call('/wh/estimates', {
      projectId: f.project,
      operationId: randomUUID(),
      reqId: poolReq.id,
      revision: 0,
      personDays: 1.25,
    }, f.pm)

    // Actual hours on r1: direct requirement 0.50 (240 min), tPm 1.00 (480 min), tDev 0.75 (360 min) -> total 2.25
    await f.call('/wh/entries', {
      projectId: f.project,
      action: 'create',
      operationId: randomUUID(),
      workDate: today,
      targetKind: 'requirement',
      targetId: r1.id,
      workKind: '需求分析',
      minutes: 240,
      note: '方案确认',
    }, f.pm)
    await f.call('/wh/entries', {
      projectId: f.project,
      action: 'create',
      operationId: randomUUID(),
      workDate: today,
      targetKind: 'task',
      targetId: tPm.id,
      workKind: '需求开发',
      minutes: 480,
      note: '后端导出实现',
    }, f.pm)
    await f.call('/wh/entries', {
      projectId: f.project,
      action: 'create',
      operationId: randomUUID(),
      workDate: today,
      targetKind: 'task',
      targetId: tDev.id,
      workKind: '需求开发',
      minutes: 360,
      note: '前端交互',
    }, dev)

    // Actual hours on poolReq: 0.25 (120 min)
    await f.call('/wh/entries', {
      projectId: f.project,
      action: 'create',
      operationId: randomUUID(),
      workDate: today,
      targetKind: 'requirement',
      targetId: poolReq.id,
      workKind: '需求分析',
      minutes: 120,
      note: '需求评估',
    }, f.pm)
  }

  async function downloadXlsx(body, headers = f.pm, expectedStatus = 200) {
    const res = await fetch(`${f.url}/api${f.base}/requirements/export`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, expectedStatus)
    if (expectedStatus !== 200) return { res }
    assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const buf = Buffer.from(await res.arrayBuffer())
    return { res, buf, entries: unzipEntries(buf) }
  }

  // 1. Agent cannot export
  await downloadXlsx({ source: 'board' }, agent.headers, 403)

  // 2. PM exports full board across all versions
  const boardAll = await downloadXlsx({ source: 'board', allVersions: true, scopeLabel: '全部版本' })
  const workbookXml = boardAll.entries.get('xl/workbook.xml')
  const sheet1 = boardAll.entries.get('xl/worksheets/sheet1.xml')
  const sheet2 = boardAll.entries.get('xl/worksheets/sheet2.xml')
  assert.ok(workbookXml.includes('name="需求看板"'))
  assert.ok(workbookXml.includes('name="子任务明细"'))
  assert.ok(sheet1.includes('支持需求导出 Excel'))
  assert.ok(sheet1.includes('尚未排期提测的需求'))
  // Formula-injection safety: stored strictly as inlineStr, never <f>
  assert.match(sheet1, /t="inlineStr"[^>]*><is><t[^>]*>=CMD\|&apos; \/C calc&apos;!A0<\/t><\/is>/)
  assert.ok(!sheet1.includes('<f>'))
  // Real Excel serial dates for 预计提测日 & 计划发布日
  assert.ok(sheet1.includes(`<v>${excelSerial('2030-06-05')}</v>`))
  assert.ok(sheet1.includes(`<v>${excelSerial('2030-06-15')}</v>`))
  if (withHours) {
    assert.ok(sheet1.includes('预估工时（人天）'))
    assert.ok(sheet1.includes('实际工时（人天）'))
    assert.ok(sheet1.includes('需求本体（人天）'))
    assert.ok(sheet1.includes('子任务合计（人天）'))
    // r1: estimate 2.5, actual 2.25, direct 0.5, subtask 1.75
    assert.ok(sheet1.includes('<v>2.5</v>'))
    assert.ok(sheet1.includes('<v>2.25</v>'))
    assert.ok(sheet1.includes('<v>0.5</v>'))
    assert.ok(sheet1.includes('<v>1.75</v>'))
    // Sheet 2 shows both PM (1) and Dev (0.75) subtask hours for PM with wh_summary
    assert.ok(sheet2.includes('实际工时（人天）'))
    assert.ok(sheet2.includes('<v>1</v>'))
    assert.ok(sheet2.includes('<v>0.75</v>'))
  }

  // 3. Test-date range export: [2030-06-01, 2030-06-10] -> only r1, not r2 (Jun 22) or r3 (undated)
  const ranged = await downloadXlsx({
    source: 'board',
    allVersions: true,
    testFrom: '2030-06-01',
    testTo: '2030-06-10',
  })
  const rangeXml = ranged.entries.get('xl/worksheets/sheet1.xml')
  assert.ok(rangeXml.includes('支持需求导出 Excel'))
  assert.ok(!rangeXml.includes('=CMD'))
  assert.ok(!rangeXml.includes('尚未排期提测的需求'))
  assert.ok(rangeXml.includes('2030-06-01～2030-06-10'))
  assert.match(decodeURIComponent(ranged.res.headers.get('content-disposition') || ''), /提测20300601-20300610/)

  // 4. Pool export ignores scheduled IDs and exports pool requirement with expected date & hours
  const poolExp = await downloadXlsx({
    source: 'pool',
    ids: [poolReq.id, r1.id],
    scopeLabel: '需求池',
  })
  const poolXml = poolExp.entries.get('xl/worksheets/sheet1.xml')
  assert.ok(poolExp.entries.get('xl/workbook.xml').includes('name="需求池"'))
  assert.ok(poolXml.includes('需求池候选导出项'))
  assert.ok(poolXml.includes('重点：支持按模块汇总并导出排期表'))
  assert.ok(poolXml.includes('预计提测日'))
  assert.ok(!poolXml.includes('支持需求导出 Excel'))
  if (withHours) {
    assert.ok(poolXml.includes('<v>1.25</v>'))
    assert.ok(poolXml.includes('<v>0.25</v>'))
  }

  // 5. Dev privacy on Sheet 2 (no wh_summary): sees own subtask hours (0.75), NOT PM's subtask hours (1.00)
  if (withHours) {
    const devExp = await downloadXlsx({ source: 'board', ids: [r1.id] }, dev)
    const devSheet2 = devExp.entries.get('xl/worksheets/sheet2.xml')
    assert.ok(devSheet2.includes('本人实际工时（人天）'))
    assert.ok(devSheet2.includes('<v>0.75</v>'))
    // tPm row should not expose PM's 1.00 person-day
    const rows = devSheet2.match(/<row r="\d+"[^>]*>[\s\S]*?<\/row>/g) || []
    const pmTaskRow = rows.find(row => row.includes('接口与表结构'))
    const devTaskRow = rows.find(row => row.includes('前端筛选弹窗'))
    assert.ok(pmTaskRow && !pmTaskRow.includes('<v>1</v>'), 'Dev should not see teammate subtask hours')
    assert.ok(devTaskRow && devTaskRow.includes('<v>0.75</v>'), 'Dev should see own subtask hours')

    // 6. Disabling WH removes hour columns cleanly while preserving schedule dates
    const currentPlan = (await f.call(`/wh/plan?projectId=${f.project}`, undefined, f.pm)).json
    await f.call('/wh/plan', {
      projectId: f.project,
      operationId: randomUUID(),
      action: 'settings',
      settings: { ...currentPlan.settings, enabled: false },
    }, f.pm)
    const noWh = await downloadXlsx({ source: 'board', ids: [r1.id] }, f.pm)
    const noWhXml = noWh.entries.get('xl/worksheets/sheet1.xml')
    assert.ok(noWhXml.includes('预计提测日'))
    assert.ok(noWhXml.includes(`<v>${excelSerial('2030-06-05')}</v>`))
    assert.ok(!noWhXml.includes('预估工时（人天）'))
    assert.ok(!noWhXml.includes('实际工时（人天）'))
  }
})

test('实页 E2E · 需求看板按提测时间段搜索（支持跨版本）并导出 Excel，需求池同步导出 Excel', { timeout: 90000 }, async t => {
  const f = await session(t)
  const open = await web(t)
  const today = todayBeijing()

  const v1 = await f.act('version.create', { name: '3.1.0', date: '2030-08-20' })
  const v2 = await f.act('version.create', { name: '3.2.0', date: '2030-09-10' })

  const rInV1Raw = await f.act('requirement.create', {
    title: '八月上旬提测需求',
    version: v1.name,
    ends: ['前端'],
  })
  const rInV1 = await f.act('requirement.testDate', { ...ref(rInV1Raw), expectedTestDate: '2030-08-06' })
  const rLateRaw = await f.act('requirement.create', {
    title: '八月下旬提测需求',
    version: v1.name,
    ends: ['后端'],
  })
  await f.act('requirement.testDate', { ...ref(rLateRaw), expectedTestDate: '2030-08-25' })
  const rInV2Raw = await f.act('requirement.create', {
    title: '跨版本同期提测需求',
    version: v2.name,
    ends: ['全栈'],
  })
  await f.act('requirement.testDate', { ...ref(rInV2Raw), expectedTestDate: '2030-08-08' })
  const poolItem = await f.act('requirement.create', {
    title: '需求池待评估导出需求',
    desc: '用于验证需求池 Excel 导出',
    ends: ['产品'],
  })

  if (withHours) {
    await f.call('/wh/plan', {
      projectId: f.project,
      operationId: randomUUID(),
      action: 'estimate',
      req: rInV1.id,
      entries: [1.5, null, null, null, null],
    }, f.pm)
    await f.call('/wh/entries', {
      projectId: f.project,
      action: 'create',
      operationId: randomUUID(),
      workDate: today,
      targetKind: 'requirement',
      targetId: rInV1.id,
      workKind: '需求开发',
      minutes: 240,
      note: '实页导出核验工时',
    }, f.pm)
    await f.call('/wh/estimates', {
      projectId: f.project,
      operationId: randomUUID(),
      reqId: poolItem.id,
      revision: 0,
      personDays: 0.75,
    }, f.pm)
  }

  const page = await open(f, 'board')
  const btn = name => page.getByRole('button', { name, exact: typeof name === 'string' })

  // Switch explicitly to v1 (3.1.0) so we can verify single-version filtering and cross-version switch
  const verCombo = page.getByRole('combobox', { name: '版本' })
  if ((await verCombo.innerText()).trim() !== v1.name) {
    await verCombo.click()
    await page.getByRole('option', { name: v1.name, exact: true }).click()
  }

  await page.getByText('八月上旬提测需求').waitFor()
  await page.getByText('八月下旬提测需求').waitFor()

  // Open 提测时间 filter popover and filter 2030-08-01 ~ 2030-08-10
  await btn('提测时间').click()
  const pop = page.getByRole('dialog', { name: '按提测时间筛选' })
  await pop.waitFor()
  await pop.getByLabel('开始日期').fill('2030-08-01')
  await pop.getByLabel('结束日期').fill('2030-08-10')

  await page.getByText('匹配 1 / 2').waitFor()
  assert.equal(await page.getByText('八月上旬提测需求').isVisible(), true)
  assert.equal(await page.getByText('八月下旬提测需求').count(), 0)

  // Click 跨全部版本查 inside the popover -> now v2's rInV2 appears too (2 / 3)
  await pop.getByRole('button', { name: '跨全部版本查' }).click()
  await page.getByText('匹配 2 / 3').waitFor()
  await page.getByText('跨版本同期提测需求').waitFor()

  // Close popover via Escape
  await page.keyboard.press('Escape')
  await pop.waitFor({ state: 'hidden' })

  // Export filtered requirements to Excel and verify real downloaded .xlsx
  const [boardDownload] = await Promise.all([
    page.waitForEvent('download'),
    btn('导出 Excel').click(),
  ])
  assert.match(boardDownload.suggestedFilename(), /\.xlsx$/i)
  const boardEntries = unzipEntries(await readFile(await boardDownload.path()))
  const boardXml = boardEntries.get('xl/worksheets/sheet1.xml')
  assert.ok(boardXml.includes('八月上旬提测需求'))
  assert.ok(boardXml.includes('跨版本同期提测需求'))
  assert.ok(!boardXml.includes('八月下旬提测需求'))
  assert.ok(boardXml.includes(`<v>${excelSerial('2030-08-06')}</v>`))
  assert.ok(boardXml.includes(`<v>${excelSerial('2030-08-08')}</v>`))
  if (withHours) {
    assert.ok(boardXml.includes('<v>1.5</v>'))
    assert.ok(boardXml.includes('<v>0.5</v>'))
  }

  // Switch to 需求池 and export Excel
  await page.getByRole('button', { name: '需求池', exact: true }).click()
  await page.getByText('需求池待评估导出需求').waitFor()
  const [poolDownload] = await Promise.all([
    page.waitForEvent('download'),
    btn('导出 Excel').click(),
  ])
  assert.match(poolDownload.suggestedFilename(), /\.xlsx$/i)
  const poolEntries = unzipEntries(await readFile(await poolDownload.path()))
  const poolXml = poolEntries.get('xl/worksheets/sheet1.xml')
  assert.ok(poolEntries.get('xl/workbook.xml').includes('name="需求池"'))
  assert.ok(poolXml.includes('需求池待评估导出需求'))
  assert.ok(poolXml.includes('预计提测日'))
  if (withHours) {
    assert.ok(poolXml.includes('<v>0.75</v>'))
  }
})
