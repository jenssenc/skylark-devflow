import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import * as automation from '../server/automation/index.ts'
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
function split(f) {
  planned(f)
  const plan=f.next(a)
  const input={revision:plan.item.revision,tasks}
  const {result}=f.exec(a,plan,'plan',input)
  assert.deepEqual(result[1].dependsOn,[result[0].id])
  assert.equal(f.view(a).queue.find(x=>x.id===result[1].id).reason,'前置任务未完成')
  return result
}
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
