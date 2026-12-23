import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture, ref } from './fixture.mjs'
import { connect } from '../connector/session.ts'
import { api } from '../connector/api.ts'

const denied = status => error => error.status === status
// The shared test fixture owns the disposable schema, local API and cleanup.
async function clientSetup(t) {
  const {url,db,pm:{cookie}}=await fixture(t)
  const {rows:[target]}=await db.query("SELECT current_setting('server_version_num') AS version, current_schema() AS schema")
  assert.match(target.schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic('PostgreSQL '+target.version+' · '+target.schema)
  async function admin(path,body,method=body?'POST':'GET') {
    const response=await fetch(url+'/api'+path,{method,headers:body?{cookie,'Content-Type':'application/json'}:{cookie},body:body ? JSON.stringify(body) : undefined})
    const result=await response.json()
    if(!response.ok) throw Object.assign(new Error(result.error),{status:response.status,code:result.code})
    return result
  }
  async function project(name) {
    const p=await admin('/projects',{name,prefix:'AF'})
    const path='/projects/'+p.id
    const read=async()=>(await admin(path)).data
    const act=async(type,payload)=>(await admin(path+'/commands',{type,payload,operationId:randomUUID()})).result
    const grant=async(name,capabilities)=>{
      const {token,agent}=await admin(path+'/agents',{name,capabilities,expiresAt:new Date(Date.now()+3600000).toISOString()})
      const options={url,project:p.id,token}
      return {options,client:api(options),agent,env:{ DEVFLOW_URL:url,DEVFLOW_PROJECT:p.id,DEVFLOW_TOKEN:token },
        revoke:()=>admin(path+'/agents/'+agent.id,null,'DELETE')}
    }
    await act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:15,maxConcurrent:4,maxRetries:2})
    return {act,read,grant,id:p.id}
  }
  return project
}
function subprocess(file,args,env) {
  const child=spawn(process.execPath,[resolve('connector',file),...args],{env,shell:false,stdio:['pipe','pipe','pipe']})
  let output='', errors=''
  child.stdout.on('data',buf=>{output+=buf})
  child.stderr.on('data',buf=>{errors+=buf})
  const done=once(child,'close').then(([code])=>({code,output,errors}))
  return {child,done,logs:()=>({output,errors})}
}
async function until(read,ready,jobs=[],seconds=25) {
  const end=Date.now()+seconds*1000
  while(Date.now()<end) {
    const data=await read()
    if(ready(data)) return data
    if(jobs.some(j=>j.child.exitCode !== null) || data.runs.some(r=>r.state==='已失败')) break
    await wait(100)
  }
  const d=await read()
  assert.fail(JSON.stringify({runs:d.runs.map(r=>[r.workId,r.state,r.reason]),logs:jobs.map(j=>j.logs())}))
}

