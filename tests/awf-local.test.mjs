import test from 'node:test'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {writeFile,readFile,readdir} from 'node:fs/promises'
import {fixture} from './fixture.mjs'
import {localFixture} from './awf-local.fixture.mjs'

test('隔离 PG 和 MCP · 受控客户端经 Worker 真实提交、组合、静态启动、回读和独立复验',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach,git,source,store}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:60})
  const develop=await attach('dev','develop',['develop'])
  const verify=await attach('test','verify',['verify','review'])
  const integrate=await attach('build','plan',['integrate'])
  assert.equal(await develop(),null)
  await f.act('requirement.create',{title:'保留人工',desc:'先入池'})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  const response=await fetch(f.url+'/api'+f.base+'/attachments',{method:'POST',headers:{...f.pm,
    'content-type':'application/octet-stream','x-file-name':'spec.html','x-file-type':'text/html'},body:'<p>展示完成，保留入口</p>'})
  assert.equal(response.status,200)
  const prototype=await response.json()
  const requirement=await f.act('requirement.create',{title:'完成提示',desc:'页面显示完成',ends:['Web'],version:'1.0',criteria:['完成'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  await f.act('requirement.prototype',{id:requirement.id,revision:requirement.revision,prototypeBody:'参照说明',prototypes:[prototype]})
  const jobs=[]
  async function runRound(){for(const next of [develop,verify,integrate,verify]){
    const job=await next()
    const data=(await f.view()).data
    const last=data.runs.at(-1)
    if(job?.state!=='已完成')t.diagnostic(JSON.stringify({index:jobs.length,jobs:data.runs.map(j=>[j.step,j.reason,j.state]),q:data.automationQueue,summary:data.requirements.map(r=>r.executionSummary)}))
    assert.equal(job?.state,'已完成',JSON.stringify([job?.state,last?.step,last?.reason]))
    jobs.push(job)
  }}
  await runRound()
  assert.equal(new Set(jobs.map(job=>job.workspace)).size,4)
  const first=(await f.view()).data
  assert.ok(first.runs.every(r=>r.milestones.some(m=>m.progress==='已读取 1 份授权资料'&&m.next.includes(prototype.id))))
  const summary=first.requirements[0].executionSummary
  assert.equal(summary.verified,true)
  assert.equal(await (await fetch(summary.preview)).text(),'<main>完成</main>')
  assert.equal(await readFile(source+'/index.html','utf8'),'initial')
  const item=(await f.view()).data.requirements[0].tasks[0]
  const feedback={id:item.id,revision:item.revision,build:item.build,code:item.code,round:item.round,
    reason:'补充完成标记',criterion:'完成',device:'desktop',path:'/',candidateBuild:summary.build,manifest:summary.manifest}
  await f.act('task.feedback',{...feedback,candidateBuild:'old'},undefined,409)
  await f.act('task.feedback',{...feedback,criterion:'增加打印'},undefined,400)
  await f.act('task.feedback',feedback)
  assert.equal((await f.view()).data.requirements[0].executionSummary.verified,undefined)
  await runRound()
  const revised=(await f.view()).data.requirements[0]
  assert.notEqual(revised.executionSummary.manifest,summary.manifest)
  assert.equal(revised.executionSummary.verified,true)
  assert.equal(await (await fetch(revised.executionSummary.preview)).text(),'<main>已完成</main>')
  assert.equal(revised.tasks[0].rounds.length,2)
  assert.equal(new Set(jobs.map(job=>job.workspace)).size,8)
  await writeFile(resolve(store,'preview-'+new URL(summary.preview).pathname.split('/')[1],'site/index.html'),'changed')
  assert.equal((await fetch(summary.preview)).status,404)
  assert.equal(await git('status','--porcelain'),'')
})

test('组合命令真实退出失败后，退回唯一来源，重做后产生可复验的组合',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:60})
  const develop=await attach('dev','develop',['develop'])
  const verify=await attach('qa','verify',['verify','review'])
  const build=[process.execPath,'-e',"const fs=require('fs');if(!fs.readFileSync('index.html','utf8').includes('已完成'))process.exit(1);fs.mkdirSync('dist');fs.copyFileSync('index.html','dist/index.html')"]
  const integrate=await attach('ci','plan',['integrate'],{build})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:'组合退回',desc:'构建需要完成标记',ends:['Web'],version:'1.0',criteria:['完成'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  for(const next of [develop,verify,integrate])await next()
  const result=(await f.view()).data
  const task=result.requirements[0].tasks[0]
  assert.equal(task.state,'待返工')
  assert.equal(result.runs.at(-1).resultId,task.id)
  assert.equal(result.runs.at(-1).outcome,'驳回')
  assert.equal(result.requirements[0].executionSummary.build,undefined)
  assert.equal(await integrate(),null)
  for(const next of [develop,verify,integrate,verify])assert.equal((await next())?.state,'已完成')
  const updated=(await f.view()).data.requirements[0]
  assert.equal(updated.executionSummary.verified,true)
  assert.equal(updated.tasks[0].rounds.length,2)
  assert.equal(await (await fetch(updated.executionSummary.preview)).text(),'<main>已完成</main>')
})

