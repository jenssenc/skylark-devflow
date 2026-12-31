import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture} from './fixture.mjs'
import {projectRead} from '../server/db.ts'

test('同池项目按最近访问淘汰，异步返回不覆盖较新的快照，每次解析的内容独立',()=>{
  const pool={}
  const put=(id,stamp)=>projectRead(pool,id).decode({id,stamp,state:JSON.stringify({stamp})})
  put('a','1').stamp='changed'
  const pending=projectRead(pool,'a')
  put('a','2')
  assert.equal(pending.decode({id:'a',stamp:'1',state:null}).stamp,'1')
  assert.equal(projectRead(pool,'a').stamp,'2')
  assert.equal(projectRead({},'a').stamp,null)
  for(let i=0;i<15;i++)put(String(i),'b')
  projectRead(pool,'a').decode({id:'a',stamp:'2',state:null})
  put('new','3')
  assert.equal(projectRead(pool,'0').stamp,null)
  assert.equal(projectRead(pool,'a').stamp,'2')
  assert.throws(()=>projectRead(pool,'a').decode({id:'a',stamp:'3',state:null}))
  assert.throws(()=>projectRead(pool,'a').decode({id:'new',stamp:'2',state:null}))
})

test('PG · 项目快照压缩及条件请求按实际可见内容判断，心跳、角色与撤权仍生效',async t=>{
  const app=await fixture(t,{sample:true})
  const other=await app.newUser('conditional-qa','快照测试','qa')
  const {headers}=await app.grant('快照执行端',['read'])
  const get=(auth,encoding,tag)=>fetch(app.url+'/api'+app.base,{headers:{...auth,'accept-encoding':encoding,...(tag&&{'if-none-match':tag})}})
  const first=await get(app.pm,'br')
  assert.equal(first.headers.get('content-encoding'),'br')
  const tag=first.headers.get('etag'),snapshot=await first.json()
  assert.match(tag,/^W[/]"[a-f0-9]{64}"$/)
  const cached=await get(app.pm,'gzip','"other", '+tag.slice(2))
  assert.equal(cached.status,304)
  assert.equal(cached.headers.get('etag'),tag)
  assert.equal(await cached.text(),'')
  const different=await get(other,'gzip',tag)
  assert.equal(different.status,200)
  assert.equal(different.headers.get('content-encoding'),'gzip')
  assert.notEqual((await different.json()).user.id,snapshot.user.id)
  await app.command('agent.heartbeat',{mode:'interactive'},headers)
  const updated=await get(app.pm,'identity',tag)
  assert.equal(updated.status,200)
  assert.notEqual(updated.headers.get('etag'),tag)
  assert.equal((await updated.json()).revision,snapshot.revision)
  await app.call('/logout',{},app.pm)
  assert.equal((await get(app.pm,'br',tag)).status,401)
})

async function listen(app,headers,base,signal){
  const response=await fetch(app.url+'/api'+base+'/events',{headers,signal})
  assert.equal(response.status,200)
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending=''
  return async function next(){
    while(true){
      const end=pending.indexOf('\n\n')
      if(end!==-1){
        const message=pending.slice(0,end)
        pending=pending.slice(end+2)
        if(message.startsWith('data: '))return JSON.parse(message.slice(6))
      }else{
        const {done,value}=await reader.read()
        if(done)return null
        pending+=value
      }
    }
  }
}

