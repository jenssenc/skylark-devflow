import test from 'node:test'
import assert from 'node:assert/strict'
import {parseProposals,importSummary,proposalBuilds,observationGaps,mayReturnBug,bugHandoff,bugRights,repairCandidates,periodLabels,activeGrants,agentState,installed,installState} from './model.ts'
import {gateInputs,releasePayload,versionControls,currentConfirmations,mayConfirm} from './release-model.ts'
import {cadence,maintenanceRequest,itemPayload,limited,restrictions,workItems} from './automation-model.ts'

const version={id:'V1',name:'1.0',state:'已上线',release:'A',build:'one',revision:10,noteRevision:2}
const manifest={id:'A',versionId:'V1',build:'one',requirements:['R1'],details:[{id:'R1',source:'P1'}]}
const controls=(state,role='admin',rows=[manifest])=>versionControls({...version,state},role,rows)

test('草拟能写须知，归档只读，再次开放登记仅限有对应明细的发布负责人',()=>{
  const draft=controls('草拟','release')
  assert.equal(draft.publish,false);assert.equal(draft.edit,true)
  assert.equal(draft.actions[0].state,'进行中')
  assert.deepEqual(controls('进行中','pm').actions.map(a=>a.state),['待发布'])
  assert.equal(controls('待发布','release').publish,true)
  assert.deepEqual(controls('已上线','pm').actions.map(a=>a.state),['复盘'])
  assert.deepEqual(controls('已上线','member').actions,[])
  assert.deepEqual(controls('已上线').actions.map(a=>a.state),['待发布','复盘'])
  for (const change of [{versionId:'V2'},{id:'B'},{build:'wrong'},{details:[]},{requirements:[]}]) {
    assert.equal(controls('已上线','release',[{...manifest,...change}]).repeatable,false)
  }
  assert.equal(controls('复盘').edit,false);assert.deepEqual(controls('复盘').actions,[])
})
test('新构建保留所读验收范围与迁移、回退依据，历史检查与重复构建不能登记',()=>{
  const v={...version,state:'待发布'}
  const gate={ready:true,noteRevision:2,requirements:['R1'],scopeRevision:'scope-v2'}
  const f={build:'two',published:'yes',rollback:'yes',flags:'导出灰度',migration:'无需迁移',rollbackEvidence:'演练记录 3',visibleAt:'2026-12-20T08:00'}
  const request=releasePayload(v,gate,[manifest],f)
  assert.equal(request.visibleAt,'2026-12-20T00:00:00.000Z')
  assert.equal(request.scopeRevision,gate.scopeRevision);assert.equal(request.noteRevision,2)
  assert.deepEqual(request.requirements,gate.requirements)
  assert.equal(request.rollbackChecked,true);assert.equal(request.published,true)
  assert.throws(()=>releasePayload(v,gate,[],{...f,rollback:'false'}),/核对/)
  for (const field of ['flags','migration','rollbackEvidence']) assert.equal(request[field],f[field])
  for (const change of [{ready:false},{archived:true},{noteRevision:1}]) assert.throws(()=>releasePayload(v,{...gate,...change},[],f))
  assert.throws(()=>releasePayload(v,gate,[manifest],{...f,build:' one '}),/已登记/)
  assert.throws(()=>releasePayload(v,gate,[],{...f,published:''}),/核对/)
})
test('切换复盘构建需要同版、同需求和同一来源，不能替换已断开的原始关联',()=>{
  const idea={id:'P1',req:'R1',release:'A'}
  const rows=[{...manifest,id:'B'},manifest,{...manifest,id:'C',versionId:'V2'},
    {...manifest,id:'D',details:[{id:'R2',source:'P1'},{id:'R1',source:'P9'}]},{...manifest,id:'E',requirements:[]}]
  assert.deepEqual(proposalBuilds(idea,rows).map(r=>r.id),['B','A'])
  assert.deepEqual(proposalBuilds({...idea,release:'D'},rows),[])
})
test('主观测与保护指标分别判断缺测，数值与文本零保留，因果证据不能替代观测',()=>{
  const visible='2026-12-01T00:00:00Z',now=Date.parse(visible)+1
  const full={actual:0,evidence:'日志',guardrailActual:'0',guardrailEvidence:'保护指标样本'}
  assert.deepEqual(observationGaps('失败率',visible,full,now),[])
  assert.deepEqual(observationGaps('',visible,{actual:'0',evidence:'日志'},now),[])
  for (const val of ['','  ','未测','—','N/A','未知',null]) {
    assert.deepEqual(observationGaps('失败率',visible,{...full,guardrailActual:val,guardrailEvidence:'暂无数据',causalEvidence:'实验'},now),['保护指标实测值','保护指标证据'])
  }
  assert.deepEqual(observationGaps('',visible,{actual:'-',evidence:' '},now-2),['用户可见时间','实测结果','复盘证据'])
})
test('维护规则按北京时区和重复间隔构造，单次任务不带周期字段',()=>{
  const f={title:'维护',source:'例行',key:'检查',dueAt:'2030-02-11T07:00'}
  const one=maintenanceRequest({...f,frequency:'once',intervalMinutes:'2'})
  assert.equal(one.type,'automation.maintenance');assert.ok(!('intervalMinutes' in one.payload))
  for(const [frequency,minutes,label] of [['daily',1440,'每天'],['weekly',10080,'每周'],['custom',7,'每 7 分钟']]) {
    const {type,payload}=maintenanceRequest({...f,frequency,intervalMinutes:'7'})
    assert.equal(type,'automation.maintenanceRule');assert.equal(payload.intervalMinutes,minutes)
    assert.equal(payload.dueAt,'2030-02-10T23:00:00.000Z');assert.equal(cadence(minutes),label)
  }
  for(const intervalMinutes of ['0','2.5','525601','']) assert.throws(()=>maintenanceRequest({...f,frequency:'custom',intervalMinutes}))
})
test('单项限制与工作修订分开，允许显式空授权和零次重试，恢复继承不带限制字段',()=>{
  const work={kind:'task',id:'T1',revision:71}
  const ref=restrictions([{kind:'bug',id:'T1',revision:10}],work)
  assert.equal(ref.revision,0)
  const form=new FormData()
  const fields={limitAgents:'yes',limitActions:'yes',maxRetries:'0',leaseSeconds:'',mode:'mixed'}
  const denied=itemPayload(ref,fields,form)
  assert.deepEqual(denied,{...ref,mode:'mixed',agentIds:[],capabilities:[],maxRetries:0})
  assert.ok(limited(denied));assert.ok(limited({...ref,maxRetries:0}));assert.ok(limited({...ref,agentIds:[]}))
  form.append('agentIds','A');form.append('capabilities','verify')
  const latest={...denied,revision:5}
  assert.deepEqual(itemPayload(latest,fields,form),{...latest,agentIds:['A'],capabilities:['verify']})
  assert.deepEqual(itemPayload(latest,fields,form,true),{kind:'task',id:'T1',revision:5})
  assert.ok(!limited(itemPayload(latest,{},form)))
})
test('已拆分的父需求可单独限制，子任务和关联 Bug 保留上级编号',()=>{
  const items=workItems({requirements:[{id:'R1',tasks:[{id:'T1'}]}],bugs:[{id:'B1',req:'R1',task:'T1'}],maintenance:[{id:'MT1'}]})
  assert.deepEqual(items.map(w=>w.kind),['requirement','task','bug','maintenance'])
  assert.equal(items[1].req,'R1');assert.equal(items[2].task,'T1')
})

