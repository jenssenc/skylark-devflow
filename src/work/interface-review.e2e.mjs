// UI review 0.2.4. Each flow owns an isolated project and browser context.
import test from 'node:test'
import assert from 'node:assert/strict'
import {ref} from '../../tests/fixture.mjs'
import {web,session} from './workspace.fixture.mjs'
import {ganttFacts} from './ganttModel.ts'
import {proposalFragments} from '../extra/proposalFragments.ts'

const role=(p,name,kind='button')=>p.getByRole(kind,{name,exact:typeof name==='string'})
const click=(p,name,kind)=>role(p,name,kind).click()
const dialog=p=>p.getByRole('dialog').last()
const selected=el=>el.and(el.page().locator(':focus')).waitFor()
const shot=async(p,name)=>{
  if(process.env.DF_UX_CAPTURE_DIR)await p.screenshot({path:process.env.DF_UX_CAPTURE_DIR+'/'+name+'.png',animations:'disabled'})
}
const phone=(p,width)=>p.setViewportSize({width,height:width===320?640:844})
const inside=async el=>{
  await el.waitFor()
  const box=await el.boundingBox(),size=el.page().viewportSize()
  assert.ok(box&&box.x>=-1&&box.x+box.width<=size.width+1&&box.y>=-1&&box.y+box.height<=size.height+1,JSON.stringify({box,size}))
}

test('08 / 12 · 未记录提测和文件行号不猜测',()=>{
  const day='2026-12-25'
  for(const stage of ['已上线','已验收','待测试']){
    const row=ganttFacts({stage,expectedTestDate:day},day,[])
    assert.equal(row.tag,'未记录实际提测');assert.ok(!row.end&&!row.risk&&!row.active)
  }
  const data=[{title:'开头',note:'中括号 ] 和对象 }'},{title:'中间',nested:[{extra:'文本'}]},{title:'末条'}]
  for(const raw of [data,{items:data,period:'12'}]){
    const content=JSON.stringify(raw,null,2)
    const parts=proposalFragments(content,['p','q','p'],'p')
    assert.deepEqual(parts.map(part=>JSON.parse(content.slice(part.start,part.end))),[data[0],data[2]])
    assert.deepEqual(proposalFragments(content,['p'],'p'),[])
  }
  assert.deepEqual(proposalFragments('无需 JSON 的旧记录',['p'],'p'),[])
})

