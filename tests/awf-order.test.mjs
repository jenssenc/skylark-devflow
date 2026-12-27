import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {connect} from '../connector/session.ts'
import {gate} from '../server/extra/gate.ts'
import {callTool} from '../connector/tools.ts'
import {api as connector} from '../connector/api.ts'
import {fixture,ref,ticket} from './fixture.mjs'

const autonomy={repository:'default',environment:'local',browser:true}
const input={title:'列表筛选',version:'1.0',desc:'当前页保留筛选',criteria:['可筛选','不越权'],ends:['Web']}
const sha=n=>n.repeat(40)
const profile=(agent,extra={})=>({worker:agent.agent.id,base:sha('a'),repository:'default',environment:'local',ends:['Web','API'],
  metered:true,steps:['plan','develop','assist','verify','fix','integrate','review'],browser:true,...extra})
async function setup(t){
  const f=await fixture(t)
  const {act,grant}=f
  await act('version.create',{name:'1.0',date:'2031-08-01'})
  await act('automation.policy',{id:'default',revision:0,mode:'auto',maxRetries:4})
  const dev=await grant('前端',['develop','verify']),plan=await grant('统筹',['plan']),qa=await grant('测试',['verify','report'])
  const api=await grant('后端',['develop','fix'])
  const take=(agent,action,extra={},status=200)=>act('automation.next',{actions:[action],workspace:'job-'+randomUUID(),profile:profile(agent,extra)},agent.headers,status)
  const execute=(actor,lease,command,payload,status=200)=>act('automation.execute',{...ticket(lease),command,payload},actor.headers,status)
  const deliver=(actor,lease,code=sha('b'),status=200,snapshotId=lease.context.snapshotId)=>act('automation.report',{
    ...ticket(lease),workId:lease.item.id,workRevision:lease.item.revision,snapshotId,tests:{status:'passed',summary:'通过'},evidence:'单测通过',code,build:code.slice(0,10)},actor.headers,status)
  const check=(lease,criteria=input.criteria,status=200)=>execute(qa,lease,'task.verify',{...ref(lease.item),build:lease.item.build,round:lease.item.round,pass:true,evidence:'对照复验',criteria},status)
  return {...f,dev,plan,qa,api,take,execute,deliver,check}
}

test('自主执行以显式选择为界，轮询不串仓，不改变旧的自动和人工领取入口',async t=>{
  const {act,dev,take,view}=await setup(t)
  await act('requirement.create',{...input,autonomy,criteria:[]},undefined,400)
  const req=await act('requirement.create',{...input,autonomy})
  assert.equal(await act('automation.next',{actions:['develop']},dev.headers),null)
  for(const extra of [{ends:['API']},{steps:['verify']},{repository:'other'},{environment:'test'}]) assert.equal(await take(dev,'develop',extra),null)
  const legacy=await act('requirement.create',input)
  const lease=await act('automation.next',{actions:['develop']},dev.headers)
  assert.equal(lease.item.req,legacy.id)
  const pairs=await Promise.all([take(dev,'develop'),take(dev,'develop')])
  assert.equal(pairs.filter(Boolean).length,1)
  assert.equal(pairs.find(Boolean).item.req,req.id)
  assert.equal((await view()).data.runs.length,2)
})