test('外部链接不可作为受控附件读取，缺资料停在适配器启动前，不能继续交付',{timeout:90000},async t=>{
  const f=await fixture(t)
  const {attach,dir}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:60})
  const develop=await attach('dev','develop',['develop'])
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:'资料缺失',desc:'核对原型',ends:['Web'],version:'1.0',criteria:['完成'],
    attachments:[{name:'缺少说明',url:'https://example.invalid/prototype.html'}],autonomy:{repository:'default',environment:'local',browser:false}})
  // The service can reject a non-project link before allocating a run.
  const before=await f.view()
  assert.equal(await develop(),null)
  const {data}=await f.view()
  assert.equal(data.runs.length,0)
  assert.equal(data.requirements[0].tasks.length,0)
  const summary=data.requirements[0].executionSummary
  assert.deepEqual(summary.materialIssues,['第 1 项为外部链接，需上传项目文件'])
  assert.equal(summary.pending[0].recipient,'产品负责人')
  assert.equal(data.requirements[0].revision,before.data.requirements[0].revision)
  assert.equal(await develop(),null)
  const files=await readdir(resolve(dir,'jobs'),{recursive:true})
  assert.deepEqual(files.filter(file=>file.split(/[\\/]/).at(-1)==='job.json'),[])
})

test('领取后资料没有可读正文，记录失败且不启动适配器',{timeout:90000},async t=>{
  const f=await fixture(t)
  const {attach,dir}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:60})
  const develop=await attach('dev','develop',['develop'])
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  // Valid file metadata passes preflight. Only the authorized reader sees its empty text.
  const upload=await fetch(f.url+'/api'+f.base+'/attachments',{method:'POST',headers:{...f.pm,
    'content-type':'application/octet-stream','x-file-name':'empty.txt','x-file-type':'text/plain'},body:'  \n'})
  assert.equal(upload.status,200)
  await f.act('requirement.create',{title:'缺少正文',desc:'核对原型',ends:['Web'],version:'1.0',criteria:['完成'],
    attachments:[await upload.json()],autonomy:{repository:'default',environment:'local',browser:false}})
  const job=await develop()
  const last=(await f.view()).data.runs.at(-1)
  assert.equal(last.state,'已失败')
  assert.equal(last.category,'approval')
  assert.match(last.reason,/资料/)
  assert.equal((await f.view()).data.requirements[0].executionSummary.notice.reason,last.reason)
  assert.equal(await develop(),null)
  await assert.rejects(readFile(resolve(dir,'jobs',job.workspace,'job.json')),{code:'ENOENT'})
})

test('受控客户端独立检查失败，登记 Bug，两轮跨端修复后重交继承同一实际修复并重新构建',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90,maxRetries:4})
  const dev=await attach('dev','develop',['develop'])
  const verify=await attach('qa','verify',['verify','review'],{report:true,
    test:[process.execPath,'-e',"if(!require('fs').readFileSync('index.html','utf8').includes('已完成'))process.exit(1)"]})
  const fix=await attach('repair','fix',['fix'])
  const integrate=await attach('ci','plan',['integrate'])
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:'完成提示',desc:'页面显示已完成',ends:['Web'],version:'1.0',criteria:['完成'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  for(const next of [dev,verify,fix,verify,fix,verify,dev,verify,integrate,verify]){
    const job=await next()
    if(job?.state!=='已完成')t.diagnostic(JSON.stringify((await f.view()).data.runs.map(j=>[j.step,j.state,j.reason])))
    assert.equal(job?.state,'已完成')
  }
  const {requirements,bugs}= (await f.view()).data
  const {tasks,executionSummary:summary}=requirements[0]
  assert.equal(bugs.length,1)
  assert.deepEqual(bugs[0].rounds.map(r=>r.pass),[false,true])
  assert.equal(bugs[0].state,'已关闭')
  assert.notEqual(tasks[0].rounds[0].code,bugs[0].code)
  assert.equal(tasks[0].rounds[1].code,bugs[0].code)
  assert.equal(summary.repairs,1)
  assert.equal(summary.verified,true)
  assert.equal(await (await fetch(summary.preview)).text(),'<main>已完成</main>')
})

