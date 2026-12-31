import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {ref} from '../../tests/fixture.mjs'
import {web,session} from './workspace.fixture.mjs'

const local={timeout:120000,skip:process.env.DEVFLOW_DATABASE_URL?'使用本机隔离项目':false}
const role=(root,name,kind='button')=>root.getByRole(kind,{name,exact:typeof name==='string'})
const dialog=p=>p.getByRole('dialog').last()
const field=(d,label)=>d.getByLabel(label,{exact:true})
const shot=async(p,key)=>{
  if(process.env.DF_SECTION_CAPTURE_DIR)await p.screenshot({path:join(process.env.DF_SECTION_CAPTURE_DIR,key+'.png'),animations:'disabled'})
}
async function submit(p,label,type){
  const response=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type===type)
  await role(dialog(p),label).click()
  const res=await response,body=await res.json()
  assert.equal(res.status(),200,body.error)
  await dialog(p).waitFor({state:'hidden'})
  return body.result
}
async function layout(d,scroll=false){
  assert.equal(await d.locator('details,summary').count(),0)
  const measured=await d.evaluate((el,scroll)=>{
    const pane=el.querySelector('.work-scroll'),footer=el.querySelector('.footer')
    const inside=()=>{
      const rect=footer.getBoundingClientRect()
      return rect.top>=0&&rect.bottom<=innerHeight+1&&rect.left>=0&&rect.right<=innerWidth+1
    }
    const top=footer.getBoundingClientRect().top,visible=inside()
    if(scroll)pane.scrollTop=pane.scrollHeight
    const result={fits:[el,pane].every(n=>n.scrollWidth<=n.clientWidth+1),footer:visible&&inside()&&top===footer.getBoundingClientRect().top,
      content:scroll?pane.scrollTop>0:pane.scrollHeight<=pane.clientHeight+1}
    pane.scrollTop=0
    return result
  },scroll)
  assert.deepEqual(measured,{fits:true,footer:true,content:true})
}

