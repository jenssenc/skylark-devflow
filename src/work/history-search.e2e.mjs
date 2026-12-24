import test from 'node:test'
import assert from 'node:assert/strict'
import {web,session} from './workspace.fixture.mjs'
import {ref} from '../../tests/fixture.mjs'

const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
const local={timeout:90000,skip:process.env.DEVFLOW_DATABASE_URL?'仅在项目私有 PostgreSQL 验证':false}

test('R18 · 问项目有答案或无答案时都保留原文、关联记录与跳转',local,async t=>{
  const open=await web(t), f=await session(t)
  const v=await f.act('version.create',{name:'v1',date:'2031-04-01'})
  const title='不改变上线时间'
  const r=await f.act('requirement.create',{version:v.name,title,desc:'按原排期交付'})
  const other=await f.act('requirement.create',{version:v.name,title:'导出筛选结果',desc:'回归导出权限，复验列顺序'})
  const note='筛选条件变化时保留勾选'
  await f.act('requirement.comment',{...ref(other),body:note})
  const page=await open(f,'board')
  const dialog=page.getByRole('dialog')
  const account=page.locator('main[data-account-page]')
  const input=dialog.getByRole('searchbox')
  const memory=async()=>{
    await button(page,'个人中心').click()
    await account.waitFor()
    await account.locator('.df-ac-rail').getByRole('button',{name:/项目、成员与通知/}).click()
    await button(account,'查询决策与交付记录').click()
    await input.waitFor()
  }
  await memory()
  await input.fill(title)
  const originals=dialog.getByRole('group',{name:'项目原文'})
  const answers=dialog.getByRole('group',{name:'项目问答'})
  const original=button(originals,r.id+' · '+title)
  const version=button(answers,'版本 · '+v.name)
  await original.waitFor()
  assert.equal(await original.count(),1,'上线关键词不能让版本答复遮住同名需求')
  await version.waitFor()
  t.diagnostic('原文 '+await original.innerText()+' · 问答 '+await version.innerText())
  await original.click()
  await page.waitForURL('**#detail/'+r.id)
  await page.getByText(r.desc,{exact:true}).waitFor()
  await memory()
  for(const word of ['回归','复验']){
    await input.fill(word)
    await originals.getByText(other.desc,{exact:false}).waitFor()
    assert.equal(await answers.count(),0)
    assert.equal(await dialog.getByText('当前可见记录不足以回答。').count(),0)
  }
  await page.setViewportSize({width:390,height:844})
  await input.fill('变化')
  const discussion=originals.locator('section').filter({hasText:note})
  await discussion.waitFor()
  await answers.getByText(/次更新/).first().waitFor()
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await button(discussion,'追溯 '+other.id).click()
  await input.fill('变化')
  await discussion.waitFor()
  assert.equal(await dialog.getByText(/次更新/).count(),0)
  await button(discussion,other.id+' · '+other.title).click()
  await page.waitForURL('**#detail/'+other.id)
  await page.getByText(note,{exact:true}).waitFor()
  await memory()
  await input.fill('从未创建的编号')
  await dialog.getByText('未找到符合条件的项目记录',{exact:true}).waitFor()
  await dialog.getByText('问项目',{exact:true}).click()
  await button(dialog,'为什么不能上线').click()
  await version.waitFor()
  assert.equal(await dialog.getByText('未找到符合条件的项目记录').count(),0)
  await version.click()
  await page.waitForURL('**#versions/'+v.id)
})
