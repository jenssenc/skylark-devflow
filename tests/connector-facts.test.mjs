import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fixture, ref, ticket } from './fixture.mjs'
import { api } from '../connector/api.ts'
import { runOnce } from '../connector/run.ts'
import { connect } from '../connector/session.ts'

const status=code=>e=>e.status===code
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
async function setup(t) {
  const f=await fixture(t)
  const {rows:[info]}=await f.db.query("SELECT current_schema() AS schema, current_setting('server_version_num') AS pg")
  assert.match(info.schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic('PG '+info.pg+' · '+info.schema)
  const root=await mkdtemp(resolve('connector/testing/.facts-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const local={root,adapter:resolve('connector/testing/facts.mjs'),timeoutMs:15000}
  const {config}=await f.grant('接续开发',['develop'])
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:30,maxConcurrent:1})
  await f.act('version.create',{name:'1.2',date:'2031-03-01'})
  async function create(title) {
    const req=await f.act('requirement.create',{version:'1.2',title:'导出 '+title,ends:['后端'],criteria:['过滤隐藏字段']})
    return f.act('task.create',{req:req.id,revision:req.revision,title,end:'后端',criteria:['过滤隐藏字段']})
  }
  async function open(options=config) {
    const session=await connect(options)
    t.after(()=>session.close())
    return session
  }
  async function child(file,arg,input,url=config.url,exit=0) {
    const proc=spawn(process.execPath,[resolve('connector',file),arg],{shell:false,timeout:30000,stdio:['pipe','pipe','pipe'],
      env:{DEVFLOW_URL:url,DEVFLOW_PROJECT:f.project,DEVFLOW_TOKEN:config.token,DEVFLOW_ACTIONS:'develop',
        DEVFLOW_WORK_ROOT:root,DEVFLOW_ADAPTER:local.adapter,DEVFLOW_TIMEOUT_MS:'15000'}})
    const done=once(proc,'close')
    let out='',err=''
    proc.stdout.on('data',chunk=>{out+=chunk});proc.stderr.on('data',chunk=>{err+=chunk})
    proc.stdin.end(input ? JSON.stringify(input) : undefined)
    const [code]=await done
    assert.ok(!(out+err).includes(config.token) && (!input?.lease || !(out+err).includes(input.lease)))
    assert.equal(code,exit,err)
    return JSON.parse(exit?err:out)
  }
  const start=session=>runOnce(session,local,['develop'],AbortSignal.timeout(25000))
  const state=async()=>(await f.view()).data
  return {...f,config,create,local,open,child,start,state}
}

test('R14 · MCP 与 CLI 共用只读上下文和开发回报，旧快照、他人租约和重复写入受限',{timeout:60000},async t=>{
  const f=await setup(t)
  const dev=await f.open(), qa=await f.open((await f.grant('独立验证',['verify'])).config)
  const tools=(await dev.list()).tools, report=tools.find(x=>x.name==='report_delivery')
  assert.equal(tools.find(x=>x.name==='get_execution_context').annotations.readOnlyHint,true)
  assert.equal(report.annotations.readOnlyHint,false)
  assert.deepEqual(report.inputSchema.required.toSorted(),['id','lease','operationId','revision','snapshotId','workId','workRevision'])
  assert.ok(!(await qa.list()).tools.some(x=>x.name==='report_delivery'))
  const task=await f.create('列过滤')
  const job=await dev.write('claim_task',{...ref(task),kind:'task'})
  const ctx={id:job.run.id,lease:job.lease,workId:task.id,snapshotId:job.context.snapshotId}
  const before=await f.view()
  const initial=await f.child('cli.ts','get_execution_context',ctx)
  assert.equal(initial.stale,false)
  assert.equal(initial.context.contentId,job.context.contentId)
  assert.equal((await f.view()).revision,before.revision)
  await assert.rejects(()=>dev.call('get_execution_context',{...ctx,revision:job.run.revision}),status(400))
  await assert.rejects(()=>qa.call('get_execution_context',ctx),e=>[403,409].includes(e.status))
  job.run=await dev.write('report_progress',{...ticket(job),progress:'本地检查'})
  const updated=await dev.call('get_execution_context',ctx)
  assert.equal(updated.stale,true)
  assert.equal(updated.context.contentId,job.context.contentId)
  const payload={...ticket(job),workId:task.id,workRevision:job.item.revision,snapshotId:updated.context.snapshotId,
    code:'source-1',build:'build-1',evidence:'已检查输出列'}
  await assert.rejects(()=>dev.write('report_delivery',{...payload,snapshotId:ctx.snapshotId}),status(409))
  await assert.rejects(()=>dev.write('report_delivery',{...payload,tests:{status:'ok'}}),status(400))
  const operationId=randomUUID()
  const {result}=await f.child('cli.ts','report_delivery',{...payload,operationId})
  assert.equal(result.result.id,task.id)
  assert.equal(result.run.state,'已完成')
  assert.deepEqual(await dev.write('report_delivery',payload,operationId),result)
  assert.deepEqual((await api(f.config).operation(operationId)).result,result)
  await assert.rejects(()=>dev.call('get_execution_context',ctx),e=>[403,409].includes(e.status))
  const {rounds}=(await f.state()).requirements[0].tasks[0]
  assert.equal(rounds.length,1)
  assert.equal(rounds[0].automatic.tests.status,'unknown')
  const review=await qa.write('claim_next',{})
  assert.equal(review.context.delivery.tests.status,'unknown')
  assert.equal(review.context.delivery.code,payload.code)
  await f.call(f.base+'/agents/'+review.run.agentId,undefined,f.pm,200,'DELETE')
  await assert.rejects(()=>qa.call('get_execution_context',{id:review.run.id,lease:review.lease,workId:task.id}),status(401))
})

test('R14 · 未设费用上限时实际累计费用不改变开发依据快照',{timeout:30000},async t=>{
  const f=await setup(t), dev=await f.open()
  const task=await f.create('计量列过滤')
  const job=await dev.write('claim_task',{...ref(task),kind:'task'})
  const initial=job.context
  assert.equal(initial.scope.maxCost,null)
  const meter=async(count,progress)=>dev.write('report_progress',{...ticket(job),progress,cost:count,costUnit:'次'})
  job.run=await meter(1,'首组检查通过')
  const first=await dev.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:task.id,snapshotId:initial.snapshotId})
  assert.equal(first.stale,true)
  assert.equal(first.context.contentId,initial.contentId)
  assert.equal(initial.scope.costUnit,null)
  assert.equal(first.context.scope.costUnit,null)
  assert.equal(first.context.run.revision,job.run.revision)
  job.run=await meter(2,'第二组检查通过')
  const second=await dev.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:task.id,snapshotId:first.context.snapshotId})
  assert.equal(second.stale,true)
  assert.equal(second.context.contentId,initial.contentId)
  const delivered=await dev.write('report_delivery',{...ticket(job),workId:task.id,workRevision:job.item.revision,
    snapshotId:second.context.snapshotId,code:'meter-2',build:'build-2',evidence:'两组验证通过',
    tests:{status:'passed',summary:'两组实测'}})
  assert.equal(delivered.run.state,'已完成')
  assert.equal(delivered.run.cost,2)
  assert.equal((await f.state()).requirements[0].tasks[0].rounds[0].automatic.tests.summary,'两组实测')
})