test('同机受控 Worker 并发开发 Web 和 API，各自验证并在同一产物回读两端改动',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach,source}=await localFixture(t,f)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90})
  const ends=['Web','API']
  const test=[process.execPath,'-e',"const fs=require('fs');if(!fs.readFileSync('index.html','utf8').includes('完成')&&(!fs.existsSync('scope.json')||JSON.parse(fs.readFileSync('scope.json')).scope!=='本人'))process.exit(1)"]
  const build=[process.execPath,'-e',"const fs=require('fs');fs.mkdirSync('dist');for(const p of ['scope.json','index.html'])fs.copyFileSync(p,'dist/'+p)"]
  const plan=await attach('plan','plan',['plan','integrate'],{ends,build,test})
  const web=await attach('web','develop',['develop'])
  const api=await attach('api','develop',['develop'],{ends:['API'],test})
  const verify=await attach('qa','verify',['verify','review'],{ends,test})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:'两端交付',desc:'页面显示完成，接口约束范围',ends,version:'1.0',criteria:['完成','范围'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  async function run(next){
    const job=await next()
    if(job?.state!=='已完成')t.diagnostic(JSON.stringify((await f.view()).data.runs.map(j=>[j.step,j.state,j.reason])))
    assert.equal(job?.state,'已完成')
    return job
  }
  await run(plan)
  const [a,b]=await Promise.all([run(web),run(api)])
  assert.notEqual(a.workspace,b.workspace)
  assert.notEqual(a.workId,b.workId)
  for(const next of [verify,verify,plan,verify])await run(next)
  const {requirements,runs}=(await f.view()).data
  const {tasks,executionSummary:summary}=requirements[0]
  assert.equal(tasks.length,2)
  assert.notEqual(tasks[0].code,tasks[1].code)
  assert.equal(summary.verified,true)
  assert.equal(summary.checks,2)
  assert.equal(new Set(runs.map(r=>r.workspace)).size,7)
  assert.equal(await (await fetch(summary.preview)).text(),'<main>完成</main>')
  assert.deepEqual(await (await fetch(summary.preview+'scope.json')).json(),{scope:'本人'})
  assert.equal(await readFile(source+'/index.html','utf8'),'initial')
})

for(const conflict of [false,true])test('1A A07 · 两端各自通过，'+(conflict?'真实合并冲突后在原任务重现并解决':'组合检查失败后只退回对应文件的唯一来源')+'，重建并独立回归',{timeout:200000},async t=>{
  const f=await fixture(t)
  const {attach,git}=await localFixture(t,f)
  const ends=['Web','API']
  const test=[process.execPath,'-e',"const fs=require('fs');if(!fs.readFileSync('index.html','utf8').includes('完成')&&(!fs.existsSync('scope.json')||JSON.parse(fs.readFileSync('scope.json')).scope!=='本人'))process.exit(1)"]
  const build=[process.execPath,'-e',"const fs=require('fs');if(fs.readFileSync('index.html','utf8')==='<main>完成</main>'){fs.writeFileSync(process.env.AWF_FAILED_PATH_FILE,'index.html');process.exit(1)};fs.mkdirSync('dist');for(const file of ['index.html','scope.json'])fs.copyFileSync(file,'dist/'+file)"]
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90})
  const plan=await attach('plan','plan',['plan','integrate'],{ends,test,build})
  const web=await attach('web','develop',['develop'])
  const api=await attach('api','develop',['develop'],{ends:['API'],test})
  const verify=await attach('qa','verify',['verify','review'],{ends,test})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:conflict?'合并冲突':'组合检查',desc:'页面显示完成，接口约束范围',ends,version:'1.0',criteria:['完成','范围'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  const complete=async next=>{
    const job=await next()
    if(job?.state!=='已完成')t.diagnostic(JSON.stringify((await f.view()).data.runs.map(j=>[j.step,j.state,j.reason])))
    assert.equal(job?.state,'已完成')
  }
  await complete(plan)
  await Promise.all([complete(web),complete(api)])
  for(const next of [verify,verify,plan])await complete(next)
  const {requirements:[first],runs}= (await f.view()).data
  const target=conflict?1:0
  assert.equal(first.executionSummary.build,undefined)
  assert.equal(runs.at(-1).outcome,'驳回')
  assert.equal(runs.at(-1).category,conflict?'conflict':'compile')
  assert.equal(runs.at(-1).resultId,first.tasks[target].id)
  if(!conflict)assert.match(runs.at(-1).reason,/index.html/)
  assert.equal(first.tasks[target].state,'待返工')
  assert.equal(first.tasks[1-target].state,'已完成')
  assert.equal(await (conflict?web:api)(),null)
  for(const next of [conflict?api:web,verify,plan,verify])await complete(next)
  const {tasks,executionSummary:summary}=(await f.view()).data.requirements[0]
  assert.equal(tasks[target].rounds.length,2)
  assert.equal(tasks[1-target].code,first.tasks[1-target].code)
  assert.equal(summary.verified,true)
  assert.notEqual(summary.manifest,runs.at(-1).manifest)
  assert.equal(await (await fetch(summary.preview)).text(),conflict?'<main>完成 · 本人</main>':'<main>已完成</main>')
  assert.deepEqual(await (await fetch(summary.preview+'scope.json')).json(),{scope:'本人'})
  assert.equal(await git('status','--porcelain'),'')
})

