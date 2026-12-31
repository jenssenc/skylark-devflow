import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { fixture, ref, ticket } from './fixture.mjs'
import { decisionContext, pendingDecisions } from '../src/work/model.ts'
import { decisionImpact } from '../src/work/relations.ts'

const local = { skip: process.env.DEVFLOW_DATABASE_URL ? '仅在项目私有 PostgreSQL 的隔离 schema 验证' : false }
const proof = { code:'columns-1', build:'columns-b1', evidence:'列顺序与页面一致' }
const pass = { pass:true, evidence:'独立核对表头与权限' }
const handoff = { checked:true, reason:'调整分工', summary:'已核对原工作区', next:'复核权限后重新提交' }
const parent = r => ({req:r.id,revision:r.revision})
// Use the public snapshot, including any temporary pause shown to a PM.
function expectPreview({data,user},decision,ready,blocked){
  const rows=decisionImpact(data.requirements,data.bugs,[decision],decisionContext(data))
  assert.deepEqual(rows.filter(x=>!x.reasons.length).map(x=>x.task.id),ready)
  assert.deepEqual(rows.filter(x=>x.reasons.length).map(x=>x.task.id),blocked)
  assert.equal(pendingDecisions(data,user).find(x=>x.decision.id===decision.id)?.ready,ready.length)
}
const report = (job,fields=proof) => ({...ticket(job),workId:job.item.id,workRevision:job.item.revision,
  snapshotId:job.context.snapshotId,...fields})

async function setup(t) {
  const f = await fixture(t)
  const { db, project, view, act, pm, base, call } = f
  const {rows:[pg]} = await db.query("SELECT current_schema() AS name, current_setting('server_version_num')::int AS version")
  assert.match(pg.name,/^t_[a-f0-9]{32}$/)
  assert.ok(pg.version >= 170000)
  t.diagnostic('PostgreSQL '+pg.version+' · '+pg.name+' · '+f.url)
  const initial = await view()
  assert.deepEqual(initial.data.requirements,[])
  assert.ok(initial.data.members.every(member=>!member.example))
  const version = (await act('version.create',{name:'2.7.1',date:'2030-05-01'})).name
  const create = (fields={}) => act('requirement.create',{version,title:'按授权导出',criteria:['隐藏列'],...fields})
  const current = async r => (await view()).data.requirements.find(item=>item.id===r.id)
  const task = async (r,fields={},headers=pm) => act('task.create',{
    ...parent(await current(r)),title:'生成表头',end:'服务端',...fields},headers)
  const read = async (r,item) => (await current(r)).tasks.find(row=>row.id===item.id)
  // Compare the entire stored project, including numbering and in-state history,
  // and both SQL ledgers without ever printing leases or account information.
  const stored = async () => (await db.query(
    'SELECT revision,state,(SELECT count(*)::int FROM df_operation WHERE project_id=$1) AS receipts,'+
    '(SELECT count(*)::int FROM df_event WHERE project_id=$1) AS events FROM df_project WHERE id=$1',[project])).rows[0]
  const post = async (type,payload,headers=pm,operationId=randomUUID()) => {
    const res = await fetch(f.url+'/api'+base+'/commands',{method:'POST',headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({type,payload,operationId})})
    return {status:res.status,body:await res.json(),operationId}
  }
  const denied = async (type,payload,headers,status,code) => {
    const before = await stored()
    const response = await post(type,payload,headers)
    assert.equal(response.status,status,type+' · '+(response.body.error ?? '意外写入'))
    if (code) assert.equal(response.body.code,code,type)
    assert.ok(isDeepStrictEqual(await stored(),before),type+' 拒绝后修改了项目、事件或回执')
    await call(base+'/operations/'+response.operationId,undefined,headers,404)
  }
  return {...f,version,create,current,task,read,stored,post,denied}
}

