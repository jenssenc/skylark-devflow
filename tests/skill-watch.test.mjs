import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {fixture,ref} from './fixture.mjs'
import {watch} from '../connector/watch.ts'
import {api,ApiError} from '../connector/api.ts'

const env=c=>({DEVFLOW_URL:c.url,DEVFLOW_PROJECT:c.project,DEVFLOW_TOKEN:c.token})

test('PG · 只读提醒无变化时不传正文，原修订下重新计算，暂停和撤权不沿用旧结果',async t=>{
  const app=await fixture(t)
  const agent=await app.grant('提醒研发',['develop'])
  const peer=await app.grant('其他研发',['develop'])
  const version=await app.act('version.create',{name:'1.0',date:'2030-08-01'})
  const req=await app.act('requirement.create',{title:'开发通知',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const get=(headers,tag)=>fetch(app.url+'/api'+app.base,{headers:{...headers,'x-devflow-view':'watch',...(tag&&{'if-none-match':tag})}})
  const first=await get(agent.headers)
  const tag=first.headers.get('etag')
  assert.ok(tag)
  const baseline=await first.json()
  assert.equal(baseline.data.alerts[0].id,req.id)
  const unchanged=await get(agent.headers,tag)
  assert.equal(unchanged.status,304)
  assert.equal(unchanged.headers.get('etag'),tag)
  assert.equal(await unchanged.text(),'')
  const other=await get(peer.headers,tag)
  assert.equal(other.status,200)
  assert.equal((await other.json()).user.id,peer.agent.id)
  const client=api(agent.config)
  const initial=await client.snapshot('watch')
  initial.data.alerts.length=0
  assert.deepEqual(await client.snapshot('watch'),baseline)
  await app.db.query("UPDATE df_project SET state=jsonb_set(state,'{policies,0,paused}','true') WHERE id=$1",[app.project])
  const paused=await client.snapshot('watch')
  assert.equal(paused.revision,baseline.revision)
  assert.equal(paused.data.policies[0].paused,true)
  assert.deepEqual(paused.data.alerts,[])
  await app.call(app.base+'/agents/'+agent.agent.id,undefined,app.pm,200,'DELETE')
  await assert.rejects(client.snapshot('watch'),{status:401})
})

test('接入检查 · 未确认只提问，明示同意才运行，停止后不心跳不领活',{timeout:60000},async t=>{
  const f=await fixture(t)
  const agent=await f.grant('研发提醒',['develop','fix'])
  await f.act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const initial=await f.view()
  for(const confirmed of [false,true]){
    const args=['connector/watch.ts','--minutes','2','--kinds','requirement,bug']
    if(confirmed)args.push('--confirmed')
    const p=spawn(process.execPath,args,{env:env(agent.config),stdio:'pipe',timeout:20000})
    const closed=once(p,'close')
    t.after(()=>{if(p.exitCode===null && !p.signalCode)p.kill('SIGKILL')})
    let out='',err=''
    p.stderr.on('data',chunk=>{err+=chunk})
    p.stdout.on('data',chunk=>{
      out+=chunk
      if(confirmed && out.includes('\n'))p.kill('SIGINT')
    })
    const [code]=await closed
    assert.ok(!(out+err).includes(agent.token))
    assert.equal(err,'')
    assert.equal(code,0)
    const event=JSON.parse(out)
    assert.equal(event.status,confirmed?'started':'confirmation_required')
    assert.deepEqual(event.scopes,['requirement','bug'])
    if(confirmed){assert.ok(Date.parse(event.nextCheck)>Date.now());assert.equal(event.baseline,0)}
    else {assert.match(event.question,/2 分钟.*新需求.*新 Bug/);assert.doesNotMatch(event.question,/子任务/)}
  }
  assert.deepEqual((await f.view()).revision,initial.revision)
  assert.equal((await f.db.query('select count(*)::int as n from df_agent_presence')).rows[0].n,0)
})

test('只读轮询 · 初始不刷历史，新增和重新开放才提醒，断线不丢基线，暂停即停',{timeout:60000},async t=>{
  const f=await fixture(t)
  const g=await f.grant('研发提醒',['develop','read','fix'])
  const client=api(g.config)
  const v=await f.act('version.create',{name:'1.0',date:'2030-08-01'})
  const create=title=>f.act('requirement.create',{title,version:v.name,ends:['前端']})
  const old=await create('旧需求')
  const ctrl=new AbortController()
  let count=0, reads=0, fresh, bug, claimed, latest
  const events=[]
  const read=async()=>{
    if(++reads===3)throw new ApiError(0,'TRANSPORT','临时离线')
    if(reads>8)assert.fail('暂停后仍在检查')
    return client.snapshot('watch')
  }
  await watch(['--confirmed'],read,ctrl.signal,e=>events.push(e),async ms=>{
    ++count
    assert.equal(ms,count===3?600000:300000)
    if(count===1)fresh=await create('新增且标题不进入日志')
    if(count===2)bug=await f.act('bug.create',{title:'新问题',desc:'未生效',expect:'生效'})
    if(count===4){
      await f.act('requirement.comment',{...ref(old),body:'只新增讨论'})
      claimed=await f.act('bug.claim',ref(bug))
    }
    if(count===5)await f.act('bug.handoff',{...ref(claimed),checked:true,reason:'重新开放',summary:'尚未变更',next:'检查范围',evidence:'已复现并核对原始提交'})
    if(count===6){
      await f.act('automation.policy',{id:'default',revision:0,mode:'auto',paused:true})
      latest=await f.view()
    }
  })
  assert.deepEqual(events.map(e=>e.status),['started','changed','retry','changed','changed','stopped'])
  assert.equal(events[0].baseline,1)
  assert.deepEqual(events.flatMap(e=>e.items??[]).map(r=>r.id),[fresh.id,bug.id,bug.id])
  assert.equal(events.at(-1).reason,'paused')
  assert.ok(!JSON.stringify(events).includes(fresh.title))
  assert.equal((await f.view()).revision,latest.revision)
  assert.equal(latest.data.runs.length,0)
})

test('只读轮询 · 点名只报编号，断线重连不重报，不领活也不代签收',async context=>{
  const app=await fixture(context)
  const recipient=await app.grant('研发提醒',['develop'])
  const version=await app.act('version.create',{name:'1.0',date:'2030-08-01'})
  const initial=await app.act('requirement.create',{title:'导出核对',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',revision:0,mode:'mixed'})
  const post=row=>app.act('requirement.comment',{...ref(row),body:'@研发提醒 讨论中的内容',mentions:[{id:recipient.agent.id,start:0,end:5}]})
  const first=await post(initial)
  const client=api(recipient.config)
  const before=(await app.view()).revision
  const notices=[]
  const ctrl=new AbortController()
  let reads=0
  await watch(['--confirmed'],async()=>{
    reads++
    if(reads===2)throw new ApiError(0,'TRANSPORT','临时断线')
    if(reads===4)await post(first)
    return client.snapshot('watch')
  },ctrl.signal,event=>notices.push(event),async()=>{if(reads===5)ctrl.abort()})
  assert.deepEqual(notices.map(row=>row.status),['started','retry','changed'])
  const after=await app.view()
  const comments=after.data.requirements.find(req=>req.id===initial.id).comments
  assert.deepEqual(notices.flatMap(row=>row.mentions??[]),comments.map(entry=>({id:initial.id,comment:entry.id,time:entry.time})))
  assert.deepEqual(notices[2].items,[])
  assert.equal(after.revision,before+1)
  assert.equal(after.data.runs.length,0)
  assert.equal((await client.snapshot('watch')).data.mentions.length,2)
  await app.act('automation.policy',{id:'default',revision:1,mode:'mixed',paused:true})
  assert.equal((await client.snapshot('watch')).data.mentions,undefined)
  await app.act('agent.ackMention',{id:initial.id,comment:comments[0].id},recipient.headers,403)
})

test('只读轮询 · 独立验证端可收点名，不能订阅研发待办或代签收',async context=>{
  const app=await fixture(context)
  const recipient=await app.grant('复测助手',['verify'])
  const other=await app.grant('同组助手',['verify'])
  const developer=await app.newUser('mention-author','交付研发','dev')
  const version=await app.act('version.create',{name:'1.1',date:'2030-09-01'})
  const req=await app.act('requirement.create',{title:'导出金额',version:version.name,ends:['前端']})
  const task=await app.act('task.create',{req:req.id,revision:req.revision,title:'合计行',end:'前端'})
  const claimed=await app.act('task.claim',ref(task),developer)
  await app.act('task.deliver',{...ref(claimed),code:'change',build:'build-1',evidence:'已核对合计金额'},developer)
  await app.act('automation.policy',{id:'default',revision:0,mode:'mixed'})
  const latest=(await app.view()).data.requirements.find(row=>row.id===req.id)
  const posted=await app.act('requirement.comment',{...ref(latest),body:'@复测助手 请复核已支付金额',mentions:[{id:recipient.agent.id,start:0,end:5}]})
  const comment=posted.comments.at(-1)
  const notice={id:req.id,comment:comment.id,time:comment.time}
  const before=await app.view()
  const client=api(recipient.config)
  const read=()=>client.snapshot('watch')
  assert.deepEqual((await read()).data.mentions,[notice])
  assert.equal((await api(other.config).snapshot('watch')).data.mentions,undefined)
  const events=[]
  const controller=new AbortController()
  const run=args=>watch(args,read,controller.signal,event=>events.push(event),async()=>controller.abort())
  await run([])
  assert.equal(events[0].status,'confirmation_required')
  assert.match(events[0].question,/点名/)
  assert.equal(events[0].mentions,undefined)
  await assert.rejects(run(['--confirmed','--kinds','requirement']),{code:'SCOPE_CHANGED'})
  await run(['--confirmed'])
  assert.equal(events[1].status,'started')
  assert.deepEqual(events[1].scopes,[])
  assert.equal(events[1].baseline,0)
  assert.deepEqual(events[1].mentions,[notice])
  assert.deepEqual((await read()).data.mentions,[notice])
  assert.equal((await app.view()).revision,before.revision)
})

test('只读轮询 · 拒绝无权范围、拼错参数和身份切换',async()=>{
  const user={id:'worker',name:'本端',capabilities:['develop']}
  const snap={user,project:{id:'a'},data:{agents:[user],queue:[],policies:[{}]}}
  const run=opts=>watch(opts,async()=>snap,new AbortController().signal,()=>{},async()=>{snap.project.id='b'})
  for(const argv of [['--confirm'],['--minutes','0'],['--kinds','maintenance']])await assert.rejects(run(argv),{code:'INVALID_INPUT'})
  await assert.rejects(run(['--confirmed','--kinds','bug']),{code:'SCOPE_CHANGED'})
  await assert.rejects(run(['--confirmed']),{code:'SCOPE_CHANGED'})
})