test('隔离 PG17、Fastify、MCP stdio、CLI 与外部执行端', {timeout:90000},async t=>{
  const project=await clientSetup(t)
  const host=await mkdtemp(resolve('connector/.tmp-automation-'))
  try {
    await t.test('按授权列工具、CLI 读取、同一操作断线恢复、历史访问与撤权',async()=>{
      const p=await project('维护与接续')
      const user=await p.grant('维护端',['maintain'])
      const payload={title:'升级检查',source:'CI',key:'new-release'}
      const copies=await Promise.all([p.act('automation.maintenance',payload),p.act('automation.maintenance',payload)])
      assert.equal(copies[0].id,copies[1].id)
      const cli=subprocess('cli.ts',['list_tasks'],user.env)
      cli.child.stdin.end(JSON.stringify({claimable:true}))
      const out=await cli.done
      assert.equal(out.code,0,out.errors)
      assert.equal(JSON.parse(out.output).total,1)
      const client=await connect(user.options)
      const op=randomUUID()
      let ticket
      try {
        const names=(await client.list()).tools.map(t=>t.name)
        assert.ok(names.includes('complete_maintenance'))
        assert.ok(!names.includes('plan_requirement'))
        assert.ok(!names.includes('submit_fix'))
        await assert.rejects(()=>client.call('submit_fix',{}),denied(403))
        ticket=await client.write('claim_next',{},op)
      } finally {await client.close()}
      const resumed=await connect(user.options)
      try {
        const same=(await resumed.call('get_operation_result',{operationId:op})).result
        assert.equal(same.run.id,ticket.run.id)
        assert.equal(same.lease,ticket.lease)
        await assert.rejects(()=>resumed.write('claim_next',{workspace:'other'},op),denied(409))
        const finish={...ref(ticket.run),lease:ticket.lease,payload:{...ref(ticket.item),evidence:'离线升级检查通过'}}
        const once=randomUUID()
        const both=await Promise.all([resumed.write('complete_maintenance',finish,once),resumed.write('complete_maintenance',finish,once)])
        assert.deepEqual(both[0],both[1])
        assert.equal((await resumed.call('get_operation_result',{operationId:once})).result.run.state,'已完成')
        await assert.rejects(()=>resumed.call('get_operation_result',{operationId:op}),denied(409))
        const data=await p.read()
        assert.equal(data.runs.length,1)
        assert.equal(data.events.filter(e=>e.type==='automation.complete').length,1)
        assert.ok(!JSON.stringify(data).includes(ticket.lease))
        await user.revoke()
        await assert.rejects(()=>resumed.call('get_operation_result',{operationId:once}),denied(401))
      } finally {await resumed.close()}
    })
    await t.test('真人和两个 Agent 并发争领一次成功，项目间隔离',async()=>{
      const p=await project('竞争验证')
      const a=await p.grant('修复甲',['fix'])
      const b=await p.grant('修复乙',['fix'])
      const issue=await p.act('bug.create',{title:'导出异常',desc:'列表不完整',expect:'保持筛选条件'})
      const results=await Promise.allSettled([
        a.client.command('automation.claim',{...ref(issue),kind:'bug'}),
        b.client.command('automation.claim',{...ref(issue),kind:'bug'}),
        p.act('bug.claim',ref(issue)),
      ])
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
      assert.ok(results.every(r=>r.status==='fulfilled'||r.reason.status===409))
      const data=await p.read()
      assert.equal(data.bugs[0].revision,2)
      assert.equal(data.events.filter(e=>e.type==='bug.claim').length,1)
      const other=await project('隔离验证')
      await assert.rejects(()=>api({...a.options,project:other.id}).snapshot(),denied(404))
    })
    await t.test('按当前项目、主体和 Skill 授权版本动态裁剪 MCP 工具和内容',async()=>{
      const p=await project('技能授权')
      const user=await p.grant('测试工具端',['verify'])
      const session=await connect(user.options)
      try {
        const skill=await p.act('skill.create',{name:'检查可见列',slug:'export-check',type:'测试',scope:'项目',desc:'检查可见列',permissions:['查看任务']})
        const args={id:skill.id,version:skill.version}
        const grant=()=>p.act('skill.grant',{...ref(skill),version:skill.version,permissions:skill.permissions,agentId:user.agent.id})
        await assert.rejects(()=>session.call('get_skill',args),denied(403))
        const installed=await grant()
        assert.equal((await session.call('get_skill',args)).version,skill.version)
        await p.act('skill.revoke',ref(installed))
        await assert.rejects(()=>session.call('get_skill',args),denied(403))
        await grant()
        await p.act('skill.update',{...ref(skill),version:'2.0.0',permissions:['查看任务','查看缺陷']})
        assert.ok(!(await session.list()).tools.some(t=>t.name==='get_skill'))
      } finally {await session.close()}
    })
    await t.test('运行中续租、暂停后中止本地进程，继续下一项，超时转人工',async()=>{
      const p=await project('暂停与超时')
      const user=await p.grant('维护执行端',['maintain'])
      await p.act('automation.policy',{id:'default',revision:1,mode:'auto',leaseSeconds:5,maxConcurrent:1})
      const root=join(host,'stop')
      await mkdir(root)
      const add=key=>p.act('automation.maintenance',{source:'回归',key,title:key})
      await add('pause')
      const env={...user.env,DEVFLOW_POLL_MS:'100',DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:resolve('connector/testing/slow.mjs')}
      const job=subprocess('worker.ts',[],env)
      try {
        const data=await until(p.read,d=>d.runs[0]?.revision>=4 && d.runs[0].progress==='检查中',[job])
        const active=data.runs[0]
        assert.ok(Date.parse(active.heartbeatAt)>Date.parse(active.startedAt))
        assert.equal(active.milestones.length,1)
        await p.act('automation.pause',{...ref(active),reason:'人工接管前先暂停'})
        await add('fast')
        const finished=await until(p.read,d=>d.maintenance[1].state==='已完成',[job])
        assert.equal(finished.runs[0].state,'已暂停')
        assert.equal(finished.maintenance[0].evidence,undefined)
        assert.equal(finished.runs[1].agent,user.agent.name)
      } finally {job.child.kill('SIGTERM');await job.done}
      await add('timeout')
      const scheduled=subprocess('worker.ts',['--once'],{...env,DEVFLOW_TIMEOUT_MS:'500'})
      const result=await scheduled.done
      assert.equal(result.code,0,result.errors)
      const data=await p.read()
      assert.equal(data.runs.at(-1).state,'已失败')
      assert.match(data.runs.at(-1).reason,/超时/)
      assert.equal(data.agents[0].clientMode,'scheduled')
      assert.equal((await user.client.command('automation.next',{})).result,null)
    })
    await t.test('三个常驻执行端无人逐单提示，拆分、缺陷、两轮返工、独立验证与后续维护',async()=>{
      const p=await project('自动列表导出')
      const people=await Promise.all([
        p.grant('协调与维护',['plan','maintain']),p.grant('开发与修复',['develop','fix']),p.grant('独立测试',['verify','report']),
      ])
      const root=join(host,'jobs')
      await mkdir(root)
      await p.act('version.create',{name:'1.0',date:'2031-08-01'})
      await p.act('requirement.create',{title:'列表导出保留筛选和列顺序',desc:'仅导出有权读取的字段',version:'1.0',
        ends:['前端','后端'],criteria:['仅导出有权读取的字段'],urgent:true})
      await p.act('automation.maintenance',{title:'检查空列表导出',source:'离线回归',key:'empty'})
      const jobs=people.map(user=>subprocess('worker.ts',[],{...user.env,DEVFLOW_POLL_MS:'100',
        DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:resolve('connector/testing/export.mjs')}))
      try {
        const data=await until(p.read,d=>d.maintenance[0].state==='已完成' && d.requirements[0].tasks.length===2 &&
          d.requirements[0].tasks.every(t=>t.state==='已完成') && d.bugs[0]?.state==='已关闭',jobs)
        const r=data.requirements[0]
        assert.equal(r.stage,'待测试')
        assert.equal(r.owner,'协调与维护')
        assert.ok(!r.acceptance)
        assert.equal(data.bugs.length,1)
        assert.deepEqual(data.bugs[0].rounds.map(x=>x.pass),[false,true])
        assert.deepEqual(r.tasks[0].rounds.map(x=>x.pass),[false,true])
        assert.deepEqual(r.tasks[1].dependsOn,[r.tasks[0].id])
        assert.ok(r.tasks.every(t=>t.rounds.at(-1).tester==='独立测试' && t.owner==='开发与修复'))
        assert.ok(data.agents.every(a=>a.clientMode==='daemon' && a.lastSeen))
        assert.equal(data.runs.length,12)
        assert.equal(new Set(data.runs.map(r=>r.workspace)).size,12)
        assert.equal(data.runs.filter(r=>r.state!=='已完成').length,0)
        const final=data.runs.filter(r=>r.action==='develop').at(-1)
        const output=JSON.parse(await readFile(join(root,final.workspace,'export.json'),'utf8'))
        assert.deepEqual(output,[['序号','名称'],[2,'乙']])
        assert.ok(data.handoffs.length>=5)
        assert.ok(data.events.every(e=>e.type!=='version.release'))
        assert.equal((await p.act('requirement.accept',ref(r))).stage,'已验收')
      } finally {
        for(const j of jobs) j.child.kill('SIGTERM')
        const log=await Promise.all(jobs.map(j=>j.done))
        for (const {options} of people) assert.ok(!JSON.stringify(log).includes(options.token))
      }
    })
  } finally {await rm(host,{recursive:true,force:true})}
})

