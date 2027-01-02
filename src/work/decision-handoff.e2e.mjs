import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {ref} from '../../tests/fixture.mjs'
import {session,web} from './workspace.fixture.mjs'

const isolated={timeout:120000,skip:process.env.DEVFLOW_DATABASE_URL?'仅在 DevFlow 私有套接字上验证':false}
const role=(page,name,kind='button')=>page.getByRole(kind,{name,exact:typeof name==='string'})
const dialog=page=>page.getByRole('dialog')
const focused=locator=>locator.evaluate(el=>el===document.activeElement)

test('裁决替补 · 停用原裁决人后，限定 decide 的 PM 可用键盘明确转交',isolated,async t=>{
  const f=await session(t),open=await web(t)
  const account=async(username,name,roleName)=>{
    const user={username,password:randomUUID(),name,role:roleName}
    await f.call(f.base+'/members',user,f.pm)
    const headers=await f.login(user.username,user.password)
    return {...user,headers,id:(await f.view(headers)).user.id}
  }
  const former=await account('decision-former-pm','原裁决人','pm')
  const substitute=await account('decision-substitute-pm','替补产品','pm')
  const admin=async body=>(await f.call('/admin',body,f.pm)).json
  const profile=(await admin({action:'profile',name:'仅裁决',base:'pm',permissions:['decide']})).id
  await admin({action:'access',id:substitute.id,projectId:f.project,
    previous:{role:'pm',profileId:null},next:{role:'pm',profileId:profile,profileRevision:1}})
  const version=await f.act('version.create',{name:'7.4.0',date:'2031-04-01'})
  const req=await f.act('requirement.create',{title:'共享列裁决交接',version:version.name,criteria:['字段可见范围']})
  const parent=async()=>({req:req.id,revision:(await f.view()).data.requirements.find(r=>r.id===req.id).revision})
  const qa=await f.newUser('decision-reviewer','独立验证人','qa')
  const a=await f.act('task.create',{...await parent(),title:'查询共享列',end:'服务端',owner:req.author})
  const b=await f.act('task.create',{...await parent(),title:'导出提示',end:'网页'})
  const sent=await f.act('task.deliver',{...ref(a),code:'columns-1',build:'b1',evidence:'字段权限自测通过'})
  await f.act('task.changeBasis',{...ref(sent),round:sent.round,build:sent.build,kind:'api',to:'v2',reason:'接口范围不明'},qa)
  const decision=await f.act('decision.create',{...await parent(),tasks:[a.id,b.id],title:'是否允许共享列',options:['允许','保持隔离']})
  const assigned=await f.act('decision.manage',{...ref(decision),action:'转交',person:former.name,reason:'先由原裁决人复核'})
  assert.equal(assigned.assignedId,former.id)
  await admin({action:'account',id:former.id,revision:1,change:'disable'})

  const page=await open(f,'mine',substitute)
  await page.setViewportSize({width:390,height:844})
  const sheet=dialog(page),press=key=>page.keyboard.press(key)
  const accountPage=page.locator('main[data-account-page]')
  await role(page,'个人中心').press('Enter')
  await accountPage.waitFor()
  await role(accountPage.locator('.df-ac-rail'),/项目、成员与通知/).press('Enter')
  await role(accountPage,'未读讨论与项目动态').press('Enter')
  await role(sheet,/是否允许共享列.*待转交/).press('Enter')
  await sheet.getByText('原裁决人已无法处理',{exact:true}).waitFor()
  for(const name of ['确认答复','置顶','推迟','请补证'])assert.equal(await role(sheet,name).count(),0,name+' 不得在交接前开放')
  const transfer=role(sheet,'转交'),recipient=role(sheet,'转交给','combobox'),submit=role(sheet,'确认转交')
  await transfer.press('Enter')
  await recipient.waitFor()
  assert.equal(await focused(recipient),true,'打开转交后焦点应进入接收人选择器')
  assert.equal(await submit.isDisabled(),true)
  await press('Shift+Tab')
  assert.ok(await focused(role(sheet,'返回决定')))
  await press('Enter')
  await transfer.waitFor()
  assert.equal(await focused(transfer),true,'返回决定后焦点应回到原操作')
  await press('Enter')
  await recipient.waitFor()
  await press('Enter')
  const options=page.getByRole('option')
  await options.first().waitFor()
  const names=await options.allTextContents()
  assert.ok(names.includes(substitute.name)&&!names.includes(former.name))
  // Radix schedules option focus after keydown. Confirm each move before
  // sending the next key so Enter cannot select the preceding recipient.
  for(const name of names){
    await press(name===names[0]?'Home':'ArrowDown')
    await role(page,name,'option').and(page.locator(':focus')).waitFor()
    if(name===substitute.name)break
  }
  await press('Enter')
  await options.first().waitFor({state:'hidden'})
  await recipient.and(page.locator(':focus')).waitFor()
  assert.ok((await recipient.textContent()).includes(substitute.name))
  await press('Tab')
  const reason='原裁决人已停用，由当前 PM 明确接续'
  assert.ok(await focused(sheet.getByLabel('处理理由',{exact:true})))
  await page.keyboard.insertText(reason)
  await press('Tab')
  await press('Tab')
  assert.ok(await focused(submit))
  assert.equal(await submit.isDisabled(),false)
  await press('Enter')
  await sheet.waitFor({state:'hidden'})
  const latest=(await f.view(substitute.headers)).data.decisions.find(item=>item.id===decision.id)
  assert.equal(latest.assignedId,substitute.id)
  assert.equal(latest.state,'待决策')
  assert.equal(latest.revision,assigned.revision+1)
  assert.deepEqual(latest.followups.map(x=>x.person),[former.name,substitute.name])
  assert.equal(latest.followups.at(-1).reason,reason)
  await role(page,/^我的任务/).press('Enter')
  await role(page,/^等我决定/,'tab').press('Enter')
  await page.getByRole('row').filter({hasText:decision.title}).getByText(/可解锁 1 项/).waitFor()
  await role(page,'答复 · '+decision.title).press('Enter')
  await sheet.getByText('预计可继续 1 项，仍受阻 1 项。',{exact:true}).waitFor()
  await sheet.getByText(/仍需处理.*待人工复核交付依据/).waitFor()
  await role(sheet,'确认答复').waitFor()
  const answer=await f.act('decision.resolve',{...ref(latest),answer:'保持隔离'},substitute.headers)
  assert.deepEqual(answer.ready,[b.id])
  assert.deepEqual(answer.blocked,[a.id])
  await page.close()
})

