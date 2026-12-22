import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyData } from '../server/core.ts'
import * as work from '../server/work/index.ts'
import * as extra from '../server/extra/index.ts'
import * as automation from '../server/automation/index.ts'

const user = (name,role) => ({id:'m-'+name,name,role,kind:'human'})
const pm = user('产品负责人','pm'), dev = user('人工开发','dev'), release = user('版本负责人','release')
const qa = user('独立测试','qa')
const agent = (name,...capabilities) => ({id:'agent-'+name,name,role:'agent',kind:'agent',issuedBy:pm.id,
  expiresAt:'2030-02-01T00:00:00Z',capabilities})
const planner = agent('协调端','plan'), coder = agent('开发端','develop','report'), peer = agent('另一执行端','develop','fix')
const tester = agent('测试端','verify','report')
const ref = row => ({id:row.id,revision:row.revision})
const ticket = t => ({...ref(t.run),lease:t.lease})
const status = n => e => e.status === n
const delivery = {code:'export-commit',build:'export-candidate',evidence:'空列表、跨页与筛选回归通过'}
const verification = {pass:true,build:delivery.build,round:1,evidence:'独立核对列顺序与权限'}

// Run the three production modules synchronously on a fresh JSON snapshot per
// command, preserving nested dispatch identity and discarding a failed command.
function project() {
  const ctx = {projectId:'isolated-work-test',prefix:'DF',actor:pm,now:'2030-01-01T00:00:00Z',data:emptyData(),
    emit(type,detail) { ctx.data.events.push({type,detail,by:ctx.actor.name}) },
    dispatch(type,p) {
      automation.guard(ctx,type,p)
      const group = type.split('.')[0]
      if (['automation','agent'].includes(group)) return automation.handle(ctx,type,p)
      if (['bug','version','proposal'].includes(group)) return extra.handle(ctx,type,p)
      return work.handle(ctx,type,p)
    } }
  ctx.data.members = [pm,dev,release,qa,planner,coder,peer,tester]
  ctx.data.agents = [planner,coder,peer,tester]
  function act(actor,type,p={}) {
    ctx.actor = actor
    const previous = ctx.data
    ctx.data = JSON.parse(JSON.stringify(previous))
    try { return structuredClone(ctx.dispatch(type,p)) }
    catch (error) { ctx.data = previous; throw error }
  }
  const next = (who,actions) => act(who,'automation.next',actions ? {actions} : {})
  const exec = (who,t,command,payload) => act(who,'automation.execute',{...ticket(t),command,payload})
  const req = () => ctx.data.requirements[0]
  const task = id => req().tasks.find(t=>t.id === id)
  const version = act(pm,'version.create',{name:'1.7.0',note:'验证导出后登记',date:'2030-01-15'})
  const proposal = act(dev,'proposal.create',{title:'导出当前列表',desc:'保留列顺序和可见范围'})
  const adopted = act(pm,'proposal.adopt',{...ref(proposal),ends:['前端','后端']})
  assert.equal(act(pm,'proposal.adopt',ref(proposal)).req,adopted.req)
  assert.equal(req().id,adopted.req); assert.equal(req().source,proposal.id); assert.equal(req().version,'')
  act(pm,'automation.policy',{id:'default',revision:0,mode:'auto',versions:[version.name]})
  assert.equal(next(planner),null)
  act(pm,'requirement.schedule',{...ref(req()),version:version.name,urgent:true})
  return {ctx,act,req,task,version,exec,next}
}

