import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeGrants, agentState, blankFilters, bugRights, closed, costFields, dateTime, defaultPolicy, delegatableCapabilities, filterRuns, ideaList, installed, installRequest, iso, parseProposals, periodCounts, periodMembers, proposalRelease, ref, reviewable, runRights, terms, versionSelection } from './model.ts'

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
  const other=ideaList(items,{...blankFilters,star:true,q:'p-2'})
  assert.deepEqual(other.rows,[])
  assert.deepEqual(other.matching,[items[1]])
  assert.deepEqual(other.selected,[items[0],items[2]])
  assert.deepEqual(ideaList(items,{...blankFilters,q:'p-2',tag:'无关联标签'}).matching,[])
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
  assert.throws(()=>costFields('','分钟'))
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

test('同一提案跨期复用，关联的期次都能找到它，每期按提案编号去重',()=>{
  const files=[{period:'1',ids:['P-1']},{period:'2',ids:['P-1','P-2']},{period:'2',ids:['P-1']},{period:'3',ids:['P-1']}]
  const items=[{id:'P-1',period:'1',state:'待审核'},{id:'P-2',period:'2',state:'已采纳'},{id:'P-3',period:'2',state:'待审核'}]
  const linked=periodMembers(files)
  const result=ideaList(items,{...blankFilters,period:'2'},linked)
  assert.deepEqual(result.matching.map(item=>item.id),['P-1','P-2','P-3'])
  assert.deepEqual(result.rows.map(i=>i.id),['P-3','P-1'])
  assert.deepEqual([...periodCounts(result.selected,linked)],[['1',1],['2',2],['3',1]])
  assert.deepEqual([...periodCounts(items,linked)],[['1',1],['2',3],['3',1]])
  assert.deepEqual(ideaList(items,{...blankFilters,period:'3'},linked).rows,[items[0]])
  assert.equal(items[0].period,'1')
})
test('评审禁止本人，历史记录按名字兼容，新记录使用唯一身份',()=>{
  const user={id:'u',name:'甲'}
  assert.equal(reviewable({authorId:'u',author:'旧名'},user,'admin'),false)
  assert.equal(reviewable({author:'甲'},user,'pm'),false)
  assert.equal(reviewable({author:'乙'},user,'qa'),false)
  assert.equal(reviewable({author:'乙'},user,'pm'),true)
})
test('复盘只使用该提案明确关联的发布登记，需求范围与来源需在同一条明细中匹配',()=>{
  const idea={id:'P-1',req:'PM-2',release:'r2'}
  const entry={id:'r2',requirements:['PM-2','PM-3'],details:[{id:'PM-2',source:'P-1'}],visibleAt:null}
  const other={...entry,id:'r1'}
  assert.equal(proposalRelease(idea,[other,entry]),entry)
  assert.equal(proposalRelease(idea,[other]),undefined)
  assert.equal(proposalRelease({id:'P-7',req:''},[entry]),undefined)
  assert.equal(proposalRelease({...idea,release:undefined},[entry]),undefined)
  assert.equal(proposalRelease(idea,[{...entry,requirements:['PM-3']}]),undefined)
  assert.equal(proposalRelease(idea,[{...entry,details:undefined}]),undefined)
  assert.equal(proposalRelease(idea,[{...entry,details:[{id:'PM-2',source:'P-3'},{id:'PM-3',source:'P-1'}]}]),undefined)
})
test('打开的版本不会随登记上线、其他成员新建版本而漂移，深链不存在时不选错对象',()=>{
  const v={id:'one',name:'1.8.1',state:'进行中'}
  const list=[v,{id:'two',name:'2.0',state:'进行中'}]
  const initial=versionSelection(list,'').id
  v.state='已上线'
  const refreshed=[{id:'three',name:'3.0',state:'进行中'},...list]
  assert.equal(versionSelection(refreshed,'',initial),v)
  assert.equal(versionSelection(refreshed,'2.0',initial).id,'two')
  assert.equal(versionSelection(refreshed,'three',initial).id,'three')
  assert.equal(versionSelection(refreshed,'missing',initial),undefined)
  assert.equal(versionSelection([],''),undefined)
})
test('运行冻结期间不允许人工越过接管，已接管的复测只限制本次验证',()=>{
  const item={state:'待复测',owner:'甲',author:'乙'}
  const run={action:'verify',state:'已接管',takenBy:'丙'}
  for(const state of ['运行中','已暂停','已撤销','状态未知']) {
    const rules=bugRights(item,'admin','乙',{...run,state})
    assert.equal(rules.retest || rules.manage || rules.mine,false)
  }
  assert.equal(bugRights(item,'qa','乙',run).retest,false)
  assert.equal(bugRights(item,'qa','丙',run).retest,true)
  assert.equal(bugRights({...item,state:'复测驳回'},'dev','甲',run).fix,true)
  assert.equal(bugRights(item,'admin','甲',run).retest,false)
  assert.equal(bugRights(item,'member','乙',{...run,state:'已交回'}).retest,true)
})

