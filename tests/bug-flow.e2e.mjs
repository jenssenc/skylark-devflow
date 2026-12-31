import test from 'node:test'
import {withHours} from './wh-mode.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {session,web} from '../src/work/workspace.fixture.mjs'
import {ref} from './fixture.mjs'

const dialog=p=>p.getByRole('dialog').last()
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const field=(p,name)=>dialog(p).getByLabel(name,{exact:true})
const tab=(p,name)=>p.getByRole('tab',{name:new RegExp('^'+name)})
const shot=(p,key)=>process.env.DF_BUG_CAPTURE_DIR && p.screenshot({path:process.env.DF_BUG_CAPTURE_DIR+'/'+key+'.png',animations:'disabled'})
async function attach(p,name,count=1){
  const media=dialog(p).locator('.bug-media-field')
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')
  await media.locator('input[type=file]').setInputFiles({name,mimeType:'image/png',buffer:png})
  await media.getByText('已上传 '+count+' / 10',{exact:true}).waitFor()
}
async function send(page,name,type,state){
  const result=page.waitForResponse(r=>r.url().endsWith('/commands') && r.request().postDataJSON()?.type==='bug.'+type)
  await button(dialog(page),name).click()
  const res=await result,body=await res.json()
  assert.equal(res.status(),200,body.error)
  assert.equal(body.result.state,state)
  await page.getByRole('dialog').waitFor({state:'hidden'})
  return body.result
}