test('真人修复人或管理员才可交回，接管、失败、冻结与待复测均另走原流程',()=>{
  const members=[{name:'同事',kind:'human'},{name:'执行端',kind:'agent'}]
  const b={id:'B1',state:'修复中',owner:'同事',revision:2}
  const manager=(change,run)=>mayReturnBug({...b,...change},'pm','项目经理',members,run)
  assert.equal(mayReturnBug(b,'dev','同事',members),true)
  assert.equal(mayReturnBug(b,'dev','同伴',members),false)
  assert.equal(mayReturnBug(b,'qa','测试',members),false)
  assert.equal(manager({owner:'执行端'}),false);assert.equal(manager({owner:''}),false)
  for (const state of ['已完成','已交回']) assert.equal(manager({state:'复测驳回'},{state}),true)
  for (const state of ['运行中','已接管','已暂停','等待中','已失败','状态未知','已撤销']) assert.equal(manager({},{state}),false)
  for (const state of ['待复测','已关闭','已挂起','已撤销']) assert.equal(manager({state}),false)
  const fields={reason:'换班',summary:'已核对首屏',next:'检查翻页',evidence:'用例一',risk:'未知',checked:'yes'}
  for (const key of ['reason','summary','next','evidence','checked'])assert.throws(()=>bugHandoff(b,{...fields,[key]:''}))
  assert.deepEqual(bugHandoff(b,{...fields,fix:'本地草稿'}),{id:'B1',revision:2,...fields,checked:true})
})

