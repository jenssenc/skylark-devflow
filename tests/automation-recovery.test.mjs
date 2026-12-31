import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fixture, ref, ticket } from './fixture.mjs'
import { connect } from '../connector/session.ts'
import { loop, runOnce } from '../connector/run.ts'

async function sandbox(t,filename) {
  const root=await mkdtemp(resolve('connector/.tmp-recovery-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  return {root,adapter:resolve('connector/testing',filename),timeoutMs:10000}
}

// Loopback only, one fixture project. Interrupt the test's own MCP child at a
// precisely observed point in an HTTP write. Never log bodies or authorization.
async function interruptedSession(t, config) {
  const {url,project}=config
  assert.equal(new URL(url).hostname,'127.0.0.1')
  const path='/api/projects/'+project
  const seen=[]
  let cut, session
  const relay=createServer(async(req,res)=>{
    try {
      if (req.url.split('?')[0]!==path && req.url!==path+'/commands' && !req.url.startsWith(path+'/operations/')) {
        res.writeHead(404).end();return
      }
      let body=''
      for await (const part of req) body+=part
      const {type,operationId}=body ? JSON.parse(body) : {}
      seen.push({type,operationId,url:req.url})
      const interrupt=phase=>{
        if (!cut || cut.phase!==phase || cut.type!==type) return false
        const {pid}=session
        assert.ok(pid>1 && pid===cut.pid)
        const {httpOnly}=cut
        cut=undefined
        if (httpOnly) res.destroy()
        else process.kill(pid,'SIGKILL')
        return true
      }
      if (interrupt('before')) return
      const answer=await fetch(url+req.url,{method:req.method,headers:{authorization:req.headers.authorization,
        ...(req.headers['x-devflow-view']&&{'x-devflow-view':req.headers['x-devflow-view']}),
        ...(body?{'content-type':'application/json'}:{})},body:body||undefined,redirect:'error'})
      const payload=await answer.text()
      if (answer.ok && interrupt('after')) return
      res.writeHead(answer.status,{'content-type':'application/json'}).end(payload)
    } catch {res.writeHead(500).end('{}')}
  })
  relay.listen(0,'127.0.0.1')
  await once(relay,'listening')
  t.after(async()=>{
    await session?.close()
    const closed=once(relay,'close')
    relay.close();relay.closeAllConnections()
    await closed
  })
  session=await connect({...config,url:'http://127.0.0.1:'+relay.address().port})
  return {session,seen,drop:(type,phase,httpOnly=false)=>{cut={type,phase,httpOnly,pid:session.pid};return cut.pid}}
}

async function setup(t) {
  const f=await fixture(t)
  const {rows:[{version,schema}]}=await f.db.query("SELECT current_setting('server_version_num') AS version, current_schema() AS schema")
  assert.match(schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic('PG '+version+' · '+schema)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:20,maxConcurrent:1})
  return f
}

test('MCP 子进程在写入前与提交后退出，重连先查原回执，交付只有一次', {timeout:30000},async t=>{
  const f=await setup(t)
  const user=await f.grant('维护恢复',['maintain'])
  const added=await f.act('automation.maintenance',{source:'CI',key:'lost',title:'故障恢复检查'})
  const {session,seen,drop}=await interruptedSession(t,user.config)
  const first=drop('automation.next','after')
  const claimId=randomUUID()
  const current=await session.write('claim_next',{},claimId)
  assert.notEqual(session.pid,first)
  assert.equal(current.item.id,added.id)
  assert.equal(seen.filter(r=>r.operationId===claimId).length,1)
  assert.equal(seen.filter(r=>r.url.endsWith('/operations/'+claimId)).length,1)
  const second=drop('automation.progress','before')
  const id=randomUUID()
  current.run=await session.write('report_progress',{...ticket(current),progress:'已检查列权限'},id)
  assert.notEqual(session.pid,second)
  const ordered=seen.filter(r=>r.type==='automation.progress'||r.url.endsWith('/operations/'+id))
  assert.deepEqual(ordered.map(r=>r.operationId??'查回执'),[id,'查回执',id])
  const http=drop('automation.handoff','after',true)
  const handoff=randomUUID()
  current.run=await session.write('write_handoff',{...ticket(current),summary:'字段已核对',next:'复验',evidence:'检查表 #12'},handoff)
  assert.equal(session.pid,http)
  assert.equal(seen.filter(r=>r.operationId===handoff).length,1)
  assert.equal(seen.filter(r=>r.url.endsWith('/operations/'+handoff)).length,1)
  const last=drop('automation.execute','after')
  const terminal=randomUUID()
  const result=await session.write('complete_maintenance',{...ticket(current),payload:{...ref(current.item),evidence:'可见列已核对'}},terminal)
  assert.notEqual(session.pid,last)
  assert.equal(result.run.state,'已完成')
  assert.equal(seen.filter(r=>r.operationId===terminal).length,1)
  assert.equal(seen.filter(r=>r.url.endsWith('/operations/'+terminal)).length,1)
  const {data}=await f.view()
  assert.equal(data.runs.length,1)
  assert.equal(data.runs[0].milestones.length,1)
  assert.equal(data.handoffs.length,1)
  assert.equal(data.events.filter(e=>e.type==='automation.complete').length,1)
  assert.equal(data.maintenance[0].evidence,'可见列已核对')
  await session.close()
  await assert.rejects(()=>session.call('get_project_context'),e=>e.code==='MCP_CLOSED')
  assert.equal(session.pid,null)
})

test('费用达到上限后 MCP 回执丢失，常驻 worker 找回原暂停记录，释放执行槽继续下一项', {timeout:45000},async t=>{
  const f=await setup(t)
  const user=await f.grant('计量恢复',['maintain'])
  const {session,drop,seen}=await interruptedSession(t,user.config)
  const local=await sandbox(t,'meter.mjs')
  const set=(revision,maxCost)=>f.act('automation.policy',{id:'default',mode:'auto',revision,maxCost,costUnit:'次'})
  await set(1,1)
  const add=key=>f.act('automation.maintenance',{source:'计量',key,title:'导出检查 '+key})
  const first=await add('limited')
  const second=await add('under')
  const original=drop('automation.progress','after')
  const records=[]
  const controller=new AbortController()
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(25000)])
  // A new ceiling takes effect after recovery, before the next poll. The
  // first item's lease must stay frozen when the next item starts running.
  const client={...session,call:async(name,params)=>{
    if(name==='get_project_context' && records.length===1) await set(2,5)
    return session.call(name,params)
  }}
  await loop(client,local,{signal,once:false,actions:['maintain'],pollMs:100,emit:row=>{
    records.push(row)
    if(records.length>=2 || row.status) controller.abort()
  }})
  assert.notEqual(session.pid,original)
  assert.deepEqual(records.map(r=>[r.workId,r.state,r.cost]),[[first.id,'已暂停',1],[second.id,'已完成',2]])
  const reports=seen.filter(r=>r.type==='automation.progress')
  assert.equal(reports.length,3)
  assert.equal(seen.filter(r=>r.url.endsWith('/operations/'+reports[0].operationId)).length,1)
  assert.equal(seen.filter(r=>r.type==='automation.execute').length,1)
  assert.ok(!seen.some(r=>r.type==='automation.fail'))
  const {data}=await f.view()
  assert.equal(data.runs.length,2)
  assert.deepEqual(data.runs[0].milestones.map(m=>m.cost),[1])
  assert.equal(data.runs[0].state,'已暂停')
  assert.equal(data.maintenance[0].evidence,undefined)
  assert.equal(data.maintenance[1].state,'已完成')
  assert.equal((await readdir(local.root)).length,2)
  assert.equal(await session.write('claim_next',{}),null)
})