test('Bug 实页 · 预指派、挂起恢复、独立驳回、再次提交、关闭、重开与撤销', {timeout:120000},async t=>{
  const f=await session(t),open=await web(t)
  const dev={name:'修复同事',role:'dev',username:'bug-dev',password:randomUUID()}
  await f.call(f.base+'/members',dev,f.pm)
  const p=await open(f,'bugs')
  const title='筛选后第二页显示了隐藏列'
  await button(p,'提交 Bug').first().click()
  await field(p,'复现步骤与实际结果').fill(title)
  await field(p,'预期结果').fill('只显示所选列')
  await attach(p,'原始问题.png')
  await dialog(p).getByRole('checkbox',{name:'阻塞上线'}).click()
  await dialog(p).getByRole('combobox',{name:'预指派修复人'}).click()
  await p.getByRole('option',{name:dev.name}).click()
  const b=await send(p,'提交 Bug','create','待领取')
  assert.equal(b.owner,dev.name)
  await button(p,'提交 Bug').first().click()
  await field(p,'问题标题').fill(title)
  await field(p,'复现步骤与实际结果').fill('移动端也出现同样的问题')
  await attach(p,'补充复现.png')
  await button(dialog(p),'补充复现').click()
  await dialog(p).getByText('已保留到原缺陷 '+b.id,{exact:true}).waitFor()
  await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})
  assert.equal((await f.view()).data.bugs.length,1)
  const select=async (page=p)=>{await button(page,title).click();await dialog(page).waitFor()}
  async function manage(name,state,type,reason){
    await select();await button(dialog(p),name).click()
    if(reason)await field(p,name+'原因').fill(reason)
    return send(p,'确认'+name,type,state)
  }
  await select();assert.equal(await button(dialog(p),'领取修复').count(),0)
  await p.keyboard.press('Escape')
  await p.locator('.bugTable tbody tr').filter({hasText:title}).locator('td').nth(4).click()
  await dialog(p).getByText(title,{exact:true}).first().waitFor()
  if(withHours){
    await button(dialog(p),'登记工时').click()
    const wh=p.getByRole('dialog',{name:'登记工时'})
    await wh.waitFor()
    assert.equal(new URL(p.url()).hash,'#bugs/'+b.id)
    await shot(p,'bug-quick-hours')
    await wh.getByRole('button',{name:'0.5 人天'}).click()
    await wh.getByRole('button',{name:'保存工时'}).click()
    await wh.waitFor({state:'hidden'})
  }
  await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})
  await manage('挂起','已挂起','suspend','等待样本')
  await button(p,'只看阻塞').click()
  await manage('恢复','待领取','resume')
  const d=await open(f,'mine',dev)
  await d.setViewportSize({width:390,height:844})
  await tab(d,'待我修复').click();await select(d)
  const claimed=await send(d,'领取修复','claim','修复中')
  assert.ok(claimed.claimedAt)
  for(const n of [1,2]){
    await select(d)
    if(n===2)await dialog(d).getByText('第二页仍有隐藏列',{exact:true}).waitFor()
    await field(d,'修复说明').fill('修复列过滤并自测第 '+n+' 次')
    await field(d,'修复提交').fill('change-'+n)
    await field(d,'构建标识').fill('candidate-'+n)
    await attach(d,'修复-'+n+'.png')
    if(n===1){
      await button(dialog(d),'交回队列').click()
      await field(d,'交回原因').waitFor()
      await d.keyboard.press('Escape')
      await field(d,'修复说明').waitFor()
      assert.equal(await button(dialog(d),'移除 修复-1.png').count(),1,'取消交回，已上传的修复附件仍须可见、可移除')
      await attach(d,'自测.png',2)
    }
    await send(d,n===1?'提交复测':'重新提交复测','fix','待复测')
    await button(d,title).waitFor({state:'hidden'})
    await p.locator('.bugTable tbody').getByText('待复测',{exact:true}).waitFor()
    await select();await button(dialog(p),'开始复测').click()
    await button(dialog(p),'查看图片 修复-'+n+'.png').waitFor()
    await field(p,'复测结果与依据').fill(n===1?'第二页仍有隐藏列':'核对全部分页通过')
    await attach(p,'复测-'+n+'.png')
    await shot(p,'review-'+n)
    const result=await send(p,n===1?'退回修复':'通过并关闭','retest',n===1?'复测驳回':'已关闭')
    assert.equal(result.rounds.length,n)
    assert.equal(result.rounds.at(-1).pass,n===2)
    assert.equal(result.rounds.at(-1).build,'candidate-'+n)
    assert.equal(result.rounds.at(-1).retestMedia[0].name,'复测-'+n+'.png')
  }
  assert.equal(await button(p,title).count(),0,'关闭后不应再列入只看阻塞')
  await button(p,'只看阻塞').click()
  const reopened=await manage('重新打开','待领取','reopen','新入口复现')
  assert.equal(reopened.owner,'');assert.equal(reopened.rounds.length,2)
  await p.reload()
  await p.locator('.bug-media-count').filter({hasText:/^7$/}).waitFor()
  await select()
  const names=['原始问题.png','补充复现.png','修复-1.png','自测.png','复测-1.png','修复-2.png','复测-2.png']
  assert.deepEqual(await dialog(p).locator('.bug-media-name').allTextContents(),names)
  for(const name of names){
    const card=button(dialog(p),'查看图片 '+name)
    await card.click()
    const img=p.locator('.bug-lightbox img.bug-lightbox-media')
    await img.waitFor()
    assert.equal(await img.evaluate(async el=>{await el.decode();return el.naturalWidth}),1)
    await p.keyboard.press('Escape');await img.waitFor({state:'hidden'})
  }
  await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})
  await button(p,'只看阻塞').click()
  await shot(p,'reopened')
  await manage('撤销','已撤销','cancel','与另一问题重复')
  assert.equal(await button(p,title).count(),0,'撤销后不应再列入只看阻塞')
  assert.deepEqual(await p.locator('.ex-page [role=tab] .tabname').evaluateAll(rows=>rows.map(x=>x.firstChild.textContent)),
    ['全部','待我处理','待领取','修复中','待复测','复测驳回','已关闭','已挂起','已撤销'])
})

