import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import * as automation from '../server/automation/index.ts'
import { workDetail } from '../server/automation/task-list.ts'
import { handle as bugCommand } from '../server/extra/index.ts'
import { handle as work } from '../server/work/index.ts'

const admin = { id:'pm', name:'项目负责人', kind:'human', role:'admin' }
const dev = { id:'dev', name:'研发成员', kind:'human', role:'dev' }
const qa = { id:'qa', name:'测试成员', kind:'human', role:'qa' }
const agent = (name, ...capabilities) => ({ id:name, name, kind:'agent', role:'agent', capabilities,
  expiresAt:'2031-02-01T00:00:00Z', issuedBy:admin.id })
const a = agent('执行甲',...automation.CAPABILITIES)
const b = agent('执行乙','fix','verify','maintain')
const ref = item => ({id:item.id,revision:item.revision})
const lease = ticket => ({ ...ref(ticket.run), lease:ticket.lease })
const code = status => e => e.status === status
const maintenance = {source:'CI', key:'smoke', title:'列表导出回归'}
const bug = { title:'隐藏列导出', desc:'切换列后导出，隐藏字段仍存在', expect:'仅导出可见字段', block:true }

// Recreate the root's synchronous dispatch contract, including rollback. The
// business handlers are real. HTTP/PG/idempotency are separate integration checks.
function fixture({mode='auto', ...limits} = {}) {
  const data = emptyData()
  const ctx = { data, actor:admin, projectId:'project', prefix:'DF', now:'2031-01-01T00:00:00.000Z',
    emit(type,detail) { data.events.push({type,subject:detail.id ?? detail.workId,revision:detail.revision,time:ctx.now}) },
    dispatch(type,p) {
      automation.guard(ctx,type,p)
      if (/^(task|requirement|decision)[.]/.test(type)) return work(ctx,type,p)
      if (type.startsWith('bug.')) return bugCommand(ctx,type,p)
      return automation.handle(ctx,type,p)
    } }
  data.members = structuredClone([admin,dev,qa,a,b]); data.agents = structuredClone([a,b])
  function act(actor,type,p={}) {
    const before = structuredClone(data)
    ctx.actor = actor
    try { return structuredClone(ctx.dispatch(type,p)) }
    catch(e) { Object.assign(data,before); throw e }
  }
  function view(actor) {
    const copy = structuredClone(data)
    automation.publicData({...ctx,data:copy,actor})
    return copy
  }
  const tick = ms => {ctx.now = new Date(Date.parse(ctx.now) + ms).toISOString()}
  const exec = (actor,ticket,command,payload) => act(actor,'automation.execute',{...lease(ticket),command,payload})
  const add = (p={}) => act(admin,'automation.maintenance',{...maintenance,...p})
  const next = (actor=a,extra={}) => act(actor,'automation.next',extra)
  const policy = (updates={}) => act(admin,'automation.policy',{ id:'default', revision:data.policies[0]?.revision ?? 0, mode, ...updates })
  policy(limits)
  return {ctx,act,view,tick,exec,add,next,policy,data}
}

test('默认关闭、混合领取、去重、到期、规则裁剪及收紧后冻结', () => {
  const f = fixture({mode:'manual'})
  const scheduled = f.add({ dueAt:'2031-01-01T00:00:01Z', end:'前端' })
  assert.equal(f.add().id,scheduled.id)
  assert.equal(f.data.maintenance.length,1)
  assert.throws(()=>f.next(),code(403))
  f.policy({mode:'mixed',ends:['后端']})
  assert.throws(()=>f.next(),code(403))
  assert.equal(f.view(a).queue.length,0)
  f.policy({mode:'mixed',ends:['前端']})
  const request = {...ref(scheduled),kind:'maintenance'}
  assert.throws(()=>f.act(a,'automation.claim',request),code(409))
  f.tick(1000)
  const t = f.act(a,'automation.claim',request)
  assert.equal(t.item.owner,a.name)
  f.policy({mode:'auto',capabilities:['fix']})
  assert.equal(f.data.runs[0].state,'已暂停')
  assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(403))
  assert.equal(f.view(a).maintenance.length,0)
})

test('同一执行权、心跳、冲突提示、接续、并发上限与晚到回写', () => {
  const f = fixture({maxConcurrent:2,leaseSeconds:10,maxMinutes:1})
  const first = f.add(); f.add({key:'two'}); f.add({key:'three'})
  const t = f.next(a,{workspace:'tree-1',resources:['API:export']})
  const stale = lease(t)
  assert.throws(()=>f.act(b,'automation.claim',{...ref(first),kind:'maintenance'}),code(409))
  assert.throws(()=>f.act(b,'automation.renew',stale),code(403))
  assert.throws(()=>f.act(a,'automation.renew',{...stale,lease:'wrong'}),code(403))
  const other = f.next(b,{resources:['API:export']})
  assert.deepEqual(other.run.conflicts[0].resources,['API:export'])
  assert.equal(f.next(),null)
  f.tick(1000)
  t.run = f.act(a,'automation.renew',stale)
  assert.equal(t.run.progress,'')
  assert.equal(t.run.expiresAt,'2031-01-01T00:00:11.000Z')
  assert.throws(()=>f.act(a,'automation.progress',{...stale,progress:'迟到'}),code(409))
  t.run = f.act(a,'automation.progress',{...lease(t),progress:'完成筛选用例',next:'空列表'})
  t.run = f.act(a,'automation.handoff',{...lease(t),summary:'已运行 3 项',next:'请继续空列表'})
  assert.throws(()=>f.exec(a,t,'maintenance.complete',{...ref(other.item),evidence:'越权'}),code(403))
  const done = f.exec(a,t,'maintenance.complete',{...ref(t.item),evidence:'4/4 通过'})
  assert.equal(done.result.state,'已完成')
  assert.equal(f.data.handoffs.length,1)
  assert.throws(()=>f.act(a,'automation.progress',{...lease(t),progress:'覆盖'}),code(403))
  assert.ok(f.next())
  for (const copy of [f.data,f.view(a),f.view(admin)]) assert.ok(!JSON.stringify(copy).includes(t.lease))
  assert.ok(!JSON.stringify(f.view(admin)).includes('_leaseHash'))
})

test('断线到期后不重派，人工核对接管并交回原编号，旧进程失效', () => {
  const f = fixture({leaseSeconds:5}); f.add()
  const t = f.next(); f.tick(5000)
  assert.equal(f.view(admin).runs[0].state,'状态未知')
  assert.equal(f.next(),null)
  assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(409))
  assert.throws(()=>f.act(dev,'automation.takeover',{...ref(t.run),reason:'未检查'}),code(400))
  const h = f.act(dev,'automation.takeover',{...ref(t.run),reason:'目录已核对',checked:true})
  assert.equal(f.data.maintenance[0].owner,dev.name)
  assert.equal(f.next(),null)
  assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(403))
  f.act(dev,'automation.requeue',{...ref(h),reason:'已保留分支',summary:'继续校验',checked:true})
  const t2 = f.next(b)
  assert.equal(t2.item.id,t.item.id)
  assert.equal(t2.run.round,2)
  assert.equal(f.view(b).handoffs.at(-1).summary,'继续校验')
  assert.throws(()=>f.act(admin,'automation.pause',{...ref(h),reason:'旧轮次'}),code(409))
  const pause = f.act(admin,'automation.pause',{...ref(t2.run),reason:'待确认'})
  assert.throws(()=>f.act(b,'automation.renew',lease(t2)),code(403))
  assert.equal(f.next(),null)
  f.act(dev,'automation.takeover',{...ref(pause),reason:'已确认',checked:true})
  f.act(dev,'automation.complete',{...ref(f.data.maintenance[0]),evidence:'人工检查完成'})
  assert.equal(f.next(),null)
})

