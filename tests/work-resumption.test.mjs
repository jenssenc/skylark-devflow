import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { fixture, ref } from './fixture.mjs'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅在项目私有 PostgreSQL 的隔离 schema 验证' : false }

async function setup(t) {
  const f = await fixture(t)
  const { db, act, view, project } = f
  const { rows: [pg] } = await db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name, /^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL ' + pg.version + ' · ' + pg.name + ' · ' + f.url)
  const version = (await act('version.create', { name:'4.8.1', date:'2031-04-01' })).name
  const r = await act('requirement.create', { title:'保留当前筛选导出', version })
  const current = async () => (await view()).data.requirements.find(row => row.id === r.id)
  const parent = async () => ({ req:r.id, revision:(await current()).revision })
  const task = async (fields={}) => act('task.create', { ...await parent(), title:'生成导出文件', end:'后端', ...fields })
  const ask = async (...targets) => act('decision.create', { ...await parent(), tasks:targets.map(row => row.id),
    title:'空结果如何显示', options:['保留表头','返回空文件'] })
  const stored = async () => (await db.query('SELECT revision,state,' +
    '(SELECT count(*)::int FROM df_event WHERE project_id=$1) AS events,' +
    '(SELECT count(*)::int FROM df_operation WHERE project_id=$1) AS receipts FROM df_project WHERE id=$1',[project])).rows[0]
  return { ...f, current, parent, task, ask, stored, r }
}

test('工作项转换 · 等待中撤销预指派的委托，答复须保留阻塞并可核对交回', local, async t => {
  const { task, ask, act, view, grant, command, current, base, pm, call, stored } = await setup(t)
  const original = await grant('导出执行端', ['develop'])
  const replacement = await grant('替补执行端', ['develop'])
  await act('automation.policy', { id:'default', revision:0, mode:'auto' })
  const target = await task({owner:original.agent.name})
  const peer = await task({title:'独立下载提示', owner:replacement.agent.name})
  const question = await ask(target, peer)
  await call(base+'/agents/'+original.agent.id, undefined, pm, 200, 'DELETE')
  const payload = { ...ref(question), answer:'保留表头' }
  const op = 'line03-answer-reservation'
  const [first, repeat] = await Promise.all([1,2].map(() => command('decision.resolve', payload, pm, 200, op)))
  assert.deepEqual(first, repeat)
  const {data} = await view()
  const reserved = (await current()).tasks[0]
  assert.equal(reserved.owner, original.agent.name)
  assert.deepEqual(reserved.pendingDecisions, [])
  assert.equal(data.runs.length, 0)
  const queue = data.automationQueue.find(row => row.id === target.id)
  assert.equal(queue.claimable, false)
  const before = await stored()
  const denied = await command('automation.claim', {kind:'task', ...ref(reserved)}, replacement.headers, 409)
  assert.equal(denied.code, 'AUTOMATION_CONFLICT')
  assert.ok(isDeepStrictEqual(before, await stored()), '替补不能在核对前抢领')
  t.diagnostic('原委托已撤销 · 队列 ' + queue.reason + ' · 替补 ' + denied.code + ' · 答复 ' + JSON.stringify({ready:first.result.ready,blocked:first.result.blocked}))
  assert.deepEqual(first.result.ready, [peer.id])
  assert.deepEqual(first.result.blocked, [target.id])
  const saved = data.decisions.find(row => row.id === question.id)
  assert.deepEqual(saved.blocked, [target.id])
  assert.deepEqual(saved.ready, [peer.id])
  const released = await act('task.handoff', { ...ref(reserved), checked:true, reason:'原委托终止', summary:'尚未开工', next:'继续导出任务' })
  const claimed = await act('automation.claim', {kind:'task', ...ref(released)}, replacement.headers)
  assert.equal(claimed.run.workId, target.id)
  assert.equal(claimed.item.owner, replacement.agent.name)
  assert.equal((await view()).data.handoffs.at(-1).fromOwnerId, original.agent.id)
  assert.deepEqual((await call(base+'/operations/'+op, undefined, pm)).json, first)
  t.diagnostic('核对交回后替补领取原编号 ' + claimed.run.workId)
})