test('PG · 实时通知批量核对各窗口身份，跨项目修订、目录、退出与重新订阅互相独立',async t=>{
  const app=await fixture(t)
  const controller=new AbortController()
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])
  const account=await app.newUser('stream-qa','通知测试','qa')
  const agent=await app.grant('通知执行端',['read'])
  const other='/projects/'+app.projects[0].id
  const batches=[]
  const query=app.db.query.bind(app.db)
  app.db.query=(sql,...args)=>{
    if(typeof sql==='string'&&sql.includes('WITH ORDINALITY')&&sql.includes('df_session'))batches.push(args[0][0].length)
    return query(sql,...args)
  }
  try{
    const windows=await Promise.all([account,agent.headers,app.pm,app.pm].map((headers,index)=>
      listen(app,headers,index===3?other:app.base,signal)))
    const first=await Promise.all(windows.map(next=>next()))
    const [qa,external,owner,second]=windows
    assert.equal(first[0].revision,first[2].revision)
    const [qaCatalog,ownerCatalog,otherCatalog]=await Promise.all([qa(),owner(),second()])
    assert.equal(qaCatalog.catalogRevision,ownerCatalog.catalogRevision)
    assert.equal(otherCatalog.revision,first[3].revision)
    assert.ok(batches.includes(4))
    const idle=batches.length
    await new Promise(resolve=>setTimeout(resolve,1550))
    assert.equal(batches.length,idle,'空闲窗口不应每 1.25 秒查询一次')
    await app.call('/logout',{},account)
    const changed=await app.command('requirement.create',{title:'有新需求'})
    const [ended,update,ownUpdate]=await Promise.all([qa(),external(),owner()])
    assert.equal(ended,null)
    assert.deepEqual(update,{revision:changed.revision})
    assert.equal(ownUpdate.revision,changed.revision)
    await app.db.query('UPDATE df_skill_registry SET revision=revision+1')
    const [current,unchanged]=await Promise.all([owner(),second()])
    assert.equal(current.catalogRevision,ownerCatalog.catalogRevision+1)
    assert.equal(unchanged.revision,first[3].revision)
    const reconnect=await listen(app,app.pm,app.base,signal)
    assert.equal((await reconnect()).revision,changed.revision)
  }finally{controller.abort()}
})

test('PG · 重复读取保留身份裁剪，项目同修订更新、心跳和成员停用即时生效',async t=>{
  const app=await fixture(t)
  const {headers,agent}=await app.grant('范围核对',['read'])
  const draft=await app.act('requirement.create',{title:'未排期的草稿'})
  const initial=await app.view()
  const requests=await Promise.all([app.view(headers),app.view(),app.view(headers)])
  assert.deepEqual(requests.map(view=>view.data.requirements.length),[0,1,0])
  assert.equal(requests[1].data.requirements[0].id,draft.id)
  await app.command('agent.heartbeat',{mode:'scheduled'},headers)
  const online=await app.view()
  assert.equal(online.revision,initial.revision)
  assert.equal(online.data.agents.find(entry=>entry.id===agent.id).clientMode,'scheduled')
  await app.db.query("UPDATE df_project SET state=jsonb_set(state,'{requirements,0,title}',to_jsonb($1::text)) WHERE id=$2",['原修订的新标题',app.project])
  const changed=await app.view()
  assert.equal(changed.revision,initial.revision)
  assert.equal(changed.data.requirements[0].title,'原修订的新标题')
  const other='/projects/'+app.projects[0].id
  assert.equal((await app.call(other,undefined,app.pm)).json.project.id,app.projects[0].id)
  assert.deepEqual((await app.view(headers)).data.requirements,[])
  await app.db.query('UPDATE df_member SET active=false WHERE project_id=$1 AND principal_id=$2',[app.project,agent.id])
  await app.call(app.base,undefined,headers,404)
  assert.equal((await app.view()).data.requirements[0].title,'原修订的新标题')
})

test('PG · 轻量心跳按原操作号去重，保留成员校验、项目修订和参数检查',async t=>{
  const app=await fixture(t)
  const {headers,agent}=await app.grant('心跳执行端',['develop'])
  const original=await app.view()
  const operation=randomUUID()
  const send=()=>app.command('agent.heartbeat',{mode:'daemon'},headers,200,operation)
  const [first,again]=await Promise.all([send(),send()])
  assert.deepEqual(first,again)
  assert.equal(first.revision,original.revision)
  const {rows}=await app.db.query('SELECT count(*)::int AS n FROM df_operation WHERE operation_id=$1',[operation])
  assert.equal(rows[0].n,1)
  await app.command('agent.heartbeat',{mode:'interactive'},headers,409,operation)
  await app.command('agent.heartbeat',{mode:'invalid'},headers,400)
  await app.command('agent.heartbeat',{mode:'daemon'},app.pm,403)
  await app.call(app.base+'/agents/'+agent.id,undefined,app.pm,200,'DELETE')
  await app.command('agent.heartbeat',{mode:'daemon'},headers,401)
})
