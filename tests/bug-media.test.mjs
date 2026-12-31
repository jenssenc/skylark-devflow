import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref } from './fixture.mjs'

// Minimal valid 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
// Minimal valid JPEG SOI + APP0 + EOI
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
// Minimal valid WebP RIFF header
const WEBP = Buffer.from('RIFF\x14\x00\x00\x00WEBPVP8 \x08\x00\x00\x00\x00\x00\x00\x00', 'binary')
// Minimal valid ISO BMFF MP4 (ftypisom)
const MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
])
// Minimal valid WebM EBML header
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01])
// Minimal valid QuickTime MOV (ftypqt  )
const MOV = Buffer.from([
  0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70,
  0x71, 0x74, 0x20, 0x20, 0x00, 0x00, 0x00, 0x00,
  0x71, 0x74, 0x20, 0x20,
])

async function upload(url, projectId, bytes, { headers = {}, contentType = 'application/octet-stream', name = 'shot.png', expected = 200 } = {}) {
  const res = await fetch(`${url}/api/projects/${projectId}/media`, {
    method: 'POST',
    headers: { ...headers, 'content-type': contentType, 'x-file-name': encodeURIComponent(name) },
    body: bytes,
  })
  const json = await res.json()
  assert.equal(res.status, expected, `upload ${name} expected ${expected} got ${res.status}: ${json.error ?? ''}`)
  return json
}

