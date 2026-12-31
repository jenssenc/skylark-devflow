import test from 'node:test'
import assert from 'node:assert/strict'
import {emptyData} from '../types.ts'
import {canHandoff,decisionAssignedTo,filterQueue,moveStages,needsTransfer,normalize,ownsRequirement,pendingDecisions,queue,requirementAuthorId} from './model.ts'
import {activity,executionIndex,visibleActivity} from './execution.ts'
import {dependencies} from './blockers.ts'
import {parallel} from './brief.ts'
import {decisionImpact,relations} from './relations.ts'

const pm={id:'ops',role:'pm',kind:'human',name:'产品'}
const admin={...pm,id:'admin',role:'admin',name:'管理员'}
const dev={...pm,id:'dev',role:'dev',name:'研发'}
const scope=(tasks=[],patch={})=>normalize([{id:'R',version:'2.0',state:'已排期',stage:'进行中',tasks,...patch}],pm)[0]
const decision=(id,fields={})=>({id,title:id,state:'待决策',req:'R',tasks:[],by:'研发',...fields})
const task=(id,patch={})=>({id,owner:dev.name,state:'进行中',title:id,end:'前端',...patch})
const now=Date.parse('2029-12-31T19:50:00Z')
const custom=(base,...permissions)=>({...base,profileId:'limited',permissions})

test('前置索引按需求及本次读取隔离，缺失、重复、循环、完成后返工不误放行',()=>{
  const first=task('A',{state:'已完成'})
  const child=task('B',{dependsOn:['A','A']})
  const tasks=[first,child,task('C',{dependsOn:['X']}),task('D',{dependsOn:['E']}),task('E',{dependsOn:['D']})]
  const root=scope(tasks)
  const other=scope([task('Z',{dependsOn:['A']})],{id:'R2'})
  const data={...emptyData(),requirements:[root,other]}
  const ready=()=>queue(data,dev).map(row=>row.id)
  assert.deepEqual(ready(),['B'])
  assert.deepEqual(parallel(data,dev).available.map(row=>row.t.id),['B'])
  assert.deepEqual(dependencies(other,other.tasks[0]),['A'])
  assert.deepEqual(relations(tasks,'A').dependents,[child])
  assert.deepEqual(relations(tasks,'C').missing,['X'])
  assert.equal(relations(tasks,'D').cycle,true)
  first.state='待返工'
  assert.deepEqual(ready(),['A'])
  assert.deepEqual(decisionImpact([root],[],[decision('确认',{tasks:['B','C']})]).map(row=>row.reasons),[['A'],['X']])
})

test('提出人按稳定账号进入本人分类，改名保留归属，同名替换和未知历史不冒领',()=>{
  const actor={...dev,name:'原提出人'}
  const requirement=scope([],{state:'待评估',version:'',owner:'',author:actor.name,authorId:actor.id,logs:[]})
  const authored=user=>queue({...emptyData(),requirements:[requirement]},user).filter(item=>item.tab===10)
  assert.equal(requirementAuthorId(requirement),actor.id)
  assert.equal(ownsRequirement({...actor,name:'已改名'},requirement),true)
  assert.equal(authored({...actor,name:'已改名'}).length,1)
  assert.equal(authored({...actor,id:'替换账号'}).length,0)
  delete requirement.authorId
  requirement.logs=[{action:'创建需求 · 原标题',by:actor.name,byId:actor.id}]
  assert.equal(ownsRequirement({...actor,name:'已改名'},requirement),true)
  assert.equal(authored({...actor,id:'替换账号'}).length,0)
  delete requirement.logs[0].byId
  assert.equal(ownsRequirement(actor,requirement),false)
  assert.equal(authored(actor).length,0)
})

