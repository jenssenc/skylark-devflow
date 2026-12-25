import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, ref, ticket } from './fixture.mjs'
import { connect } from '../connector/session.ts'
import { canHandoff, matched, normalize, queue, totals } from '../src/work/model.ts'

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

test('工作项 PG · 设计样例的看板、列表、未读和池与正式投影一致，拒绝交回样例身份', local, async t => {
  const {view,act,command,pm} = await scenario(t,{sample:true})
  const {user,data,revision} = await view()
  const rows = normalize(data.requirements,user)
  const version = rows.find(r=>r.id==='PM-84').version
  const scheduled = rows.filter(r=>r.version===version && r.state==='已排期')
  for (const kind of ['human','agent']) {
    const examples = data.members.filter(m=>m.kind===kind && m.example)
    const example = scheduled.flatMap(r=>r.tasks).find(t=>t.state==='进行中' && examples.some(m=>m.name===t.owner))
    assert.ok(example,kind)
    const parent = scheduled.find(r=>r.tasks.includes(example))
    assert.equal(canHandoff(data,user,parent,example),false)
    const denied=await command('task.handoff',releaseAssignment(example),pm,409)
    assert.match(denied.error,/演示身份/)
  }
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

test('工作项 PG · R15 双方并发解除同一重叠，重试无重复，更新占用后重新协商', local, async t => {
  const f = await scenario(t)
  const {act,command,newUser,view} = f
  const {scopeConflicts} = await import('../src/work/scopes.ts')
  const dev = await newUser('scope-web','范围甲','dev'), peer = await newUser('scope-api','范围乙','dev')
  const v = await act('version.create',{name:'2.0',date:'2030-02-01'})
  async function start(title,headers,worktree) {
    const r=await act('requirement.create',{title,version:v.name})
    const task=await act('task.create',{req:r.id,revision:r.revision,title,end:'前端',resources:['规则/有效列']})
    return act('task.claim',{...ref(task),worktree,resources:[title]},headers)
  }
  const a=await start('列名',dev,'fields'), b=await start('列位置',peer,'Fields')
  const rows=async()=>{
    const s=await view(), reqs=s.data.requirements
    const [left,right]=[a,b].map(item=>reqs.flatMap(r=>r.tasks).find(x=>x.id===item.id))
    const match=scopeConflicts(reqs,left)[0]
    return {left,right,match,revision:s.revision}
  }
  const pair=(task,other,state='已解除')=>({...ref(task),peer:other.id,peerRevision:other.revision,state,reason:'甲改列名，乙改顺序'})
  await act('task.negotiate',pair(a,b,'协商中'),dev)
  const before=await rows()
  assert.equal(before.match.agreement.state,'协商中')
  const replies=await race(f,[{headers:dev,type:'task.negotiate',payload:pair(before.left,before.right)},
    {headers:peer,type:'task.negotiate',payload:pair(before.right,before.left)}])
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
  const ok=replies.find(r=>r.status===200)
  assert.deepEqual(await command(ok.type,ok.payload,ok.headers,200,ok.operationId),ok.json)
  const done=await rows()
  assert.equal(done.revision,before.revision+1)
  assert.equal(done.match.agreement.state,'已解除')
  assert.equal(done.left.negotiations.length,2); assert.deepEqual(done.left.negotiations,done.right.negotiations)
  assert.deepEqual(done.left.negotiations[1].common.map(x=>x.toLowerCase()).sort(),['工作树/fields','规则/有效列'].sort())
  const stillOld=pair(done.left,done.right)
  await act('task.resources',{...ref(done.right),worktree:'field-order',reason:'拆出工作树'},peer)
  await command('task.negotiate',stillOld,dev,409)
  const changed=await rows()
  assert.deepEqual(changed.match.common,['规则/有效列']); assert.equal(changed.match.agreement,undefined)
  assert.equal(changed.right.resourceHistory.at(-1).by,'范围乙')
  await act('task.negotiate',pair(changed.left,changed.right),dev)
  const renewed=await rows()
  assert.deepEqual(renewed.match.agreement.common,['规则/有效列'])
  await act('task.resources',{...ref(renewed.left),worktree:'',resources:[],resourceUntil:'',reason:'开发完成，释放占用'},dev)
  const cleared=await rows()
  assert.equal(cleared.match,undefined); assert.equal(cleared.left.negotiations.length,3)
  assert.equal(cleared.left.owner,a.owner); assert.equal(cleared.right.owner,b.owner)
})

test('工作项 PG · R08 排期状态与 R11 到期只读、R17 逐项复验和发布检查共用交付证据', local, async t => {
  const {act,command,pm,newUser,view}=await scenario(t)
  const dev=await newUser('basis-dev','接口开发','dev'), qa=await newUser('basis-qa','复验者','qa')
  const draft=await act('version.create',{name:'3.0',state:'草拟',date:'2030-03-01',note:'核对可见范围'})
  const pool=await act('requirement.create',{title:'导出范围',criteria:['筛选','列序']})
  const schedule={...ref(pool),version:draft.name}
  await command('requirement.schedule',schedule,pm,409)
  await command('requirement.create',{title:'提前创建',version:draft.name},pm,409)
  const open=await act('version.transition',{...ref(draft),state:'进行中'})
  const release=await act('version.transition',{...ref(open),state:'待发布'})
  const v=await act('version.confirm',{...ref(release),noteRevision:release.noteRevision})
  const req=await act('requirement.schedule',schedule)
  const work=await act('task.create',{req:req.id,revision:req.revision,title:'当前筛选和列位置',owner:'接口开发',end:'前端'})
  const parent=async()=>(await view()).data.requirements[0]
  const gate=()=>act('version.check',{id:v.id})
  const accept=async()=>act('requirement.accept',ref(await parent()))
  const build={build:'export-8',round:1}
  const check=task=>act('task.verify',{...ref(task),...build,pass:true,evidence:'独立核对导出文件'},qa)
  const submitted=await act('task.deliver',{...ref(work),build:build.build,code:'c-8',evidence:'本地核对',preview:'https://example.invalid/export',
    expiresAt:'2001-01-01T00:00:00Z',api:'columns-v1',schema:'v1',environment:'browser',basis:[{criterion:'筛选',api:'filter-v1'}]},dev)
  const verified=await check(submitted)
  await accept()
  const firstGate=await gate(); assert.equal(firstGate.ready,true)
  const before=(await view()).revision
  const expired=await command('task.feedback',{...ref(verified),...build,path:'导出',device:'390×844',reason:'晚到',criterion:'筛选'},pm,409)
  assert.equal(expired.code,'PREVIEW_EXPIRED'); assert.equal((await view()).revision,before)
  const modify={...ref(verified),...build,kind:'api',from:'filter-v1',to:'filter-v2',reason:'字段映射已调整'}
  const scoped=await act('task.changeBasis',modify,qa)
  assert.deepEqual(scoped.needsReview,['筛选']); assert.equal((await parent()).acceptance,undefined)
  assert.deepEqual((await gate()).checks.find(c=>c.key==='evidence').ids,[work.id])
  await command('task.verify',{...ref(scoped),...build,criteria:['列序'],pass:true,evidence:'错选条款'},qa,400)
  const rechecked=await check(scoped)
  await accept(); assert.equal((await gate()).ready,true)
  const changed=await act('task.changeBasis',{...ref(rechecked),...build,kind:'schema',from:'',to:'v2',reason:'未知波及范围'})
  assert.equal(changed.pendingImpact.to,'v2')
  await command('task.verify',{...ref(changed),...build,pass:true,evidence:'缺少人工依据'},qa,409)
  await command('version.release',{...ref(v),build:'release-8'},pm,409)
  const review={...ref(changed),...build,criteria:['列序'],reason:'只有导出字段的顺序改变'}
  const approved=await act('task.reviewImpact',review,pm,200,'manual-impact')
  assert.deepEqual(approved,await act('task.reviewImpact',review,pm,200,'manual-impact'))
  assert.deepEqual(approved.needsReview,['列序']); assert.equal((await gate()).ready,false)
  await check(approved); await accept()
  const final=await gate(); assert.equal(final.ready,true)
  await command('version.release',{...ref(v),build:'release-8',scopeRevision:firstGate.scopeRevision},pm,409)
  const record=await act('version.release',{...ref(v),build:'release-8',scopeRevision:final.scopeRevision,rollbackChecked:true,published:true})
  const d=record.details[0].tasks[0].delivery
  assert.deepEqual(d.checks.map(c=>c.criteria),[['筛选','列序'],['筛选'],['列序']])
  assert.equal(d.checks[0].basis[0].api,'filter-v1'); assert.equal(d.checks[1].basis[0].api,'filter-v2')
  assert.equal(d.checks[2].basis[0].schema,'v2'); assert.equal(d.changes.length,3)
  assert.equal((await parent()).acceptances.length,3)
  await command('requirement.create',{title:'重复进版',version:v.name},pm,409)
  const latest=(await view()).data.versions[0]
  await act('version.transition',{...ref(latest),state:'复盘'})
  await command('requirement.create',{title:'复盘进版',version:v.name},pm,409)
})

test('工作项 PG · R14 真人交接幂等，独立 MCP 进程读取同编号跟进资料、接续提交，保留失败轮次',local,async t=>{
  const {act,pm,view,command,newUser,grant}=await scenario(t)
  const dev=await newUser('human-dev','原开发','dev'), qa=await newUser('independent-qa','独立验证人','qa')
  const coder=await grant('接续开发端',['develop']), tester=await grant('验证端',['verify'])
  const v=await act('version.create',{name:'2.3.4',date:'2030-05-01'})
  const r=await act('requirement.create',{title:'字段权限',version:v.name})
  const first=await act('task.create',{req:r.id,revision:r.revision,end:'网页',title:'隐藏列不导出',criteria:['隐藏列']})
  const claimed=await act('task.claim',{...ref(first),worktree:'column-web',resources:['组件/导出']},dev)
  const sent=await act('task.deliver',{...ref(claimed),code:'old',build:'candidate-1',evidence:'可见列手测'},dev)
  const rejected=await act('task.verify',{...ref(sent),pass:false,evidence:'隐藏列仍可导出'},qa)
  await act('automation.policy',{id:'default',mode:'auto',revision:0})
  const client=await connect(coder.config)
  try {
    assert.equal(await client.write('claim_next',{}),null)
    const data={...ref(rejected),checked:true,reason:'更换执行主体',summary:'导出顺序已完成，权限待补',next:'只读取授权后的列',evidence:'复验单 2',risk:'空表场景'}
    await command('task.handoff',data,qa,403)
    await command('task.handoff',{...data,checked:false},pm,400)
    await command('task.handoff',data,coder.headers,403)
    const before=await view()
    const results=await Promise.all([1,2].map(()=>command('task.handoff',data,dev,200,'return-to-pool')))
    assert.deepEqual(results[0],results[1])
    await command('task.handoff',data,pm,409)
    const shared=await view(), row=shared.data.requirements[0].tasks[0]
    assert.equal(shared.revision,before.revision+1);assert.equal(row.owner,'');assert.equal(row.state,'待领取')
    assert.equal(shared.data.runs.length,0);assert.equal(shared.data.handoffs.length,1)
    assert.equal(shared.data.events.filter(e=>e.type==='task.handoff'&&e.subject===first.id).length,1)
    const previous=shared.data.handoffs[0]
    assert.equal(previous.workRevision,row.revision);assert.equal(previous.round,1);assert.equal(previous.previousOwner,'原开发')
    assert.deepEqual((await view(tester.headers)).data.handoffs,[])
    const details=await client.call('get_work',{kind:'task',id:first.id})
    assert.equal(details.handoffs.length,1);assert.equal(details.item.id,first.id)
    const h=details.handoffs[0]
    for(const key of ['summary','next','reason','evidence','risk']) assert.equal(h[key],data[key])
    assert.equal(h.by,'原开发');assert.equal(h.action,'develop');assert.equal(h.workId,first.id)
    const next=await client.write('claim_next',{workspace:'new-columns',resources:['规则/隐藏列']})
    assert.equal(next.item.id,first.id);assert.equal(next.item.owner,coder.agent.name)
    assert.equal(next.item.worktree,'new-columns');assert.deepEqual(next.item.resources,['规则/隐藏列'])
    assert.equal(next.item.resourceHistory,undefined)
    await command('task.handoff',{...data,...ref(next.item)},pm,409)
    await command('task.deliver',{...ref(row),code:'late',evidence:'迟到提交'},dev,409)
    await client.write('submit_delivery',{...ticket(next),payload:{...ref(next.item),code:'current',build:'candidate-2',
      evidence:'已过滤隐藏列',api:'导出-v2',schema:'可见列快照',environment:'网页'}})
    const updated=(await view()).data.requirements[0].tasks[0]
    assert.equal(updated.rounds[0].by,'原开发'); assert.equal(updated.rounds[0].pass,false)
    assert.equal(updated.rounds[1].by,'接续开发端');assert.equal(updated.rounds[1].basis[0].api,'导出-v2')
    await act('task.verify',{...ref(updated),round:2,build:'candidate-2',pass:true,evidence:'隐藏列用例通过'},qa)
    const ready=(await view()).data.requirements[0]
    assert.equal(ready.tasks.length,1); assert.equal(ready.tasks[0].id,first.id)
    assert.equal((await act('requirement.accept',ref(ready))).stage,'已验收')
  } finally {await client.close()}
})

const releaseAssignment = task => ({...ref(task),checked:true,reason:'原负责人已停止参与',summary:'核对完成，保留已有资料',
  next:'继续核对导出字段',evidence:'交接单-4',risk:'列顺序'})

function handoffShown({data,user}) {
  const req=data.requirements[0]
  return canHandoff(data,user,req,req.tasks[0])
}

async function reservation(t) {
  const f=await scenario(t)
  const manager=await f.newUser('work-manager','排期负责人','pm')
  const dev=await f.newUser('work-developer','预留研发','dev')
  const replacement=await f.grant('后续开发端',['develop'])
  const v=await f.act('version.create',{name:'2.3.5',date:'2030-05-02'})
  const r=await f.act('requirement.create',{title:'导出权限跟进',version:v.name})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const reserve=owner=>f.act('task.create',{req:r.id,revision:r.revision,title:'核对导出字段',end:'前端',owner,worktree:'reserved'},manager)
  return {...f,manager,dev,replacement,reserve}
}

test('工作项 PG · 预指派后首次领取前撤权，PM 核对后解除，替补通过 MCP 领取原编号并提交',local,async t=>{
  const {manager,dev,replacement,reserve,pm,base,call,grant,view,command}=await reservation(t)
  const original=await grant('原预指派端',['develop'])
  const assigned=await reserve(original.agent.name)
  await call(base+'/agents/'+original.agent.id,undefined,pm,200,'DELETE')
  const before=await view()
  assert.equal(assigned.state,'待领取');assert.deepEqual(before.data.runs,[])
  assert.ok(before.data.agents.find(a=>a.id===original.agent.id).revokedAt)
  assert.equal(handoffShown(before),true);assert.equal(handoffShown(await view(manager)),true)
  assert.equal(handoffShown(await view(dev)),false)
  const client=await connect(replacement.config)
  try {
    assert.equal(await client.write('claim_next',{}),null)
    const release=releaseAssignment(assigned)
    await command('task.handoff',release,dev,403)
    await command('task.handoff',release,replacement.headers,403)
    const results=await Promise.all([1,2].map(()=>command('task.handoff',release,manager,200,'unlock-reservation')))
    assert.deepEqual(results[0],results[1]);assert.equal(results[0].result.owner,'')
    await command('task.handoff',release,pm,409)
    const after=await view(), row=after.data.requirements[0].tasks[0]
    assert.equal(handoffShown(after),false)
    assert.equal(after.revision,before.revision+1);assert.equal(row.revision,assigned.revision+1)
    assert.equal(row.state,'待领取');assert.equal(row.worktree,'');assert.equal(row.assignedTo,original.agent.name)
    assert.equal(row.assignedToId,original.agent.id);assert.deepEqual(after.data.runs,[])
    assert.equal(after.data.handoffs.length,1);assert.equal(after.data.handoffs[0].fromOwnerId,original.agent.id)
    assert.equal(after.data.handoffs[0].byId,(await view(manager)).user.id);assert.equal(after.data.handoffs[0].round,0)
    assert.equal(after.data.handoffs[0].runId,'');assert.equal(after.data.handoffs[0].workId,assigned.id)
    assert.equal(after.data.events.filter(e=>e.type==='task.handoff'&&e.subject===assigned.id).length,1)
    const visible=await client.call('get_work',{id:assigned.id,kind:'task'})
    assert.equal(visible.handoffs[0].evidence,release.evidence)
    const next=await client.write('claim_next',{workspace:'replacement'})
    assert.equal(next.item.id,assigned.id);assert.equal(next.item.owner,replacement.agent.name)
    await client.write('submit_delivery',{...ticket(next),payload:{...ref(next.item),code:'columns-02',evidence:'权限回归通过'}})
    const delivered=(await view()).data
    assert.equal(delivered.runs.length,1);assert.equal(delivered.requirements[0].tasks[0].state,'待联调')
    assert.equal(delivered.requirements[0].tasks[0].rounds[0].byId,replacement.agent.id)
  } finally {await client.close()}
})

test('工作项 PG · 真人在办不可移出，完成后移出又被退回时依据原交付身份交回并接续',local,async t=>{
  const {act,manager,dev,replacement,reserve,pm,base,call,view}=await reservation(t)
  const original=(await view(dev)).user
  const task=await reserve(original.name)
  const remove={id:original.id,action:'remove',previous:'dev'}
  assert.equal((await call(base+'/access',remove,pm,409)).json.code,'HANDOFF_REQUIRED')
  const delivered=await act('task.deliver',{...ref(task),code:'columns-01',evidence:'原导出结果',preview:'https://example.invalid/columns'},dev)
  const complete=await act('task.verify',{...ref(delivered),pass:true,evidence:'首轮通过'})
  await call(base+'/access',remove,pm)
  assert.ok(!(await view()).data.members.some(m=>m.id===original.id))
  const rework=await act('task.feedback',{...ref(complete),round:1,code:delivered.code,build:delivered.build,path:'列表',
    reason:'窄屏列名截断',criterion:'整体复核',device:'390x844'},manager)
  assert.equal(rework.state,'待返工');assert.equal(rework.owner,original.name)
  assert.equal(handoffShown(await view(manager)),true)
  assert.equal(await act('automation.next',{},replacement.headers),null)
  const released=await act('task.handoff',releaseAssignment(rework),manager)
  const receipt=(await view()).data.handoffs[0]
  assert.equal(receipt.fromOwnerId,original.id);assert.equal(receipt.round,1);assert.equal(receipt.byId,(await view(manager)).user.id)
  assert.equal(released.state,'待领取');assert.equal(released.owner,'');assert.deepEqual(released.rounds,rework.rounds)
  const next=await act('automation.next',{},replacement.headers)
  assert.equal(next.item.id,task.id);assert.equal(next.item.owner,replacement.agent.name)
  await act('automation.execute',{...ticket(next),command:'task.deliver',payload:{...ref(next.item),code:'columns-02',evidence:'列名已换行'}},replacement.headers)
  const latest=(await view()).data.requirements[0].tasks[0]
  assert.deepEqual(latest.rounds[0],rework.rounds[0]);assert.equal(latest.rounds[1].byId,replacement.agent.id)
})


test('工作项 PG · 委托真实到期，原端失效，admin 解除预指派后第二端可自动领取',local,async t=>{
  const {act,call,pm,base,reserve,view,replacement}=await reservation(t)
  const expiresAt=new Date(Date.now()+3000).toISOString()
  const {agent,token}=(await call(base+'/agents',{name:'短时开发端',expiresAt,capabilities:['develop']},pm)).json
  const assigned=await reserve(agent.name)
  assert.equal(assigned.state,'待领取')
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(expiresAt)-Date.now()+20)))
  await call(base,undefined,{authorization:'Bearer '+token},401)
  assert.equal(await act('automation.next',{},replacement.headers),null)
  const before=await view()
  assert.deepEqual(before.data.runs,[]);assert.ok(!before.data.agents.find(a=>a.id===agent.id).revokedAt)
  assert.equal(handoffShown(before),true)
  const released=await act('task.handoff',releaseAssignment(assigned),pm)
  assert.equal(released.owner,'');assert.equal(released.id,assigned.id)
  const next=await act('automation.next',{},replacement.headers)
  assert.equal(next.item.id,assigned.id);assert.equal(next.item.owner,replacement.agent.name)
  const after=await view()
  assert.equal(after.data.handoffs[0].fromOwnerId,agent.id);assert.equal(after.data.runs.length,1)
})