test('Bug 实页 · 修复成功后单独重试工时，撤销待复测问题不留下假待办', {timeout:120000},async t=>{
  const f=await session(t),open=await web(t)
  const b=await f.act('bug.create',{title:'列宽不能保存',desc:'调整后刷新丢失',expect:'列宽保留'})
  await f.act('bug.claim',ref(b))
  const p=await open(f,'bugs/'+b.id)
  await field(p,'修复说明').fill('写入列宽，刷新后核对成功')
  if(withHours){
    await button(dialog(p),'记本次工时').click()
    await dialog(p).getByLabel('本次实际工时（人天）').fill('0.5')
  }else assert.equal(await button(dialog(p),'记本次工时').count(),0)
  const attempts=[]
  let fixes=0
  p.on('request',r=>{if(r.url().endsWith('/commands')&&r.postDataJSON()?.type==='bug.fix')fixes++})
  await p.route('**/wh/entries',route=>{
    if(route.request().method()!=='POST')return route.fallback()
    attempts.push(route.request().postDataJSON())
    if(attempts.length===1)return route.fulfill({status:409,json:{code:'REVISION_CONFLICT',error:'工时登记未完成'}})
    return route.fallback()
  })
  await button(dialog(p),'提交复测').click()
  if(withHours){
    const retry=button(dialog(p),'重试登记工时')
    await retry.waitFor()
    await shot(p,'retry')
    assert.equal(await retry.isEnabled(),true,'修复已提交，工时重试应可用')
    assert.equal(await dialog(p).getByText('记录已更新，草稿仍在').count(),0)
    await retry.click()
  }
  await dialog(p).waitFor({state:'hidden'})
  assert.equal(fixes,1)
  assert.equal(attempts.length,withHours?2:0)
  if(withHours){
    assert.deepEqual(attempts[0],attempts[1]);assert.equal(attempts[1].targetId,b.id)
    const week=(await f.call('/wh/week?projectId='+f.project+'&date='+attempts[1].workDate,undefined,f.pm)).json
    assert.equal(attempts[1].personDays,0.5)
    assert.equal('minutes' in attempts[1],false)
    assert.deepEqual(week.dayEntries.map(e=>[e.targetKind,e.targetId,e.minutes,e.personDays]),[['bug',b.id,240,0.5]])
  }
  const fixed=(await f.view()).data.bugs[0]
  assert.equal(fixed.rounds.length,1)
  const canceled=await f.act('bug.cancel',{...ref(fixed),reason:'不再需要这个入口'})
  await f.act('bug.reopen',{...ref(canceled),reason:'恢复原入口'})
  await p.reload();await button(p,b.title).click()
  await shot(p,'history')
  assert.equal(await dialog(p).getByText('待复测',{exact:true}).count(),0)
  await dialog(p).getByText('复测已撤销',{exact:true}).waitFor()
})

