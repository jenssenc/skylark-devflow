import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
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