test('开发自测失败只保存失败草稿，退避后原执行端从草稿修正再交付，禁止零额度续跑',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach}=await localFixture(t,f)
  const test=[process.execPath,'-e',"if(!require('fs').readFileSync('index.html','utf8').includes('已完成'))process.exit(1)"]
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90,maxRetries:1})
  const develop=await attach('dev','develop',['develop'],{test})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  const body={title:'自测恢复',desc:'显示已完成',ends:['Web'],version:'1.0',criteria:['完成'],autonomy:{repository:'default',environment:'local',browser:false}}
  await f.act('requirement.create',body)
  assert.equal((await develop()).state,'已失败')
  const first=(await f.view()).data
  assert.equal(first.requirements[0].tasks[0].rounds.length,0)
  assert.equal(first.runs[0].category,'test')
  assert.ok(first.runs[0].retryAt)
  await new Promise(done=>setTimeout(done,Math.max(0,Date.parse(first.runs[0].retryAt)-Date.now()+50)))
  const retry=await develop()
  assert.equal(retry.state,'已完成')
  assert.equal(retry.workId,first.runs[0].workId)
  assert.notEqual(retry.workspace,first.runs[0].workspace)
  assert.equal((await f.view()).data.requirements[0].tasks[0].rounds.length,1)
  await f.act('automation.policy',{id:'default',revision:1,mode:'auto',maxRetries:0})
  await f.act('requirement.create',{...body,title:'额度用尽'})
  assert.equal((await develop()).state,'已失败')
  assert.equal((await f.view()).data.runs.at(-1).retryAt,'')
  assert.equal(await develop(),null)
})

