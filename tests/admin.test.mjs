import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture} from './fixture.mjs'
import {migrate} from '../server/db.ts'
import {createApi} from '../server/api.ts'

async function setup(t){
  const f=await fixture(t)
  const admin=async(body,status=200,headers=f.pm)=>(await f.call('/admin',body,headers,status)).json
  const create=async(username,name)=>{
    const password=randomUUID()
    const {id}=await admin({action:'create',username,password,name})
    const headers=await f.login(username,password)
    return {id,headers,username,password,name}
  }
  const grant=(id,next,previous=null,projectId=f.project,status=200)=>admin({action:'access',id,projectId,next,previous},status)
  const change=(id,change,revision=1,status=200)=>admin({action:'account',id,change,revision},status)
  return {...f,admin,create,grant,change}
}
const builtIn=role=>({role,profileId:null})
const custom=(role,id,revision=1)=>({role,profileId:id,profileRevision:revision})
const profile=(base,permissions,name='协作员')=>({action:'profile',name,base,permissions})

test('平台账号 · 项目管理员不能查全站，平台授权不附带新项目内容权限',async t=>{
  const {call,admin,create,change,grant,login,pm,view,project,db}=await setup(t)
  const u=await create('project.manager','项目负责人')
  const {user,projects}=(await call('/session',undefined,u.headers)).json
  assert.equal(user.platformAdmin,false);assert.equal(projects.length,0)
  const extra=(await call('/projects',{name:'单独项目',prefix:'UX'},u.headers)).json
  await admin(undefined,403,u.headers)
  await admin({action:'account',id:u.id,revision:1,change:'promote'},403,u.headers)
  await call('/projects/'+extra.id,undefined,pm,404)
  await change(u.id,'disable',1,409)
  await grant(u.id,builtIn('admin'))
  await admin(undefined,403,u.headers)
  const v=await create('peer','第二位管理员')
  await grant(v.id,builtIn('admin'),null,extra.id)
  await change(u.id,'promote');await call('/session',undefined,u.headers,401)
  const elevated=await login(u.username,u.password)
  const dir=await admin(undefined,200,elevated)
  assert.equal(dir.users.length,3);assert.equal(dir.projects.length,3)
  assert.ok(dir.memberships.some(i=>i.projectId===project&&i.userId===u.id&&i.role==='admin'))
  assert.doesNotMatch(JSON.stringify(dir),/password|digest|token|password_hash/i)
  await change(u.id,'demote',2);await admin(undefined,401,elevated)
  await change((await view()).user.id,'disable',1,403)
  const current=await login(u.username,u.password)
  await change(u.id,'signout',3);await call('/session',undefined,current,401)
  await change(u.id,'disable',3,409)
  await change(u.id,'disable',4);await call('/login',{username:u.username,password:u.password},{},401)
  assert.equal((await view()).data.members.find(m=>m.id===u.id).disabled,true)
  await change(u.id,'enable',5);assert.ok(await login(u.username,u.password))
  await migrate(db);assert.equal((await admin()).users.filter(u=>u.platformAdmin).length,1)
  assert.equal((await admin()).events.filter(e=>e.action==='停用账号').length,1)
})