test('工作项转换 · 合并答复保留成员已接手的任务，已交付项由独立测试接续', local, async t => {
  const { task, ask, act, view, current, command, call, newUser, pm, base } = await setup(t)
  const dev = await newUser('line03-owner', '原开发', 'dev')
  const qa = await newUser('line03-check', '独立验证人', 'qa')
  const {user} = await view(dev)
  const pending = await task({owner:user.name})
  const other = await task({title:'下载提示',owner:user.name})
  const delivery = {code:'columns-1',build:'build-1',evidence:'下载提示已自测'}
  const sent = await act('task.deliver', {...ref(other), ...delivery}, dev)
  const first = await ask(pending), second = await ask(sent)
  await call(base+'/access', {action:'role',id:user.id,previous:'dev',role:'member'}, pm)
  const result = await act('decision.resolveGroup', {decisions:[ref(first),ref(second)],answer:'保留表头',reason:'统一导出规则'})
  const [working, submitted] = (await current()).tasks
  await command('task.deliver', {...ref(working),...delivery}, qa, 403)
  assert.equal((await act('task.deliver', {...ref(working),...delivery}, dev)).state,'待联调')
  const verified = await act('task.verify', {...ref(submitted),pass:true,evidence:'确认下载提示'}, qa)
  assert.equal(verified.state, '已完成')
  assert.equal(working.owner, user.name)
  assert.deepEqual(result.ready, [pending.id,other.id])
  assert.deepEqual(result.blocked, [])
  assert.deepEqual(result.decisions[0].ready, [pending.id])
  assert.deepEqual(result.decisions[1].ready, [other.id])
})

for (const count of [1,3]) test('工作项拆分 · 同一拆分标识的两行计划不能改成 ' + count + ' 行', local, async t => {
  const { parent, command, stored, current, pm, call, base } = await setup(t)
  const rows = ['查询','筛选','下载'].map(title => ({title,end:'后端'}))
  const batch = { ...await parent(), key:'columns', items:rows.slice(0,2) }
  const op = 'line03-split'
  const first = await command('task.create', batch, pm, 200, op)
  assert.deepEqual(await command('task.create', batch, pm, 200, op), first)
  const refreshed = { ...batch, ...await parent() }
  const again = await command('task.create', refreshed)
  assert.deepEqual(again.result.createdIds, first.result.createdIds)
  const before = await stored()
  const conflict = 'line03-size-change'
  const denied = await command('task.create', {...refreshed, items:rows.slice(0,count)}, pm, 409, conflict)
  assert.equal(denied.code, 'SPLIT_CONFLICT')
  assert.ok(isDeepStrictEqual(await stored(), before), '改行数被拒后，原编号、修订、事件和回执须保持不变')
  await call(base+'/operations/'+conflict, undefined, pm, 404)
  assert.deepEqual((await current()).tasks.map(item => item.id), first.result.createdIds)
  t.diagnostic('批次 2 → ' + count + ' · ' + denied.code + ' · 原编号 ' + first.result.createdIds)
})

test('工作项拆分 · 表单切换单行与多行时同一标识不创建第二份工作', local, async t => {
  const { parent, command, stored, pm } = await setup(t)
  const rows = ['查询','筛选'].map(title => ({title,end:'后端'}))
  const single = { ...rows[0] }, batch = { items:rows }
  for (const [key, plan, changed] of [['single',single,batch],['multi',batch,single]]) {
    await command('task.create', { ...await parent(), key, ...plan })
    const before = await stored()
    const denied = await command('task.create', { ...await parent(), key, ...changed }, pm, 409)
    assert.equal(denied.code, 'SPLIT_CONFLICT')
    assert.ok(isDeepStrictEqual(before, await stored()))
  }
})
