import test from 'node:test'
import assert from 'node:assert/strict'
import { session, web } from '../src/work/workspace.fixture.mjs'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGACcBA/+7X6I5AAAAAElFTkSuQmCC'
const MP4_B64 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]).toString('base64')

test('Bug 媒体附件 E2E：剪贴板粘贴截图、拖拽图片与视频上传、移除、详情预览与灯箱切换', { timeout: 120000 }, async t => {
  const f = await session(t)
  const open = await web(t)
  const p = await open(f, 'bugs')

  await p.getByRole('button', { name: '提交 Bug' }).first().click()
  const dialog = p.getByRole('dialog', { name: '提交 Bug' })
  await dialog.waitFor()

  // 1. Focus inside description editor, paste an image FIRST, then add text -> verify plain-text-only auto title!
  const desc = dialog.getByLabel('复现步骤与实际结果')
  const reportWidth = await dialog.evaluate(el => el.getBoundingClientRect().width)
  assert.ok(reportWidth >= 900, '提交 Bug 弹窗桌面端应足够宽敞，当前 ' + reportWidth + 'px')
  await desc.fill('点击导出后页面出现错位')
  await desc.focus()
  await desc.evaluate((el, b64) => {
    const raw = atob(b64)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
    el.dispatchEvent(ev)
  }, PNG_B64)

  await dialog.getByText('已上传 1 / 10').waitFor()
  await dialog.getByText('已上传', { exact: true }).first().waitFor()
  // Pasted image is also embedded inline in description, while auto-title placeholder stays pure plain text!
  await p.waitForFunction(() => {
    const ta = document.querySelector('textarea[name="desc"]')
    return !!ta && /!\[[^\]]+\]\(\/api\/projects\/[0-9a-f-]+\/media\/[0-9a-f-]+\)/i.test(ta.value)
  })
  const autoTitlePlaceholder = await dialog.getByLabel('问题标题').getAttribute('placeholder')
  assert.equal(autoTitlePlaceholder, '点击导出后页面出现错位', '自动标题应仅提取纯文本，不包含图片 Markdown')

  // 2. Drag & drop a video (MP4) + another PNG image onto the UIArc FileDropzone!
  const dropzone = dialog.locator('.bug-media-field [type="file"]').locator('..').locator('div').first()
  await dropzone.evaluate((el, { pngB64, mp4B64 }) => {
    const toBytes = b64 => {
      const raw = atob(b64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      return bytes
    }
    const dt = new DataTransfer()
    dt.items.add(new File([toBytes(mp4B64)], '复现录屏.mp4', { type: 'video/mp4' }))
    dt.items.add(new File([toBytes(pngB64)], '补充截图.png', { type: 'image/png' }))
    el.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }))
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, { pngB64: PNG_B64, mp4B64: MP4_B64 })

  await dialog.getByText('已上传 3 / 10').waitFor()
  assert.ok(!(await desc.inputValue()).includes('补充截图.png'), '单独加入附件区的文件不能串入正文')

  // 3. Remove the extra PNG before submitting -> drops to 2 / 10
  await dialog.getByRole('button', { name: '移除 补充截图.png' }).click()
  await dialog.getByText('已上传 2 / 10').waitFor()

  // 4. Fill expected result & submit Bug
  await dialog.getByLabel('预期结果').fill('导出列表保持正常对齐')
  await dialog.getByRole('button', { name: '提交 Bug' }).click()
  await dialog.waitFor({ state: 'hidden' })

  // 5. Bug table shows attachment badge (2), open detail modal & verify gallery + lightbox
  const row = p.locator('table.bugTable tbody tr').filter({ hasText: '点击导出后页面出现错位' }).first()
  await row.waitFor()
  await row.locator('.bug-media-count').filter({ hasText: '2' }).waitFor()
  await row.getByRole('button', { name: '点击导出后页面出现错位' }).click()

  const detail = p.getByRole('dialog', { name: '缺陷详情' })
  await detail.waitFor()
  const detailWidth = await detail.evaluate(el => el.getBoundingClientRect().width)
  assert.ok(detailWidth >= 880, '缺陷详情弹窗应足够宽敞，当前 ' + detailWidth + 'px')
  await detail.locator('.work-md .work-md-img-btn img').first().waitFor()
  assert.equal(await detail.locator('.work-md img').count(), 1, '正文只保留粘贴的图片')
  const cards = detail.locator('.bug-media-card')
  assert.equal(await cards.count(), 2)
  await detail.locator('.bug-media-tag').filter({ hasText: '视频' }).waitFor()

  // Click first thumbnail (image) -> large lightbox opens -> wheel zoom + drag pan + switch to video -> Esc closes only lightbox
  await p.setViewportSize({ width: 1440, height: 900 })
  await cards.first().click()
  const lightbox = p.locator('.bug-lightbox[role="dialog"]')
  await lightbox.waitFor()
  await lightbox.locator('img.bug-lightbox-media').waitFor()
  const lbBox = await lightbox.boundingBox()
  assert.ok(lbBox && lbBox.width >= 1100 && lbBox.height >= 680, '图片预览弹窗应足够宽敞，当前 ' + JSON.stringify(lbBox))

  const stage = lightbox.locator('.df-zoom-stage')
  const stageBox = await stage.boundingBox()
  const cx = stageBox.x + stageBox.width / 2
  const cy = stageBox.y + stageBox.height / 2
  assert.equal(Number(await stage.getAttribute('data-zoom-scale')), 100)

  // Wheel up zooms in
  await p.mouse.move(cx, cy)
  await p.mouse.wheel(0, -150)
  await p.mouse.wheel(0, -150)
  await p.waitForFunction(() => Number(document.querySelector('.bug-lightbox .df-zoom-stage')?.getAttribute('data-zoom-scale')) > 140)
  const zoomedScale = Number(await stage.getAttribute('data-zoom-scale'))
  assert.ok(zoomedScale > 140, '滚轮向上应放大图片，当前 ' + zoomedScale + '%')

  // Dragging while zoomed moves image offset
  const beforeX = Number(await stage.getAttribute('data-zoom-x'))
  const beforeY = Number(await stage.getAttribute('data-zoom-y'))
  await p.mouse.move(cx, cy)
  await p.mouse.down()
  await p.mouse.move(cx + 80, cy + 50, { steps: 6 })
  await p.mouse.up()
  const afterX = Number(await stage.getAttribute('data-zoom-x'))
  const afterY = Number(await stage.getAttribute('data-zoom-y'))
  assert.ok(afterX !== beforeX || afterY !== beforeY, `放大后按住拖动应移动图片位置，before=(${beforeX},${beforeY}) after=(${afterX},${afterY})`)

  // Reset button returns to 100% centered, wheel down zooms out
  await lightbox.getByRole('button', { name: '适应窗口' }).click()
  assert.equal(Number(await stage.getAttribute('data-zoom-scale')), 100)
  assert.equal(Number(await stage.getAttribute('data-zoom-x')), 0)
  assert.equal(Number(await stage.getAttribute('data-zoom-y')), 0)

  await p.mouse.move(cx, cy)
  await p.mouse.wheel(0, 150)
  await p.waitForFunction(() => Number(document.querySelector('.bug-lightbox .df-zoom-stage')?.getAttribute('data-zoom-scale')) < 100)

  // Switch to video -> zoom controls hidden
  await lightbox.getByRole('button', { name: '下一个' }).click()
  await lightbox.locator('video.bug-lightbox-media').waitFor()
  assert.equal(await lightbox.locator('.df-zoom-controls').count(), 0)
  await p.keyboard.press('Escape')
  await lightbox.waitFor({ state: 'hidden' })
  await detail.waitFor({ state: 'visible' })

  // Verify Markdown inline image lightbox also opens large with wheel zoom + drag pan
  await detail.locator('.work-md-img-btn').first().click()
  const mdLightbox = p.locator('.work-md-lightbox[role="dialog"]')
  await mdLightbox.waitFor()
  const mdBox = await mdLightbox.boundingBox()
  assert.ok(mdBox && mdBox.width >= 1100 && mdBox.height >= 680, '正文配图预览弹窗应足够宽敞，当前 ' + JSON.stringify(mdBox))
  const mdStage = mdLightbox.locator('.df-zoom-stage')
  const mdStageBox = await mdStage.boundingBox()
  await p.mouse.move(mdStageBox.x + mdStageBox.width / 2, mdStageBox.y + mdStageBox.height / 2)
  await p.mouse.wheel(0, -160)
  await p.waitForFunction(() => Number(document.querySelector('.work-md-lightbox .df-zoom-stage')?.getAttribute('data-zoom-scale')) > 120)
  await p.keyboard.press('Escape')
  await mdLightbox.waitFor({ state: 'hidden' })
  await detail.waitFor({ state: 'visible' })
  // Escape on the first frame must not dismiss the underlying Bug as well.
  // Reproduce the interval before Radix has registered the child layer.
  const route = p.url()
  const preview = p.locator('.bug-lightbox, .work-md-lightbox')
  for (const trigger of [cards.first(), detail.locator('.work-md-img-btn').first()]) {
    await trigger.focus()
    await p.keyboard.press('Enter')
    await preview.waitFor()
    await p.keyboard.press('Escape')
    await preview.waitFor({state: 'hidden'})
    await detail.waitFor({state: 'visible'})
    assert.equal(p.url(), route)
    await trigger.and(p.locator(':focus')).waitFor()
  }
})

