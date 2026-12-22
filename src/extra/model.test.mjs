import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blankFilters, bugRights, closed, dateTime, ideaList, iso, parseProposals, ref, terms } from './model.ts'

test('提案文件支持数组和对象，禁止把状态、作者、权限作为提案字段提交',()=>{
  const item={title:'  导出  ',desc:'列顺序',author:'伪造',revision:99,state:'已采纳',externalId:'A1',cost:null}
  const list=JSON.stringify([item])
  const parsed=parseProposals('\uFEFF'+list)
  assert.deepEqual(parsed.items,[{title:'导出',desc:'列顺序',externalId:'A1'}])
  assert.deepEqual(parseProposals(JSON.stringify({period:0,items:[item]})),{period:'0',items:parsed.items})
  for (const invalid of ['null','[]','{','[{}]','[{"title":7}]','[null]']) assert.throws(()=>parseProposals(invalid))
})
test('提案交叉筛选区分低影响与待评估，排序不改服务快照',()=>{
  const items=[{id:'P-1',state:'待审核',priority:'待评估'},{id:'P-2',state:'已采纳',priority:'高'},
    {id:'P-3',state:'待审核',priority:'高',author:'人',title:'导出',period:2,impact:'低',cost:'大',source:'用户反馈'}]
  const result=ideaList(items,{...blankFilters,state:'全部',period:'2',q:' p-3 ',matrix:'低/大',author:'人',source:'用户反馈'})
  assert.deepEqual(result.rows,[items[2]])
  assert.deepEqual(ideaList(items,blankFilters).rows,[items[2],items[0]])
  assert.deepEqual(ideaList(items,{...blankFilters,star:true}).rows,[items[2]])
  assert.equal(ideaList(items,{...blankFilters,matrix:'低/小'}).rows.length,0)
  assert.deepEqual(ideaList(items,{...blankFilters,priority:'待评估'}).rows,[items[0]])
  assert.equal(items[0].id,'P-1')
})
test('修复和复测权限取真实责任人，挂起不解除阻塞',()=>{
  const bug={state:'待复测',owner:'甲',author:'乙',block:true,rounds:[{by:'甲'}]}
  assert.equal(bugRights(bug,'admin','甲').mine,false)
  assert.equal(bugRights(bug,'member','乙').retest,true)
  assert.equal(bugRights(bug,'dev','丙').retest,false)
  assert.equal(bugRights(bug,'qa','丙').retest,true)
  assert.equal(bugRights({...bug,owner:'丁'},'qa','甲').retest,false)
  assert.equal(bugRights({...bug,state:'复测驳回'},'dev','甲').fix,true)
  assert.equal(bugRights({...bug,state:'复测驳回'},'admin','乙').fix,false)
  assert.equal(closed('已挂起'),false)
  assert.equal(closed('已关闭'),true)
  assert.equal(closed('已撤销'),true)
})
test('只提交打开时的对象编号与修订，不传入状态与归属',()=>{
  const item={id:'BUG-1',revision:1,owner:'甲',state:'待复测'}
  const original=ref(item)
  item.revision=2
  assert.deepEqual(original,{id:'BUG-1',revision:1})
})
test('项目时区在本机不同时区下往返不漂移，多选值去重',()=>{
  assert.equal(iso('2026-12-23T00:01'),'2026-12-22T16:01:00.000Z')
  assert.match(dateTime('2026-12-22T16:01:00Z'),/23.*00:01/)
  assert.throws(()=>iso('bad'))
  assert.deepEqual(terms('任务、 需求,任务\n公告，'),['任务','需求','公告'])
})