test('整项暂停不计开发和返工，保留等待责任、本人发起和真正的协助，单任务等待不冻结其他任务',()=>{
  const work=[task('A'),task('B',{state:'待返工'}),task('C',{state:'待领取',owner:''})]
  const rows=(patch,tasks=work,runs=[])=>queue({...emptyData(),requirements:[scope(tasks,{owner:dev.name,author:dev.name,authorId:dev.id,...patch})],runs},dev).map(x=>[x.id,x.tab])
  for(const patch of [{hold:{owner:'另一人'}},{pendingDecisions:['D']},{stage:'受阻'},{stage:'已暂停'}])assert.deepEqual(rows(patch),[['R',10]])
  assert.deepEqual(rows({hold:{owner:dev.name}}),[['R',10],['R',4]])
  assert.deepEqual(rows({authorId:'旧成员',owner:pm.name}),[['A',2],['B',6],['C',1]])
  assert.deepEqual(rows({stage:'待协作',owner:pm.name},[task('A',{state:'待协助',pendingDecisions:['D']}),work[1],task('C',{state:'待协助',helper:pm.name})]),[['R',10],['B',6],['C',3]])
  assert.deepEqual(rows({owner:pm.name},[task('A',{dependsOn:['B']}),work[1],task('C',{pendingDecisions:['D']})],[{workId:'B',state:'已暂停'}]),[['R',10]])
})

test('维护只进本人工作台，校验新旧记录、唯一身份和成员状态，无需委托管理权限',()=>{
  const actor=custom({...dev,role:'member'},'discuss')
  const data={...emptyData(),members:[actor],maintenance:[{id:'M',title:'检查',owner:dev.name,state:'进行中'}]}
  const rows=()=>queue(data,actor).map(x=>[x.id,x.route])
  assert.deepEqual(rows(),[['M','mine']])
  data.maintenance[0].ownerId='旧身份';assert.deepEqual(rows(),[])
  data.maintenance[0].ownerId=actor.id;assert.deepEqual(rows(),[['M','mine']])
  for(const members of [[],[actor,{...actor,id:'other'}],[{...actor,disabled:true}],[{...actor,example:true}]]){
    data.members=members;assert.deepEqual(rows(),[])
  }
})

test('自定义角色按职责分离计划、联调、复核、独立验证与验收，不误列缺陷和协助',()=>{
  const data={...emptyData(),requirements:[scope([task('联调',{state:'待联调'}),task('影响',{state:'待测试',pendingImpact:{}}),task('待测',{state:'待测试'}),task('协助',{state:'待协助',helper:pm.name})])],
    bugs:[{id:'复测',state:'待复测',author:dev.name,authorId:dev.id},{id:'修复',state:'修复中',owner:dev.name}]}
  const ids=(who,...permissions)=>queue(data,custom(who,...permissions)).map(x=>x.id)
  assert.deepEqual(ids(dev,'verify'),['联调','复测'])
  assert.deepEqual(ids(dev,'develop'),['修复'])
  assert.deepEqual(ids(pm,'verify'),['影响'])
  assert.deepEqual(ids(pm,'accept'),[])
  assert.deepEqual(ids(pm,'discuss'),['协助'])
  assert.deepEqual(ids({...pm,role:'qa'},'verify'),['影响','待测','复测'])
  const next=(who,stage,permission,patch)=>moveStages(custom(who,permission),scope([],{stage,owner:dev.name,...patch}))
  assert.deepEqual(next(pm,'已验收','accept'),['待测试'])
  assert.deepEqual(next(pm,'已验收','plan'),[])
  assert.deepEqual(next(dev,'联调中','verify'),['待测试'])
  assert.ok(!next(pm,'联调中','plan').includes('待测试'))
  assert.deepEqual(next(pm,'受阻','verify',{hold:{from:'待测试'}}),[])
  assert.deepEqual(next(pm,'受阻','plan',{hold:{from:'待测试'}}),['待测试'])
})

test('失效裁决人须显式转交，替补 PM 不直接获得答复权',()=>{
  const d=decision('D',{assignedId:'current'})
  const current={...pm,id:'current'}
  assert.equal(needsTransfer(d,[current]),false)
  for(const members of [[],[{...current,disabled:true}],[custom(current,'accept')],[{...current,role:'member'}]]){
    assert.ok(needsTransfer(d,members));assert.equal(decisionAssignedTo(d,pm),false)
  }
  assert.ok(decisionAssignedTo(d,admin));assert.ok(decisionAssignedTo({...d,assignedId:pm.id},pm))
})