test('常驻端从丢失的交付响应继续，失败的工作释放唯一执行槽，下一项仍可交付', {timeout:25000},async t=>{
  const f=await setup(t)
  const user=await f.grant('接续执行端',['maintain'])
  const {session,drop}=await interruptedSession(t,user.config)
  const local=await sandbox(t,'recovery.mjs')
  const items=[]
  for(const key of ['first','invalid','next']) items.push(await f.act('automation.maintenance',{source:'CI',key,title:key}))
  const original=drop('automation.execute','after')
  const records=[]
  const controller=new AbortController()
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(9000)])
  await loop(session,local,{once:false,actions:['maintain'],signal,pollMs:100,emit:row=>{
    records.push(row)
    if(row.workId===items[2].id || row.status) controller.abort()
  }})
  assert.notEqual(session.pid,original)
  assert.deepEqual(records.map(r=>r.state),['已完成','已失败','已完成'])
  const {data}=await f.view()
  assert.equal(data.runs.length,3)
  assert.equal(data.events.filter(e=>e.type==='automation.complete').length,2)
  assert.equal(data.maintenance[1].evidence,undefined)
  assert.match(data.runs[1].reason,/拒绝/)
  assert.equal(data.runs[1].retryAt,'')
  assert.equal((await readdir(local.root)).filter(f=>f.startsWith('job-')).length,3)
  assert.equal(await session.write('claim_next',{}),null)
})