test('撤销、失去委托人、主体退出、到期与未授权命令立即拒绝',()=>{
  for (const reason of ['revoke','issuer','member','expiry']) {
    const f=fixture(); f.add(); const t=f.next()
    assert.throws(()=>f.act(a,'version.release',{}),code(403))
    assert.throws(()=>f.act(a,'automation.policy',{}),code(403))
    assert.throws(()=>f.act(a,'bug.fix',{...lease(t),id:'BUG-1'}),code(403))
    if (reason==='issuer') f.data.members[0].role='member'
    if (reason==='member') f.data.members=f.data.members.filter(m=>m.id!==a.id)
    if (reason==='expiry') f.data.agents[0].expiresAt=f.ctx.now
    if (reason==='revoke') {
      f.data.agents[0].revokedAt=f.ctx.now
      automation.revokeRuns({...f.ctx,actor:admin},a.id)
      assert.equal(f.data.runs[0].state,'已撤销')
    }
    assert.throws(()=>f.view(a),code(403))
    assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(403))
  }
})

test('失败退避和升级不会刷单，显式交回后重置预算',()=>{
  const f=fixture({maxRetries:1}); f.add()
  const t=f.next()
  f.act(a,'automation.fail',{...lease(t),reason:'读取超时',retryable:true})
  assert.equal(f.next(),null)
  f.tick(2000)
  const t2=f.next()
  const r=f.act(a,'automation.fail',{...lease(t2),reason:'仍不可读',retryable:true})
  f.tick(100000)
  assert.equal(f.next(),null)
  assert.equal(r.failures,2)
  f.act(admin,'automation.requeue',{...ref(r),reason:'已恢复',checked:true})
  const t3=f.next(b)
  assert.equal(t3.run.failures,0)
  f.act(b,'automation.release',{...lease(t3),reason:'工作区已清理'})
  assert.equal(f.next().run.round,4)
})

test('真实 Bug 命令，开发和验证竞争、驳回、再次修复、当前构建校验',()=>{
  const f=fixture(); const original=f.act(dev,'bug.create',bug)
  for (let i=1;i<=2;i++) {
    const t=f.next(a)
    assert.equal(t.item.state,'修复中')
    assert.equal(t.item.id,original.id)
    assert.throws(()=>f.act(dev,'bug.claim',ref(original)),code(409))
    assert.equal(f.next(b),null)
    f.exec(a,t,'bug.fix',{...ref(t.item),code:'c'+i,build:'build'+i,evidence:'导出测试',fix:'应用可见字段白名单'})
    assert.equal(f.next(a),null)
    const verify=f.next(b)
    assert.equal(verify.item.owner,a.name)
    assert.throws(()=>f.act(qa,'bug.retest',{...ref(verify.item),pass:true,verdict:'人工'}),code(409))
    const review={...ref(verify.item),pass:i===2,round:i,verdict:i===1?'多页仍有隐藏列':'全部通过'}
    assert.throws(()=>f.exec(b,verify,'bug.retest',{...review,build:'old'}),code(409))
    f.exec(b,verify,'bug.retest',{...review,build:'build'+i})
  }
  assert.equal(f.next(),null)
  assert.equal(f.data.bugs[0].state,'已关闭')
  assert.deepEqual(f.data.bugs[0].rounds.map(x=>[x.by,x.tester,x.pass]),[[a.name,b.name,false],[a.name,b.name,true]])
})

test('在读取副本上按受托范围白名单裁剪，未知数据默认不可见',()=>{
  const f=fixture(); f.add(); f.next()
  Object.assign(f.data,{ privateContext:['不下发'],files:[{content:'不下发'}], proposals:[{title:'不下发'}],
    requirements:[{id:'DRAFT',state:'待评估',stage:'待领取',title:'不下发',tasks:[]}],
    installs:[{state:'已安装',user:admin.name,skill:'skill',version:'v1'}],skills:[{id:'skill',desc:'不下发',version:'v1'}] })
  f.data.agents[0].private='不下发'; f.data.events.push({detail:'不下发'})
  const result=JSON.stringify(f.view(b))
  assert.doesNotMatch(result,/不下发|_baseline|_leaseHash/)
  assert.equal(f.view(b).runs.length,0)
  assert.ok(f.data.runs[0]._leaseHash)
})

function planned(f) {
  f.data.versions.push({id:'v',name:'1.0',state:'进行中',revision:1})
  return f.act(admin,'requirement.create',{title:'列表导出',version:'1.0',ends:['后端','前端'],criteria:['仅导出可见字段']})
}
const tasks=[{key:'ui',title:'列顺序',end:'前端',dependsOn:['api']},{key:'api',title:'字段过滤',end:'后端'}]
test('WH-10 · 协调 Agent 随拆分回写预计提测日，拒绝裸写和无效日期',()=>{
  const f=fixture()
  planned(f)
  const t=f.next(a),revision=t.item.revision
  const expectedTestDate='2031-01-04'
  assert.throws(()=>f.act(a,'requirement.testDate',{...ref(t.item),expectedTestDate}),code(403))
  assert.throws(()=>f.exec(a,t,'plan',{revision,tasks,expectedTestDate:'2031-02-29'}),code(400))
  assert.equal(f.data.requirements[0].tasks.length,0)
  f.exec(a,t,'plan',{revision,tasks,expectedTestDate})
  assert.equal(f.data.requirements[0].expectedTestDate,expectedTestDate)
  assert.equal(f.view(a).requirements[0].expectedTestDate,expectedTestDate)
  assert.equal(f.data.requirements[0].tasks.length,2)
})
function split(f) {
  planned(f)
  const plan=f.next(a)
  const input={revision:plan.item.revision,tasks}
  const {result}=f.exec(a,plan,'plan',input)
  assert.deepEqual(result[1].dependsOn,[result[0].id])
  assert.equal(f.view(a).queue.find(x=>x.id===result[1].id).reason,'前置任务未完成')
  return result
}
test('按需求读取进度只汇总已展示的任务，保留最新轮次和任务顺序',()=>{
  const task={kind:'task',workId:'T1',id:'old',progress:'旧轮次'}
  const data={requirements:[{id:'R',tasks:[{id:'T2'},{id:'T1'},{id:'T3'}]}],queue:[],decisions:[],handoffs:[],runs:[
    task,{...task,id:'latest',progress:'新轮次',internal:'不可见字段'},
    {...task,kind:'bug',id:'bug'},{...task,workId:'T2',id:'other'},{...task,workId:'hidden'},
  ]}
  const read=()=>workDetail(data,'requirement','R')
  assert.deepEqual(Object.keys(read().taskRuns),['T2','T1'])
  assert.equal(read().taskRuns.T1.id,'latest')
  assert.equal(read().taskRuns.T1.progress,'新轮次')
  assert.equal(read().taskRuns.T1.internal,undefined)
  data.runs=[]
  assert.ok(!Object.hasOwn(read(),'taskRuns'))
})

test('Agent 的前置明细沿用父任务顺序，每次按当前单项授权裁剪并隐藏缺失项',()=>{
  const f=fixture()
  split(f)
  const root=f.data.requirements[0]
  const [first,child]=root.tasks
  const other={...first,id:'前置二',evidence:'只在开放时出现',state:'已完成'}
  root.tasks.push(other,{...other,id:'无关的工作项'})
  first.state='已完成'
  child.dependsOn=[other.id,first.id,'不存在',other.id]
  const read=()=>f.view(a).requirements[0].tasks.find(item=>item.id===child.id)
  assert.deepEqual(read().dependencies.map(item=>item.id),[first.id,other.id])
  assert.deepEqual(read().dependsOn,[other.id,first.id,other.id])
  assert.equal(read().hiddenDependencies,1)
  f.data.itemPolicies=[{kind:'task',id:other.id,revision:1,agentIds:[b.id]}]
  const restricted=read()
  assert.deepEqual(restricted.dependencies.map(item=>item.id),[first.id])
  assert.deepEqual(restricted.dependsOn,[first.id])
  assert.equal(restricted.hiddenDependencies,3)
  assert.doesNotMatch(JSON.stringify(restricted),/前置二|只在开放时出现|不存在/)
  f.data.itemPolicies.length=0
  root.tasks.reverse()
  assert.deepEqual(read().dependencies.map(item=>item.id),[other.id,first.id])
})

