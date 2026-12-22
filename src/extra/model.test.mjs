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
import { agentState, costFields, installed, installRequest, runRights, defaultPolicy } from './model.ts'

test('Skill 安装以成员 ID、当前版本和状态为准，个人与 Agent 授权分开',()=>{
  const user={name:'同名',id:'human'}
  const skill={id:'s',revision:3,version:'1.1',permissions:['查看记录']}
  const old={skill:'s',user:'同名',version:'1.0',userId:'human',state:'已安装'}
  const agent={...old,version:'1.1',userId:'agent'}
  const current={...old,version:'1.1'}
  assert.equal(installed(skill,[old,agent],user),undefined)
  assert.equal(installed(skill,[old,agent,current],user),current)
  assert.equal(installed({...skill,state:'已下架'},[current],user),undefined)
  assert.equal(installed(skill,[{...current,state:'需重新授权'}],user),undefined)
  const payload=installRequest(skill,'agent')
  skill.permissions.push('新增权限')
  assert.deepEqual(payload,{id:'s',revision:3,version:'1.1',permissions:['查看记录'],agentId:'agent'})
  assert.equal('agentId' in installRequest(skill),false)
})
test('未知成本与零成本分别提交，必须指定单位',()=>{
  assert.deepEqual(costFields('',''),{})
  assert.deepEqual(costFields('0','分钟'),{cost:0,costUnit:'分钟'})
  for(const v of ['-1','NaN','Infinity']) assert.throws(()=>costFields(v,'分钟'))
  assert.throws(()=>costFields('1',''))
})
test('默认不启用自动领取，授权状态区分撤销与过期',()=>{
  assert.equal(defaultPolicy.mode,'manual')
  assert.equal(defaultPolicy.revision,0)
  const expiry={expiresAt:'2026-12-22T12:00:00Z'}
  const now=Date.parse(expiry.expiresAt)
  assert.equal(agentState(expiry,now-1),'已授权')
  assert.equal(agentState(expiry,now),'已过期')
  assert.equal(agentState({...expiry,revokedAt:expiry.expiresAt},now),'已撤销')
})
test('只管理同编号的最新轮次，区分验证者、接管人与管理员',()=>{
  const a={id:'r1',kind:'bug',workId:'BUG-1',action:'fix',state:'运行中'}
  const b={...a,id:'r2',action:'verify',state:'已暂停'}
  assert.deepEqual(runRights(a,[a,b],'admin','甲'),{pause:false,take:false,requeue:false})
  assert.equal(runRights(a,[a],'dev','甲').pause,true)
  assert.equal(runRights(b,[a,b],'dev','甲').take,false)
  assert.deepEqual(runRights(b,[a,b],'qa','甲'),{pause:false,take:true,requeue:false})
  const c={...b,takenBy:'甲',state:'已接管'}
  assert.equal(runRights(c,[c],'qa','甲').requeue,true)
  assert.equal(runRights(c,[c],'qa','乙').requeue,false)
  assert.equal(runRights(c,[c],'pm','乙').requeue,true)
})