test('MCP 在中间提测时退出，原适配器继续核验同一构建，重新领取只看到授权的交接证据', {timeout:25000},async t=>{
  const f=await setup(t)
  const dev=await f.grant('开发接续',['develop'])
  const qa=await f.grant('独立测试',['verify'])
  const delegate=await f.grant('替补测试',['verify'])
  await f.act('version.create',{name:'1.2',date:'2031-08-01'})
  const r=await f.act('requirement.create',{title:'跨页导出',ends:['后端'],version:'1.2'})
  const task=await f.act('task.create',{req:r.id,revision:r.revision,end:'后端',title:'保留筛选'})
  const first=await f.act('automation.next',{},dev.headers)
  const evidence='仅供开发接续的字段映射'
  first.run=await f.act('automation.handoff',{...ticket(first),summary:'字段已排序',next:'联调',evidence},dev.headers)
  await f.act('automation.execute',{...ticket(first),command:'task.deliver',payload:{...ref(first.item),build:'selected',code:'ref1',evidence:'通过筛选检查'}},dev.headers)
  const v=await f.act('automation.next',{},qa.headers)
  const proof='验证样例 #214'
  v.run=await f.act('automation.handoff',{...ticket(v),summary:'空表已验证',next:'跨页验证',evidence:proof},qa.headers)
  const taken=await f.act('automation.takeover',{...ref(v.run),reason:'原验证端下线',checked:true})
  await f.act('automation.requeue',{...ref(taken),reason:'接续跨页检查',checked:true})
  await f.command('automation.progress',{...ticket(v),progress:'过时结果'},qa.headers,403)
  const {session,drop}=await interruptedSession(t,delegate.config)
  const context=await session.call('get_work',{kind:'task',id:task.id})
  assert.ok(!JSON.stringify(context).includes(evidence))
  assert.equal(context.handoffs[0].evidence,proof)
  assert.equal(context.handoffs[0].round,2)
  assert.equal(context.handoffs[0].workRevision,v.item.revision)
  const local=await sandbox(t,'recovery.mjs')
  const pid=drop('automation.execute','after')
  const result=await runOnce(session,local,['verify'],new AbortController().signal)
  assert.equal(result.state,'已完成')
  assert.notEqual(session.pid,pid)
  const {data}=await f.view()
  assert.equal(data.runs.length,3)
  assert.equal(data.runs[2].agent,delegate.agent.name)
  assert.equal(data.runs[2].command,'task.verify')
  const verified=data.requirements[0].tasks[0]
  assert.equal(verified.state,'已完成')
  assert.equal(verified.rounds[0].checks.length,1)
  assert.equal(verified.rounds[0].tester,delegate.agent.name)
  assert.equal(data.events.filter(e=>e.type==='task.integrate').length,1)
  assert.equal(data.events.filter(e=>e.type==='task.verify').length,1)
  assert.equal((await readdir(local.root)).filter(f=>f.startsWith('job-')).length,1)
})