test('1A 首单从明确自测到独立整体验收，普通评论不打断且首单待签期间可领第二单',async t=>{
  const {dev,plan,qa,take,execute,deliver,check,act,view,db,project}=await setup(t)
  const req=await act('requirement.create',{...input,autonomy})
  const current=async()=> (await view()).data.requirements.find(r=>r.id===req.id)
  const d=await take(dev,'develop')
  assert.equal(d.context.workflow.step,'develop')
  await act('requirement.comment',{...ref(await current()),body:'这条只是讨论'})
  await execute(dev,d,'task.deliver',{...ref(d.item),code:sha('b'),build:'b',evidence:'无测试'},409)
  await deliver(dev,d)
  assert.equal(await take(dev,'verify'),null)
  assert.equal(await take(qa,'verify',{browser:false}),null)
  assert.equal(await take(qa,'verify',{worker:dev.agent.id}),null)
  let q=await take(qa,'verify')
  await check(q,null,400)
  await execute(qa,q,'task.verify',{...ref(q.item),build:q.item.build,round:1,pass:true,evidence:'漏条款'},400)
  await check(q,['可筛选'])
  assert.equal(await take(plan,'plan'),null)
  q=await take(qa,'verify')
  await check(q,['不越权'])
  await act('requirement.accept',ref(await current()),undefined,409)
  const i=await take(plan,'plan')
  assert.equal(i.run.step,'integrate')
  const {manifest,sources}=i.context.workflow
  assert.deepEqual(sources.map(s=>s.code),[sha('b')])
  const candidate={manifest,code:sha('c'),build:'candidate-01'}
  await execute(plan,i,'workflow.integrate',{...ref(i.item),...candidate,evidence:'构建通过',preview:'http://127.0.0.1:8090/',expiresAt:new Date(Date.now()+60000).toISOString()})
  assert.equal(await take(dev,'verify'),null)
  q=await take(qa,'verify')
  const checks=q.context.workflow.clauses.map(c=>({id:c.id,pass:true,evidence:'独立回归'}))
  await execute(qa,q,'workflow.review',{...ref(q.item),...candidate,checks:checks.slice(1)},409)
  await execute(qa,q,'workflow.review',{...ref(q.item),...candidate,code:sha('d'),checks},409)
  await execute(qa,q,'workflow.review',{...ref(q.item),...candidate,checks})
  assert.equal((await current()).executionSummary.verified,true)
  assert.equal(await take(qa,'verify'),null)
  const other=await act('requirement.create',{...input,autonomy})
  assert.equal((await take(dev,'develop')).item.req,other.id)
  assert.equal((await current()).acceptance,undefined)
  await act('requirement.accept',ref(await current()))
  const signed=(await current()).acceptance
  assert.equal(signed.candidate,sha('c'))
  assert.equal(signed.candidateBuild,candidate.build)
  assert.equal(signed.manifest,manifest)
  assert.equal(signed.reviewRun,q.run.id)
  // Check a detached snapshot. Expiry of a preview does not revoke a signoff,
  // but a different build, manifest or regression round must not inherit it.
  const data=(await db.query('SELECT state FROM df_project WHERE id=$1',[project])).rows[0].state
  const item=data.requirements.find(r=>r.id===req.id)
  const release=()=>gate({data,now:new Date(Date.now()+86400000).toISOString()},data.versions[0],[item]).checks.find(c=>c.key==='acceptance')
  assert.equal(release().ok,true)
  for(const field of ['candidateBuild','manifest','reviewRun']){
    const previous=item.acceptance[field]
    item.acceptance[field]='different'
    assert.deepEqual(release().recheckIds,[req.id])
    item.acceptance[field]=previous
  }
})

test('多端缺项拒绝，独立工作并行，跨端协助按受理人交回，原开发端再领取',async t=>{
  const {dev,api,plan,qa,take,act,view,execute,deliver,check}=await setup(t)
  const req=await act('requirement.create',{...input,ends:['Web','API'],autonomy})
  const p=await take(plan,'plan')
  const tasks=[{key:'a',end:'Web',title:'列表',criteria:['可筛选']},{key:'b',end:'API',title:'权限',criteria:['不越权']}]
  await execute(plan,p,'plan',{revision:p.item.revision,tasks:tasks.slice(0,1)},409)
  await act('requirement.comment',{...ref(p.item),body:'测试讨论不改变原条款'})
  await execute(plan,p,'plan',{revision:p.item.revision,tasks})
  const first=await take(dev,'develop',{ends:['Web']})
  const second=await take(api,'develop',{ends:['API']})
  assert.equal(first.item.end,'Web')
  assert.equal(second.item.end,'API')
  await execute(dev,first,'task.assist',{...ref(first.item),helper:api.agent.name,reason:'接口字段'})
  assert.equal(await take(dev,'develop'),null)
  await deliver(api,second,sha('d'))
  const assist=await take(api,'develop',{ends:['API']})
  assert.equal(assist.run.step,'assist')
  await execute(api,assist,'task.resume',{...ref(assist.item),reason:'v2 接口 result'})
  const resumed=await take(dev,'develop',{ends:['Web']})
  assert.equal(resumed.item.owner,dev.agent.name)
  assert.equal(resumed.context.workflow.assistance.at(-1).result,'v2 接口 result')
  await deliver(dev,resumed)
  for(let i=0;i<2;i++){
    const q=await take(qa,'verify')
    await check(q,q.item.criteria)
  }
  const job=await take(plan,'plan')
  assert.equal(job.context.workflow.sources.length,2)
  assert.equal((await view()).data.requirements.find(r=>r.id===req.id).tasks.length,2)
})