test('工作项 PG · 历史预指派缺少成员和 assignedToId，按已撤权的 agents 记录核对',local,async t=>{
  const {act,call,pm,base,manager,grant,reserve,view,db,project,replacement}=await reservation(t)
  const original=await grant('曾获授权开发端',['develop'])
  const assigned=await reserve(original.agent.name)
  await call(base+'/agents/'+original.agent.id,undefined,pm,200,'DELETE')
  // Isolate a legacy JSONB shape in this fixture. Normal revocation currently
  // retains the public member. Never modify another project or its membership.
  const {rows:[{state}]}=await db.query('SELECT state FROM df_project WHERE id=$1',[project])
  state.members=state.members.filter(m=>m.id!==original.agent.id)
  delete state.requirements[0].tasks[0].assignedToId
  await db.query('UPDATE df_project SET state=$1 WHERE id=$2',[state,project])
  assert.equal(handoffShown(await view(manager)),true)
  assert.equal(await act('automation.next',{},replacement.headers),null)
  const unassigned=await act('task.handoff',releaseAssignment(assigned),manager)
  assert.equal(unassigned.owner,'');assert.equal(unassigned.state,'待领取')
  const receipt=(await view()).data.handoffs[0]
  assert.equal(receipt.fromOwnerId,original.agent.id);assert.equal(receipt.fromOwner,original.agent.name)
  assert.equal((await act('automation.next',{},replacement.headers)).item.id,assigned.id)
})

