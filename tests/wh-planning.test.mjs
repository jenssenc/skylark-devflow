import {hasWhSource,testModel,testHours as test} from './wh-mode.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {createApi} from '../server/api.ts'
import {migrate} from '../server/db.ts'
import {unzipEntries} from './wh-workbook.mjs'
const {axes,defaultSettings,report,schedule,sheetsFor,work}=hasWhSource ? await import('../src/wh/plan.ts') : {}

const period={year:2026,month:12,scope:'按月',kind:'',personId:'',query:''}
const seed=personId=>({action:'create',id:randomUUID(),kind:'运维',title:'跨月容灾演练',req:'',personId,
  anchor:'2026-12-30',until:'',manual:false,parallel:false,entries:[null,null,null,null,3.25]})
async function setup(t){
  const f=await fixture(t)
  const projectId=f.project,actor=(await f.view()).user
  const read=async (auth=f.pm,status=200)=>(await f.call('/wh/plan?projectId='+projectId,undefined,auth,status)).json
  const write=async (data,auth=f.pm,status=200)=>(await f.call('/wh/plan',{projectId,operationId:randomUUID(),...data},auth,status)).json
  const receipt=async (operation,auth=f.pm,status=200)=>(await f.call('/wh/operations/'+projectId+'/'+operation,undefined,auth,status)).json
  return {...f,read,write,receipt,actor,projectId}
}

testModel('WH-12/13 · 工作日、跨年、手动和并行排期在月表、半年表与年表逐岗守恒',()=>{
  const config=defaultSettings()
  const row={...seed('me'),entries:[{a:1.13,b:0.22},{b:0.89},{a:0.5},{c:0.25},{}]}
  assert.equal(work('2026-10-01'),false)
  assert.equal(work('2026-10-10'),true)
  assert.equal(work('2027-02-12'),false)
  assert.equal(work('2027-02-14'),true)
  assert.equal(work('2027-02-14',{'2027-02-14':false}),false)
  assert.equal(work('2028-02-29'),true)
  assert.deepEqual(schedule(row).days,['2026-12-30','2026-12-31','2027-01-04'])
  assert.deepEqual(schedule({...row,parallel:true}).days,['2026-12-30','2026-12-31'])
  assert.equal(schedule({...row,manual:true,until:'2026-12-31'}).over,true)
  assert.match(schedule({...row,anchor:'2026-12-26',manual:true,until:'2026-12-27'}).err,/没有工作日/)
  assert.equal(schedule({...row,anchor:'2026-02-29'}).err!=null,true)
  assert.match(schedule({...row,anchor:'2099-12-31'}).err,/范围|工作日/)
  for(const options of [{},{parallel:true},{manual:true,until:'2027-01-08'}]){
    const item={...row,...options}
    const plan=schedule(item)
    const left=report([item],config,{...period,scope:'下半年'})
    const right=report([item],config,{...period,scope:'上半年',year:2027})
    for(const [k,v] of plan.values.entries())assert.equal(Math.round((left.byRole[k]+right.byRole[k])*100),Math.round(v*100),axes[k])
    assert.equal(Math.round((left.sum+right.sum)*100),299)
    for(const year of [2026,2027]){
      const full=report([item],config,{...period,year,scope:'全年'})
      const months=Array.from({length:12},(_,i)=>report([item],config,{...period,month:i+1,year}))
      assert.equal(full.goal,240)
      assert.equal(full.rows.length,full.sum?1:0)
      assert.deepEqual(full.summary.map(s=>s.byRole),months.map(m=>m.byRole))
    }
  }
  const data={rows:[row],settings:{...config,targets:{'2026-12':1.01}},requirements:[]}
  const table=sheetsFor(data,period,true)
  assert.deepEqual(table[0].rows[0].slice(0,6),['2026-12',1,2,1.01,0,'是'])
  const filtered=sheetsFor(data,{...period,kind:'运维'},false)
  assert.deepEqual(filtered[0].headers,['月份','事项数','计划人天'])
  assert.ok(!filtered[1].headers.includes('前端'))
})

