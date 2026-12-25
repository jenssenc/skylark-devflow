import test from 'node:test'
import assert from 'node:assert/strict'
import {session,web} from './workspace.fixture.mjs'

const named=(page,role,name)=>page.getByRole(role,{name,exact:typeof name==='string'})
const button=(p,name)=>named(p,'button',name)
const tab=(p,name)=>named(p,'tab',new RegExp('^'+name))
const slider=(p,name)=>named(p,'slider',name)
const checked=(p,name,checked)=>p.getByRole('switch',{name,checked,exact:true}).waitFor()
const appearance=async(p)=>tab(p,'主题与配色').waitFor()
async function focused(control){
  await control.and(control.page().locator(':focus')).waitFor()
  assert.ok(await control.evaluate(node=>{
    const r=node.getBoundingClientRect()
    return r.top>=4&&r.bottom<=innerHeight-4&&node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  }),'键盘焦点不得被弹层或结果提示遮挡')
}
async function snap(p,name){
  const dir=process.env.DF_LINE_01_CAPTURE_DIR
  if(dir)await p.screenshot({path:dir+'/'+name+'.png'})
}

test('外观 · 390px 选色与保存的焦点、渐变、项目圆角及跨窗口草稿',async t=>{
  const f=await session(t,{sample:true}), open=await web(t), context=await open.newContext()
  const p=await open(f,'appearance',undefined,context)
  const peer=await open(f,'appearance',undefined,context,true)
  await p.setViewportSize({width:390,height:844})
  await p.emulateMedia({colorScheme:'dark',reducedMotion:'no-preference'})
  await named(p,'radio','深色').press('Home')
  await p.locator('html[data-theme=light]').waitFor()
  await tab(p,'主题与配色').press('ArrowRight');await focused(tab(p,'组件圆角'))
  await p.keyboard.press('ArrowRight');await focused(tab(p,'界面动效'))
  await named(p,'radio','减少动效').press('Enter')
  await peer.locator('html[data-motion-preference=reduced]').waitFor()
  await p.reload();await appearance(p)
  await p.locator('html[data-motion-preference=reduced][data-reduced-motion=true]').waitFor()
  const dark=named(p,'radio','深色')
  await named(p,'radio','浅色').press('ArrowRight');await focused(dark)
  await peer.locator('html[data-theme=dark]').waitFor()
  assert.equal(await p.locator('html[data-theme-reveal]').count(),0)
  const gradient='主题色渐变质感'
  await checked(p,gradient,true);await checked(peer,gradient,true)
  assert.match(await button(peer,'保存主题色').evaluate(n=>getComputedStyle(n).backgroundImage),/linear-gradient/)
  await named(p,'switch',gradient).press('Space');await checked(peer,gradient,false)
  await peer.reload();await checked(peer,gradient,false)
  await named(peer,'switch',gradient).click();await checked(p,gradient,true)
  const picker=p.getByRole('dialog'),trigger=button(p,/^主题色 #/)
  await trigger.press('Enter');await focused(picker.getByRole('slider').first())
  const first=picker.getByRole('option').first()
  await first.press('Tab')
  await focused(picker.getByRole('button').first())
  await p.keyboard.press('Shift+Tab');await focused(first)
  await p.keyboard.press('ArrowRight');await p.keyboard.press('Enter')
  await p.keyboard.press('Escape');await picker.waitFor({state:'hidden'});await focused(trigger)
  const save=button(p,'保存主题色')
  await save.press('Enter');await p.getByText('主题色已保存',{exact:true}).waitFor()
  await focused(save);await snap(p,'saved-theme-390')
  await button(peer,/^主题色 #353535/i).waitFor()
  await trigger.press('Enter');await named(p,'option',/^#7747FF/).press('Enter')
  await p.keyboard.press('Escape');await picker.waitFor({state:'hidden'})
  await button(peer,'恢复默认').click();await button(peer,'保存主题色').click()
  const reload=button(p,'重新读取')
  await reload.waitFor();assert.equal(await save.isEnabled(),false)
  await button(p,/^主题色 #7747FF/i).waitFor()
  await reload.press('Enter');await button(p,/^主题色 #2563EB/i).waitFor();await focused(save)
  await tab(p,'组件圆角').click();await slider(p,'输入框圆角').press('End')
  const saveRadius=button(p,'保存圆角设置')
  await saveRadius.press('Enter');await p.getByText('圆角设置已保存',{exact:true}).waitFor()
  await focused(saveRadius);await snap(p,'saved-radii-390')
  assert.equal((await f.view()).data.radii.input,20)
  await tab(peer,'组件圆角').click()
  await slider(peer,'输入框圆角').and(peer.locator('[aria-valuenow="20"]')).waitFor()
  await p.reload();await tab(p,'组件圆角').click()
  assert.equal(await slider(p,'输入框圆角').getAttribute('aria-valuenow'),'20')
  await p.close();await peer.close()
})

test('音效 · 零音量重载、恢复后第一条通知、双窗口去重和关闭通知',async t=>{
  const f=await session(t,{sample:true}),open=await web(t),context=await open.newContext()
  const sender=await f.newUser('notice-peer','讨论成员','dev')
  const post=async body=>{
    const r=(await f.view()).data.requirements[0]
    await f.act('requirement.comment',{id:r.id,revision:r.revision,body},sender)
  }
  // Observe native graph creation and the starts of the two notes in the notification.
  await context.addInitScript(()=>{
    window.audioProbe={graphs:0,starts:0}
    const connect=AudioNode.prototype.connect,start=OscillatorNode.prototype.start
    AudioNode.prototype.connect=function(...args){
      if(args[0]===this.context.destination)window.audioProbe.graphs++
      return connect.apply(this,args)
    }
    OscillatorNode.prototype.start=function(...args){window.audioProbe.starts++;return start.apply(this,args)}
  })
  const p=await open(f,'appearance',undefined,context)
  const volume=slider(p,'音量')
  await tab(p,'界面音效').click();await named(p,'switch','通知与结果音').click()
  await volume.press('Home');await p.reload();await tab(p,'界面音效').click()
  await checked(p,'通知与结果音',true);await checked(p,'交互音效',true)
  const read=page=>page.evaluate(()=>window.audioProbe)
  assert.deepEqual(await read(p),{graphs:0,starts:0})
  await p.locator('[data-sound-preview=press]').click()
  await p.getByText(/当前音量为 0/).first().waitFor()
  assert.deepEqual(await read(p),{graphs:0,starts:0})
  await volume.press('End');await p.waitForFunction(()=>window.audioProbe.graphs===1)
  await post('恢复后的首条通知')
  await p.waitForFunction(()=>window.audioProbe.starts===2)
  await named(p,'switch','交互音效').click()
  const peer=await open(f,'appearance',undefined,context,true)
  await tab(peer,'界面音效').click();await checked(peer,'交互音效',false)
  await peer.waitForFunction(()=>window.audioProbe.graphs===1)
  assert.equal((await read(peer)).starts,0)
  const total=async()=>(await read(p)).starts+(await read(peer)).starts
  await p.waitForTimeout(800) // allow the 700 ms result-sound cooldown to expire
  const comment=async text=>{
    const bell=page=>button(page,/^通知，/)
    const label=await bell(p).getAttribute('aria-label')
    await post(text)
    for(const page of [p,peer])await bell(page).and(page.locator(':not([aria-label="'+label+'"])')).waitFor()
    await p.waitForTimeout(800)
  }
  await comment('同一条消息只播放一次');assert.equal(await total(),4)
  await named(peer,'switch','通知与结果音').click();await checked(p,'通知与结果音',false)
  await comment('关闭通知后不播放');assert.equal(await total(),4)
  await named(p,'switch','通知与结果音').click();await checked(peer,'通知与结果音',true)
  await volume.press('Home');await slider(peer,'音量').and(peer.locator('[aria-valuenow="0"]')).waitFor()
  await comment('静音后不播放');assert.equal(await total(),4)
  await p.close();await peer.close()
})
