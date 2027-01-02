import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {normalize,unreadComments} from '../src/work/model.ts'
import {projectInbox} from '../src/work/inbox.ts'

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

test('通知 PG · 实际处理、提测、验收、上线、关单与历史脏数据自动同步清理通知中心',async t=>{
  const {act,view,pm,newUser,db,project}=await fixture(t)
  const dev=await newUser('sync-dev','联动研发','dev')
  const dev2=await newUser('sync-dev2','接手研发','dev')
  const qa=await newUser('sync-qa','联动测试','qa')
  const peerPm=await newUser('sync-pm2','协作产品','pm')
  const inboxOf=async headers=>{
    const {data,user}=await view(headers)
    return projectInbox({...data,requirements:normalize(data.requirements,user)},user)
  }
  const pmUser=(await view(pm)).user
  const devUser=(await view(dev)).user
  const qaUser=(await view(qa)).user
  const version=(await act('version.create',{name:'1.9.0',date:'2030-06-01',note:'核对变更与回退方案',signers:[pmUser.name]})).name

  // 1) 正文 @提及 + 提测日期通知：评论不误清；本人操作清本人；整单提测清全员
  const req=await act('requirement.create',{
    version,title:'联动提醒需求',criteria:['状态同步'],
    desc:`@${pmUser.name} 请核对排期与提测时间`,
    bodyMarks:{mentions:[{id:pmUser.id,start:0,end:pmUser.name.length+1}]},
  },dev2).catch(async()=>act('requirement.create',{
    version,title:'联动提醒需求',criteria:['状态同步'],
    desc:`@${pmUser.name} 请核对排期与提测时间`,
    bodyMarks:{mentions:[{id:pmUser.id,start:0,end:pmUser.name.length+1}]},
  },peerPm))
  assert.equal((await inboxOf(pm)).bodies.length,1)
  const claimed=await act('requirement.claim',{...ref(req),expectedTestDate:'2030-05-20'},dev)
  assert.equal((await inboxOf(pm)).dates.length,1)
  assert.equal((await inboxOf(peerPm)).dates.length,1)

  // 仅发表评论不会误清提测日期或正文 @ 提及
  const commented=await act('requirement.comment',{...ref(claimed),body:'先记一条讨论'},pm)
  assert.equal((await inboxOf(pm)).dates.length,1)
  assert.equal((await inboxOf(pm)).bodies.length,1)

  // PM 直接编辑需求：清理本人提测日期与正文 @，不影响其他 PM 的提测通知
  const edited=await act('requirement.edit',{...ref(commented),tag:'核心'},pm)
  assert.equal((await inboxOf(pm)).dates.length,0)
  assert.equal((await inboxOf(pm)).bodies.length,0)
  assert.equal((await inboxOf(peerPm)).dates.length,1)

  // 子任务指派 -> 主动交回 -> 他人领取：清理「子任务已交回」
  const task=await act('task.create',{req:edited.id,revision:edited.revision,title:'后端接口',end:'后端',owner:dev2.name??'接手研发'},dev)
  assert.equal((await inboxOf(dev2)).tasks.some(n=>n.label==='子任务指派'),true)
  const handed=await act('task.handoff',{...ref(task),checked:true,reason:'转交',summary:'已梳理',next:'继续开发'},dev2)
  assert.equal((await inboxOf(dev)).tasks.some(n=>n.label==='子任务已交回'),true)
  const reclaimed=await act('task.claim',ref(handed),dev)
  assert.equal((await inboxOf(dev)).tasks.some(n=>n.label==='子任务已交回'),false)

  // 交付并联调提测 -> 整单提测自动清理所有 PM 的提测日期通知
  const delivered=await act('task.deliver',{...ref(reclaimed),code:'abc1234',build:'b-1',evidence:'已自测'},dev)
  const integrated=await act('task.integrate',ref(delivered),dev)
  assert.equal((await inboxOf(peerPm)).dates.length,0)

  // 验证通过 + 产品验收 + 登记上线 -> 清理验收与上线后的所有遗留通知
  await act('task.verify',{...ref(integrated),pass:true,evidence:'验证通过'},qa)
  const curReq=async()=>(await view(pm)).data.requirements.find(r=>r.id===req.id)
  const accepted=await act('requirement.accept',{...ref(await curReq()),evidence:'验收通过'},pm)
  assert.equal(accepted.stage,'已验收')
  const ver=(await view(pm)).data.versions.find(v=>v.name===version)
  const confirmed=await act('version.confirm',{id:ver.id,revision:ver.revision,noteRevision:ver.noteRevision},pm)
  const check=await act('version.check',{id:confirmed.id},pm)
  await act('version.release',{id:confirmed.id,revision:confirmed.revision,build:'rel-1.9.0',scopeRevision:check.scopeRevision,rollbackChecked:true,published:true},pm)

  // 2) 模拟存量数据库里已上线需求残留的旧 testDateNotice / taskNotices / bodyNotices / 未签收决定
  const rowState=(await db.query('SELECT state FROM df_project WHERE id=$1',[project])).rows[0].state
  const released=rowState.requirements.find(r=>r.id===req.id)
  released.testDateNotice={by:'联动研发',byId:devUser.id,time:'2030-05-19T08:00:00Z',revision:released.revision,from:'',to:'2030-05-20',pending:[pmUser.id]}
  rowState.taskNotices=[{id:randomUUID(),workId:task.id,recipientId:pmUser.id,label:'子任务已交回',by:'联动研发',time:'2030-05-19T08:00:00Z'}]
  rowState.bodyNotices=[...(rowState.bodyNotices??[]),{id:randomUUID(),kind:'requirement',workId:req.id,recipientId:pmUser.id,by:'联动研发',byId:devUser.id,time:'2030-05-19T08:00:00Z'}]
  rowState.decisions=[...(rowState.decisions??[]),{
    id:'D-LEGACY',req:req.id,tasks:[task.id],title:'旧决定',options:['A','B'],state:'已解决',revision:2,
    scopeRevision:released.scopeRevision,reqRevision:released.revision,by:'联动研发',byId:devUser.id,time:'2030-05-19T08:00:00Z',
    answer:'A',resolvedBy:pmUser.name,resolvedAt:'2030-05-19T09:00:00Z',
    notices:[{actorId:pmUser.id,name:pmUser.name,kind:'human',time:'2030-05-19T09:00:00Z',revision:2}],
  }]
  await db.query('UPDATE df_project SET state=$2 WHERE id=$1',[project,rowState])
  const afterLegacy=await inboxOf(pm)
  assert.equal(afterLegacy.dates.length,0,'已上线需求的存量提测通知不应再出现在收件箱')
  assert.equal(afterLegacy.tasks.length,0,'已上线需求的存量任务通知不应再出现在收件箱')
  assert.equal(afterLegacy.bodies.length,0,'已上线需求的存量正文 @ 不应再出现在收件箱')
  assert.equal(afterLegacy.decisions.length,0,'已上线需求的存量待确认决定不应再出现在收件箱')
  assert.equal((await view(pm)).data.requirements.find(r=>r.id===req.id).testDateNotice,undefined,'服务端视角同步隐藏已上线需求的旧提测通知')

  // 3) Bug 正文 @ 提及：领取/关闭自动消除
  const bug=await act('bug.create',{
    title:'导出异常',desc:`@${devUser.name} @${qaUser.name} 请排查导出`,expect:'正常导出',
    bodyMarks:{mentions:[
      {id:devUser.id,start:0,end:devUser.name.length+1},
      {id:qaUser.id,start:devUser.name.length+2,end:devUser.name.length+2+qaUser.name.length+1},
    ]},
  },pm)
  assert.equal((await inboxOf(dev)).bodies.length,1)
  assert.equal((await inboxOf(qa)).bodies.length,1)
  const claimedBug=await act('bug.claim',ref(bug),dev)
  assert.equal((await inboxOf(dev)).bodies.length,0,'领取 Bug 后本人正文 @ 自动消除')
  assert.equal((await inboxOf(qa)).bodies.length,1,'其他成员的正文 @ 在关单前保留')
  const fixedBug=await act('bug.fix',{...ref(claimedBug),fix:'已修复'},dev)
  await act('bug.retest',{...ref(fixedBug),pass:true,verdict:'复测通过'},pm)
  assert.equal((await inboxOf(qa)).bodies.length,0,'Bug 关闭后遗留正文 @ 自动消除')
})