test('实际守卫与三条业务线串联，主动拆分、等 PM、返工、独立验证、交付和发布登记', () => {
  const {ctx,act,req,task,version,exec,next} = project()
  const plan = next(planner)
  assert.equal(plan.item.id,req().id); assert.equal(plan.item.owner,planner.name)
  const list = [
    {key:'web',title:'按列顺序渲染',end:'前端',dependsOn:['api']},
    {key:'api',title:'筛选可见字段',end:'后端',criteria:['不导出隐藏列']},
  ]
  assert.throws(()=>exec(planner,plan,'plan',{revision:req().revision,tasks:[list[0],{...list[1],dependsOn:['web']}]}),status(400))
  assert.equal(req().tasks.length,0)
  const split = exec(planner,plan,'plan',{revision:req().revision,tasks:list})
  const [api,web] = split.result
  assert.deepEqual(web.dependsOn,[api.id]); assert.equal(req().tasks.length,2)
  assert.equal(req().stage,'进行中'); assert.equal(next(planner),null)
  const development = next(coder)
  assert.equal(development.item.id,api.id); assert.equal(next(peer),null)
  const decision = exec(coder,development,'decision.create',{req:req().id,task:api.id,revision:req().revision,
    title:'隐藏列如何处理',options:['忽略隐藏列','保持现状']})
  assert.equal(decision.run.state,'等待中'); assert.equal(req().stage,'待协作'); assert.equal(next(coder),null)
  assert.throws(()=>act(coder,'decision.resolve',{...ref(decision.result),answer:'忽略隐藏列'}),status(403))
  const resolved = act(pm,'decision.resolve',{...ref(decision.result),answer:'忽略隐藏列',reason:'按可见范围导出'})
  assert.deepEqual(resolved.ready,[api.id]); assert.equal(ctx.data.runs.at(-1).state,'等待中')
  const again = next(coder)
  assert.equal(again.item.id,api.id); assert.equal(again.run.round,2)
  assert.throws(()=>exec(coder,development,'task.deliver',{...ref(task(api.id)),...delivery}),status(403))
  const delivered = exec(coder,again,'task.deliver',{...ref(again.item),...delivery})
  assert.equal(delivered.result.state,'待联调'); assert.equal(next(peer),null)
  const check = next(tester)
  assert.equal(check.item.id,api.id)
  assert.equal(task(api.id).rounds[0].issuedBy,pm.id)
  assert.equal(task(api.id).rounds[0].byId,coder.id)
  assert.throws(()=>act(pm,'task.feedback',{...ref(check.item),build:delivery.build,path:'列表',device:'手机',criterion:'列顺序',reason:'变更'}),status(409))
  assert.throws(()=>act(qa,'task.verify',{...ref(check.item),...verification}),status(409))
  const returned = exec(tester,check,'task.verify',{...ref(check.item),...verification,pass:false,evidence:'隐藏字段仍存在'})
  assert.equal(returned.result.state,'待返工'); assert.equal(next(peer),null)
  const correction = next(coder)
  assert.equal(correction.item.id,api.id)
  exec(coder,correction,'task.deliver',{...ref(correction.item),...delivery,code:'fix-commit',build:'export-2'})
  const retest = next(tester)
  assert.throws(()=>exec(tester,retest,'task.verify',{...ref(retest.item),...verification}),status(409))
  exec(tester,retest,'task.verify',{...ref(retest.item),...verification,build:'export-2',round:2})
  assert.equal(task(api.id).rounds.length,2)
  const client = next(peer)
  assert.equal(client.item.id,web.id)
  exec(peer,client,'task.deliver',{...ref(client.item),...delivery})
  const uiCheck = next(tester)
  assert.throws(()=>act(pm,'requirement.move',{...ref(req()),stage:'待测试'}),status(409))
  const integrated = exec(tester,uiCheck,'task.integrate',{...ref(uiCheck.item),evidence:'端到端联调通过'})
  exec(tester,{...uiCheck,run:integrated.run},'task.verify',{...ref(integrated.result),...verification})
  assert.equal(req().stage,'待测试'); assert.equal(req().owner,planner.name)
  assert.throws(()=>act(tester,'requirement.accept',ref(req())),status(403))
  act(pm,'requirement.accept',ref(req()))
  const confirmed = act(release,'version.confirm',{...ref(version),noteRevision:version.noteRevision})
  const gate = act(release,'version.check',{id:version.id})
  assert.equal(gate.ready,true)
  const manifest = act(release,'version.release',{...ref(confirmed),scopeRevision:gate.scopeRevision,build:'release-export'})
  assert.equal(req().stage,'已上线'); assert.equal(manifest.details[0].tasks.length,2)
  assert.equal(ctx.data.proposals[0].state,'待复盘')
  assert.equal(next(coder),null)
  assert.throws(()=>act(pm,'task.invalidate',{...ref(task(api.id)),reason:'不得改写已发布版本'}),status(409))
})

