import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { runAdapter } from '../connector/adapter.ts'
import { fixture, ref, ticket } from './fixture.mjs'

const local={skip:process.env.DEVFLOW_DATABASE_URL ? '仅在本项目私有 PostgreSQL 的临时 schema 运行' : false,timeout:60000}
const environment=({url,project,token})=>({DEVFLOW_URL:url,DEVFLOW_PROJECT:project,DEVFLOW_TOKEN:token})
async function program(file,args,env,input,exit=0) {
  const proc=spawn(process.execPath,[resolve('connector',file+'.ts'),...args],{env,stdio:'pipe',timeout:20000})
  const closed=once(proc,'close')
  let out='',err=''
  proc.stdout.setEncoding('utf8').on('data',chunk=>{out+=chunk})
  proc.stderr.setEncoding('utf8').on('data',chunk=>{err+=chunk})
  proc.stdin.on('error',e=>{if (e.code!=='EPIPE') throw e})
  proc.stdin.end(input)
  const [code]=await closed
  assert.equal(code,exit,file+' '+args.join(' '))
  if (env.DEVFLOW_TOKEN) assert.ok(!(out+err).includes(env.DEVFLOW_TOKEN))
  assert.ok(!(exit?out:err).length,'进程向错误的输出流写入内容')
  const result=exit?err:out
  assert.equal(result.trim().split('\n').length,1)
  return result && JSON.parse(result)
}
const cli=(config,name,args,exit)=>program('cli',name?[name]:[],environment(config),JSON.stringify(args),exit)
const op=fields=>({operationId:randomUUID(),...fields})
async function scratch(t) {
  const base=resolve('.runtime/qa/line-05')
  await mkdir(base,{recursive:true})
  const root=await mkdtemp(resolve(base,'scratch-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  return root
}
function workerProcess(t,config,root,resume) {
  const proc=spawn(process.execPath,[resolve('connector/worker.ts'),'--once'],{stdio:['ignore','pipe','pipe'],timeout:20000,
    env:{...environment(config),DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:resolve('connector/testing/facts.mjs'),
      DEVFLOW_ACTIONS:'develop'}})
  let out='',err=''
  proc.stdout.setEncoding('utf8').on('data',chunk=>{out+=chunk})
  proc.stderr.setEncoding('utf8').on('data',chunk=>{err+=chunk})
  const closed=once(proc,'close')
  t.after(async()=>{resume();if(proc.exitCode===null && !proc.signalCode)proc.kill('SIGKILL');await closed})
  return {proc,closed,get out(){return out},get err(){return err}}
}
async function relay(t,f,intercept) {
  const path='/api'+f.base
  const server=createServer(async(req,res)=>{
    try {
      if (![path,path+'/commands'].includes(req.url) && !req.url.startsWith(path+'/operations/')) return res.writeHead(404).end()
      let body=''
      for await (const part of req) body+=part
      const request=body?JSON.parse(body):null
      const actual=await fetch(f.url+req.url,{method:req.method,body:body||undefined,redirect:'error',
        headers:{authorization:req.headers.authorization,...(body&&{'content-type':'application/json'})}})
      const bytes=await actual.text()
      if (await intercept(req,request,actual.status)===false) return res.writeHead(503).end('{}')
      res.writeHead(actual.status,{'content-type':'application/json'}).end(bytes)
    } catch {res.writeHead(500).end('{}')}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{const done=once(server,'close');server.close();server.closeAllConnections();await done})
  return 'http://127.0.0.1:'+server.address().port
}
async function setup(t) {
  const f=await fixture(t)
  const {rows:[info]}=await f.db.query("SELECT current_schema() AS schema, current_setting('server_version_num')::int AS pg")
  assert.match(info.schema,/^t_[a-f0-9]{32}$/)
  assert.ok(info.pg>=170000)
  t.diagnostic('PG '+info.pg+' · '+info.schema+' · '+f.url)
  async function open(config) {
    const client=new Client({name:'devflow-contract',version:'1.0.0'})
    const transport=new StdioClientTransport({command:process.execPath,args:[resolve('connector/mcp.ts')],
      env:environment(config),stderr:'ignore'})
    t.after(()=>client.close())
    await client.connect(transport)
    const call=async(name,args={},failure=0)=>{
      const response=await client.callTool({name,arguments:args})
      assert.equal(response.content.length,1)
      assert.equal(response.content[0].type,'text')
      assert.ok(!response.content[0].text.includes(config.token))
      const data=JSON.parse(response.content[0].text)
      assert.equal(!!response.isError,!!failure,name+' '+(data?.code??''))
      if (failure) assert.equal(data.status,failure)
      return data
    }
    return {client,call,tools:async()=>(await client.listTools()).tools}
  }
  return {...f,open}
}

test('适配器按 UTF-8 原始字节、实际行数和终态检查输出，末行无换行符也计入限制',async t=>{
  const root=await scratch(t),adapter=resolve(root,'echo.mjs')
  await writeFile(adapter,[
    "let raw=''",
    'for await (const part of process.stdin) raw+=part',
    "process.stdout.write(Buffer.from(JSON.parse(raw).output,'base64'))",
  ].join('\n'))
  const run=(output,onEvent=async()=>{})=>runAdapter({root,adapter,timeoutMs:5000},'job-'+randomUUID(),
    {output:Buffer.from(output).toString('base64')},AbortSignal.timeout(5000),onEvent)
  const progress=JSON.stringify({type:'progress',progress:'进度'})+'\n'
  const final={type:'release',reason:'已停止'},line=JSON.stringify(final)
  const seen=[]
  assert.deepEqual(await run(progress.repeat(99)+line,async e=>{seen.push(e)}),final)
  assert.equal(seen.length,99)
  await assert.rejects(run(progress.repeat(100)+line),{code:'ADAPTER_PROTOCOL'})
  const full=line+' '.repeat(512*1024-Buffer.byteLength(line))
  assert.deepEqual(await run(full),final)
  await assert.rejects(run(full+' '),{code:'ADAPTER_PROTOCOL'})
  const invalidText=Buffer.concat([Buffer.from('{"type":"release","reason":"'),Buffer.of(0xff),Buffer.from('"}')])
  for (const output of [invalidText,'{',line+'\n'+line,progress,JSON.stringify({...final,extra:true})]) {
    await assert.rejects(run(output),{code:'ADAPTER_PROTOCOL'})
  }
  const bad=JSON.stringify({type:'progress',progress:'核对',next:'列'.repeat(2001)})
  await assert.rejects(run(bad+'\n'+line,async()=>assert.fail('不应上送超长备注')),{code:'ADAPTER_PROTOCOL'})
})

test('CLI、MCP 和 worker 的错误有稳定退出码与单行 JSON，不回显输入，误拼单次参数不能启动常驻进程',{timeout:40000},async()=>{
  const cases=[
    ['cli',['list_tasks'],{},'{','INVALID_INPUT',400],
    ['cli',['claim_next','--version'],{},'{}','INVALID_INPUT',400],
    ['cli',['claim_next'],{},'"'+'列'.repeat(360000)+'"','INPUT_TOO_LARGE',413],
    ['cli',['tools'],{DEVFLOW_URL:'bad line'},null,'CONFIG',400],
    ['mcp',[],{DEVFLOW_URL:'bad line'},null,'CONFIG',400],
    ['worker',['--oncee'],{},null,'INVALID_INPUT',400],
    ['worker',['--once'],{DEVFLOW_WORK_ROOT:resolve('.'),DEVFLOW_ADAPTER:resolve('missing.mjs')},null,'LOCAL_CONFIG',400],
  ]
  for (const [file,args,env,input,expected,status] of cases) {
    const result=await program(file,args,env,input,1)
    assert.equal(result.code,expected,file+' '+args.join(' '))
    assert.equal(result.status,status)
    assert.doesNotMatch(result.error,/bad line|missing\.mjs|列列列/)
  }
})

// Delay one real response. Ping on the same stdio pipe proves the preceding
// cancellation notification was processed before opening the gate.
test('MCP 取消到达时，读授权途中不再领取，已提交时只查原回执',local,async t=>{
  const f=await setup(t)
  const {config}=await f.grant('中止核对',['maintain'])
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto'})
  await f.act('automation.maintenance',{title:'核验空表',source:'离线回归',key:'cancel'})
  let gate,writes=0
  const url=await relay(t,f,async(req,request)=>{
    if (request) writes++
    if (gate && gate.method===req.method) {
      const current=gate
      gate=null
      current.ready.resolve()
      await current.resume.promise
    }
  })
  const {client,call}=await f.open({...config,url})
  for (const method of ['GET','POST']) {
    const operationId=randomUUID(), controller=new AbortController()
    const {ready,resume}=gate={method,ready:Promise.withResolvers(),resume:Promise.withResolvers()}
    const pending=client.callTool({name:'claim_next',arguments:{operationId}},undefined,{signal:controller.signal})
    try {
      await Promise.race([ready.promise,pending.then(()=>assert.fail('未等待预期的回包'))])
      controller.abort()
      await assert.rejects(pending)
      await client.ping()
    } finally {resume.resolve()}
    await sleep(250)
    const committed=method==='POST'
    const result=await call('get_operation_result',{operationId},committed?0:404)
    assert.equal(writes,Number(committed))
    const {data}=await f.view()
    assert.equal(data.runs.length,Number(committed))
    if (committed) assert.equal(result.result.run.id,data.runs[0].id)
  }
})

test('同一 MCP 会话按当前策略发现工具，CLI 目录、授权收回与拒绝结果一致',local,async t=>{
  const f=await setup(t)
  const capabilities=['plan','develop','verify','fix','report','maintain','read']
  const {agent,token}=(await f.call(f.base+'/agents',{name:'集成复核',capabilities,memory:true,
    expiresAt:new Date(Date.now()+600000).toISOString()},f.pm)).json
  const config={url:f.url,project:f.project,token}
  const session=await f.open(config)
  const basic=['get_project_context','list_tasks','get_work','get_operation_result','client_heartbeat']
  const live=['get_execution_context','renew_execution','claim_task','write_handoff','report_progress','report_failure','release_execution']
  const work=['get_requirement','get_dependencies','search_decisions','ack_decision','search_project_history','comment_requirement']
  const grants={
    plan:['plan_requirement','request_decision'],
    develop:['sync_activity','report_delivery','submit_delivery','request_assistance','request_decision'],
    fix:['get_bug','submit_fix'],verify:['get_bug','transition_work','submit_verification','submit_retest'],
    maintain:['complete_maintenance'],
    report:['get_bug','report_bug'],
    read:['get_requirement','get_dependencies','search_decisions','search_project_history','get_bug'],
  }
  const names=async()=>(await session.tools()).map(x=>x.name).sort()
  assert.ok(!(await names()).includes('claim_next'))
  let revision=0
  for(const capability of capabilities){
    const policy=await f.act('automation.policy',{id:'default',mode:'auto',revision,capabilities:[capability]})
    revision=policy.revision
    const expected=[...basic,...grants[capability]]
    if (capability!=='report' && capability!=='read') expected.push(...live,'claim_next')
    if (capability!=='report' && capability!=='maintain' && capability!=='read') expected.push(...work)
    assert.deepEqual(await names(),expected.sort(),capability)
    const hidden=capability==='develop'?'report_bug':'submit_delivery'
    assert.equal((await session.call(hidden,{},403)).code,'FORBIDDEN')
  }
  await f.act('automation.policy',{id:'default',mode:'auto',revision,capabilities})
  const skill=await f.act('skill.create',{name:'核对列序',slug:'check-order',type:'测试',scope:'项目',desc:'核对实际列序',permissions:['读取字段']})
  const install=await f.act('skill.grant',{...ref(skill),version:skill.version,permissions:skill.permissions,agentId:agent.id})
  const all=await session.tools()
  assert.deepEqual(all,await cli(config,'tools'))
  const guide=await readFile(resolve('connector/README.md'),'utf8')
  const documented=guide.split('## MCP 与 CLI 调用')[1].split('\n## ')[0].split('\n')
    .filter(line=>line.startsWith('| `'))
    .flatMap(row=>row.split('|')[1].match(/[a-z_]+/g))
  assert.deepEqual(documented.sort(),all.map(tool=>tool.name).sort(),'接入说明应逐项列出真实工具，不能重复或遗漏')
  assert.deepEqual(all.map(x=>x.name).sort(),[...new Set([...basic,...live,...work,...Object.values(grants).flat(),
    'claim_next','record_skill_use','report_bug','get_skill'])].sort())
  for (const {name,annotations,inputSchema:schema} of all) {
    assert.equal(schema.type,'object',name)
    assert.equal(schema.additionalProperties,false,name)
    assert.equal(annotations.readOnlyHint,/^(get_|list_|search_)/.test(name),name)
    if (schema.properties.operationId) {
      const allowed=new RegExp(schema.properties.operationId.pattern)
      for (const value of ['.','..','', 'a/b','a'.repeat(129)]) assert.ok(!allowed.test(value),name)
      for (const value of ['.a','...','a'.repeat(128),'task:01_part-2']) assert.ok(allowed.test(value),name)
    }
    if (name==='report_progress') assert.deepEqual(schema.dependencies,{cost:['costUnit'],costUnit:['cost']})
    if (!annotations.readOnlyHint) {
      assert.ok(schema.required.includes('operationId'),name)
      assert.equal((await session.call(name,{},400)).code,'INVALID_INPUT')
    }
  }
  t.diagnostic(all.length+' tools · '+all.map(x=>x.name).join(' '))
  const before=(await f.view()).revision
  for (const operationId of ['.','..']) {
    assert.equal((await f.command('requirement.create',{title:'应拒绝无法查回的操作号'},f.pm,400,operationId)).code,'INVALID_INPUT')
    assert.equal((await session.call('get_operation_result',{operationId},400)).code,'INVALID_INPUT')
    assert.equal((await session.call('client_heartbeat',{operationId,mode:'interactive'},400)).code,'INVALID_INPUT')
  }
  assert.equal((await f.view()).revision,before)
  const valid=await f.command('requirement.create',{title:'保留合法点号'},f.pm,200,'sync.v1')
  assert.equal((await f.call(f.base+'/operations/sync.v1',undefined,f.pm)).json.result.id,valid.result.id)
  const invalid=await cli(config,'list_tasks',{limit:101},1)
  assert.deepEqual(invalid,await session.call('list_tasks',{limit:101},400))
  const unknownTop=await cli(config,'list_tasks',{extraField:1},1)
  assert.equal(unknownTop.code,'INVALID_INPUT')
  assert.match(unknownTop.error,/extraField/)
  assert.ok(!unknownTop.error.endsWith(' '))
  assert.deepEqual(unknownTop,await session.call('list_tasks',{extraField:1},400))
  const unsafeKey='secret token\nvalue'
  const unknownUnsafe=await session.call('list_tasks',{[unsafeKey]:1},400)
  assert.equal(unknownUnsafe.code,'INVALID_INPUT')
  assert.ok(!unknownUnsafe.error.includes('secret'))
  assert.match(unknownUnsafe.error,/未知字段/)
  assert.deepEqual(await session.call('search_project_history',{query:''}),{items:[],total:0,nextCursor:null})
  await f.act('skill.revoke',ref(install))
  assert.ok(!(await names()).some(n=>n==='get_skill'||n==='record_skill_use'))
  await f.call(f.base+'/agents/'+agent.id,undefined,f.pm,200,'DELETE')
  const denied=await cli(config,'tools',undefined,1)
  assert.equal(denied.status,401)
  assert.deepEqual(await session.call('list_tasks',{},401),denied)
  await assert.rejects(session.tools(),e=>e.data?.status===401 && e.data.code===denied.code)
})

test('CLI 与 MCP 跨进程续租、进度幂等、明确交回、拒绝旧写入、接手及到顶冻结',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'mixed',revision:0,maxCost:2,costUnit:'次',maxConcurrent:1})
  const a=await f.grant('检查员甲',['maintain']),b=await f.grant('检查员乙',['maintain'])
  const first=await f.open(a.config),second=await f.open(b.config)
  const entry=await f.act('automation.maintenance',{title:'校对导出',source:'列表',key:'fields'})
  const target={kind:'maintenance',id:entry.id}
  const request=op({...target,revision:entry.revision})
  const {result:job}=await cli(a.config,'claim_task',request)
  assert.ok(job.lease && job.run.id && job.context.snapshotId)
  const [match,rejected]=await Promise.all([first.call('claim_task',request),second.call('claim_task',request,409)])
  assert.equal(match.result.run.id,job.run.id)
  assert.equal(rejected.code,'AUTOMATION_CONFLICT')
  await second.call('get_operation_result',{operationId:request.operationId},404)
  const original=ticket(job)
  job.run=(await first.call('renew_execution',op(original))).result
  assert.equal(job.run.revision,original.revision+1)
  assert.equal(job.run.milestones?.length??0,0)
  const replay=(await first.call('get_operation_result',{operationId:request.operationId})).result
  assert.deepEqual(replay.context,{snapshotId:job.context.snapshotId,stale:true})
  assert.deepEqual(replay.item,ref(job.item))
  assert.equal(replay.run.revision,original.revision)
  const context=await first.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:entry.id,snapshotId:job.context.snapshotId})
  assert.equal(context.stale,true)
  assert.equal(context.context.contentId,job.context.contentId)
  assert.equal(context.context.run.revision,job.run.revision)
  for (const partial of [{cost:0},{costUnit:'次'}]) {
    assert.equal((await first.call('report_progress',op({...ticket(job),progress:'费用缺项',...partial}),400)).code,'INVALID_ARGUMENT')
  }
  await first.call('report_progress',op({...original,progress:'晚到'}),409)
  const p=op({...ticket(job),progress:'列序符合预期',cost:1,costUnit:'次'})
  const [viaCli,viaMcp]=await Promise.all([cli(a.config,'report_progress',p),first.call('report_progress',p)])
  assert.deepEqual(viaCli,viaMcp)
  job.run=viaCli.result
  assert.equal(job.run.milestones.length,1)
  assert.equal((await first.call('report_progress',{...p,progress:'不同内容'},409)).code,'IDEMPOTENCY_CONFLICT')
  await first.call('report_progress',op({...ticket(job),progress:'回退',cost:0,costUnit:'次'}),409)
  job.run=(await first.call('write_handoff',op({...ticket(job),summary:'已实测表头',next:'校对列宽',evidence:'3 列'}))).result
  const released=await cli(a.config,'release_execution',op({...ticket(job),reason:'已停止本地作业'}))
  assert.equal(released.result.state,'已交回')
  await first.call('renew_execution',op(ticket(job)),403)
  await first.call('get_operation_result',{operationId:request.operationId},409)
  const handover=await second.call('get_work',target)
  assert.ok(handover.handoffs.some(row=>row.evidence==='3 列' && row.next==='校对列宽'))
  const {result:next}=await second.call('claim_task',op({...target,revision:handover.item.revision}))
  assert.equal(next.item.id,entry.id)
  assert.notEqual(next.run.id,job.run.id)
  const {result:paused}=await cli(b.config,'report_progress',op({...ticket(next),progress:'已核对列宽',cost:3,costUnit:'次'}))
  assert.equal(paused.state,'已暂停')
  assert.equal(paused.cost,3)
  await second.call('complete_maintenance',op({...ref(paused),lease:next.lease,payload:{...ref(next.item),evidence:'不可提交'}}),403)
  const data=(await f.view()).data
  assert.deepEqual(data.runs.map(r=>r.state),['已交回','已暂停'])
  assert.notEqual(data.maintenance[0].state,'已完成')
})