test('工作项 PG · 解除预指派与首次领取并发只生效一次，领取后撤权不能借预指派交回',local,async t=>{
  const f=await reservation(t)
  const {manager,grant,pm,base,act,command,call,reserve,view}=f
  const original=await grant('并发申请端',['develop'])
  const assigned=await reserve(original.agent.name)
  const results=await race(f,[
    {name:'释放',type:'task.handoff',payload:releaseAssignment(assigned),headers:manager},
    {name:'领取',type:'automation.claim',payload:{...ref(assigned),kind:'task'},headers:original.headers},
  ])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const after=await view(), released=results[0].status===200
  const current=after.data.requirements[0].tasks[0]
  assert.equal(after.data.handoffs.length,Number(released));assert.equal(after.data.runs.length,Number(!released))
  assert.equal(current.revision,assigned.revision+1);assert.equal(current.owner,released?'':original.agent.name)
  if(released) await act('automation.claim',{...ref(current),kind:'task'},original.headers)
  const held=(await view()).data.requirements[0].tasks[0]
  await command('task.handoff',releaseAssignment(held),manager,409)
  await call(base+'/agents/'+original.agent.id,undefined,pm,200,'DELETE')
  const frozen=await view()
  assert.equal(handoffShown(frozen),false)
  assert.equal(frozen.data.runs.length,1);assert.equal(frozen.data.runs[0].state,'已撤销')
  assert.equal((await command('task.handoff',releaseAssignment(frozen.data.requirements[0].tasks[0]),pm,409)).code,'RUN_REVIEW_REQUIRED')
  assert.deepEqual((await view()).data.handoffs,frozen.data.handoffs)
  assert.equal((await view()).revision,frozen.revision)
})