test('真实工作项处理器，整条拆分、依赖、交付、独立验证、连续取下一项与 PM 签收分离',()=>{
  const f=fixture(); const items=split(f)
  for (const item of items) {
    const t=f.next(a)
    assert.equal(t.item.id,item.id)
    assert.equal(f.data.requirements[0].owner,a.name)
    assert.equal(f.next(a),null)
    const submit=f.exec(a,t,'task.deliver',{...ref(t.item),code:'c1',evidence:'本地检查通过',build:'b1'})
    assert.equal(submit.result.state,'待联调')
    assert.equal(f.next(a),null)
    assert.ok(f.view(a).runs.some(r=>r.id===t.run.id))
    const v=f.next(b)
    assert.equal(v.item.owner,a.name)
    const integrated=f.exec(b,v,'task.integrate',ref(v.item))
    const verified=f.exec(b,{...v,run:integrated.run},'task.verify',{...ref(integrated.result),pass:true,round:1,build:'b1',evidence:'独立验证通过'})
    assert.equal(verified.result.state,'已完成')
    if(item===items[0]) {
      const visible=f.view(a).requirements[0].tasks[0]
      assert.equal(visible.dependencies[0].evidence,'本地检查通过')
    }
  }
  const req=f.data.requirements[0]
  assert.equal(req.stage,'待测试')
  assert.throws(()=>f.act(a,'requirement.accept',ref(req)),code(403))
  assert.equal(f.act(admin,'requirement.accept',ref(req)).stage,'已验收')
  assert.equal(f.next(a),null)
})

test('整条计划拒绝环、越界子项、过时修订及越权指派，失败不留下部分拆分',()=>{
  const f=fixture(); planned(f); const t=f.next()
  const revision=t.item.revision
  for (const [args,status] of [
    [{revision,tasks:[tasks[0],{...tasks[1],dependsOn:['ui']}]},400],
    [{revision,tasks:[...tasks,{...tasks[0],key:'mobile',end:'iOS'}]},403],
    [{revision:revision-1,tasks},409],
    [{revision,tasks:[{...tasks[1],owner:dev.name}]},400],
  ]) {
    assert.throws(()=>f.exec(a,t,'plan',args),code(status))
    assert.equal(f.data.requirements[0].tasks.length,0)
  }
  f.exec(a,t,'plan',{revision,tasks})
  assert.throws(()=>f.exec(a,t,'plan',{revision,tasks}),code(403))
  assert.equal(f.data.requirements[0].tasks.length,2)
})

test('等待释放执行槽，PM 答复不消除其他阻塞，解除后新轮次从原任务继续',()=>{
  const f=fixture({maxConcurrent:1}); split(f)
  const t=f.next()
  const req=f.data.requirements[0]
  const decision=f.exec(a,t,'decision.create',{req:req.id,task:t.item.id,revision:req.revision,title:'空列表格式',options:['空表头','不导出']})
  assert.equal(decision.run.state,'等待中')
  assert.equal(f.next(),null)
  const issue=f.act(dev,'bug.create',{...bug,task:t.item.id})
  const answer=f.act(admin,'decision.resolve',{...ref(decision.result),answer:'空表头'})
  assert.deepEqual(answer.blocked,[t.item.id])
  assert.equal(f.next(a,{actions:['develop']}),null)
  const fixed=f.next(b)
  assert.equal(fixed.item.id,issue.id)
  f.exec(b,fixed,'bug.fix',{...ref(fixed.item),code:'c',fix:'修复',build:'b',evidence:'已测'})
  const independent=f.next(a)
  f.exec(a,independent,'bug.retest',{...ref(independent.item),build:'b',round:1,pass:true,verdict:'通过'})
  const resumed=f.next(a)
  assert.equal(resumed.item.id,t.item.id)
  assert.equal(resumed.run.round,2)
  assert.equal(f.view(a).decisions[0].answer,'空表头')
})

test('受权验证人报告缺陷去重，不得关联其他任务；超过返工上限后转人工',()=>{
  const f=fixture({maxRetries:0}); const [one,two]=split(f)
  const t=f.next(a)
  f.exec(a,t,'task.deliver',{...ref(t.item),code:'c1',build:'b1',evidence:'自测通过'})
  f.data.agents[1].capabilities.push('report')
  const tester={...b,capabilities:[...b.capabilities,'report']}
  const v=f.next(tester)
  assert.throws(()=>f.exec(tester,v,'bug.create',{...bug,task:two.id}),code(403))
  for (let i=0;i<2;i++) {
    const report=f.exec(tester,v,'bug.create',{...bug,key:'hidden',build:'b1',task:one.id})
    v.run=report.run
  }
  assert.equal(f.data.bugs.length,1)
  const result=f.exec(tester,v,'task.verify',{...ref(v.item),pass:false,round:1,build:'b1',evidence:'复现隐藏字段'})
  assert.equal(result.run.state,'已失败')
  assert.equal(f.view(a).queue.find(c=>c.id===one.id).reason,'等待人工处理')
  f.act(admin,'automation.requeue',{...ref(result.run),checked:true,reason:'已核对失败轮次'})
  f.act(admin,'bug.cancel',{...ref(f.data.bugs[0]),reason:'转由原任务修复'})
  const retry=f.next(a)
  assert.equal(retry.item.id,one.id)
  assert.equal(retry.run.rejections,0)
})

test('进展记录拒绝误粘凭据，心跳不添加里程碑，接管保留未决等待',()=>{
  const f=fixture(); split(f)
  const t=f.next()
  assert.throws(()=>f.act(a,'automation.progress',{...lease(t),progress:'请保管 '+t.lease}),code(400))
  assert.throws(()=>f.act(a,'automation.handoff',{...lease(t),summary:'dfa_'+'x'.repeat(44),next:'继续'}),code(400))
  t.run=f.act(a,'automation.progress',{...lease(t),progress:'待确认导出格式'})
  t.run=f.act(a,'automation.renew',lease(t))
  assert.equal(t.run.milestones.length,1)
  const req=f.data.requirements[0]
  const decision=f.exec(a,t,'decision.create',{req:req.id,task:t.item.id,revision:req.revision,title:'导出格式',options:['CSV','TSV']})
  const takeover=f.act(dev,'automation.takeover',{...ref(decision.run),checked:true,reason:'已核对工作区'})
  assert.equal(req.tasks[0].state,'待协助')
  f.act(dev,'automation.requeue',{...ref(takeover),checked:true,reason:'等待产品决定'})
  assert.equal(f.next(),null)
  f.act(admin,'decision.resolve',{...ref(decision.result),answer:'CSV'})
  assert.equal(f.next().item.id,t.item.id)
})

test('技术协助释放槽位，只有本人可以显式确认收到协助后重新领取，产品决定仍独立',()=>{
  const f=fixture(); split(f)
  const t=f.next()
  const assisted=f.exec(a,t,'task.assist',{...ref(t.item),helper:dev.name,reason:'核对接口约定'})
  assert.equal(assisted.run.state,'等待中')
  const req=f.data.requirements[0]
  const d=f.act(admin,'decision.create',{req:req.id,revision:req.revision,task:t.item.id,title:'范围',options:['当前页','全部页']})
  const claim=()=>f.act(a,'automation.claim',{...ref(f.data.requirements[0].tasks[0]),kind:'task',resumeReason:'接口已确认'})
  assert.throws(claim,code(409))
  f.act(admin,'decision.resolve',{...ref(d),answer:'全部页'})
  assert.equal(f.next(),null)
  const next=claim()
  assert.equal(next.run.round,2)
  assert.equal(next.item.state,'进行中')
  assert.equal(f.data.requirements[0].tasks[0].assists.at(-1).result,'接口已确认')
  assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(403))
  const assistedAgain=f.exec(a,next,'task.assist',{...ref(next.item),helper:dev.name,reason:'补充确认边界'})
  assert.equal(assistedAgain.run.state,'等待中')
  f.act(dev,'task.resume',{...ref(f.data.requirements[0].tasks[0]),reason:'已线下说明'})
  assert.throws(()=>f.act(b,'automation.claim',{...ref(f.data.requirements[0].tasks[0]),kind:'task',resumeReason:'冒领'}),code(403))
  assert.throws(()=>f.act(a,'automation.claim',{...ref(f.data.requirements[0].tasks[0]),kind:'task',resumeReason:'重复解除'}),
    e=>e.status===409 && e.message.includes('没有可解除的协助请求'))
})