test('预指派只列有修复权限的成员，领取核对身份，未领取时只能由 PM 或管理员解除',()=>{
  const pm={id:'manager',name:'项目经理',kind:'human',role:'pm'}
  const dev={id:'dev',name:'开发',kind:'human',role:'dev'}
  const bot={id:'worker',name:'执行端',kind:'agent',role:'agent'}
  const now=Date.parse('2026-12-12T01:30:00Z')
  const grant={...bot,issuedBy:pm.id,capabilities:['fix'],expiresAt:new Date(now+1).toISOString()}
  const members=[pm,dev,bot,{...dev,id:'tester',name:'复测',role:'qa'},{...dev,id:'demo',name:'演示',example:true}]
  assert.deepEqual(repairCandidates(members,[grant],now),[dev,bot])
  for (const change of [{expiresAt:new Date(now).toISOString()},{revokedAt:'now'},{issuedBy:'removed'},{capabilities:['verify']},{name:'改名'}])
    assert.deepEqual(repairCandidates(members,[{...grant,...change}],now),[dev])
  const b={state:'待领取',owner:dev.name,assignedTo:dev.name,assignedToId:dev.id}
  assert.equal(bugRights(b,'dev',dev.name,undefined,dev.id).claim,true)
  assert.equal(bugRights(b,'dev',dev.name,undefined,'renamed').mine,false)
  assert.equal(bugRights(b,'admin','管理').claim,false)
  assert.equal(mayReturnBug(b,'dev',dev.name,members),false)
  assert.equal(mayReturnBug(b,'pm',pm.name,members),true)
  for(const change of [{assignedToId:'different'},{assignedTo:'其他'},{owner:''},{rounds:[{}]},{claimedAt:'prior'}])
    assert.equal(mayReturnBug({...b,...change},'admin','管理',members),false)
  for(const state of ['已完成','已交回','运行中','已撤销']) assert.equal(mayReturnBug(b,'pm',pm.name,members,{state}),false)
  const rejected={owner:bot.name,state:'复测驳回'}
  const history={agents:[grant],hasRepairRun:false,now}
  assert.equal(mayReturnBug(rejected,'pm',pm.name,members,undefined,history),false)
  assert.equal(mayReturnBug(rejected,'pm',pm.name,members,undefined,{...history,now:now+1}),true)
  assert.equal(mayReturnBug(rejected,'pm',pm.name,members,{state:'已完成'},{...history,now:now+1,hasRepairRun:true}),false)
  assert.equal(mayReturnBug(rejected,'pm',pm.name,members,undefined,{...history,agents:[]}),true)
  assert.equal(mayReturnBug(rejected,'pm',pm.name,[],undefined,{...history,agents:[]}),true)
  assert.equal(mayReturnBug(rejected,'qa','复测',members,undefined,{...history,agents:[]}),false)
  assert.equal(bugRights({state:'待复测',author:dev.name,authorId:dev.id},'member',dev.name,undefined,'other').retest,false)
  assert.equal(bugRights({state:'待复测',rounds:[{by:'旧名字',byId:dev.id}]},'qa',dev.name,undefined,dev.id).retest,false)
})

test('期次优先使用最近文件的北京时间，无文件回退到提案创建日期，无可信日期不补造',()=>{
  const labels=periodLabels([{period:'12',time:'2026-12-20T16:30:00Z'},{period:'12',time:'2026-12-19T16:30:00Z'}],
    [{period:'12',created:'2026-12-22T16:30:00Z'},{period:'11',created:'2026-12-20T08:00:00Z'},{period:'10',time:'无数据'}])
  assert.equal(labels.get('12'),'第 12 期 · 12 月 21 日');assert.equal(labels.get('11'),'第 11 期 · 12 月 20 日')
  assert.equal(labels.has('10'),false)
})

test('原始行和合并结果分别计数，预检定位异常行和字段',()=>{
  const first={title:'检查',desc:'检查导出',externalId:'collab-3'}
  const items=[first,{...first,title:'第二个样本'},{title:'新观察',desc:'证据'}]
  assert.deepEqual(importSummary(items,[{id:'P-1',externalId:first.externalId}]),{create:1,reuse:1,repeated:1,labels:['复用 P-1','同文件第 1 条，合并计数','新建']})
  assert.deepEqual(importSummary([{},{}],[]).create,2)
  for (const extra of [{priority:'最高'},{cost:'高'},{title:'文'.repeat(201)}]) {
    assert.throws(()=>parseProposals(JSON.stringify([first,{...first,...extra}])),/第 2 条/)
  }
  assert.throws(()=>parseProposals(JSON.stringify(Array(301).fill(first))),/300/)
})

test('签收人已离开或同名换人时，旧归档保留且不能准备再次登记',()=>{
  const v={...version,signers:['原签收人']}
  const prior={...manifest,noteRevision:1,confirmations:[{by:'原签收人',byId:'original',noteRevision:1}]}
  const m={name:'原签收人',kind:'human',id:'original'}
  for (const members of [[],[{...m,id:'different'}],[{...m,disabled:true}],[{...m,example:true}],[{...m,kind:'agent'}]]) {
    const view=versionControls(v,'release',[prior],members)
    assert.equal(view.repeatable,false);assert.deepEqual(view.unavailable,v.signers)
    assert.deepEqual(view.actions.map(a=>a.state),['复盘'])
  }
  assert.ok(versionControls(v,'release',[prior],[m]).repeatable)
})

