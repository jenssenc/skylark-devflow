import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import { handle as extra } from '../server/extra/index.ts'
import { handle as work } from '../server/work/index.ts'

const now = '2026-12-23T10:00:00.000Z'
const person = (role, name = role) => ({ id: 'u-' + name, name, role, kind: 'human' })
const admin = person('admin'), pm = person('pm'), qa = person('qa'), dev = person('dev')
const release = person('release'), member = person('member'), other = person('dev', '另一人')
const bot = (name, ...capabilities) => ({ ...person('agent', name), kind: 'agent', capabilities, expiresAt: '2027-01-01T00:00:00Z' })
const fixer = bot('修复助手', 'fix'), tester = bot('测试助手', 'report', 'verify')
const ref = ({ id, revision }) => ({ id, revision })
const report = { title: '导出显示隐藏列', desc: '隐藏列后导出仍可见', expect: '仅导出可见列', block: true }
const patch = { fix: '使用可见列字段集合', code: 'f10', build: 'c1', evidence: '隐藏列回归通过' }
const verdict = { pass: true, verdict: '导出 CSV 复测通过' }

function project() {
  const data = {
    ...emptyData(), members: [admin, pm, dev, other, qa, release, member, fixer, tester], nextNumber: 100,
    agents: structuredClone([fixer, tester]),
  }
  const ctx = {
    data, actor: admin, now, prefix: 'DF', projectId: 'p-1',
    emit(type, detail) { data.events.push({ type, detail }) },
    dispatch(type, payload) {
      const handle = ['requirement','task','decision'].includes(type.split('.')[0]) ? work : extra
      return handle(ctx, type, payload)
    },
  }
  function act(actor, type, payload = {}) {
    ctx.actor = actor
    return structuredClone(ctx.dispatch(type, payload))
  }
  return { data, ctx, act }
}

function fails(fn, status) {
  assert.throws(fn, err => (err.status ?? err.statusCode) === status)
}

test('缺陷按任务核对归属和重复报告，挂起不消除阻塞', () => {
  const { data, act } = project()
  data.requirements.push({ id: 'DF-1', tasks: [{ id: 'DF-2' }] }, { id: 'DF-3', tasks: [] })
  const fields = { ...report, task: 'DF-2', priority: '低', source: 'ci', key: 'export-1' }
  fails(() => act(member, 'bug.create', { ...fields, req: 'DF-3' }), 400)
  fails(() => act(member, 'bug.create', { ...fields, block: 'false' }), 400)
  fails(() => act(member, 'bug.create', { ...report, req: 'DF-99' }), 404)
  const b = act(tester, 'bug.create', { ...fields, owner: '伪造', author: '伪造', state: '已关闭' })
  assert.equal(b.author, tester.name)
  assert.equal(b.req, 'DF-1')
  assert.equal(b.owner, '')
  assert.equal(act(tester, 'bug.create', fields).id, b.id)
  assert.equal(data.bugs.length, 1)
  fails(() => act(dev, 'bug.cancel', { ...ref(b), reason: '不修' }), 403)
  const paused = act(qa, 'bug.suspend', { ...ref(b), reason: '待核对样本' })
  assert.ok(paused.block)
  assert.equal(paused.priority, '低')
  fails(() => act(dev, 'bug.claim', ref(paused)), 409)
  const resumed = act(pm, 'bug.resume', ref(paused))
  assert.equal(resumed.state, '待领取')
  const canceled = act(pm, 'bug.cancel', { ...ref(resumed), reason: '重复报告' })
  assert.equal(canceled.logs.at(-1).reason, '重复报告')
  assert.equal(canceled.state, '已撤销')
  assert.equal(act(qa, 'bug.reopen', { ...ref(canceled), reason: '发现回归' }).state, '待领取')
})

test('领取冲突、越权修复和自测签字均被拒绝，报告人可复测', () => {
  const { act, data } = project()
  const b = act(member, 'bug.create', report)
  fails(() => act(member, 'bug.claim', ref(b)), 403)
  fails(() => act(tester, 'bug.claim', ref(b)), 403)
  const mine = act(admin, 'bug.claim', ref(b))
  fails(() => act(dev, 'bug.claim', ref(b)), 409)
  fails(() => act(dev, 'bug.fix', { ...ref(mine), ...patch }), 403)
  fails(() => act(admin, 'bug.fix', { ...ref(mine), fix: ' ' }), 400)
  const fixed = act(admin, 'bug.fix', { ...ref(mine), fix: '补齐空列表用例并自测通过' })
  fails(() => act(admin, 'bug.retest', { ...ref(fixed), ...verdict }), 403)
  fails(() => act(other, 'bug.retest', { ...ref(fixed), ...verdict }), 403)
  fails(() => act(qa, 'bug.retest', { ...ref(fixed), pass: true }), 400)
  fails(() => act(qa, 'bug.retest', { ...ref(fixed), ...verdict, pass: 'false' }), 400)
  assert.equal(act(member, 'bug.retest', { ...ref(fixed), ...verdict }).state, '已关闭')
  assert.equal(data.events.length, 4)
})

