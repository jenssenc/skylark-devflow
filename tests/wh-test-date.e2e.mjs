import test from 'node:test'
import assert from 'node:assert/strict'
import {web,session} from '../src/work/workspace.fixture.mjs'
import {testDay} from '../src/work/testDate.ts'
import {ref} from './fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const save=async (p,name,type)=>{
  const response=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type===type)
  await button(p,name).click()
  const res=await response
  assert.equal(res.status(),200)
}
test('WH-10 · 开发选择日期、PM 跨窗口收到通知、列表改期和手机清除', {
  timeout:120000
},async t=>{
  const open=await web(t), f=await session(t)
  const account={username:'date-dev',name:'陈扬',role:'dev',password:crypto.randomUUID()}
  await f.call(f.base+'/members',account,f.pm)
  const today=testDay(Date.now()),tomorrow=testDay(Date.now()+86400000)
  const version=(await f.act('version.create',{name:'1.7.0',date:today+'T10:00:00Z'})).name
  const create=title=>f.act('requirement.create',{title,version})
  const r=await create('按当前筛选条件导出列表')
  const row=await create('合并同一任务的多条通知')
  await f.act('requirement.claim',{...ref(row),expectedTestDate:testDay(Date.now()-86400000)})
  await create('大文件断点续传')
  const pm=await open(f,'list')
  const p=await open(f,'detail/'+r.id,account)
  const capture=async(page,name)=>{
    if(process.env.WH_DATE_SHOTS)await page.screenshot({path:process.env.WH_DATE_SHOTS+'/'+name+'.png'})
  }
  await button(p,'领取需求').click()
  await button(p,'明天').click()
  await p.getByText(/晚于计划发版日/).waitFor()
  await capture(p,'claim')
  await save(p,'确认领取','requirement.claim')
  await p.locator('.wh-detail-plan').getByText('明天 · 晚于发版').waitFor()
  await pm.locator('.wh-plan-list').getByText('明天 · 晚于发版').waitFor()
  await pm.getByText(/逾期 1 天/).waitFor()
  await button(pm,/预计提测，未排序/).click()
  assert.ok((await pm.locator('.wh-plan-list tbody tr').first().innerText()).includes(row.id))
  await capture(pm,'list')
  await button(pm,/1 条提测日期通知/).click()
  await save(pm,/陈扬 · 预计提测日/,'requirement.readTestDate')
  await pm.locator('.bodyScroll').getByText(new RegExp('领取需求.*'+tomorrow)).waitFor()
  await pm.reload()
  await button(pm,/通知，/).waitFor()
  assert.equal(await button(pm,/提测日期通知/).count(),0)
  // A live detail marks its own date changes read. Leave it to test the next unread notification.
  await button(pm,'需求看板').click();await pm.locator('.summary').waitFor()
  await button(p,/我的任务/).first().click()
  await p.getByRole('tab',{name:/^我进行中/}).click()
  await p.locator('.taskTable').getByText(/预计提测 明天/).first().waitFor()
  await button(p,'需求看板').click()
  await p.locator('.cardbody').getByText(/预计提测 明天/).waitFor()
  await button(p,'列表').click()
  const table=p.locator('.wh-plan-list')
  const target=table.locator('tr').filter({hasText:r.title})
  assert.equal(await table.locator('tr').filter({hasText:row.title}).locator('button.wh-plan-link').count(),0)
  await target.locator('.wh-plan-link').click()
  await capture(p,'edit')
  await save(p,'今天','requirement.testDate')
  await target.locator('.wh-plan-link').getByText('今天').waitFor()
  assert.ok(p.url().endsWith('#list'))
  await button(pm,/1 条提测日期通知/).click()
  await pm.getByText(new RegExp(tomorrow+' → '+today)).waitFor()
  await p.setViewportSize({width:390,height:844})
  await button(p,'切换深色').click()
  await capture(p,'mobile')
  assert.ok(await table.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
  assert.ok(await target.locator('.wh-plan-link').evaluate(e=>e.getBoundingClientRect().right<=innerWidth))
  await target.locator('.wh-plan-link').press('Enter')
  const picker=p.getByRole('region',{name:'预计提测日 日历'})
  await picker.waitFor()
  await button(picker,'今天').and(p.locator(':focus')).waitFor()
  assert.equal(await picker.getByRole('button',{name:/^(今天|Today)/}).count(),1)
  assert.equal(await target.locator('.wh-plan-link').getAttribute('aria-controls'),await picker.getAttribute('id'))
  await capture(p,'calendar')
  await p.keyboard.press('Escape')
  await p.getByRole('region',{name:'预计提测日 日历'}).waitFor({state:'hidden'})
  await target.locator('.wh-plan-link:focus').waitFor()
  await target.locator('.wh-plan-link').click()
  await p.getByRole('region',{name:'预计提测日 日历'}).waitFor()
  const day=today.endsWith('-01')?'02':'01'
  const chosen=today.slice(0,8)+day
  const changed=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type==='requirement.testDate')
  await p.locator('[role="gridcell"][data-date="'+chosen+'"]').click()
  assert.equal((await (await changed).json()).result.expectedTestDate,chosen)
  await target.locator('.wh-plan-link').click()
  await save(p,'清除','requirement.testDate')
  await target.getByText('待确定').waitFor()
  assert.equal((await f.view()).data.requirements.find(i=>i.id===r.id).expectedTestDate,'')
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
  await button(p,'大文件断点续传').click()
  await button(p,'领取需求').click()
  await save(p,'确认领取','requirement.claim')
  await p.locator('.wh-detail-plan').getByText('待确定').waitFor()
})