test('Bug 实页 · 提报人、PM 可编辑缺陷字段与附件，非提报开发与已关闭缺陷不可编辑', {timeout:120000},async t=>{
  const f=await session(t),open=await web(t)
  const dev1={name:'提报研发',role:'dev',username:'bug-edit-dev1',password:randomUUID()}
  const dev2={name:'协作成员',role:'dev',username:'bug-edit-dev2',password:randomUUID()}
  await f.call(f.base+'/members',dev1,f.pm)
  await f.call(f.base+'/members',dev2,f.pm)
  const dev1Auth=await f.login(dev1.username,dev1.password)
  const dev2Auth=await f.login(dev2.username,dev2.password)

  // 1. dev1 submits a bug with an attachment
  const d1=await open(f,'bugs',dev1)
  await button(d1,'提交 Bug').first().click()
  await field(d1,'复现步骤与实际结果').fill('导出表格缺少金额列')
  await field(d1,'预期结果').fill('显示完整金额列')
  await attach(d1,'原图.png')
  const created=await send(d1,'提交 Bug','create','待领取')
  assert.equal(created.media.length,1)

  // 2. dev2 (non-author dev) cannot see Edit button and API rejects bug.edit
  const d2=await open(f,'bugs/'+created.id,dev2)
  await dialog(d2).waitFor()
  assert.equal(await button(dialog(d2),'编辑').count(),0)
  const denied=await f.call(f.base+'/commands',{type:'bug.edit',operationId:randomUUID(),payload:{...ref(created),title:'越权修改'}},dev2Auth,403)
  assert.equal(denied.json.code,'FORBIDDEN')

  // 3. PM opens dev1's bug, edits fields + keeps dev1's media + adds a new image + pre-assigns dev2
  const p=await open(f,'bugs/'+created.id)
  const pmErrors=[]
  p.on('console',m=>{if(m.type()==='error')pmErrors.push(m.text())})
  await dialog(p).waitFor()
  await button(dialog(p),'编辑').click()
  await dialog(p).getByRole('heading',{name:'编辑缺陷 · '+created.id}).waitFor()
  await field(p,'问题标题').fill('导出表格缺少金额与税率列')
  await field(p,'复现步骤与实际结果').fill('点击导出后，金额列和税率列均未出现在文件中')
  await field(p,'预期结果').fill('导出结果完整包含金额与税率两列')
  await dialog(p).getByRole('combobox',{name:'优先级'}).click()
  await p.getByRole('option',{name:'高'}).click()
  await dialog(p).getByRole('checkbox',{name:'阻塞上线'}).click()
  await attach(p,'补图.png',2)
  await dialog(p).getByRole('combobox',{name:'预指派修复人'}).click()
  await p.getByRole('option',{name:dev2.name}).click()
  const editRes=p.waitForResponse(r=>r.url().endsWith('/commands') && r.request().postDataJSON()?.type==='bug.edit')
  await button(dialog(p),'保存修改').click()
  const edited=(await (await editRes).json()).result
  assert.equal(edited.title,'导出表格缺少金额与税率列')
  assert.equal(edited.priority,'高')
  assert.equal(edited.block,true)
  assert.equal(edited.owner,dev2.name)
  assert.deepEqual(edited.media.map(m=>m.name),['原图.png','补图.png'])
  await dialog(p).getByText('导出表格缺少金额与税率列',{exact:true}).waitFor()
  await dialog(p).getByText('· 阻塞上线',{exact:true}).waitFor()
  assert.deepEqual(await dialog(p).locator('.bug-media-name').allTextContents(),['原图.png','补图.png'])

  // 4. Original reporter (dev1) can edit their own bug and remove an existing attachment without 409 noise
  const d1Errors=[]
  d1.on('console',m=>{if(m.type()==='error')d1Errors.push(m.text())})
  await d1.goto(f.url+'/?project='+f.project+'#bugs/'+created.id)
  await d1.reload()
  await dialog(d1).getByText('导出表格缺少金额与税率列',{exact:true}).waitFor()
  await button(dialog(d1),'编辑').click()
  await button(dialog(d1),'移除 补图.png').click()
  await field(d1,'问题标题').fill('导出表格缺少金额与税率列（已核对）')
  const editRes2=d1.waitForResponse(r=>r.url().endsWith('/commands') && r.request().postDataJSON()?.type==='bug.edit')
  await button(dialog(d1),'保存修改').click()
  const edited2=(await (await editRes2).json()).result
  assert.equal(edited2.title,'导出表格缺少金额与税率列（已核对）')
  assert.deepEqual(edited2.media.map(m=>m.name),['原图.png'])
  assert.deepEqual(d1Errors,[])
  assert.deepEqual(pmErrors,[])

  // 5. Cancelled/closed bug cannot be edited
  const canceled=await f.act('bug.cancel',{...ref(edited2),reason:'重复单'})
  const rejected=await f.call(f.base+'/commands',{type:'bug.edit',operationId:randomUUID(),payload:{...ref(canceled),title:'撤销后再改'}},dev1Auth,409)
  assert.equal(rejected.json.code,'STATE_CONFLICT')
  await p.reload()
  await dialog(p).waitFor()
  assert.equal(await button(dialog(p),'编辑').count(),0)
})
