import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref,ticket} from './fixture.mjs'

const source={title:'列表导出',desc:'保留当前授权列',criteria:['列序','隐藏列'],design:'https://example.org/design',baseline:'https://example.org/baseline'}
const proof={code:'source-2',build:'export-2',evidence:'列权限文件逐行核对'}
const reference=j=>({id:j.run.id,lease:j.lease,workId:j.item.id,snapshotId:j.context.snapshotId})
const report=j=>({...reference(j),revision:j.run.revision,workRevision:j.item.revision,...proof})
async function setup(t) {
  const f=await fixture(t)
  const {act,view}=f
  const v=await act('version.create',{name:'1.0.1',date:'2030-01-10'})
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const r=await act('requirement.create',{version:v.name,...source})
  const dev=await f.grant('交付端',['develop','fix'])
  const peer=await f.grant('独立执行端',['develop','verify'])
  const current=async()=>(await view()).data.requirements.find(x=>x.id===r.id)
  const add=async(title,fields={})=>act('task.create',{req:r.id,revision:(await current()).revision,title,desc:'按条款核对',end:'客户端',...fields})
  const claim=async(id,operationId=randomUUID())=>act('automation.claim',{kind:'task',...ref((await current()).tasks.find(x=>x.id===id))},dev.headers,200,operationId)
  const state=async()=>{
    const {rows:[row]}=await f.db.query('SELECT revision,state,(SELECT count(*) FROM df_event WHERE project_id=$1) AS events,(SELECT count(*) FROM df_operation WHERE project_id=$1) AS operations FROM df_project WHERE id=$1',[f.project])
    return row
  }
  return {...f,current,v,r,dev,peer,add,claim,state}
}

test('上下文 · 只给本项目、本运行及有权查看的依赖、决定、Bug。降低依赖授权后旧回执裁剪',async t=>{
  const {call,project,projects,base,act,command,current,r,dev,peer,add,claim,state,pm,newUser}=await setup(t)
  const hidden='仅限其他工作项的文字'
  const other=projects.find(x=>x.id!==project)
  await call('/projects/'+other.id+'/commands',{type:'requirement.create',payload:{title:'另一个项目的计划'},operationId:randomUUID()},pm)
  const impl=await newUser('context_dev','依赖的实现人','dev')
  async function finish(title){
    const task=await add(title,{owner:'依赖的实现人'})
    const sent=await act('task.deliver',{...ref(task),...proof},impl)
    return act('task.verify',{...ref(sent),pass:true,evidence:'独立核对'})
  }
  const a=await finish('可见的前置任务'), b=await finish(hidden)
  const onlyPeer=id=>act('automation.itemPolicy',{kind:'task',id,revision:0,agentIds:[peer.agent.id]})
  await onlyPeer(b.id)
  const task=await add('目标任务',{dependsOn:[a.id,b.id],criteria:['列序']})
  const sibling=await add(hidden)
  for (const [id,title] of [[task.id,'按哪列排序'],[sibling.id,hidden]]) {
    const d=await act('decision.create',{req:r.id,revision:(await current()).revision,task:id,title,options:['列号','名称']})
    await act('decision.resolve',{...ref(d),answer:'列号'})
    await act('bug.create',{task:id,title,desc:'核对顺序',expect:'按列号',block:false})
  }
  await act('requirement.comment',{...ref(await current()),body:'未授权的 PM 讨论'})
  const op=randomUUID()
  const j=await claim(task.id,op), c=j.context
  assert.deepEqual(c.project,{id:project,prefix:projects.find(x=>x.id===project).prefix})
  assert.equal(c.version.name,'1.0.1')
  assert.equal(c.requirement.revision,(await current()).revision)
  for (const [key,value] of Object.entries(source)) assert.deepEqual(c.requirement[key],value)
  assert.equal(c.task.revision,j.item.revision)
  assert.equal(c.task.desc,task.desc);assert.deepEqual(c.task.criteria,['列序'])
  assert.equal(c.run.expiresAt,j.run.expiresAt);assert.equal(c.scope.actorId,dev.agent.id)
  assert.equal(c.hiddenDependencies,1)
  assert.deepEqual(c.dependencies.map(x=>[x.id,x.state]),[[a.id,'已完成']])
  assert.deepEqual(c.decisions.map(x=>x.answer),['列号'])
  assert.deepEqual(c.bugs.map(x=>x.title),['按哪列排序'])
  for (const marker of [hidden,other.id,'另一个项目的计划','未授权的 PM 讨论','依赖的实现人',peer.agent.id,dev.token,j.lease,'_leaseHash','issuedBy','receipts']) {
    assert.equal(JSON.stringify(c).includes(marker),false,'出现了未授权字段')
  }
  const before=await state()
  const read=()=>act('automation.context',reference(j),dev.headers)
  assert.deepEqual(await read(),{context:c,stale:false})
  await command('automation.context',reference(j),peer.headers,403)
  await command('automation.context',reference(j),pm,403)
  await call('/projects/'+other.id+'/commands',{type:'automation.context',payload:reference(j),operationId:randomUUID()},dev.headers,404)
  assert.deepEqual(await state(),before)
  await onlyPeer(a.id)
  const changed=await read()
  assert.equal(changed.stale,true);assert.notEqual(changed.context.contentId,c.contentId)
  assert.deepEqual(changed.context.dependencies,[]);assert.equal(changed.context.hiddenDependencies,2)
  const receipt=(await call(base+'/operations/'+op,undefined,dev.headers)).json.result
  assert.equal(receipt.context.stale,true)
  assert.ok(!JSON.stringify(receipt).includes(a.title))
  const after=await state()
  assert.equal((await command('automation.report',report(j),dev.headers,409)).code,'STALE_CONTEXT')
  assert.deepEqual(await state(),after)
})