test('工作项 PG · 停用裁决人及补证人后可转交、换人，同编号交接并从需求走到签收',local,async t=>{
  const {act,view,command,newUser,call,pm,base}=await scenario(t)
  const original=await newUser('original-dev','原研发','dev')
  const former=await newUser('former-pm','原裁决人','pm')
  const manager=await newUser('new-pm','接续产品','pm')
  const dev=await newUser('next-dev','接续研发','dev')
  const qa=await newUser('next-qa','独立测试','qa')
  const current=async()=>(await view()).data.requirements[0]
  const originalId=(await view(original)).user.id
  const v=await act('version.create',{name:'3.1.0',date:'2030-01-01'})
  const draft=await act('requirement.create',{title:'仅导出授权列',criteria:['检查文件表头']},original)
  const req=await act('requirement.schedule',{...ref(draft),version:v.name,owner:'原研发'},manager)
  const first=await act('task.create',{req:req.id,revision:req.revision,title:'下载文件',end:'网页',owner:'原研发'},manager)
  const d=await act('decision.create',{req:req.id,revision:(await current()).revision,task:first.id,title:'授权时点',options:['预览时','下载时']},original)
  const manage=(row,action,person,actor=manager,status=200)=>act('decision.manage',{...ref(row),action,person,reason:'核对权限',
    ...(action==='请补证'?{revisitAt:new Date(Date.now()+600000).toISOString()}:{})},actor,status)
  const assigned=await manage(d,'转交','原裁决人')
  await manage(assigned,'转交','接续产品',manager,403)
  const pending=await manage(assigned,'请补证','原研发',former)
  const users=(await call('/admin',undefined,pm)).json.users
  for(const name of ['原研发','原裁决人'])await call('/admin',{action:'account',change:'disable',...ref(users.find(u=>u.name===name))},pm)
  await call(base,undefined,original,401);await call(base,undefined,former,401)
  const before=await view()
  await manage(pending,'转交','原裁决人',pm,400)
  await command('decision.resolve',{...ref(pending),answer:'下载时'},manager,403)
  assert.equal((await view()).revision,before.revision)
  const reassigned=await manage(pending,'转交','接续产品')
  await command('decision.resolve',{...ref(reassigned),answer:'下载时'},manager,409)
  const restored=await manage(reassigned,'恢复裁决')
  await manage(restored,'请补证','原研发',manager,400)
  const newRequest=await manage(restored,'请补证','接续研发')
  await manage(newRequest,'提交补证',undefined,qa,403)
  const supplied=await manage(newRequest,'提交补证',undefined,dev)
  const decided=await act('decision.resolve',{...ref(supplied),answer:'下载时'},manager)
  assert.equal(decided.assignedName,'接续产品');assert.equal(decided.followups.length,6)
  assert.ok(!decided.notices.some(n=>n.actorId===originalId))
  const old=await current()
  assert.equal(old.owner,'原研发');assert.equal(old.tasks[0].owner,'原研发')
  await command('requirement.move',{...ref(old),stage:'受阻',owner:'原研发',reason:'等待换人'},manager,400)
  const hold=await act('requirement.move',{...ref(old),stage:'待发起人确认',reason:'确认新负责人'},manager)
  assert.equal(hold.hold.owner,'接续产品')
  const back=await act('requirement.move',{...ref(hold),stage:hold.hold.from},manager)
  const updated=await act('requirement.schedule',{...ref(back),version:v.name,owner:'接续研发'},manager)
  const released=await act('task.handoff',releaseAssignment(updated.tasks[0]),manager)
  assert.equal(released.id,first.id);assert.equal((await view()).data.handoffs[0].fromOwnerId,originalId)
  const claimed=await act('task.claim',ref(released),dev)
  await command('task.assist',{...ref(claimed),helper:'原研发',reason:'补充数据'},dev,400)
  const sent=await act('task.deliver',{...ref(claimed),code:'col-1',build:'b-1',evidence:'当前授权与文件列一致'},dev)
  await act('task.verify',{...ref(sent),pass:true,evidence:'撤权后旧文件不可下载'},qa)
  const accepted=await act('requirement.accept',ref(await current()),manager)
  assert.equal(accepted.stage,'已验收');assert.equal(accepted.tasks[0].id,first.id)
  assert.equal(accepted.tasks[0].rounds[0].tester,'独立测试')
})