test('自动返工保留原修复人、失败证据与构建，拒收过期结论', () => {
  const { act } = project()
  const b = act(qa, 'bug.create', report)
  const first = act(fixer, 'bug.claim', ref(b))
  const fixed = act(fixer, 'bug.fix', { ...ref(first), ...patch })
  const rejected = act(tester, 'bug.retest', { ...ref(fixed), pass: false, verdict: '导出顺序错误', build: 'c1', round: 1 })
  assert.equal(rejected.state, '复测驳回')
  assert.equal(rejected.owner, fixer.name)
  fails(() => act(dev, 'bug.claim', ref(rejected)), 409)
  const second = act(fixer, 'bug.claim', ref(rejected))
  const resubmitted = act(fixer, 'bug.fix', { ...ref(second), ...patch, code: 'f11', build: 'c2' })
  for (const stale of [{ round: 1 }, { build: 'c1' }, { code: 'f10' }, { revision: fixed.revision }]) {
    fails(() => act(tester, 'bug.retest', { ...ref(resubmitted), ...verdict, build: 'c2', round: 2, ...stale }), 409)
  }
  const closed = act(tester, 'bug.retest', { ...ref(resubmitted), ...verdict, build: 'c2', round: 2 })
  assert.equal(closed.state, '已关闭')
  assert.deepEqual(closed.rounds.map(r => [r.round, r.build, r.pass, r.verdict]), [[1, 'c1', false, '导出顺序错误'], [2, 'c2', true, verdict.verdict]])
  assert.equal(closed.rounds[1].tester, tester.name)
})

const idea = { title: '按当前列表导出', desc: '导出只包含当前可见且有权读取的列', source: '用户反馈', tag: '导入导出' }
const plan = { name: '1.7.0', date: '2026-12-28T18:00', note: '核对列顺序，再检查回退路径' }
const actionFor = (v, build = 'release-1') => ({ ...ref(v), build, noteRevision: v.noteRevision })
const checkRow = (gate, key) => gate.checks.find(item => item.key === key)

test('文件导入验证全量输入、去重，保留原文与跨期关联，空评估不算低', () => {
  const { data, act } = project()
  const file = { name: '反馈.json', period: 2, items: [{ ...idea, externalId: 'feed-1' }], content: '  原始反馈\n', sourceId: 'issue-2' }
  fails(() => act(member, 'proposal.import', { ...file, items: [idea, { title: '缺少说明' }] }), 400)
  assert.equal(data.proposals.length, 0)
  assert.equal(data.nextNumber, 100)
  const imported = act(member, 'proposal.import', file)
  const [row] = imported.proposals
  assert.equal(row.priority, '待评估')
  assert.equal(row.impact, '')
  assert.equal(row.cost, '')
  assert.equal(imported.file.content, file.content)
  assert.equal(imported.file.period, '2')
  assert.deepEqual(imported.file.ids, [row.id])
  assert.equal(act(member, 'proposal.import', { ...file, name: '副本.json' }).duplicate, true)
  fails(() => act(member, 'proposal.import', { ...file, content: '被修改' }), 409)
  const later = act(member, 'proposal.import', { ...file, sourceId: 'issue-3', period: 3 })
  assert.deepEqual(later.file.ids, [row.id])
  assert.equal(data.files.length, 2)
  assert.equal(data.proposals.length, 1)
  assert.equal(data.proposals[0].period, '2')
})

test('批量逐条返回权限和修订失败，重复采纳只关联原需求', () => {
  const { data, act } = project()
  const mine = act(pm, 'proposal.create', { ...idea, author: '伪造' })
  const theirs = act(member, 'proposal.create', idea)
  const third = act(qa, 'proposal.create', idea)
  const some = act(pm, 'proposal.batch', { action: 'research', items: [ref(mine), ref(theirs), { ...ref(third), revision: 9 }, { id: '无记录', revision: 1 }] })
  assert.deepEqual(some.results.map(i => i.ok), [false, true, false, false])
  assert.equal(some.results[1].result.state, '待调研')
  fails(() => act(pm, 'proposal.adopt', ref(mine)), 403)
  fails(() => act(dev, 'proposal.reject', { ...ref(third), reason: '无权限' }), 403)
  fails(() => act(pm, 'proposal.reject', ref(third)), 400)
  const rejected = act(pm, 'proposal.reject', { ...ref(third), reason: '不在当前范围' })
  assert.equal(rejected.reason, '不在当前范围')
  fails(() => act(pm, 'proposal.adopt', ref(rejected)), 409)
  const adopt = { ...ref(some.results[1].result), title: '列表导出', ends: ['前端'], version: '不可直接排期', urgent: true }
  const results = act(pm, 'proposal.batch', { action: 'adopt', items: [ref(rejected), adopt, ref(mine), adopt] }).results
  assert.deepEqual(results.map(i => i.ok), [false, true, false, true])
  assert.equal(results[1].result.req, act(admin, 'proposal.adopt', ref(theirs)).req)
  assert.equal(data.requirements.length, 1)
  const [req] = data.requirements
  assert.deepEqual([req.source, req.title, req.version, req.state, req.urgent], [theirs.id, '列表导出', '', '待评估', false])
  assert.equal(data.events.filter(e => e.type === 'proposal.adopt').length, 1)
})