test('工作项复核 PG · 普通研发改为成员后，旧回执与范围修改仍受限，交回后不能替新负责人交付',local,async t=>{
  const {act,create,task,read,newUser,view,base,pm,call,command,denied} = await setup(t)
  const dev = await newUser('change-dev','原开发','dev')
  const replacement = await newUser('next-dev','新开发','dev')
  const {user} = await view(dev)
  const r = await create()
  const target = await task(r)
  const peer = await task(r,{title:'独立的调用方',owner:'新开发',resources:['接口/列权限']})
  const op = randomUUID()
  const claim = {...ref(target),resources:['接口/列权限']}
  const claimed = await act('task.claim',claim,dev,200,op)
  await call(base+'/access',{action:'role',id:user.id,previous:'dev',role:'member'},pm)
  assert.equal((await call(base+'/operations/'+op,undefined,dev,403)).json.code,'RECEIPT_EXPIRED')
  assert.equal((await command('task.claim',claim,dev,403,op)).code,'RECEIPT_EXPIRED')
  await denied('task.resources',{...ref(claimed),resources:[],reason:'释放占用'},dev,403)
  await denied('task.negotiate',{...ref(claimed),peer:peer.id,peerRevision:peer.revision,state:'已解除',reason:'核对调用方'},dev,403)
  assert.deepEqual(await read(r,target),claimed)
  const released = await act('task.handoff',{...ref(claimed),...handoff})
  const resumed = await act('task.claim',ref(released),replacement)
  await denied('task.deliver',{...ref(resumed),...proof},dev,403)
  const sent = await act('task.deliver',{...ref(resumed),...proof},replacement)
  assert.equal(sent.id,target.id)
  assert.equal(sent.rounds[0].by,'新开发')
  assert.equal((await view()).data.handoffs.at(-1).fromOwnerId,user.id)
})

test('工作项复核 PG · 需求负责人调为测试后能继续拆分，改依赖与设置暂停仍按职责校验',local,async t=>{
  const {act,create,current,task,read,newUser,view,base,pm,call,version,denied} = await setup(t)
  const dev = await newUser('change-plan','原协调人','dev')
  const {user} = await view(dev)
  const r = await act('requirement.claim',ref(await create()),dev)
  const a = await task(r,{},dev)
  const b = await task(r,{title:'核对列权限'},dev)
  const before = await current(r)
  await call(base+'/access',{action:'role',id:user.id,previous:'dev',role:'qa'},pm)
  const added = await act('task.create',{...parent(before),title:'新增端',end:'网页'},dev)
  const batch = await act('task.create',{...parent(await current(r)),items:[{title:'新增端',end:'网页'}],key:'batch'},dev)
  assert.notEqual(added.id,batch.id)
  const updated = await current(r)
  await denied('task.dependencies',{...ref(b),dependsOn:[a.id]},dev,403)
  await denied('requirement.move',{...ref(updated),stage:'待讨论',reason:'确认范围'},dev,403)
  const next = await act('requirement.schedule',{...ref(updated),version,owner:''})
  await denied('task.create',{...parent(next),title:'无权新增',end:'网页'},dev,403)
  assert.equal(next.history.at(-1).owner,user.name)
  const started = await act('task.claim',ref(await read(r,a)))
  const delivery = await act('task.deliver',{...ref(started),...proof})
  const verified = await act('task.verify',{...ref(delivery),...pass},dev)
  assert.equal(verified.rounds.at(-1).tester,user.name)
})

