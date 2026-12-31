import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture,ref,ticket} from './fixture.mjs'

const autonomy={repository:'default',environment:'local',browser:true}
const input={title:'核对导出列序',version:'1.0',desc:'保留筛选顺序，导出本人可见的列',ends:['Web'],criteria:['按列序导出','过滤未授权列']}
const proof={code:'b'.repeat(40),build:'web-build-01',criteria:input.criteria,evidence:'自测通过，列序及权限各 1 项',environment:'local'}
const checked={checked:true,reason:'转交同一任务',summary:'已核对当前改动',next:'继续核对筛选结果',evidence:'已核对原作业退出，工作目录已隔离，未决写入已查清'}
const profile=agent=>({worker:agent.agent.id,base:'a'.repeat(40),repository:'default',environment:'local',ends:['Web','API'],
  metered:true,browser:true,steps:['plan','develop','verify','integrate','review']})

async function setup(t){
  const f=await fixture(t)
  const {rows:[{schema}]}=await f.db.query('select current_schema() as schema')
  t.diagnostic('临时项目 '+schema)
  await f.act('version.create',{name:input.version,date:'2031-08-01'})
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',maxRetries:4})
  const dev=await f.newUser('first-dev','真人研发','dev')
  const first=await f.grant('前端甲',['develop']),second=await f.grant('前端乙',['develop'])
  const qa=await f.grant('独立验证端',['verify']),planner=await f.grant('协调端',['plan'])
  const create=(extra={})=>f.act('requirement.create',{...input,autonomy,...extra})
  const read=async id=>(await f.view()).data.requirements.find(r=>r.id===id)
  const take=(agent,action='develop')=>f.act('automation.next',{actions:[action],profile:profile(agent),workspace:'job-'+randomUUID()},agent.headers)
  return {...f,dev,first,second,qa,planner,create,take,read}
}

async function checkManual(f,target,command){
  const operation=randomUUID(),payload={...ref(target),...proof}
  const result=await f.act(command,payload,f.dev,200,operation)
  assert.equal(result.state,'待联调')
  assert.deepEqual(await f.act(command,payload,f.dev,200,operation),result)
  assert.equal(result.rounds.length,1)
  assert.equal(result.rounds[0].by,'真人研发')
  assert.equal(result.rounds[0].automatic,undefined,'不能把真人交付记为 Agent 自动回报')
  return result
}

async function checkFollowUp(f,task){
  assert.ok((await f.take(f.planner,'plan'))===null,'不能跳过独立验证直接领取集成步骤')
  const lease=await f.take(f.qa,'verify')
  assert.equal(lease?.item.id,task.id,'交付后仍应就本任务独立验证')
  assert.equal(lease.context.workflow.manualSubmission,task.rounds[0].manualSubmission)
  if(task.rounds[0].manualSubmission)assert.equal(lease.context.delivery.tests,null,'真人自测说明不应被标为自动测试通过')
  await f.act('automation.execute',{...ticket(lease),command:'task.verify',payload:{...ref(lease.item),build:task.build,
    round:task.round,pass:true,criteria:input.criteria,evidence:'独立复验列序和权限通过'}},f.qa.headers)
  const next=await f.take(f.planner,'plan')
  assert.equal(next?.run.step,'integrate','独立验证后应能接续本单集成')
  assert.deepEqual(next.context.workflow.sources.map(s=>[s.id,s.code,s.build]),[[task.id,proof.code,proof.build]])
  const candidate={manifest:next.context.workflow.manifest,code:'c'.repeat(40),build:'combined-01'}
  await f.act('automation.execute',{...ticket(next),command:'workflow.integrate',payload:{...ref(next.item),...candidate,
    evidence:'组合验证输入',preview:f.url+'/',expiresAt:new Date(Date.now()+120000).toISOString()}},f.planner.headers)
  const review=await f.take(f.qa,'verify')
  assert.equal(review?.run.step,'review')
  const checks=review.context.workflow.clauses.map(({id})=>({id,pass:true,evidence:'组合复验记录'}))
  await f.act('automation.execute',{...ticket(review),command:'workflow.review',payload:{...ref(review.item),...candidate,checks}},f.qa.headers)
  const finished=await f.read(next.item.id)
  assert.equal(finished.executionSummary.verified,true)
  assert.equal(finished.acceptance,undefined,'技术交付不能代替真人验收')
}

