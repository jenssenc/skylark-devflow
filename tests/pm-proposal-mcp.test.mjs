import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fixture, ref } from './fixture.mjs'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅在本项目私有 PostgreSQL 的临时 schema 运行' : false, timeout: 60000 }
const environment = ({ url, project, token }) => ({ DEVFLOW_URL: url, DEVFLOW_PROJECT: project, DEVFLOW_TOKEN: token })
const op = (fields = {}) => ({ operationId: randomUUID(), ...fields })

async function cli(config, name, args, exit = 0) {
  const proc = spawn(process.execPath, [resolve('connector/cli.ts'), ...(name ? [name] : [])], {
    env: environment(config), stdio: 'pipe', timeout: 20000,
  })
  const closed = once(proc, 'close')
  let out = '', err = ''
  proc.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
  proc.stderr.setEncoding('utf8').on('data', chunk => { err += chunk })
  proc.stdin.on('error', e => { if (e.code !== 'EPIPE') throw e })
  proc.stdin.end(args === undefined ? '' : JSON.stringify(args))
  const [code] = await closed
  assert.equal(code, exit, `cli ${name} exit=${code} out=${out} err=${err}`)
  assert.ok(!(out + err).includes(config.token))
  const raw = exit ? err : out
  return raw ? JSON.parse(raw) : null
}

async function openMcp(t, config) {
  const client = new Client({ name: 'devflow-pm-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('connector/mcp.ts')],
    env: environment(config),
    stderr: 'ignore',
  })
  t.after(() => client.close())
  await client.connect(transport)
  const call = async (name, args = {}, failure = 0) => {
    const response = await client.callTool({ name, arguments: args })
    assert.equal(response.content.length, 1)
    assert.equal(response.content[0].type, 'text')
    assert.ok(!response.content[0].text.includes(config.token))
    const data = JSON.parse(response.content[0].text)
    assert.equal(!!response.isError, !!failure, `${name} got ${JSON.stringify(data)}`)
    if (failure) assert.equal(data.status, failure)
    return data
  }
  return { client, call, tools: async () => (await client.listTools()).tools }
}

