import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { api, inboxSnapshot } from '../connector/api.ts'
import { fixture, ref, ticket as runRef } from './fixture.mjs'

const local={timeout:30_000,skip:!!process.env.DEVFLOW_DATABASE_URL}
const resource={uri:'devflow://inbox'}
const env=({url,project,token})=>({DEVFLOW_URL:url,DEVFLOW_PROJECT:project,DEVFLOW_TOKEN:token})
async function until(check){
  const end=Date.now()+7000
  while(!check() && Date.now()<end)await sleep(30)
  assert.ok(check(),'未在约定时间内收到通知或关闭连接')
}
async function open(t,config){
  const client=new Client({name:'inbox-test',version:'1.0.0'})
  const transport=new StdioClientTransport({command:process.execPath,args:[resolve('connector/mcp.ts')],env:env(config),stderr:'pipe'})
  let error=''
  transport.stderr.setEncoding('utf8').on('data',chunk=>{error+=chunk})
  t.after(async()=>{await client.close();assert.ok(!error.includes(config.token))})
  const notices=[]
  client.setNotificationHandler(ResourceUpdatedNotificationSchema,msg=>{notices.push(msg.params)})
  await client.connect(transport)
  const read=async()=>{
    const {contents:[value]}=await client.readResource(resource)
    assert.equal(value.uri,resource.uri)
    assert.equal(value.mimeType,'application/json')
    assert.ok(!value.text.includes(config.token))
    return JSON.parse(value.text)
  }
  const getInbox=async()=>{
    const result=await client.callTool({name:'get_inbox',arguments:{}})
    assert.ok(!result.isError)
    return JSON.parse(result.content[0].text)
  }
  return {client,read,getInbox,notices,get error(){return error}}
}
function cli(t,config){
  const child=spawn(process.execPath,[resolve('connector/cli.ts'),'listen'],{env:env(config),stdio:'pipe'})
  const closed=once(child,'close')
  const lines=[]
  let error=''
  child.stderr.setEncoding('utf8').on('data',chunk=>{error+=chunk})
  createInterface({input:child.stdout}).on('line',line=>lines.push(JSON.parse(line)))
  t.after(async()=>{
    if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL')
    await closed
    assert.ok(!(JSON.stringify(lines)+error).includes(config.token))
  })
  return {child,closed,lines,get error(){return error}}
}
async function project(t){
  const f=await fixture(t)
  const {rows:[{schema}]}=await f.db.query('select current_schema() as schema')
  assert.match(schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic(schema)
  const mine=await f.grant('研发助手',['develop'])
  const other=await f.grant('第二研发',['develop'])
  const version=await f.act('version.create',{name:'1.0',date:'2030-07-20'})
  const policy=await f.act('automation.policy',{id:'default',revision:0,mode:'mixed'})
  let req=await f.act('requirement.create',{title:'私人需求标题',version:version.name,ends:['前端']})
  async function send({agent}){
    const label='@'+agent.name
    req=await f.act('requirement.comment',{...ref(req),body:label+' 消息正文不会推送',mentions:[{id:agent.id,start:0,end:label.length}]})
    const {id:comment,time}=req.comments.at(-1)
    return {id:req.id,comment,time}
  }
  const empty={projectId:f.project,agentId:mine.agent.id,paused:false,mentions:[],decisions:[],items:[]}
  return {...f,mine,other,send,empty,policy,req}
}

async function call(session,name,args){
  const result=await session.client.callTool({name,arguments:args})
  assert.ok(!result.isError,name)
  return JSON.parse(result.content[0].text)
}

test('PG · 两个独立 MCP 会话用点名协作，收到变更后读取正文、回复与签收，CLI 同步收件',local,async t=>{
  const app=await project(t)
  const sender=await open(t,app.mine.config)
  const receiver=await open(t,app.other.config)
  const stream=cli(t,app.other.config)
  const target={kind:'requirement',id:app.req.id}
  const ticket=await call(sender,'claim_task',{...target,action:'develop',revision:app.req.revision,operationId:randomUUID()})
  const run={...ref(ticket.result.run),lease:ticket.result.lease}
  const work=await call(sender,'get_work',target)
  const people=await call(sender,'list_discussion_targets',{id:target.id,run})
  assert.ok(people.some(person=>person.id===app.other.agent.id))
  await Promise.all([sender.client.subscribeResource(resource),receiver.client.subscribeResource(resource)])
  await until(()=>stream.lines.length===1)
  assert.deepEqual((await receiver.read()).mentions,[])
  const posted=await call(sender,'comment_requirement',{...run,operationId:randomUUID(),payload:{
    ...ref(work.item),notify:[app.other.agent.id],body:'请确认金额是否含退款',
  }})
  await until(()=>receiver.notices.length===1&&stream.lines.length===2)
  const inbox=await receiver.read()
  assert.deepEqual(inbox,stream.lines[1])
  assert.equal(inbox.mentions[0].comment,posted.result.result.comment)
  assert.deepEqual(receiver.notices,[resource])
  assert.deepEqual(sender.notices,[])
  const detail=await call(receiver,'get_work',target)
  assert.equal(detail.mentions[0].body,'@第二研发 请确认金额是否含退款')
  const reply={...ref(detail.item),comment:inbox.mentions[0].comment,body:'仅统计已支付金额',operationId:randomUUID()}
  const answer=await call(receiver,'reply_mention',reply)
  assert.deepEqual(await call(receiver,'reply_mention',reply),answer)
  await until(()=>sender.notices.length===1&&receiver.notices.length===2&&stream.lines.length===3)
  assert.deepEqual(stream.lines[2].mentions,[])
  const response=await call(sender,'get_work',target)
  assert.equal(response.mentions[0].body,'@研发助手 仅统计已支付金额')
  assert.equal(response.mentions[0].replyTo,reply.comment)
  await call(sender,'ack_mention',{id:target.id,comment:answer.result.comment,operationId:randomUUID()})
  await until(()=>sender.notices.length===2)
  assert.deepEqual((await sender.read()).mentions,[])
  const {data}=await app.view()
  assert.equal(data.runs.length,1)
  assert.equal(data.runs[0].agentId,app.mine.agent.id)
  assert.equal(data.requirements.find(row=>row.id===target.id).comments.length,2)
})

test('PG · 修复端点名独立验证端，后者先回信再分两轮复测缺陷和原任务',local,async t=>{
  const app=await fixture(t)
  t.diagnostic((await app.db.query('select current_schema() as schema')).rows[0].schema)
  const author=await app.newUser('inbox-author','原开发','dev')
  const reporter=await app.newUser('inbox-reporter','报告人','qa')
  const developer=await app.grant('修复端',['plan','develop','fix','maintain'])
  const verifier=await app.grant('独立验证端',['verify'])
  const version=await app.act('version.create',{name:'1.0',date:'2030-07-20'})
  const req=await app.act('requirement.create',{title:'状态与通知',version:version.name,ends:['后端']})
  const criteria=['状态文案正确','未识别的状态有兜底文案']
  const task=await app.act('task.create',{req:req.id,revision:req.revision,title:'订单状态',end:'后端',criteria})
  const started=await app.act('task.claim',ref(task),author)
  const delivered=await app.act('task.deliver',{...ref(started),code:'status-1',build:'status-build',evidence:'状态文案自测'},author)
  const ready=await app.act('task.integrate',ref(delivered),author)
  const bug=await app.act('bug.create',{req:req.id,task:task.id,title:'旧通知覆盖新状态',desc:'乱序到达后回退',expect:'保留最高序号'},reporter)
  await app.act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const parent={kind:'requirement',id:req.id}
  await app.act('automation.itemPolicy',{...parent,revision:0,mode:'mixed',agentIds:[developer.agent.id,verifier.agent.id]})
  const sender=await open(t,developer.config),receiver=await open(t,verifier.config)
  const write=async(session,name,args)=>(await call(session,name,{...args,operationId:randomUUID()})).result
  const claim=async(session,kind,id,action)=>{
    const {item,queue}=await call(session,'get_work',{kind,id})
    assert.equal(queue.mode,'mixed')
    assert.equal(queue.claimable,true)
    return write(session,'claim_task',{kind,...ref(item),action})
  }
  const available=async()=>{
    const page=await call(receiver,'list_tasks',{version:version.name,claimable:true,limit:100})
    return page.items.map(item=>item.id).sort()
  }
  assert.deepEqual(await available(),[task.id])
  await receiver.client.subscribeResource(resource)
  const repair=await claim(sender,'bug',bug.id,'fix')
  const targets=await call(sender,'list_discussion_targets',{id:req.id,run:runRef(repair)})
  assert.ok(targets.some(target=>target.id===verifier.agent.id))
  const current=await call(sender,'get_work',parent)
  const message=await write(sender,'comment_requirement',{...runRef(repair),payload:{
    ...ref(current.item),notify:[verifier.agent.id],body:'请确认复测范围',
  }})
  const progress=await write(sender,'report_progress',{...ref(message.run),lease:repair.lease,progress:'已复现乱序回退',next:'修复后提交复测'})
  await until(()=>receiver.notices.length>0)
  const {mentions,items}=await receiver.read()
  assert.deepEqual(items,[])
  assert.equal(mentions[0].comment,message.result.comment)
  const sent={...parent,sentComment:message.result.comment}
  const pending=await call(sender,'get_work',sent)
  assert.deepEqual(Object.keys(pending).sort(),['item','mentionReceipt'])
  assert.deepEqual(pending.mentionReceipt.states,['pending'])
  const discussion=await call(receiver,'get_work',parent)
  assert.equal(discussion.mentions[0].body,'@独立验证端 请确认复测范围')
  const answer=await write(receiver,'reply_mention',{...ref(discussion.item),comment:mentions[0].comment,body:'先复测乱序，再核对文案'})
  assert.equal((await sender.read()).mentions[0].comment,answer.comment)
  const reply=await call(sender,'get_work',parent)
  assert.equal(reply.mentions[0].replyTo,mentions[0].comment)
  await write(sender,'ack_mention',{id:req.id,comment:answer.comment})
  assert.deepEqual((await call(sender,'get_work',sent)).mentionReceipt.states,['replied'])
  assert.deepEqual((await call(receiver,'get_work',{...parent,sentComment:answer.comment})).mentionReceipt.states,['acknowledged'])
  assert.equal((await app.view()).data.runs.length,1)
  const {context}=await call(sender,'get_execution_context',{id:progress.id,lease:repair.lease,workId:bug.id})
  assert.equal(context.requirement.id,req.id)
  assert.deepEqual(context.bugs.map(entry=>entry.id),[bug.id])
  assert.equal(context.task,null)
  assert.equal(context.delivery,null)
  assert.equal(context.scope.workId,bug.id)
  const fixed=await write(sender,'submit_fix',{...ref(progress),lease:repair.lease,payload:{
    ...ref(repair.item),code:'order-2',build:'order-build',fix:'按序号保留状态',evidence:'乱序自测通过',
  }})
  assert.equal(fixed.result.state,'待复测')
  assert.ok((await available()).includes(bug.id))
  const retest=await claim(receiver,'bug',bug.id,'verify')
  assert.equal(retest.item.build,'order-build')
  const closed=await write(receiver,'submit_retest',{...runRef(retest),payload:{...ref(retest.item),
    build:retest.item.build,round:retest.item.round,pass:true,verdict:'乱序复测通过'}})
  assert.equal(closed.result.state,'已关闭')
  assert.deepEqual(await available(),[task.id])
  const review=await claim(receiver,'task',task.id,'verify')
  assert.equal(review.item.build,ready.build)
  assert.equal(review.context.task.id,task.id)
  assert.equal(review.context.delivery.build,ready.build)
  const verified=await write(receiver,'submit_verification',{...runRef(review),payload:{...ref(review.item),
    build:review.item.build,round:review.item.round,pass:true,criteria,evidence:'原构建文案通过'}})
  assert.equal(verified.result.state,'已完成')
  assert.deepEqual(await available(),[])
  const {data}=await app.view()
  assert.equal(data.runs.length,3)
  assert.equal(data.requirements[0].comments.length,2)
  assert.ok(!data.requirements[0].acceptance)
})

test('PG · MCP 订阅与 CLI 快照只推本人变化，读取不签收，取消订阅后停止',local,async t=>{
  const f=await project(t)
  const {client,read,getInbox,notices}=await open(t,f.mine.config)
  assert.equal(client.getServerCapabilities().resources.subscribe,true)
  assert.deepEqual((await client.listResources()).resources.map(r=>r.uri),[resource.uri])
  for(const name of ['readResource','subscribeResource','unsubscribeResource']){
    await assert.rejects(client[name]({uri:resource.uri+'/other'}),{code:-32002})
  }
  assert.deepEqual(await read(),f.empty)
  const first=await f.send(f.mine)
  const expected={...f.empty,mentions:[first]}
  const processA=cli(t,f.mine.config)
  await until(()=>processA.lines.length===1)
  assert.deepEqual(processA.lines,[expected])
  await Promise.all([client.subscribeResource(resource),client.subscribeResource(resource)])
  assert.deepEqual(await read(),expected)
  const second=await f.send(f.other)
  assert.deepEqual(inboxSnapshot(await api(f.other.config).snapshot('inbox')).mentions,[second])
  await sleep(1800)
  assert.deepEqual(notices,[])
  assert.deepEqual(processA.lines,[expected])
  const third=await f.send(f.mine)
  const next={...f.empty,mentions:[third,first]}
  await until(()=>notices.length===1&&processA.lines.length===2)
  assert.deepEqual(notices,[resource])
  assert.deepEqual(processA.lines[1],next)
  assert.deepEqual(await read(),next)
  assert.deepEqual(await getInbox(),next)
  assert.equal((await f.view()).data.runs.length,0)
  await client.unsubscribeResource(resource)
  await f.act('agent.ackMention',{id:first.id,comment:first.comment},f.mine.headers)
  await until(()=>processA.lines.length===3)
  assert.deepEqual(processA.lines.at(-1).mentions,[third])
  assert.deepEqual(notices,[resource])
  processA.child.kill('SIGTERM')
  assert.deepEqual(await processA.closed,[0,null])
  assert.equal(processA.error,'')
})

test('PG · 收窄授权清除受限提醒，暂停终止监听，恢复后显式重订，撤权拒读',local,async t=>{
  const f=await project(t)
  const {id}=await f.send(f.mine)
  const session=await open(t,f.mine.config)
  const {client,read,notices}=session
  await client.subscribeResource(resource)
  const processA=cli(t,f.mine.config)
  await until(()=>processA.lines.length===1)
  await f.act('automation.itemPolicy',{kind:'requirement',id,revision:0,agentIds:[f.other.agent.id]})
  await until(()=>notices.length===1&&processA.lines.length===2)
  assert.deepEqual(await read(),f.empty)
  assert.deepEqual(processA.lines.at(-1),f.empty)
  const paused=await f.act('automation.policy',{...ref(f.policy),mode:'mixed',paused:true})
  await until(()=>notices.length===2&&processA.child.exitCode!==null)
  assert.deepEqual(await processA.closed,[0,null])
  assert.deepEqual(processA.lines.at(-1),{...f.empty,paused:true})
  await assert.rejects(client.subscribeResource(resource),error=>error.data.code==='PAUSED')
  await f.act('automation.policy',{...ref(paused),mode:'mixed',paused:false})
  await client.subscribeResource(resource)
  const processB=cli(t,f.mine.config)
  await until(()=>processB.lines.length===1)
  await f.call(f.base+'/agents/'+f.mine.agent.id,undefined,f.pm,200,'DELETE')
  await until(()=>processB.child.exitCode!==null&&session.error.includes('UNAUTHENTICATED'))
  assert.deepEqual(await processB.closed,[1,null])
  assert.equal(JSON.parse(processB.error).status,401)
  await assert.rejects(read(),error=>error.data.status===401)
  await assert.rejects(client.subscribeResource(resource),error=>error.data.status===401)
  assert.deepEqual(notices,[resource,resource])
})

test('PG · 自己的任务与决定只返回处理所需的编号，项目能力全部收回即停止',local,async t=>{
  const f=await project(t)
  const {id:req}=f.req
  const current=async()=>({req,revision:(await f.view()).data.requirements.find(row=>row.id===req).revision})
  const task=await f.act('task.create',{...await current(),title:'不外发的任务名称',end:'前端',owner:f.mine.agent.name})
  const question=await f.act('decision.create',{...await current(),task:task.id,title:'待确认的私有问题',options:['保留','隐藏']})
  const answer=await f.act('decision.resolve',{...ref(question),answer:'保留'})
  const {client,read,getInbox}=await open(t,f.mine.config)
  const processA=cli(t,f.mine.config)
  await until(()=>processA.lines.length===1)
  const item={kind:'task',id:task.id,state:'待领取',action:'develop',mode:'mixed',claimable:true}
  assert.deepEqual(processA.lines,[{...f.empty,items:[item],decisions:[{...ref(answer),req}]}])
  assert.deepEqual(await read(),processA.lines[0])
  assert.deepEqual(await getInbox(),processA.lines[0])
  assert.deepEqual(inboxSnapshot(await api(f.other.config).snapshot('inbox')),{...f.empty,agentId:f.other.agent.id})
  await f.act('agent.ackDecision',ref(answer),f.mine.headers)
  await until(()=>processA.lines.length===2)
  assert.deepEqual(processA.lines.at(-1),{...f.empty,items:[item]})
  await f.act('automation.policy',{...ref(f.policy),mode:'mixed',capabilities:['verify']})
  await until(()=>processA.child.exitCode!==null)
  assert.deepEqual(await processA.closed,[1,null])
  assert.equal(JSON.parse(processA.error).status,403)
  await assert.rejects(client.subscribeResource(resource),error=>error.data.code==='SCOPE_CHANGED')
  assert.deepEqual(await read(),f.empty)
  assert.deepEqual(await getInbox(),f.empty)
})

test('MCP · 明确订阅后才连接，代理子路径、分帧、断线、重读和 stdin EOF', {timeout:18_000},async t=>{
  const path='/skylark/api/projects/pilot'
  const frames=[]
  const closed=[]
  const requests=[]
  const mention={id:'PM-10',comment:'54e0b39a-ca27-42f4-9a37-0380734dfc2c',time:'2026-12-27T00:00:00Z'}
  const view={view:'inbox',project:{id:'pilot'},user:{kind:'agent',id:'mine'},revision:1,data:{
    agents:[{id:'mine',capabilities:['read']}],policies:[{mode:'mixed',paused:false}],
    inbox:{items:[],decisions:[],mentions:[]},
  }}
  const server=createServer((req,res)=>{
    if(req.method!=='GET'||req.headers.authorization!=='Bearer test_only')return res.writeHead(401).end()
    if(req.url===path+'/events'){
      frames.push(res)
      res.once('close',()=>closed.push(res))
      res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8'})
      res.write(': heartbeat\r\n\r\nda')
      setTimeout(()=>res.write('ta: '+JSON.stringify({revision:view.revision})+'\r\n\r\n'),30)
      return
    }
    requests.push(req.headers['x-devflow-view'])
    if(req.url!==path)return res.writeHead(404).end()
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(view))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{const end=once(server,'close');server.close();server.closeAllConnections();await end})
  const {client,notices,read}=await open(t,{url:'http://127.0.0.1:'+server.address().port+'/skylark/',project:'pilot',token:'test_only'})
  await client.listResources()
  assert.deepEqual([requests.length,frames.length],[0,0])
  await read()
  assert.equal(frames.length,0)
  await client.subscribeResource(resource)
  await until(()=>frames.length===1)
  await sleep(100)
  assert.equal(requests.length,2)
  frames[0].end()
  await until(()=>closed.length===1)
  view.revision=2
  view.data.inbox.mentions.push({...mention,body:'正文不进入收件快照'})
  await until(()=>notices.length===1)
  assert.equal(frames.length,2)
  assert.deepEqual((await read()).mentions,[mention])
  frames[1].write(': still here\n\ndata: {"revision":2}\n\n')
  frames[1].end()
  await until(()=>frames.length===3&&requests.length===5)
  assert.deepEqual(notices,[resource])
  assert.deepEqual(requests,Array(5).fill('inbox'))
  const start=Date.now()
  await client.close()
  await until(()=>closed.length===3)
  assert.ok(Date.now()-start<1900,'stdin 已关闭，连接器应在 SDK 强制终止前自行退出')
})