test('等我决定按转交身份过滤，补证仅进通知，延后项到点恢复且不改项目记录',()=>{
  const data={...emptyData(),requirements:[scope()],decisions:[decision('默认'),decision('他人',{assignedId:'other'}),
    decision('本人',{assignedId:pm.id,assignedName:pm.name}),decision('待补证',{supplement:{actorId:pm.id},revisitAt:'2000-01-01T00:00:00Z'}),
    decision('复看',{revisitAt:'2030-01-01T03:50:01+08:00'}),decision('结案',{state:'已解决'}),decision('未知',{req:'其他项目'})]}
  const before=structuredClone(data)
  const visible=(user,ms=0)=>pendingDecisions(data,user,now+ms).map(x=>x.decision.id)
  assert.deepEqual(visible(pm),['默认','本人']);assert.deepEqual(visible(pm,1000),['默认','本人','复看'])
  assert.deepEqual(visible(admin),['默认','他人','本人']);assert.deepEqual(visible(dev),[])
  assert.deepEqual(visible({...pm,id:'other'}),['默认','他人'])
  assert.deepEqual(data,before)
  data.decisions.find(d=>d.id==='复看').revisitAt='2999-01-01T03:50:01+08:00'
  assert.deepEqual(queue(data,pm).filter(x=>x.tab===11).map(x=>[x.id,x.owner]),[['默认','研发'],['本人','产品']])
})

test('等我决定按置顶、有效时限、可解锁数、最早等待时间排序，忽略无效时间与其他阻塞',()=>{
  const deadline='2030-01-01T03:50:00+08:00'
  const data={...emptyData(),members:[pm,dev],requirements:[scope([task('A'),task('B'),task('等待协助',{helper:'同事'}),task('多重',{pendingDecisions:['D2','D3']}),task('阻塞')])],
    bugs:[{id:'B9',block:true,task:'阻塞',state:'已挂起'}],decisions:[
    decision('无时限',{dueAt:'无效'}),decision('置顶',{pinned:true}),decision('D2',{tasks:['多重','阻塞','等待协助','A'],dueAt:deadline,time:'2029-12-31T19:30:00Z'}),
    decision('D1',{tasks:['A','B'],dueAt:'2029-12-31T19:50:00Z'}),decision('优先',{tasks:['等待协助'],dueAt:'2030-01-01T03:40:00+08:00'}),
    decision('较早',{tasks:['A'],dueAt:deadline,time:'2030-01-01T03:20:00+08:00'}),decision('空时间',{tasks:['A'],dueAt:deadline,time:'缺失'})]}
  const rows=queue(data,pm).filter(x=>x.tab===11)
  assert.deepEqual(rows.map(x=>x.id),['置顶','优先','D1','较早','D2','空时间','无时限'])
  assert.match(rows[2].sub,/可解锁 2 项/);assert.match(rows[4].sub,/可解锁 1 项/)
})

test('等我决定按当前委托截止和负责人资格计算，已交付项仍能交给独立验证人',()=>{
  const agent={id:'robot',name:'开发端',kind:'agent',role:'agent'}
  const data={...emptyData(),members:[pm,dev,agent],agents:[{...agent,capabilities:['develop'],issuedBy:pm.id,expiresAt:new Date(now+1000).toISOString()}],
    requirements:[scope([task('A',{owner:agent.name,state:'待领取'}),task('B'),task('C',{state:'待协助',resumeState:'待测试'})])],decisions:[decision('统一确认')]}
  const ready=time=>pendingDecisions(data,pm,time)[0].ready
  assert.equal(ready(now),3)
  assert.equal(ready(now+1000),2)
  data.members=[custom(pm,'decide'),custom(dev,'discuss'),agent]
  assert.equal(ready(now),2)
  data.members[1].disabled=true
  assert.equal(ready(now),1)
})

