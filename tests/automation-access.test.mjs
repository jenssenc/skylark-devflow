import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref,ticket} from './fixture.mjs'
import {connect} from '../connector/session.ts'
import {ownsMaintenance} from '../server/automation/maintenance.ts'

const handover={checked:true,reason:'已核对运行和外部工作区',evidence:'原执行端已停止，保留检查记录'}
const profile={action:'profile',name:'受限产品负责人',base:'pm'}
async function setup(t) {
  const f=await fixture(t)
  const {rows:[tenant]}=await f.db.query("SELECT current_schema() AS schema, current_setting('server_version_num') AS pg")
  assert.match(tenant.schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic('PG '+tenant.pg+' · '+tenant.schema)
  const admin=async body=>(await f.call('/admin',body,f.pm)).json
  const boss=await f.newUser('automation.manager','受托负责人','pm')
  const {user}=await f.view(boss)
  const add=key=>f.act('automation.maintenance',{title:'验证 '+key,key,source:'回归'})
  const grant=async name=>{
    const {token}=(await f.call(f.base+'/agents',{name,capabilities:['maintain'],expiresAt:new Date(Date.now()+3600000).toISOString()},boss)).json
    return {authorization:'Bearer '+token}
  }
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  return {...f,admin,boss,user,add,issue:grant}
}

test('本人维护归属必须与当前项目身份一致，兼容仅保留唯一姓名的旧记录',()=>{
  const actor={kind:'human',id:'m',name:'维护人',role:'member'}
  const data={members:[{...actor}]}
  const owns=item=>ownsMaintenance({actor,data},item)
  const legacy={owner:actor.name}
  assert.ok(owns(legacy))
  assert.equal(owns({...legacy,ownerId:'曾用同名的其他成员'}),false)
  data.members[0].disabled=true
  assert.equal(owns(legacy),false)
  data.members[0].disabled=false
  data.members.push({...actor,id:'another'})
  assert.equal(owns(legacy),false)
})

test('PG · 收回 delegate 后只能完成本人接管的维护项，不能查看委托配置或越权操作',async t=>{
  const f=await setup(t)
  const {id}=await f.admin({...profile,permissions:['delegate']})
  await f.admin({action:'access',projectId:f.project,id:f.user.id,previous:{role:'pm',profileId:null},
    next:{role:'pm',profileId:id,profileRevision:1}})
  const agent=await f.issue('维护执行者')
  const item=await f.add('本人接管')
  const claimed=await f.act('automation.next',{},agent)
  await f.act('automation.takeover',{...ref(claimed.run),...handover},f.boss)
  const unrelated=await f.add('其他人维护')
  await f.act('automation.itemPolicy',{id:unrelated.id,kind:'maintenance',revision:0,paused:true})
  const recurring=await f.act('automation.maintenanceRule',{source:'定时',key:'定时',title:'周期检查',intervalMinutes:60})
  await f.admin({...profile,id,revision:1,permissions:['request']})
  const {data}=await f.view(f.boss)
  assert.deepEqual(data.maintenance.map(m=>m.id),[item.id])
  const owned=data.maintenance[0]
  assert.equal(owned.ownerId,f.user.id)
  for (const key of ['policies','maintenanceRules','itemPolicies']) assert.deepEqual(data[key],[])
  assert.ok(!data.automationQueue.some(q=>q.id===unrelated.id || q.maxRetries!=null))
  assert.equal((await f.view()).data.maintenanceRules.length,1)
  const complete={...ref(owned),evidence:'人工核对通过'}
  await f.command('automation.complete',complete,f.pm,403)
  await f.command('automation.complete',{...ref(unrelated),evidence:'他人项目'},f.boss,403)
  for (const [type,payload] of [
    ['automation.policy',{id:'default',mode:'manual',revision:1}],
    ['automation.itemPolicy',{kind:'maintenance',id:item.id,revision:0,paused:true}],
    ['automation.ruleStatus',{...ref(recurring),enabled:false}],
    ['automation.maintenanceRule',{source:'限制',key:'新规则',title:'新规则',intervalMinutes:10}],
  ]) await f.command(type,payload,f.boss,403)
  await f.command('automation.complete',{...complete,revision:owned.revision-1},f.boss,409)
  const op=randomUUID()
  const finished=await f.act('automation.complete',complete,f.boss,200,op)
  assert.equal(finished.state,'已完成')
  assert.deepEqual(await f.act('automation.complete',complete,f.boss,200,op),finished)
  await f.command('automation.complete',complete,f.boss,409)
  assert.equal((await f.view()).data.events.filter(e=>e.type==='automation.complete').length,1)
})

test('PG · 研发仅处理本人维护，停用已接管人后由管理员核对交回原编号',async t=>{
  const f=await setup(t)
  const dev=await f.newUser('automation.developer','接管研发','dev')
  const input={source:'检查',key:'身份交接',title:'检查交接',desc:'原执行记录'}
  const item=await f.act('automation.maintenance',input)
  const a=await f.issue('初始维护端')
  const first=await f.act('automation.next',{},a)
  assert.deepEqual((await f.view(dev)).data.maintenance,[])
  await f.command('automation.maintenance',input,dev,409)
  const taken=await f.act('automation.takeover',{...ref(first.run),...handover},dev)
  const {data,user}=await f.view(dev)
  assert.equal(data.maintenance[0].ownerId,user.id)
  assert.equal(data.runs[0].id,taken.id)
  assert.deepEqual(data.policies,[])
  await f.admin({action:'account',id:user.id,revision:1,change:'disable'})
  await f.command('automation.complete',{...ref(data.maintenance[0]),evidence:'迟到'},dev,401)
  assert.equal(await f.act('automation.next',{},a),null)
  await f.command('automation.requeue',{...ref(taken),reason:'未核对'},f.pm,400)
  await f.act('automation.requeue',{...ref(taken),...handover})
  const [released]=(await f.view()).data.maintenance
  assert.equal(released.owner,'')
  assert.equal(released.ownerId,undefined)
  const next=await f.act('automation.next',{},a)
  assert.equal(next.item.id,item.id)
  assert.equal(next.run.round,2)
  assert.equal((await f.view()).data.maintenance[0].ownerId,next.run.agentId)
  const other=await f.newUser('automation.peer','协作研发','dev')
  const submitted={...input,key:'协作研发提交'}
  const own=await f.act('automation.maintenance',submitted,other)
  assert.equal((await f.act('automation.maintenance',submitted,other)).id,own.id)
  assert.equal((await f.view()).data.maintenance.length,2)
})

test('PG · 停用签发人、改职责、移除委托权限均冻结已领取工作，恢复账号不恢复旧权，替补 MCP 读取交接后续办',{timeout:45000},async t=>{
  const f=await setup(t)
  const replacement=await f.grant('替补执行者',['maintain'])
  const session=await connect(replacement.config)
  t.after(()=>session.close())
  const access=role=>({role,profileId:null})
  const change=(previous,next)=>f.admin({action:'access',id:f.user.id,projectId:f.project,previous,next})
  const account=(revision,change)=>f.admin({action:'account',id:f.user.id,revision,change})
  for (const reason of ['角色变更','委托收紧','停用账号']) {
    const agent=await f.issue('原执行者'+reason)
    const item=await f.add(reason)
    const claim=await f.act('automation.next',{},agent)
    claim.run=await f.act('automation.progress',{...ticket(claim),progress:'已校验 '+reason},agent)
    if (reason==='停用账号') {
      await account(1,'disable');await account(2,'enable')
    } else if (reason==='角色变更') {
      await change(access('pm'),access('dev'));await change(access('dev'),access('pm'))
    } else {
      const {id}=await f.admin({...profile,permissions:['delegate']})
      await change(access('pm'),{role:'pm',profileId:id,profileRevision:1})
      await f.admin({...profile,id,revision:1,permissions:[]})
      await f.admin({...profile,id,revision:2,permissions:['delegate']})
    }
    await f.command('automation.next',{},agent,401)
    await f.command('automation.renew',ticket(claim),agent,401)
    await f.command('automation.execute',{...ticket(claim),command:'maintenance.complete',payload:{...ref(claim.item),evidence:'迟到的证据'}},agent,401)
    const {data}=await f.view()
    assert.equal(data.runs.at(-1).state,'已撤销')
    assert.equal(data.runs.at(-1).progress,'已校验 '+reason)
    assert.equal(await session.write('claim_next',{}),null)
    await f.act('automation.requeue',{...ref(data.runs.at(-1)),...handover})
    const next=await session.write('claim_next',{})
    assert.equal(next.run.workId,item.id);assert.equal(next.run.round,2)
    const work=await session.call('get_work',{kind:'maintenance',id:item.id})
    assert.equal(work.handoffs.at(-1).evidence,handover.evidence)
    assert.equal(work.handoffs.at(-1).summary,'已校验 '+reason)
    const result=await session.write('complete_maintenance',{...ticket(next),payload:{...ref(next.item),evidence:'替补完成 '+reason}})
    assert.equal(result.run.state,'已完成')
  }
})

test('PG · 所有角色与自定义角色均可在本人权限范围内授权和管理自有 Agent，收窄仅撤超范围授权',async t=>{
  const f=await setup(t)
  const exp=()=>new Date(Date.now()+3600000).toISOString()
  const dev=await f.newUser('scope.dev','研发授权人','dev')
  const qa=await f.newUser('scope.qa','测试授权人','qa')
  const rel=await f.newUser('scope.rel','发布授权人','release')
  const mem=await f.newUser('scope.mem','普通成员授权人','member')
  const createWithProfile=async(username,name,base,permissions)=>{
    const pw=randomUUID()
    const prof=await f.admin({action:'profile',name:'配置 '+username,base,permissions})
    const u=await f.admin({action:'create',username,password:pw,name})
    await f.admin({action:'access',projectId:f.project,id:u.id,previous:null,next:{role:base,profileId:prof.id,profileRevision:1}})
    return {headers:await f.login(username,pw),id:u.id,profileId:prof.id}
  }
  const roMem=await createWithProfile('scope.ro','只读成员','member',['discuss'])
  const customPm=await createWithProfile('scope.pm','无委托产品','pm',['plan'])
  const customDev=await createWithProfile('scope.cdev','自定义研发','dev',['plan','develop','bug','skill'])

  // Within-ceiling grants succeed; out-of-ceiling grants fail with 403.
  const devGrant=(await f.call(f.base+'/agents',{name:'研发自建端',capabilities:['read','plan','develop','fix','maintain','report'],expiresAt:exp()},dev,200)).json
  await f.call(f.base+'/agents',{name:'研发越权验证',capabilities:['verify'],expiresAt:exp()},dev,403)
  const qaGrant=(await f.call(f.base+'/agents',{name:'测试自建端',capabilities:['read','verify','report'],expiresAt:exp()},qa,200)).json
  await f.call(f.base+'/agents',{name:'测试越权开发',capabilities:['develop'],expiresAt:exp()},qa,403)
  await f.call(f.base+'/agents',{name:'发布自建端',capabilities:['read','report'],expiresAt:exp()},rel,200)
  await f.call(f.base+'/agents',{name:'发布越权拆分',capabilities:['plan'],expiresAt:exp()},rel,403)
  await f.call(f.base+'/agents',{name:'成员自建端',capabilities:['read','report'],expiresAt:exp()},mem,200)
  await f.call(f.base+'/agents',{name:'成员越权开发',capabilities:['develop'],expiresAt:exp()},mem,403)
  await f.call(f.base+'/agents',{name:'只读成员端',capabilities:['read'],memory:true,expiresAt:exp()},roMem.headers,200)
  await f.call(f.base+'/agents',{name:'只读成员越权报障',capabilities:['report'],expiresAt:exp()},roMem.headers,403)
  await f.call(f.base+'/agents',{name:'受限产品端',capabilities:['read','plan'],expiresAt:exp()},customPm.headers,200)
  await f.call(f.base+'/agents',{name:'受限产品越权开发',capabilities:['develop'],expiresAt:exp()},customPm.headers,403)

  // Non-managers cannot manage project policy or other people's agents, but can manage their own agent & its skills.
  await f.command('automation.policy',{id:'default',mode:'manual',revision:1},dev,403)
  await f.call(f.base+'/agents/'+qaGrant.agent.id,undefined,dev,403,'DELETE')
  await f.call(f.base+'/agents/'+qaGrant.agent.id+'/rotate',{expiresAt:exp()},dev,403)
  const skill=await f.act('skill.create',{name:'研发自用技能',slug:'dev-skill',type:'开发',scope:'项目',desc:'用于自建端',permissions:['读取']})
  const ownInstall=await f.act('skill.grant',{...ref(skill),version:skill.version,permissions:skill.permissions,agentId:devGrant.agent.id},dev)
  await f.command('skill.grant',{...ref(skill),version:skill.version,permissions:skill.permissions,agentId:qaGrant.agent.id},dev,403)
  await f.act('skill.revoke',ref(ownInstall),dev)
  await f.call(f.base+'/agents/'+devGrant.agent.id,undefined,dev,200,'DELETE')

  // Narrowing a custom profile revokes only over-scoped agents and keeps in-ceiling agents alive.
  const keepRead=(await f.call(f.base+'/agents',{name:'保留只读端',capabilities:['read'],expiresAt:exp()},customDev.headers,200)).json
  const dropDev=(await f.call(f.base+'/agents',{name:'超范围开发端',capabilities:['develop'],expiresAt:exp()},customDev.headers,200)).json
  await f.admin({action:'profile',id:customDev.profileId,revision:1,name:'配置 scope.cdev',base:'dev',permissions:['discuss']})
  await f.call(f.base,undefined,{authorization:'Bearer '+dropDev.token},401)
  await f.call(f.base,undefined,{authorization:'Bearer '+keepRead.token},200)
  // Changing base role revokes prior agents issued under the old role.
  await f.admin({action:'access',projectId:f.project,id:customDev.id,previous:{role:'dev',profileId:customDev.profileId,profileRevision:2},next:{role:'member',profileId:null}})
  await f.call(f.base,undefined,{authorization:'Bearer '+keepRead.token},401)
})

test('PG · 令牌轮换支持有效和已过期授权，保留编号、名称、归属与单项限制，吊销旧令牌并暂停在途运行',async t=>{
  const f=await setup(t)
  const exp=(ms=3600000)=>new Date(Date.now()+ms).toISOString()
  const dev=await f.newUser('rotate.dev','轮换研发','dev')
  const other=await f.newUser('rotate.other','无关成员','member')
  const issued=(await f.call(f.base+'/agents',{name:'可轮换端',capabilities:['maintain'],expiresAt:exp()},dev,200)).json
  const oldAuth={authorization:'Bearer '+issued.token}
  const item=await f.add('轮换保归属')
  await f.act('automation.itemPolicy',{kind:'maintenance',id:item.id,revision:0,agentIds:[issued.agent.id]})
  const op=randomUUID()
  const claimed=await f.act('automation.next',{},oldAuth,200,op)
  assert.equal(claimed.run.agentId,issued.agent.id)

  // Unauthorized user cannot rotate; dev cannot escalate capabilities during rotate.
  await f.call(f.base+'/agents/'+issued.agent.id+'/rotate',{expiresAt:exp()},other,403)
  await f.call(f.base+'/agents/'+issued.agent.id+'/rotate',{expiresAt:exp(),capabilities:['verify']},dev,403)

  const rotated=(await f.call(f.base+'/agents/'+issued.agent.id+'/rotate',{expiresAt:exp(),capabilities:['maintain','read']},dev,200)).json
  assert.equal(rotated.agent.id,issued.agent.id)
  assert.equal(rotated.agent.name,'可轮换端')
  assert.ok(rotated.agent.rotatedAt)
  assert.notEqual(rotated.token,issued.token)
  await f.call(f.base,undefined,oldAuth,401)
  const newAuth={authorization:'Bearer '+rotated.token}
  await f.call(f.base+'/operations/'+op,undefined,newAuth,403)
  const after=(await f.view()).data
  assert.equal(after.runs[0].state,'已暂停')
  assert.deepEqual(after.itemPolicies[0].agentIds,[issued.agent.id])
  assert.equal(after.maintenance[0].owner,'可轮换端')

  // Expired (non-revoked) agent can also be rotated in place; revoked agent cannot (409).
  const shortLived=(await f.call(f.base+'/agents',{name:'短期端',capabilities:['read'],expiresAt:exp(1200)},dev,200)).json
  await new Promise(r=>setTimeout(r,1400))
  await f.call(f.base,undefined,{authorization:'Bearer '+shortLived.token},401)
  const renewed=(await f.call(f.base+'/agents/'+shortLived.agent.id+'/rotate',{expiresAt:exp()},dev,200)).json
  await f.call(f.base,undefined,{authorization:'Bearer '+renewed.token},200)
  await f.call(f.base+'/agents/'+shortLived.agent.id,undefined,dev,200,'DELETE')
  const revokedErr=await f.call(f.base+'/agents/'+shortLived.agent.id+'/rotate',{expiresAt:exp()},dev,409)
  assert.equal(revokedErr.json.code,'AGENT_REVOKED')
})

test('PG · 自定义研发测试可执行生命周期管理、无委托 PM 不能删他人 Skill 授权、心跳解耦不推高修订',async t=>{
  const f=await setup(t)
  const makeCustom=async(username,name,base,permissions)=>{
    const pw=randomUUID()
    const prof=await f.admin({action:'profile',name:'定制 '+username,base,permissions})
    const u=await f.admin({action:'create',username,password:pw,name})
    await f.admin({action:'access',projectId:f.project,id:u.id,previous:null,next:{role:base,profileId:prof.id,profileRevision:1}})
    return await f.login(username,pw)
  }
  const cDev=await makeCustom('custom.dev','定制研发','dev',['develop'])
  const cQa=await makeCustom('custom.qa','定制测试','qa',['verify'])
  const strippedPm=await makeCustom('custom.stripped','无委托产品','pm',['discuss'])

  // Custom dev can create maintenance, pause, takeover, requeue without delegate.
  const mt=await f.act('automation.maintenance',{source:'定制',key:'cdev',title:'定制研发维护'},cDev)
  const maintainer=await f.issue('维护执行端')
  const claim=await f.act('automation.next',{},maintainer)
  assert.equal(claim.item.id,mt.id)
  const paused=await f.act('automation.pause',{...ref(claim.run),reason:'定制研发暂停'},cDev)
  const taken=await f.act('automation.takeover',{...ref(paused),...handover},cDev)
  await f.act('automation.requeue',{...ref(taken),...handover},cDev)

  // Custom qa can pause and takeover a verify run without delegate.
  const v=await f.act('version.create',{name:'2.0',date:'2031-05-01'})
  const req=await f.act('requirement.create',{title:'定制测试验证',version:v.name,ends:['后端']})
  const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'后端实现',end:'后端'})
  await f.act('task.claim',ref(task),cDev)
  const delivered=await f.act('task.deliver',{...ref((await f.view()).data.requirements[0].tasks[0]),code:'c1',build:'b1',evidence:'自测通过'},cDev)
  const verifier=await f.grant('验证执行端',['verify'])
  const vClaim=await f.act('automation.claim',{kind:'task',...ref(delivered)},verifier.headers)
  const vPaused=await f.act('automation.pause',{...ref(vClaim.run),reason:'定制测试暂停'},cQa)
  await f.act('automation.takeover',{...ref(vPaused),...handover},cQa)

  // Stripped custom PM cannot revoke another agent's skill; active PM with delegate can.
  const skill=await f.act('skill.create',{name:'核对技能',slug:'audit-skill',type:'测试',scope:'项目',desc:'用于测试撤销权',permissions:['只读']})
  const install=await f.act('skill.grant',{...ref(skill),version:skill.version,permissions:skill.permissions,agentId:verifier.agent.id},f.pm)
  await f.command('skill.revoke',ref(install),strippedPm,403)
  await f.act('skill.revoke',ref(install),f.boss)

  // Heartbeat updates df_agent_presence without bumping df_project.revision or df_event.
  const revBefore=(await f.view()).revision
  const evBefore=(await f.db.query('SELECT count(*)::int AS n FROM df_event WHERE project_id=$1',[f.project])).rows[0].n
  const hbOp=randomUUID()
  const hb=await f.command('agent.heartbeat',{mode:'daemon'},verifier.headers,200,hbOp)
  assert.equal(hb.revision,revBefore)
  assert.equal(hb.result,null)
  assert.equal((await f.view()).revision,revBefore)
  const evAfter=(await f.db.query('SELECT count(*)::int AS n FROM df_event WHERE project_id=$1',[f.project])).rows[0].n
  assert.equal(evAfter,evBefore)
  const agentRow=(await f.view()).data.agents.find(a=>a.id===verifier.agent.id)
  assert.equal(agentRow.clientMode,'daemon')
  assert.ok(agentRow.lastSeen)
  const receipt=(await f.call(f.base+'/operations/'+hbOp,undefined,verifier.headers,200)).json
  assert.equal(receipt.revision,revBefore)
  assert.equal(receipt.result,null)
})

