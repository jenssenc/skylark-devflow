import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {interactiveSource} from '../src/work/prototypeRuntime.ts'
import {ref} from './fixture.mjs'
import {session,web} from '../src/work/workspace.fixture.mjs'

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGACcBA/+7X6I5AAAAAElFTkSuQmCC','base64')
const action='requirement.prototype'
const by=(p,name,role='button')=>p.getByRole(role,{name,exact:typeof name==='string'})
const html=(name,title)=>({name,mimeType:'text/html',buffer:Buffer.from('<!doctype html><meta charset="utf-8"><h1>'+title+'</h1><script>document.title="脚本已执行";document.querySelector("h1").remove()</script>')})

test('原型长页仅定位到现有分区，保留订单和输入，关闭快照后仍停在日志',async t=>{
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('http://localhost/preview',r=>r.fulfill({contentType:'text/html',body:
    '<iframe sandbox="allow-scripts"></iframe><script>onmessage=e=>Object.assign(document.body.dataset,e.data)</script>'}))
  const inner=page.frameLocator('iframe')
  const mount=async(view,scope,sections)=>{
    await page.goto('http://localhost/preview')
    // Reproduce the legacy public page methods without depending on local RIMO files.
    const source=`<html data-view="${view}"><head></head><body><div id="app" class="${scope}">
      <nav class="jump-line"><button>定位</button></nav><input>
      ${sections.map(id=>'<section tabindex="-1" style="height:320px" id="'+id+'"></section>').join('')}
      </div><script>
        const vm={$watch(){},billingSnapshotItems:['本单'],openSnapshotVersion(value){document.title=value},
          readAt(id){if(id)document.getElementById(id).focus()}}
        document.getElementById('app')._vnode={component:{proxy:vm}}
        document.querySelector('button').onclick=()=>vm.readAt('${sections[0]}')
      </script></body></html>`
    await page.locator('iframe').evaluate((el,html)=>{el.srcdoc=html},interactiveSource(source,view))
    await page.waitForFunction(()=>document.body.dataset.inlineSteps)
    await inner.locator('input').fill('45')
    return page.locator('body').getAttribute('data-inline-steps')
  }
  const move=async key=>{
    await page.locator('iframe').evaluate((el,inlineStep)=>el.contentWindow.postMessage({inlineStep},'*'),key)
    await page.waitForFunction(k=>document.body.dataset.previewStep===k,key)
    assert.equal(await inner.locator('input').inputValue(),'45')
  }
  assert.equal(await mount('retail_settings','legacy-settings',['store-dispatch']),'retail_settings,retail_dispatch_rule')
  await move('retail_dispatch_rule')
  await inner.locator('#store-dispatch:focus').waitFor()
  await move('retail_settings')
  await inner.getByRole('button',{name:'定位'}).click()
  await page.waitForFunction(()=>document.body.dataset.previewStep==='retail_dispatch_rule')
  await mount('retail_order_detail','dossier',['sheet-snap','sheet-audit'])
  await move('retail_snapshot')
  assert.equal(await inner.locator('title').textContent(),'本单')
  await move('retail_audit')
  await inner.locator('#sheet-audit:focus').waitFor()
  await inner.locator('#sheet-snap').focus()
  assert.equal(await page.locator('body').getAttribute('data-preview-step'),'retail_audit')
  // The rule section shares the frame with a sidebar. Its number field needs
  // room for both stepper buttons even when the overall frame is wide.
  await page.locator('iframe').evaluate((frame,html)=>{
    frame.width='1036'
    frame.srcdoc=html
  },interactiveSource(`<html data-view="retail_settings"><head><style>
    .el-row,.el-form-item{display:flex}
    .el-col{width:33%;min-width:0}
    .el-form-item__label{width:160px;flex-shrink:0}
    .el-input-number{width:120px;min-width:0;max-width:100%;box-sizing:border-box;padding:0 32px}
    input{width:100%;min-width:0}
  </style></head><body class="settings"><section class="store-rule-section" style="width:668px">
    <div class="el-row"><div class="el-col"><div class="el-form-item">
      <label class="el-form-item__label" for="hold">保留时长</label>
      <div class="el-input-number"><input type="number" id="hold" value="30"></div>
    </div></div></div>
  </section></body></html>`,'retail_settings'))
  const hold=inner.getByLabel('保留时长')
  await hold.waitFor()
  assert.ok((await hold.boundingBox()).width>=48)
  await hold.fill('45')
  assert.equal(await hold.inputValue(),'45')
  assert.deepEqual(errors,[])
})