test('已交付或已完成的工作不能再次交回，本人不能接管自己成果的验证',()=>{
  const run={id:'r',kind:'task',workId:'T1',state:'已接管',takenBy:'甲',action:'develop'}
  assert.equal(runRights(run,[run],'admin','甲',{state:'待测试',owner:'甲'}).requeue,false)
  assert.equal(runRights(run,[run],'admin','甲',{state:'进行中',owner:'甲'}).requeue,true)
  const maintain={...run,kind:'maintenance',action:'maintain'}
  assert.equal(runRights(maintain,[maintain],'admin','甲',{state:'已完成',owner:'甲'}).requeue,false)
  const verify={...run,state:'已暂停',action:'verify',takenBy:undefined}
  assert.deepEqual(runRights(verify,[verify],'admin','甲',{state:'待测试',owner:'乙',rounds:[{by:'甲'}]}),{take:false,pause:false,requeue:true})
  const failed={...verify,state:'已失败',outcome:'驳回'}
  assert.deepEqual(runRights(failed,[failed],'admin','丙',{state:'待返工',owner:'甲'}),{take:false,pause:false,requeue:true})
})

test('运行记录支持运行编号搜索，同一工作项的多轮执行可分别定位',()=>{
  const runs=[
    {id:'RUN-314',workId:'BUG-27',agent:'客户端甲',title:'修复导出',state:'已暂停',round:1},
    {id:'RUN-315',workId:'BUG-27',agent:'客户端乙',title:'接续导出',state:'运行中',round:2}
  ]
  for (const query of ['RUN-314','run-314','  RUN-314 \n']) {
    assert.deepEqual(filterRuns(runs,query).map(r=>r.id),['RUN-314'])
  }
  assert.deepEqual(filterRuns(runs,'BUG-27').map(r=>r.id),['RUN-315','RUN-314'])
  assert.deepEqual(filterRuns(runs,'RUN-316'),[])
})

test('运行记录保留原搜索字段，编号搜索也受执行端和状态筛选约束',()=>{
  const runs=[
    {id:'RUN-314',workId:'BUG-27',agent:'客户端甲',title:'修复导出',state:'已暂停',progress:'已核对分页',reason:'等待构建',takenBy:'研发同事'},
    {id:'RUN-315',workId:'TASK-8',agent:'客户端乙',title:'补充测试',state:'运行中',progress:'准备测试',reason:'',takenBy:''}
  ]
  for (const query of ['客户端甲','修复导出','BUG-27','已核对分页','等待构建','研发同事']) {
    assert.deepEqual(filterRuns(runs,query).map(r=>r.id),['RUN-314'])
  }
  assert.deepEqual(filterRuns(runs,'RUN-314','客户端甲','已暂停').map(r=>r.id),['RUN-314'])
  assert.deepEqual(filterRuns(runs,'RUN-314','客户端乙'),[])
  assert.deepEqual(filterRuns(runs,'RUN-314','','运行中'),[])
  assert.deepEqual(filterRuns(runs,'','客户端乙','运行中').map(r=>r.id),['RUN-315'])
})

test('运行记录筛选仅使用传入快照，空态和长文本检索不改变原顺序或记录',()=>{
  const long='已有进展'.repeat(200)+'需要接续'
  const runs=Object.freeze([
    Object.freeze({id:'RUN-314',workId:'BUG-27',agent:'客户端甲',state:'已暂停',progress:long}),
    Object.freeze({id:'RUN-315',workId:'TASK-8',agent:'客户端乙',state:'运行中'})
  ])
  assert.deepEqual(filterRuns([],''),[])
  assert.deepEqual(filterRuns(runs,'').map(r=>r.id),['RUN-315','RUN-314'])
  assert.deepEqual(filterRuns(runs,'需要接续').map(r=>r.id),['RUN-314'])
  assert.deepEqual(filterRuns(runs.slice(1),'RUN-314'),[])
  assert.deepEqual(runs.map(r=>r.id),['RUN-314','RUN-315'])
  assert.equal(runs[0].progress,long)
  assert.equal(filterRuns(runs,'')[1],runs[0])
})

