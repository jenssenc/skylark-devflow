import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {fixture} from './fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:true})
const sheet=p=>p.getByRole('dialog')
const pick=async(p,label,name)=>{
  await sheet(p).getByRole('combobox',{name}).or(sheet(p).getByLabel(label,{exact:true})).first().click()
  await p.getByRole('option',{name}).click()
}
const post=async(p,label)=>{
  const [response]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/api/admin')&&r.request().method()==='POST'),button(sheet(p),label).click()])
  assert.equal(response.status(),200,label+' '+(await response.json()).error)
  await sheet(p).waitFor({state:'hidden'})
}

test('平台管理 · 创建账号、配置角色、调整授权、两端同步收权、停用和审计', {timeout:65000},async t=>{
  const f=await fixture(null)
  let web,browser
  const errors=[]
  t.after(async()=>{
    try{await browser?.close();await web?.close()}finally{await f.dispose()}
    assert.deepEqual(errors,[])
  })
  web=await preview({configFile:false,build:{outDir:'dist/client'},logLevel:'error',preview:{host:'127.0.0.1',port:0,proxy:{'/api':{target:f.url}}}})
  const url='http://127.0.0.1:'+web.httpServer.address().port+'/'
  browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  async function page(){
    const p=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:970},reducedMotion:'reduce'})
    p.setDefaultTimeout(9500);p.on('pageerror',err=>errors.push(err.message))
    await p.goto(url+'?project='+f.project)
    return p
  }
  const p=await page()
  const tab=name=>p.getByRole('tab',{name}).click()
  const password=randomUUID()
  await button(p,'进入本地工作区').click();await button(p,'个人中心').click()
  await p.locator('main[data-account-page]').waitFor()
  await button(p,'打开平台管理').click()
  await button(p,'新建账号').click()
  for(const [label,value] of [['姓名','协作人甲'],['用户名','participant'],['初始密码',password]])await sheet(p).getByLabel(label,{exact:true}).fill(value)
  await post(p,'创建账号')
  const row=p.getByRole('row').filter({hasText:'participant'})
  await row.getByText('未分配项目').waitFor()
  const other=await page();await other.getByLabel('用户名',{exact:true}).fill('participant')
  await other.getByLabel('密码',{exact:true}).fill(password);await button(other,'登录').click()
  await other.getByText('当前项目不可访问').waitFor()
  await tab(/角色与权限/);await button(p,'新建角色').click()
  await sheet(p).getByLabel('角色名称',{exact:true}).fill('提交者')
  await sheet(p).getByText('提出与编辑需求',{exact:true}).click();await post(p,'保存角色')
  const profile=p.getByRole('row').filter({hasText:'提交者'})
  await profile.getByText('提出与编辑需求',{exact:true}).waitFor()
  await tab(/用户管理/);await button(row,'项目授权').click()
  await pick(p,'授权项目',/新项目/);await pick(p,'分配角色',/提交者/);await post(p,'保存授权')
  await row.getByText(/提交者/).waitFor()
  await button(other,'新建需求').first().waitFor()
  await button(other,'个人中心').click()
  const otherAccount=other.locator('main[data-account-page]');await otherAccount.waitFor()
  await otherAccount.getByText(/提交者/).first().waitFor()
  assert.equal(await otherAccount.locator('.df-ac-rail').getByRole('button',{name:'平台管理',exact:true}).count(),0)
  assert.equal(await button(otherAccount,'打开平台管理').count(),0)
  await button(otherAccount,'返回工作区').click()
  await tab(/角色与权限/);await button(profile,'编辑').click()
  await sheet(p).getByText('提出与编辑需求',{exact:true}).click()
  await sheet(p).getByText(/确认同步更新/).click();await post(p,'保存角色')
  await profile.getByText('仅阅读').waitFor()
  await button(other,'新建需求').first().waitFor({state:'detached'})
  await other.getByText('这个项目还没有需求').first().waitFor()
  const denied=await other.request.post(url+'api'+f.base+'/commands',{data:{type:'requirement.create',payload:{title:'不应保存'},operationId:randomUUID()}})
  assert.equal(denied.status(),403);assert.equal((await f.view()).data.requirements.length,0)
  await tab(/用户管理/);await button(row,'账号管理').click();await button(sheet(p),'停用账号').click();await post(p,'确认停用账号')
  await row.getByText('已停用').waitFor();await button(other,'登录').waitFor()
  await tab(/管理记录/);await p.getByText('停用账号',{exact:true}).waitFor()
  await p.setViewportSize({width:390,height:844});await tab(/用户管理/);await button(row,'账号管理').click();await button(sheet(p),'启用账号').click();await post(p,'确认启用账号')
  await row.getByText('正常').waitFor()
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
})
