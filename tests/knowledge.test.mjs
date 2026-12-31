import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture} from './fixture.mjs'

const content={phase:'live',topic:'订单导出',title:'订单导出使用哪些筛选条件',body:'导出全部匹配订单',doc:'导出手册',section:'2.1',checks:[['无结果','不创建文件']],excerpt:'按筛选条件导出',allow:true}
const rule=(changes={},rev=0,id=randomUUID(),draftRev=0)=>({id,rev,draftRev,content:{...content,...changes}})

test('项目知识 · 草稿仅本人、并行修订、恢复版本且不覆盖旧稿和其他项目',async t=>{
  const f=await fixture(t)
  const other=await f.newUser('pm.kb','负责人','pm')
  const member=await f.newUser('user.kb','研发','dev')
  const info=rule({phase:'intro',topic:'',body:'项目介绍'},0,'intro')
  const entry=rule(),id=entry.id
  const read=async headers=>(await f.view(headers)).data.knowledge
  assert.equal((await read(member)).manage,false)
  await f.command('knowledge.publish',info,member,403)
  await f.command('knowledge.publish',rule({phase:'intro'}),f.pm,400)
  await f.command('knowledge.publish',rule({section:''}),f.pm,400)
  await f.command('knowledge.publish',rule({checks:[['无结果','']]}),f.pm,400)
  await f.act('knowledge.publish',info)
  const draft=rule({body:'其他人草稿'},0,id)
  await f.act('knowledge.draft',draft,other)
  assert.equal((await read()).drafts.length,0)
  assert.equal((await read(member)).drafts.length,0)
  assert.equal((await read(other)).drafts.length,1)
  await f.command('knowledge.draft',draft,other,409)
  const op=randomUUID()
  const saved=await f.command('knowledge.draft',entry,f.pm,200,op)
  assert.deepEqual(await f.command('knowledge.draft',entry,f.pm,200,op),saved)
  assert.equal(saved.result.draftRev,1)
  await f.command('knowledge.publish',entry,f.pm,409)
  await f.act('knowledge.publish',{...entry,draftRev:1})
  await f.command('knowledge.publish',{...draft,draftRev:1},other,409)
  assert.equal((await read(other)).drafts[0].body,'其他人草稿')
  await f.act('knowledge.discard',{id,rev:0,draftRev:1},other)
  const edit=rule({body:'新规则',allow:false},1,id)
  await f.act('knowledge.publish',edit)
  const current=await read(member)
  assert.equal(current.records[1].rev,2)
  assert.equal(current.history[id][0].body,content.body)
  assert.equal((await read()).drafts.length,0)
  const restore=rule({allow:false},2,id)
  await f.act('knowledge.draft',restore)
  assert.equal((await read(member)).records[1].body,'新规则')
  await f.act('knowledge.publish',{...restore,draftRev:1})
  assert.equal((await read()).history[id].length,2)
  assert.equal((await read()).records[1].allow,false)
  const second=(await f.call('/projects/'+f.projects.find(p=>p.id!==f.project).id,undefined,f.pm)).json
  assert.deepEqual(second.data.knowledge.records,[])
})