test('1A · 真人先领自主单，直接交付复用原入口，再由独立端验证、协调端集成',async t=>{
  const f=await setup(t),req=await f.create()
  const mine=await f.act('requirement.claim',ref(req),f.dev)
  assert.ok((await f.take(f.first))===null)
  assert.equal((await f.view()).data.runs.length,0)
  await f.command('requirement.deliver',{...ref(mine),...proof,code:'short'},f.dev,400)
  await f.command('requirement.deliver',{...ref(mine),...proof,build:proof.code},f.dev,400)
  await f.command('requirement.deliver',{...ref(mine),...proof,evidence:''},f.dev,400)
  await f.command('requirement.deliver',{...ref(mine),...proof,automatic:{tests:{status:'passed'}}},f.dev,403)
  assert.equal((await f.read(req.id)).tasks.length,0,'失败的直接交付不能留下任务')
  const task=await checkManual(f,mine,'requirement.deliver')
  assert.equal(task.rounds[0].manualSubmission,true)
  assert.equal((await f.read(req.id)).tasks.length,1)
  await checkFollowUp(f,task)
})

test('1A · 暂停后真人核对接管，自主单原任务可以人工交付并继续独立验证',async t=>{
  const f=await setup(t),req=await f.create(),lease=await f.take(f.first)
  const paused=await f.act('automation.pause',{...ref(lease.run),reason:'核对原作业'})
  const taken=await f.act('automation.takeover',{...ref(paused),...checked},f.dev)
  assert.equal(taken.state,'已接管')
  const [task]=(await f.read(req.id)).tasks
  assert.equal(task.id,lease.item.id)
  assert.equal(task.owner,'真人研发')
  assert.ok((await f.take(f.second))===null)
  const delivered=await checkManual(f,task,'task.deliver')
  assert.equal(delivered.rounds[0].manualSubmission,true)
  await checkFollowUp(f,delivered)
})

test('1A · 同一全自动项目中普通人工单仍按原入口交付，不要求自主执行回报',async t=>{
  const f=await setup(t),req=await f.act('requirement.create',input)
  assert.ok((await f.take(f.first))===null)
  const mine=await f.act('requirement.claim',ref(req),f.dev)
  const task=await checkManual(f,mine,'requirement.deliver')
  assert.ok(task.direct)
  assert.equal(task.rounds[0].manualSubmission,undefined)
  assert.equal((await f.read(req.id)).autonomy,undefined)
  assert.equal((await f.view()).data.runs.length,0)
})

function report(lease){
  return {...ticket(lease),workId:lease.item.id,workRevision:lease.item.revision,snapshotId:lease.context.snapshotId,
    code:proof.code,build:proof.build,evidence:proof.evidence,tests:{status:'passed',summary:proof.evidence}}
}

async function rejectOld(f,lease){
  const before=await f.view()
  await f.command('automation.renew',ticket(lease),f.first.headers,403)
  await f.command('automation.progress',{...ticket(lease),progress:'过时进展'},f.first.headers,403)
  await f.command('automation.report',report(lease),f.first.headers,403)
  await f.command('automation.release',{...ticket(lease),reason:'过时交回'},f.first.headers,403)
  const after=await f.view()
  assert.equal(after.revision,before.revision)
  assert.equal(after.data.events.length,before.data.events.length)
  assert.equal(after.data.handoffs.length,before.data.handoffs.length)
}

async function race(f,command,item){
  // Mix automatic, explicit-number and human claim paths in one transaction race.
  // When the direct task already exists its parent is no longer in the queue.
  async function claim(type,payload,headers){
    const response=await fetch(f.url+'/api'+f.base+'/commands',{method:'POST',headers:{...headers,'content-type':'application/json'},
      body:JSON.stringify({type,payload,operationId:randomUUID()})})
    const {result}=await response.json()
    const gone=type==='automation.claim'&&payload.kind==='requirement'&&response.status===403
    assert.ok(gone||[200,409].includes(response.status),type+' 状态 '+response.status)
    return result
  }
  const explicit={...ref(item),kind:command.split('.')[0],action:'develop',profile:profile(f.first),workspace:'job-'+randomUUID()}
  const [a,b,mine]=await Promise.all([claim('automation.claim',explicit,f.first.headers),f.take(f.second),claim(command,ref(item),f.dev)])
  assert.equal([a,b,mine].filter(Boolean).length,1,'自动、按号和真人领取只应有一个成功')
  const state=(await f.view()).data,r=state.requirements[0],winner=a??b
  assert.equal(state.events.filter(event=>event.type===command).length,1)
  assert.equal(state.runs.length,mine?0:1)
  assert.equal(r.tasks.length,command==='requirement.claim'&&mine?0:1)
  if(mine)assert.equal((command==='requirement.claim'?r:r.tasks[0]).owner,'真人研发')
  else{
    assert.equal(state.runs[0].id,winner.run.id)
    assert.equal(state.runs[0].state,'运行中')
    assert.equal(state.runs[0].workId,r.tasks[0].id)
    assert.equal(state.runs[0].agent,r.tasks[0].owner)
  }
}

