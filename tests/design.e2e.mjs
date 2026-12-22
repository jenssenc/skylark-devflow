import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright'

const folder='docs/交付/通用设计/'
const source=folder+'设计源文件/'
const screens=JSON.parse(readFileSync(source+'画面目录.js','utf8').split(' = ')[1].trim().slice(0,-1))
const local=path=>pathToFileURL(resolve(path)).href

test('设计 · 独立画册、交互 HTML 与编辑源文件的 45 个浅深画面', {timeout:120000},async t=>{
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
  assert.equal(await page.locator('#items button').count(),45)
  for(const frame of page.frames().slice(1))await frame.locator('.canvas').waitFor()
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
      if(['board','detail','ideas','pool','mine','versions','bugs','skills'].includes(id))await page.screenshot({path:output+'/'+id+'-'+mode+'.png',animations:'disabled'})
    }
  }
  assert.equal(expected.size,45);assert.deepEqual(errors,[])
  t.diagnostic('45 × 2 主题 + 45 个可编辑源画面。逐页核对正文、弹窗、页面宽度和运行异常。')
})