test('项目知识 · 委托只读授权、规划隔离、工作项关联、领取回执及撤权',async t=>{
  const f=await fixture(t)
  const {headers:h,agent}=await f.grant('知识回归',['maintain'])
  const dev=await f.newUser('other.kb','其他研发','dev')
  const grant=(knowledge,before=[])=>({agentId:agent.id,knowledge,before})
  const read=async(phase,filter={})=>f.act('knowledge.read',{phase,...filter},h)
  const entry=rule()
  for(const row of [entry,rule({phase:'intro',topic:'',title:'工作台',body:'协作产品'},0,'intro'),rule({body:'团队内部草案',allow:false}),
      rule({phase:'plan',body:'下期规划内容'}), rule({title:'注册校验',topic:'注册',body:'无关校验'}),rule({phase:'plan',allow:false,body:'内部规划'})])await f.act('knowledge.publish',row)
  await f.act('knowledge.draft',rule({body:'不应被发现'}))
  await f.command('knowledge.grant',grant(['intro']),dev,403)
  await f.command('knowledge.read',{phase:'live'},h,403)
  await f.command('knowledge.publish',rule(),h,403)
  await f.command('knowledge.read',{phase:'plan'},f.pm,403)
  const all=['intro','live','plan']
  await f.act('knowledge.grant',grant(all))
  await f.command('knowledge.grant',grant([]),f.pm,409)
  for(const mode of ['full','brief','overview','context','tools','tasks','watch']){
    const snap=await f.view({...h,...(mode==='full'?{}:{'x-devflow-view':mode})})
    assert.deepEqual(snap.user.knowledge,all)
    assert.equal(snap.data.knowledge,undefined)
    if(['full','brief','overview','context'].includes(mode))assert.equal(snap.data.knowledgeIntro.body,'协作产品')
    assert.doesNotMatch(JSON.stringify(snap),/规划内容|内部草案|不应被发现|无关校验/)
  }
  assert.equal((await read('live')).total,2)
  assert.equal((await read('plan')).total,1)
  assert.equal((await read('live',{q:'订单 筛选'})).items[0].id,entry.id)
  assert.equal((await read('live',{id:entry.id})).items[0].by,undefined)
  const work={kind:'maintenance',id:'missing'}
  await f.command('knowledge.read',{phase:'live',work},h,404)
  await f.command('knowledge.read',{phase:'plan',work},h,400)
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const job=await f.act('automation.maintenance',{title:'订单导出筛选条件校验',key:'knowledge-regression',source:'test'})
  const claimId=randomUUID()
  const claimed=await f.act('automation.next',{},h,200,claimId)
  assert.deepEqual(claimed.context.knowledge.map(r=>r.id),[entry.id])
  work.id=job.id
  assert.deepEqual((await read('live',{work})).items,claimed.context.knowledge)
  assert.equal((await f.act('automation.next',{},h,200,claimId)).context.stale,false)
  await f.act('knowledge.grant',grant(['intro'],all))
  const after=await f.act('automation.next',{},h,200,claimId)
  assert.equal(after.context.stale,true)
  assert.doesNotMatch(JSON.stringify(after),/导出全部匹配订单/)
  await f.command('knowledge.read',{phase:'plan'},h,403)
  await f.act('knowledge.publish',rule({topic:'海外订单导出',phase:'plan',title:'海外订单导出如何使用筛选条件'}))
  const planned=await f.act('automation.maintenance',{title:'海外订单导出筛选条件校验',key:'scope-check',source:'test'})
  await f.act('knowledge.grant',grant(['live'],['intro']))
  const target={kind:'maintenance',id:planned.id}
  assert.equal((await read('live',{work:target})).total,0)
  assert.equal((await read('live',{work:target,id:entry.id,q:'筛选'})).total,0)
  assert.equal((await read('live',{id:entry.id})).total,1)
  await f.act('knowledge.grant',grant([],['live']))
  assert.equal((await f.view(h)).data.knowledgeIntro,undefined)
  await f.call(f.base+'/agents/'+agent.id,undefined,f.pm,200,'DELETE')
  await f.command('knowledge.grant',grant(all),f.pm,403)
  await f.command('knowledge.read',{phase:'live'},h,401)
})

test('领取知识 · 保留短中文词和父需求语境，弱相关、未授权和规划不混入',async()=>{
  const {executionKnowledge}=await import('../server/knowledge.ts')
  const entry=(id,title,topic,props={})=>({id,rev:1,phase:'live',allow:true,body:'',doc:'',checks:[],title,topic,...props})
  const records=[
    entry('first','订单列表怎么筛选？','订单'),entry('fallback','员工审批超时处理','员工服务'),
    entry('hold','礼品券未到账','会员礼品券',{allow:false}),entry('later','礼品券未到账如何赔偿？','会员礼品券',{phase:'plan'}),
    entry('scope','同一账号如何发放礼品券？','会员礼品券'),entry('claim','礼品券未到账如何核查？','会员礼品券'),
    entry('device','车机离线怎样处理？','设备联动'),entry('catalog','如何使用条码扫描枪？','商品盘点'),
  ]
  const pick=(title,req,desc)=>executionKnowledge({data:{knowledge:{records}}},{knowledge:['live','plan']},{item:{title,desc},req}).map(r=>r.id)
  assert.deepEqual(pick('车机'),['device'])
  assert.equal(pick('礼品券未到账')[0],'claim')
  assert.ok(pick('修复异常',{title:'商品盘点的条码扫描枪'}).includes('catalog'))
  assert.ok(pick('修复校验',undefined,'到店使用条码扫描枪时出错').includes('catalog'))
  assert.deepEqual(pick('修复页面显示问题'),[])
  assert.ok(pick('礼品券未到账').every(k=>['scope','claim'].includes(k)))
})

