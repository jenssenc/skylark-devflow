import test from 'node:test'
import {withHours} from '../../tests/wh-mode.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {ref} from '../../tests/fixture.mjs'
import {session,web} from './workspace.fixture.mjs'

async function capture(page,name){
  const dir=process.env.DF_LINE_01_CAPTURE_DIR
  if(dir)await page.screenshot({path:dir+'/'+name+'.png',animations:'disabled'})
}

async function visibleNavigation(page){
  await page.waitForFunction(()=>{
    const rail=document.querySelector('.work-header .topnav')
    const item=rail?.querySelector('[aria-current=page]')
    if(!item)return false
    const bounds=rail.getBoundingClientRect(),rect=item.getBoundingClientRect()
    return rect.left>=bounds.left-1&&rect.right<=bounds.right+1
  },null,{timeout:2500})
}

test('跨页返回到原记录、弹窗与筛选，浏览器前进后退保持一致',{timeout:90000},async t=>{
  const fixture=await session(t),open=await web(t)
  const version=await fixture.act('version.create',{name:'1.2.0',date:'2030-12-01'})
  const req=await fixture.act('requirement.create',{title:'导出保留列表列宽',version:version.name,ends:['前端']})
  const pending=await fixture.act('requirement.create',{title:'未排期的导出格式'})
  const task=await fixture.act('task.create',{req:req.id,revision:req.revision,title:'表格列宽适配',end:'前端',owner:'林悦'})
  const bug=await fixture.act('bug.create',{req:req.id,title:'列宽丢失',desc:'宽度未保留',expect:'宽度保持不变'})
  const page=await open(fixture,'list')
  const btn=name=>page.getByRole('button',{name,exact:typeof name==='string'})
  const dialog=name=>page.getByRole('dialog',{name})
  const hash=()=>new URL(page.url()).hash
  const search=page.getByRole('searchbox')
  await search.fill(req.id)
  await btn(req.title).click()
  await btn('专注阅读').click()
  await page.getByRole('tab',{name:'记录'}).click()
  await btn('提交关联 Bug').click()
  await dialog('提交 Bug').waitFor()
  await page.keyboard.press('Escape')
  await btn('退出专注').waitFor()
  assert.equal(hash(),'#list/'+req.id)
  assert.equal(await page.getByRole('tab',{name:'记录'}).getAttribute('aria-selected'),'true')
  await btn('退出专注').click()
  await page.getByRole('tab',{name:/^关联 Bug/}).click()
  await page.locator('.tasksAside').getByText(bug.title,{exact:true}).click()
  await dialog('缺陷详情').waitFor()
  if(withHours){
    await dialog('缺陷详情').getByRole('button',{name:'登记工时'}).click()
    await dialog('登记工时').waitFor()
    assert.equal(hash(),'#bugs/'+bug.id)
    await page.keyboard.press('Escape')
    await dialog('登记工时').waitFor({state:'hidden'})
    await dialog('缺陷详情').waitFor()
  }else assert.equal(await btn('登记工时').count(),0)
  assert.equal(hash(),'#bugs/'+bug.id)
  await page.keyboard.press('Escape')
  await page.locator('.tasksAside').getByText(bug.title,{exact:true}).waitFor()
  await page.getByRole('tab',{name:/^子任务/}).click()
  await page.locator('.subtask').filter({hasText:task.title}).click()
  if(withHours){
    await page.getByRole('dialog').getByRole('button',{name:'登记工时'}).click()
    await dialog('登记工时').waitFor()
    await dialog('登记工时').getByRole('button',{name:'0.5 人天'}).click()
    await dialog('登记工时').getByRole('button',{name:'保存工时'}).click()
    await dialog('登记工时').waitFor({state:'hidden'})
  }else assert.equal(await btn('登记工时').count(),0)
  await page.getByRole('dialog').getByText(task.title,{exact:false}).first().waitFor()
  await page.keyboard.press('Escape')
  await btn('返回需求列表').click()
  await btn(req.title).and(page.locator(':focus')).waitFor()
  assert.equal(await search.inputValue(),req.id)
  await btn('需求池').click()
  await search.fill(pending.id)
  await btn(pending.title).click()
  await dialog('需求评估').waitFor()
  if(withHours){
    await btn('历史估时参考').click()
    await btn('返回需求评估').click()
    await dialog('需求评估').waitFor()
    assert.equal(hash(),'#pool/'+pending.id)
    await page.goForward()
    await btn('返回需求评估').waitFor()
    await page.goBack()
    await dialog('需求评估').waitFor()
  }else assert.equal(await btn('历史估时参考').count(),0)
  await page.keyboard.press('Escape')
  await btn(pending.title).waitFor()
  assert.equal(await search.inputValue(),pending.id)
  await btn('Bug 管理').click()
  await search.fill(bug.title)
  await btn(bug.title).click()
  await dialog('缺陷详情').getByRole('button',{name:req.id+' · '+req.title,exact:true}).click()
  await btn('返回缺陷详情').click()
  await dialog('缺陷详情').waitFor()
  await page.keyboard.press('Escape')
  await btn(bug.title).waitFor()
  assert.equal(await search.inputValue(),bug.title)
})

