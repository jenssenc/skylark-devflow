import {runtimeFiles} from '../scripts/runtime-files.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {existsSync} from 'node:fs'
import {cp,mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {request} from 'node:http'
import {createServer} from 'node:https'
import {chromium} from 'playwright'

// Run from a built checkout or an unpacked release. Only the test harness uses
// Playwright. The service must start with the locked production dependencies.
test('生产配置 · 运行依赖、独立 PG、HTTPS 反向代理、跨窗口更新与重启',{timeout:120000},async t=>{
  const cwd=await mkdtemp(await realpath('/tmp')+'/dfprod-')
  const env={PATH:process.env.PATH,HOME:process.env.HOME,DEVFLOW_PG_BIN:process.env.DEVFLOW_PG_BIN}
  const run=(file,...args)=>execFileSync(file,args,{cwd,env,encoding:'utf8',timeout:50000,stdio:'pipe'})
  const pg=(name,...args)=>run(env.DEVFLOW_PG_BIN?resolve(env.DEVFLOW_PG_BIN,name):name,...args)
  const host=cwd+'/.devflow'
  const args=['-h',host,'-p','55497','-U','devflow']
  const query=sql=>pg('psql',...args,'-XAt','-v','ON_ERROR_STOP=1','-d','devflow_live','-c',sql).trim()
  let app,browser,proxy,port
  async function stop(){
    if(app&&app.exitCode===null&&app.signalCode===null){
      const done=once(app,'exit')
      app.kill('SIGTERM')
      await done
    }
  }
  t.after(async()=>{
    try{
      await browser?.close()
      proxy?.closeAllConnections()
      proxy?.close()
    }finally{
      await stop()
      if(existsSync(host+'/db17/postmaster.pid'))run(process.execPath,'scripts/database.mjs','stop')
      assert.ok(!existsSync(host+'/db17/postmaster.pid'))
      await rm(cwd,{recursive:true,force:true})
    }
  })
  for(const file of [...runtimeFiles,'dist/client']){
    await cp(file,cwd+'/'+file,{recursive:true})
  }
  run('npm','ci','--omit=dev','--offline','--no-audit','--no-fund')
  assert.ok(!existsSync(cwd+'/node_modules/playwright'))
  run(process.execPath,'scripts/database.mjs')
  pg('psql',...args,'-X','-d','postgres','-c','CREATE ROLE devflow_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE')
  pg('createdb',...args,'-O','devflow_app','devflow_live')
  const url='postgresql://devflow_app@'+encodeURIComponent(host)+':55497/devflow_live'
  await writeFile(cwd+'/cert.conf','[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=san\n[dn]\nCN=localhost\n[san]\nsubjectAltName=IP:127.0.0.1\n')
  run('openssl','req','-x509','-nodes','-days','1','-newkey','rsa:2048','-config','cert.conf','-keyout','test.key','-out','test.crt')
  const origins=new Set()
  proxy=createServer({key:await readFile(cwd+'/test.key'),cert:await readFile(cwd+'/test.crt')},(req,res)=>{
    const upstream=request({host:'127.0.0.1',port,path:req.url,headers:req.headers,method:req.method},stream=>{
      res.writeHead(stream.statusCode,stream.headers)
      stream.pipe(res)
    })
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()})
    res.on('close',()=>upstream.destroy())
    req.pipe(upstream)
  })
  proxy.listen(0,'127.0.0.1')
  await once(proxy,'listening')
  const origin='https://127.0.0.1:'+proxy.address().port
  const password=randomUUID()
  async function boot(first,prefix=''){
    const init=first?{DEVFLOW_ADMIN_USER:'admin',DEVFLOW_ADMIN_PASSWORD:password}:{}
    app=spawn(process.execPath,['server/main.ts','--web'],{cwd,stdio:['ignore','pipe','inherit'],env:{
      ...env,NODE_ENV:'production',DEVFLOW_DATABASE_URL:url,DEVFLOW_API_PORT:'0',DEVFLOW_ORIGIN:origin,DEVFLOW_BASE_PATH:prefix,DEVFLOW_DEMO:'1',...init
    }})
    port=undefined
    for await(const line of createInterface({input:app.stdout})){
      if(!line.startsWith('DevFlow Web + API '))continue
      port=Number(new URL(line.split(' ').at(-1)).port)
      break
    }
    assert.ok(port,'服务启动失败')
  }
  await boot(true)
  browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  async function login(prefix=''){
    // Only this isolated context accepts the temporary self-signed certificate.
    const p=await browser.newPage({ignoreHTTPSErrors:true})
    p.setDefaultTimeout(12000)
    p.on('request',r=>origins.add(new URL(r.url()).origin))
    const base=origin+prefix
    const document=await p.goto(base+'/')
    assert.match(document.headers()['cache-control'],/no-store/)
    const entry=await p.locator('script[type=module][src]').first().getAttribute('src')
    const asset=await p.request.get(new URL(entry,base+'/').href)
    assert.equal(asset.status(),200)
    assert.match(asset.headers()['cache-control'],/immutable/)
    const health=await p.request.get(base+'/api/health')
    assert.match(health.headers()['cache-control'],/no-store/)
    assert.deepEqual(await health.json(),{ok:true})
    assert.deepEqual(await (await p.request.get(base+'/api/bootstrap')).json(),{localDemo:false})
    assert.equal(await p.getByRole('button',{name:'进入本地工作区'}).count(),0)
    await p.getByLabel('用户名',{exact:true}).fill('admin')
    await p.getByLabel('密码',{exact:true}).fill(password)
    const subscribed=p.waitForResponse(r=>r.url().endsWith('/events')&&r.status()===200)
    await p.getByRole('button',{name:'登录'}).click()
    assert.equal((await subscribed).headers()['content-type'],'text/event-stream')
    const cookie=(await p.context().cookies()).find(c=>c.name==='df_session')
    assert.ok(cookie?.httpOnly&&cookie.secure&&cookie.sameSite==='Strict')
    assert.equal(cookie.path,prefix+'/api')
    return p
  }
  const writer=await login(),reader=await login()
  await reader.getByRole('button',{name:'需求池',exact:true}).click()
  const title='同源交付回读 '+randomUUID()
  await writer.getByRole('button',{name:'新建需求'}).first().click()
  await writer.getByLabel('需求标题',{exact:true}).fill(title)
  await writer.getByRole('button',{name:'创建需求'}).click()
  await reader.getByText(title,{exact:true}).waitFor()
  await reader.close();await writer.close();await stop()
  const prefix='/team/skylark'
  await boot(false,prefix)
  const next=await login(prefix)
  await next.getByRole('button',{name:'需求池',exact:true}).click()
  await next.getByText(title,{exact:true}).waitFor()
  await next.getByRole('button',{name:'个人中心',exact:true}).click()
  await next.getByRole('button',{name:'Agent 授权',exact:true}).click()
  await next.getByRole('tab',{name:'接入说明',exact:true}).click()
  const snippet=next.locator('.ex-guide-code pre')
  const projectId=query('SELECT id FROM df_project')
  const {env:config}=JSON.parse(await snippet.innerText()).mcpServers.devflow
  assert.equal(config.DEVFLOW_URL,origin+prefix)
  assert.equal(config.DEVFLOW_PROJECT,projectId)
  for(const name of ['CLI','Worker']){
    await next.getByRole('button',{name,exact:true}).click()
    const code=await snippet.innerText()
    assert.ok(code.includes('export DEVFLOW_URL="'+origin+prefix+'"'))
    assert.ok(code.includes('export DEVFLOW_PROJECT="'+projectId+'"'))
  }
  const hours=existsSync(cwd+'/server/wh/routes.ts')
  assert.equal(existsSync(cwd+'/src/wh/plan.ts'),hours,'工时服务与人天计算须一起纳入运行包')
  const optional=['007_workhours.sql','015_wh_planning.sql']
  const expectedMigrations=(await readdir(cwd+'/server/migrations')).filter(f=>f.endsWith('.sql')&&(hours||!optional.includes(f))).sort()
  assert.equal(query("select count(*) from df_event where command='requirement.create'"),'1')
  assert.equal(query('select count(*) from df_principal where local_demo'),'0')
  assert.deepEqual(query('select name from df_migration').split('\n').sort(),expectedMigrations)
  for(const table of ['df_work_hour','df_wh_plan']){
    assert.equal(query("select to_regclass('public."+table+"') is not null"),hours?'t':'f',table)
  }
  assert.deepEqual([...origins].filter(s=>s!=='null'),[origin])
  t.diagnostic(`非超级用户 PG 角色完成 ${expectedMigrations.length} 项迁移，HTTPS 两个浏览器上下文实时同步。撤下引导密码重启后读回，创建事件 1，免密用户 0`)
})
