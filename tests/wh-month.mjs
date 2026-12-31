import { randomUUID } from 'node:crypto'
import { ref } from './fixture.mjs'

export const estimate = personDays => ({ workEstimate: { personDays, before: [null, null, null, null, null] } })

export async function monthlyWork(service) {
  const { call, act, view, project, pm } = service
  const member = async (username, name, role) => {
    const account = { username, name, role, password: randomUUID() }
    await call(service.base + '/members', account, pm)
    const headers = await service.login(username, account.password)
    return { account, headers, id: (await view(headers)).user.id }
  }
  const owner = await member('monthly-owner', '主开发', 'dev')
  const helper = await member('monthly-helper', '接口开发', 'dev')
  const month = '2025-03'
  const report = async (search = '') => (await call('/wh/report?projectId=' + project + '&month=' + month + search, undefined, pm)).json
  const log = async (headers, targetId, workDate, personDays, targetKind = 'requirement', workKind = '需求开发') =>
    (await call('/wh/entries', { action: 'create', operationId: randomUUID(), projectId: project, workDate, targetId, targetKind, workKind, personDays }, headers)).json.result
  const planningYear = new Date().getUTCFullYear() + 1
  const planningMonth = planningYear + '-03'
  const version = (await act('version.create', { name: '3.1', date: planningYear + '-12-20' })).name
  const row = await act('requirement.create', { title: '账单核对', ends: ['前端'] })
  await log(pm, row.id, '2025-02-28', 0.4, 'requirement', '需求分析')
  await call('/wh/plan', { projectId: project, operationId: randomUUID(), action: 'estimate', req: row.id, entries: [null, null, null, 0.5, null] }, pm)
  const scheduled = await act('requirement.schedule', { ...ref(row), version })
  const main = await act('requirement.claim', { ...ref(scheduled), expectedTestDate: planningMonth + '-15', ...estimate(1.5) }, owner.headers)
  const task = await act('task.create', { req: main.id, revision: main.revision, title: '子项接口', end: '后端', owner: helper.account.name }, owner.headers)
  const planned = await act('task.plan', { ...ref(task), ...estimate(2) }, helper.headers)
  await log(helper.headers, task.id, '2025-03-03', 0.35, 'task')
  const reassigned = await act('task.reassign', { ...ref(planned), owner: owner.account.name, checked: true }, owner.headers)
  const interim = await report('&reqId=' + row.id)
  const interimPlan = (await call('/wh/plan?projectId=' + project, undefined, pm)).json
  await act('task.plan', { ...ref(reassigned), ...estimate(1.25) }, owner.headers)
  const updated = (await view()).data.requirements.find(item => item.id === main.id)
  const second = await act('task.create', { req: main.id, revision: updated.revision, title: '子项核对', end: '后端' }, owner.headers)
  await act('task.claim', { ...ref(second), ...estimate(0.5) }, helper.headers)
  const late = await act('requirement.create', { title: '月末结算', version, ends: ['后端'] })
  await log(helper.headers, late.id, '2025-03-28', 2)
  await log(owner.headers, task.id, '2025-03-09', 0.45, 'task')
  await log(owner.headers, row.id, '2025-03-10', 1.1)
  await log(helper.headers, second.id, '2025-03-15', 0.3, 'task')
  await log(pm, row.id, '2025-03-01', 0.2, 'requirement', '需求分析')
  await log(pm, 'MEETING', '2025-03-02', 0.15, 'other', '其他')
  await log(owner.headers, row.id, '2025-04-01', 3)
  return { month, planningMonth, main, task, second, late, owner, helper, interim, interimPlan, report, log }
}
