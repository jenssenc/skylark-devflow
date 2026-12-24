import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture, ref } from './fixture.mjs'

const local = {
  skip: process.env.DEVFLOW_DATABASE_URL ? '仅在 DevFlow 项目私有 PostgreSQL 隔离 schema 运行' : false,
  timeout: 60000,
}

async function workerOnce(t, f, grant, root, actions, adapter='export.mjs') {
  const child = spawn(process.execPath, [resolve('connector/worker.ts'), '--once'], {
    env: { ...process.env, DEVFLOW_URL: f.url, DEVFLOW_PROJECT: f.project, DEVFLOW_TOKEN: grant.token,
      DEVFLOW_WORK_ROOT: root, DEVFLOW_ADAPTER: resolve('connector/testing', adapter),
      DEVFLOW_ACTIONS: actions, DEVFLOW_POLL_MS: '100' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk })
  const [code] = await once(child, 'close')
  assert.equal(code, 0, err)
  assert.equal(err, '')
  assert.ok(!out.includes(grant.token), 'worker 输出泄露执行令牌')
  return out.trim() ? JSON.parse(out.trim()) : null
}

async function mcp(t, config) {
  const client = new Client({ name: 'devflow-af-audit', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('connector/mcp.ts')],
    env: { DEVFLOW_URL: config.url, DEVFLOW_PROJECT: config.project, DEVFLOW_TOKEN: config.token },
    stderr: 'ignore',
  })
  t.after(() => client.close())
  await client.connect(transport)
  return async (name, args) => {
    const response = await client.callTool({ name, arguments: args })
    assert.equal(response.content.length, 1)
    assert.equal(response.content[0].type, 'text')
    assert.ok(!response.content[0].text.includes(config.token), '工具响应泄露执行令牌')
    const data = JSON.parse(response.content[0].text)
    return { status: response.isError ? data.status : 200, data }
  }
}

test('AF-03 · 两个真实 MCP stdio Agent 与真人同时领取同一任务，数据库只产生一个执行权', local, async t => {
  const f = await fixture(t)
  const { rows: [db] } = await f.db.query(
    "SELECT current_schema() AS schema, current_setting('server_version_num')::int AS version")
  assert.match(db.schema, /^t_[a-f0-9]{32}$/)
  assert.ok(db.version >= 170000)
  t.diagnostic('PostgreSQL ' + db.version + ' · isolated schema ' + db.schema)

  await f.act('automation.policy', { id: 'default', revision: 0, mode: 'auto', maxConcurrent: 2 })
  const version = await f.act('version.create', { name: '2.0.3', date: '2031-01-01' })
  const requirement = await f.act('requirement.create', {
    title: '并发领取验收任务', version: version.name, ends: ['后端'], criteria: ['只能有一位实际执行者'],
  })
  const task = await f.act('task.create', {
    req: requirement.id, revision: requirement.revision, title: '核验原子领取', end: '后端',
  })
  const first = await f.grant('AF03-MCP-甲', ['develop'])
  const second = await f.grant('AF03-MCP-乙', ['develop'])
  const human = await f.newUser('af03.racer', 'AF03 真人研发', 'dev')
  const [callA, callB] = await Promise.all([mcp(t, first.config), mcp(t, second.config)])
  const operations = [randomUUID(), randomUUID(), randomUUID()]

  // Each contender crosses a different real transport boundary. The two MCP
  // clients are separate OS stdio child processes. The third request is the
  // normal authenticated HTTP command used by a human developer.
  const humanAttempt = async () => {
    const response = await fetch(f.url + '/api' + f.base + '/commands', {
      method: 'POST', headers: { cookie: human.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'task.claim', payload: ref(task), operationId: operations[2] }),
    })
    return { status: response.status, data: await response.json() }
  }
  const outcomes = await Promise.all([
    callA('claim_task', { kind: 'task', id: task.id, revision: task.revision, operationId: operations[0] }),
    callB('claim_task', { kind: 'task', id: task.id, revision: task.revision, operationId: operations[1] }),
    humanAttempt(),
  ])

  const successful = outcomes.filter(x => x.status === 200)
  const rejected = outcomes.filter(x => x.status === 409)
  assert.equal(successful.length, 1, JSON.stringify(outcomes.map(x => x.status)))
  assert.equal(rejected.length, 2, JSON.stringify(outcomes.map(x => x.status)))

  const state = (await f.view()).data
  t.diagnostic('Statuses: ' + outcomes.map(x => x.status + '/' + (x.data?.code ?? 'ok')).join(', ') +
    ' · events: ' + state.events.filter(event => /claim/.test(event.type)).map(event => event.type).join(',') +
    ' · runs: ' + state.runs.length + ' · task: ' + state.requirements.flatMap(row => row.tasks).find(row => row.id === task.id)?.state)
  const agentWinner = outcomes.slice(0, 2).some(x => x.status === 200)
  assert.equal(state.runs.length, Number(agentWinner), '真人领取不创建 Agent 自动运行记录')
  assert.equal(state.events.filter(event => event.type === 'task.claim').length, 1, '同一工作项只允许一条领取事件')
  const current = state.requirements.flatMap(row => row.tasks).find(row => row.id === task.id)
  assert.equal(current.state, '进行中')
  assert.ok([first.agent.name, second.agent.name, 'AF03 真人研发'].includes(current.owner))
  if (agentWinner) assert.equal(state.runs[0].workId, task.id)
  assert.ok(operations.every(id => typeof id === 'string' && id.length > 0))
  t.diagnostic('Winner: ' + current.owner + ' · 1 claim event · Agent runs: ' + state.runs.length + ' · two HTTP 409 rejections')
})