test('未测、丢失计量、同一执行端换授权与陈旧提交均不能放行',async t=>{
  const {act,dev,view,take,deliver,plan}=await setup(t)
  await act('requirement.create',{...input,autonomy:{...autonomy,budget:{limit:5,unit:'元'}}})
  let d=await take(dev,'develop')
  const result=await act('automation.report',{...ticket(d),workId:d.item.id,workRevision:d.item.revision,snapshotId:d.context.snapshotId,
    code:sha('b'),build:'b',evidence:'自测未知'},dev.headers)
  assert.equal(result.run.state,'已失败')
  assert.equal(await take(plan,'plan'),null)
  assert.equal((await view()).data.requirements[0].tasks[0].rounds.length,0)
  await act('requirement.create',{...input,autonomy})
  d=await take(dev,'develop')
  const parent=(await view()).data.requirements.find(r=>r.id===d.item.req)
  await act('requirement.edit',{...ref(parent),criteria:[...input.criteria,'导出脱敏']})
  await deliver(dev,d,sha('f'),409)
})

test('阻塞 Bug 两轮复测后，保留修复来源并拒绝旧组合，整体验证退回能继续返工',async t=>{
  const {dev,api,plan,qa,act,take,execute,deliver,check,view}=await setup(t)
  const req=await act('requirement.create',{...input,autonomy})
  const work=await take(dev,'develop')
  await deliver(dev,work)
  const review=await take(qa,'verify')
  const created=await execute(qa,review,'bug.create',{title:'筛选错误',desc:'未过滤',expect:'按条件过滤',block:true,build:review.item.build})
  await execute(qa,{...review,run:created.run},'task.verify',{...ref(review.item),build:review.item.build,round:1,pass:false,criteria:['可筛选'],evidence:'筛选错误'})
  assert.equal(await take(dev,'develop'),null)
  for(const i of [1,2]){
    const repair=await take(api,'fix')
    assert.deepEqual(repair.context.workflow.previous,[sha('b')])
    const result={...ref(repair.item),code:sha(i===1?'c':'d'),build:'fixed-'+i,fix:'修正',evidence:'复现用例通过'}
    await execute(api,repair,'bug.fix',{...result,build:result.code},400)
    await execute(api,repair,'bug.fix',result)
    const retest=await take(qa,'verify')
    assert.equal(retest.run.kind,'bug')
    await execute(qa,retest,'bug.retest',{...ref(retest.item),round:i,build:result.build,pass:i===2,verdict:i===2?'通过':'仍有问题'})
  }
  const next=await take(dev,'develop')
  assert.deepEqual(next.context.workflow.previous,[sha('d')])
  await deliver(dev,next,sha('b'),409)
  await deliver(dev,next,sha('e'))
  await check(await take(qa,'verify'),input.criteria)
  const combined=await take(plan,'plan')
  const {sources,manifest}=combined.context.workflow
  assert.deepEqual(sources.map(s=>s.code),[sha('e'),sha('d')])
  const payload={...ref(combined.item),manifest,code:sha('f'),build:'combined',preview:'http://127.0.0.1:4321/',
    expiresAt:new Date(Date.now()+60000).toISOString(),evidence:'修复与返工均通过'}
  await execute(plan,combined,'workflow.integrate',{...payload,manifest:sha('0')},409)
  await execute(plan,combined,'workflow.integrate',{...payload,code:sha('e')},409)
  await execute(plan,combined,'workflow.integrate',payload)
  const last=await take(qa,'verify')
  const checks=last.context.workflow.clauses.map((term,index)=>({id:term.id,pass:index===1,evidence:'实测结果'}))
  await execute(qa,last,'workflow.review',{...ref(last.item),manifest,code:payload.code,build:payload.build,checks,returnTo:work.item.id})
  const current=(await view()).data.requirements.find(r=>r.id===req.id)
  assert.equal(current.tasks[0].state,'待返工')
  await act('requirement.accept',ref(current),undefined,409)
  const rework=await take(dev,'develop')
  assert.equal(rework.context.workflow.returnChecks.length,1)
})

