// Run with node --test src/work/workspace.e2e.mjs. Compile the current UI in
// memory to avoid racing the shared dist. Only static assets and preview pages
// are served here. Every API and SSE call uses the real fixture and PG schema.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {readFile,readdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {build} from 'vite'
import {fixture,ref} from '../../tests/fixture.mjs'

const role=(p,name,kind='button')=>p.getByRole(kind,{name,exact:typeof name==='string'})
const click=(p,name,kind)=>role(p,name,kind).click()
const visible=(p,s)=>p.getByText(s,{exact:true}).first().waitFor()
const fill=(p,label,value)=>p.getByLabel(label,{exact:true}).fill(value)
const dialog=p=>p.getByRole('dialog')
async function submit(p,name,command) {
  const response=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type===command)
  await click(dialog(p),name)
  const result=await response
  assert.ok(result.ok(),name+' '+result.status()+' '+(result.ok()?'':await result.text()))
  await dialog(p).waitFor({state:'hidden'})
  return (await result.json()).result
}
async function choose(p,label,option){
  await click(dialog(p),label,'combobox')
  await click(p,option,'option')
}
async function web(t){
  const bundle=await build({logLevel:'silent',configLoader:'native',build:{write:false,copyPublicDir:false}})
  const files=new Map((Array.isArray(bundle)?bundle[0]:bundle).output.map(a=>['/'+a.fileName,a.code||a.source]))
  for (const name of await readdir('public/brand')) if(name.endsWith('.svg'))files.set('/brand/'+name,await readFile('public/brand/'+name))
  files.set('/baseline.html','<!DOCTYPE html><meta charset=utf-8><p>原版导出</p>')
  files.set('/candidate.html','<!DOCTYPE html><meta charset=utf-8><p>候选版本</p>')
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  const errors=[]
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[])})
  return async (f,route,account)=>{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('response',r=>{if(r.status()>=500)errors.push(r.status()+' '+r.url())})
    await page.route('**/*',async request=>{
      const {origin,pathname}=new URL(request.request().url())
      if(origin!==f.url)return request.abort()
      if(pathname.startsWith('/api/'))return request.continue()
      const path=pathname==='/'?'/index.html':pathname
      const contentType=path.endsWith('.html')?'text/html; charset=utf-8':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.js')?'text/javascript':'text/css'
      return request.fulfill({status:files.has(path)?200:404,contentType,body:files.get(path)||''})
    })
    await page.goto(f.url+'/?project='+f.project+'#'+route)
    if(!account)await click(page,'进入本地工作区')
    else {
      await fill(page,'用户名',account.username);await fill(page,'密码',account.password);await click(page,'登录')
    }
    await page.locator('header.work-header').waitFor()
    return page
  }
}