test('领取知识 · 同一主题下优先匹配具体问题，标题只重合一个无关词时留空',async()=>{
  const {executionKnowledge}=await import('../server/knowledge.ts')
  const entry=(id,title,topic,phase='live')=>({id,title,topic,phase,allow:true,body:'',checks:[]})
  const records=[
    ...Array.from({length:7},(_,i)=>entry('unrelated'+i,'积分兑换码的渠道来源'+i,'积分兑换')),
    entry('undo','取消兑换后为什么不退积分？','积分兑换'),
    entry('depot','仓库如何分配商品','商品管理'),
    entry('plan','线下商店仓库备货','线下商店','plan'),
  ]
  const pick=title=>executionKnowledge({data:{knowledge:{records}}},{knowledge:['plan','live']},{item:{title}}).map(r=>r.id)
  assert.deepEqual(pick('积分兑换取消后不退积分'),['undo'])
  assert.equal(pick('积分兑换').length,5)
  assert.deepEqual(pick('线下商店仓库备货'),[])
})

test('领取知识 · 业务情形比只提到相同结果的标题更相关',async()=>{
  const {executionKnowledge}=await import('../server/knowledge.ts')
  const available=[
    {id:'expiry',title:'优惠到期后，已领取的权益还能使用吗？',checks:[]},
    {id:'pause',title:'暂停活动影响哪些人？',checks:[['活动暂停后，已领取的权益消失','应保留已有权益']]},
    {id:'internal',title:'活动暂停后权益消失',checks:[],allow:false},
    {id:'future',title:'活动暂停后权益消失',checks:[],phase:'plan'},
  ]
  const records=available.map(r=>({phase:'live',allow:true,topic:'营销',body:'',doc:'',...r}))
  const match=executionKnowledge({data:{knowledge:{records}}},{knowledge:['live','plan']},{item:{title:'暂停活动后已领取的权益消失'}})
  assert.deepEqual(match.map(r=>r.id),['pause'])
})

test('领取知识 · 仅规划的主题不借用同名词的现行规则，混合主题仍可查现行版',async()=>{
  const {executionKnowledge}=await import('../server/knowledge.ts')
  const available=[
    {id:'retail',topic:'门店配送',title:'门店配送如何确认收货？'},
    {id:'other',topic:'售后',title:'门店配送未收到货时如何退款？'},
    {id:'irrelevant',topic:'门店配送',title:'优惠券如何申领？'},
    {id:'future',topic:'跨境配送',title:'跨境配送如何确认收货？',phase:'plan'},
    {id:'hidden',topic:'门店配送如何',title:'内部储备方案',allow:false,phase:'plan'},
  ]
  const records=available.map(r=>({phase:'live',allow:true,body:'',checks:[],...r}))
  const pick=(title,req,knowledge=['live'])=>executionKnowledge({data:{knowledge:{records}}},{knowledge},{item:{title},req}).map(r=>r.id)
  assert.deepEqual(pick('跨境配送如何确认收货'),[])
  assert.deepEqual(pick('修复确认收货',{title:'跨境配送'},['live','plan']),[])
  assert.deepEqual(pick('门店配送'),['retail','irrelevant'])
  assert.deepEqual(pick('门店配送如何确认收货'),['retail'])
  assert.deepEqual(pick('门店配送未收到货时如何退款'),['other'])
  records.push({...records[0],id:'cross',topic:'跨境配送',title:'跨境配送如何确认收货？'})
  assert.deepEqual(pick('跨境配送如何确认收货'),['cross'])
})