test('AF-02 两个常驻 worker 在真实时钟跨期领取，每期一个 MT，停用后无新领取', {timeout:48000}, async t=>{
  const factory=await clientSetup(t)
  const p=await factory('跨期自动维护')
  const users=await Promise.all(['维护甲','维护乙'].map(name=>p.grant(name,['maintain'])))
  const host=await mkdtemp(resolve('connector/.tmp-automation-'))
  const jobs=[]
  try {
    // The next fixed minute boundary is close enough for a real recurrence,
    // without changing the server clock or editing the fixture's state.
    const input={title:'检查列表字段',source:'每日校验',key:'check-columns',intervalMinutes:1,
      dueAt:new Date(Date.now()-48000).toISOString()}
    const created=await Promise.all([p.act('automation.maintenanceRule',input),p.act('automation.maintenanceRule',input)])
    assert.equal(created[0].id,created[1].id)
    const before=await p.read()
    assert.equal(before.maintenance.length,0)
    assert.equal(before.maintenanceRules.length,1)
    for (const user of users) jobs.push(subprocess('worker.ts',[],{...user.env,DEVFLOW_POLL_MS:'100',
      DEVFLOW_WORK_ROOT:host,DEVFLOW_ADAPTER:resolve('connector/testing/export.mjs')}))
    const done=await until(p.read,d=>d.maintenance.length===2 && d.maintenance.every(m=>m.state==='已完成'),jobs,36)
    const [first,second]=done.maintenance
    assert.deepEqual(done.maintenance.map(m=>m.occurrence),[1,2])
    assert.notEqual(first.id,second.id)
    assert.equal(Date.parse(second.dueAt)-Date.parse(first.dueAt),60000)
    assert.equal(done.runs.length,2)
    assert.equal(done.events.filter(e=>e.type==='automation.occurrence').length,2)
    for (const r of done.runs) {
      assert.equal(r.automatic,true)
      assert.equal(r.action,'maintain')
      const item=done.maintenance.find(m=>m.id===r.workId)
      assert.equal(item.ruleId,created[0].id)
      assert.equal(await readFile(join(host,r.workspace,'export.json'),'utf8'),item.evidence)
      assert.deepEqual(JSON.parse(item.evidence),[['序号','名称'],[2,'乙']])
    }
    assert.ok(done.agents.every(a=>a.clientMode==='daemon'))
    const stop=await p.act('automation.ruleStatus',{...ref(done.maintenanceRules[0]),enabled:false})
    assert.equal(stop.enabled,false)
    assert.equal((await p.read()).maintenanceRules[0].queueReason,'规则已停用')
    // A second already-due rule is stopped in the same isolated project
    // after the two daemons exit. Verify a due poll has no side effect.
  } finally {
    for (const job of jobs) job.child.kill('SIGTERM')
    await Promise.all(jobs.map(job=>job.done))
    await rm(host,{recursive:true,force:true})
  }
  const disabled=await p.act('automation.maintenanceRule',{title:'停用项',source:'维护',key:'disabled',intervalMinutes:5})
  await p.act('automation.ruleStatus',{...ref(disabled),enabled:false})
  const snapshots=await Promise.all(users.map(user=>user.client.command('automation.next',{})))
  assert.ok(snapshots.every(r=>r.result===null))
  assert.equal((await p.read()).maintenance.length,2)
})