test('WH-12 · 交错填同一岗位，单格并发保护，空白和零分开，回执不重复写入',async t=>{
  const f=await setup(t),dev=await f.newUser('plan-helper','小吴','dev'),id=(await f.view(dev)).user.id
  const draft=seed(f.actor.id)
  draft.entries.fill(null)
  await f.write({...draft,entries:[0.001,null,null,null,null]},f.pm,400)
  await f.write({...draft,personId:randomUUID()},f.pm,400)
  await f.write({...draft,expectedActorId:id},f.pm,403)
  const created=await f.write(draft)
  const own={action:'cell',id:draft.id,axis:0,personDays:0.01,before:null,operationId:randomUUID()}
  const partner={...own,operationId:randomUUID(),personDays:1.23}
  const [mine,theirs]=await Promise.all([f.write(own),f.write(partner,dev)])
  const [row]=(await f.read()).rows
  assert.equal(row.revision,3)
  assert.equal(row.history.length,3)
  assert.deepEqual(row.entries[0],{[id]:1.23,[f.actor.id]:0.01})
  assert.equal(schedule(row).total,1.24)
  const limited=(await f.read(dev)).rows[0]
  assert.deepEqual(limited.entries[0],{[id]:1.23,others:0.01})
  assert.equal(limited.history.length,1)
  assert.equal(limited.canEdit,false)
  assert.ok(!Object.hasOwn(theirs.result.row.entries[0],f.actor.id))
  assert.equal((await f.write(own)).revision,mine.revision)
  assert.deepEqual((await f.receipt(own.operationId)).result,{id:row.id})
  await f.write({...own,personDays:2},f.pm,409)
  await f.write({...own,operationId:randomUUID(),personDays:2},f.pm,409)
  await f.write({...own,operationId:randomUUID(),before:0.01,actorId:id},f.pm,400)
  await f.write({action:'remove',...ref(row)},dev,403)
  await f.write({action:'patch',...ref(row),patch:{personId:id}},dev,403)
  await f.write({action:'patch',...ref(created.result.row),patch:{title:'旧标题'}},f.pm,409)
  await f.write({...own,operationId:randomUUID(),before:0.01,personDays:0})
  assert.equal((await f.read()).rows[0].entries[0][f.actor.id],0)
  await f.write({...own,operationId:randomUUID(),before:0,personDays:null})
  assert.deepEqual((await f.read()).rows[0].entries[0],{[id]:1.23})
  await f.write({...own,operationId:randomUUID(),personDays:1095},f.pm,400)
  assert.equal((await f.read()).rows[0].revision,5)
  const {headers}=await f.grant('预排边界核对',['develop'])
  await f.read(headers,403)
  await f.write({...draft,id:randomUUID()},headers,403)
  assert.equal((await f.view(headers)).user.workHours,undefined)
})

test('WH-14 · 未安装时建库，开启、关闭和恢复后保留排期、实报与期间新增需求',async t=>{
  const initial=process.env.DEVFLOW_WH
  t.after(()=>{if(initial===undefined)delete process.env.DEVFLOW_WH;else process.env.DEVFLOW_WH=initial})
  process.env.DEVFLOW_WH='off'
  const f=await fixture(t)
  const {user}=await f.view()
  assert.equal(user.workHours.installed,false)
  const draft=seed(user.id)
  const plan='/wh/plan?projectId='+f.project,week='/wh/week?projectId='+f.project
  const cycle=async (switchValue,check)=>{
    process.env.DEVFLOW_WH=switchValue
    await migrate(f.db)
    const api=createApi(f.db,{localDemo:true})
    const call=async(path,payload,expected=200)=>{
      const response=await api.inject({url:'/api'+path,method:payload?'POST':'GET',headers:f.pm,payload})
      assert.equal(response.statusCode,expected,path+' '+response.json().error)
      return response.json()
    }
    try{await check(call)}finally{await api.close()}
  }
  await cycle('on',async call=>{
    assert.equal((await call(plan)).rows.length,0)
    await call('/wh/plan',{...draft,projectId:f.project,operationId:randomUUID()})
    await call('/wh/entries',{action:'create',operationId:randomUUID(),projectId:f.project,targetId:draft.id,
      targetKind:'other',workKind:'技术维护',personDays:0.21,workDate:(await call(week)).today})
  })
  await cycle('off',async call=>{
    assert.equal((await call(f.base)).user.workHours.enabled,false)
    await call(plan,undefined,404)
    await call(week,undefined,404)
    await call(f.base+'/commands',{type:'requirement.create',payload:{title:'停用期间创建'},operationId:randomUUID()})
  })
  await cycle('on',async call=>{
    const restored=await call(plan)
    assert.ok(restored.requirements.some(r=>r.title==='停用期间创建'))
    assert.deepEqual(restored.rows.map(r=>[r.id,r.entries[4][user.id]]),[[draft.id,3.25]])
    assert.deepEqual((await call(week)).entries.map(e=>[e.targetId,e.personDays]),[[draft.id,0.21]])
  })
})