test('单轮运行时限不会被续租或放宽策略延长，重新授权需人工核对',()=>{
  const f=fixture({leaseSeconds:40,maxMinutes:1}); f.add()
  const t=f.next(); f.tick(30000)
  f.policy({maxMinutes:60})
  t.run=f.act(a,'automation.renew',lease(t))
  assert.equal(t.run.expiresAt,'2031-01-01T00:01:00.000Z')
  f.tick(30000)
  assert.throws(()=>f.act(a,'automation.renew',lease(t)),code(409))
  assert.equal(f.next(b),null)
  assert.equal(f.view(b).queue[0].reason,'等待人工核对')
})

test('主动交回后优先让其他执行端接手，同一执行端跳过该项继续取活，空闲后再试',()=>{
  const f=fixture({leaseSeconds:60})
  const first=f.add(), second=f.add({key:'newer'})
  const t=f.next(a)
  f.act(a,'automation.release',{...lease(t),reason:'需换可执行测试的环境'})
  const another=f.next(a)
  assert.equal(another.item.id,second.id)
  const next=f.next(b)
  assert.equal(next.item.id,first.id)
  f.act(b,'automation.release',{...lease(next),reason:'可用环境正在维护'})
  assert.equal(f.next(a),null)
  assert.equal(f.next(b),null)
  f.tick(30000)
  assert.equal(f.next(a).item.id,first.id)
})

test('真人接管验证只约束当前构建轮次，驳回后的下一轮可由其他人或 Agent 验证',()=>{
  const f=fixture()
  const r=planned(f)
  const task=f.act(admin,'task.create',{req:r.id,revision:r.revision,end:'前端',title:'核对字段',owner:dev.name})
  const deliver=item=>f.act(dev,'task.deliver',{...ref(item),code:'commit',build:'candidate',evidence:'自测通过'})
  const submitted=deliver(task)
  const leased=f.next(b)
  const taken=f.act(qa,'automation.takeover',{...ref(leased.run),reason:'已核对现场',checked:true})
  const testing=f.act(qa,'task.integrate',ref(submitted))
  const reject={...ref(testing),round:1,build:'candidate',pass:false,evidence:'隐藏字段未过滤'}
  assert.throws(()=>f.act(admin,'task.verify',reject),code(409))
  assert.equal(f.next(b),null)
  const failed=f.act(qa,'task.verify',reject)
  assert.equal(f.view(dev).runs.at(-1).state,'已交回')
  const updated=deliver(failed)
  assert.equal(updated.round,2)
  assert.equal(f.view(b).queue[0].claimable,true)
  assert.throws(()=>f.act(qa,'automation.requeue',{...ref(taken),reason:'旧窗口',checked:true}),code(409))
  const v=f.next(b)
  assert.equal(v.item.round,2)
  assert.equal(v.item.rounds[0].checks[0].verdict,'隐藏字段未过滤')
  f.exec(b,v,'task.verify',{...ref(v.item),round:2,build:'candidate',pass:true,evidence:'独立验证通过'})
})

test('已关闭的 Bug 重开后开始新的返工预算，旧复测结论仍可查',()=>{
  const f=fixture({maxRetries:1})
  f.act(dev,'bug.create',bug)
  function check(n,pass) {
    const t=f.next(a)
    const build='b'+n
    f.exec(a,t,'bug.fix',{...ref(t.item),build,code:'code'+n,evidence:'隐藏列验证',fix:'校验权限'})
    const v=f.next(b)
    return f.exec(b,v,'bug.retest',{...ref(v.item),round:n,build,pass,verdict:pass?'通过':'仍需修正'})
  }
  check(1,false)
  const closed=check(2,true)
  f.act(qa,'bug.reopen',{...ref(closed.result),reason:'另一个导出入口复现'})
  const again=check(3,false)
  assert.equal(again.run.rejections,1)
  assert.equal(again.run.state,'已完成')
  assert.equal(f.next(a).item.rounds.length,3)
})

test('交接带证据、工作修订与轮次，切换执行端后能读协助结论和最新交接',()=>{
  const f=fixture();split(f)
  const t=f.next()
  const evidence='CI #158，空表和列序通过'
  t.run=f.act(a,'automation.handoff',{...lease(t),summary:'字段检查完成',next:'处理旧版接口',evidence})
  f.exec(a,t,'task.assist',{...ref(t.item),helper:dev.name,reason:'接口是否可复用'})
  const result=f.act(dev,'task.resume',{...ref(f.data.requirements[0].tasks[0]),reason:'沿用原接口'})
  const again=f.next(a)
  assert.equal(again.item.id,result.id)
  assert.equal(again.item.assists[0].result,'沿用原接口')
  const row=f.view(a).handoffs.at(-1)
  assert.deepEqual([row.workRevision,row.round,row.evidence],[t.item.revision,1,evidence])
  assert.equal(row.runId,t.run.id)
})

test('驳回后原执行者撤权，核对并交回后由替补修复，原提交人与复测仍可追溯',()=>{
  const f=fixture()
  f.act(dev,'bug.create',bug)
  const first=f.next(a)
  f.exec(a,first,'bug.fix',{...ref(first.item),fix:'字段过滤',code:'c1',build:'v1',evidence:'单页通过'})
  const review=f.next(b)
  f.exec(b,review,'bug.retest',{...ref(review.item),round:1,build:'v1',pass:false,verdict:'跨页仍失败'})
  f.data.agents[0].revokedAt=f.ctx.now
  automation.revokeRuns({...f.ctx,actor:admin},a.id)
  assert.equal(f.next(b),null)
  const pending=f.view(admin).runs.at(-1)
  assert.equal(pending.state,'已失败')
  assert.match(pending.reason,/授权/)
  f.act(admin,'automation.requeue',{...ref(pending),reason:'完成现场核对，改由其他成员修复',checked:true})
  const continued=f.next(b)
  assert.equal(continued.item.id,first.item.id)
  assert.equal(continued.item.rounds[0].by,a.name)
  assert.equal(continued.item.rounds[0].tester,b.name)
  assert.equal(continued.item.owner,b.name)
})

test('挂起和恢复不能解除人工接管，撤销并重开后原接管仅作历史',()=>{
  const f=fixture()
  const created=f.act(qa,'bug.create',bug)
  const first=f.next(a)
  const human=f.act(dev,'automation.takeover',{...ref(first.run),reason:'现场已核对',checked:true})
  const hold=f.act(qa,'bug.suspend',{...ref(f.data.bugs[0]),reason:'等待样本'})
  const back=f.act(qa,'bug.resume',ref(hold))
  assert.equal(f.view(admin).runs.at(-1).state,'已接管')
  assert.equal(f.next(b),null)
  const cancelled=f.act(qa,'bug.cancel',{...ref(back),reason:'原范围已取消'})
  f.act(qa,'bug.reopen',{...ref(cancelled),reason:'恢复检查'})
  assert.throws(()=>f.act(dev,'automation.requeue',{...ref(human),reason:'旧接管窗口',checked:true}),code(409))
  const claimed=f.next(b)
  assert.equal(claimed.item.id,created.id)
  assert.equal(claimed.run.round,2)
  assert.equal(claimed.item.owner,b.name)
  assert.equal(f.data.runs[0].takenBy,dev.name)
})

test('验证故障仅约束当前交付，人工部分通过不解锁，换轮次后不能用旧故障接管',()=>{
  const f=fixture()
  const r=planned(f)
  const task=f.act(admin,'task.create',{req:r.id,revision:r.revision,end:'前端',title:'字段检查',owner:dev.name,criteria:['顺序','分页']})
  const deliver=item=>f.act(dev,'task.deliver',{...ref(item),code:'change',build:'candidate',evidence:'检查通过'})
  const sent=deliver(task)
  const held=f.next(b)
  const error=f.act(b,'automation.fail',{...lease(held),reason:'测试机故障'})
  const partial=f.act(qa,'task.verify',{...ref(sent),pass:true,criteria:['顺序'],evidence:'列顺序通过'})
  assert.equal(f.next(b),null)
  assert.equal(f.view(admin).runs.at(-1).state,'已失败')
  const failed=f.act(qa,'task.verify',{...ref(partial),pass:false,criteria:['分页'],evidence:'跨页失败'})
  const next=deliver(failed)
  assert.equal(next.round,2)
  assert.throws(()=>f.act(qa,'automation.takeover',{...ref(error),reason:'旧轮次',checked:true}),code(409))
  const second=f.next(b)
  assert.equal(second.item.round,2)
  assert.equal(second.run.failures,0)
  const failure=f.act(b,'automation.fail',{...lease(second),reason:'无法访问构建'})
  const passed=f.act(qa,'task.verify',{...ref(second.item),pass:true,evidence:'人工复测通过'})
  assert.equal(f.view(admin).runs.at(-1).state,'已交回')
  f.act(admin,'task.invalidate',{...ref(passed),reason:'补验分页',criteria:['分页']})
  assert.throws(()=>f.act(qa,'automation.takeover',{...ref(failure),reason:'过时请求',checked:true}),code(409))
  const recheck=f.next(b)
  assert.equal(recheck.item.round,2)
  assert.deepEqual(recheck.item.needsReview,['分页'])
})