test('费用 · MCP 与 CLI 同轮累计、重复确认、达到上限保留真实费用，旧执行权全部失效',{timeout:60000},async t=>{
  const factory=await clientSetup(t)
  const p=await factory('单轮费用回报')
  const actor=await p.grant('带用量的执行端',['maintain'])
  const session=await connect(actor.options)
  t.after(()=>session.close())
  const tool=(await session.list()).tools.find(x=>x.name==='report_progress')
  assert.equal(tool.inputSchema.properties.cost.minimum,0)
  assert.equal(tool.inputSchema.properties.costUnit.maxLength,32)
  const pattern=new RegExp(tool.inputSchema.properties.costUnit.pattern)
  assert.ok(pattern.test('CNY') && pattern.test('元') && !pattern.test('元\n点'))
  const work=await p.act('automation.maintenance',{title:'导出检查',source:'CI',key:'budget'})
  const ticket=await session.write('claim_next',{})
  const current=()=>({...ref(ticket.run),lease:ticket.lease})
  assert.equal(ticket.run.cost,null)
  assert.equal(ticket.run.maxCost,null)
  const first={...current(),progress:'已取得回报',cost:0,costUnit:'元',operationId:randomUUID()}
  const cli=subprocess('cli.ts',['report_progress'],actor.env)
  cli.child.stdin.end(JSON.stringify(first))
  const receipt=await cli.done
  assert.equal(receipt.code,0,receipt.errors)
  ticket.run=JSON.parse(receipt.output).result
  assert.equal(ticket.run.cost,0)
  assert.deepEqual(await session.write('report_progress',first,first.operationId),ticket.run)
  ticket.run=await session.write('report_progress',{...current(),progress:'第一批',cost:0.5,costUnit:'元'})
  const prior=await p.read()
  await assert.rejects(()=>session.write('report_progress',{...current(),progress:'回退',cost:0.25,costUnit:'元'}),denied(409))
  await assert.rejects(()=>session.write('report_progress',{...current(),progress:'改单位',cost:1,costUnit:'次'}),denied(409))
  await assert.rejects(()=>session.write('report_progress',{...current(),progress:'缺单位',cost:1}),denied(400))
  assert.deepEqual((await p.read()).runs,prior.runs)
  await p.act('automation.policy',{id:'default',revision:1,mode:'auto',maxCost:1.25,costUnit:'元'})
  const op=randomUUID()
  const over={...current(),progress:'最后一次实测',cost:1.35,costUnit:'元'}
  const [run,duplicate]=await Promise.all([session.write('report_progress',over,op),session.write('report_progress',over,op)])
  assert.deepEqual(run,duplicate)
  ticket.run=run
  assert.equal(run.state,'已暂停')
  assert.equal(run.cost,1.35)
  assert.equal(run.maxCost,1.25)
  assert.equal(run.costUnit,'元')
  assert.match(run.reason,/费用上限/)
  assert.deepEqual(run.milestones.map(m=>m.cost),[0,0.5,1.35])
  const data=await p.read()
  assert.equal(data.events.filter(e=>e.type==='automation.progress').length,3)
  assert.equal(data.maintenance[0].id,work.id)
  assert.equal(data.maintenance[0].evidence,undefined)
  assert.equal(data.runs[0].cost,run.cost)
  assert.equal((await session.call('get_project_context')).runs[0].state,'已暂停')
  assert.equal(await session.write('claim_next',{}),null)
  await assert.rejects(()=>session.write('renew_execution',current()),denied(403))
  await assert.rejects(()=>session.write('report_failure',{...current(),reason:'不应重试',retryable:true}),denied(403))
  await assert.rejects(()=>session.write('complete_maintenance',{...current(),payload:{...ref(ticket.item),evidence:'超限后提交'}}),denied(403))
  assert.deepEqual((await p.read()).runs,data.runs)
})

