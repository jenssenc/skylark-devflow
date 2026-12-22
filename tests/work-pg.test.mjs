import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref } from './fixture.mjs'
import { matched, normalize, queue, totals } from '../src/work/model.ts'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅在 DevFlow 本机私有 PG 上验证' : false }

async function race({url,base}, clients) {
  return Promise.all(clients.map(async ({name,headers,type,payload})=>{
    const operationId = randomUUID()
    const res = await fetch(url+'/api'+base+'/commands',{method:'POST',headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({operationId,type,payload})})
    return {name,headers,type,payload,operationId,status:res.status,json:await res.json()}
  }))
}

// The fixture owns the temporary schema, ephemeral HTTP port and cleanup.
async function scenario(t, options) {
  const app = await fixture(t,options)
  const {rows:[target]} = await app.db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(target.name,/^t_[a-f0-9]{32}$/); assert.ok(target.version >= 170000)
  t.diagnostic('PostgreSQL ' + target.version + ', temporary schema ' + target.name)
  return app
}

test('工作项 PG · 真人与两个执行端并发争领，唯一归属、事件与对应操作回执一致', local, async t => {
  const {db,act,view,grant,newUser,project,base,url,call,command,pm} = await scenario(t)
  const dev = await newUser('workdev','真人研发','dev')
  const agents = await Promise.all([grant('开发甲',['develop']),grant('开发乙',['develop'])])
  await command('requirement.list',{},agents[0].headers,403)
  const v = await act('version.create',{name:'1.7.0',date:'2030-01-01',note:'核验字段可见性'})
  const r = await act('requirement.create',{title:'列表导出保留筛选',version:v.name,owner:(await view()).user.name})
  const task = await act('task.create',{req:r.id,revision:r.revision,title:'根据字段权限导出',end:'后端'})
  await act('automation.policy',{id:'default',mode:'auto',revision:0})
  const before = await view()
  const clients = [{name:'真人研发',headers:dev,type:'task.claim',payload:ref(task)},
    ...agents.map(({headers,agent})=>({name:agent.name,headers,type:'automation.claim',payload:{kind:'task',...ref(task)}}))]
  const replies = await race({url,base},clients)
  assert.deepEqual(replies.map(x=>x.status).sort(),[200,409,409])
  const winner = replies.find(x=>x.status===200)
  assert.deepEqual(await command(winner.type,winner.payload,winner.headers,200,winner.operationId),winner.json)
  assert.deepEqual((await call(base+'/operations/'+winner.operationId,undefined,winner.headers)).json,winner.json)
  for (const client of replies.filter(x=>x.status===409)) {
    await call(base+'/operations/'+client.operationId,undefined,client.headers,404)
  }
  const after = await view()
  const row = after.data.requirements[0]
  assert.equal(row.tasks[0].owner,winner.name); assert.equal(row.tasks[0].revision,2)
  assert.equal(row.owner,r.owner); assert.equal(row.revision,3); assert.equal(after.revision,before.revision+1)
  assert.equal(after.data.events.filter(e=>e.type==='task.claim' && e.subject===task.id).length,1)
  assert.equal(after.data.runs.filter(item=>item.workId===task.id).length,Number(winner.type==='automation.claim'))
  await command('task.claim',ref(task),pm,409)
  assert.equal((await view()).revision,after.revision)
  const audit = await db.query('SELECT count(*)::int AS count FROM df_event WHERE project_id=$1 AND revision>$2',[project,before.revision])
  assert.equal(audit.rows[0].count,1)
})

