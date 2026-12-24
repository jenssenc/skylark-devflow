import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import { projectContext } from '../server/projects.ts'

const person = (id, name, role = 'member') => ({ id, name, role, kind: 'human' })
const product = person('identity-pm', '产品负责人', 'pm')
const author = person('identity-author', '原提出人')
const ref = row => ({ id: row.id, revision: row.revision })

// Use the actual synchronous dispatcher and permission checks. These snapshots
// are private to each test and never create a database, schema or API server.
function setup() {
  const data = emptyData()
  data.members = [product, author]
  data.versions = [{ id: 'identity-version', name: '1.0.0', state: '进行中', revision: 1 }]
  const context = actor => projectContext('work-identity-test', 'DF', data, actor)
  const act = (actor, type, payload) => context(actor).dispatch(type, payload)
  const reject = (actor, type, payload, status = 403, code = 'FORBIDDEN') => {
    const before = structuredClone(data)
    assert.throws(() => act(actor, type, payload), error => error.status === status && error.code === code)
    assert.deepEqual(data, before, '拒绝不得改动业务快照或事件')
  }
  const requirement = act(author, 'requirement.create', { title: '按实际权限导出' })
  const replace = member => { data.members = [product, member] }
  return { data, context, act, reject, requirement, replace }
}

test('R04 提出人同名替换后不能编辑原需求，传入原身份字段不授予权限', () => {
  const { requirement, replace, reject } = setup()
  const replacement = person('identity-replacement', author.name)
  replace(replacement)
  reject(replacement, 'requirement.edit', { ...ref(requirement), desc: '他人改写',
    author: author.name, authorId: author.id, byId: author.id, role: 'pm' })
})

test('R04 原提出人改名后按稳定身份继续编辑，历史姓名与原编号保留', () => {
  const { requirement, replace, act } = setup()
  const renamed = { ...author, name: '提出人的新姓名' }
  replace(renamed)
  const originalId = requirement.id
  act(renamed, 'requirement.edit', { ...ref(requirement), desc: '只导出有权访问的字段' })
  assert.equal(requirement.id, originalId)
  assert.equal(requirement.authorId, author.id)
  assert.equal(requirement.author, author.name)
  assert.equal(requirement.logs[0].by, author.name)
  assert.equal(requirement.logs.at(-1).byId, author.id)
  assert.equal(requirement.logs.at(-1).by, renamed.name)
})

test('R04 旧需求缺 authorId 时按原创建记录拒绝同名替换成员', () => {
  const { requirement, replace, reject } = setup()
  delete requirement.authorId
  const replacement = person('identity-replacement', author.name)
  replace(replacement)
  reject(replacement, 'requirement.edit', { ...ref(requirement), title: '冒用提出人' })
})

test('R04 旧需求缺 authorId 时原创建记录允许真实提出人改名后编辑', () => {
  const { requirement, replace, act } = setup()
  delete requirement.authorId
  const renamed = { ...author, name: '旧需求提出人的新姓名' }
  replace(renamed)
  act(renamed, 'requirement.edit', { ...ref(requirement), title: '权限与筛选导出' })
  assert.equal(requirement.title, '权限与筛选导出')
  assert.equal(requirement.logs.at(-1).byId, author.id)
})

test('R04 当前 authorId 优先于旧创建记录，PM 保留产品编辑权', () => {
  const { requirement, act, reject, data } = setup()
  const stale = person('identity-stale', '历史提出人')
  data.members.push(stale)
  requirement.logs[0].byId = stale.id
  reject(stale, 'requirement.edit', { ...ref(requirement), desc: '沿用旧创建身份' })
  act(author, 'requirement.edit', { ...ref(requirement), desc: '当前提出人的补充' })
  act(product, 'requirement.edit', { ...ref(requirement), desc: '产品负责人复核' })
  assert.equal(requirement.authorId, author.id)
  assert.equal(requirement.logs.at(-1).byId, product.id)
})