test('Bug 复现正文拖图只上传一次，移除后正文和附件均不再引用该图', async t => {
  const f = await session(t)
  const open = await web(t)
  const p = await open(f, 'bugs/new')
  const dialog = p.getByRole('dialog', { name: '提交 Bug' })
  const desc = dialog.getByLabel('复现步骤与实际结果')
  const title = '筛选后第二页出现错位'
  await desc.fill(title)
  const uploaded = []
  p.on('request', r => { if (r.url().endsWith('/media') && r.method()==='POST') uploaded.push(r.url()) })
  await desc.evaluate((el,b64) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], '错位.png', { type:'image/png' }))
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}))
  }, PNG_B64)
  await dialog.getByText('已上传 1 / 10').waitFor()
  await p.waitForFunction(() => document.querySelector('textarea[name="desc"]').value.includes('/media/'))
  assert.equal(uploaded.length, 1, '拖图不能由编辑器和附件区重复上传')
  assert.equal((await desc.inputValue()).match(/\/media\//g)?.length, 1)
  const note = '请保留后续文字'
  await desc.fill((await desc.inputValue())+'\n'+note)
  await dialog.getByRole('button', { name:'移除 错位.png' }).click()
  assert.equal(await desc.inputValue(), title+'\n'+note)
  await dialog.getByLabel('预期结果').fill('正常显示')
  await dialog.getByRole('button', { name:'提交 Bug' }).click()
  await dialog.waitFor({state:'hidden'})
  const [bug] = (await f.view()).data.bugs
  assert.equal(bug.desc, title+'\n'+note)
  assert.equal(bug.media?.length ?? 0, 0)
})