test('worker 空轮写心跳，空领取无回执、无执行记录、无作业目录',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const {config}=await f.grant('空轮检查',['develop'])
  const commands=[]
  const url=await relay(t,f,async(_req,body)=>{
    if (body) commands.push({type:body.type,operationId:body.operationId})
  })
  const root=await scratch(t)
  const output=await program('worker',['--once'],{...environment({...config,url}),DEVFLOW_WORK_ROOT:root,
    DEVFLOW_ADAPTER:resolve('connector/testing/facts.mjs'),DEVFLOW_ACTIONS:'develop'})
  assert.equal(output,'')
  assert.deepEqual(await readdir(root),[])
  assert.deepEqual(commands.map(x=>x.type),['agent.heartbeat','automation.next'])
  const client=await f.open(config)
  const read=({operationId},status)=>client.call('get_operation_result',{operationId},status)
  assert.equal((await read(commands[0])).result,null)
  assert.equal((await read(commands[1],404)).code,'NOT_FOUND')
  const {agent,runs}=await client.call('get_project_context')
  assert.equal(agent.clientMode,'scheduled')
  assert.ok(agent.lastSeen)
  assert.deepEqual(runs,[])
})

test('worker 领取已提交时停机，未启动适配器也要保留可查询的领取操作号',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0,leaseSeconds:60})
  const v=await f.act('version.create',{name:'1.0',date:'2031-03-01'})
  const req=await f.act('requirement.create',{title:'停机时核对领取',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'核对列名',end:'后端'})
  const {config}=await f.grant('领取后停止',['develop'])
  const held=Promise.withResolvers(),gate=Promise.withResolvers(),commands=[]
  const url=await relay(t,f,async(_req,body,status)=>{
    if (body) commands.push(body.type)
    if (body?.type==='automation.next') {
      held.resolve({status,operationId:body.operationId})
      await gate.promise
    }
  })
  const root=await scratch(t),worker=workerProcess(t,{...config,url},root,gate.resolve)
  const {status,operationId}=await Promise.race([held.promise,worker.closed.then(()=>assert.fail('未到达领取回包'))])
  try {
    assert.equal(status,200)
    assert.ok(worker.proc.kill('SIGTERM'))
  } finally {gate.resolve()}
  assert.deepEqual(await worker.closed,[1,null],'已领取但未启动时不能当作无任务安静退出')
  assert.equal(worker.out,'')
  const error=JSON.parse(worker.err)
  assert.equal(error.code,'CLAIM_NOT_STARTED')
  assert.equal(error.operationId,operationId)
  assert.deepEqual(commands,['agent.heartbeat','automation.next'])
  assert.deepEqual(await readdir(root),[])
  const {result:claim}=await cli(config,'get_operation_result',{operationId})
  assert.ok(claim.lease && !worker.err.includes(claim.lease) && !worker.err.includes(config.token))
  assert.equal(claim.item.id,task.id)
  const {runs}=(await f.view()).data
  assert.deepEqual(runs.map(r=>[r.id,r.state]),[[claim.run.id,'运行中']])
  assert.equal((await cli(config,'release_execution',op({...ticket(claim),reason:'已确认本机未启动作业'}))).result.state,'已交回')
})

