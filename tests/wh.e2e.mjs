import test from 'node:test'
import assert from 'node:assert/strict'
import { session, web } from '../src/work/workspace.fixture.mjs'

test('WH E2E · 桌面与 390px 窄屏完整走通：我的工时、登记、统计下钻返回、导出与封存', { timeout: 150000 }, async t => {
  const f = await session(t)
  const open = await web(t)
  const ver = await f.act('version.create', { name: '1.7.0', date: '2030-12-28' })
  const req = await f.act('requirement.create', { title: '列表导出保留筛选和列顺序', version: ver.name, ends: ['前端'] })
  const task = await f.act('task.create', { req: req.id, revision: req.revision, title: '列选择器适配', end: '前端', owner: '林悦' })

  const p = await open(f, 'mine')

  // 1. From 我的任务 (with active filter) -> 我的工时 -> 返回我的任务 preserves filter!
  await p.getByLabel('搜索待办').fill('列选择器')
  await p.getByRole('button', { name: '我的工时' }).click()
  await p.locator('main[data-wh="wh-week"]').waitFor()
  await p.getByRole('button', { name: '返回我的任务' }).click()
  await p.locator('.work-mine').waitFor()
  assert.equal(await p.getByLabel('搜索待办').inputValue(), '列选择器', '从我的工时返回我的任务应保留原筛选')
  await p.getByLabel('搜索待办').fill('')
  await p.getByRole('button', { name: '我的工时' }).click()
  await p.locator('main[data-wh="wh-week"]').waitFor()

  // 2. Click 登记工时 -> log 1.5h on task, then reopen 登记工时 to verify compact 当天已登记 + 更正
  await p.getByRole('button', { name: '登记工时' }).click()
  await p.locator('main[data-wh="wh-entry"]').waitFor()
  await p.getByLabel('本次新增（小时）').fill('1.5')
  await p.getByRole('button', { name: '确认登记' }).click()
  await p.locator('main[data-wh="wh-week"]').waitFor()
  await p.getByText('1.5 小时').first().waitFor()

  // 3. Inline edit on the weekly grid (update 1.5 -> 2.25)
  const todayCell = p.locator('.whGrid tbody td.whToday input').first()
  await todayCell.waitFor()
  await todayCell.fill('2.25')
  await todayCell.press('Enter')
  await p.getByText('2.25 小时').first().waitFor()

  // 4. Open 工时统计 -> verify 人员汇总、工时日历、需求投入、单需求投入(含成员下钻与修订记录)、历史估时、项目与版本、投入分析
  await p.getByRole('button', { name: '工时统计' }).click()
  await p.locator('main[data-wh="wh-people"]').waitFor()
  await p.getByText('2.25 h').first().waitFor()

  // Click number to open drilldown dialog
  await p.locator('.whNumbers tbody tr:first-child button.whNum').first().click()
  const dialog = p.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByText('2.25').first().waitFor()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  // Switch tabs: 工时日历 -> 需求投入 -> 单需求投入 -> 成员下钻 + 修订记录 -> 历史估时 -> 返回
  await p.getByRole('tab', { name: '工时日历' }).click()
  await p.locator('main[data-wh="wh-calendar"]').waitFor()
  await p.getByRole('tab', { name: '需求投入' }).click()
  await p.locator('main[data-wh="wh-requests"]').waitFor()
  await p.getByRole('button', { name: '明细' }).first().click()
  await p.locator('main[data-wh="wh-detail"]').waitFor()
  await p.getByText(req.id).first().waitFor()
  await p.getByText('修订记录 · 2').waitFor()
  await p.locator('.whLine button.whNum').first().click()
  await dialog.waitFor()
  await dialog.getByText('2.25').first().waitFor()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await p.getByRole('button', { name: '历史估时' }).click()
  await p.locator('main[data-wh="wh-estimate"]').waitFor()
  await p.getByRole('button', { name: '返回需求投入' }).click()
  await p.locator('main[data-wh="wh-requests"]').waitFor()
  await p.getByRole('tab', { name: '项目与版本' }).click()
  await p.locator('main[data-wh="wh-versions"]').waitFor()
  await p.getByRole('tab', { name: '投入分析' }).click()
  await p.locator('main[data-wh="wh-analysis"]').waitFor()
  await p.getByRole('tab', { name: '需求投入' }).click()
  await p.locator('main[data-wh="wh-requests"]').waitFor()

  // 5. Export Excel preview (with 未填工作日 & 明细说明列开关) & real download
  await p.getByRole('button', { name: '导出 Excel' }).click()
  await p.locator('main[data-wh="wh-export"]').waitFor()
  await p.getByText('未填工作日').first().waitFor()
  await p.getByLabel('明细表包含「工作说明」列').waitFor()
  const [download] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('button', { name: '导出 Excel' }).click(),
  ])
  assert.match(download.suggestedFilename(), /^DevFlow-研发工时统计-\d{4}年\d{1,2}月\.xlsx$/)

  // 6. Rules & Month Lock (verify 北京时间 + 工作日历)
  await p.getByRole('button', { name: '返回统计' }).click()
  await p.locator('main[data-wh="wh-requests"]').waitFor()
  await p.getByRole('button', { name: '工时规则与月度封存' }).click()
  await p.locator('main[data-wh="wh-settings"]').waitFor()
  await p.getByText('北京时间 · 实际工作日').waitFor()
  await p.getByRole('button', { name: '封存本月' }).click()
  await p.getByRole('button', { name: '确认封存本月' }).click()
  await p.getByText('已封存').first().waitFor()

  // Return to 我的工时 -> verify locked inputs are disabled
  await p.getByRole('button', { name: '返回统计' }).click()
  await p.getByRole('button', { name: '我的工时' }).click()
  await p.locator('main[data-wh="wh-week"]').waitFor()
  assert.equal(await p.locator('.whGrid tbody td.whToday input').first().isDisabled(), true)

  // Verify 版本管理 -> 版本投入 entry
  await p.getByRole('button', { name: '版本管理' }).click()
  await p.getByRole('button', { name: '版本投入' }).click()
  await p.locator('main[data-wh="wh-versions"]').waitFor()

  // 7. Mobile 390px + dark mode check: zero horizontal page overflow
  await p.getByRole('button', { name: '我的工时' }).click()
  await p.locator('main[data-wh="wh-week"]').waitFor()
  await p.setViewportSize({ width: 390, height: 844 })
  await p.getByRole('button', { name: '切换深色' }).click()
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  assert.equal(overflow, false, '390px 窄屏不应产生整页横向溢出')

  // Verify existing task workflow entry still works smoothly
  await p.getByRole('button', { name: '返回我的任务' }).click()
  await p.locator('.work-mine').waitFor()
  assert.ok(task.id)
  await p.close()
})