test('提案提交人就地补充步骤，采纳后同一标签页显示关联需求的最新规则',{timeout:90000},async t=>{
  const f=await session(t),open=await web(t)
  const pm=await f.newUser('other-reviewer','评审人','pm')
  const old=await fetch(f.url+'/api'+f.base+'/attachments',{
    method:'POST',headers:{...f.pm,'content-type':'application/octet-stream','x-file-name':encodeURIComponent('验车.html')},
    body:html('验车.html','检查车况').buffer,
  })
  assert.equal(old.status,200)
  const file=await old.json()
  const draft=await f.act('proposal.create',{title:'交还车辆',desc:'收车时核对结果',attachments:[file]})
  const p=await open(f,'ideas/'+draft.id)
  const tab=by(p,'原型与规则','tab')
  await tab.click()
  await by(p,'添加原型').click()
  const editor=by(p,'补充原型与规则','dialog')
  await editor.getByLabel('上传 HTML 原型').setInputFiles([html('交还.html','确认归还')])
  await by(editor,'添加规则').click()
  await editor.getByLabel('规则项1',{exact:true}).fill('落锁')
  await editor.getByLabel('说明1',{exact:true}).fill('回查原操作')
  await by(editor,'保存原型与规则').click()
  const gallery=p.locator('.rpGallery')
  await gallery.getByText('回查原操作').waitFor()
  await by(gallery,'02 交还').click()
  await gallery.frameLocator('iframe').getByText('确认归还').waitFor()
  const {data}=await f.view()
  assert.equal(data.requirements.length,0)
  const pending=data.proposals.find(row=>row.id===draft.id)
  assert.equal(pending.state,'待审核')
  assert.deepEqual(pending.prototypes.map(a=>a.name),['验车.html','交还.html'])
  const adopted=await f.act('proposal.adopt',ref(pending),pm)
  const row=(await f.view()).data.requirements.find(row=>row.id===adopted.req)
  assert.equal(row.prototypes[0].url,file.url)
  await f.act(action,{...ref(row),prototypeBody:'用原记录重试',prototypes:row.prototypes})
  await p.reload()
  await tab.click()
  await gallery.getByText('用原记录重试').waitFor()
  assert.equal(await by(p,'添加原型').count(),0)
  await by(p,'查看关联需求').click()
  await p.setViewportSize({width:1280,height:720})
  await tab.click()
  await gallery.getByText('用原记录重试').waitFor()
  await by(p,'添加原型').waitFor()
  await gallery.locator('iframe').waitFor()
  const steps=await gallery.locator('.rpNavigator').boundingBox()
  const footer=await p.locator('.work-modal:has(.work-evaluate) .footer').boundingBox()
  assert(steps && footer && steps.y+steps.height<=footer.y+1,'需求池原型步骤应完整显示在操作栏上方')
})