test('WH-12/14 · 运维可登记实际，单独停用、重开、回执与跨项目统计相互隔离',async t=>{
  const f=await setup(t),dev=await f.newUser('ops-member','值班研发','dev')
  const initial=await f.read()
  const draft=seed(f.actor.id)
  const plan=await f.write(draft)
  const weekPath='/wh/week?projectId='+f.project
  const week=(await f.call(weekPath,undefined,f.pm)).json
  const target=week.catalog.find(i=>i.targetId===draft.id)
  assert.equal(target.defaultKind,'技术维护')
  assert.equal(week.entries.length,0)
  const log={action:'create',operationId:randomUUID(),projectId:f.project,targetId:target.targetId,targetKind:'other',
    workKind:target.defaultKind,personDays:0.23,workDate:week.today}
  const entry=(await f.call('/wh/entries',log,f.pm)).json.result
  assert.equal(entry.targetTitle,draft.title)
  assert.equal(entry.personDays,0.23)
  assert.equal((await f.read()).rows[0].revision,1)
  const estimated=await f.act('requirement.create',{title:'预排停用前估时'})
  const estimate={projectId:f.project,operationId:randomUUID(),reqId:estimated.id,personDays:0.35,revision:0}
  await f.call('/wh/estimates',estimate,f.pm)
  const settings={...initial.settings,planning:false}
  await f.write({action:'settings',settings},dev,403)
  await f.write({action:'settings',settings:{...settings,target:0}},f.pm,400)
  await f.write({action:'settings',settings:{...settings,targets:{'2026-13':1}}},f.pm,400)
  await f.write({action:'settings',settings:{...settings,calendar:{'2026-13-02':true}}},f.pm,400)
  await f.write({action:'settings',settings})
  await f.write({action:'settings',settings},f.pm,409)
  await f.read(dev,403)
  assert.equal((await f.read()).rows.length,0)
  await f.call('/wh/estimates',{...estimate,operationId:randomUUID(),revision:1},f.pm,403)
  await f.receipt(estimate.operationId,f.pm,403)
  await f.call('/wh/report?month='+week.today.slice(0,7)+'&projectId='+f.project+'&targetReqId='+estimated.id,undefined,f.pm,403)
  await f.write({action:'remove',...ref(plan.result.row)},f.pm,403)
  const after=(await f.call(weekPath,undefined,f.pm)).json
  assert.equal(after.catalog.some(i=>i.targetId===draft.id),false)
  assert.equal(after.entries[0].personDays,0.23)
  await f.call('/wh/entries',{...log,operationId:randomUUID()},f.pm,404)
  const stop={action:'settings',operationId:randomUUID(),settings:{...settings,enabled:false,revision:1}}
  const stopped=await f.write(stop)
  assert.equal((await f.receipt(stop.operationId)).revision,stopped.revision)
  await f.receipt(log.operationId,f.pm,403)
  await f.call(weekPath,undefined,f.pm,404)
  await f.call('/wh/entries',log,f.pm,403)
  const month=week.today.slice(0,7),all='/wh/report?projectId=all&month='+month
  const hidden=(await f.call(all,undefined,f.pm)).json
  assert.ok(!hidden.scopedProjects.some(p=>p.id===f.project))
  assert.equal(hidden.kpis.totalDays,0)
  assert.equal((await f.view()).user.workHours.enabled,false)
  const req=await f.act('requirement.create',{title:'关闭时继续使用'})
  const config={...initial.settings,revision:2,targets:{[month]:18},calendar:{'2026-12-31':false}}
  await f.write({action:'settings',settings:config})
  assert.equal((await f.read()).rows.length,1)
  assert.ok((await f.read()).requirements.some(r=>r.id===req.id))
  assert.equal((await f.receipt(estimate.operationId)).result.personDays,0.35)
  assert.equal((await f.call(all,undefined,f.pm)).json.kpis.totalDays,0.23)
  await f.write({action:'remove',...ref(plan.result.row)})
  assert.equal((await f.read()).rows.length,0)
  assert.equal((await f.call(weekPath,undefined,f.pm)).json.entries[0].id,entry.id)
  assert.equal((await f.receipt(log.operationId)).result.id,entry.id)
})