test('发布检查感知本版交付、新缺陷、待决定和成员变更，不把无关版本更新算入',()=>{
  const r={id:'R',version:'1.0',revision:1,tasks:[{id:'T',revision:1}]}
  const m={id:'U',kind:'human',name:'发布人',role:'release'}
  const v={...version,confirmations:[{by:'发布人'}]}
  const token=(change={})=>gateInputs(v,{requirements:[r],decisions:[],members:[m],bugs:[],...change})
  const baseline=token()
  for (const delta of [{bugs:[{id:'B',revision:1,req:'R'}]},{bugs:[{id:'P',revision:1}]},{requirements:[]},
    {requirements:[{...r,tasks:[{id:'T',revision:2}]}]},{decisions:[{id:'D',req:'R',state:'待决策'}]},
    {members:[{...m,role:'dev'}]},{members:[{...m,disabled:true}]}]) assert.notEqual(token(delta),baseline)
  assert.equal(token({requirements:[r,{id:'R2',version:'2'}],bugs:[{id:'B',req:'R2'}]}),baseline)
})

test('预指派和使用授权排除已停用、角色收窄和委托失效的成员',()=>{
  const dev={id:'d',name:'开发',kind:'human',role:'dev',profileId:'dev',permissions:['develop']}
  const pm={id:'p',name:'授权人',kind:'human',role:'pm',profileId:'pm',permissions:['delegate']}
  const bot={id:'a',name:'修复端',kind:'agent',role:'agent'}
  const grant={...bot,issuedBy:pm.id,expiresAt:new Date(100).toISOString(),capabilities:['fix']}
  assert.deepEqual(repairCandidates([pm,dev,bot],[grant],99),[dev,bot])
  for (const update of [{disabled:true},{permissions:[]},{permissions:['verify']},{permissions:undefined}]) {
    const members=[{...pm,...update},{...dev,...update},bot]
    assert.deepEqual(activeGrants(members,[grant],99),[])
    assert.deepEqual(repairCandidates(members,[grant],99),[])
  }
  assert.deepEqual(activeGrants([pm,{...bot,disabled:true}],[grant],99),[])
  assert.equal(agentState(grant,99,false),'已失效')
  assert.equal(agentState(grant,100,false),'已过期')
  const bug={state:'修复中',owner:dev.name}
  assert.equal(bugRights(bug,'member',dev.name).fix,false)
  assert.equal(bugRights(bug,'dev',dev.name,undefined,dev.id,()=>false).mine,false)
  const review={state:'待复测',owner:dev.name,authorId:'reporter'}
  for (const role of ['dev','pm'])assert.equal(bugRights(review,role,'同事',undefined,'other',k=>k==='verify').retest,false)
  assert.equal(bugRights(review,'qa','测试',undefined,'tester',()=>false).retest,false)
  assert.equal(bugRights(review,'pm','产品',undefined,'reporter',k=>k==='verify').retest,true)
})

test('签收核对指定成员 ID，权限收窄保留本人签收，历史发布按原登记展示',()=>{
  const m={name:'原签收人',id:'original',role:'member',kind:'human',profileId:'read',permissions:[]}
  const c={by:m.name,byId:m.id,noteRevision:version.noteRevision}
  const v={...version,state:'待发布',signers:[m.name],signerIds:[m.id],confirmations:[c]}
  assert.ok(mayConfirm(v,m));assert.deepEqual(currentConfirmations(v,[m]),[c])
  for(const member of [{...m,id:'other'},{...m,disabled:true},{...m,example:true}]) {
    assert.equal(mayConfirm(v,member),false);assert.deepEqual(currentConfirmations(v,[member]),[])
    assert.equal(versionControls({...v,state:'已上线'},'release',[manifest],[member]).repeatable,false)
  }
  assert.deepEqual(currentConfirmations({...v,state:'已上线'},[]),[c])
  assert.equal(mayConfirm({...v,signers:[]},m),false)
  assert.equal(mayConfirm({...v,signers:[]},{...m,role:'release'}),true)
})

test('Skill 授权达到到期时间或次数上限后立即停止展示可用操作',()=>{
  const user={id:'user',name:'本人'},skill={id:'s',version:'1.0'}
  const i={skill:skill.id,userId:user.id,state:'已安装',version:skill.version,maxUses:1,expiresAt:new Date(100).toISOString()}
  assert.equal(installed(skill,[i],user,99),i)
  assert.equal(installed(skill,[i],user,100),undefined)
  assert.equal(installState({...i,uses:[{}]},99),'额度已用完')
  assert.equal(installState({...i,state:'已撤销'},101),'已撤销')
})
