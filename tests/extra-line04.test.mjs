import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fixture, ref } from './fixture.mjs'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '只使用 DevFlow 本机临时 schema' : false }
const proposal = { title: '导出可见列', desc: '保留当前显示范围' }

async function scenario(t) {
  const env = await fixture(t)
  const { rows: [pg] } = await env.db.query("SELECT current_schema() AS schema, current_setting('server_version_num') AS version")
  assert.match(pg.schema, /^t_[0-9a-f]{32}$/)
  assert.match(pg.version, /^17[0-9]{4}$/)
  t.diagnostic('PG ' + pg.version + ' · ' + pg.schema)
  return {
    ...env,
    async stored() {
      return (await env.db.query('SELECT state FROM df_project WHERE id=$1', [env.project])).rows[0].state
    },
  }
}

test('PG · 提案导入内容去重时仍保留两个来源编号，重复回执和冲突不产生第二份原文', local, async t => {
  const { act, command, newUser, call, pm, base, stored } = await scenario(t)
  const author = await newUser('source-author', '两处反馈的录入人', 'member')
  const files = sourceId => {
    const items = [{ ...proposal, externalId: 'initial-item' }]
    return { name: '导出反馈.json', period: '7', sourceId, items, content: JSON.stringify({ period: '7', items }) }
  }
  const a = files('feedback-a'), b = files('feedback-b')
  const [first, second] = await Promise.all([
    command('proposal.import', a, author, 200, 'import-source-a'),
    command('proposal.import', b, author, 200, 'import-source-b'),
  ])
  assert.equal(first.result.file.id, second.result.file.id)
  assert.equal([first, second].filter(x => x.result.duplicate).length, 1)
  assert.deepEqual((await call(base + '/operations/import-source-b', undefined, author)).json, second)
  assert.deepEqual(await command('proposal.import', b, author, 200, 'import-source-b'), second)
  const before = await stored()
  const renamed = { ...b, name: '归档副本.json' }
  assert.equal((await act('proposal.import', renamed, author)).file.id, first.result.file.id)
  for (const entry of [a, b]) {
    const items = [{ ...proposal, title: '不同的来源内容' }]
    const bad = { ...entry, items, content: JSON.stringify({ period: '7', items }) }
    const result = await command('proposal.import', bad, pm, 409)
    assert.equal(result.code, 'STATE_CONFLICT')
  }
  const after = await stored()
  assert.deepEqual(after.files, before.files)
  assert.equal(after.files.length, 1)
  assert.equal(after.files[0].content, a.content)
  assert.equal(after.proposals.length, 1)
  assert.deepEqual(after.files[0].itemIds, [after.proposals[0].id])
  assert.deepEqual(new Set([after.files[0].sourceId, ...after.files[0].sourceAliases]), new Set([a.sourceId, b.sourceId]))
  assert.equal(after.events.filter(e => e.type === 'proposal.import').length, 1)
  assert.equal(after.events.filter(e => e.type === 'proposal.importAlias').length, 1)
  assert.deepEqual(after.events, before.events)
})

const plan = { name: '2.4.0', date: '2030-01-01', note: '按候选构建核对交付、签收和回退' }
const delivery = { code: 'export-columns', build: 'export-candidate-1', evidence: '核对导出列及顺序' }

const manage = async (env, payload, status = 200) => (await env.call('/admin', payload, env.pm, status)).json
const account = (env, id, revision, change) => manage(env, { action: 'account', id, revision, change })