test('可导入的示例提案文件保留外部编号与缺失的评估项', async()=>{
  const { readFile }=await import('node:fs/promises')
  const source=await readFile(new URL('./proposal-example.json',import.meta.url),'utf8')
  const file=parseProposals(source)
  assert.equal(file.period,'13')
  assert.equal(file.items.length,2)
  assert.equal(new Set(file.items.map(p=>p.externalId)).size,2)
  assert.equal(file.items[0].impact,'高')
  assert.equal(file.items[1].impact,undefined)
})

test('各角色和自定义角色的可授能力严格以本人权限为上限，权限收窄后自动剔除超范围 Agent',()=>{
  const human=(role,permissions,profileId)=>({id:'u-'+role,name:role,kind:'human',role,...(profileId?{profileId,permissions}:{})})
  assert.deepEqual(delegatableCapabilities(human('admin')),['propose','request','schedule','plan','develop','verify','report','fix','accept','maintain','read'])
  assert.deepEqual(delegatableCapabilities(human('pm')),['propose','request','schedule','plan','develop','verify','report','fix','accept','maintain','read'])
  assert.deepEqual(delegatableCapabilities(human('pm',['plan'],'p1')),['schedule','plan','read'])
  assert.deepEqual(delegatableCapabilities(human('pm',['proposal','request'],'p1b')),['propose','request','read'])
  assert.deepEqual(delegatableCapabilities(human('dev')),['propose','plan','develop','report','fix','maintain','read'])
  assert.deepEqual(delegatableCapabilities(human('dev',['develop'],'p2')),['develop','fix','maintain','read'])
  assert.deepEqual(delegatableCapabilities(human('qa')),['propose','verify','report','read'])
  assert.deepEqual(delegatableCapabilities(human('release')),['propose','report','read'])
  assert.deepEqual(delegatableCapabilities(human('member')),['propose','report','read'])
  assert.deepEqual(delegatableCapabilities(human('member',['discuss'],'p3')),['read'])
  assert.deepEqual(delegatableCapabilities({...human('dev'),disabled:true}),[])
  const now=Date.parse('2030-01-01T00:00:00Z'),exp='2030-02-01T00:00:00Z'
  const issuer=human('dev',['discuss'],'p-dev')
  const readBot={id:'a1',name:'只读端',kind:'agent',role:'agent',issuedBy:issuer.id,capabilities:['read'],expiresAt:exp}
  const devBot={id:'a2',name:'开发端',kind:'agent',role:'agent',issuedBy:issuer.id,capabilities:['develop'],expiresAt:exp}
  assert.deepEqual(activeGrants([issuer,readBot,devBot],[readBot,devBot],now).map(a=>a.id),['a1'])
  const run={id:'r1',kind:'task',workId:'T1',action:'develop',state:'运行中'}
  assert.equal(runRights(run,[run],'dev','甲',undefined,k=>k==='develop').pause,true)
  assert.equal(runRights(run,[run],'dev','甲',undefined,k=>k==='discuss').pause,false)
  assert.equal(runRights(run,[run],'member','甲',undefined,k=>k==='discuss','u1','u1').pause,true)
})

test('外部缺陷运行的接管与交回分离，接管人须能亲自完成修复或复测',()=>{
  const r={id:'r1',kind:'bug',workId:'BUG-01',action:'fix',state:'运行中',agent:'修复端'}
  const fixing={state:'修复中',owner:r.agent}
  assert.deepEqual(runRights(r,[r],'pm','管理员',fixing),{take:false,requeue:true,pause:true})
  assert.equal(runRights(r,[r],'dev','开发',fixing).take,true)
  const v={...r,action:'verify',agent:'复测端'}
  const item={...fixing,state:'待复测',rounds:[{by:'修复端',byId:'fixed'}],author:'提出人',authorId:'author'}
  const allowed=(role,id,permit=()=>true)=>runRights(v,[v],role,'同名',item,permit,id).take
  assert.equal(allowed('pm','manager'),false)
  assert.equal(allowed('pm','author'),true)
  assert.equal(allowed('pm','author',key=>key==='delegate'),false)
  assert.equal(allowed('qa','fixed'),false)
  assert.equal(allowed('qa','other'),true)
})
