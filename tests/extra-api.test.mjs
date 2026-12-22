import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref, ticket } from './fixture.mjs'
import { blankFilters, bugRights, costFields, ideaList, installed, installRequest, parseProposals } from '../src/extra/model.ts'

// Each test uses the coordinator's disposable schema, migrations and HTTP API.
// Never run these project-specific checks against an external service.
const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅使用项目本机私有 PG' : false }
const idea = { title: '按可见列导出', desc: '过滤隐藏列' }
const report = { title: '导出含隐藏列', desc: '折叠后导出仍显示', expect: '只导出可见列', priority: '低', block: true }
const plan = { name: '2.3.0', note: '核对列名与回退方式', date: '2030-01-01' }
const approval = s => ({ ...ref(s), version: s.version, permissions: s.permissions })

async function scenario(t, options) {
  const env = await fixture(t, options)
  const { rows: [pg] } = await env.db.query("select current_schema() as namespace, current_setting('server_version_num') as version")
  assert.match(pg.namespace, /^t_[0-9a-f]+$/)
  assert.ok(Number(pg.version) >= 170000)
  t.diagnostic('PG ' + pg.version + ' · ' + pg.namespace)
  return env
}

test('PG · 文件和采纳并发去重，拒绝直接写来源，批量失败保留原始证据', local, async t => {
  const { act, command, pm, newUser, view } = await scenario(t)
  const reporter = await newUser('author', '提案人', 'member')
  const second = await newUser('pm2', '另一产品负责人', 'pm')
  const items = [{ ...idea, externalId: 'q-1' }, { ...idea, title: '导出所有列' }]
  const file = { name: 'export.json', period: '2026-12', items, content: JSON.stringify(items) }
  const imports = await Promise.all([act('proposal.import', file, reporter), act('proposal.import', file, reporter)])
  assert.equal(imports[0].file.id, imports[1].file.id)
  assert.equal(imports.filter(f => f.duplicate).length, 1)
  const [proposal, reject] = imports[0].proposals
  await command('requirement.create', { title: '绕过采纳', source: proposal.id }, pm, 403)
  const [a, b] = await Promise.all([pm, second].map(h => act('proposal.adopt', { ...ref(proposal), ends: ['前端'] }, h)))
  assert.equal(a.req, b.req)
  const batch = await act('proposal.batch', { action: 'reject', reason: '重复', items: [ref(proposal), ref(reject)] })
  assert.deepEqual(batch.results.map(x => x.ok), [false, true])
  const snapshot = await view()
  assert.equal(snapshot.data.files.length, 1)
  assert.equal(snapshot.data.files[0].content, file.content)
  assert.equal(snapshot.data.requirements.length, 1)
  assert.equal(snapshot.data.requirements[0].source, proposal.id)
  assert.equal(snapshot.data.events.filter(e => e.type === 'proposal.adopt').length, 1)
  assert.equal(snapshot.data.events.filter(e => e.type === 'requirement.create').length, 1)
})