test('PG · 停用或收窄开发权限后版本增员不把现有任务计为可继续', local, async t => {
  const env = await scenario(t)
  const { act, command, view, newUser, pm, stored } = env
  const dev = await newUser('preview-current', '预演原研发', 'dev')
  const next = await newUser('preview-next', '预演接续研发', 'dev')
  const { user } = await view(dev)
  const v = await act('version.create', plan)
  const req = await act('requirement.create', { title: '按范围导出', version: v.name })
  const task = await act('task.create', { req: req.id, revision: req.revision, title: '核对列权限', end: '后端', owner: user.name })
  const simulate = async () => (await act('version.preview', { id: v.id, addExecutors: [user.name, '预演接续研发'] })).capacity
  assert.equal(task.state, '进行中')
  assert.equal((await simulate()).before, 1)
  await account(env, user.id, 1, 'disable')
  await command('task.deliver', { ...ref(task), ...delivery }, dev, 401)
  const saved = await stored()
  const disabled = await simulate()
  assert.equal(disabled.before, 0)
  assert.equal(disabled.after, 0)
  assert.deepEqual(disabled.assignments, [])
  assert.match(disabled.blocked.find(b => b.task === task.id)?.reason, /停用/)
  assert.equal(disabled.excluded.find(x => x.name === user.name)?.reason, '成员已停用')
  assert.deepEqual(await stored(), saved)
  await account(env, user.id, 2, 'enable')
  assert.equal((await simulate()).before, 1)
  const profile = await manage(env, { action: 'profile', base: 'dev', name: '观察研发进度', permissions: ['discuss'] })
  await manage(env, { action: 'access', id: user.id, projectId: env.project, previous: { role: 'dev', profileId: null },
    next: { role: 'dev', profileId: profile.id, profileRevision: 1 } })
  const restricted = await simulate()
  assert.equal(restricted.before, 0)
  assert.match(restricted.blocked.find(b => b.task === task.id)?.reason, /权限/)
  assert.deepEqual(restricted.assignments, [])
  const handoff = { ...ref(task), checked: true, reason: '职责已转移', summary: '保留原任务编号', next: '核对导出项' }
  const returned = await act('task.handoff', handoff, pm)
  assert.equal(returned.id, task.id)
  const available = await simulate()
  assert.deepEqual(available.assignments, [{ name: '预演接续研发', task: task.id, req: req.id, action: '开发' }])
  assert.equal((await act('task.claim', ref(returned), next)).owner, '预演接续研发')
})

test('PG · 整条需求等待决定时，预演扣除已领取和待领任务，普通提问仍可并行', local, async t => {
  const { act, command, newUser, stored } = await scenario(t)
  const dev = await newUser('preview-assigned', '已有执行人', 'dev')
  const other = await newUser('preview-idle', '候选执行人', 'dev')
  const v = await act('version.create', plan)
  const req = await act('requirement.create', { title: '导出列顺序', version: v.name })
  const scope = async () => ({ req: req.id, revision: (await stored()).requirements.find(r => r.id === req.id).revision })
  const active = await act('task.create', { ...await scope(), title: '读取可见列', end: '后端', owner: '已有执行人' })
  const idle = await act('task.create', { ...await scope(), title: '显示选择顺序', end: '前端' })
  const simulate = async () => (await act('version.preview', { id: v.id, addExecutors: ['候选执行人'] })).capacity
  await act('decision.create', { ...await scope(), title: '是否补充说明？', informational: true })
  const available = await simulate()
  assert.equal(available.before, 1)
  assert.equal(available.after, 2)
  assert.deepEqual(available.assignments.map(a => a.task), [idle.id])
  const waiting = await act('decision.create', { ...await scope(), title: '整条需求的列顺序按哪套规则？' })
  assert.equal((await command('task.deliver', { ...ref(active), ...delivery }, dev, 409)).code, 'BLOCKED')
  assert.equal((await command('task.claim', ref(idle), other, 409)).code, 'BLOCKED')
  const snapshot = await stored()
  const paused = await simulate()
  assert.equal(paused.before, 0)
  assert.equal(paused.after, 0)
  assert.deepEqual(paused.assignments, [])
  assert.deepEqual(paused.blocked.map(x => x.task), [active.id, idle.id])
  assert.ok(paused.blocked.every(x => x.reason === '等待产品决定'))
  assert.deepEqual(await stored(), snapshot)
  await act('decision.resolve', { ...ref(waiting), answer: '以页面显示顺序为准' })
  assert.deepEqual(await simulate(), available)
  assert.equal((await act('task.claim', ref(idle), other)).owner, '候选执行人')
  assert.equal((await act('task.deliver', { ...ref(active), ...delivery }, dev)).build, delivery.build)
})

