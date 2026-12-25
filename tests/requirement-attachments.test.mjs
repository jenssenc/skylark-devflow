import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref } from './fixture.mjs'

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)
const MIN_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8')

async function upload(url, base, headers, fileName, buf, mime = 'application/octet-stream') {
  const res = await fetch(url + '/api' + base + '/attachments', {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(fileName),
      'x-file-type': mime,
    },
    body: buf,
  })
  const json = await res.json().catch(() => null)
  return { status: res.status, json }
}

test('PG · 需求本地附件上传、安全校验、跨项目隔离、删除保护与 Agent 范围下载', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('attach-dev', '附件研发', 'dev')
  const roPw = randomUUID()
  const roProfile = (await f.call('/admin', { action: 'profile', name: '仅讨论无提需', base: 'member', permissions: ['discuss'] }, f.pm)).json
  const roUser = (await f.call('/admin', { action: 'create', username: 'attach-ro', password: roPw, name: '只读成员' }, f.pm)).json
  await f.call('/admin', { action: 'access', projectId: f.project, id: roUser.id, previous: null, next: { role: 'member', profileId: roProfile.id, profileRevision: 1 } }, f.pm)
  const ro = await f.login('attach-ro', roPw)

  const v1 = await f.act('version.create', { name: '1.0.0', date: '2031-05-01' })
  const v2 = await f.act('version.create', { name: '2.0.0', date: '2031-06-01' })

  // 1. Safe file types succeed; active/spoofed/empty files rejected.
  const mdBytes = Buffer.from('# 验收说明\n- 仅导出可见列\n', 'utf8')
  const md = await upload(f.url, f.base, dev, '验收说明.md', mdBytes, 'text/markdown')
  assert.equal(md.status, 200)
  assert.equal(md.json.name, '验收说明.md')
  assert.equal(md.json.size, mdBytes.length)
  assert.match(md.json.url, /^\/api\/projects\/[0-9a-f-]{36}\/attachments\/[0-9a-f-]{36}$/i)

  const pdf = await upload(f.url, f.base, f.pm, 'PRD-原型.pdf', MIN_PDF, 'application/pdf')
  assert.equal(pdf.status, 200)
  const png = await upload(f.url, f.base, f.pm, '示意图.png', PNG_1X1, 'image/png')
  assert.equal(png.status, 200)
  const htmlBytes = Buffer.from('<!doctype html><meta charset="utf-8"><title>交互原型</title><h1>Demo</h1>', 'utf8')
  const html = await upload(f.url, f.base, f.pm, '交互原型.html', htmlBytes, 'text/html')
  assert.equal(html.status, 200)
  assert.equal(html.json.name, '交互原型.html')
  // HTML prototype must ALWAYS be served as forced download with sandbox CSP (never inline)
  const htmlDl = await fetch(f.url + html.json.url, { headers: f.pm })
  assert.equal(htmlDl.status, 200)
  assert.match(htmlDl.headers.get('content-disposition') ?? '', /^attachment;/)
  assert.equal(htmlDl.headers.get('x-content-type-options'), 'nosniff')
  assert.match(htmlDl.headers.get('content-security-policy') ?? '', /default-src 'none';\s*sandbox/)
  assert.deepEqual(Buffer.from(await htmlDl.arrayBuffer()), htmlBytes)
  await f.call(f.base + '/attachments/' + html.json.id, undefined, f.pm, 200, 'DELETE')

  for (const [name, buf, mime] of [
    ['binary.html', Buffer.from([0x3c, 0x00, 0x3e]), 'text/html'],
    ['vector.svg', Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml'],
    ['script.js', Buffer.from('console.log(1)'), 'application/javascript'],
    ['fake.pdf', Buffer.from('NOT A PDF'), 'application/pdf'],
    ['fake.png', Buffer.from('NOT A PNG'), 'image/png'],
    ['empty.md', Buffer.alloc(0), 'text/markdown'],
  ]) {
    const bad = await upload(f.url, f.base, f.pm, name, buf, mime)
    assert.equal(bad.status, 400, name + ' 应被拒绝')
  }

  // 2. Permission checks: custom role without `request` cannot upload; agent cannot upload.
  const roDenied = await upload(f.url, f.base, ro, '不允许.md', mdBytes, 'text/markdown')
  assert.equal(roDenied.status, 403)
  const readAgent = (await f.call(f.base + '/agents', { name: '只读端', capabilities: ['read'], expiresAt: new Date(Date.now() + 3600000).toISOString() }, f.pm)).json
  const agentAuth = { authorization: 'Bearer ' + readAgent.token }
  assert.equal((await upload(f.url, f.base, agentAuth, 'agent.md', mdBytes, 'text/markdown')).status, 403)

  // 3. Another user cannot attach someone else's unattached draft file; uploader can attach & create requirement.
  await f.command('requirement.create', {
    title: '试图引用他人草稿附件',
    attachments: [{ name: md.json.name, url: md.json.url }],
  }, f.pm, 403)

  const created = await f.act('requirement.create', {
    title: '带本地附件和外链的需求',
    desc: '验证结构化录入与本地附件',
    ends: ['前端', '后端'],
    tag: '数据管理',
    criteria: ['仅导出当前可见列', '支持下载原始附件'],
    attachments: [
      { name: md.json.name, url: md.json.url },
      { name: '在线设计规范', url: 'https://example.com/design-spec' },
    ],
  }, dev)
  assert.equal(created.attachments.length, 2)
  assert.equal(created.attachments[0].id, md.json.id)
  assert.equal(created.attachments[0].size, mdBytes.length)
  assert.equal(created.attachments[1].url, 'https://example.com/design-spec')

  // 4. PM can schedule & edit the requirement preserving dev's existing attachment AND adding PM's own PDF.
  const scheduled = await f.act('requirement.schedule', { ...ref(created), version: v1.name })
  const edited = await f.act('requirement.edit', {
    ...ref(scheduled),
    attachments: [
      { name: md.json.name, url: md.json.url },
      { name: pdf.json.name, url: pdf.json.url },
    ],
  }, f.pm)
  assert.equal(edited.attachments.length, 2)
  assert.equal(edited.attachments[1].id, pdf.json.id)

  // 5. Download serves exact bytes with hardened attachment headers; unauthenticated gets 401.
  const dl = await fetch(f.url + md.json.url, { headers: ro })
  assert.equal(dl.status, 200)
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment;/)
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff')
  assert.match(dl.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), mdBytes)
  assert.equal((await fetch(f.url + md.json.url)).status, 401)

  // 6. Agent download respects live automation policy scope (version).
  assert.equal((await fetch(f.url + md.json.url, { headers: agentAuth })).status, 200)
  await f.act('automation.policy', { id: 'default', mode: 'manual', revision: 0, versions: [v2.name] })
  assert.equal((await fetch(f.url + md.json.url, { headers: agentAuth })).status, 404)

  // 7. Attached file cannot be deleted (409); unattached draft can be deleted by uploader only.
  await f.call(f.base + '/attachments/' + md.json.id, undefined, dev, 409, 'DELETE')
  await f.call(f.base + '/attachments/' + png.json.id, undefined, dev, 403, 'DELETE')
  await f.call(f.base + '/attachments/' + png.json.id, undefined, f.pm, 200, 'DELETE')
  assert.equal((await fetch(f.url + png.json.url, { headers: f.pm })).status, 404)

  // 8. Non-uploader cannot attach another member's file to a brand-new requirement, and cross-project reference/download are rejected.
  const other = (await f.call('/projects', { name: '另一项目', prefix: 'OT' }, f.pm)).json
  await f.command('requirement.create', {
    title: '不可复用他人附件建新需求',
    attachments: [{ name: md.json.name, url: md.json.url }],
  }, f.pm, 403)
  const cross = await fetch(f.url + '/api/projects/' + other.id + '/commands', {
    method: 'POST',
    headers: { ...f.pm, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'requirement.create',
      operationId: randomUUID(),
      payload: { title: '跨项目引用', attachments: [{ name: md.json.name, url: md.json.url }] },
    }),
  })
  assert.equal(cross.status, 403)
  assert.equal((await fetch(f.url + '/api/projects/' + other.id + '/attachments/' + md.json.id, { headers: f.pm })).status, 404)
})
