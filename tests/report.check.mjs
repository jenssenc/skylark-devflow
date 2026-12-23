import {test} from 'node:test'
import {chromium} from 'playwright'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'

// Read the generated offline report after all the screenshot producers finish.
test('对照页 · 45 组产品与设计、八个模块四档尺寸、深色和手机实拍均可直达',{timeout:60000},async t=>{
  const root=new URL('../.runtime/qa/index.html',import.meta.url)
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1380,height:940}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('requestfailed',r=>errors.push(r.url()))
  await page.goto(root.href+'#assist')
  const keys=await page.locator('#screen option').evaluateAll(nodes=>nodes.map(o=>o.value))
  assert.equal(new Set(keys).size,45)
  assert.equal(await page.inputValue('#screen'),'assist')
  const files=new Set()
  for(const id of keys){
    await page.selectOption('#screen',id)
    const modes=await page.locator('#mode option:enabled').evaluateAll(nodes=>nodes.map(o=>o.value))
    for(const mode of modes){
      await page.selectOption('#mode',mode)
      const shots=await page.locator('main img').evaluateAll(async images=>{
        await Promise.all(images.map(i=>i.decode()))
        return images.map(i=>[i.getAttribute('src'),i.naturalWidth,i.naturalHeight])
      })
      assert.equal(shots.length,['size','app'].includes(mode)?1:2,id+' '+mode)
      for(const [file,w,h] of shots){
        assert.ok(file.includes(id),file+' '+id)
        const size=file.startsWith('mobile-')?'390':file.match(/-(390|1280|1440|2560)[.]png$/)?.[1]
        if(size)assert.deepEqual([w,h],[Number(size),{390:844,1280:720,1440:900,2560:1228}[size]],file)
        files.add(file)
      }
    }
  }
  assert.deepEqual(errors,[])
  assert.equal(files.size,45*3+8*6)
  t.diagnostic('逐项解码 '+files.size+' 张不同图片，未发现缺图或错误尺寸')
})
