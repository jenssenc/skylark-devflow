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

  // 1. Focus inside description textarea and paste an image screenshot directly!
  const desc = dialog.getByLabel('复现步骤与实际结果')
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
  const cards = detail.locator('.bug-media-card')
  assert.equal(await cards.count(), 2)
  await detail.locator('.bug-media-tag').filter({ hasText: '视频' }).waitFor()

  // Click first thumbnail (image) -> lightbox opens -> switch to video -> Esc closes only lightbox
  await cards.first().click()
  const lightbox = p.locator('.bug-lightbox[role="dialog"]')
  await lightbox.waitFor()
  await lightbox.locator('img.bug-lightbox-media').waitFor()
  await lightbox.getByRole('button', { name: '下一个' }).click()
  await lightbox.locator('video.bug-lightbox-media').waitFor()
  await p.keyboard.press('Escape')
  await lightbox.waitFor({ state: 'hidden' })
  await detail.waitFor({ state: 'visible' })
})
