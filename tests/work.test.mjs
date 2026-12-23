import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import { handle } from '../server/work/index.ts'

const person = (name, role) => ({ id: 'member-' + name, name, role, kind: 'human' })
const pm = person('林悦', 'pm'), admin = person('管理员', 'admin'), author = person('许宁', 'member')
const dev = person('周一', 'dev'), second = person('潘二', 'dev'), qa = person('陈三', 'qa')
const ref = row => ({id:row.id, revision:row.revision})
const version = '1.7.0'
const delivery = { code:'abc123', build:'export-1', evidence:'前端与后端筛选一致', preview:'http://localhost:5173/export' }
const result = { pass:true, evidence:'隐藏列未导出', round:1, build:delivery.build }
const error = status => e => e.status === status

function fixture() {
  const data = emptyData()
  data.members = [pm, admin, author, dev, second, qa]
  data.versions = [version, '1.8.0', '1.6.0'].map((name,i) => ({id:'v'+i, name, state: i===2 ? '已上线' : '进行中', revision:1}))
  const ctx = { data, actor:pm, prefix:'PM', projectId:'project-1', now:'2026-12-01T10:00:00.000Z',
    emit(type,detail) { data.events.push({type,detail}) }, dispatch(type,p) { return handle(ctx,type,p) } }
  const act = (actor,type,p) => { ctx.actor = actor; return ctx.dispatch(type,p) }
  function reject(status, actor, type, p) {
    const before = structuredClone(data)
    assert.throws(() => act(actor,type,p), error(status), type)
    assert.deepEqual(data, before, type + ' must not mutate state or emit on rejection')
  }
  const create = (fields={}) => act(pm,'requirement.create',{title:'导出列表',version,...fields})
  const task = (r,fields={}) => act(pm,'task.create',{req:r.id,revision:r.revision,title:'保留列顺序',end:'前端',...fields})
  const update = (actor,type,row,fields={}) => act(actor,type,{...ref(row),...fields})
  const claim = t => update(dev,'task.claim',t)
  const deliver = (t,fields={}) => update(dev,'task.deliver',t,{...delivery,...fields})
  const verify = (t,fields={}) => update(qa,'task.verify',t,{...result,...fields})
  const decide = (r,fields={}) => act(pm,'decision.create',{req:r.id,revision:r.revision,title:'导出全部还是当前页',options:['全部','当前页'],...fields})
  const resolve = d => update(pm,'decision.resolve',d,{answer:'全部',reason:'跨页场景'})
  const accept = r => update(pm,'requirement.accept',r,{note:'产品核对无误'})
  return {ctx,data,act,reject,create,task,update,claim,deliver,verify,decide,resolve,accept}
}

test('项目范围、真实角色、创建与排期权限、非法输入和封版', () => {
  const {act,reject,create,data} = fixture()
  const payload = {title:'导出列表',author:admin.name,role:'admin',id:'PM-99',stage:'已验收',tasks:[{}],revision:9}
  reject(403,{...author,id:'out'},'requirement.create',payload)
  reject(403,{...author,role:'admin'},'requirement.create',payload)
  reject(403,author,'requirement.create',{...payload,version})
  reject(403,author,'requirement.create',{...payload,urgent:true})
  reject(400,pm,'requirement.create',{title:'   '})
  reject(400,pm,'requirement.create',{...payload,owner:'未知'})
  reject(400,pm,'requirement.create',{...payload,owner:qa.name})
  reject(400,pm,'requirement.create',{...payload,owner:author.name})
  reject(400,pm,'requirement.create',{...payload,version:'unknown'})
  reject(400,pm,'requirement.create',{...payload,attachments:[{name:'bad',url:'data:text/html,bad'}]})
  reject(400,pm,'requirement.create',{...payload,baseline:'https://name:pw@example.invalid'})
  reject(409,pm,'requirement.create',{...payload,version:'1.6.0'})
  const r = act(author,'requirement.create',payload)
  assert.equal(r.id,'PM-1'); assert.equal(r.revision,1); assert.equal(r.state,'待评估')
  assert.equal(r.author,author.name); assert.equal(r.stage,'待领取'); assert.equal(r.tasks.length,0)
  assert.equal(create().id,'PM-2'); assert.equal(data.nextNumber,3)
  reject(403,author,'requirement.schedule',{...ref(r),version})
  reject(400,pm,'requirement.create',{...payload,source:'P-199'})
  const proposal = {id:'P-199',author:author.name,state:'待审核'}
  data.proposals.push(proposal)
  reject(403,pm,'requirement.create',{...payload,source:proposal.id,'devflow.proposal':proposal})
  reject(403,pm,'requirement.create',{...payload,source:proposal.id,[Symbol.for('devflow.proposal')]:{...proposal}})
  reject(400,pm,'requirement.schedule',{...ref(r),version,urgent:'false'})
  reject(400,pm,'requirement.schedule',{...ref(r),version,owner:qa.name})
  reject(400,pm,'requirement.edit',{id:r.id,title:'遗漏修订'})
  reject(400,pm,'requirement.create',null)
})

test('需求池否决、恢复、改期和任务协调人分离，历史可追溯', () => {
  const {act,reject,update,task,claim} = fixture()
  const r = act(author,'requirement.create',{title:'导出 CSV'})
  update(author,'requirement.edit',r,{title:'导出列表',desc:'保留筛选'})
  reject(400,pm,'requirement.reject',{...ref(r),reason:' '})
  update(pm,'requirement.reject',r,{reason:'先核对权限'})
  reject(409,pm,'requirement.schedule',{...ref(r),version})
  reject(409,pm,'task.create',{req:r.id,revision:r.revision,title:'任务',end:'后端'})
  update(pm,'requirement.restore',r)
  assert.equal(r.reason,'先核对权限'); assert.equal(r.state,'待评估')
  const stale = ref(r)
  update(pm,'requirement.schedule',r,{version,owner:second.name,urgent:true})
  assert.equal(r.stage,'待领取'); assert.equal(r.state,'已排期'); assert.equal(r.urgent,true)
  reject(409,pm,'requirement.schedule',{...stale,version:'1.8.0'})
  reject(403,author,'requirement.edit',{...ref(r),desc:'变更'})
  reject(409,dev,'requirement.claim',ref(r))
  update(second,'requirement.claim',r)
  reject(409,second,'requirement.claim',ref(r))
  const t = task(r)
  claim(t)
  assert.equal(t.owner,dev.name); assert.equal(r.owner,second.name)
  update(pm,'requirement.schedule',r,{version:'1.8.0'})
  assert.equal(r.history.at(-1).version,version); assert.equal(t.owner,dev.name); assert.equal(r.tasks.length,1)
  assert.ok(r.logs.some(l => l.action.includes('先核对权限')))
  r.stage = '已上线'
  reject(409,pm,'requirement.schedule',{...ref(r),version})
  reject(409,pm,'requirement.edit',{...ref(r),desc:'改内容'})
})

test('讨论和各成员独立已读水位，旧页面不能误标新评论', () => {
  const {create,update,reject} = fixture(); const r = create()
  const first = ref(r)
  update(author,'requirement.comment',r,{body:'  确认字段  ',by:dev.name})
  assert.equal(r.comments[0].by,author.name); assert.equal(r.comments[0].body,'确认字段')
  reject(409,dev,'requirement.read',first)
  const revision = r.revision
  update(dev,'requirement.read',r); update(dev,'requirement.read',r)
  assert.equal(r.revision,revision); assert.deepEqual(r.reads,{[dev.id]:1})
  update(qa,'requirement.comment',r,{body:'补充空列表'})
  update(qa,'requirement.read',r)
  assert.equal(r.reads[qa.id],2); assert.equal(r.reads[dev.id],1); assert.equal(r.logs.length,3)
  reject(400,dev,'requirement.comment',{...ref(r),body:' '})
})