test('真实成员、动作及当前有效委托是对象权限的前提', () => {
  const { data, act } = project()
  fails(() => act({ ...dev, role: 'admin' }, 'version.create', plan), 403)
  fails(() => act({ ...member, id: 'other-project' }, 'version.lookup', { code: 'x' }), 403)
  fails(() => act(fixer, 'proposal.create', idea), 403)
  fails(() => act(fixer, 'version.create', plan), 403)
  const b = act(member, 'bug.create', report)
  data.agents[0].revokedAt = now
  fails(() => act(fixer, 'bug.claim', ref(b)), 403)
  data.agents[0].revokedAt = ''
  data.agents[0].expiresAt = now
  fails(() => act(fixer, 'bug.claim', ref(b)), 403)
})

function candidate({ data, act }, count = 1, versionFields = {}) {
  let version = act(release, 'version.create', { ...plan, ...versionFields })
  const proposal = act(member, 'proposal.create', idea)
  const adopted = act(pm, 'proposal.adopt', { ...ref(proposal), baseline: 0, target: '5%', window: '两周', guardrail: '无越权' })
  const r = data.requirements.find(r => r.id === adopted.req)
  act(pm, 'requirement.schedule', { ...ref(r), version: version.name })
  for (let i = 0; i < count; i++) {
    const created = act(pm, 'task.create', { req: r.id, revision: r.revision, end: '前端', title: '可见列检查 ' + i, criteria: ['可见列', '列顺序'] })
    const task = act(dev, 'task.claim', ref(created))
    const delivered = act(dev, 'task.deliver', { ...ref(task), code: 'c7e21', build: 'web-12', evidence: '回归用例通过' })
    act(qa, 'task.verify', { ...ref(delivered), pass: true, evidence: '导出比对成功', build: 'web-12', round: 1 })
  }
  act(pm, 'requirement.accept', { ...ref(r), evidence: '逐项签收通过' })
  if (!version.signers.length) version = act(release, 'version.confirm', { ...ref(version), noteRevision: version.noteRevision })
  return { version, r, adopted, proposal }
}

test('版本号、范围、须知修订与本人签收逐项核验，不能代签', () => {
  const env = project()
  const { data, act } = env
  fails(() => act(pm, 'version.create', { ...plan, date: '2026-02-30' }), 400)
  fails(() => act(release, 'version.create', { ...plan, signers: [fixer.name] }), 400)
  const { version } = candidate(env, 1, { name: 'v1.7.0', signers: [pm.name, qa.name] })
  assert.equal(version.name, '1.7.0')
  assert.equal(version.date, '2026-12-28T10:00:00.000Z')
  fails(() => act(pm, 'version.create', plan), 409)
  const confirm = (actor, v) => act(actor, 'version.confirm', { ...ref(v), noteRevision: v.noteRevision })
  fails(() => confirm(admin, version), 403)
  const first = confirm(pm, version)
  assert.equal(act(member, 'version.check', ref(first)).ready, false)
  const both = confirm(qa, first)
  assert.equal(act(member, 'version.check', ref(both)).ready, true)
  fails(() => act(pm, 'version.notes', { ...ref(both), note: '无权改' }), 403)
  const updated = act(release, 'version.notes', { ...ref(both), note: '更新回退说明' })
  assert.deepEqual(updated.confirmations, [])
  assert.equal(updated.noteHistory[0].confirmations.length, 2)
  fails(() => act(pm, 'version.confirm', { ...ref(updated), noteRevision: both.noteRevision }), 409)
  fails(() => act(release, 'version.release', actionFor(updated)), 409)
  const signed = confirm(qa, confirm(pm, updated))
  fails(() => act(release, 'version.release', { ...actionFor(signed), noteRevision: 1 }), 409)
  fails(() => act(pm, 'version.release', actionFor(signed)), 403)
  assert.equal(data.releases.length, 0)
})