test('工作项 PG · 自定义角色可以接受指派，权限收窄后仍可协作，交回后仅新负责人可交付',local,async t=>{
  const {act,command,view,newUser,project,call,pm,base}=await scenario(t)
  const admin=async (body,status=200)=>(await call('/admin',body,pm,status)).json
  async function restricted(username,name,role,permissions){
    const headers=await newUser(username,name,role)
    const {user}=await view(headers)
    const profile={action:'profile',name:name+'职责',base:role,permissions}
    const {id}=await admin(profile)
    await admin({action:'access',projectId:project,id:user.id,previous:{role,profileId:null},next:{role,profileId:id,profileRevision:1}})
    return {headers,change:(permissions,status)=>admin({...profile,id,revision:1,permissions},status)}
  }
  const dev=await restricted('scope-dev','受限研发','dev',['develop'])
  const manager=await restricted('scope-pm','受限产品','pm',['plan'])
  const v=await act('version.create',{name:'2.3.0',date:'2030-05-01'})
  const companion=await act('requirement.create',{title:'直接指派',owner:'受限研发',version:v.name})
  assert.equal(companion.owner,'受限研发')
  const initial=await act('requirement.create',{title:'核对指派',version:v.name})
  const r=await act('requirement.schedule',{...ref(initial),version:v.name,owner:'受限研发'})
  assert.equal(r.owner,'受限研发')
  await command('requirement.move',{...ref(r),stage:'受阻',owner:'受限研发',reason:'核对'},pm,400)
  const create={req:r.id,revision:r.revision,title:'检查列序',end:'界面',owner:'受限研发'}
  const receipt=randomUUID()
  const task=await act('task.create',create,manager.headers,200,receipt)
  const current=async()=>(await view()).data.requirements[0]
  const ask=async()=>act('decision.create',{req:r.id,revision:(await current()).revision,title:'列序',options:['保留','变更']})
  const d=await ask()
  await command('decision.manage',{...ref(d),action:'转交',person:'受限产品',reason:'核对'},pm,400)
  await command('decision.resolve',{...ref(d),answer:'保留'},manager.headers,403)
  await act('decision.resolve',{...ref(d),answer:'保留'})
  await dev.change([])
  const parent=await current()
  assert.equal(parent.tasks[0].owner,'受限研发')
  const assigned=await act('task.create',{...create,req:companion.id,title:'核对空值',revision:companion.revision},pm)
  assert.equal(assigned.owner,'受限研发')
  await command('task.deliver',{...ref(task),code:'stale',evidence:'未受指派'},manager.headers,403)
  const released=await act('task.handoff',releaseAssignment(task),manager.headers)
  const {headers:replacement,change}=await restricted('scope-next','替补','dev',['discuss','develop','verify'])
  const claimed=await act('task.claim',ref(released),replacement)
  await command('task.deliver',{...ref(claimed),code:'stale',evidence:'已交回'},dev.headers,403)
  await command('task.assist',{...ref(claimed),helper:'受限研发',reason:'权限已撤回'},replacement,400)
  const sent=await act('task.deliver',{...ref(claimed),code:'v2',evidence:'核对通过'},replacement)
  await command('requirement.move',{...ref(await current()),stage:'待测试'},manager.headers,403)
  const follow=await ask()
  const request={...ref(follow),action:'请补证',reason:'核对',revisitAt:new Date(Date.now()+600000).toISOString()}
  await command('decision.manage',{...request,person:'受限研发'},pm,400)
  const requested=await act('decision.manage',{...request,person:'替补'})
  assert.equal((await change(['develop','verify'],409)).code,'DECISION_REQUIRED')
  const supplied=await act('decision.manage',{...ref(requested),action:'提交补证',reason:'已按当前授权核对'},replacement)
  await command('task.integrate',ref(sent),replacement,409)
  const operation=base+'/operations/'+receipt
  assert.equal((await call(operation,undefined,manager.headers)).json.result.id,task.id)
  await manager.change(['decide','verify'])
  assert.equal((await call(operation,undefined,manager.headers,403)).json.code,'RECEIPT_EXPIRED')
  const transferred=await act('decision.manage',{...ref(supplied),action:'转交',person:'受限产品',reason:'已有权限'})
  assert.equal((await act('decision.resolve',{...ref(transferred),answer:'保留'},manager.headers)).state,'已解决')
  const testable=await act('task.integrate',ref(sent),replacement)
  const evidence={...ref(testable),pass:true,evidence:'测试结论'}
  await command('task.verify',evidence,replacement,403)
  await command('task.verify',evidence,manager.headers,403)
  const qa=await newUser('scope-qa','独立核验人','qa')
  const verified=await act('task.verify',evidence,qa)
  await command('requirement.accept',ref(await current()),manager.headers,403)
  await command('task.feedback',{...ref(verified),reason:'无退回权限'},manager.headers,403)
  const build={build:verified.build,round:verified.round}
  const changed=await act('task.changeBasis',{...ref(verified),...build,kind:'api',to:'v2',reason:'更新接口'},manager.headers)
  const reviewed=await act('task.reviewImpact',{...ref(changed),...build,criteria:['整体复核'],reason:'复核全部'},manager.headers)
  const again=await act('task.verify',{...evidence,...ref(reviewed)},qa)
  const invalidated=await act('task.invalidate',{...ref(again),reason:'核对发布版本'},manager.headers)
  await command('requirement.accept',ref(await current()),pm,409)
  await act('task.verify',{...evidence,...ref(invalidated)},qa)
  const accepted=await act('requirement.accept',ref(await current()))
  assert.equal(accepted.acceptance.tasks[0].tester,'独立核验人')
  assert.equal(accepted.tasks[0].rounds[0].checks.length,3)
})