test('费用 · worker 在本机和服务端两种触顶路径均终止适配器，丢弃同批交付且不重试',{timeout:90000},async t=>{
  const factory=await clientSetup(t)
  const p=await factory('适配器费用限制')
  const worker=await p.grant('计量端',['maintain'])
  const host=await mkdtemp(resolve('connector/.tmp-automation-'))
  const env={...worker.env,DEVFLOW_POLL_MS:'100',DEVFLOW_WORK_ROOT:host,DEVFLOW_ADAPTER:resolve('connector/testing/meter.mjs')}
  const set=async maxCost=>p.act('automation.policy',{id:'default',revision:(await p.read()).policies[0].revision,
    mode:'auto',maxConcurrent:1,leaseSeconds:30,maxCost,costUnit:'次'})
  const add=key=>p.act('automation.maintenance',{source:'计量',key,title:'检查列序 '+key})
  try {
    for (const key of ['known','lower']) {
      const cap=key==='known'?2:6
      await set(cap)
      const task=await add(key)
      const proc=subprocess('worker.ts',['--once'],env)
      try {
        if (key==='lower') {
          const started=await until(p.read,d=>d.runs.some(r=>r.workId===task.id && r.cost===1),[proc])
          const running=started.runs.at(-1)
          assert.equal(running.state,'运行中')
          assert.equal(running.maxCost,6)
          await set(2)
          assert.equal((await p.read()).runs.at(-1).maxCost,2)
          await writeFile(join(host,running.workspace,'ready'),'continue')
        }
        const state=await until(p.read,d=>d.runs.at(-1)?.workId===task.id && d.runs.at(-1)?.state==='已暂停',[proc])
        const stopped=state.runs.at(-1)
        const timeout=AbortSignal.timeout(10000)
        const result=await Promise.race([proc.done,once(timeout,'abort').then(()=>assert.fail('adapter was not stopped'))])
        assert.equal(result.code,0,result.errors)
        const summary=JSON.parse(result.output)
        assert.deepEqual([summary.state,summary.cost,summary.maxCost,summary.costUnit],['已暂停',2,2,'次'])
        assert.equal(stopped.id,summary.id)
        assert.equal(stopped.failures,0)
        assert.ok(!stopped.retryAt)
        assert.deepEqual(stopped.milestones.map(m=>m.cost),[1,2])
        assert.equal(state.maintenance.at(-1).evidence,undefined)
        const meter=JSON.parse(await readFile(join(host,stopped.workspace,'meter.json'),'utf8'))
        assert.equal(meter.maxCost,cap)
        assert.equal(meter.cost,null)
        assert.throws(()=>process.kill(meter.pid,0),error=>error.code==='ESRCH')
        assert.equal((await worker.client.command('automation.next',{})).result,null)
      } finally {
        if (proc.child.exitCode===null) proc.child.kill('SIGTERM')
        await proc.done
      }
    }
    await set(5)
    const available=await add('under')
    const normal=subprocess('worker.ts',['--once'],env)
    try {
      const result=await normal.done
      assert.equal(result.code,0,result.errors)
      assert.equal(JSON.parse(result.output).state,'已完成')
      const final=await p.read()
      assert.deepEqual(final.runs.map(r=>[r.state,r.cost]),[['已暂停',2],['已暂停',2],['已完成',2]])
      assert.equal(final.runs[2].workId,available.id)
      assert.equal(final.maintenance[2].evidence,'两组可见列检查通过')
      assert.equal(final.events.filter(e=>e.type==='automation.complete').length,1)
      assert.equal(final.events.filter(e=>e.type==='automation.fail').length,0)
    } finally {
      if (normal.child.exitCode===null) normal.child.kill('SIGTERM')
      await normal.done
    }
  } finally { await rm(host,{recursive:true,force:true}) }
})