test('WH-14 · 仅明确应用可改提测日，不能借用他人权限、伪造撤销或覆盖手动更新',async t=>{
  const f=await setup(t),dev=await f.newUser('plan-owner','需求负责人','dev'),helper=await f.newUser('plan-other','协作研发','dev')
  const version=(await f.act('version.create',{name:'2.0',date:'2027-01-25'})).name
  const req=await f.act('requirement.create',{title:'工作日排期',version})
  const claimed=await f.act('requirement.claim',{...ref(req),expectedTestDate:'2027-01-15'},dev)
  const readReq=async()=> (await f.view()).data.requirements.find(r=>r.id===req.id)
  const item={...seed(f.actor.id),kind:'需求',req:req.id,title:'旧名称'}
  const {result:{row}}=await f.write(item)
  assert.equal(row.title,req.title)
  await f.write({...item,id:randomUUID()},f.pm,409)
  assert.deepEqual(await readReq(),claimed)
  const action={action:'apply',...ref(row),reqRevision:claimed.revision,before:claimed.expectedTestDate,after:'2027-01-05'}
  await f.write(action,helper,403)
  await f.write({...action,after:'2027-01-04'},dev,409)
  await f.write({...action,before:''},dev,409)
  await f.write({...action,action:'undo'},dev,409)
  const op={...action,operationId:randomUUID()}
  const first=await f.write(op,dev)
  const changed=await readReq()
  assert.equal(first.result.reqRevision,claimed.revision+1)
  assert.equal(changed.expectedTestDate,action.after)
  assert.equal(changed.stage,claimed.stage)
  assert.equal(changed.version,version)
  assert.equal(changed.testSubmittedAt,undefined)
  assert.ok(changed.logs.at(-1).action.includes('预计提测日'))
  assert.equal((await f.write(op,dev)).revision,first.revision)
  const undo={...action,action:'undo',before:action.after,after:action.before,reqRevision:changed.revision}
  await f.write(undo,f.pm,409)
  await f.write({...undo,after:'2027-02-01'},dev,409)
  await f.write(undo,dev)
  const restored=await readReq()
  assert.equal(restored.expectedTestDate,action.before)
  const cfg={...defaultSettings(),apply:false}
  await f.write({action:'settings',settings:cfg})
  await f.write({...action,reqRevision:restored.revision},dev,403)
  await f.receipt(op.operationId,dev,403)
  const v=(await f.act('requirement.testDate',{...ref(restored),expectedTestDate:'2027-01-06'},dev))
  await f.write({action:'settings',settings:{...cfg,apply:true,revision:1}})
  await f.write({...action,reqRevision:restored.revision},dev,409)
  await f.write({...action,reqRevision:v.revision,before:v.expectedTestDate},dev)
  const now=await readReq()
  await f.write({action:'cell',id:row.id,axis:1,before:null,personDays:1},helper)
  assert.equal((await readReq()).expectedTestDate,action.after)
  await f.write({...undo,reqRevision:now.revision,after:v.expectedTestDate},dev,409)
  await f.act('requirement.testDate',{...ref(now),expectedTestDate:'2027-01-22'},dev)
  await f.write({...undo,revision:2,reqRevision:now.revision,after:v.expectedTestDate},dev,409)
  assert.equal((await readReq()).expectedTestDate,'2027-01-22')
})