test('PG · 真实竞争领取、独立复测、重查阻塞、签收并发登记、快照与复盘', local, async t => {
  const { command, act, view, newUser, pm, base, url, db } = await scenario(t)
  const [qa, dev, manager] = await Promise.all([
    newUser('qa1', '测试', 'qa'), newUser('dev', '研发', 'dev'), newUser('manager', '版本负责人', 'release'),
  ])
  const v = await act('version.create', plan, manager)
  const proposal = await act('proposal.create', idea, dev)
  const adopted = await act('proposal.adopt', ref(proposal))
  const req = async () => (await view()).data.requirements.find(r => r.id === adopted.req)
  const inPlan = await act('requirement.schedule', { ...ref(await req()), version: v.name })
  const item = await act('task.create', { req: inPlan.id, revision: inPlan.revision, title: '核对字段', owner: '研发', end: '前端' })
  const delivered = await act('task.deliver', { ...ref(item), code: 'exp-01', evidence: '回归通过' }, dev)
  await act('task.verify', { ...ref(delivered), evidence: '基础用例通过', pass: true }, qa)
  const signed = await act('version.confirm', { ...ref(v), noteRevision: v.noteRevision }, manager)
  await act('requirement.accept', ref(await req()))
  const before = await view()
  const check = () => act('version.check', { id: v.id }, manager)
  const gate = await check()
  assert.ok(gate.ready)
  const preview = await act('version.preview', { id: v.id, replace: [adopted.req] })
  assert.equal(preview.after.ready, false)
  assert.equal((await view()).revision, before.revision)
  const bug = await act('bug.create', { ...report, task: item.id }, qa)
  const payload = { ...ref(signed), build: 'export-prod-2', noteRevision: signed.noteRevision }
  const blocked = await command('version.release', payload, manager, 409)
  assert.equal(blocked.code, 'RELEASE_BLOCKED')
  assert.equal((await view()).data.releases.length, 0)
  const attempts = await Promise.all([dev, pm].map(async headers => {
    const response = await fetch(url + '/api' + base + '/commands', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'bug.claim', payload: ref(bug), operationId: randomUUID() }),
    })
    return { status: response.status, body: await response.json(), headers }
  }))
  assert.deepEqual(attempts.map(a => a.status).sort(), [200, 409])
  const winner = attempts.find(a => a.status === 200)
  let current = winner.body.result
  for (const round of [1, 2]) {
    const build = 'fix-' + round
    const fixed = await act('bug.fix', { ...ref(current), code: 'csv-' + round, build, fix: '过滤字段', evidence: '回归样本对比' }, winner.headers)
    await command('bug.retest', { ...ref(fixed), build: 'past', round, pass: true, verdict: '过期' }, qa, 409)
    current = await act('bug.retest', { ...ref(fixed), pass: round === 2, verdict: round === 1 ? '位置不符' : '验证通过', round, build }, qa)
  }
  await command('version.release', { ...payload, scopeRevision: gate.scopeRevision }, manager, 409)
  const currentGate = await check()
  const publish = { ...payload, scopeRevision: currentGate.scopeRevision, requirements: currentGate.requirements }
  const [one, two, retry] = await Promise.all(['pub-1', 'pub-2', 'pub-1'].map(id => command('version.release', publish, manager, 200, id)))
  assert.deepEqual(one, retry)
  assert.equal(one.result.id, two.result.id)
  assert.equal(one.result.bugs.find(b => b.id === bug.id).fix.round, 2)
  const after = await view()
  assert.equal(after.data.releases.length, 1)
  assert.equal(after.data.proposals[0].state, '待复盘')
  assert.equal(after.data.requirements[0].stage, '已上线')
  assert.deepEqual(after.data.bugs[0].rounds.map(r => r.pass), [false, true])
  assert.equal(after.data.events.filter(e => e.type === 'version.release').length, 1)
  assert.equal((await act('version.lookup', { code: 'csv-1' })).matches[0].release, '')
  assert.equal((await act('version.lookup', { code: 'csv-2' })).matches[0].release, one.result.id)
  const final = await act('proposal.review', { ...ref(after.data.proposals[0]), actual: 0, decision: '调整', result: '没有增长' })
  assert.equal(final.reviews[0].actual, 0)
  const { rows } = await db.query('SELECT count(*) AS n FROM df_event WHERE command=$1', ['bug.claim'])
  assert.equal(Number(rows[0].n), 1)
})

test('PG · 授权分项目与主体，技能升级立即失效，真实 Agent 两轮自动返工', local, async t => {
  const { pm, act, command, view, newUser, grant, projects, call } = await scenario(t)
  const dev = await newUser('user', '工程师', 'dev')
  const qa = await newUser('other', '核对人', 'qa')
  const fix = await grant('修复助手', ['fix'])
  const verify = await grant('复测助手', ['verify'])
  const skill = await act('skill.create', { name: '核对导出结果', type: '测试', scope: '项目', slug: 'export-check', desc: '比对可见列', permissions: ['查看任务'] }, dev)
  const personal = await act('skill.install', approval(skill), dev)
  assert.equal((await view(qa)).data.installs.length, 0)
  await command('skill.check', { id: personal.id }, qa, 403)
  await call('/projects/' + projects[0].id + '/commands', { operationId: randomUUID(), type: 'skill.check', payload: { id: personal.id } }, pm, 404)
  await act('skill.grant', { ...approval(skill), agentId: fix.agent.id })
  assert.equal((await view(fix.headers)).data.skills[0].id, skill.id)
  assert.equal((await view(verify.headers)).data.skills.length, 0)
  const before = (await view()).revision
  await act('skill.check', { id: personal.id }, dev)
  await act('skill.stats', { id: skill.id }, dev)
  assert.equal((await view()).revision, before)
  await act('skill.update', { ...ref(skill), version: '1.1.0', permissions: ['查看任务', '查看缺陷'] }, dev)
  await command('skill.check', { id: personal.id }, dev, 403)
  assert.equal((await view(fix.headers)).data.skills.length, 0)
  const bug = await act('bug.create', report, qa)
  await act('automation.policy', { id: 'default', mode: 'auto', revision: 0 })
  for (const round of [1, 2]) {
    const t1 = await act('automation.next', {}, fix.headers)
    assert.equal(t1.item.id, bug.id)
    const build = 'csv-' + round
    await act('automation.execute', { ...ticket(t1), command: 'bug.fix', payload: { ...ref(t1.item), fix: '调整列顺序', code: build, build, evidence: '本地回归' } }, fix.headers)
    const t2 = await act('automation.next', {}, verify.headers)
    await act('automation.execute', { ...ticket(t2), command: 'bug.retest', payload: { ...ref(t2.item), pass: round === 2, verdict: '对照结果 ' + round, build, round } }, verify.headers)
  }
  const snapshot = await view()
  const closed = snapshot.data.bugs[0]
  assert.equal(closed.state, '已关闭')
  assert.equal(closed.rounds[0].issuedBy, snapshot.user.id)
  assert.equal(closed.rounds[1].testerIssuedBy, snapshot.user.id)
  assert.equal(await act('automation.next', {}, fix.headers), null)
})