test('人工交回限真人本人或产品负责人，保留协助中的原任务状态并排除未交回执行权',()=>{
  const data={...emptyData(),members:[dev,{kind:'agent',name:'受托端'},{kind:'human',name:'示例',example:true}]}
  const req=scope([task('A')])
  const check=(user=dev,patch={},runs=[])=>canHandoff({...data,runs},user,req,task('A',patch))
  for(const state of ['待领取','进行中','待返工']){
    assert.ok(check(dev,{state}));assert.ok(check(pm,{state:'待协助',resumeState:state}))
  }
  for(const state of ['待联调','待测试','已完成'])assert.ok(!check(admin,{state}))
  for(const owner of ['','受托端','示例','已移除'])assert.ok(!check(pm,{owner}))
  assert.ok(!check({...dev,name:'其他人'}))
  for(const state of ['运行中','已暂停','已接管','状态未知','已失败','已撤销','等待中'])assert.ok(!check(admin,{},[{workId:'A',state}]))
  assert.ok(check(admin,{},[{workId:'A',state:'已接管'},{workId:'A',state:'已交回'}]))
})

test('解除预指派按真实授权和任务身份核对，过期及撤权后可解除，排除样例和任何运行记录',()=>{
  const grant={kind:'agent',id:'worker',name:'开发代理',capabilities:['develop']}
  const item=task('A',{state:'待领取',owner:grant.name,assignedTo:grant.name,assignedToId:grant.id})
  const check=(patch={},data={},user=pm)=>canHandoff({...emptyData(),agents:[grant],members:[grant],...data},user,scope(),{...item,...patch})
  assert.ok(check());assert.ok(check({state:'待协助',resumeState:'待领取'}))
  assert.ok(check({assignedToId:undefined},{members:[],agents:[{...grant,revokedAt:'2025-01-01'}]},admin))
  assert.ok(check({},{members:[],agents:[{...grant,expiresAt:'2025-01-01'}]}))
  for(const patch of [{assignedTo:'其他'},{assignedToId:'其他'},{state:'进行中'},{claimedAt:'已领取'},{round:1},{code:'old'},{build:'old'},{rounds:[{}]}])assert.equal(check(patch),false)
  for(const state of ['已接管','已完成','已交回','已暂停','已撤销','等待中'])assert.equal(check({},{runs:[{workId:item.id,state}]}),false)
  for(const person of [{...grant,example:true},{...grant,id:'other'},{...grant,kind:'human'}])assert.equal(check({},{members:[person]}),false)
  assert.equal(check({},{agents:[{...grant,example:true}]}),false);assert.equal(check({},{},dev),false)
})

test('已移出真人仅限核对最后交付身份后的返工，拒绝仅凭姓名或外部执行记录交回',()=>{
  const last={by:dev.name,byId:dev.id}
  const check=(round={},data={},user=admin)=>canHandoff({...emptyData(),...data},user,scope(),task('A',{state:'待返工',rounds:[{...last,...round}]}))
  assert.ok(check());assert.ok(!check({issuedBy:'pm'}));assert.ok(!check({byId:''}));assert.ok(!check({by:'其他人'}))
  assert.ok(!check({},{agents:[{id:dev.id}]}));assert.ok(!check({},{members:[{...dev,name:'已更名'}]}));assert.ok(!check({},{},dev))
})

test('全部待办优先处理阻塞，通知按同类对象合并且不改原事件',async()=>{
  const {prioritize,mergeUpdates}=await import('./updates.ts')
  const items=[{tab:1},{tab:11},{tab:8,blocking:true},{tab:1,owner:'我'},{tab:11}]
  assert.deepEqual(prioritize(items),[items[2],items[1],items[4],items[3],items[0]])
  const events=['task.create','bug.create','task.claim','task.deliver'].map((type,i)=>({id:String(i),type,subject:'ABC'}))
  assert.deepEqual(mergeUpdates(events),[{event:events[3],count:3},{event:events[1],count:1}])
  assert.equal(events.length,4)
})

test('待我领取按类型区分需求和开发任务，可查发起人和所属需求，改派不改变创建人',()=>{
  const pending=scope([],{id:'R1',title:'导出报表',owner:'',author:'产品甲',stage:'待领取'})
  const child=task('T1',{author:'研发乙',owner:dev.name,state:'待领取'})
  const legacy=task('T2',{owner:'',state:'待领取'})
  const parent=scope([child,legacy],{id:'R2',title:'成员管理',owner:'当前负责人',author:'产品甲'})
  const items=queue({...emptyData(),requirements:[pending,parent]},dev).filter(item=>item.tab===1)
  const ids=filters=>filterQueue(items,filters).map(item=>item.id)
  assert.deepEqual(ids({queueType:'需求'}),['R1'])
  assert.deepEqual(ids({queueType:'开发任务'}),['T1','T2'])
  assert.deepEqual(ids({queueType:'开发任务',q:'研发乙',end:'前端'}),['T1'])
  assert.deepEqual(ids({queueType:'开发任务',q:'成员管理',owner:'未指派'}),['T2'])
  assert.deepEqual(ids({q:'产品甲'}),['R1'])
  assert.match(items[0].sub,/发起人 产品甲/)
  assert.match(items[1].sub,/创建人 研发乙/)
  assert.match(items[1].sub,/所属需求 R2 · 成员管理/)
  assert.doesNotMatch(items[2].sub,/创建人|产品甲|当前负责人|undefined/)
})