test('WH-13 · 预览与导出使用同一修订，日期可计算、按月筛选不混入年度目标，正文仅作文字',async t=>{
  const f=await setup(t), other=await f.newUser('no-plan-export','个人填报','qa')
  await f.write({...seed(f.actor.id),title:'=B1 + <容灾> 的预排'})
  const {revision}=await f.read()
  const request={projectId:f.project,expectedActorId:f.actor.id,revision,query:{...period,scope:'全年'},expand:true}
  const download=async (options,auth=f.pm,status=200)=>{
    const response=await fetch(f.url+'/api/wh/plan/export',{headers:{'content-type':'application/json',...auth},method:'POST',body:JSON.stringify(options)})
    assert.equal(response.status,status)
    if(status!==200)return response.json()
    assert.match(response.headers.get('content-type'),/spreadsheetml\.sheet/)
    assert.match(decodeURIComponent(response.headers.get('content-disposition')),/2026年.*排期表\.xlsx/)
    return unzipEntries(Buffer.from(await response.arrayBuffer()))
  }
  const book=await download(request)
  const details=book.get('xl/worksheets/sheet2.xml')
  assert.match(details,/计划人天|总人天/)
  assert.match(details,/=B1 \+ &lt;容灾&gt; 的预排/)
  assert.doesNotMatch(details,/<f>|小时/)
  assert.match(details,/autoFilter ref="A2:[A-Z]+3"/)
  assert.match(details,/ySplit="2" topLeftCell="A3"/)
  assert.match(details,/2026 年全年.*全部事项.*单位为人天/)
  for(const [col,day] of [['E','2026-12-30'],['F','2027-01-05']]){
    assert.ok(details.includes(`r="${col}3" t="n" s="3"><v>${Date.parse(day)/86400000+25569}</v>`),day)
  }
  assert.match(book.get('xl/styles.xml'),/numFmtId="164" formatCode="yyyy-mm-dd"/)
  assert.match(book.get('xl/worksheets/sheet1.xml'),/<v>238<\/v>/)
  const filtered=await download({...request,query:{...period,kind:'运维'},expand:false})
  assert.doesNotMatch(filtered.get('xl/worksheets/sheet1.xml'),/达标|缺口/)
  assert.doesNotMatch(filtered.get('xl/worksheets/sheet2.xml'),/前端|后端/)
  await download({...request,expectedActorId:(await f.view(other)).user.id},other,403)
  await download({...request,query:{...period,month:13}},f.pm,400)
  await f.write({...seed(f.actor.id),kind:'其他',title:'年度采购'})
  assert.equal((await download(request,f.pm,409)).code,'REVISION_CONFLICT')
})

test('WH-14 · 日历变动会重算结束日，旧预排不得覆盖已提测需求',async t=>{
  const f=await setup(t)
  const version=(await f.act('version.create',{name:'2.0',date:'2027-01-25'})).name
  const req=await f.act('requirement.create',{title:'日历更新',version})
  const claimed=await f.act('requirement.claim',ref(req))
  const item={...seed(f.actor.id),kind:'需求',req:req.id,entries:[1.25,null,null,null,null]}
  const {result:{row}}=await f.write(item)
  const action={action:'apply',...ref(row),reqRevision:claimed.revision,before:'',after:'2026-12-31'}
  const settings={...defaultSettings(),calendar:{'2026-12-31':false}}
  await f.write({action:'settings',settings})
  await f.write(action,f.pm,409)
  await f.write({...action,after:'2027-01-04'})
  const actual=async()=> (await f.view()).data.requirements[0]
  const scheduled=await actual()
  assert.equal(scheduled.expectedTestDate,'2027-01-04')
  await f.write({action:'patch',...ref(row),patch:{manual:true,until:'2026-12-30'}})
  await f.write({action:'settings',settings:{...settings,revision:1,calendar:{'2026-12-30':false}}},f.pm,409)
  assert.equal((await f.read()).settings.revision,1)
  const task=await f.act('task.create',{req:req.id,revision:scheduled.revision,title:'交付',end:'后端'})
  const started=await f.act('task.claim',ref(task))
  const delivered=await f.act('task.deliver',{...ref(started),code:'abc123',build:'b1',evidence:'测试通过'})
  await f.act('task.integrate',ref(delivered))
  const submitted=await actual()
  assert.ok(submitted.testSubmittedAt)
  assert.equal((await f.read()).requirements[0].canApply,false)
  await f.write({...action,revision:2,reqRevision:submitted.revision,before:submitted.expectedTestDate,after:'2026-12-30'},f.pm,403)
  assert.deepEqual(await actual(),submitted)
})