test('worker 交付前收到 SIGTERM 时取消只读复核，保留工作区和待核对租约',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0,leaseSeconds:30})
  const v=await f.act('version.create',{name:'1.1',date:'2031-03-01'})
  const req=await f.act('requirement.create',{title:'导出可见字段',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'校对列序',end:'后端'})
  const {config}=await f.grant('停止核对',['develop'])
  const {promise:ready,resolve:held}=Promise.withResolvers()
  const {promise:gate,resolve:resume}=Promise.withResolvers()
  let reads=0
  const commands=[]
  const url=await relay(t,f,async(_req,request,status)=>{
    if (request) commands.push(request.type)
    if (request?.type==='automation.context' && ++reads===2 && status===200) {
      held()
      await gate
    }
  })
  const root=await scratch(t)
  const worker=workerProcess(t,{...config,url},root,resume)
  const {proc,closed}=worker
  await Promise.race([ready,closed.then(()=>assert.fail('未到达交付前复核'))])
  assert.ok(proc.kill('SIGTERM'))
  try {
    const result=await Promise.race([closed,sleep(3000,null,{ref:false})])
    assert.deepEqual(result,[0,null],'worker 应在保持只读回包阻塞时退出')
  } finally {resume()}
  assert.equal(worker.out+worker.err,'')
  assert.ok(!commands.some(c=>['automation.report','automation.release','automation.fail'].includes(c)))
  const {requirements,runs}=(await f.view()).data
  assert.equal(runs.length,1)
  assert.equal(runs[0].workId,task.id)
  assert.equal(runs[0].state,'运行中')
  assert.equal(requirements[0].tasks[0].rounds.length,0)
  assert.deepEqual(await readdir(root),[runs[0].workspace])
})