test('1A A28 · 未接续独立复验、漏集成及漏回归均由原队列补查，重复巡检和并发领取不多建动作',async t=>{
  const {dev,qa,plan,take,execute,deliver,check,act,view}=await setup(t)
  const r=await act('requirement.create',{...input,autonomy})
  const d=await take(dev,'develop')
  await deliver(dev,d)
  async function inspect(actor,action,step,id){
    const read=()=>act('automation.inspect',{workspace:'inspect',actions:[action],profile:profile(actor)},actor.headers)
    const before=(await view()).data
    const [a,b]=await Promise.all([read(),read()])
    assert.deepEqual(a,b)
    const row=a.items.find(x=>x.id===id)
    assert.ok(row.claimable)
    assert.equal(row.step,step)
    assert.ok(row.condition&&row.next&&row.recipient&&Date.parse(row.escalateAt))
    const after=(await view()).data
    assert.equal(after.runs.length,before.runs.length)
    const expected=after.requirements[0].executionSummary.pending.find(x=>x.id===id)
    assert.equal(expected.step,row.step)
    assert.ok(expected.eligible>=1)
    const calls=await Promise.all([take(actor,action),take(actor,action)])
    assert.equal(calls.filter(Boolean).length,1)
    const live=(await view()).data
    assert.equal(live.runs.length,before.runs.length+1)
    const current=live.requirements[0].executionSummary.pending.find(x=>x.id===id)
    assert.equal(current.reviewAt,calls.find(Boolean).run.expiresAt)
    assert.match(current.condition,/执行权/)
    return calls.find(Boolean)
  }
  await check(await inspect(qa,'verify','verify',d.item.id))
  const i=await inspect(plan,'plan','integrate',r.id)
  const candidate={manifest:i.context.workflow.manifest,code:sha('c'),build:'awf-patrol'}
  await execute(plan,i,'workflow.integrate',{...ref(i.item),...candidate,evidence:'核对来源',preview:'http://127.0.0.1:8090/',expiresAt:new Date(Date.now()+60000).toISOString()})
  const q=await inspect(qa,'verify','review',r.id)
  const checks=q.context.workflow.clauses.map(({id})=>({id,pass:true,evidence:'逐一复验'}))
  await execute(qa,q,'workflow.review',{...ref(q.item),...candidate,checks})
  const end=(await view()).data.requirements[0].executionSummary
  assert.ok(end.verified)
  assert.deepEqual(end.pending,[])
  assert.equal(await take(plan,'plan'),null)
  assert.equal(await take(qa,'verify'),null)
})

test('整单实报费用按原操作号只记一次，换角色只取余额，单位不符与触顶均不可继续',async t=>{
  const {act,take,dev,qa,plan,deliver,view}=await setup(t)
  await act('requirement.create',{...input,autonomy:{...autonomy,budget:{limit:5,unit:'元'}}})
  assert.equal(await take(dev,'develop',{metered:false}),null)
  const d=await take(dev,'develop')
  assert.equal(d.run.maxCost,5)
  const op=randomUUID(),payload={...ticket(d),progress:'已测',cost:3,costUnit:'元'}
  await act('automation.progress',{...payload,costUnit:'USD'},dev.headers,409)
  const updated=await act('automation.progress',payload,dev.headers,200,op)
  assert.deepEqual(await act('automation.progress',payload,dev.headers,200,op),updated)
  const {context}=await act('automation.context',{id:d.run.id,lease:d.lease,workId:d.item.id},dev.headers)
  await deliver(dev,{...d,run:updated,context})
  const q=await take(qa,'verify')
  assert.equal(q.run.maxCost,2)
  const paused=await act('automation.progress',{...ticket(q),progress:'达到上限',cost:2,costUnit:'元'},qa.headers)
  assert.equal(paused.state,'已暂停')
  await act('automation.renew',ticket(q),qa.headers,403)
  assert.equal(await take(qa,'verify'),null)
  assert.equal(await take(plan,'plan'),null)
  const snapshot=(await view()).data
  assert.deepEqual(snapshot.runs.map(r=>r.cost),[3,2])
  assert.match(snapshot.requirements[0].executionSummary.state,/费用已达上限/)
})

