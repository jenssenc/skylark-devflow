import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, ref } from './fixture.mjs'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅在项目私有 PostgreSQL 的隔离 schema 验证' : false }

test('工作项修订 · 合并答复同一任务的多项等待只更新该任务一次', local, async t => {
  const f = await fixture(t)
  const { db, act, view, pm } = f
  const { rows: [pg] } = await db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name, /^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL ' + pg.version + ' · ' + pg.name + ' · ' + f.url)

  const version = (await act('version.create', { name:'4.8.1', date:'2031-04-01' })).name
  const requirement = await act('requirement.create', { title:'保留当前筛选导出', version })
  const task = await act('task.create', { req:requirement.id, revision:requirement.revision, title:'生成导出文件', end:'后端' })
  const first = await act('decision.create', { req:requirement.id, revision:(await view()).data.requirements[0].revision,
    task:task.id, title:'空结果如何显示', options:['保留表头','返回空文件'] })
  const current = (await view()).data.requirements[0]
  const second = await act('decision.create', { req:requirement.id, revision:current.revision,
    task:task.id, title:'空结果如何显示', options:['保留表头','返回空文件'] })
  const before = (await view()).data.requirements[0].tasks[0]
  const resolved = await act('decision.resolveGroup', { decisions:[ref(first),ref(second)], answer:'保留表头', reason:'两项等待采用相同规则' }, pm)
  const after = (await view()).data.requirements[0].tasks[0]

  assert.deepEqual(resolved.ready, [task.id])
  assert.deepEqual(resolved.blocked, [])
  assert.equal(after.revision, before.revision + 1, '一次合并答复对同一任务应只形成一次修订')
  assert.equal(after.state, '待领取')
  assert.deepEqual(after.pendingDecisions, [])
  assert.equal((await view()).data.events.filter(event => event.type === 'decision.resolve').length, 2)
})

test('工作项转换 · 等待决定时领取明确拒绝且不写入，答复后同一任务恢复可领', local, async t => {
  const f = await fixture(t)
  const { db, act, view, pm, newUser, base, url } = f
  const developer = await newUser('line03-dev', '接续开发者', 'dev')
  const { rows: [pg] } = await db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name, /^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL ' + pg.version + ' · ' + pg.name + ' · ' + f.url)

  const version = (await act('version.create', { name:'4.8.2', date:'2031-04-02' })).name
  const requirement = await act('requirement.create', { title:'保留当前筛选导出', version })
  const task = await act('task.create', { req:requirement.id, revision:requirement.revision, title:'生成导出文件', end:'后端' })
  const question = await act('decision.create', { req:requirement.id, revision:(await view()).data.requirements[0].revision,
    task:task.id, title:'空结果如何显示', options:['保留表头','返回空文件'] })
  const waiting = (await view()).data.requirements[0].tasks[0]
  assert.deepEqual(waiting.pendingDecisions, [question.id])

  const { rows:[before] } = await db.query('SELECT revision,state,(SELECT count(*)::int FROM df_event WHERE project_id=$1) AS events,'+
    '(SELECT count(*)::int FROM df_operation WHERE project_id=$1) AS receipts FROM df_project WHERE id=$1',[f.project])
  const operationId = 'line03-waiting-claim'
  const rejectedResponse = await fetch(url + '/api' + base + '/commands', { method:'POST',
    headers:{...developer,'content-type':'application/json'},
    body:JSON.stringify({ operationId, type:'task.claim', payload:ref(waiting) }) })
  const rejected = await rejectedResponse.json()
  assert.equal(rejectedResponse.status, 409)
  assert.equal(rejected.code, 'BLOCKED')
  assert.equal(rejected.error, '任务仍在等待协助或决策')
  const { rows:[afterRejected] } = await db.query('SELECT revision,state,(SELECT count(*)::int FROM df_event WHERE project_id=$1) AS events,'+
    '(SELECT count(*)::int FROM df_operation WHERE project_id=$1) AS receipts FROM df_project WHERE id=$1',[f.project])
  assert.deepEqual(afterRejected, before, '领取拒绝不得更改项目、事件或回执')
  const stillWaiting = (await view()).data.requirements[0].tasks[0]
  assert.equal(stillWaiting.revision, waiting.revision)
  assert.deepEqual(stillWaiting.pendingDecisions, [question.id])

  const answered = await act('decision.resolve', { ...ref(question), answer:'保留表头', reason:'兼容下载工具' }, pm)
  assert.deepEqual(answered.ready, [task.id])
  assert.deepEqual(answered.blocked, [])
  const released = (await view()).data.requirements[0].tasks[0]
  assert.equal(released.state, '待领取')
  assert.deepEqual(released.pendingDecisions, [])
  const claimed = await act('task.claim', ref(released), developer)
  const readback = (await view()).data.requirements[0].tasks[0]
  assert.equal(claimed.owner, '接续开发者')
  assert.equal(readback.state, '进行中')
  assert.equal(readback.owner, '接续开发者')
  t.diagnostic('领取拒绝 · ' + rejected.code + ' · ' + rejected.error)
  t.diagnostic('答复后领取成功 · ' + readback.id + ' · revision ' + readback.revision)
})

test('工作项转换 · 答复不把带旧快照的在运行 Agent 标成可继续', local, async t => {
  const f = await fixture(t)
  const { db, act, view, grant } = f
  const executor = await grant('旧快照执行端', ['develop'])
  const { rows: [pg] } = await db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name, /^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL ' + pg.version + ' · ' + pg.name + ' · ' + f.url)

  const version = (await act('version.create', { name:'4.8.3', date:'2031-04-03' })).name
  const requirement = await act('requirement.create', { title:'保留当前筛选导出', version })
  const target = await act('task.create', { req:requirement.id, revision:requirement.revision, title:'生成导出文件', end:'后端' })
  const peer = await act('task.create', { req:requirement.id, revision:(await view()).data.requirements[0].revision,
    title:'核对空文件下载提示', end:'网页' })
  await act('automation.policy', { id:'default', revision:0, mode:'auto' })
  const job = await act('automation.claim', { kind:'task', ...ref(target) }, executor.headers)
  const current = (await view()).data.requirements[0]
  const question = await act('decision.create', { req:requirement.id, revision:current.revision,
    tasks:[target.id,peer.id], title:'空结果如何显示', options:['保留表头','返回空文件'] })
  const answered = await act('decision.resolve', { ...ref(question), answer:'保留表头', reason:'沿用下载工具行为' })

  assert.deepEqual(answered.ready, [peer.id])
  assert.deepEqual(answered.blocked, [target.id])
  const before = (await view()).data
  assert.ok(before.requirements[0].tasks.find(row=>row.id===target.id).revision > job.item.revision)
  const denied = await f.command('automation.context', { id:job.run.id, lease:job.lease, workId:target.id,
    snapshotId:job.context.snapshotId }, executor.headers, 409)
  assert.equal(denied.code, 'STALE_CONTEXT')
  const after = (await view()).data
  assert.deepEqual(after.requirements, before.requirements)
  assert.deepEqual(after.runs, before.runs)
  assert.equal(after.runs.find(row=>row.id===job.run.id).state, '已暂停')
  t.diagnostic('决定答复 · ready=' + answered.ready.join(',') + ' · blocked=' + answered.blocked.join(','))
  t.diagnostic('点名任务的旧执行权重读 · ' + denied.code)
})
