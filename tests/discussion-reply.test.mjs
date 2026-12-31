import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {api} from '../connector/api.ts'
import {callTool} from '../connector/tools.ts'
import {discussionContent,sentMentions} from '../src/work/discussionThread.ts'

const details=(actor,id)=>callTool(api(actor.config),'get_work',{kind:'requirement',id})
const inbox=actor=>callTool(api(actor.config),'get_inbox',{})
const mark=(member,start=0)=>({id:member.id,start,end:start+member.name.length+1})

test('回复 · 服务端按原讨论和被点名的账号核对，跨需求、冒名和未点名均不写入',async t=>{
  const app=await fixture(t)
  const dev=await app.newUser('reply-dev','唐果','dev')
  const {user}=await app.view(dev)
  const other=await app.newUser('reply-peer','叶俊','qa')
  const peer=(await app.view(other)).user
  const ask=async title=>{
    const req=await app.act('requirement.create',{title})
    return app.act('requirement.comment',{...ref(req),body:'是否沿用原表头？'},dev)
  }
  const a=await ask('订单汇总'),b=await ask('其他需求')
  const replyTo=a.comments[0].id
  const send={...ref(a),body:'@唐果 沿用原表头',mentions:[mark(user)],replyTo}
  const before=await app.view()
  for(const patch of [{replyTo:b.comments[0].id},{replyTo:randomUUID()},{replyTo:42},{replyTo:''},
    {body:'@叶俊 发给不同的成员',mentions:[mark(peer)]},{mentions:[]}]){
    const rejected=await app.command('requirement.comment',{...send,...patch},app.pm,400)
    assert.equal(rejected.code,'INVALID_INPUT')
  }
  assert.equal((await app.view()).revision,before.revision)
  const op=randomUUID()
  const saved=await app.command('requirement.comment',send,app.pm,200,op)
  assert.deepEqual(await app.command('requirement.comment',send,app.pm,200,op),saved)
  assert.equal(saved.result.comments.length,2)
  assert.equal(saved.result.comments[1].replyTo,replyTo)
  assert.equal(saved.result.reads[user.id],undefined)
})

test('回复 · 真人可继续追问，其他 Agent 收不到原消息编号，回复、签收与领取分离',async t=>{
  const app=await fixture(t)
  const author=await app.grant('开发伙伴',['request'])
  const peer=await app.grant('旁听端',['read'])
  const version=await app.act('version.create',{name:'1.1',date:'2030-07-27'})
  const req=await app.act('requirement.create',{title:'通知顺序',version:version.name,ends:['前端']})
  await app.act('automation.policy',{id:'default',mode:'mixed',revision:0})
  const message=await callTool(api(author.config),'comment_requirement',{operationId:randomUUID(),payload:{
    ...ref(req),body:'只给提出人的问题',notify:[req.authorId],
  }})
  const original=message.result.comment
  assert.ok(original)
  const query={kind:'requirement',id:req.id,sentComment:original}
  const receipt=async()=> (await callTool(api(author.config),'get_work',query)).mentionReceipt
  assert.deepEqual(await receipt(),{comment:original,states:['pending']})
  await assert.rejects(callTool(api(peer.config),'get_work',query),{status:404})
  await assert.rejects(callTool(api(author.config),'get_work',{...query,kind:'task'}),{status:400})
  await assert.rejects(callTool(api(author.config),'get_work',{...query,sentComment:randomUUID()}),{status:404})
  const row=(await app.view()).data.requirements.find(r=>r.id===req.id)
  await app.act('requirement.read',ref(row))
  assert.deepEqual(await receipt(),{comment:original,states:['read']})
  const result=await app.act('requirement.comment',{...ref(row),replyTo:original,body:'@开发伙伴 @旁听端 空列表也保留吗？',
    mentions:[mark(author.agent),mark(peer.agent,6)]})
  const reply=result.comments.at(-1)
  assert.equal(reply.replyTo,original)
  const notice=(await details(author,req.id)).mentions[0]
  assert.deepEqual(await receipt(),{comment:original,states:['replied']})
  assert.equal(notice.replyTo,original)
  assert.equal(notice.canReply,true)
  const visible=(await details(peer,req.id)).mentions[0]
  assert.equal(visible.comment,reply.id)
  assert.equal(visible.replyTo,undefined)
  assert.ok(!JSON.stringify(visible).includes('只给提出人'))
  assert.deepEqual(Object.keys((await inbox(author)).mentions[0]).sort(),['comment','id','time'])
  const input={...ref(result),comment:reply.id,body:'## 处理结果\n空列表也保留',operationId:randomUUID()}
  const saved=await callTool(api(author.config),'reply_mention',input)
  assert.deepEqual(await callTool(api(author.config),'reply_mention',input),saved)
  assert.deepEqual((await inbox(author)).mentions,[])
  assert.equal((await inbox(peer)).mentions.length,1)
  const {data}=await app.view()
  const final=data.requirements.find(r=>r.id===req.id)
  assert.equal(final.comments.length,3)
  assert.equal(final.comments.at(-1).replyTo,reply.id)
  assert.ok(final.comments.at(-1).body.includes('\n\n## 处理结果'))
  assert.ok(final.comments[1].mentions[0].readAt)
  assert.ok(!final.comments[1].mentions[1].readAt)
  assert.equal(data.runs.length,0)
  const paused=await app.act('automation.policy',{...ref(data.policies[0]),mode:'mixed',paused:true})
  await assert.rejects(receipt(),{status:404})
  await app.act('automation.policy',{...ref(paused),mode:'mixed',paused:false,capabilities:['read']})
  await assert.rejects(receipt(),{status:404})
})

