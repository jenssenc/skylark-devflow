import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright'

const folder='docs/UXD-前端设计与工作体验/设计稿/'
const source=folder+'设计源文件/'
const screens=JSON.parse(readFileSync(source+'画面目录.js','utf8').split(' = ')[1].trim().slice(0,-1))
const local=path=>pathToFileURL(resolve(path)).href

test('设计 · 沿用原通用画册外框，需求中的编号直达同一本画册',()=>{
  // 478a584 通用版外框。页面、样式和目录独立于外框，可继续追加。
  const shell=readFileSync(source+'DevFlow-画册源码.html','utf8').replaceAll('\r\n','\n')
  assert.equal(createHash('sha256').update(shell).digest('hex'),'92e25e981c7aa46629fbd69a1075b0be6a99b977439bc6fd63beb8e1b97c7e38')
  const requirements='docs/DF-研发协作平台/DF-研发协作平台-需求.md'
  const linked=new Set()
  for(const [,number,path,id] of readFileSync(requirements,'utf8').matchAll(/\[(\d+)\]\(([^)#]*\.html)#(pm-[\w-]+)\)/g)){
    assert.equal(resolve(requirements,'..',path),resolve(folder,'DevFlow-设计总览.html'))
    assert.equal(screens[Number(number)-1]?.[0],id,'画面 '+number)
    linked.add(id)
  }
  assert.deepEqual(linked,new Set(screens.slice(45,75).map(([id])=>id)))
  const hours='docs/WH-研发工时与投入分析/WH-研发工时与投入分析-需求.md'
  const whLinks=new Set()
  for(const [,number,path,id] of readFileSync(hours,'utf8').matchAll(/\[(\d+)\]\(([^)#]*\.html)#(wh-[\w-]+)\)/g)){
    assert.equal(resolve(hours,'..',path),resolve(folder,'DevFlow-设计总览.html'))
    assert.equal(screens[Number(number)-1]?.[0],id)
    whLinks.add(id)
  }
  assert.equal(whLinks.size,13)
  assert.deepEqual(whLinks,new Set([...screens.slice(75,87).map(([id])=>id),'wh-gantt']))
  const uxd='docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-需求.md'
  const agentLinks=new Set()
  for(const [,number,path,id] of readFileSync(uxd,'utf8').matchAll(/\[(\d+)\]\(([^)#]*\.html)#(agents)\)/g)){
    assert.equal(resolve(uxd,'..',path),resolve(folder,'DevFlow-设计总览.html'))
    assert.equal(screens[Number(number)-1]?.[0],id)
    agentLinks.add(id)
  }
  assert.equal(agentLinks.size,1)
  assert.deepEqual(agentLinks,new Set(screens.slice(87,88).map(([id])=>id)))
})

test('设计 · 共用画册、交互 HTML 与编辑源文件的 89 个浅深画面', {timeout:240000},async t=>{
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  const output='.runtime/qa/design'
  await mkdir(output,{recursive:true})
  const errors=[]
  const page=await browser.newPage({viewport:{width:1536,height:960},reducedMotion:'reduce'})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push([page.url().split('#').at(-1),e.message]))
  page.on('requestfailed',r=>errors.push([r.url().slice(-96),r.failure()?.errorText]))
  await page.goto(local(folder+'DevFlow-设计总览.html')+'#board&mode=both')
  await page.locator('iframe').nth(1).waitFor()
  assert.equal(await page.locator('#items button').count(),89)
  for(const frame of page.frames().slice(1))await frame.locator('.canvas').waitFor()
  // 同一份目录从 01 顺排，不允许把新画面挪到开头，或在 45 后跳回 01。
  assert.deepEqual(await page.locator('#items button small').allTextContents(),screens.map((_,i)=>String(i+1).padStart(2,'0')))
  await page.locator('#p44').click()
  await page.locator('#next').click()
  for(const frame of page.frames().slice(1))await frame.locator('main[data-pm="pm-today"]').waitFor()
  assert.equal(await page.locator('#position').innerText(),'46 / 89')
  assert.equal(await page.locator('#frameLink').getAttribute('href'),'DevFlow-交互设计稿.html#pm-today&mode=light')
  await page.locator('#prev').click()
  assert.match(page.url(),/#loading&/)
  await page.locator('#p74').click()
  await page.frameLocator('iframe').first().locator('main[data-pm="pm-down"]').waitFor()
  await page.locator('#next').click()
  await page.frameLocator('iframe').first().locator('main[data-wh="wh-week"]').waitFor()
  assert.equal(await page.locator('#position').innerText(),'76 / 89')
  await page.locator('#p86').click()
  await page.frameLocator('iframe').first().locator('main[data-wh="wh-settings"]').waitFor()
  await page.locator('#next').click()
  await page.frameLocator('iframe').first().locator('main[data-ac="agents"]').waitFor()
  assert.equal(await page.locator('#position').innerText(),'88 / 89')
  await page.locator('#next').click()
  await page.frameLocator('iframe').first().locator('main[data-wh="wh-gantt"]').waitFor()
  assert.equal(await page.locator('#position').innerText(),'89 / 89')
  await page.locator('#next').click()
  assert.equal(await page.locator('#position').innerText(),'1 / 89')
  assert.match(page.url(),/#board&/)
  const expected=new Map()
  for(const [path,mode] of [[folder+'DevFlow-交互设计稿.html','light'],[folder+'DevFlow-交互设计稿.html','dark'],[source+'DevFlow-页面源码.html','light']]){
    for(const [id,,title] of screens){
      // Each deep link needs its own document. Hash-only navigation retains read
      // receipts and can expose both sides of a notification count transition.
      await page.goto(local(path)+'?screen='+id+'#'+id+'&mode='+mode)
      await page.waitForFunction(({title})=>document.title.startsWith(title+' · ')&&document.querySelector('.canvas')?.innerText.trim().length>0,{title})
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
      const content=await page.evaluate(()=>({labels:document.querySelector('.canvas')?.innerText,dialog:document.querySelector('[role=dialog]')?.innerText||'',
        bg:getComputedStyle(document.body).backgroundColor,wide:document.documentElement.scrollWidth>innerWidth+1}))
      assert.ok(!content.wide,id+' 整页横向溢出')
      assert.doesNotMatch(content.labels+content.dialog,/undefined|\bNaN\b/,id)
      if(!expected.has(id))expected.set(id,content)
      else {
        const ref=expected.get(id)
        assert.equal(content.labels,ref.labels,id+' 正文')
        assert.equal(content.dialog,ref.dialog,id+' 对话框')
        if(mode==='dark')assert.notEqual(content.bg,ref.bg,id+' 深色背景')
      }
      if(path.startsWith(source))continue
      await page.screenshot({path:output+'/'+id+'-'+mode+'.png',animations:'disabled'})
    }
  }
  assert.equal(expected.size,89);assert.deepEqual(errors,[])
  t.diagnostic('89 × 2 主题 + 89 个可编辑源画面。逐页核对正文、弹窗、页面宽度和运行异常。')
})

test('设计 · 46～75 同一画册的四档宽度与连续操作',{timeout:240000},async()=>{
  const {checkDesignFlows}=await import('./design-flows.mjs')
  await checkDesignFlows()
})

test('设计 · 工时周表、补录、月表、投入与导出预览', {timeout:90000},async t=>{
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  const errors=[]
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4500)
  const visit=async id=>page.goto(local(folder+'DevFlow-交互设计稿.html')+'?view='+id+'#'+id)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const view=id=>page.locator('[data-wh="wh-'+id+'"]').waitFor()
  const cell=page.getByLabel('PM-118 12月24日',{exact:true})
  const select=async(name,value)=>{
    await page.getByRole('combobox',{name,exact:true}).click()
    await page.getByRole('option',{name:value,exact:true}).click()
  }
  await visit('mine')
  await click('我的工时')
  await view('week')
  await cell.fill('1.25')
  await cell.press('Tab')
  assert.match(await page.locator('.whTotal').innerText(),/29\.25/)
  await cell.fill('25')
  await cell.press('Enter')
  assert.equal(await cell.inputValue(),'1.25')
  await click('核对记录')
  await page.getByLabel('PM-118 新增工时').fill('0.75')
  await click('确认补录')
  await view('week')
  assert.match(await page.locator('.whTotal').innerText(),/30/)
  await page.locator('.whGrid .whToday button').first().click()
  assert.equal(await page.locator('[role=dialog] tbody tr').count(),2)
  await page.keyboard.press('Escape')
  await click('工时统计')
  await view('people')
  await select('全部人员','林悦')
  assert.equal(await page.locator('.whNumbers tbody tr').count(),2)
  await click('导出 Excel')
  await view('export')
  await click('预览工时明细')
  await click('预览导出结果')
  assert.match(await page.locator('main').innerText(),/共 6 张表/)
  await click('返回统计')
  await select('统计月份','2026 年 11 月')
  await page.getByText('已封存',{exact:true}).waitFor()
  await visit('wh-detail')
  assert.match(await page.locator('.whMetrics').innerText(),/38 h/)
  assert.match(await page.locator('.whMetrics').innerText(),/58\.3%/)
  await click('登记工时')
  await view('entry')
  await click('2 h')
  await click('确认登记')
  await view('week')
  assert.match(await page.locator('.whTotal').innerText(),/30/)
  await visit('wh-settings')
  await click('封存本月')
  await click('确认封存本月')
  await click('返回统计')
  await click('我的工时')
  assert.ok(await cell.isDisabled())
  await page.setViewportSize({width:390,height:844})
  for(const [id] of screens.slice(75,87)){
    await visit(id)
    await page.locator('[data-wh="'+id+'"]').waitFor()
    assert.ok(await page.locator('.canvas').evaluate(el=>el.scrollWidth<=el.clientWidth+1),id)
  }
  assert.deepEqual(errors,[])
})

test('设计 · 个人中心与外部 Agent 授权及接入说明', {timeout:90000},async t=>{
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  const errors=[]
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(4500)
  const visit=async(id,mode='light')=>page.goto(local(folder+'DevFlow-交互设计稿.html')+'?ac='+id+'#'+id+'&mode='+mode)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const mainText=()=>page.locator('main.ac').innerText()

  await visit('account')
  await page.locator('main[data-ac="account"]').waitFor()
  const rightNav=await page.locator('.topbar .account .navitem').allInnerTexts()
  assert.deepEqual(rightNav,['Agent 授权','Skill 管理'])
  assert.match(await mainText(),/平台治理入口/)
  await click('研发成员')
  assert.doesNotMatch(await mainText(),/平台治理入口/)
  await click('平台管理员')
  await page.locator('.acRail').getByRole('button',{name:'外观与音效'}).click()
  assert.equal(await page.locator('.acGradPreview[data-accent-gradient]').count(),1)
  assert.equal(await page.getByRole('checkbox',{name:'开启主题色渐变质感'}).getAttribute('aria-checked'),'true')
  assert.equal(await page.getByLabel('自由选色').count(),1)
  await page.getByLabel('主题色色值').fill('#12805C')
  assert.equal(await page.getByLabel('自由选色').inputValue(),'#12805c')
  await page.getByRole('radio',{name:/深色/}).click()
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark')
  await page.getByRole('radio',{name:/浅色/}).click()
  await page.getByRole('tab',{name:/组件圆角/}).click()
  assert.match(await mainText(),/工作台圆角/)
  await page.getByRole('tab',{name:/界面音效/}).click()
  assert.match(await mainText(),/交互音试听/)
  await page.locator('.acRail').getByRole('button',{name:'账号与安全'}).click()
  await click('更新登录密码')
  assert.match(await mainText(),/请输入当前密码/)
  await page.locator('.acRail').getByRole('button',{name:/项目、成员与通知/}).click()
  await click('添加成员')
  await page.getByLabel('姓名').fill('林深')
  await page.getByLabel('用户名').fill('linshen')
  await click('确认添加')
  assert.match(await mainText(),/林深/)
  await page.locator('tr',{hasText:'林深'}).getByRole('button',{name:'调整角色'}).click()
  await page.locator('[role="dialog"]').getByRole('button',{name:'测试',exact:true}).click()
  await click('更新角色')
  assert.match(await page.locator('tr',{hasText:'林深'}).innerText(),/测试/)
  await page.locator('tr',{hasText:'林深'}).getByRole('button',{name:'移出项目'}).click()
  await click('确认移出项目')
  assert.doesNotMatch(await mainText(),/林深/)
  await page.locator('.topbar .account .navitem',{hasText:'Agent 授权'}).click()
  await page.locator('main[data-ac="agents"]').waitFor()
  assert.match(await mainText(),/前端助手/)
  const inspectBox=await page.getByRole('button',{name:'查看授权'}).first().boundingBox()
  assert.ok(inspectBox&&inspectBox.height<=32,'查看授权按钮不应竖向折行')
  await page.screenshot({path:'.runtime/qa/design/agents-light.png'})
  await click('授权 Agent')
  await page.getByLabel('执行端名称').fill('构建助手')
  await click('确认授权')
  assert.match(await page.locator('[role="dialog"]').innerText(),/df_ag_preview_/)
  await click('去接入说明')
  assert.match(await page.locator('.acCode').innerText(),/connector\/mcp\.ts/)
  await click('CLI')
  assert.match(await page.locator('.acCode').innerText(),/connector\/cli\.ts tools/)
  await click('Worker')
  assert.match(await page.locator('.acCode').innerText(),/connector\/worker\.ts/)

  await page.setViewportSize({width:390,height:844})
  for(const id of ['account','agents']){
    for(const mode of ['light','dark']){
      await visit(id,mode)
      await page.locator('main[data-ac="'+id+'"]').waitFor()
      assert.ok(await page.locator('.canvas').evaluate(el=>el.scrollWidth<=el.clientWidth+1),id+' '+mode+' 窄屏横向溢出')
    }
  }
  assert.deepEqual(errors,[])
})
