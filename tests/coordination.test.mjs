import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {gitEvent,githubEvent} from '../connector/activity.ts'
import {similar,differences,regressions} from '../src/work/reuse.ts'
import {candidate,suggestions,brief,parallel} from '../src/work/brief.ts'
import {answer} from '../src/work/answers.ts'
import {callTool} from '../connector/tools.ts'
import {api} from '../connector/api.ts'
const local={skip:process.env.DEVFLOW_DATABASE_URL?'使用项目私有库':false}
async function setup(t){
  const f=await fixture(t)
  const dev=await f.newUser('branch-dev','接口研发','dev')
  const member=await f.newUser('branch-member','提问人','member')
  const version=(await f.act('version.create',{name:'1.0',date:'2030-01-01'})).name
  const req=await f.act('requirement.create',{version,title:'导出筛选结果',criteria:['保留筛选']})
  const current=async()=>(await f.view()).data.requirements.find(r=>r.id===req.id)
  return {...f,dev,member,req,current}
}
test('原讨论按权转任务、答复、协助、缺陷、验收与排期，重复请求回原结果',local,async t=>{
  const {current,act,dev,member,command,pm,view}=await setup(t)
  const comment=async body=>(await act('requirement.comment',{...ref(await current()),body},member)).comments.at(-1).id
  const source=await comment('后端按可见列导出')
  const input={...ref(await current()),kind:'任务',comment:source,end:'后端'}
  await command('discussion.convert',input,member,403)
  await command('discussion.convert',{...input,comment:'其他需求'},pm,400)
  const op=randomUUID(),first=await command('discussion.convert',input,pm,200,op)
  assert.deepEqual(first,await command('discussion.convert',input,pm,200,op))
  const run=async (kind,extra={},by=pm,status=200)=>act('discussion.convert',{...ref(await current()),comment:source,kind,...extra},by,status)
  await run('任务',{},pm,409)
  const task=(await current()).tasks[0]
  assert.equal(task.title,'后端按可见列导出')
  const mine=await act('task.claim',ref(task),dev)
  const forTask={target:task.id,targetRevision:mine.revision}
  await run('协助',{...forTask,helper:'提问人'},dev)
  assert.equal((await current()).tasks[0].helper,'提问人')
  await act('task.resume',ref((await current()).tasks[0]),member)
  const q=await run('决策')
  await run('答复',{target:q.id,targetRevision:q.revision},member,403)
  await run('答复',{target:q.id,targetRevision:q.revision})
  await run('缺陷',{},member)
  await run('验收条件')
  const version=(await act('version.create',{name:'2.0',date:'2030-02-01'})).name
  await run('排期',{version})
  const r=await current(),data=(await view()).data
  assert.equal(r.version,'2.0');assert.deepEqual(r.criteria,['保留筛选',task.title]);assert.equal(r.comments[0].links.length,7)
  assert.equal(data.decisions[0].answer,task.title);assert.equal(data.bugs[0].expect,'保留筛选')
})
test('真实 Git 标识、PR、CI、构建及发布按事件去重，禁止错人、旧构建和伪造交付',local,async t=>{
  const {req,act,dev,member,current,view,pm}=await setup(t)
  const task=await act('task.create',{req:req.id,revision:req.revision,title:'查询',end:'后端',owner:'接口研发'})
  const git=gitEvent(task.id)
  assert.match(git.code,/^[a-f0-9]{40}$/)
  const at=new Date().toISOString(),sha=git.code
  const pr=githubEvent(task.id,{pull_request:{head:{sha},number:3,updated_at:at,id:12,body:'未授权消息'}})
  const ci=githubEvent(task.id,{workflow_run:{head_sha:sha,conclusion:'success',updated_at:at,id:15,run_attempt:1}})
  const build=githubEvent(task.id,{deployment:{sha,id:23},deployment_status:{id:35,state:'success',created_at:at}})
  const release=githubEvent(task.id,{action:'published',release:{id:9,published_at:at,tag_name:'23'}},sha)
  const events=[git,pr,ci,build,release]
  const send=(events,user=dev,status=200)=>act('task.signal',{...ref(task),events},user,status)
  await send(events,member,403);await send(events,pm,403)
  assert.equal((await send(events)).added,5);assert.equal((await send(events)).added,0)
  await send([{...ci,key:'wrong',code:'old'}],dev,409)
  await send([{...ci,key:'wrong',build:'old'}],dev,409)
  await send([{...ci,key:'wrong',task:'OTHER'}],dev,400)
  await send([{...ci,key:'wrong',text:'not allowed'}],dev,400)
  await send([{...build,key:'next',preview:'https://test.invalid/?a=1'}],dev,400)
  const r=await current(),row=r.tasks[0],{data}=await view()
  assert.equal(row.state,'进行中');assert.equal(row.signals.length,5);assert.equal(data.releases.length,0)
  assert.equal(JSON.stringify(row).includes('未授权消息'),false)
  assert.equal(candidate(row).build,'23');assert.match(candidate(row).evidence,/CI 通过/)
  assert.ok(brief(data,r,row).lines.some(l=>l.includes('发布事件')))
  const bad={...ci,key:'retry',status:'failed'}
  await send([bad]);assert.equal(candidate((await current()).tasks[0]).evidence,'')
})
test('Agent 事件只能附着当前开发执行权，重放、撤权和问题引用',local,async t=>{
  const {act,req,grant,pm,call,base,view,current}=await setup(t)
  const a=await grant('开发助手',['develop'])
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const task=await act('task.create',{req:req.id,revision:req.revision,title:'导出按钮',end:'前端'})
  const ticket=await act('automation.claim',{kind:'task',...ref(task)},a.headers)
  const event={task:task.id,key:'local',code:'a1',kind:'git',at:new Date().toISOString()}
  const payload={...ref(ticket.run),lease:ticket.lease,workRevision:ticket.item.revision,event}
  await act('automation.signal',{...payload,lease:'wrong'},a.headers,403)
  const client=api(a.config)
  const input={...payload,operationId:randomUUID()}
  const first=await callTool(client,'sync_activity',input)
  assert.deepEqual(await callTool(client,'sync_activity',input),first)
  const context=await callTool(client,'get_work',{kind:'task',id:task.id})
  assert.deepEqual(context.brief.latestEvent,event)
  assert.equal((await current()).tasks[0].signals.length,1)
  const q=await act('decision.create',{req:req.id,revision:(await current()).revision,title:'如何导出',tasks:[task.id]})
  const {data,user}=await view()
  assert.equal(answer(data,user,'谁在等我')[0].id,q.id)
  assert.equal(parallel(data,user).blocked.length,1)
  await call(base+'/agents/'+a.agent.id,undefined,pm,200,'DELETE')
  await act('automation.signal',payload,a.headers,401)
})

