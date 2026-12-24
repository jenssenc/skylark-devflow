import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture,ref,ticket} from './fixture.mjs'
import {connect} from '../connector/session.ts'

test('PG · 身份隔离、同一操作断线重试、并发抢单与失败回滚',async t=>{
  const {url,db,pm,call,projects,project,base,view,command,act,newUser}=await fixture(t)
  await call(base,undefined,{},401)
  await call('/login',{username:'demo',password:'not-a-password'},{},401)
  const [dev,peer]=await Promise.all([newUser('developer','开发者','dev'),newUser('reviewer','协作者','dev')])
  await call('/projects/'+projects[0].id,undefined,dev,404)
  await call(base+'/agents',{name:'禁止',capabilities:['verify'],expiresAt:new Date(Date.now()+60000).toISOString()},dev,403)
  const created=await act('version.create',{name:'1.0.0',date:'2030-01-03',note:'核对提交'})
  const input={title:'按权限导出',version:created.name}
  const [a,b]=await Promise.all([command('requirement.create',input,pm,200,'create'),command('requirement.create',{...input},pm,200,'create')])
  assert.deepEqual(a,b)
  await command('requirement.create',{...input,title:'其他'},pm,409,'create')
  await call(base+'/operations/create',undefined,dev,404)
  const item=await act('task.create',{req:a.result.id,revision:1,end:'后端',title:'导出器'})
  const attempts=await Promise.all([dev,peer].map(async headers=>{
    const payload={operationId:crypto.randomUUID(),type:'task.claim',payload:ref(item)}
    const res=await fetch(url+'/api'+base+'/commands',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(payload)})
    return res.status
  }))
  assert.deepEqual(attempts.sort(),[200,409])
  const snapshot=await view()
  assert.equal(snapshot.data.requirements.length,1)
  assert.equal(snapshot.data.requirements[0].owner,'')
  assert.equal(snapshot.data.requirements[0].tasks[0].revision,2)
  assert.equal(snapshot.data.events.filter(e=>e.type==='task.claim').length,1)
  const {rows}=await db.query('SELECT revision,command FROM df_event WHERE project_id=$1 ORDER BY revision',[project])
  assert.equal(rows.length,snapshot.revision)
  assert.equal(rows.filter(r=>r.command==='task.claim').length,1)
  const before=snapshot.revision
  await command('task.deliver',{...ref(item),evidence:'旧版本'},pm,409)
  assert.equal((await view()).revision,before)
  await call('/logout',{},dev)
  await call(base,undefined,dev,401)
})

