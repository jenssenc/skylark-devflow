import test from 'node:test'
import assert from 'node:assert/strict'
import {session,web} from './workspace.fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
async function capture(p,name){
  const dir=process.env.DF_LINE_01_CAPTURE_DIR
  if(dir)await p.screenshot({path:dir+'/'+name+'.png',animations:'disabled'})
}

test('项目导航 · 笔记本宽度不截断版本与 Bug，手机可以翻到最后一项并返回',{timeout:90000},async t=>{
  const open=await web(t),f=await session(t,{sample:true}),p=await open(f,'board')
  const nav=p.getByRole('navigation',{name:'项目导航'})
  await button(nav,/我的任务 13/).waitFor()
  const header=p.locator('header.work-header')
  async function checkWidth(width,prefix='nav'){
    await p.setViewportSize({width,height:800})
    await capture(p,prefix+'-'+width)
    const missed=await header.getByRole('button').evaluateAll(items=>items.filter(item=>{
      const box=item.getBoundingClientRect(),rail=item.closest('nav')?.getBoundingClientRect()
      return box.left< -1||box.right>innerWidth+1||(rail&&(box.left<rail.left-1||box.right>rail.right+1))||
        !item.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
    }).map(item=>item.getAttribute('aria-label')||item.innerText))
    assert.deepEqual(missed,[],width+'px 的每个入口须完整展示且点击命中自身')
  }
  for(const width of [1280,1366,1381,1440,1536,1061,1180,1261,1420,768])await checkWidth(width)
  await p.setViewportSize({width:1280,height:720})
  await button(nav,'版本管理').click()
  await p.getByRole('heading',{name:'发布须知'}).waitFor()
  await button(nav,'Bug 管理').click()
  await p.getByRole('searchbox',{name:/搜索 Bug/}).waitFor()
  await button(nav,'需求看板').click()
  await p.setViewportSize({width:390,height:844})
  const menu=button(p,'全部入口'),sheet=p.getByRole('dialog',{name:'全部入口'})
  await menu.waitFor()
  await capture(p,'nav-phone-start')
  async function select(label){
    await menu.click()
    await button(sheet,label).click()
    await sheet.waitFor({state:'hidden'})
    await p.waitForFunction(label=>{
      const rail=document.querySelector('nav.topnav'),item=rail.querySelector('[aria-current=page]')
      if(item?.innerText!==label)return false
      const b=item.getBoundingClientRect(),r=rail.getBoundingClientRect()
      return b.left>=r.left-1&&b.right<=r.right+1
    },label,{timeout:3000})
  }
  await menu.click()
  await sheet.waitFor()
  const entries=await sheet.locator('.work-jump-grid button').allInnerTexts()
  assert.deepEqual(entries.slice(-3),['Agent 授权','Skill 管理','个人中心'])
  await p.keyboard.press('Escape')
  await sheet.waitFor({state:'hidden'})
  assert.equal(new URL(p.url()).hash,'#board','浏览入口不切页')
  await select('版本管理')
  await p.getByRole('heading',{name:'发布须知'}).waitFor()
  for(const width of [320,360,375,390]){
    await p.setViewportSize({width,height:844})
    const tools=p.locator('.version-tools')
    await capture(p,width===390?'nav-phone-end':'versions-'+width)
    const controls=await tools.getByRole('button').evaluateAll(items=>items.map(item=>{
      const {x,y,width,height}=item.getBoundingClientRect()
      return {label:item.getAttribute('aria-label')||item.innerText,y,visible:x>=0&&x+width<=innerWidth&&item.contains(document.elementFromPoint(x+width/2,y+height/2))}
    }))
    assert.deepEqual(controls.map(c=>c.label),['版本投入','代码反查','新建版本','刷新'])
    assert.deepEqual(controls.filter(c=>!c.visible||Math.abs(c.y-controls[0].y)>2),[],width+'px 版本操作应能同排点击')
  }
  await button(p.locator('.version-tools'),'代码反查').click()
  await p.getByRole('dialog',{name:/代码反查/}).waitFor()
  await p.keyboard.press('Escape')
  await p.getByRole('dialog').waitFor({state:'hidden'})
  await select('需求看板')
  await p.getByRole('main',{name:'需求看板'}).waitFor()
  await p.setViewportSize({width:1440,height:900})
  await menu.waitFor({state:'hidden'})
  // Stress the same header without seeding thousands of unrelated records.
  await header.evaluate(el=>{
    el.querySelector('.project span').textContent='门市租车券合作通路系统开发项目组'
    el.querySelector('.person span:last-of-type').textContent='欧阳思思总部研发协作'
    for(const count of el.querySelectorAll('.topnav .counter'))count.textContent='999+'
  })
  for(const width of [761,820,821,1060,1061,1260,1261,1280,1419,1420,1440,1699,1700])await checkWidth(width,'long')
})

