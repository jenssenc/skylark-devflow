import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, ref, ticket } from './fixture.mjs'
import { projectContext } from '../server/projects.ts'
import { dispatch } from '../server/automation/guard.ts'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅使用项目私有 PG 的一次性 schema' : false }
const terms = ['保留列顺序', '过滤隐藏列']
const proof = { code:'columns-1', build:'build-1', evidence:'已核对导出文件' }
const facts = (runId,time) => ({ source:'automation.report', runId, time, tests:{status:'passed'},
  environment:null, risk:null, next:null })

async function setup(t) {
  const f = await fixture(t)
  const {rows:[pg]} = await f.db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name,/^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL '+pg.version+' · '+pg.name)
  const v = await f.act('version.create',{name:'2.1.0',date:'2030-05-01'})
  const r = await f.act('requirement.create',{title:'按当前权限导出',criteria:terms,version:v.name})
  const task = await f.act('task.create',{req:r.id,revision:r.revision,title:'生成文件',end:'网页'})
  const req = async () => (await f.view()).data.requirements.find(q=>q.id===r.id)
  const accept = async (status=200) => f.act('requirement.accept',ref(await req()),f.pm,status)
  return {...f,task,req,accept}
}

async function delegated(t, mode='auto') {
  const f = await setup(t)
  const {agent,headers} = await f.grant('开发端',['develop','verify'])
  await f.act('automation.policy',{id:'default',revision:0,mode})
  const claim = await f.act('automation.claim',{kind:'task',...ref(f.task)},headers)
  return {...f,agent,headers,claim}
}

const report = (claim,fields) => ({ ...ticket(claim), workId:claim.item.id, workRevision:claim.item.revision,
  snapshotId:claim.context.snapshotId, ...fields })

test('R14 PG · 真人无法伪造自动回报，原人工提测、分条独立验证与签收照常可用',local,async t=>{
  const {act,command,task,newUser,view,accept} = await setup(t)
  const dev = await newUser('facts-dev','开发人','dev')
  const qa = await newUser('facts-qa','独立测试人','qa')
  const started = await act('task.claim',ref(task),dev)
  const before = await view()
  await command('task.deliver',{...ref(started),...proof,automatic:facts('伪造运行',new Date().toISOString())},dev,403)
  assert.equal((await view()).revision,before.revision)
  const sent = await act('task.deliver',{...ref(started),code:proof.code,evidence:proof.evidence},dev)
  assert.equal(sent.build,proof.code)
  assert.equal(sent.rounds.length,1)
  assert.ok(!Object.hasOwn(sent.rounds[0],'automatic'))
  const ready = await act('task.integrate',ref(sent),dev)
  const partial = await act('task.verify',{...ref(ready),criteria:[terms[0]],pass:true,evidence:'顺序一致'},qa)
  await accept(409)
  const verified = await act('task.verify',{...ref(partial),criteria:[terms[1]],pass:true,evidence:'无隐藏列'},qa)
  assert.equal(verified.rounds[0].checks.length,2)
  assert.equal((await accept()).stage,'已验收')
})

test('R14 PG · 原受托交付仍可省略构建，不能通过原命令夹带 automatic',local,async t=>{
  const {act,command,claim,headers,req,accept,view} = await delegated(t,'mixed')
  const payload = {...ref(claim.item),code:proof.code,evidence:proof.evidence}
  const forged = {...payload,automatic:facts(claim.run.id,claim.run.startedAt)}
  const run = {...ticket(claim),command:'task.deliver'}
  const before = await view()
  await command('task.deliver',forged,headers,403)
  await command('automation.execute',{...run,payload:forged},headers,400)
  assert.equal((await view()).revision,before.revision)
  await act('automation.execute',{...run,payload},headers)
  const [sent] = (await req()).tasks
  assert.equal(sent.build,proof.code)
  assert.equal(sent.state,'待联调')
  assert.ok(!Object.hasOwn(sent.rounds[0],'automatic'))
  await accept(409)
})

test('R14 PG · 受控分派再次核对运行、职责、任务修订、有效期与交付依据',local,async t=>{
  const {db,project,agent,claim,req} = await delegated(t)
  // Exercise the internal dispatch boundary on detached copies of the actual
  // claimed PG state. Invalid combinations must never mutate a delivery.
  const {rows:[{state,prefix}]} = await db.query('SELECT state,prefix FROM df_project WHERE id=$1',[project])
  function attempt(edit) {
    const ctx = projectContext(project,prefix,structuredClone(state),agent)
    const run = ctx.data.runs.at(-1)
    const payload = {...ref(claim.item),...proof,automatic:facts(run.id,ctx.now)}
    edit(run,payload,ctx)
    const before = structuredClone(ctx.data)
    assert.throws(()=>dispatch(ctx,'task.deliver',payload),e=>[400,403,409].includes(e.status))
    assert.deepEqual(ctx.data,before)
  }
  for (const patch of [{agentId:'other'},{action:'verify'},{state:'已暂停'},{workId:'other'},
    {workRevision:claim.item.revision-1},{expiresAt:'2000-01-01T00:00:00Z'}]) attempt(run=>Object.assign(run,patch))
  attempt((run,p,ctx)=>ctx.data.runs.push({...run,id:'new-run'}))
  attempt((run,p,ctx)=>{ctx.data.policies[0].paused=true})
  for (const patch of [{source:'task.deliver'},{time:'过期时间'},{tests:{status:'failed'}},{tests:{status:'other'}}]) {
    attempt((run,p)=>Object.assign(p.automatic,patch))
  }
  for (const key of ['code','build','evidence']) attempt((run,p)=>{delete p[key]})
  attempt((run,p)=>{p.environment='与回报不一致'})
  const ctx = projectContext(project,prefix,state,agent)
  const automatic = facts(claim.run.id,ctx.now)
  const delivered = dispatch(ctx,'task.deliver',{...ref(claim.item),...proof,
    automatic:{...automatic,privateField:'忽略',tests:{...automatic.tests,privateField:'忽略'}}})
  assert.deepEqual(delivered.rounds[0].automatic,automatic)
  assert.deepEqual(delivered.rounds[0].checks,[])
  assert.deepEqual((await req()).tasks[0].rounds,[])
})

