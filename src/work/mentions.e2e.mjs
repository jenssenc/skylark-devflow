import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {ref} from '../../tests/fixture.mjs'
import {api} from '../../connector/api.ts'
import {callTool} from '../../connector/tools.ts'
import {web,session} from './workspace.fixture.mjs'

const button=(root,name)=>root.getByRole('button',{name,exact:typeof name==='string'})
const capture=async (root,name)=>{
  if(process.env.DF_NOTIFY_CAPTURE_DIR)await root.screenshot({path:join(process.env.DF_NOTIFY_CAPTURE_DIR,name+'.png'),animations:'disabled'})
}
async function mentionAudio(open){
  const shared=await open.newContext()
  await shared.addInitScript(()=>{
    if(!localStorage.getItem('devflow.sound_preferences'))localStorage.setItem('devflow.sound_preferences',JSON.stringify({version:1,interactionEnabled:false,notificationEnabled:false,mentionEnabled:true}))
    window.starts=0
    const start=OscillatorNode.prototype.start
    OscillatorNode.prototype.start=function(...args){window.starts++;return start.apply(this,args)}
  })
  return shared
}

test('点名 · 真人从铃铛回复 Agent，Agent 的回信重回「@我」且只显示一次',{
  timeout:90000,skip:!!process.env.DEVFLOW_DATABASE_URL
},async context=>{
  const app=await session(context),open=await web(context)
  const agent=await app.grant('测试协调员',['request'])
  const version=await app.act('version.create',{name:'1.1',date:'2030-07-27'})
  const req=await app.act('requirement.create',{title:'筛选后核对导出',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',mode:'mixed',revision:0})
  const page=await open(app,'board',undefined,await mentionAudio(open))
  await button(page,/^通知，0 条/).click()
  await button(page,'关闭 @我的提示音').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>window.starts),0)
  const endpoint=api(agent.config)
  const targets=await callTool(endpoint,'list_discussion_targets',{id:req.id})
  const receiver=targets.find(target=>target.id===req.authorId)
  await callTool(endpoint,'comment_requirement',{operationId:randomUUID(),payload:{
    ...ref(req),body:'空列表保留表头吗',notify:[receiver.id],
  }})
  await page.waitForFunction(()=>window.starts===2)
  await button(page,/^通知，1 条未读讨论，1 条提到了你/).click()
  const panel=page.getByRole('dialog',{name:'通知'})
  await panel.getByRole('tab',{name:'@我 1'}).click()
  await button(panel,/空列表保留表头吗/).click()
  const self=button(panel,'查看 @'+receiver.name+' 的项目身份')
  await self.waitFor();assert.equal(await self.getAttribute('data-self'),'true')
  await self.press('Enter');await page.getByRole('dialog',{name:'项目身份'}).waitFor()
  await page.keyboard.press('Escape');await self.and(page.locator(':focus')).waitFor()
  const editor=panel.getByLabel('添加讨论',{exact:true})
  await editor.fill('@测试协调')
  await panel.getByRole('option',{name:/测试协调员/}).click()
  await editor.press('End')
  await page.keyboard.insertText('请保留所有表头')
  await button(panel,'发布评论').click()
  await panel.locator('.comment').filter({hasText:'请保留所有表头'}).waitFor()
  await button(panel,'返回通知').click()
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  const notice=(await callTool(endpoint,'get_inbox',{})).mentions[0]
  const detail=await callTool(endpoint,'get_work',{kind:'requirement',id:req.id})
  assert.equal(detail.mentions[0].body,'@测试协调员 请保留所有表头')
  assert.equal(await page.evaluate(()=>window.starts),2)
  const reply={...ref(detail.item),comment:notice.comment,body:'将保留全部表头',operationId:randomUUID()}
  const result=await callTool(endpoint,'reply_mention',reply)
  assert.deepEqual(await callTool(endpoint,'reply_mention',reply),result)
  await page.waitForFunction(()=>window.starts===4)
  await button(page,/^通知，1 条未读讨论，1 条提到了你/).click()
  await panel.getByRole('tab',{name:'@我 1'}).click()
  await button(panel,/将保留全部表头/).click()
  const messages=panel.locator('.comment').filter({hasText:'将保留全部表头'})
  await messages.waitFor()
  assert.equal(await messages.count(),1)
  assert.equal(await page.evaluate(()=>window.starts),4)
  assert.deepEqual((await callTool(endpoint,'get_inbox',{})).mentions,[])
  await capture(panel,'10-agent-response')
})