test('全局复核 · 打开正式页面，使用临时工作区',{timeout:240000},async t=>{
  const open=await web(t)
  await t.test('01 · 审核、请求、拆分、发布须知和原型，退出时保留内容并能明确丢弃',async t=>{
    const f=await session(t)
    const dev=await f.newUser('new-author','项目成员','dev')
    const a=await f.act('proposal.create',{title:'审核列定义',desc:'按可见列导出'},dev)
    const v=await f.act('version.create',{name:'1.6.0',date:'2030-12-28'})
    const r=await f.act('requirement.create',{title:'可见列顺序',version:v.name})
    const p=await open(f,'list')
    await click(p,r.title)
    async function protect(action,label,checkBack=true){
      await action()
      const field=dialog(p).getByLabel(label,{exact:true})
      await field.waitFor()
      const initial=await field.inputValue()
      const text='保留我写的内容'
      await field.fill(text)
      const link=p.url()
      const resume=role(p,'继续编辑')
      const exits=[()=>p.keyboard.press('Escape'),()=>click(dialog(p),'关闭弹窗'),()=>p.mouse.click(3,3)]
      if(checkBack)exits.push(()=>p.evaluate(()=>history.back()))
      for(const [index,leave] of exits.entries()){
        t.diagnostic(label+' · '+['Esc','关闭','遮罩','后退'][index])
        await field.focus();await field.press('ArrowLeft')
        const caret=await field.evaluate(el=>el.selectionStart)
        await leave();await selected(resume)
        await p.waitForURL(link);await resume.press('Enter');await resume.waitFor({state:'hidden'})
        assert.equal(await field.inputValue(),text,label)
        await selected(field);assert.equal(await field.evaluate(el=>el.selectionStart),caret)
      }
      await field.press('Escape');await selected(resume);await shot(p,'01-'+label)
      await click(p,'确认放弃');await role(p,'继续编辑').waitFor({state:'hidden'})
      await p.getByLabel(label,{exact:true}).waitFor({state:'hidden'})
      await action();assert.equal(await field.inputValue(),initial)
      await field.fill(text);await field.fill(initial);await field.press('Escape')
      await p.getByLabel(label,{exact:true}).waitFor({state:'hidden'})
      assert.equal(await resume.count(),0)
    }
    await protect(()=>click(p,'请求决策'),'需要决定什么')
    await protect(()=>click(p,'首次拆分子任务'),'子任务名称')
    await click(p,'原型与规则','tab')
    await protect(()=>click(p,'添加原型'),'原型名称')
    await click(p,'版本管理');await protect(()=>click(p,'编辑发布须知'),'发布须知')
    await click(p,/^AI 提案/);await protect(()=>p.locator('.ideaText').filter({hasText:a.title}).click(),'原因')
    assert.equal((await f.view()).data.proposals[0].state,'待审核')
  })
  await t.test('02 / 15 · 发布检查前中尾与原组焦点，手机仅一层滚动',async t=>{
    const f=await session(t),v=await f.act('version.create',{name:'1.7.0',date:'2030-01-21'})
    for(let i=0;i<16;i++){
      const r=await f.act('requirement.create',{title:'验收范围 '+i,version:v.name,criteria:['可核对']})
      await f.act('task.create',{req:r.id,revision:r.revision,title:'检查导出顺序 '+i,end:'前端'})
    }
    const p=await open(f,'versions');await click(p,'发布检查')
    const list=p.locator('[data-gate-group="evidence"]'),buttons=list.locator('[data-gate-id]')
    await buttons.first().waitFor();assert.equal(await buttons.count(),16)
    for(const width of [1440,390]){
      await p.setViewportSize({width,height:width===390?844:900})
      for(const n of [0,8,15]){
        const row=buttons.nth(n),id=await row.getAttribute('data-gate-id')
        await row.focus();await row.press('Enter')
        await row.waitFor({state:'hidden'});await dialog(p).waitFor();await p.keyboard.press('Escape')
        await selected(row);await inside(row);assert.equal(await row.getAttribute('data-gate-id'),id)
        assert.ok(await row.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+15,b.top+b.height/2))}))
        if(n===8)await shot(p,'02-return-'+width)
      }
      if(width===390)assert.ok(await list.evaluate(el=>el.scrollHeight<=el.clientHeight+1))
    }
    const row=buttons.nth(7),id=await row.getAttribute('data-gate-id')
    const nextId=await buttons.nth(8).getAttribute('data-gate-id')
    const title=row.locator('.gate-item-title')
    await p.mouse.move(1,1);await row.focus();await p.keyboard.press('Tab');await p.keyboard.press('Shift+Tab')
    await selected(row);assert.equal(await title.evaluate(el=>getComputedStyle(el).textDecorationLine),'underline')
    await row.hover();assert.equal(await title.evaluate(el=>getComputedStyle(el).textDecorationLine),'underline')
    await row.press('Enter');await row.waitFor({state:'hidden'});await dialog(p).waitFor()
    const task=(await f.view()).data.requirements.flatMap(r=>r.tasks).find(task=>task.id===id)
    const dev=await f.newUser('return-dev','核对开发','dev'),qa=await f.newUser('return-qa','独立核对','qa')
    const owned=await f.act('task.claim',ref(task),dev)
    const delivered=await f.act('task.deliver',{...ref(owned),code:'columns',build:'v1',evidence:'顺序符合预期'},dev)
    await f.act('task.verify',{...ref(delivered),round:1,build:'v1',pass:true,evidence:'符合要求'},qa)
    await p.keyboard.press('Escape');await selected(row);await inside(row)
    assert.equal(await row.getAttribute('data-gate-id'),nextId)
    assert.equal(await list.locator('[data-gate-id="'+id+'"]').count(),0)
    const hint=dialog(p).getByRole('status').filter({hasText:/原检查项已变化.*相邻项/})
    await inside(hint)
    assert.ok(await hint.evaluate(el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.left+8,b.top+b.height/2))}))
    await shot(p,'02-updated')
    await click(dialog(p),'重新检查');await hint.waitFor({state:'hidden'})
  })
  await t.test('04 · 缺材料时直接说明接续人，查看耗时后焦点仍在执行复盘',async t=>{
    const f=await session(t)
    await f.act('automation.policy',{id:'default',revision:0,mode:'auto'})
    await f.act('version.create',{name:'1.0',date:'2031-02-01'})
    const req=await f.act('requirement.create',{title:'导出前校验所选范围',desc:'核对原型和提示内容',ends:['Web'],version:'1.0',criteria:['仅导出选中的数据'],
      attachments:[{name:'缺少说明',url:'https://example.invalid/prototype.html'}],autonomy:{repository:'default',environment:'local',browser:false}})
    const p=await open(f,'detail/'+req.id),summary=p.locator('.progressnote')
    await phone(p,390)
    await summary.getByText(/第 1 项为外部链接/).first().waitFor()
    const body=await summary.innerText()
    assert.match(body,/产品负责人/);assert.match(body,/下一步/)
    assert.equal(await summary.locator('details').count(),0);await shot(p,'04-block-390')
    await p.setViewportSize({width:1440,height:900})
    await click(p,'Agent 授权');await click(p,/^执行队列/,'tab');await click(p,'执行复盘')
    const link=role(p,'查看队列与通知耗时')
    await link.press('Enter');await p.getByText('临近到期续租',{exact:true}).waitFor()
    await p.keyboard.press('Escape');await selected(link)
    assert.equal(await p.getByRole('dialog').count(),1);assert.equal((await f.view()).data.runs.length,0)
  })
  await t.test('05 / 08 · 范围与单日的 Tab、Shift+Tab、Esc 和甘特空结果',async t=>{
    const f=await session(t),v=await f.act('version.create',{name:'1.5.0',date:'2030-01-01'})
    for(const title of ['权限核对','列顺序'])await f.act('requirement.create',{title,version:v.name})
    const p=await open(f,'list')
    const date=role(p,'提测时间'),range=role(p,'按提测时间筛选','dialog')
    await date.press('Enter');await selected(range.getByLabel('开始日期',{exact:true}))
    await p.keyboard.press('Shift+Tab');await selected(role(range,'未来 14 天'))
    await p.keyboard.press('Tab');await selected(range.getByLabel('开始日期',{exact:true}))
    await p.keyboard.press('Escape');await selected(date)
    const field=p.locator('tbody .wh-plan-link').first(),cal=role(p,'预计提测日 日历','region')
    await field.click();await cal.waitFor();await p.keyboard.press('Tab');await cal.waitFor({state:'hidden'})
    await field.press('Enter');await selected(role(cal,'今天'));await p.keyboard.press('Escape');await selected(field)
    await field.click();await p.keyboard.press('Shift+Tab');await cal.waitFor({state:'hidden'})
    await click(p,'甘特表');await p.locator('.gx-unknown').first().waitFor()
    assert.equal(await p.locator('.gx-unknown').count(),2);await click(p,/只看风险 0/)
    await p.getByText(/2 条缺少日期，无法判断/).waitFor();await shot(p,'08-unknown')
  })
  await t.test('06 / 10 / 16 · 统计范围、窄屏首条事项、放大和图文路线',async t=>{
    const f=await session(t,{sample:true}),p=await open(f,'board')
    const stats=p.locator('.summary .stat b')
    await stats.first().waitFor()
    const parts=await stats.allTextContents()
    assert.deepEqual(parts.map(n=>parseInt(n)),[5,12,2,2,1])
    await p.getByText('开发 6 · 联调 1 · 等待 5',{exact:true}).waitFor()
    await shot(p,'06-summary')
    const query=p.locator('.work-board .toolbar input').first()
    await query.fill('PM-84');await p.locator('.heading').getByText('匹配 1 / 22').waitFor()
    assert.deepEqual(await stats.allTextContents(),parts);await query.fill('')
    await p.locator('.heading .counter').getByText('22',{exact:true}).first().waitFor()
    for(const width of [390,320]){
      if(width===320)await click(p,'切换深色')
      await phone(p,width)
      await role(p,'筛选').waitFor()
      await shot(p,'10-board-'+width)
      await inside(p.locator('.cardbody').first())
      await click(p,'放大窗口');await inside(p.locator('.cardbody').first());await click(p,'退出放大')
      await click(p,'列表');await inside(p.locator('.wh-plan-list tbody tr').first())
      await click(p,'放大窗口');await shot(p,'10-list-'+width);await click(p,'退出放大')
      await click(p,'看板');await p.locator('.cardbody').first().waitFor()
      if(width===390)await p.setViewportSize({width:1440,height:900})
    }
    await p.goto(f.url+'/?project='+f.project+'#account/guide')
    for(const width of [320,390]){
      await phone(p,width)
      const steps=p.locator('.guide-steps:visible')
      await steps.first().waitFor();assert.equal(await steps.count(),4)
      assert.ok(await steps.evaluateAll(els=>els.every(el=>el.getBoundingClientRect().right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1)))
      await steps.first().scrollIntoViewIfNeeded();await shot(p,'16-steps-'+width)
    }
  })
  await t.test('11 / 12 / 13 · 打开文件首、中、尾原文，退出全文返回评审，不补造发布',async t=>{
    const f=await session(t,{sample:true}),{data}=await f.view(),p=await open(f,'ideas')
    await phone(p,390)
    const file=data.files.find(file=>file.itemIds?.length>=3)
    assert.ok(file)
    const raw=JSON.parse(file.content),items=Array.isArray(raw)?raw:raw.items
    await p.locator('.ideaText').first().waitFor()
    await role(p,'提案状态','combobox').waitFor();await shot(p,'11-ideas')
    await click(p,/^待调研/);await role(p,/^待审核/).waitFor();await click(p,/^待审核/)
    await click(p,'新建提案')
    await click(dialog(p),'来源','combobox');await p.getByRole('option').filter({hasNotText:'团队建议'}).first().click()
    await selected(role(dialog(p),'来源','combobox'))
    await p.keyboard.press('Escape');await selected(role(p,'继续编辑'));await click(p,'确认放弃')
    await dialog(p).waitFor({state:'hidden'})
    let reviewCount=0
    for(const index of [0,Math.floor(items.length/2),items.length-1]){
      const id=file.itemIds[index]
      await p.goto(f.url+'/?project='+f.project+'#ideas/'+id)
      const source=dialog(p).locator('.idea-source-text pre').first()
      await source.waitFor();assert.deepEqual(JSON.parse(await source.textContent()),items[index])
      const note=dialog(p).getByLabel('原因',{exact:true})
      const editing=await note.isVisible()
      if(editing){
        if(!reviewCount){await inside(role(dialog(p),'采纳入池'));await dialog(p).getByText('正在读取正文…').first().waitFor({state:'hidden'});await shot(p,'11-review')}
        await note.fill('核对后保留');reviewCount++
      }
      await click(dialog(p),'查看整期原文')
      const full=p.locator('.idea-whole-file')
      await full.locator('mark').first().waitFor();assert.equal(await full.textContent(),file.content)
      assert.deepEqual(JSON.parse(await full.locator('mark').first().textContent()),items[index])
      await shot(p,'12-source-'+index);await p.keyboard.press('Escape');await full.waitFor({state:'hidden'})
      if(editing){assert.equal(await note.inputValue(),'核对后保留');await note.fill('')}
      await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})
    }
    assert.ok(reviewCount>0)
    await p.goto(f.url+'/?project='+f.project+'#ideas/P-007')
    await dialog(p).getByText('核对发布记录').waitFor()
    await role(dialog(p),'复制提案编号').scrollIntoViewIfNeeded();await shot(p,'13-missing')
    assert.equal(await role(dialog(p),'提交复盘').count(),0)
    assert.equal((await f.view()).data.proposals.find(p=>p.id==='P-007').state,'待复盘')
  })
  await t.test('07 / 22 · 执行队列说明原因，四种接入方式与远程地址均可直接找到',async t=>{
    const f=await session(t),v=await f.act('version.create',{name:'1.0',date:'2030-02-01'})
    const r=await f.act('requirement.create',{title:'验证下载列',version:v.name})
    const row=await f.act('task.create',{req:r.id,revision:r.revision,title:'导出',end:'前端'})
    const readReason=async expected=>{
      const queue=(await f.view()).data.automationQueue
      const item=queue.find(q=>q.id===row.id)
      assert.ok(item,JSON.stringify(queue.map(q=>[q.id,q.reason])))
      assert.match(item.reason,expected);assert.equal(item.claimable,false)
    }
    const policy=(revision,mode,paused=false)=>f.act('automation.policy',{id:'default',revision,mode,paused})
    await policy(0,'manual');await readReason(/纯人工模式/)
    const p=await open(f,'agents');await click(p,/^执行队列/,'tab')
    await p.locator('tbody').getByText(/纯人工模式/).first().waitFor();await shot(p,'07-manual')
    await policy(1,'auto',true);await readReason(/项目自动化已暂停/)
    await policy(2,'auto');await readReason(/没有获授权/)
    await f.act('automation.itemPolicy',{kind:'task',id:row.id,revision:0,paused:true});await readReason(/单项策略已暂停/)
    await click(p,/^接入说明/,'tab')
    for(const [kind,expected] of [['MCP','HTTPS'],['CLI','指定工作目录'],['Worker','常驻取活'],['自主协作','独立测试']]){
      await p.locator('.ex-guide-head').getByText(kind,{exact:true}).click()
      const hint=await p.locator('.ex-guide-purpose').innerText()
      assert.ok(hint.includes(expected)&&hint.includes('监听')&&hint.includes('领取'))
    }
    await shot(p,'22-guide');await click(p,'授权 Agent')
    const address=dialog(p).locator('input[name=mcpResource]')
    await address.waitFor();assert.equal(await address.evaluate(el=>el.required),false)
    await address.scrollIntoViewIfNeeded();await shot(p,'22-address');await p.keyboard.press('Escape')
    assert.equal((await f.view()).data.agents.length,0)
  })
  await t.test('18 / 19 / 20 / 21 · 项目卡片圆角、偏好范围、三个管理入口和通用更新记录',async t=>{
    const f=await session(t,{sample:true}),account={username:'other-radii',password:crypto.randomUUID()}
    await f.call(f.base+'/members',{...account,name:'圆角项目成员',role:'dev'},f.pm)
    const p=await open(f,'board'),other=await open(f,'board',account)
    for(const [expectedRevision,container] of [4,12,20].entries()){
      await f.act('project.radii',{expectedRevision,container,button:7,input:9})
      for(const page of [p,other]){
        await page.reload();await page.locator('.cardbody').first().waitFor()
        assert.equal(await page.locator('.cardbody').first().evaluate(el=>getComputedStyle(el).borderRadius),container+'px')
      }
      await shot(p,'18-edge-'+container)
    }
    await click(other,'个人中心');assert.equal(await role(other,'管理用户').count(),0)
    await p.goto(f.url+'/?project='+f.project+'#appearance')
    await p.getByText(/个人账号 · 保存后同步/).waitFor();await shot(p,'19-theme')
    await click(p,/^组件圆角/,'tab');await p.getByText(/当前项目 · 平台管理员保存后/).waitFor()
    await click(p,/^界面动效/,'tab');await p.getByText(/本机 · 即时/).first().waitFor()
    await p.goto(f.url+'/?project='+f.project+'#account/changelog')
    const notes=p.locator('.df-cl-release').first()
    await notes.getByText(/点「改为」才会更新需求/).waitFor()
    assert.doesNotMatch(await notes.innerText(),/门市租赁|调拨车辆|验车读数/)
    await shot(p,'21-notes')
    for(const [name,route] of [['管理用户','admin'],['管理角色','admin/roles'],['查看审计','admin/audit']]){
      await click(p,'个人中心');await role(p,name).waitFor();await role(p,name).press('Enter')
      await p.waitForURL(url=>url.hash==='#'+route)
    }
  })
})
