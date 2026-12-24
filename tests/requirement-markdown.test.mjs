import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, ref } from './fixture.mjs'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGACcBA/+7X6I5AAAAAElFTkSuQmCC',
  'base64',
)

async function uploadImg(url, projectId, headers, name = '原型图.png') {
  const res = await fetch(`${url}/api/projects/${projectId}/attachments`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': 'image/png' },
    body: PNG,
  })
  const json = await res.json()
  assert.equal(res.status, 200, `upload ${name} failed: ${json.error ?? res.status}`)
  return json
}

test('需求 Markdown 正文内嵌图片：校验、保护、Agent 范围可见与跨项目隔离', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('md_dev', '研发甲', 'dev')
  const v1 = await f.act('version.create', { name: '1.0.0', date: '2030-08-01' })
  const v2 = await f.act('version.create', { name: '2.0.0', date: '2030-09-01' })
  const agent = await f.grant('只读需求助手', ['read'])

  // 1. Upload image & verify inline disposition vs ?download=1
  const img = await uploadImg(f.url, f.project, dev, '页面草图.png')
  const inlineRes = await fetch(f.url + img.url, { headers: f.pm })
  assert.equal(inlineRes.status, 200)
  assert.match(inlineRes.headers.get('content-disposition') ?? '', /^inline;/)
  assert.equal(inlineRes.headers.get('x-content-type-options'), 'nosniff')
  assert.match(inlineRes.headers.get('content-security-policy') ?? '', /sandbox/)

  const dlRes = await fetch(f.url + img.url + '?download=1', { headers: f.pm })
  assert.equal(dlRes.status, 200)
  assert.match(dlRes.headers.get('content-disposition') ?? '', /^attachment;/)

  // 2. Non-uploader cannot embed another user's unattached image in a brand-new requirement desc
  await f.command('requirement.create', {
    title: '试图引用他人未关联图片',
    desc: `## 为什么做\n\n![盗用](${img.url})`,
  }, f.pm, 403)

  // 3. Cross-project inline image URL in desc is rejected
  const other = (await f.call('/projects', { name: '隔离项目', prefix: 'ISO' }, f.pm)).json
  const otherImg = await uploadImg(f.url, other.id, f.pm, '他项目图.png')
  await f.command('requirement.create', {
    title: '跨项目内嵌图',
    desc: `![跨项目](${otherImg.url})`,
  }, f.pm, 403)

  // 4. Uploader embeds inline image in Markdown desc -> protected against DELETE (409)
  const created = await f.act('requirement.create', {
    title: '支持 Markdown 需求说明',
    desc: `## 为什么做\n\n![页面草图](${img.url})\n\n| 场景 | 预期 |\n| --- | --- |\n| 预览 | 正常显示 |`,
  }, dev)
  await f.call(`${f.base}/attachments/${img.id}`, undefined, dev, 409, 'DELETE')

  // 5. PM schedules and edits requirement, keeping existing inline image -> allowed; even after removing from current desc, history preserves protection
  const scheduled = await f.act('requirement.schedule', { ...ref(created), version: v1.name }, f.pm)
  const editedKeep = await f.act('requirement.edit', {
    ...ref(scheduled),
    desc: scheduled.desc + '\n\n补充一行说明',
  }, f.pm)
  assert.ok(editedKeep.desc.includes(img.url))

  // 6. Agent visibility follows automation scope for inline desc images
  assert.equal((await fetch(f.url + img.url, { headers: agent.headers })).status, 200)
  await f.act('automation.policy', { id: 'default', mode: 'manual', revision: 0, versions: [v2.name] })
  assert.equal((await fetch(f.url + img.url, { headers: agent.headers })).status, 404)

  // 7. Removing image from latest desc still protects historical snapshot reference
  await f.act('requirement.edit', { ...ref(editedKeep), desc: '已移除正文配图' }, f.pm)
  await f.call(`${f.base}/attachments/${img.id}`, undefined, dev, 409, 'DELETE')
})
