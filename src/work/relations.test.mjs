import test from 'node:test'
import assert from 'node:assert/strict'
import {emptyData} from '../types.ts'
import {normalize, queue, overlaps} from './model.ts'
import {latestRuns} from './execution.ts'
import {relations, reviewCriteria, evidenceGap, decisionImpact, executionHeld} from './relations.ts'

const user={id:'qa',name:'质检',role:'qa',kind:'human'}
const task=(id,dependsOn=[],patch={})=>({id,dependsOn,state:'进行中',title:'任务 '+id,owner:'研发',...patch})
const done=id=>({by:'研发',byId:'dev',scopeRevision:1,code:id,build:id,evidence:'筛选回归',pass:true,tester:'质检',verdict:'通过',round:1,checks:[{pass:true,by:'质检',build:id,scopeRevision:1}]})
const verified=(id,dependsOn=[])=>task(id,dependsOn,{state:'已完成',code:id,build:id,evidence:'筛选回归',rounds:[done(id)]})
const scope=tasks=>normalize([{id:'R',title:'表格导出',author:'产品',owner:'协调人',stage:'进行中',state:'已排期',version:'v1',tasks}],user)[0]

test('依赖图只沿显式前置传播，共享前置和多路径不重复计算，范围重叠不引入关系',()=>{
  const tasks=[verified('A'),verified('B',['A']),verified('C',['A']),verified('D',['B','C']),task('E',['C']),verified('F')]
  tasks[0].resources=tasks[5].resources=['列表状态规则']
  const view=relations(tasks,'A')
  assert.deepEqual(view.dependents.map(t=>t.id),['B','C'])
  assert.deepEqual(view.recheck.map(t=>t.id),['B','C','D'])
  assert.deepEqual([...view.after],['B','C','D','E'])
  assert.deepEqual([...relations(tasks,'D').before],['B','C','A'])
  assert.equal(view.cycle,false)
  const broken=relations([task('B',['C']),task('C',['B','missing'])],'C')
  assert.equal(broken.cycle,true)
  assert.deepEqual(broken.missing,['missing'])
})

test('资源声明到期与任务完成各自解除重叠，未到期的只提示协商',()=>{
  const terms=['API','列表状态规则']
  const t=task('A',[],{resources:terms})
  const r=scope([t,{...t,id:'B',resourceUntil:'2000-01-01T00:00:00Z'},{...t,id:'C',state:'已完成'}])
  assert.deepEqual(overlaps([r],'D',[' api ','列表状态规则']),[{task:t,common:terms}])
  assert.deepEqual(overlaps([r],'A',terms),[])
  assert.equal(t.owner,'研发')
})

test('合并答复预演按唯一任务取并集，显示剩余等待、直接前置和关联阻塞',()=>{
  const a=task('A',[],{state:'待协助',pendingDecisions:['D1','D2']})
  const b=task('B',['A'],{state:'待协助',pendingDecisions:['D2','D3'],helper:'产品'})
  const r=scope([a,b,verified('C')])
  const bugs=[{id:'BUG',block:true,task:'B',req:'R',state:'已挂起'},{id:'FIXED',block:true,state:'已关闭'}]
  const questions=[{id:'D1',req:'R',tasks:['A']},{id:'D2',req:'R',tasks:['A','B']}]
  assert.deepEqual(decisionImpact([r],bugs,questions.slice(0,1))[0].reasons,['D2'])
  assert.deepEqual(decisionImpact([r],bugs,questions).map(x=>[x.task.id,x.reasons]),[['A',[]],['B',['等待 产品','D3','A','BUG']]])
  assert.deepEqual(decisionImpact([r],[],[{id:'D4',req:'R',tasks:[]}]).map(x=>x.task.id),['A','B'])
  assert.equal(decisionImpact([],bugs,questions).length,0)
})