test('PG · 设计场景与页面模型实际对接，文件原文、复测、安装、改进回放及历史成本', local, async t => {
  const { act, command, view, pm } = await scenario(t, { sample: true })
  const { data, user } = await view()
  const sample = data.bugs.find(b => b.id === 'BUG-03')
  assert.ok(bugRights(sample, user.role, user.name).retest)
  const current = sample.rounds.at(-1)
  const fixed = await act('bug.retest', { ...ref(sample), code: current.code, build: current.build, round: current.round,
    pass: true, verdict: '实际文件未出现隐藏列' })
  assert.equal(fixed.state, '已关闭')
  assert.equal(bugRights(fixed, user.role, user.name).mine, false)
  const found = await act('version.lookup', { code: current.code })
  assert.ok(found.matches.some(m => m.bug === sample.id && m.task === sample.task && m.req === sample.req))
  const version = data.versions.find(v => v.state === '进行中')
  assert.equal((await act('version.check', ref(version))).ready, false)

  const content = '\uFEFF' + JSON.stringify({ period: 41, items: [{ ...idea, impact: ' 高 ', cost: '中', priority: '高', externalId: 'external-41' }] })
  const input = { ...parseProposals(content), name: '导出建议.json', content }
  await command('proposal.import', { ...input, items: [{ ...input.items[0], title: '与原文不一致' }] }, pm, 400)
  const imported = await act('proposal.import', input)
  const selected = ideaList((await view()).data.proposals, { ...blankFilters, matrix: '高/中', period: '41' })
  assert.deepEqual(selected.rows.map(p => p.id), imported.file.ids)
  assert.equal(imported.file.content, content)
  const beforeList = (await view()).revision
  const [ideas, bugs, versions, skills] = await Promise.all([
    act('proposal.list', { state: '待审核', impact: '高', cost: '中', period: '41' }),
    act('bug.list', { block: true, task: sample.task }), act('version.list', { pageSize: 1 }),
    act('skill.list', { scope: '全局', pageSize: 1 }),
  ])
  assert.deepEqual(ideas.items.map(i => i.id), imported.file.ids)
  assert.ok(bugs.items.some(b => b.id === sample.id))
  assert.equal(versions.items.length, 1)
  assert.equal(versions.total, data.versions.length)
  assert.equal(Object.values(skills.groups).reduce((sum, value) => sum + value, 0), skills.total)
  assert.equal((await view()).revision, beforeList)
  const pending = data.proposals.find(i => i.state === '待审核' && i.author !== user.name)
  const accepted = await act('proposal.adopt', { ...ref(pending), reason: '提交案例充足', ends: ['前端'] })
  assert.equal(accepted.reason, '提交案例充足')
  const req = (await view()).data.requirements.find(r => r.id === accepted.req)
  const scheduled = await act('requirement.schedule', { ...ref(req), version: version.name })
  const task = await act('task.create', { req: req.id, revision: scheduled.revision, title: '字段核对', end: '前端', owner: user.name })
  const skill = data.skills.find(s => s.slug === 'workspace')
  const install = await act('skill.install', installRequest(skill))
  assert.equal(installed(skill, (await view()).data.installs, user).id, install.id)
  const used = await act('skill.use', { ...ref(install), task: task.id, ...costFields('0', '点'), permission: skill.permissions[0] })
  await act('skill.revoke', ref(used))
  await command('skill.check', { id: install.id }, pm, 403)
  const replacement = await act('skill.install', installRequest(skill))
  await command('skill.use', { ...ref(replacement), task: task.id }, pm, 409)
  const draft = await act('skill.suggest', { ...ref(skill), bugs: [fixed.id], version: '5.0.0', reason: '核对导出', permissions: ['评审可见列'] })
  const suggestion = draft.suggestions[0].id
  const replay = await act('skill.replay', { ...ref(draft), suggestion, cases: [{ bug: fixed.id, before: false, after: true, evidence: '核对显示字段' }] })
  const published = await act('skill.approve', { ...ref(replay), suggestion, reason: '确认回放' })
  assert.equal(installed(published, (await view()).data.installs, user), undefined)
  const stats = await act('skill.stats', { id: skill.id, version: skill.version })
  assert.deepEqual(stats.tasks, [task.id])
  assert.deepEqual(stats.costs, { '点': 0 })
  assert.equal(stats.unknownCost, 0)
  assert.equal(stats.verified, 0)
  assert.equal(stats.uses, 1)
})
