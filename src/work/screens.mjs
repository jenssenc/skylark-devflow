// Explicit visual QA command. No writes to the shared build, project, or design.
// node --test src/work/screens.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile,mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {web,session} from './workspace.fixture.mjs'
import {ref} from '../../tests/fixture.mjs'

const root='docs/UXD-前端设计与工作体验/设计稿/'
const source=pathToFileURL(resolve(root+'DevFlow-交互设计稿.html')).href
const screens=JSON.parse((await readFile(root+'设计源文件/画面目录.js','utf8')).split(' = ')[1].trim().slice(0,-1))
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const click=(p,label)=>button(p,label).click()
const modal=p=>p.getByRole('dialog')
const close=async p=>{await p.keyboard.press('Escape');await modal(p).waitFor({state:'hidden'})}
const sizes=[{width:1280,height:720},{width:390,height:844}]
const selected=(process.env.WORK_SCREENS||'').split(',').map(Number).filter(x=>x>0)
async function geometry(p){
  return p.evaluate(async()=>{
    await document.fonts.ready
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())))
    const out={}
    for(const s of ['.topbar','.workspace>.heading','.toolbar','.rental-kanban','.detail','.reading','.bodyScroll','.tasksAside','.prose h2','.strip','.tableScroll tr:nth-child(2)','[role=dialog]','.footer','.empty']){
      const e=document.querySelector(s)
      if(!e||!e.clientWidth)continue
      const r=e.getBoundingClientRect()
      out[s]=[r.x,r.y,r.width,r.height].map(Math.round)
    }
    const clipped=[]
    for(const e of document.querySelectorAll('.canvas,.topbar,.toolbar,.bodyScroll,.detail,.detailTitle,.reading,[role=dialog],.work-fields,.footer,.panel.inset')){
      if(e.clientWidth&&e.scrollWidth>e.clientWidth+1)clipped.push(e.className+'+'+(e.scrollWidth-e.clientWidth))
    }
    return {out,clipped,overflow:document.documentElement.scrollWidth-innerWidth}
  })
}
test('工作台通用稿与产品双宽度逐屏核对', {timeout:240000,skip:!!process.env.DEVFLOW_DATABASE_URL},async t=>{
  const open=await web(t),f=await session(t,{sample:true})
  const p=await open(f,'board'),design=await p.context().browser().newPage({reducedMotion:'reduce',locale:'zh-CN'})
  await mkdir('.runtime',{recursive:true})
  const out=await mkdtemp('.runtime/screens-')
  console.log('视觉记录',out)
  const results=[]
  const capture=async (id,name='')=>{
    if(selected.length&&!selected.includes(id))return
    const [key,,title]=screens[id-1]
    if(name)await modal(p).getByText(name,{exact:true}).first().waitFor()
    await design.goto(source+'?view='+key+'#'+key)
    await design.waitForFunction(title=>document.title.startsWith(title+' · ')&&document.querySelector('.canvas')?.innerText.trim(),title)
    for(const size of id===22?[...sizes,{width:1440,height:900}]:sizes){
      const take=async (page,kind)=>{
        await page.setViewportSize(size)
        const metrics=await geometry(page)
        await page.screenshot({path:out+'/'+id+'-'+size.width+'-'+kind+'.png',animations:'disabled'})
        return metrics
      }
      const [before,after]=await Promise.all([take(design,'design'),take(p,'product')])
      results.push({id,key,width:size.width,before,after})
      if([42,45].includes(id))assert.equal(await p.locator('.topnav .counter').count(),0,'待载或失败时无未确认统计')
      if(id===40)assert.deepEqual(await p.locator('.topnav .counter').allTextContents(),['0','0'])
      if(id===44){
        assert.equal(await button(modal(p),'确认领取').count(),0)
        assert.doesNotMatch(await modal(p).innerText(),/待领取|未指派/)
        assert.match(await modal(p).innerText(),/协作研发/)
      }
      if(id===22||id===44)for(const label of id===22?['请求协助','提交联调']:['刷新待办']){
        const shown=await button(modal(p),label).evaluate(el=>{const r=el.getBoundingClientRect();return r.y>=0&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})
        assert.ok(shown,label+' '+size.width+' 首屏不可见')
      }
      console.log(id,key,size.width,before.out['.toolbar']?.[3],after.out['.toolbar']?.[3],before.out['[role=dialog]']?.[3],after.out['[role=dialog]']?.[3],after.clipped)
      assert.ok(after.overflow<=1,'整页溢出 '+id)
    }
    await writeFile(out+'/geometry.json',JSON.stringify(results,null,2))
    await p.setViewportSize(sizes[0])
  }
  const tab=async name=>p.locator('.detailTitle').getByRole('tab',{name}).click()
  try{
    const {data}=await f.view()
    const target=data.requirements.find(r=>r.guide?.cases?.length===4)
    const task=target.tasks.find(t=>!t.owner)
    const pool=data.requirements.find(r=>!r.version&&r.state==='待评估')
    await button(p,'新建需求').waitFor();await p.locator('[data-card-id]').first().waitFor()
    await capture(1)
    await p.getByText('列表',{exact:true}).click();await p.locator('.data tbody').waitFor();await capture(2)
    await click(p,'新建需求');await capture(3,'新建需求');await close(p)
    await p.getByText('看板',{exact:true}).click();await p.setViewportSize(sizes[1]);await click(p,'定位列');await capture(4,'定位列');await close(p)
    await click(p,'需求池');await button(p,pool.title).waitFor();await capture(10)
    await click(p,pool.title);await capture(11,'需求评估');await click(modal(p),'排期与加急');await capture(12,'排期与加急');await close(p)
    await click(p,pool.title);await click(modal(p),'否决');await capture(13,'否决与原因');await close(p)
    await click(p,'需求看板');await p.getByText(target.id,{exact:true}).first().click();await p.locator('.work-cases').waitFor();await capture(14)
    await tab(/讨论/);await button(p,'发布评论').waitFor();await capture(15)
    await tab('记录');await p.locator('.history').first().waitFor();await capture(16)
    await tab('详情');await click(p,'编辑需求');await capture(17,'编辑需求');await close(p)
    await click(p,'拆分子任务');await capture(18,'拆分子任务');await close(p)
    await click(p,'专注阅读');await button(p,'退出专注').waitFor();await capture(19)
    await click(p,/^我的任务/);await button(p,task.title).waitFor();await capture(20)
    await p.locator('.taskTable tbody tr').filter({hasText:task.title}).locator('td').nth(2).click();await capture(21,'任务领取')
    const dev=await f.newUser('test-ux-work','协作研发','dev')
    await f.act('task.claim',ref(task),dev);await modal(p).getByText('领取冲突').waitFor();await capture(44)
    await click(modal(p),'刷新待办');await modal(p).waitFor({state:'hidden'})
    const second=target.tasks.find(t=>!t.owner&&t.id!==task.id)
    await click(p,'操作 · '+second.title);await click(modal(p),'确认领取');await modal(p).waitFor({state:'hidden'})
    await p.getByRole('tab',{name:/^我进行中/}).click()
    await click(p,'操作 · '+second.title);await capture(22,'提交联调');await click(modal(p),'请求协助');await capture(23,'请求协助');await close(p)
    await click(p,'需求看板');await click(p,'协作空间');await capture(38,'项目切换');await close(p)
    await click(p,'个人中心');await p.locator('main[data-account-page]').waitFor();await capture(39);await click(p,'需求看板')
    await p.getByRole('searchbox').fill('查不到的筛选');await button(p,'清除筛选').waitFor();await capture(41);await click(p,'清除筛选')
    await click(p,'协作空间');await click(modal(p),/^新项目/);await p.getByText('这个项目还没有需求').waitFor();await capture(40)
    await p.goto(f.url+'/?project=11111111-1111-4111-a111-111111111111#board');await p.getByText('当前项目不可访问').waitFor();await capture(43)
    let resume
    const gate=new Promise(resolve=>{resume=resolve})
    const url=f.url+'/api'+f.base
    await p.route(url,async route=>{await gate;await route.abort('failed')})
    await p.goto(f.url+'/?project='+f.project+'#board',{waitUntil:'domcontentloaded'})
    await p.locator('.skeleton').waitFor();await capture(45);resume()
    await button(p,'重新加载').waitFor({timeout:12000});await capture(42)
    await p.unroute(url);await click(p,'重新加载');await p.locator('[data-card-id]').first().waitFor()
    assert.equal(results.length,selected.length?selected.length*2+Number(selected.includes(22)):53)
  }finally{await design.close();await p.close()}
})
