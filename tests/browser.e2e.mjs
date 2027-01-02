import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,readFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {preview} from 'vite'
import {fixture} from './fixture.mjs'

const out=process.env.DF_LINE_01_CAPTURE_DIR||'.runtime/qa'
const button=(p,name)=>p.getByRole('button',{name,exact:typeof name==='string'}).first()
const text=(p,name)=>p.getByText(name,{exact:true}).first()
const dialog=p=>p.getByRole('dialog')
const click=(p,name)=>button(p,name).click()
const fill=(p,name,s)=>p.getByLabel(name,{exact:true}).first().fill(s)
async function close(p){await p.keyboard.press('Escape');await dialog(p).waitFor({state:'hidden'})}
async function openAccount(p,section){
  await click(p,'个人中心')
  const page=p.locator('main[data-account-page]')
  await page.waitFor()
  if(section)await click(page.locator('.df-ac-rail'),section)
  return page
}
async function screen(p,key){
  await p.screenshot({path:out+'/'+key+'.png',animations:'disabled',fullPage:true})
}
async function submit(p,name){
  const res=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/api/'))
  await click(dialog(p),name)
  const result=await res
  assert.ok(result.ok(),name+' '+result.status()+' '+(result.ok()?'':await result.text()))
  await dialog(p).waitFor({state:'hidden'})
}
async function pageAt(t,{simulateFailure=false}={}){
  await mkdir(out,{recursive:true})
  const f=await fixture(null,{sample:true})
  let web,browser
  const errors=[]
  // Stop SSE consumers and their proxy before dropping the API and its schema.
  t.after(async()=>{
    try{await browser?.close()}
    finally{try{await web?.close()}finally{await f.dispose()}}
    assert.deepEqual(errors,[])
  })
  web=await preview({configFile:false,build:{outDir:'dist/client'},logLevel:'error',preview:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/api':{target:f.url,changeOrigin:false}}}})
  const root='http://127.0.0.1:'+web.httpServer.address().port+'/'
  browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  const open=async()=>{
    const p=await browser.newPage({viewport:{width:1536,height:960},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
    p.setDefaultTimeout(5500)
    p.on('pageerror',err=>errors.push(err.message))
    p.on('response',r=>{if(r.status()>=500&&!(simulateFailure&&r.status()===503&&r.url()===root+'api'+f.base))errors.push(r.url()+' '+r.status())})
    await p.goto(root)
    return p
  }
  const p=await open()
  return {f,open,p,root}
}

test('Web · 八个模块、项目切换、主题、窄屏及跨角色交付', {timeout:95000}, async t=>{
  const {f,open,p,root}=await pageAt(t)
  try {
    await click(p,'进入本地工作区')
    await text(p,'PM-84').waitFor()
    await screen(p,'board')
    await click(p,'定位列');await dialog(p).getByText(/待测试/).first().waitFor();await screen(p,'locate');await close(p)
    await text(p,'列表').click();await p.locator('table').first().waitFor();await screen(p,'list')
    await text(p,'看板').click();await p.locator('.rental-kanban').first().waitFor()
    await p.getByRole('searchbox').first().fill('无匹配结果-231')
    await button(p,'清除筛选').waitFor();await screen(p,'none');await click(p,'清除筛选');await text(p,'PM-84').waitFor()
    await text(p,'PM-84').click();await text(p,'为什么做').waitFor();await text(p,'2. 验收条件').waitFor();await screen(p,'detail')
    await text(p,'提示导出 62 行').waitFor();await text(p,'不得包含该字段').waitFor()
    const [download]=await Promise.all([p.waitForEvent('download'),click(p,'导出验收清单')])
    assert.match(await readFile(await download.path(),'utf8'),/为什么做.+核对导出范围.+提示导出 62 行.+权限发生变化/s)
    await p.locator('.detailTitle').getByRole('tab',{name:/讨论/}).click();await button(p,'发布评论').waitFor();await screen(p,'discussion')
    await p.locator('.detailTitle').getByRole('tab',{name:/记录/}).click();await text(p,'操作记录').waitFor();await screen(p,'history')
    await p.locator('.detailTitle').getByRole('tab',{name:/详情/}).click();await text(p,'2. 验收条件').waitFor()
    await click(p,'专注阅读');await button(p,'退出专注').waitFor();await screen(p,'focus');await click(p,'退出专注')
    await click(p,'编辑需求')
    const editTitle=dialog(p).getByRole('textbox',{name:'需求标题',exact:true})
    await editTitle.waitFor()
    assert.equal(await editTitle.inputValue(),'列表导出时保留当前筛选条件和列顺序')
    await screen(p,'edit');await close(p)
    await click(p,'提交关联 Bug');await dialog(p).waitFor();await screen(p,'report');await close(p)
    const pages=[['ideas',/^AI 提案/,'提案池'],['pool','需求池','编号'],['mine',/^我的任务/,'全部待办'],['bugs','Bug 管理','BUG-03'],['versions','版本管理','发布须知'],['skills','Skill 管理','分支与环境核对']]
    for(const [key,name,marker] of pages){
      await click(p,name);await p.locator('.canvas').getByText(marker,{exact:false}).first().waitFor();await screen(p,key)
      if(key==='ideas'){
        const codes=await p.locator('.ideaRows .ideaId').allTextContents()
        assert.deepEqual(codes.map(s=>s.trim()),['P-026','P-027','P-016','P-025','P-032','P-034','P-013','P-020','P-023','P-033','P-031','P-035'])
      }
      if(key==='versions'||key==='skills'){
        const buttons=key==='versions'?['发布检查','新建版本','编辑发布须知','代码反查','版本预演']:['类型管理','创建 Skill']
        const keys=key==='versions'?['gate','newver','notes','lookup','preview']:['types','newskill']
        for(const [index,label] of buttons.entries()){await click(p,label);await dialog(p).waitFor();await screen(p,keys[index]);await close(p)}
      }
    }
    await openAccount(p);await screen(p,'account')
    await click(p,'Agent 授权');await text(p,'纯人工 · 停止新取活').waitFor();await screen(p,'agents')
    for(const label of ['自动化规则','授权 Agent','新建维护任务']){await click(p,label);await dialog(p).waitFor();await close(p)}
    await p.getByRole('tab',{name:'接入说明',exact:true}).click();await p.getByText(/三步接入外部执行端/).waitFor()
    await p.getByText(/监听 devflow:\/\/inbox/).waitFor()
    await p.getByText(/reply_mention 回到原讨论，其他消息用 ack_mention 签收/).waitFor()
    await p.getByRole('button',{name:'CLI',exact:true}).click()
    await p.getByText(/connect 换成 tools 可查看能力，换成 listen 可监听点名/).waitFor()
    await p.locator('.ex-guide-code pre',{hasText:/--env-file=.*connector[/]cli[.]ts' connect/}).waitFor()
    await button(p,'复制接入命令').waitFor()
    await p.getByRole('button',{name:'Worker',exact:true}).click();await p.getByText(/node connector\/worker\.ts --once/).waitFor()
    await p.getByRole('button',{name:'MCP',exact:true}).click();await p.locator('.ex-guide-code pre',{hasText:'mcpServers'}).waitFor()
    await p.getByRole('tab',{name:/^Agent 授权/}).click()
    await click(p,'协作空间');await dialog(p).waitFor();await screen(p,'project');await click(dialog(p),/^新项目/);await text(p,'这个项目还没有需求').waitFor();await screen(p,'empty');assert.equal(await text(p,'PM-84').count(),0)
    await click(p,'新项目');await click(dialog(p),/^协作空间/);await text(p,'PM-84').waitFor()
    await p.keyboard.press('/');await p.waitForFunction(()=>document.activeElement?.matches('input[type=search]'))
    await p.keyboard.press('Escape');await click(p,'新建需求');await dialog(p).waitFor();await p.keyboard.press('Tab')
    assert.equal(await dialog(p).evaluate(d=>d.contains(document.activeElement)),true)
    await close(p);await p.waitForFunction(()=>document.activeElement?.textContent?.includes('新建需求'))
    for(const [width,height] of [[1280,720],[1440,900],[2560,1228],[390,844]]){
      await p.setViewportSize({width,height})
      for(const [key,name,marker] of [['board','需求看板','PM-84'],['detail','迭代记录','验收条件'],...pages]){
        await click(p,name);await p.locator('.canvas').getByText(marker,{exact:false}).first().waitFor({state:'attached'})
        await p.evaluate(()=>document.fonts.ready)
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),key+' 横向溢出 '+width)
        await screen(p,key+'-'+width)
      }
    }
    await p.setViewportSize({width:1536,height:960});await click(p,'需求看板');await text(p,'PM-84').waitFor()
    await click(p,'切换深色');await button(p,'切换浅色').waitFor();await screen(p,'dark')
    for(const width of [1536,390]){
      await p.setViewportSize({width,height:width===390?844:960})
      for(const [key,name,marker] of [['board','需求看板','PM-84'],['detail','迭代记录','验收条件'],...pages]){
        await click(p,name);await p.locator('.canvas').getByText(marker,{exact:false}).first().waitFor({state:'attached'})
        await screen(p,(width===390?'mobile-':'dark-')+key)
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),key+' 宽度溢出 '+width)
        if(width===390&&key==='board'){
          await click(p,'定位列');await dialog(p).getByRole('button',{name:/待测试/}).waitFor();await close(p)
        }
        if(width===390&&key==='ideas'){
          await click(p,'筛选条件')
          const filter=button(p,/影响高、成本中/)
          await filter.click();assert.equal(await filter.getAttribute('aria-pressed'),'true')
          assert.equal(await p.locator('.ideaRows .ideaRow').count(),2)
          await filter.click();assert.equal(await filter.getAttribute('aria-pressed'),'false')
        }
      }
    }
    await p.setViewportSize({width:1536,height:960});await click(p,'切换浅色')
    await click(p,'需求池');await click(p,'新建需求');await fill(dialog(p),'需求标题','验收会话 · 导出列序');await fill(dialog(p),'需求说明','按当前可见顺序输出')
    await screen(p,'create');await submit(p,'创建需求');await p.reload();await text(p,'验收会话 · 导出列序').click()
    await button(dialog(p),'否决').waitFor();await screen(p,'poolitem');await click(dialog(p),'否决')
    await button(dialog(p),'确认否决').waitFor();await screen(p,'reject');await close(p)
    await text(p,'验收会话 · 导出列序').click();await click(dialog(p),'排期与加急');await button(dialog(p),'确认排期').waitFor();await screen(p,'schedule');await submit(p,'确认排期')
    await text(p,'验收会话 · 导出列序').click();await click(p,'拆分子任务');await fill(dialog(p),'子任务名称','按序导出')
    await screen(p,'split');await submit(p,'添加子任务')
    const r=(await f.view()).data.requirements.find(r=>r.title==='验收会话 · 导出列序')
    assert.equal(r.tasks.length,1)
    const tid=r.tasks[0].id
    const password=crypto.randomUUID()
    await f.call(f.base+'/members',{username:'workspace-dev',password,name:'验收开发者',role:'dev'},f.pm)
    const dev=await open()
    await fill(dev,'用户名','workspace-dev');await fill(dev,'密码',password);await click(dev,'登录')
    await button(dev,'个人中心').waitFor()
    await p.goto(root+'#detail/'+tid);await button(dialog(p),'确认领取').waitFor();await screen(p,'claim')
    await dev.goto(root+'#detail/'+tid);await submit(dev,'确认领取')
    await text(dialog(p),'领取冲突').waitFor();await screen(p,'conflict')
    await click(dialog(p),'刷新待办');await dialog(p).waitFor({state:'hidden'})
    await dev.goto(root+'#detail/'+tid);await click(dialog(dev),'请求协助');await button(dialog(dev),'发送协助请求').waitFor();await screen(dev,'assist')
    await dev.reload();await fill(dialog(dev),'提交标识','accepted-42')
    await fill(dialog(dev),'自测说明','三组列序一致');await screen(dev,'deliver');await submit(dev,'提交联调')
    await p.locator('.detail').getByText(/accepted-42/).first().waitFor()
    await p.goto(root+'#detail/'+tid);await click(dialog(p),'全部覆盖');await choose(p,'验证结论','通过');await fill(dialog(p),'验证证据','第二身份复核通过');await submit(p,'提交验证结论')
    await click(p,'产品验收');await submit(p,'确认验收')
    await p.reload();await p.locator('.detail').getByText('已验收',{exact:true}).first().waitFor()
    assert.equal((await f.view()).data.requirements.find(x=>x.id===r.id).acceptance.tasks[0].code,'accepted-42')
    t.diagnostic('已保存 8 个主页面、暗色、移动端和 Agent 入口截图。PG 内身份分离，刷新后保留签收证据。')
  }catch(err){
    console.error('页面',p.url(),(await p.locator('body').innerText()).slice(-420))
    await screen(p,'failure');throw err
  }
})

const check=(p,name)=>dialog(p).getByRole('checkbox',{name}).first().click()
const choose=async(p,label,option)=>{
  await dialog(p).getByRole('combobox',{name:label}).click()
  await p.getByRole('option',{name:option}).first().click()
}

test('Web · 成员与项目链接、加载、重试、权限、决策合并及项目记忆', {timeout:90000},async t=>{
  const {p,root,f}=await pageAt(t,{simulateFailure:true})
  const base=root+'?project='+f.project
  const alt=root+'?project='+f.projects[1].id
  const access=await f.newUser('browser-user','新成员','dev')
  const r=await f.act('requirement.create',{title:'合并决策回归',version:'1.7.0'})
  const ask=async()=>f.act('decision.create',{title:'保留可见列吗',options:['保留','删除'],req:r.id,revision:(await f.view()).data.requirements.find(x=>x.id===r.id).revision})
  const a=await ask(),b=await ask()
  try{
    await p.goto(base+'#detail/'+r.id)
    await click(p,'进入本地工作区');await text(p,'验收条件').waitFor()
    await click(p,new RegExp(a.id+' · 保留'))
    await check(p,new RegExp(b.id));await choose(p,'选择方案','保留')
    await fill(dialog(p),'裁决理由','按可见列权限逐列校验');await click(dialog(p),'一并答复 2 条')
    await text(dialog(p),'共同裁决').waitFor();await screen(p,'decision-group');await close(p)
    const memoryAccount=await openAccount(p,/项目、成员与通知/);await click(memoryAccount,'查询决策与交付记录')
    await dialog(p).getByRole('searchbox').fill('逐列校验');await button(dialog(p),new RegExp(b.id+' · 保留')).waitFor();await screen(p,'project-memory')
    await click(dialog(p),new RegExp(b.id+' · 保留'));await text(dialog(p),'最终答复').waitFor()
    await p.keyboard.press('Escape')
    await button(dialog(p),new RegExp(b.id+' · 保留')).and(p.locator(':focus')).waitFor()
    assert.equal(await dialog(p).getByRole('searchbox').inputValue(),'逐列校验')
    await close(p)
    await p.goto(base+'#detail/'+r.id);await text(p,'验收条件').waitFor()
    await click(p,'协作空间');await click(dialog(p),/^新项目/);await text(p,'这个项目还没有需求').waitFor()
    assert.equal(p.url(),alt+'#board')
    await p.goBack();await text(p,'验收条件').waitFor();assert.equal(p.url(),base+'#detail/'+r.id)
    await p.goForward();await text(p,'这个项目还没有需求').waitFor()
    const memberAccount=await openAccount(p,/项目、成员与通知/);await click(memberAccount,'添加成员')
    await text(dialog(p),'已有账号').click();await fill(dialog(p),'用户名','browser-user');await fill(dialog(p),'姓名','新成员')
    await click(dialog(p),'添加成员')
    const memberRow=memberAccount.locator('tr',{hasText:'新成员'})
    await memberRow.waitFor()
    await click(memberRow,'调整角色');await click(dialog(p),/^项目角色/)
    await p.getByRole('option',{name:'测试',exact:true}).click();await p.keyboard.press('Escape')
    await dialog(p).getByText(/更换单一职责会撤销/).waitFor()
    await click(dialog(p),'更新角色')
    await memberRow.getByText('测试',{exact:true}).waitFor()
    const other='/projects/'+f.projects[1].id
    assert.equal((await f.call(other,undefined,access)).json.user.role,'qa')
    await click(memberRow,'移出项目');await click(dialog(p),'确认移出项目')
    await memberRow.waitFor({state:'detached'});await f.call(other,undefined,access,404)
    await p.goto(root+'?project='+crypto.randomUUID()+'#detail/PM-84')
    await text(p,'当前项目不可访问').waitFor();assert.ok(!(await p.locator('body').innerText()).includes('列表导出时'))
    await screen(p,'denied');await click(p,'切换项目');await click(dialog(p),/^协作空间/);await text(p,'PM-84').waitFor()
    const target=root+'api'+f.base
    let unblock
    const hold=new Promise(done=>unblock=done)
    await p.route(target,async route=>{await hold;await route.fulfill({status:503,json:{error:'读取失败'}})},{times:1})
    try{await p.reload();await text(p,'正在读取需求…').waitFor();await screen(p,'loading')}finally{unblock()}
    await text(p,'需求暂时无法加载').waitFor();await screen(p,'error');await click(p,'重新加载');await text(p,'PM-84').waitFor()
    const security=await openAccount(p,'账号与安全')
    const password=crypto.randomUUID();await fill(security,'新密码',password);await fill(security,'确认新密码',password)
    const savePassword=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/api/'))
    await click(security,'保存密码')
    const saved=await savePassword
    assert.ok(saved.ok(),'保存密码 '+saved.status()+' '+(saved.ok()?'':await saved.text()))
    await text(security,'已设置密码').waitFor();await click(security,'退出登录');await button(p,'登录').waitFor()
    await fill(p,'用户名','demo');await fill(p,'密码',password);await click(p,'登录');await text(p,'PM-84').waitFor()
    assert.equal((await f.call('/bootstrap')).json.localDemo,false)
    t.diagnostic('两份决策保留，成员可加入、变更角色并移出。测试主动模拟一次 503 后恢复。')
  }catch(e){console.error('位置',p.url(),(await p.locator('body').innerText()).slice(-350));throw e}
})

test('Web · 提案批量、原文、采纳、Bug 复测、技能授权及撤销', {timeout:70000},async t=>{
  const {p,f}=await pageAt(t)
  try{
    await click(p,'进入本地工作区');await click(p,/^AI 提案/)
    await text(p,'提案文件').click();await p.locator('table .textbtn').first().waitFor();await screen(p,'files');await p.locator('table .textbtn').first().click();await screen(p,'proposal-file');await close(p)
    await text(p,'提案池').first().click();await p.getByRole('checkbox',{name:'选择 P-027'}).click()
    await click(p,'批量处理');await screen(p,'batch');await click(dialog(p),'确认处理 1 条');await text(dialog(p),'批量处理结果').waitFor();await close(p)
    await p.locator('.ideaText').filter({hasText:'批量操作前显示'}).click();await screen(p,'review');await click(dialog(p),'采纳入池')
    await screen(p,'adopt');await click(dialog(p),'确认入池');await text(dialog(p),'需求评估').waitFor();await close(p)
    await click(p,'Bug 管理');await text(p,'隐藏列重新出现，导出文件与列表展示不一致').click()
    await button(dialog(p),'开始复测').waitFor();await screen(p,'bug');await click(dialog(p),'开始复测');await fill(dialog(p),'复测结果与依据','隔离项目复测可见列通过');await screen(p,'retest');await submit(p,'通过并关闭')
    assert.equal((await f.view()).data.bugs.find(x=>x.id==='BUG-03').state,'已关闭')
    await click(p,'Skill 管理');await text(p,'分支与环境核对').click();await button(dialog(p),'安装 Skill').waitFor();await screen(p,'skill');await click(dialog(p),'安装 Skill')
    await check(p,/已核对项目/);await screen(p,'install');await click(dialog(p),'确认安装')
    await click(dialog(p),'核验授权');await dialog(p).getByText(/已核验/).waitFor()
    await click(dialog(p),'撤销授权');await click(dialog(p),'确认撤销');await button(dialog(p),'安装 Skill').waitFor()
    const data=(await f.view()).data
    assert.equal(data.installs[0].state,'已撤销');assert.equal(data.proposals.find(row=>row.id==='P-027').state,'待调研')
    assert.ok(data.requirements.some(row=>row.source==='P-026'))
  }catch(e){console.error('位置',p.url(),(await p.locator('body').innerText()).slice(-350));throw e}
})

// DF-R20 runs on the built DevFlow client, a dedicated empty project and real
// HTTP accounts in a disposable schema. No production release is performed.
test('Web · 用 DevFlow 跟进本地项目记忆改进，记录实际构建、独立复核和复盘', {timeout:65000},async t=>{
  const {p,root,f}=await pageAt(t)
  const pilot=f.projects[1].id,base='/projects/'+pilot
  const read=async()=>(await f.call(base,undefined,f.pm)).json.data
  const act=async(type,payload,headers=f.pm)=>(await f.call(base+'/commands',{type,payload,operationId:crypto.randomUUID()},headers)).json.result
  const member=async(username,name,role)=>{
    const password=crypto.randomUUID()
    await f.call(base+'/members',{username,name,role,password},f.pm)
    return f.login(username,password)
  }
  const dev=await member('pilot-dev','试点研发','dev')
  const qa=await member('pilot-qa','试点复核','qa')
  const idea=await act('proposal.create',{title:'从决定理由搜索项目记录',desc:'遇到相同问题时，查回原讨论依据和对应任务。'},dev)
  const version=await act('version.create',{name:'0.2.0-pilot',date:new Date().toISOString(),note:'核对项目记忆的关键词匹配与隔离。若失败，停用本地预览并恢复上一个构建。'})
  const adopted=await act('proposal.adopt',{id:idea.id,revision:idea.revision,target:'裁决理由可检索',guardrail:'项目间零串读',window:'一次本机验收'})
  const req=async()=>(await read()).requirements.find(x=>x.id===adopted.req)
  const ref=x=>({id:x.id,revision:x.revision})
  await act('requirement.schedule',{...ref(await req()),version:version.name})
  const task=await act('task.create',{req:adopted.req,revision:(await req()).revision,title:'以裁决理由定位原决定',end:'前端'})
  const decision=await act('decision.create',{req:adopted.req,revision:(await req()).revision,title:'默认可见范围',options:['当前项目','全部项目']})
  await act('decision.resolve',{...ref(decision),answer:'当前项目',reason:'试点仅检索本项目已有授权记录'})
  const claimed=await act('task.claim',ref(task),dev)
  const address=root+'?project='+pilot
  const review=async()=>{
    const account=await openAccount(p,/项目、成员与通知/);await click(account,'查询决策与交付记录')
    await dialog(p).getByRole('searchbox').fill('试点仅检索')
    await click(dialog(p),new RegExp(decision.id+' · 默认可见范围'))
    await text(dialog(p),'试点仅检索本项目已有授权记录').waitFor()
    await p.keyboard.press('Escape')
    await button(dialog(p),new RegExp(decision.id+' · 默认可见范围')).and(p.locator(':focus')).waitFor()
    await close(p)
  }
  await p.goto(address+'#board');await click(p,'进入本地工作区');await text(p,adopted.req).waitFor()
  const code=await p.locator('script[type=module][src]').first().getAttribute('src')
  assert.match(code,/^\/assets\/index-.*\.js$/)
  const build=code.split('/').at(-1)
  await review()
  const delivery=await act('task.deliver',{...ref(claimed),code,build,preview:address,environment:'隔离 Chrome',evidence:'搜索裁决理由并打开原始决定成功'},dev)
  await p.goto(root+'?project='+f.project+'#board');await text(p,'PM-84').waitFor()
  const otherAccount=await openAccount(p,/项目、成员与通知/);await click(otherAccount,'查询决策与交付记录')
  await dialog(p).getByRole('searchbox').fill('试点仅检索');await text(dialog(p),'未找到符合条件的项目记录').waitFor()
  await p.goto(address+'#detail/'+adopted.req);await text(p,'验收条件').waitFor();await review()
  await act('task.verify',{...ref(delivery),pass:true,build,round:1,evidence:'两项目同一查询只有试点可见，刷新后复现'},qa)
  await p.goto(address+'#detail/'+adopted.req);await p.reload();await click(p,'产品验收');await submit(p,'确认验收')
  await click(p,'版本管理');await click(p,'确认须知');await check(p,/已阅读须知/);await submit(p,'本人确认')
  await click(p,'发布检查');await fill(dialog(p),'实际发布构建',build)
  await dialog(p).getByRole('heading',{name:'可见时间与覆盖范围'}).waitFor();await fill(dialog(p),'覆盖人群','本机隔离浏览器验收')
  await check(p,/已核对回退方案/);await check(p,/已核对实际发布/);await submit(p,'登记上线')
  await p.reload();await text(p,'发布登记 · '+build).waitFor();await screen(p,'pilot-release')
  await p.goto(address+'#ideas/'+idea.id);await fill(dialog(p),'实测结果','1 次命中，跨项目 0 次')
  await fill(dialog(p),'复盘证据',build);await fill(dialog(p),'观测限制','单次本机浏览器验证，无线上流量')
  await fill(dialog(p),'复盘说明','本版可从裁决理由回查原始决定，继续观察真实团队使用。');await submit(p,'提交复盘')
  const data=await read(),result=data.proposals[0].reviews.at(-1)
  assert.equal(result.release,data.releases[0].id);assert.equal(result.evidence,build)
  assert.equal(data.releases[0].details[0].tasks[0].delivery.tester,'试点复核')
  assert.deepEqual(data.releases[0].requirements,[adopted.req])
  const pilotAccount=await openAccount(p,/项目、成员与通知/);await click(pilotAccount,'查询决策与交付记录')
  await dialog(p).getByRole('searchbox').fill('试点仅检索');await click(dialog(p),'追溯 '+adopted.req)
  for(const label of ['复盘','发布','交付与验证','决策','需求','提案'])await dialog(p).getByText(new RegExp('^'+label+' · ')).first().waitFor()
  await screen(p,'pilot-memory');await click(dialog(p),'版本 · '+version.name);await text(p,'已定位构建 '+build).waitFor()
  t.diagnostic([idea.id,adopted.req,task.id,decision.id,build,result.actual,result.decision].join(' → '))
})

test('Web · 全局目录跨项目通知、版本变化及个人授权，补证、确认、回查原文', {timeout:80000},async t=>{
  const {p,open,root,f}=await pageAt(t)
  const alt=root+'?project='+f.projects[1].id
  const account='rec-'+Date.now(),password=crypto.randomUUID()
  await f.call(f.base+'/members',{username:account,password,name:'核对成员',role:'dev'},f.pm)
  const headers=await f.login(account,password)
  const r=await f.act('requirement.create',{title:'回执试点',version:'1.7.0',owner:'核对成员'})
  const d=await f.act('decision.create',{req:r.id,revision:r.revision,title:'试点回执',options:['需要','暂缓']},headers)
  const q=await open(),altPage=await open()
  try{
    await p.goto(root+'?project='+f.project+'#detail/'+r.id);await click(p,'进入本地工作区')
    await fill(q,'用户名',account);await fill(q,'密码',password);await click(q,'登录');await text(q,'PM-84').waitFor()
    const pick=new RegExp(d.id+'.*试点回执')
    await click(p,pick);await click(dialog(p),'请补证');await choose(p,'补证责任人','核对成员')
    await fill(dialog(p),'复看时间（北京时间）','2035-02-03T13:59');await fill(dialog(p),'待核实的问题','核对版本差异')
    await submit(p,'确认请补证');await click(q,/通知，.*待确认或补证/);await click(dialog(q),pick)
    await click(dialog(q),'提交补证');await fill(dialog(q),'补充证据','补证记录 key-333');await submit(q,'确认提交补证')
    await p.reload();await click(p,pick);await dialog(p).getByText(/补证记录 key-333/).waitFor()
    await choose(p,'选择方案','需要');await fill(dialog(p),'裁决理由','按项目核对')
    await click(dialog(p),'确认答复');await dialog(p).getByText(/已写入通知/).first().waitFor()
    await click(q,/通知，.*待确认或补证/);await click(dialog(q),pick);await click(dialog(q),'确认收到决定')
    await dialog(p).getByText(/核对成员 · 已确认收到/).waitFor();await screen(p,'receipts');await close(p)
    const receiptAccount=await openAccount(p,/项目、成员与通知/);await click(receiptAccount,'查询决策与交付记录');await dialog(p).getByRole('searchbox').fill('key-333')
    await click(dialog(p),'追溯 '+r.id);await click(dialog(p),new RegExp(r.id+' · 回执试点'));await text(p,'验收条件').waitFor()
    await altPage.goto(alt+'#skills');await click(altPage,'进入本地工作区');await text(altPage,'项目协作通用接入').waitFor()
    assert.equal(await altPage.locator('.skillcard').count(),6)
    await text(altPage,'项目协作通用接入').click();await dialog(altPage).getByRole('heading',{name:'操作说明'}).waitFor()
    await dialog(altPage).getByText(/主动询问开发人员/).waitFor();await close(altPage)
    await click(p,'Skill 管理');await click(p,'创建 Skill');await fill(dialog(p),'名称','目录试点')
    await fill(dialog(p),'来源标识','catalog-pilot');await choose(p,'范围','全局');await fill(dialog(p),'说明','共享规则，不共享项目内容')
    await submit(p,'创建 Skill')
    await text(altPage,'目录试点').click();assert.equal(await altPage.locator('.skillcard').count(),7)
    await click(dialog(altPage),'安装 Skill');await dialog(altPage).getByRole('heading',{name:'授权期限与次数'}).waitFor();await fill(dialog(altPage),'登记次数上限','3')
    await check(altPage,/已核对项目/);await click(dialog(altPage),'确认安装');await button(dialog(altPage),'核验授权').waitFor()
    await text(p,'目录试点').click();await click(dialog(p),'更新版本');await fill(dialog(p),'新版本号','2.0.0');await click(dialog(p),'发布新版本')
    await button(dialog(altPage),'安装 Skill').waitFor();await dialog(altPage).getByText(/2.0.0/).first().waitFor()
    await dialog(altPage).getByRole('heading',{name:/授权记录/}).waitFor();await text(dialog(altPage),'需重新授权').waitFor();await screen(altPage,'catalog-revision')
    assert.ok(!JSON.stringify((await f.view(headers)).data.installs).includes('catalog-pilot'))
  }catch(e){for(const page of [p,q,altPage])console.error(page.url(),(await page.locator('body').innerText()).slice(-420));throw e}
})

test('Web · 设置单轮费用，MCP 从未知回报零与触顶，解除限制不恢复旧轮次',{timeout:60000},async t=>{
  const {p,root,f}=await pageAt(t)
  const {connect}=await import('../connector/session.ts')
  const bot=await f.grant('费用核对端',['maintain'])
  const client=await connect(bot.config)
  t.after(()=>client.close())
  await f.act('automation.maintenance',{title:'跨端费用验证',source:'回归',key:'cost-limit'})
  const url=root+'?project='+f.project+'#agents'
  await p.goto(url);await click(p,'进入本地工作区');await click(p,'自动化规则')
  await choose(p,'协作模式','全自动');await text(dialog(p),'当前未设上限').waitFor()
  await button(dialog(p),'单轮费用').press('Enter')
  await dialog(p).getByRole('group',{name:'单轮费用',exact:true}).and(p.locator(':focus')).waitFor()
  await p.keyboard.press('Tab');assert.ok(await dialog(p).getByLabel('单轮费用上限').evaluate(el=>el===document.activeElement))
  await fill(dialog(p),'单轮费用上限','1.25');await click(dialog(p),'保存规则')
  await dialog(p).getByText(/请同时填写非负的单轮费用上限/).waitFor()
  await fill(dialog(p),'费用单位','点');await submit(p,'保存规则')
  await p.getByText(/单轮上限 1.25 点/).waitFor()
  const {run,lease}=await client.write('claim_next',{actions:['maintain']})
  const progress=(revision,cost)=>client.write('report_progress',{id:run.id,revision,lease,cost,costUnit:'点',progress:'核对累计用量 '+cost})
  await p.goto(url+'/'+run.id);await dialog(p).getByText(/未知 · 本轮上限 1.25 点/).waitFor()
  const zero=await progress(run.revision,0)
  await dialog(p).getByText(/0 点 · 本轮上限 1.25 点/).waitFor()
  const full=await progress(zero.revision,1.25)
  assert.equal(full.state,'已暂停')
  await text(dialog(p),'已暂停').waitFor();await dialog(p).getByText(/1.25 点 · 本轮上限 1.25 点/).waitFor()
  await dialog(p).getByRole('heading',{name:/进展记录 · 最近/}).waitFor();await text(dialog(p),'0 点').waitFor();await text(dialog(p),'1.25 点').waitFor()
  await screen(p,'run-cost');await close(p);await click(p,'自动化规则')
  await fill(dialog(p),'单轮费用上限','');await fill(dialog(p),'费用单位','');await submit(p,'保存规则')
  const {data}=await f.view()
  assert.equal(data.policies[0].maxCost,null);assert.equal(data.runs[0].state,'已暂停');assert.equal(data.runs[0].cost,1.25)
  assert.equal(await client.write('claim_next',{actions:['maintain']}),null)
})

test('Web · 提出人实收否决通知，恢复评估保留原因，清单与正文同步归档旧示例',{timeout:60000},async t=>{
  const {f,p,open,root}=await pageAt(t)
  const username='applicant-'+Date.now(),password=crypto.randomUUID()
  await f.call(f.base+'/members',{username,password,name:'需求提出人',role:'member'},f.pm)
  const author=await f.login(username,password)
  const req=await f.act('requirement.create',{title:'列表导出申请'},author)
  const q=await open()
  await fill(q,'用户名',username);await fill(q,'密码',password);await click(q,'登录');await text(q,'PM-84').waitFor()
  await p.goto(root+'?project='+f.project+'#pool/'+req.id);await click(p,'进入本地工作区')
  await click(dialog(p),'否决');await text(dialog(p),'将通知提出人').waitFor()
  await fill(dialog(p),'原因','缺少最新的字段约定');await submit(p,'确认否决')
  const notice=/通知，.*1 条需求否决通知/
  await button(q,notice).waitFor();assert.equal(await button(p,notice).count(),0)
  await text(p,req.title).click();await text(dialog(p),'缺少最新的字段约定').waitFor();await submit(p,'恢复评估')
  await q.reload();await click(q,notice);await text(dialog(q),'缺少最新的字段约定').waitFor();await dialog(q).getByText(/此后已恢复评估/).waitFor()
  await screen(q,'rejection-notice');await click(dialog(q),'查看 '+req.id+' 并标为已读')
  await text(dialog(q),'已恢复评估 · 上次否决原因').waitFor();await text(dialog(q),'缺少最新的字段约定').waitFor()
  await q.reload();await text(dialog(q),'已恢复评估 · 上次否决原因').waitFor();assert.equal(await button(q,notice).count(),0)
  const row=(await f.view()).data.requirements.find(r=>r.id===req.id)
  assert.equal(row.state,'待评估');assert.equal(row.reason,'缺少最新的字段约定');assert.ok(row.rejections[0].readAt)
  await p.goto(root+'?project='+f.project+'#detail/PM-84');await text(p,'提示导出 62 行').waitFor();await click(p,'编辑需求')
  while(await dialog(p).getByRole('button',{name:/^删除第 \d+ 条验收条款$/}).count()>1){
    await dialog(p).getByRole('button',{name:/^删除第 \d+ 条验收条款$/}).last().click()
  }
  await fill(dialog(p),'验收条款','仅按本次新条款核对表头');await submit(p,'保存修改')
  await p.reload();await text(p,'仅按本次新条款核对表头').waitFor();assert.equal(await text(p,'提示导出 62 行').count(),0)
  const [download]=await Promise.all([p.waitForEvent('download'),click(p,'导出验收清单')])
  const content=await readFile(await download.path(),'utf8')
  assert.match(content,/仅按本次新条款核对表头/);assert.doesNotMatch(content,/提示导出 62 行|为什么做|权限发生变化/)
  await p.locator('.detailTitle').getByRole('tab',{name:/记录/}).click();await p.getByRole('heading',{name:/修订 1 · 列表导出/}).waitFor()
  await text(p,'原场景示例 · 已归档').waitFor();await text(p,'提示导出 62 行').waitFor();await screen(p,'archived-guide')
})

for(const cold of [false,true])test('Web · 会话故障重试 · '+(cold?'首次读取中断保留原需求':'事件流掉线后恢复详情，撤权后不再读取旧项目'),{timeout:50000},async t=>{
  const {p,root,f}=await pageAt(t)
  const password=crypto.randomUUID()
  const {id}=(await f.call(f.base+'/members',{username:'retry-user',password,name:'核对成员',role:'dev'},f.pm)).json
  await fill(p,'用户名','retry-user');await fill(p,'密码',password);await click(p,'登录')
  await text(p,'PM-84').click()
  const sample=text(p,'提示导出 62 行')
  await sample.waitFor()
  const original=p.url(),session=root+'api/session',events=root+'api'+f.base+'/events'
  for(const denied of cold?[false]:[false,true]){
    let reads=0,staleReads=0,retrying=false,interrupted=cold
    await p.route(session,route=>{
      reads++
      return interrupted&&!retrying?route.abort('failed'):route.continue()
    })
    if(!cold)await p.route(events,route=>{
      interrupted=true
      return route.fulfill({status:204,body:''})
    })
    const target=root+'api'+f.base
    await p.route(target,route=>{if(retrying&&denied)staleReads++;return route.continue()})
    await p.reload()
    const retry=button(p,cold?'重试连接':'重新加载')
    try{await retry.waitFor()}catch(error){t.diagnostic('会话读取 '+reads+' 次，页面 '+(await p.locator('body').innerText()).slice(0,160));throw error}
    if(denied)await f.call(f.base+'/access',{id,action:'remove',previous:'dev'},f.pm)
    const before=reads
    retrying=true
    await retry.click()
    if(denied){
      await text(p,'当前项目不可访问').waitFor()
      assert.equal(await sample.count(),0)
      assert.equal(staleReads,0)
    }else await sample.waitFor()
    assert.ok(reads>before)
    assert.equal(p.url(),original)
    await p.unroute(session);await p.unroute(target);await p.unroute(events)
  }
})
