import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {testHours,testModel,hasWhSource} from './wh-mode.mjs'
import {fixture,ref} from './fixture.mjs'

const {schedule,workAxis,personalAxis,report,defaultSettings,upcoming}=hasWhSource?await import('../src/wh/plan.ts'):{}
const estimate=personDays=>({workEstimate:{personDays,before:[null,null,null,null,null]}})

testModel('WH · 岗位先看角色，已有多人多岗估时只改一个格，按看板日向前跨月分摊',()=>{
  assert.equal(workAxis({role:'dev',profileName:'后端工程师'},['前端']),1)
  assert.equal(workAxis({role:'pm'},['前端'],true),3)
  assert.equal(workAxis({role:'dev'},['后端','前端']),4)
  const row={entries:[{me:1},{me:1.5},{},{},{}],anchor:'2026-07-01',targetDate:'2027-03-01',followTestDate:true}
  assert.equal(personalAxis(row.entries,'me',1),1)
  assert.deepEqual(schedule(row).days,['2027-02-25','2027-02-26','2027-03-01'])
  const monthly=month=>report([row],defaultSettings(),{year:2027,month,scope:'按月',kind:'',personId:'',query:''})
  assert.equal(monthly(2).sum,1.5)
  assert.equal(monthly(3).sum,1)
  assert.equal(schedule({...row,manual:true,until:'2026-07-06'}).end,'2026-07-06')
})

testHours('WH · 需求分析、主责和两条子任务独立估时，完成时间、实际和需求汇总逐笔对账',async context=>{
  const {project,act,call,newUser,pm,view,command}=await fixture(context)
  const owner=await newUser('wh-owner','主责','dev')
  const helper=await newUser('wh-pair','协作开发','dev')
  const version=(await act('version.create',{name:'6.0',date:'2030-12-01'})).name
  const row=await act('requirement.create',{title:'分项估时',ends:['前端'],criteria:['通过']})
  const current=async()=>(await view()).data.requirements.find(item=>item.id===row.id)
  const plan=async(actor=pm)=>(await call('/wh/plan?projectId='+project,undefined,actor)).json
  const today=(await plan()).today
  const log=async(actor,target,personDays,workKind='需求开发')=>{
    const data={action:'create',operationId:randomUUID(),projectId:project,workDate:today,personDays,workKind,
      targetKind:target.id===row.id?'requirement':'task',targetId:target.id}
    const first=(await call('/wh/entries',data,actor)).json.result
    assert.equal((await call('/wh/entries',data,actor)).json.result.id,first.id)
    return first
  }
  assert.equal((await log(pm,row,0.4,'需求分析')).direction,'产品')
  await call('/wh/plan',{action:'estimate',operationId:randomUUID(),projectId:project,req:row.id,entries:[null,null,null,0.5,null]},pm)
  const scheduled=await act('requirement.schedule',{...ref(row),version})
  const board=await act('requirement.testDate',{...ref(scheduled),expectedTestDate:'2030-05-20'})
  const payload={...ref(board),...estimate(1.3)}
  await command('requirement.claim',{...ref(board),...estimate(-1)},owner,400)
  assert.equal((await current()).stage,'待领取')
  const operation=randomUUID()
  const claimed=await act('requirement.claim',payload,owner,200,operation)
  assert.deepEqual(await act('requirement.claim',payload,owner,200,operation),claimed)
  assert.equal(claimed.expectedTestDate,'2030-05-20')
  const add=async(title,person='')=>act('task.create',{req:row.id,revision:(await current()).revision,title,end:'后端',owner:person},owner)
  const first=await add('接口')
  await command('task.claim',{...ref(first),expectedTestDate:'2030-02-30',...estimate(2)},helper,400)
  const taken=await act('task.claim',{...ref(first),expectedTestDate:'2030-05-12',...estimate(2)},helper)
  assert.equal(taken.expectedTestDate,'2030-05-12')
  const assigned=await add('索引','协作开发')
  const change={...ref(assigned),...estimate(1.2),expectedTestDate:'2030-05-13'}
  await command('task.plan',change,owner,403)
  const second=await act('task.plan',change,helper)
  await command('task.plan',{...change,...ref(second)},helper,409)
  const pre=(await plan()).rows[0]
  assert.equal(pre.person,'主责')
  assert.equal(schedule(pre).total,5)
  assert.equal(schedule(pre).end,'2030-05-20')
  assert.equal((await plan(owner)).rows[0].entries[1].others,3.2)
  const delivery={code:'build',evidence:'自测通过'}
  await command('task.deliver',{...ref(taken),...delivery,completedAt:'2099-01-01T01:00Z'},helper,400)
  const completedAt=new Date(Date.now()-60000).toISOString()
  for(const task of [taken,second]){
    const result=await act('task.deliver',{...ref(task),...delivery,completedAt},helper)
    assert.equal(result.rounds[0].completedAt,completedAt)
    assert.equal(result.completedAt,completedAt)
    await log(helper,task,1.5)
    await act('task.integrate',ref(result),pm)
  }
  const before=await current()
  assert.equal(before.stage,'待测试')
  assert.ok(before.testSubmittedAt)
  assert.equal(before.completedAt,undefined)
  await command('requirement.finish',ref(before),helper,403)
  const done=await act('requirement.finish',{...ref(before),completedAt},owner)
  assert.equal(done.completedAt,completedAt)
  assert.equal(done.testSubmittedAt,before.testSubmittedAt)
  await command('requirement.finish',ref(done),owner,409)
  await log(owner,row,1.1)
  const summaryUrl='/wh/item-summary?projectId='+project+'&targetKind=requirement&targetId='+row.id
  const summary=(await call(summaryUrl,undefined,pm)).json
  assert.deepEqual([summary.directDays,summary.subtaskDays,summary.reqTotalDays,summary.estimateDays],[1.5,3,4.5,5])
  assert.equal((await call(summaryUrl,undefined,owner)).json.reqTotalDays,1.1)
  const reportUrl='/wh/report?projectId='+project+'&month='+today.slice(0,7)+'&reqId='+row.id
  const result=(await call(reportUrl,undefined,pm)).json
  assert.ok(result.activeKinds.includes('需求分析'))
  assert.deepEqual([result.detail.estimateDays,result.detail.directDays,result.detail.subtaskDays],[5,1.5,3])
})

