import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import test from 'node:test'
import {ref} from '../../tests/fixture.mjs'
import {api} from '../../connector/api.ts'
import {callTool} from '../../connector/tools.ts'
import {session,web} from './workspace.fixture.mjs'

const local={timeout:110000,skip:!!process.env.DEVFLOW_DATABASE_URL}
const button=(root,name)=>root.getByRole('button',{name,exact:typeof name==='string'})
const bell=page=>button(page,/^通知，/)
const panel=page=>page.getByRole('dialog',{name:'通知'})
const screenshot=async(page,name)=>{
  const box=panel(page)
  assert.ok(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().bottom<=innerHeight+1))
  if(process.env.DF_NOTIFY_CAPTURE_DIR)await box.screenshot({path:join(process.env.DF_NOTIFY_CAPTURE_DIR,name+'.png'),animations:'disabled'})
}
async function settings(page){
  await bell(page).click()
  await button(panel(page),'桌面提醒').click()
}
async function close(page){
  await button(panel(page),'关闭').click()
  await panel(page).waitFor({state:'hidden'})
}

// Chromium headless has no OS notification center. Only replace the OS edge,
// keeping the real SSE, storage events, Web Locks, sessions and project data.
function fakeDesktop(){
  window.calls=0;window.focused=true;window.answer='granted';window.popups=[]
  document.hasFocus=()=>window.focused
  window.switchFocus=on=>{window.focused=on;window.dispatchEvent(new Event(on?'focus':'blur'))}
  window.Notification=class {
    static permission='default'
    static async requestPermission(){window.calls++;this.permission=window.answer;return this.permission}
    constructor(title,options){
      if(window.failNotification)throw new TypeError('unavailable')
      this.title=title;this.options=options;this.closed=false;window.popups.push(this)
    }
    close(){this.closed=true;this.onclose?.()}
  }
}

const count=page=>page.evaluate(()=>window.popups.length)
const trigger=page=>page.evaluate(()=>window.popups.at(-1).onclick?.(new Event('click')))
const background=page=>page.evaluate(()=>window.switchFocus(false))
const ready=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))

test('桌面提醒 · 只在主动开启时申请，取消、拒绝、恢复、系统测试、撤权与关闭',local,async t=>{
  const app=await session(t),open=await web(t),ctx=await open.newContext()
  await ctx.addInitScript(fakeDesktop)
  const page=await open(app,'board',undefined,ctx)
  await settings(page)
  const box=panel(page),enable=button(box,'开启桌面提醒')
  await enable.waitFor()
  assert.equal(await page.evaluate(()=>window.calls),0)
  await screenshot(page,'request')
  await page.evaluate(()=>window.answer='default')
  await enable.click()
  await box.getByText(/尚未授权/).waitFor()
  await page.evaluate(()=>window.answer='denied')
  await enable.click()
  await box.getByText(/浏览器.*网站设置/).waitFor()
  assert.equal(await enable.count(),0)
  await page.setViewportSize({width:390,height:844})
  await screenshot(page,'denied')
  await page.evaluate(()=>{Notification.permission='granted';window.switchFocus(true)})
  await enable.click()
  assert.equal(await page.evaluate(()=>window.calls),2)
  await button(box,'发送测试提醒').click()
  assert.equal(await count(page),1)
  await page.evaluate(()=>window.failNotification=true)
  await button(box,'发送测试提醒').click()
  await box.getByText(/无法显示桌面提醒/).waitFor()
  await page.evaluate(()=>{window.failNotification=false;Notification.permission='denied';window.switchFocus(true)})
  await box.getByText(/浏览器.*网站设置/).waitFor()
  assert.ok(await page.evaluate(()=>window.popups.every(n=>n.closed)))
  await page.evaluate(()=>{Notification.permission='granted';window.switchFocus(true)})
  await enable.click()
  await button(box,'关闭桌面提醒').click()
  await enable.waitFor()
  await page.keyboard.press('Escape')
  await box.getByRole('searchbox').waitFor()
  await close(page)
  await page.evaluate(()=>{delete window.Notification})
  await settings(page)
  await box.getByText(/浏览器不支持/).waitFor()
  await page.setViewportSize({width:844,height:390})
  await screenshot(page,'unsupported')
})