test('尚未领取的需求不展示其预拆分子任务，领取需求后才进入对应研发的待我领取',()=>{
  const fe=task('T-FE',{end:'前端',owner:dev.name,state:'待领取'})
  const be=task('T-BE',{end:'后端',owner:'另一位研发',state:'待领取'})
  const unclaimed=scope([fe,be],{id:'R-UNCLAIMED',title:'未领需求',owner:pm.name,author:pm.name,stage:'待领取'})
  const data={...emptyData(),requirements:[unclaimed]}
  assert.deepEqual(queue(data,dev).map(item=>item.id),[])
  assert.deepEqual(queue(data,pm).filter(item=>item.tab===1).map(item=>item.id),['R-UNCLAIMED'])
  assert.deepEqual(parallel(data,dev).available.map(row=>row.t.id),[])
  const claimed={...unclaimed,stage:'进行中'}
  assert.deepEqual(queue({...emptyData(),requirements:[claimed]},dev).filter(item=>item.tab===1).map(item=>item.id),['T-FE'])
  assert.deepEqual(parallel({...emptyData(),requirements:[claimed]},dev).available.map(row=>row.t.id),['T-FE'])
})

test('待我联调只推送给当前任务负责人、所属需求负责人及同需求参与研发，不推送给无关管理员/产品/测试',()=>{
  const peer={...dev,id:'peer',name:'前端同事'}
  const qaUser={...dev,id:'qa1',role:'qa',name:'测试同学'}
  const backend=task('T-BE',{end:'后端',owner:dev.name,state:'待联调'})
  const frontend=task('T-FE',{end:'前端',owner:peer.name,state:'进行中'})
  const reqOwner={...dev,id:'lead',name:'需求负责人'}
  const req=scope([backend,frontend],{id:'R-INT',owner:reqOwner.name,author:pm.name,stage:'联调中'})
  const data={...emptyData(),requirements:[req]}
  const tab5=user=>queue(data,user).filter(item=>item.tab===5).map(item=>item.id)
  assert.deepEqual(tab5(dev),['T-BE'])
  assert.deepEqual(tab5(peer),['T-BE'])
  assert.deepEqual(tab5(reqOwner),['T-BE'])
  assert.deepEqual(tab5(pm),[])
  assert.deepEqual(tab5(admin),[])
  assert.deepEqual(tab5(qaUser),[])
  assert.deepEqual(tab5({...admin,roles:[{role:'admin'},{role:'pm'},{role:'qa'}]}),[])
})

test('待我修复只显示能领的本人指派或公开退回，按关联子任务方向筛选',()=>{
  const data={...emptyData(),requirements:[scope([task('T',{owner:'其他人'})],{ends:['前端','后端']})],bugs:[
    {id:'旧指派',state:'待领取',owner:dev.name,assignedTo:dev.name,assignedToId:'old'},
    {id:'本人指派',state:'待领取',owner:dev.name,assignedTo:dev.name,assignedToId:dev.id,req:'R',task:'T'},
    {id:'无人接手',state:'复测驳回',owner:''},
    {id:'已挂起',state:'已挂起',owner:dev.name,previousState:'修复中'},
  ]}
  const rows=queue(data,dev).filter(x=>x.tab===7)
  assert.deepEqual(rows.map(x=>x.id),['本人指派','无人接手'])
  assert.deepEqual(filterQueue(rows,{end:'后端'}),[])
  assert.deepEqual(filterQueue(rows,{end:'前端'}).map(x=>x.id),['本人指派'])
})
