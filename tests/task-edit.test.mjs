import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref } from './fixture.mjs'
import { session, web } from '../src/work/workspace.fixture.mjs'

async function createAccount(f, username, name, role, { platformAdmin = false } = {}) {
  const password = randomUUID()
  const { id } = (await f.call('/admin', { action: 'create', username, password, name }, f.pm)).json
  if (platformAdmin) await f.call('/admin', { action: 'account', id, revision: 1, change: 'promote' }, f.pm)
  await f.call('/admin', { action: 'access', id, projectId: f.project, previous: null, next: { role, profileId: null } }, f.pm)
  const headers = await f.login(username, password)
  return { account: { username, password }, headers }
}

test('task.edit 权限矩阵、状态保护、依赖校验与修订冲突', async t => {
  const f = await fixture(t)
  const devCreator = (await createAccount(f, 'task-dev-creator', '周创建', 'dev')).headers
  const devOther = (await createAccount(f, 'task-dev-other', '吴研发', 'dev')).headers
  const qaUser = (await createAccount(f, 'task-qa', '郑测试', 'qa')).headers
  const pmOnly = (await createAccount(f, 'task-pm', '冯产品', 'pm')).headers
  const projectAdmin = (await createAccount(f, 'task-proj-admin', '沈项目管', 'admin')).headers
  const platformMember = (await createAccount(f, 'task-plat-admin', '韩平台管', 'member', { platformAdmin: true })).headers
  const agent = await f.grant('拆分开发Agent', ['plan', 'develop'])

  const ver = await f.act('version.create', { name: '1.3.0', date: '2030-09-01' })
  const req0 = await f.act('requirement.create', { title: '订单明细导出', version: ver.name, ends: ['前端', '后端'] })
  // devCreator claims the requirement and splits two subtasks t1, t2
  const req1 = await f.act('requirement.claim', { ...ref(req0) }, devCreator)
  const t1 = await f.act('task.create', {
    req: req1.id,
    revision: req1.revision,
    title: '导出接口初始版',
    end: '后端',
    desc: '支持按状态筛选',
    criteria: ['接口返回 200'],
  }, devCreator)
  const req2 = (await f.view()).data.requirements.find(r => r.id === req1.id)
  const t2 = await f.act('task.create', {
    req: req2.id,
    revision: req2.revision,
    title: '前端导出按钮',
    end: '前端',
  }, devCreator)

  const getTask = async id => (await f.view()).data.requirements.find(r => r.id === req1.id).tasks.find(x => x.id === id)

  // 1. Unauthorized roles MUST be rejected (403): other dev, qa, non-creator pm, external agent
  for (const [label, headers] of [
    ['非创建人研发', devOther],
    ['测试成员', qaUser],
    ['非创建人产品', pmOnly],
    ['外部 Agent', agent.headers],
  ]) {
    const res = await f.command('task.edit', { ...ref(t1), title: '越权修改-' + label }, headers, 403)
    assert.match(res.error, /创建人|管理员|有效|授权/, label + ' 不应允许编辑子任务')
  }

  // 2. Creator (plain dev) CAN edit title, end, desc, criteria, expectedTestDate, dependsOn
  const editedByCreator = await f.act('task.edit', {
    ...ref(t1),
    title: '导出接口支持时间筛选',
    end: '数据',
    desc: '增加预计提测日与工时列',
    criteria: ['接口返回 200', '包含排期与工时'],
    expectedTestDate: '2030-08-18',
    dependsOn: [t2.id],
  }, devCreator)
  assert.equal(editedByCreator.title, '导出接口支持时间筛选')
  assert.equal(editedByCreator.end, '数据')
  assert.equal(editedByCreator.desc, '增加预计提测日与工时列')
  assert.deepEqual(editedByCreator.criteria, ['接口返回 200', '包含排期与工时'])
  assert.equal(editedByCreator.expectedTestDate, '2030-08-18')
  assert.deepEqual(editedByCreator.dependsOn, [t2.id])
  assert.equal(editedByCreator.revision, t1.revision + 1)
  // Requirement ends auto-includes new end '数据'
  const parentAfter = (await f.view()).data.requirements.find(r => r.id === req1.id)
  assert.ok(parentAfter.ends.includes('数据'))

  // 3. Stale revision -> 409; unchanged content -> 400; self-dependency cycle -> 400
  await f.command('task.edit', { ...ref(t1), title: '旧修订提交' }, devCreator, 409)
  await f.command('task.edit', { ...ref(editedByCreator), title: editedByCreator.title }, devCreator, 400)
  await f.command('task.edit', { ...ref(editedByCreator), dependsOn: [t1.id] }, devCreator, 400)

  // 4. Project admin (non-creator) CAN edit
  const editedByProjAdmin = await f.act('task.edit', {
    ...ref(editedByCreator),
    title: '项目管理员调整后的标题',
    dependsOn: [],
  }, projectAdmin)
  assert.equal(editedByProjAdmin.title, '项目管理员调整后的标题')
  assert.deepEqual(editedByProjAdmin.dependsOn, [])

  // 5. Platform admin with ordinary project 'member' role (non-creator) CAN edit
  const editedByPlatAdmin = await f.act('task.edit', {
    ...ref(editedByProjAdmin),
    title: '平台管理员调整后的标题',
    desc: '补充边界情况说明',
  }, platformMember)
  assert.equal(editedByPlatAdmin.title, '平台管理员调整后的标题')
  assert.equal(editedByPlatAdmin.desc, '补充边界情况说明')

  // 6. Claimed task (进行中): title/desc/expectedTestDate editable, dependsOn change rejected (409)
  const claimed = await f.act('task.claim', { ...ref(editedByPlatAdmin) }, devOther)
  await f.command('task.edit', { ...ref(claimed), dependsOn: [t2.id] }, projectAdmin, 409)
  const editedInProgress = await f.act('task.edit', {
    ...ref(claimed),
    title: '开发中补充的标题',
    expectedTestDate: '2030-08-20',
  }, devCreator)
  assert.equal(editedInProgress.title, '开发中补充的标题')
  assert.equal(editedInProgress.expectedTestDate, '2030-08-20')

  // 7. Delivered & integrated (待测试): title/criteria editable, expectedTestDate rejected (409)
  const delivered = await f.act('task.deliver', {
    ...ref(editedInProgress),
    code: 'abc1234',
    evidence: '本地导出通过',
  }, devOther)
  const integrated = await f.act('task.integrate', { ...ref(delivered) }, f.pm)
  assert.equal(integrated.state, '待测试')
  await f.command('task.edit', { ...ref(integrated), expectedTestDate: '2030-08-25' }, projectAdmin, 409)
  const editedInTest = await f.act('task.edit', {
    ...ref(integrated),
    title: '提测后微调标题',
    criteria: ['接口返回 200', '包含排期与工时', '文件名带时间段'],
  }, projectAdmin)
  assert.equal(editedInTest.title, '提测后微调标题')
  assert.equal(editedInTest.criteria.length, 3)

  // 8. Verified & completed (已完成): editing rejected (409)
  const verified = await f.act('task.verify', {
    ...ref(editedInTest),
    pass: true,
    evidence: '独立复测通过',
    criteria: editedInTest.criteria,
  }, qaUser)
  assert.equal(verified.state, '已完成')
  await f.command('task.edit', { ...ref(verified), title: '完成后尝试篡改' }, projectAdmin, 409)
  await f.command('task.edit', { ...ref(verified), title: '完成后尝试篡改' }, platformMember, 409)
  assert.equal((await getTask(t1.id)).title, '提测后微调标题')

  // 9. Direct execution task cannot be edited via task.edit
  const reqDirect0 = await f.act('requirement.create', { title: '直接交付需求', version: ver.name, ends: ['前端'] })
  const reqDirect1 = await f.act('requirement.claim', { ...ref(reqDirect0) }, devCreator)
  const directTask = await f.act('requirement.deliver', {
    ...ref(reqDirect1),
    code: 'def5678',
    evidence: '直接交付完成',
  }, devCreator)
  assert.equal(directTask.direct, true)
  await f.command('task.edit', { ...ref(directTask), title: '改直接任务' }, projectAdmin, 409)
})