test('Agent 授权 · 取消操作停留在接入说明及原接入方式，执行队列保留搜索',{timeout:60000},async t=>{
  const open=await web(t),f=await session(t,{sample:true}),p=await open(f,'agents')
  const guide=p.getByRole('tab',{name:'接入说明'})
  await guide.click()
  await button(p,'CLI').click()
  const trigger=button(p,'立即授权 Agent')
  await trigger.click()
  const dialog=p.getByRole('dialog',{name:'授权 Agent'})
  await button(dialog,'取消').click()
  await dialog.waitFor({state:'hidden'})
  await capture(p,'agents-cancel')
  assert.equal(await guide.getAttribute('aria-selected'),'true')
  assert.equal(await button(p,'CLI').getAttribute('aria-pressed'),'true')
  await trigger.and(p.locator(':focus')).waitFor()
  const queue=p.getByRole('tab',{name:/^执行队列/})
  await queue.click()
  const search=p.getByRole('searchbox')
  await search.fill('PM-84')
  await button(p,'授权 Agent').click()
  await dialog.waitFor()
  await p.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.equal(await queue.getAttribute('aria-selected'),'true')
  assert.equal(await search.inputValue(),'PM-84')
})

test('搜索与筛选 · 清除条件后留在当前范围，斜杠只聚焦所在层',{timeout:90000},async t=>{
  const open=await web(t),f=await session(t,{sample:true}),p=await open(f,'board')
  const header=p.locator('.work-header'),search=p.getByRole('searchbox')
  const missing='不存在的事项-000000'
  for(const label of ['需求看板','迭代记录'])await t.test(label,async()=>{
    await button(header,label).click()
    const version=p.getByRole('combobox',{name:'选择版本'})
    await version.click()
    await p.getByRole('option',{name:'全部版本'}).click()
    const scope=await version.innerText()
    assert.match(scope,/全部版本/)
    await button(p,'只看加急').click()
    await p.keyboard.press('/')
    await search.and(p.locator(':focus')).waitFor()
    await search.fill(missing)
    await button(p,'重置筛选').click()
    assert.equal(await search.inputValue(),'')
    assert.equal(await button(p,'只看加急').getAttribute('aria-pressed'),'false')
    assert.equal(await version.innerText(),scope,'重置筛选不应悄悄改为单个版本')
  })
  await t.test('Bug 管理',async()=>{
    await button(header,'Bug 管理').click()
    const group=p.getByRole('tab',{name:/^待复测/})
    await group.click()
    await search.fill(missing)
    await button(p,'清除筛选').click()
    assert.equal(await group.getAttribute('aria-selected'),'true')
    assert.equal(await p.locator('.bugTable tbody tr').count(),1)
    await p.getByRole('tab',{name:/^已挂起/}).click()
    await button(p,'查看全部 Bug').click()
    assert.equal(await p.locator('.bugTable tbody tr').count(),3)
  })
  await t.test('AI 提案',async()=>{
    await button(header,/^AI 提案/).click()
    const group=button(p,/^已采纳/)
    await group.click()
    await search.fill(missing)
    await button(p,'清除筛选').click()
    assert.equal(await group.getAttribute('aria-pressed'),'true')
    assert.equal(await p.locator('.ideaRows .ideaRow').count(),2)
  })
  await t.test('项目记忆',async()=>{
    await button(header,'个人中心').click()
    await button(p.locator('.df-ac-rail'),/项目、成员与通知/).click()
    await button(p,'查询决策与交付记录').click()
    const dialog=p.getByRole('dialog',{name:'项目记忆'})
    const link=button(dialog,'为什么不能上线')
    await link.focus()
    await p.keyboard.press('/')
    assert.ok(await dialog.getByRole('searchbox').evaluate(input=>input===document.activeElement))
    await p.keyboard.type('1/2')
    assert.equal(await dialog.getByRole('searchbox').inputValue(),'1/2')
    await p.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
  })
})