test('真人先领，验证端从已批准的试验仓按真实提交取回，重新检查、集成和预览，不代填 Agent 自测',{timeout:180000},async t=>{
  const f=await fixture(t)
  const {attach,source,git}=await localFixture(t,f)
  const person=await f.newUser('manual-dev','手工研发','dev')
  const verify=await attach('qa','verify',['verify','review'])
  const integrate=await attach('integrate','plan',['integrate'])
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  const r=await f.act('requirement.create',{title:'真人交付',desc:'页面显示完成',ends:['Web'],version:'1.0',criteria:['完成'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  const mine=await f.act('requirement.claim',{id:r.id,revision:r.revision},person)
  await writeFile(source+'/index.html','<main>完成</main>')
  await git('add','index.html')
  await git('-c','user.name=Test','-c','user.email=test@invalid','commit','--quiet','-m','manual')
  const code=await git('rev-parse','HEAD')
  const payload={id:mine.id,revision:mine.revision,code,build:'web-local-01',evidence:'已核对页面显示完成',repo:'file:///unused'}
  await f.command('requirement.deliver',{...payload,build:code},person,400)
  const task=await f.act('requirement.deliver',payload,person)
  assert.equal(task.rounds[0].automatic,undefined)
  assert.equal(task.rounds[0].manualSubmission,true)
  for(const next of [verify,integrate,verify])assert.equal((await next())?.state,'已完成')
  const summary=(await f.view()).data.requirements[0].executionSummary
  assert.equal(summary.verified,true)
  assert.equal(await (await fetch(summary.preview)).text(),'<main>完成</main>')
})

test('首次拆分漏掉端及父条款，拒绝落地半份任务，常驻端按限额重新拆分',{timeout:90000},async t=>{
  const f=await fixture(t)
  const {attach}=await localFixture(t,f)
  const ends=['Web','API']
  const planner=await attach('planner','plan',['plan'],{ends})
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90,maxRetries:1})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  await f.act('requirement.create',{title:'补齐漏项',desc:'两端实施，限制导出范围',ends,version:'1.0',criteria:['完成','范围'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  planner.start()
  const until=Date.now()+60000
  while(Date.now()<until){
    const {requirements:[r],runs}=(await f.view()).data
    if(runs.length){
      if(!r.tasks.length && runs[0].state==='已失败')assert.equal(runs[0].category,'coverage')
      assert.notEqual(r.tasks.length,1)
      if(r.tasks.length===2){
        assert.deepEqual(runs.map(j=>j.state),['已失败','已完成'])
        assert.equal(runs[0].category,'coverage')
        assert.ok(Date.parse(runs[0].retryAt)<=Date.parse(runs[1].startedAt))
        assert.deepEqual(r.tasks.map(task=>task.end),ends)
        assert.deepEqual(r.executionSummary.uncovered,[])
        return
      }
    }
    await new Promise(done=>setTimeout(done,300))
  }
  assert.fail('未在限额内完成补项')
})

test('1A A21、A24 · 离线保留排队，三个独立 Worker 进程在首单待签收时自行续领第二单',{timeout:180000},async t=>{
  const f=await fixture()
  const {attach}=await localFixture(t,f)
  t.after(f.dispose)
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto',leaseSeconds:90})
  await f.act('version.create',{name:'1.0',date:'2031-02-01'})
  const clients=[await attach('dev','develop',['develop']),await attach('qa','verify',['verify','review']),await attach('ci','plan',['integrate'])]
  const submit=title=>f.act('requirement.create',{title,desc:'页面显示完成',ends:['Web'],version:'1.0',criteria:['完成'],
    autonomy:{repository:'default',environment:'local',browser:false}})
  const first=await submit('第一份首页')
  const offline=(await f.view()).data
  assert.equal(offline.runs.length,0)
  assert.match(offline.requirements[0].executionSummary.state,/无自动执行端联系/)
  assert.deepEqual(offline.executionReadiness,{missing:[],unseen:['develop','verify','plan'],independent:true})
  const workers=clients.map(c=>c.daemon())
  assert.equal(new Set(workers.map(p=>p.pid)).size,3)
  async function wait(id){
    const end=Date.now()+80000
    while(Date.now()<end){
      const {runs,requirements}=(await f.view()).data
      for(const p of workers)assert.equal(p.exitCode,null,'常驻进程提前退出')
      const current=requirements.find(r=>r.id===id)
      const attempts=runs.filter(r=>r.orderId===id)
      assert.equal(attempts.some(r=>r.state==='已失败'),false,JSON.stringify(attempts.map(r=>[r.step,r.reason])))
      if(current.executionSummary.verified){
        assert.equal(current.acceptance,undefined)
        assert.deepEqual(attempts.map(r=>r.step),['develop','verify','integrate','review'])
        assert.ok(attempts.every(r=>r.state==='已完成'))
        assert.ok(attempts[0].milestones.some(m=>m.progress.includes('已准备独立工作区')))
        return current.executionSummary
      }
      await new Promise(resolve=>setTimeout(resolve,400))
    }
    assert.fail('外部进程未独立完成交付')
  }
  const before=await wait(first.id)
  const second=await submit('第二份首页')
  const after=await wait(second.id)
  const final=(await f.view()).data
  assert.notEqual(before.manifest,after.manifest)
  assert.equal(final.runs.length,8)
  assert.equal(new Set(final.runs.map(r=>r.workspace)).size,8)
  assert.ok(final.requirements.every(r=>!r.acceptance&&r.executionSummary.verified))
  for(const x of [before,after])assert.equal((await fetch(x.preview)).headers.get('x-awf-build'),x.build)
})
