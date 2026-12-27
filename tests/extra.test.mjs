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
const actionFor = (act, v, build = 'release-1') => ({ ...ref(v), build, noteRevision: v.noteRevision, rollbackChecked: true, published: true, scopeRevision: act(release, 'version.check', ref(v)).scopeRevision })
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
  fails(() => act(release, 'version.release', actionFor(act, updated)), 409)
  const signed = confirm(qa, confirm(pm, updated))
  fails(() => act(release, 'version.release', { ...actionFor(act, signed), noteRevision: 1 }), 409)
  fails(() => act(pm, 'version.release', actionFor(act, signed)), 403)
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
  fails(() => act(release, 'version.release', { ...actionFor(act, version), ready: true, blockers: [] }), 409)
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
  fails(() => act(release, 'version.release', { ...actionFor(act, version), scopeRevision: before.scopeRevision }), 409)
  const global = act(member, 'bug.create', report)
  assert.deepEqual(checkRow(check(), 'bugs').ids, [global.id])
  act(pm, 'bug.cancel', { ...ref(global), reason: '重复' })
  act(member, 'bug.create', { ...report, priority: '高', block: false })
  assert.ok(check().ready)
  const task = r.tasks[0]
  act(qa, 'task.invalidate', { ...ref(task), reason: '字段权限变化', criteria: ['可见列'] })
  assert.equal(checkRow(check(), 'evidence').ok, false)
  fails(() => act(release, 'version.release', actionFor(act, version)), 409)
  act(qa, 'task.verify', { ...ref(task), pass: true, evidence: '复验通过' })
  assert.equal(checkRow(check(), 'acceptance').ok, false)
  act(pm, 'requirement.accept', ref(r))
  assert.equal(check().ready, true)
  fails(() => act(release, 'version.release', { ...actionFor(act, version), requirements: [] }), 409)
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
  const payload = { ...actionFor(act, version), scopeRevision: check.scopeRevision, requirements: check.requirements, visibleAt: now }
  const published = act(release, 'version.release', payload)
  assert.equal(data.versions[0].state, '已上线')
  assert.equal(r.stage, '已上线')
  assert.equal(act(release, 'version.release', payload).id, published.id)
  assert.equal(data.releases.length, 1)
  assert.deepEqual(published.requirements, [r.id])
  assert.ok(lookup('c7e21').every(m => m.release === published.id && m.req === r.id))
  assert.equal(data.events.filter(e => e.type === 'version.release').length, 1)
  fails(() => act(release, 'version.release', actionFor(act, data.versions[0], 'another')), 409)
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
  assert.deepEqual([stats.firstPassBase, stats.firstPassRate, stats.reworkBase, stats.reworkRate], [1, 0, 2, 0.5])
  assert.deepEqual(stats.costs, { '元': 0 })
  const empty = act(pm, 'skill.stats', { id: skill.id })
  assert.deepEqual([empty.uses, empty.firstPassBase, empty.firstPassRate, empty.reworkBase, empty.reworkRate], [0, 0, null, 0, null])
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
    fails(() => act(release, 'version.release', actionFor(act, version)), 409)
  }
  Object.assign(verification, current)
  r.acceptance.tasks[0].tester = '另一人'
  assert.equal(act(release, 'version.check', ref(version)).ready, false)
  r.acceptance.tasks[0].tester = qa.name
  const global = act(qa, 'bug.create', report)
  const claimed = act(dev, 'bug.claim', ref(global))
  const fixed = act(dev, 'bug.fix', { ...ref(claimed), ...patch })
  act(qa, 'bug.retest', { ...ref(fixed), ...verdict })
  const releaseRecord = act(release, 'version.release', actionFor(act, version))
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
    fails(() => act(release, 'version.release', actionFor(act, version)), 409)
  }
  assert.equal(data.releases.length, 0)
  delivery.checks = [proof]
  act(pm, 'requirement.edit', { ...ref(r), desc: '要求核对字段顺序' })
  act(qa, 'task.verify', { ...ref(task), pass: true, criteria: ['可见列'], evidence: '字段通过' })
  assert.equal(act(pm, 'version.check', ref(version)).ready, false)
  act(admin, 'task.verify', { ...ref(task), pass: true, criteria: ['列顺序'], evidence: '顺序通过' })
  act(pm, 'requirement.accept', ref(r))
  const result = act(release, 'version.release', actionFor(act, version))
  assert.deepEqual(result.details[0].tasks[0].delivery.checks.map(c => c.scopeRevision), [1,2,2])
})