test('R14 · 受控适配器提交真实文件与自测结果，失败或缺失事实不生成交付，适配器不能覆盖运行引用',{timeout:60000},async t=>{
  const f=await setup(t), dev=await f.open()
  const task=await f.create('可见字段')
  const job=await f.child('worker.ts','--once')
  assert.equal(job.state,'已完成')
  assert.equal(job.workId,task.id)
  const directory=join(f.local.root,job.workspace)
  const data=await f.state()
  const [round]=data.requirements[0].tasks[0].rounds
  assert.equal(round.code,hash(await readFile(join(directory,'columns.mjs'))))
  assert.equal(round.build,hash(await readFile(join(directory,'output.json'))))
  assert.equal(round.evidence,'["名称"]')
  assert.deepEqual(round.automatic.tests,{status:'passed',summary:'隐藏字段已过滤'})
  assert.equal(round.automatic.runId,job.id)
  assert.equal(round.automatic.next,'独立验证')
  assert.equal(round.automatic.risk,'仅验证本地样本')
  assert.equal(round.environment,'Node '+process.version)
  assert.equal(data.runs[0].cost,1);assert.equal(data.runs[0].costUnit,'次')
  assert.deepEqual(data.runs[0].milestones.map(m=>m.progress),['本地导出检查结束','已核对输出文件'])
  for (const title of ['自测失败','缺少构建','越权字段']) {
    const target=await f.create(title)
    const failed=await f.start(dev)
    assert.equal(failed.workId,target.id)
    assert.equal(failed.state,'已失败')
    const final=await f.state()
    assert.equal(final.requirements.flatMap(r=>r.tasks).find(x=>x.id===target.id).rounds.length,0)
    const last=final.runs.at(-1)
    assert.ok(!last.retryAt)
    if (title==='自测失败') assert.equal(last.report.tests.status,'failed')
    else if (title==='缺少构建') assert.equal(last.report.build,null)
    else assert.equal(last.report,undefined)
  }
  assert.equal((await readdir(f.local.root)).length,4)
  assert.equal(await f.start(dev),null)
})