test('1A A06 · 按号、自动和一名真人同时争领自主单，只能产生一位负责人',async t=>{
  const f=await setup(t),req=await f.create()
  await race(f,'requirement.claim',req)
})

test('1A A06 · 真人先领后拆分，原任务交回后两个端和真人争领只生效一次',async t=>{
  const f=await setup(t),req=await f.create()
  const mine=await f.act('requirement.claim',ref(req),f.dev)
  const task=await f.act('task.create',{req:req.id,revision:mine.revision,title:input.title,end:'Web',criteria:input.criteria,owner:mine.owner},f.dev)
  assert.equal(task.state,'进行中')
  assert.ok((await f.take(f.first))===null)
  const shared=await f.act('task.handoff',{...ref(task),...checked},f.dev)
  assert.equal(shared.id,task.id)
  assert.equal(shared.state,'待领取')
  assert.equal(shared.owner,'')
  await race(f,'task.claim',shared)
})

test('1A AWF-11 · 暂停、接管、交回逐步核对，旧端不能续写，接替端沿原任务提交',async t=>{
  const f=await setup(t),req=await f.create(),lease=await f.take(f.first)
  const work=lease.item.id
  const pause=await f.act('automation.pause',{...ref(lease.run),reason:'核对原进程是否停止'})
  assert.equal(pause.state,'已暂停')
  await rejectOld(f,lease)
  assert.ok((await f.take(f.second))===null)
  await f.command('automation.takeover',{...ref(pause),...checked,checked:false},f.dev,400)
  await f.command('automation.takeover',{...ref(pause),...checked,evidence:undefined},f.dev,409)
  await f.command('automation.takeover',{...ref(lease.run),...checked},f.dev,409)
  await f.command('task.claim',ref((await f.read(req.id)).tasks[0]),f.dev,409)
  const op=randomUUID(),payload={...ref(pause),...checked}
  const taken=await f.act('automation.takeover',payload,f.dev,200,op)
  assert.equal((await f.act('automation.takeover',payload,f.dev,200,op)).id,taken.id)
  const [human]=(await f.read(req.id)).tasks
  assert.equal(human.id,work)
  assert.equal(human.owner,'真人研发')
  assert.equal((await f.view()).data.handoffs.length,1)
  assert.ok((await f.take(f.second))===null)
  await rejectOld(f,lease)
  await f.command('task.handoff',{...ref(human),...checked},f.dev,409)
  await f.command('automation.requeue',{...ref(taken),...checked,evidence:undefined},f.dev,409)
  const other=await f.newUser('peer-dev','同事研发','dev')
  await f.command('automation.requeue',{...ref(taken),...checked},other,403)
  const returned=await f.act('automation.requeue',{...ref(taken),...checked},f.dev)
  assert.equal(returned.state,'已交回')
  const [pending]=(await f.read(req.id)).tasks
  assert.equal(pending.id,work)
  assert.equal(pending.owner,'')
  assert.equal(pending.state,'待领取')
  const replacement=await f.take(f.second)
  assert.equal(replacement?.item.id,work)
  assert.equal(replacement.run.round,lease.run.round+1)
  assert.notEqual(replacement.run.id,lease.run.id)
  await rejectOld(f,lease)
  await f.command('automation.requeue',{...ref(returned),...checked},f.dev,409)
  const delivered=await f.act('automation.report',report(replacement),f.second.headers)
  assert.equal(delivered.result?.state,'待联调')
  const data=(await f.view()).data
  assert.deepEqual(data.runs.map(run=>run.state),['已交回','已完成'])
  assert.deepEqual(data.handoffs.map(h=>[h.runId,h.evidence]),[[lease.run.id,checked.evidence],[lease.run.id,checked.evidence]])
  assert.equal(data.requirements[0].tasks[0].rounds.length,1)
  await checkFollowUp(f,data.requirements[0].tasks[0])
})