test('工作项 PG · 纯人工排期、未读、决定重试、协助恢复、签收随构建回退', local, async t => {
  const {act,view,newUser,pm,command} = await scenario(t)
  const inbox = async headers => {
    const {data,user} = await view(headers)
    return queue({...data,requirements:normalize(data.requirements,user)},user)
  }
  const dev = await newUser('developer','开发者','dev')
  const qa = await newUser('tester','测试者','qa')
  const current = async () => (await view()).data.requirements[0]
  const v = await act('version.create',{name:'1.7.0',date:'2030-01-01',note:'核验筛选条件'})
  const proposal = await act('proposal.create',{title:'导出',desc:'保留列顺序'},dev)
  await command('requirement.create',{title:'绕过采纳',source:proposal.id},pm,403)
  await act('proposal.adopt',ref(proposal))
  const draft = await current()
  assert.equal(draft.source,proposal.id); assert.equal(draft.version,'')
  const r = await act('requirement.schedule',{...ref(draft),version:v.name})
  await command('requirement.schedule',{...ref(draft),version:v.name},pm,409)
  const discussion = await act('requirement.comment',{...ref(r),body:'字段权限按哪个时间点判断？'},dev)
  const [pmView,qaView] = await Promise.all([view(),view(qa)])
  await Promise.all([act('requirement.read',ref(discussion),pm),act('requirement.read',ref(discussion),qa)])
  const row = await current()
  assert.deepEqual(row.reads,{[pmView.user.id]:1,[qaView.user.id]:1}); assert.equal(row.revision,discussion.revision)
  const task = await act('task.create',{req:r.id,revision:row.revision,title:'权限快照',end:'后端'})
  assert.equal((await inbox(dev)).find(i=>i.id===task.id).tab,1)
  const claimed = await act('task.claim',ref(task),dev)
  assert.equal((await inbox(dev)).find(i=>i.id===task.id).tab,2)
  await act('task.assist',{...ref(claimed),helper:'测试者',reason:'需要核对测试数据'},dev)
  assert.equal((await inbox(qa)).find(i=>i.id===task.id).tab,3)
  const d = await act('decision.create',{req:r.id,revision:(await current()).revision,title:'权限时点',options:['点击时','提交时'],task:task.id},dev)
  assert.equal((await inbox(pm)).find(i=>i.id===d.id).tab,11)
  const answer = {...ref(d),answer:'提交时',reason:'提交前重查权限'}
  const [first,second] = await Promise.all([1,2].map(()=>command('decision.resolve',answer,pm,200,'decision-retry')))
  assert.deepEqual(first,second); assert.deepEqual(first.result.blocked,[task.id])
  await command('decision.resolve',{...answer,answer:'点击时'},pm,409,'decision-retry')
  const waiting = await current()
  assert.equal(waiting.tasks[0].state,'待协助'); assert.equal(waiting.stage,'待协作')
  const resumed = await act('task.resume',{...ref(waiting.tasks[0]),reason:'测试数据已提供'},qa)
  const delivered = await act('task.deliver',{...ref(resumed),code:'abc',build:'b1',evidence:'导出用例通过'},dev)
  assert.equal((await inbox(qa)).find(i=>i.id===task.id).tab,5)
  await command('task.verify',{...ref(delivered),pass:true,evidence:'自测'},dev,403)
  const verified = await act('task.verify',{...ref(delivered),pass:true,build:'b1',round:1,evidence:'权限回归通过'},qa)
  assert.ok((await inbox(pm)).some(i=>i.id===r.id && i.type==='产品验收'))
  await act('requirement.accept',ref(await current()))
  const answerCount = (await view()).data.events.filter(e=>e.type==='decision.resolve').length
  assert.equal(answerCount,1)
  const returned = await act('task.feedback',{...ref(verified),build:'b1',path:'导出→预览',device:'390×844',criterion:'顺序',reason:'列顺序错误'})
  assert.equal(returned.state,'待返工'); assert.equal((await current()).acceptance,undefined)
  assert.equal((await inbox(dev)).find(i=>i.id===task.id).tab,6)
  const updated = await act('task.deliver',{...ref(returned),code:'def',build:'b2',evidence:'修正列顺序'},dev)
  await command('task.verify',{...ref(updated),pass:true,build:'b1',round:1,evidence:'迟到验证'},qa,409)
  const final = await current()
  assert.equal(final.acceptances.length,1); assert.equal(final.tasks[0].rounds.length,2)
  assert.equal(final.tasks[0].rounds[0].feedback[0].reason,'列顺序错误'); assert.equal(final.tasks[0].rounds[1].pass,undefined)
  assert.equal(final.stage,'联调中')
})