test('正式需求详情 · 自由插图与 HTML 原型分开编辑、多页切换、放大、重读和权限',{timeout:100000},async t=>{
  const f=await session(t),open=await web(t)
  const {user,appearance}=(await f.call('/session',undefined,f.pm)).json
  await f.call('/appearance',{accountId:user.id,expectedRevision:appearance.revision,themeColor:'#B32D6A'},f.pm)
  const account={role:'dev',username:'dev-prototype',name:'开发成员',password:randomUUID()}
  await f.call(f.base+'/members',account,f.pm)
  const v=await f.act('version.create',{name:'0.1',date:'2030-01-01'})
  const r=await f.act('requirement.create',{version:v.name,title:'列表按筛选结果导出',desc:'导出当前可见列',criteria:['仅导出已授权的列']})
  const p=await open(f,'detail/'+r.id)
  const tab=name=>by(p,name,'tab').click()
  const edit=by(p,'添加原型')
  assert.equal(await by(p,'提案原文','tab').count(),0)
  const dialog=by(p,'补充原型与规则','dialog')
  const gallery=p.locator('.rpGallery')
  const header=by(p,'需求来源与负责人','group')
  await header.waitFor()
  assert.match(await header.innerText(),/人工提交/)
  assert.equal(await p.locator('article .rpAttribution').count(),0)
  await by(p,'编辑需求').click()
  const editor=by(p,'编辑需求','dialog')
  await editor.waitFor()
  assert.equal(await editor.getByText(/原型与规则/).count(),0)
  await by(editor,'取消').click()
  await tab('原型与规则')
  await gallery.getByText('还没有原型或规则说明').waitFor()
  await edit.click()
  const body=dialog.getByLabel('原型图与业务说明',{exact:true})
  await dialog.getByLabel('原型名称',{exact:true}).fill('列表导出流程')
  await by(dialog,'添加规则').click()
  await dialog.getByLabel('规则项1',{exact:true}).fill('跨页筛选')
  await dialog.getByLabel('说明1',{exact:true}).fill('导出所有筛选结果')
  await by(dialog,'添加文案').click()
  await dialog.getByLabel('位置1',{exact:true}).fill('确认按钮')
  await dialog.getByLabel('文案1',{exact:true}).fill('确认导出')
  await body.fill('选择导出范围。\n\n\n\n仅导出匹配行。')
  await body.evaluate(el=>{const i=el.value.indexOf('\n\n')+2;el.setSelectionRange(i,i)})
  await dialog.locator('input[type=file][accept*="image"]').setInputFiles({name:'筛选.png',mimeType:'image/png',buffer:png})
  await p.waitForFunction(()=>document.querySelector('.rpForm textarea.work-md-textarea')?.value.includes('/attachments/'))
  assert.match(await body.inputValue(),/选择导出范围。[\s\S]+!\[筛选.png\][\s\S]+仅导出匹配行。/)
  const cursor=await body.evaluate(el=>({position:el.selectionStart,expected:el.value.indexOf('\n\n仅导出')}))
  assert.equal(cursor.position,cursor.expected,'图片上传完成后应在插入处继续编辑')
  const themed=html('列表.html','列表原型')
  themed.buffer=Buffer.from(themed.buffer.toString().replace('<meta','<html data-skylark-theme lang="zh"><meta'))
  await dialog.getByLabel('上传 HTML 原型').setInputFiles([themed,html('确认框.html','确认范围')])
  await by(dialog,'移除原型 确认框.html').waitFor()
  await dialog.getByLabel('原型链接').fill('https://example.org/export')
  await by(dialog,'前移 确认框.html').click()
  await by(dialog,'后移 确认框.html').click()
  await dialog.getByLabel('链接名称').fill('外部方案')
  async function save(){
    const reply=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type===action)
    await by(dialog,'保存原型与规则').click()
    const response=await reply
    assert.equal(response.status(),200,(await response.json()).error)
    await dialog.waitFor({state:'hidden'})
    return (await response.json()).result
  }
  const saved=await save()
  assert.equal(saved.prototypes.length,3)
  assert.equal(saved.prototypeTitle,'列表导出流程')
  assert.deepEqual(saved.prototypeRules,[{item:'跨页筛选',value:'导出所有筛选结果'}])
  assert.deepEqual(saved.prototypeCopy,[{item:'确认按钮',value:'确认导出'}])
  await gallery.getByText(saved.prototypeTitle).waitFor()
  await gallery.getByRole('cell',{name:'跨页筛选'}).waitFor()
  await tab('界面文案')
  await gallery.getByRole('cell',{name:'确认导出'}).waitFor()
  await tab('交互规则')
  assert.deepEqual(saved.criteria,r.criteria)
  assert.equal(saved.desc,r.desc)
  assert.equal(await gallery.getByText(/验收条件|验收条款|仅导出已授权的列/).count(),0)
  const frame=gallery.frameLocator('iframe')
  await frame.getByText('列表原型').waitFor()
  assert.equal(await gallery.locator('iframe').getAttribute('sandbox'),'')
  const checkColor=async mode=>{
    const root=frame.locator('html[data-theme="'+mode+'"]')
    await root.waitFor()
    const read=(selector,name)=>selector.evaluate((node,key)=>getComputedStyle(node).getPropertyValue(key).trim(),name)
    assert.equal(await read(root,'--skylark-accent'),await read(p.locator('html'),'--accent-solid'))
    assert.equal(await read(root,'--skylark-surface'),await read(p.locator('html'),'--surface'))
  }
  await checkColor('light')
  await by(p,'切换深色').click();await checkColor('dark')
  await by(p,'切换浅色').click();await checkColor('light')
  const selected=gallery.locator('[aria-current=step]')
  assert.equal(await selected.innerText(),'01 列表')
  assert(await by(gallery,'上一步').isDisabled())
  const devSnap=()=>gallery.locator('.rpDevices button').evaluateAll(els=>els.map(e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}}))
  const devBefore=await devSnap()
  await by(gallery,'手机端').click()
  const devAfter=await devSnap()
  devBefore.forEach((b,i)=>{for(const k of ['x','y','w','h'])assert.ok(Math.abs(b[k]-devAfter[i][k])<=0.5,`切换设备按钮 ${i}.${k} 发生偏移`)})
  assert.equal((await gallery.locator('iframe').boundingBox()).width,388)
  await by(gallery,'下一步').click()
  await frame.getByText('确认范围').waitFor()
  assert.equal(await frame.locator('html').getAttribute('data-theme'),null)
  assert.equal(await selected.innerText(),'02 确认框')
  const originalPreview=await gallery.locator('iframe').elementHandle()
  await by(gallery,'全屏').click()
  const full=by(p,'确认框.html','dialog')
  await full.frameLocator('iframe').getByText('确认范围').waitFor()
  assert(await originalPreview.evaluate(el=>el.isConnected),'切换全屏不能重建预览')
  assert.equal((await full.locator('iframe').boundingBox()).width,388)
  if(await full.evaluate(node=>node===document.fullscreenElement)){
    assert(await by(full,'退出全屏').isVisible())
  }else{
    assert(await full.evaluate(node=>node.matches(':popover-open')))
    assert(await by(full,'退出放大').isVisible())
    assert.match(await full.getByRole('status').innerText(),/未允许全屏.*窗口内放大/)
  }
  await by(full,'重置').click()
  await by(p,'列表.html','dialog').frameLocator('iframe').getByText('列表原型').waitFor()
  assert.equal(await by(p,'电脑端').getAttribute('aria-pressed'),'true')
  await p.keyboard.press('Escape');await p.getByRole('dialog').waitFor({state:'hidden'})
  await by(gallery,'全屏').and(p.locator(':focus')).waitFor({timeout:2500})
  await by(gallery,'03 外部方案').click()
  assert(await by(gallery,'下一步').isDisabled())
  assert.equal(await by(p,/打开原型/,'link').getAttribute('href'),'https://example.org/export')
  assert.deepEqual(await gallery.locator('.work-md>p').allTextContents(),['选择导出范围。','','仅导出匹配行。'])
  assert.equal(await gallery.locator('figcaption').count(),0)
  const photo=by(gallery,/查看大图/)
  await photo.click();await p.locator('.work-md-lightbox-stage img').waitFor()
  await p.keyboard.press('Escape');await photo.and(p.locator(':focus')).waitFor()
  await tab('详情');await p.getByText('仅导出已授权的列',{exact:true}).waitFor()
  await tab(/^关联 Bug/);await p.getByText('暂无关联 Bug').waitFor()
  await tab(/^子任务/);await tab('原型与规则')
  await edit.click();await body.fill('我尚未提交的补充说明。')
  await f.act(action,{...ref(saved),prototypeBody:'同事已经更新了说明。',prototypes:saved.prototypes})
  await dialog.locator('.work-revision').waitFor()
  assert.equal(await body.inputValue(),'我尚未提交的补充说明。')
  assert(await by(dialog,'保存原型与规则').isDisabled())
  await by(dialog,'取消').click();await p.reload();await tab('原型与规则')
  await gallery.getByText('同事已经更新了说明。').waitFor()
  await gallery.getByRole('cell',{name:'导出所有筛选结果'}).waitFor()
  await frame.getByText('列表原型').waitFor()
  await p.setViewportSize({width:1440,height:780})
  let baseline=null
  for(const name of ['详情','原型与规则',/^讨论/,'记录','详情']){
    await tab(name)
    const rect=await p.evaluate(()=>{
      const r=s=>{const b=document.querySelector(s).getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}}
      return {title:r('.detailTitle'),rpTitle:r('.rpTitle'),actions:r('.rpTitleActions'),reading:r('.reading'),aside:r('.tasksAside'),gutter:getComputedStyle(document.querySelector('.bodyScroll')).scrollbarGutter}
    })
    assert.equal(rect.gutter,'stable','正文区应保留稳定滚动条槽')
    if(!baseline)baseline=rect
    else for(const k of ['title','rpTitle','actions','reading','aside']){
      assert.ok(Math.abs(rect[k].x-baseline[k].x)<=0.5,`切换页签时 ${k}.x 发生偏移`)
      assert.ok(Math.abs(rect[k].y-baseline[k].y)<=0.5,`切换页签时 ${k}.y 发生偏移`)
      assert.ok(Math.abs(rect[k].h-baseline[k].h)<=0.5,`切换页签时 ${k}.h 发生偏移`)
    }
  }
  await tab('原型与规则')
  for(const width of [1440,1060,768,390]){
    await p.setViewportSize({width,height:900})
    assert(await p.locator('.detailTitle').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'标题与页签不溢出 '+width)
    assert(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'原型不溢出 '+width)
  }
  const dev=await open(f,'detail/'+r.id,account)
  await by(dev,'原型与规则','tab').click()
  await dev.frameLocator('.rpGallery iframe').getByText('列表原型').waitFor()
  assert.equal(await by(dev,'添加原型').count(),0)
  await by(dev,'界面文案','tab').click()
  await dev.getByRole('cell',{name:'确认导出'}).waitFor()
  const sample=await session(t,{sample:true})
  const {data}=await sample.view()
  const req=data.requirements.find(r=>r.version&&data.proposals.some(x=>x.id===r.source&&x.desc))
  const source=data.proposals.find(x=>x.id===req.source)
  const detail=await open(sample,'detail/'+req.id)
  await by(detail,'提案原文','tab').click()
  await detail.locator('article.prose .work-md').waitFor()
  assert((await detail.locator('article.prose').innerText()).includes(source.desc))
  await by(detail,/^讨论/,'tab').click()
  await detail.locator('article.prose .reply').waitFor()
  await by(detail,'记录','tab').click()
  await detail.locator('article.prose').getByText('操作记录').waitFor()
})