test('发布时重查整版，新增阻塞、挂起、缺证和过期检查均不可放行，预演不写业务对象', () => {
  const env = project()
  const { data, act } = env
  const { version, r } = candidate(env)
  const check = () => act(dev, 'version.check', { id: version.id })
  const before = check()
  assert.equal(before.ready, true)
  const b = act(member, 'bug.create', { ...report, task: r.tasks[0].id })
  const paused = act(qa, 'bug.suspend', { ...ref(b), reason: '等待复现' })
  assert.deepEqual(checkRow(check(), 'bugs').ids, [b.id])
  fails(() => act(release, 'version.release', { ...actionFor(version), ready: true, blockers: [] }), 409)
  const snapshot = structuredClone(data)
  const rehearsal = act(pm, 'version.preview', { id: version.id, defer: [r.id] })
  assert.deepEqual(rehearsal.after.requirements, [])
  assert.deepEqual(checkRow(rehearsal.after, 'bugs').ids, [])
  assert.ok(!rehearsal.after.ready)
  assert.deepEqual(data, snapshot)
  const resumed = act(qa, 'bug.resume', ref(paused))
  const claimed = act(dev, 'bug.claim', ref(resumed))
  const fixed = act(dev, 'bug.fix', { ...ref(claimed), ...patch })
  act(qa, 'bug.retest', { ...ref(fixed), ...verdict })
  assert.equal(check().ready, true)
  fails(() => act(release, 'version.release', { ...actionFor(version), scopeRevision: before.scopeRevision }), 409)
  const global = act(member, 'bug.create', report)
  assert.deepEqual(checkRow(check(), 'bugs').ids, [global.id])
  act(pm, 'bug.cancel', { ...ref(global), reason: '重复' })
  act(member, 'bug.create', { ...report, priority: '高', block: false })
  assert.ok(check().ready)
  const task = r.tasks[0]
  act(qa, 'task.invalidate', { ...ref(task), reason: '字段权限变化', criteria: ['可见列'] })
  assert.equal(checkRow(check(), 'evidence').ok, false)
  fails(() => act(release, 'version.release', actionFor(version)), 409)
  act(qa, 'task.verify', { ...ref(task), pass: true, evidence: '复验通过' })
  assert.equal(checkRow(check(), 'acceptance').ok, false)
  act(pm, 'requirement.accept', ref(r))
  assert.equal(check().ready, true)
  fails(() => act(release, 'version.release', { ...actionFor(version), requirements: [] }), 409)
  assert.equal(data.releases.length, 0)
})

test('提交反查一对多，登记幂等并保存不可变明细，复盘缺测与零分离', () => {
  const env = project()
  const { data, act } = env
  const { version, r, adopted } = candidate(env, 2)
  const lookup = code => act(member, 'version.lookup', { code }).matches
  assert.deepEqual(lookup('no-match'), [])
  assert.equal(lookup('c7e21').length, 2)
  fails(() => act(pm, 'proposal.review', { ...ref(adopted), result: '尚未发布' }), 409)
  const check = act(release, 'version.check', ref(version))
  const payload = { ...actionFor(version), scopeRevision: check.scopeRevision, requirements: check.requirements, visibleAt: now }
  const published = act(release, 'version.release', payload)
  assert.equal(data.versions[0].state, '已上线')
  assert.equal(r.stage, '已上线')
  assert.equal(act(release, 'version.release', payload).id, published.id)
  assert.equal(data.releases.length, 1)
  assert.deepEqual(published.requirements, [r.id])
  assert.ok(lookup('c7e21').every(m => m.release === published.id && m.req === r.id))
  assert.equal(data.events.filter(e => e.type === 'version.release').length, 1)
  fails(() => act(release, 'version.release', actionFor(data.versions[0], 'another')), 409)
  assert.equal(data.proposals[0].state, '待复盘')
  assert.equal(data.proposals[0].baseline, 0)
  const ongoing = act(pm, 'proposal.review', { ...ref(data.proposals[0]), decision: '继续观察', result: '采样不足' })
  assert.equal(ongoing.reviews[0].actual, null)
  assert.equal(ongoing.reviews[0].assessment, '证据不足')
  const final = act(pm, 'proposal.review', { ...ref(ongoing), actual: 0, evidence: '观察记录', result: '无改善', decision: '回退' })
  assert.equal(final.state, '已结案')
  assert.equal(final.reviews[1].actual, 0)
  assert.equal(final.reviews[1].release, published.id)
  assert.equal(data.versions[0].state, '已上线')
  r.tasks[0].rounds[0].verdict = '源对象发生后续变化'
  assert.equal(data.releases[0].details[0].tasks[0].delivery.verdict, '导出比对成功')
})