test('PG · 提案批量回报本人、旧修订、拒绝及并发采纳，原回执读取不跨项目', local, async t => {
  const env = await scenario(t)
  const { act, command, view, newUser, call, base, pm, stored } = env
  const author = await newUser('batch-author', '建议贡献者', 'member')
  const reviewer = await newUser('batch-reviewer', '提案评审人', 'pm')
  const { user } = await view(reviewer)
  const own = await act('proposal.create', proposal, reviewer)
  const rejected = await act('proposal.create', { ...proposal, title: '请求未获采用' }, author)
  const stale = await act('proposal.create', { ...proposal, title: '待补充调研' }, author)
  const accept = await act('proposal.create', { ...proposal, title: '待采纳的导出建议' }, author)
  const investigated = await act('proposal.research', { ...ref(stale), reason: '先核对样本' }, reviewer)
  await command('proposal.reject', { ...ref(rejected), reason: '重复场景' }, author, 403)
  await command('proposal.reject', { ...ref(rejected), reason: '  ' }, reviewer, 400)
  await command('proposal.adopt', ref(own), reviewer, 403)
  const payload = { action: 'reject', reason: '已有满足需求的路径', items: [ref(own), ref(stale), ref(rejected)] }
  const batch = await command('proposal.batch', payload, reviewer, 200, 'proposal-batch-review')
  assert.deepEqual(batch.result.results.map(x => [x.id, x.ok, x.code ?? '']), [
    [own.id, false, 'FORBIDDEN'], [stale.id, false, 'REVISION_CONFLICT'], [rejected.id, true, ''],
  ])
  assert.equal(batch.result.results.at(-1).result.state, '未采纳')
  await command('proposal.adopt', ref(batch.result.results.at(-1).result), reviewer, 409)
  const [one, two] = await Promise.all([reviewer, pm].map(headers => act('proposal.adopt', { ...ref(accept), ends: ['后端'] }, headers)))
  assert.equal(one.req, two.req)
  await command('proposal.reject', { ...ref(one), reason: '试图撤销已有采纳' }, reviewer, 409)
  assert.deepEqual((await call(base + '/operations/proposal-batch-review', undefined, reviewer)).json, batch)
  await call(base + '/operations/proposal-batch-review', undefined, author, 404)
  await command('proposal.batch', { ...payload, reason: '换了依据' }, reviewer, 409, 'proposal-batch-review')
  const other = (await call('/projects', { name: '独立二次核查项目', prefix: 'REVIEW' }, pm)).json
  const external = '/projects/' + other.id
  await call(external + '/commands', { type: 'proposal.adopt', payload: ref(own), operationId: 'foreign-proposal' }, pm, 404)
  await call(external + '/operations/proposal-batch-review', undefined, pm, 404)
  const after = await stored()
  assert.equal(after.requirements.filter(r => r.source === accept.id).length, 1)
  assert.deepEqual(after.proposals.find(p => p.id === accept.id), one)
  assert.equal(after.requirements.find(r => r.id === one.req).version, '')
  assert.equal(after.proposals.find(p => p.id === own.id).state, '待审核')
  assert.deepEqual(after.proposals.find(p => p.id === stale.id), investigated)
  assert.equal(after.proposals.find(p => p.id === rejected.id).history.at(-1).byId, user.id)
  assert.equal(after.events.filter(e => e.type === 'proposal.adopt').length, 1)
})

const report = { title: '隐藏列进入导出', desc: '隐藏后再导出该列表', expect: '只导出有权限的列', block: true }
const handoff = { checked: true, reason: '切换修复人', summary: '保留原轮次和错误样本', next: '修复隐藏列并复测', evidence: '列权限验收项' }