test('R04 身份核对不绕过旧修订、重发与当前角色撤权', () => {
  const { requirement, act, reject, replace } = setup()
  const initial = ref(requirement)
  const payload = { ...initial, desc: '补充权限限制' }
  act(author, 'requirement.edit', payload)
  assert.equal(requirement.revision, initial.revision + 1)
  assert.equal(requirement.history.length, 1)
  reject(author, 'requirement.edit', payload, 409, 'REVISION_CONFLICT')
  const restricted = { ...author, profileId: 'identity-profile', permissions: [] }
  replace(restricted)
  reject(restricted, 'requirement.edit', { ...ref(requirement), desc: '撤权后的编辑' }, 403, 'ROLE_PERMISSION')
  replace(author)
  act(author, 'requirement.edit', { ...ref(requirement), desc: '恢复授权后核对最新修订' })
  assert.equal(requirement.history.length, 2)
})

test('R04 提出人身份不扩大已否决或已排期需求的编辑范围', () => {
  const { requirement, act, reject } = setup()
  act(product, 'requirement.reject', { ...ref(requirement), reason: '等待重新确认目标' })
  reject(author, 'requirement.edit', { ...ref(requirement), title: '已否决后改写' })
  act(product, 'requirement.restore', ref(requirement))
  act(author, 'requirement.edit', { ...ref(requirement), title: '恢复评估后补充' })
  act(product, 'requirement.schedule', { ...ref(requirement), version: '1.0.0' })
  reject(author, 'requirement.edit', { ...ref(requirement), title: '已排期后改写' })
  act(product, 'requirement.edit', { ...ref(requirement), title: '产品负责人调整范围' })
  assert.equal(requirement.state, '已排期')
})

test('R04 原提出人停用或移出后不能沿旧身份编辑，产品负责人可接续', () => {
  const { requirement, replace, reject, act, data } = setup()
  const disabled = { ...author, disabled: true }
  replace(disabled)
  reject(disabled, 'requirement.edit', { ...ref(requirement), desc: '停用账号改写' })
  data.members = [product]
  reject(author, 'requirement.edit', { ...ref(requirement), desc: '移出后旧会话改写' })
  act(product, 'requirement.edit', { ...ref(requirement), desc: '保留原提出人后接续' })
  assert.equal(requirement.authorId, author.id)
})

test('R04 无稳定身份的历史需求不按当前同名成员授予编辑权，PM 可接续', () => {
  const { requirement, act, reject, replace } = setup()
  delete requirement.authorId
  delete requirement.logs[0].byId
  const replacement = person('identity-replacement', author.name)
  replace(replacement)
  reject(replacement, 'requirement.edit', { ...ref(requirement), desc: '按同名身份改写历史' })
  replace(author)
  reject(author, 'requirement.edit', { ...ref(requirement), desc: '未核对身份的历史编辑' })
  act(product, 'requirement.edit', { ...ref(requirement), desc: '产品负责人接续旧历史需求' })
  assert.equal(requirement.desc, '产品负责人接续旧历史需求')
})

test('R04 否决已读仍按原收件人核对，重复读取保留第一次时间与业务修订', () => {
  const { requirement, act, reject, replace, context, data } = setup()
  act(product, 'requirement.reject', { ...ref(requirement), reason: '先核对已有能力' })
  const notice = requirement.rejections[0]
  const payload = { ...ref(requirement), rejectionRevision: notice.revision }
  const replacement = person('identity-replacement', author.name)
  replace(replacement)
  reject(replacement, 'requirement.readRejection', payload)
  const renamed = { ...author, name: '提出人的新姓名' }
  replace(renamed)
  const first = context(renamed)
  first.now = '2030-01-01T00:00:00.000Z'
  first.dispatch('requirement.readRejection', payload)
  const snapshot = structuredClone(data)
  const retry = context(renamed)
  retry.now = '2030-01-02T00:00:00.000Z'
  retry.dispatch('requirement.readRejection', payload)
  assert.deepEqual(data, snapshot)
  assert.equal(notice.readAt, first.now)
  assert.equal(requirement.revision, payload.revision)
})