test('场景钉在构建和条款，可复用到需求、缺陷及同一缺陷的独立复测',local,async t=>{
  const {req,act,current,dev,member,pm,view,command}=await setup(t)
  const task=await act('task.create',{req:req.id,revision:req.revision,title:'导出当前列',end:'后端',owner:'接口研发'})
  const sent=await act('task.deliver',{...ref(task),code:'c-a',build:'build-a',evidence:'本机已自测',path:'列表/导出'},dev)
  const payload={...ref(sent),scopeRevision:(await current()).scopeRevision,build:sent.build,code:sent.code,criterion:'保留筛选',round:sent.round,
    steps:[{action:'点击',label:'导出当前列'}],path:'列表/导出',device:'800 × 600 px'}
  await act('scenario.capture',payload,member,403)
  await act('scenario.capture',{...payload,build:'build-old'},pm,409)
  await act('scenario.capture',{...payload,code:'old'},pm,409)
  await act('scenario.capture',{...payload,scopeRevision:payload.scopeRevision+1},pm,409)
  await act('scenario.capture',{...payload,path:'/list?token=secret'},pm,400)
  await act('scenario.capture',{...payload,steps:[{action:'选择',label:'一条记录',value:'访客邮箱'}]},pm,400)
  const op=randomUUID(),first=await command('scenario.capture',payload,pm,200,op)
  assert.deepEqual(await command('scenario.capture',payload,pm,200,op),first)
  const scene=first.result
  assert.equal((await act('scenario.capture',payload)).id,scene.id)
  assert.equal((await current()).scenarios.length,1)
  const from=await act('requirement.create',{title:'延续筛选导出',sourceScenario:scene.id},member)
  await act('requirement.create',{title:'禁止跨项目引用',sourceScenario:'other-project-scene'},member,400)
  assert.equal(from.sourceScenario,scene.id)
  const report={req:req.id,task:task.id,title:'导出忽略筛选',desc:'点击导出当前列，返回全部条目',expect:'保留筛选',build:sent.build,scenario:scene.id}
  await act('bug.create',{...report,build:'wrong-build'},pm,400)
  let bug=await act('bug.create',report,member)
  assert.equal(bug.scenario,scene.id)
  bug=await act('bug.claim',ref(bug),dev)
  bug=await act('bug.fix',{...ref(bug),fix:'修复筛选参数',code:'c-b',build:'build-b'},dev)
  await act('bug.retest',{...ref(bug),round:1,build:'build-a',pass:true,verdict:'用旧版本通过'},member,409)
  const corrected=await act('bug.retest',{...ref(bug),round:1,build:'build-b',pass:true,verdict:'按原操作复测通过'},member)
  assert.equal(corrected.state,'已关闭')
  const same={...ref(corrected),scenario:scene.id,build:'build-a'}
  const observed=await act('bug.observe',same,member)
  assert.equal(observed.state,'已关闭');assert.equal(observed.rounds[0].build,'build-b');assert.equal(observed.observations[0].scenario,scene.id)
  assert.equal((await act('bug.observe',{...same,...ref(observed)},member)).observations.length,1)
  const {data,user}=await view()
  assert.equal(data.bugs.length,1)
  const results=answer(data,user,'找回归案例')
  assert.equal(results.length,1);assert.equal(results[0].id,bug.id)
  assert.equal(results[0].details.includes('build-b'),true)
  assert.deepEqual(regressions([{...observed.rounds[0],testerId:observed.rounds[0].byId}]),[])
})