test('回复 · 跨行 Markdown 与带表情的引用保留原顺序，正文已点名时不再前置',()=>{
  const author={id:'agent',name:'灰雀'}
  const text='  ## 第一条\n🚰 参见 #PM-8 @陈园。 '
  const ref=text.indexOf('#PM-8'),at=text.indexOf('@陈园')
  const draft={text,mentions:[{kind:'channel',id:'PM-8',start:ref,end:ref+5},{kind:'person',id:'dev',start:at,end:at+3}]}
  const {body,mentions,references}=discussionContent(draft,author)
  assert.ok(body.startsWith('@灰雀\n\n## 第一条'))
  assert.deepEqual(mentions.map(m=>body.slice(m.start,m.end)),['@灰雀','@陈园'])
  assert.deepEqual(references.map(m=>body.slice(m.start,m.end)),['#PM-8'])
  const same=discussionContent(draft,{id:'dev',name:'陈园'})
  assert.equal(same.mentions.length,1)
  assert.equal(same.body,text.trim())
})

test('发件 · 只显示本人按账号点名的提醒，重复提及只计一次，失效不覆盖历史回信',()=>{
  const members=new Map([['dev',{name:'改名后',kind:'human'}],['agent',{name:'核对端',kind:'agent'}]])
  const item={byId:'me',by:'林悦',body:'@开发 @开发 @核对端 @旧账号',time:'2026-12-27T01:00:00Z',id:'a',mentions:[
    {id:'dev',start:0,end:3},{id:'dev',start:4,end:7},{id:'agent',start:8,end:12},{id:'old',start:13,end:17},
  ]}
  const req={id:'PM-1',comments:[item,{...item,id:'b',byId:'other'},{...item,id:'c',byId:undefined},
    {id:'d',byId:'old',replyTo:'a'}],reads:{dev:1}}
  const result=sentMentions([req],'me',members)
  assert.equal(result.length,1)
  assert.deepEqual(result[0].targets.map(t=>[t.name,t.state]),[['改名后','已读'],['核对端','未签收'],['旧账号','已回复']])
  assert.equal(result[0].waiting.length,1)
  item.mentions[2].readAt='2026-12-27T01:03:00Z'
  assert.equal(sentMentions([req],'me',members)[0].waiting.length,0)
})