test('点名 · 需求讨论同时提及同事与 Agent，双窗只响一次，窄屏原地回复、草稿与静音',{
  timeout:120000,skip:process.env.DEVFLOW_DATABASE_URL?'仅在私有数据库的独立项目运行':false
},async context=>{
  const app=await session(context),open=await web(context)
  const reviewer={username:'mention-reviewer',name:'宋平',role:'qa',password:randomUUID()}
  await app.call(app.base+'/members',reviewer,app.pm)
  const observer=await app.newUser('mention-observer','吴航','dev')
  const agent=await app.grant('导出助手',['read'])
  await app.grant('维护助手',['maintain'])
  const version=await app.act('version.create',{name:'1.0',date:'2030-07-20'})
  const req=await app.act('requirement.create',{title:'核对按状态导出的订单',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',mode:'mixed',revision:0})
  const shared=await mentionAudio(open)
  const inbox=await open(app,'board',reviewer,shared)
  const second=await open(app,'board',undefined,shared,true)
  const total=async()=>await inbox.evaluate(()=>window.starts)+await second.evaluate(()=>window.starts)
  for(const page of [inbox,second]){
    await button(page,/^通知，0 条/).click()
    await button(page,'关闭 @我的提示音').waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({state:'hidden'})
  }
  assert.equal(await total(),0)
  const sender=await open(app,'detail/'+req.id)
  await sender.getByRole('tab',{name:/讨论/}).click()
  const editor=sender.getByLabel('添加讨论',{exact:true})
  const queries=[]
  sender.on('request',request=>{
    if(request.url().endsWith('/commands')&&request.postDataJSON()?.type==='discussion.targets')queries.push(request.url())
  })
  await editor.fill('先写一段普通评论')
  assert.equal(queries.length,0)
  await editor.fill('  请核对@宋')
  await sender.getByRole('option',{name:/宋平/}).waitFor()
  await editor.press('Enter')
  await editor.press('End')
  await editor.press('Shift+Digit2')
  await sender.getByRole('option',{name:/导出助手/}).waitFor()
  assert.equal(queries.length,1)
  assert.equal(await sender.getByRole('option',{name:/维护助手/}).count(),0)
  await capture(sender,'07-candidates')
  await sender.getByRole('option',{name:/导出助手/}).click()
  await editor.press('End')
  await sender.keyboard.insertText('请核实已支付金额')
  const posted=sender.waitForResponse(response=>response.url().endsWith('/commands')&&response.request().postDataJSON()?.type==='requirement.comment')
  await button(sender,'发布评论').click()
  const response=await posted
  assert.equal(response.status(),200)
  const comment=(await response.json()).result.comments[0]
  assert.equal(comment.mentions.length,2)
  for(const page of [inbox,second])await button(page,/^通知，1 条未读讨论，1 条提到了你/).waitFor()
  await button(sender,/^通知，0 条/).waitFor()
  assert.equal((await app.act('requirement.list',{},observer)).unread,0)
  assert.equal((await app.view(agent.headers)).data.mentions[0].comment,comment.id)
  await inbox.waitForTimeout(800)
  assert.equal(await total(),2)
  await inbox.setViewportSize({width:390,height:844})
  await button(inbox,/^通知，/).click()
  const panel=inbox.getByRole('dialog',{name:'通知'})
  await panel.getByRole('tab',{name:'@我 1'}).click()
  const row=button(panel,/请核实已支付金额/)
  await capture(panel,'08-mentions')
  await row.click()
  const self=button(panel,'查看 @宋平 的项目身份')
  await self.waitFor();assert.equal(await self.getAttribute('data-self'),'true')
  await button(second,/^通知，0 条/).waitFor()
  await button(panel,'提醒成员或 Agent').click()
  const reply=panel.getByLabel('添加讨论',{exact:true})
  await panel.getByRole('option',{name:/导出助手/}).waitFor()
  await capture(panel,'09-quick-reply')
  await reply.press('Escape')
  await panel.getByRole('listbox').waitFor({state:'hidden'})
  await reply.fill('@吴航')
  await panel.getByRole('option',{name:/吴航/}).click()
  await reply.press('End');await inbox.keyboard.insertText('请复核')
  await button(panel,'返回通知').click()
  await row.and(inbox.locator(':focus')).waitFor()
  await row.click()
  assert.equal(await reply.inputValue(),'@吴航 请复核')
  await button(panel,'发布评论').click()
  await panel.locator('.comment').filter({hasText:'请复核'}).waitFor()
  assert.equal((await app.act('requirement.list',{},observer)).unread,1)
  await button(panel,'关闭 @我的提示音').click()
  await button(second,/^通知，/).click()
  await button(second,'开启 @我的提示音').waitFor()
  await button(panel,'返回通知').click()
  const latest=(await app.view()).data.requirements.find(row=>row.id===req.id)
  await app.act('requirement.comment',{...ref(latest),body:comment.body,mentions:comment.mentions})
  await panel.getByRole('tab',{name:'@我 1'}).waitFor()
  await inbox.waitForTimeout(800)
  assert.equal(await total(),2)
})