test('从我发起的、需求看板或列表进入详情，返回原分组、筛选和焦点',async t=>{
  const f=await session(t),open=await web(t)
  const version=await f.act('version.create',{name:'1.2.1',date:'2030-12-20'})
  const r=await f.act('requirement.create',{version:version.name,title:'导出筛选后的记录'})
  await f.act('requirement.create',{version:version.name,title:'确认栏位权限，导出列表时保留所有可见字段并复核当前筛选条件'})
  const pending=await f.act('requirement.create',{title:'待评估导出字段'})
  const p=await open(f,'mine')
  const btn=name=>p.getByRole('button',{name,exact:typeof name==='string'})
  const authored=p.getByRole('tab',{name:/^我发起的/})
  const query=p.getByRole('searchbox')
  const row=btn(r.title)
  const shot=async key=>{
    const dir=process.env.DF_LINE_01_CAPTURE_DIR
    if(dir)await p.screenshot({path:dir+'/'+key+'.png',animations:'disabled'})
  }
  await p.setViewportSize({width:390,height:844})
  await authored.click()
  await p.waitForFunction(()=>{
    const nav=document.querySelector('.topnav')
    const active=nav.querySelector('[aria-current=page]').getBoundingClientRect()
    const rect=nav.getBoundingClientRect()
    return active.left>=rect.left-1&&active.right<=rect.right+1
  },null,{timeout:2500})
  assert.ok(await btn(/^确认栏位权限/).evaluate(el=>
    el.getBoundingClientRect().right<=el.closest('.tableScroll').getBoundingClientRect().right),
    '窄屏首屏能完整阅读待办标题')
  await shot('20-long')
  await query.fill(r.id)
  await row.waitFor()
  await shot('20-mine')
  await row.press('Enter')
  await p.getByRole('heading',{name:r.title}).waitFor()
  await shot('14-from-mine')
  assert.match(new URL(p.url()).hash,/^#mine\//)
  assert.equal(await authored.getAttribute('aria-selected'),'true')
  assert.equal(await p.locator('.reqscroll button').count(),1)
  assert.equal(await query.inputValue(),r.id)
  assert.equal(await btn('返回我的任务').count(),1)
  await p.getByRole('tab',{name:'记录'}).click()
  await btn('返回我的任务').click()
  await row.and(p.locator(':focus')).waitFor()
  assert.equal(await authored.getAttribute('aria-selected'),'true')
  assert.equal(await query.inputValue(),r.id)
  assert.equal(await p.locator('tbody tr').count(),1)
  await shot('20-return')
  await p.goBack()
  await btn('返回我的任务').waitFor()
  await p.goForward()
  await row.and(p.locator(':focus')).waitFor()
  await query.fill(pending.id)
  await btn(pending.title).press('Enter')
  await p.getByRole('dialog',{name:'需求评估'}).waitFor()
  assert.equal(await p.locator('.work-mine .taskTable tbody tr').count(),1)
  await p.keyboard.press('Escape')
  await btn(pending.title).and(p.locator(':focus')).waitFor()
  assert.equal(await query.inputValue(),pending.id)
  assert.equal(await authored.getAttribute('aria-selected'),'true')
  await shot('20-pool-return')
  // The original record may no longer match after another client edits it.
  await query.fill(pending.title)
  await btn(pending.title).press('Enter')
  const dialog=p.getByRole('dialog',{name:'需求评估'})
  await dialog.waitFor()
  await f.act('requirement.edit',{...ref(pending),title:'已更新的导出范围'})
  await dialog.getByText('已更新的导出范围',{exact:true}).waitFor()
  await p.keyboard.press('Escape')
  await authored.and(p.locator(':focus')).waitFor()
  assert.equal(await query.inputValue(),pending.title)
  assert.equal(await p.locator('tbody tr').count(),0)
  await btn('需求看板').click()
  await p.setViewportSize({width:1280,height:900})
  const rail=p.locator('.rental-kanban [class*="kanban-board_scroller"]')
  await rail.waitFor()
  await rail.evaluate(el=>{
    el.scrollLeft=0
    el.scrollBy=(options)=>{
      el.dataset.behavior=options.behavior
      Element.prototype.scrollBy.call(el,options)
    }
  })
  await btn('向右移动').click()
  assert.equal(await rail.getAttribute('data-behavior'),'instant')
  assert.ok(await rail.evaluate(el=>el.scrollLeft>0))
  await btn('向左移动').click()
  assert.equal(await rail.evaluate(el=>el.scrollLeft),0)
  const card=p.locator('[data-card-id="'+r.id+'"]')
  await query.fill(r.id)
  await card.click()
  await p.locator('.detailTitle h2').waitFor()
  assert.equal(new URL(p.url()).hash,'#board/'+r.id)
  assert.equal(await btn('需求看板').getAttribute('aria-current'),'page')
  assert.equal(await p.locator('.reqrail').count(),0)
  await p.getByRole('tab',{name:/^讨论/}).click()
  await p.getByRole('tab',{name:/^记录/}).click()
  await p.goBack()
  await card.and(p.locator(':focus')).waitFor()
  assert.equal(await query.inputValue(),r.id)
  await p.goForward()
  await btn('返回看板').click()
  await card.and(p.locator(':focus')).waitFor()
  assert.equal(await query.inputValue(),r.id)
  // Pressing Esc inside an open dialog closes only the dialog; pressing Esc on expanded board detail returns to board.
  await card.click()
  await p.locator('.detailTitle h2').waitFor()
  await btn('排期与加急').click()
  const schedDialog=p.getByRole('dialog',{name:'排期与加急'})
  await schedDialog.waitFor()
  await p.keyboard.press('Escape')
  await schedDialog.waitFor({state:'hidden'})
  assert.equal(new URL(p.url()).hash,'#board/'+r.id,'弹窗内按 Esc 仅关闭弹窗，保留在展开的需求详情')
  await p.keyboard.press('Escape')
  await card.and(p.locator(':focus')).waitFor()
  assert.equal(new URL(p.url()).hash,'#board')
  assert.equal(await query.inputValue(),r.id)
  await p.setViewportSize({width:390,height:844})
  await btn('列表').click()
  await query.fill(r.id)
  await row.press('Enter')
  await btn('返回需求列表').waitFor()
  assert.equal(new URL(p.url()).hash,'#list/'+r.id)
  assert.equal(await btn('需求看板').getAttribute('aria-current'),'page')
  await p.keyboard.press('Escape')
  await row.and(p.locator(':focus')).waitFor()
  assert.equal(new URL(p.url()).hash,'#list')
  assert.equal(await query.inputValue(),r.id)
  await row.press('Enter')
  await btn('返回需求列表').waitFor()
  // Scheduling/updating a requirement from list detail must keep list view instead of kicking back to kanban.
  await btn('排期与加急').click()
  const listSched=p.getByRole('dialog',{name:'排期与加急'})
  await listSched.waitFor()
  await listSched.getByRole('checkbox',{name:'在看板优先标记为加急'}).click()
  await listSched.getByRole('button',{name:'确认排期',exact:true}).click()
  await listSched.waitFor({state:'hidden'})
  assert.equal(new URL(p.url()).hash,'#list','列表详情内排期与加急后应保持列表视图')
  await row.and(p.locator(':focus')).waitFor()
  // Creating a new scheduled requirement from list view must also keep list view.
  await btn('新建需求').first().click()
  const createDlg=p.getByRole('dialog',{name:'新建需求'})
  await createDlg.waitFor()
  await createDlg.getByLabel('需求标题',{exact:true}).fill('列表视图新建的需求')
  await createDlg.getByRole('button',{name:'创建需求',exact:true}).click()
  await createDlg.waitFor({state:'hidden'})
  assert.equal(new URL(p.url()).hash,'#list','列表视图新建排期需求后应保持列表视图')
  await btn('列表视图新建的需求').waitFor()
  // Clicking top-nav 需求看板 while already on list or after visiting another page keeps list view.
  await btn('需求看板').click()
  assert.equal(new URL(p.url()).hash,'#list')
  await btn('需求池').click()
  await btn('需求看板').click()
  assert.equal(new URL(p.url()).hash,'#list','从其他页切回需求看板应保持上次选择的列表视图')
  await query.fill(r.id)
  await row.press('Enter')
  await btn('返回需求列表').waitFor()
  await btn('需求看板').click()
  await row.and(p.locator(':focus')).waitFor()
  assert.equal(new URL(p.url()).hash,'#list')
  assert.equal(await query.inputValue(),r.id)
  await btn('迭代记录').click()
  await btn('返回看板').waitFor()
  await btn('返回看板').click()
  assert.equal(new URL(p.url()).hash,'#list')
  await btn('看板').click()
  assert.equal(new URL(p.url()).hash,'#board','手动切换看板应回到看板视图')
  await btn(/^我的任务/).click()
  assert.equal(await query.inputValue(),'')
  assert.equal(await p.getByRole('tab',{name:/^待我领取/}).getAttribute('aria-selected'),'true','从顶栏重新进入采用默认分类')
  await p.getByRole('tab',{name:/^全部待办/}).click()
  assert.equal(await p.getByRole('tab',{name:/^全部待办/}).getAttribute('aria-selected'),'true')
  await row.waitFor()
})

test('列表按预计提测日排序不改变看板顺序，切回列表仍保留排序',async t=>{
  const f=await session(t),open=await web(t)
  const version=await f.act('version.create',{name:'1.2.1',date:'2030-12-20'})
  const first=await f.act('requirement.create',{version:version.name,title:'先提测'})
  await f.act('requirement.testDate',{...ref(first),expectedTestDate:'2030-12-08'})
  const second=await f.act('requirement.create',{version:version.name,title:'暂未确定'})
  const page=await open(f,'board')
  const view=name=>page.getByRole('button',{name,exact:true}).click()
  const cards=page.locator('[data-card-id]')
  const order=async()=>{
    await cards.first().waitFor()
    return cards.evaluateAll(nodes=>nodes.map(node=>node.dataset.cardId))
  }
  const original=await order()
  assert.deepEqual(original,[second.id,first.id])
  await view('列表')
  await view('预计提测，未排序')
  const firstRow=page.locator('.wh-plan-list tbody tr').first()
  assert.match(await firstRow.innerText(),/先提测/)
  await view('看板')
  assert.deepEqual(await order(),original)
  await view('列表')
  assert.match(await firstRow.innerText(),/先提测/)
})

test('窄屏导航只滚动自身，旋转、切页和退出正确清理 ResizeObserver',{timeout:60000},async t=>{
  const f=await session(t),open=await web(t),context=await open.newContext()
  await context.addInitScript(()=>{
    const NativeObserver=window.ResizeObserver
    const records=window.__line01NavigationObservers=[]
    window.ResizeObserver=class extends NativeObserver{
      constructor(callback){
        const record={active:false,callbacks:0,disconnects:0}
        super((entries,observer)=>{record.callbacks++;callback(entries,observer)})
        this.record=record
      }
      observe(target,options){
        if(target.matches('.work-header .topnav')&&!records.includes(this.record)){
          this.record.active=true;records.push(this.record)
        }
        super.observe(target,options)
      }
      disconnect(){this.record.active=false;this.record.disconnects++;super.disconnect()}
    }
  })
  for(let i=0;i<20;i++)await f.act('requirement.create',{title:'核查第 '+(i+1)+' 项真实需求的横向导航和纵向阅读位置'})
  const p=await open(f,'mine',undefined,context)
  await p.setViewportSize({width:390,height:844})
  await p.getByRole('tab',{name:/^我发起的/}).click()
  await visibleNavigation(p)
  const activeObservers=()=>p.evaluate(()=>window.__line01NavigationObservers.filter(record=>record.active).length)
  assert.equal(await activeObservers(),1,'当前导航只有一个在用的观察器')
  const before=await p.evaluate(()=>{
    const canvas=document.querySelector('.canvas'),table=document.querySelector('.work-mine .tableScroll')
    canvas.scrollTop=150;table.scrollLeft=70
    document.querySelector('.topnav').scrollLeft=0
    return {top:canvas.scrollTop,left:table.scrollLeft,windowX:scrollX,windowY:scrollY}
  })
  assert.ok(before.top>0,'长列表可以纵向浏览')
  assert.equal(before.left,0,'窄屏待办行应直接展示状态与负责人，无需横向滚动')
  for(const width of [600,390]){
    await p.setViewportSize({width,height:844})
    await visibleNavigation(p)
    assert.deepEqual(await p.evaluate(()=>({
      top:document.querySelector('.canvas').scrollTop,
      left:document.querySelector('.work-mine .tableScroll').scrollLeft,
      windowX:scrollX,windowY:scrollY
    })),before,'旋转只恢复导航可见性，保留工作区和表格位置')
    assert.equal(await activeObservers(),1)
  }
  await capture(p,'navigation-scroll-390')
  for(const name of ['需求池','需求看板']){
    const previous=await p.evaluate(()=>window.__line01NavigationObservers.length)
    await p.getByRole('button',{name,exact:true}).click()
    await visibleNavigation(p)
    assert.equal(await activeObservers(),1)
    assert.ok(await p.evaluate(previous=>window.__line01NavigationObservers
      .slice(0,previous).every(record=>!record.active&&record.disconnects>0),previous),
    '切页清理旧导航观察器')
  }
  const count=await p.evaluate(()=>window.__line01NavigationObservers.length)
  await p.getByRole('button',{name:'列表',exact:true}).click()
  await visibleNavigation(p)
  assert.equal(await p.evaluate(()=>window.__line01NavigationObservers.length),count,
    '看板和列表共用当前导航观察器')
  await p.getByRole('button',{name:'个人中心',exact:true}).click()
  await p.locator('main[data-account-page]').getByRole('button',{name:'退出登录',exact:true}).click()
  await p.locator('.work-login').waitFor()
  assert.equal(await activeObservers(),0,'退出后不遗留导航观察器')
  t.diagnostic('导航观察器 '+JSON.stringify(await p.evaluate(()=>window.__line01NavigationObservers)))
})

test('第 39 屏个人中心沿用 UIARC，真实角色与 Agent 说明一致',{timeout:120000},async t=>{
  const f=await session(t),open=await web(t)
  const readReleases=articles=>articles.evaluateAll(rows=>rows.map(row=>({
    version:row.querySelector('h4').textContent,
    date:row.querySelector('time').textContent,
    notes:Array.from(row.querySelectorAll('li'),note=>note.textContent),
  })))
  let productReleases
  const cases=[{label:'平台管理员',platform:true,delegate:true}]
  for(const role of ['member','dev','qa','release','pm','admin']){
    const account={username:'account-review-'+role,password:randomUUID()}
    const name=role==='member'?'W'.repeat(32):'个人中心核查 '+role
    const {id}=(await f.call('/admin',{action:'create',...account,name},f.pm)).json
    await f.call('/admin',{action:'access',id,projectId:f.project,previous:null,
      next:{role,profileId:null}},f.pm)
    cases.push({label:role,account,name,delegate:['pm','admin'].includes(role),platform:false})
  }
  const profileName='仅讨论的产品负责人'
  const {id:profileId}=(await f.call('/admin',{action:'profile',name:profileName,base:'pm',permissions:['request','discuss']},f.pm)).json
  const restricted={username:'account-review-custom',password:randomUUID(),name:'自定义角色核查'}
  const {id}=(await f.call('/admin',{action:'create',...restricted},f.pm)).json
  await f.call('/admin',{action:'access',id,projectId:f.project,previous:null,
    next:{role:'pm',profileId,profileRevision:1}},f.pm)
  cases.push({label:'受限 PM',account:restricted,name:restricted.name,profileName,delegate:false,platform:false})
  for(const item of cases)await t.test(item.label,async()=>{
    const p=await open(f,'mine',item.account)
    const headerNav=await p.locator('.work-header .account .navitem').allInnerTexts()
    assert.deepEqual(headerNav,['Agent 授权','Skill 管理'])
    const person=p.getByRole('button',{name:'个人中心',exact:true})
    await person.click()
    const accountPage=p.locator('main[data-account-page]')
    await accountPage.waitFor()
    assert.equal(await accountPage.locator('.df-ac-rail').getByRole('button',{name:'平台管理',exact:true}).count(),item.platform?1:0)
    assert.equal(await accountPage.getByRole('button',{name:/Agent 授权/}).count(),0)
    if(item.name)assert.equal(await accountPage.getByRole('heading',{name:item.name,exact:true}).count(),1)
    if(item.profileName)assert.ok((await accountPage.locator('.df-ac-identity').textContent()).includes(item.profileName))
    await accountPage.locator('.df-ac-rail').getByRole('button',{name:'外观与音效',exact:true}).click()
    await accountPage.locator('[data-settings-panel="theme"]').waitFor()
    assert.equal(await accountPage.getByRole('button',{name:/^主题色 #/i}).count(),1)
    assert.equal(await accountPage.getByRole('button',{name:'保存主题色',exact:true}).count(),1)
    for(const {width,mode} of [{width:390,mode:'深色'},{width:1280,mode:'浅色'}]){
      await p.setViewportSize({width,height:844})
      await accountPage.getByRole('radio',{name:new RegExp('^'+mode)}).click()
      assert.equal(await accountPage.getByRole('radio',{name:new RegExp('^'+mode)}).getAttribute('aria-checked'),'true')
      await capture(p,'account-'+item.label+'-'+width)
      const layout=await p.locator('.canvas').evaluate(el=>({
        width:el.scrollWidth,client:el.clientWidth,screen:innerWidth
      }))
      assert.ok(layout.width<=layout.client+1,'个人中心长名称不造成横向溢出 '+JSON.stringify(layout))
    }
    if(item.platform){
      // Verify all 7 Personal Center menu tabs stay pixel-aligned with stable scrollbar gutter and reset scroll on switch.
      await p.setViewportSize({width:1440,height:780})
      const gutter=await p.locator('.canvas').evaluate(el=>getComputedStyle(el).scrollbarGutter)
      assert.equal(gutter,'stable','个人中心外层滚动区应预留稳定滚动条槽，避免切换菜单整体左右晃动')
      const menuNames=['概览与资料','使用手册','外观与音效','账号与安全','项目、成员与通知','平台管理','更新记录']
      let baseline=null
      for(const menu of menuNames){
        await accountPage.locator('.df-ac-rail').getByRole('button',{name:new RegExp('^'+menu)}).click()
        const box=await p.evaluate(()=>{
          const r=s=>{const b=document.querySelector(s).getBoundingClientRect();return {x:b.x,y:b.y,w:b.width}}
          return {account:r('.df-account'),heading:r('.df-account .heading'),rail:r('.df-ac-rail'),main:r('.df-ac-main'),first:r('.df-ac-main > *'),top:document.querySelector('.canvas').scrollTop}
        })
        assert.equal(box.top,0,'切换菜单「'+menu+'」后应回到顶部对齐')
        if(!baseline)baseline=box
        else for(const k of ['account','heading','rail','main','first']){
          assert.ok(Math.abs(box[k].x-baseline[k].x)<=0.5,`切换菜单「${menu}」时 ${k}.x 发生偏移: ${box[k].x} vs ${baseline[k].x}`)
          assert.ok(Math.abs(box[k].y-baseline[k].y)<=0.5,`切换菜单「${menu}」时 ${k}.y 发生偏移: ${box[k].y} vs ${baseline[k].y}`)
          assert.ok(Math.abs(box[k].w-baseline[k].w)<=0.5,`切换菜单「${menu}」时 ${k}.w 发生偏移: ${box[k].w} vs ${baseline[k].w}`)
        }
        if(menu==='使用手册'){
          await p.locator('.canvas').evaluate(el=>{el.scrollTop=360})
        }
        if(menu==='更新记录'){
          productReleases=await readReleases(accountPage.locator('.df-cl-release'))
          assert.ok(productReleases.length>0)
          assert.equal(new Set(productReleases.map(release=>release.version)).size,productReleases.length)
          for(const {notes} of productReleases){
            assert.ok(notes.length>0 && notes.every(note=>note.trim()))
            assert.equal(new Set(notes).size,notes.length,'同版本更新记录应去重')
          }
          await capture(p,'account-updates')
        }
      }
      await accountPage.locator('.df-ac-rail').getByRole('button',{name:/项目、成员与通知/}).click()
      const added='成员管理实测'
      await accountPage.getByRole('button',{name:'添加成员',exact:true}).click()
      const addSheet=p.getByRole('dialog',{name:'添加成员'})
      await addSheet.getByLabel('姓名').fill(added)
      await addSheet.getByLabel('用户名').fill('member-manage-e2e')
      await addSheet.getByLabel('初始密码').fill('MemberPass123!')
      await addSheet.getByRole('button',{name:'添加成员',exact:true}).click()
      const row=accountPage.locator('tr',{hasText:added})
      await row.waitFor()
      await row.getByRole('button',{name:'调整角色',exact:true}).click()
      const roleSheet=p.getByRole('dialog',{name:'调整角色 · '+added})
      await roleSheet.getByRole('button',{name:/^项目角色/}).click()
      await p.getByRole('option',{name:'测试',exact:true}).click()
      await p.keyboard.press('Escape')
      await roleSheet.getByRole('button',{name:'更新角色',exact:true}).click()
      await row.getByText('测试',{exact:true}).waitFor()
      await row.getByRole('button',{name:'移出项目',exact:true}).click()
      const rmSheet=p.getByRole('dialog',{name:'移出项目成员'})
      await rmSheet.getByRole('button',{name:'确认移出项目',exact:true}).click()
      await row.waitFor({state:'detached'})
    }
    await p.locator('.work-header .account').getByRole('button',{name:'Agent 授权',exact:true}).click()
    if(item.delegate){
      await p.getByText('自动取活需要常驻或定时运行的外部客户端。授权不会启动客户端。',{exact:true}).waitFor()
      assert.equal(await p.getByRole('button',{name:'自动化规则',exact:true}).count(),1)
    }else{
      await p.getByRole('heading',{name:'个人账号范围授权 · 外部 Agent',exact:true}).waitFor()
      assert.equal(await p.getByRole('button',{name:'自动化规则',exact:true}).count(),0)
      await p.getByRole('button',{name:'授权 Agent',exact:true}).first().click()
      const issue=p.getByRole('dialog',{name:'授权 Agent'})
      await issue.waitFor()
      assert.equal(await issue.getByRole('checkbox',{name:'查阅项目',exact:true}).count(),1)
      assert.equal(await issue.getByRole('checkbox',{name:'开发任务',exact:true}).count(),item.label==='dev'?1:0)
      assert.equal(await issue.getByRole('checkbox',{name:'独立验证',exact:true}).count(),item.label==='qa'?1:0)
      assert.equal(await issue.getByRole('checkbox',{name:'报告 Bug',exact:true}).count(),item.label==='受限 PM'?0:1)
      await p.keyboard.press('Escape')
    }
  })
  await t.test('只读对照唯一第 39 屏原稿',async()=>{
    const context=await open.newContext(),p=await context.newPage(),errors=[]
    f.pages.add(p)
    p.on('pageerror',error=>errors.push(error.message))
    const source=pathToFileURL(resolve('docs/UXD-前端设计与工作体验/设计稿/设计源文件/DevFlow-页面源码.html')).href
    for(const {width,mode} of [{width:1280,mode:'light'},{width:390,mode:'dark'}]){
      await p.setViewportSize({width,height:844})
      await p.goto(source+'#account&mode='+mode)
      await p.locator('main[data-ac="account"]').waitFor()
      await p.locator('.acRail').getByRole('button',{name:'外观与音效'}).click()
      assert.equal(await p.getByLabel('自由选色').count(),1)
      await capture(p,'account-design-'+width)
      await p.locator('.acRail').getByRole('button',{name:/更新记录/}).click()
      assert.deepEqual(await readReleases(p.locator('.acClRelease')),productReleases,'个人中心实页与设计稿的版本、日期和更新条目应一致')
    }
    assert.deepEqual(errors,[])
  })
})