test('worker --once 上报真实构建 signal，重复回放只记一次，CLI 与独立验证端完成回写',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await f.act('version.create',{name:'1.2',date:'2031-03-01'})
  const req=await f.act('requirement.create',{title:'检查隐藏列',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'生成列名',end:'后端'})
  const dev=await f.grant('编写导出',['develop','verify']), reviewer=await f.grant('独立复测',['verify'])
  const attempts=[]
  const url=await relay(t,f,async(_req,request,status)=>{
    if (request?.type!=='automation.signal') return
    const {requirements,events,releases}=(await f.view()).data
    const [item]=requirements[0].tasks
    attempts.push({status,task:item.id,phase:item.state,signals:item.signals?.length,rounds:item.rounds.length,
      events:events.filter(e=>e.type==='task.signal').length,releases:releases.length})
  })
  const root=await scratch(t)
  const job=await program('worker',['--once'],{...environment({...dev.config,url}),DEVFLOW_ACTIONS:'develop',
    DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:resolve('connector/testing/activity.mjs')})
  const counts={status:200,task:task.id,phase:'进行中',signals:1,rounds:0,events:1,releases:0}
  assert.deepEqual(attempts,[counts,counts])
  assert.equal(job.state,'已完成')
  assert.equal(job.cost,1)
  const p=await cli(dev.config,'get_work',{id:task.id,kind:'task'})
  assert.equal(p.item.state,'待联调')
  const event=p.item.signals[0].event
  assert.equal(p.brief.latestEvent.key,event.key)
  const actual=await readFile(resolve(root,job.workspace,'columns.json'))
  assert.equal(event.build,createHash('sha256').update(actual).digest('hex'))
  assert.equal(p.item.build,event.build)
  const noSelf=await cli(dev.config,'claim_task',op({kind:'task',...ref(p.item),action:'verify'}),1)
  assert.equal(noSelf.status,409)
  const qa=await f.open(reviewer.config)
  const {result:review}=await qa.call('claim_next',op({actions:['verify']}))
  assert.equal(review.item.id,task.id)
  const {result:integrated}=await cli(reviewer.config,'transition_work',op({...ticket(review),payload:ref(review.item)}))
  const {result:passed}=await qa.call('submit_verification',op({...ref(integrated.run),lease:review.lease,payload:{...ref(integrated.result),
    build:event.build,round:review.item.round,pass:true,evidence:'独立读取列名单，隐藏字段未输出'}}))
  assert.equal(passed.result.state,'已完成')
  assert.equal(passed.result.rounds[0].tester,reviewer.agent.name)
  assert.ok(!(await f.view()).data.requirements[0].acceptance)
})

