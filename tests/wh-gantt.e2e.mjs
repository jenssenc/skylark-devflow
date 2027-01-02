import test from 'node:test'
import assert from 'node:assert/strict'
import {web, session} from '../src/work/workspace.fixture.mjs'
import {testDay} from '../src/work/testDate.ts'
import {shiftDay} from '../src/work/ganttModel.ts'
import {ref} from './fixture.mjs'

test('WH-11 · 需求看板甘特表视图切换、跨版本对照、风险筛选、返回还原与窄屏', {
  timeout: 120000,
}, async t => {
  const open = await web(t), f = await session(t)
  const today = testDay(Date.now())
  const v17Date = shiftDay(today, 4)
  const v16Date = shiftDay(today, -14)

  const v16 = await f.act('version.create', { name: '1.6.0', date: v16Date + 'T18:00:00+08:00' })
  const v17 = await f.act('version.create', { name: '1.7.0', date: v17Date + 'T18:00:00+08:00' })

  const rLate = await f.act('requirement.create', { title: '逾期风险需求', version: v17.name })
  await f.act('requirement.claim', { ...ref(rLate), expectedTestDate: shiftDay(today, -2) })

  const rAfter = await f.act('requirement.create', { title: '晚于发版风险需求', version: v17.name })
  await f.act('requirement.claim', { ...ref(rAfter), expectedTestDate: shiftDay(today, 6) })

  const rToday = await f.act('requirement.create', { title: '今日提测需求', version: v17.name })
  await f.act('requirement.claim', { ...ref(rToday), expectedTestDate: today })

  await f.act('requirement.create', { title: '未定日期需求', version: v17.name })

  const rOld = await f.act('requirement.create', { title: '历史版本排期需求', version: v16.name })
  await f.act('requirement.claim', { ...ref(rOld), expectedTestDate: v16Date })

  // Unscheduled requirement stays in pool and never enters Gantt.
  await f.act('requirement.create', { title: '需求池未排期需求' })

  const page = await open(f, 'board')
  const switchView = name => page.getByRole('group', { name: '显示方式' }).getByRole('button', { name, exact: true }).click()
  const selectVersion = async value => {
    await page.getByRole('combobox', { name: '选择版本', exact: true }).click()
    await page.getByRole('option', { name: value, exact: true }).click()
  }
  const rows = () => page.locator('.gx-body .gx-row')

  await switchView('甘特表')
  await page.locator('main[data-wh="wh-gantt"]').waitFor()
  assert.ok(page.url().endsWith('#gantt'))
  assert.equal(await rows().count(), 4)
  assert.match(await page.locator(`[data-req="${rToday.id}"]`).innerText(), /今天提测/)
  assert.match(await page.locator(`[data-req="${rLate.id}"]`).innerText(), /逾期 2 天/)
  assert.match(await page.locator(`[data-req="${rAfter.id}"]`).innerText(), /晚于发版/)
  assert.match(await page.locator('.gx-bottom').innerText(), /1 条待确定/)

  // Expand Gantt window to maximize visible height, verify Escape exits cleanly.
  const scrollEl = page.locator('.gx-scroll')
  const normalBox = await scrollEl.boundingBox()
  await page.getByRole('button', { name: '放大窗口', exact: true }).click()
  await page.locator('.panel.gx.gx-expanded').waitFor()
  const expandedBox = await scrollEl.boundingBox()
  assert.ok(normalBox && expandedBox && expandedBox.height > normalBox.height + 140, '放大窗口后甘特表可视高度应显著增加')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.panel.gx.gx-expanded').count(), 0)
  await page.getByRole('button', { name: '放大窗口', exact: true }).click()
  await page.getByRole('button', { name: '退出放大', exact: true }).click()
  assert.equal(await page.locator('.panel.gx.gx-expanded').count(), 0)

  // Risk filter + detail return restores risk filter & keyboard focus.
  await page.getByRole('button', { name: /只看风险 2/ }).click()
  assert.equal(await rows().count(), 2)
  await page.locator(`[data-req="${rAfter.id}"] .gx-bar`).click()
  await page.locator('.detail').waitFor()
  await page.getByRole('button', { name: '返回甘特表' }).click()
  await page.locator('main[data-wh="wh-gantt"]').waitFor()
  assert.equal(await rows().count(), 2)
  assert.equal(await page.evaluate(() => document.activeElement?.closest('[data-req]')?.dataset.req), rAfter.id)
  await page.getByRole('button', { name: /只看风险 2/ }).click()
  assert.equal(await rows().count(), 4)

  // All versions includes 1.6.0 requirement & supports out-of-window jump + today reset.
  await selectVersion('全部版本')
  assert.equal(await rows().count(), 5)
  assert.match(await page.locator('.summary').innerText(), /全部版本/)
  const jump = page.locator(`[data-req="${rOld.id}"] .gx-jump`)
  await jump.waitFor()
  await jump.click()
  await page.locator(`[data-req="${rOld.id}"] .gx-bar`).waitFor()
  await page.getByRole('button', { name: '今天', exact: true }).click()
  await page.locator(`[data-req="${rOld.id}"] .gx-jump`).waitFor()

  // Selecting historical version auto-anchors timeline window.
  await selectVersion('1.6.0')
  assert.equal(await rows().count(), 1)
  await page.locator(`[data-req="${rOld.id}"] .gx-bar`).waitFor()

  // Clearing empty search stays in Gantt.
  await selectVersion('1.7.0')
  await page.getByPlaceholder('搜索编号、需求或任务').fill('不存在的甘特关键词')
  await page.getByRole('button', { name: '清除筛选' }).click()
  await page.locator('main[data-wh="wh-gantt"]').waitFor()
  assert.equal(await rows().count(), 4)

  // Switching back to board keeps 全部版本, and selecting a single version restores it.
  await selectVersion('全部版本')
  await switchView('看板')
  await page.getByRole('button', { name: '定位列' }).waitFor()
  assert.match(await page.getByRole('combobox', { name: '选择版本', exact: true }).innerText(), /全部版本/)
  assert.match(await page.locator('.summary').innerText(), /全部版本/)
  await selectVersion('1.7.0')
  assert.match(await page.getByRole('combobox', { name: '选择版本', exact: true }).innerText(), /1\.7\.0/)

  // Direct #wh-gantt deep link works + 390px narrow viewport checks.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(page.url().split('#')[0] + '#wh-gantt')
  await page.locator('main[data-wh="wh-gantt"]').waitFor()
  assert.equal(await page.locator('.gx-days > div').count(), 7)
  const tools = page.locator('main>.toolbar')
  await tools.getByRole('searchbox').waitFor()
  assert.equal(await tools.getByRole('combobox',{name:'全部方向'}).isVisible(),false)
  await tools.getByRole('button',{name:'筛选',exact:true}).click()
  for(const name of ['选择版本','全部方向','全部标签','负责人'])await tools.getByRole('combobox',{name,exact:true}).waitFor()
  await tools.getByRole('button',{name:'只看加急'}).click()
  await page.getByRole('button',{name:'清除筛选'}).click()
  assert.equal(await rows().count(), 4)
  assert.ok(await page.locator('.canvas').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.getByRole('button', { name: '切换深色' }).click()
  assert.ok(await page.locator('.canvas').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})