test('AF-04 · 撤销委托后真实 worker 停止本机适配器，迟到终态不写入', local, async t => {
  const f = await fixture(t)
  await mkdir('.runtime/qa', { recursive: true })
  const root = await mkdtemp(resolve('.runtime/qa/af-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await f.act('automation.policy', { id: 'default', revision: 0, mode: 'auto', leaseSeconds: 5 })
  const item = await f.act('automation.maintenance', { title: '验证撤权中断', source: 'AF-04', key: 'revocation' })
  const user = await f.grant('AF04-worker', ['maintain'])
  const worker = spawn(process.execPath, [resolve('connector/worker.ts')], {
    env: { ...process.env, DEVFLOW_URL: f.url, DEVFLOW_PROJECT: f.project, DEVFLOW_TOKEN: user.token,
      DEVFLOW_WORK_ROOT: root, DEVFLOW_ADAPTER: resolve('connector/testing/slow.mjs'), DEVFLOW_POLL_MS: '100' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  worker.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  worker.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const closed = once(worker, 'close')
  t.after(async () => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
    await closed
  })

  // Cold startup includes a separate MCP process. Start the 7 s cancellation
  // clock only after PostgreSQL acknowledges the adapter's first progress.
  const start = Date.now()
  const end = start + 30000
  let state
  while (Date.now() < end) {
    state = (await f.view()).data
    if (state.runs[0]?.progress === '检查中') break
    if (worker.exitCode !== null || worker.signalCode) assert.fail('worker 在撤权前意外退出 ' + stderr)
    await wait(125)
  }
  assert.equal(state?.runs[0]?.progress, '检查中', 'worker 应启动并报告实际进度')
  const jobs = await readdir(root)
  assert.equal(jobs.length, 1)
  const pid = Number(await readFile(resolve(root, jobs[0], 'adapter.pid'), 'utf8'))
  assert.ok(Number.isSafeInteger(pid) && pid > 1)
  assert.ok(process.kill(pid, 0), '撤权前适配器进程应仍在运行')
  t.diagnostic('Worker 与 MCP 启动至进度落库 ' + (Date.now() - start) + ' ms')
  await f.call(f.base + '/agents/' + user.agent.id, undefined, f.pm, 200, 'DELETE')
  const revoked = Date.now()
  const result = await Promise.race([closed, wait(7000, null, { ref: false })])
  assert.ok(result, '租约检查后 worker 应停止本机受控适配器')
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, '撤权后不能遗留适配器进程')
  t.diagnostic('撤权至 Worker 与适配器均退出 ' + (Date.now() - revoked) + ' ms')
  const final = (await f.view()).data
  assert.equal(final.runs.length, 1)
  assert.equal(final.runs[0].state, '已撤销')
  assert.equal(final.runs[0].progress, '检查中')
  // Revocation freezes the in-progress item for human review. It must not
  // silently requeue an unknown external process. Only an explicit checked
  // requeue returns it to the queue.
  assert.equal(final.maintenance.find(row => row.id === item.id).state, '进行中')
  const requeued = await f.act('automation.requeue', {
    id: final.runs[0].id, revision: final.runs[0].revision, checked: true,
    reason: '已核对外部 worker 已停止', evidence: 'AF-04 audit',
  })
  assert.equal(requeued.state, '已交回')
  assert.equal((await f.view()).data.maintenance.find(row => row.id === item.id).state, '待领取')
  assert.equal(final.events.filter(event => event.type === 'automation.complete').length, 0)
  assert.doesNotMatch(stdout + stderr, new RegExp(user.token))
  t.diagnostic('Revocation observed · worker stopped · no maintenance completion')
})

test('AF-01/AF-05/AF-06 · 自动 worker 回写真实活动，外部执行端缺席时人工流程仍可完成', local, async t => {
  const f = await fixture(t)
  await mkdir('.runtime/qa', { recursive: true })
  const root = await mkdtemp(resolve('.runtime/qa/af-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await f.act('automation.policy', { id: 'default', revision: 0, mode: 'auto', leaseSeconds: 15 })

  const maintenance = await f.act('automation.maintenance', {
    title: '自动维护回写', source: 'AF-01', key: 'nightly-columns',
  })
  const maintainer = await f.grant('AF01-worker', ['maintain'])
  const automatic = await workerOnce(t, f, maintainer, root, 'maintain')
  assert.equal(automatic.state, '已完成')
  let state = (await f.view()).data
  assert.equal(state.maintenance.find(row => row.id === maintenance.id).state, '已完成')
  assert.equal(state.runs.at(-1).agent, 'AF01-worker')
  assert.equal(state.agents.find(row => row.id === maintainer.agent.id).clientMode, 'scheduled')

  // A real development worker sends an allowlisted build activity before its
  // terminal report. The activity is evidence only and cannot sign the task.
  const version = await f.act('version.create', { name: '2.1.0', date: '2031-01-01' })
  const requirement = await f.act('requirement.create', {
    title: '自动活动回写', version: version.name, ends: ['后端'], criteria: ['构建事实可追溯'],
  })
  const task = await f.act('task.create', {
    req: requirement.id, revision: requirement.revision, title: '同步构建事实', end: '后端',
  })
  const developer = await f.grant('AF05-worker', ['develop'])
  const reported = await workerOnce(t, f, developer, root, 'develop', 'activity.mjs')
  assert.equal(reported.state, '已完成')
  state = (await f.view()).data
  const activity = state.requirements.flatMap(row => row.tasks).find(row => row.id === task.id)?.signals ?? []
  assert.equal(activity.length, 1, '相同 activity key 重放只能落一条记录')
  assert.equal(activity[0].event.kind, 'build')
  assert.equal(activity[0].event.status, 'passed')
  assert.equal(state.runs.at(-1).workId, task.id)
  assert.equal(state.requirements[0].tasks[0].rounds.length, 1)
  assert.equal(state.requirements[0].tasks[0].rounds[0].automatic.source, 'automation.report')

  // No agent grant is needed for the established manual path. A human dev
  // claims and delivers through the same server command handlers.
  const human = await f.newUser('af06.manual', 'AF06 真人开发', 'dev')
  const manualVersion = await f.act('version.create', { name: '2.1.1', date: '2031-01-02' })
  const manualReq = await f.act('requirement.create', {
    title: '无执行端也能开发', version: manualVersion.name, ends: ['后端'], criteria: ['保留人工路径'],
  })
  const manualTask = await f.act('task.create', {
    req: manualReq.id, revision: manualReq.revision, title: '人工交付', end: '后端',
  })
  const claimed = await f.act('task.claim', ref(manualTask), human)
  const delivered = await f.act('task.deliver', {
    ...ref(claimed), code: 'manual-commit', build: 'manual-build', evidence: '人工核对完成',
  }, human)
  assert.equal(delivered.state, '待联调')
  state = (await f.view(human)).data
  assert.equal(state.requirements.find(row => row.id === manualReq.id).tasks[0].rounds.length, 1)
  assert.equal(state.runs.filter(row => row.workId === manualTask.id).length, 0, '人工路径不伪造 Agent 运行记录')
  t.diagnostic('automatic maintenance + activity report + manual delivery verified on PG17')
})
