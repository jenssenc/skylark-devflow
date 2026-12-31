import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve,join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {web,session} from '../work/workspace.fixture.mjs'

const capture=(scope,name)=>process.env.DF_NOTIFY_CAPTURE_DIR&&scope.screenshot({path:join(process.env.DF_NOTIFY_CAPTURE_DIR,name+'.png'),animations:'disabled'})
const inspect=async page=>{
  await page.getByRole('button',{name:'查看授权',exact:true}).click()
  const box=page.getByRole('dialog',{name:'Agent 授权'})
  await box.waitFor()
  return box
}

test('授权 · 收件连接可独立核对，心跳、查询失败、真实 MCP 和 CLI、撤权及旁观者',{timeout:100000,skip:!!process.env.DEVFLOW_DATABASE_URL},async t=>{
  const app=await session(t),open=await web(t)
  const qa={username:'listener-test',name:'收件旁观人',role:'qa',password:randomUUID()}
  await app.call(app.base+'/members',qa,app.pm)
  const {agent,token,headers}=await app.grant('名单核对助手',['read'])
  const env={DEVFLOW_URL:app.url,DEVFLOW_PROJECT:app.project,DEVFLOW_TOKEN:token}
  await app.act('agent.heartbeat',{mode:'daemon'},headers)
  const initial=await app.view()
  const page=await open(app,'agents')
  const path=app.base+'/agents/'+agent.id+'/listeners'
  await page.route('**'+path,r=>r.abort(),{times:1})
  const box=await inspect(page)
  await box.getByText(/暂时无法核对/).waitFor()
  await box.getByRole('button',{name:'重新检查'}).click()
  const waiting=box.getByText('当前服务未检测到监听')
  await waiting.waitFor()
  await box.getByText('常驻',{exact:true}).waitFor()
  const client=new Client({name:'listener-check',version:'1.0.0'})
  let cli,closed
  try{
    await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('connector/mcp.ts')],env,stderr:'pipe'}))
    await client.subscribeResource({uri:'devflow://inbox'})
    cli=spawn(process.execPath,[resolve('connector/cli.ts'),'listen'],{env,stdio:['ignore','pipe','pipe']})
    closed=once(cli,'close')
    await box.getByText('MCP 订阅 1 · CLI 监听 1',{exact:true}).waitFor({timeout:18500})
    assert.ok(!(await box.innerText()).includes(token))
    await capture(box,'grant-listeners')
    await page.setViewportSize({width:390,height:844})
    await capture(box,'grant-listeners-mobile')
    assert.ok(await box.locator('.ex-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    const observer=await open(app,'agents',qa)
    let requests=0
    observer.on('request',request=>{if(request.url().endsWith('/listeners'))requests++})
    const other=await inspect(observer)
    assert.equal(await other.getByText('实时收件').count(),0)
    assert.equal(requests,0)
    await observer.close();await page.bringToFront()
    await client.unsubscribeResource({uri:'devflow://inbox'})
    await box.getByText('CLI 监听 1',{exact:true}).waitFor()
    cli.kill('SIGTERM');await closed
    await waiting.waitFor()
    assert.equal((await app.view()).revision,initial.revision)
    await app.call(app.base+'/agents/'+agent.id,undefined,app.pm,200,'DELETE')
    await box.getByText('授权不可用',{exact:true}).waitFor()
    assert.equal(await waiting.count(),0)
  }finally{
    if(cli&&cli.exitCode===null&&!cli.signalCode)cli.kill('SIGKILL')
    await closed
    await client.close()
  }
})