test('互斥领取，拆分复用，依赖跨范围和环被拒，协作不覆盖负责人', () => {
  const {create,task,reject,update,claim,deliver,verify,data} = fixture()
  const r = create({owner:pm.name}); const another = create(); const foreign = task(another)
  const t = task(r,{key:'contract'})
  const revision = r.revision
  assert.equal(task(r,{key:'contract'}).id,t.id); assert.equal(r.revision,revision)
  reject(409,pm,'task.create',{req:r.id,revision,key:'contract',title:'改内容',end:'前端'})
  reject(400,pm,'task.create',{req:r.id,revision,title:'跨范围',end:'前端',dependsOn:[foreign.id]})
  const child = task(r,{dependsOn:[t.id],end:'后端'})
  reject(400,pm,'task.dependencies',{...ref(t),dependsOn:[child.id]})
  reject(409,dev,'task.claim',ref(child))
  const ticket = ref(t)
  claim(t)
  reject(409,second,'task.claim',ticket)
  reject(409,second,'task.claim',ref(t))
  reject(403,admin,'task.deliver',{...ref(t),...delivery})
  reject(400,dev,'task.assist',{...ref(t),helper:dev.name,reason:'自己'})
  update(dev,'task.assist',t,{helper:qa.name,reason:'需要测试账号'})
  assert.equal(r.stage,'待协作'); assert.equal(t.owner,dev.name)
  reject(403,second,'task.resume',ref(t))
  update(qa,'task.resume',t,{reason:'已补齐'})
  assert.equal(t.state,'进行中'); assert.equal(t.assists[0].result,'已补齐')
  deliver(t); verify(t); claim(child)
  assert.equal(data.events.filter(e => e.type === 'task.claim' && e.detail.task === t.id).length,1)
  assert.equal(r.owner,pm.name); assert.deepEqual(r.ends,['前端','后端'])
  assert.equal(child.state,'进行中')
})

test('同列排序和阶段回退不绕开领取、提测、验收或上线', () => {
  const {data,create,update,task,claim,reject,deliver,verify,accept} = fixture()
  const r = create({owner:pm.name}), s = create(), other = create({version:'1.8.0'})
  update(pm,'requirement.move',r,{stage:r.stage,before:s.id})
  assert.deepEqual(data.requirements.map(i=>i.id),[other.id,r.id,s.id])
  reject(409,pm,'requirement.move',{...ref(r),stage:r.stage,before:other.id})
  for (const stage of ['进行中','待测试','已验收','已上线']) reject(409,pm,'requirement.move',{...ref(r),stage})
  for (const stage of ['受阻','待完善','待讨论','待发起人确认','待协作']) {
    update(pm,'requirement.move',r,{stage,reason:'核对范围',owner:author.name})
    assert.equal(r.hold.from,'待领取')
    reject(409,dev,'requirement.claim',ref(r))
    reject(403,dev,'requirement.move',{...ref(r),stage:'待领取'})
    update(author,'requirement.move',r,{stage:'待领取'})
  }
  const t = task(r); claim(t); deliver(t)
  assert.equal(r.stage,'联调中')
  update(pm,'requirement.move',r,{stage:'待测试'})
  assert.equal(t.state,'待测试')
  reject(409,pm,'requirement.accept',ref(r))
  verify(t); accept(r)
  reject(400,pm,'requirement.move',{...ref(r),stage:'待测试'})
  update(pm,'requirement.move',r,{stage:'待测试',reason:'重新体验'})
  assert.equal(r.acceptance,undefined); assert.equal(r.acceptances.length,1)
})

test('等待责任人按提出人身份和实时权限回退，改期不沿用已失权的协调人', () => {
  const {act,data,update,reject} = fixture()
  const r = act(author,'requirement.create',{title:'核对可见列'})
  update(pm,'requirement.schedule',r,{version,owner:dev.name})
  const wait = {stage:'待发起人确认',reason:'核对导出范围'}
  function checkWait(expected) {
    update(pm,'requirement.move',r,wait)
    assert.equal(r.hold.owner,expected.name)
    update(expected,'requirement.move',r,{stage:r.hold.from})
  }
  checkWait(author)
  data.members = data.members.map(m=>m.id===author.id ? {...m,id:'another-member'} : m)
  checkWait(dev)
  data.members = data.members.map(m=>m.id===dev.id ? {...m,profileId:'dev-only',permissions:['develop']} : m)
  reject(400,pm,'requirement.move',{...ref(r),...wait,owner:dev.name})
  checkWait(pm)
  assert.equal(r.owner,dev.name)
  reject(400,pm,'requirement.schedule',{...ref(r),version:'1.8.0'})
  update(pm,'requirement.schedule',r,{version:'1.8.0',owner:second.name})
  assert.equal(r.owner,second.name)
  assert.equal(r.history.at(-1).owner,dev.name)
})

test('独立验证与构建轮次绑定，返工保留失败证据，任何人不可冒签', () => {
  const {create,task,claim,reject,update,deliver,verify,accept} = fixture()
  const r = create()
  reject(409,pm,'requirement.accept',ref(r))
  const own = task(r,{owner:admin.name})
  update(admin,'task.deliver',own,delivery)
  reject(403,admin,'task.verify',{...ref(own),...result})
  verify(own)
  const t = task(r); claim(t)
  reject(400,dev,'task.deliver',{...ref(t),code:'abc'})
  reject(400,dev,'task.deliver',{...ref(t),...delivery,preview:'javascript:void(0)'})
  deliver(t)
  reject(403,dev,'task.verify',{...ref(t),...result})
  reject(409,qa,'task.verify',{...ref(t),...result,build:'older'})
  reject(409,qa,'task.verify',{...ref(t),...result,round:2})
  reject(400,qa,'task.verify',{...ref(t),...result,pass:'true'})
  verify(t,{pass:false,evidence:'隐藏列仍被导出'})
  assert.equal(t.owner,dev.name); assert.equal(t.state,'待返工'); assert.equal(r.stage,'进行中')
  reject(409,second,'task.claim',ref(t))
  claim(t); deliver(t,{code:'def987',build:'export-2'})
  update(qa,'task.integrate',t,{evidence:'联调通过'})
  reject(409,qa,'task.verify',{...ref(t),...result})
  verify(t,{round:2,build:'export-2'})
  assert.equal(t.rounds[0].pass,false); assert.equal(t.rounds[0].verdict,'隐藏列仍被导出')
  assert.equal(t.rounds[1].pass,true); assert.equal(t.rounds[1].tester,qa.name)
  reject(403,qa,'requirement.accept',ref(r))
  accept(r)
  assert.equal(r.stage,'已验收'); assert.equal(r.acceptance.tasks[1].round,2); assert.equal(r.acceptance.by,pm.name)
  reject(409,dev,'task.deliver',{...ref(t),...delivery})
  reject(409,pm,'task.create',{req:r.id,revision:r.revision,title:'任务',end:'测试'})
})