test('适配器发出终态后非零退出，worker 只登记不可重试失败，已确认进度保留',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0,maxRetries:2})
  const item=await f.act('automation.maintenance',{key:'exit',source:'检查',title:'异常退出'})
  const {config}=await f.grant('异常退出检查',['maintain'])
  const root=await scratch(t),adapter=resolve(root,'exit.mjs')
  await writeFile(adapter,[
    "let raw=''",
    'for await (const part of process.stdin) raw+=part',
    'const {id,revision}=JSON.parse(raw).item',
    "console.log(JSON.stringify({type:'progress',progress:'已读输入'}))",
    "console.log(JSON.stringify({type:'command',command:'maintenance.complete',payload:{id,revision,evidence:'未能完成'}}))",
    "console.error('仅限进程诊断')",
    'process.exitCode=9',
  ].join('\n'))
  const job=await program('worker',['--once'],{...environment(config),DEVFLOW_WORK_ROOT:root,
    DEVFLOW_ADAPTER:adapter,DEVFLOW_ACTIONS:'maintain'})
  assert.equal(job.state,'已失败')
  assert.equal(job.workId,item.id)
  const {data}=await f.view()
  assert.equal(data.runs.length,1)
  assert.equal(data.runs[0].retryAt,'')
  assert.deepEqual(data.runs[0].milestones.map(m=>m.progress),['已读输入'])
  assert.notEqual(data.maintenance[0].state,'已完成')
  assert.doesNotMatch(JSON.stringify(data),/仅限进程诊断|未能完成/)
  const client=await f.open(config)
  assert.equal((await client.call('claim_next',op({}))).result,null)
})

