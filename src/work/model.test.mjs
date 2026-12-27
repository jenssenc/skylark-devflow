import test from 'node:test'
import assert from 'node:assert/strict'
import {emptyData} from '../types.ts'
import {blockerIndex} from './blockers.ts'
import {normalize, matched, totals, due, queue, filterQueue, inTab, selectItem, selectVersion, blockers, overlaps, previewURL, stamp, scheduled, ref} from './model.ts'

const me = {id:'human-1',name:'小林',role:'admin',kind:'human'}
const req = {id:'W-1',version:'1.0',state:'已排期',stage:'进行中',author:'小林',authorId:me.id,owner:'小叶',title:'列表导出',tag:'权限',urgent:true,revision:7,
  comments:[{by:'小叶'}, {by:'小林'}, {by:'小叶'}],reads:{'human-1':1},tasks:[{id:'W-2',owner:'',state:'待领取',title:'导出列',end:'前端',revision:2}]}
const rows = normalize([req],me)
const data = patch => ({...emptyData(),requirements:rows,...patch})

test('同一条需求按任务、组合条件、当前身份未读过滤，计数不重复，不修改快照',()=>{
  assert.equal(rows[0].unread,1)
  assert.equal(normalize([req],{...me,id:'other',name:'小路'})[0].unread,3)
  assert.deepEqual(matched(rows,{q:' w-2 ',end:'前端',tag:'权限',by:'小林',hot:true,unread:true,owner:'小叶'}),rows)
  assert.equal(matched(rows,{q:'导出列',end:'后端'}).length,0)
  assert.equal(req.ends,undefined)
  assert.deepEqual(ref(selectItem(rows,'W-2').task),{id:'W-2',revision:2})
  assert.equal(selectItem(rows,'W-99').req,undefined)
})
test('工作台搜索缓存按快照区分同编号任务，默认筛选不修改原排序',()=>{
  const index=new WeakMap()
  const changed=normalize([{...req,tasks:[{...req.tasks[0],title:'切换列顺序',owner:'小张'}]}],me)
  const other=normalize([{...req,title:'套餐查询',tasks:[]}],me)
  for(const source of [rows,changed,other,rows]){
    for(const q of [' w-2 ', '导出列', '列顺序 小张', '套餐查询', 'W-1 列表', '']){
      assert.deepEqual(matched(source,{q},index),matched(source,{q}))
    }
  }
  const ordered=[...rows,...other]
  matched(ordered,{},index).reverse()
  assert.equal(ordered[0],rows[0])
})

test('项目、需求、任务阻塞取并集，保持原始顺序并忽略无效或已解除的阻塞',()=>{
  const bugs=[{task:'A',req:'R'},{},{req:'R'},{req:'R',task:'B'},{req:'S'},{state:'已关闭'},
    {state:'已撤销',task:'A'},{block:false,req:'R'},{task:'A'},{}].map((bug,index)=>({id:'BUG-'+index,block:true,...bug}))
  for(const list of [bugs,bugs.slice(0,1),[],bugs.slice(2,8)]){
    const index=blockerIndex(list)
    for(const [parent,child] of [['R','A'],['R','B'],['S','C'],['T','D']]){
      const expected=list.filter(bug=>bug.block&&!['已关闭','已撤销'].includes(bug.state)&&
        (bug.task?bug.task===child:!bug.req||bug.req===parent))
      assert.equal(index.has(parent,child),expected.length>0)
      assert.deepEqual(index.forTask(parent,child),expected)
    }
  }
})

test('排期与池互斥，统计分母含等待分支，区分未拆和 0 完成',()=>{
  const list = ['待领取','待讨论','待协作','受阻','待完善','联调中','待测试','已验收','已上线'].map(stage=>({...req,stage}))
  list.push({...req,version:'',state:'待评估'})
  assert.deepEqual(totals(list.filter(scheduled)),[1,5,1,1,1])
  assert.deepEqual(totals([]),[0,0,0,0,0])
  assert.equal(due(rows[0]),'任务完成 0 / 1')
  assert.equal(due({...req,tasks:[]}), '未拆任务')
  assert.equal(selectVersion([{name:'旧',state:'已上线'},{name:'新',state:'进行中'}]).name,'新')
})
test('待办排除我发起的，未满足前置或等待中不可领取，公开任务不限制成员角色',()=>{
  const items = queue(data(),me)
  assert.deepEqual(items.filter(x=>inTab(x,0)).map(x=>x.id),['W-2'])
  assert.equal(items.filter(x=>inTab(x,10)).length,1)
  assert.equal(filterQueue(items,{end:'前端',q:'W-2',owner:'未指派'}).length,1)
  for(const patch of [{hold:{from:'进行中'}},{pendingDecisions:['D']},{tasks:[{...req.tasks[0],dependsOn:['W-3']}]}]){
    assert.ok(!queue(data({requirements:[{...rows[0],...patch}]}),me).some(x=>x.tab===1))
  }
  for(const role of ['qa','member','release','pm','dev','admin']) {
    assert.deepEqual(queue(data(),{...me,role}).filter(x=>x.tab===1).map(x=>x.id),['W-2'])
  }
})
test('只读当前人能处理的缺陷复测、产品决策与最新运行，禁止自测替代独立复测',()=>{
  const snapshot = data({bugs:[{id:'B-1',state:'待复测',owner:me.name},{id:'B-2',state:'待复测',owner:'小路'}],
    decisions:[{id:'D1',state:'待决策',req:'W-1'},{id:'D2',state:'已解决',req:'W-1'}],
    runs:[{id:'R1',workId:'W-2',state:'已暂停'},{id:'R2',workId:'W-2',state:'运行中'}]})
  assert.deepEqual(queue(snapshot,me).filter(x=>inTab(x,0)).map(x=>x.id),['B-2','D1','R2'])
  assert.deepEqual(queue(snapshot,{...me,role:'qa'}).filter(x=>inTab(x,0)).map(x=>x.id),['B-2'])
})
test('阻塞按项目、需求和任务生效，挂起仍阻塞，资源重叠独立提示',()=>{
  const bugs = [{block:true,state:'已挂起'},{block:true,req:'W-9'},{block:true,task:'W-2'},{block:true,state:'已关闭'},{block:false,req:'W-1'}]
  assert.deepEqual(blockers(req,bugs),[bugs[0],bugs[2]])
  const copy = [{...req,tasks:[{id:'W-3',owner:'小路',resources:['API'],state:'进行中'}]}]
  assert.deepEqual(overlaps(copy,'W-2',['api'])[0].common,['API'])
})
test('证据地址与北京时间',()=>{
  for(const url of ['javascript:void(0)','data:,x','/relative','https://user@invalid.example','http://invalid.example']) assert.equal(previewURL(url),'')
  assert.equal(previewURL('https://example.org/a'),'https://example.org/a')
  assert.equal(previewURL('http://127.0.0.1:5196'),'http://127.0.0.1:5196/')
  assert.equal(stamp('2026-01-01T19:45:04.000Z',true),'2026/01/02 03:45')
})