test('提交提案、提出需求、需求排期与产品验收支持按需授权走 MCP / CLI，提案审核与裁决保持真人把关', local, async t => {
  const f = await fixture(t)
  const exp = new Date(Date.now() + 7 * 86400000).toISOString()

  // 1. 权限上限：非 PM 角色可授 propose，不能授予 request / schedule / accept
  const dev = await f.newUser('dev_cap', '研发甲', 'dev')
  const qa = await f.newUser('qa_cap', '测试乙', 'qa')
  const member = await f.newUser('mem_cap', '成员丙', 'member')
  await f.call(f.base + '/agents', { name: '研发提案端', capabilities: ['propose'], expiresAt: exp }, dev, 200)
  for (const [label, actor] of [['研发', dev], ['测试', qa], ['成员', member]]) {
    for (const cap of ['request', 'schedule', 'accept']) {
      await f.call(f.base + '/agents', { name: `${label}越权-${cap}`, capabilities: [cap], expiresAt: exp }, actor, 403)
    }
  }

  // PM 签发：独立 AI 提案端（仅 propose）、仅提需求端（仅 request）、PM 全功能端（request + schedule + accept + report）、研发与验证端
  const aiGrant = (await f.call(f.base + '/agents', {
    name: 'AI-提案端', capabilities: ['propose'], expiresAt: exp,
  }, f.pm, 200)).json
  const reqOnlyGrant = (await f.call(f.base + '/agents', {
    name: 'PM-仅提需求端', capabilities: ['request'], expiresAt: exp,
  }, f.pm, 200)).json
  const pmGrant = (await f.call(f.base + '/agents', {
    name: 'PM-执行端', capabilities: ['request', 'schedule', 'accept', 'report'], memory: true, expiresAt: exp,
  }, f.pm, 200)).json
  const devGrant = (await f.call(f.base + '/agents', {
    name: 'Dev-执行端', capabilities: ['read', 'plan', 'develop', 'fix', 'report'], expiresAt: exp,
  }, dev, 200)).json
  const qaGrant = (await f.call(f.base + '/agents', {
    name: 'QA-验证端', capabilities: ['read', 'verify', 'report'], expiresAt: exp,
  }, qa, 200)).json

  await f.act('version.create', { name: '1.8.0', date: '2027-02-01' }, f.pm)
  const policy0 = (await f.view()).data.policies[0]
  await f.act('automation.policy', {
    id: 'default',
    revision: policy0?.revision ?? 0,
    mode: 'auto',
    capabilities: ['plan', 'develop', 'fix', 'verify', 'maintain', 'report', 'read', 'propose', 'request', 'schedule', 'accept'],
  }, f.pm)

  const aiCfg = { url: f.url, project: f.project, token: aiGrant.token }
  const reqOnlyCfg = { url: f.url, project: f.project, token: reqOnlyGrant.token }
  const pmCfg = { url: f.url, project: f.project, token: pmGrant.token }
  const devCfg = { url: f.url, project: f.project, token: devGrant.token }
  const qaCfg = { url: f.url, project: f.project, token: qaGrant.token }

  const aiMcp = await openMcp(t, aiCfg)
  const reqOnlyMcp = await openMcp(t, reqOnlyCfg)
  const pmMcp = await openMcp(t, pmCfg)
  const devMcp = await openMcp(t, devCfg)
  const qaMcp = await openMcp(t, qaCfg)

  // 工具目录检查：MCP 与 CLI 一致，不存在提案审核或裁决工具
  const aiTools = (await aiMcp.tools()).map(x => x.name).sort()
  assert.deepEqual(aiTools, (await cli(aiCfg, 'tools')).map(x => x.name).sort())
  assert.ok(aiTools.includes('create_proposal'))
  assert.ok(aiTools.includes('import_proposals'))
  assert.ok(aiTools.includes('list_proposals'))
  assert.ok(!aiTools.includes('adopt_proposal'))
  assert.ok(!aiTools.includes('resolve_decision'))
  assert.ok(!aiTools.includes('create_requirement'))

  const pmTools = (await pmMcp.tools()).map(x => x.name)
  assert.ok(!pmTools.includes('adopt_proposal'))
  assert.ok(!pmTools.includes('resolve_decision'))
  assert.ok(pmTools.includes('create_requirement'))
  assert.ok(pmTools.includes('schedule_requirement'))
  assert.ok(pmTools.includes('accept_requirement'))

  // 2. AI 提案端通过 CLI 创建单条提案 + 幂等重放 + 通过 MCP 批量导入
  const createOpId = randomUUID()
  const p1 = (await cli(aiCfg, 'create_proposal', {
    operationId: createOpId,
    title: '极简待办与番茄钟网页',
    desc: '提供一个轻量级待办清单与 25 分钟番茄钟单页应用，支持增删改与本地持久化。',
    source: '数据分析',
    period: '13',
    impact: '高',
    cost: '小',
    priority: '高',
    tag: '效率工具',
    externalId: 'ai-prop-001',
  })).result
  assert.equal(p1.state, '待审核')
  const p1Replay = (await cli(aiCfg, 'create_proposal', {
    operationId: createOpId,
    title: '极简待办与番茄钟网页',
    desc: '提供一个轻量级待办清单与 25 分钟番茄钟单页应用，支持增删改与本地持久化。',
    source: '数据分析',
    period: '13',
    impact: '高',
    cost: '小',
    priority: '高',
    tag: '效率工具',
    externalId: 'ai-prop-001',
  })).result
  assert.equal(p1Replay.id, p1.id)
  assert.equal((await aiMcp.call('get_operation_result', { operationId: createOpId })).result.id, p1.id)

  const imported = (await aiMcp.call('import_proposals', op({
    name: 'ai-batch-13.json',
    period: 13,
    items: [
      { title: '支持快捷键新建任务', desc: '按 N 键快速聚焦新建输入框。', externalId: 'ai-prop-002' },
    ],
  }))).result
  assert.equal(imported.duplicate, false)
  assert.equal(imported.proposals.length, 1)

  // 提案审核必须由真人 PM 执行：Agent 无法直接调 proposal.adopt
  await f.command('proposal.adopt', { id: p1.id, revision: p1.revision }, { authorization: 'Bearer ' + pmGrant.token }, 403)
  const adopted = await f.act('proposal.adopt', { id: p1.id, revision: p1.revision, ends: ['前端'], priority: '高', reason: '真人审核采纳入池' }, f.pm)
  assert.equal(adopted.state, '已采纳')
  assert.ok(adopted.req)

  // 3. 提出需求 vs 需求排期严格分离：仅具备 request 的 Agent 只能提待评估需求，不能直接排期或加急
  await reqOnlyMcp.call('create_requirement', op({ title: '越权直排', desc: '无排期权限', version: '1.8.0' }), 403)
  await reqOnlyMcp.call('schedule_requirement', op({ id: adopted.req, revision: 1, version: '1.8.0' }), 403)
  const backlogReq = (await reqOnlyMcp.call('create_requirement', op({
    title: '暗色主题自动跟随系统', desc: '进入需求池待排期', tag: '体验',
  }))).result
  assert.equal(backlogReq.state, '待评估')
  await reqOnlyMcp.call('edit_requirement', op({ id: backlogReq.id, revision: backlogReq.revision, urgent: true }), 403)

  // 4. PM-执行端（含 request + schedule + accept）编辑并排期入 1.8.0
  const listedReqs = await pmMcp.call('list_requirements', { state: '待评估' })
  const adoptedReq = listedReqs.items.find(r => r.id === adopted.req)
  assert.ok(adoptedReq)
  assert.ok(listedReqs.items.some(row=>row.id===backlogReq.id))
  assert.equal((await pmMcp.call('list_requirements', { stage:'待领取' })).total,0)
  const edited = (await pmMcp.call('edit_requirement', op({
    id: adoptedReq.id, revision: adoptedReq.revision,
    criteria: ['支持新增与完成待办', '刷新页面后本地数据不丢失'],
  }))).result
  const scheduled = (await pmMcp.call('schedule_requirement', op({
    id: edited.id, revision: edited.revision, version: '1.8.0', urgent: true, expectedTestDate: '2027-01-15',
  }))).result
  assert.equal(scheduled.state, '已排期')
  assert.equal(scheduled.version, '1.8.0')
  assert.equal(scheduled.expectedTestDate, '2027-01-15')
  const available = await pmMcp.call('list_requirements', { stage:'待领取', limit:1 })
  assert.equal(available.total,1)
  assert.deepEqual(available.items.map(row=>row.id),[scheduled.id])
  assert.equal(available.nextCursor,null)
  assert.equal((await pmMcp.call('list_requirements', { state:'待评估',stage:'待领取' })).total,0)

  await pmMcp.call('comment_requirement', op({ payload: { id: scheduled.id, revision: scheduled.revision, body: '请优先实现核心待办与持久化逻辑。' } }))

  // 5. 研发拆分、开发交付 → 独立验证 → PM 退回返工 → 再次交付验证 → PM 验收通过 & 撤回重验
  const reqClaim = (await devMcp.call('claim_task', op({ kind: 'requirement', id: scheduled.id, revision: scheduled.revision + 1 }))).result
  const planned = (await devMcp.call('plan_requirement', op({
    id: reqClaim.run.id, revision: reqClaim.run.revision, lease: reqClaim.lease,
    payload: {
      revision: reqClaim.item.revision,
      tasks: [{ key: 'web', title: '实现待办与番茄钟页面', end: '前端', criteria: ['支持新增与完成待办', '刷新页面后本地数据不丢失'] }],
    },
  }))).result
  const taskId = planned.result[0].id
  const taskWork = await devMcp.call('get_work', { kind: 'task', id: taskId })
  const devRun1 = (await devMcp.call('claim_task', op({ kind: 'task', id: taskId, revision: taskWork.item.revision }))).result
  await devMcp.call('submit_delivery', op({
    id: devRun1.run.id, revision: devRun1.run.revision, lease: devRun1.lease,
    payload: { id: taskId, revision: devRun1.item.revision, code: 'commit-v1', build: 'build-v1', evidence: '完成初版页面' },
  }))

  const qaWork1 = await qaMcp.call('get_work', { kind: 'task', id: taskId })
  const qaRun1 = (await qaMcp.call('claim_task', op({ kind: 'task', id: taskId, revision: qaWork1.item.revision }))).result
  await qaMcp.call('submit_verification', op({
    id: qaRun1.run.id, revision: qaRun1.run.revision, lease: qaRun1.lease,
    payload: { id: taskId, revision: qaRun1.item.revision, build: 'build-v1', round: 1, pass: true, evidence: '首轮验证通过' },
  }))

  const taskVerified1 = await pmMcp.call('get_work', { kind: 'task', id: taskId })
  const fb = (await pmMcp.call('feedback_task', op({
    id: taskId, revision: taskVerified1.item.revision, build: 'build-v1', round: 1, code: 'commit-v1',
    criterion: '刷新页面后本地数据不丢失', reason: '勾选完成后刷新未保存勾选状态', path: '/todo', device: 'Desktop 1440',
  }))).result
  assert.equal(fb.state, '待返工')

  const devWork2 = await devMcp.call('get_work', { kind: 'task', id: taskId })
  const devRun2 = (await devMcp.call('claim_task', op({ kind: 'task', id: taskId, revision: devWork2.item.revision }))).result
  await devMcp.call('submit_delivery', op({
    id: devRun2.run.id, revision: devRun2.run.revision, lease: devRun2.lease,
    payload: { id: taskId, revision: devRun2.item.revision, code: 'commit-v2', build: 'build-v2', evidence: '修复勾选状态持久化' },
  }))
  const qaWork2 = await qaMcp.call('get_work', { kind: 'task', id: taskId })
  const qaRun2 = (await qaMcp.call('claim_task', op({ kind: 'task', id: taskId, revision: qaWork2.item.revision }))).result
  await qaMcp.call('submit_verification', op({
    id: qaRun2.run.id, revision: qaRun2.run.revision, lease: qaRun2.lease,
    payload: { id: taskId, revision: qaRun2.item.revision, build: 'build-v2', round: 2, pass: true, evidence: '复测通过' },
  }))

  const reqReady = await pmMcp.call('get_requirement', { id: scheduled.id })
  const acceptOpId = randomUUID()
  const accepted = (await cli(pmCfg, 'accept_requirement', {
    operationId: acceptOpId, id: reqReady.item.id, revision: reqReady.item.revision, evidence: '全部验收条款核对通过',
  })).result
  assert.equal(accepted.stage, '已验收')

  const reopened = (await pmMcp.call('reopen_acceptance', op({
    id: accepted.id, revision: accepted.revision, reason: '补充核对移动端边界',
  }))).result
  assert.equal(reopened.stage, '待测试')

  const acceptedAgain = (await pmMcp.call('accept_requirement', op({
    id: reopened.id, revision: reopened.revision, evidence: '移动端复核通过，正式验收',
  }))).result
  assert.equal(acceptedAgain.stage, '已验收')

  // 6. 策略收窄后：禁用 accept 能力 -> accept_requirement 工具隐藏、调用 403、读取旧验收回执 403
  const curPolicy = (await f.view()).data.policies[0]
  await f.act('automation.policy', {
    id: 'default',
    revision: curPolicy.revision,
    mode: 'auto',
    capabilities: ['plan', 'develop', 'fix', 'verify', 'maintain', 'report', 'read', 'propose', 'request', 'schedule'],
  }, f.pm)
  assert.ok(!(await pmMcp.tools()).map(x => x.name).includes('accept_requirement'))
  await pmMcp.call('accept_requirement', op({ id: acceptedAgain.id, revision: acceptedAgain.revision }), 403)
  await pmMcp.call('get_operation_result', { operationId: acceptOpId }, 403)
})