test('暂停后迟到交付被拒，须核清隔离再交回，旧执行权与回执不能恢复控制',async t=>{
  const {act,take,dev,api,deliver,view}=await setup(t)
  await act('requirement.create',{...input,autonomy})
  const d=await take(dev,'develop')
  const pause=await act('automation.pause',{...ref(d.run),reason:'核对进程'})
  await deliver(dev,d,sha('b'),403)
  assert.equal(await take(api,'develop'),null)
  const requeue={...ref(pause),checked:true,reason:'交回队列'}
  await act('automation.requeue',requeue,undefined,409)
  await act('automation.requeue',{...requeue,evidence:'原进程已退出，原工作区隔离'})
  const replacement=await take(api,'develop')
  assert.equal(replacement.item.id,d.item.id)
  assert.notEqual(replacement.run.id,d.run.id)
  await act('automation.renew',ticket(d),dev.headers,403)
  assert.equal((await view()).data.runs.filter(r=>r.state==='运行中').length,1)
})

test('MCP、CLI 共用入口和 HTTP 按同一执行档案只读预检，缺浏览器、错仓、错端给出不同原因',async t=>{
  const {act,dev,qa,view,take,deliver}=await setup(t)
  await act('requirement.create',{...input,autonomy})
  const before=await view()
  const client=connector(dev.config),session=await connect(dev.config)
  t.after(()=>session.close())
  for(const [extra,reason] of [[{ends:['API']},/涉及端/],[{repository:'wrong'},/仓库/],[{},/^$/]]){
    const inspection={workspace:'inspect',actions:['develop'],profile:profile(dev,extra)}
    const byHttp=await act('automation.inspect',inspection,dev.headers)
    assert.match(byHttp.items[0].reason,reason)
    assert.equal(byHttp.items[0].claimable,!byHttp.items[0].reason)
    assert.deepEqual(await callTool(client,'list_tasks',{inspection}),byHttp)
    assert.deepEqual(await session.call('list_tasks',{inspection}),byHttp)
  }
  assert.equal((await view()).revision,before.revision)
  assert.equal((await view()).data.runs.length,0)
  const d=await take(dev,'develop')
  await deliver(dev,d)
  const result=await act('automation.inspect',{workspace:'inspect',actions:['verify'],profile:profile(qa,{browser:false})},qa.headers)
  assert.match(result.items[0].reason,/浏览器/)
  assert.equal(await take(qa,'verify',{browser:false}),null)
})

test('代码协助仅关联对方已领的独立任务，拒绝循环，交回后原开发端继承已验证提交；冲突由协调端明确拒绝',async t=>{
  const {dev,api,plan,qa,take,act,view,execute,deliver,check}=await setup(t)
  await act('requirement.create',{...input,ends:['Web','API'],autonomy})
  const p=await take(plan,'plan')
  await execute(plan,p,'plan',{revision:p.item.revision,tasks:[{key:'ui',end:'Web',title:'页面',criteria:['可筛选']},{key:'data',end:'API',title:'数据',criteria:['不越权']}]})
  const a=await take(dev,'develop',{ends:['Web']}),b=await take(api,'develop',{ends:['API']})
  const reload=await act('automation.context',{id:a.run.id,workId:a.item.id,lease:a.lease},dev.headers)
  assert.equal(reload.context.contentId,a.context.contentId)
  assert.deepEqual(reload.context.assistanceTargets,[{id:b.item.id,owner:api.agent.name,end:'API'}])
  const request={...ref(a.item),kind:'change',helper:api.agent.name,reason:'筛选接口'}
  await execute(dev,a,'task.assist',request,400)
  await execute(dev,a,'task.assist',{...request,supportTask:b.item.id})
  assert.equal(await take(api,'develop'),null)
  await execute(api,b,'task.assist',{...ref(b.item),kind:'change',helper:dev.agent.name,reason:'反向等待',supportTask:a.item.id},400)
  await deliver(api,b,sha('c'))
  assert.equal(await take(api,'develop'),null)
  await check(await take(qa,'verify'),['不越权'])
  const reply=await take(api,'develop')
  await execute(api,reply,'task.resume',{...ref(reply.item),reason:'筛选接口已验'})
  const resumed=await take(dev,'develop')
  assert.deepEqual(resumed.context.workflow.previous,[sha('c')])
  assert.ok(resumed.context.workflow.assistance[0].receivedAt)
  await execute(dev,resumed,'task.assist',{...ref(resumed.item),kind:'conflict',helper:plan.agent.name,reason:'核对接口冲突'})
  const conflict=await take(plan,'plan')
  assert.equal(conflict.run.step,'assist')
  await execute(plan,conflict,'task.resume',{...ref(conflict.item),declined:true,reason:'请按已有接口执行'})
  const final=await take(dev,'develop')
  assert.equal(final.context.workflow.assistance.at(-1).declined,true)
  assert.equal((await view()).data.requirements[0].tasks.length,2)
})

