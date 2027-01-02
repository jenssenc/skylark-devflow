import type {BodyNotice,TaskNotice} from '../types.ts'
import {testDateNotices} from './testDate.ts'
import {closed,permits,previewExpired,scheduled,unreadComments,unreadRejections,type Entity,type Person,type Requirement,type Snapshot,type Task} from './model.ts'

export function pendingReceipt(decision:Entity,actorId:string){
  const current=(entry:{actorId:string,revision:number})=>entry.actorId===actorId&&entry.revision===decision.revision
  return decision.state==='已解决'&&!decision.supersededBy&&decision.notices?.some(current)&&!decision.receipts?.some(current)
}

export function bodyNoticeActive(
  notice:Pick<BodyNotice,'kind'|'workId'>,
  reqs:ReadonlyMap<string,Requirement>,
  bugs:ReadonlyMap<string,Entity>,
){
  if(notice.kind==='bug'){
    const bug=bugs.get(notice.workId)
    return !!bug&&!['已关闭','已撤销'].includes(bug.state)
  }
  const req=reqs.get(notice.workId)
  return !!req&&!closed(req)&&req.state!=='已否决'
}

function taskNoticeActive(
  notice:TaskNotice,
  user:Person,
  reqs:ReadonlyMap<string,Requirement>,
  tasks:ReadonlyMap<string,{req:Requirement,task:Task}>,
){
  if(notice.recipientId!==user.id)return false
  const child=tasks.get(notice.workId)
  const req=child?.req??reqs.get(notice.workId)
  const task=child?.task
  if(!req||!scheduled(req)||closed(req))return false
  if(notice.label==='请求协助'){
    if(!permits(user,'discuss'))return false
    if(task){
      const request=notice.requestId?task.assists?.find(a=>a.id===notice.requestId):task.assists?.at(-1)
      return task.state==='待协助'&&task.helper===user.name&&!request?.resolvedAt
    }
    const request=notice.requestId?req.assistance?.find(a=>a.id===notice.requestId):req.assistance?.at(-1)
    return !!req.hold?.assistanceId&&(!notice.requestId||req.hold.assistanceId===notice.requestId)&&!request?.resolvedAt&&request?.recipientId===user.id
  }
  if(notice.label==='子任务指派'){
    return !!task&&task.owner===user.name&&['待领取','进行中','待返工'].includes(task.resumeState??task.state)
  }
  if(notice.label==='子任务已交回'){
    return !!task&&!task.owner&&(task.resumeState??task.state)==='待领取'
  }
  if(notice.label==='协助已回复'||notice.label==='无法协助'){
    return task?!['待联调','待测试','已完成'].includes(task.state):!['联调中','待测试','已验收','已上线'].includes(req.stage)
  }
  if(notice.label==='指派已撤回'||notice.label==='协助已撤回'){
    return !task||task.state!=='已完成'
  }
  return true
}

export function projectInbox(data:Snapshot,user:Person){
  const reqs=new Map(data.requirements.map(req=>[req.id,req]))
  const tasksById=new Map<string,{req:Requirement,task:Task}>()
  for(const req of data.requirements)for(const task of req.tasks)tasksById.set(task.id,{req,task})
  const bugsById=new Map((data.bugs??[]).map(bug=>[bug.id,bug]))
  const threads=data.requirements.filter(row=>row.unread>0).map(req=>({req,comments:unreadComments(req,user)}))
  const unread=threads.reduce((sum,thread)=>sum+thread.comments.length,0)
  const bodies=(data.bodyNotices??[]).filter(n=>n.recipientId===user.id&&!n.readAt&&bodyNoticeActive(n,reqs,bugsById))
  const mentions=threads.reduce((sum,thread)=>sum+thread.comments.filter(comment=>comment.mentions?.length).length,bodies.length)
  const rejections=unreadRejections(data.requirements,user.id)
  const decisions=data.decisions.filter(decision=>{
    const req=reqs.get(decision.req)
    if(!req||!scheduled(req)||closed(req))return false
    if(pendingReceipt(decision,user.id)){
      const ids:string[]=decision.tasks??[]
      if(ids.length>0&&ids.every(id=>tasksById.get(id)?.task.state==='已完成'))return false
      return true
    }
    return decision.state==='待决策'&&permits(user,'discuss')&&decision.supplement?.actorId===user.id
  })
  const dates=testDateNotices(data.requirements,user)
  const tasks=(data.taskNotices??[]).filter(n=>taskNoticeActive(n,user,reqs,tasksById))
  for(const req of data.requirements){
    const summary=req.executionSummary,notice=summary?.previewNotice
    if(notice&&summary?.verified&&summary.preview&&!previewExpired(summary))
      tasks.push({...notice,workId:req.id,recipientId:user.id,label:'可体验',by:''})
  }
  return {threads,unread,mentions,bodies,rejections,decisions,dates,tasks,total:unread+bodies.length+rejections.length+decisions.length+dates.length+tasks.length}
}

export type InboxEntry={key:string;row:string} & (
  {kind:'mention'|'discussion';requirement:string;comment:string}|
  {kind:'mention'|'date'|'reject'|'decision'|'supplement'|'task'}
)

// Both channels use the same personal inbox. No activity feed, names or
// message text leave this selector. A revision matters for repeat notices.
export function inboxEntries(inbox:ReturnType<typeof projectInbox>){
  const entries=new Map<string,InboxEntry>()
  for(const n of inbox.bodies??[]){
    const key='body/'+n.id
    entries.set(key,{key,row:key,kind:'mention'})
  }
  for(const n of inbox.tasks??[]){
    const key='task/'+n.id
    entries.set(key,{key,row:key,kind:'task'})
  }
  for(const {req,notice} of inbox.dates){
    const row='date/'+req.id,key=row+'/'+notice.revision
    entries.set(key,{key,row,kind:'date'})
  }
  for(const {req,notice} of inbox.rejections){
    const key='reject/'+req.id+'/'+notice.revision
    entries.set(key,{key,row:key,kind:'reject'})
  }
  for(const decision of inbox.decisions){
    const row='decision/'+decision.id,key=row+'/'+decision.revision
    entries.set(key,{key,row,kind:decision.supplement?'supplement':'decision'})
  }
  for(const {req,comments} of inbox.threads)for(const comment of comments){
    const row='discussion/'+req.id,key=row+'/'+comment.id
    entries.set(key,{key,row,kind:comment.mentions?.length?'mention':'discussion',requirement:req.id,comment:comment.id})
  }
  return entries
}