test('PG · 独立 MCP 进程、PM 答复、自动返工、发布检查、采纳与复盘',async t=>{
  const {act,command,grant,pm,view,newUser,db,call,base,url,project}=await fixture(t)
  const dev=await newUser('requester','建议人','member')
  const v=await act('version.create',{name:'1.0',date:'2030-01-01',note:'核对导出字段'})
  const idea=await act('proposal.create',{title:'导出可见列',desc:'用户只能获取有权查看的字段'},dev)
  const adopted=await act('proposal.adopt',{...ref(idea),ends:['后端']})
  const req=()=>view().then(x=>x.data.requirements.find(i=>i.id===adopted.req))
  await act('requirement.schedule',{...ref(await req()),version:v.name})
  const coding=await grant('外部开发',['plan','develop','report'])
  const testing=await grant('独立验证',['verify'])
  await act('automation.policy',{id:'default',mode:'auto',revision:0})
  const sessions=await Promise.all([connect(coding.config),connect(testing.config)])
  t.after(()=>Promise.all(sessions.map(s=>s.close())))
  const [c,q]=sessions
  assert.equal((await c.list()).tools.some(tool=>tool.name==='submit_verification'),false)
  assert.equal((await q.list()).tools.some(tool=>tool.name==='plan_requirement'),false)
  const plan=await c.write('claim_next',{})
  const tasks=[{key:'export',end:'后端',title:'过滤隐藏字段',criteria:['仅可见字段']}]
  const split=await c.write('plan_requirement',{...ticket(plan),payload:{revision:plan.item.revision,tasks}})
  assert.equal(split.result.length,1)
  const first=await c.write('claim_next',{})
  const wait=await c.write('request_decision',{...ticket(first),payload:{req:adopted.req,revision:(await req()).revision,task:first.item.id,title:'空表如何处理',options:['保留表头','空文件']}})
  assert.equal(await c.write('claim_next',{}),null)
  await command('decision.resolve',{...ref(wait.result),answer:'空文件'},coding.headers,403)
  await act('decision.resolve',{...ref(wait.result),answer:'保留表头',reason:'便于核对列'})
  const memory=await c.call('search_decisions',{query:'便于核对列'})
  assert.equal(memory.total,1);assert.equal(memory.items[0].answer,'保留表头')
  for(const round of [1,2]){
    const next=await c.write('claim_next',{})
    assert.equal(next.item.id,first.item.id)
    const build='build-'+round
    await c.write('submit_delivery',{...ticket(next),payload:{...ref(next.item),code:'change-'+round,build,evidence:'列过滤回归通过'}})
    const review=await q.write('claim_next',{})
    await q.write('submit_verification',{...ticket(review),payload:{...ref(review.item),pass:round===2,round,build,evidence:round===2?'检查空表通过':'缺少表头'}})
  }
  assert.equal((await req()).tasks[0].rounds.length,2)
  assert.equal(await q.write('claim_next',{}),null)
  await act('requirement.accept',{...ref(await req()),evidence:'签收第二轮候选'})
  await command('version.release',{...ref(v),build:'local'},pm,409)
  const signed=await act('version.confirm',{...ref(v),noteRevision:1})
  const before=(await view()).revision
  const check=await act('version.check',{id:v.id})
  assert.equal((await view()).revision,before)
  assert.equal(check.ready,true)
  const release=await act('version.release',{...ref(signed),build:'local',scopeRevision:check.scopeRevision,rollbackChecked:true,published:true})
  assert.deepEqual(release.requirements,[adopted.req])
  const review=(await view()).data.proposals[0]
  assert.equal(review.state,'待复盘')
  await act('proposal.review',{...ref(review),result:'观察导出失败率',decision:'继续观察'})
  assert.equal((await act('version.lookup',{code:'change-2'})).matches[0].req,adopted.req)
  assert.ok(!(await c.list()).tools.some(x=>x.name==='search_project_history'))
  await command('memory.search',{query:''},coding.headers,403)
  const auth=(await call(base+'/agents',{name:'项目记忆复核',memory:true,capabilities:['verify'],expiresAt:new Date(Date.now()+60000).toISOString()},pm)).json
  const reader=await connect({url,project,token:auth.token})
  t.after(()=>reader.close())
  const history=async p=>reader.call('search_project_history',{req:adopted.req,query:'',...p})
  const original=(await view()).revision
  const entries=await history()
  assert.deepEqual(entries.items.map(i=>i.category),['需求','交付与验证','决策','提案','发布','复盘'])
  assert.equal((await history({query:'便于核对列'})).total,1)
  assert.equal((await history({query:'观察导出失败率'})).items[0].build,'local')
  assert.equal((await history({cursor:2,limit:1})).nextCursor,3)
  assert.equal((await view()).revision,original)
  assert.ok(!JSON.stringify(entries).includes('核对导出字段'))
  await act('automation.policy',{id:'default',mode:'auto',revision:1,versions:['9.5']})
  assert.deepEqual(await history(),{items:[],total:0,nextCursor:null})
  await act('automation.policy',{id:'default',mode:'auto',revision:2,versions:[]})
  await act('automation.itemPolicy',{kind:'task',id:first.item.id,revision:0,agentIds:[testing.agent.id]})
  assert.deepEqual((await history()).items.map(i=>i.category),['需求'])
  await call(base+'/agents/'+auth.agent.id,undefined,pm,200,'DELETE')
  await assert.rejects(()=>history())
  const trace=await db.query('SELECT * FROM df_event')
  assert.ok(!JSON.stringify(trace.rows).includes(first.lease))
  assert.ok(!JSON.stringify(await view()).includes(coding.token))
})

