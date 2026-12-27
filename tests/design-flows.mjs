// 只读离线设计稿。无需业务环境、账号、数据库或外部 Agent。
import assert from 'node:assert/strict'
import {existsSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {join,resolve} from 'node:path'
import {runInNewContext} from 'node:vm'
import {chromium} from 'playwright'
const dir=fileURLToPath(new URL('../docs/UXD-前端设计与工作体验/设计稿/',import.meta.url)), scratch=process.env.DEVFLOW_DESIGN_CAPTURE?resolve(process.env.DEVFLOW_DESIGN_CAPTURE,'pm-design'):resolve(dir,'../../../.runtime/pm-design')
mkdirSync(scratch,{recursive:true})
const url=(f)=>pathToFileURL(join(dir,f)).href, bundle=url('DevFlow-交互设计稿.html'), source=url('设计源文件/DevFlow-页面源码.html')
const context={screens:[]};context.window=context;runInNewContext(readFileSync(join(dir,'设计源文件/画面目录.js'),'utf8'),context)
const rows=context.screens.filter(([id])=>id.startsWith('pm-'))
export async function checkDesignFlows(){
const errors=[],audit=[]
const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
try{
 const p=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});p.setDefaultTimeout(4000)
 p.on('pageerror',e=>{errors.push([p.url().split('#').pop(),e.message]);console.log('页面异常',errors.at(-1))})
 p.on('requestfailed',r=>errors.push([r.url().slice(-120),r.failure()?.errorText]))
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('离线稿发生外部请求 '+r.url())})
 const load=async(id,path=bundle,theme='light')=>{await p.goto(path+'?test='+id+'#'+id+'&mode='+theme);await p.locator('main[data-pm="'+id+'"]').waitFor();await p.evaluate(()=>new Promise(cb=>requestAnimationFrame(()=>requestAnimationFrame(cb))))}
 const btn=t=>p.getByRole('button',{name:t,exact:true}),click=async t=>btn(t).click(), body=()=>p.locator('main.pm').innerText()
 const want=async value=>assert((await body()).includes(value),'未找到 '+value+' · '+(await body()).slice(-300))
 {
 for(const [file,both]of [['DevFlow-设计总览.html',true],['设计源文件/DevFlow-画册源码.html',false]]){
  await p.goto(url(file)+'#pm-today&mode='+(both?'both':'light'));await p.locator('#items button').first().waitFor();assert.equal(await p.locator('#items button').count(),context.screens.length)
  for(const f of p.frames().slice(1))await f.locator('main.pm').waitFor()
  assert.equal(p.frames().length,both?3:2)
  await p.locator('#find').fill('场景分歧');await p.locator('#p53').click();await p.frameLocator('iframe').first().locator('main[data-pm="pm-diff"]').waitFor();await p.locator('#next').click();await p.frameLocator('iframe').first().locator('main[data-pm="pm-decision"]').waitFor()
 }
 const normal=new Map()
 for(const [w,h,mode,file]of [[1440,900,'light',bundle],[1440,900,'dark',bundle],[390,844,'light',bundle],[1280,720,'light',bundle],[2560,1228,'light',bundle],[1440,900,'light',source]]){
  await p.setViewportSize({width:w,height:h})
  for(const [i,[id,,title]]of rows.entries()){
   await load(id,file,mode);assert((await p.title()).startsWith(title+' · '),id)
   const info=await p.evaluate(()=>{
    const node=document.querySelector('main.pm'), outer=node.parentElement
    const clipped=[node,...node.querySelectorAll('*')].filter(el=>el.clientWidth>6&&el.scrollWidth>el.clientWidth+3&&!['auto','scroll'].includes(getComputedStyle(el).overflowX)&&!['svg','INPUT','TEXTAREA'].includes(el.tagName)&&!el.closest('svg'))
    return {heading:node.querySelector('h1').textContent,words:node.innerText.replace(/\s/g,''),bg:getComputedStyle(document.body).backgroundColor,overflow:outer.scrollWidth-outer.clientWidth,top:outer.scrollTop,bad:clipped.map(el=>[el.className||el.tagName,el.scrollWidth-el.clientWidth]).slice(0,8)}
   });assert.doesNotMatch(info.words,/undefined|\bNaN\b/);assert(info.heading);assert(info.top===0,id+' 初始滚动位置 '+info.top)
   if(!normal.has(id))normal.set(id,info)
   if(w===1440){assert.equal(info.words,normal.get(id).words,id+' 正文不同');if(mode==='dark')assert.notEqual(info.bg,normal.get(id).bg)}
   if(file===bundle){const tag=w+'-'+mode;const fileName=tag+'-'+(46+i)+'.png';if(w===1440||w===390)await p.screenshot({path:join(scratch,fileName),animations:'disabled'})
   if(info.bad.length||info.overflow>1)console.log(tag,id,info.overflow,JSON.stringify(info.bad));audit.push({id,tag,overflow:info.overflow,bad:info.bad})}
  }
  console.log(w,h,mode,file===source?'编辑源':'离线稿',rows.length)
 }
 writeFileSync(join(scratch,'layout.json'),JSON.stringify(audit,null,2))
 assert(!audit.some(i=>i.overflow>1||i.bad.length),'存在未处理的横向溢出');assert.equal(audit.length,150)
 }
 {
 await p.setViewportSize({width:1440,height:900});await load('pm-today');await click('处理分歧');await want('导出全部 62 行')
 for(let i=0;i<3;i++){
  await click('处理下一处');await p.locator('.pmSelects > button').nth(i?2:1).click();await p.locator('textarea').fill('保留原有操作语义，排除不再可见的字段。');await click('写入验收示例');await want('等待收件')
 }
 await click('读取样例收件回执');await want('执行端已收件');await click('查看预演');await want('22');await click('确认离线计划');await want('已安排');await click('取消离线计划')
 console.log('裁决 → 确认收件 → 22 项预演 → 确认与取消')
 await load('pm-portfolio');await click('重新读取');await want('跨时区邀请');await btn('处理').first().click();await click('模拟权限变化');await want('已退出这条记录');await click('返回跨产品决策');assert(!(await body()).includes('知识库'))
 await load('pm-decision');await p.locator('textarea').fill('保留理由样例');await click('模拟修订已变化');await click('核对新修订');assert.equal(await p.locator('textarea').inputValue(),'保留理由样例')
 await load('pm-down');await click('查询原回执');await click('读取重连结果');await click('重新发送');await want('已发送')
 console.log('跨产品失权、保留旧理由、中断查回执')
 await load('pm-map');await p.locator('input[type=search]').fill('字段权限');await click('查看功能详情');await click('发起变更');await click('保留需求草稿');await want('改造草稿')
 await load('pm-branches');await click('体验盲评');for(const n of ['甲','乙','丙','丁']){
  await p.locator('.pmTrialTabs button').filter({hasText:n}).click();await click('导出');if(await btn('确认导出').count())await click('确认导出');await want('周报.csv');assert(!(await body()).includes('执行者'))
 }
 await p.locator('textarea').fill('第一轮评审');await click('选择当前体验并揭示');await want('执行者');await p.locator('.pmTrialTabs button').first().click();await p.locator('textarea').fill('成本较低');await p.locator('.pmSplit aside button, .pmSplit .pmStack button').filter({hasText:/^保留现状$|^记录选择$/}).last().click();await want('成本较低')
 await click('组合方案');assert(await btn('生成组合草稿').isDisabled());await p.locator('.pmPicks button').nth(1).click();await click('生成组合草稿');await click('补充预算');await p.locator('input[type=number]').first().fill('40');await p.locator('input[type=number]').last().fill('25');await p.getByRole('checkbox').click();await click('创建分支');await want('待领取');console.log('地图改造、四方案盲评与改选、组合冲突及预算')
 await load('pm-cost');await want('1.75～2.25 人天');await want('可能超出 0.25 人天')
 const capacity=async name=>{await p.getByRole('combobox',{name:'剩余工时'}).click();await p.getByRole('option',{name,exact:true}).click()}
 await capacity('1.5 人天');await want('至少超出 0.25 人天');await click('保存预演');await want('直接插单 · 1.5 人天')
 await capacity('2.5 人天');await want('余量 ≥ 0.25 人天');await capacity('容量未知');await want('缺少剩余工时')
 assert.doesNotMatch(await body(),/小时|\d\s*h\b/)
 await load('pm-rule');await click('安排复验');await click('确认安排');await click('今日');assert(!(await body()).includes('核对影响'))
 await load('pm-replay');await click('逐步对照');await click('下一步');await want('减少三次翻页');await click('从头回放');await want('相同角色与筛选条件')
 console.log('复验与今日同步、历史操作逐帧对照')
 }
 assert.deepEqual(errors,[]);console.log('浏览器检查通过，离线稿未请求外部资源')
}finally{await browser.close()}
}