test('复盘只使用本提案所关联的发布证据，保留零值、下次复盘日期与历史限制', () => {
  const env = project()
  const { act, data } = env
  const { version } = candidate(env)
  const published = act(release, 'version.release', actionFor(act, version))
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

test('Skill 统计率按任务轮次计，同轮交接保留两笔成本，未交付和待复核不进入基数', () => {
  const { act } = project()
  const skill = act(qa, 'skill.create', skillInput)
  const stats = () => act(pm, 'skill.stats', { id: skill.id })
  const version = act(pm, 'version.create', plan)
  const r = act(pm, 'requirement.create', { title: '核对导出', version: version.name, criteria: ['字段顺序'] })
  const a = act(pm, 'task.create', { req: r.id, revision: r.revision, owner: dev.name, end: '前端', title: '导出列' })
  const use = (who, cost) => act(who, 'skill.use', { ...ref(act(who, 'skill.install', approval(skill))), task: a.id, cost, costUnit: '元' })
  use(dev, 1)
  const handoff = act(dev, 'task.handoff', { ...ref(a), checked: true, reason: '轮班', summary: '已核对字段', next: '生成文件' })
  const claimed = act(other, 'task.claim', ref(handoff))
  use(other, 2)
  const pending = stats()
  assert.deepEqual([pending.uses, pending.pendingResult, pending.pendingReview, pending.firstPassRate, pending.reworkRate], [2, 1, 0, null, null])
  assert.deepEqual(pending.costs, { 元: 3 })
  const sent = act(other, 'task.deliver', { ...ref(claimed), code: 'fields-1', evidence: '字段顺序正确' })
  assert.equal(stats().pendingResult, 1)
  const pass = act(qa, 'task.verify', { ...ref(sent), pass: true, evidence: '下载核对' })
  const done = stats()
  assert.deepEqual([done.firstPass, done.firstPassBase, done.firstPassRate, done.reworkBase, done.reworkRate], [1, 1, 1, 1, 0])
  const build = { build: pass.build, round: pass.round }
  const impact = act(qa, 'task.changeBasis', { ...ref(pass), ...build, kind: 'api', to: 'v2', reason: '导出接口调整' })
  const changed = stats()
  assert.deepEqual([changed.pendingReview, changed.pendingResult, changed.firstPassBase, changed.reworkBase], [1, 0, 0, 0])
  assert.equal(changed.firstPassRate, null)
  assert.equal(changed.reworkRate, null)
  const scoped = act(qa, 'task.reviewImpact', { ...ref(impact), ...build, criteria: r.criteria, reason: '核对字段顺序' })
  assert.equal(stats().pendingReview, 1)
  act(qa, 'task.verify', { ...ref(scoped), pass: false, evidence: '字段倒序' })
  const failed = stats()
  assert.deepEqual([failed.pendingReview, failed.reworked, failed.firstPassRate, failed.reworkRate], [0, 1, 0, 1])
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
  assert.deepEqual([stats().firstPassBase, stats().firstPassRate, stats().reworkBase, stats().reworkRate], [1, 0, 1, 1])
  const used = act(dev, 'skill.use', { ...ref(use), task: task.id })
  const another = act(pm, 'task.create', { req: r.id, revision: data.requirements[0].revision, owner: dev.name, end: '后端', title: '对比文件' })
  act(dev, 'skill.use', { ...ref(used), task: another.id, cost: 2, costUnit: '点' })
  const d = act(dev, 'task.deliver', { ...ref(another), code: 'build-b', evidence: '已核对' })
  const passed = act(qa, 'task.verify', { ...ref(d), pass: true, evidence: '通过' })
  assert.equal(stats().firstPass, 1)
  assert.deepEqual([stats().firstPassRate, stats().reworkRate, stats().pendingResult], [0.5, 0.5, 1])
  const pending = act(qa, 'task.invalidate', { ...ref(passed), reason: '环境调整' })
  assert.equal(stats().firstPass, 0)
  assert.equal(stats().verified, 0)
  assert.deepEqual([stats().firstPassBase, stats().reworkBase, stats().pendingReview], [1, 1, 1])
  const confirmed = act(qa, 'task.verify', { ...ref(pending), pass: true, evidence: '复验通过' })
  feedback(confirmed)
  const last = act(dev, 'task.deliver', { ...ref(returned), code: 'build-c', evidence: '调整完成' })
  act(qa, 'task.verify', { ...ref(last), pass: true, evidence: '已核对' })
  act(qa, 'skill.update', { ...ref(skill), version: '1.1.0' })
  const archived = stats()
  assert.deepEqual([archived.uses, archived.verified, archived.firstPass, archived.reworked, archived.unknownCost], [3,2,0,2,1])
  assert.deepEqual([archived.firstPassBase, archived.firstPassRate, archived.reworkBase, archived.reworkRate], [2, 0, 3, 2/3])
  assert.deepEqual(archived.costs, { 元: 0, 点: 2 })
  data.agents[0].issuedBy = member.id
  fails(() => act(pm, 'skill.grant', { ...approval(data.skills[0]), agentId: fixer.id }), 403)
})

test('版本可显式草拟、启用和转待发布，不能以改状态代替登记或跳过签收', () => {
  const { act, data } = project()
  const draft = act(pm, 'version.create', { ...plan, state: '草拟' })
  assert.equal(draft.state, '草拟')
  assert.equal(act(pm, 'version.create', { ...plan, name: '2.0' }).state, '进行中')
  fails(() => act(pm, 'version.create', { ...plan, name: '3.0', state: '已上线' }), 400)
  const go = (v, state, actor = pm) => act(actor, 'version.transition', { ...ref(v), state })
  fails(() => go(draft, '待发布'), 409)
  fails(() => go(draft, '进行中', dev), 403)
  fails(() => act(release, 'version.release', actionFor(act, draft)), 409)
  fails(() => act(release, 'version.confirm', { ...ref(draft), noteRevision: 1 }), 409)
  const edited = act(release, 'version.notes', { ...ref(draft), note: '补充说明' })
  fails(() => go(draft, '进行中'), 409)
  const active = go(edited, '进行中')
  const pending = go(active, '待发布', release)
  assert.equal(pending.state, '待发布')
  assert.equal(pending.note, '补充说明')
  fails(() => go(pending, '已上线', admin), 409)
  fails(() => go(pending, '复盘'), 409)
  fails(() => act(release, 'version.release', actionFor(act, pending)), 409)
  assert.equal(data.releases.length, 0)
  assert.deepEqual(pending.history.map(h => h.to), ['草拟', '进行中', '待发布'])
})

test('多次登记按旧快照核对本次范围与验证，保留所有构建的归档和提交反查', () => {
  const env = project(), { act, data } = env
  const { version, r } = candidate(env)
  const transition = (state, actor = release, reason = '') => act(actor, 'version.transition', { ...ref(data.versions[0]), state, reason })
  const ready = transition('待发布', pm)
  const original = act(release, 'version.release', { ...actionFor(act, ready), flags: '内测', migration: '兼容 v1', rollbackEvidence: '已演练' })
  assert.equal(original.migration, '兼容 v1')
  assert.equal(original.rollbackEvidence, '已演练')
  fails(() => transition('待发布', pm, '扩围'), 403)
  fails(() => transition('待发布'), 400)
  const next = transition('待发布', release, '扩大覆盖范围')
  assert.deepEqual(next.confirmations, [])
  assert.equal(r.stage, '已上线')
  assert.deepEqual(act(release, 'version.release', actionFor(act, ready)), original)
  assert.equal(data.versions[0].state, '待发布')
  const check = () => act(member, 'version.check', { id: version.id })
  assert.equal(check().ready, false)
  fails(() => act(release, 'version.release', actionFor(act, next, 'release-2')), 409)
  const signed = act(release, 'version.confirm', { ...ref(next), noteRevision: next.noteRevision })
  assert.equal(check().ready, true)
  const saved = r.release
  r.release = '无对应归档'
  assert.equal(check().ready, false)
  r.release = saved
  const d = r.tasks[0].rounds[0]
  d.verdict = d.checks[0].verdict = '改写过的证据'
  assert.equal(check().ready, false)
  d.verdict = d.checks[0].verdict = '导出比对成功'
  const scope = check()
  const b = act(member, 'bug.create', { ...report, req: r.id })
  assert.equal(check().ready, false)
  fails(() => act(release, 'version.release', actionFor(act, signed, 'release-2')), 409)
  act(qa, 'bug.cancel', { ...ref(b), reason: '重复提报' })
  fails(() => act(release, 'version.release', { ...actionFor(act, signed, 'release-2'), scopeRevision: scope.scopeRevision }), 409)
  const second = act(release, 'version.release', { ...actionFor(act, signed, 'release-2'), scopeRevision: check().scopeRevision, flags: '全量' })
  assert.notEqual(second.id, original.id)
  assert.equal(second.previousRelease, original.id)
  assert.equal(second.reason, '扩大覆盖范围')
  assert.deepEqual(data.releases, [second, original])
  assert.equal(data.proposals[0].release, original.id)
  assert.equal(r.release, second.id)
  assert.deepEqual(act(member, 'version.lookup', { code: 'c7e21' }).matches.map(m => m.releaseBuild), ['release-2', 'release-1'])
  assert.equal(act(pm, 'version.list', { q: 'release-1' }).items[0].id, version.id)
  const third = transition('待发布', release, '新构建')
  const extra = act(pm, 'requirement.create', { title: '新增范围', version: third.name })
  act(release, 'version.confirm', { ...ref(third), noteRevision: third.noteRevision })
  assert.deepEqual(check().checks.find(c => c.key === 'acceptance').ids, [extra.id])
  const t = act(pm, 'task.create', { req: extra.id, revision: extra.revision, title: '扩展范围', end: '后端', owner: dev.name })
  const sent = act(dev, 'task.deliver', { ...ref(t), code: 'expanded', evidence: '回归' })
  act(qa, 'task.verify', { ...ref(sent), pass: true, evidence: '完成新增条款' })
  act(pm, 'requirement.accept', ref(data.requirements.find(row => row.id === extra.id)))
  const last = act(release, 'version.release', actionFor(act, data.versions[0], 'release-3'))
  assert.deepEqual(new Set(last.requirements), new Set([extra.id, r.id]))
  assert.deepEqual(original.requirements, [r.id])
  assert.equal(last.previousRelease, second.id)
  assert.equal(transition('复盘', pm).state, '复盘')
  fails(() => transition('待发布', release, '复盘后重开'), 409)
  assert.equal(check().archived, true)
  const old = act(pm, 'version.check', { id: version.id, releaseId: original.id })
  assert.equal(old.archived, true)
  assert.equal(old.ready, false)
  assert.deepEqual(old.checks, original.checks)
  assert.equal(old.releaseId, original.id)
  const different = act(pm, 'version.create', { ...plan, name: '1.8' })
  fails(() => act(pm, 'version.check', { id: different.id, releaseId: original.id }), 404)
  assert.deepEqual(data.releases.at(-1), original)
})

test('登记与验收共用逐条证据，阻止旧环境、待核对影响及失效前的通过记录', () => {
  const env = project(), { act } = env
  const { version, r } = candidate(env)
  const t = r.tasks[0], d = t.rounds[0]
  const reject = () => {
    assert.deepEqual(checkRow(act(release, 'version.check', ref(version)), 'evidence').ids, [t.id])
    fails(() => act(release, 'version.release', actionFor(act, version)), 409)
  }
  t.pendingImpact = { kind: 'api', reason: '需要圈定范围' }
  reject()
  delete t.pendingImpact
  for (const kind of ['api','schema','environment']) {
    const proof = d.checks[0].basis[0]
    const before = proof[kind]
    proof[kind] = '上一版本'
    reject()
    proof[kind] = before
  }
  d.invalidations = [{ afterChecks: 1, scopeRevision: r.scopeRevision, criteria: ['可见列'] }]
  reject()
  d.checks.push({ ...d.checks[0], criteria: ['可见列'], basis: [d.checks[0].basis[0]] })
  assert.equal(act(pm, 'version.check', ref(version)).ready, true)
  delete d.basis
  for (const check of d.checks) delete check.basis
  assert.equal(act(pm, 'version.check', ref(version)).ready, true)
})

test('复盘区分主观测、保护指标和因果材料，人工决定不代替数据，实际零值绑定所选构建', () => {
  const env = project(), { act, data } = env
  const { version } = candidate(env)
  const first = act(release, 'version.release', actionFor(act, version))
  const reopened = act(release, 'version.transition', { ...ref(data.versions[0]), state: '待发布', reason: '逐步可见' })
  const signed = act(release, 'version.confirm', { ...ref(reopened), noteRevision: reopened.noteRevision })
  const second = act(release, 'version.release', { ...actionFor(act, signed, 'release-2'), visibleAt: now })
  const row = data.proposals[0]
  const record = (fields = {}) => act(pm, 'proposal.review', { ...ref(row), result: '复盘', ...fields }).reviews.at(-1)
  const complete = { actual: 0, evidence: '导出审计', guardrailActual: 0, guardrailEvidence: '字段比对', causalEvidence: '对照批次' }
  const original = record({ ...complete, visibleAt: now })
  assert.equal(original.release, first.id)
  assert.deepEqual(original.gaps, ['用户可见时间'])
  const choice = { releaseId: second.id }
  const absent = record({ ...choice, actual: '未观测', guardrailActual: '未知', causalEvidence: '不能替代观测', assessment: '成功' })
  assert.deepEqual(absent.gaps, ['实测结果','复盘证据','保护指标实测值','保护指标证据'])
  assert.equal(absent.assessment, '证据不足')
  const partial = record({ ...choice, ...complete, guardrailEvidence: '  ' })
  assert.deepEqual(partial.gaps, ['保护指标证据'])
  assert.equal(partial.assessment, '证据不足')
  const valid = record({ ...choice, ...complete, baseline: '改写', guardrail: '取消约定' })
  assert.equal(valid.release, second.id)
  assert.equal(valid.visibleAt, now)
  assert.deepEqual(valid.gaps, [])
  assert.equal(valid.assessment, '已记录观测')
  for (const [key, value] of Object.entries(complete)) assert.equal(valid[key], value)
  assert.deepEqual([valid.baseline, valid.target, valid.window, valid.guardrail], [0, '5%', '两周', '无越权'])
  const mismatch = { ...first, versionId: '其他版本', id: 'other' }
  data.releases.unshift(mismatch)
  fails(() => record({ releaseId: mismatch.id }), 409)
  mismatch.versionId = second.versionId
  mismatch.details = [{ id: row.req, source: '另一提案' }]
  fails(() => record({ releaseId: mismatch.id }), 409)
  data.releases.pop()
  fails(() => record(choice), 409)
  data.releases.push(first)
  fails(() => record({ guardrailActual: false }), 400)
  const keep = record({ ...choice, decision: '保留' })
  assert.equal(keep.assessment, '证据不足')
  assert.equal(row.state, '已结案')
  assert.equal(row.release, first.id)
  assert.deepEqual(row.reviews[0], original)
})

test('增员预演按人员角色、独立验证和依赖逐项匹配，不假定能缩短工期或绕过复测', () => {
  const { data, act } = project()
  const version = act(pm, 'version.create', plan)
  const req = act(pm, 'requirement.create', { title: '导出可见列', version: version.name })
  const r = data.requirements.find(item => item.id === req.id)
  const add = (title, fields = {}) => act(pm, 'task.create', { req: r.id, revision: r.revision, title, end: '前端', ...fields })
  const a = add('按可见列过滤')
  const b = add('校对顺序', { dependsOn: [a.id] })
  const c = add('导出样式', { owner: dev.name })
  const d = add('文件名称', { owner: admin.name })
  act(admin, 'task.deliver', { ...ref(d), code: 'names', build: 'c1', evidence: '命名回归通过' })
  const simulate = (names, fields = {}) => act(pm, 'version.preview', { id: version.id, addExecutors: names, ...fields })
  const before = structuredClone(data)
  const no = simulate([dev.name, pm.name, admin.name])
  assert.equal(no.capacity.before, 1)
  assert.equal(no.capacity.after, 2)
  assert.equal(no.capacity.assignments[0].task, a.id)
  assert.equal(no.capacity.assignments[0].name, pm.name)
  assert.match(no.capacity.blocked.find(x => x.task === b.id).reason, new RegExp(a.id))
  assert.match(no.capacity.excluded.find(x => x.name === dev.name).reason, /进行中/)
  assert.match(no.capacity.excluded.find(x => x.name === admin.name).reason, /已在本次试算中分配/)
  const plus = simulate([qa.name, qa.name, other.name, admin.name])
  assert.equal(plus.capacity.before, 1)
  assert.equal(plus.capacity.after, 3)
  assert.equal(plus.capacity.assignments.find(x => x.task === d.id).name, qa.name)
  assert.equal(new Set(plus.capacity.assignments.map(x => x.name)).size, 2)
  assert.ok(plus.unknown.includes('执行者可用工时'))
  assert.equal(plus.after.ready, false)
  assert.equal(plus.comparison.find(x => x.key === 'capacity').after, '3')
  assert.deepEqual(plus.dependencies, [{ task: b.id, dependsOn: a.id }])
  for (const change of ['defer','replace']) {
    const result = simulate([qa.name, other.name], { [change]: [r.id] })
    assert.equal(result.capacity.after, 0)
    assert.deepEqual(result.capacity.assignments, [])
  }
  fails(() => simulate(['外部人员']), 400)
  fails(() => act(dev, 'version.preview', { id: version.id }), 403)
  assert.deepEqual(data, before)
  assert.equal(r.tasks.find(t => t.id === c.id).owner, dev.name)
  const bug = act(qa, 'bug.create', { ...report, task: a.id })
  const locked = simulate([other.name, qa.name])
  assert.deepEqual(locked.capacity.assignments.map(x => x.task), [d.id])
  assert.match(locked.capacity.blocked.find(x => x.task === a.id).reason, new RegExp(bug.id))
})

test('增员预演复用 Agent 队列，只试配实际委托、项目版本、交付端和单项限制允许的任务', () => {
  const { data, act } = project()
  const version = act(pm, 'version.create', plan)
  const r = act(pm, 'requirement.create', { title: '导出', version: version.name })
  const assign = (title, end) => act(pm, 'task.create', { req: r.id, revision: data.requirements[0].revision, title, end })
  const a = assign('列筛选', '前端'), b = assign('列顺序', '前端')
  assign('接口字段', '后端')
  const agents = [bot('开发一', 'develop'), bot('开发二', 'develop')]
  data.agents.push(...agents)
  data.members.push(...agents)
  const [one, two] = agents
  const simulate = (...names) => act(pm, 'version.preview', { id: version.id, addExecutors: names }).capacity
  assert.equal(simulate(one.name).after, 0)
  data.policies = [{ mode: 'auto', ends: ['前端'], versions: [version.name], maxConcurrent: 1 }]
  assert.equal(simulate(one.name, two.name).after, 1)
  data.policies[0].maxConcurrent = 3
  assert.equal(simulate(one.name, two.name).after, 2)
  data.itemPolicies = [{ kind: 'task', id: a.id, agentIds: [] }, { kind: 'requirement', id: r.id, agentIds: [two.id] }]
  const allowed = simulate(one.name, two.name, fixer.name)
  assert.deepEqual(allowed.assignments, [{ name: two.name, req: r.id, task: b.id, action: '开发' }])
  assert.match(allowed.excluded.find(e => e.name === one.name).reason, /单项|授权/)
  data.itemPolicies.push({ kind: 'task', id: b.id, paused: true })
  assert.equal(simulate(two.name).after, 0)
  data.itemPolicies.pop()
  data.policies[0].versions = ['2.0']
  assert.equal(simulate(two.name).after, 0)
  data.policies[0].versions = []
  two.revokedAt = now
  assert.equal(simulate(two.name).after, 0)
  assert.match(simulate(two.name).excluded[0].reason, /撤销/)
})

test('构建预演逐项对照已登记开关、迁移和回退目标，缺失信息不借用当前构建', () => {
  const env = project(), { act, data } = env
  const { version, r } = candidate(env)
  const legacy = act(release, 'version.release', { ...actionFor(act, version), flags: '仅内测' })
  const reopened = act(release, 'version.transition', { ...ref(data.versions[0]), state: '待发布', reason: '扩围' })
  const signed = act(release, 'version.confirm', { ...ref(reopened), noteRevision: reopened.noteRevision })
  const current = act(release, 'version.release', { ...actionFor(act, signed, 'prod-2'), flags: '全量', migration: 'schema 2', rollbackEvidence: '演练 7' })
  const before = structuredClone(data)
  const simulate = fields => act(release, 'version.preview', { id: version.id, ...fields })
  const result = simulate({ rollback: legacy.id })
  const row = key => result.comparison.find(c => c.key === key)
  assert.equal(row('flags').before, '全量')
  assert.equal(row('flags').after, '仅内测')
  assert.equal(row('migration').before, 'schema 2')
  assert.equal(row('migration').after, '未知')
  assert.equal(row('rollbackEvidence').after, '未知')
  assert.match(row('build').before, /prod-2.*c7e21/)
  assert.match(row('build').after, /release-1/)
  assert.ok(row('retest').after.includes(r.id))
  assert.ok(result.unknown.some(x => x.includes('兼容性')))
  assert.equal(result.actual[0].id, current.id)
  assert.equal(result.actual[0].rollbackEvidence, '演练 7')
  const custom = simulate({ rollback: legacy.id, flags: '暂停', migration: '先双写', rollbackEvidence: '新演练' })
  assert.equal(custom.comparison.find(c => c.key === 'flags').after, '暂停')
  assert.equal(custom.comparison.find(c => c.key === 'migration').after, '先双写')
  assert.equal(custom.comparison.find(c => c.key === 'rollbackEvidence').after, '新演练')
  assert.equal(custom.rollback.flags, '仅内测')
  assert.equal(custom.rollback.migration, '')
  assert.equal(custom.actual[0].flags, '全量')
  assert.deepEqual(simulate({}).unknown, [])
  assert.deepEqual(data, before)
})

const handoff = { checked: true, reason: '换班', summary: '已保留分页样本', next: '修正字段映射', evidence: '样本 17', risk: '需复核第二页' }

test('真人交回只接受本人或 PM 核对后的完整记录，不能越过冻结、接管或等待核对的运行', () => {
  const { data, act } = project()
  const bug = act(member, 'bug.create', report)
  const submit = (actor, current, input = {}) => act(actor, 'bug.handoff', { ...ref(current), ...handoff, ...input })
  fails(() => submit(pm, bug), 409)
  const claimed = act(dev, 'bug.claim', ref(bug))
  for (const person of [qa, member, other, fixer]) fails(() => submit(person, claimed), 403)
  for (const key of ['checked', 'reason', 'summary', 'next', 'evidence']) {
    fails(() => submit(dev, claimed, { [key]: key === 'checked' ? false : '  ' }), 400)
  }
  fails(() => submit(pm, claimed, { checked: 'true' }), 400)
  fails(() => submit(pm, claimed, { risk: 'x'.repeat(2001) }), 400)
  for (const key of ['reason','summary','next','evidence','risk']) {
    fails(() => submit(dev, claimed, { [key]: '示例 Bearer ' + 'X'.repeat(16) }), 400)
  }
  for (const state of ['运行中','已暂停','状态未知','已撤销','已接管','等待中','已失败']) {
    data.runs.push({ id: state, kind: 'bug', action: 'fix', workId: bug.id, workRevision: claimed.revision, state })
    fails(() => submit(admin, claimed), 409)
  }
  assert.equal(data.handoffs.length, 0)
  assert.deepEqual(data.bugs[0], claimed)
  data.runs.push({ id: 'closed', kind: 'bug', action: 'fix', workId: bug.id, state: '已交回' })
  const suspended = act(qa, 'bug.suspend', { ...ref(claimed), reason: '等待反馈' })
  fails(() => submit(pm, suspended), 409)
  const resumed = act(qa, 'bug.resume', ref(suspended))
  const fixed = act(dev, 'bug.fix', { ...ref(resumed), ...patch })
  fails(() => submit(dev, fixed), 409)
  const rejected = act(qa, 'bug.retest', { ...ref(fixed), ...verdict, pass: false, verdict: '仍有错误' })
  const returned = submit(pm, rejected, { by: '伪造', owner: '替补', block: false, runId: '未知', workRevision: 80 })
  fails(() => submit(dev, rejected), 409)
  assert.equal(returned.owner, '')
  assert.equal(returned.state, '待领取')
  assert.equal(returned.block, true)
  assert.deepEqual(returned.rounds, rejected.rounds)
  const [row] = data.handoffs
  assert.equal(data.handoffs.length, 1)
  assert.deepEqual([row.fromOwner, row.by, row.byId, row.workRevision, row.round, row.runId], [dev.name, pm.name, pm.id, returned.revision, 1, ''])
  assert.equal(row.id, returned.logs.at(-1).handoffId)
  assert.equal(row.id.length > 0, true)
  assert.equal(row.action, 'fix')
  assert.equal(row.workId, bug.id)
  const next = act(fixer, 'bug.claim', ref(returned))
  fails(() => submit(pm, next), 409)
  assert.equal(data.handoffs.length, 1)
})

test('同一文件多次引用原提案不丢逐条出处，变更评估保留首次估值和实际采纳版本', () => {
  const { data, act } = project()
  const source = { ...idea, externalId: 'shared', impact: '高', cost: '大', priority: '低' }
  const original = act(member, 'proposal.create', { ...source, period: 1 })
  const repeated = { ...source, observation: '第二轮补充' }
  const items = [source, repeated, { ...idea, title: '另一条未定级提案' }]
  const input = { name: '复用.json', period: 2, items, content: JSON.stringify(items) }
  const result = act(qa, 'proposal.import', input)
  const [first, last] = result.proposals
  assert.equal(first.id, original.id)
  assert.equal(result.file.count, 2)
  assert.deepEqual(result.file.itemIds, [first.id, first.id, last.id])
  assert.deepEqual(result.file.ids, [first.id, last.id])
  const after = { impact: '中', cost: '小', priority: '高' }
  const approved = act(pm, 'proposal.adopt', { ...ref(first), ...after, reason: '重新比对导出样本' })
  assert.deepEqual(approved.history[0].before, { impact: '高', cost: '大', priority: '低' })
  assert.deepEqual(approved.history[0].after, after)
  assert.equal(data.files[0].items[1].observation, repeated.observation)
  assert.equal(data.files[0].items[1].cost, source.cost)
  const copy = act(qa, 'proposal.import', input)
  assert.equal(copy.duplicate, true)
  assert.deepEqual(copy.file, result.file)
  assert.equal(copy.proposals[0].req, approved.req)
  assert.equal(copy.proposals[1].priority, '待评估')
  assert.equal(data.requirements.length, 1)
})

test('缺陷预指派仅允许管理人指定真人研发、管理员或有效修复端，领取绑定原始账号且交回须核对', () => {
  const { data, act } = project()
  const target = owner => ({ ...report, owner, assignedTo: other.name, assignedToId: other.id })
  for (const who of [member, dev, qa, release]) fails(() => act(who, 'bug.create', target(dev.name)), 403)
  data.members.push({ ...person('dev', '样例人'), example: true })
  for (const name of [qa.name, member.name, tester.name, '样例人', '未知']) fails(() => act(admin, 'bug.create', target(name)), 400)
  assert.equal(data.bugs.length, 0)
  const assigned = act(pm, 'bug.create', target(dev.name))
  assert.equal(assigned.assignedToId, dev.id)
  assert.equal(assigned.assignedTo, dev.name)
  assert.equal(assigned.state, '待领取')
  fails(() => act(dev, 'bug.handoff', { ...ref(assigned), ...handoff }), 403)
  fails(() => act(admin, 'bug.claim', ref(assigned)), 409)
  const sameName = { ...dev, id: 'replacement' }
  data.members[data.members.indexOf(dev)] = sameName
  fails(() => act(sameName, 'bug.claim', ref(assigned)), 409)
  fails(() => act(pm, 'bug.handoff', { ...ref(assigned), ...handoff }), 409)
  data.members[data.members.indexOf(sameName)] = dev
  assert.equal(act(dev, 'bug.claim', ref(assigned)).owner, dev.name)
  const delegated = act(admin, 'bug.create', target(fixer.name))
  assert.equal(delegated.assignedToId, fixer.id)
  const waiting = data.bugs[0]
  for (const change of [{ claimedAt: now }, { rounds: [patch] }, { assignedTo: other.name }, { round: 1 }, { code: 'previous' }]) {
    data.bugs[0] = { ...waiting, ...change }
    fails(() => act(pm, 'bug.handoff', { ...ref(delegated), ...handoff }), 409)
  }
  data.bugs[0] = waiting
  data.runs.push({ kind: 'bug', action: 'fix', workId: waiting.id, state: '已交回' })
  fails(() => act(admin, 'bug.handoff', { ...ref(delegated), ...handoff }), 409)
  data.runs.pop()
  data.agents[0].expiresAt = now
  fails(() => act(admin, 'bug.create', target(fixer.name)), 400)
  const returned = act(pm, 'bug.handoff', { ...ref(delegated), ...handoff })
  assert.equal(returned.owner, '')
  assert.equal(act(other, 'bug.claim', ref(returned)).owner, other.name)
  assert.equal(data.handoffs.length, 1)
  assert.equal(data.handoffs[0].fromOwnerId, fixer.id)
})

test('旧快照缺员可按原预指派、已领取或修复轮次核对交回，原始身份只来自项目记录', () => {
  for (const state of ['待领取', '修复中', '复测驳回']) {
    const { data, act } = project()
    let item = act(pm, 'bug.create', { ...report, owner: state === '待领取' ? dev.name : '' })
    if (state !== '待领取') item = act(dev, 'bug.claim', ref(item))
    if (state === '复测驳回') {
      const fix = act(dev, 'bug.fix', { ...ref(item), ...patch })
      item = act(qa, 'bug.retest', { ...ref(fix), pass: false, verdict: '仍有问题' })
      data.bugs[0].logs = []
    }
    data.members = data.members.filter(m => m.id !== dev.id)
    const input = { ...ref(item), ...handoff, fromOwnerId: admin.id, fromOwner: admin.name }
    fails(() => act(qa, 'bug.handoff', input), 403)
    const returned = act(pm, 'bug.handoff', input)
    const record = data.handoffs[0]
    assert.equal(record.fromOwnerId, dev.id)
    assert.equal(record.fromOwner, dev.name)
    assert.equal(record.by, pm.name)
    assert.deepEqual(returned.rounds, item.rounds)
    assert.equal(returned.block, true)
    const next = act(other, 'bug.claim', ref(returned))
    const updated = act(other, 'bug.fix', { ...ref(next), ...patch, build: 'replacement' })
    const closed = act(qa, 'bug.retest', { ...ref(updated), ...verdict })
    assert.equal(closed.id, item.id)
    assert.equal(closed.state, '已关闭')
    assert.equal(closed.rounds.at(-1).byId, other.id)
  }
})

test('修复和复测按权限控制，公开子任务可试配有效成员，停用人员始终排除', () => {
  const {act,data} = project()
  const restricted = { ...dev, profileId:'read-only', permissions:['bug'] }
  const observer = { ...qa, profileId:'report-only', permissions:['bug'] }
  const disabled = { ...other, disabled:true }
  data.members = data.members.map(m=>m===dev ? restricted : m===other ? disabled : m===qa ? observer : m)
  for (const m of [restricted,disabled]) fails(()=>act(pm,'bug.create',{...report,owner:m.name}),400)
  const open = act(pm,'bug.create',{...report,block:false})
  fails(()=>act(restricted,'bug.claim',ref(open)),403)
  fails(()=>act(disabled,'bug.claim',ref(open)),403)
  assert.equal(act(restricted,'bug.list',{state:'待我处理'}).total,0)
  const mine = act(admin,'bug.claim',ref(open))
  const fixed = act(admin,'bug.fix',{...ref(mine),...patch})
  assert.equal(act(observer,'bug.list',{state:'待我处理'}).total,0)
  fails(()=>act(observer,'bug.retest',{...ref(fixed),...verdict}),403)
  const v = act(pm,'version.create',plan)
  const req = act(pm,'requirement.create',{title:'列名顺序',version:v.name})
  const task = act(pm,'task.create',{req:req.id,revision:req.revision,title:'列顺序',end:'前端'})
  const preview = () => act(pm,'version.preview',{id:v.id,addExecutors:[restricted.name,disabled.name,observer.name]}).capacity
  const limited = preview()
  assert.deepEqual(limited.assignments,[{name:restricted.name,task:task.id,req:req.id,action:'开发'}])
  assert.equal(limited.excluded.length,2)
  assert.ok(limited.excluded.some(row=>row.name===disabled.name))
  restricted.permissions.push('develop')
  assert.equal(preview().assignments[0]?.task,task.id)
})

test('须知签收绑定指定账号，身份更换、停用和旧签字不放行，原签收证据可查', () => {
  const env = project()
  const {act,data} = env
  const signer = {...member,profileId:'review',permissions:[]}
  data.members[data.members.indexOf(member)] = signer
  const {version} = candidate(env,1,{signers:[signer.name]})
  const sign = who => act(who,'version.confirm',{...ref(version),noteRevision:version.noteRevision})
  const sameName = {...signer,id:'someone-else'}
  data.members[data.members.indexOf(signer)] = sameName
  fails(()=>sign(sameName),403)
  data.members[data.members.indexOf(sameName)] = signer
  const signed = sign(signer)
  const request = actionFor(act,signed)
  signer.disabled = true
  fails(()=>act(admin,'version.create',{...plan,name:'2.4',signers:[signer.name]}),400)
  const confirmation = act(admin,'version.check',ref(signed)).checks.find(c=>c.key==='confirmations')
  assert.equal(confirmation.ok,false)
  assert.ok(confirmation.detail.includes(signer.name))
  fails(()=>act(release,'version.release',request),409)
  assert.deepEqual(data.versions[0].confirmations,signed.confirmations)
  delete signer.disabled
  const archive = act(release,'version.release',actionFor(act,signed))
  assert.equal(archive.confirmations[0].byId,signer.id)
  signer.disabled = true
  fails(()=>act(release,'version.transition',{...ref(data.versions[0]),state:'待发布',reason:'修复'}),409)
  assert.deepEqual(data.releases[0],archive)
})

test('缺陷七态 · 四个可办状态原位恢复，只看阻塞排除已撤销和已关闭，重开保留原轮次',()=>{
  const {act}=project()
  const visible=()=>act(dev,'bug.list',{blocking:true}).items.map(row=>row.id)
  fails(()=>act(dev,'bug.list',{blocking:'true'}),400)
  function checkHold(item){
    assert.deepEqual(visible(),[item.id])
    const suspended=act(pm,'bug.suspend',{...ref(item),reason:'等待测试条件'})
    assert.equal(suspended.state,'已挂起')
    assert.equal(suspended.previousState,item.state)
    assert.deepEqual(visible(),[item.id])
    for(const who of [dev,qa,admin])assert.equal(act(who,'bug.list',{state:'待我处理'}).total,0)
    fails(()=>act(dev,'bug.claim',ref(suspended)),409)
    fails(()=>act(dev,'bug.fix',{...ref(suspended),...patch}),409)
    fails(()=>act(qa,'bug.retest',{...ref(suspended),...verdict}),409)
    const resumed=act(qa,'bug.resume',ref(suspended))
    for(const key of ['state','owner','assignedToId','claimedAt','round','rounds','fix','verdict'])assert.deepEqual(resumed[key],item[key])
    return resumed
  }
  const created=act(pm,'bug.create',{...report,owner:dev.name})
  const claimed=act(dev,'bug.claim',ref(checkHold(created)))
  const fixed=act(dev,'bug.fix',{...ref(checkHold(claimed)),...patch})
  const rejected=act(qa,'bug.retest',{...ref(checkHold(fixed)),pass:false,verdict:'未通过'})
  const retry=act(dev,'bug.fix',{...ref(checkHold(rejected)),...patch,build:'c2'})
  const pass=act(qa,'bug.retest',{...ref(retry),...verdict})
  assert.deepEqual(visible(),[])
  const again=act(pm,'bug.reopen',{...ref(pass),reason:'新入口复现'})
  assert.deepEqual(visible(),[created.id]);assert.equal(again.owner,'')
  const taken=act(other,'bug.claim',ref(again))
  const review=act(other,'bug.fix',{...ref(taken),...patch,build:'c3'})
  const paused=act(pm,'bug.suspend',{...ref(review),reason:'确认重复'})
  const canceled=act(qa,'bug.cancel',{...ref(paused),reason:'重复问题'})
  assert.deepEqual(visible(),[])
  assert.deepEqual(act(dev,'bug.list',{block:true,blocking:false}).groups,{'已撤销':1})
  assert.equal(canceled.rounds.at(-1).pass,undefined)
  const reopened=act(pm,'bug.reopen',{...ref(canceled),reason:'重新核实'})
  assert.deepEqual(reopened.rounds.map(r=>r.pass),[false,true,undefined])
  assert.deepEqual(visible(),[created.id])
  fails(()=>act(qa,'bug.retest',{...ref(reopened),...verdict}),409)
})
