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

test('PG · 讨论图文与工作项引用同项目验证，拒绝错位和未获授权的文件，已发布的图片不能删除',async t=>{
  const app=await fixture(t)
  const dev=await app.newUser('discussion-dev','讨论研发','dev')
  const req=await app.act('requirement.create',{title:'讨论退款'})
  const other=await app.act('requirement.create',{title:'退款明细'})
  const issue=await app.act('bug.create',{title:'金额重复',desc:'重复展示',expect:'只展示一次'})
  const saved=await upload(app.url,app.base,{...dev,'x-attachment-purpose':'discussion'},'金额.png',PNG_1X1,'image/png')
  assert.equal(saved.status,200)
  const image='![金额]('+saved.json.url+')'
  const body='**核对** #'+other.id+'\n'+image+'\n#'+issue.id
  const references=[other,issue].map(({id})=>({id,start:body.indexOf('#'+id),end:body.indexOf('#'+id)+1+id.length}))
  const data={...ref(req),body,references}
  await app.command('requirement.comment',data,app.pm,403)
  await app.command('requirement.comment',{...data,body:body.replace(app.project,randomUUID())},dev,403)
  await app.command('requirement.comment',{...data,body:body.replace(saved.json.id,randomUUID())},dev,400)
  await app.command('requirement.comment',{...data,references:[{...references[0],start:0}]},dev,400)
  await app.command('requirement.comment',{...data,body:'#BUG-unknown',references:[{id:'BUG-unknown',start:0,end:12}]},dev,400)
  assert.equal((await app.view()).data.requirements.find(row=>row.id===req.id).comments.length,0)
  const result=await app.act('requirement.comment',data,dev)
  assert.equal(result.comments[0].body,body)
  assert.deepEqual(result.comments[0].references,references)
  assert.equal(result.comments[0].mentions,undefined)
  await app.call(app.base+'/attachments/'+saved.json.id,undefined,dev,409,'DELETE')
})

test('PG · 讨论配图仅对收到该条点名且仍有权限的 Agent 开放，签收或撤权即收回',async context=>{
  const app=await fixture(context)
  const recipient=await app.grant('核对助手',['develop'])
  const other=await app.grant('另一助手',['develop'])
  const version=await app.act('version.create',{name:'2.1',date:'2031-05-01'})
  const initial=await app.act('requirement.create',{title:'核对清单',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',mode:'mixed',revision:0})
  const attach=async name=>{
    const saved=await upload(app.url,app.base,{...app.pm,'x-attachment-purpose':'discussion'},name,PNG_1X1,'image/png')
    assert.equal(saved.status,200)
    return saved.json.url
  }
  const shared=await attach('核对.png'),internal=await attach('原始.png')
  const ordinary=await app.act('requirement.comment',{...ref(initial),body:'![原始]('+internal+')'})
  const tell=previous=>app.act('requirement.comment',{...ref(previous),body:'@核对助手 **核对差异** ![清单]('+shared+')',
    mentions:[{id:recipient.agent.id,start:0,end:5}]})
  const read=(url,headers=recipient.headers)=>fetch(app.url+url,{headers})
  assert.equal((await read(shared)).status,404)
  const first=await tell(ordinary)
  const photo=await read(shared)
  assert.equal(photo.status,200)
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()),PNG_1X1)
  const tag=photo.headers.get('etag')
  assert.match(tag,/^"[a-f0-9]{64}"$/)
  const conditional={...recipient.headers,'if-none-match':tag}
  const meta=await fetch(app.url+shared,{method:'HEAD',headers:app.pm})
  assert.equal(meta.headers.get('content-length'),String(PNG_1X1.length))
  assert.equal(meta.headers.get('etag'),tag)
  assert.equal((await read(shared,conditional)).status,304)
  assert.equal((await read(shared,{...other.headers,'if-none-match':tag})).status,404)
  assert.equal((await read(internal)).status,404)
  assert.equal((await read(shared,other.headers)).status,404)
  await app.act('agent.ackMention',{id:first.id,comment:first.comments.at(-1).id},recipient.headers)
  assert.equal((await read(shared,conditional)).status,404)
  assert.equal((await read(shared)).status,404)
  await tell(first)
  assert.equal((await read(shared)).status,200)
  await app.act('automation.itemPolicy',{kind:'requirement',id:first.id,revision:0,agentIds:[other.agent.id]})
  assert.equal((await read(shared)).status,404)
  assert.equal((await read(shared,other.headers)).status,404)
  assert.equal((await read(shared,app.pm)).status,200)
})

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
  const roDiscussion = await upload(f.url,f.base,{...ro,'x-attachment-purpose':'discussion'},'讨论说明.md',mdBytes,'text/markdown')
  assert.equal(roDiscussion.status,200)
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