test('#4 验收快照纳入已闭环 Bug 修复构建并参与发布门禁核验；#5 PM Agent 可见研发只读运行进展且隔离敏感字段', local, async t => {
  const f = await fixture(t)
  const exp = new Date(Date.now() + 7 * 86400000).toISOString()

  const dev = await f.newUser('dev_trace', '研发丁', 'dev')
  const qa = await f.newUser('qa_trace', '测试戊', 'qa')
  const rel = await f.newUser('rel_trace', '发布己', 'release')
  const mem = await f.newUser('mem_trace', '成员庚', 'member')

  const pmGrant = (await f.call(f.base + '/agents', {
    name: 'PM-盯盘端', capabilities: ['request', 'schedule', 'accept', 'report', 'read'], expiresAt: exp,
  }, f.pm, 200)).json
  const readOnlyGrant = (await f.call(f.base + '/agents', {
    name: '成员-只读端', capabilities: ['read'], expiresAt: exp,
  }, mem, 200)).json
  const devGrant = (await f.call(f.base + '/agents', {
    name: 'Dev-开发端', capabilities: ['read', 'plan', 'develop', 'fix', 'report'], expiresAt: exp,
  }, dev, 200)).json
  const qaGrant = (await f.call(f.base + '/agents', {
    name: 'QA-独立端', capabilities: ['read', 'verify', 'report'], expiresAt: exp,
  }, qa, 200)).json

  const v = await f.act('version.create', { name: '2.0.0', date: '2027-03-01', note: '2.0 发布须知' }, f.pm)
  await f.act('version.confirm', { id: v.id, revision: v.revision, noteRevision: v.noteRevision }, rel)
  const policy0 = (await f.view()).data.policies[0]
  await f.act('automation.policy', {
    id: 'default', revision: policy0?.revision ?? 0, mode: 'auto',
    capabilities: ['propose', 'request', 'schedule', 'plan', 'develop', 'verify', 'report', 'fix', 'accept', 'maintain', 'read'],
  }, f.pm)

  const pmMcp = await openMcp(t, { url: f.url, project: f.project, token: pmGrant.token })
  const roMcp = await openMcp(t, { url: f.url, project: f.project, token: readOnlyGrant.token })
  const devMcp = await openMcp(t, { url: f.url, project: f.project, token: devGrant.token })
  const qaMcp = await openMcp(t, { url: f.url, project: f.project, token: qaGrant.token })

  // PM 创建并排期需求
  const req = (await pmMcp.call('create_requirement', op({
    title: '支持单页静态应用验收与溯源', desc: '测试阻塞缺陷修复构建纳入验收快照',
    version: '2.0.0', ends: ['前端'], criteria: ['页面打开零报错'],
  }))).result

  // Dev 领取并拆分，随后领取子任务并上报进度 + 费用 + 工作区
  const planClaim = (await devMcp.call('claim_task', op({ kind: 'requirement', id: req.id, revision: req.revision }))).result
  const split = (await devMcp.call('plan_requirement', op({
    id: planClaim.run.id, revision: planClaim.run.revision, lease: planClaim.lease,
    payload: { revision: planClaim.item.revision, tasks: [{ key: 'ui', title: '前端页面交付', end: '前端', criteria: ['页面打开零报错'] }] },
  }))).result
  const taskId = split.result[0].id
  const taskInit = await devMcp.call('get_work', { kind: 'task', id: taskId })
  const devRun = (await devMcp.call('claim_task', op({
    kind: 'task', id: taskId, revision: taskInit.item.revision, workspace: 'dev-secret-wt',
  }))).result
  await devMcp.call('report_progress', op({
    id: devRun.run.id, revision: devRun.run.revision, lease: devRun.lease,
    progress: '正在编写静态页面与自测', next: '5 分钟内提交初版构建', risk: '待核对图标加载',
    cost: 1.5, costUnit: 'USD',
  }))

  // #5 核验：PM Agent 通过 get_work / get_requirement / get_project_context 可见研发进展摘要，且不含敏感字段
  const pmTaskView = await pmMcp.call('get_work', { kind: 'task', id: taskId })
  assert.equal(pmTaskView.brief.progress, '正在编写静态页面与自测')
  assert.equal(pmTaskView.brief.next, '5 分钟内提交初版构建')
  assert.equal(pmTaskView.brief.run.agent, 'Dev-开发端')
  assert.equal(pmTaskView.brief.run.state, '运行中')
  assert.ok(pmTaskView.brief.run.heartbeatAt)

  const pmReqView = await pmMcp.call('get_requirement', { id: req.id })
  assert.equal(pmReqView.taskRuns[taskId].progress, '正在编写静态页面与自测')
  assert.equal(pmReqView.taskRuns[taskId].risk, '待核对图标加载')

  const pmCtx = await pmMcp.call('get_project_context', { includeRuns: true })
  const seenDevRun = pmCtx.runs.find(r => r.id === devRun.run.id)
  assert.ok(seenDevRun)
  assert.equal(seenDevRun.progress, '正在编写静态页面与自测')
  assert.equal(seenDevRun.workspace, undefined)
  assert.equal(seenDevRun.cost, undefined)
  assert.equal(seenDevRun.lease, undefined)

  // 非 PM 只读 Agent 仍严格不可见其他 Agent 的运行记录
  const roCtx = await roMcp.call('get_project_context', { includeRuns: true })
  assert.equal(roCtx.runs.length, 0)
  const roTaskView = await roMcp.call('get_work', { kind: 'task', id: taskId })
  assert.equal(roTaskView.brief.progress, null)
  assert.equal(roTaskView.brief.run, undefined)

  // Dev 提交交付，PM 报告阻塞 Bug
  const devRunAfterProg = (await devMcp.call('get_project_context', { includeRuns: true })).runs.find(r => r.id === devRun.run.id)
  await devMcp.call('submit_delivery', op({
    id: devRun.run.id, revision: devRunAfterProg.revision, lease: devRun.lease,
    payload: { id: taskId, revision: devRun.item.revision, code: 'commit-init', build: 'build-init', evidence: '初版交付' },
  }))
  const bug = (await pmMcp.call('report_bug', op({
    payload: {
      req: req.id, task: taskId, title: '首页缺少内联 favicon 报 404',
      desc: 'HTTP 打开时报 /favicon.ico 404', expect: '补内联 SVG favicon，0 报错',
      build: 'build-init', priority: '高', block: true,
    },
  }))).result

  // Dev 修复 Bug（新提交 commit-fix-1 / build-fix-1），QA 独立复测关闭 Bug 并验证任务
  const bugClaim = (await devMcp.call('claim_task', op({ kind: 'bug', id: bug.id, revision: bug.revision }))).result
  await devMcp.call('submit_fix', op({
    id: bugClaim.run.id, revision: bugClaim.run.revision, lease: bugClaim.lease,
    payload: { id: bug.id, revision: bugClaim.item.revision, fix: '新增内联 SVG favicon', code: 'commit-fix-1', build: 'build-fix-1', evidence: '0 报错 0 404' },
  }))
  const bugAfterFix = await qaMcp.call('get_bug', { id: bug.id })
  const retestClaim = (await qaMcp.call('claim_task', op({ kind: 'bug', id: bug.id, revision: bugAfterFix.item.revision, action: 'verify' }))).result
  await qaMcp.call('submit_retest', op({
    id: retestClaim.run.id, revision: retestClaim.run.revision, lease: retestClaim.lease,
    payload: { id: bug.id, revision: retestClaim.item.revision, build: 'build-fix-1', round: 1, pass: true, verdict: '复测通过，0 404' },
  }))

  const taskReady = await qaMcp.call('get_work', { kind: 'task', id: taskId })
  const verClaim = (await qaMcp.call('claim_task', op({ kind: 'task', id: taskId, revision: taskReady.item.revision, action: 'verify' }))).result
  const verInt = (await qaMcp.call('transition_work', op({
    id: verClaim.run.id, revision: verClaim.run.revision, lease: verClaim.lease,
    payload: { id: taskId, revision: verClaim.item.revision },
  }))).result
  await qaMcp.call('submit_verification', op({
    id: verInt.run.id, revision: verInt.run.revision, lease: verClaim.lease,
    payload: { id: taskId, revision: verInt.result.revision, build: 'build-init', round: 1, pass: true, evidence: '结合 BUG 修复复测通过' },
  }))

  // #4 核验：PM 验收后，acceptance.bugs 自动记录已闭环 Bug 修复构建，发布门禁通过
  const reqBeforeAccept = await pmMcp.call('get_requirement', { id: req.id })
  const accepted = (await pmMcp.call('accept_requirement', op({
    id: req.id, revision: reqBeforeAccept.item.revision, evidence: '全部通过',
  }))).result
  assert.equal(accepted.stage, '已验收')
  assert.deepEqual(accepted.acceptance.bugs, [{
    id: bug.id, task: taskId, code: 'commit-fix-1', build: 'build-fix-1', round: 1, tester: 'QA-独立端', block: true,
  }])
  const gate1 = await f.act('version.check', { id: v.id }, rel)
  assert.equal(gate1.ready, true)

  // 若已纳入验收快照的 Bug 被重开并提交第 2 轮修复，发布门禁应识别验收快照过期并要求重新验收
  const liveBug1 = (await f.view()).data.bugs.find(b => b.id === bug.id)
  const reopenedBug = await f.act('bug.reopen', { id: bug.id, revision: liveBug1.revision, reason: 'Safari 下仍触发旧缓存' }, f.pm)
  const bugClaim2 = (await devMcp.call('claim_task', op({ kind: 'bug', id: bug.id, revision: reopenedBug.revision }))).result
  await devMcp.call('submit_fix', op({
    id: bugClaim2.run.id, revision: bugClaim2.run.revision, lease: bugClaim2.lease,
    payload: { id: bug.id, revision: bugClaim2.item.revision, fix: '补齐 shortcut icon', code: 'commit-fix-2', build: 'build-fix-2', evidence: 'Safari 复核通过' },
  }))
  const bugAfterFix2 = await qaMcp.call('get_bug', { id: bug.id })
  const retestClaim2 = (await qaMcp.call('claim_task', op({ kind: 'bug', id: bug.id, revision: bugAfterFix2.item.revision, action: 'verify' }))).result
  await qaMcp.call('submit_retest', op({
    id: retestClaim2.run.id, revision: retestClaim2.run.revision, lease: retestClaim2.lease,
    payload: { id: bug.id, revision: retestClaim2.item.revision, build: 'build-fix-2', round: 2, pass: true, verdict: '第 2 轮复测通过' },
  }))

  const gateStale = await f.act('version.check', { id: v.id }, rel)
  assert.equal(gateStale.ready, false)
  assert.deepEqual(gateStale.checks.find(c => c.key === 'acceptance').recheckIds, [req.id])

  // 重新撤回并再次验收，快照更新为第 2 轮修复构建 commit-fix-2，门禁重新放行
  const reqStale = await pmMcp.call('get_requirement', { id: req.id })
  const rewound = (await pmMcp.call('reopen_acceptance', op({ id: req.id, revision: reqStale.item.revision, reason: '同步第 2 轮修复签收' }))).result
  const accepted2 = (await pmMcp.call('accept_requirement', op({ id: req.id, revision: rewound.revision, evidence: '已核对第 2 轮修复构建' }))).result
  assert.equal(accepted2.acceptance.bugs[0].code, 'commit-fix-2')
  assert.equal(accepted2.acceptance.bugs[0].round, 2)
  const gate2 = await f.act('version.check', { id: v.id }, rel)
  assert.equal(gate2.ready, true)
})