test('协作提效 PG · 批量拆分重试、精确等待与受托执行端续领',local,async t=>{
  const {act,command,view,grant,pm}=await scenario(t)
  const a=await grant('测试开发端',['develop'])
  await act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await act('version.create',{name:'1.0',date:'2030-01-01'})
  const r=await act('requirement.create',{title:'筛选导出',version:v.name})
  const payload={req:r.id,revision:r.revision,key:'split',items:[{end:'后端',title:'查询'},{end:'前端',title:'列选择'}]}
  const op=randomUUID()
  const first=await command('task.create',payload,pm,200,op)
  assert.deepEqual(await command('task.create',payload,pm,200,op),first)
  const current=async()=>(await view()).data.requirements[0]
  const [api,ui]=(await current()).tasks
  assert.deepEqual(first.result.createdIds,[api.id,ui.id])
  const ask=async fields=>act('decision.create',{req:r.id,revision:(await current()).revision,title:'需要选列吗',...fields})
  await ask({informational:true})
  const local=await ask({tasks:[ui.id]})
  await command('automation.claim',{kind:'task',...ref((await current()).tasks[1])},a.headers,409)
  const answer=await act('decision.resolve',{...ref(local),answer:'保留列选择'})
  assert.deepEqual(answer.ready,[ui.id])
  assert.equal((await current()).tasks[0].revision,api.revision)
  const result=await act('automation.claim',{kind:'task',...ref((await current()).tasks[1])},a.headers)
  assert.equal(result.run.workId,ui.id)
  const inbox=await view(a.headers)
  assert.equal(inbox.data.decisions.find(d=>d.id===local.id).answer,'保留列选择')
})
