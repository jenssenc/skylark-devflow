import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {fixture,ref} from './fixture.mjs'
import {watch} from '../connector/watch.ts'
import {api,ApiError} from '../connector/api.ts'

const env=c=>({DEVFLOW_URL:c.url,DEVFLOW_PROJECT:c.project,DEVFLOW_TOKEN:c.token})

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
    return client.snapshot()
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

test('只读轮询 · 拒绝无权范围、拼错参数和身份切换',async()=>{
  const user={id:'worker',name:'本端',capabilities:['develop']}
  const snap={user,project:{id:'a'},data:{agents:[user],queue:[],policies:[{}]}}
  const run=opts=>watch(opts,async()=>snap,new AbortController().signal,()=>{},async()=>{snap.project.id='b'})
  for(const argv of [['--confirm'],['--minutes','0'],['--kinds','maintenance']])await assert.rejects(run(argv),{code:'INVALID_INPUT'})
  await assert.rejects(run(['--confirmed','--kinds','bug']),{code:'SCOPE_CHANGED'})
  await assert.rejects(run(['--confirmed']),{code:'SCOPE_CHANGED'})
})