test('验收需关联和项目级阻塞均解除，挂起仍为阻塞，其他任务独立', () => {
  const {data,create,task,claim,reject,deliver,verify,accept} = fixture()
  const r = create(), t = task(r); claim(t); deliver(t); verify(t)
  const other = create(); const foreign = task(other)
  data.bugs.push({id:'BUG-1',req:r.id,state:'已挂起',block:true}, {id:'BUG-2',task:t.id,state:'待复测',block:true},
    {id:'BUG-3',state:'待领取',block:true}, {id:'BUG-4',task:foreign.id,state:'待领取',block:true},
    {id:'BUG-5',req:r.id,state:'待复测',block:false})
  for (const [i,state] of ['已关闭','已撤销','已关闭'].entries()) {
    reject(409,pm,'requirement.accept',ref(r)); data.bugs[i].state=state
  }
  accept(r); assert.equal(r.stage,'已验收')
})

test('条款分批验证、定向复验、改期与预览反馈均保留签收和失败历史', () => {
  const {create,task,claim,reject,update,deliver,verify,accept} = fixture()
  const r = create({criteria:['列顺序','字段权限'],baseline:'https://example.invalid/base',design:'https://example.invalid/design'})
  const t = task(r); claim(t)
  reject(400,dev,'task.deliver',{...ref(t),...delivery,criteria:['列顺序']})
  deliver(t,{expiresAt:'2027-01-01T00:00:00Z'})
  verify(t,{criteria:['列顺序']}); assert.deepEqual(t.needsReview,['字段权限'])
  reject(409,pm,'requirement.accept',ref(r)); verify(t,{criteria:['字段权限']}); accept(r)
  const accepted = structuredClone(r.acceptance)
  update(pm,'requirement.edit',r,{urgent:true})
  assert.deepEqual(r.acceptance,accepted)
  update(qa,'task.invalidate',t,{reason:'字段映射发生变化',criteria:['字段权限']})
  assert.equal(r.acceptance,undefined); assert.equal(t.state,'待测试'); assert.deepEqual(t.needsReview,['字段权限'])
  reject(400,qa,'task.verify',{...ref(t),...result,criteria:['列顺序']})
  verify(t); accept(r)
  const before = ref(t)
  update(pm,'requirement.schedule',r,{version:'1.8.0'})
  assert.equal(r.acceptance,undefined); assert.deepEqual(t.needsReview,r.criteria)
  reject(409,qa,'task.verify',{...before,...result}); verify(t); accept(r)
  assert.deepEqual(r.acceptances[0],accepted); assert.equal(r.acceptance.version,'1.8.0')
  update(pm,'requirement.edit',r,{desc:'导出时保留筛选条件'})
  assert.equal(t.state,'待测试'); assert.equal(t.rounds[0].checks.length,4)
  verify(t); accept(r)
  const feedback = {build:delivery.build,reason:'横屏漏列',path:'列表 → 导出',device:'844 × 390',criterion:'列顺序',region:'右上角'}
  reject(409,pm,'task.feedback',{...ref(t),...feedback,build:'旧构建'})
  update(pm,'task.feedback',t,feedback)
  assert.equal(t.state,'待返工'); assert.equal(r.acceptance,undefined); assert.equal(t.rounds[0].feedback[0].region,'右上角')
  assert.equal(t.rounds[0].invalidations.length,3)
  reject(409,pm,'requirement.accept',ref(r))
  deliver(t,{build:'export-3'}); verify(t,{build:'export-3',round:2}); accept(r)
  assert.equal(r.acceptances.length,5); assert.equal(t.rounds[0].preview,delivery.preview)
})

test('产品决策只解除指定等待，任务去重并分别标明仍在等协助、依赖及其他决定的项', () => {
  const {data,create,task,claim,decide,resolve,reject,update} = fixture()
  const r = create(); const a = task(r), b = task(r), c = task(r,{dependsOn:[a.id]}), d = task(r)
  claim(a); claim(b); claim(d)
  update(dev,'task.assist',a,{helper:qa.name,reason:'测试数据'})
  const first = decide(r,{tasks:[a.id,b.id,c.id,d.id,d.id]})
  const second = decide(r,{task:b.id,title:'是否保留列宽'})
  assert.equal(r.stage,'待协作'); assert.equal(first.tasks.length,4)
  assert.deepEqual(b.pendingDecisions,[first.id,second.id])
  reject(403,dev,'decision.resolve',{...ref(first),answer:'全部'})
  reject(400,pm,'decision.resolve',{...ref(first),answer:'强制通过'})
  resolve(first)
  assert.deepEqual(first.ready,[d.id]); assert.deepEqual(first.blocked,[a.id,b.id,c.id])
  assert.equal(a.state,'待协助'); assert.equal(b.state,'待协助'); assert.equal(c.state,'待领取'); assert.equal(d.state,'进行中')
  assert.deepEqual(b.pendingDecisions,[second.id]); assert.equal(c.owner,'')
  reject(409,pm,'decision.resolve',{...ref(first),answer:'当前页'})
  reject(403,qa,'task.resume',ref(b))
  reject(409,dev,'task.resume',ref(b))
  const before = ref(second)
  update(pm,'requirement.edit',r,{desc:'范围调整'})
  reject(409,pm,'decision.resolve',{...before,answer:'全部'})
  resolve(second); assert.equal(b.state,'进行中'); assert.equal(a.state,'待协助')
  update(qa,'task.resume',a,{reason:'已补齐'})
  assert.equal(r.stage,'进行中')
  const revision = decide(r,{task:d.id,supersedes:first.id})
  reject(409,pm,'decision.create',{req:r.id,revision:r.revision,title:'再次改判',options:['1','2'],supersedes:first.id})
  update(pm,'decision.resolve',revision,{answer:'当前页',reason:'缩小范围'})
  assert.equal(first.supersededBy,revision.id); assert.equal(first.answer,'全部')
  assert.equal(data.events.filter(e => e.type === 'decision.resolve').length,3)
})

test('整项等待、任务等待和人工暂停独立，恢复后仍要求显式领取', () => {
  const {create,task,claim,reject,update,decide,resolve} = fixture()
  const r = create(); const t = task(r); const other = task(create())
  reject(400,pm,'decision.create',{req:r.id,revision:r.revision,title:'决定',options:['1','2'],task:other.id})
  reject(403,author,'decision.create',{req:r.id,revision:r.revision,title:'决定',options:['1','2']})
  const whole = decide(r); assert.equal(r.stage,'待发起人确认')
  const one = decide(r,{task:t.id}); resolve(one)
  assert.deepEqual(one.ready,[]); assert.deepEqual(one.blocked,[t.id]); reject(409,dev,'task.claim',ref(t))
  update(pm,'requirement.move',r,{stage:'受阻',reason:'等新合同'})
  resolve(whole); assert.equal(r.stage,'受阻'); assert.deepEqual(whole.blocked,[t.id])
  reject(409,dev,'task.claim',ref(t))
  update(pm,'requirement.move',r,{stage:r.hold.from})
  assert.equal(t.owner,''); assert.equal(t.state,'待领取'); claim(t); assert.equal(t.owner,dev.name)
})

