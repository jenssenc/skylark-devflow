import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {normalize} from '../src/work/model.ts'
import {projectInbox} from '../src/work/inbox.ts'

test('点名 · 按账号收件，重复提及只计一次，拒绝伪造、错位、越界、串项目及发给自己',async context=>{
  const app=await fixture(context)
  const reader=await app.newUser('mention-dev','陈扬','dev')
  const observer=await app.newUser('mention-other','宋平','qa')
  const {user}=await app.view(reader)
  const row=await app.act('requirement.create',{title:'按日期查询订单'})
  const first={id:user.id,start:0,end:3}
  const send={...ref(row),body:'@陈扬 明天核对 @陈扬',mentions:[first,{...first,start:9,end:12}]}
  const previous=await app.view()
  for(const [mentions,status] of [
    [[{...first,id:previous.user.id}],409],[[{...first,id:randomUUID()}],409],
    [[{...first,end:4}],400],[[{...first,readAt:new Date().toISOString()}],400],
    [[{...first,start:-1}],400],[[first,first],400],[Array(33).fill(first),400],['陈扬',400]
  ])await app.act('requirement.comment',{...send,mentions},app.pm,status)
  assert.equal((await app.view()).revision,previous.revision)
  const operation=randomUUID()
  const result=await app.command('requirement.comment',send,app.pm,200,operation)
  assert.deepEqual(await app.command('requirement.comment',send,app.pm,200,operation),result)
  async function count(headers,expected){
    const {data,user}=await app.view(headers)
    const inbox=projectInbox({...data,requirements:normalize(data.requirements,user)},user)
    assert.equal(inbox.total,expected)
    assert.equal((await app.act('requirement.list',{},headers)).unread,expected)
  }
  await count(reader,1);await count(observer,0);await count(app.pm,0)
  await app.act('requirement.read',ref(result.result),reader)
  await count(reader,0)
  await app.act('requirement.comment',{...ref(result.result),body:'邮件 team@example.com，普通讨论'})
  await count(reader,1);await count(observer,1);await count(app.pm,0)
})
