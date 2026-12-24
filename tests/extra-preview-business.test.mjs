import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import { handle as extra } from '../server/extra/index.ts'
import { handle as work } from '../server/work/index.ts'

const now = '2026-12-23T10:00:00.000Z'
const human = role => ({ id: 'preview-' + role, name: role, role, kind: 'human' })
const pm = human('pm'), dev = human('dev'), qa = human('qa'), release = human('release')
const ref = row => ({ id: row.id, revision: row.revision })
const check = (result, key) => result.checks.find(row => row.key === key)
const review = result => result.comparison.find(row => row.key === 'retest')

// Invoke the business handlers directly. No database, fixture, or server is used.
function project() {
  const data = { ...emptyData(), members: [pm, dev, qa, release] }
  const ctx = {
    data, actor: pm, now, prefix: 'PREVIEW', projectId: 'preview-business',
    emit(type, detail) { data.events.push({ type, detail }) },
    dispatch(type, payload) {
      return ['requirement', 'task', 'decision'].includes(type.split('.')[0])
        ? work(ctx, type, payload) : extra(ctx, type, payload)
    },
  }
  const act = (actor, type, payload) => {
    ctx.actor = actor
    return structuredClone(ctx.dispatch(type, payload))
  }
  const version = act(release, 'version.create', {
    name: '1.7.0', date: '2026-12-28T18:00', note: '核对当前构建与回退依据',
  })
  const signed = act(release, 'version.confirm', { ...ref(version), noteRevision: version.noteRevision })
  return { data, act, version: signed }
}

function accepted(env, title = '核对导出字段') {
  const { data, act, version } = env
  const created = act(pm, 'requirement.create', { title, version: version.name })
  const split = act(pm, 'task.create', {
    req: created.id, revision: created.revision, title: title + '实现', end: '前端', criteria: ['仅导出可见列'],
  })
  const claimed = act(dev, 'task.claim', ref(split))
  const submitted = act(dev, 'task.deliver', {
    ...ref(claimed), code: 'code-' + split.id, build: 'build-' + split.id, evidence: '已核对可见列',
  })
  act(qa, 'task.verify', { ...ref(submitted), pass: true, evidence: '独立比对通过' })
  const req = data.requirements.find(row => row.id === created.id)
  act(pm, 'requirement.accept', { ...ref(req), evidence: '产品逐项验收通过' })
  return req
}

function simulate(env, fields = {}) {
  const before = structuredClone(env.data)
  const result = env.act(pm, 'version.preview', { id: env.version.id, ...fields })
  assert.deepEqual(env.data, before, '预演不能修改业务事实或发布记录')
  return result
}

test('产品撤回验收后预演列出需求，重新验收才清除复核项', () => {
  const env = project(), { act, data, version } = env
  const req = accepted(env)
  assert.equal(act(release, 'version.check', ref(version)).ready, true)
  const tasks = structuredClone(req.tasks)
  act(pm, 'requirement.move', { ...ref(req), stage: '待测试', reason: '重新核对产品验收结果' })
  assert.deepEqual(req.tasks, tasks)
  const result = simulate(env)
  assert.equal(result.after.ready, false)
  assert.equal(check(result.after, 'evidence').ok, true)
  assert.deepEqual(check(result.after, 'acceptance').ids, [req.id])
  assert.equal(review(result).before, req.id)
  assert.equal(review(result).after, req.id)
  assert.match(review(result).detail, /验收|复核/)
  assert.throws(() => act(release, 'version.release', {
    ...ref(version), build: 'release-1', noteRevision: version.noteRevision,
    scopeRevision: result.after.scopeRevision, published: true, rollbackChecked: true,
  }), error => error.status === 409 && error.code === 'RELEASE_BLOCKED')
  assert.equal(data.releases.length, 0)
  act(pm, 'requirement.accept', { ...ref(req), evidence: '产品重新验收通过' })
  const restored = simulate(env)
  assert.equal(restored.after.ready, true)
  assert.equal(review(restored).after, '无')
})

test('任务复验通过仍保留未重新签收的产品验收项', () => {
  const env = project(), { act } = env
  const req = accepted(env)
  const task = req.tasks[0]
  act(qa, 'task.invalidate', { ...ref(task), reason: '重新核对导出行为' })
  const pending = simulate(env)
  assert.deepEqual(check(pending.after, 'evidence').ids, [task.id])
  assert.ok(review(pending).after.includes(task.id))
  assert.ok(review(pending).after.includes(req.id))
  act(qa, 'task.verify', { ...ref(task), pass: true, evidence: '本轮复验通过' })
  const verified = simulate(env)
  assert.equal(check(verified.after, 'evidence').ok, true)
  assert.equal(verified.after.ready, false)
  assert.equal(review(verified).after, req.id)
  act(pm, 'requirement.accept', { ...ref(req), evidence: '重新确认产品结果' })
  assert.equal(review(simulate(env)).after, '无')
})

test('延期预演只从调整后清单去除对应产品验收项', () => {
  const env = project(), { act } = env
  const one = accepted(env, '可见列'), two = accepted(env, '导出顺序')
  for (const req of [one, two]) {
    act(pm, 'requirement.move', { ...ref(req), stage: '待测试', reason: '复核产品验收' })
  }
  const originalIds = env.data.requirements.map(req => req.id)
  const result = simulate(env, { defer: [one.id] })
  assert.deepEqual(check(result.before, 'acceptance').ids, originalIds)
  assert.deepEqual(check(result.after, 'acceptance').ids, [two.id])
  assert.equal(review(result).before, originalIds.join('、'))
  assert.equal(review(result).after, two.id)
  assert.equal(result.after.ready, false)
})

test('存量签收失效时预演保留门禁标出的待复核需求', () => {
  const env = project()
  const req = accepted(env)
  // Exercise an incomplete stored receipt already rejected by the release gate.
  delete req.acceptance.scopeRevision
  const result = simulate(env)
  const acceptance = check(result.after, 'acceptance')
  assert.equal(check(result.after, 'evidence').ok, true)
  assert.deepEqual(acceptance.recheckIds, [req.id])
  assert.equal(result.after.ready, false)
  assert.equal(review(result).before, req.id)
  assert.equal(review(result).after, req.id)
})

test('同一需求同时缺少交付与验收时复核清单只列一次', () => {
  const env = project()
  const req = env.act(pm, 'requirement.create', { title: '尚未拆分的需求', version: env.version.name })
  const result = simulate(env)
  assert.deepEqual(check(result.after, 'evidence').ids, [req.id])
  assert.deepEqual(check(result.after, 'acceptance').ids, [req.id])
  assert.equal(review(result).before, req.id)
  assert.equal(review(result).after, req.id)
  assert.equal(result.after.ready, false)
})