const skillInput = {
  name: '导出检查', slug: 'check-export', desc: '复核导出字段与显示列', type: '测试', scope: '项目',
  source: 'https://example.invalid/check-export', permissions: ['查看当前任务'],
}
const approval = s => ({ ...ref(s), version: s.version, permissions: s.permissions })

test('个人安装校验范围和版本，撤销后不复用，未写入请求附带的私密字段', () => {
  const { data, act } = project()
  fails(() => act(member, 'skill.type', { name: '核对' }), 403)
  assert.equal(act(dev, 'skill.type', { name: '核对' }).name, '核对')
  fails(() => act(pm, 'skill.type', { name: '核对' }), 409)
  fails(() => act(dev, 'skill.create', { ...skillInput, scope: '全局' }), 403)
  fails(() => act(dev, 'skill.create', { ...skillInput, source: 'https://example.invalid/?token=do-not-store' }), 400)
  fails(() => act(dev, 'skill.create', { ...skillInput, permissions: ['Authorization: Bearer do-not-store'] }), 400)
  const skill = act(dev, 'skill.create', { ...skillInput, token: 'do-not-store', password: 'do-not-store' })
  fails(() => act(dev, 'skill.create', { ...skillInput, slug: 'CHECK-export' }), 409)
  fails(() => act(member, 'skill.install', { ...approval(skill), permissions: [] }), 409)
  fails(() => act(member, 'skill.install', { ...approval(skill), version: '0.0' }), 409)
  fails(() => act(member, 'skill.install', { ...approval(skill), user: '别的成员' }), 403)
  const install = act(member, 'skill.install', { ...approval(skill), credential: 'do-not-store' })
  assert.equal(act(member, 'skill.install', approval(skill)).id, install.id)
  assert.equal(act(member, 'skill.check', { id: install.id, permission: skill.permissions[0] }).user, member.name)
  fails(() => act(dev, 'skill.check', { id: install.id }), 403)
  fails(() => act(member, 'skill.check', { id: install.id, permission: '发布' }), 403)
  fails(() => act(qa, 'skill.revoke', ref(install)), 403)
  const revoked = act(member, 'skill.revoke', ref(install))
  assert.equal(revoked.state, '已撤销')
  fails(() => act(member, 'skill.check', { id: install.id }), 403)
  const fresh = act(member, 'skill.install', approval(skill))
  assert.notEqual(fresh.id, install.id)
  assert.equal(data.installs.length, 2)
  assert.ok(!JSON.stringify(data).includes('do-not-store'))
})

test('增权、回退、下架与重新发布不恢复旧授权，Agent 只读本人被委托的技能', async () => {
  const { publicData } = await import('../server/automation/index.ts')
  const { act, data, ctx } = project()
  const view = actor => {
    const scoped = { ...ctx, actor, data: structuredClone(data) }
    publicData(scoped)
    return scoped.data.skills
  }
  const s = act(admin, 'skill.create', { ...skillInput, scope: '全局' })
  const install = act(member, 'skill.install', approval(s))
  assert.equal(view(fixer).length, 0)
  fails(() => act(dev, 'skill.grant', { ...approval(s), agentId: fixer.id }), 403)
  const assigned = act(pm, 'skill.grant', { ...approval(s), agentId: fixer.id })
  assert.equal(view(fixer)[0].id, s.id)
  assert.equal(view(tester).length, 0)
  act(pm, 'skill.revoke', ref(assigned))
  assert.equal(view(fixer).length, 0)
  act(admin, 'skill.grant', { ...approval(s), agentId: fixer.id })
  const updated = act(admin, 'skill.update', { ...ref(s), version: '2.0.0', permissions: [...s.permissions, '读取复测记录'] })
  assert.equal(view(fixer).length, 0)
  fails(() => act(member, 'skill.check', { id: install.id }), 403)
  fails(() => act(member, 'skill.install', { ...approval(updated), permissions: s.permissions }), 409)
  const next = act(member, 'skill.install', approval(updated))
  const rolled = act(admin, 'skill.rollback', { ...ref(updated), version: s.version })
  assert.deepEqual(rolled.permissions, s.permissions)
  for (const id of [install.id, next.id]) fails(() => act(member, 'skill.check', { id }), 403)
  const last = act(member, 'skill.install', approval(rolled))
  const disabled = act(admin, 'skill.disable', ref(rolled))
  fails(() => act(member, 'skill.install', approval(disabled)), 409)
  act(admin, 'skill.enable', ref(disabled))
  fails(() => act(member, 'skill.check', ref(last)), 403)
  assert.equal(data.installs.filter(i => i.state === '已安装').length, 0)
})