test('撤销后重开同一 Bug，旧运行不能阻止 MCP 再次领取，也不能改写新轮次', {timeout:20000},async t=>{
  const f=await setup(t)
  const repair=await f.grant('修复接续',['fix'])
  const session=await connect(repair.config)
  t.after(()=>session.close())
  const bug=await f.act('bug.create',{title:'列顺序',desc:'切换分页后列序错位',expect:'保留当前顺序'})
  const first=await session.write('claim_next',{})
  const failed=await session.write('report_failure',{...ticket(first),reason:'环境不可用'})
  assert.equal(failed.state,'已失败')
  assert.equal(await session.write('claim_next',{}),null)
  const cancelled=await f.act('bug.cancel',{...ref(first.item),reason:'当前版本暂缓处理'})
  const reopened=await f.act('bug.reopen',{...ref(cancelled),reason:'新版本复现'})
  const available=await session.call('list_tasks',{kind:'bug',claimable:true})
  assert.deepEqual(available.items.map(x=>x.id),[bug.id])
  await f.command('automation.takeover',{...ref(failed),checked:true,reason:'过期窗口'},f.pm,409)
  const second=await session.write('claim_next',{})
  assert.equal(second.item.id,reopened.id)
  assert.equal(second.run.round,2)
  assert.equal(second.run.failures,0)
  await f.command('automation.progress',{...ticket(first),progress:'旧结果'},repair.headers,403)
  const fixed=await session.write('submit_fix',{...ticket(second),payload:{...ref(second.item),
    fix:'复用列配置',build:'page-2',code:'c2',evidence:'分页前后列序一致'}})
  const closed=await f.act('bug.retest',{...ref(fixed.result),round:1,build:'page-2',pass:true,verdict:'已独立复测'})
  assert.equal(closed.state,'已关闭')
  const {data}=await f.view()
  assert.equal(data.runs.length,2)
  assert.equal(data.runs[0].reason,'环境不可用')
  assert.equal(data.bugs[0].rounds.length,1)
})

test('验证端故障后真人独立驳回，原修复端通过 MCP 领取返工并提交第二轮', {timeout:20000},async t=>{
  const f=await setup(t)
  const repair=await f.grant('跨页修复',['fix'])
  const verify=await f.grant('跨页验证',['verify'])
  const session=await connect(repair.config)
  t.after(()=>session.close())
  const bug=await f.act('bug.create',{title:'导出分页',desc:'跨页丢失筛选',expect:'保留筛选'})
  const fix=async(claim,build)=>session.write('submit_fix',{...ticket(claim),payload:{...ref(claim.item),
    fix:'保留筛选',build,code:'change-'+build,evidence:'分页用例'}})
  const first=await session.write('claim_next',{})
  const delivered=await fix(first,'v1')
  const check=await f.act('automation.next',{},verify.headers)
  const failed=await f.act('automation.fail',{...ticket(check),reason:'检查环境不可用'},verify.headers)
  assert.equal(await f.act('automation.next',{},verify.headers),null)
  assert.equal((await f.view()).data.runs.at(-1).state,'已失败')
  await f.act('bug.retest',{...ref(delivered.result),round:1,build:'v1',pass:false,verdict:'换页仍丢失筛选'})
  const available=await session.call('list_tasks',{kind:'bug',claimable:true})
  assert.deepEqual(available.items.map(x=>x.id),[bug.id])
  assert.equal((await f.view()).data.runs.at(-1).state,'已交回')
  await f.command('automation.requeue',{...ref(failed),reason:'迟到的核对',checked:true},f.pm,409)
  const again=await session.write('claim_next',{})
  assert.equal(again.item.owner,repair.agent.name)
  assert.equal(again.run.failures,0)
  assert.equal(again.item.rounds[0].verdict,'换页仍丢失筛选')
  await fix(again,'v2')
  const next=await f.act('automation.next',{},verify.headers)
  await f.command('automation.renew',ticket(check),verify.headers,403)
  const final=await f.act('automation.execute',{...ticket(next),command:'bug.retest',
    payload:{...ref(next.item),round:2,build:'v2',pass:true,verdict:'跨页筛选通过'}},verify.headers)
  assert.equal(final.result.state,'已关闭')
  assert.deepEqual(final.result.rounds.map(x=>x.pass),[false,true])
  assert.equal((await f.view()).data.runs[1].reason,'检查环境不可用')
})