for (const [type,stage] of [['automation.report','交付'],['automation.renew','启动前续租']]) {
test('worker 停止时'+stage+'回包与回执均不可用，退出诊断保留原操作号',local,async t=>{
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await f.act('version.create',{name:'1.3',date:'2031-03-01'})
  const req=await f.act('requirement.create',{title:'核对停机交付',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'核对列名',end:'后端'})
  const {config}=await f.grant('核对原回执',['develop'])
  const {promise:reported,resolve:hold}=Promise.withResolvers()
  const {promise:gate,resolve:resume}=Promise.withResolvers()
  let operationId, claimId, writes=0, lookups=0, otherTerminal=0
  const url=await relay(t,f,async(request,body,status)=>{
    if (['automation.release','automation.fail'].includes(body?.type)) otherTerminal++
    if (body?.type==='automation.next') claimId=body.operationId
    if (body?.type===type) {
      writes++
      operationId=body.operationId
      hold(status)
      await gate
      return false
    }
    if (operationId && request.url.endsWith('/operations/'+operationId)) {lookups++; return false}
  })
  const root=await scratch(t)
  const worker=workerProcess(t,{...config,url},root,resume)
  const {proc,closed}=worker
  try {
    assert.equal(await Promise.race([reported,closed.then(()=>assert.fail('未到达'+stage+'回包'))]),200)
    assert.ok(proc.kill('SIGTERM'))
  } finally {resume()}
  assert.deepEqual(await closed,[1,null],'回执未确认时不能安静退出成功')
  const {out,err}=worker
  assert.equal(out,'')
  assert.ok(!err.includes(config.token))
  assert.equal(err.trim().split('\n').length,1)
  const result=JSON.parse(err)
  assert.equal(result.code,'OUTCOME_UNKNOWN')
  assert.equal(result.operationId,operationId)
  assert.notEqual(result.operationId,claimId)
  assert.equal(writes,1)
  assert.ok(lookups>0)
  assert.equal(otherTerminal,0)
  const receipt=await cli(config,'get_operation_result',{operationId})
  if (type==='automation.renew') {
    assert.equal(receipt.result.workId,task.id)
    assert.equal(receipt.result.state,'运行中')
    assert.deepEqual(await readdir(root),[])
    assert.equal((await f.view()).data.requirements[0].tasks[0].rounds.length,0)
    return
  }
  assert.equal(receipt.result.result.id,task.id)
  assert.equal(receipt.result.run.state,'已完成')
  assert.equal((await f.view()).data.requirements[0].tasks[0].rounds.length,1)
})
}

