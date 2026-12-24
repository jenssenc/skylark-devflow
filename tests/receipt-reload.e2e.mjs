import test from 'node:test'
import assert from 'node:assert/strict'
import {session,web} from '../src/work/workspace.fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:true})
test('断网后关闭弹窗 · 390px 深色可复制操作号，重载后仅在本人原项目中查回 Bug',async t=>{
  const f=await session(t),open=await web(t),p=await open(f,'bugs')
  await p.setViewportSize({width:390,height:844})
  if(await p.locator('html').getAttribute('data-theme')!=='dark')await button(p,'切换深色').click()
  await p.locator('html[data-theme=dark]').waitFor()
  const dialog=p.getByRole('dialog'),issue='批量导出文件列丢失'
  let id,posts=0,gets=0
  p.on('request',req=>{
    if(req.url().endsWith('/commands')&&req.postDataJSON().type==='bug.create'){
      id=req.postDataJSON().operationId;posts++
    }
    if(id&&req.url().endsWith('/operations/'+id))gets++
  })
  await button(p,'提交 Bug').first().click()
  await dialog.getByLabel('复现步骤与实际结果',{exact:true}).fill(issue)
  await dialog.getByLabel('预期结果',{exact:true}).fill('显示全部可见列')
  await p.route('**/operations/*',r=>r.abort(),{times:1})
  await p.route('**/commands',async r=>{assert.equal((await r.fetch()).status(),200);await r.abort()},{times:1})
  await button(dialog,'提交 Bug').click()
  await button(dialog,'核对原操作回执').waitFor()
  assert.ok(id)
  const copy=button(dialog,'复制操作号')
  await copy.waitFor({timeout:3200})
  await p.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>{window.lastCopied=v}}})})
  await copy.focus();await p.keyboard.press('Enter')
  await dialog.locator('[data-copy-state=copied]').waitFor()
  assert.equal(await p.evaluate(()=>window.lastCopied),id)
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
  await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  await p.reload()
  const accountPage=p.locator('main[data-account-page]')
  const account=async()=>{await button(p,'个人中心').click();await accountPage.waitFor()}
  await account()
  await accountPage.getByText(id,{exact:true}).waitFor()
  assert.ok(!(await p.evaluate(()=>JSON.stringify(sessionStorage))).includes(issue))
  await p.goto(f.url+'/?project='+f.projects[0].id+'#pool')
  await account()
  assert.equal(await accountPage.getByText(id,{exact:true}).count(),0)
  await p.goto(f.url+'/?project='+f.project+'#bugs')
  await account()
  await button(accountPage,'核对原操作回执').click()
  const [row]=(await f.view()).data.bugs
  await accountPage.getByText('已提交 · '+row.id,{exact:true}).waitFor()
  assert.equal(posts,1);assert.equal(gets,2)
  assert.equal((await f.view()).data.bugs.length,1)
  await p.reload();await account()
  assert.equal(await accountPage.getByText(id,{exact:true}).count(),0)
})