test('1A AWF-11 · 项目暂停再开启不复活旧运行，核对后才可重领，普通人工需求不受影响',async t=>{
  const f=await setup(t),req=await f.create(),lease=await f.take(f.first)
  const policy=(await f.view()).data.policies[0]
  const paused=await f.act('automation.policy',{...ref(policy),mode:'auto',paused:true})
  const run=(await f.view()).data.runs[0]
  assert.equal(run.state,'已暂停')
  assert.ok((await f.take(f.second))===null)
  await rejectOld(f,lease)
  const plain=await f.act('requirement.create',{...input,title:'人工核对'})
  const owned=await f.act('requirement.claim',ref(plain),f.dev)
  await checkManual(f,owned,'requirement.deliver')
  await f.act('automation.policy',{...ref(paused),mode:'auto',paused:false})
  assert.ok((await f.take(f.second))===null)
  await rejectOld(f,lease)
  await f.act('automation.requeue',{...ref(run),...checked})
  const resumed=await f.take(f.second)
  assert.equal(resumed?.item.id,lease.item.id)
  assert.equal(resumed.run.orderId,req.id)
  assert.equal(resumed.run.round,2)
})

test('1A A18 · 撤权后未核对前不得换人，确认隔离后同一任务由替补端领取',async t=>{
  const f=await setup(t),req=await f.create(),lease=await f.take(f.first)
  await f.call(f.base+'/agents/'+f.first.agent.id,undefined,f.pm,200,'DELETE')
  const frozen=(await f.view()).data.runs[0]
  assert.equal(frozen.state,'已撤销')
  assert.ok((await f.take(f.second))===null)
  await f.command('automation.report',report(lease),f.first.headers,401)
  await f.command('automation.requeue',{...ref(frozen),...checked,evidence:undefined},f.pm,409)
  assert.equal((await f.read(req.id)).tasks[0].rounds.length,0)
  await f.act('automation.requeue',{...ref(frozen),...checked})
  const replacement=await f.take(f.second)
  assert.equal(replacement?.item.id,lease.item.id)
  await f.command('automation.renew',ticket(lease),f.first.headers,401)
  assert.equal((await f.act('automation.report',report(replacement),f.second.headers)).result.state,'待联调')
})

test('1A AWF-11 · 真人接管独立验证时保留交付者，部分验证不释放，交回后续验剩余条款',async t=>{
  const f=await setup(t),req=await f.create(),lease=await f.take(f.first)
  const tester=await f.newUser('manual-qa','真人复验','qa')
  const delivered=(await f.act('automation.report',report(lease),f.first.headers)).result
  const review=await f.take(f.qa,'verify')
  const paused=await f.act('automation.pause',{...ref(review.run),reason:'人工复验'})
  const taken=await f.act('automation.takeover',{...ref(paused),...checked},tester)
  const [task]=(await f.read(req.id)).tasks
  assert.equal(task.id,delivered.id)
  assert.equal(task.owner,lease.run.agent)
  const pass=(item,index)=>({...ref(item),round:delivered.round,build:delivered.build,criteria:[input.criteria[index]],pass:true,evidence:'逐条复验通过'})
  await f.command('task.verify',pass(task,0),f.pm,409)
  const partial=await f.act('task.verify',pass(task,0),tester)
  assert.deepEqual(partial.needsReview,[input.criteria[1]])
  assert.ok((await f.take(f.qa,'verify'))===null)
  await f.command('automation.execute',{...ticket(review),command:'task.verify',payload:pass(partial,1)},f.qa.headers,403)
  await f.act('automation.requeue',{...ref(taken),...checked},tester)
  const resumed=await f.take(f.qa,'verify')
  assert.equal(resumed?.item.id,delivered.id)
  assert.notEqual(resumed.run.id,review.run.id)
  assert.equal(resumed.item.round,delivered.round)
  const done=await f.act('automation.execute',{...ticket(resumed),command:'task.verify',payload:pass(resumed.item,1)},f.qa.headers)
  assert.equal(done.result.state,'已完成')
  const [finished]=(await f.read(req.id)).tasks
  assert.equal(finished.owner,lease.run.agent)
  assert.equal(finished.rounds.length,1)
  assert.deepEqual(finished.rounds[0].checks.map(check=>check.by),['真人复验',f.qa.agent.name])
  assert.equal((await f.take(f.planner,'plan'))?.run.step,'integrate')
})