test('PG · 缺陷跨角色领取、挂起、交接、旧构建拒收与并发复测留存原轮次', local, async t => {
  const env = await scenario(t)
  const { act, command, view, newUser, call, pm, base, stored } = env
  const first = await newUser('fix-first', '缺陷原修复人', 'dev')
  const second = await newUser('fix-next', '缺陷替补修复人', 'dev')
  const qa = await newUser('fix-qa', '缺陷独立复测人', 'qa')
  const reporter = await newUser('fix-reporter', '缺陷报告人', 'member')
  const [{ user: original }, { user: replacement }, { user: tester }] = await Promise.all([first, second, qa].map(view))
  const v = await act('version.create', plan)
  const alt = await act('version.create', { ...plan, name: '2.4.1' })
  const req = await act('requirement.create', { title: '导出安全范围', version: v.name })
  const unrelated = await act('requirement.create', { title: '独立页面范围', version: alt.name })
  const task = await act('task.create', { req: req.id, revision: req.revision, title: '检查字段', end: '后端' })
  const check = async version => (await act('version.check', { id: version.id })).checks.find(c => c.key === 'bugs')
  await command('bug.create', { ...report, req: unrelated.id, task: task.id }, reporter, 400)
  const open = await act('bug.create', { ...report, task: task.id }, reporter)
  assert.equal(open.req, req.id)
  const claim = await act('bug.claim', ref(open), first)
  await command('bug.claim', ref(open), second, 409)
  const paused = await act('bug.suspend', { ...ref(claim), reason: '等待补充现场' }, qa)
  assert.deepEqual((await check(v)).ids, [open.id])
  assert.equal((await check(alt)).ok, true)
  await command('bug.fix', { ...ref(paused), fix: '绕过挂起' }, first, 409)
  const resumed = await act('bug.resume', ref(paused), qa)
  const fixed = await act('bug.fix', { ...ref(resumed), fix: '已核对首轮', code: 'bug-fix-1', build: 'bug-candidate-1' }, first)
  const test = { pass: false, build: fixed.build, round: fixed.round, verdict: '第二页仍有隐藏字段' }
  await command('bug.retest', { ...ref(fixed), ...test }, first, 403)
  const returned = await act('bug.retest', { ...ref(fixed), ...test }, reporter)
  await account(env, original.id, 1, 'disable')
  await command('bug.fix', { ...ref(returned), fix: '从停用前会话继续' }, first, 401)
  await command('bug.handoff', { ...ref(returned), ...handoff, checked: false }, pm, 400)
  const queued = await act('bug.handoff', { ...ref(returned), ...handoff })
  const claimed = await act('bug.claim', ref(queued), second)
  const next = await act('bug.fix', { ...ref(claimed), fix: '第二页按相同权限过滤', code: 'bug-fix-2', build: 'bug-candidate-2' }, second)
  await command('bug.retest', { ...ref(next), ...test }, qa, 409)
  assert.equal((await act('bug.list', { state: '待我处理' }, qa)).total, 1)
  const current = { ...ref(next), pass: true, build: next.build, round: next.round, verdict: '两页均无隐藏列' }
  const [firstReceipt, repeat] = await Promise.all([1, 2].map(() => command('bug.retest', current, qa, 200, 'retest-second-round')))
  assert.deepEqual(repeat, firstReceipt)
  await command('bug.retest', current, qa, 409)
  assert.deepEqual((await call(base + '/operations/retest-second-round', undefined, qa)).json, firstReceipt)
  assert.equal((await check(v)).ok, true)
  const after = await stored()
  const settled = after.bugs.find(b => b.id === open.id)
  assert.equal(settled.state, '已关闭')
  assert.equal(settled.task, task.id)
  assert.equal(settled.block, true)
  assert.deepEqual(settled.rounds[0], returned.rounds[0])
  assert.deepEqual(settled.rounds.map(r => [r.round, r.byId, r.pass]), [[1, original.id, false], [2, replacement.id, true]])
  assert.equal(settled.rounds[1].testerId, tester.id)
  assert.equal(after.handoffs[0].fromOwnerId, original.id)
  assert.equal(after.handoffs[0].workId, open.id)
  assert.equal(after.handoffs[0].evidence, handoff.evidence)
})

