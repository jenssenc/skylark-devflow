import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {emptyData} from '../server/core.ts'
import * as automation from '../server/automation/index.ts'
import {operationResult,projectContext} from '../server/projects.ts'
import {connect} from '../connector/session.ts'
import {fixture,ref,ticket} from './fixture.mjs'

const resources=['API:receipt-scope']
const runOf=result=>result.run??result
const redacted=(result,hidden)=>{
  const copy=structuredClone(result)
  runOf(copy).conflicts=runOf(copy).conflicts.map(c=>c.workId===hidden?{resources:c.resources}:c)
  return copy
}

// Exercise the real receipt reader with in-memory query results. This test
// does not create a fixture, open a database connection or write any files.
for(const shape of ['顶层运行','嵌套运行'])test('内存回执在其他工作失权后裁剪冲突并保留原结果 '+shape,async()=>{
  const project=randomUUID(),data=emptyData()
  const admin={id:randomUUID(),name:'回执管理员',kind:'human',role:'admin'}
  const agent=name=>({id:randomUUID(),name,kind:'agent',role:'agent',capabilities:['maintain'],
    issuedBy:admin.id,expiresAt:new Date(Date.now()+3600000).toISOString()})
  const alpha=agent('回执执行甲'),beta=agent('回执执行乙')
  data.members=structuredClone([admin,alpha,beta]);data.agents=structuredClone([alpha,beta])
  const act=(actor,type,p)=>projectContext(project,'DF',data,actor).dispatch(type,p)
  act(admin,'automation.policy',{id:'default',revision:0,mode:'auto'})
  const add=key=>act(admin,'automation.maintenance',{source:'receipt-scope',key,title:key})
  const hidden=add('后来失权的工作'),visible=add('仍可读的工作'),own=add('本人工作')
  const claim=(actor,item)=>act(actor,'automation.claim',{kind:'maintenance',...ref(item),resources})
  claim(alpha,hidden);claim(alpha,visible)
  const job=claim(beta,own)
  const progress=act(beta,'automation.progress',{...ticket(job),progress:'原进度'})
  const saved=structuredClone(shape==='顶层运行'?progress:act(beta,'automation.execute',{
    ...ticket({...job,run:progress}),command:'maintenance.complete',
    payload:{...ref(job.item),evidence:'原完成依据'},
  }))
  assert.ok(runOf(saved).conflicts.some(c=>c.workId===hidden.id&&c.agent===alpha.name))
  assert.ok(runOf(saved).conflicts.some(c=>c.workId===visible.id))
  if(shape==='顶层运行')act(beta,'automation.renew',ticket({...job,run:progress}))
  act(admin,'automation.itemPolicy',{kind:'maintenance',id:hidden.id,revision:0,agentIds:[alpha.id]})
  const current=projectContext(project,'DF',structuredClone(data),beta)
  automation.publicData(current)
  assert.ok(!current.data.queue.some(q=>q.id===hidden.id))
  assert.ok(current.data.runs.some(r=>r.id===job.run.id))
  assert.deepEqual(current.data.runs.find(r=>r.id===job.run.id).conflicts,runOf(redacted(saved,hidden.id)).conflicts)
  const original=structuredClone(saved),queries=[]
  const conn={async query(sql){
    queries.push(sql)
    if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {rows:[]}
    if(sql.startsWith('SELECT p.id,p.name,p.kind'))return {rows:[{...beta,project_id:project}]}
    if(sql.startsWith('SELECT p.id,p.name,p.prefix'))return {rows:[{id:project,name:'内存回执项目',prefix:'DF',
      state:JSON.stringify(data),stamp:'snapshot-9',read_marks:{},revision:9,role:'agent'}]}
    if(sql.startsWith('SELECT o.fingerprint'))return {rows:[{result:structuredClone(saved),revision:7,allowed:true}]}
    throw Error('未预期的查询')
  },release(){}}
  const receipt=await operationResult({connect:async()=>conn},{params:{id:project,operationId:'scope-'+shape.length},
    headers:{authorization:'Bearer local-receipt-test'}})
  assert.deepEqual(receipt,{revision:7,result:redacted(saved,hidden.id)})
  assert.equal(runOf(receipt.result).revision,runOf(original).revision)
  assert.deepEqual(saved,original)
  assert.ok(!queries.some(sql=>/^(UPDATE|INSERT|DELETE)/.test(sql)))
})