test('上下文 · 修订冲突、错误目标、错误租约、阻塞、过期和撤权均不改快照、事件与回执',async t=>{
  const {act,command,current,add,claim,state,dev,peer,call,base,db,project,pm}=await setup(t)
  const item=await add('回写保护')
  const j=await claim(item.id)
  const input=report(j)
  const reject=async(p,status,who=dev.headers)=>{
    const before=await state()
    const error=await command('automation.report',p,who,status)
    assert.deepEqual(await state(),before)
    return error
  }
  await reject({...input,workId:'DF-9999'},403)
  await reject({...input,lease:randomUUID()},403)
  await reject({...input,workRevision:input.workRevision-1},409)
  await reject({...input,revision:input.revision+1},409)
  await reject(input,403,peer.headers)
  await reject({...input,evidence:j.lease},400)
  await act('requirement.comment',{...ref(await current()),body:'公开条款需要再次核对'})
  assert.equal((await reject(input,409)).code,'STALE_CONTEXT')
  const read=await act('automation.context',reference(j),dev.headers)
  assert.equal(read.stale,true);assert.notEqual(read.context.contentId,j.context.contentId)
  const updated={...input,snapshotId:read.context.snapshotId}
  await act('bug.create',{task:item.id,title:'交付前新增阻塞',desc:'列序不符',expect:'排序一致',block:true})
  assert.equal((await reject(updated,409)).code,'STALE_CONTEXT')
  // Expire only this schema's sole lease, without waiting on a wall clock.
  await db.query("UPDATE df_project SET state=jsonb_set(state,'{runs,0,expiresAt}',to_jsonb('2000-01-01T00:00:00Z'::text)) WHERE id=$1",[project])
  assert.match((await reject(input,409)).error,/到期/)
  await command('automation.context',reference(j),dev.headers,409)
  await call(base+'/agents/'+dev.agent.id,null,pm,200,'DELETE')
  await reject(input,401)
})