test('复测端主动交回后只跳过同一轮，新修复提交可以立即再次验证',()=>{
  const f=fixture()
  f.act(qa,'bug.create',bug)
  const fix=item=>f.act(dev,'bug.fix',{...ref(item),fix:'仅导出可见列',build:'candidate',code:'candidate'})
  const first=fix(f.act(dev,'bug.claim',ref(f.data.bugs[0])))
  const verify=f.next(b)
  f.act(b,'automation.release',{...lease(verify),reason:'请同事先核对一遍'})
  assert.equal(f.next(b),null)
  const rejected=f.act(qa,'bug.retest',{...ref(first),pass:false,verdict:'隐藏列仍存在'})
  fix(rejected)
  const second=f.next(b)
  assert.equal(second.item.round,2)
  assert.equal(second.run.round,2)
  assert.equal(second.item.rounds[0].tester,qa.name)
})

test('验证端已交回后真人驳回，原开发者已撤权时仍能核对并重新分配',()=>{
  const f=fixture()
  f.act(dev,'bug.create',bug)
  const first=f.next(a)
  const delivered=f.exec(a,first,'bug.fix',{...ref(first.item),fix:'导出筛选',build:'v1',code:'c1',evidence:'单页通过'})
  const v=f.next(b)
  f.act(b,'automation.release',{...lease(v),reason:'需要人工核对'})
  f.data.agents[0].revokedAt=f.ctx.now
  automation.revokeRuns({...f.ctx,actor:admin},a.id)
  f.act(qa,'bug.retest',{...ref(delivered.result),pass:false,verdict:'仍能复现'})
  const pending=f.view(admin).runs.at(-1)
  assert.equal(pending.state,'已失败')
  assert.equal(pending.outcome,'驳回')
  assert.equal(f.next(b),null)
  f.act(admin,'automation.requeue',{...ref(pending),reason:'已核对原修复与复测现场',checked:true})
  const again=f.next(b)
  assert.equal(again.item.id,first.item.id)
  assert.equal(again.item.owner,b.name)
  assert.equal(again.item.rounds[0].tester,qa.name)
  assert.equal(again.item.rounds[0].by,a.name)
})

test('旧验证接管缺少轮次标识，同一毫秒的 Bug 挂起恢复保留接管，再次提交则解除',()=>{
  const f=fixture()
  const created=f.act(qa,'bug.create',bug)
  const fix=item=>f.act(dev,'bug.fix',{...ref(item),fix:'列序检查',build:'same',code:'same'})
  const first=fix(f.act(dev,'bug.claim',ref(created)))
  const v=f.next(b)
  const taken=f.act(qa,'automation.takeover',{...ref(v.run),reason:'原执行端已退出',checked:true})
  delete f.data.runs[0]._verification
  const hold=f.act(qa,'bug.suspend',{...ref(first),reason:'等样例'})
  const back=f.act(qa,'bug.resume',ref(hold))
  const reject={...ref(back),round:1,pass:false,verdict:'字段缺失'}
  assert.throws(()=>f.act(admin,'bug.retest',reject),code(409))
  assert.equal(f.next(b),null)
  const second=fix(f.act(qa,'bug.retest',reject))
  assert.equal(second.rounds[1].time,first.rounds[0].time)
  assert.equal(f.view(admin).runs[0].state,'已交回')
  assert.throws(()=>f.act(qa,'automation.requeue',{...ref(taken),checked:true,reason:'旧接管'}),code(409))
  const v2=f.next(b)
  assert.equal(v2.item.round,2)
  assert.equal(v2.item.rounds[0].tester,qa.name)
})

test('旧任务验证按交付和复验记录区分新轮次，同毫秒部分通过保留限制，证据不足时等待核对',()=>{
  const f=fixture()
  const r=planned(f)
  const task=f.act(admin,'task.create',{req:r.id,revision:r.revision,end:'前端',title:'核对列序',owner:dev.name,criteria:['分页','列序']})
  const sent=f.act(dev,'task.deliver',{...ref(task),code:'candidate',evidence:'已自测'})
  const v=f.next(b)
  const taken=f.act(qa,'automation.takeover',{...ref(v.run),checked:true,reason:'接替原测试'})
  delete f.data.runs[0]._verification
  const testing=f.act(qa,'task.integrate',ref(sent))
  const partial=f.act(qa,'task.verify',{...ref(testing),pass:true,criteria:['列序'],evidence:'列序相同'})
  assert.equal(f.view(admin).runs[0].state,'已接管')
  assert.equal(f.next(b),null)
  const passed=f.act(qa,'task.verify',{...ref(partial),pass:true,evidence:'跨页通过'})
  const verify=f.act(admin,'task.invalidate',{...ref(passed),reason:'换样本复核',criteria:['分页']})
  const check={...ref(verify),pass:true,evidence:'新样本通过'}
  const activity=f.data.events
  f.data.events=[{type:'task.deliver',subject:'other',revision:verify.revision},
    {type:'task.invalidate',subject:task.id,revision:v.item.revision}]
  assert.equal(f.next(b),null)
  assert.throws(()=>f.act(admin,'task.verify',check),code(409))
  f.data.events=activity
  assert.equal(verify.rounds[0].invalidations[0].time,taken.checkedAt)
  assert.equal(f.view(admin).runs[0].state,'已交回')
  assert.equal(f.view(b).queue[0].claimable,true)
  assert.throws(()=>f.act(qa,'automation.requeue',{...ref(taken),checked:true,reason:'旧窗口'}),code(409))
  assert.equal(f.act(admin,'task.verify',check).state,'已完成')
})

test('周期维护按首期锚点推进，错过多期只执行最近一次，轮询与失败不得复制实例',()=>{
  const f=fixture({maxConcurrent:1,maxRetries:0,leaseSeconds:600})
  const schedule={...maintenance,dueAt:'2031-01-01T08:01:00+08:00',intervalMinutes:1}
  const create=payload=>f.act(admin,'automation.maintenanceRule',payload)
  const rule=create(schedule)
  assert.equal(rule.nextDueAt,'2031-01-01T00:01:00.000Z')
  assert.equal(create(schedule).id,rule.id)
  assert.throws(()=>create({...schedule,intervalMinutes:2}),code(409))
  assert.throws(()=>f.add(),code(409))
  for (const intervalMinutes of [0,1.5,525601]) assert.throws(()=>create({...schedule,intervalMinutes}),code(400))
  assert.throws(()=>f.act(dev,'automation.maintenanceRule',schedule),code(403))
  assert.throws(()=>f.act(a,'automation.maintenanceRule',schedule),code(403))
  assert.throws(()=>f.act(dev,'automation.ruleStatus',{...ref(rule),enabled:false}),code(403))
  assert.equal(f.view(admin).maintenanceRules[0].queueReason,'尚未到期')
  assert.equal(f.next(),null)
  const one=f.add({key:'once'})
  const busy=f.next(b)
  f.tick(60000)
  assert.equal(f.view(admin).maintenanceRules[0].queueReason,'项目执行槽位已满')
  assert.equal(f.next(),null)
  f.exec(b,busy,'maintenance.complete',{...ref(busy.item),evidence:'一次性完成'})
  assert.equal(f.next(a,{actions:['verify']}),null)
  assert.equal(f.data.maintenance.length,1)
  assert.equal(f.data.maintenance[0].id,one.id)
  const first=f.next(a)
  assert.equal(first.item.ruleId,rule.id)
  assert.equal(first.item.occurrence,1)
  assert.equal(first.item.dueAt,rule.dueAt)
  assert.equal(f.data.maintenanceRules[0].nextDueAt,'2031-01-01T00:02:00.000Z')
  f.tick(181000)
  f.act(a,'automation.fail',{...lease(first),reason:'等待核对',retryable:true})
  assert.equal(f.next(b),null)
  assert.equal(f.view(admin).maintenanceRules[0].queueReason,'上一期尚未完成')
  assert.equal(f.data.maintenance.length,2)
  f.act(admin,'automation.requeue',{...ref(f.data.runs.at(-1)),checked:true,reason:'已核对工作目录'})
  const retry=f.next(b)
  assert.equal(retry.item.id,first.item.id)
  assert.equal(retry.run.round,2)
  f.exec(b,retry,'maintenance.complete',{...ref(retry.item),evidence:'复验通过'})
  const fourth=f.next(b)
  assert.equal(fourth.item.occurrence,4)
  assert.equal(fourth.item.dueAt,'2031-01-01T00:04:00.000Z')
  assert.equal(f.data.maintenanceRules[0].lastWorkId,fourth.item.id)
  assert.equal(f.data.maintenanceRules[0].nextDueAt,'2031-01-01T00:05:00.000Z')
  assert.deepEqual(f.data.maintenance.map(m=>m.occurrence),[undefined,1,4])
  assert.equal(f.data.events.filter(e=>e.type==='automation.occurrence').length,2)
  assert.equal(f.view(a).maintenanceRules,undefined)
})

