import {testDateNotices} from './testDate.ts'
import {permits,previewExpired,unreadComments,unreadRejections,type Entity,type Person,type Snapshot} from './model.ts'

export function pendingReceipt(decision:Entity,actorId:string){
  const current=(entry:{actorId:string,revision:number})=>entry.actorId===actorId&&entry.revision===decision.revision
  return decision.state==='已解决'&&!decision.supersededBy&&decision.notices?.some(current)&&!decision.receipts?.some(current)
}

export function projectInbox(data:Snapshot,user:Person){
  const threads=data.requirements.filter(row=>row.unread>0).map(req=>({req,comments:unreadComments(req,user)}))
  const unread=threads.reduce((sum,thread)=>sum+thread.comments.length,0)
  const bodies=(data.bodyNotices??[]).filter(n=>n.recipientId===user.id&&!n.readAt)
  const mentions=threads.reduce((sum,thread)=>sum+thread.comments.filter(comment=>comment.mentions?.length).length,bodies.length)
  const rejections=unreadRejections(data.requirements,user.id)
  const decisions=data.decisions.filter(decision=>pendingReceipt(decision,user.id)||
    decision.state==='待决策'&&permits(user,'discuss')&&decision.supplement?.actorId===user.id)
  const dates=testDateNotices(data.requirements,user)
  const tasks=(data.taskNotices??[]).filter(n=>n.recipientId===user.id&&(n.label!=='请求协助'||permits(user,'discuss')))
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