test('实页 E2E · 创建人、项目管理员可打开编辑子任务并保存，非创建人普通成员不显示编辑按钮', { timeout: 90000 }, async t => {
  const f = await session(t)
  const open = await web(t)
  const devCreator = await createAccount(f, 'e2e-task-creator', '林创建', 'dev')
  const devOther = await createAccount(f, 'e2e-task-other', '何开发', 'dev')
  const projectAdmin = await createAccount(f, 'e2e-task-admin', '陆管理', 'admin')
  const platformMember = await createAccount(f, 'e2e-task-plat', '宋平台管', 'member', { platformAdmin: true })

  const ver = await f.act('version.create', { name: '2.0.0', date: '2030-10-01' })
  const r0 = await f.act('requirement.create', { title: '实页子任务编辑核验', version: ver.name, ends: ['前端', '后端'] })
  const r1 = await f.act('requirement.claim', { ...ref(r0) }, devCreator.headers)
  const task = await f.act('task.create', {
    req: r1.id,
    revision: r1.revision,
    title: '原始子任务名称',
    end: '前端',
    desc: '原始交付要求',
    criteria: ['原条款一'],
  }, devCreator.headers)

  // 1. Non-creator dev does NOT see 编辑子任务 button
  const otherPage = await open(f, 'detail/' + r1.id, devOther.account)
  await otherPage.locator('.subtask').filter({ hasText: '原始子任务名称' }).click()
  const otherDlg = otherPage.getByRole('dialog')
  await otherDlg.waitFor()
  assert.equal(await otherDlg.getByRole('button', { name: '编辑子任务' }).count(), 0)
  await otherPage.keyboard.press('Escape')

  // 2. Creator dev sees 编辑子任务, edits title/desc/criteria, saves and verifies update
  const creatorPage = await open(f, 'detail/' + r1.id, devCreator.account)
  await creatorPage.locator('.subtask').filter({ hasText: '原始子任务名称' }).click()
  const creatorDlg = creatorPage.getByRole('dialog')
  await creatorDlg.waitFor()
  await creatorDlg.getByRole('button', { name: '编辑子任务' }).click()

  const editDlg = creatorPage.getByRole('dialog', { name: '编辑子任务' })
  await editDlg.waitFor()
  await editDlg.getByLabel('子任务名称').fill('创建人修改后的子任务')
  await editDlg.getByLabel('补充说明（可选）').fill('更新后的交付要求说明')
  await editDlg.getByLabel('验收条款').fill('新条款一\n新条款二')
  await editDlg.getByRole('button', { name: '保存修改' }).click()
  await editDlg.waitFor({ state: 'hidden' })
  await creatorPage.locator('.subtask').filter({ hasText: '创建人修改后的子任务' }).waitFor()

  // 3. Project admin also sees 编辑子任务 and can edit the same subtask
  const adminPage = await open(f, 'detail/' + r1.id, projectAdmin.account)
  await adminPage.locator('.subtask').filter({ hasText: '创建人修改后的子任务' }).click()
  const adminDlg = adminPage.getByRole('dialog')
  await adminDlg.waitFor()
  await adminDlg.getByRole('button', { name: '编辑子任务' }).click()
  const adminEdit = adminPage.getByRole('dialog', { name: '编辑子任务' })
  await adminEdit.waitFor()
  await adminEdit.getByLabel('子任务名称').fill('项目管理员定稿子任务')
  await adminEdit.getByRole('button', { name: '保存修改' }).click()
  await adminEdit.waitFor({ state: 'hidden' })
  await adminPage.locator('.subtask').filter({ hasText: '项目管理员定稿子任务' }).waitFor()

  // 4. Platform admin (with plain project 'member' role) also sees 编辑子任务 and can edit
  const platPage = await open(f, 'detail/' + r1.id, platformMember.account)
  await platPage.locator('.subtask').filter({ hasText: '项目管理员定稿子任务' }).click()
  const platDlg = platPage.getByRole('dialog')
  await platDlg.waitFor()
  await platDlg.getByRole('button', { name: '编辑子任务' }).click()
  const platEdit = platPage.getByRole('dialog', { name: '编辑子任务' })
  await platEdit.waitFor()
  await platEdit.getByLabel('子任务名称').fill('平台管理员最终子任务')
  await platEdit.getByRole('button', { name: '保存修改' }).click()
  await platEdit.waitFor({ state: 'hidden' })
  await platPage.locator('.subtask').filter({ hasText: '平台管理员最终子任务' }).waitFor()

  const finalTask = (await f.view()).data.requirements.find(r => r.id === r1.id).tasks.find(x => x.id === task.id)
  assert.equal(finalTask.title, '平台管理员最终子任务')
  assert.equal(finalTask.desc, '更新后的交付要求说明')
  assert.deepEqual(finalTask.criteria, ['新条款一', '新条款二'])
})