test('工作项 PG · 设计样例的看板、列表、未读和池与正式投影一致', local, async t => {
  const {view,act} = await scenario(t,{sample:true})
  const {user,data,revision} = await view()
  const rows = normalize(data.requirements,user)
  const version = rows.find(r=>r.id==='PM-84').version
  const scheduled = rows.filter(r=>r.version===version && r.state==='已排期')
  const report = await act('requirement.list',{scope:'scheduled',version,pageSize:200})
  assert.equal(report.total,scheduled.length)
  assert.deepEqual(report.items.map(r=>r.id),scheduled.map(r=>r.id))
  assert.deepEqual(totals(report.items),totals(scheduled))
  assert.equal(report.unread,scheduled.reduce((sum,r)=>sum+r.unread,0))
  assert.equal(Object.values(report.groups).reduce((a,b)=>a+b,0),report.total)
  const pool = await act('requirement.list',{scope:'pool',pageSize:200})
  assert.deepEqual(pool.items.map(r=>r.id),rows.filter(r=>!r.version).map(r=>r.id))
  assert.ok(pool.items.every(item=>!scheduled.some(r=>r.id===item.id)))
  const q = 'PM-114'
  const selected = await act('requirement.list',{scope:'scheduled',version,q})
  assert.equal(selected.total,1)
  assert.deepEqual(selected.items.map(r=>r.id),matched(scheduled,{q}).map(r=>r.id))
  assert.equal(selected.items[0].id,'PM-84')
  const readback = await view()
  assert.equal(readback.revision,revision)
  assert.equal(readback.data.events.length,data.events.length)
})

test('工作项 PG · 重复创建与两名 PM 并发改期，冲突后核对再提交，历史只保留成功写入', local, async t => {
  const f = await scenario(t)
  const {act,pm,newUser,view,command,call,base} = f
  const manager = await newUser('another-pm','协作产品负责人','pm')
  const versions = ['1.7.0','1.8.0','1.9.0']
  for (const name of versions) await act('version.create',{name,date:'2030-01-01'})
  const form = {title:'导出评论',version:versions[0],desc:'保留当前筛选的结果'}
  const [initial,retry] = await Promise.all([1,2].map(()=>command('requirement.create',form,pm,200,'draft-create')))
  assert.deepEqual(retry,initial)
  await command('requirement.create',{...form,title:'修改后的标题'},pm,409,'draft-create')
  const {result:r} = initial
  const task = await act('task.create',{req:r.id,revision:r.revision,title:'导出内容检查',end:'后端'})
  const before = await view()
  assert.equal(before.data.requirements.length,1)
  const current = before.data.requirements[0]
  const proposals = [pm,manager].map((headers,i)=>({headers,type:'requirement.schedule',payload:{...ref(current),version:versions[i+1]}}))
  const replies = await race(f,proposals)
  assert.deepEqual(replies.map(x=>x.status).sort(),[200,409])
  const winner = replies.find(x=>x.status===200), loser = replies.find(x=>x.status===409)
  assert.equal(loser.json.code,'REVISION_CONFLICT')
  await call(base+'/operations/'+loser.operationId,undefined,loser.headers,404)
  const after = await view(loser.headers)
  const saved = after.data.requirements[0]
  assert.equal(after.revision,before.revision+1); assert.equal(saved.revision,current.revision+1)
  assert.equal(saved.version,winner.payload.version); assert.equal(saved.history.length,1)
  assert.equal(saved.tasks[0].revision,task.revision+1)
  await command('task.claim',ref(task),pm,409)
  const revised = await act(loser.type,{...loser.payload,...ref(saved)},loser.headers)
  assert.deepEqual(revised.history.map(a=>a.version),[versions[0],winner.payload.version])
  assert.equal(revised.version,loser.payload.version); assert.equal(revised.id,r.id)
  assert.equal(revised.tasks.length,1); assert.equal(revised.tasks[0].id,task.id)
  assert.equal((await act('requirement.list',{version:winner.payload.version})).total,0)
  assert.equal((await act('requirement.list',{version:revised.version})).total,1)
  const latest = await view()
  assert.deepEqual(latest.data.events.filter(e=>e.type.startsWith('requirement.')).map(e=>e.type),
    ['requirement.create','requirement.schedule','requirement.schedule'])
  assert.equal(latest.revision,before.revision+2)
})
