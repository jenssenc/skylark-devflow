import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture,ref} from './fixture.mjs'
import {testDay,testDateStatus,compareTestDates,testDateNotices} from '../src/wh/testDate.ts'

const local={skip:process.env.DEVFLOW_DATABASE_URL?'仅用本机隔离项目':false}
test('WH-10 · 北京跨日、逾期、发版风险与空值排序',()=>{
  const before=Date.parse('2028-02-29T15:59:59.999Z')
  const today=testDay(before+1), tomorrow='2028-03-02'
  assert.equal(today,'2028-03-01')
  const view=(expectedTestDate,extra={})=>testDateStatus({expectedTestDate,...extra},today,tomorrow,'2028-03-02T16:00Z')
  assert.equal(view('').label,'待确定')
  assert.equal(view(today).tone,'blue')
  assert.equal(view(testDay(before)).label,'02/29 · 逾期 1 天')
  assert.equal(view('2028-03-03').tone,'')
  assert.equal(view('2028-03-04').tone,'orange')
  assert.equal(view('2028-02-28',{stage:'待测试'}).label,'02/28')
  assert.equal(view('2028-02-28',{testSubmittedAt:'2028-02-28T02:00Z'}).done,true)
  const dates=[undefined,tomorrow,today,''].map(expectedTestDate=>({expectedTestDate}))
  for(const order of [1,-1])assert.deepEqual(dates.toSorted((a,b)=>compareTestDates(a,b,order)).map(r=>r.expectedTestDate),
    [...(order===1?[today,tomorrow]:[tomorrow,today]),undefined,''])
})
test('WH-10 · 可跳过、改期权限与并发、PM 已读、清除及越权拦截',local,async t=>{
  const {act,command,view,newUser,call,pm,base}=await fixture(t)
  const dev=await newUser('wh-date-dev','协调开发','dev')
  const other=await newUser('wh-date-other','协作开发','dev')
  const manager=await newUser('wh-date-pm','产品','pm')
  const version=(await act('version.create',{name:'1.0',date:'2030-02-14'})).name
  const create=title=>act('requirement.create',{title,version})
  const before=await create('选择日期')
  await command('requirement.claim',{...ref(before),expectedTestDate:'2030-02-29'},dev,400)
  const claim=await act('requirement.claim',ref(before),dev)
  assert.equal(claim.expectedTestDate,undefined)
  const payload={...ref(claim),expectedTestDate:'2030-02-11'}
  await command('requirement.testDate',payload,other,403)
  for(const value of [null,true,'2030-02-29','2030-02-12T10:00:00Z'])await command('requirement.testDate',{...payload,expectedTestDate:value},dev,400)
  const first=await act('requirement.testDate',payload,dev,200,'same-op')
  assert.deepEqual(first,await act('requirement.testDate',payload,dev,200,'same-op'))
  await command('requirement.testDate',payload,dev,409)
  const changed=await act('requirement.testDate',{...ref(first),expectedTestDate:'2030-02-12'},dev)
  assert.equal(changed.scopeRevision,claim.scopeRevision)
  assert.equal(changed.stage,'进行中')
  assert.equal(changed.logs.filter(l=>l.action.includes('预计提测日')).length,2)
  const notices=async headers=>{const {data,user}=await view(headers);return testDateNotices(data.requirements,user)}
  assert.equal((await notices(manager))[0].notice.from,'2030-02-11')
  assert.equal((await notices(dev)).length,0)
  const ack={...ref(changed),noticeRevision:changed.revision}
  await command('requirement.readTestDate',ack,dev,403)
  await command('requirement.readTestDate',{...ack,noticeRevision:first.revision},manager,409)
  await act('requirement.readTestDate',ack,manager)
  assert.equal((await notices(manager)).length,0)
  assert.equal((await notices())[0].notice.to,'2030-02-12')
  const cleared=await act('requirement.testDate',{...ref(changed),expectedTestDate:''},manager)
  assert.equal(cleared.expectedTestDate,'')
  assert.equal((await notices(manager)).length,0)
  assert.equal((await notices())[0].notice.from,'2030-02-12')
  const {user}=await view(dev)
  await call(base+'/access',{action:'role',id:user.id,previous:'dev',role:'member'},pm)
  const updated=await act('requirement.testDate',{...ref(cleared),expectedTestDate:'2030-02-18'},dev)
  assert.equal(updated.expectedTestDate,'2030-02-18')
  await command('requirement.testDate',{...ref(updated),expectedTestDate:''},other,403)
  const pool=await act('requirement.create',{title:'未排期'})
  await command('requirement.testDate',{...ref(pool),expectedTestDate:'2030-02-28'},manager,409)
})
test('WH-10 · 逐项联调与整单提测、返工和重复验证保留时间',local,async t=>{
  const {act,view,command,newUser}=await fixture(t)
  const dev=await newUser('wh-date-owner','研发','dev')
  const qa=await newUser('wh-date-qa','测试','qa')
  const version=(await act('version.create',{name:'2.0',date:'2030-01-01'})).name
  const row=await act('requirement.create',{title:'导出',version,criteria:['可导出']})
  const now=async()=>(await view()).data.requirements.find(r=>r.id===row.id)
  const expectedTestDate='2029-12-30'
  const claimed=await act('requirement.claim',{...ref(row),expectedTestDate},dev)
  assert.equal(claimed.expectedTestDate,expectedTestDate)
  const add=async end=>{
    const r=await now()
    const task=await act('task.create',{req:r.id,revision:r.revision,title:end+'导出',end,owner:'研发'},dev)
    return act('task.deliver',{...ref(task),build:'b1',code:'abc',evidence:'已自测'},dev)
  }
  const a=await add('后端'), b=await add('前端')
  const first=await act('task.integrate',ref(a),dev)
  assert.equal((await now()).testSubmittedAt,undefined)
  const second=await act('task.integrate',ref(b),dev)
  const done=await now()
  assert.ok(done.testSubmittedAt)
  assert.equal(done.stage,'待测试')
  assert.equal(done.expectedTestDate,expectedTestDate)
  await command('requirement.testDate',{...ref(done),expectedTestDate:''},dev,409)
  await act('task.verify',{...ref(first),build:'b1',round:1,pass:true,evidence:'通过'},qa)
  const refused=await act('task.verify',{...ref(second),build:'b1',round:1,pass:false,evidence:'请返工'},qa)
  assert.equal((await now()).testSubmittedAt,done.testSubmittedAt)
  await act('task.deliver',{...ref(refused),build:'b2',code:'def',evidence:'已返工'},dev)
  const again=await act('requirement.move',{...ref(await now()),stage:'待测试'},dev)
  assert.ok(again.testSubmittedAt>done.testSubmittedAt)
  assert.equal(again.logs.filter(l=>l.action.includes('整条需求已提测')).length,2)
})