test('前置交付失效沿硬依赖传递，未涉及任务和仅声明相同资源的任务保持已验证', () => {
  const {create,task,claim,deliver,verify,accept,reject,update} = fixture()
  const r = create()
  const root = task(r,{resources:['规则:字段权限'],criteria:['列顺序']})
  const child = task(r,{dependsOn:[root.id]})
  const nested = task(r,{dependsOn:[root.id,child.id]})
  const independent = task(r,{resources:['规则:字段权限']})
  for (const row of [root,child,nested,independent]) { claim(row); deliver(row); verify(row) }
  accept(r)
  const previous = r.tasks.map(row=>row.revision)
  update(qa,'task.invalidate',root,{reason:'字段权限变化'})
  assert.deepEqual(r.tasks.map(row=>row.state),['待测试','待测试','待测试','已完成'])
  assert.deepEqual(r.tasks.map((row,i)=>row.revision-previous[i]),[1,1,1,0])
  assert.equal(nested.rounds[0].invalidations.length,1)
  assert.match(nested.rounds[0].invalidations[0].reason,new RegExp(root.id))
  reject(409,qa,'task.verify',{...ref(child),...result}); verify(root)
  reject(409,qa,'task.verify',{...ref(nested),...result}); verify(child); verify(nested); accept(r)
  assert.equal(r.stage,'已验收')
  update(pm,'task.feedback',root,{build:delivery.build,reason:'回退变更',path:'列表',device:'桌面',criterion:'列顺序'})
  assert.deepEqual(r.tasks.map(row=>row.state),['待返工','待测试','待测试','已完成'])
  assert.equal(r.acceptance,undefined)
})

test('分页按匹配的唯一需求计数，筛选子任务与当前成员未读时不改快照', () => {
  const {create,task,act,reject,update,data} = fixture()
  const a = create({title:'列表导出',urgent:true,tag:'权限'})
  const b = create({title:'报表导出',urgent:true,tag:'权限'})
  task(a,{title:'导出 CSV',owner:dev.name}); task(a,{title:'导出 Excel',owner:dev.name})
  const pool = create({version:''}); const rejected = create({version:''})
  update(pm,'requirement.reject',rejected,{reason:'待讨论'})
  update(qa,'requirement.comment',a,{body:'字段可见性'})
  update(dev,'requirement.comment',a,{body:'已确认'})
  update(dev,'requirement.comment',b,{body:'已处理'})
  update(pm,'requirement.read',b)
  const before = structuredClone(data)
  const args = {scope:'scheduled',q:'导出',version,urgent:true,tag:'权限',pageSize:1}
  const first = act(pm,'requirement.list',args)
  const second = act(pm,'requirement.list',{...args,page:2})
  assert.equal(first.total,2); assert.deepEqual(first.groups,{'进行中':1,'待领取':1}); assert.equal(first.unread,2)
  assert.equal(first.items[0].id,b.id); assert.equal(second.items[0].id,a.id); assert.equal(second.items[0].unread,2)
  const mine = act(dev,'requirement.list',{...args,unread:true,owner:dev.name,end:'前端'})
  assert.equal(mine.total,1); assert.equal(mine.unread,1); assert.equal(mine.items[0].id,a.id)
  assert.equal(act(pm,'requirement.list',{q:'csv'}).total,1)
  const poolView = act(pm,'requirement.list',{scope:'pool'})
  assert.deepEqual(poolView.groups,{'已否决':1,'待评估':1}); assert.equal(poolView.items[1].id,pool.id)
  reject(400,pm,'requirement.list',{pageSize:201}); reject(400,pm,'requirement.list',{page:0})
  assert.deepEqual(data,before)
})

test('已验证后改判保留前一结论，受影响的构建要求另一次独立验证', () => {
  const {create,task,claim,decide,resolve,deliver,verify,accept,reject,update} = fixture()
  const r = create(), t = task(r)
  claim(t); const d = decide(r,{task:t.id}); resolve(d); deliver(t); verify(t)
  const amendment = decide(r,{supersedes:d.id})
  update(pm,'decision.resolve',amendment,{answer:'当前页',reason:'避免全量数据量过大'})
  assert.equal(d.answer,'全部'); assert.equal(d.supersededBy,amendment.id)
  assert.equal(t.state,'待测试'); assert.ok(t.rounds[0].invalidations[0].reason.includes(amendment.id))
  reject(409,pm,'requirement.accept',ref(r)); verify(t); accept(r)
  assert.equal(t.rounds[0].checks.length,2)
})

test('资源范围与预览有效期保留时区，演示身份不能获得新指派，重复拆分必须匹配原计划', () => {
  const {data,create,task,reject,update,deliver} = fixture()
  data.members.push({...person('样例成员','dev'),example:true})
  const r = create()
  reject(400,pm,'task.create',{req:r.id,revision:r.revision,title:'导出',end:'前端',owner:'样例成员'})
  const fields = {key:'web',resources:['字段规则','字段规则']}
  const t = task(r,fields)
  reject(409,pm,'task.create',{req:r.id,revision:r.revision,key:'web',title:t.title,end:t.end,resources:['其他规则']})
  reject(400,dev,'task.claim',{...ref(t),resourceUntil:'2026-12-01T10:00:00Z'})
  reject(400,dev,'task.claim',{...ref(t),resourceUntil:'2027-02-30T10:00:00Z'})
  reject(400,dev,'task.claim',{...ref(t),resourceUntil:'2027-02-01T10:00:00'})
  update(dev,'task.claim',t,{resources:['接口','字段规则'],resourceUntil:'2026-12-01T20:00:00+08:00'})
  assert.deepEqual(t.resources,['字段规则','接口']); assert.equal(t.resourceUntil,'2026-12-01T12:00:00.000Z')
  assert.equal(task(r,fields).owner,dev.name)
  deliver(t,{expiresAt:'2026-12-02T08:00:00+08:00',preview:'https://example.invalid/preview'})
  assert.equal(t.rounds[0].expiresAt,'2026-12-02T00:00:00.000Z')
  assert.equal(t.rounds[0].preview,'https://example.invalid/preview')
  assert.equal(t.rounds[0].byId,dev.id)
})

test('跨需求合并答复先核验每个范围，同任务只加一次修订，事件采用最终可继续的集合', () => {
  const {data,create,task,claim,decide,update,reject,act} = fixture()
  const r = create(), other = create({version:'1.8.0'})
  const a = task(r), waiting = task(r,{dependsOn:[a.id]}), assisted = task(other)
  claim(assisted)
  update(dev,'task.assist',assisted,{helper:qa.name,reason:'找受限账号'})
  const one = decide(r,{tasks:[a.id,waiting.id]}), two = decide(r,{task:a.id,options:['当前页','全部']})
  const three = decide(other,{task:assisted.id}), different = decide(other,{task:assisted.id,title:'不同的问题'})
  const chosen = [one,two,three].map(ref)
  const answer = {decisions:chosen,answer:'全部',reason:'两端遵循相同导出规则'}
  reject(400,pm,'decision.resolveGroup',{...answer,decisions:[ref(one),ref(different)]})
  reject(400,pm,'decision.resolveGroup',{...answer,decisions:[ref(one),ref(one)]})
  reject(400,pm,'decision.resolveGroup',{...answer,reason:''})
  data.versions[1].state = '已上线'
  reject(409,pm,'decision.resolveGroup',answer)
  data.versions[1].state = '进行中'
  const prior = a.revision
  const result = act(pm,'decision.resolveGroup',answer)
  assert.deepEqual(result.ready,[a.id]); assert.deepEqual(result.blocked,[waiting.id,assisted.id])
  assert.equal(a.revision,prior+1); assert.equal(a.state,'待领取')
  assert.equal(assisted.helper,qa.name); assert.deepEqual(assisted.pendingDecisions,[different.id])
  assert.deepEqual(result.decisions.map(x=>x.id),chosen.map(x=>x.id))
  for (const row of result.decisions) {
    const event = data.events.filter(e=>e.type==='decision.resolve' && e.detail.id===row.id)
    assert.equal(event.length,1); assert.deepEqual(event[0].detail.ready,row.ready); assert.deepEqual(event[0].detail.blocked,row.blocked)
  }
  assert.deepEqual(one.ready,[a.id]); assert.deepEqual(two.ready,[a.id]); assert.deepEqual(three.ready,[])
  reject(409,pm,'decision.resolveGroup',answer)
})