test('工作项复核 PG · 仅能编辑正文的 PM 从新建、排期、编辑入口均不能更改加急',local,async t=>{
  const {act,create,version,call,pm,project,newUser,view,denied} = await setup(t)
  const editor = await newUser('edit-only','文案产品','pm')
  const {user} = await view(editor)
  const {id} = (await call('/admin',{action:'profile',base:'pm',name:'仅文案',permissions:['request']},pm)).json
  await call('/admin',{action:'access',projectId:project,id:user.id,previous:{role:'pm',profileId:null},
    next:{role:'pm',profileId:id,profileRevision:1}},pm)
  const r = await create()
  await denied('requirement.create',{title:'只改说明',urgent:true},editor,403,'ROLE_PERMISSION')
  await denied('requirement.schedule',{...ref(r),version,urgent:true},editor,403,'ROLE_PERMISSION')
  await denied('requirement.edit',{...ref(r),desc:'文案',urgent:true},editor,403,'ROLE_PERMISSION')
  const scheduled = await act('requirement.schedule',{...ref(r),version,urgent:true})
  await denied('requirement.edit',{...ref(scheduled),urgent:false},editor,403,'ROLE_PERMISSION')
  const changed = await act('requirement.edit',{...ref(scheduled),desc:'准确描述用途',urgent:true},editor)
  assert.equal(changed.urgent,true)
  assert.equal(changed.desc,'准确描述用途')
})

test('工作项复核 PG · 裁决不能把仍待人工圈定影响的任务计入可继续，同需求其他任务正常解除',local,async t=>{
  const {act,create,current,task,read,pm,newUser,denied,view} = await setup(t)
  const qa = await newUser('review-impact','复核人','qa')
  const r = await create()
  const a = await task(r,{owner:r.author})
  const b = await task(r,{title:'不相关的工作'})
  const sent = await act('task.deliver',{...ref(a),...proof})
  const build = {round:sent.round,build:sent.build}
  const waiting = await act('task.changeBasis',{...ref(sent),...build,kind:'api',to:'v2',reason:'接口调整'},qa)
  assert.ok(waiting.pendingImpact)
  const ask = await act('decision.create',{...parent(await current(r)),tasks:[a.id,b.id],title:'是否保留空表头'})
  expectPreview(await view(),ask,[b.id],[a.id])
  const answer = await act('decision.resolve',{...ref(ask),answer:'保留'})
  assert.deepEqual(answer.ready,[b.id])
  assert.deepEqual(answer.blocked,[a.id])
  const after = await read(r,a)
  await denied('task.verify',{...ref(after),...pass},qa,409,'IMPACT_PENDING')
  const scoped = await act('task.reviewImpact',{...ref(after),...build,criteria:r.criteria,reason:'影响隐藏列'},qa)
  const finished = await act('task.verify',{...ref(scoped),...build,...pass},qa)
  assert.equal(finished.state,'已完成')
  await denied('requirement.accept',ref(await current(r)),pm,409)
})