test('PG · 本人签发的验证端不能绕过独立验证，项目记忆受暂停约束且支持多端需求部分端筛选',async t=>{
  const f=await setup(t)
  const v=await f.act('version.create',{name:'3.0',date:'2031-06-01'})
  const req=await f.act('requirement.create',{title:'多端导出记忆',version:v.name,ends:['前端','后端']})
  const back=await f.act('task.create',{req:req.id,revision:req.revision,title:'后端列过滤',end:'后端'})
  const front=await f.act('task.create',{req:req.id,revision:(await f.view()).data.requirements[0].revision,title:'前端列排序',end:'前端'})
  // Distinct agents issued by one PM can still verify each other.
  const pmDev=await f.grant('PM开发端',['develop'])
  const pmVerify=await f.grant('PM验证端',['verify'])
  const dClaim=await f.act('automation.claim',{kind:'task',...ref(back)},pmDev.headers)
  await f.act('automation.execute',{...ticket(dClaim),command:'task.deliver',payload:{...ref(dClaim.item),code:'bc1',build:'bb1',evidence:'后端过滤完成'}},pmDev.headers)
  const vClaim=await f.act('automation.claim',{kind:'task',...ref((await f.view()).data.requirements[0].tasks[0])},pmVerify.headers)
  await f.act('automation.execute',{...ticket(vClaim),command:'task.verify',payload:{...ref(vClaim.item),round:1,build:'bb1',pass:true,evidence:'独立端通过'}},pmVerify.headers)

  // Multi-end requirement narrowed to ends=['后端'] exposes the in-scope backend task in projectMemory without leaking frontend task.
  const reader=(await f.call(f.base+'/agents',{name:'记忆读取端',capabilities:['read'],memory:true,expiresAt:new Date(Date.now()+3600000).toISOString()},f.pm,200)).json
  const readerAuth={authorization:'Bearer '+reader.token}
  await f.act('automation.policy',{id:'default',mode:'auto',revision:1,ends:['后端']})
  const mem=await f.act('memory.search',{query:''},readerAuth)
  assert.ok(mem.items.some(i=>i.id===back.id && i.category==='交付与验证'))
  assert.ok(!JSON.stringify(mem).includes(front.title))
  // Project pause blocks memory.search.
  await f.act('automation.policy',{id:'default',mode:'auto',revision:2,ends:['后端'],paused:true})
  await f.command('memory.search',{query:''},readerAuth,403)
})
