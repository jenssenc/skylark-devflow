import test from 'node:test'
import assert from 'node:assert/strict'
import { session, web } from '../src/work/workspace.fixture.mjs'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGACcBA/+7X6I5AAAAAElFTkSuQmCC'

test('需求 Markdown E2E：一键填入模板、粘贴与拖拽图片、实时预览、详情与需求池渲染及大图灯箱', { timeout: 120000 }, async t => {
  const f = await session(t)
  const open = await web(t)
  const ver = await f.act('version.create', { name: '1.8.0', date: '2030-12-20' })

  const p = await open(f, 'board')
  await p.getByRole('button', { name: '新建需求' }).first().click()
  const dialog = p.getByRole('dialog', { name: '新建需求' })
  await dialog.waitFor()

  await dialog.getByLabel('需求标题').fill('需求正文支持 Markdown 与插图')

  // 1. One-click template fill
  await dialog.getByRole('button', { name: '一键填入模板' }).click()
  const desc = dialog.getByLabel('需求说明')
  const templated = await desc.inputValue()
  assert.match(templated, /## 为什么做/)
  assert.match(templated, /\| 场景 \| 操作条件 \| 界面反馈 \| 预期结果 \|/)

  // 2. Paste image directly into textarea
  await desc.focus()
  await desc.evaluate((el, b64) => {
    const raw = atob(b64)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  }, PNG_B64)

  await p.waitForFunction(() => {
    const ta = document.querySelector('textarea.work-md-textarea')
    return !!ta && /!\[截图-[^\]]+\]\(\/api\/projects\/[0-9a-f-]+\/attachments\/[0-9a-f-]+\)/i.test(ta.value)
  })

  // 3. Drag & drop another image onto the Markdown surface
  const surface = dialog.locator('.work-md-surface')
  await surface.evaluate((el, b64) => {
    const raw = atob(b64)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], '交互线框.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, PNG_B64)

  await p.waitForFunction(() => {
    const ta = document.querySelector('textarea.work-md-textarea')
    return !!ta && /!\[交互线框\.png\]\(\/api\/projects\/[0-9a-f-]+\/attachments\/[0-9a-f-]+\)/i.test(ta.value)
  })

  // 3b. Insert an HTML prototype file directly into Markdown body via file input
  const htmlProto = '<!doctype html><meta charset="utf-8"><title>交互原型</title><h1>Demo</h1>'
  await dialog.getByLabel('正文插入文件', { exact: true }).setInputFiles({
    name: '交互原型.html',
    mimeType: 'text/html',
    buffer: Buffer.from(htmlProto, 'utf8'),
  })
  await p.waitForFunction(() => {
    const ta = document.querySelector('textarea.work-md-textarea')
    return !!ta && /\[交互原型\.html\]\(\/api\/projects\/[0-9a-f-]+\/attachments\/[0-9a-f-]+\)/i.test(ta.value)
  })

  // 4. Switch to Preview tab and verify headings, table, inline HTML chip, and both uploaded images render
  await dialog.getByRole('button', { name: '预览' }).click()
  const preview = dialog.getByRole('region', { name: '需求说明预览' })
  await preview.waitFor()
  await preview.locator('h2', { hasText: '为什么做' }).waitFor()
  await preview.locator('table.rules th', { hasText: '界面反馈' }).waitFor()
  await preview.locator('a.work-md-file-chip', { hasText: '交互原型.html' }).waitFor()
  assert.equal(await preview.locator('.work-md-img-btn img').count(), 2)

  // 5. Submit requirement -> check detail view renders bold prominent progressnote + full Markdown + inline HTML chip + lightbox
  await dialog.getByRole('button', { name: '创建需求' }).click()
  await dialog.waitFor({ state: 'hidden' })

  await p.getByRole('button', { name: /需求正文支持 Markdown 与插图/ }).first().click()
  const progressStyle = await p.locator('article.prose .progressnote').evaluate(el => {
    const s = getComputedStyle(el)
    return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight) }
  })
  assert.ok(progressStyle.size >= 15, '顶部任务说明应使用大字着重显示')
  assert.ok(progressStyle.weight >= 700, '顶部任务说明应使用粗体着重显示')

  const prose = p.locator('article.prose .work-md')
  await prose.waitFor()
  await prose.locator('h2', { hasText: '为什么做' }).waitFor()
  await prose.locator('h2', { hasText: '改什么' }).waitFor()
  await prose.locator('table.rules td', { hasText: '正常路径' }).waitFor()
  const htmlChip = prose.locator('a.work-md-file-chip', { hasText: '交互原型.html' })
  await htmlChip.waitFor()
  const [dl] = await Promise.all([p.waitForEvent('download'), htmlChip.click()])
  const { readFile } = await import('node:fs/promises')
  assert.equal(await readFile(await dl.path(), 'utf8'), htmlProto)
  assert.equal(await prose.locator('.work-md-img-btn img').count(), 2)

  // Click image to open lightbox, then Esc closes lightbox cleanly
  await prose.locator('.work-md-img-btn').first().click()
  const lightbox = p.locator('.work-md-lightbox[role="dialog"]')
  await lightbox.waitFor()
  await lightbox.locator('img').waitFor()
  await p.keyboard.press('Escape')
  await lightbox.waitFor({ state: 'hidden' })

  // 6. Verify pool summary strips raw Markdown and evaluate modal renders formatted Markdown
  await p.getByRole('button', { name: '需求池' }).click()
  await p.getByRole('button', { name: '新建需求' }).first().click()
  const poolDlg = p.getByRole('dialog', { name: '新建需求' })
  await poolDlg.waitFor()
  await poolDlg.getByLabel('需求标题').fill('需求池待评估 Markdown 项')
  await poolDlg.getByRole('button', { name: '一键填入模板' }).click()
  await poolDlg.getByRole('button', { name: '创建需求' }).click()
  await poolDlg.waitFor({ state: 'hidden' })

  const poolRow = p.locator('table.poolTable tbody tr').filter({ hasText: '需求池待评估 Markdown 项' }).first()
  await poolRow.waitFor()
  const summaryText = await poolRow.locator('td.summaryCol small').textContent()
  assert.ok(summaryText && !summaryText.includes('##') && !summaryText.includes('---'), '需求池摘要应清理原始 Markdown 符号')
  await poolRow.getByRole('button', { name: '需求池待评估 Markdown 项' }).click()
  const evalDlg = p.getByRole('dialog', { name: '需求评估' })
  await evalDlg.waitFor()
  await evalDlg.locator('.work-md table.rules th', { hasText: '预期结果' }).waitFor()
  assert.ok(ver.name)
})