test('历史验证故障缺少轮次标识，旧活动移出快照后按新交付证据恢复 MCP 领取', {timeout:20000},async t=>{
  const f=await setup(t)
  const dev=await f.newUser('legacy-builder','导出开发','dev')
  const qa=await f.grant('恢复验证',['verify'])
  const session=await connect(qa.config)
  t.after(()=>session.close())
  await f.act('version.create',{name:'1.2',date:'2031-08-01'})
  const r=await f.act('requirement.create',{title:'跨页导出',ends:['前端'],version:'1.2'})
  const task=await f.act('task.create',{req:r.id,revision:r.revision,title:'列序',end:'前端',owner:'导出开发'})
  const submit=item=>f.act('task.deliver',{...ref(item),code:'same',build:'same',evidence:'列序一致'},dev)
  const first=await submit(task)
  const v=await session.write('claim_next',{})
  const failure=await session.write('report_failure',{...ticket(v),reason:'检查机故障'})
  // Only the disposable fixture project is put in the pre-marker format.
  const result=await f.db.query(
    "UPDATE df_project SET state=state #- '{runs,0,_verification}' WHERE id=$1 AND current_schema() ~ '^t_[0-9a-f]{32}$' AND state #>> '{runs,0,id}'=$2 AND state #>> '{runs,0,state}'='已失败'",[f.project,v.run.id])
  assert.equal(result.rowCount,1)
  assert.equal(await session.write('claim_next',{}),null)
  const rejected=await f.act('task.verify',{...ref(first),pass:false,evidence:'导出缺少城市列'})
  const second=await submit(rejected)
  assert.ok(Date.parse(second.rounds.at(-1).time)>Date.parse(failure.endedAt))
  const trimmed=await f.db.query(
    "UPDATE df_project SET state=jsonb_set(state,'{events}','[]'::jsonb) WHERE id=$1 AND current_schema() ~ '^t_[0-9a-f]{32}$' AND state #>> '{runs,0,id}'=$2",[f.project,v.run.id])
  assert.equal(trimmed.rowCount,1)
  const before=await f.view()
  assert.equal(before.data.runs[0].state,'已交回')
  assert.equal(before.data.runs[0].takenBy,undefined)
  const jobs=await session.call('list_tasks',{kind:'task',claimable:true})
  assert.deepEqual(jobs.items.map(x=>x.id),[task.id])
  await f.command('automation.takeover',{...ref(failure),checked:true,reason:'过期窗口'},f.pm,409)
  assert.equal((await f.view()).revision,before.revision)
  const next=await session.write('claim_next',{})
  assert.equal(next.run.failures,0)
  assert.equal(next.item.round,2)
  const verified=await session.write('submit_verification',{...ticket(next),payload:{...ref(next.item),
    build:'same',round:2,pass:true,evidence:'新构建已包含城市列'}})
  assert.equal(verified.result.state,'已完成')
  assert.deepEqual(verified.result.rounds.map(row=>row.pass),[false,true])
  const {data}=await f.view()
  assert.equal(data.runs[0].reason,'检查机故障')
  assert.equal(data.runs[1].round,2)
})