const isolated={timeout:90000,skip:process.env.DEVFLOW_DATABASE_URL?'仅在 DevFlow 私有套接字上验证':false}
test('研发工作台 · 当前前端与独立 PG 项目',isolated,async t=>{
  const open=await web(t)
  await t.test('搜索定位与焦点恢复、跨身份抢单、协助、按条款独立验证和复验',async t=>{
    const f=await fixture(t)
    const member={name:'开发者乙',username:'dev-check',password:randomUUID(),role:'dev'}
    await f.call(f.base+'/members',member,f.pm)
    const version=await f.act('version.create',{name:'2.1.0',date:'2030-01-01'})
    const r=await f.act('requirement.create',{title:'导出验证',version:version.name,criteria:['权限','顺序']})
    const task=await f.act('task.create',{req:r.id,revision:r.revision,title:'提供可见列',end:'数据'})
    const p=await open(f,'detail/'+task.id)
    const dev=await open(f,'detail/'+task.id,member)
    await role(dialog(p),'确认领取').waitFor()
    await submit(dev,'确认领取','task.claim')
    await visible(dialog(p),'领取冲突')
    assert.equal(await role(dialog(p),'确认领取').isDisabled(),true)
    await click(dialog(p),'刷新待办');await dialog(p).waitFor({state:'hidden'})
    const card=/提供可见列 NEW-/
    await click(dev,card);await click(dialog(dev),'请求协助')
    await fill(dialog(dev),'需要对方做什么','确认导出权限')
    await submit(dev,'发送协助请求','task.assist')
    await click(p,/提供可见列 NEW-.*待协助/)
    await fill(dialog(p),'处理结果','已同步权限')
    await submit(p,'解除协助','task.resume')
    await click(dev,/提供可见列 NEW-.*进行中/)
    await fill(dialog(dev),'提交标识','commit-v1');await fill(dialog(dev),'自测说明','测试导出成功')
    await submit(dev,'提交联调','task.deliver')
    await click(p,/提供可见列 NEW-.*待联调/)
    await click(dialog(p),'顺序','checkbox');await fill(dialog(p),'验证证据','隐藏列不导出')
    const partial=await submit(p,'提交验证结论','task.verify')
    assert.deepEqual(partial.needsReview,['顺序'])
    await click(p,'产品验收');assert.equal(await role(dialog(p),'确认验收').isDisabled(),true);await click(dialog(p),'取消')
    await click(p,/提供可见列 NEW-.*待测试/)
    await fill(dialog(p),'验证证据','列序一致');await submit(p,'提交验证结论','task.verify')
    await click(p,'产品验收');await submit(p,'确认验收','requirement.accept')
    await click(p,'需求看板');await p.setViewportSize({width:390,height:844})
    await p.getByRole('searchbox').fill(task.id)
    const selected=role(p,/导出验证, NEW-/)
    await p.waitForFunction(()=>{
      const rect=document.querySelector('[data-card-id]')?.getBoundingClientRect()
      return rect&&rect.left>=0&&rect.right<=innerWidth
    })
    await selected.press('Enter');await click(p,'返回看板')
    await p.waitForFunction(()=>!!document.activeElement?.hasAttribute('data-card-id'))
    assert.equal(await p.getByRole('searchbox').inputValue(),task.id)
    await selected.press('Enter');await click(p,card);await click(dialog(p),'要求复验')
    await click(dialog(p),'顺序','checkbox');await fill(dialog(p),'复验原因','验证环境已切换')
    const again=await submit(p,'确认复验','task.invalidate')
    assert.deepEqual(again.needsReview,['顺序'])
    assert.equal(again.rounds[0].checks.length,2)
    const row=(await f.view()).data.requirements[0]
    assert.equal(row.acceptance,undefined);assert.equal(row.acceptances.length,1)
    assert.equal(row.tasks[0].owner,member.name)
    await Promise.all([dev.close(),p.close()])
  })

  await t.test('依赖图、双预览圈选、本轮反馈与关联交付失效、过期只读',async t=>{
    const f=await fixture(t)
    const dev=await f.newUser('dev-preview','导出开发','dev')
    const version=await f.act('version.create',{name:'2.2.0',date:'2030-01-01'})
    const r=await f.act('requirement.create',{title:'导出对比',version:version.name,criteria:['字段正确'],baseline:f.url+'/baseline.html'})
    const current=async()=> (await f.view()).data.requirements[0]
    const make=async(title,dependsOn,expiresAt)=>{
      const item=await f.act('task.create',{req:r.id,revision:(await current()).revision,title,owner:'导出开发',end:'前端',dependsOn})
      const d=await f.act('task.deliver',{...ref(item),code:'commit-'+title,build:'build-'+title,evidence:'导出校验',preview:f.url+'/candidate.html',expiresAt,path:'列表导出'},dev)
      return f.act('task.verify',{...ref(d),pass:true,evidence:'独立检查'})
    }
    const a=await make('导出接口',[]), b=await make('导出界面',[a.id],'2020-01-01T00:00:00Z')
    const p=await open(f,'detail/'+r.id)
    await p.getByText('依赖与工作范围',{exact:true}).click()
    await click(p.locator('.work-graph'),new RegExp(a.id))
    await visible(p,'含间接依赖，前置 0 项，后续 1 项。当前交付退回后需复验 '+b.id)
    await click(p,'预览交付');await choose(p,'并排对照','线上基线')
    await click(p.locator('.work-view').first(),'加载预览');await click(p.locator('.work-view').last(),'加载预览')
    const frames=p.locator('iframe')
    await visible(frames.first().contentFrame(),'候选版本');await visible(frames.last().contentFrame(),'原版导出')
    assert.equal(await frames.first().getAttribute('sandbox'),'allow-scripts')
    await click(dialog(p),'圈选问题')
    const box=await p.locator('.work-draw').boundingBox()
    await p.mouse.move(box.x+20,box.y+40);await p.mouse.down();await p.mouse.move(box.x+160,box.y+120);await p.mouse.up()
    await fill(dialog(p),'反馈说明','字段缺失')
    const result=await submit(p,'退回返工','task.feedback')
    const feedback=result.rounds[0].feedback[0]
    assert.equal(feedback.build,a.build);assert.equal(feedback.criterion,'字段正确');assert.equal(feedback.path,'列表导出')
    assert.match(feedback.region,/140 × 80 px/);assert.match(feedback.device,/×/)
    const updated=await current()
    assert.equal(updated.tasks[0].state,'待返工');assert.deepEqual(updated.tasks[1].needsReview,['字段正确'])
    await click(p,'预览交付');await choose(p,'当前预览',new RegExp(b.id))
    await visible(dialog(p),'此预览已过期');await visible(dialog(p),'导出校验')
    assert.equal(await frames.count(),0);await p.close()
  })

  await t.test('同一构建改验收范围后不提交隐藏的旧条款，也不自动勾选新条款',async t=>{
    const f=await fixture(t)
    const dev=await f.newUser('dev-scope','导出开发','dev')
    const version=await f.act('version.create',{name:'2.4.0',date:'2030-01-01'})
    const r=await f.act('requirement.create',{title:'切换验收范围',version:version.name,criteria:['旧列序','字段权限']})
    const item=await f.act('task.create',{req:r.id,revision:r.revision,title:'导出报表',owner:'导出开发',end:'前端'})
    const delivery=await f.act('task.deliver',{...ref(item),code:'build-4',evidence:'自测通过',criteria:['旧列序','字段权限','千行样本']},dev)
    await f.act('task.integrate',ref(delivery),dev)
    const p=await open(f,'detail/'+item.id)
    const sheet=dialog(p)
    await click(sheet,'字段权限','checkbox')
    await fill(sheet,'验证证据','千行样本通过')
    const current=(await f.view()).data.requirements[0]
    await f.act('requirement.edit',{...ref(current),criteria:['新列序','字段权限']})
    await visible(sheet,'内容或归属已变更')
    assert.equal(await role(sheet,'提交验证结论').isDisabled(),true)
    await click(sheet,/^已核对/)
    assert.equal(await role(sheet,'旧列序','checkbox').count(),0)
    assert.equal(await role(sheet,'新列序','checkbox').isChecked(),false)
    assert.equal(await role(sheet,'字段权限','checkbox').isChecked(),false)
    assert.equal(await role(sheet,'千行样本','checkbox').isChecked(),true)
    assert.equal(await sheet.getByLabel('验证证据').inputValue(),'千行样本通过')
    await click(sheet,'千行样本','checkbox')
    assert.equal(await role(sheet,'提交验证结论').isDisabled(),true)
    await click(sheet,'千行样本','checkbox')
    const partial=await submit(p,'提交验证结论','task.verify')
    assert.deepEqual(partial.rounds[0].checks[0].criteria,['千行样本'])
    assert.deepEqual(partial.needsReview,['新列序','字段权限'])
    await click(p,/导出报表 NEW-.*待测试/)
    await fill(sheet,'验证证据','新列序和权限通过')
    await submit(p,'提交验证结论','task.verify')
    await click(p,/导出报表 NEW-.*已完成/)
    await click(sheet,'要求复验')
    assert.equal(await role(sheet,'旧列序','checkbox').count(),0)
    for(const term of ['新列序','字段权限','千行样本'])await role(sheet,term,'checkbox').waitFor()
    await click(sheet,'取消')
    await click(p,'预览交付')
    assert.equal(await sheet.getByLabel('验收条款',{exact:true}).inputValue(),'新列序')
    await click(sheet,'取消')
    await click(p,'产品验收')
    const accepted=await submit(p,'确认验收','requirement.accept')
    assert.equal(accepted.acceptance.scopeRevision,2)
    assert.deepEqual(accepted.tasks[0].rounds[0].criteria,['旧列序','字段权限','千行样本'])
    await p.close()
  })

  await t.test('未读筛选只标记当前讨论，离开时保留草稿，旧修订不会覆盖新内容',async t=>{
    const f=await fixture(t)
    const member=await f.newUser('work-comment','讨论人','dev')
    const version=await f.act('version.create',{name:'2.3.0',date:'2030-01-01'})
    const add=async title=>{
      const r=await f.act('requirement.create',{title,version:version.name,attachments:[{name:'清单',url:f.url+'/baseline.html'}]})
      return f.act('requirement.comment',{...ref(r),body:title+'的讨论'},member)
    }
    const first=await add('历史记录'),second=await add('筛选导出')
    const p=await open(f,'detail')
    await click(p,'未读 2');await click(p,'讨论 1','tab')
    await visible(p,'筛选导出的讨论');await role(p,'未读 1').waitFor()
    const current=async id=>(await f.view()).data.requirements.find(row=>row.id===id)
    const other=await current(first.id)
    assert.equal(Object.keys(other.reads).length,0)
    assert.equal(p.url().split('#')[1],'detail/'+second.id)
    await fill(p,'添加讨论','未完成的回复')
    await click(p,'记录','tab');await click(p,'讨论 1','tab')
    assert.equal(await p.getByLabel('添加讨论').inputValue(),'未完成的回复')
    await click(p,'发布评论');await visible(p,'未完成的回复')
    await click(p,'编辑需求');await click(dialog(p),'标记为加急','checkbox')
    const row=await current(second.id)
    await f.act('requirement.edit',{...ref(row),title:'筛选和列序'})
    await visible(dialog(p),'内容或归属已变更');assert.equal(await role(dialog(p),'保存修改').isDisabled(),true)
    await click(dialog(p),/^已核对/)
    const updated=await submit(p,'保存修改','requirement.edit')
    assert.equal(updated.urgent,true);assert.equal(updated.title,'筛选和列序')
    assert.equal(updated.scopeRevision,row.scopeRevision+1)
    assert.equal(Object.keys((await current(first.id)).reads).length,0)
    await p.close()
  })
})