test('1A AWF-11 · 真人接管多端拆分，两端交付复验后应可接续组合集成',async t=>{
  const f=await setup(t),req=await f.create({ends:['Web','API']})
  const planning=await f.take(f.planner,'plan')
  assert.equal(planning?.run.step,'plan')
  const paused=await f.act('automation.pause',{...ref(planning.run),reason:'人工接管拆分'})
  const taken=await f.act('automation.takeover',{...ref(paused),...checked},f.dev)
  assert.equal(taken.takenBy,'真人研发')
  assert.ok((await f.take(f.planner,'plan'))===null)
  const tasks=[]
  for(const [index,end] of req.ends.entries()){
    const parent=await f.read(req.id)
    tasks.push(await f.act('task.create',{req:req.id,revision:parent.revision,title:end+' 导出核对',end,criteria:[input.criteria[index]]},f.dev))
    if(index===0){
      assert.equal((await f.view()).data.runs[0].state,'已接管')
      assert.ok((await f.take(f.planner,'plan'))===null,'只拆出一个端时，原拆分仍由真人接管')
      assert.ok((await f.take(f.first))===null,'未覆盖全部父条款时不能开工')
    }
  }
  const split=(await f.view()).data
  assert.equal(split.runs[0].state,'已交回','完整拆分后无需再次人工交回')
  assert.equal(split.requirements[0].owner,'真人研发')
  assert.equal(split.runs.length,1)
  await f.command('automation.renew',ticket(planning),f.planner.headers,403)
  await f.command('automation.requeue',{...ref(taken),...checked},f.dev,409)
  for(const agent of [f.first,f.second]){
    const lease=await f.take(agent)
    assert.ok(lease?.item.id,'拆分完成后执行端应可领取子任务')
    const delivered=await f.act('automation.report',{...report(lease),code:(agent===f.first?'b':'c').repeat(40),build:'build-'+lease.item.end},agent.headers)
    assert.equal(delivered.result?.state,'待联调')
  }
  for(let i=0;i<2;i++){
    const lease=await f.take(f.qa,'verify')
    assert.ok(lease?.item.id)
    await f.act('automation.execute',{...ticket(lease),command:'task.verify',payload:{...ref(lease.item),round:lease.item.round,
      build:lease.item.build,pass:true,criteria:lease.item.criteria,evidence:'独立复验本端条款'}},f.qa.headers)
  }
  const finished=await f.read(req.id)
  assert.deepEqual(finished.tasks.map(task=>task.state),['已完成','已完成'])
  const next=await f.take(f.planner,'plan')
  assert.equal(next?.run.step,'integrate','已结束的拆分接管不能一直占用同一需求的组合步骤')
  assert.notEqual(next.run.id,planning.run.id)
  assert.equal((await f.read(req.id)).owner,'真人研发')
  assert.deepEqual(next.context.workflow.sources.map(row=>row.id).sort(),tasks.map(row=>row.id).sort())
})

test('1A AWF-11 · 原端主动交回后真人领取同一任务，原领取回执不能重新取得执行权',async t=>{
  const f=await setup(t),req=await f.create()
  const op=randomUUID(),args={actions:['develop'],profile:profile(f.first),workspace:'first-'+randomUUID()}
  const lease=await f.act('automation.next',args,f.first.headers,200,op)
  const released=await f.act('automation.release',{...ticket(lease),reason:'已停止工作并保留受控目录'},f.first.headers)
  assert.equal(released.state,'已交回')
  const [available]=(await f.read(req.id)).tasks
  const mine=await f.act('task.claim',ref(available),f.dev)
  assert.equal(mine.id,lease.item.id)
  assert.ok((await f.take(f.second))===null)
  const replay=await f.command('automation.next',args,f.first.headers,409,op)
  assert.equal(replay.code,'LEASE_ENDED')
  await rejectOld(f,lease)
  await checkFollowUp(f,await checkManual(f,mine,'task.deliver'))
})

test('1A A18 · 实际租约到期不直接重派，核清原作业后才允许接续',async t=>{
  const f=await setup(t)
  const policy=(await f.view()).data.policies[0]
  await f.act('automation.policy',{...ref(policy),mode:'auto',leaseSeconds:5})
  await f.create()
  const lease=await f.take(f.first)
  const remaining=Date.parse(lease.run.expiresAt)-Date.now()
  assert.ok(Number.isFinite(remaining)&&remaining<=5500)
  await delay(Math.max(0,remaining)+50)
  const expired=(await f.view()).data.runs[0]
  assert.equal(expired.state,'状态未知')
  await f.command('automation.renew',ticket(lease),f.first.headers,409)
  await f.command('automation.report',report(lease),f.first.headers,409)
  await f.command('automation.pause',{...ref(expired),reason:'过期后暂停'},f.pm,409)
  await f.command('automation.requeue',{...ref(expired),...checked,evidence:undefined},f.pm,409)
  assert.ok((await f.take(f.second))===null)
  await f.act('automation.requeue',{...ref(expired),...checked})
  const resumed=await f.take(f.second)
  assert.equal(resumed?.item.id,lease.item.id)
  assert.equal(resumed.run.round,2)
  await rejectOld(f,lease)
})