test('人工等待 · 受托协调端保留归属，责任人只能选当前可解除等待的真人',isolated,async t=>{
  const f=await session(t),open=await web(t)
  const agent=await f.grant('需求协调端',['plan'])
  const contact=await f.newUser('hold-contact','需求确认人','member')
  const planned=await f.newUser('hold-planner','原计划人','pm')
  const planner=(await f.view(planned)).user
  const version=await f.act('version.create',{name:'7.4.1',date:'2031-04-02'})
  const req=await f.act('requirement.create',{title:'核对列可见范围',version:version.name,owner:agent.agent.name})
  const page=await open(f,'detail/'+req.id),sheet=dialog(page)
  await role(page,'调整阶段').click()
  const choose=role(sheet,'责任人','combobox')
  await choose.click()
  await role(page,planner.name,'option').waitFor()
  assert.equal(await role(page,agent.agent.name,'option').count(),0)
  assert.equal(await role(page,'需求确认人','option').count(),1)
  await role(page,planner.name,'option').click()
  await sheet.getByLabel('变更原因',{exact:true}).fill('核对列可见范围')
  const confirm=role(sheet,'确认调整')
  assert.equal(await confirm.isDisabled(),false)
  const profile=(await f.call('/admin',{action:'profile',name:'仅裁决',base:'pm',permissions:['decide']},f.pm)).json
  await f.call('/admin',{action:'access',id:planner.id,projectId:f.project,
    previous:{role:'pm',profileId:null},next:{role:'pm',profileId:profile.id,profileRevision:1}},f.pm)
  await sheet.getByText('原责任人已无法解除等待，请重新选择').waitFor()
  assert.equal(await confirm.isDisabled(),true)
  await choose.click()
  await role(page,'需求确认人','option').waitFor()
  assert.equal(await role(page,planner.name,'option').count(),0)
  await role(page,'需求确认人','option').click()
  await confirm.click()
  await sheet.waitFor({state:'hidden'})
  const held=(await f.view()).data.requirements.find(r=>r.id===req.id)
  assert.equal(held.hold.owner,'需求确认人')
  assert.equal(held.owner,agent.agent.name)
  const released=await f.act('requirement.move',{...ref(held),stage:held.hold.from},contact)
  assert.equal(released.hold,undefined)
  assert.equal(released.owner,agent.agent.name)
  await page.close()
})
