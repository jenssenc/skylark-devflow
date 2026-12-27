import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {delegatableCapabilities,permitsDuty} from '../src/roles.ts'
import {hasWhPermission} from '../server/wh/model.ts'
import {canRetest} from '../server/extra/bugs.ts'
import {canTest,canDevelop,queue} from '../src/work/model.ts'

const access=role=>({role,profileId:null})
const input=(name,capabilities)=>({name,capabilities,expiresAt:new Date(Date.now()+3600000).toISOString()})
test('成员多角色 · 新建、跨项目关联、实际签发、增减角色与并发保护',async t=>{
  const {base,pm,call,view,login,projects,project,act}=await fixture(t)
  const password=randomUUID(),username='multi.dev',name='兼任同事'
  const roles=['dev','qa']
  await call(base+'/members',{username,name,password,role:'dev',roles},pm)
  const auth=await login(username,password)
  const {user,data}=await view(auth)
  assert.deepEqual(user.roles.map(entry=>entry.role),roles)
  assert.equal(data.members.filter(person=>person.id===user.id).length,1)
  assert(canTest(user)&&canDevelop(user))
  assert(!canRetest({actor:user,data},{owner:name}))
  assert.deepEqual(delegatableCapabilities(user),['propose','plan','develop','verify','report','fix','maintain','read'])
  const issue=async(label,capabilities)=>(await call(base+'/agents',input(label,capabilities),auth)).json
  const dual=await issue('兼任助手',['develop','verify'])
  const single=await issue('研发助手',['develop'])
  const header=agent=>({authorization:'Bearer '+agent.token})
  await call(base+'/agents',input('不能排期',['schedule']),auth,403)
  const change=(previousRoles,next,status=200)=>call(base+'/access',{action:'role',id:user.id,previous:previousRoles[0],previousRoles,role:next[0],roles:next},pm,status)
  await change(roles,['dev','dev'],400)
  await change(roles,['dev','admin'],400)
  await call(base+'/access',{action:'role',id:user.id,previous:'dev',role:'pm'},pm,409)
  await call(base+'/access',{action:'remove',id:user.id,previous:'dev'},pm,409)
  await change(roles,['dev','qa','release'])
  await act('version.create',{name:'2.0',date:'2030-01-01'},auth)
  assert.deepEqual((await view(header(dual))).user.capabilities,['develop','verify'])
  await change(roles,['dev'],409)
  await change(['dev','qa','release'],['dev'])
  await call(base,undefined,header(dual),401)
  assert.deepEqual((await view(header(single))).user.capabilities,['develop'])
  const other='/projects/'+projects.find(row=>row.id!==project).id
  await call(other+'/access',{action:'link',username,name,role:'qa',roles:['qa','pm']},pm)
  const second=(await call(other,undefined,auth)).json.user
  assert(hasWhPermission(second,'wh_detail'))
  assert(!hasWhPermission((await view(auth)).user,'wh_detail'))
  await call(other+'/access',{action:'remove',id:user.id,previous:'qa',previousRoles:['qa','pm']},pm)
  await call(other,undefined,auth,404)
  assert.equal((await view(auth)).user.role,'dev')
})

test('平台多角色 · 自定义模板只合并授权范围，副角色修改、回执与末位管理员保护',async t=>{
  const {project,pm,call,login,view,base,command}=await fixture(t)
  const admin=async(body,status=200)=>(await call('/admin',body,pm,status)).json
  const createProfile=async(name,base,permissions)=>admin({action:'profile',name,base,permissions})
  const {id:tester}=await createProfile('只做验证','qa',['verify'])
  const {id:planner}=await createProfile('审阅产品','pm',['decide','wh_summary'])
  const username='multi.test',password=randomUUID()
  const {id}=await admin({action:'create',username,name:'多角色',password})
  const auth=await login(username,password)
  const change=(previous,next,status)=>admin({action:'access',id,projectId:project,previous,next},status)
  const roles=[access('dev'),{role:'qa',profileId:tester,profileRevision:1},{role:'pm',profileId:planner,profileRevision:1}]
  await change(null,roles)
  const current=async()=>(await view(auth)).user
  assert(permitsDuty(await current(),'decide','pm'))
  assert(hasWhPermission(await current(),'wh_summary'))
  assert(!hasWhPermission(await current(),'wh_detail'))
  for(const capability of ['request','schedule','accept'])await call(base+'/agents',input('越权助手',[capability]),auth,403)
  await command('version.create',{name:'1.0',date:'2030-01-02'},auth,403)
  await command('requirement.create',{title:'不能借研发权限加急',urgent:true},auth,403)
  await command('requirement.create',{title:'不能借研发权限排期',version:'1.0'},auth,403)
  await call(base+'/access',{action:'role',id,role:'pm',previous:'dev'},pm,403)
  await admin({action:'deleteProfile',id:tester,revision:1},409)
  const {token}=(await call(base+'/agents',input('复核助手',['verify']),auth)).json
  await command('requirement.create',{title:'权限调整前'},auth,200,'earlier')
  await admin({action:'profile',id:tester,name:'测试观察员',base:'qa',permissions:[],revision:1})
  await call(base+'/operations/earlier',undefined,auth,403)
  await call(base,undefined,{authorization:'Bearer '+token},401)
  assert(!delegatableCapabilities(await current()).includes('verify'))
  assert(!canTest(await current()))
  assert(canDevelop(await current()))
  await change(roles,[access('dev')],409)
  const directory=(await call('/admin',undefined,pm)).json
  const grants=directory.memberships.find(entry=>entry.userId===id).roles
  assert.equal(grants[1].profileRevision,2)
  await change([roles[0],{...roles[1],profileRevision:2},roles[2]],[access('qa'),access('admin')])
  assert.equal((await current()).role,'admin')
  await admin({action:'deleteProfile',id:tester,revision:2})
  const other=(await call('/projects',{name:'独立项目',prefix:'MULTI'},auth)).json
  await admin({action:'access',id,projectId:other.id,previous:access('admin'),next:[access('qa'),access('admin')]})
  const error=await admin({action:'access',id,projectId:other.id,previous:[access('admin'),access('qa')],next:access('qa')},409)
  assert.equal(error.code,'LAST_ADMIN')
})