test('常显分组 · 请求决策首屏、窄屏多任务、范围切换、选填校验和保存',local,async t=>{
  const f=await session(t),open=await web(t)
  const version=(await f.act('version.create',{name:'1.9.0',date:'2030-09-20'})).name
  const r=await f.act('requirement.create',{version,title:'保存筛选条件，支持一键切换常用视图'})
  const p=await open(f,'detail/'+r.id),d=dialog(p)
  const ask=async()=>{await role(p,'请求决策').click();await role(d,'等待范围','heading').waitFor()}
  const title=field(d,'需要决定什么'),options=field(d,'备选方案'),whole=role(d,'整条需求等待答复','checkbox')
  const time=field(d,'最晚答复时间（北京时间）')
  await ask()
  for(const [width,height] of [[1440,900],[1280,720],[390,844]]){
    await p.setViewportSize({width,height})
    for(const el of [title,whole,options,field(d,'背景与目标'),field(d,'反对意见'),field(d,'依据与证据版本'),time])await el.waitFor()
    await layout(d)
    await shot(p,'request-'+width)
  }
  await title.fill('是否沿用项目默认视图？')
  await title.press('Tab');await whole.and(p.locator(':focus')).waitFor()
  await whole.press('Space');await d.getByText('答复前暂停整条需求').waitFor()
  await whole.press('Space');await d.getByText('不暂停开发 · 验收前需答复').waitFor()
  const first=await submit(p,'提交决策请求','decision.create')
  assert.equal(first.informational,true)
  await ask();await title.fill('所有人是否暂停修改？');await whole.click()
  const paused=await submit(p,'提交决策请求','decision.create')
  const saved=(await f.view()).data.requirements.find(row=>row.id===r.id)
  assert.deepEqual(saved.pendingDecisions,[paused.id])
  assert.deepEqual(paused.tasks,[])
  const many=await f.act('requirement.create',{version,title:'多任务保存范围核对'+ 'L'.repeat(85)})
  const tasks=await f.act('task.create',{req:many.id,revision:many.revision,key:crypto.randomUUID(),
    items:Array.from({length:10},(_,i)=>({title:'导出筛选项 '+(i+1)+(i?'':'X'.repeat(80)),end:'前端'}))})
  await p.setViewportSize({width:1280,height:720});await role(p,'切换深色').click()
  await p.goto(p.url().split('#')[0]+'#detail/'+many.id)
  await p.setViewportSize({width:390,height:844});await ask()
  const choices=role(d,'等待此决定的任务','group').getByRole('checkbox')
  assert.equal(await choices.count(),tasks.createdIds.length)
  await shot(p,'request-many-390');await layout(d,true)
  await role(d,'备选方案、依据与期限').click()
  await role(d,'补充信息','group').and(p.locator(':focus')).waitFor()
  await title.fill('默认视图允许覆盖哪些内容？');await choices.first().click()
  await whole.click();assert.equal(await choices.last().isDisabled(),true);assert.equal(await choices.last().isChecked(),true)
  await whole.click();assert.equal(await choices.first().isChecked(),false)
  await choices.last().click();await d.getByText('仅 '+tasks.createdIds.at(-1)+' 等待答复').waitFor()
  await options.fill('仅列顺序');await role(d,'提交决策请求').click()
  await d.getByRole('alert').filter({hasText:/至少两个不同方案/}).first().waitFor()
  await options.and(p.locator(':focus')).waitFor()
  assert.equal(await title.inputValue(),'默认视图允许覆盖哪些内容？')
  assert.equal((await f.view()).data.decisions.length,2)
  await options.fill('仅列顺序\n列顺序和筛选')
  await d.getByRole('alert').filter({hasText:/至少两个不同方案/}).waitFor({state:'hidden'})
  await field(d,'背景与目标').fill('减少重复操作');await field(d,'反对意见').fill('误覆盖风险')
  await field(d,'依据与证据版本').fill('验证记录 2')
  await time.press('ArrowDown');await p.locator('.df-dt-popover').waitFor();await p.keyboard.press('Escape')
  await p.locator('.df-dt-popover').waitFor({state:'hidden'})
  await time.fill('2030-09-16T10:30');await time.press('Tab')
  await shot(p,'request-fields-390')
  const partial=await submit(p,'提交决策请求','decision.create')
  const data=(await f.view()).data,decision=data.decisions.find(row=>row.id===partial.id)
  assert.deepEqual(decision.options,['仅列顺序','列顺序和筛选'])
  assert.deepEqual([decision.reason,decision.against,decision.evidence],['减少重复操作','误覆盖风险','验证记录 2'])
  assert.equal(new Date(decision.dueAt).toISOString(),'2030-09-16T02:30:00.000Z')
  assert.deepEqual(decision.tasks,[tasks.createdIds.at(-1)])
  const affected=data.requirements.find(row=>row.id===many.id).tasks.filter(row=>row.pendingDecisions?.includes(partial.id))
  assert.deepEqual(affected.map(row=>row.id),decision.tasks)
})