test('接续 · 并发重复上报原子提交一次，独立验证人只取当前构建的有效记录',async t=>{
  const {act,command,dev,peer,call,base,state,claim,add}=await setup(t)
  const job=await claim((await add('逐项验证')).id)
  const run=await act('automation.progress',{...ticket(job),progress:'已核对读取路径',cost:1,costUnit:'次'},dev.headers)
  const current=await act('automation.context',reference(job),dev.headers)
  assert.equal(current.stale,true)
  assert.equal(current.context.contentId,job.context.contentId,'首次上报无上限的计量单位不能改变执行依据')
  const before=await state(), op=randomUUID(), payload=report({...job,run,context:current.context})
  const send=()=>command('automation.report',payload,dev.headers,200,op)
  const [one,two]=await Promise.all([send(),send()])
  assert.deepEqual(one,two);assert.deepEqual(one,(await call(base+'/operations/'+op,undefined,dev.headers)).json)
  const after=await state()
  assert.equal(Number(after.events),Number(before.events)+1);assert.equal(Number(after.operations),Number(before.operations)+1)
  const [r]=after.state.requirements
  assert.equal(r.stage,'联调中');assert.equal(r.tasks[0].rounds.length,1)
  assert.equal(after.state.runs[0].milestones.length,2);assert.equal(after.state.runs[0].state,'已完成')
  const emitted=after.state.events.slice(before.state.events.length)
  for (const type of ['automation.progress','task.deliver','automation.execute']) assert.equal(emitted.filter(e=>e.type===type).length,1,type)
  await command('automation.report',{...payload,code:'另一个提交'},dev.headers,409,op)
  assert.deepEqual(await state(),after)
  const qa=await act('automation.next',{actions:['verify']},peer.headers)
  assert.equal(qa.context.delivery.build,proof.build);assert.deepEqual(qa.context.verification,[])
  const verified=await act('automation.execute',{...ticket(qa),command:'task.verify',payload:{...ref(qa.item),round:1,build:proof.build,criteria:['列序'],pass:true,evidence:'列序已验证'}},peer.headers)
  assert.equal(verified.result.state,'待测试')
  const next=await act('automation.next',{actions:['verify']},peer.headers)
  assert.deepEqual(next.context.verification.map(x=>x.criteria),[['列序']])
  assert.deepEqual(next.context.task.needsReview,['隐藏列'])
})

test('上下文 · 领取后更换验收条款或单项撤权，旧运行读写均拒绝且不产生进度',async t=>{
  const {act,command,add,current,claim,state,dev,peer,call,base}=await setup(t)
  const first=await claim((await add('原条款')).id)
  await act('requirement.edit',{...ref(await current()),criteria:['改动后的条款']})
  const edited=await state()
  assert.notEqual(first.item.revision,edited.state.requirements[0].tasks[0].revision)
  for(const [type,body] of [['automation.context',reference(first)],['automation.report',report(first)]]) {
    assert.equal((await command(type,body,dev.headers,409)).code,'STALE_CONTEXT')
  }
  assert.deepEqual(await state(),edited)
  const op=randomUUID(), second=await claim((await add('单项范围')).id,op)
  await act('automation.itemPolicy',{kind:'task',id:second.item.id,revision:0,agentIds:[peer.agent.id]})
  const revoked=await state()
  await command('automation.report',report(second),dev.headers,403)
  await command('automation.context',reference(second),dev.headers,403)
  await call(base+'/operations/'+op,undefined,dev.headers,403)
  assert.deepEqual(await state(),revoked)
})

test('接续 · 独立测试先报缺陷再写验证结论，修复端按最终依据领取，其他工作可并行',async t=>{
  const {act,grant,command,add,claim,dev,state}=await setup(t)
  const qa=await grant('验收端',['verify','report'])
  const job=await claim((await add('核对列序')).id)
  await act('automation.report',report(job),dev.headers)
  const check=await act('automation.next',{actions:['verify']},qa.headers)
  const found=await act('automation.execute',{...ticket(check),command:'bug.create',payload:{
    title:'列序有误',desc:'名称落在最后一列',expect:'名称应在前面',block:true,build:proof.build}},qa.headers)
  const early=await act('automation.next',{actions:['fix']},dev.headers)
  assert.equal(early,null,'验证结论未落库前不能拿到即将作废的修复依据')
  const before=await state()
  const issue={kind:'bug',...ref(found.result)}
  assert.match((await command('automation.claim',issue,dev.headers,409)).error,/等待.*验证/)
  assert.deepEqual(await state(),before)
  const unrelated=await act('bug.create',{title:'另一个问题',desc:'标签缺字',expect:'显示完整'})
  assert.equal((await act('automation.next',{actions:['fix']},dev.headers)).item.id,unrelated.id)
  await act('automation.execute',{...ticket({...check,run:found.run}),command:'task.verify',payload:{
    ...ref(check.item),round:1,build:proof.build,pass:false,evidence:'复现列序问题'}},qa.headers)
  const fix=await act('automation.next',{actions:['fix']},dev.headers)
  assert.equal(fix.item.id,issue.id)
  assert.equal(fix.context.requirement.revision,(await state()).state.requirements[0].revision)
  await act('automation.renew',ticket(fix),dev.headers)
  const refreshed=await act('automation.context',reference(fix),dev.headers)
  assert.equal(refreshed.context.contentId,fix.context.contentId)
})