test('Skill 的历史使用、用例回放、成本和人工批准分别留痕，报告不能自动增权', () => {
  const { act, data } = project()
  const skill = act(qa, 'skill.create', skillInput)
  const install = act(dev, 'skill.install', approval(skill))
  const version = act(pm, 'version.create', plan)
  const r = act(pm, 'requirement.create', { title: '列表', version: version.name })
  const task = act(pm, 'task.create', { req: r.id, revision: r.revision, owner: dev.name, end: '前端', title: '核对可见列' })
  const usage = act(dev, 'skill.use', { ...ref(install), task: task.id, cost: 0, costUnit: '元' })
  assert.equal(usage.uses.length, 1)
  const submitted = act(dev, 'task.deliver', { ...ref(task), code: 'task-1', evidence: '可见性检查' })
  const rejected = act(qa, 'task.verify', { ...ref(submitted), evidence: '顺序不一致', pass: false })
  act(dev, 'skill.use', { ...ref(usage), task: task.id })
  const resubmitted = act(dev, 'task.deliver', { ...ref(rejected), code: 'task-2', evidence: '列顺序核对' })
  act(qa, 'task.verify', { ...ref(resubmitted), evidence: '通过', pass: true })
  const bug = act(qa, 'bug.create', { ...report, task: task.id })
  const draft = act(member, 'skill.suggest', { ...ref(skill), bugs: [bug.id], version: '1.1.0', reason: '覆盖列顺序', permissions: ['读取复测记录'] })
  const suggestion = draft.suggestions[0].id
  fails(() => act(qa, 'skill.approve', { ...ref(draft), suggestion, reason: '跳过回放' }), 409)
  const results = act(qa, 'skill.replay', { ...ref(draft), suggestion, cases: [{ bug: bug.id, before: false, after: true, evidence: '离线 CSV 对比' }] })
  fails(() => act(member, 'skill.approve', { ...ref(results), suggestion, reason: '无权批准' }), 403)
  const approved = act(qa, 'skill.approve', { ...ref(results), suggestion, reason: '确认对照结果' })
  assert.equal(approved.version, '1.1.0')
  assert.equal(approved.suggestions[0].state, '已批准')
  assert.equal(data.installs[0].state, '需重新授权')
  const stats = act(pm, 'skill.stats', { id: skill.id, version: skill.version })
  assert.deepEqual([stats.uses, stats.verified, stats.firstPass, stats.reworked, stats.unknownCost], [2, 2, 0, 1, 1])
  assert.deepEqual(stats.costs, { '元': 0 })
  assert.equal(act(pm, 'skill.stats', { id: skill.id }).uses, 0)
})


test('四类分页按所有匹配项计数，分页和排序不改变原快照', () => {
  const { act, data } = project()
  const s = act(qa, 'skill.create', skillInput)
  const first = act(member, 'proposal.create', { ...idea, priority: '高', period: 4 })
  act(member, 'proposal.create', { ...idea, priority: '低', period: 4 })
  act(pm, 'proposal.research', ref(first))
  const v = act(release, 'version.create', plan)
  const r = act(pm, 'requirement.create', { title: '仅有权限的字段', version: v.name })
  const task = act(pm, 'task.create', { req: r.id, revision: r.revision, title: '前端 CSV', end: '前端' })
  act(member, 'bug.create', { ...report, task: task.id })
  act(member, 'bug.create', { ...report, block: false })
  const original = structuredClone(data)
  const proposals = act(pm, 'proposal.list', { period: '4', q: '导出', pageSize: 1 })
  assert.deepEqual(proposals.groups, { '待调研': 1, '待审核': 1 })
  assert.equal(proposals.total, 2)
  assert.equal(proposals.items.length, 1)
  assert.equal(proposals.items[0].id, first.id)
  assert.equal(act(dev, 'bug.list', { q: 'csv', block: true, version: v.name }).total, 1)
  assert.equal(act(qa, 'bug.list', { block: false }).total, 1)
  assert.equal(act(member, 'skill.list', { type: '测试', state: '已发布' }).items[0].id, s.id)
  assert.deepEqual(act(member, 'version.list', { page: 2 }).items, [])
  assert.deepEqual(act(member, 'version.list', { page: 2 }).groups, { '进行中': 1 })
  fails(() => act(member, 'skill.list', { pageSize: 201 }), 400)
  fails(() => act(fixer, 'bug.list'), 403)
  assert.deepEqual(data, original)
})