test('桌面提醒 · 双窗口只发一条，切换范围、Agent 点名、点击原文与新到未读隔离',local,async t=>{
  const app=await session(t),open=await web(t),ctx=await open.newContext()
  await ctx.addInitScript(fakeDesktop)
  const agent=await app.grant('需求协作助手',['request'])
  const agentApi=api(agent.config)
  const author=await app.newUser('alert-member','陈扬','dev')
  const reviewer=await app.newUser('alert-reviewer','陈园','qa')
  const version=await app.act('version.create',{name:'1.2',date:'2030-10-18'})
  const req=await app.act('requirement.create',{title:'不应出现在桌面的标题',version:version.name,ends:['前端']})
  const user=(await app.view()).user,peer=(await app.view(reviewer)).user
  await app.act('automation.policy',{id:'default',mode:'mixed',revision:0})
  const read=async()=> (await app.view()).data.requirements.find(row=>row.id===req.id)
  const post=async(body,target)=>app.act('requirement.comment',{...ref(await read()),
    body:target?'@'+target.name+' '+body:body,...(target&&{mentions:[{id:target.id,start:0,end:target.name.length+1}]})},author)
  await post('历史点名',user)
  const a=await open(app,'board',undefined,ctx),b=await open(app,'pool',undefined,ctx,true)
  const both=async n=>Promise.all([a,b].map(async p=>{
    await button(p,new RegExp('^通知，'+n+' 条未读讨论')).waitFor()
    await ready(p)
  }))
  const total=async()=>await count(a)+await count(b)
  await both(1)
  await b.evaluate(()=>Notification.permission='granted')
  await settings(a)
  await button(panel(a),'开启桌面提醒').click()
  await button(panel(a),'仅 @我').and(a.locator('[aria-pressed=true]')).waitFor()
  assert.equal(await a.evaluate(()=>window.calls),1)
  await screenshot(a,'enabled')
  await close(a)
  await settings(b)
  await button(panel(b),'仅 @我').and(b.locator('[aria-pressed=true]')).waitFor()
  assert.equal(await b.evaluate(()=>window.calls),0)
  await close(b)
  await background(b)
  await post('一个窗口仍在前台',user)
  await both(2)
  assert.equal(await total(),0)
  await background(a)
  await post('不是我的消息',peer)
  await post('未点名的一般讨论')
  await both(3)
  assert.equal(await total(),0)
  const op=randomUUID(),payload={...ref(await read()),body:'我的联调原文',notify:[user.id]}
  const send=()=>callTool(agentApi,'comment_requirement',{payload,operationId:op})
  await send();await send()
  await both(4)
  assert.equal(await total(),1)
  const [owner,other]=await count(a)?[a,b]:[b,a]
  const note=await owner.evaluate(()=>window.popups[0])
  assert.match(note.title,/@ 你/)
  assert.equal(note.options.silent,true)
  assert.ok(!JSON.stringify(note).includes(user.name))
  assert.doesNotMatch(JSON.stringify(note),/我的联调原文|需求协作助手|不应出现在桌面的标题/)
  assert.equal((await read()).reads?.[user.id]??0,0)
  await trigger(owner)
  const box=panel(owner)
  await box.locator('.discussion-message').filter({hasText:'我的联调原文'}).getByText('从这里开始阅读').waitFor()
  await button(box,'从首条查看 4 条未读').waitFor()
  assert.equal((await read()).reads?.[user.id]??0,0)
  await screenshot(owner,'clicked')
  await button(box,'从首条查看 4 条未读').click()
  await both(0)
  await close(owner)
  await settings(other)
  await button(panel(other),'全部未读消息').click()
  await other.setViewportSize({width:390,height:844})
  if(await other.locator('html').getAttribute('data-theme')!=='dark'){
    await close(other);await button(other,'切换深色').click();await settings(other)
  }
  await screenshot(other,'all')
  await close(other)
  await post('全部未读范围内的讨论')
  await both(1)
  assert.equal(await total(),2)
  const owner2=(await count(a))>(a===owner?1:0)?a:b
  await app.act('requirement.read',ref(await read()))
  await both(0)
  assert.ok(await owner2.evaluate(()=>window.popups.at(-1).closed))
  await trigger(owner2)
  assert.equal(await panel(owner2).count(),0)
  await settings(a);await button(panel(a),'关闭桌面提醒').click();await close(a)
  await settings(b);await button(panel(b),'开启桌面提醒').waitFor();await close(b)
  await post('已关闭桌面提醒',user)
  await both(1)
  assert.equal(await total(),2)
})