test('换条款后复核当前约定与交付额外用例，原条款仍可追溯，旧范围通过记录不能签收', () => {
  const {create,task,claim,deliver,verify,accept,reject,update} = fixture()
  const r = create({criteria:['保留筛选','原表头']})
  const t = task(r); claim(t); deliver(t,{criteria:['保留筛选','原表头','空列表']})
  verify(t,{criteria:['保留筛选']})
  assert.deepEqual(t.needsReview,['原表头','空列表'])
  update(pm,'requirement.edit',r,{criteria:['保留筛选','可见表头']})
  assert.deepEqual(t.needsReview,['保留筛选','可见表头','空列表'])
  assert.deepEqual(t.rounds[0].criteria,['保留筛选','原表头','空列表'])
  reject(400,qa,'task.verify',{...ref(t),...result,criteria:['原表头']})
  verify(t,{criteria:['保留筛选','可见表头']}); reject(409,pm,'requirement.accept',ref(r))
  verify(t,{criteria:['空列表']})
  const last = t.rounds[0].checks.at(-1)
  assert.equal(last.scopeRevision,2)
  last.scopeRevision = 1
  reject(409,pm,'requirement.accept',ref(r))
  last.scopeRevision = 2
  accept(r); assert.equal(r.acceptance.scopeRevision,2)
})

test('版本阶段限定新建时直排、从池排期和已排期改期，待发布仍可接收新需求', () => {
  const {data,create,reject,update} = fixture()
  const pool = create({version:''}), current = create()
  const target = data.versions[1]
  for (const state of ['草拟','复盘','已上线','已归档']) {
    target.state = state
    reject(409,pm,'requirement.create',{title:'直排',version:target.name})
    for (const r of [pool,current]) reject(409,pm,'requirement.schedule',{...ref(r),version:target.name})
  }
  target.state = '待发布'
  for (const r of [pool,current]) assert.equal(update(pm,'requirement.schedule',r,{version:target.name}).version,target.name)
  assert.equal(create({version:target.name}).state,'已排期')
})

test('R15 跨需求同规则及工作树提示，双向协商和解除保留快照，不改变领取归属和硬依赖', () => {
  const {create,task,update,reject,deliver,verify,ctx} = fixture()
  const left = create(), right = create({version:'1.8.0'})
  const a = task(left,{key:'web',resources:['规则/导出','模块/Admin',' 模块/admin '],worktree:'Tree-A'})
  const b = task(right,{owner:second.name,resources:['规则/导出','模块/表格'],worktree:'tree-a'})
  assert.deepEqual(a.resources,['规则/导出','模块/Admin'])
  reject(409,pm,'task.create',{req:left.id,revision:left.revision,title:a.title,end:'前端',key:'web',worktree:'tree-b',resources:a.resources})
  reject(400,dev,'task.claim',{...ref(a),worktree:'/Users/test/tmp'})
  update(dev,'task.claim',a,{resourceUntil:'2026-12-01T19:00:00+08:00'})
  const msg = (peer,state='协商中') => ({peer:peer.id,peerRevision:peer.revision,state,reason:'一方写接口，另一方先对照协议'})
  const firstRef = ref(a)
  reject(403,qa,'task.negotiate',{...ref(a),...msg(b)})
  reject(400,pm,'task.negotiate',{...ref(a),...msg(a)})
  reject(400,pm,'task.negotiate',{...ref(a),...msg(b),reason:''})
  reject(409,dev,'task.negotiate',{...ref(a),...msg(b),peerRevision:b.revision+1})
  const initialLeft = left.revision, initialRight = right.revision
  update(dev,'task.negotiate',a,msg(b))
  assert.equal(left.revision,initialLeft+1); assert.equal(right.revision,initialRight+1)
  assert.equal(a.negotiations[0].byId,dev.id)
  assert.deepEqual(new Set(a.negotiations[0].common),new Set(['规则/导出','工作树/Tree-A']))
  assert.equal(a.negotiations[0].left.resourceUntil,'2026-12-01T11:00:00.000Z')
  assert.deepEqual(a.negotiations,b.negotiations)
  reject(409,second,'task.negotiate',{...firstRef,...msg(b,'已解除')})
  update(second,'task.negotiate',b,msg(a,'已解除'))
  reject(409,dev,'task.negotiate',{...ref(a),...msg(b,'已解除')})
  assert.deepEqual(a.negotiations.map(row=>row.state),['协商中','已解除'])
  assert.equal(b.negotiations[1].byId,second.id)
  assert.equal(a.state,'进行中'); assert.equal(b.owner,second.name); assert.deepEqual(a.dependsOn,[])
  const old = structuredClone(a.negotiations)
  reject(403,second,'task.resources',{...ref(a),resources:[],reason:'无权操作'})
  reject(400,dev,'task.resources',{...ref(a),worktree:'..',reason:'提交路径'})
  reject(400,dev,'task.resources',{...ref(a),resourceUntil:ctx.now,reason:'已到期'})
  update(dev,'task.resources',a,{resources:['模块/新建'],reason:'移出规则'})
  assert.equal(a.worktree,'Tree-A'); assert.equal(a.resourceUntil,'2026-12-01T11:00:00.000Z')
  assert.notEqual(a.resourceRevision,old[1].right.resourceRevision)
  update(dev,'task.negotiate',a,msg(b,'已解除'))
  assert.deepEqual(a.negotiations[2].common,['工作树/Tree-A'])
  assert.deepEqual(a.negotiations.slice(0,2),old)
  update(dev,'task.resources',a,{resources:[],worktree:'',resourceUntil:'',reason:'交回占用'})
  reject(409,pm,'task.negotiate',{...ref(a),...msg(b)})
  assert.equal(a.resourceHistory.at(-1).reason,'交回占用')
  assert.equal(a.resourceHistory[1].worktree,'Tree-A')
  update(dev,'task.resources',a,{resources:['规则/导出'],resourceUntil:'2026-12-01T10:05:00Z',reason:'再次开发'})
  ctx.now='2026-12-01T10:05:00.000Z'
  reject(409,dev,'task.negotiate',{...ref(a),...msg(b)})
  update(dev,'task.resources',a,{resourceUntil:'',reason:'延期'})
  update(dev,'task.negotiate',a,msg(b))
  deliver(a); verify(a)
  assert.equal(a.resourceUntil,ctx.now); assert.equal(a.owner,dev.name)
  reject(409,dev,'task.resources',{...ref(a),resources:['已完成'],reason:'迟到'})
  update(qa,'task.invalidate',a,{reason:'核对协议'})
  reject(409,dev,'task.negotiate',{...ref(a),...msg(b)})
})

test('R15 工作树与自由标签分开，同一任务对可重开提示，前置未完成仍不可领取', () => {
  const {create,task,update,reject} = fixture()
  const r = create()
  const a = task(r,{owner:dev.name,worktree:'api'})
  const b = task(r,{owner:second.name,resources:['工作树/api']})
  const c = task(r,{dependsOn:[a.id],worktree:'api'})
  const note = state => ({peer:b.id,peerRevision:b.revision,state,reason:'拆分相邻文件'})
  reject(409,dev,'task.negotiate',{...ref(a),...note('协商中')})
  update(second,'task.resources',b,{worktree:'API',reason:'迁入同工作树'})
  const before = r.revision
  for (const step of ['已解除','协商中']) update(dev,'task.negotiate',a,note(step))
  assert.equal(r.revision,before+2); assert.equal(a.negotiations.at(-1).state,'协商中')
  reject(409,second,'task.claim',ref(c))
})