test('并行开发 · 同一需求的两项独立任务可并发回报，局部等待不打断另一端',async t=>{
  const {act,add,current,claim,dev,peer,state}=await setup(t)
  const first=await add('客户端导出'),second=await add('导出接口'),third=await add('待确认的下载提示')
  const left=await claim(first.id)
  const right=await act('automation.claim',{kind:'task',...ref(second)},peer.headers)
  const parent=await current()
  await act('decision.create',{req:parent.id,revision:parent.revision,task:third.id,title:'提示是否展示下载位置？'})
  for(const [job,who] of [[left,dev],[right,peer]]){
    const next=await act('automation.context',reference(job),who.headers)
    assert.equal(next.context.requirement.revision,(await current()).revision)
    assert.equal(next.context.contentId,job.context.contentId,'其他任务的领取和局部等待不能使本轮依据失效')
    assert.equal(next.stale,false)
  }
  await Promise.all([[left,dev],[right,peer]].map(([job,who],i)=>act('automation.report',{
    ...report(job),code:'src-'+i,build:'build-'+i},who.headers)))
  const snapshot=await state(),req=await current()
  assert.deepEqual(req.tasks.slice(0,2).map(row=>[row.state,row.rounds.length,row.build]),[['待联调',1,'build-0'],['待联调',1,'build-1']])
  assert.equal(req.tasks[2].rounds.length,0)
  assert.deepEqual(snapshot.state.runs.map(r=>r.state),['已完成','已完成'])
})

test('并行开发 · 仅改末尾句号不打断开发，整条等待及新的共同决定阻止旧交付',async t=>{
  const {act,command,add,current,claim,dev,state}=await setup(t)
  const job=await claim((await add('保持列序')).id)
  const edited=await act('requirement.edit',{...ref(await current()),title:source.title+'。'})
  const read=()=>act('automation.context',reference(job),dev.headers)
  const fresh=await read()
  assert.equal(fresh.context.requirement.title,edited.title)
  assert.equal(fresh.stale,false)
  const d=await act('decision.create',{req:edited.id,revision:edited.revision,title:'导出时列序如何确定？'})
  const before=await state()
  for(const [type,payload] of [['automation.context',reference(job)],['automation.report',report(job)]]){
    assert.equal((await command(type,payload,dev.headers,409)).code,'STALE_CONTEXT')
  }
  assert.deepEqual(await state(),before)
  await act('decision.resolve',{...ref(d),answer:'按当前列序'})
  const after=await state(),updated=await read()
  assert.equal(updated.stale,true)
  assert.deepEqual(updated.context.decisions.map(x=>x.answer),['按当前列序'])
  assert.equal((await command('automation.report',report(job),dev.headers,409)).code,'STALE_CONTEXT')
  assert.deepEqual(await state(),after)
})

test('并行修复 · 其他任务领取不打断修复，关联任务变动仍须重新核对',async t=>{
  const {act,add,dev,peer,current,command,state}=await setup(t)
  const linked=await add('导出文件名'),other=await add('进度条')
  const bug=await act('bug.create',{task:linked.id,title:'文件名缺少日期',desc:'当前只有标题',expect:'后缀带当前日期',block:false})
  const job=await act('automation.claim',{kind:'bug',...ref(bug)},dev.headers)
  const read=()=>act('automation.context',reference(job),dev.headers)
  const take=item=>act('automation.claim',{kind:'task',...ref(item)},peer.headers)
  await take(other)
  const live=await read()
  assert.equal(live.context.requirement.revision,(await current()).revision)
  assert.equal(live.stale,false)
  await take(linked)
  const before=await state()
  assert.equal((await command('automation.context',reference(job),dev.headers,409)).code,'STALE_CONTEXT')
  const rejected=await command('automation.execute',{...ticket(job),command:'bug.fix',payload:{
    ...ref(job.item),code:'fix-1',build:'build-1',evidence:'核对日期',fix:'补入日期'}},dev.headers,409)
  assert.match(rejected.error,/关联任务/)
  assert.deepEqual(await state(),before)
})
