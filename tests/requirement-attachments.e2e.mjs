import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import config from '../vite.config.mjs'
import { fixture } from './fixture.mjs'

test('Web · 新建/编辑需求结构化录入、本地附件上传下载与导出验收清单', { timeout: 60000 }, async t => {
  const f = await fixture(null, { sample: false })
  const errors = []
  let cacheDir, web, browser
  t.after(async () => {
    try { await browser?.close(); await web?.close() }
    finally {
      try { await f.dispose() }
      finally { if (cacheDir) await rm(cacheDir, { recursive: true, force: true }) }
    }
    assert.deepEqual(errors, [])
  })
  await f.act('version.create', { name: '1.0.0', date: '2031-05-01' })
  cacheDir = await mkdtemp(join(tmpdir(), 'devflow-req-attach-'))
  web = await createServer({
    ...config,
    configFile: false,
    logLevel: 'error',
    cacheDir,
    server: { ...config.server, port: 0, strictPort: false, watch: null, hmr: false, proxy: { '/api': { target: f.url, changeOrigin: false } } },
  })
  await web.listen()
  const baseUrl = 'http://127.0.0.1:' + web.httpServer.address().port + '/?project=' + f.project + '#'
  browser = await chromium.launch({
    channel: process.env.DEVFLOW_BROWSER_CHANNEL || (existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined),
  })
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' })
  p.setDefaultTimeout(15000)
  p.on('pageerror', e => errors.push(e.message))
  p.on('console', msg => { if (msg.type() === 'error' && !msg.text().includes('401 (Unauthorized)')) errors.push(msg.text()) })
  p.on('response', r => { if (r.status() >= 500) errors.push(r.url() + ' ' + r.status()) })

  await p.goto(baseUrl + 'board')
  await p.getByRole('button', { name: '进入本地工作区', exact: true }).click()
  await p.getByRole('button', { name: '新建需求', exact: true }).first().click()

  const d = p.getByRole('dialog', { name: '新建需求' })
  await d.waitFor()
  // All core sections matching detail view are directly visible without expanding hidden accordions.
  await d.getByRole('group', { name: '涉及端' }).waitFor()
  await d.getByLabel('验收条款', { exact: true }).waitFor()
  await d.getByLabel('设计稿', { exact: true }).waitFor()
  await d.getByLabel('线上基线', { exact: true }).waitFor()
  await d.getByRole('button', { name: '上传文件', exact: true }).waitFor()

  await d.getByLabel('需求标题', { exact: true }).fill('结构化需求与本地附件')
  await d.getByLabel('需求说明', { exact: true }).fill('验证新建需求表单与详情展示一一对齐。')
  await d.getByRole('checkbox', { name: '前端', exact: true }).click()
  await d.getByRole('checkbox', { name: '后端', exact: true }).click()

  // Structured acceptance criteria builder: type first row, press Enter for second row.
  const firstCriterion = d.getByLabel('验收条款', { exact: true })
  await firstCriterion.fill('支持直接上传本地验收文档')
  await firstCriterion.press('Enter')
  await d.getByLabel('验收条款 2', { exact: true }).fill('点击导出验收清单下载 Markdown')

  // Upload a real local Markdown file directly.
  const mdText = '# 本地验收补充\n- 校验列权限\n'
  await d.getByLabel('上传需求附件', { exact: true }).setInputFiles({
    name: '补充验收清单.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(mdText, 'utf8'),
  })
  await d.getByRole('link', { name: '补充验收清单.md', exact: true }).waitFor()

  // Link fields stay visible, and clearing a draft leaves uploaded files intact.
  const links = d.getByRole('group', { name: '外部链接' })
  await links.getByLabel('附件名称').fill('临时名称')
  await links.getByRole('button', { name: '添加外链' }).click()
  await links.getByText('请填写有效的 HTTPS 链接').waitFor()
  await links.getByRole('button', { name: '清空外链' }).click()
  assert.equal(await links.getByLabel('附件名称').inputValue(), '')
  await d.getByRole('link', { name: '补充验收清单.md', exact: true }).waitFor()
  await d.getByLabel('附件名称', { exact: true }).fill('原型设计说明')
  await d.getByLabel('链接地址', { exact: true }).fill('https://example.com/proto')
  await d.getByRole('button', { name: '添加外链', exact: true }).click()
  assert.equal(await links.getByLabel('链接地址').inputValue(), '')
  await d.getByRole('link', { name: '原型设计说明', exact: true }).waitFor()

  // Mobile layout check inside dialog before submitting.
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await d.evaluate(el => el.scrollWidth <= el.clientWidth + 1), '390px 弹窗不应横向溢出')
  await p.setViewportSize({ width: 1440, height: 900 })

  await d.getByRole('button', { name: '创建需求', exact: true }).click()
  await d.waitFor({ state: 'hidden' })

  // Navigate to requirement detail and verify all aligned elements.
  await p.getByText('结构化需求与本地附件', { exact: true }).click()
  await p.getByText('支持直接上传本地验收文档', { exact: true }).waitFor()
  await p.getByText('点击导出验收清单下载 Markdown', { exact: true }).waitFor()

  // Verify renamed "导出验收清单" downloads generated Markdown containing both criteria.
  const [checklistDl] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('button', { name: '导出验收清单', exact: true }).click(),
  ])
  const exported = await readFile(await checklistDl.path(), 'utf8')
  assert.match(exported, /支持直接上传本地验收文档/)
  assert.match(exported, /点击导出验收清单下载 Markdown/)

  // Verify uploaded local attachment downloads exact original bytes.
  const [attachDl] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('link', { name: /补充验收清单\.md/ }).click(),
  ])
  assert.equal(await readFile(await attachDl.path(), 'utf8'), mdText)

  // Open Edit dialog and verify structured criteria & attachments hydrate cleanly; upload a second file.
  await p.getByRole('button', { name: '编辑需求', exact: true }).click()
  const editDialog = p.getByRole('dialog', { name: '编辑需求' })
  await editDialog.waitFor()
  assert.equal(await editDialog.getByLabel('验收条款', { exact: true }).inputValue(), '支持直接上传本地验收文档')
  assert.equal(await editDialog.getByLabel('验收条款 2', { exact: true }).inputValue(), '点击导出验收清单下载 Markdown')
  await editDialog.getByRole('link', { name: '补充验收清单.md', exact: true }).waitFor()
  await editDialog.getByRole('link', { name: '原型设计说明', exact: true }).waitFor()

  const extraText = '第二份说明文档'
  await editDialog.getByLabel('上传需求附件', { exact: true }).setInputFiles({
    name: '接口字段说明.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(extraText, 'utf8'),
  })
  await editDialog.getByRole('link', { name: '接口字段说明.txt', exact: true }).waitFor()
  await editDialog.getByRole('button', { name: '保存修改', exact: true }).click()
  await editDialog.waitFor({ state: 'hidden' })
  await p.getByRole('link', { name: /接口字段说明\.txt/ }).waitFor()
})