test('普通成员签发的只读与报障 Agent 通过真实 MCP 查阅项目、独立提 Bug 并查询回执',local,async t=>{
  const f=await setup(t)
  const member=await f.newUser('mcp.member','普通成员','member')
  const v=await f.act('version.create',{name:'1.5',date:'2031-07-01'})
  const req=await f.act('requirement.create',{title:'只读与报障核查',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'导出筛选条件',end:'后端'})
  const existingBug=await f.act('bug.create',{req:req.id,task:task.id,title:'已有缺陷',desc:'筛选缺失',expect:'保留筛选'},member)
  const exp=new Date(Date.now()+600000).toISOString()
  const readGrant=(await f.call(f.base+'/agents',{name:'成员只读端',capabilities:['read'],memory:true,expiresAt:exp},member,200)).json
  const reportGrant=(await f.call(f.base+'/agents',{name:'成员报障端',capabilities:['report'],expiresAt:exp},member,200)).json

  const readSession=await f.open({url:f.url,project:f.project,token:readGrant.token})
  const readTools=(await readSession.tools()).map(x=>x.name).sort()
  assert.deepEqual(readTools,['client_heartbeat','get_bug','get_dependencies','get_operation_result','get_project_context','get_requirement','get_work','list_tasks','search_decisions','search_project_history'])
  const listed=await readSession.call('list_tasks',{})
  assert.ok(listed.items.some(i=>i.kind==='requirement' && i.id===req.id))
  assert.ok(listed.items.some(i=>i.kind==='task' && i.id===task.id))
  assert.ok(listed.items.some(i=>i.kind==='bug' && i.id===existingBug.id))
  assert.equal((await readSession.call('get_requirement',{id:req.id})).item.id,req.id)
  assert.equal((await readSession.call('get_bug',{id:existingBug.id})).item.id,existingBug.id)
  assert.ok((await readSession.call('search_project_history',{query:'只读与报障核查'})).total>=1)
  assert.equal((await readSession.call('claim_task',{},403)).code,'FORBIDDEN')
  assert.equal((await readSession.call('report_bug',{},403)).code,'FORBIDDEN')

  const reportSession=await f.open({url:f.url,project:f.project,token:reportGrant.token})
  const reportTools=(await reportSession.tools()).map(x=>x.name).sort()
  assert.deepEqual(reportTools,['client_heartbeat','get_bug','get_operation_result','get_project_context','get_work','list_tasks','report_bug'])
  const bugOp=randomUUID()
  const created=await reportSession.call('report_bug',{operationId:bugOp,payload:{req:req.id,task:task.id,title:'独立报障发现异常',desc:'空筛选时返回错误列',expect:'仅返回可见列',key:'standalone-bug'}})
  assert.equal(created.result.req,req.id)
  assert.equal(created.result.task,task.id)
  const bugReceipt=await reportSession.call('get_operation_result',{operationId:bugOp})
  assert.equal(bugReceipt.result.id,created.result.id)
  assert.equal((await reportSession.call('get_bug',{id:created.result.id})).item.title,'独立报障发现异常')
  assert.equal((await reportSession.call('submit_delivery',{},403)).code,'FORBIDDEN')
})

test('适配器受控可信模式透传仓路径与白名单环境并剥离令牌，描述含 token 文本不误报 PRIVATE_INPUT',local,async t=>{
  const root=await scratch(t)
  const repo=await scratch(t)
  const probe=resolve(root,'probe.mjs')
  await writeFile(probe,[
    "let raw=''",
    'for await (const part of process.stdin) raw+=part',
    'const ok=!process.permission && process.env.DEVFLOW_TOKEN===undefined && process.env.DEVFLOW_REPO===JSON.parse(raw).repo && process.env.ALLOW_VAR==="yes"',
    'console.log(JSON.stringify({type:"release",reason:ok?"trusted-ok":"unexpected-env"}))',
  ].join('\n'))
  const oldToken=process.env.DEVFLOW_TOKEN
  process.env.DEVFLOW_TOKEN='dfa_should_never_leak'
  try {
    const res=await runAdapter({root,adapter:probe,timeoutMs:5000,mode:'trusted',repo,env:{ALLOW_VAR:'yes'}},
      'job-'+randomUUID(),{repo},AbortSignal.timeout(5000),async()=>{})
    assert.deepEqual(res,{type:'release',reason:'trusted-ok'})
  } finally {
    if (oldToken===undefined) delete process.env.DEVFLOW_TOKEN
    else process.env.DEVFLOW_TOKEN=oldToken
  }
  const rejected=await program('worker',['--once'],{
    DEVFLOW_URL:'http://127.0.0.1:5197',DEVFLOW_PROJECT:'p',DEVFLOW_TOKEN:'dfa_secret_test_token_value',
    DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:probe,DEVFLOW_ADAPTER_MODE:'trusted',DEVFLOW_ADAPTER_ENV:'DEVFLOW_TOKEN',
  },null,1)
  assert.equal(rejected.code,'LOCAL_CONFIG')

  // Requirement description mentioning JSON `"token":` text must not trigger PRIVATE_INPUT.
  const f=await setup(t)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await f.act('version.create',{name:'1.6',date:'2031-08-01'})
  const req=await f.act('requirement.create',{title:'接口鉴权文档说明',desc:'文档示例包含 {"token": "demo-placeholder"} 字样',version:v.name,ends:['后端']})
  await f.act('task.create',{req:req.id,revision:req.revision,title:'补齐示例',end:'后端'})
  const {config}=await f.grant('文档开发端',['develop'])
  const worker=workerProcess(t,config,root,()=>{})
  const [code]=await worker.closed
  assert.equal(code,0,worker.err)
  assert.equal((await f.view()).data.requirements[0].tasks[0].rounds.length,1)
})