test('R17 按条款核对接口与结构，变更仅失效命中项，检查索引防止同毫秒旧结论重新放行', () => {
  const {create,task,claim,deliver,verify,accept,update,reject} = fixture()
  const r = create({criteria:['筛选','排序','表头']})
  const t = task(r); claim(t)
  const terms = [ {criterion:'筛选',api:'过滤-v1',schema:'条件-v1'}, {criterion:'排序',environment:'桌面'} ]
  reject(400,dev,'task.deliver',{...ref(t),...delivery,basis:[{criterion:'多余'}]})
  reject(400,dev,'task.deliver',{...ref(t),...delivery,basis:[terms[0],terms[0]]})
  deliver(t,{api:'字段-v1',schema:'表格-v1',environment:'平板',basis:terms})
  const d = t.rounds[0]
  assert.deepEqual(d.basis.map(x=>[x.criterion,x.api,x.schema,x.environment]),[
    ['筛选','过滤-v1','条件-v1','平板'],['排序','字段-v1','表格-v1','桌面'],['表头','字段-v1','表格-v1','平板']])
  verify(t); accept(r)
  const original = structuredClone(d.checks[0])
  const change = {kind:'api',from:'过滤-v1',to:'过滤-v2',reason:'过滤方式改变',build:d.build,round:1}
  reject(403,dev,'task.changeBasis',{...ref(t),...change})
  reject(409,pm,'task.changeBasis',{...ref(t),...change,round:2})
  reject(400,qa,'task.changeBasis',{...ref(t),...change,kind:'other'})
  update(qa,'task.changeBasis',t,change)
  assert.deepEqual(t.needsReview,['筛选']); assert.equal(r.acceptance,undefined)
  assert.equal(d.changes[0].before[0].api,'过滤-v1'); assert.equal(d.changes[0].after[0].api,'过滤-v2')
  assert.deepEqual(d.checks[0],original); assert.equal(d.invalidations[0].afterChecks,1)
  reject(400,qa,'task.verify',{...ref(t),...result,criteria:['排序']})
  verify(t); assert.equal(d.checks[1].basis[0].api,'过滤-v2')
  update(pm,'task.changeBasis',t,{...change,from:'过滤-v2',to:'过滤-v1',reason:'回退到原接口'})
  verify(t)
  const latest = d.checks.pop()
  assert.equal(latest.time,d.checks[0].time)
  reject(409,pm,'requirement.accept',ref(r))
  d.checks.push(latest); accept(r)
  update(pm,'task.changeBasis',t,{...change,kind:'schema',from:'表格-v1',to:'表格-v2'})
  assert.deepEqual(t.needsReview,['排序','表头']); verify(t,{criteria:['表头']})
  update(qa,'task.changeBasis',t,{...change,kind:'environment',from:'平板',to:'手机'})
  assert.deepEqual(t.needsReview,['排序','筛选','表头']); verify(t)
  const current = d.checks.at(-1).basis[0]
  assert.equal(current.schema,'表格-v2'); current.schema='过时结构'
  reject(409,pm,'requirement.accept',ref(r))
  current.schema='表格-v2'; accept(r)
  assert.equal(r.acceptances.length,3); assert.deepEqual(d.checks[0],original)
})

test('R17 影响未定位时人工确认与独立复验分开，已命中和未首次验证的条款不得遗漏', () => {
  const {create,task,claim,deliver,verify,accept,reject,update} = fixture()
  const r = create({criteria:['筛选','排序','表头']})
  const t = task(r), down = task(r,{dependsOn:[t.id]}), other = task(r)
  for (const item of [t,down,other]) {
    claim(item); deliver(item,{basis:[{criterion:'筛选',api:'筛选-v1'},{criterion:'排序',api:'排序-v1'}]}); verify(item)
  }
  accept(r)
  const change = {build:t.build,round:1,kind:'api',from:'筛选-v1',to:'筛选-v2',reason:'核对隐藏字段'}
  update(qa,'task.changeBasis',t,change)
  assert.equal(t.pendingImpact.state,'待人工复核'); assert.equal(t.state,'待测试')
  assert.equal(down.state,'待测试'); assert.equal(other.state,'已完成'); assert.equal(r.acceptance,undefined)
  reject(409,qa,'task.verify',{...ref(t),...result})
  reject(409,pm,'task.changeBasis',{...ref(t),...change})
  reject(409,pm,'requirement.accept',ref(r))
  const confirm = {build:t.build,round:1,criteria:['表头'],reason:'表头也读取同一个接口'}
  reject(403,dev,'task.reviewImpact',{...ref(t),...confirm})
  reject(400,pm,'task.reviewImpact',{...ref(t),...confirm,criteria:[]})
  reject(400,qa,'task.reviewImpact',{...ref(t),...confirm,criteria:['不存在']})
  update(pm,'task.reviewImpact',t,confirm)
  assert.equal(t.pendingImpact,undefined); assert.deepEqual(t.needsReview,['筛选','表头'])
  const d = t.rounds[0]
  assert.deepEqual(d.changes.map(c=>c.state),['待人工复核','已人工复核'])
  assert.equal(d.changes[1].by,pm.name); assert.equal(d.basis[1].api,'排序-v1')
  reject(409,qa,'task.verify',{...ref(down),...result})
  verify(t); verify(down); accept(r)
  update(qa,'task.changeBasis',other,{...change,kind:'environment',from:'',to:'桌面'})
  update(pm,'task.reviewImpact',other,{...confirm,criteria:['排序']})
  assert.deepEqual(other.needsReview,['排序']); verify(other)
  const first = task(r); claim(first); deliver(first)
  update(pm,'task.changeBasis',first,{...change,from:''})
  update(qa,'task.reviewImpact',first,confirm)
  assert.deepEqual(first.needsReview,r.criteria)
  verify(first); accept(r)
})

test('R11 只允许当前有效条款退回，等于有效截止时间即只读，预览证据及历史签收保留', () => {
  const {ctx,create,task,claim,deliver,verify,accept,reject,update} = fixture()
  const r = create({criteria:['原条款']})
  const t = task(r); claim(t)
  deliver(t,{criteria:['原条款','额外检查'],api:'列-v1',expiresAt:'2026-12-01T18:01:00+08:00'})
  verify(t); accept(r)
  update(pm,'requirement.edit',r,{criteria:['现条款']})
  verify(t); accept(r)
  const feedback = {build:t.build,round:1,code:t.code,path:'列表→查看',device:'390×844',criterion:'额外检查',reason:'遮挡',region:'20,40,100,10'}
  for (const criterion of ['原条款','虚构','整体复核']) {
    reject(400,pm,'task.feedback',{...ref(t),...feedback,criterion})
    reject(400,qa,'task.invalidate',{...ref(t),criteria:[criterion],reason:'重新检查'})
  }
  ctx.now = '2026-12-01T10:01:00.000Z'
  reject(409,pm,'task.feedback',{...ref(t),...feedback})
  assert.equal(t.rounds[0].checks.length,2); assert.equal(r.acceptances.length,2)
  ctx.now = '2026-12-01T10:00:59.999Z'
  update(pm,'task.feedback',t,feedback)
  const note = t.rounds[0].feedback[0]
  assert.equal(note.criterion,'额外检查'); assert.equal(note.scopeRevision,2)
  assert.equal(note.basis.api,'列-v1'); assert.equal(note.round,1); assert.equal(note.code,t.code)
  assert.equal(t.state,'待返工'); assert.equal(r.acceptance,undefined)
})