test('PG · 发布签收按人和修订失效，多构建登记、反查与只读回退预演保留独立证据', local, async t => {
  const env = await scenario(t)
  const { act, command, newUser, view, call, base, pm, stored } = env
  const dev = await newUser('ship-dev', '发布候选研发', 'dev')
  const password = randomUUID()
  await call(base + '/members', { username: 'ship-qa', password, name: '发布指定签收', role: 'qa' }, pm)
  let qa = await env.login('ship-qa', password)
  const publisher = await newUser('ship-release', '登记负责人', 'release')
  const { user: signer } = await view(qa)
  const { user: releaseOwner } = await view(publisher)
  const v = await act('version.create', { ...plan, state: '草拟', signers: [signer.name] })
  const sign = (version, who = qa, status = 200) => act('version.confirm', { ...ref(version), noteRevision: version.noteRevision }, who, status)
  await sign(v, qa, 409)
  const started = await act('version.transition', { ...ref(v), state: '进行中' })
  await sign(started, publisher, 403)
  const signed = await sign(started)
  const revised = await act('version.notes', { ...ref(signed), note: '本次按已签收构建和独立测试证据登记' }, publisher)
  await act('version.confirm', { ...ref(revised), noteRevision: signed.noteRevision }, qa, 409)
  const current = await sign(revised)
  const proposalRow = await act('proposal.create', proposal, dev)
  const adopted = await act('proposal.adopt', { ...ref(proposalRow), baseline: 1, target: 0, guardrail: '越权导出为零' })
  async function prepare(req) {
    const task = await act('task.create', { req: req.id, revision: req.revision, title: '核对导出范围', end: '后端' })
    const claimed = await act('task.claim', ref(task), dev)
    const ready = await act('task.deliver', { ...ref(claimed), ...delivery }, dev)
    await act('task.verify', { ...ref(ready), build: ready.build, round: ready.round, pass: true, evidence: '独立核对请求结果' }, qa)
    const latest = (await view()).data.requirements.find(x => x.id === req.id)
    await act('requirement.accept', ref(latest))
    return task
  }
  const req = (await view()).data.requirements.find(x => x.id === adopted.req)
  const task = await prepare(await act('requirement.schedule', { ...ref(req), version: v.name }))
  const gate = () => act('version.check', { id: v.id })
  const request = async (version, build, extras = {}) => {
    const check = await gate()
    return { ...ref(version), build, scopeRevision: check.scopeRevision, requirements: check.requirements,
      noteRevision: version.noteRevision, rollbackChecked: true, published: true, ...extras }
  }
  assert.equal((await gate()).ready, true)
  const oldCheck = await request(current, 'prod-export-1')
  const blocker = await act('bug.create', { ...report, task: task.id }, dev)
  await command('version.release', oldCheck, publisher, 409)
  await act('bug.cancel', { ...ref(blocker), reason: '已核对，重复记录不影响新构建' }, qa)
  await command('version.release', oldCheck, publisher, 409)
  const firstRequest = await request(current, 'prod-export-1', {
    flags: '仅内测', migration: '向前兼容字段', rollbackEvidence: '原构建可读当前字段',
  })
  await command('version.release', { ...firstRequest, rollbackChecked: false }, publisher, 400)
  await command('version.release', { ...firstRequest, published: false }, publisher, 400)
  await command('version.release', firstRequest, dev, 403)
  await account(env, signer.id, 1, 'disable')
  await command('version.confirm', { ...ref(current), noteRevision: current.noteRevision }, qa, 401)
  assert.equal((await gate()).checks.find(x => x.key === 'confirmations').ok, false)
  await command('version.release', firstRequest, publisher, 409)
  await account(env, signer.id, 2, 'enable')
  qa = await env.login('ship-qa', password)
  assert.equal((await gate()).ready, true)
  const [original, same] = await Promise.all([1, 2].map(() => command('version.release', firstRequest, publisher, 200, 'publish-first-build')))
  assert.deepEqual(original, same)
  assert.deepEqual((await call(base + '/operations/publish-first-build', undefined, publisher)).json, original)
  const first = original.result
  assert.equal(first.byId, releaseOwner.id)
  assert.equal(first.confirmations[0].byId, signer.id)
  assert.equal(first.confirmations[0].noteRevision, revised.noteRevision)
  const latestVersion = async () => (await view()).data.versions.find(row => row.id === v.id)
  const reopened = await act('version.transition', { ...ref(await latestVersion()), state: '待发布', reason: '准备新增范围' }, publisher)
  assert.deepEqual(reopened.confirmations, [])
  assert.equal((await gate()).ready, false)
  const newReq = await act('requirement.create', { title: '导出格式的额外范围', version: v.name })
  await prepare(newReq)
  const fresh = await sign(reopened)
  const second = await act('version.release', await request(fresh, 'prod-export-2', {
    flags: '全部启用', migration: '保持原字段', rollbackEvidence: '保留旧构建和开关', visibleAt: '2025-12-22T10:00:00Z',
  }), publisher)
  assert.equal(second.previousRelease, first.id)
  assert.deepEqual(new Set(second.requirements), new Set([req.id, newReq.id]))
  const archived = await act('version.check', { id: v.id, releaseId: first.id })
  assert.deepEqual(archived.checks, first.checks)
  assert.equal(archived.ready, false)
  const matches = (await act('version.lookup', { code: delivery.code })).matches.filter(item => item.task === task.id)
  assert.deepEqual(new Set(matches.map(item => item.release)), new Set([first.id, second.id]))
  const before = await stored()
  const preview = await act('version.preview', { id: v.id, rollback: first.id }, publisher)
  assert.equal(preview.rollback.id, first.id)
  assert.deepEqual(preview.rollback.removed, [newReq.id])
  assert.equal(preview.comparison.find(row => row.key === 'flags').after, '仅内测')
  assert.deepEqual(await stored(), before)
  const toReview = before.proposals.find(row => row.id === proposalRow.id)
  const observed = await act('proposal.review', { ...ref(toReview), releaseId: second.id, result: '尚未测量保护指标',
    actual: 0, evidence: '主指标样本一份', decision: '继续观察' })
  assert.equal(observed.reviews.at(-1).assessment, '证据不足')
  assert.equal(observed.reviews.at(-1).actual, 0)
  assert.equal(observed.reviews.at(-1).release, second.id)
  const after = await stored()
  assert.deepEqual(after.releases.find(row => row.id === first.id), first)
  assert.deepEqual(after.releases.find(row => row.id === second.id), second)
  assert.equal(after.proposals.find(row => row.id === toReview.id).release, first.id)
})

