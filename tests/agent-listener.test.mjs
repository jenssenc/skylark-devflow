import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createApi } from '../server/api.ts'
import { fixture, ref } from './fixture.mjs'

const local={timeout:30_000,skip:!!process.env.DEVFLOW_DATABASE_URL}
const resource={uri:'devflow://inbox'}
const expiry=(ms=3600000)=>new Date(Date.now()+ms).toISOString()
const env=(app,token)=>({DEVFLOW_URL:app.url,DEVFLOW_PROJECT:app.project,DEVFLOW_TOKEN:token})

async function setup(t){
  const app=await fixture(t)
  const {rows:[{schema}]}=await app.db.query('SELECT current_schema() AS schema')
  assert.match(schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic(schema)
  const issuer=await app.newUser('issuer.dev','签发人','dev')
  const {token,agent}=(await app.call(app.base+'/agents',{name:'研发收件',capabilities:['develop'],expiresAt:expiry()},issuer)).json
  const path=app.base+'/agents/'+agent.id
  const count=async (headers=app.pm)=>{
    const {json,headers:response}=await app.call(path+'/listeners',undefined,headers)
    assert.match(response.get('cache-control'),/no-store/)
    assert.deepEqual(Object.keys(json).sort(),['agentId','cli','mcp'])
    assert.equal(json.agentId,agent.id)
    return [json.mcp,json.cli]
  }
  async function wait(mcp,cli){
    const end=Date.now()+6000
    while(Date.now()<end){
      const [a,b]=await count()
      if(a===mcp&&b===cli)return
      await sleep(50)
    }
    assert.deepEqual(await count(),[mcp,cli])
  }
  return {...app,issuer,agent,path,token,count,wait}
}

async function connect(t,app){
  const client=new Client({name:'listener-test',version:'1.0.0'})
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve('connector/mcp.ts')],env:env(app,app.token),stderr:'ignore'})
  t.after(()=>client.close())
  await client.connect(transport)
  return client
}

function cli(t,app,token=app.token){
  const child=spawn(process.execPath,[resolve('connector/cli.ts'),'listen'],{env:env(app,token),stdio:'ignore'})
  const closed=once(child,'close')
  t.after(async()=>{
    if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL')
    await closed
  })
  return {child,closed}
}

test('PG · 监听数只统计当前服务的显式订阅，重复订阅、普通流、心跳、单次收件不重复计入',local,async t=>{
  const f=await setup(t)
  const headers={authorization:'Bearer '+f.token}
  const controller=new AbortController()
  t.after(()=>controller.abort())
  const normal=await fetch(f.url+'/api'+f.base+'/events',{headers,signal:controller.signal})
  assert.equal(normal.status,200)
  await f.command('agent.heartbeat',{mode:'daemon'},headers)
  const [first,second]=await Promise.all([connect(t,f),connect(t,f)])
  const initial=await f.view()
  const calls=async()=> (await f.db.query('SELECT count(*)::int AS n FROM df_operation')).rows[0].n
  const before=await calls()
  await first.readResource(resource)
  assert.ok(!(await second.callTool({name:'get_inbox',arguments:{}})).isError)
  assert.deepEqual(await f.count(),[0,0])
  const one=cli(t,f), two=cli(t,f)
  await Promise.all([first.subscribeResource(resource),first.subscribeResource(resource),second.subscribeResource(resource)])
  await f.wait(2,2)
  assert.deepEqual(await f.count(f.issuer),[2,2])
  const separate=createApi(f.db)
  try {
    const remote=await separate.inject({url:'/api'+f.path+'/listeners',headers:f.pm})
    assert.equal(remote.statusCode,200)
    assert.deepEqual(remote.json(),{agentId:f.agent.id,mcp:0,cli:0})
  } finally {await separate.close()}
  await first.unsubscribeResource(resource)
  one.child.kill('SIGTERM')
  assert.deepEqual(await one.closed,[0,null])
  await f.wait(1,1)
  await second.close()
  two.child.kill('SIGINT')
  assert.deepEqual(await two.closed,[0,null])
  await f.wait(0,0)
  assert.equal(await calls(),before)
  assert.deepEqual(await f.view(),initial)
})

