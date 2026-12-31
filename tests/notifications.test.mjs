import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {normalize,unreadComments} from '../src/work/model.ts'

test('通知 · 同名、改名和旧讨论与服务端使用同一未读口径',()=>{
  const actor={id:'me',name:'张乐'}
  const comments=[{by:'已读'},{by:'旧名',byId:'me'},{by:'张乐',byId:'other'},{by:'张乐'},{by:'李琳'}]
  const [row]=normalize([{comments,reads:{me:1}}],actor)
  assert.equal(row.unread,2)
  assert.deepEqual(unreadComments(row,actor),[comments[2],comments[4]])
})

test('通知 PG · 并发与批量已读不改写项目正文，合并后原操作号不会吞掉新消息',async t=>{
  const app=await fixture(t)
  const other=await app.newUser('reader-qa','已读测试','qa')
  const {user:actor}=await app.view(),{user:peer}=await app.view(other)
  const rows=[]
  for(const title of ['付款审核','退款审核']){
    const row=await app.act('requirement.create',{title})
    rows.push(await app.act('requirement.comment',{...ref(row),body:'请核对'},other))
  }
  const stored=async()=>(await app.db.query('SELECT state_token,state,read_marks FROM df_project WHERE id=$1',[app.project])).rows[0]
  const snapshot=await stored(),op=randomUUID()
  const notices=rows.map(row=>({...ref(row),kind:'discussion',lastCommentId:row.comments[0].id}))
  const read=()=>app.command('requirement.readNotices',{notices},app.pm,200,op)
  const [first]=await Promise.all([read(),app.act('requirement.read',ref(rows[0]),other)])
  const marked=await stored(),both={[actor.id]:1,[peer.id]:1}
  assert.deepEqual(marked.state,snapshot.state)
  assert.equal(marked.state_token,snapshot.state_token)
  assert.deepEqual(marked.read_marks,{[rows[0].id]:both,[rows[1].id]:{[actor.id]:1}})
  assert.deepEqual((await app.view()).data.requirements.find(r=>r.id===rows[0].id).reads,both)
  assert.equal((await app.act('requirement.list',{unread:true})).unread,0)
  await app.act('requirement.comment',{...ref(rows[0]),body:'补充一条'},other)
  const merged=await stored()
  assert.notEqual(merged.state_token,marked.state_token)
  assert.deepEqual(merged.read_marks,{})
  assert.deepEqual(merged.state.requirements.find(r=>r.id===rows[0].id).reads,both)
  assert.deepEqual(await read(),first)
  assert.equal((await app.act('requirement.list',{unread:true})).unread,1)
  await app.command('requirement.readNotices',{notices},app.pm,409)
  assert.deepEqual(await stored(),merged)
})

test('通知 PG · 按快照批量已读，越权、旧消息、旧日期整批拒绝，重试不吞新消息',async t=>{
  const {act,view,command,pm,newUser,grant}=await fixture(t)
  const developer=await newUser('date-owner','排期研发','dev')
  const peer=await newUser('date-peer','协作产品','pm')
  const version=(await act('version.create',{name:'1.2.0',date:'2030-03-01'})).name
  const row=await act('requirement.create',{version,title:'对账清单'})
  const date=await act('requirement.claim',{...ref(row),expectedTestDate:'2030-02-20'},developer)
  const raw=await act('requirement.create',{title:'结算口径'})
  const thread=await act('requirement.comment',{...ref(raw),body:'按实际支付金额汇总'},developer)
  const discussion=entry=>({...ref(entry),kind:'discussion',lastCommentId:entry.comments.at(-1).id})
  const schedule=entry=>({...ref(entry),kind:'testDate',noticeRevision:entry.testDateNotice.revision})
  const type='requirement.readNotices'
  const batch={notices:[discussion(thread),schedule(date)]}
  const initial=await view()
  const actor=initial.user.id
  const other=(await view(peer)).user.id
  await command(type,batch,developer,403)
  await command(type,{notices:[discussion(thread),{kind:'decision',...ref(row)}]},pm,400)
  await command(type,{notices:[discussion(thread),discussion(thread)]},pm,400)
  await command(type,{notices:[discussion(thread),{...schedule(date),noticeRevision:0}]},pm,409)
  await command(type,{notices:[schedule(date),{...discussion(thread),lastCommentId:'other'}]},pm,409)
  await command(type,{notices:[discussion(thread),{...schedule(date),id:'不存在'}]},pm,404)
  assert.equal((await view()).revision,initial.revision)
  const newer=await act('requirement.comment',{...ref(thread),body:'补充退款冲销规则'},developer)
  await command(type,batch,pm,409)
  const changed=await act('requirement.testDate',{...ref(date),expectedTestDate:'2030-02-21'},developer)
  await command(type,{notices:[discussion(newer),schedule(date)]},pm,409)
  assert.equal((await act('requirement.list',{unread:true})).unread,2)
  const fresh={notices:[discussion(newer),schedule(changed)]}
  const agent=await grant('授权研发',['develop'])
  await command(type,fresh,agent.headers,403)
  const operation=randomUUID()
  const saved=await command(type,fresh,pm,200,operation)
  assert.equal(saved.result.count,2)
  const snapshot=await view()
  const stored=snapshot.data.requirements.find(item=>item.id===thread.id)
  assert.equal(stored.reads[actor],2)
  assert.equal(stored.reads[other]??0,0)
  assert.equal(stored.revision,newer.revision)
  const pending=snapshot.data.requirements.find(item=>item.id===date.id).testDateNotice.pending
  assert.ok(!pending.includes(actor)&&pending.includes(other))
  await act('requirement.comment',{...ref(newer),body:'新消息保留'},developer)
  assert.deepEqual((await command(type,fresh,pm,200,operation)).revision,saved.revision)
  assert.equal((await act('requirement.list',{unread:true})).unread,1)
  assert.equal((await act('requirement.list',{unread:true},peer)).unread,3)
})
