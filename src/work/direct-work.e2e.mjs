import test from 'node:test'
import {withHours} from '../../tests/wh-mode.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {session,web} from './workspace.fixture.mjs'

const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'})
const modal=p=>p.getByRole('dialog').last()
const tab=(p,name)=>p.getByRole('tab',{name:new RegExp('^'+name)})
const fill=(p,label,value)=>modal(p).getByLabel(label,{exact:true}).fill(value)
async function choose(p,label,name){
  await modal(p).getByRole('combobox',{name:label,exact:true}).click()
  await p.getByRole('option',{name,exact:true}).click()
}
async function submit(p,name,type){
  const response=p.waitForResponse(r=>r.url().endsWith('/commands')&&r.request().postDataJSON()?.type===type)
  await button(modal(p),name).click()
  const res=await response,body=await res.json()
  assert.equal(res.status(),200,body.error)
  await modal(p).waitFor({state:'hidden'})
  return body.result
}
async function shot(p,name){
  const dir=process.env.DF_LINE_01_CAPTURE_DIR
  if(dir)await p.screenshot({path:dir+'/'+name+'.png',animations:'disabled'})
}
async function account(f,role,name){
  const person={name,role,username:'direct-'+role,password:randomUUID()}
  await f.call(f.base+'/members',person,f.pm)
  return person
}
const local={timeout:120000}

test('项目成员、测试和发布三窗口同步 · 需求可指派，子任务按是否指派分流和撤出',local,async t=>{
  const f=await session(t),open=await web(t)
  const member=await account(f,'member','需求负责人'),qa=await account(f,'qa','验收同事'),rel=await account(f,'release','发布同事')
  const version=(await f.act('version.create',{name:'1.0',date:'2030-01-01'})).name
  const r=await f.act('requirement.create',{title:'设置导出方式',version,ends:['前端','后端']})
  const admin=await open(f,'detail/'+r.id)
  await button(admin,'排期与加急').click()
  await choose(admin,'负责人',member.name)
  await submit(admin,'确认排期','requirement.schedule')
  const p=await open(f,'mine',member),q=await open(f,'mine',qa),other=await open(f,'mine',rel)
  await tab(p,'待我领取').click()
  assert.equal(await button(q,r.title).count(),0)
  await p.locator('.taskTable tbody tr').filter({hasText:r.title}).locator('.mine-row-act').click()
  await submit(p,'确认领取','requirement.claim')
  await tab(p,'我进行中').click()
  await button(p,r.title).click()
  await button(p,'提交交付').waitFor()
  await button(p,'首次拆分子任务').click()
  await fill(p,'子任务名称','核对旧数据')
  await choose(p,'指派给',qa.name)
  await modal(p).getByText(/仅进入.*验收同事/).waitFor()
  await shot(p,'assigned')
  const assigned=await submit(p,'添加子任务','task.create')
  assert.equal(assigned.owner,qa.name)
  await button(p,'提交交付').waitFor({state:'hidden'})
  await button(p,'拆分子任务').click()
  await fill(p,'子任务名称','检查下载文件')
  await modal(p).getByText(/项目成员均可领取/).waitFor()
  const shared=await submit(p,'添加子任务','task.create')
  assert.equal(shared.owner,'')
  await button(p,'返回我的任务').click()
  await q.locator('.work-bell[aria-label*="任务通知"]').waitFor()
  await tab(q,'我进行中').click()
  await button(q,assigned.title).waitFor()
  for(const page of [p,q,other]){
    await tab(page,'全部待办').click()
    await button(page,shared.title).waitFor()
    assert.equal(await button(page,assigned.title).count(),page===q?1:0)
  }
  await tab(q,'我进行中').click()
  await button(q,assigned.title).waitFor()
  await shot(q,'my-assignment')
  await tab(q,'待我领取').click()
  await button(q,shared.title).waitFor()
  await tab(other,'待我领取').click()
  await other.locator('.taskTable tbody tr').filter({hasText:shared.title}).locator('.mine-row-act').click()
  const claimed=await submit(other,'确认领取','task.claim')
  assert.equal(claimed.owner,rel.name)
  await button(q,shared.title).waitFor({state:'hidden'})
  await button(p,shared.title).waitFor({state:'hidden'})
  await tab(other,'我进行中').click()
  await button(other,shared.title).waitFor()
  const [after]=(await f.view()).data.requirements
  assert.equal(after.owner,member.name)
  assert.deepEqual(after.tasks.map(t=>t.owner),[qa.name,rel.name])
})

test('390px · 普通成员从我的任务直接交付，工时重试只写一次交付',local,async t=>{
  const f=await session(t),open=await web(t)
  const member=await account(f,'member','执行人')
  const version=(await f.act('version.create',{name:'1.0',date:'2030-01-01'})).name
  const r=await f.act('requirement.create',{title:'调整下载按钮',criteria:['可用键盘操作'],version})
  const p=await open(f,'mine',member)
  await p.setViewportSize({width:390,height:844})
  await tab(p,'待我领取').click()
  await p.locator('.taskTable tbody tr').filter({hasText:r.title}).locator('.mine-row-act').click()
  await submit(p,'确认领取','requirement.claim')
  await tab(p,'我进行中').click()
  await button(p,r.title).click()
  await button(p,'提交交付').waitFor()
  await shot(p,'direct-390')
  await button(p,'提交交付').click()
  await fill(p,'提交标识','ui-123')
  await fill(p,'自测说明','回车可以点击')
  if(withHours){
    const amount=modal(p).getByLabel('本次实际工时（人天）')
    await amount.waitFor()
    await button(modal(p),'稍后补记').click()
    await button(modal(p),'记本次工时').waitFor()
    assert.equal(await amount.count(),0)
    await button(modal(p),'记本次工时').click()
    await button(modal(p),'+0.5 人天').click()
    assert.equal(await amount.inputValue(),'0.5')
  }else assert.equal(await button(modal(p),'记本次工时').count(),0)
  assert.ok(await modal(p).evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  let submissions=0,hours=0,target
  p.on('request',r=>{if(r.url().endsWith('/commands')&&r.postDataJSON()?.type==='requirement.deliver')submissions++})
  await p.route('**/wh/entries',async route=>{
    if(route.request().method()!=='POST')return route.fallback()
    target=route.request().postDataJSON()
    if(!hours++)return route.fulfill({status:409,json:{code:'REVISION_CONFLICT',error:'登记未完成，请重试'}})
    return route.fallback()
  })
  await shot(p,'delivery-390')
  await button(modal(p),'提交联调').click()
  if(withHours){
    await button(modal(p),'重试登记工时').waitFor()
    await shot(p,'hours-retry')
    await modal(p).getByText(/登记未完成/).waitFor()
    await button(modal(p),'重试登记工时').click()
  }
  await modal(p).waitFor({state:'hidden'})
  assert.equal(submissions,1)
  assert.equal(hours,withHours?2:0)
  const [after]=(await f.view()).data.requirements
  assert.equal(after.stage,'联调中')
  assert.equal(after.tasks.length,1)
  assert.equal(after.tasks[0].rounds.length,1)
  if(withHours){
    assert.equal(target.targetId,after.tasks[0].id)
    assert.equal(target.personDays,0.5)
    assert.equal('minutes' in target,false)
    const {rows}=await f.db.query('SELECT minutes FROM df_work_hour WHERE project_id=$1 AND target_id=$2',[f.project,after.tasks[0].id])
    assert.deepEqual(rows,[{minutes:240}])
  }
  await button(p,'返回我的任务').click()
  await button(p,r.title).waitFor({state:'hidden'})
})
