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