test('研发兼测试 · 可复核同事的交付，不能复核自己，角色顺序不影响结果',async t=>{
  const {pm,base,call,view,act,command,newUser}=await fixture(t)
  const developer=await newUser('dual-task','兼任开发','dev')
  const {user:{id}}=await view(developer)
  const change=(previousRoles,roles)=>call(base+'/access',{action:'role',id,previous:previousRoles[0],previousRoles,role:roles[0],roles},pm)
  await change(['dev'],['dev','qa'])
  const version=await act('version.create',{name:'1.3',date:'2030-01-01'})
  const deliver=async(title,actor)=>{
    const r=await act('requirement.create',{title,version:version.name,criteria:['显示正确']})
    const task=await act('task.create',{req:r.id,revision:r.revision,title,end:'前端'})
    const started=await act('task.claim',ref(task),actor)
    return act('task.deliver',{...ref(started),code:'columns-1',build:'columns-b1',evidence:'按顺序展示'},actor)
  }
  const own=await deliver('本人提交',developer)
  const check=task=>({...ref(task),pass:true,evidence:'复核通过'})
  await command('task.verify',check(own),developer,403)
  const other=await deliver('同事提交',pm)
  assert.equal((await act('task.verify',check(other),developer)).state,'已完成')
  await change(['dev','qa'],['qa','dev'])
  const {user}=await view(developer)
  assert(canTest(user)&&canDevelop(user))
  await command('task.verify',check(own),developer,403)
  const bug=await act('bug.create',{title:'筛选失效',desc:'仍可见全部',expect:'仅符合筛选项'})
  const claimed=await act('bug.claim',ref(bug),developer)
  const fixed=await act('bug.fix',{...ref(claimed),fix:'更新筛选',evidence:'按需展示',build:'fix-1',code:'fix-1'},developer)
  await command('bug.retest',{...ref(fixed),pass:true,verdict:'自测',round:1,build:'fix-1'},developer,403)
})

test('兼任时保留内置角色作为报告人复测和处理本人等待的权限',async t=>{
  const {pm,base,call,act,view,newUser}=await fixture(t)
  const reporter=await newUser('dual-report','发布同事','release')
  const {user:{id}}=await view(reporter)
  const bug=await act('bug.create',{title:'导出异常',desc:'导出隐藏列',expect:'只导出可见列'},reporter)
  const claimed=await act('bug.claim',ref(bug))
  const fixed=await act('bug.fix',{...ref(claimed),fix:'修正导出',evidence:'已排除',code:'fix-2',build:'fix-2'})
  await call(base+'/access',{action:'role',id,previous:'release',role:'release',roles:['release','member']},pm)
  const {data,user}=await view(reporter)
  assert(queue(data,user).some(row=>row.tab===8&&row.id===bug.id))
  const verified=await act('bug.retest',{...ref(fixed),pass:true,verdict:'已排除',round:1,build:'fix-2'},reporter)
  assert.equal(verified.state,'已关闭')
  const version=await act('version.create',{name:'1.1',date:'2030-01-01'})
  const r=await act('requirement.create',{title:'等发布同事确认',version:version.name})
  const held=await act('requirement.move',{...ref(r),stage:'待讨论',owner:user.name,reason:'核对发布时间'})
  const resumed=await act('requirement.move',{...ref(held),stage:r.stage},reporter)
  assert(!resumed.hold)
})