test('需求正文 · 图片分散在说明之间，等待上传时可继续编辑和移动选区',{timeout:60000},async t=>{
  const f=await session(t),open=await web(t)
  const {name:version}=await f.act('version.create',{name:'1.5',date:'2030-01-01'})
  const r=await f.act('requirement.create',{version,title:'导出流程',desc:'筛选项目。\n\n配图甲\n\n确认导出。\n\n配图乙\n\n完成后下载。'})
  const p=await open(f,'detail/'+r.id)
  await by(p,'编辑需求').click()
  const editor=by(p,'编辑需求','dialog')
  const body=editor.getByLabel('需求说明',{exact:true})
  const select=text=>body.evaluate((el,text)=>{
    const start=el.value.indexOf(text)
    if(start<0)throw Error('缺少正文 '+text)
    el.focus();el.setSelectionRange(start,start+text.length,'backward')
  },text)
  const insert=name=>editor.locator('.work-md-editor input[accept*="image"]').setInputFiles({name,mimeType:'image/png',buffer:png})
  const pause=Promise.withResolvers()
  await p.route('**/attachments',async route=>{await pause.promise;await route.continue()},{times:1})
  try{
    await select('配图甲');await insert('筛选.png')
    await p.waitForFunction(()=>document.querySelector('textarea.work-md-textarea')?.value.includes('#uploading-'))
    await select('筛选项目');await p.keyboard.insertText('按状态筛选项目')
    await select('配图乙')
  }finally{pause.resolve()}
  await p.waitForFunction(()=>document.querySelector('textarea.work-md-textarea')?.value.includes('/attachments/'))
  assert.deepEqual(await body.evaluate(el=>[el.value.slice(el.selectionStart,el.selectionEnd),el.selectionDirection]),['配图乙','backward'])
  await insert('确认.png')
  await by(editor,'保存修改').click();await editor.waitFor({state:'hidden'})
  await p.reload()
  const prose=p.locator('article.prose>.work-md')
  await prose.waitFor()
  assert.deepEqual(await prose.locator(':scope>p').allTextContents(),['按状态筛选项目。','','确认导出。','','完成后下载。'])
  assert.equal(await prose.locator('figcaption').count(),0)
  for(const name of ['筛选.png','确认.png']){
    const photo=by(prose,'查看大图 '+name)
    await photo.click()
    await p.locator('.work-md-lightbox-stage').getByAltText(name,{exact:true}).waitFor()
    await p.keyboard.press('Escape');await photo.and(p.locator(':focus')).waitFor()
  }
})