test('裁决预报只按任务最新运行判断，人工复核、冻结、过期和点名换修订都不能直接继续',()=>{
  const now=Date.parse('2030-01-01T00:00:00Z')
  const run=(workId,state,patch={})=>({workId,kind:'task',workRevision:3,state,expiresAt:new Date(now+1000).toISOString(),...patch})
  const latest=latestRuns([
    run('A','运行中'),run('B','已暂停'),run('C','状态未知'),run('D','已撤销'),
    run('E','运行中',{expiresAt:new Date(now).toISOString()}),run('F','已暂停'),run('F','已交回'),
    run('F','已暂停',{kind:'bug'}),run('G','已完成'),run('H','运行中',{workRevision:2}),
    run('I','已暂停',{reason:'需求已暂停'}),run('J','已暂停',{reason:'需求已暂停',endedAt:'2030-01-01T00:00:00Z'})
  ])
  const r=scope(Array.from('ABCDEFGHIJK',id=>task(id,[],{revision:3})))
  r.tasks.at(-1).pendingImpact={reason:'接口范围不明'}
  r.pendingDecisions=['whole']
  const whole={id:'whole',req:r.id,tasks:[]},local={id:'local',req:r.id,tasks:['A','F']}
  const preview=(questions,time=now)=>decisionImpact([r],[],questions,{latest,now:time})
  const ready=rows=>rows.filter(row=>!row.reasons.length).map(row=>row.task.id)
  assert.deepEqual(ready(preview([whole])),['A','F','G','I'])
  assert.deepEqual(ready(preview([whole,local])),['F','G','I'])
  assert.deepEqual(ready(preview([local,whole])),['F','G','I'])
  assert.deepEqual(ready(preview([whole],now+1000)),['F','G'])
  assert.match(preview([whole]).at(-1).reasons.join(' '),/人工.*复核/)
})

test('校验验收证据时拒绝演示状态、旧构建、自验和条款未复验',()=>{
  const verifiedTask=verified('A')
  assert.equal(evidenceGap(verifiedTask),'')
  assert.match(evidenceGap(verifiedTask,2),/当前范围/)
  for (const check of [undefined,{pass:false},{by:'其他人'},{build:'旧构建'}]) {
    const d=done('A')
    d.checks=check?[{...d.checks[0],...check}]:[]
    assert.match(evidenceGap({...verifiedTask,rounds:[d]}),/当前范围/)
  }
  for (const extra of [{rounds:[]},{build:'other'},{evidence:'修改后'},{owner:'质检'},{rounds:[{...done('A'),pass:false}]}]) {
    assert.ok(evidenceGap({...verifiedTask,...extra}))
  }
  assert.match(evidenceGap({...verifiedTask,needsReview:['隐藏列']}),/隐藏列/)
})

test('复验保留当前范围与交付追加项，旧条款仍在原始交付记录中',()=>{
  const t=verified('T')
  const req={...scope([t]),criteria:['字段权限','新列序']}
  const d=t.rounds[0]
  d.criteria=['字段权限','旧列序','千行样本']
  d.extraCriteria=['千行样本']
  assert.deepEqual(reviewCriteria(req,t),['字段权限','新列序','千行样本'])
  assert.deepEqual(d.criteria,['字段权限','旧列序','千行样本'])
  t.criteria=['子任务条款']
  assert.deepEqual(reviewCriteria(req,t),['子任务条款','千行样本'])
  d.extraCriteria=[]
  assert.deepEqual(reviewCriteria(req,t),['子任务条款'])
  delete d.extraCriteria
  assert.deepEqual(reviewCriteria(req,t),['子任务条款',...d.criteria])
})

test('接管验证、执行权等待和前置复验不会被待办误报为本人可验证',()=>{
  const q=(tasks,runs=[],maintenance=[])=>queue({...emptyData(),members:[user],requirements:[scope(tasks)],runs,maintenance},user).map(x=>x.id)
  const t={...verified('A'),state:'待测试'}
  assert.deepEqual(q([t]),['A'])
  assert.deepEqual(q([{...t,rounds:[{...done('A'),byId:user.id}]}]),[])
  assert.deepEqual(q([t,{...t,id:'B',dependsOn:['A']}]),['A'])
  const run={id:'J',workId:'A',state:'已接管',action:'verify',takenBy:'其他人'}
  assert.deepEqual(q([t],[run]),[])
  assert.deepEqual(q([t],[{...run,takenBy:user.name}]),['A'])
  assert.equal(executionHeld({...run,state:'已交回'},user.name),false)
  for (const state of ['运行中','已撤销','已暂停','状态未知']) assert.deepEqual(q([t],[{...run,state}]),[])
  assert.deepEqual(q([],[],[{id:'M',owner:user.name,state:'进行中'}]),['M'])
})