test('工作项复核 PG · 需求池到签收，同一需求的真人和两个受托端独立推进，依赖未完成时保持等待',local,async t=>{
  const {act,command,call,base,current,newUser,grant,task,read,view,denied,post,stored,version,pm}=await setup(t)
  const author=await newUser('parallel-author','提出人','member')
  const dev=await newUser('parallel-dev','真人开发','dev')
  const qa=await newUser('parallel-qa','独立验证人','qa')
  const a=await grant('数据执行端',['develop']), b=await grant('导出执行端',['develop'])
  const input={title:'导出中保留可见字段',criteria:['隐藏列']}
  const repeated=randomUUID()
  const [first,repeat]=await Promise.all([command('requirement.create',input,author,200,repeated),
    command('requirement.create',input,author,200,repeated)])
  assert.deepEqual(repeat,first)
  assert.deepEqual((await call(base+'/operations/'+repeated,undefined,author)).json,first)
  const pooled=first.result
  assert.equal(pooled.state,'待评估')
  assert.equal((await act('requirement.list',{scope:'pool'},author)).items[0].id,pooled.id)
  await denied('requirement.schedule',{...ref(pooled),version},author,403)
  const refused=await act('requirement.reject',{...ref(pooled),reason:'请明确字段范围'})
  await denied('requirement.schedule',{...ref(refused),version},pm,409)
  await denied('requirement.readRejection',{...ref(refused),rejectionRevision:refused.revision},dev,403)
  const received=await act('requirement.readRejection',{...ref(refused),rejectionRevision:refused.revision},author)
  const restored=await act('requirement.restore',ref(received))
  assert.ok(restored.rejections[0].readAt && restored.rejections[0].restoredAt)
  const scheduled=await act('requirement.schedule',{...ref(restored),version,owner:'真人开发'})
  await denied('requirement.claim',ref(scheduled),qa,409,'CLAIM_CONFLICT')
  const r=await act('requirement.claim',ref(scheduled),dev)
  assert.equal(r.id,pooled.id)
  assert.equal((await act('requirement.list',{scope:'pool'},author)).total,0)
  assert.deepEqual((await act('requirement.list',{scope:'scheduled',version},author)).items.map(x=>x.id),[r.id])
  const split={...parent(r),key:'parallel-split',items:[{title:'列权限',end:'服务端'},{title:'文件传输',end:'网关'},{title:'可见列提示',end:'网页'}]}
  const splitReceipt=randomUUID()
  const [splitOne,splitAgain]=await Promise.all([command('task.create',split,dev,200,splitReceipt),
    command('task.create',split,dev,200,splitReceipt)])
  assert.deepEqual(splitAgain,splitOne)
  assert.deepEqual((await call(base+'/operations/'+splitReceipt,undefined,dev)).json,splitOne)
  assert.equal((await command('task.create',{...split,items:split.items.slice(1)},dev,409,splitReceipt)).code,'IDEMPOTENCY_CONFLICT')
  await denied('task.create',split,dev,409,'REVISION_CONFLICT')
  const [source,exporter,ui]=(await current(r)).tasks
  assert.deepEqual(splitOne.result.createdIds,[source.id,exporter.id,ui.id])
  const dependency=await task(r,{title:'对照文件与页面',dependsOn:[source.id,ui.id]},dev)
  await denied('task.dependencies',{...ref(source),dependsOn:[dependency.id]},dev,400)
  await denied('task.claim',ref(dependency),dev,409,'BLOCKED')
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const [ja,jb,human]=await Promise.all([
    act('automation.claim',{kind:'task',...ref(source)},a.headers),
    act('automation.claim',{kind:'task',...ref(exporter)},b.headers),
    act('task.claim',ref(ui),dev),
  ])
  const asked=await act('decision.create',{...parent(await current(r)),task:ui.id,title:'如何提示无可见字段'},dev)
  const held=await read(r,ui)
  assert.equal(held.state,'待协助')
  await denied('task.deliver',{...ref(held),...proof},dev,409,'BLOCKED')
  const beforeReports=await stored()
  const retry=randomUUID()
  const [a1,a2,b1]=await Promise.all([
    post('automation.report',report(ja),a.headers,retry),
    post('automation.report',report(ja),a.headers,retry),
    post('automation.report',report(jb,{...proof,code:'file-1',build:'files-1'}),b.headers),
  ])
  assert.deepEqual([a1.status,a2.status,b1.status],[200,200,200])
  assert.deepEqual(a1.body,a2.body)
  assert.deepEqual((await call(base+'/operations/'+retry,undefined,a.headers)).json,a1.body)
  const afterReports=await stored()
  assert.equal(afterReports.events,beforeReports.events+2)
  assert.equal(afterReports.receipts,beforeReports.receipts+2)
  const after=(await current(r)).tasks
  assert.deepEqual(after.map(t=>[t.owner,t.state,t.rounds.length]),[
    ['数据执行端','待联调',1],['导出执行端','待联调',1],['真人开发','待协助',0],['','待领取',0],
  ])
  assert.equal((await current(r)).owner,'真人开发')
  await denied('task.deliver',{...ref(human),...proof},dev,409,'REVISION_CONFLICT')
  const resolved=await act('decision.resolve',{...ref(asked),answer:'提示没有可导出的字段'})
  assert.deepEqual(resolved.ready,[ui.id])
  const delivered=await act('task.deliver',{...ref(await read(r,ui)),...proof},dev)
  await denied('task.verify',{...ref(delivered),...pass},dev,403)
  const siblingChecks=await Promise.all(after.slice(0,2).map(t=>act('task.verify',{...ref(t),...pass,build:t.build},qa)))
  assert.ok(siblingChecks.every(t=>t.state==='已完成'))
  await denied('task.claim',ref(await read(r,dependency)),dev,409,'BLOCKED')
  await denied('requirement.accept',ref(await current(r)),pm,409)
  await act('task.verify',{...ref(delivered),...pass},qa)
  const claimed=await act('task.claim',ref(await read(r,dependency)),dev)
  const integrated=await act('task.deliver',{...ref(claimed),...proof},dev)
  await act('task.verify',{...ref(integrated),...pass},qa)
  const accepted=await act('requirement.accept',ref(await current(r)))
  assert.equal(accepted.acceptance.tasks.length,4)
  assert.equal(accepted.owner,'真人开发')
  assert.equal(accepted.rejections[0].reason,refused.reason)
  const state=(await view()).data
  assert.equal(state.decisions.find(d=>d.id===asked.id).answer,resolved.answer)
  assert.deepEqual((await current(r)).acceptance,accepted.acceptance)
})