testHours('WH · 改派只替换当前子任务估时，同一人兼做需求和子任务，返工分轮保留实际完成时间',async context=>{
  const {act,command,pm,view,call,newUser,project}=await fixture(context)
  const owner=await newUser('dual-contributor','双岗研发','dev')
  const prior=await newUser('prior-contributor','原研发','dev')
  const version=(await act('version.create',{name:'5.1',date:'2030-04-01'})).name
  const row=await act('requirement.create',{version,title:'任务改派',criteria:['能查看'],ends:['后端']})
  const req=await act('requirement.claim',{...ref(row),...estimate(1)},owner)
  const entry=await act('task.create',{req:req.id,revision:req.revision,title:'接口',end:'后端',owner:'原研发'},owner)
  const planned=await act('task.plan',{...ref(entry),...estimate(2),expectedTestDate:'2030-03-22'},prior)
  const reassigned=await act('task.reassign',{...ref(planned),owner:'双岗研发',checked:true},owner)
  assert.equal(reassigned.expectedTestDate,undefined)
  await command('task.plan',{...ref(reassigned),...estimate(4)},prior,403)
  const adjusted=await act('task.plan',{...ref(reassigned),...estimate(1.25),expectedTestDate:'2030-03-18'},owner)
  const getPlan=async()=>(await call('/wh/plan?projectId='+project,undefined,pm)).json.rows[0]
  const hours=await getPlan()
  assert.deepEqual(schedule(hours).values,[0,2.25,0,0,0])
  assert.equal(Object.keys(hours.entries[1]).length,2)
  const at=new Date(Date.now()-60000).toISOString()
  const first=await act('task.deliver',{...ref(adjusted),code:'first',evidence:'第一次',completedAt:at},owner)
  const current=async()=>(await view()).data.requirements.find(item=>item.id===row.id)
  await act('requirement.finish',ref(await current()),owner)
  const rejected=await act('task.verify',{...ref(first),pass:false,evidence:'缺少字段'},pm)
  const final=await act('task.deliver',{...ref(rejected),code:'again',evidence:'第二次'},owner)
  assert.equal(final.rounds[0].completedAt,at)
  assert.ok(final.rounds[1].completedAt>at)
  assert.equal((await current()).completedAt,undefined)
  assert.equal(schedule(await getPlan()).total,2.25)
})

testHours('WH · 直接交付只算一次，改期跟随看板，关闭项目工时后仍能填写完成时间',async context=>{
  const {project,act,call,pm,command}=await fixture(context)
  const version=(await act('version.create',{name:'2.1',date:'2030-11-01'})).name
  const create=title=>act('requirement.create',{version,title})
  const base=await create('未拆分')
  const board=await act('requirement.testDate',{...ref(base),expectedTestDate:'2030-04-01'})
  const upcomingPlan=(await call('/wh/plan?projectId='+project,undefined,pm)).json
  assert.deepEqual(upcoming(upcomingPlan,{query:'未拆分'},['2030-04']).map(item=>item.id),[base.id])
  assert.equal(upcoming(upcomingPlan,{query:''},['2030-05']).length,0)
  const first=await act('requirement.claim',{...ref(board),...estimate(1)})
  const changed=await act('requirement.testDate',{...ref(first),expectedTestDate:'2030-07-01'})
  const plan=(await call('/wh/plan?projectId='+project,undefined,pm)).json
  assert.equal(upcoming(plan,{query:''},['2030-07']).length,0)
  assert.equal(schedule(plan.rows[0]).end,'2030-07-01')
  const direct=await act('requirement.deliver',{...ref(changed),code:'initial',evidence:'通过'})
  assert.ok(direct.direct&&direct.completedAt)
  await call('/wh/entries',{action:'create',projectId:project,operationId:randomUUID(),targetKind:'task',targetId:direct.id,
    workDate:plan.today,workKind:'需求开发',personDays:2.5},pm)
  const summary=(await call('/wh/item-summary?projectId='+project+'&targetKind=requirement&targetId='+base.id,undefined,pm)).json
  assert.deepEqual([summary.myItemDays,summary.directDays,summary.subtaskDays,summary.reqTotalDays],[2.5,2.5,0,2.5])
  await call('/wh/plan',{projectId:project,action:'settings',operationId:randomUUID(),settings:{...plan.settings,enabled:false}},pm)
  const disabled=await create('关闭工时')
  await command('requirement.claim',{...ref(disabled),...estimate(1)},pm,403)
  const claim=await act('requirement.claim',{...ref(disabled),expectedTestDate:'2030-10-01'})
  const completedAt=new Date(Date.now()-120000).toISOString()
  const done=await act('requirement.deliver',{...ref(claim),completedAt,code:'next',evidence:'通过'})
  assert.equal(done.completedAt,completedAt)
})