test('Bug 媒体附件：图片/视频校验、Range 播放、项目隔离、权限与全流程绑定', async t => {
  const f = await fixture(t)
  const dev = await f.newUser('media_dev', '研发甲', 'dev')
  const qa = await f.newUser('media_qa', '测试乙', 'qa')
  const otherProjectId = f.projects.find(p => p.id !== f.project).id

  // 1. Valid image & video formats
  const imgPng = await upload(f.url, f.project, PNG, { headers: f.pm, contentType: 'image/png', name: '崩溃截图.png' })
  assert.equal(imgPng.kind, 'image')
  assert.equal(imgPng.mime, 'image/png')
  assert.equal(imgPng.name, '崩溃截图.png')
  assert.equal(imgPng.size, PNG.length)

  const imgJpg = await upload(f.url, f.project, JPEG, { headers: f.pm, contentType: 'application/octet-stream', name: '照片.jpg' })
  assert.equal(imgJpg.mime, 'image/jpeg')
  const imgWebp = await upload(f.url, f.project, WEBP, { headers: f.pm, contentType: 'image/webp', name: '贴图.webp' })
  assert.equal(imgWebp.mime, 'image/webp')

  const vidMp4 = await upload(f.url, f.project, MP4, { headers: f.pm, contentType: 'video/mp4', name: '复现录屏.mp4' })
  assert.equal(vidMp4.kind, 'video')
  assert.equal(vidMp4.mime, 'video/mp4')
  const vidWebm = await upload(f.url, f.project, WEBM, { headers: f.pm, contentType: 'video/webm', name: '录屏.webm' })
  assert.equal(vidWebm.mime, 'video/webm')
  const vidMov = await upload(f.url, f.project, MOV, { headers: f.pm, contentType: 'video/quicktime', name: '屏幕录制.mov' })
  assert.equal(vidMov.mime, 'video/quicktime')

  // 2. Reject invalid / spoofed / oversized / unauthenticated uploads
  await upload(f.url, f.project, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), {
    headers: f.pm, contentType: 'image/svg+xml', name: 'xss.svg', expected: 400,
  })
  await upload(f.url, f.project, Buffer.from('<html>not a png</html>'), {
    headers: f.pm, contentType: 'image/png', name: 'fake.png', expected: 400,
  })
  await upload(f.url, f.project, Buffer.from('%PDF-1.7\n'), {
    headers: f.pm, contentType: 'application/octet-stream', name: 'doc.pdf', expected: 400,
  })
  await upload(f.url, f.project, Buffer.alloc(0), {
    headers: f.pm, contentType: 'image/png', name: 'empty.png', expected: 400,
  })
  const bigPng = Buffer.concat([PNG, Buffer.alloc(15 * 1024 * 1024)])
  await upload(f.url, f.project, bigPng, {
    headers: f.pm, contentType: 'image/png', name: 'too-big.png', expected: 413,
  })
  await upload(f.url, f.project, PNG, { headers: {}, contentType: 'image/png', name: 'anon.png', expected: 401 })

  // 3. Download, security headers, HTTP Range (206 / 416), and cross-project isolation
  const fullRes = await fetch(`${f.url}/api/projects/${f.project}/media/${vidMp4.id}`, { headers: dev })
  assert.equal(fullRes.status, 200)
  assert.equal(fullRes.headers.get('content-type'), 'video/mp4')
  assert.equal(fullRes.headers.get('x-content-type-options'), 'nosniff')
  assert.match(fullRes.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.equal(fullRes.headers.get('accept-ranges'), 'bytes')
  assert.deepEqual(Buffer.from(await fullRes.arrayBuffer()), MP4)
  const tag = fullRes.headers.get('etag')
  assert.match(tag, /^"[a-f0-9]{64}"$/)
  assert.match(fullRes.headers.get('cache-control'), /private, no-cache/)
  const mediaUrl = f.url + '/api' + f.base + '/media/' + vidMp4.id
  const head = await fetch(mediaUrl, {method:'HEAD',headers:dev})
  assert.equal(head.headers.get('content-length'), String(MP4.length))
  assert.equal(await head.text(), '')
  const cached = await fetch(mediaUrl,{headers:{...dev,'if-none-match':'W/'+tag}})
  assert.equal(cached.status,304)
  assert.equal(await cached.text(),'')
  const miss = await fetch(mediaUrl,{headers:{...dev,'if-range':'"older"',range:'bytes=1-3'}})
  assert.equal(miss.status,200)
  assert.deepEqual(Buffer.from(await miss.arrayBuffer()),MP4)

  const rangeRes = await fetch(`${f.url}/api/projects/${f.project}/media/${vidMp4.id}`, {
    headers: { ...dev, range: 'bytes=0-7', 'if-range': tag },
  })
  assert.equal(rangeRes.status, 206)
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-7/${MP4.length}`)
  assert.deepEqual(Buffer.from(await rangeRes.arrayBuffer()), MP4.subarray(0, 8))

  const badRangeRes = await fetch(`${f.url}/api/projects/${f.project}/media/${vidMp4.id}`, {
    headers: { ...dev, range: 'bytes=99999-' },
  })
  assert.equal(badRangeRes.status, 416)
  for (const [range, expected] of [
    ['bytes=-7', MP4.subarray(-7)], ['bytes=9-', MP4.subarray(9)], ['bytes=0-0', MP4.subarray(0, 1)],
    ['bytes=5-9999', MP4.subarray(5)], ['bytes=-9999', MP4], ['bytes=9-5'], ['bytes=-0'], ['bytes=0-1,3-5'], ['bytes=-'],
  ]) {
    const response = await fetch(f.url+'/api'+f.base+'/media/'+vidMp4.id, {headers:{...dev,range}})
    assert.equal(response.status, expected ? 206 : 416, range)
    if (expected) assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected, range)
    else assert.equal(response.headers.get('content-range'), 'bytes */'+MP4.length)
  }

  const dlRes = await fetch(`${f.url}/api/projects/${f.project}/media/${imgPng.id}?download=1`, { headers: qa })
  assert.equal(dlRes.status, 200)
  assert.match(dlRes.headers.get('content-disposition') ?? '', /^attachment;/)

  const crossRead = await fetch(`${f.url}/api/projects/${otherProjectId}/media/${imgPng.id}`, { headers: f.pm })
  assert.equal(crossRead.status, 404)

  // 4. Delete unattached media by uploader succeeds; other user denied
  const tempImg = await upload(f.url, f.project, PNG, { headers: f.pm, contentType: 'image/png', name: 'temp.png' })
  const otherDel = await fetch(`${f.url}/api/projects/${f.project}/media/${tempImg.id}`, { method: 'DELETE', headers: dev })
  assert.equal(otherDel.status, 403)
  const ownDel = await fetch(`${f.url}/api/projects/${f.project}/media/${tempImg.id}`, { method: 'DELETE', headers: f.pm })
  assert.equal(ownDel.status, 200)
  const afterDel = await fetch(`${f.url}/api/projects/${f.project}/media/${tempImg.id}`, { headers: f.pm })
  assert.equal(afterDel.status, 404)

  // 5. Bug lifecycle: create -> cannot delete attached -> observe -> claim -> fix -> retest
  // Also reject attaching another member's upload or forged media objects
  await f.command('bug.create', {
    title: '越权引用附件', desc: '试图引用他人上传', expect: '拒绝', mediaIds: [imgPng.id],
  }, dev, 403)
  await f.command('bug.create', {
    title: '不存在的附件', desc: '随机 UUID', expect: '拒绝', mediaIds: [randomUUID()],
  }, f.pm, 400)

  const bug = await f.act('bug.create', {
    title: '提交页图片与视频展示',
    desc: '上传截图和录屏后提交',
    expect: '详情页能正常预览图片和播放视频',
    mediaIds: [imgPng.id, vidMp4.id],
    media: [{ id: 'forged', name: 'evil.svg', mime: 'image/svg+xml', kind: 'image', size: 1 }],
  }, f.pm)
  assert.equal(bug.media.length, 2)
  assert.deepEqual(bug.media.map(m => m.id), [imgPng.id, vidMp4.id])
  assert.equal(bug.media[0].mime, 'image/png')
  assert.equal(bug.media[1].kind, 'video')

  // Attached media cannot be deleted
  const delAttached = await fetch(`${f.url}/api/projects/${f.project}/media/${imgPng.id}`, { method: 'DELETE', headers: f.pm })
  assert.equal(delAttached.status, 409)

  // bug.observe with media
  const obsImg = await upload(f.url, f.project, JPEG, { headers: qa, contentType: 'image/jpeg', name: '补充复现.jpg' })
  const observed = await f.act('bug.observe', {
    ...ref(bug), build: '1.7.0-rc1', detail: '测试环境同样复现', mediaIds: [obsImg.id],
  }, qa)
  assert.equal(observed.observations.length, 1)
  assert.equal(observed.observations[0].media[0].id, obsImg.id)

  // bug.claim + bug.fix with media
  const claimed = await f.act('bug.claim', ref(observed), dev)
  const fixVid = await upload(f.url, f.project, WEBM, { headers: dev, contentType: 'video/webm', name: '修复验证录屏.webm' })
  const fixed = await f.act('bug.fix', {
    ...ref(claimed), fix: '已修正预览加载逻辑', code: 'abc123', build: '1.7.0-rc2', evidence: '已自测通过', mediaIds: [fixVid.id],
  }, dev)
  assert.equal(fixed.rounds[0].media[0].id, fixVid.id)

  // bug.retest with separate retestMedia
  const retestImg = await upload(f.url, f.project, WEBP, { headers: qa, contentType: 'image/webp', name: '复测通过.webp' })
  const retested = await f.act('bug.retest', {
    ...ref(fixed), pass: true, round: 1, code: 'abc123', build: '1.7.0-rc2', verdict: '回归通过', mediaIds: [retestImg.id],
  }, qa)
  assert.equal(retested.state, '已关闭')
  assert.equal(retested.rounds[0].media[0].id, fixVid.id)
  assert.equal(retested.rounds[0].retestMedia[0].id, retestImg.id)

  // 6. Agent parity: report agent uploads & reports bug with media; read-only agent cannot upload but can download
  const ver = await f.act('version.create', { name: '2.0.0', date: '2030-06-01' })
  const req = await f.act('requirement.create', { title: '缺陷附件支持', version: ver.name, ends: ['前端'] })
  const reporterAgent = await f.grant('缺陷上报助手', ['read', 'report'])
  const readonlyAgent = await f.grant('只读助手', ['read'])
  await upload(f.url, f.project, PNG, { headers: readonlyAgent.headers, contentType: 'image/png', name: 'ro.png', expected: 403 })
  const agentImg = await upload(f.url, f.project, PNG, { headers: reporterAgent.headers, contentType: 'image/png', name: 'agent-shot.png' })
  const agentBug = await f.act('automation.reportBug', {
    req: req.id, title: '自动巡检发现渲染异常', desc: '截屏见附件', expect: '页面正常渲染', build: '2.0.0-ci', mediaIds: [agentImg.id],
  }, reporterAgent.headers)
  const snap = await f.view(f.pm)
  const storedAgentBug = snap.data.bugs.find(b => b.id === agentBug.id)
  assert.equal(storedAgentBug.media[0].id, agentImg.id)
  const roGet = await fetch(`${f.url}/api/projects/${f.project}/media/${agentImg.id}`, { headers: readonlyAgent.headers })
  assert.equal(roGet.status, 200)
})
