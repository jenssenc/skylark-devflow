import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { connect } from '../connector/session.ts'
import { fixture, ref, ticket } from './fixture.mjs'
import { blankFilters, bugHandoff, bugRights, costFields, ideaList, installed, installRequest, mayReturnBug, observationGaps, parseProposals, periodCounts, periodMembers, proposalBuilds, proposalRelease, repairCandidates } from '../src/extra/model.ts'
import { releasePayload, versionControls } from '../src/extra/release-model.ts'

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

test('PG · 多文件跨期去重分页与实际页面一致，批量仅处理仍可审核的修订', local, async t => {
  const { act, pm, view, newUser, command } = await scenario(t)
  const reporter = await newUser('field-reporter', '提出人', 'member')
  const reviewer = await newUser('triage-pm', '评审人', 'pm')
  const high = { ...idea, impact: '高', cost: '中', priority: '高' }
  const a = { ...high, externalId: 'reuse-1' }
  const b = { ...high, externalId: 'reuse-2', priority: '低' }
  const c = { ...idea, externalId: 'reuse-3' }
  const submit = (period, name, items) => {
    const content = JSON.stringify({ period, items })
    return act('proposal.import', { ...parseProposals(content), name, content }, reporter)
  }
  const original = await submit(5, '首发.json', [a,b,c])
  const [first, second, third] = original.proposals
  const again = await submit(6, '补充一.json', [{ ...a, title: '回访中的新标题' },b,a])
  await submit(6, '补充二.json', [c,a])
  assert.equal(again.file.count, 2)
  assert.equal(again.proposals[0].title, a.title)
  assert.equal(again.proposals[0].period, '5')
  const manual = await act('proposal.create', { ...high, period: 6 }, reporter)
  const own = await act('proposal.create', { ...high, period: 6 }, pm)
  await act('proposal.create', { ...high, period: 7 }, reporter)
  const before = await view()
  const { proposals, files } = before.data
  const memberships = periodMembers(files)
  const counts = periodCounts(proposals, memberships)
  assert.equal(counts.get('6'), 5)
  for (const filters of [{}, { matrix: '高/中' }, { star: true }, { priority: '待评估' }, { author: '提出人', sort: '按时间' }]) {
    const query = { ...blankFilters, period: '6', ...filters }
    const expected = ideaList(proposals, query, memberships).rows.map(i => i.id)
    const actual = []
    for (let page = 1; page <= Math.ceil(expected.length / 2); page++) {
      const slice = await act('proposal.list', { ...query, pageSize: 2, page })
      assert.equal(slice.total, expected.length)
      assert.deepEqual(slice.groups, { 待审核: expected.length })
      actual.push(...slice.items.map(i => i.id))
    }
    assert.deepEqual(actual, expected)
  }
  assert.equal((await act('proposal.list', { period: 6 })).total, counts.get('6'))
  await command('proposal.list', { star: 'true' }, pm, 400)
  await command('proposal.list', { matrix: '高/未知' }, pm, 400)
  assert.equal((await view()).revision, before.revision)

  const researched = await act('proposal.research', { ...ref(second), reason: '补充一个样本' }, reviewer)
  const updated = await act('proposal.research', ref(third), reviewer)
  const reestimate = { priority: '中', impact: '低', cost: '小' }
  const items = [ref(own), { ...ref(first), ...reestimate }, ref(second), ref(updated), { ...ref(manual), ends: [null] }]
  const payload = { action: 'adopt', items, reason: '已核对第六期依据' }
  const outcome = await command('proposal.batch', payload, pm, 200, 'batch-06')
  assert.deepEqual(outcome.result.results.map(r => r.ok), [false,true,false,true,false])
  assert.equal(outcome.result.results[2].code, 'REVISION_CONFLICT')
  assert.deepEqual(await command('proposal.batch', payload, pm, 200, 'batch-06'), outcome)
  const after = await view()
  assert.equal(after.revision, outcome.revision)
  assert.equal(after.data.requirements.length, 2)
  const source = after.data.files.find(f => f.id === again.file.id)
  assert.deepEqual(source.itemIds, [first.id, second.id, first.id])
  assert.deepEqual(source.ids, [first.id, second.id])
  assert.equal(source.items[0].title, '回访中的新标题')
  assert.equal(source.items[2].priority, '高')
  const record = after.data.proposals.find(i => i.id === first.id).history.at(-1)
  assert.deepEqual(record.before, { priority: '高', impact: '高', cost: '中' })
  assert.deepEqual(record.after, reestimate)
  assert.equal(after.data.proposals.find(i => i.id === second.id).reason, researched.reason)
  assert.deepEqual((await act('proposal.list', { period: '6', state: '已采纳' })).groups, { 已采纳: 2 })
  for (const proposal of [first, third]) {
    const adopted = after.data.proposals.find(i => i.id === proposal.id)
    assert.equal(adopted.history.at(-1).reason, payload.reason)
    assert.equal(adopted.authorId, proposal.authorId)
    assert.equal(after.data.requirements.find(r => r.id === adopted.req).source, proposal.id)
  }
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
  const publish = { ...payload, scopeRevision: currentGate.scopeRevision, requirements: currentGate.requirements, rollbackChecked:true, published:true }
  const prior = (await view()).revision
  await command('version.release', { ...publish, scopeRevision:undefined }, manager, 409)
  for (const field of ['rollbackChecked','published']) for (const value of [undefined, false, 'true']) {
    const rejected = await command('version.release', { ...publish, [field]:value, rollbackEvidence:'附件不能代替本人确认' }, manager, 400)
    assert.match(rejected.error, field==='rollbackChecked'?/回退方案/:/实际发布/)
  }
  assert.equal((await view()).revision, prior)
  assert.equal((await view()).data.releases.length, 0)
  const [one, two, retry] = await Promise.all(['pub-1', 'pub-2', 'pub-1'].map(id => command('version.release', publish, manager, 200, id)))
  assert.deepEqual(one, retry)
  assert.equal(one.result.id, two.result.id)
  assert.equal(one.result.rollbackChecked,true)
  assert.equal(one.result.published,true)
  assert.equal(one.result.bugs.find(b => b.id === bug.id).fix.round, 2)
  const after = await view()
  assert.equal(after.data.releases.length, 1)
  assert.equal(after.data.proposals[0].state, '待复盘')
  assert.equal(proposalRelease(after.data.proposals[0], after.data.releases)?.id, one.result.id)
  assert.equal(after.data.requirements[0].stage, '已上线')
  assert.deepEqual(after.data.bugs[0].rounds.map(r => r.pass), [false, true])
  assert.equal(after.data.events.filter(e => e.type === 'version.release').length, 1)
  assert.equal((await act('version.lookup', { code: 'csv-1' })).matches[0].release, '')
  assert.equal((await act('version.lookup', { code: 'csv-2' })).matches[0].release, one.result.id)
  const final = await act('proposal.review', { ...ref(after.data.proposals[0]), actual: 0, decision: '调整', result: '没有增长' })
  assert.equal(final.reviews[0].actual, 0)
  assert.equal(final.reviews[0].release, one.result.id)
  assert.equal(final.reviews[0].req, adopted.req)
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

test('PG · 发布检查分列未验收与签收待复核，仍拦截全部问题，反查按完整编号定位', local, async t => {
  const { act, command, view, pm } = await fixture(t, { sample: true })
  const before = await view()
  const version = before.data.versions.find(v => v.name === '1.7.0')
  const result = await act('version.check', ref(version))
  const acceptance = result.checks.find(c => c.key === 'acceptance')
  assert.deepEqual(acceptance.ids, result.requirements)
  assert.deepEqual(acceptance.recheckIds, ['PM-61', 'PM-59', 'PM-56'])
  assert.equal(acceptance.ids.filter(id => !acceptance.recheckIds.includes(id)).length, 19)
  assert.equal(acceptance.ok, false)
  assert.equal(result.ready, false)
  assert.deepEqual(result.checks.find(c => c.key === 'bugs').ids, ['BUG-03'])
  const rejected = await command('version.release', { ...ref(version), build: 'blocked-example',
    scopeRevision: result.scopeRevision, noteRevision: result.noteRevision, published: true, rollbackChecked: true }, pm, 409)
  assert.equal(rejected.code, 'RELEASE_BLOCKED')
  assert.deepEqual((await act('version.lookup', {code:'e84a'})).matches, [])
  const { matches } = await act('version.lookup', {code:'e84a93c'})
  assert.deepEqual(matches.map(m => [m.bug, m.task, m.req]), [['BUG-03', 'PM-118', 'PM-84']])
  assert.equal((await view()).revision, before.revision)
})

test('PG · 设计场景与页面模型实际对接，文件原文、复测、安装、改进回放及历史成本', local, async t => {
  const { act, command, view, pm } = await scenario(t, { sample: true })
  const { data, user, revision } = await view()
  // Legacy examples can have a review status without a matching release.
  // A display label alone must never allow a review or create an event.
  for (const p of data.proposals.filter(p => p.state === '待复盘' && !proposalRelease(p, data.releases))) {
    await command('proposal.review', { ...ref(p), result: '核对尚无依据的复盘' }, pm, p.author === user.name ? 403 : 409)
  }
  assert.equal((await view()).revision, revision)
  const sample = data.bugs.find(b => b.id === 'BUG-03')
  assert.ok(bugRights(sample, user.role, user.name).retest)
  const liveBlocks = () => act('bug.list', { blocking: true, task: sample.task })
  assert.ok((await liveBlocks()).items.some(b => b.id === sample.id))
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
  assert.ok(!(await liveBlocks()).items.some(b => b.id === sample.id))
  assert.ok((await act('bug.list', { block: true, blocking: false, state: '已关闭' })).items.some(b => b.id === sample.id))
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


test('PG · 待我处理同步真人领取、验证租约和接管，重开后旧证据仅作历史', local, async t => {
  const { act, command, view, newUser, grant, pm } = await scenario(t)
  const [dev, author, qa] = await Promise.all([
    newUser('dev-bug', '列表开发', 'dev'), newUser('report-bug', '缺陷报告人', 'member'), newUser('qa-bug', '独立测试', 'qa'),
  ])
  const agent = await grant('候选复测', ['verify'])
  await act('automation.policy', { id: 'default', revision: 0, mode: 'auto' })
  const mine = async (headers, ids) => {
    const { data, user, revision } = await view(headers)
    const expected = data.bugs.filter(b => bugRights(b, user.role, user.name,
      data.runs.findLast(r => r.workId === b.id && r.kind === 'bug')).mine).map(b => b.id)
    const response = await command('bug.list', { state: '待我处理', block: true }, headers)
    assert.equal(response.revision, revision)
    assert.deepEqual(response.result.items.map(b => b.id), ids)
    assert.deepEqual(expected, ids)
  }
  const b = await act('bug.create', report, author)
  await mine(dev, [b.id])
  await mine(qa, [])
  const claimed = await act('bug.claim', ref(b), dev)
  await mine(pm, [])
  const fix = { fix: '列筛选已调整', evidence: '对照隐藏项', build: 'csv-1', code: 'csv-1' }
  const fixed = await act('bug.fix', { ...ref(claimed), ...fix }, dev)
  await mine(author, [b.id])
  await mine(dev, [])
  const task = await act('automation.next', {}, agent.headers)
  await mine(qa, [])
  const pass = { ...ref(fixed), pass: true, verdict: '列表与导出一致', round: 1, build: fix.build }
  await command('bug.retest', pass, qa, 409)
  await act('automation.takeover', { ...ref(task.run), reason: '已核对当前构建', checked: true }, qa)
  await mine(qa, [b.id])
  await mine(author, [])
  await command('bug.retest', pass, author, 409)
  const closed = await act('bug.retest', pass, qa)
  const reopened = await act('bug.reopen', { ...ref(closed), reason: '换页后复现' }, qa)
  assert.equal(reopened.rounds[0].verdict, pass.verdict)
  for (const key of ['fix','code','build','evidence','tester','verdict','owner']) assert.ok(!reopened[key], key)
  await mine(dev, [b.id])
  const again = await act('bug.claim', ref(reopened), dev)
  const next = await act('bug.fix', { ...ref(again), ...fix, build: 'csv-2' }, dev)
  // Use the actual project view. Stored takeover history is intentionally
  // retained, but the old verifier has no exclusive right to this new round.
  const previous = (await view(author)).data.runs.find(r => r.id === task.run.id)
  assert.equal(previous.state, '已交回')
  assert.equal(previous.takenBy, '独立测试')
  await mine(author, [b.id])
  await mine(qa, [b.id])
  await mine(dev, [])
  await command('bug.retest', { ...pass, ...ref(next) }, author, 409)
  const done = await act('bug.retest', { ...pass, ...ref(next), round: 2, build: 'csv-2' }, author)
  assert.equal(done.rounds.length, 2)
  assert.deepEqual(done.rounds.map(r => r.tester), ['独立测试', '缺陷报告人'])
  assert.equal((await act('version.lookup', { code: fix.code })).matches.length, 2)
})


test('PG · 真人退回后修复端被撤权，管理命令和页面按同一冻结状态等待核对', local, async t => {
  const { act, view, newUser, grant, command, pm, base, call } = await scenario(t)
  const qa = await newUser('review-repair', '复测成员', 'qa')
  const fixer = await grant('字段修复端', ['fix'])
  await act('automation.policy', { id: 'default', revision: 0, mode: 'auto' })
  const bug = await act('bug.create', report, qa)
  const lease = await act('automation.next', {}, fixer.headers)
  assert.equal(lease.item.id, bug.id)
  const build = 'fields-1'
  await act('automation.execute', { ...ticket(lease), command: 'bug.fix', payload: {
    ...ref(lease.item), build, code: 'csv-01', fix: '使用可见列', evidence: '首屏导出正常',
  } }, fixer.headers)
  const first = (await view()).data.bugs[0]
  const rejected = await act('bug.retest', { ...ref(first), build, round: 1, pass: false, verdict: '翻页后仍包含隐藏列' }, qa)
  await call(base + '/agents/' + fixer.agent.id, undefined, pm, 200, 'DELETE')
  const before = await view(qa)
  const run = before.data.runs.at(-1)
  assert.equal(run.state, '已撤销')
  assert.equal(bugRights(rejected, before.user.role, before.user.name, run).manage, false)
  for (const type of ['bug.suspend', 'bug.cancel']) {
    await command(type, { ...ref(rejected), reason: '另一窗口仍保留旧的管理表单' }, qa, 409)
  }
  const unchanged = await view()
  assert.equal(unchanged.revision, before.revision)
  assert.deepEqual(unchanged.data.bugs[0], rejected)
  await act('automation.requeue', { ...ref(run), checked: true, reason: '已核对离线成果，交由替补继续' })
  const returned = (await view()).data.bugs[0]
  assert.equal(returned.owner, '')
  assert.equal(returned.state, '待领取')
  const paused = await act('bug.suspend', { ...ref(returned), reason: '核对复现条件' }, qa)
  const resumed = await act('bug.resume', ref(paused), qa)
  const assigned = await act('bug.claim', ref(resumed))
  assert.deepEqual(assigned.rounds, rejected.rounds)
  assert.equal(assigned.rounds[0].byId, fixer.agent.id)
  assert.equal(assigned.rounds[0].testerId, before.user.id)
  assert.equal(assigned.block, true)
})

test('PG · 增员预演和实际执行权一致，父需求及单项授权取交集，未完成依赖和已占用项不重派', local, async t => {
  const { act, command, view, grant } = await scenario(t)
  const first = await grant('前端一', ['develop']), second = await grant('前端二', ['develop'])
  await act('automation.policy', { id: 'default', revision: 0, mode: 'auto', maxConcurrent: 2 })
  const version = await act('version.create', plan)
  const req = await act('requirement.create', { title: '导出清单', version: version.name })
  const task = await act('task.create', { req: req.id, revision: req.revision, title: '字段', end: '前端' })
  const next = await act('task.create', { req: req.id, revision: (await view()).data.requirements[0].revision,
    title: '顺序', end: '前端', dependsOn: [task.id] })
  const request = { id: version.id, addExecutors: [first.agent.name, second.agent.name] }
  const restrict = (kind, id, revision, agent) => act('automation.itemPolicy', { kind, id, revision, agentIds: [agent.id] })
  await restrict('requirement', req.id, 0, first.agent)
  await restrict('task', task.id, 0, second.agent)
  const empty = await act('version.preview', request)
  assert.equal(empty.capacity.after, 0)
  assert.deepEqual(empty.capacity.excluded.map(p => p.name), request.addExecutors)
  assert.match(empty.capacity.blocked.find(b => b.task === next.id).reason, new RegExp(task.id))
  await restrict('task', task.id, 1, first.agent)
  const before = await view()
  const { result, revision } = await command('version.preview', request)
  assert.equal(revision, before.revision)
  assert.deepEqual(await view(), before)
  assert.deepEqual(result.capacity.assignments, [{ name: first.agent.name, action: '开发', task: task.id, req: req.id }])
  assert.equal(result.capacity.after, 1)
  assert.equal(await act('automation.next', {}, second.headers), null)
  const job = await act('automation.next', {}, first.headers)
  assert.equal(job.item.id, result.capacity.assignments[0].task)
  const ongoing = await act('version.preview', request)
  assert.equal(ongoing.capacity.before, 1)
  assert.equal(ongoing.capacity.after, 1)
  assert.deepEqual(ongoing.capacity.assignments, [])
  await act('automation.execute', { ...ticket(job), command: 'task.deliver', payload: {
    ...ref(job.item), code: 'columns-1', build: 'candidate', evidence: '字段核对通过',
  } }, first.headers)
  const waiter = (await view()).data.requirements[0].tasks.find(t => t.id === task.id)
  await act('task.verify', { ...ref(waiter), pass: true, evidence: '检查输出列顺序' })
  const ready = await act('version.preview', request)
  assert.deepEqual(ready.capacity.assignments.map(a => a.task), [next.id])
  const held = await act('automation.next', {}, first.headers)
  assert.equal(held.item.id, next.id)
  await act('automation.release', { ...ticket(held), reason: '换班，另一执行端接续' }, first.headers)
  const cooling = await act('version.preview', request)
  assert.deepEqual(cooling.capacity.assignments, [])
  assert.match(cooling.capacity.excluded.find(x => x.name === first.agent.name).reason, /间隔/)
  assert.equal(await act('automation.next', {}, first.headers), null)
  await act('automation.itemPolicy', { kind: 'requirement', id: req.id, revision: 1 })
  const other = await act('version.preview', request)
  assert.deepEqual(other.capacity.assignments, [{ name: second.agent.name, req: req.id, task: next.id, action: '开发' }])
  assert.equal((await act('automation.next', {}, second.headers)).item.id, next.id)
})

test('PG · 草拟至复盘，复验更新依据，两次登记与并发重试按构建反查，复盘关联所选发布', local, async t => {
  const { act, command, view, newUser, pm, db, base, call } = await scenario(t)
  const dev = await newUser('dev-v2', '交付人', 'dev')
  const qa = await newUser('qa-v2', '验证人', 'qa')
  const manager = await newUser('release-v2', '发布人', 'release')
  const draft = await act('version.create', { ...plan, state: '草拟', signers: ['验证人','发布人'] })
  const proposal = await act('proposal.create', idea, dev)
  const adopted = await act('proposal.adopt', { ...ref(proposal), baseline: 3, target: 0, window: '一周', guardrail: '无越权' })
  const req = async () => (await view()).data.requirements.find(r => r.id === adopted.req)
  const version = async () => (await view()).data.versions[0]
  const move = async (state, reason) => act('version.transition', { ...ref(await version()), state, reason }, manager)
  const check = (extra = {}) => act('version.check', { id: draft.id, ...extra })
  const confirm = async who => {
    const v = await version()
    return act('version.confirm', { ...ref(v), noteRevision: v.noteRevision }, who)
  }
  await command('requirement.schedule', { ...ref(await req()), version: draft.name }, pm, 409)
  await move('进行中')
  const scheduled = await act('requirement.schedule', { ...ref(await req()), version: draft.name })
  const task = await act('task.create', { req: scheduled.id, revision: scheduled.revision, title: '导出', end: '前端', owner: '交付人', criteria: ['顺序','可见列'] })
  const delivered = await act('task.deliver', { ...ref(task), code: 'csv-r17', build: 'csv-ui-01', api: 'v1', schema: 's1', evidence: '前端回归' }, dev)
  const verified = await act('task.verify', { ...ref(delivered), pass: true, evidence: '导出结果一致' }, qa)
  await act('requirement.accept', ref(await req()))
  await move('待发布')
  await confirm(qa)
  const signed = await confirm(manager)
  const firstGate = await check()
  assert.equal(firstGate.ready, true)
  const round = { round: verified.round, build: verified.build }
  const pending = await act('task.changeBasis', { ...ref(verified), ...round, kind: 'schema', from: '', to: 's2', reason: '字段变更' }, qa)
  assert.ok(pending.pendingImpact)
  assert.equal((await check()).checks.find(c => c.key === 'evidence').ok, false)
  const verify = await act('version.preview', { id: draft.id, addExecutors: ['验证人'] })
  assert.match(verify.capacity.blocked.find(row => row.task === task.id).reason, /人工核对/)
  await command('version.release', { ...ref(signed), build: 'first' }, manager, 409)
  const affected = await act('task.reviewImpact', { ...ref(pending), ...round, criteria: ['可见列'], reason: '顺序不受影响' }, qa)
  const retest = await act('version.preview', { id: draft.id, addExecutors: ['验证人'] })
  assert.equal(retest.capacity.assignments[0].action, '验证')
  await act('task.verify', { ...ref(affected), ...round, pass: true, criteria: ['可见列'], evidence: '核对 s2 可见列' }, qa)
  await act('requirement.accept', ref(await req()))
  await command('version.release', { ...ref(signed), build: 'first', scopeRevision: firstGate.scopeRevision }, manager, 409)
  const common = { published: 'on', rollback: 'on' }
  const one = await act('version.release', releasePayload(signed, await check(), [], { ...common, build: 'first',
    migration: '兼容旧表', flags: '灰度', rollbackEvidence: '恢复演练 1' }), manager)
  assert.equal(one.details[0].tasks[0].delivery.checks.at(-1).basis[0].schema, 's2')
  assert.equal(versionControls(await version(), 'release', [one]).repeatable, true)
  // A signer can legitimately leave after release. Never reopen an un-signable
  // version or silently drop them from the approval requirements.
  const member = (await view()).data.members.find(m => m.name === '验证人')
  await call(base + '/access', { action: 'remove', id: member.id, previous: 'qa' }, pm)
  const prior = await view()
  await command('version.transition', { ...ref(prior.data.versions[0]), state: '待发布', reason: '分批扩围' }, manager, 409)
  assert.equal((await view()).revision, prior.revision)
  assert.deepEqual((await version()).confirmations, one.confirmations)
  await call(base + '/access', { action: 'link', username: 'qa-v2', name: member.name, role: 'qa' }, pm)
  const again = await move('待发布', '分批扩围')
  assert.deepEqual(again.confirmations, [])
  await confirm(manager)
  assert.equal((await check()).ready, false)
  await command('version.release', { ...ref(await version()), build: 'second' }, manager, 409)
  const both = await confirm(qa)
  const fields = { ...common, build: 'second', visibleAt: '2026-01-01T09:00', flags: '全量', migration: '回填完成', rollbackEvidence: '演练 2' }
  const input = releasePayload(both, await check(), [one], fields)
  const [two, retry, repeated] = await Promise.all(['second-a','second-a','second-b'].map(op => command('version.release', input, manager, 200, op)))
  assert.deepEqual(two, retry)
  assert.deepEqual(two.result, repeated.result)
  assert.equal(two.result.previousRelease, one.id)
  const snapshot = await view()
  assert.deepEqual(snapshot.data.releases, [two.result, one])
  assert.equal(snapshot.data.events.filter(e => e.type === 'version.release').length, 2)
  assert.equal(snapshot.data.events.filter(e => e.type === 'proposal.published').length, 1)
  const matches = (await act('version.lookup', { code: 'csv-r17' })).matches
  assert.deepEqual(matches.map(m => m.release), [two.result.id, one.id])
  const preview = await act('version.preview', { id: draft.id, rollback: one.id, flags: '停用' })
  assert.equal(preview.comparison.find(row => row.key === 'flags').after, '停用')
  assert.equal(preview.rollback.flags, '灰度')
  assert.deepEqual((await check({ releaseId: one.id })).checks, one.checks)
  assert.equal((await view()).revision, snapshot.revision)
  await move('复盘')
  assert.equal((await check()).ready, false)
  const row = snapshot.data.proposals[0]
  assert.deepEqual(proposalBuilds(row, snapshot.data.releases).map(b => b.id), [two.result.id, one.id])
  const observations = { actual: '0', evidence: '初步样本', guardrailActual: 0 }
  const original = await act('proposal.review', { ...ref(row), ...observations, result: '首次登记未记录可见时间' })
  const initial = original.reviews[0]
  assert.deepEqual(initial.gaps, observationGaps(row.guardrail, one.visibleAt, observations))
  assert.equal(initial.assessment, '证据不足')
  const review = { ...ref(original), releaseId: two.result.id, ...observations, guardrailEvidence: '权限审计',
    causalEvidence: '对照组报告位置', result: '仅记录观察', decision: '保留' }
  const [final, same] = await Promise.all([1,2].map(() => command('proposal.review', review, pm, 200, 'guardrail-2')))
  assert.deepEqual(final, same)
  assert.deepEqual(final.result.reviews.map(r => r.release), [one.id, two.result.id])
  assert.equal(final.result.reviews[1].guardrailActual, 0)
  assert.equal(final.result.reviews[1].visibleAt, two.result.visibleAt)
  assert.equal(final.result.reviews[1].assessment, '已记录观测')
  assert.deepEqual(final.result.reviews[1].gaps, [])
  const { rows: [stored] } = await db.query('SELECT state FROM df_project WHERE id=$1', [snapshot.project.id])
  assert.deepEqual(stored.state.releases, [two.result, one])
  assert.deepEqual(stored.state.proposals[0].reviews, final.result.reviews)
})

test('PG + MCP · 真人交回无运行的缺陷，按职责传递接续证据，接管与冻结仍须由运行交回', local, async t => {
  const { act, command, view, newUser, grant, pm } = await scenario(t)
  const dev = await newUser('human-fix', '人工修复人', 'dev')
  const qa = await newUser('human-review', '人工复测人', 'qa')
  const worker = await grant('后续修复端', ['fix'])
  const verifier = await grant('独立验证端', ['verify'])
  const peer = await grant('其他修复端', ['fix'])
  await act('automation.policy', { id: 'default', revision: 0, mode: 'auto' })
  const bug = await act('bug.create', report, qa)
  const owned = await act('bug.claim', ref(bug), dev)
  await act('automation.itemPolicy', { kind: 'bug', id: bug.id, revision: 0, agentIds: [worker.agent.id, verifier.agent.id] })
  const notes = { checked: true, reason: '人员换班', summary: '已定位第二页导出范围', next: '核对可见列', evidence: '场景 04', risk: '检查旧列配置' }
  assert.equal(mayReturnBug(owned, 'dev', '人工修复人', (await view()).data.members), true)
  const request = bugHandoff(owned, { ...notes, checked: 'on' })
  await command('bug.handoff', request, qa, 403)
  await command('bug.handoff', { ...request, evidence: '' }, dev, 400)
  const [once, retry] = await Promise.all([1,2].map(() => command('bug.handoff', request, dev, 200, 'handoff-bug-04')))
  assert.deepEqual(once, retry)
  await command('bug.handoff', request, pm, 409)
  await command('bug.fix', { ...ref(once.result), fix: '旧窗口提交' }, dev, 409)
  const returned = await view()
  assert.equal(returned.data.runs.length, 0)
  assert.equal(returned.data.handoffs.length, 1)
  assert.equal(returned.data.events.filter(e => e.type === 'bug.handoff').length, 1)
  assert.equal(returned.data.bugs[0].state, '待领取')
  assert.equal(returned.data.bugs[0].owner, '')
  assert.equal(returned.data.bugs[0].block, true)
  assert.deepEqual((await view(verifier.headers)).data.handoffs, [])
  assert.deepEqual((await view(peer.headers)).data.handoffs, [])
  const mcp = await connect(worker.config)
  try {
    const target = { id: bug.id, kind: 'bug' }
    const context = await mcp.call('get_work', target)
    const [handoff] = context.handoffs
    assert.equal(handoff.workId, bug.id)
    assert.equal(handoff.workRevision, context.item.revision)
    assert.equal(handoff.by, '人工修复人')
    assert.equal(handoff.round, 0)
    assert.equal(handoff.runId, '')
    for (const key of ['summary', 'next', 'reason', 'evidence', 'risk']) assert.equal(handoff[key], notes[key])
    const first = await mcp.write('claim_next', {})
    assert.equal(first.item.id, bug.id)
    await command('bug.handoff', { ...ref(first.item), ...notes }, pm, 409)
    const paused = await act('automation.pause', { ...ref(first.run), reason: '核对原工作区' })
    await command('bug.handoff', { ...ref(first.item), ...notes }, pm, 409)
    const take = await act('automation.takeover', { ...ref(paused), ...notes }, dev)
    const taken = (await view()).data.bugs[0]
    assert.equal(taken.owner, '人工修复人')
    assert.equal(mayReturnBug(taken, 'dev', taken.owner, (await view()).data.members, take), false)
    await command('bug.handoff', { ...ref(taken), ...notes }, dev, 409)
    await act('automation.requeue', { ...ref(take), ...notes }, dev)
    const second = await mcp.write('claim_next', {})
    const submission = await mcp.write('submit_fix', { ...ticket(second), payload: { ...ref(second.item),
      fix: '按可见列过滤', code: 'handoff-code', build: 'handoff-build', evidence: '比对两页输出' } })
    assert.equal(submission.result.state, '待复测')
    assert.equal((await view(verifier.headers)).data.handoffs.length, 0)
    const done = await act('bug.retest', { ...ref(submission.result), round: 1, build: 'handoff-build', pass: true, verdict: '两页符合预期' }, qa)
    assert.equal(done.id, bug.id)
    assert.equal(done.state, '已关闭')
    assert.equal(done.rounds[0].byId, worker.agent.id)
    const saved = (await view()).data
    assert.deepEqual(saved.handoffs[0], returned.data.handoffs[0])
    assert.equal(saved.handoffs.filter(h => h.runId === '').length, 1)
  } finally { await mcp.close() }
})

test('PG · 样例原文在重新评估后改名并发重导仍定位原文件、原需求，不回写原始估值', local, async t => {
  const { act, view, newUser } = await scenario(t, { sample: true })
  const reporter = await newUser('reimport-04', '原文复核', 'member')
  const initial = (await view()).data
  const proposal = initial.proposals.find(p => p.state === '待审核' && p.priority === '高')
  const file = initial.files.find(f => f.id === proposal.file)
  const entry = parseProposals(file.content)
  const index = file.itemIds.indexOf(proposal.id)
  assert.equal(entry.items[index].priority, '高')
  const adopted = await act('proposal.adopt', { ...ref(proposal), priority: '中', reason: '按覆盖范围重新评估' })
  const prior = (await view()).data
  const copies = await Promise.all(['副本甲.json','副本乙.json'].map(name => act('proposal.import', { ...entry, name, content: file.content }, reporter)))
  for (const copy of copies) {
    assert.equal(copy.duplicate, true)
    assert.deepEqual(copy.file, file)
    const saved = copy.proposals.find(p => p.id === proposal.id)
    assert.equal(saved.priority, '中')
    assert.equal(saved.req, adopted.req)
    assert.equal(saved.author, proposal.author)
    assert.equal(saved.history.at(-1).before.priority, '高')
  }
  const after = (await view()).data
  for (const key of ['files','proposals','requirements']) assert.deepEqual(after[key], prior[key])
  assert.equal(after.files.length, 3)
  assert.equal(after.proposals.length, 18)
  assert.equal(after.requirements.filter(r => r.source === proposal.id).length, 1)
})

const reassign = b => ({ ...ref(b), checked: true, reason: '原负责人无法继续', summary: '已核对缺陷现场', next: '复核导出字段', evidence: '列表导出用例 7' })

test('PG + MCP · 预指派端首次领取前撤权，管理人核对解除，替补按原编号修复并复测', local, async t => {
  const { act, command, view, newUser, grant, pm, base, call } = await scenario(t)
  const manager = await newUser('rescue-pm', '产品负责人', 'pm')
  const qa = await newUser('rescue-qa', '复测人', 'qa')
  const original = await grant('原修复端', ['fix'])
  const backup = await grant('替补修复端', ['fix'])
  const candidates = async () => {
    const { data } = await view(manager)
    return repairCandidates(data.members, data.agents).map(m => m.name)
  }
  assert.ok((await candidates()).includes(original.agent.name))
  await act('automation.policy', { id: 'default', revision: 0, mode: 'auto' })
  const version = await act('version.create', plan)
  const req = await act('requirement.create', { title: '列表筛选', version: version.name })
  const targeted = await act('bug.create', { ...report, req: req.id, owner: original.agent.name }, manager)
  assert.equal(targeted.state, '待领取')
  assert.equal(targeted.owner, original.agent.name)
  assert.equal(targeted.assignedToId, original.agent.id)
  assert.equal(targeted.claimedAt, undefined)
  assert.equal((await act('bug.list', { state: '待我处理' })).total, 0)
  assert.equal(await act('automation.next', {}, backup.headers), null)
  await call(base + '/agents/' + original.agent.id, undefined, pm, 200, 'DELETE')
  assert.equal((await candidates()).includes(original.agent.name), false)
  assert.equal(bugRights(targeted, 'admin', (await view()).user.name).claim, false)
  assert.equal(mayReturnBug(targeted, 'pm', '产品负责人', (await view()).data.members), true)
  await command('automation.next', {}, original.headers, 401)
  await command('bug.claim', ref(targeted), pm, 409)
  assert.equal(await act('automation.next', {}, backup.headers), null)
  const notes = reassign(targeted)
  await command('bug.handoff', notes, qa, 403)
  await command('bug.handoff', { ...notes, checked: false }, manager, 400)
  const [released, replay] = await Promise.all([1, 2].map(() => command('bug.handoff', notes, manager, 200, 'release-reserved-bug')))
  assert.deepEqual(released, replay)
  await command('bug.handoff', notes, manager, 409)
  const before = (await view()).data
  assert.deepEqual(before.runs, [])
  assert.equal(before.handoffs.length, 1)
  const [record] = before.handoffs
  assert.equal(record.runId, '')
  assert.equal(record.fromOwnerId, original.agent.id)
  assert.equal(record.fromOwner, original.agent.name)
  assert.equal(record.round, 0)
  assert.equal(record.workRevision, released.result.revision)
  assert.equal(released.result.owner, '')
  assert.equal(released.result.assignedTo, original.agent.name)
  assert.equal(released.result.req, req.id)
  const blockers = async () => (await act('version.check', ref(version))).checks.find(c => c.key === 'bugs').ids
  assert.deepEqual(await blockers(), [targeted.id])
  const mcp = await connect(backup.config)
  try {
    const context = await mcp.call('get_work', { id: targeted.id, kind: 'bug' })
    assert.equal(context.handoffs[0].evidence, notes.evidence)
    const job = await mcp.write('claim_next', {})
    assert.equal(job.item.id, targeted.id)
    await command('bug.handoff', reassign(job.item), manager, 409)
    const { result } = await mcp.write('submit_fix', { ...ticket(job), payload: { ...ref(job.item),
      fix: '按可见列过滤', code: 'backup-fix', build: 'backup-1', evidence: '隐藏字段测试通过' } })
    assert.deepEqual(await blockers(), [targeted.id])
    const closed = await act('bug.retest', { ...ref(result), pass: true, verdict: '独立复核通过' }, qa)
    assert.equal(closed.id, targeted.id)
    assert.equal(closed.rounds[0].byId, backup.agent.id)
    assert.equal(closed.state, '已关闭')
    assert.deepEqual(await blockers(), [])
  } finally { await mcp.close() }
})

test('PG · 真人有待领取或在办缺陷不能直接移出，交接并移除后原账号不可操作，替补可继续修复', local, async t => {
  const { act, command, view, newUser, call, pm, base } = await scenario(t)
  const former = await newUser('former-fixer', '原修复人', 'dev')
  const next = await newUser('current-fixer', '接续人', 'dev')
  const owner = (await view(former)).user
  const remove = status => call(base + '/access', { action: 'remove', id: owner.id, previous: 'dev' }, pm, status)
  const reserved = await act('bug.create', { ...report, owner: owner.name })
  assert.equal(bugRights(reserved, owner.role, owner.name, undefined, owner.id).claim, true)
  assert.equal(bugRights(reserved, 'dev', '接续人').mine, false)
  assert.equal(reserved.assignedToId, owner.id)
  assert.equal((await remove(409)).json.code, 'HANDOFF_REQUIRED')
  assert.deepEqual((await act('bug.list', { state: '待我处理' }, former)).items, [reserved])
  assert.equal((await act('bug.list', { state: '待我处理' }, next)).total, 0)
  await command('bug.claim', ref(reserved), next, 409)
  const claimed = await act('bug.claim', ref(reserved), former)
  const fix = await act('bug.fix', { ...ref(claimed), fix: '第一次修复', code: 'first', build: 'first' }, former)
  const rejected = await act('bug.retest', { ...ref(fix), pass: false, verdict: '字段顺序仍错误' })
  assert.equal((await remove(409)).json.code, 'HANDOFF_REQUIRED')
  const available = await act('bug.handoff', reassign(rejected))
  await remove(200)
  // Project scope hides inaccessible projects from a removed member.
  await command('bug.claim', ref(available), former, 404)
  const active = await act('bug.claim', ref(available), next)
  const updated = await act('bug.fix', { ...ref(active), fix: '重新排列', code: 'second', build: 'second' }, next)
  const closed = await act('bug.retest', { ...ref(updated), pass: true, verdict: '顺序已正确' })
  assert.equal(closed.id, reserved.id)
  assert.deepEqual(closed.rounds.map(r => [r.by, r.pass]), [['原修复人', false], ['接续人', true]])
  const { data } = await view()
  assert.equal(data.handoffs[0].fromOwnerId, owner.id)
  assert.equal(data.members.some(m => m.id === owner.id), false)
  assert.deepEqual(data.runs, [])
})

test('PG · 样例 BUG-03 遭驳回后无可运行的原修复人，管理人交回后原编号继续第二轮', local, async t => {
  const { act, view, command, pm } = await scenario(t, { sample: true })
  const bug = (await view()).data.bugs.find(b => b.id === 'BUG-03')
  const rejected = await act('bug.retest', { ...ref(bug), pass: false, verdict: '隐藏列仍然可见' })
  const { data, user } = await view()
  assert.equal(mayReturnBug(rejected, user.role, user.name, data.members, undefined, {
    agents: data.agents, hasRepairRun: false, now: Date.now(),
  }), true)
  await command('bug.claim', ref(rejected), pm, 409)
  const returned = await act('bug.handoff', reassign(rejected))
  const claimed = await act('bug.claim', ref(returned))
  const fixed = await act('bug.fix', { ...ref(claimed), fix: '修正字段映射', code: 'fields', build: 'fields-2' })
  assert.equal(fixed.id, 'BUG-03')
  assert.equal(fixed.round, 2)
  assert.deepEqual(fixed.rounds[0], rejected.rounds[0])
  assert.equal(fixed.task, bug.task)
  assert.equal(fixed.req, bug.req)
  assert.equal((await view()).data.handoffs[0].fromOwner, '前端助手')
})

test('PG · 单项目角色收窄、停用、替补修复与发布签收按账号和修订回读', local, async t => {
  const {act,command,view,newUser,call,pm,project,db,base} = await scenario(t)
  const first = await newUser('first-dev','原开发','dev')
  const next = await newUser('next-dev','接续开发','dev')
  const qa = await newUser('test-qa','验收成员','qa')
  const {user:original} = await view(first)
  const {user:replacement} = await view(next)
  const {user:tester} = await view(qa)
  const manage = async input => (await call('/admin',input,pm)).json
  const {id:profileId} = await manage({action:'profile',base:'dev',name:'受限开发',permissions:['develop','skill','proposal']})
  await manage({action:'access',id:original.id,projectId:project,previous:{role:'dev',profileId:null},next:{role:'dev',profileId,profileRevision:1}})
  const skill = await act('skill.create',{name:'字段核对',slug:'field-check',type:'测试',scope:'项目',desc:'核对字段权限'})
  const install = await act('skill.install',approval(skill),first,200,'install-before-change')
  const proposal = await act('proposal.create',idea,first)
  const {req} = await act('proposal.adopt',ref(proposal))
  const current = async () => (await view()).data.requirements.find(r=>r.id===req)
  const v = await act('version.create',{...plan,signers:[tester.name]})
  const scheduled = await act('requirement.schedule',{...ref(await current()),version:v.name})
  const task = await act('task.create',{req,revision:scheduled.revision,title:'列范围',end:'前端'})
  const reserved = await act('bug.create',{...report,task:task.id,owner:original.name})
  const mine = await act('bug.claim',ref(reserved),first)
  await manage({action:'profile',base:'dev',name:'受限开发',permissions:['discuss'],id:profileId,revision:1})
  const before = await view(first)
  assert.deepEqual(before.user.permissions,['discuss'])
  await command('bug.create',{...report,owner:original.name},pm,400)
  await command('bug.fix',{...ref(mine),fix:'旧权限提交'},first,403)
  await command('proposal.create',idea,first,403)
  await command('skill.install',approval(skill),first,403)
  await command('skill.check',{id:install.id},first,403)
  assert.equal((await call(base+'/operations/install-before-change',undefined,first,403)).json.code,'RECEIPT_EXPIRED')
  assert.equal((await act('bug.list',{state:'待我处理'},first)).total,0)
  assert.equal((await view()).revision,before.revision)
  await act('skill.revoke',ref(install),first)
  const released = await act('bug.handoff',reassign(mine))
  const claimed = await act('bug.claim',ref(released),next)
  const fixed = await act('bug.fix',{...ref(claimed),fix:'按当前权限清理输出',code:'patch-1',build:'candidate-1',evidence:'列范围核对'},next)
  await act('bug.retest',{...ref(fixed),pass:true,verdict:'只含授权列',round:1,build:fixed.build},qa)
  const started = await act('task.claim',ref(task),next)
  const delivery = await act('task.deliver',{...ref(started),code:'patch-1',build:'candidate-1',evidence:'完成导出核对'},next)
  await act('task.verify',{...ref(delivery),pass:true,evidence:'列范围回归'},qa)
  await act('requirement.accept',ref(await current()))
  const signed = await act('version.confirm',{...ref(v),noteRevision:v.noteRevision},qa)
  const gate = () => act('version.check',{id:v.id})
  const ready = await gate()
  assert.ok(ready.ready)
  const publish = {...ref(signed),scopeRevision:ready.scopeRevision,rollbackChecked:true,published:true,build:'readback-1'}
  await manage({action:'account',id:tester.id,revision:1,change:'disable'})
  await command('version.create',{...plan,name:'2.5',signers:[tester.name]},pm,400)
  assert.equal((await gate()).checks.find(x=>x.key==='confirmations').ok,false)
  await command('version.release',publish,pm,409)
  await command('version.confirm',{...ref(signed),noteRevision:signed.noteRevision},pm,403)
  await manage({action:'account',id:tester.id,revision:2,change:'enable'})
  assert.ok((await gate()).ready)
  const saved = await act('version.release',publish)
  const {rows:[{state}]} = await db.query('SELECT state FROM df_project WHERE id=$1',[project])
  assert.equal(state.installs[0].state,'已撤销')
  assert.equal(state.proposals[0].req,req)
  assert.equal(state.handoffs[0].fromOwnerId,original.id)
  assert.equal(state.handoffs[0].workId,reserved.id)
  assert.equal(state.handoffs[0].evidence,reassign(mine).evidence)
  assert.equal(state.releases.length,1)
  assert.deepEqual(state.releases[0],saved)
  assert.equal(saved.bugs[0].fix.byId,replacement.id)
  assert.equal(saved.bugs[0].fix.testerId,tester.id)
  assert.equal(saved.confirmations[0].byId,tester.id)
  assert.equal(saved.confirmations[0].noteRevision,v.noteRevision)
  assert.equal(saved.details[0].tasks[0].delivery.build,'candidate-1')
  assert.deepEqual((await view(next)).data.releases[0],saved)
})

test('PG · Skill 指派同时核对维护和委托权限，verify 不能代替独立复测身份', local, async t => {
  const {act,command,view,newUser,call,pm,project,grant} = await scenario(t)
  const owner = await newUser('restricted-pm','受限产品负责人','pm')
  const {user} = await view(owner)
  const account = {action:'profile',base:'pm',name:'临时产品评审'}
  const update = async payload => (await call('/admin',payload,pm)).json
  const {id} = await update({...account,permissions:['author']})
  await update({action:'access',id:user.id,projectId:project,previous:{role:'pm',profileId:null},next:{role:'pm',profileId:id,profileRevision:1}})
  const {agent} = await grant('受托开发者',['develop'])
  const skill = await act('skill.create',{name:'导出比对',slug:'compare-local',type:'测试',desc:'比对列顺序'},owner)
  const request = {...approval(skill),agentId:agent.id}
  const denied = async () => assert.equal((await command('skill.grant',request,owner,403)).code,'ROLE_PERMISSION')
  await denied()
  await update({...account,id,revision:1,permissions:['delegate']})
  await denied()
  assert.equal((await view()).data.installs.length,0)
  await update({...account,id,revision:2,permissions:['author','delegate','verify']})
  const install = await act('skill.grant',request,owner)
  assert.equal(install.grantedById,user.id)
  assert.equal(install.userId,agent.id)
  const bug = await act('bug.create',report)
  const claimed = await act('bug.claim',ref(bug))
  const fixed = await act('bug.fix',{...ref(claimed),fix:'已按名单核对'})
  const recheck = await command('bug.retest',{...ref(fixed),pass:true,verdict:'本人非报告人和测试人员'},owner,403)
  assert.equal(recheck.code,'FORBIDDEN')
  assert.equal((await view()).data.bugs[0].state,'待复测')
})