test('PG · 监听状态核对项目、真人、委托资格与签发者，只读查询不可跨项目',local,async t=>{
  const f=await setup(t)
  const path=f.path+'/listeners'
  const manager=await f.newUser('listener.manager','负责人','pm')
  const member=await f.newUser('listener.member','普通成员','member')
  const second=await f.grant('另一端',['read'])
  const client=await connect(t,f)
  await client.subscribeResource(resource)
  await f.wait(1,0)
  assert.deepEqual(await f.count(manager),[1,0])
  assert.deepEqual(await f.count(f.issuer),[1,0])
  const otherPath=f.base+'/agents/'+second.agent.id+'/listeners'
  assert.deepEqual((await f.call(otherPath,undefined,f.pm)).json,{agentId:second.agent.id,mcp:0,cli:0})
  await f.call(otherPath,undefined,f.issuer,403)
  await f.call(path,undefined,{},401)
  await f.call(path,undefined,{authorization:'Bearer '+f.token},403)
  await f.call(path,undefined,second.headers,403)
  await f.call(path,undefined,member,403)
  await f.call(path.replace(f.project,f.projects[0].id),undefined,f.pm,404)
  await f.call(path.replace(f.agent.id,randomUUID()),undefined,f.pm,404)
  await f.call(f.base+'/events',undefined,{...member,'X-DevFlow-Inbox':'cli'},403)
  await f.call(f.base+'/events',undefined,{...second.headers,'X-DevFlow-Inbox':'bogus'},400)
  const {id}=(await f.view(manager)).user
  const profile=(await f.call('/admin',{action:'profile',name:'无授权管理资格',base:'pm',permissions:['request']},f.pm)).json
  await f.call('/admin',{action:'access',projectId:f.project,id,previous:{role:'pm',profileId:null},
    next:{role:'pm',profileId:profile.id,profileRevision:1}},f.pm)
  await f.call(path,undefined,manager,403)
})

test('PG · 暂停、轮换、撤销后即时排除旧连接，按新委托人和新会话重新计数',local,async t=>{
  const f=await setup(t)
  const before=cli(t,f)
  await f.wait(0,1)
  const paused=await f.act('automation.policy',{id:'default',revision:0,mode:'mixed',paused:true})
  assert.deepEqual(await f.count(),[0,0])
  assert.deepEqual(await before.closed,[0,null])
  await f.act('automation.policy',{...ref(paused),mode:'mixed',paused:false})
  assert.deepEqual(await f.count(),[0,0])
  const old=cli(t,f)
  await f.wait(0,1)
  const rotated=(await f.call(f.path+'/rotate',{expiresAt:expiry()},f.pm)).json
  assert.deepEqual(await f.count(),[0,0])
  await f.call(f.path+'/listeners',undefined,f.issuer,403)
  const current=cli(t,f,rotated.token)
  await f.wait(0,1)
  assert.deepEqual(await old.closed,[1,null])
  await f.call(f.path,undefined,f.pm,200,'DELETE')
  assert.deepEqual(await f.count(),[0,0])
  assert.deepEqual(await current.closed,[1,null])
})

test('PG · 过期会话在下一次事件检查前也不能计入，失效后无新订阅',local,async t=>{
  const f=await setup(t)
  const client=await connect(t,f)
  await client.subscribeResource(resource)
  await f.wait(1,0)
  // Shorten the test session after the MCP connection is live. The grant
  // itself stays valid, so a grant-only status check would still count it.
  await f.db.query("UPDATE df_session SET expires_at=clock_timestamp() + interval '100 milliseconds' WHERE principal_id=$1",[f.agent.id])
  await sleep(150)
  assert.deepEqual(await f.count(),[0,0])
  await assert.rejects(client.subscribeResource(resource),error=>error.data.status===401)
  const expiresAt=expiry(1600)
  const {token}=(await f.call(f.path+'/rotate',{expiresAt},f.issuer)).json
  const response=await fetch(f.url+'/api'+f.base+'/events',{headers:{authorization:'Bearer '+token,'X-DevFlow-Inbox':'cli'},signal:AbortSignal.timeout(7500)})
  assert.equal(response.status,200)
  assert.deepEqual(await f.count(),[0,1])
  await sleep(Math.max(0,Date.parse(expiresAt)-Date.now()+80))
  assert.deepEqual(await f.count(),[0,0])
  assert.match(await response.text(),/^data: /)
})