test('空版本和变动签收不可放行，归档检查保持发布时事实，回退预演不改范围', () => {
  const env = project()
  const { act, data } = env
  const { version, r } = candidate(env)
  const verification = r.tasks[0].rounds[0]
  const current = structuredClone(verification)
  for (const bad of [{ by: qa.name }, { pass: false }, { verdict: '' }, { code: '其他提交' }, { build: '已变更' }]) {
    Object.assign(verification, current, bad)
    assert.equal(act(release, 'version.check', ref(version)).ready, false)
    fails(() => act(release, 'version.release', actionFor(version)), 409)
  }
  Object.assign(verification, current)
  r.acceptance.tasks[0].tester = '另一人'
  assert.equal(act(release, 'version.check', ref(version)).ready, false)
  r.acceptance.tasks[0].tester = qa.name
  const global = act(qa, 'bug.create', report)
  const claimed = act(dev, 'bug.claim', ref(global))
  const fixed = act(dev, 'bug.fix', { ...ref(claimed), ...patch })
  act(qa, 'bug.retest', { ...ref(fixed), ...verdict })
  const releaseRecord = act(release, 'version.release', actionFor(version))
  assert.equal(act(member, 'version.lookup', { code: patch.code }).matches[0].release, '')
  act(member, 'bug.create', report)
  const checked = act(pm, 'version.check', ref(version))
  assert.equal(checked.ready, false)
  assert.ok(checked.archived)
  assert.deepEqual(checked.checks, releaseRecord.checks)
  assert.ok(checked.checks.every(c => c.ok))
  const next = act(pm, 'version.create', { ...plan, name: '1.8.0' })
  assert.equal(act(pm, 'version.check', ref(next)).ready, false)
  const newReq = act(pm, 'requirement.create', { title: '导出多选项', version: next.name })
  const snapshot = structuredClone(data)
  const preview = act(pm, 'version.preview', { ...ref(next), addExecutors: [dev.name], rollback: releaseRecord.id })
  assert.deepEqual(preview.rollback.removed, [newReq.id])
  assert.deepEqual(preview.rollback.restored, [r.id])
  assert.deepEqual(preview.executors, [dev.name])
  assert.deepEqual(data, snapshot)
})

test('技能改进退回不改变授权；既有建议不能在新基线直接批准', () => {
  const { act, data } = project()
  const skill = act(dev, 'skill.create', skillInput)
  const i = act(qa, 'skill.install', approval(skill))
  const b = act(member, 'bug.create', report)
  const draft = act(member, 'skill.suggest', { ...ref(skill), bugs: [b.id], reason: '重复漏测', version: '2.0.0' })
  const suggestion = draft.suggestions[0].id
  const cases = [{ bug: b.id, before: false, after: false, evidence: '回放仍失败' }]
  fails(() => act(member, 'skill.replay', { ...ref(draft), suggestion, cases }), 403)
  const replayed = act(qa, 'skill.replay', { ...ref(draft), suggestion, cases })
  const declined = act(dev, 'skill.reject', { ...ref(replayed), suggestion, reason: '结果无改善' })
  assert.equal(declined.suggestions[0].state, '已退回')
  assert.equal(act(qa, 'skill.check', ref(i)).state, '已安装')
  const another = act(member, 'skill.suggest', { ...ref(declined), bugs: [b.id], reason: '重试', version: '2.0.0' })
  const newer = act(dev, 'skill.update', { ...ref(another), version: '1.1.0' })
  fails(() => act(qa, 'skill.replay', { ...ref(newer), suggestion: another.suggestions[1].id, cases }), 409)
  assert.equal(data.skills[0].version, '1.1.0')
})


test('发布核对独立验证明细，汇总通过不能代替当前构建和验收范围的证据', () => {
  const env = project()
  const { act, data } = env
  const { version, r } = candidate(env)
  const task = r.tasks[0]
  const delivery = task.rounds[0]
  const [proof] = delivery.checks
  for (const bad of [[], [{ ...proof, pass: false }], [{ ...proof, by: dev.name }], [{ ...proof, byId: dev.id }],
    [{ ...proof, build: '旧构建' }], [{ ...proof, scopeRevision: 0 }], [{ ...proof, verdict: '' }],
    [{ ...proof, criteria: ['可见列'] }]]) {
    delivery.checks = bad
    assert.deepEqual(checkRow(act(pm, 'version.check', ref(version)), 'evidence').ids, [task.id])
    fails(() => act(release, 'version.release', actionFor(version)), 409)
  }
  assert.equal(data.releases.length, 0)
  delivery.checks = [proof]
  act(pm, 'requirement.edit', { ...ref(r), desc: '要求核对字段顺序' })
  act(qa, 'task.verify', { ...ref(task), pass: true, criteria: ['可见列'], evidence: '字段通过' })
  assert.equal(act(pm, 'version.check', ref(version)).ready, false)
  act(admin, 'task.verify', { ...ref(task), pass: true, criteria: ['列顺序'], evidence: '顺序通过' })
  act(pm, 'requirement.accept', ref(r))
  const result = act(release, 'version.release', actionFor(version))
  assert.deepEqual(result.details[0].tasks[0].delivery.checks.map(c => c.scopeRevision), [1,2,2])
})