test('R14 · 进度后需求修订或委托范围变化，worker 不用新快照替代原开发依据',{timeout:45000},async t=>{
  const f=await setup(t), dev=await f.open()
  for (const change of ['需求修订','委托范围']) {
    const task=await f.create(change)
    const observed=[], writes=[]
    const job=await f.start({...dev,
      async call(name,p) {
        const response=await dev.call(name,p)
        if (name==='get_execution_context') observed.push(response.context)
        return response
      },
      async write(name,...args) {
        writes.push(name)
        const response=await dev.write(name,...args)
        if (name==='report_progress') {
          if (change==='需求修订') {
            const [req]=(await f.state()).requirements
            await f.act('requirement.comment',{...ref(req),body:'补充说明待核对'})
          } else {
            await f.act('automation.itemPolicy',{kind:'task',id:task.id,revision:0,agentIds:[response.agentId]})
          }
        }
        return response
      }})
    assert.equal(job.state,'已失败')
    assert.equal(observed.length,2)
    assert.notEqual(observed[0].contentId,observed[1].contentId)
    assert.ok(!writes.includes('report_delivery'))
    const {runs,requirements}=await f.state()
    assert.match(runs.at(-1).reason,/执行依据已变化/)
    assert.equal(requirements.flatMap(r=>r.tasks).find(x=>x.id===task.id).rounds.length,0)
  }
})

// Interrupt only this fixture's own committed report response. In the second
// case the receipt endpoint is also temporarily unavailable to the worker.
test('R14 · 断线只查原回执，无法确认时保留 OUTCOME_UNKNOWN 和原操作号，不补写失败',{timeout:60000},async t=>{
  const f=await setup(t)
  const path='/api'+f.base, reports=[], lookups=[]
  let block=false, failures=0
  const relay=createServer(async(req,res)=>{
    try {
      if (req.url.startsWith(path+'/operations/')) {
        lookups.push(req.url.slice((path+'/operations/').length))
        if (block) return res.writeHead(503).end('{}')
      } else if (req.url.split('?')[0]!==path && req.url!==path+'/commands') return res.writeHead(404).end()
      let body=''
      for await (const part of req) body+=part
      const {type,operationId}=body ? JSON.parse(body) : {}
      if (type==='automation.fail') failures++
      const r=await fetch(f.url+req.url,{method:req.method,body:body||undefined,redirect:'error',
        headers:{authorization:req.headers.authorization,...(req.headers['x-devflow-view']&&{'x-devflow-view':req.headers['x-devflow-view']}),
          ...(body&&{'content-type':'application/json'})}})
      const text=await r.text()
      if (r.ok && type==='automation.report') {
        reports.push(operationId)
        res.destroy()
        return
      }
      res.writeHead(r.status,{'content-type':'application/json'}).end(text)
    } catch {res.writeHead(500).end('{}')}
  })
  relay.listen(0,'127.0.0.1')
  await once(relay,'listening')
  t.after(async()=>{const done=once(relay,'close');relay.close();relay.closeAllConnections();await done})
  const url='http://127.0.0.1:'+relay.address().port
  await f.create('丢失回包')
  assert.equal((await f.child('worker.ts','--once',null,url)).state,'已完成')
  assert.deepEqual(lookups,[reports[0]])
  block=true
  const target=await f.create('回执暂不可查')
  const error=await f.child('worker.ts','--once',null,url,1)
  assert.equal(error.code,'OUTCOME_UNKNOWN')
  assert.equal(reports.length,2)
  assert.equal(error.operationId,reports[1])
  assert.ok(lookups.includes(reports[1]))
  assert.equal(failures,0)
  const recovered=await api(f.config).operation(error.operationId)
  assert.equal(recovered.result.result.id,target.id)
  assert.equal((await readdir(f.local.root)).length,2)
  const {requirements,runs}=await f.state()
  assert.deepEqual(runs.map(r=>r.state),['已完成','已完成'])
  assert.deepEqual(requirements.flatMap(r=>r.tasks.map(t=>t.rounds.length)),[1,1])
})