test('停用周期维护只冻结本规则，不撤销其他作业，恢复跳过停用期且须先核对在途实例',()=>{
  const f=fixture({leaseSeconds:600})
  const r=f.act(admin,'automation.maintenanceRule',{...maintenance,intervalMinutes:1})
  const first=f.next(a)
  f.add({key:'other'})
  const other=f.next(b)
  const toggle=(rule,enabled)=>f.act(admin,'automation.ruleStatus',{...ref(rule),enabled})
  assert.throws(()=>toggle(r,false),code(409))
  const disabled=toggle(f.data.maintenanceRules[0],false)
  assert.equal(f.view(admin).maintenanceRules[0].queueReason,'规则已停用')
  assert.equal(f.data.runs[0].state,'已暂停')
  assert.equal(f.data.runs[1].state,'运行中')
  assert.throws(()=>f.exec(a,first,'maintenance.complete',{...ref(first.item),evidence:'迟到'}),code(403))
  f.exec(b,other,'maintenance.complete',{...ref(other.item),evidence:'独立通过'})
  f.tick(151000)
  assert.equal(f.next(),null)
  const resumed=toggle(disabled,true)
  assert.equal(resumed.nextDueAt,'2031-01-01T00:03:00.000Z')
  assert.equal(f.next(b),null)
  f.act(admin,'automation.requeue',{...ref(f.data.runs[0]),checked:true,reason:'停用前的工作已核对'})
  const retry=f.next(b)
  assert.equal(retry.item.id,first.item.id)
  f.exec(b,retry,'maintenance.complete',{...ref(retry.item),evidence:'核对通过'})
  assert.equal(f.next(),null)
  f.tick(29000)
  assert.equal(f.next().item.occurrence,4)
})

test('单项限制不扩大上级许可，父需求约束任务、关联缺陷、证据、交接和本人运行历史',()=>{
  const f=fixture({maxRetries:1,leaseSeconds:45,maxMinutes:10})
  const r=planned(f)
  const task=f.act(admin,'task.create',{req:r.id,revision:r.revision,end:'前端',title:'单项限制'})
  const restrict=(kind,id,revision,p)=>f.act(admin,'automation.itemPolicy',{kind,id,revision,...p})
  const parent=restrict('requirement',r.id,0,{mode:'mixed',agentIds:[a.id],capabilities:['develop','fix'],maxMinutes:2,leaseSeconds:10})
  restrict('task',task.id,0,{mode:'auto',agentIds:[b.id,a.id],capabilities:['develop','report','fix'],maxRetries:0,maxMinutes:9,leaseSeconds:30})
  assert.throws(()=>restrict('task',task.id,0,{paused:true}),code(409))
  assert.throws(()=>restrict('task',task.id,1,{agentIds:['foreign']}),code(400))
  assert.throws(()=>f.act(dev,'automation.itemPolicy',{kind:'task',...ref(task)}),code(403))
  const summary=f.view(admin).automationQueue[0]
  assert.deepEqual([summary.eligibleCount,summary.mode,summary.reason],[1,'mixed','仅可按编号领取'])
  assert.equal(f.next(),null)
  const t=f.act(a,'automation.claim',{...ref(task),kind:'task'})
  assert.equal(t.run.deadline,'2031-01-01T00:02:00.000Z')
  assert.equal(t.run.expiresAt,'2031-01-01T00:00:10.000Z')
  assert.equal(t.run.automatic,false)
  assert.equal(t.run.limits.length,2)
  assert.throws(()=>f.exec(a,t,'bug.create',bug),code(403))
  t.run=f.act(a,'automation.handoff',{...lease(t),summary:'内部发现',next:'另行核对'})
  const failed=f.act(a,'automation.fail',{...lease(t),reason:'无法构建',retryable:true})
  assert.equal(failed.retryAt,'')
  const linked=f.act(dev,'bug.create',{...bug,task:task.id})
  assert.equal(f.view(b).queue.length,0)
  assert.equal(f.view(b).bugs.length,0)
  assert.ok(!f.view(a).itemPolicies)
  restrict('bug',linked.id,0,{mode:'auto',agentIds:[b.id]})
  const waiting=f.view(admin).automationQueue.find(q=>q.id===linked.id)
  assert.equal(waiting.eligibleCount,0)
  assert.match(waiting.reason,/没有获授权/)
  assert.equal(f.next(a),null)
  restrict('requirement',r.id,parent.revision,{agentIds:[b.id]})
  const hidden=f.view(a)
  assert.equal(hidden.queue.length,0)
  assert.equal(hidden.handoffs.length,0)
  assert.equal(hidden.runs.length,0)
  assert.equal(hidden.requirements.length,0)
  assert.equal(f.next(b).item.id,linked.id)
})

test('单项收紧冻结受影响的在途工作，取消限制不能自动复活旧租约，失败退避转人工待办',()=>{
  const f=fixture()
  const first=f.add(),other=f.add({key:'elsewhere'})
  const x=f.next(a),y=f.next(b)
  assert.equal(x.item.id,first.id)
  assert.equal(y.item.id,other.id)
  const set=(id,revision,extra)=>f.act(admin,'automation.itemPolicy',{kind:'maintenance',id,revision,...extra})
  set(first.id,0,{agentIds:[b.id]})
  assert.equal(f.view(admin).runs[0].state,'已暂停')
  assert.equal(f.view(b).queue.find(q=>q.id===first.id).reason,'等待人工核对')
  assert.equal(f.view(a).runs.length,0)
  assert.throws(()=>f.act(a,'automation.renew',lease(x)),code(403))
  set(first.id,1,{})
  assert.equal(f.next(b),null)
  const failed=f.act(b,'automation.fail',{...lease(y),reason:'维护环境断开',retryable:true})
  assert.ok(failed.retryAt)
  set(other.id,0,{maxRetries:0})
  const updated=f.view(admin).runs[1]
  assert.equal(updated.retryAt,'')
  assert.match(updated.reason,/重试上限/)
  f.tick(4000)
  assert.equal(f.next(b),null)
  f.act(admin,'automation.requeue',{...ref(f.data.runs[0]),checked:true,reason:'已检查存量作业'})
  assert.equal(f.next(b).item.id,first.id)
})

