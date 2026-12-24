import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {ref} from './fixture.mjs'
import {session,web} from '../src/work/workspace.fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:true})
const local={timeout:120000,skip:process.env.DEVFLOW_DATABASE_URL?'仅在 DevFlow 私有套接字上验证':false}
test('工作范围按职责和对象授权，求助只能选择有权接续的成员',local,async t=>{
  const f=await session(t)
  const planner={username:'scope.pm',password:randomUUID()}
  const actor=(await f.call(f.base+'/members',{...planner,name:'负责协调',role:'pm'},f.pm)).json
  const pm=await f.login(planner.username,planner.password)
  const assign=async (permissions,previous)=>{
    const {json:profile}=await f.call('/admin',{action:'profile',base:'pm',name:'权限'+permissions.join(''),permissions},f.pm)
    const next={role:'pm',profileId:profile.id,profileRevision:1}
    await f.call('/admin',{action:'access',id:actor.id,projectId:f.project,previous,next},f.pm)
    return next
  }
  const plan=await assign(['plan'],{role:'pm',profileId:null})
  const owner={username:'scope.dev',password:randomUUID()}
  await f.call(f.base+'/members',{...owner,name:'主要研发',role:'dev'},f.pm)
  const dev=await f.login(owner.username,owner.password)
  const agent=await f.grant('仅接开发单',['develop'])
  const version=(await f.act('version.create',{name:'2.8.0',date:'2031-01-12'})).name
  const r=await f.act('requirement.create',{title:'统一数据列',version})
  const create=async title=>f.act('task.create',{title,req:r.id,revision:(await f.view()).data.requirements[0].revision,end:'后端',owner:'主要研发',resources:['接口/导出']},pm)
  const a=await create('接口改名'),b=await create('更新契约')
  const change={...ref(a),worktree:'scope-api',reason:'缩小修改范围'}
  const updated=await f.act('task.resources',change,pm)
  assert.equal(updated.worktree,'scope-api')
  const negotiated=await f.act('task.negotiate',{...ref(updated),peer:b.id,peerRevision:b.revision,state:'协商中',reason:'接口字段对齐'},pm)
  assert.equal(negotiated.negotiations.length,1)
  const assist={...ref(negotiated),reason:'需要确认字段'}
  const before=(await f.view()).revision
  await f.command('task.assist',{...assist,helper:agent.agent.name},dev,400)
  await f.command('task.assist',{...assist,helper:actor.name},dev,400)
  assert.equal((await f.view()).revision,before)
  const open=await web(t),page=await open(f,'detail/'+a.id,planner),dialog=page.getByRole('dialog')
  await button(dialog,'更新工作范围').waitFor()
  await button(dialog,'协商范围 · '+b.id).waitFor()
  await assign(['discuss'],plan)
  await page.reload()
  await dialog.waitFor()
  assert.equal(await button(dialog,'更新工作范围').count(),0)
  assert.equal((await f.command('task.resources',{...change,...ref(negotiated)},pm,403)).code,'ROLE_PERMISSION')
  const p=await open(f,'detail/'+a.id,owner),sheet=p.getByRole('dialog')
  await button(sheet,'请求协助').click()
  await sheet.getByRole('combobox',{name:'协作人'}).click()
  await p.getByRole('option',{name:actor.name,exact:true}).waitFor()
  assert.equal(await p.getByRole('option',{name:agent.agent.name,exact:true}).count(),0)
  const waiting=await f.act('task.assist',{...assist,helper:actor.name},dev)
  assert.equal(waiting.state,'待协助')
  assert.equal((await f.act('task.resume',ref(waiting),pm)).state,'进行中')
})