test('工作项复核 PG · 批次坏行、组合答复旧修订、回执插入失败均全部回滚，使用原键恢复',local,async t=>{
  const {db,act,post,create,current,task,pm,denied,stored,version,command,call,base}=await setup(t)
  const r=await create(), other=await create({title:'核对第二个需求'})
  const old=await current(r)
  await act('requirement.comment',{...ref(old),body:'核对验收范围'})
  const request={...parent(old),key:'all-or-none',items:[{title:'有效行',end:'网页'},{title:'坏行',end:''}]}
  await denied('task.create',request,pm,400,'INVALID_INPUT')
  const n=(await stored()).state.nextNumber
  const a=await task(r,{title:'校验标识'}), b=await task(other)
  assert.equal(a.id.split('-').at(-1),String(n))
  const d1=await act('decision.create',{...parent(await current(r)),task:a.id,title:'保留旧美观规则？',options:['保留','清除']})
  const d2=await act('decision.create',{...parent(await current(other)),task:b.id,title:d1.title,options:d1.options})
  await act('requirement.edit',{...ref(await current(other)),desc:'保留向后兼容'})
  const before=(await stored()).state
  const doGroup=decisions=>({decisions,answer:'保留',reason:'复核历史版本'})
  const payload=doGroup([ref(d1),ref(before.decisions.find(d=>d.id===d2.id))])
  await denied('decision.resolveGroup',doGroup([ref(d1),ref(d2)]),pm,409,'REVISION_CONFLICT')
  // The constraint is local to this test's disposable schema. Inject failure
  // after the project and SQL event have been written, at the final ledger insert.
  await db.query("ALTER TABLE df_operation ADD CONSTRAINT line03_write_failed CHECK (operation_id <> 'line03-simulated-write-failure')")
  const operationId='line03-simulated-write-failure'
  const terminalState=await stored()
  const failed=await post('decision.resolveGroup',payload,pm,operationId)
  assert.deepEqual([failed.status,failed.body.code],[500,'INTERNAL'])
  assert.ok(isDeepStrictEqual(await stored(),terminalState),'末步写回执失败后仍有变更')
  await call(base+'/operations/'+operationId,undefined,pm,404)
  await db.query('ALTER TABLE df_operation DROP CONSTRAINT line03_write_failed')
  const receipt=await command('decision.resolveGroup',payload,pm,200,operationId)
  assert.deepEqual(await command('decision.resolveGroup',payload,pm,200,operationId),receipt)
  assert.deepEqual((await call(base+'/operations/'+operationId,undefined,pm)).json,receipt)
  assert.deepEqual(receipt.result.ready,[a.id,b.id])
  assert.deepEqual(receipt.result.blocked,[])
  const after=await stored()
  assert.equal(after.events,terminalState.events+1)
  assert.equal(after.receipts,terminalState.receipts+1)
  assert.ok(after.state.requirements.every(r=>r.version===version&&r.tasks[0].state==='待领取'))
  assert.ok(after.state.decisions.every(d=>d.state==='已解决'&&d.grouped.length===2))
})