test('回填跟随检查更新，手改构建不沿用原构建的预览或 CI 结果',()=>{
  const draft={code:'a',build:'b',preview:'https://preview.invalid',evidence:'CI 通过',failed:false}
  assert.deepEqual(suggestions(draft,{code:'c'}),{})
  assert.deepEqual(suggestions(draft,{build:'other'}),{code:'a'})
  assert.equal(suggestions(draft,{}).evidence,draft.evidence)
  assert.equal(suggestions(draft,{code:''}).evidence,undefined)
  assert.equal(candidate({revision:2,signals:[{revision:1,event:draft}]}).code,'')
})
test('接续摘要只引用本任务的有效决定，查询返工次数区分版本与完整缺陷编号',()=>{
  const task={id:'T-1',state:'进行中'},req={id:'PM-1',tasks:[task],version:'1.0'}
  const decision={req:req.id,state:'已解决',task:task.id,answer:'保留当前列'}
  const bug={req:req.id,id:'BUG-1',rounds:[{pass:false,verdict:'仍然导出隐藏列'}]}
  const data={requirements:[req,{id:'PM-2',tasks:[],version:'2.0'}],versions:[{name:'1'},{name:'1.0'},{name:'2.0'}],runs:[],handoffs:[],
    decisions:[{...decision,id:'D1'},{...decision,id:'D2',task:'T-2'},{...decision,id:'D3',supersededBy:'D1'}],
    bugs:[bug,{...bug,id:'BUG-10',req:'PM-2'}]}
  assert.deepEqual(brief(data,req,task).lines.filter(line=>line.startsWith('D')),['D1 · 保留当前列'])
  assert.deepEqual(answer(data,{},'BUG-10 返工').map(row=>row.id),['BUG-10'])
  assert.deepEqual(answer(data,{},'1.0 反复返工').map(row=>row.id),['BUG-1'])
})
test('相似标题只是提示，仅对照同一条款同名接口和当前交付',()=>{
  const title='导出当前筛选结果',row={title}
  assert.deepEqual(similar('导出当前筛选结果。',[row,{title:'其他问题'}]),[row])
  assert.deepEqual(similar('导出',[row]),[])
  const task=(id,api)=>({id,round:1,state:'待测试',code:id,build:id,rounds:[{round:1,code:id,build:id,basis:[{criterion:title,code:id,build:id,api}]}]})
  const r={tasks:[task('T1','export@1'),task('T2','export@2')],criteria:[title]}
  assert.match(differences(r,[])[0].reason,/接口 export.*T1 1.*T2 2/)
  r.tasks[1]=task('T2','filter@2')
  assert.deepEqual(differences(r,[]),[])
  r.tasks[1].code='new'
  assert.match(differences(r,[])[0].reason,/提交或构建不一致/)
})
test('修复 Agent 可读取本缺陷关联的复现步骤，排除未引用场景和录制人',local,async t=>{
  const {req,act,current,dev,member,grant}=await setup(t)
  const task=await act('task.create',{req:req.id,revision:req.revision,title:'导出本页',end:'前端',owner:'接口研发'})
  const sent=await act('task.deliver',{...ref(task),code:'c',build:'b',evidence:'本机已自测'},dev)
  const payload={...ref(sent),scopeRevision:(await current()).scopeRevision,code:'c',build:'b',round:sent.round,criterion:'保留筛选',steps:[{action:'选择',label:'本页'}]}
  const scene=await act('scenario.capture',payload)
  await act('scenario.capture',{...payload,steps:[{action:'点击',label:'全部记录'}]})
  const bug=await act('bug.create',{req:req.id,task:task.id,build:'b',title:'导出忽略选择',expect:'只导出本页',desc:'导出全部',scenario:scene.id},member)
  const observed=await act('bug.observe',{...ref(bug),build:'b',detail:'第二页同样出现',scenario:scene.id},member)
  const a=await grant('独立修复',['fix'])
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const ticket=await act('automation.claim',{kind:'bug',...ref(observed)},a.headers)
  assert.equal(ticket.context.scenarios.length,1)
  assert.equal(ticket.context.scenarios[0].id,scene.id)
  assert.equal(ticket.context.scenarios[0].by,undefined)
  assert.equal(ticket.context.scenarios[0].code,'c')
  assert.deepEqual(ticket.context.scenarios[0].steps,payload.steps)
  assert.equal(ticket.context.bugs[0].observations[0].detail,'第二页同样出现')
  const check=await act('automation.context',{id:ticket.run.id,lease:ticket.lease,workId:bug.id,snapshotId:ticket.context.snapshotId},a.headers)
  assert.equal(check.stale,false)
})