test('人工快照显示限定端、无委托、独立验证及待复核原因，禁用版本不参与自动领取',()=>{
  for (const state of ['草拟','已上线','复盘','已归档']) {
    const f=fixture()
    const r=planned(f)
    const task=f.act(admin,'task.create',{req:r.id,revision:r.revision,end:'后端',title:'检查列序'})
    f.add({version:r.version})
    f.act(admin,'automation.maintenanceRule',{...maintenance,key:'rule',intervalMinutes:10,version:r.version})
    f.data.versions[0].state=state
    assert.equal(f.next(),null)
    assert.throws(()=>f.add({key:'closed',version:r.version}),code(400))
    assert.equal(f.data.maintenance.length,1)
    assert.match(f.view(admin).automationQueue.find(c=>c.id===task.id).reason,/版本不可执行/)
    assert.match(f.view(admin).maintenanceRules[0].queueReason,/版本不可执行/)
    f.data.versions[0].state='待发布'
    f.policy({ends:['前端']})
    assert.match(f.view(admin).automationQueue.find(c=>c.id===task.id).reason,/范围/)
    f.policy({ends:[]})
    const t=f.next(a,{actions:['develop']})
    f.exec(a,t,'task.deliver',{...ref(t.item),code:'version-1',evidence:'自测',api:'v1',schema:'s1'})
    const row=()=>f.view(admin).automationQueue.find(q=>q.id===task.id)
    assert.equal(row().eligibleCount,1)
    f.data.agents[1].revokedAt=f.ctx.now
    assert.equal(row().reason,'需要独立验证人')
    f.data.agents[0].revokedAt=f.ctx.now
    assert.match(row().reason,/没有获授权/)
  }
})

test('单项限制排除原修复端后，退回项提示人工核对，交回后替补保留原始证据',()=>{
  const f=fixture()
  const issue=f.act(dev,'bug.create',bug)
  const owner=f.next(a)
  f.exec(a,owner,'bug.fix',{...ref(owner.item),fix:'过滤列',code:'c1',build:'b1',evidence:'检查通过'})
  const check=f.next(b)
  f.exec(b,check,'bug.retest',{...ref(check.item),build:'b1',round:1,pass:false,verdict:'跨页仍有错误'})
  f.act(admin,'automation.itemPolicy',{id:issue.id,kind:'bug',revision:0,agentIds:[b.id]})
  assert.equal(f.next(b),null)
  assert.equal(f.view(admin).automationQueue[0].reason,'等待人工核对')
  const review=f.view(admin).runs.at(-1)
  assert.equal(review.state,'已失败')
  assert.match(review.reason,/授权/)
  f.act(admin,'automation.requeue',{...ref(review),checked:true,reason:'原执行端离开范围，已核对工作区'})
  const replacement=f.next(b)
  assert.equal(replacement.item.owner,b.name)
  assert.equal(replacement.item.rounds[0].by,a.name)
  assert.equal(replacement.item.rounds[0].tester,b.name)
})

test('多个获权执行者依次主动交回同一项，人工队列解释为何仍在等待自动领取',()=>{
  const f=fixture(); f.add()
  const release=(actor)=>f.act(actor,'automation.release',{...lease(f.next(actor)),reason:'已确认任务应交给其他可用环境'})
  release(a)
  const row=()=>f.view(admin).automationQueue[0]
  assert.doesNotMatch(row().reason,/间隔/)
  f.tick(10000)
  release(b)
  assert.equal(row().claimable,true)
  assert.match(row().reason,/间隔/)
  assert.equal(row().autoAfter,'2031-01-01T00:00:30.000Z')
  f.tick(20000)
  assert.doesNotMatch(row().reason,/间隔/)
  assert.equal(f.next(b),null)
  assert.ok(f.next(a))
})

test('首次领取前预指派端被排除或撤权，队列区分原因，不伪造接管、领取或交回记录',()=>{
  const f=fixture()
  const r=planned(f)
  const t=f.act(admin,'task.create',{req:r.id,revision:r.revision,title:'预指派工作',end:'后端',owner:a.name})
  f.act(admin,'automation.itemPolicy',{id:t.id,kind:'task',revision:0,agentIds:[]})
  assert.match(f.view(admin).automationQueue[0].reason,/原负责人不在单项授权范围/)
  f.act(admin,'automation.itemPolicy',{id:t.id,kind:'task',revision:1})
  f.data.agents[0].revokedAt=f.ctx.now
  automation.revokeRuns({...f.ctx,actor:admin},a.id)
  const data=f.view(admin)
  assert.match(data.automationQueue[0].reason,/原负责人的委托已失效/)
  assert.equal(data.automationQueue[0].claimable,false)
  assert.equal(data.requirements[0].tasks[0].owner,a.name)
  assert.equal(data.handoffs.length,0)
  assert.equal(data.runs.length,0)
})

test('单轮费用默认未知，旧客户端保持兼容。金额与单位成对提交，零值、同值和省略分别记录',()=>{
  const f=fixture()
  f.add()
  const t=f.next()
  assert.deepEqual([t.run.cost,t.run.maxCost,t.run.costUnit],[null,null,''])
  const report=entry=>f.act(a,'automation.progress',{...lease(t),progress:'核对数据',...entry})
  t.run=report({})
  assert.equal(t.run.cost,null)
  const prior=structuredClone(f.data.runs[0])
  for (const p of [{cost:0},{costUnit:'元'},{cost:1,costUnit:'  '},{cost:-1,costUnit:'元'},
    {cost:null,costUnit:'元'},{cost:Infinity,costUnit:'元'},{cost:'0.1',costUnit:'元'},
    {cost:1,costUnit:'元\n美元'},{cost:1,costUnit:'元'.repeat(33)}]) assert.throws(()=>report(p),code(400))
  assert.deepEqual(f.data.runs[0],prior)
  t.run=report({cost:0,costUnit:' 元 '})
  assert.equal(t.run.cost,0)
  assert.equal(t.run.costUnit,'元')
  t.run=report({cost:1.05,costUnit:'元'})
  assert.throws(()=>report({cost:1,costUnit:'元'}),code(409))
  assert.throws(()=>report({cost:2,costUnit:'点'}),code(409))
  t.run=report({cost:1.05,costUnit:'元'})
  t.run=report({})
  t.run=f.act(a,'automation.renew',lease(t))
  assert.deepEqual(t.run.milestones.map(m=>[m.cost,m.costUnit]),[[null,''],[0,'元'],[1.05,'元'],[1.05,'元'],[1.05,'元']])
  const done=f.exec(a,t,'maintenance.complete',{...ref(t.item),evidence:'已完成'})
  assert.equal(done.run.cost,1.05)
  assert.equal(done.run.state,'已完成')
  assert.equal(f.view(admin).runs[0].cost,1.05)
})

test('旧客户端不提供费用时保持未知，正上限不推定消费，原时限和重试次数依旧生效',()=>{
  const f=fixture({maxCost:1,costUnit:'元',maxRetries:0,maxMinutes:1,leaseSeconds:120})
  f.add()
  const first=f.next()
  first.run=f.act(a,'automation.progress',{...lease(first),progress:'数据已准备'})
  assert.deepEqual([first.run.cost,first.run.maxCost,first.run.state],[null,1,'运行中'])
  assert.equal(first.run.milestones[0].cost,null)
  const stopped=f.act(a,'automation.fail',{...lease(first),reason:'缺少数据样例',retryable:true})
  assert.equal(stopped.cost,null)
  assert.equal(stopped.retryAt,'')
  assert.equal(f.next(),null)
  f.add({key:'legacy'})
  const second=f.next()
  assert.equal(Date.parse(second.run.deadline)-Date.parse(second.run.startedAt),60000)
  f.tick(60001)
  assert.throws(()=>f.act(a,'automation.renew',lease(second)),code(409))
  const ended=f.view(admin).runs.at(-1)
  assert.equal(ended.cost,null)
  assert.equal(ended.state,'状态未知')
})