const handoff = {checked:true,reason:'本轮开发者调整',summary:'已准备字段清单',next:'补齐隐藏列校验',evidence:'列清单 v2',risk:'注意旧客户端'}

test('R06 / R14 真人交回保留协助、决定和硬依赖，产品可释放预分配，不替执行端开工', () => {
  const {data,create,task,update,claim,decide,resolve,reject,deliver,verify}=fixture()
  const r=create({owner:dev.name})
  const first=task(r,{resources:['规则/字段']})
  const assigned=task(r,{owner:second.name,dependsOn:[first.id]})
  assert.equal(assigned.state,'待领取')
  const prior=assigned.revision
  update(pm,'task.handoff',assigned,handoff)
  assert.equal(assigned.owner,''); assert.equal(assigned.revision,prior+1)
  assert.equal(data.handoffs[0].previousOwner,second.name); assert.equal(data.handoffs[0].by,pm.name)
  assert.equal(data.handoffs[0].fromOwnerId,second.id); assert.equal(data.events.at(-1).detail.handoffId,data.handoffs[0].id)
  assert.equal(data.handoffs[0].workRevision,assigned.revision); assert.deepEqual(assigned.dependsOn,[first.id])
  reject(409,second,'task.claim',ref(assigned))
  update(dev,'task.claim',first,{worktree:'table-view',resources:['组件/侧栏']})
  update(dev,'task.assist',first,{helper:qa.name,reason:'补充输入样例'})
  const pending=decide(r,{task:first.id})
  for(const actor of [author,qa,second]) reject(403,actor,'task.handoff',{...ref(first),...handoff})
  for(const bad of [{checked:false},{checked:1},{reason:''},{summary:' '},{next:''},{risk:'a'.repeat(4001)}]) {
    reject(400,dev,'task.handoff',{...ref(first),...handoff,...bad})
  }
  update(dev,'task.handoff',first,handoff)
  assert.equal(first.owner,''); assert.equal(first.claimedAt,undefined); assert.equal(first.state,'待协助')
  assert.equal(first.resumeState,'待领取'); assert.equal(first.worktree,''); assert.deepEqual(first.resources,['规则/字段'])
  assert.equal(r.owner,dev.name); assert.deepEqual(first.pendingDecisions,[pending.id]); assert.equal(first.helper,qa.name)
  assert.equal(data.runs.length,0); assert.equal(data.handoffs.length,2)
  assert.equal(data.handoffs[1].kind,'task'); assert.equal(data.handoffs[1].action,'develop')
  assert.equal(data.handoffs[1].runId,''); assert.equal(data.handoffs[1].byId,dev.id)
  assert.equal(data.handoffs[1].workId,first.id); assert.equal(data.handoffs[1].round,0)
  resolve(pending); reject(409,dev,'task.claim',ref(first))
  update(qa,'task.resume',first,{reason:'已提供样例'})
  assert.equal(first.state,'待领取'); claim(first); deliver(first)
  reject(409,dev,'task.handoff',{...ref(first),...handoff})
  verify(first); reject(409,pm,'task.handoff',{...ref(first),...handoff})
  update(second,'task.claim',assigned); assert.equal(assigned.owner,second.name)
  assert.equal(data.handoffs.length,2); assert.equal(r.tasks.length,2)
})

test('R14 真人返工可交回，原开发与失败轮次保留。冻结、接管、等待或失败均须核对原运行', () => {
  const {data,create,task,claim,deliver,verify,reject,update}=fixture()
  const r=create(), t=task(r); claim(t); deliver(t); verify(t,{pass:false})
  const rejected=structuredClone(t.rounds[0])
  for (const state of ['运行中','已暂停','已撤销','状态未知','已接管','已失败','等待中']) {
    data.runs.push({kind:'task',workId:t.id,action:'develop',state,takenBy:dev.name})
    for (const who of [dev,pm]) reject(409,who,'task.handoff',{...ref(t),...handoff})
  }
  assert.equal(data.handoffs.length,0)
  data.runs.at(-1).state='已交回'
  update(pm,'task.handoff',t,handoff)
  assert.equal(data.handoffs[0].round,1); assert.equal(t.state,'待领取')
  update(second,'task.claim',t); update(second,'task.deliver',t,{...delivery,build:'new'})
  verify(t,{round:2,build:'new'})
  assert.deepEqual(t.rounds[0],rejected); assert.equal(t.rounds[1].by,second.name)
})

test('R06 需求协调人通过原版本排期解除，保留身份历史且不绕过未核对的计划运行', () => {
  const {data,create,update,reject}=fixture()
  const r=create(); update(dev,'requirement.claim',r)
  assert.equal(r.owner,dev.name); assert.equal(r.stage,'进行中')
  const release={version:r.version,owner:''}
  update(pm,'requirement.schedule',r,release)
  assert.equal(r.owner,''); assert.equal(r.claimedAt,undefined); assert.equal(r.stage,'待领取')
  assert.equal(r.history.at(-1).owner,dev.name); assert.equal(r.scopeRevision,1)
  update(second,'requirement.claim',r)
  data.runs.push({kind:'requirement',workId:r.id,state:'已接管',action:'plan',takenBy:second.name})
  reject(409,pm,'requirement.schedule',{...ref(r),...release})
  assert.equal(r.owner,second.name)
})

test('R11 未声明条款的构建只用整体复核，旧版无预览自由描述留作备注', () => {
  const {create,task,claim,deliver,reject,update}=fixture()
  const r=create(), a=task(r), b=task(r)
  claim(a); claim(b); deliver(a,{preview:''}); deliver(b)
  const note={build:a.build,path:'列表',device:'手机',reason:'字段遗漏',criterion:'备注性描述'}
  reject(400,pm,'task.feedback',{...ref(a),...note,code:a.code,round:1})
  reject(400,pm,'task.feedback',{...ref(b),...note})
  update(pm,'task.feedback',b,{...note,criterion:'整体复核',round:1,code:b.code})
  update(pm,'task.feedback',a,note)
  assert.equal(a.rounds[0].feedback[0].criterionNote,note.criterion)
  for(const t of [a,b]){
    const feedback=t.rounds[0].feedback[0]
    assert.equal(feedback.criterion,'整体复核'); assert.equal(feedback.basis.criterion,'整体复核')
  }
})


function reservedAgent() {
  const f=fixture()
  const agent={id:'agent-web',name:'预指派开发端',kind:'agent',role:'agent',capabilities:['develop'],
    issuedBy:pm.id,expiresAt:'2026-12-02T00:00:00.000Z'}
  f.data.members.push({...agent});f.data.agents.push({...agent})
  const r=f.create(),t=f.task(r,{owner:agent.name,assignedToId:dev.id})
  return {...f,agent,r,t}
}

test('R14 解除未领取的预指派仍需 PM/admin 核对，不改变未决等待，也不信任请求中的原身份',()=>{
  const {data,agent,r,t,reject,decide,resolve,claim,update}=reservedAgent()
  assert.equal(t.assignedToId,agent.id)
  const pending=decide(r,{task:t.id})
  const payload={...ref(t),...handoff,fromOwner:dev.name,fromOwnerId:dev.id,by:dev.name}
  for(const actor of [agent,dev,qa,author]) reject(403,actor,'task.handoff',payload)
  for(const change of [{checked:false},{checked:'true'},{summary:''},{next:''},{reason:''}]) {
    reject(400,pm,'task.handoff',{...payload,...change})
  }
  update(admin,'task.handoff',t,payload)
  assert.equal(t.owner,'');assert.equal(t.state,'待协助');assert.equal(t.resumeState,'待领取')
  assert.deepEqual(t.pendingDecisions,[pending.id]);assert.equal(data.runs.length,0)
  const h=data.handoffs[0]
  assert.equal(h.by,admin.name);assert.equal(h.fromOwner,agent.name);assert.equal(h.fromOwnerId,agent.id)
  assert.equal(h.checked,true);assert.equal(h.runId,'');assert.equal(h.round,0)
  reject(409,pm,'task.handoff',{...ref(t),...handoff})
  reject(409,dev,'task.claim',ref(t));resolve(pending);claim(t);assert.equal(t.owner,dev.name)
})

