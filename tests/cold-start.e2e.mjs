import {runtimeFiles} from '../scripts/runtime-files.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {cp,mkdir,mkdtemp,realpath,symlink,rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {chromium} from 'playwright'
import {database} from '../server/db.ts'

// Exercise the real launcher against a brand new private Unix-socket cluster.
// Keep the socket path short on Darwin, even in a deeply nested checkout.
test('独立启动 · 空库初始化，创建需求，重启数据库和服务后重新登录', {timeout:65000},async t=>{
  const cwd=await mkdtemp(await realpath('/tmp')+'/devflow-')
  const password=randomUUID()
  const env={PATH:process.env.PATH,HOME:process.env.HOME,DEVFLOW_PG_BIN:process.env.DEVFLOW_PG_BIN,DEVFLOW_API_PORT:'0'}
  let server
  async function stop(){
    if(server?.exitCode===null&&server.signalCode===null){
      const done=once(server,'exit')
      server.kill('SIGTERM');await done
    }
    if(existsSync(cwd+'/.devflow/db17/postmaster.pid'))execFileSync(process.execPath,['scripts/database.mjs','stop'],{cwd,env})
  }
  t.after(async()=>{await stop();await rm(cwd,{recursive:true})})
  for(const path of runtimeFiles)await cp(path,cwd+'/'+path,{recursive:true})
  await mkdir(cwd+'/dist')
  for(const path of ['node_modules','dist/client'])await symlink(resolve(path),cwd+'/'+path,'dir')
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  t.after(()=>browser.close())
  async function boot(first){
    // No bootstrap password is present after the first launch.
    const init=first?{DEVFLOW_ADMIN_USER:'admin',DEVFLOW_ADMIN_PASSWORD:password}:{}
    server=spawn(process.execPath,['server/main.ts','--web'],{cwd,env:{...env,...init},stdio:['ignore','pipe','inherit']})
    const output=createInterface({input:server.stdout})
    let address
    for await(const line of output){
      address=line.match(/^DevFlow Web \+ API (http:\/\/127\.0\.0\.1:\d+)$/)?.[1]
      if(address)break
    }
    assert.ok(address,'服务未报告启动地址')
    const p=await browser.newPage()
    p.setDefaultTimeout(9000)
    await p.goto(address)
    await p.getByLabel('用户名',{exact:true}).fill('admin')
    assert.equal(await p.getByRole('button',{name:'进入本地工作区'}).count(),0)
    await p.getByLabel('密码',{exact:true}).fill(password)
    await p.getByRole('button',{name:'登录'}).click()
    return p
  }
  const title='重启后读回 '+randomUUID()
  const first=await boot(true)
  await first.getByText('这个项目还没有需求').waitFor()
  await first.getByRole('button',{name:'新建需求'}).first().click()
  await first.getByLabel('需求标题',{exact:true}).fill(title)
  await first.getByRole('button',{name:'创建需求'}).click()
  await first.getByText(title,{exact:true}).waitFor()
  await first.close();await stop()
  const next=await boot(false)
  await next.getByRole('button',{name:'需求池',exact:true}).click()
  await next.getByText(title,{exact:true}).waitFor()
  const db=database({host:cwd+'/.devflow',port:55497,database:'devflow',user:'devflow'})
  try{
    const {rows:[r]}=await db.query("select current_setting('server_version') version, (select count(*)::int from df_migration) migrations, (select count(*)::int from df_principal where local_demo) demo, (select count(*)::int from df_event where command='requirement.create') writes")
    assert.equal(r.demo,0);assert.equal(r.writes,1);assert.ok(r.migrations>=3)
    t.diagnostic('PG '+r.version+' · '+r.migrations+' 条迁移，免密账号 0，创建事件 1')
    const review=spawn(process.execPath,['server/main.ts','--web','--review'],{cwd,env:{...env,DEVFLOW_REVIEW_PORT:'0'},stdio:['ignore','pipe','inherit']})
    try{
      let address
      for await(const line of createInterface({input:review.stdout})){
        address=line.match(/(http:\/\/localhost:\d+)/)?.[1]
        if(address)break
      }
      assert.ok(address)
      const sample=await browser.newPage()
      await sample.goto(address+'/#detail/PM-84')
      await sample.getByRole('button',{name:'进入本地工作区'}).click()
      await sample.getByText('提示导出 62 行',{exact:true}).waitFor()
      await next.reload();await next.getByText(title,{exact:true}).waitFor()
      const {rows:[counts]}=await db.query('select (select count(*)::int from public.df_principal where local_demo) original, (select count(*)::int from devflow_review_020.df_principal where local_demo) review')
      assert.deepEqual(counts,{original:0,review:1})
      await sample.close()
      t.diagnostic('独立预览使用新版演示数据，原工作区保留刚创建的需求和原身份')
    }finally{
      if(review.exitCode===null&&review.signalCode===null){const closed=once(review,'exit');review.kill('SIGTERM');await closed}
    }
  }finally{await db.end()}
})