test('工作项复核 PG · 答复不解除旧执行权待核对，撤权后替补凭同编号和交接证据继续',local,async t=>{
  const {act,post,create,current,task,read,view,stored,pm,base,call,denied,grant}=await setup(t)
  const a=await grant('原执行端',['develop']), b=await grant('接续执行端',['develop'])
  const r=await create()
  const target=await task(r)
  const parallel=await task(r,{title:'并行验证提示文案'})
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const issueKey=randomUUID()
  const claim=await act('automation.claim',{kind:'task',...ref(target)},a.headers,200,issueKey)
  const asked=await act('decision.create',{...parent(await current(r)),tasks:[target.id,parallel.id],title:'导出缺列时如何处理'})
  expectPreview(await view(),asked,[parallel.id],[target.id])
  const answer=await act('decision.resolve',{...ref(asked),answer:'只导出当前可见列'})
  assert.deepEqual(answer.ready,[parallel.id])
  assert.deepEqual(answer.blocked,[target.id])
  assert.equal((await read(r,target)).state,'进行中')
  await denied('automation.report',report(claim),a.headers,409,'STALE_CONTEXT')
  await call(base+'/agents/'+a.agent.id,undefined,pm,200,'DELETE')
  const revoked=await stored()
  assert.equal((await post('automation.report',report(claim),a.headers)).status,401)
  await call(base+'/operations/'+issueKey,undefined,a.headers,401)
  assert.ok(isDeepStrictEqual(await stored(),revoked),'撤权后的旧执行端不能写入或重放')
  const held=await read(r,target)
  await denied('task.handoff',{...ref(held),...handoff},pm,409,'RUN_REVIEW_REQUIRED')
  await denied('automation.claim',{kind:'task',...ref(held)},b.headers,409)
  const run=(await view()).data.runs.find(row=>row.id===claim.run.id)
  const checked=await act('automation.requeue',{...ref(run),...handoff,evidence:'已核对旧工作树，没有可沿用构建'})
  assert.equal(checked.state,'已交回')
  const released=await read(r,target)
  assert.equal(released.owner,'')
  const resumed=await act('automation.claim',{kind:'task',...ref(released)},b.headers)
  assert.equal(resumed.item.id,target.id)
  assert.equal(resumed.run.round,claim.run.round+1)
  const inbox=(await view(b.headers)).data
  const record=inbox.handoffs.find(row=>row.workId===target.id)
  assert.equal(record.summary,handoff.summary)
  assert.equal(record.evidence,'已核对旧工作树，没有可沿用构建')
  assert.equal(inbox.decisions.find(d=>d.id===asked.id).answer,answer.answer)
  await act('automation.report',report(resumed),b.headers)
  const delivered=await read(r,target)
  assert.equal(delivered.rounds.length,1)
  assert.equal(delivered.rounds[0].byId,b.agent.id)
  assert.equal(delivered.rounds[0].automatic.runId,resumed.run.id)
})