test('桌面提醒 · 提测只定位不代确认，保留编辑，切项目与换账号清除旧点击',local,async t=>{
  const app=await session(t),open=await web(t),ctx=await open.newContext()
  await ctx.addInitScript(fakeDesktop)
  const author={username:'notice-dev',password:randomUUID(),name:'陈城',role:'dev'}
  await app.call(app.base+'/members',author,app.pm)
  const headers=await app.login(author.username,author.password)
  const version=await app.act('version.create',{name:'1.3',date:'2031-02-13'})
  const req=await app.act('requirement.create',{title:'提测待确认',version:version.name})
  const read=async()=> (await app.view()).data.requirements.find(row=>row.id===req.id)
  const actor=(await app.view()).user.id
  const page=await open(app,'board',undefined,ctx),box=panel(page)
  await settings(page)
  await button(box,'开启桌面提醒').click()
  await button(box,'全部未读消息').click()
  await close(page)
  await background(page)
  await app.act('requirement.claim',{...ref(req),expectedTestDate:'2031-02-10'},headers)
  await page.waitForFunction(()=>window.popups.length===1)
  await trigger(page)
  await box.getByRole('tab',{name:'未读 1',selected:true}).waitFor()
  const row=box.locator('[data-notice="date/'+req.id+'"]')
  await row.waitFor()
  assert.ok(await row.evaluate(el=>document.activeElement===el),'焦点应在提测通知上')
  assert.ok((await read()).testDateNotice.pending.includes(actor))
  await close(page)
  const send=async n=>{
    await app.act('requirement.comment',{...ref(await read()),body:'项目回复 '+n},headers)
    await page.waitForFunction(n=>window.popups.length===n,n)
  }
  await send(2);await trigger(page)
  const input=box.getByLabel('添加讨论',{exact:true})
  await input.fill('原来输入的内容')
  await send(3);await trigger(page)
  assert.equal(await input.inputValue(),'原来输入的内容')
  await input.fill('');await close(page)
  await send(4)
  await page.locator('header .project').click()
  const dialog=page.getByRole('dialog')
  await button(dialog,'新建项目').click()
  await dialog.getByLabel('项目名称').fill('桌面提醒隔离')
  await dialog.getByLabel('编号前缀').fill('DNT')
  await button(dialog,'创建项目').click()
  await button(page,'桌面提醒隔离').waitFor()
  await button(page,/^通知，0 条/).waitFor()
  assert.ok(await page.evaluate(()=>window.popups.every(n=>n.closed)))
  await trigger(page);assert.equal(await box.count(),0)
  await page.goBack();await button(page,/^通知，2 条/).waitFor();await ready(page)
  assert.equal(await count(page),4)
  await send(5)
  await button(page,'个人中心').click()
  await button(page,'退出登录').click()
  await button(page,'登录').waitFor()
  assert.ok(await page.evaluate(()=>window.popups.every(n=>n.closed)))
  await page.getByLabel('用户名',{exact:true}).fill(author.username)
  await page.getByLabel('密码',{exact:true}).fill(author.password)
  await button(page,'登录').click()
  await bell(page).waitFor();await trigger(page)
  assert.equal(await box.count(),0)
  await settings(page)
  await button(box,'开启桌面提醒').waitFor()
  assert.equal(await page.evaluate(()=>window.calls),1)
})

test('桌面提醒 · Chrome 原生接口收到后台事件，浏览器已授权仍需账号主动开启',local,async t=>{
  const app=await session(t),open=await web(t),ctx=await open.newContext()
  // Grant the temporary browser context on this disposable origin only.
  await ctx.grantPermissions(['notifications'],{origin:app.url})
  await ctx.addInitScript(()=>{
    const Native=window.Notification
    window.records=[]
    document.hasFocus=()=>false
    window.Notification=new Proxy(Native,{construct(ctor,args){
      const instance=new ctor(...args)
      const rec={native:instance instanceof Native,silent:instance.silent,title:instance.title,shown:false,error:false}
      window.records.push(rec)
      instance.addEventListener('show',()=>rec.shown=true)
      instance.addEventListener('error',()=>rec.error=true)
      return instance
    }})
  })
  const author=await app.newUser('desktop-native','开发人','dev')
  const req=await app.act('requirement.create',{title:'非公开标题'})
  const target=(await app.view()).user
  const mention=row=>app.act('requirement.comment',{...ref(row),body:'@'+target.name+' 请确认内容',
    mentions:[{id:target.id,start:0,end:target.name.length+1}]},author)
  const page=await open(app,'board',undefined,ctx)
  await bell(page).waitFor()
  assert.equal(await page.evaluate(()=>Notification.permission),'granted')
  const before=await mention(req)
  await button(page,/^通知，1 条/).waitFor();await ready(page)
  assert.equal(await page.evaluate(()=>window.records.length),0)
  await settings(page)
  const box=panel(page)
  await button(box,'开启桌面提醒').click()
  await button(box,'发送测试提醒').click()
  await page.waitForFunction(()=>window.records[0]?.shown||window.records[0]?.error)
  await screenshot(page,'test-native')
  await close(page)
  await mention(before)
  await page.waitForFunction(()=>window.records[1]?.shown||window.records[1]?.error)
  const records=await page.evaluate(()=>window.records)
  assert.deepEqual(records.map(r=>r.title),['云雀 · 测试提醒','云雀 · 有人在讨论中 @ 你'])
  assert.ok(records.every(rec=>rec.native&&rec.silent&&rec.shown&&!rec.error))
  await ctx.clearPermissions()
  await settings(page)
  await button(box,'开启桌面提醒').waitFor()
})