test('自定义角色 · 权限在同一会话及两个项目中同步，收回委托使旧回执、重试及执行端失效',async t=>{
  const {call,admin,create,grant,pm,view,project,projects,base,command,db}=await setup(t)
  const u=await create('lead','项目产品负责人')
  const alt=projects.find(p=>p.id!==project).id
  const def=profile('pm',['delegate','request','discuss'])
  const {id}=await admin(def),role=custom('pm',id)
  for(const pid of [project,alt])await grant(u.id,role,null,pid)
  await grant(u.id,builtIn('admin'),null,project,409)
  await call(base+'/access',{id:u.id,action:'role',previous:'pm',role:'dev'},pm,403)
  const h=u.headers
  const old={source:'本机服务',key:'检查',title:'核实会话'}
  await command('automation.maintenance',old,h,200,'before-revoke')
  const historical=base+'/operations/before-revoke'
  await call(historical,undefined,h)
  const {token}=(await call(base+'/agents',{name:'接入执行端',capabilities:['develop'],expiresAt:new Date(Date.now()+3600000).toISOString()},h)).json
  const bearer={authorization:'Bearer '+token}
  await call(base,undefined,bearer);await admin(undefined,403,bearer)
  const edited={...def,id,revision:1,name:'仅讨论',permissions:['discuss']}
  await admin(edited);await admin(edited,409)
  for(const pid of [project,alt]){
    const s=(await call('/projects/'+pid,undefined,h)).json
    assert.equal(s.user.profileName,'仅讨论');assert.deepEqual(s.user.permissions,['discuss'])
    assert.deepEqual(s.data.members.find(m=>m.id===u.id).permissions,['discuss'])
  }
  await call(historical,undefined,h,403);await call(base,undefined,bearer,401)
  await command('automation.maintenance',old,h,403,'before-revoke')
  await command('requirement.create',{title:'无授权不可写入'},h,403)
  const req=(await command('requirement.create',{title:'待讨论'})).result
  await command('requirement.comment',{id:req.id,revision:req.revision,body:'可按新权限讨论'},h)
  assert.equal((await view()).data.maintenance.length,1)
  await admin({action:'deleteProfile',id,revision:2},409)
  for(const pid of [project,alt])await grant(u.id,builtIn('pm'),custom('pm',id,2),pid)
  await admin({action:'deleteProfile',id,revision:2})
  await call(historical,undefined,h,403)
  await command('automation.maintenance',old,h,403,'before-revoke')
  assert.equal((await db.query("SELECT count(*)::int AS n FROM df_event WHERE command='automation.maintenance'")).rows[0].n,1)
})

test('项目授权 · 角色不得越过基础职责，撤权重新加入不会复活旧回执',async t=>{
  const {admin,call,change,create,grant,command,base,pm,view}=await setup(t)
  await admin(profile('member',['delegate']),400);await admin(profile('member',['request','request']),400)
  await admin(profile('member',[],'平台管理员'),400)
  await admin(profile('member',[],'同名角色'))
  const duplicate=await admin(profile('member',[],'同名角色'),409)
  assert.equal(duplicate.code,'ROLE_NAME_TAKEN')
  const {id}=await admin(profile('member',[]))
  const u=await create('watcher','查阅人')
  await grant(u.id,custom('dev',id),null,undefined,400)
  await grant(u.id,custom('member',id))
  const h=u.headers
  assert.equal((await view(h)).user.role,'member')
  for(const type of ['requirement.create','proposal.create','bug.create','skill.install','version.create','automation.policy']){
    assert.equal((await command(type,{},h,403)).code,'ROLE_PERMISSION')
  }
  await grant(u.id,builtIn('pm'),custom('member',id))
  const input={name:'9.1',date:'2030-01-02'}
  await command('version.create',input,h,200,'once')
  await call(base+'/access',{id:u.id,action:'remove',previous:'pm'},pm)
  await call(base,undefined,h,404)
  await call(base+'/access',{action:'link',name:u.name,username:u.username,role:'member'},pm)
  await call(base+'/operations/once',undefined,h,403)
  await command('version.create',input,h,403,'once')
  await change(u.id,'disable');await call('/session',undefined,h,401)
  assert.equal((await view()).data.versions.length,1)
})

