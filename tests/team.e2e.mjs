import {runtimeFiles} from '../scripts/runtime-files.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {cp,mkdir,mkdtemp,readFile,realpath,rm,stat,symlink} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createInterface} from 'node:readline'

// Use a fresh socket-only cluster, including the real --team database bootstrap.
test('团队冷启动 · 空项目、7 个独立账号与只读原始密码文件，改密和重启不重新填充', {timeout:65000},async t=>{
  const cwd=await mkdtemp(await realpath('/tmp')+'/dfteam-')
  const env={PATH:process.env.PATH,HOME:process.env.HOME,DEVFLOW_PG_BIN:process.env.DEVFLOW_PG_BIN,DEVFLOW_TEAM_PORT:'0',DEVFLOW_DEMO:'1'}
  let server,url
  async function stop(){
    if(server?.exitCode===null&&server.signalCode===null){
      const done=once(server,'exit');server.kill('SIGTERM');await done
    }
  }
  t.after(async()=>{
    await stop()
    if(existsSync(cwd+'/.devflow/db17/postmaster.pid'))execFileSync(process.execPath,['scripts/database.mjs','stop'],{cwd,env})
    await rm(cwd,{recursive:true})
  })
  for(const path of runtimeFiles)await cp(path,cwd+'/'+path,{recursive:true})
  await mkdir(cwd+'/dist')
  for(const path of ['node_modules','dist/client'])await symlink(resolve(path),cwd+'/'+path,'dir')
  async function boot(){
    server=spawn(process.execPath,['server/main.ts','--web','--team'],{cwd,env,stdio:['ignore','pipe','inherit']})
    for await(const line of createInterface({input:server.stdout})){
      if(line.startsWith('DevFlow Web + API '))return line.split(' ').at(-1)
    }
    assert.fail('团队工作区未启动')
  }
  async function request(path,cookie='',body,expected=200){
    const res=await fetch(url+'/api'+path,{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)})
    assert.equal(res.status,expected,path)
    return {data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]}
  }
  url=await boot()
  const file=cwd+'/.devflow/团队账号.md'
  assert.equal((await stat(file)).mode&0o777,0o600)
  const contents=await readFile(file,'utf8')
  const rows=contents.trim().split('\n').slice(8).map(l=>l.split('|').map(x=>x.trim()))
  assert.equal(rows.length,7);assert.equal(new Set(rows.map(row=>row[3])).size,7)
  assert.equal((await request('/bootstrap')).data.localDemo,false)
  const roles={admin:'admin',manager:'admin',product:'pm',developer:'dev',tester:'qa',release:'release',member:'member'}
  const replacement=randomUUID()
  let project
  for(const [,name,username,password] of rows){
    const {cookie}=await request('/login','',{username,password})
    assert.ok(cookie.startsWith('df_team_session='))
    const {data:s}=await request('/session',cookie)
    assert.equal(s.user.name,name);assert.equal(s.user.platformAdmin,username==='admin')
    assert.equal(s.projects.length,1);assert.equal(s.projects[0].role,roles[username])
    project??=s.projects[0].id;assert.equal(s.projects[0].id,project)
    const {data:{data}}=await request('/projects/'+project,cookie)
    assert.equal(data.members.length,7);assert.ok(data.members.every(m=>m.kind==='human'&&!m.example))
    for(const key of ['requirements','versions','bugs','installs','proposals','runs','agents'])assert.deepEqual(data[key],[])
    assert.equal(data.skills.length,6)
    assert.equal(data.skills.filter(s=>s.builtin).length,6)
    assert.ok(data.skills.every(s=>s.builtin && s.scope==='全局' && s.instructions.length>=3))
    await request('/admin',cookie,undefined,username==='admin'?200:403)
    if(username==='admin')await request('/password',cookie,{current:password,replacement})
    await request('/logout',cookie,{})
  }
  await stop();url=await boot()
  assert.ok(await readFile(file,'utf8')===contents)
  await request('/login','',{username:'admin',password:rows[0][3]},401)
  const {cookie}=await request('/login','',{username:'admin',password:replacement})
  const {data:d}=await request('/admin',cookie)
  assert.equal(d.users.length,7);assert.equal(d.projects[0].id,project)
})
