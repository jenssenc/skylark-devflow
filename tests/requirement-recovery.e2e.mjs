import test from 'node:test'
import assert from 'node:assert/strict'
import {session,web} from '../src/work/workspace.fixture.mjs'

const button=(where,name)=>where.getByRole('button',{name,exact:true})
test('新建需求 · 查回原操作、明确未收到才允许原样重送，切换账号不接续旧表单',async t=>{
  const f=await session(t)
  let gatewayFailures=0
  const open=await web(t,{expectedFailure:response=>{
    if(response.url()!==f.url+'/api'+f.base+'/commands'||response.status()!==502||response.headers()['x-test-fault']!=='lost-reply')return false
    gatewayFailures++
    return true
  }})
  const page=await open(f,'pool')
  page.setDefaultTimeout(6500)
  const dialog=page.getByRole('dialog'),title=dialog.getByLabel('需求标题',{exact:true})
  const lookup=button(dialog,'核对原操作回执'),retry=button(dialog,'按原内容重试')
  const operations=[]
  page.on('request',request=>{
    if(request.url().endsWith('/commands')&&request.postDataJSON().type==='requirement.create')operations.push(request.postDataJSON())
  })
  for(const [index,mode] of ['丢失响应','无效响应','网关中断','未提交'].entries()){
    const name='断线验证 · '+mode,before=operations.length
    await button(page,'新建需求').first().click()
    await title.fill(name)
    await page.route('**/operations/*',route=>route.abort(),{times:1})
    await page.route('**/commands',async route=>{
      if(mode!=='未提交')assert.equal((await route.fetch()).status(),200)
      if(mode==='网关中断')return route.fulfill({status:502,headers:{'x-test-fault':'lost-reply'},body:'Bad Gateway'})
      if(mode==='无效响应')return route.fulfill({status:200,contentType:'application/json',body:'{}'})
      await route.abort()
    },{times:1})
    await button(dialog,'创建需求').click()
    await lookup.waitFor()
    assert.ok(await title.isDisabled())
    assert.equal(await title.inputValue(),name)
    await lookup.click()
    if(mode==='未提交'){
      await retry.waitFor()
      assert.equal(operations.length,before+1)
      await retry.click()
      await dialog.waitFor({state:'hidden'})
      assert.deepEqual(operations.at(-1),operations[before])
    }else{
      await dialog.waitFor({state:'hidden'})
      assert.equal(operations.length,before+1,'核对回执不能再次发起写请求')
    }
    const {rows}=await f.db.query('SELECT operation_id FROM df_operation WHERE project_id=$1 AND command=$2',[f.project,'requirement.create'])
    assert.equal(rows.length,index+1)
    assert.ok(rows.some(row=>row.operation_id===operations[before].operationId))
    assert.equal((await f.view()).data.requirements.filter(item=>item.title===name).length,1)
    await page.getByText(name,{exact:true}).waitFor()
  }
  assert.equal(gatewayFailures,1)
  const member=await f.newUser('new.owner','第二登录人','pm')
  const {json}=await f.call(f.base+'/commands',{...operations[0],operationId:crypto.randomUUID()},member,403)
  assert.equal(json.code,'ACCOUNT_CHANGED')
  assert.equal((await f.view()).data.requirements.length,4)
})