const approval = skill => ({ ...ref(skill), version: skill.version, permissions: skill.permissions })

test('PG · Skill 安装限项目和账号，撤销、下架、版本回退和重复回执逐次复核', local, async t => {
  const env = await scenario(t)
  const { act, command, newUser, view, call, base, pm, stored } = env
  const maintainer = await newUser('skill-owner', '技能维护者', 'dev')
  const user = await newUser('skill-consumer', '技能使用者', 'dev')
  const stranger = await newUser('skill-stranger', '其他开发者', 'dev')
  const { user: consumer } = await view(user)
  const s = await act('skill.create', { name: '核对输出列', slug: 'review-columns', desc: '核对范围及顺序', type: '测试', permissions: ['查看任务'] }, maintainer)
  const raw = approval(s)
  await command('skill.install', { ...raw, userId: consumer.id }, stranger, 403)
  await command('skill.install', { ...raw, permissions: [] }, user, 409)
  const installed = await command('skill.install', { ...raw, maxUses: 2 }, user, 200, 'skill-original-install')
  const old = installed.result
  await command('skill.check', { id: old.id }, stranger, 403)
  await command('skill.revoke', ref(old), stranger, 403)
  const other = (await call('/projects', { name: '隔离技能项目', prefix: 'SKQA' }, pm)).json
  await call('/projects/' + other.id + '/commands', { type: 'skill.check', payload: { id: old.id }, operationId: 'check-other-skill' }, pm, 404)
  assert.deepEqual(await act('skill.check', { id: old.id, permission: '查看任务' }, user), old)
  await command('skill.check', { id: old.id, permission: '管理权限' }, user, 403)
  const v = await act('version.create', plan)
  const r = await act('requirement.create', { title: '真实记录技能用途', version: v.name })
  const task = await act('task.create', { req: r.id, revision: r.revision, title: '核对导出结果', end: '后端', owner: consumer.name })
  const use = { ...ref(old), task: task.id, cost: 0, costUnit: '元', permission: '查看任务' }
  const [one, duplicate] = await Promise.all([1, 2].map(() => command('skill.use', use, user, 200, 'skill-usage')))
  assert.deepEqual(duplicate, one)
  await command('skill.use', use, user, 409)
  assert.equal(one.result.uses.length, 1)
  assert.equal(one.result.uses[0].cost, 0)
  const revoked = await act('skill.revoke', ref(one.result), user)
  assert.equal(revoked.state, '已撤销')
  await command('skill.check', { id: old.id }, user, 403)
  await command('skill.use', { ...ref(revoked), task: task.id }, user, 403)
  assert.deepEqual((await call(base + '/operations/skill-original-install', undefined, user)).json, installed)
  // An old receipt is evidence only. It cannot reactivate the installation.
  assert.equal((await view()).data.installs.find(i => i.id === old.id).state, '已撤销')
  const renewed = await act('skill.install', raw, user)
  assert.notEqual(renewed.id, old.id)
  await command('skill.use', { ...ref(renewed), task: task.id }, user, 409)
  const agent = await env.grant('受托核对端', ['develop'])
  await command('skill.grant', { ...raw, agentId: agent.agent.id }, maintainer, 403)
  const grant = await act('skill.grant', { ...raw, agentId: agent.agent.id })
  assert.equal(grant.userId, agent.agent.id)
  await call(base + '/agents/' + agent.agent.id, undefined, pm, 200, 'DELETE')
  await command('skill.grant', { ...raw, agentId: agent.agent.id }, pm, 403)
  const upgraded = await act('skill.update', { ...ref(s), version: '1.1.0', permissions: ['查看任务', '查看复测记录'] }, maintainer)
  await command('skill.check', { id: renewed.id }, user, 403)
  await command('skill.install', raw, user, 409)
  const current = await act('skill.install', approval(upgraded), user)
  const unpublished = await act('skill.disable', ref(upgraded), maintainer)
  await command('skill.check', { id: current.id }, user, 403)
  const enabled = await act('skill.enable', ref(unpublished), maintainer)
  await command('skill.check', { id: current.id }, user, 403)
  const restored = await act('skill.rollback', { ...ref(enabled), version: s.version }, maintainer)
  assert.deepEqual(restored.permissions, s.permissions)
  await command('skill.check', { id: renewed.id }, user, 403)
  const fresh = await act('skill.install', approval(restored), user)
  assert.deepEqual(await act('skill.check', { id: fresh.id }, user), fresh)
  const stats = await act('skill.stats', { id: s.id, version: s.version }, user)
  assert.deepEqual(stats.costs, { 元: 0 })
  assert.equal(stats.uses, 1)
  assert.equal(stats.unknownCost, 0)
  const after = await stored()
  assert.equal(after.installs.find(i => i.id === grant.id).state, '已撤销')
  assert.equal(after.installs.find(i => i.id === old.id).revokedById, consumer.id)
  assert.equal(after.installs.find(i => i.id === renewed.id).state, '需重新授权')
  assert.equal(after.installs.find(i => i.id === current.id).state, '需重新授权')
  assert.equal(after.installs.find(i => i.id === fresh.id).projectId, env.project)
  assert.equal(after.events.filter(e => e.type === 'skill.use').length, 1)
})