test('PG HTTP 与 MCP 查询及原操作重试按当前对象范围裁剪回执',{timeout:60000},async t=>{
  const f=await fixture(t)
  const {rows:[info]}=await f.db.query("SELECT current_schema() AS schema,current_setting('server_version_num')::int AS pg")
  assert.match(info.schema,/^t_[a-f0-9]{32}$/);assert.ok(info.pg>=170000)
  t.diagnostic('PG '+info.pg+' · '+info.schema)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const alpha=await f.grant('回执执行甲',['maintain']),beta=await f.grant('回执执行乙',['maintain'])
  const add=key=>f.act('automation.maintenance',{source:'receipt-scope',key,title:key})
  const hidden=await add('后来失权的工作'),visible=await add('仍可读的工作')
  const own=await add('本人进行中的工作'),completed=await add('本人完成的工作')
  const claim=(actor,item)=>f.act('automation.claim',{kind:'maintenance',...ref(item),resources},actor.headers)
  await claim(alpha,hidden);await claim(alpha,visible)
  const active=await claim(beta,own)
  const progressPayload={...ticket(active),progress:'只保留这一条原进度'}
  const progressId=randomUUID()
  const progress=await f.command('automation.progress',progressPayload,beta.headers,200,progressId)
  await f.act('automation.renew',ticket({...active,run:progress.result}),beta.headers)
  const finished=await claim(beta,completed)
  const completePayload={...ticket(finished),command:'maintenance.complete',
    payload:{...ref(finished.item),evidence:'只保留这份原完成依据'}}
  const completeId=randomUUID()
  const complete=await f.command('automation.execute',completePayload,beta.headers,200,completeId)
  const rows=[
    {id:progressId,type:'automation.progress',payload:progressPayload,tool:'report_progress',args:progressPayload,saved:progress},
    {id:completeId,type:'automation.execute',payload:completePayload,tool:'complete_maintenance',
      args:{...ticket(finished),payload:completePayload.payload},saved:complete},
  ]
  for(const row of rows){
    assert.ok(runOf(row.saved.result).conflicts.some(c=>c.workId===hidden.id&&c.agent===alpha.agent.name))
    assert.deepEqual((await f.call(f.base+'/operations/'+row.id,undefined,beta.headers)).json,row.saved)
  }
  await f.act('automation.itemPolicy',{kind:'maintenance',id:hidden.id,revision:0,agentIds:[alpha.agent.id]})
  const current=(await f.view(beta.headers)).data
  assert.ok(!current.queue.some(q=>q.id===hidden.id))
  assert.ok(current.queue.some(q=>q.id===visible.id))
  assert.ok(current.runs.some(r=>r.id===active.run.id))
  const stored=async()=>{
    const {rows:project}=await f.db.query('SELECT revision,state FROM df_project WHERE id=$1',[f.project])
    const {rows:operations}=await f.db.query('SELECT operation_id,fingerprint,result,revision FROM df_operation WHERE project_id=$1 AND principal_id=$2 ORDER BY operation_id',[f.project,beta.agent.id])
    const {rows:events}=await f.db.query('SELECT count(*)::int AS count FROM df_event WHERE project_id=$1',[f.project])
    return {project,operations,events}
  }
  const before=await stored()
  const mcp=await connect(beta.config)
  try{
    for(const row of rows){
      const expected={revision:row.saved.revision,result:redacted(row.saved.result,hidden.id)}
      assert.deepEqual((await f.call(f.base+'/operations/'+row.id,undefined,beta.headers)).json,expected)
      assert.deepEqual(await f.command(row.type,row.payload,beta.headers,200,row.id),expected)
      assert.deepEqual(await mcp.call('get_operation_result',{operationId:row.id}),expected)
      assert.deepEqual(await mcp.write(row.tool,row.args,row.id),expected.result)
      assert.equal(runOf(expected.result).revision,runOf(row.saved.result).revision)
      assert.ok(runOf(expected.result).conflicts.some(c=>c.workId===visible.id&&c.agent===alpha.agent.name))
    }
    const mismatch=await f.command('automation.progress',{...progressPayload,progress:'不同输入'},beta.headers,409,progressId)
    assert.equal(mismatch.code,'IDEMPOTENCY_CONFLICT')
    assert.deepEqual(await stored(),before)
    // Losing the receipt's own work remains a denial. Hiding a different work
    // above must allow receipt recovery without changing the original result.
    await f.act('automation.itemPolicy',{kind:'maintenance',id:own.id,revision:0,agentIds:[alpha.agent.id]})
    assert.equal((await f.call(f.base+'/operations/'+progressId,undefined,beta.headers,403)).json.code,'FORBIDDEN')
    await assert.rejects(mcp.call('get_operation_result',{operationId:progressId}),{status:403,code:'FORBIDDEN'})
  }finally{await mcp.close()}
})