test('复盘只使用本提案所关联的发布证据，保留零值、下次复盘日期与历史限制', () => {
  const env = project()
  const { act, data } = env
  const { version } = candidate(env)
  const published = act(release, 'version.release', actionFor(version))
  const row = data.proposals[0]
  const input = { ...ref(row), actual: 0, result: '当前观测', evidence: '核对样本', limitations: '可见日期未知', nextReview: '2027-01-10' }
  row.release = '过时的关联'
  fails(() => act(pm, 'proposal.review', input), 409)
  row.release = published.id
  fails(() => act(pm, 'proposal.review', { ...input, nextReview: '2027-02-29' }), 400)
  assert.equal(row.reviews.length, 0)
  const review = act(pm, 'proposal.review', { ...input, release: '忽略', visibleAt: now }).reviews[0]
  assert.equal(review.release, published.id)
  assert.equal(review.visibleAt, null)
  assert.equal(review.assessment, '证据不足')
  assert.equal(review.actual, 0)
  assert.equal(review.nextReview, input.nextReview)
  const next = act(admin, 'proposal.review', { ...ref(row), decision: '调整', result: '缩小范围' })
  assert.deepEqual(next.reviews[0], review)
  assert.equal(next.reviews[1].actual, null)
})

test('批量评审遇到缺失反向关联只回报对应条目，保留其他提案采纳结果', () => {
  const { data, act } = project()
  const broken = act(member, 'proposal.create', idea)
  const good = act(qa, 'proposal.create', idea)
  data.requirements.push({ id: 'DF-91', source: broken.id, tasks: [] })
  const batch = act(pm, 'proposal.batch', { action: 'adopt', items: [ref(broken), ref(good)] })
  assert.deepEqual(batch.results.map(row => row.ok), [false, true])
  assert.equal(data.requirements.length, 2)
  assert.equal(data.requirements[0].source, good.id)
  assert.equal(data.proposals.find(p => p.id === broken.id).revision, 1)
})

test('Skill 返工包含提测前被打回的构建，仍待复验的旧通过不计首次通过', () => {
  const { act, data } = project()
  const skill = act(qa, 'skill.create', skillInput)
  const install = act(dev, 'skill.install', approval(skill))
  const version = act(pm, 'version.create', plan)
  const r = act(pm, 'requirement.create', { title: '列表', version: version.name })
  const task = act(pm, 'task.create', { req: r.id, revision: r.revision, owner: dev.name, end: '前端', title: '核对可见列' })
  const use = act(dev, 'skill.use', { ...ref(install), task: task.id, cost: 0, costUnit: '元' })
  const submitted = act(dev, 'task.deliver', { ...ref(task), code: 'build-a', evidence: '列核对' })
  const feedback = t => act(pm, 'task.feedback', { ...ref(t), build: t.build, reason: '字段布局异常', path: '列表', device: '手机', criterion: '可见列' })
  const returned = feedback(submitted)
  const stats = () => act(pm, 'skill.stats', { id: skill.id, version: skill.version })
  assert.equal(stats().reworked, 1)
  assert.equal(stats().verified, 0)
  const used = act(dev, 'skill.use', { ...ref(use), task: task.id })
  const another = act(pm, 'task.create', { req: r.id, revision: data.requirements[0].revision, owner: dev.name, end: '后端', title: '对比文件' })
  act(dev, 'skill.use', { ...ref(used), task: another.id, cost: 2, costUnit: '点' })
  const d = act(dev, 'task.deliver', { ...ref(another), code: 'build-b', evidence: '已核对' })
  const passed = act(qa, 'task.verify', { ...ref(d), pass: true, evidence: '通过' })
  assert.equal(stats().firstPass, 1)
  const pending = act(qa, 'task.invalidate', { ...ref(passed), reason: '环境调整' })
  assert.equal(stats().firstPass, 0)
  assert.equal(stats().verified, 0)
  const confirmed = act(qa, 'task.verify', { ...ref(pending), pass: true, evidence: '复验通过' })
  feedback(confirmed)
  const last = act(dev, 'task.deliver', { ...ref(returned), code: 'build-c', evidence: '调整完成' })
  act(qa, 'task.verify', { ...ref(last), pass: true, evidence: '已核对' })
  act(qa, 'skill.update', { ...ref(skill), version: '1.1.0' })
  const archived = stats()
  assert.deepEqual([archived.uses, archived.verified, archived.firstPass, archived.reworked, archived.unknownCost], [3,2,0,2,1])
  assert.deepEqual(archived.costs, { 元: 0, 点: 2 })
  data.agents[0].issuedBy = member.id
  fails(() => act(pm, 'skill.grant', { ...approval(data.skills[0]), agentId: fixer.id }), 403)
})
