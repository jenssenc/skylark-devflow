import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {build} from 'vite'
import {createApi} from '../server/api.ts'
import {fixture} from './fixture.mjs'
import {localFixture} from './awf-local.fixture.mjs'
const click=(scope,name)=>scope.getByRole('button',{name,exact:true}).first().click()
const option='由已授权的 Agent 自主执行至可体验版本'

test('人工项目无新增操作，PM 勾选后关页，常驻 Worker 交付、接反馈重交，产品验收保持人工',{timeout:480000},async t=>{
  const f=await fixture()
  let site,browser
  const errors=[]
  const {attach,port,dir}=await localFixture(t,f)
  t.after(async()=>{
    try{await browser?.close()}finally{try{await site?.close()}finally{await f.dispose()}}
    assert.deepEqual(errors,[])
  })
  // Serve the app over an actual loopback connection. A synthetic navigation has no
  // local network origin and cannot embed a separate loopback preview in Chrome.
  const client=dir+'/client'
  await build({logLevel:'silent',configLoader:'native',build:{outDir:client}})
  site=createApi(f.db,{client,localDemo:true})
  const url=await site.listen({host:'127.0.0.1',port:0})
  browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  async function open(route){
    const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900},reducedMotion:'reduce'})
    page.on('pageerror',e=>errors.push(e.message))
    await page.goto(url+'/?project='+f.project+'#'+route)
    await click(page,'进入本地工作区')
    await page.locator('header.work-header').waitFor()
    return page
  }
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  const req=await f.act('requirement.create',{title:'提交完成提示',desc:'显示完成',ends:['Web'],criteria:['完成']})
  const schedule=async()=>{
    const p=await open('pool')
    await click(p,'排期')
    await p.getByRole('dialog').waitFor()
    return p
  }
  for(const [index,mode] of ['manual','mixed','auto'].entries()){
    await f.act('automation.policy',{id:'default',revision:index,mode,leaseSeconds:90})
    const p=await schedule()
    const dialog=p.getByRole('dialog')
    assert.equal(await dialog.getByText(option).count(),index===2?1:0)
    if(mode==='auto'){
      const choice=dialog.getByRole('checkbox',{name:option})
      assert.equal(await choice.isChecked(),false)
      assert.equal(await dialog.getByText(/执行端需保持运行/).count(),0)
      await dialog.getByText(option).click()
      assert.equal(await choice.isChecked(),true)
      await dialog.getByText(/尚缺开发、测试、协调授权。执行端需保持运行/).waitFor()
      for(const worker of [await attach('dev','develop',['develop']),await attach('qa','verify',['verify','review'],{browser:true}),await attach('ci','plan',['integrate'])])worker.start()
      await click(dialog,'确认排期')
      await dialog.waitFor({state:'hidden'})
    }
    await p.close()
  }
  const wait=async round=>{
    const until=Date.now()+180000
    while(Date.now()<until){
      const {data}=await f.view(),r=data.requirements[0]
      if(data.runs.some(j=>j.state==='已失败'))assert.fail(JSON.stringify(data.runs.map(j=>[j.step,j.state,j.reason,j.progress])))
      if(r.tasks[0]?.round===round&&r.executionSummary?.verified){assert.equal(r.acceptance,undefined);return r}
      await sleep(450)
    }
    const data=(await f.view()).data
    assert.fail(JSON.stringify([data.requirements[0].executionSummary?.state,data.runs.map(j=>[j.step,j.state,j.reason,j.progress])]))
  }
  const first=await wait(1)
  const page=await open('detail/'+req.id)
  const origin='http://127.0.0.1:'+port
  assert.equal(new URL(first.executionSummary.preview).origin,origin)
  await page.getByText(/技术交付完成，等待产品验收/).first().waitFor()
  const records=async (p,round)=>{
    const summary=p.locator('.progressnote')
    assert.equal((await summary.innerText()).split('等待产品验收').length,2)
    assert.equal(await summary.locator('details').count(),0)
    if(process.env.DF_UX_CAPTURE_DIR)await p.screenshot({path:process.env.DF_UX_CAPTURE_DIR+'/04-delivery-'+round+'.png'})
    await summary.getByRole('button',{name:/查看交付记录/}).click()
    const archive=p.locator('.delivery-archive')
    await archive.getByText(/交付内容 · /).first().waitFor()
    await archive.getByRole('button',{name:first.tasks[0].id,exact:true}).waitFor()
    if(round>1)await archive.locator('.delivery-round').filter({hasText:'第 1 轮'}).first().waitFor()
    if(process.env.DF_UX_CAPTURE_DIR)await p.screenshot({path:process.env.DF_UX_CAPTURE_DIR+'/04-records-'+round+'.png'})
    await p.getByRole('tab',{name:'详情',exact:true}).click()
    await summary.waitFor()
  }
  await records(page,1)
  await click(page,'预览交付')
  const box=page.getByRole('dialog')
  const [response]=await Promise.all([page.waitForResponse(first.executionSummary.preview),click(box,'加载预览')])
  assert.equal(response.headers()['x-awf-build'],first.executionSummary.build)
  const frame=box.frameLocator('iframe')
  assert.equal(await frame.locator('body').innerText(),'完成')
  await box.getByText('新增范围，单独提案').click()
  await box.getByLabel('新增建议',{exact:true}).fill('增加打印')
  await click(box,'提交提案')
  await box.waitFor({state:'hidden'})
  const unchanged=(await f.view()).data
  assert.equal(unchanged.proposals[0].state,'待审核')
  assert.equal(unchanged.proposals[0].desc,'增加打印')
  assert.ok(unchanged.proposals[0].evidence.includes(first.executionSummary.build))
  assert.deepEqual(unchanged.requirements[0].criteria,['完成'])
  assert.equal(unchanged.requirements[0].executionSummary.manifest,first.executionSummary.manifest)
  assert.equal(unchanged.requirements[0].tasks[0].state,'已完成')
  await click(page,'预览交付')
  for(const [label,value] of [['操作路径','/'],['设备尺寸','1440x900'],['反馈说明','补充完成标记']])await box.getByLabel(label,{exact:true}).fill(value)
  await click(box,'退回返工')
  await box.waitFor({state:'hidden'})
  await page.close()
  const revised=await wait(2)
  assert.notEqual(first.executionSummary.manifest,revised.executionSummary.manifest)
  assert.equal(await (await fetch(revised.executionSummary.preview)).text(),'<main>已完成</main>')
  const final=await open('detail/'+req.id)
  await final.getByRole('button',{name:'产品验收',exact:true}).first().waitFor()
  await records(final,2)
  await click(final,'个人中心')
  await final.locator('.df-ac-rail').getByRole('button',{name:/更新记录/}).click()
  await final.getByText(/全自动项目的产品负责人可以在新建/).first().waitFor()
})
