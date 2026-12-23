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
  assert.deepEqual(linked,new Set(screens.slice(45).map(([id])=>id)))
})

test('设计 · 共用画册、交互 HTML 与编辑源文件的 75 个浅深画面', {timeout:240000},async t=>{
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
  assert.equal(await page.locator('#items button').count(),75)
  for(const frame of page.frames().slice(1))await frame.locator('.canvas').waitFor()
  // 同一份目录从 01 顺排，不允许把新画面挪到开头，或在 45 后跳回 01。
  assert.deepEqual(await page.locator('#items button small').allTextContents(),screens.map((_,i)=>String(i+1).padStart(2,'0')))
  await page.locator('#p44').click()
  await page.locator('#next').click()
  for(const frame of page.frames().slice(1))await frame.locator('main[data-pm="pm-today"]').waitFor()
  assert.equal(await page.locator('#position').innerText(),'46 / 75')
  assert.equal(await page.locator('#frameLink').getAttribute('href'),'DevFlow-交互设计稿.html#pm-today&mode=light')
  await page.locator('#prev').click()
  assert.match(page.url(),/#loading&/)
  await page.locator('#p74').click()
  await page.frameLocator('iframe').first().locator('main[data-pm="pm-down"]').waitFor()
  await page.locator('#next').click()
  assert.equal(await page.locator('#position').innerText(),'1 / 75')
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
  assert.equal(expected.size,75);assert.deepEqual(errors,[])
  t.diagnostic('75 × 2 主题 + 75 个可编辑源画面。逐页核对正文、弹窗、页面宽度和运行异常。')
})

test('设计 · 46～75 同一画册的四档宽度与连续操作',{timeout:240000},async()=>{
  const {checkDesignFlows}=await import('./design-flows.mjs')
  await checkDesignFlows()
})
