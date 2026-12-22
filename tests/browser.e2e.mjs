import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {fixture} from './fixture.mjs'

const out='.runtime/qa'
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'}).first()
const text=(p,name)=>p.getByText(name,{exact:true}).first()
const dialog=p=>p.getByRole('dialog')
const click=(p,name)=>button(p,name).click()
const fill=(p,name,s)=>p.getByLabel(name,{exact:true}).first().fill(s)
async function close(p){await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})}
async function screen(p,key){
  await p.screenshot({path:out+'/'+key+'.png',animations:'disabled',fullPage:true})
}
async function submit(p,name){
  const res=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/api/'))
  await click(dialog(p),name)
  const result=await res
  assert.ok(result.ok(),name+' '+result.status()+' '+(result.ok()?'':await result.text()))
  await dialog(p).waitFor({state:'hidden'})
}
async function pageAt(t){
  await mkdir(out,{recursive:true})
  const f=await fixture(t,{sample:true})
  const web=await preview({configFile:false,build:{outDir:'dist/client'},logLevel:'error',preview:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/api':{target:f.url,changeOrigin:false}}}})
  const root='http://127.0.0.1:'+web.httpServer.address().port+'/'
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  const errors=[]
  const open=async()=>{
    const p=await browser.newPage({viewport:{width:1536,height:960},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
    p.setDefaultTimeout(5500)
    p.on('pageerror',err=>errors.push(err.message))
    p.on('response',r=>{if(r.status()>=500)errors.push(r.url()+' '+r.status())})
    await p.goto(root)
    return p
  }
  const p=await open()
  t.after(async()=>{
    await browser.close();await web.close()
    assert.deepEqual(errors,[])
  })
  return {f,open,p,root}
}

test('Web · 八个模块、项目切换、主题、窄屏及跨角色交付', {timeout:95000}, async t=>{
  const {f,open,p,root}=await pageAt(t)
  try {
    await click(p,'进入本地工作区')
    await text(p,'PM-84').waitFor()
    await screen(p,'board')
    await click(p,'定位列');await dialog(p).getByText(/待测试/).first().waitFor();await close(p)
    await text(p,'列表').click();await p.locator('table').first().waitFor();await screen(p,'list')
    await text(p,'看板').click();await p.locator('.rental-kanban').first().waitFor()
    await p.getByRole('searchbox').first().fill('无匹配结果-231')
    await click(p,'清除筛选');await text(p,'PM-84').waitFor()
    await text(p,'PM-84').click();await text(p,'验收条件').waitFor();await screen(p,'detail')
    await click(p,'专注阅读');await click(p,'退出专注')
    await click(p,'编辑需求');await dialog(p).getByText('需求标题',{exact:true}).waitFor();await close(p)
    await click(p,'提交关联 Bug');await dialog(p).waitFor();await close(p)
    const pages=[['ideas',/^AI 提案/,'提案池'],['pool','需求池','编号'],['mine',/^我的任务/,'全部待办'],['bugs','Bug 管理','BUG-03'],['versions','版本管理','发布须知'],['skills','Skill 管理','分支与环境核对']]
    for(const [key,name,marker] of pages){
      await click(p,name);await p.locator('.canvas').getByText(marker,{exact:false}).first().waitFor();await screen(p,key)
      if(key==='versions'||key==='skills'){
        const buttons=key==='versions'?['发布检查','新建版本','编辑发布须知','代码反查','版本预演']:['类型管理','创建 Skill']
        for(const label of buttons){await click(p,label);await dialog(p).waitFor();await close(p)}
      }
    }
    await click(p,'个人中心');await click(dialog(p),'Agent 授权与运行');await text(p,'纯人工 · 停止新取活').waitFor();await screen(p,'agents')
    for(const label of ['自动化规则','授权 Agent','新建维护任务']){await click(p,label);await dialog(p).waitFor();await close(p)}
    await click(p,'协作空间');await click(dialog(p),/^新项目/);await text(p,'这个项目还没有需求').waitFor();assert.equal(await text(p,'PM-84').count(),0)
    await click(p,'新项目');await click(dialog(p),/^协作空间/);await text(p,'PM-84').waitFor()
    await click(p,'切换深色');await button(p,'切换浅色').waitFor();await screen(p,'dark')
    await p.setViewportSize({width:390,height:844})
    for(const [key,name] of [['board','需求看板'],...pages]){
      await click(p,name);await p.locator('.canvas').waitFor();await screen(p,'mobile-'+key)
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),key+' 宽度溢出')
    }
    await p.setViewportSize({width:1536,height:960});await click(p,'切换浅色')
    await click(p,'需求池');await click(p,'新建需求');await fill(dialog(p),'需求标题','验收会话 · 导出列序');await fill(dialog(p),'需求说明','按当前可见顺序输出')
    await submit(p,'创建需求');await p.reload();await text(p,'验收会话 · 导出列序').click()
    await click(dialog(p),'排期与加急');await submit(p,'确认排期')
    await text(p,'验收会话 · 导出列序').click();await click(p,'拆分子任务');await fill(dialog(p),'子任务名称','按序导出')
    await submit(p,'添加子任务')
    const r=(await f.view()).data.requirements.find(r=>r.title==='验收会话 · 导出列序')
    assert.equal(r.tasks.length,1)
    const tid=r.tasks[0].id
    const password=crypto.randomUUID()
    await f.call(f.base+'/members',{username:'workspace-dev',password,name:'验收开发者',role:'dev'},f.pm)
    const dev=await open()
    await fill(dev,'用户名','workspace-dev');await fill(dev,'密码',password);await click(dev,'登录')
    await button(dev,'个人中心').waitFor()
    await p.goto(root+'#detail/'+tid);await button(dialog(p),'确认领取').waitFor()
    await dev.goto(root+'#detail/'+tid);await submit(dev,'确认领取')
    await text(dialog(p),'领取冲突').waitFor();await screen(p,'conflict')
    await click(dialog(p),'刷新待办');await dialog(p).waitFor({state:'hidden'})
    await dev.goto(root+'#detail/'+tid);await fill(dialog(dev),'提交标识','accepted-42')
    await fill(dialog(dev),'自测说明','三组列序一致');await submit(dev,'提交联调')
    await p.locator('.detail').getByText(/accepted-42/).first().waitFor()
    await p.goto(root+'#detail/'+tid);await fill(dialog(p),'验证证据','第二身份复核通过');await submit(p,'提交验证结论')
    await click(p,'产品验收');await submit(p,'确认验收')
    await p.reload();await p.locator('.detail').getByText('已验收',{exact:true}).first().waitFor()
    assert.equal((await f.view()).data.requirements.find(x=>x.id===r.id).acceptance.tasks[0].code,'accepted-42')
    t.diagnostic('已保存 8 个主页面、暗色、移动端和 Agent 入口截图。PG 内身份分离，刷新后保留签收证据。')
  }catch(err){
    console.error('页面',p.url(),(await p.locator('body').innerText()).slice(-420))
    await screen(p,'failure');throw err
  }
})
