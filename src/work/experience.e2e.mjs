import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {session,web} from './workspace.fixture.mjs'
import {ref} from '../../tests/fixture.mjs'

const role=(root,name,kind='button')=>root.getByRole(kind,{name,exact:typeof name==='string'})
const click=(root,name)=>role(root,name).first().click()
const dialog=p=>p.getByRole('dialog').last()
const escape=p=>p.keyboard.press('Escape')
const capture=async(p,name)=>{
  const dir=process.env.DF_UX_CAPTURE_DIR
  if(dir)await p.screenshot({path:dir+'/'+name+'.png',animations:'disabled'})
}
const visible=async item=>{
  await item.waitFor()
  const rect=await item.evaluate(el=>{const {left,right,top,bottom}=el.getBoundingClientRect();return [left,right,top,bottom,innerWidth,innerHeight]})
  assert.ok(rect[0]>=-1&&rect[1]<=rect[4]+1&&rect[2]>=-1&&rect[3]<=rect[5]+1,JSON.stringify(rect))
}
const phone=(p,width)=>p.setViewportSize({width,height:width===320?640:844})
const jump=async(p,name)=>{await click(p,'全部入口');await click(dialog(p),name);await dialog(p).waitFor({state:'hidden'})}

test('全局体验 · 真实页面与隔离项目',{timeout:180000},async t=>{
  const open=await web(t,{expectedFailure:r=>r.status()===503&&r.headers()['x-ux-test']==='retry'})
  await t.test('01、17 · 空表直接关，四种误关均保留正文和附件，提交、放弃与焦点恢复',async t=>{
    const f=await session(t),p=await open(f,'pool')
    for(const bug of [false,true]){
      if(bug)await click(p,'Bug 管理')
      const title=bug?'提交 Bug':'新建需求'
      const trigger=role(p,title).first(),sheet=role(p,title,'dialog')
      const main=sheet.getByLabel(bug?'复现步骤与实际结果':'需求标题',{exact:true})
      await trigger.click();await main.and(p.locator(':focus')).waitFor()
      await capture(p,bug?'17-bug':'17-title')
      await escape(p);await sheet.waitFor({state:'hidden'});await trigger.and(p.locator(':focus')).waitFor()
      await trigger.click();await main.fill('按需导出')
      const body=sheet.getByLabel(bug?'复现步骤与实际结果':'需求说明',{exact:true})
      await body.fill('## 验证步骤\n\n**保留**筛选范围')
      if(bug){
        await sheet.getByLabel('预期结果').fill('仅导出可见列')
        await sheet.locator('.bug-media-field input[type=file]').setInputFiles({name:'例图.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')})
        await sheet.getByText('已上传 1 / 10').waitFor()
      }else{
        await sheet.getByLabel('上传需求附件').setInputFiles({name:'范围.txt',mimeType:'text/plain',buffer:Buffer.from('可见列')})
        await role(sheet,'移除附件 范围.txt').waitFor()
      }
      const text=await body.inputValue()
      for(const dismiss of [()=>escape(p),()=>click(sheet,'取消'),()=>click(sheet,'关闭弹窗'),()=>p.mouse.click(3,3)]){
        await dismiss();await role(dialog(p),'继续编辑').and(p.locator(':focus')).waitFor()
        await click(dialog(p),'继续编辑');await sheet.waitFor()
        assert.equal(await body.inputValue(),text)
        await role(sheet,bug?'移除 例图.png':'移除附件 范围.txt').waitFor()
      }
      await click(sheet,bug?'提交 Bug':'创建需求');await sheet.waitFor({state:'hidden'})
      assert.equal((await f.view()).data[bug?'bugs':'requirements'].length,1)
      await trigger.click();assert.equal(await main.inputValue(),'');await main.fill('放弃这份')
      await escape(p);await capture(p,bug?'01-bug':'01-create');await click(dialog(p),'确认放弃');await sheet.waitFor({state:'hidden'})
      await trigger.click();assert.equal(await main.inputValue(),'');await escape(p);await sheet.waitFor({state:'hidden'})
    }
  })
  await t.test('02、04、09、16 · 发布检查、待独立验证、复制构建及只退回选中条款',async t=>{
    const f=await session(t),dev=await f.newUser('review-dev','研发同事','dev')
    const v=await f.act('version.create',{name:'1.2.0',date:'2030-02-03'})
    const req=await f.act('requirement.create',{title:'导出权限校验',version:v.name,criteria:['列序一致','权限正确']})
    const task=await f.act('task.create',{req:req.id,revision:req.revision,title:'可见列校验',owner:'研发同事',end:'前端'})
    const code='sha256:'+'12345678'.repeat(8)
    const delivery=await f.act('task.deliver',{...ref(task),code,evidence:'本地核对完成'},dev)
    await f.act('task.integrate',ref(delivery),dev)
    await f.act('bug.create',{title:'样式偏移',desc:'偏移',expect:'对齐',req:req.id,task:task.id})
    const p=await open(f,'versions')
    await click(p,'发布检查');const modal=dialog(p)
    await modal.locator('.gate-gaps').filter({hasText:/未通过.*产品验收.*独立验证/}).waitFor()
    assert.match(await modal.innerText(),/阻塞 Bug\s*0 个/)
    await capture(p,'04-release');await click(modal,task.id+' · '+task.title)
    await role(modal,'提交验证结论').waitFor();await escape(p);await role(p,'发布检查','dialog').waitFor()
    await click(modal,req.id+' · '+req.title);await modal.waitFor({state:'hidden'})
    assert.match(await p.locator('.progressnote').innerText(),/待独立验证 1 项/)
    await role(p,'查看验收条件').waitFor();await capture(p,'09-detail')
    await click(p,/我的任务/);await phone(p,390)
    await p.getByRole('tab',{name:/^待我领取/,selected:true}).waitFor()
    await role(p,/^待我复测/,'tab').click()
    const row=p.locator('.taskTable tr',{hasText:task.title});await row.waitFor()
    assert.ok(!(await row.innerText()).includes(code))
    await p.evaluate(()=>{navigator.clipboard.writeText=async value=>{window.copied=value}})
    await click(row,'复制完整标识');assert.equal(await p.evaluate(()=>window.copied),code)
    assert.equal(await modal.count(),0);await capture(p,'16-build')
    await click(row,task.title)
    await role(p,req.title,'heading').waitFor()
    assert.equal(await modal.count(),0)
    await click(p,'返回我的任务')
    await role(row,task.title).and(p.locator(':focus')).waitFor()
    await p.getByRole('tab',{name:/^待我复测/,selected:true}).waitFor()
    const action=role(row,'验证 · '+task.title)
    for(const width of [320,390]){
      await phone(p,width)
      assert.equal(await action.isVisible(),true,width+'px 复测操作可见')
      await visible(action)
      await capture(p,'16-action-'+width)
    }
    await action.press('Enter');await modal.getByText(/非阻塞/).first().waitFor()
    const submit=role(modal,'提交验证结论')
    assert.equal(await modal.getByRole('checkbox',{checked:true}).count(),0)
    assert.match(await role(modal,'验证结论','combobox').innerText(),/请选择验证结论/);assert.ok(await submit.isDisabled())
    await capture(p,'02-verify');await click(modal,'全部覆盖');assert.ok(await submit.isDisabled())
    await click(modal,'清空选择');await role(modal,'验证结论','combobox').click();await role(p,'退回返工','option').click()
    assert.ok(await submit.isDisabled());await role(modal,'权限正确','checkbox').click()
    await modal.getByLabel('验证证据').fill('只核对了权限，隐藏列仍可见');await submit.click();await modal.waitFor({state:'hidden'})
    const saved=(await f.view()).data.requirements[0].tasks[0]
    assert.equal(saved.state,'待返工');assert.deepEqual(saved.rounds.at(-1).checks.at(-1).criteria,['权限正确'])
  })
  await t.test('05、06、07、11 · 极窄屏返回、甘特放大、筛选口径和迭代定位',async t=>{
    const f=await session(t),v=await f.act('version.create',{name:'1.0.0',date:'2030-01-01'})
    const create=title=>f.act('requirement.create',{title,version:v.name})
    const a=await create('导出列表'),b=await create('保留表头')
    const p=await open(f,'list'),query=p.getByRole('searchbox')
    await query.fill('空结果');await p.getByText('匹配 0 / 2').waitFor();await capture(p,'11-empty');await click(p,'清除筛选')
    await query.fill(a.id);await p.getByText('匹配 1 / 2').waitFor();assert.match(await p.locator('.summary').innerText(),/版本汇总/)
    await capture(p,'11-match')
    for(const width of [320,390]){
      await phone(p,width);await click(p,a.title);const back=role(p,'返回需求列表')
      await visible(back);await visible(back.getByText('返回需求列表'));assert.ok(!await back.locator('.detail-close-icon').isVisible())
      await capture(p,'05-detail-'+width);await back.click();await role(p,a.title).and(p.locator(':focus')).waitFor()
      assert.equal(await query.inputValue(),a.id)
    }
    await click(p,'甘特表');await click(p,'下一周');const week=await p.locator('.gx-days').innerText()
    await click(p,'放大窗口');await p.locator('.gx-filter-summary').getByText(new RegExp(a.id)).waitFor()
    await visible(role(p,'清除筛选'));await capture(p,'06-expanded');await click(p,'清除筛选')
    assert.equal(await p.locator('.gx-body .gx-row').count(),2);await role(p,'退出放大').and(p.locator(':focus')).waitFor()
    await escape(p);await role(p,'放大窗口').and(p.locator(':focus')).waitFor()
    assert.equal(await query.inputValue(),'');assert.equal(await p.locator('.gx-days').innerText(),week)
    await click(p,'列表');await query.fill(a.id);await jump(p,'迭代记录');await click(p,/^切换需求/)
    await p.locator('.reqscroll button',{hasText:b.title}).click();await capture(p,'07-iteration');await click(p,'返回看板')
    await role(p,b.title).and(p.locator(':focus')).waitFor();assert.equal(await query.inputValue(),'')
    await query.fill(b.id);await jump(p,'迭代记录');await click(p,/^切换需求/);await p.locator('.reqscroll button',{hasText:b.title}).click()
    await click(p,'返回看板');await role(p,b.title).and(p.locator(':focus')).waitFor();assert.equal(await query.inputValue(),b.id)
  })
  await t.test('03、10、12、13、14、19 · 手机列表、角色、入口和筛选面板',async t=>{
    const f=await session(t),version='0.1.0-agent-lab'
    await f.act('version.create',{name:version,date:'2030-10-11'})
    const member={name:'测试同事',username:'tester-dev',role:'dev',password:randomUUID()}
    await f.call(f.base+'/members',member,f.pm)
    const account=await f.login(member.username,member.password)
    const a=await f.act('requirement.create',{title:'导出列表需核对字段权限',version})
    await f.act('requirement.create',{title:'调整重复提交提示'})
    const rejected=await f.act('requirement.create',{title:'合并重复提交'})
    await f.act('requirement.reject',{...ref(rejected),reason:'前一个需求已覆盖'})
    await f.act('bug.create',{title:'截断字段名后无法读全',req:a.id,desc:'复现',expect:'展示完整内容',owner:member.name})
    await f.grant('前端开发执行端',['develop'])
    await f.act('proposal.create',{title:'按需导出附件',desc:'按选中范围导出',impact:'高',cost:'中',source:'问题复盘'},account)
    const p=await open(f,'account')
    await role(p,/我的待办/).waitFor()
    const count=await p.locator('header .navitem',{hasText:'我的任务'}).locator('.counter').innerText()
    assert.equal(await role(p,/我的待办/).locator('strong').innerText(),count)
    await capture(p,'03-count')
    await p.getByText('项目版本 '+version,{exact:true}).waitFor()
    await p.locator('.df-ac-ver').filter({hasText:'平台 v'}).waitFor()
    await phone(p,320);await visible(role(p,'账号与安全'));await capture(p,'19-account')
    await click(p,/我的待办/);await p.getByRole('tab',{name:/^全部待办/,selected:true}).waitFor()
    assert.equal(await role(p,/^全部待办/,'tab').locator('.counter').innerText(),count)
    assert.ok(Number(await role(p,/^我发起的/,'tab').locator('.counter').innerText())>0)
    assert.equal(await p.locator('.taskTable tbody tr').count(),Number(count))
    await click(p,'全部分类');await capture(p,'13-categories');await click(dialog(p),/^待接管/)
    await p.getByRole('tab',{name:/待接管/,selected:true}).waitFor()
    await click(p,'全部分类');await click(dialog(p),/^全部待办/)
    for(const [name,table] of [[null,'taskTable'],['需求池','poolTable'],['Bug 管理','bugTable'],['Agent 授权','grantRows']]){
      if(name)await jump(p,name)
      if(table==='bugTable'){
        await p.getByRole('tab',{name:/^待我处理/,selected:true}).waitFor()
        assert.equal(await role(p,'截断字段名后无法读全').count(),0)
        await click(p,'查看全部 Bug')
        await p.getByRole('tab',{name:/^全部/,selected:true}).waitFor()
        await role(p,'截断字段名后无法读全').waitFor()
      }
      const root=p.locator('table.'+table);await root.locator('tbody tr').first().waitFor()
      for(const width of [320,390]){
        await phone(p,width);await capture(p,'10-'+table+'-'+width)
        const overflow=await p.evaluate(()=>[...document.querySelectorAll('.canvas,.tableScroll,table.data tbody tr')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.clientWidth,el.scrollWidth]))
        assert.deepEqual(overflow,[],table+' '+width+' '+JSON.stringify(overflow))
      }
      if(table==='poolTable'){
        await click(root,'排期');await role(p,'排期与加急','dialog').waitFor();await capture(p,'12-schedule');await escape(p)
        await click(root,'查看原因');await dialog(p).getByText('前一个需求已覆盖').waitFor();await escape(p)
      }
    }
    await role(p,'全部分组').press('Enter');await role(dialog(p),'接入说明').press('Enter')
    await p.getByRole('tab',{name:'接入说明',selected:true}).waitFor();await capture(p,'13-connect')
    await click(p,'全部入口');await capture(p,'13-menu');await escape(p);await role(p,'全部入口').and(p.locator(':focus')).waitFor()
    await jump(p,'版本管理');await phone(p,320);await visible(p.getByText('项目版本 '+version,{exact:true}));await capture(p,'19-version')
    const next=version+'-mobile'
    await f.act('version.create',{name:next,date:'2030-10-12'})
    const picker=role(p,'版本','combobox')
    await p.reload();await picker.click();await role(p,/^0[.]1[.]0-agent-lab-mobile/,'option').click()
    await visible(p.getByText('项目版本 '+next,{exact:true}));await picker.click()
    await role(p,/^0[.]1[.]0-agent-lab · /,'option').click();await visible(p.getByText('项目版本 '+version,{exact:true}))
    await jump(p,/AI 提案/);await visible(p.locator('.ideaText').first());await capture(p,'14-ideas')
    await click(p,'筛选条件');await click(p,/影响高、成本中/);await capture(p,'14-matrix')
    assert.ok(await p.locator('.facets').evaluate(el=>el.scrollHeight<=el.clientHeight+1))
    await click(p,/收起筛选/);await p.locator('.idea-filter-bar').filter({hasText:'影响高 · 成本中'}).waitFor()
    await click(p,'清除');await role(p,'筛选条件').waitFor()
    const q=await open(f,'pool',member);await q.locator('.poolTable tr').last().waitFor()
    assert.equal(await role(q,'排期').count(),0);await role(q,'查看原因').waitFor()
  })
  await t.test('08 · 模块加载失败、断网及原地恢复',async t=>{
    const f=await session(t),p=await open(f,'agents'),target=f.url+'/api'+f.base
    for(const [hash,title,ready] of [['agents','Agent 授权','.agent-results'],['mine','我的任务','.work-mine'],['versions','版本管理','.version-tools']]){
      await p.goto(p.url().split('#')[0]+'#'+hash);await p.locator(ready).waitFor()
      // No automatic retry from the event stream before the initial snapshot.
      const fail=r=>hash==='mine'?r.abort():r.fulfill({status:503,headers:{'x-ux-test':'retry'},json:{error:'读取失败'}})
      await p.route(target,fail,{times:1})
      await p.reload();await p.getByText('项目数据暂时无法加载').waitFor()
      assert.equal(await p.locator('main h1').innerText(),title)
      assert.match(await p.locator('main').innerText(),hash==='mine'?/网络连接中断/:/服务暂时不可用/)
      await capture(p,'08-'+hash);await click(p,'重新加载');await p.locator(ready).waitFor()
      assert.equal(new URL(p.url()).hash,'#'+hash)
    }
  })
  await t.test('18 · 未读决定纳入待处理，跳到完整分组时不自动确认',async t=>{
    const f=await session(t),pm=await f.newUser('peer-pm','另一产品','pm')
    const v=await f.act('version.create',{name:'1.0.0',date:'2030-10-12'})
    const r=await f.act('requirement.create',{title:'列表保留排序',version:v.name})
    const d=await f.act('decision.create',{req:r.id,revision:r.revision,title:'保留排序吗'})
    await f.act('decision.resolve',{...ref(d),answer:'保留'},pm)
    for(const title of ['导出后列序不一致','切换列表后顺序重置']){
      await f.act('bug.create',{title,desc:'未保留排序',expect:'应保留排序',block:true})
    }
    const p=await open(f,'board');await phone(p,390);await click(p,/通知，/)
    const panel=dialog(p);await role(panel,'查看全部待处理 · 3').waitFor()
    await capture(p,'18-notices');assert.match(await panel.innerText(),/优先处理 2 · 未读中 1/)
    await click(panel,/查看全部待处理/);await panel.getByRole('tab',{name:/待处理/,selected:true}).waitFor()
    await panel.getByText('导出后列序不一致').waitFor();await panel.getByText('切换列表后顺序重置').waitFor()
    await panel.getByText(d.title).first().waitFor();assert.equal((await f.view()).data.decisions[0].receipts?.length??0,0)
  })
})