test('两执行端及人争同一修订，核对后人工接管并交回，冻结旧执行端写入', () => {
  const {ctx,act,req,task,next,exec} = project()
  assert.throws(()=>act(pm,'requirement.schedule',{...ref(req()),version:req().version,owner:coder.name}),status(400))
  assert.throws(()=>act(pm,'task.create',{req:req().id,revision:req().revision,owner:tester.name,title:'导出',end:'后端'}),status(400))
  const t = act(pm,'task.create',{req:req().id,revision:req().revision,title:'导出',end:'后端'})
  const claim = {kind:'task',...ref(t)}
  const first = act(coder,'automation.claim',claim)
  assert.throws(()=>act(peer,'automation.claim',claim),status(409))
  assert.throws(()=>act(dev,'task.claim',ref(t)),status(409))
  assert.throws(()=>act(coder,'task.deliver',{...ref(first.item),...delivery}),status(403))
  assert.equal(task(t.id).owner,coder.name)
  const takeover = act(dev,'automation.takeover',{...ref(first.run),checked:true,reason:'已核对未提交改动'})
  assert.equal(task(t.id).owner,dev.name)
  assert.throws(()=>exec(coder,first,'task.deliver',{...ref(task(t.id)),...delivery}),status(403))
  assert.equal(next(coder),null)
  act(dev,'automation.requeue',{...ref(takeover),checked:true,reason:'已同步接口',summary:'继续补权限校验'})
  const second = next(peer)
  assert.equal(second.item.id,t.id); assert.equal(second.item.owner,peer.name)
  assert.equal(ctx.data.runs.length,2); assert.equal(ctx.data.handoffs.at(-1).summary,'继续补权限校验')
  assert.throws(()=>act(dev,'task.deliver',{...ref(task(t.id)),...delivery}),status(409))
  exec(peer,second,'task.deliver',{...ref(second.item),...delivery})
  act(qa,'task.verify',{...ref(task(t.id)),...verification})
  act(pm,'requirement.accept',ref(req()))
  assert.equal(req().acceptance.tasks[0].tester,qa.name)
})

test('目标变化冻结旧租约，操作人可复核。Agent 在业务层也不能冒签、借权或复用撤销授权', () => {
  const {ctx,act,req,task,next,exec} = project()
  const t = act(pm,'task.create',{req:req().id,revision:req().revision,title:'导出',end:'后端'})
  const first = next(coder)
  act(pm,'requirement.edit',{...ref(req()),desc:'只允许导出已授权字段'})
  assert.throws(()=>exec(coder,first,'task.deliver',{...ref(task(t.id)),...delivery}),status(409))
  assert.equal(task(t.id).rounds.length,0)
  const view = structuredClone(ctx.data)
  automation.publicData({...ctx,actor:pm,data:view})
  assert.equal(view.runs.at(-1).state,'已暂停')
  assert.throws(()=>work.handle({...ctx,actor:coder},'requirement.accept',ref(req())),status(403))
  assert.throws(()=>work.handle({...ctx,actor:tester},'task.deliver',{...ref(task(t.id)),...delivery}),status(403))
  ctx.data.agents.find(a=>a.id===coder.id).revokedAt = ctx.now
  assert.throws(()=>work.handle({...ctx,actor:coder},'task.deliver',{...ref(task(t.id)),...delivery}),status(403))
})

test('人工接管验证后整批提测和反馈同样核对本轮执行权，验证完毕后可退回新一轮', () => {
  const {act,req,task,next} = project()
  const t = act(pm,'task.create',{req:req().id,revision:req().revision,title:'受限列',end:'后端',owner:dev.name})
  act(dev,'task.deliver',{...ref(t),...delivery})
  const lease = next(tester)
  act(qa,'automation.takeover',{...ref(lease.run),reason:'已核对待验证构建',checked:true})
  const promote = who => act(who,'requirement.move',{...ref(req()),stage:'待测试'})
  const feedback = () => act(pm,'task.feedback',{...ref(task(t.id)),build:delivery.build,reason:'表头不一致',path:'导出',device:'桌面',criterion:'表头'})
  assert.throws(()=>promote(pm),status(409)); assert.throws(feedback,status(409))
  assert.equal(task(t.id).state,'待联调')
  promote(qa)
  act(qa,'task.verify',{...ref(task(t.id)),...verification})
  assert.equal(feedback().state,'待返工')
  act(dev,'task.deliver',{...ref(task(t.id)),...delivery,build:'candidate-b'})
  promote(pm)
  assert.equal(task(t.id).state,'待测试'); assert.equal(task(t.id).round,2)
})