test('独立复验与登记缺陷原子提交，越权或条款不符不写入，重复操作只生成一条阻塞记录',async t=>{
  const {act,view,command,grant,dev,qa,take,deliver}=await setup(t)
  const testOnly=await grant('仅复验',['verify'])
  await act('requirement.create',{...input,autonomy})
  await deliver(dev,await take(dev,'develop'))
  const trial=await take(testOnly,'verify')
  const result={...ref(trial.item),build:trial.item.build,round:trial.item.round,pass:false,criteria:['可筛选'],evidence:'选择范围外数据',
    defect:{title:'筛选范围错误',desc:'选择单项时仍显示全部',expect:'仅显示所选项'}}
  const verify=(job,payload)=>({...ticket(job),command:'task.verify',payload})
  await act('automation.execute',verify(trial,result),testOnly.headers,403)
  assert.equal((await view()).data.bugs.length,0)
  await act('automation.execute',verify(trial,{...result,defect:undefined,pass:true}),testOnly.headers)
  const review=await take(qa,'verify')
  const payload={...result,...ref(review.item),criteria:['不越权']}
  await act('automation.execute',verify(review,{...payload,criteria:['未约定']}),qa.headers,400)
  assert.equal((await view()).data.bugs.length,0)
  const key=randomUUID()
  const submit=()=>command('automation.execute',verify(review,payload),qa.headers,200,key)
  const answer=await submit()
  assert.deepEqual((await submit()).result,answer.result)
  const {requirements,bugs}= (await view()).data
  assert.equal(requirements[0].tasks[0].state,'待返工')
  assert.equal(bugs.length,1)
  assert.equal(bugs[0].id,answer.result.result.defect.id)
  assert.equal(bugs[0].block,true)
  assert.equal(bugs[0].reportedBuild,review.item.build)
  assert.equal(await take(dev,'develop'),null)
})

test('真人和两个不同受托执行端同时争领同一单端需求，仅一个获得工作且不生成重复子项',async t=>{
  const {act,dev,api,view,take,base,url,newUser}=await setup(t)
  const person=await newUser('awf-human','许工','dev')
  const r=await act('requirement.create',{...input,autonomy})
  const human=async()=>{
    const response=await fetch(url+'/api'+base+'/commands',{method:'POST',headers:{...person,'content-type':'application/json'},
      body:JSON.stringify({type:'requirement.claim',payload:ref(r),operationId:randomUUID()})})
    assert.ok([200,409].includes(response.status),String(response.status))
    await response.json()
    return response.ok
  }
  const [a,b,h]=await Promise.all([take(dev,'develop'),take(api,'develop'),human()])
  assert.equal([a,b,h].filter(Boolean).length,1)
  const {requirements,runs}=(await view()).data
  assert.equal(requirements[0].tasks.length,h?0:1)
  assert.equal(runs.length,h?0:1)
  assert.equal(requirements[0].owner,h?'许工':a?dev.agent.name:api.agent.name)
})

test('自主单的局部产品分歧释放执行槽，无关端仍交付，答复后仅恢复对应等待并读到决定原文',async t=>{
  const {act,plan,dev,api,take,execute,deliver,view}=await setup(t)
  const parent=await act('requirement.create',{...input,ends:['Web','API'],autonomy})
  const p=await take(plan,'plan')
  await execute(plan,p,'plan',{revision:p.item.revision,tasks:[{key:'ui',end:'Web',title:'页面',criteria:['可筛选']},{key:'data',end:'API',title:'数据',criteria:['不越权']}]})
  const a=await take(dev,'develop',{ends:['Web']}),b=await take(api,'develop',{ends:['API']})
  const query=await execute(dev,a,'decision.create',{req:parent.id,revision:(await view()).data.requirements[0].revision,task:a.item.id,title:'空值行为',options:['空白','隐藏']})
  assert.notEqual(query.run.state,'运行中')
  assert.equal(await take(dev,'develop'),null)
  await deliver(api,b,sha('c'))
  await act('decision.resolve',{...ref(query.result),answer:'隐藏'})
  const lease=await take(dev,'develop')
  assert.equal(lease.item.id,a.item.id)
  assert.equal(lease.context.decisions[0].answer,'隐藏')
  assert.notEqual(lease.run.id,a.run.id)
  await deliver(dev,lease)
})
