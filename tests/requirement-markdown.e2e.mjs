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

  // A draggable card groups its own date button. Enter on the card opens the requirement.
  await p.getByRole('group', { name: /^需求正文支持 Markdown 与插图,/ }).press('Enter')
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
  await p.getByRole('button', { name: '需求池', exact: true }).click()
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
  const evalBox = await evalDlg.boundingBox()
  assert.ok(evalBox && evalBox.width >= 880, `需求池评估详情弹窗应为宽幅阅读尺寸，实测 ${evalBox?.width}`)
  await evalDlg.locator('.work-md table.rules th', { hasText: '预期结果' }).waitFor()
  assert.equal(await evalDlg.locator('.work-md.is-compact').count(), 0, '需求池评估正文应以完整尺寸渲染 Markdown')
  await evalDlg.getByRole('button', { name: '导出验收清单' }).waitFor()
  await evalDlg.getByRole('heading', { name: '验收条款' }).waitFor()
  await evalDlg.getByRole('tab', { name: '记录' }).click()
  await evalDlg.getByRole('tabpanel').waitFor()
  await p.keyboard.press('Escape')
  await evalDlg.waitFor({ state: 'hidden' })

  // 8) AI 提案审核与采纳入池：宽幅文档展示 + Markdown/HTML 沙盒预览 + HTML 原型附件 + 验收条款继承入池
  const dev = await f.newUser('md-prop-dev', '提案提交人', 'dev')
  const propHtmlProto = Buffer.from('<!doctype html><meta charset="utf-8"><title>提案原型</title><main><h1>提案原型页</h1></main>', 'utf8')
  const upRes = await fetch(`${f.url}/api${f.base}/attachments`, {
    method: 'POST',
    headers: { ...dev, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('提案交互原型.html'), 'x-file-type': 'text/html' },
    body: propHtmlProto,
  })
  assert.equal(upRes.status, 200, '提案提交人应可上传 HTML 原型附件')
  const uploadedProto = await upRes.json()
  const prop = await f.act('proposal.create', {
    title: 'AI 提案宽幅 Markdown 审核项',
    desc: [
      '## 背景与方案',
      '',
      '| 方案维度 | 改动说明 |',
      '| --- | --- |',
      '| 交互体验 | 支持宽屏阅读<br>表格与 HTML 原型预览 |',
      '',
      '```html',
      '<div style="padding:12px"><strong>沙盒 HTML 原型卡片</strong></div>',
      '```',
    ].join('\n'),
    observation: '- 原小弹窗展示复杂提案时频繁折行',
    suggestion: '- 使用宽幅阅读弹窗与结构化依据区',
    evidence: '来自 12 期用户反馈与评审复盘',
    criteria: ['提案审核弹窗支持 Markdown 表格与 HTML 沙盒预览', '采纳入池后自动带入附件与验收条款'],
    attachments: [{ name: uploadedProto.name, url: uploadedProto.url }],
    impact: '高',
    cost: '小',
    priority: '高',
  }, dev)
  await p.getByRole('button', { name: /^AI 提案/ }).click()
  const ideaRow = p.locator('.ideaText').filter({ hasText: 'AI 提案宽幅 Markdown 审核项' }).first()
  await ideaRow.waitFor()
  const ideaSummary = await ideaRow.locator('small').textContent()
  assert.ok(ideaSummary && !ideaSummary.includes('##') && !ideaSummary.includes('---'), 'AI 提案列表摘要应清理原始 Markdown 符号')
  await ideaRow.click()
  const reviewDlg = p.getByRole('dialog', { name: '提案审核' })
  await reviewDlg.waitFor()
  const reviewBox = await reviewDlg.boundingBox()
  assert.ok(reviewBox && reviewBox.width >= 880, `提案审核弹窗应为宽幅阅读尺寸，实测 ${reviewBox?.width}`)
  await reviewDlg.locator('.work-md table.rules th', { hasText: '改动说明' }).waitFor()
  assert.equal(await reviewDlg.locator('.work-md table.rules td br').count(), 1, 'Markdown 中的 <br> 应渲染为换行')
  await reviewDlg.getByRole('button', { name: '沙盒预览' }).click()
  const htmlFrame = reviewDlg.locator('iframe[title="HTML 沙盒预览"]')
  await htmlFrame.waitFor()
  assert.equal(await htmlFrame.getAttribute('sandbox'), '', 'HTML 预览 iframe 必须采用最严格空 sandbox')
  await reviewDlg.getByRole('link', { name: /提案交互原型\.html/ }).waitFor()
  await reviewDlg.getByRole('heading', { name: '验收条款' }).waitFor()
  await reviewDlg.getByRole('heading', { name: '观察与样本' }).waitFor()
  await reviewDlg.getByRole('heading', { name: '建议' }).waitFor()
  await reviewDlg.getByRole('button', { name: '采纳入池' }).click()
  const adoptDlg = p.getByRole('dialog', { name: '采纳入池' })
  await adoptDlg.waitFor()
  const adoptBox = await adoptDlg.boundingBox()
  assert.ok(adoptBox && adoptBox.width >= 1000, `采纳入池弹窗应为宽幅文档编辑尺寸，实测 ${adoptBox?.width}`)
  await adoptDlg.getByLabel('需求说明').waitFor()
  await adoptDlg.getByRole('link', { name: '提案交互原型.html' }).waitFor()
  await adoptDlg.getByRole('button', { name: '确认入池' }).click()
  const adoptedEval = p.getByRole('dialog', { name: '需求评估' })
  await adoptedEval.waitFor()
  await adoptedEval.getByRole('link', { name: /提案交互原型\.html/ }).waitFor()
  await adoptedEval.getByText('采纳入池后自动带入附件与验收条款').waitFor()
  assert.ok(ver.name)
})