test('PG · 授权撤回与人工接管使旧执行权失效，空轮询无写入',async t=>{
  const {db,act,command,grant,view,call,pm,base}=await fixture(t)
  const g=await grant('维护员',['maintain'])
  const h=g.headers
  await act('automation.policy',{id:'default',mode:'auto',revision:0})
  const before=(await view()).revision
  assert.equal(await act('automation.next',{},h),null)
  assert.equal((await view()).revision,before)
  await act('automation.maintenance',{title:'核对依赖',source:'local',key:'check'})
  const ticket1=await act('automation.next',{},h,200,'ticket-1')
  const saved=(await call(base+'/operations/ticket-1',undefined,h)).json
  assert.deepEqual(saved.result,ticket1)
  const facts=await db.query('SELECT result FROM df_operation')
  assert.ok(!JSON.stringify(facts.rows).includes(ticket1.lease))
  assert.equal(JSON.stringify(await view()).includes(ticket1.lease),false)
  const taken=await act('automation.takeover',{...ref(ticket1.run),reason:'外部运行已停止',checked:true})
  assert.equal(taken.state,'已接管')
  await command('automation.progress',{...ticket(ticket1),progress:'迟到'},h,403)
  await call(base+'/agents/'+g.agent.id,undefined,pm,200,'DELETE')
  await call(base,undefined,h,401)
  await call(base+'/operations/ticket-1',undefined,h,401)
  await command('automation.renew',ticket(ticket1),h,401)
})

test('PG · 跨项目角色隔离、收回 PM 委托、关闭本机免密和其他登录会话',async t=>{
  const {call,login,pm,base,view,grant,projects,command}=await fixture(t)
  const user={name:'跨项目成员',username:'multi-project-dev',role:'pm',password:crypto.randomUUID()}
  const {id}=(await call(base+'/members',user,pm)).json
  const linked=await login(user.username,user.password)
  const first='/projects/'+projects[0].id
  const link={action:'link',username:user.username,name:user.name,role:'dev'}
  await call(first+'/access',link,pm)
  await call(first+'/access',link,pm,409)
  const roles=(await call('/session',undefined,linked)).json.projects.map(x=>x.role)
  assert.deepEqual(roles,['dev','pm'])
  const newAgent=(await call(base+'/agents',{name:'受托维护',capabilities:['maintain'],expiresAt:new Date(Date.now()+60000).toISOString()},linked)).json
  await call(base+'/access',{id,action:'role',role:'qa',previous:'pm'},pm)
  await call(base,undefined,{authorization:'Bearer '+newAgent.token},401)
  await command('automation.policy',{id:'default',mode:'auto',revision:0},linked,403)
  await call(base+'/access',{id,action:'remove',previous:'pm'},pm,409)
  await call(base+'/access',{id,action:'remove',previous:'qa'},pm)
  await call(base,undefined,linked,404)
  assert.equal((await call(first,undefined,linked)).json.user.role,'dev')
  const second=await login('demo','')
  const replacement=crypto.randomUUID()
  await call('/password',{current:'',replacement},pm)
  assert.equal((await call('/bootstrap')).json.localDemo,false)
  await call('/login',{username:'demo',password:''},{},401)
  await call('/session',undefined,second,401)
  await login('demo',replacement)
  const data=JSON.stringify((await view()).data)
  for(const value of [replacement,newAgent.token,user.password])assert.ok(!data.includes(value))
})

test('PG · 同题合并答复按最终依赖去重，部分过期整组回滚、重试无重复',async t=>{
  const {view,act,command,pm,newUser}=await fixture(t)
  const dev=await newUser('group-dev','协作开发','dev')
  const version=await act('version.create',{name:'2.0',date:'2030-01-01',note:'合并答复'})
  const r=await act('requirement.create',{title:'两端导出',version:version.name})
  const first=await act('task.create',{req:r.id,revision:r.revision,title:'可见列',end:'后端'})
  const current=async()=>(await view()).data.requirements[0]
  const next=await act('task.create',{req:r.id,revision:(await current()).revision,title:'字段排序',end:'前端',dependsOn:[first.id]})
  const ask=async tasks=>act('decision.create',{title:'空表格式',req:r.id,revision:(await current()).revision,options:['保留标题','不展示'],tasks})
  const a=await ask([first.id]),b=await ask([first.id,next.id])
  const payload={decisions:[ref(a),ref(b)],answer:'保留标题',reason:'便于用户核验列顺序'}
  const before=(await view()).revision
  await command('decision.resolveGroup',payload,dev,403)
  await command('decision.resolveGroup',{...payload,decisions:[ref(a),{id:b.id,revision:9}]},pm,409)
  assert.equal((await view()).revision,before)
  const result=await command('decision.resolveGroup',payload,pm,200,'answer-together')
  assert.deepEqual(result.result.ready,[first.id]);assert.deepEqual(result.result.blocked,[next.id])
  assert.deepEqual(result,await command('decision.resolveGroup',payload,pm,200,'answer-together'))
  assert.equal((await view()).revision,before+1)
  assert.ok((await view()).data.decisions.every(d=>d.ready.includes(first.id)&&d.grouped.length===2))
})