test('基础 Skill · 开发端经 MCP 和 CLI 收到轮询询问，只查看公开或本人事项与获准 Bug，不主动领活',local,async t=>{
  const f=await setup(t)
  const dev=await f.grant('接入助手',['develop','read'])
  const peer=await f.grant('同事助手',['develop'])
  const viewer=await f.grant('查阅助手',['read'])
  const {client,call,tools}=await f.open(dev.config)
  assert.match(client.getInstructions(),/主动询问开发人员/)
  assert.match((await tools()).find(t=>t.name==='get_project_context').description,/未同意不开启/)
  const ver=(await f.act('version.create',{name:'2.0',date:'2030-08-12'})).name
  const make=title=>f.act('requirement.create',{title,version:ver,ends:['前端']})
  const direct=await make('新需求')
  const parent=await make('协作需求')
  const task=async(title,owner='')=>{
    const row=(await f.view()).data.requirements.find(r=>r.id===parent.id)
    return f.act('task.create',{req:row.id,revision:row.revision,title,owner,end:'前端'})
  }
  const open=await task('公开任务')
  const mine=await task('本人任务',dev.agent.name)
  const foreign=await task('同事任务',peer.agent.name)
  const hidden=await task('另有范围')
  await f.act('automation.itemPolicy',{kind:'task',id:hidden.id,revision:0,agentIds:[peer.agent.id]})
  const bug=await f.act('bug.create',{title:'新缺陷',desc:'操作失败',expect:'正常操作'})
  const muted=await f.act('bug.create',{title:'暂停检查',desc:'等待核对',expect:'正常操作'})
  await f.act('automation.itemPolicy',{kind:'bug',id:muted.id,revision:0,paused:true})
  const before=await f.view()
  const ctx=await call('get_project_context',{includeRuns:false})
  assert.deepEqual(ctx,await cli(dev.config,'get_project_context',{includeRuns:false}))
  assert.equal(ctx.baseSkills.length,6)
  assert.equal(ctx.skills.length,0)
  const brief=await call('get_project_context',{includeRuns:false,includeBaseSkills:false})
  assert.equal(brief.baseSkills,undefined)
  assert.equal(brief.polling,undefined)
  assert.equal(ctx.polling.requiresConfirmation,true)
  assert.equal(ctx.polling.defaultEnabled,false)
  assert.match(ctx.polling.question,/5 分钟.*新需求.*新 Bug.*只提醒/)
  assert.ok(ctx.baseSkills.some(s=>s.slug==='workspace'&&s.instructions.some(x=>x.includes('未明确同意'))))
  assert.equal((await cli(viewer.config,'get_project_context',{})).polling,undefined)
  const restricted=await cli(peer.config,'get_project_context',{})
  assert.ok(!restricted.polling.scopes.includes('bug'))
  assert.doesNotMatch(restricted.polling.question,/Bug/)
  const query=ctx.polling.arguments
  const result=await call(ctx.polling.tool,query)
  assert.deepEqual(result,await cli(dev.config,'list_tasks',query))
  assert.equal(result.items.find(i=>i.id===bug.id)?.claimable,false,'只有查阅授权的缺陷不能领取')
  assert.ok(!result.items.some(i=>i.id===muted.id),'暂停的只读缺陷不触发提醒')
  assert.ok(result.items.every(i=>i.id!==foreign.id&&i.id!==hidden.id))
  assert.deepEqual(result.items.map(row=>row.id).sort(),[direct.id,open.id,mine.id,bug.id].sort())
  const first=await call('list_tasks',{...query,limit:2})
  const next=await call('list_tasks',{...query,limit:2,cursor:first.nextCursor})
  assert.deepEqual([...first.items,...next.items],result.items)
  assert.equal(next.nextCursor,null)
  assert.equal((await call('list_tasks',{kind:'bug'})).total,0)
  assert.equal((await call('get_work',{kind:'task',id:mine.id})).baseSkills[0].slug,'branch-preview')
  assert.ok((await call('get_work',{kind:'requirement',id:direct.id})).baseSkills.some(s=>s.slug==='branch-preview'))
  assert.equal((await f.view()).revision,before.revision)
  assert.deepEqual((await f.view()).data.runs,[])
  assert.equal((await f.db.query('select count(*)::int as n from df_agent_presence where project_id=$1',[f.project])).rows[0].n,0)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0,paused:true})
  const stopped=await call('list_tasks',query)
  assert.equal(stopped.paused,true)
  assert.equal(stopped.total,0)
  assert.equal((await call('get_project_context')).polling,undefined)
  await f.call(f.base+'/agents/'+dev.agent.id,undefined,f.pm,200,'DELETE')
  await call('list_tasks',query,401)
})