test('工作项复核 PG · 裁决预报核对当前归属，受托端撤权阻塞，在办真人换角色可继续，已交付可继续验证',local,async t=>{
  const {act,create,current,task,view,base,call,newUser,pm,grant}=await setup(t)
  const dev=await newUser('line03-preview','原开发者','dev')
  const {user}=await view(dev)
  const former=await grant('原受托端',['develop']), active=await grant('仍有效的受托端',['develop'])
  const r=await create()
  const reserved=await task(r,{owner:former.agent.name})
  const working=await task(r,{owner:user.name})
  const other=await task(r,{owner:active.agent.name})
  const delivered=await task(r,{owner:user.name})
  await act('task.deliver',{...ref(delivered),...proof},dev)
  const ask=await act('decision.create',{...parent(await current(r)),tasks:[reserved.id,working.id,other.id,delivered.id],title:'列调整是否保留'})
  // In manual mode a decision alone cannot resume delegated development.
  expectPreview(await view(),ask,[working.id,delivered.id],[reserved.id,other.id])
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  expectPreview(await view(),ask,[reserved.id,working.id,other.id,delivered.id],[])
  await call(base+'/agents/'+former.agent.id,undefined,pm,200,'DELETE')
  await call(base+'/access',{action:'role',id:user.id,previous:'dev',role:'member'},pm)
  const answer=await view()
  const result=await act('decision.resolve',{...ref(ask),answer:'保留'})
  assert.deepEqual(result.ready,[working.id,other.id,delivered.id])
  assert.deepEqual(result.blocked,[reserved.id])
  expectPreview(answer,ask,result.ready,result.blocked)
})

test('工作项复核 PG · 人工等待交给可解除的真人，受托需求协调不等于代为确认',local,async t=>{
  const {act,create,grant,newUser,pm,denied,view}=await setup(t)
  const agent=await grant('受托协调端',['plan'])
  const contact=await newUser('hold-person','需求确认人','member')
  const r=await create({owner:agent.agent.name})
  const wait={...ref(r),stage:'待发起人确认',reason:'确认导出范围'}
  await denied('requirement.move',{...wait,owner:agent.agent.name},pm,400,'INVALID_INPUT')
  const fallback=await act('requirement.move',wait)
  assert.equal(fallback.hold.owner,(await view()).user.name)
  const opened=await act('requirement.move',{...ref(fallback),stage:fallback.hold.from})
  assert.equal(opened.owner,agent.agent.name)
  const held=await act('requirement.move',{...wait,...ref(opened),owner:'需求确认人'})
  assert.equal(held.hold.owner,'需求确认人')
  await denied('requirement.move',{...ref(held),stage:held.hold.from},agent.headers,403)
  const released=await act('requirement.move',{...ref(held),stage:held.hold.from},contact)
  assert.equal(released.hold,undefined)
  assert.equal(released.stage,'待领取')
  assert.equal(released.owner,agent.agent.name)
})

test('工作项复核 PG · 共同答复后合法执行权可续用，但提交前须重新读取依据',local,async t=>{
  const {act,create,current,task,view,grant,denied}=await setup(t)
  const dev=await grant('持续开发端',['develop'])
  const r=await create()
  const target=await task(r)
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const job=await act('automation.claim',{kind:'task',...ref(target)},dev.headers)
  const decision=await act('decision.create',{...parent(await current(r)),title:'整条需求需要说明'})
  expectPreview(await view(),decision,[target.id],[])
  const request={id:job.run.id,lease:job.lease,workId:job.item.id,snapshotId:job.context.snapshotId}
  await denied('automation.context',request,dev.headers,409,'STALE_CONTEXT')
  const answer=await act('decision.resolve',{...ref(decision),answer:'保持原授权列'})
  assert.deepEqual(answer.ready,[target.id])
  assert.deepEqual(answer.blocked,[])
  await denied('automation.report',report(job),dev.headers,409,'STALE_CONTEXT')
  const refreshed=await act('automation.context',request,dev.headers)
  assert.equal(refreshed.stale,true)
  assert.equal(refreshed.context.run.id,job.run.id)
  assert.equal(refreshed.context.task.revision,job.item.revision)
  assert.equal(refreshed.context.decisions[0].answer,answer.answer)
  const submitted=await act('automation.report',report({...job,context:refreshed.context}),dev.headers)
  assert.equal(submitted.run.state,'已完成')
  assert.equal((await view()).data.runs.length,1)
})