test('常显分组 · 拆分和交付直接编辑、键盘定位、协助往返保留草稿',local,async t=>{
  const f=await session(t),open=await web(t)
  const member={username:'section-dev',name:'交付研发',role:'dev',password:crypto.randomUUID()}
  await f.call(f.base+'/members',member,f.pm)
  const version=(await f.act('version.create',{name:'1.1',date:'2030-10-30'})).name
  const r=await f.act('requirement.create',{version,title:'保存筛选条件',criteria:['保留勾选项','保留列序']})
  const task=await f.act('task.create',{req:r.id,revision:r.revision,owner:member.name,end:'前端',title:'保存视图'})
  const p=await open(f,'detail/'+r.id),d=dialog(p)
  await role(p,'拆分子任务').click();await role(d,'交付要求','heading').waitFor()
  await role(d,'前置任务','group').getByRole('checkbox').waitFor()
  await field(d,'验收条款').waitFor();await shot(p,'split-1440')
  await p.setViewportSize({width:390,height:844});await shot(p,'split-390');await layout(d)
  await field(d,'子任务名称').fill('测试保存视图');await field(d,'验收条款').fill('重新打开仍生效')
  await role(d,'前置任务','group').getByRole('checkbox').click()
  const next=await submit(p,'添加子任务','task.create')
  assert.deepEqual(next.dependsOn,[task.id]);assert.deepEqual(next.criteria,['重新打开仍生效'])
  const q=await open(f,'detail/'+task.id,member),sheet=dialog(q)
  await field(sheet,'提交标识').waitFor()
  for(const [width,height] of [[1440,900],[390,844],[320,658]]){
    await q.setViewportSize({width,height});await layout(sheet,true);await shot(q,'delivery-'+width)
  }
  await field(sheet,'提交标识').fill('view-1')
  await role(sheet,'条款依据').press('Enter')
  await role(sheet,'按条款记录交付依据','group').and(q.locator(':focus')).waitFor()
  await q.keyboard.press('Tab');await field(sheet,'接口版本').and(q.locator(':focus')).waitFor()
  await field(sheet,'接口 · 保留勾选项').fill('saved-1')
  await role(sheet,'请求协助').click();await role(sheet,'返回交付').click()
  assert.equal(await field(sheet,'提交标识').inputValue(),'view-1')
  assert.equal(await field(sheet,'接口 · 保留勾选项').inputValue(),'saved-1')
  await role(sheet,'需求与开发记录').click();await role(sheet,'所属需求、交付要求与协作','group').and(q.locator(':focus')).waitFor()
  await field(sheet,'自测说明').fill('勾选和列序与保存时相同')
  const delivered=await submit(q,'提交联调','task.deliver')
  assert.equal(delivered.rounds[0].basis[0].api,'saved-1')
})

test('常显分组 · 通知直接列出未读项，评估只在阅读讨论后回写已读',local,async t=>{
  const f=await session(t),open=await web(t),author=await f.newUser('note-author','需求提交者','member')
  const rows=[]
  for(let i=0;i<7;i++){
    const r=await f.act('requirement.create',{title:'筛选反馈 '+(i+1)},author)
    rows.push(await f.act('requirement.comment',{...ref(r),body:'需要核对 '+(i+1)},author))
  }
  const p=await open(f,'pool'),d=dialog(p)
  await role(p,/通知，7 条未读讨论/).click()
  assert.equal(await d.getByText('未读讨论',{exact:true}).count(),7)
  assert.equal(await d.locator('.work-notify-activity').count(),7)
  await role(d,/近期动态 · 7/).click();await d.locator('.work-notify-head:focus').waitFor()
  await p.keyboard.press('Escape');await d.waitFor({state:'hidden'})
  await p.setViewportSize({width:390,height:844});await role(p,rows[0].title).click()
  await role(d,'需求详情','tab').waitFor();await shot(p,'evaluate-390')
  assert.equal((await f.act('requirement.list',{scope:'pool',unread:true})).total,7)
  const read=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type==='requirement.read')
  await role(d,'需求详情','tab').press('ArrowRight');await d.getByText('需要核对 1',{exact:true}).waitFor()
  assert.ok((await read).ok());await shot(p,'discussion-390')
  await field(d,'添加讨论').fill('草稿仍在')
  await role(d,'需求详情','tab').click();await role(d,/讨论/,'tab').click()
  assert.equal(await field(d,'添加讨论').inputValue(),'草稿仍在')
  const unread=await f.act('requirement.list',{scope:'pool',unread:true})
  assert.equal(unread.total,6)
  assert.deepEqual(unread.items.map(r=>r.id).sort(),rows.slice(1).map(r=>r.id).sort())
})
