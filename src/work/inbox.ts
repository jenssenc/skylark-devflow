import {testDateNotices} from '../wh/testDate.ts'
import {permits,unreadComments,unreadRejections,type Entity,type Person,type Snapshot} from './model.ts'

export function pendingReceipt(decision:Entity,actorId:string){
  const current=(entry:{actorId:string,revision:number})=>entry.actorId===actorId&&entry.revision===decision.revision
  return decision.state==='已解决'&&!decision.supersededBy&&decision.notices?.some(current)&&!decision.receipts?.some(current)
}

export function projectInbox(data:Snapshot,user:Person){
  const threads=data.requirements.filter(row=>row.unread>0).map(req=>({req,comments:unreadComments(req,user)}))
  const unread=threads.reduce((sum,thread)=>sum+thread.comments.length,0)
  const mentions=threads.reduce((sum,thread)=>sum+thread.comments.filter(comment=>comment.mentions?.length).length,0)
  const rejections=unreadRejections(data.requirements,user.id)
  const decisions=data.decisions.filter(decision=>pendingReceipt(decision,user.id)||
    decision.state==='待决策'&&permits(user,'discuss')&&decision.supplement?.actorId===user.id)
  const dates=testDateNotices(data.requirements,user)
  return {threads,unread,mentions,rejections,decisions,dates,total:unread+rejections.length+decisions.length+dates.length}
}

export type InboxEntry={key:string;row:string} & (
  {kind:'mention'|'discussion';requirement:string;comment:string}|
  {kind:'date'|'reject'|'decision'|'supplement'}
)

// Both channels use the same personal inbox. No activity feed, names or
// message text leave this selector. A revision matters for repeat notices.
export function inboxEntries(inbox:ReturnType<typeof projectInbox>){
  const entries=new Map<string,InboxEntry>()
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
