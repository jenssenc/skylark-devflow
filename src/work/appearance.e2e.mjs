import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {web,session} from './workspace.fixture.mjs'

const named=(p,role,name)=>p.getByRole(role,{name,exact:typeof name==='string'})
const button=(p,name)=>named(p,'button',name)
const tab=(p,name)=>named(p,'tab',new RegExp('^'+name))
const panel=(p,key)=>p.locator('[data-settings-panel="'+key+'"]:visible')
const snap=async(p,name)=>{
  if(!process.env.DF_LINE_01_CAPTURE)return
  const out=process.env.DF_LINE_01_CAPTURE_DIR||'.runtime/qa/line-01'
  await mkdir(out,{recursive:true})
  await p.screenshot({path:out+'/'+name+'.png'})
}
async function openColor(p){
  await button(p,/^主题色 #/).click()
  await p.getByRole('dialog').waitFor()
}
async function choose(p,color){
  await openColor(p)
  await named(p,'option',new RegExp('^'+color,'i')).click()
  await button(p,'完成选色').click()
  await p.getByRole('dialog').waitFor({state:'hidden'})
}
async function noOverflow(p){
  const result=await p.evaluate(()=>['.canvas','.df-appearance','[data-settings-panel]:not([hidden])'].map(s=>{
    const node=document.querySelector(s);return [s,node.scrollWidth-node.clientWidth]
  }))
  for(const [name,extra] of result)assert.ok(extra<=1,name+' 水平溢出 '+extra+'px')
}
const appearance=async f=>(await f.call('/session',undefined,f.pm)).json.appearance
const theme=async(p,mode)=>p.locator('html[data-theme="'+mode+'"]').waitFor()
const readColor=(p,selector='html')=>p.locator(selector).evaluate(e=>getComputedStyle(e).getPropertyValue('--accent-solid'))
const radius=(p,group,value)=>p.waitForFunction(([g,v])=>document.documentElement.style.getPropertyValue('--rental-ui-radius-'+g)===v+'px',[group,value])

// Measure samples from the browser's real output graph. No fake context,
// oscillator, play result, or device volume change is involved.
async function meter(p){
  await p.addInitScript(()=>{
    const connect=AudioNode.prototype.connect
    window.meter={peak:0,starts:0}
    AudioNode.prototype.connect=function(...args){
      const result=connect.apply(this,args)
      if(args[0]===this.context.destination){
        const analyser=this.context.createAnalyser()
        analyser.fftSize=8192
        const data=new Float32Array(analyser.fftSize)
        connect.call(this,analyser)
        setInterval(()=>{
          analyser.getFloatTimeDomainData(data)
          let peak=0
          for(const sample of data)peak=Math.max(peak,Math.abs(sample))
          window.meter.peak=Math.max(peak,window.meter.peak)
        },25)
      }
      return result
    }
    for(const proto of [OscillatorNode.prototype,AudioBufferSourceNode.prototype]){
      const start=proto.start
      proto.start=function(...args){window.meter.starts++;return start.apply(this,args)}
    }
  })
  await p.reload();await panel(p,'theme').waitFor()
}
const starts=p=>p.evaluate(()=>window.meter.starts)
const resetPeak=p=>p.evaluate(()=>{window.meter.peak=0})
async function hear(p,action){
  const before=await starts(p)
  await resetPeak(p);await action()
  await p.waitForFunction(n=>window.meter.starts>n&&window.meter.peak>.0001,before,{timeout:6000})
  await p.waitForTimeout(120)
  return p.evaluate(()=>window.meter.peak.toFixed(5))
}

test('外观与音效 · 账号、项目、浏览器和实际输出',{timeout:110000},async t=>{
  const f=await session(t,{sample:true}),open=await web(t)
  const p=await open(f,'board')
  p.setDefaultTimeout(5500)
  await button(p,'个人中心').click();await button(p,'外观与音效').click()
  await panel(p,'theme').waitFor();await noOverflow(p);await snap(p,'theme')
  await named(p,'radio','深色').click();await theme(p,'dark')
  await named(p,'radio','跟随系统').click();await theme(p,'light')
  await p.emulateMedia({colorScheme:'dark'});await theme(p,'dark')
  await p.reload();await panel(p,'theme').waitFor();await theme(p,'dark')
  await p.emulateMedia({colorScheme:'light'});await theme(p,'light')
  await choose(p,'#7747FF')
  assert.notEqual(await readColor(p),await readColor(p,'.arc-gradient-preview'))
  await p.locator('html[data-accent-gradient]').waitFor()
  await named(p,'switch','主题色渐变质感').click()
  await p.locator('html[data-accent-gradient]').waitFor({state:'detached'})
  await named(p,'switch','主题色渐变质感').click()
  await p.locator('html[data-accent-gradient]').waitFor()
  await tab(p,'主题与配色').press('ArrowDown');await panel(p,'radius').waitFor()
  await tab(p,'组件圆角').press('Home');await button(p,/主题色 #7747FF/i).waitFor()
  await button(p,'保存主题色').click();await p.getByText('主题色已保存',{exact:true}).first().waitFor()
  assert.equal((await appearance(f)).themeColor,'#7747FF')
  assert.equal((await readColor(p)).toUpperCase(),'#7747FF')
  assert.match(await button(p,'保存主题色').evaluate(e=>getComputedStyle(e).backgroundImage),/linear-gradient/)
  const tokens=await p.evaluate(()=>{
    const root=getComputedStyle(document.documentElement)
    const brandBg=getComputedStyle(document.querySelector('.brand img')).backgroundColor
    const navOn=document.querySelector('.df-ac-nav.on')
    const personOn=document.querySelector('.person.active')
    const blueSoft=root.getPropertyValue('--ux-blue-soft').trim()
    const uxBlue=root.getPropertyValue('--ux-blue').trim()
    const semBlue=root.getPropertyValue('--blue').trim()
    const statusBadge=[...document.querySelectorAll('.arc-gradient-preview span')].find(el=>el.textContent?.trim()==='进行中')
    return {
      brandBg,
      navBg:navOn?getComputedStyle(navOn).backgroundColor:'',
      personBg:personOn?getComputedStyle(personOn).backgroundColor:'',
      blueSoft,
      uxBlue,
      semBlue,
      statusInk:statusBadge?getComputedStyle(statusBadge).color:''
    }
  })
  assert.equal(tokens.brandBg,'rgb(119, 71, 255)','品牌图标背景应随主题色变化')
  assert.equal(tokens.semBlue,tokens.uxBlue,'业务状态语义蓝 --blue 不得被主题色覆盖')
  assert.notEqual(tokens.statusInk,'rgb(119, 71, 255)','预览状态标签「进行中」不得受主题色影响')
  assert.notEqual(tokens.navBg,'rgb(239, 246, 255)','左侧激活导航背景应随主题色变化而非固定蓝底')
  assert.notEqual(tokens.personBg,'rgb(239, 246, 255)','顶部个人入口激活底色应随主题色变化而非固定蓝底')
  await p.reload();await panel(p,'theme').waitFor();await button(p,/主题色 #7747FF/i).waitFor()
  await p.locator('html[data-accent-gradient]').waitFor()
  await choose(p,'#ED4E9D')
  const owner=(await f.view()).user.id
  await f.call('/appearance',{accountId:owner,themeColor:'#246',expectedRevision:1},f.pm)
  await button(p,'保存主题色').click();await button(p,'重新读取').waitFor()
  assert.equal((await appearance(f)).themeColor,'#224466')
  await button(p,/主题色 #ED4E9D/i).waitFor();await button(p,'重新读取').click()
  await button(p,/主题色 #224466/i).waitFor()
  await button(p,'恢复默认').click();await button(p,'保存主题色').click()
  await p.locator('html[data-tenant-accent="system"]').waitFor()
  assert.equal((await appearance(f)).themeColor,null)
  await tab(p,'组件圆角').click();await snap(p,'radii')
  const slider=name=>named(p,'slider',name)
  await slider('容器圆角').press('End');await slider('按钮圆角').press('Home');await slider('输入框圆角').press('End')
  await button(p,'保存圆角设置').click();await radius(p,'container',20);await radius(p,'button',4);await radius(p,'input',20)
  assert.equal(await button(p,'保存圆角设置').evaluate(e=>getComputedStyle(e).borderRadius),'4px')
  const account={username:'appearance-dev',password:crypto.randomUUID()}
  await f.call(f.base+'/members',{...account,name:'界面验证成员',role:'dev'},f.pm)
  const sharedAccount=await open.newContext()
  const other=await open(f,'appearance',account,sharedAccount)
  await panel(other,'theme').waitFor();assert.equal(await tab(other,'组件圆角').count(),0)
  // Reuse a browser context so storage events and the revision broadcast are
  // observed by an actual second window, not mocked storage callbacks.
  const peer=await open(f,'appearance',account,sharedAccount,true)
  await panel(peer,'theme').waitFor()
  await named(other,'radio','深色').click();await theme(peer,'dark')
  await named(other,'radio','跟随系统').click();await theme(peer,'light')
  // The preference is shared. Each window resolves it against its own media query.
  await other.emulateMedia({colorScheme:'dark'});await theme(other,'dark');await theme(peer,'light')
  await peer.emulateMedia({colorScheme:'dark'});await theme(peer,'dark')
  await other.emulateMedia({colorScheme:'light'});await theme(other,'light')
  await peer.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});await theme(peer,'light')
  await choose(other,'#7747FF');await button(other,'保存主题色').click()
  await button(peer,/主题色 #7747FF/i).waitFor()
  assert.equal((await f.call('/session',undefined,await f.login(account.username,account.password))).json.appearance.themeColor,'#7747FF')
  await peer.reload();await panel(peer,'theme').waitFor();await button(peer,/主题色 #7747FF/i).waitFor()
  await tab(other,'主题与配色').click();await button(other,'恢复默认').click();await button(other,'保存主题色').click()
  await button(peer,'主题色 #2563EB').waitFor()
  await tab(other,'界面动效').click();await named(other,'radio','减少动效').click()
  await peer.locator('html[data-reduced-motion=true]').waitFor()
  await named(other,'radio','跟随系统').click();await peer.locator('html[data-reduced-motion=false]').waitFor()
  await tab(other,'界面音效').click();await tab(peer,'界面音效').click()
  await named(other,'switch','交互音效').click()
  await peer.getByRole('switch',{name:'交互音效',checked:false}).waitFor()
  await named(other,'switch','通知与结果音').click()
  await peer.getByRole('switch',{name:'通知与结果音',checked:true}).waitFor()
  await named(other,'slider','音量').press('End')
  const peerVolume=named(peer,'slider','音量')
  await peerVolume.and(peer.locator('[aria-valuenow="100"]')).waitFor()
  await named(other,'slider','音量').press('ArrowLeft')
  await peerVolume.and(peer.locator('[aria-valuenow="99"]')).waitFor()
  await peer.reload();await panel(peer,'theme').waitFor();await tab(peer,'界面音效').click()
  assert.equal(await named(peer,'switch','交互音效').getAttribute('aria-checked'),'false')
  assert.equal(await named(peer,'switch','通知与结果音').getAttribute('aria-checked'),'true')
  assert.equal(await named(peer,'slider','音量').getAttribute('aria-valuenow'),'99')
  await peer.close()
  t.diagnostic('同账号双窗口主题色、显示模式、动效、音效开关和音量同步，刷新保留设置')
  await tab(other,'主题与配色').click()
  await radius(other,'container',20)
  await other.emulateMedia({reducedMotion:'no-preference'})
  await named(other,'radio','深色').click();await theme(other,'dark')
  await other.locator('html[data-theme-reveal]').waitFor({state:'detached'})
  await other.getByRole('button',{name:'切换浅色'}).click();await theme(other,'light')
  await other.locator('html[data-theme-reveal]').waitFor({state:'detached'})
  await choose(other,'#0DB879')
  await other.route('**/api/appearance',route=>route.abort('connectionfailed'),{times:1})
  await button(other,'保存主题色').click();await button(other,'重新读取').waitFor()
  await button(other,/主题色 #0DB879/i).waitFor()
  await button(other,'重新读取').click();await button(other,/主题色 #2563EB/i).waitFor()
  await other.addInitScript(()=>{window.AudioContext=undefined;window.webkitAudioContext=undefined})
  await other.reload();await tab(other,'界面音效').click();await other.locator('[data-sound-preview=press]').click()
  await other.getByText(/无法播放音效/).first().waitFor()
  t.diagnostic('完整动效主题切换、断线保留主题草稿后重读、浏览器不支持音频时的静默与试听提示通过')
  await slider('容器圆角').press('Home')
  await f.act('project.radii',{expectedRevision:1,button:7,input:9,container:15})
  await button(p,'重新读取').waitFor();assert.equal(await slider('容器圆角').getAttribute('aria-valuenow'),'4')
  await button(p,'重新读取').click();await button(p,'恢复默认').click();await button(p,'保存圆角设置').click()
  await radius(p,'container',12);await radius(other,'input',8)
  await tab(p,'界面动效').click();await named(p,'radio','完整动效').click();await p.locator('html[data-reduced-motion=false]').waitFor()
  await button(p,'播放预览').click();await p.getByText('反馈预览').waitFor();await snap(p,'motion')
  await named(p,'radio','减少动效').click();await p.locator('html[data-reduced-motion=true]').waitFor()
  await named(p,'radio','跟随系统').click()
  await p.emulateMedia({reducedMotion:'no-preference'});await p.locator('html[data-reduced-motion=false]').waitFor()
  await p.emulateMedia({reducedMotion:'reduce'});await p.locator('html[data-reduced-motion=true]').waitFor()
  t.diagnostic('三档显示模式、主题色草稿和过期保存、跨角色共享圆角、并发重读、恢复默认、三档动效通过')
  await meter(p);assert.equal(await starts(p),0)
  await hear(p,()=>tab(p,'界面音效').click());await snap(p,'sound')
  const interaction=named(p,'switch','交互音效'),notifications=named(p,'switch','通知与结果音')
  const before=await starts(p);await interaction.click();await notifications.click()
  assert.equal(await starts(p),before)
  await slider('音量').press('Home');await p.locator('[data-sound-preview=press]').click()
  await p.getByText(/当前音量为 0/).first().waitFor();assert.equal(await starts(p),before)
  await slider('音量').press('End');await slider('音量').press('ArrowLeft')
  const preview=p.locator('[data-sound-preview]'),peaks=[]
  assert.equal(await preview.count(),9)
  for(const sound of await preview.all()){
    await p.waitForTimeout(630)
    peaks.push(await hear(p,()=>sound.click()))
  }
  t.diagnostic('Web Audio 输出峰值 '+peaks.join(' / '))
  assert.equal(await interaction.getAttribute('aria-checked'),'false')
  await p.reload();await panel(p,'theme').waitFor();await tab(p,'界面音效').click()
  assert.equal(await starts(p),0);assert.equal(await notifications.getAttribute('aria-checked'),'true')
  assert.equal(await slider('音量').getAttribute('aria-valuenow'),'99')
  const r=(await f.view()).data.requirements[0]
  await hear(p,async()=>{await f.act('requirement.comment',{id:r.id,revision:r.revision,body:'只触发一次通知'},await f.login(account.username,account.password))})
  const count=await starts(p);await p.waitForTimeout(950);assert.equal(await starts(p),count)
  await tab(p,'主题与配色').click();await hear(p,()=>button(p,'保存主题色').click())
  await p.waitForTimeout(850)
  await f.call('/appearance',{accountId:owner,themeColor:'#030',expectedRevision:(await appearance(f)).revision},f.pm)
  await hear(p,()=>button(p,'保存主题色').click());await button(p,'重新读取').waitFor()
  t.diagnostic('真实跨账号讨论、保存成功及修订冲突均触发输出。首次快照、静音和重复刷新无额外音源')
  await button(p,'重新读取').click();await button(p,/主题色 #003300/i).waitFor()
  await button(p,'恢复默认').click();await button(p,'保存主题色').click()
  await p.locator('html[data-tenant-accent="system"]').waitFor()
  await p.reload();await panel(p,'theme').waitFor()
  await p.setViewportSize({width:390,height:844});await p.emulateMedia({colorScheme:'dark'})
  for(const [key,name] of [['theme','主题与配色'],['radius','组件圆角'],['motion','界面动效'],['sound','界面音效']]){
    await tab(p,name).click();await panel(p,key).waitFor();await noOverflow(p);await snap(p,key+'-390')
    if(key==='theme'){
      await openColor(p);await noOverflow(p);await snap(p,'color-390')
      const box=await p.getByRole('dialog').boundingBox()
      assert.ok(box.y>85&&box.y+box.height<844,JSON.stringify(box))
      await p.keyboard.press('Escape')
    }
  }
  await other.close();await p.close()
})