test('费用等于或超过上限时保留完整回报、释放槽位且冻结原项，不能自动重试或继续技术交付',()=>{
  for (const amount of [3.5,4.25]) {
    const f=fixture({maxCost:3.5,costUnit:'USD',maxConcurrent:1})
    f.add(); f.add({key:'unrelated'})
    const t=f.next()
    assert.deepEqual([t.run.cost,t.run.maxCost,t.run.costUnit],[null,3.5,'USD'])
    assert.throws(()=>f.act(a,'automation.progress',{...lease(t),progress:'错误单位',cost:4,costUnit:'usd'}),code(409))
    const r=f.act(a,'automation.progress',{...lease(t),progress:'自测至第二轮',next:'核对剩余项',cost:amount,costUnit:'USD'})
    assert.equal(r.state,'已暂停')
    assert.match(r.reason,/费用上限/)
    assert.equal(r.cost,amount)
    assert.equal(r.milestones.at(-1).cost,amount)
    assert.equal(r.endedAt,f.ctx.now)
    assert.equal(r.failures,0)
    assert.ok(!r.retryAt && !f.data.runs[0]._leaseHash)
    assert.equal(f.view(a).queue.find(q=>q.id===t.item.id).reason,'等待人工核对')
    const late={...ref(r),lease:t.lease}
    assert.throws(()=>f.act(a,'automation.renew',late),code(403))
    assert.throws(()=>f.act(a,'automation.fail',{...late,reason:'再次尝试',retryable:true}),code(403))
    assert.throws(()=>f.exec(a,{...t,run:r},'maintenance.complete',{...ref(t.item),evidence:'迟到交付'}),code(403))
    const next=f.next(b)
    assert.notEqual(next.item.id,t.item.id)
    f.exec(b,next,'maintenance.complete',{...ref(next.item),evidence:'独立完成'})
    f.tick(300000)
    assert.equal(f.next(),null)
    f.act(admin,'automation.requeue',{...ref(r),checked:true,reason:'已核对费用和外部进程'})
    const replacement=f.next(b)
    assert.deepEqual([replacement.item.id,replacement.run.round,replacement.run.cost],[t.item.id,2,null])
    assert.equal(f.view(admin).runs[0].cost,amount)
  }
})

test('费用策略不能隐式清空，零上限禁止按编号或自动领取，不生成到期实例',()=>{
  const f=fixture({maxCost:2,costUnit:'点'})
  const before=structuredClone(f.data.policies[0])
  for (const bad of [{maxCost:-1,costUnit:'点'},{maxCost:0},{maxCost:null,costUnit:'点'},{costUnit:'点'},
    {maxCost:2,costUnit:''},{maxCost:NaN,costUnit:'点'},{maxCost:'2',costUnit:'点'}]) assert.throws(()=>f.policy(bad),code(400))
  assert.deepEqual(f.data.policies[0],before)
  assert.equal(f.policy({maxRetries:0}).maxCost,2)
  const existing=f.add()
  const idle=f.next()
  const available=f.add({key:'next'})
  f.act(admin,'automation.maintenanceRule',{...maintenance,key:'periodic',intervalMinutes:1})
  f.policy({maxCost:0,costUnit:'点'})
  const run=f.view(admin).runs[0]
  assert.equal(run.workId,existing.id)
  assert.equal(run.state,'已暂停')
  assert.equal(run.maxCost,0)
  assert.equal(run.cost,null)
  assert.throws(()=>f.act(a,'automation.renew',lease(idle)),code(403))
  assert.throws(()=>f.act(b,'automation.claim',{kind:'maintenance',...ref(available)}),code(409))
  assert.equal(f.next(),null)
  assert.equal(f.data.maintenance.length,2)
  assert.match(f.view(admin).maintenanceRules[0].queueReason,/费用上限/)
  const cleared=f.policy({maxCost:null})
  assert.deepEqual([cleared.maxCost,cleared.costUnit],[null,''])
  assert.equal(f.next().run.maxCost,null)
  assert.equal(f.view(admin).runs[0].state,'已暂停')
})

test('运行中上限只收紧。清除、放宽、改单位与触发已累计金额时不会绕开本轮限制',()=>{
  const f=fixture()
  f.add()
  const t=f.next()
  const progress=cost=>f.act(a,'automation.progress',{...lease(t),progress:'费用回报',cost,costUnit:'元'})
  t.run=progress(1)
  f.policy({maxCost:3,costUnit:'元'})
  t.run=progress(1.75)
  assert.equal(t.run.maxCost,3)
  f.policy({maxCost:6,costUnit:'元'})
  f.policy({maxCost:null,costUnit:''})
  t.run=progress(2)
  assert.equal(t.run.maxCost,3)
  f.policy({maxCost:2,costUnit:'元'})
  const stopped=f.view(admin).runs[0]
  assert.deepEqual([stopped.cost,stopped.maxCost,stopped.state],[2,2,'已暂停'])
  assert.match(stopped.reason,/费用上限/)
  assert.throws(()=>progress(2),code(403))
  f.add({key:'second'})
  const other=f.next()
  f.policy({maxCost:5,costUnit:'USD'})
  const paused=f.view(admin).runs[1]
  assert.equal(paused.id,other.run.id)
  assert.equal(paused.state,'已暂停')
  assert.match(paused.reason,/单位/)
  assert.equal(paused.costUnit,'元')
  assert.equal(paused.maxCost,2)
})

test('已到期进入状态未知的运行不能被暂停改写，本人签发的验证端不能绕过独立验证',()=>{
  const f=fixture({leaseSeconds:5})
  f.add()
  const t=f.next()
  f.tick(5000)
  assert.equal(f.view(admin).runs[0].state,'状态未知')
  assert.throws(()=>f.act(admin,'automation.pause',{...ref(t.run),reason:'不应改写到期状态'}),code(409))
  assert.equal(f.view(admin).runs[0].state,'状态未知')

  // Human admin delivers a task; a verify agent issued by that same human cannot verify it.
  const v=f.data.versions.push({id:'v1',name:'1.0',state:'进行中',revision:1})
  assert.ok(v)
  const req=f.act(admin,'requirement.create',{title:'独立验证隔离',version:'1.0',ends:['后端']})
  const task=f.act(admin,'task.create',{req:req.id,revision:req.revision,title:'导出实现',end:'后端'})
  f.act(admin,'task.claim',ref(task))
  const delivered=f.act(admin,'task.deliver',{...ref(f.data.requirements[0].tasks[0]),code:'c1',build:'b1',evidence:'自测通过'})
  const adminVerify=agent('管理者验证端','verify')
  f.data.members.push(adminVerify); f.data.agents.push(adminVerify)
  assert.throws(()=>f.act(adminVerify,'automation.claim',{kind:'task',...ref(delivered)}),code(409))
  const qaVerify={...agent('测试员验证端','verify'),issuedBy:qa.id}
  f.data.members.push(qaVerify); f.data.agents.push(qaVerify)
  const claimed=f.act(qaVerify,'automation.claim',{kind:'task',...ref(delivered)})
  assert.equal(claimed.run.agentId,qaVerify.id)
})

test('缺陷重开后补充复现不应误解除本轮接管，可正常核对交回',()=>{
  const f=fixture()
  const original=f.act(qa,'bug.create',bug)
  const canceled=f.act(qa,'bug.cancel',{...ref(original),reason:'旧版本不再维护'})
  f.act(qa,'bug.reopen',{...ref(canceled),reason:'新版本复现'})
  const run=f.next(a).run
  const taken=f.act(dev,'automation.takeover',{...ref(run),checked:true,reason:'改由人工修复'})
  for(const detail of ['补充环境','补充第二条路径','补充第三条路径']){
    f.act(qa,'bug.observe',{...ref(f.data.bugs[0]),detail})
    assert.equal(f.view(admin).runs.at(-1).state,'已接管')
  }
  f.act(dev,'automation.requeue',{...ref(taken),checked:true,reason:'原进程已停止'})
  assert.equal(f.next(b).item.id,original.id)
})

test('缺陷接管人必须有能力完成本轮，纯管理角色仍能核对交回',()=>{
  const f=fixture()
  const manager={id:'p2',name:'管理者',kind:'human',role:'pm'}
  f.data.members.push(manager)
  f.act(qa,'bug.create',bug)
  const first=f.next(a)
  const checked=run=>({...ref(run),checked:true,reason:'已核对现场'})
  assert.throws(()=>f.act(manager,'automation.takeover',checked(first.run)),code(403))
  f.act(manager,'automation.requeue',checked(first.run))
  const fix=f.next(a)
  f.exec(a,fix,'bug.fix',{...ref(fix.item),fix:'修复过滤',build:'b',code:'c',evidence:'自测通过'})
  const verify=f.next(b)
  assert.throws(()=>f.act(manager,'automation.takeover',checked(verify.run)),code(403))
  f.act(manager,'automation.requeue',checked(verify.run))
  const review=f.next(b)
  f.act(qa,'automation.takeover',checked(review.run))
  assert.equal(f.act(qa,'bug.retest',{...ref(review.item),pass:true,verdict:'验证通过'}).state,'已关闭')
})