test('PG · 全局 Skill 跨项目只共享定义，各项目分别授权，来源升级使旧许可失效', local, async t => {
  const env = await scenario(t)
  const { act, call, view, pm, projects, db } = env
  const otherProject = projects.find(row => row.id !== env.project)
  assert.ok(otherProject)
  const published = await act('skill.create', { name: '全局核对说明', slug: 'global-review-line04', desc: '不同协作空间分别授权', type: '测试', scope: '全局', version: '1.0.0', permissions: ['查看任务'] })
  const otherBase = '/projects/' + otherProject.id
  const first = await call(otherBase + '/agents', { name: '独立项目执行端', capabilities: ['develop'], expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, pm)
  const { token, agent } = first.json
  const agentHeaders = { authorization: 'Bearer ' + token }
  const visibleVersions = async () => {
    const { data } = (await call(otherBase, undefined, agentHeaders)).json
    const definitions = data.skills.filter(s => s.id === published.id).map(s => s.version)
    assert.deepEqual(data.installs.filter(i => i.skill === published.id).map(i => i.version), definitions)
    return definitions
  }
  const currentProject = await call(otherBase, undefined, pm)
  assert.ok(currentProject.json.data.skills.some(s => s.id === published.id && s.shared))
  assert.equal(currentProject.json.data.installs.some(i => i.skill === published.id), false)
  assert.deepEqual(await visibleVersions(), [])
  const granted = (await call(otherBase + '/commands', { type: 'skill.grant', payload: {
    ...approval(published), agentId: agent.id,
  }, operationId: 'global-other-grant' }, pm)).json.result
  assert.equal(granted.projectId, otherProject.id)
  assert.equal(granted.userId, agent.id)
  assert.deepEqual(await visibleVersions(), ['1.0.0'])
  assert.equal((await view()).data.installs.some(i => i.skill === published.id), false)
  const updated = await act('skill.update', { ...ref(published), version: '1.1.0', desc: '分别重新核对新版', permissions: ['查看任务', '查看发布记录'] })
  assert.equal(updated.version, '1.1.0')
  const after = await call(otherBase, undefined, pm)
  assert.equal(after.json.data.skills.find(s => s.id === published.id).version, '1.1.0')
  assert.equal(after.json.data.installs.find(i => i.id === granted.id).state, '需重新授权')
  assert.deepEqual(await visibleVersions(), [])
  await call(otherBase + '/commands', { type: 'skill.grant', payload: {
    ...approval(published), agentId: agent.id,
  }, operationId: 'global-old-version' }, pm, 409)
  const renewed = (await call(otherBase + '/commands', { type: 'skill.grant', payload: {
    ...approval(updated), agentId: agent.id,
  }, operationId: 'global-other-renew' }, pm)).json.result
  assert.notEqual(renewed.id, granted.id)
  assert.equal(renewed.projectId, otherProject.id)
  assert.deepEqual(await visibleVersions(), ['1.1.0'])
  assert.equal((await call(otherBase, undefined, pm)).json.data.installs.find(i => i.id === granted.id).version, '1.0.0')
  assert.equal((await call(otherBase, undefined, pm)).json.data.installs.find(i => i.id === renewed.id).version, '1.1.0')
  assert.equal((await view()).data.installs.some(i => i.skill === published.id), false)
  const rolledBack = await act('skill.rollback', { ...ref(updated), version: published.version })
  assert.equal(rolledBack.version, '1.0.0')
  assert.deepEqual(await visibleVersions(), [])
  const history = (await call(otherBase, undefined, pm)).json.data.installs.filter(i => i.skill === published.id)
  assert.deepEqual(history.map(i => [i.version, i.state]), [['1.1.0', '需重新授权'], ['1.0.0', '需重新授权']])
  const registries = await db.query('SELECT count(*) AS n FROM df_global_skill WHERE skill_id=$1', [published.id])
  assert.equal(Number(registries.rows[0].n), 1)
})

test('PG · 自定义 PM 的 Skill Agent 授权必须同时拥有维护和委托权', local, async t => {
  const env = await scenario(t)
  const { act, call, command, newUser, view, pm, base, project } = env
  const manager = await newUser('custom-skill-manager', '受限 Skill 管理员', 'pm')
  const { user } = await view(manager)
  const createProfile = async permissions => (await call('/admin', {
    action: 'profile', base: 'pm', name: 'Skill 受限维护', permissions,
  }, pm)).json.id
  const profile = await createProfile(['author'])
  await call('/admin', {
    action: 'access', id: user.id, projectId: project,
    previous: { role: 'pm', profileId: null }, next: { role: 'pm', profileId: profile, profileRevision: 1 },
  }, pm)
  const skill = await act('skill.create', { name: '细分授权核对', slug: 'custom-grant-line04', desc: '需要分别具备维护与委托权', type: '测试', permissions: ['查看任务'] })
  const issued = await call(base + '/agents', { name: '自定义角色 Agent', capabilities: ['develop'], expiresAt: new Date(Date.now() + 3_600_000).toISOString() }, pm)
  const payload = { ...approval(skill), agentId: issued.json.agent.id }
  assert.equal((await command('skill.grant', payload, manager, 403)).code, 'ROLE_PERMISSION')
  await call('/admin', { action: 'profile', id: profile, revision: 1, base: 'pm', name: 'Skill 受限维护', permissions: ['delegate'] }, pm)
  assert.equal((await command('skill.grant', payload, manager, 403)).code, 'ROLE_PERMISSION')
  await call('/admin', { action: 'profile', id: profile, revision: 2, base: 'pm', name: 'Skill 受限维护', permissions: ['author','delegate'] }, pm)
  const grant = await act('skill.grant', payload, manager)
  assert.equal(grant.grantedById, user.id)
  assert.equal(grant.userId, issued.json.agent.id)
  assert.equal(grant.projectId, project)
  assert.equal((await view()).data.installs.filter(i => i.skill === skill.id && i.state === '已安装').length, 1)
})