test('R14 PG · 自动自测通过仍须独立验证，驳回后按原任务追加轮次，未知值不继承上轮',local,async t=>{
  const {act,command,claim,agent,headers,grant,req,accept,newUser} = await delegated(t)
  const fields = { tests:{status:'passed',summary:'导出用例 8 项通过'}, environment:'隔离环境 A',
    next:'验证当前列权限', risk:'待核对旧会话', progress:'已提交候选构建' }
  const payload = report(claim,{...proof,...fields})
  const first = await act('automation.report',payload,headers,200,'facts-first')
  assert.deepEqual(await act('automation.report',payload,headers,200,'facts-first'),first)
  assert.equal(first.result.id,claim.item.id)
  assert.equal(first.result.state,'待联调')
  assert.equal(first.run.milestones.length,1)
  assert.equal(first.run.milestones[0].progress,fields.progress)
  const [sent] = (await req()).tasks
  assert.equal(sent.rounds.length,1)
  const [d] = sent.rounds
  assert.equal(d.byId,agent.id)
  assert.equal(d.issuedBy,agent.issuedBy)
  assert.deepEqual(d.automatic,{...facts(claim.run.id,d.time),tests:fields.tests,environment:fields.environment,
    next:fields.next,risk:fields.risk})
  assert.deepEqual(d.basis.map(b=>b.environment),terms.map(()=>fields.environment))
  assert.deepEqual(d.checks,[])
  assert.equal(d.pass,undefined)
  assert.equal(d.tester,undefined)
  await accept(409)
  assert.equal(await act('automation.next',{actions:['verify']},headers),null)

  const verifier = await grant('复测端',['verify'])
  const verify = await act('automation.next',{actions:['verify']},verifier.headers)
  assert.deepEqual(verify.context.delivery.tests,fields.tests)
  assert.deepEqual(verify.context.verification,[])
  assert.ok(!JSON.stringify(verify.context).includes(claim.lease))
  await act('automation.execute',{...ticket(verify),command:'task.verify',payload:{...ref(verify.item),
    round:1,build:proof.build,pass:false,evidence:'旧会话仍能下载隐藏列'}},verifier.headers)
  const rejected = (await req()).tasks[0].rounds[0]
  assert.equal(rejected.pass,false)
  assert.deepEqual(rejected.automatic,d.automatic)
  const retry = await act('automation.next',{actions:['develop']},headers)
  assert.equal(retry.item.id,sent.id)
  await act('automation.report',report(retry,{code:'columns-2',build:'build-2',evidence:'下载前重新检查权限'}),headers)
  const [latest] = (await req()).tasks
  assert.deepEqual(latest.rounds[0],rejected)
  assert.equal(latest.rounds.length,2)
  const second = latest.rounds[1]
  assert.deepEqual(second.automatic,{...facts(retry.run.id,second.time),tests:{status:'unknown'}})
  assert.deepEqual(second.checks,[])
  await accept(409)
  const qa = await newUser('facts-recheck','接续复测人','qa')
  const check = {...ref(latest),pass:true,evidence:'重放旧会话，确认不可下载隐藏列'}
  await command('task.verify',{...check,round:1,build:proof.build},qa,409)
  await act('task.verify',{...check,round:2,build:second.build},qa)
  const result = await accept()
  assert.equal(result.stage,'已验收')
  assert.deepEqual(result.acceptance.tasks,[{id:sent.id,code:second.code,build:second.build,round:2,tester:'接续复测人'}])
})

test('R14 PG · 自测失败或缺少提交、构建、证据时仅记录失败事实，不生成交付',local,async t=>{
  const {act,headers,claim,req,accept,view} = await delegated(t)
  const failed = {status:'failed',summary:'列序断言失败'}
  const failure = await act('automation.report',report(claim,{...proof,tests:failed}),headers)
  assert.equal(failure.result,null)
  for (const key of ['code','build','evidence']) {
    const r = await req()
    const task = await act('task.create',{req:r.id,revision:r.revision,title:'缺少 '+key,end:'网页'})
    const next = await act('automation.claim',{kind:'task',...ref(task)},headers)
    const fields = {...proof,tests:{status:'passed'}}
    delete fields[key]
    const missing = await act('automation.report',report(next,fields),headers)
    assert.equal(missing.result,null)
    assert.equal(missing.run.report[key],null)
  }
  const {data} = await view()
  assert.equal(data.runs.length,4)
  assert.deepEqual(data.runs.find(run=>run.id===claim.run.id).report.tests,failed)
  for (const run of data.runs) {
    assert.equal(run.state,'已失败')
    assert.equal(run.milestones.length,1)
    const task = data.requirements[0].tasks.find(item=>item.id===run.workId)
    assert.deepEqual(task.rounds,[])
    assert.equal(task.build,undefined)
  }
  await accept(409)
})