test('平台授权 · 同一用户并发调整只接受一版，项目间委托各自独立',async t=>{
  const {create,admin,grant,call,pm:root,url,view,projects,project,base,change}=await setup(t)
  const u=await create('operator','协作管理员')
  const other=projects.find(p=>p.id!==project).id
  const result=await Promise.all(['qa','dev'].map(async role=>{
    const req={action:'access',id:u.id,projectId:project,next:builtIn(role),previous:null}
    const f=await fetch(url+'/api/admin',{method:'POST',headers:{...root,'Content-Type':'application/json'},body:JSON.stringify(req)})
    await f.json()
    return f.status
  }))
  assert.deepEqual(result.sort(),[200,409])
  const fresh=await view(u.headers)
  await grant(u.id,builtIn('pm'),builtIn(fresh.user.role))
  await grant(u.id,builtIn('pm'),null,other)
  const grantAgent=async path=>{
    const {token}=(await call(path+'/agents',{name:'测试接入端',capabilities:['develop'],expiresAt:new Date(Date.now()+3600000).toISOString()},u.headers)).json
    return {authorization:'Bearer '+token}
  }
  const alt='/projects/'+other,first=await grantAgent(base),second=await grantAgent(alt)
  await grant(u.id,builtIn('member'),builtIn('pm'))
  await call(base,undefined,first,401);await call(alt,undefined,second)
  await change(u.id,'disable');await call(alt,undefined,second,401)
  assert.equal((await admin()).memberships.filter(m=>m.userId===u.id).length,2)
})

test('团队入口 · 只读当前工作区会话，免密登录和设计资源不可用',async t=>{
  const {db,pm}=await fixture(t)
  const api=createApi(db,{team:true,client:process.cwd()+'/dist/client/'})
  t.after(()=>api.close())
  for(const [url,code] of [['/api/session',401],['/design/index.html',404],['/api/portfolio',404]]){
    assert.equal((await api.inject({url,headers:pm})).statusCode,code)
  }
  assert.deepEqual((await api.inject({url:'/api/bootstrap'})).json(),{localDemo:false})
  assert.equal((await api.inject({url:'/api/login',method:'POST',payload:{username:'demo',password:''}})).statusCode,401)
})

test('权限与阶段 · 提测、撤回验收、恢复等待分别校验，原操作重试不重复执行',async t=>{
  const {create,grant,admin,act,command,view,newUser}=await setup(t)
  const u=await create('coordinator','流程经办人')
  const ref=({id,revision})=>({id,revision})
  const req=async()=>(await view()).data.requirements[0]
  let before=null
  async function select(key){
    const {id}=await admin(profile('pm',[key],'允许 '+key))
    const next=custom('pm',id)
    await grant(u.id,next,before)
    before=next
  }
  const dev=await newUser('owner','实现人','dev'),qa=await newUser('checker','独立验证人','qa')
  await select('verify')
  const v=await act('version.create',{name:'1.1.1',date:'2030-12-01'})
  const r=await act('requirement.create',{title:'阶段权限',version:v.name})
  const task=await act('task.create',{req:r.id,revision:r.revision,title:'阶段权限',end:'服务端',owner:'实现人'})
  await act('task.deliver',{...ref(task),code:'rev1',evidence:'已核对'},dev)
  const submit={...ref(await req()),stage:'待测试'}
  const integrated=await act('requirement.move',submit,u.headers,200,'submit-once')
  assert.equal(integrated.stage,'待测试')
  assert.deepEqual(await act('requirement.move',submit,u.headers,200,'submit-once'),integrated)
  const paused=await act('requirement.move',{...ref(integrated),stage:'受阻',reason:'等待确认'})
  const resume={...ref(paused),stage:'待测试'}
  await command('requirement.move',resume,u.headers,403)
  await select('plan')
  const ready=await act('requirement.move',resume,u.headers)
  await act('task.verify',{...ref(ready.tasks[0]),pass:true,evidence:'核对通过'},qa)
  const accepted=await act('requirement.accept',ref(await req()))
  const withdraw={...ref(accepted),stage:'待测试',reason:'重新验证'}
  await command('requirement.move',withdraw,u.headers,403)
  await select('accept')
  const result=await act('requirement.move',withdraw,u.headers)
  assert.equal(result.stage,'待测试');assert.equal(result.acceptance,undefined)
})