test('R14 不能冒领样例、身份不匹配的预指派、领取痕迹和任何既有运行',()=>{
  const {agent,t,data,reject}=reservedAgent()
  const denied=()=>reject(409,pm,'task.handoff',{...ref(t),...handoff,assignedTo:agent.name,assignedToId:agent.id})
  for(const change of [{assignedTo:'另一端'},{assignedToId:dev.id},{claimedAt:'2026-12-01T10:00:00Z'},
    {state:'进行中'},{state:'待返工'},{state:'已完成',resumeState:'待领取'},{rounds:[{by:agent.name}]},
    {code:'already-delivered'},{build:'already-built'},{round:1}]) {
    const copy=structuredClone(t)
    Object.assign(t,change);denied()
    for(const key of Object.keys(change))delete t[key]
    Object.assign(t,copy)
  }
  for(const state of ['已交回','已完成','运行中','已接管','已暂停','已撤销','状态未知','已失败','等待中']) {
    data.runs=[{kind:'task',workId:t.id,state,action:'develop'}];denied()
  }
  data.runs=[{workId:t.id,state:'已暂停'}];denied();data.runs=[]
  const original=data.members.pop()
  for(const change of [{example:true},{id:'mismatch'},{kind:'human'}]) {
    data.members.push({...original,...change});denied();data.members.pop()
  }
  data.agents=[{...agent,example:true}];denied()
  data.agents=[];denied();data.members.push(original);denied()
  assert.equal(data.handoffs.length,0)
})

test('R14 真人移出后复验驳回只能依最新真人交付核对，不能按未知姓名、Agent 或其他成员的交付交回',()=>{
  const {data,create,task,claim,deliver,verify,update,reject}=fixture()
  const t=task(create());claim(t);deliver(t);verify(t)
  data.members=data.members.filter(m=>m.id!==dev.id)
  update(qa,'task.invalidate',t,{reason:'移动端需复验'})
  verify(t,{pass:false,evidence:'列标题截断'})
  const original=structuredClone(t.rounds[0])
  const payload={...ref(t),...handoff}
  reject(403,qa,'task.handoff',payload)
  for(const change of [{by:second.name},{byId:''},{byId:second.id},{issuedBy:pm.id}]) {
    t.rounds[0]={...original,...change};reject(409,pm,'task.handoff',payload)
  }
  t.rounds[0]=original
  data.agents=[{id:dev.id,name:'曾用名',kind:'agent'}];reject(409,pm,'task.handoff',payload)
  data.agents=[]
  data.runs=[{kind:'task',workId:t.id,state:'已暂停',action:'develop'}];reject(409,pm,'task.handoff',payload)
  data.runs=[]
  update(pm,'task.handoff',t,handoff)
  assert.deepEqual(t.rounds[0],original);assert.equal(data.handoffs[0].fromOwnerId,dev.id);assert.equal(t.state,'待领取')
})

test('协作提效 · 连续评论不打断编辑，业务变化和已读仍校验修订',()=>{
  const {create,act,reject}=fixture(),r=create(),initial=ref(r)
  for(const who of [dev,qa])act(who,'requirement.comment',{...initial,body:'更新进展'})
  reject(409,pm,'requirement.read',initial)
  act(pm,'requirement.edit',{...initial,desc:'只导出有权字段'})
  act(dev,'requirement.comment',{...ref(r),body:'已收到'})
  reject(409,pm,'requirement.edit',{...initial,desc:'旧草稿'})
  assert.equal(r.comments.length,3)
  assert.equal(r.desc,'只导出有权字段')
})

test('协作提效 · 拆分可跨过新评论，拆分后旧草稿仍须核对任务变化',()=>{
  const {create,act,reject}=fixture(),r=create(),initial=ref(r)
  act(dev,'requirement.comment',{...initial,body:'沿用现有导出接口'})
  const beforeSplit=ref(r)
  act(pm,'task.create',{req:r.id,revision:initial.revision,key:'with-comments',items:[
    {title:'列选择',end:'前端'},{title:'筛选查询',end:'后端'}
  ]})
  assert.equal(r.tasks.length,2)
  reject(409,pm,'requirement.edit',{...initial,desc:'拆分前的草稿'})
  const afterSplit=ref(r)
  act(dev,'requirement.comment',{...afterSplit,body:'任务已领取'})
  reject(409,pm,'requirement.edit',{...beforeSplit,desc:'旧版本'})
  act(pm,'requirement.edit',{...afterSplit,desc:'已核对拆分'})
  assert.equal(r.desc,'已核对拆分')
})

test('协作提效 · 标题末尾句号不撤验，条款变更仍须复验',()=>{
  const {create,task,claim,deliver,verify,accept,update}=fixture()
  const r=create({criteria:['保留筛选']})
  const rows=['前端','后端','数据'].map(end=>task(r,{end}))
  for(const t of rows){claim(t);deliver(t);verify(t)}
  accept(r)
  const before=structuredClone([r.acceptance,r.scopeRevision,r.tasks])
  update(pm,'requirement.edit',r,{title:r.title+'。'})
  assert.deepEqual([r.acceptance,r.scopeRevision,r.tasks],before)
  update(pm,'requirement.edit',r,{criteria:['保留筛选','权限校验']})
  assert.equal(r.acceptance,undefined)
  assert.ok(rows.every(t=>t.state==='待测试'&&t.needsReview.includes('权限校验')))
})

test('协作提效 · 多行拆分原子性、开放问题、局部等待与旧调用的整条暂停',()=>{
  const {create,act,claim,reject,update,deliver,verify,accept}=fixture()
  const r=create(),items=['前端','后端','数据'].map(end=>({title:end+'处理',end}))
  const batch={key:'batch',req:r.id,revision:r.revision,items}
  reject(400,pm,'task.create',{...batch,items:[items[0],{title:''}]})
  const t=act(pm,'task.create',batch)
  assert.deepEqual(t.createdIds,r.tasks.map(x=>x.id))
  const ask=(opts={})=>act(pm,'decision.create',{req:r.id,revision:r.revision,title:'如何处理？',...opts})
  const question=ask({informational:true})
  const local=ask({tasks:[t.id]})
  reject(409,dev,'task.claim',ref(r.tasks[0]))
  claim(r.tasks[1])
  const all=ask()
  reject(409,dev,'task.claim',ref(r.tasks[2]))
  assert.deepEqual(update(pm,'decision.resolve',local,{answer:'按可见列'}).blocked,[t.id])
  update(pm,'decision.resolve',all,{answer:'继续'})
  claim(r.tasks[0]);claim(r.tasks[2])
  for(const task of r.tasks){deliver(task);verify(task)}
  reject(409,pm,'requirement.accept',{...ref(r),note:'仍有问题'})
  const result=update(pm,'decision.resolve',question,{answer:'保留筛选'})
  assert.deepEqual([result.ready,result.blocked],[[],[]])
  accept(r)
})
