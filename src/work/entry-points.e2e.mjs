import test from 'node:test'
import {withHours} from '../../tests/wh-mode.mjs'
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
  const examples=p.locator('.notice pre')
  await examples.first().waitFor()
  const releaseText=await examples.allTextContents()
  for(const width of [320,360,375,390]){
    await p.setViewportSize({width,height:844})
    const tools=p.locator('.version-tools')
    await capture(p,width===390?'nav-phone-end':'versions-'+width)
    const controls=await tools.getByRole('button').evaluateAll(items=>items.map(item=>{
      const {x,y,width,height}=item.getBoundingClientRect()
      return {label:item.getAttribute('aria-label')||item.innerText,y,visible:x>=0&&x+width<=innerWidth&&item.contains(document.elementFromPoint(x+width/2,y+height/2))}
    }))
    assert.deepEqual(controls.map(c=>c.label),[...(withHours?['版本投入']:[]),'代码反查','新建版本','刷新'])
    assert.deepEqual(controls.filter(c=>!c.visible||Math.abs(c.y-controls[0].y)>2),[],width+'px 版本操作应能同排点击')
    const overflow=await examples.evaluateAll(nodes=>nodes.map(el=>el.scrollWidth-el.clientWidth))
    assert.ok(overflow.every(px=>px<=1),width+'px 发布步骤需横滑才能读完，溢出像素 '+overflow.join(','))
    assert.deepEqual(await examples.allTextContents(),releaseText,'换行不改变复制的原文')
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

test('个人中心 · 我的待办按全部计数打开，返回时恢复原卡片与之前筛选的任务',async context=>{
  const open=await web(context),workspace=await session(context,{sample:true})
  const page=await open(workspace,'account')
  const card=button(page,/^我的待办/)
  const selected=label=>page.getByRole('tab',{name:new RegExp('^'+label),selected:true})
  const search=page.getByRole('searchbox',{name:'搜索待办'})
  const total=async()=>Number(await card.locator('strong').innerText())
  const viewAll=async()=>{
    const count=await total()
    await card.press('Enter')
    await selected('全部待办').waitFor()
    assert.equal(await search.inputValue(),'')
    assert.equal(await page.locator('.taskTable tbody tr').count(),count)
    await button(page,'返回个人中心').waitFor()
  }
  const initial=await total()
  await capture(page,'account-todos')
  await viewAll()
  await capture(page,'account-todos-all')
  const version=await workspace.act('version.create',{name:'5.0.0',date:'2030-01-01'})
  const added=await workspace.act('requirement.create',{title:'导出时保留当前筛选',version:version.name})
  await button(page,added.title).waitFor()
  await button(page,'返回个人中心').click()
  await card.and(page.locator(':focus')).waitFor()
  assert.equal(await total(),initial+1)
  await button(page.getByRole('navigation',{name:'项目导航'}),/^我的任务/).click()
  await selected('待我领取').waitFor()
  await search.fill(added.id)
  assert.equal(await page.locator('.taskTable tbody tr').count(),1)
  await button(page,'个人中心').click()
  await page.setViewportSize({width:390,height:844})
  await viewAll()
  await capture(page,'account-todos-unfiltered-390')
  await page.goBack()
  await card.and(page.locator(':focus')).waitFor()
  await button(page,'返回工作区').click()
  await selected('待我领取').waitFor()
  assert.equal(await search.inputValue(),added.id)
  assert.equal(await page.locator('.taskTable tbody tr').count(),1)
  await button(page,added.title).waitFor()
  await button(page,'个人中心').click()
  await viewAll()
  await page.getByRole('tab',{name:/^我发起的/}).click()
  await button(page,added.title).press('Enter')
  await page.getByRole('heading',{name:added.title}).waitFor()
  await button(page,'返回我的任务').click()
  await button(page,added.title).and(page.locator(':focus')).waitFor()
  await button(page,'返回个人中心').click()
  await card.and(page.locator(':focus')).waitFor()
})

test('个人中心 · 使用手册目录定位到章节，Tab 直接进入对应操作，尊重减少动效',{timeout:90000},async t=>{
  const open=await web(t),f=await session(t,{sample:true}),p=await open(f,'account/guide')
  const chapters=p.locator('.df-guide-toc')
  await chapters.waitFor()
  for(const width of [1280,390]) {
    await p.setViewportSize({width,height:760})
    for(const [chapter,section,first] of [
      ['3. Bug 与发布门禁','release','Bug 管理'],
      ['2. 研发交付与看板联动','dev','我的任务'],
      ['1. 业务闭环图','flow','AI 提案'],
      ['4. Agent 与配套能力','agent','Agent 授权'],
      ['角色与硬规则','roles'],
    ]) {
      const target=p.locator('#guide-'+section)
      const trigger=button(chapters,chapter)
      await trigger.focus()
      await p.keyboard.press('Enter')
      const {focused,visible}=await target.evaluate(panel=>{
        const heading=panel.querySelector('h3'),box=heading.getBoundingClientRect()
        const canvas=panel.closest('.canvas').getBoundingClientRect()
        return {focused:heading===document.activeElement,visible:box.top>=canvas.top-1&&box.bottom<=canvas.bottom+1}
      })
      assert.deepEqual({focused,visible},{focused:true,visible:true},width+'px '+chapter)
      if(first){
        await p.keyboard.press('Tab')
        assert.ok(await button(target,first).evaluate(el=>el===document.activeElement),first)
      }
      if(section==='release')await capture(p,'guide-jump-'+width)
    }
    // These labels also occur in the guide header. Return to the specific chapter link.
    for(const [section,label] of [['dev','我的任务'],['dev','迭代记录'],['flow','需求看板']]) {
      await button(chapters,section==='dev'?'2. 研发交付与看板联动':'1. 业务闭环图').press('Enter')
      const link=button(p.locator('#guide-'+section),label)
      await link.focus()
      const before=await p.locator('.canvas').evaluate(el=>el.scrollTop)
      const diagram=p.locator('#guide-'+section+' .df-guide-canvas')
      const left=await diagram.evaluate(el=>{el.scrollLeft=el.scrollWidth;return el.scrollLeft})
      if(width===390){assert.equal(left,0);await diagram.locator('.guide-steps:visible').waitFor()}
      await p.keyboard.press('Enter')
      if(label==='我的任务')await p.getByRole('tab',{name:/^待我领取/,selected:true}).waitFor()
      await button(p,'返回使用手册').click()
      await chapters.waitFor()
      await p.locator('.df-guide button:focus').waitFor()
      const current=await p.locator('.df-guide button:focus').evaluate(el=>({section:el.closest('section').id,label:el.innerText,top:el.closest('.canvas').scrollTop}))
      assert.deepEqual(current,{section:'guide-'+section,label,top:before},width+'px 返回 '+label+' 应重新聚焦原章节链接')
      assert.equal(await diagram.evaluate(el=>el.scrollLeft),left,width+'px 从 '+label+' 返回时应保留流程图阅读位置')
    }
  }
})

test('个人中心 · 从手册进入各模块，窄屏也能用键盘返回原入口',{timeout:90000},async t=>{
  const open=await web(t),f=await session(t,{sample:true}),p=await open(f,'account/guide')
  const guide=p.locator('.df-guide')
  await guide.waitFor()
  await p.setViewportSize({width:390,height:790})
  for(const label of ['AI 提案','需求池','Bug 管理','版本管理','Agent 授权','打开 Skill 管理','检索项目记忆']){
    const link=button(guide,label)
    await link.press('Enter')
    if(label==='检索项目记忆'){
      const dialog=p.getByRole('dialog',{name:'项目记忆'})
      await dialog.getByRole('searchbox').fill('PM-84')
      await dialog.getByRole('button',{name:/^PM-84 · /}).first().waitFor()
      await p.keyboard.press('Escape')
    }else{
      const back=button(p,'返回使用手册')
      await back.waitFor()
      assert.ok(await back.evaluate(el=>{
        const box=el.getBoundingClientRect()
        return box.left>=0&&box.right<=innerWidth
      }),label+' 返回按钮可见')
      await back.press('Enter')
    }
    await link.and(p.locator(':focus')).waitFor()
  }
})

test('个人中心 · 从手册查迭代，新项目和筛选为空时都有原路返回入口',{timeout:90000},async t=>{
  const open=await web(t)
  for(const sample of [false,true])await t.test(sample?'无匹配结果':'新项目',async t=>{
    const f=await session(t,{sample}),p=await open(f,'account/guide')
    await p.setViewportSize({width:390,height:760})
    await button(p,'2. 研发交付与看板联动').press('Enter')
    const link=button(p.locator('#guide-dev'),'迭代记录')
    await link.press('Enter')
    const iteration=p.locator('.work-iter')
    const picker=p.getByRole('dialog',{name:'切换需求',exact:true})
    const search=picker.getByRole('searchbox')
    if(sample)for(const width of [320,390,761,1060,1280,390]){
      await p.setViewportSize({width,height:760})
      const layout=await iteration.locator('.detailTools').evaluate(el=>({
        clipped:[...el.querySelectorAll('button')].filter(b=>{
          const box=b.getBoundingClientRect()
          return box.width>0&&(box.left<0||box.right>innerWidth+1||box.right>el.getBoundingClientRect().right+1)
        }).map(b=>b.textContent||b.title),
        fits:el.scrollWidth<=el.clientWidth+1
      }))
      assert.deepEqual(layout,{clipped:[],fits:true},width+'px 返回、编辑、排期和提交 Bug 均可见')
    }
    if(sample){
      const heading=iteration.locator('.detailTitle h2'),title=await heading.innerText()
      await button(iteration,/^切换需求/).click()
      const top=await search.evaluate(el=>el.getBoundingClientRect().top)
      await search.fill('无匹配需求-0000')
      await picker.getByText('没有符合条件的记录',{exact:true}).waitFor()
      assert.equal(await picker.locator('.reqrail').count(),0,'结果为空时不保留空的列表栏')
      assert.equal(await search.evaluate(el=>el.getBoundingClientRect().top),top,'搜索时工具栏不上下跳动')
      await button(picker,'清除筛选').click()
      await picker.locator('.reqrail').waitFor()
      assert.equal(await search.inputValue(),'')
      await search.fill('无匹配需求-0000')
      await picker.getByText('没有符合条件的记录',{exact:true}).waitFor()
      await button(picker,'返回正文').click();await picker.waitFor({state:'hidden'})
      assert.equal(await heading.innerText(),title)
    }else{
      await iteration.getByText('这个项目还没有需求',{exact:true}).waitFor()
      assert.equal(await iteration.locator('.reqrail').count(),0)
      await button(iteration,'新建需求').click()
      await p.getByRole('dialog',{name:'新建需求'}).waitFor()
      await p.keyboard.press('Escape')
      await p.getByRole('dialog').waitFor({state:'hidden'})
    }
    const back=button(iteration,'返回使用手册')
    assert.equal(await back.count(),1)
    await capture(p,sample?'guide-empty-search':'guide-empty-project')
    assert.ok(await back.evaluate(el=>{
      const r=el.getBoundingClientRect()
      return r.x>=0&&r.right<=innerWidth&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    }),'返回使用手册可直接点击')
    await back.click()
    await link.and(p.locator(':focus')).waitFor()
  })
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
    await search.fill('BUG-01')
    await button(p,'查看「已关闭」').click()
    await p.getByRole('tab',{name:/^已关闭/,selected:true}).waitFor()
    assert.equal(await search.inputValue(),'BUG-01')
    assert.equal(await p.locator('.bugTable tbody tr').count(),1)
    await search.fill('')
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
  await t.test('我的任务',async()=>{
    await button(header,/^我的任务/).click()
    await p.getByRole('tab',{name:/^待我领取/,selected:true}).waitFor()
    await search.fill('BUG-03')
    await button(p,'查看「待我复测」').click()
    await p.getByRole('tab',{name:/^待我复测/,selected:true}).waitFor()
    assert.equal(await search.inputValue(),'BUG-03')
    assert.equal(await p.locator('.taskTable tbody tr').count(),1)
    await search.fill(missing)
    await button(p,'清除筛选').click()
    assert.equal(await search.inputValue(),'')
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
