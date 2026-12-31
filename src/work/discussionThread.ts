import type {MentionValue} from '@arc/mention-input/mention-input'
import {mentionOutcome,mentionSeparator} from '../types.ts'
import type {Person,Requirement} from './model'

export type Comment=Requirement['comments'][number]
export type ReadingPosition={anchor:string,through:number}

// A match after the first unread comment is a jump, not a receipt for the
// intervening messages. Pin the read boundary to the snapshot at the click.
export function discussionPosition(req:Requirement,firstUnread?:string,match?:string){
  return {id:req.id,anchor:match||firstUnread||req.comments.at(-1)?.id||'',
    through:match&&firstUnread&&match!==firstUnread?0:req.comments.length}
}

export type DiscussionPost={operationId:string,payload:Record<string,unknown>,state:'sending'|'unknown'|'missing'}
export type DiscussionDraft=MentionValue & {replyTo?:string,post?:DiscussionPost}

// Keep the reply separate from editable Markdown. Changing or canceling the
// recipient never alters the draft, its uploads or its reference positions.
export function discussionContent(draft:DiscussionDraft,author?:Person){
  const text=draft.text.trim()
  const people=draft.mentions.filter(mark=>mark.kind==='person')
  const auto=author&&!people.some(mark=>mark.id===author.id)?author:undefined
  const prefix=auto?'@'+auto.name+mentionSeparator(text):''
  const offset=prefix.length-(draft.text.length-draft.text.trimStart().length)
  const range=({id,start,end}:MentionValue['mentions'][number])=>({id,start:start+offset,end:end+offset})
  const mentions=people.map(range)
  if(auto)mentions.unshift({id:auto.id,start:0,end:auto.name.length+1})
  const references=draft.mentions.filter(mark=>mark.kind==='channel').map(range)
  return {body:prefix+text,mentions,references}
}

export function discussionIndex(comments:Comment[]){
  const byId=new Map<string,Comment>(),replies=new Map<string,Map<string,Comment>>()
  for(const comment of comments){
    byId.set(comment.id,comment)
    if(!comment.replyTo||!comment.byId)continue
    const authors=replies.get(comment.replyTo)??new Map<string,Comment>()
    authors.set(comment.byId,comment)
    replies.set(comment.replyTo,authors)
  }
  return {byId,replies}
}

// Human read positions, Agent acknowledgements and actual replies are
// separate facts. A live connection alone says nothing about any message.
export function mentionStatus(comment:Comment,index:number,reads:Requirement['reads'],
  members:Map<string,Person>,replies?:Map<string,Comment>){
  const seen=new Set<string>()
  return (comment.mentions??[]).flatMap(({id,start,end,readAt})=>{
    if(seen.has(id))return []
    seen.add(id)
    const member=members.get(id),reply=replies?.get(id)
    const name=member?.name||comment.body.slice(start+1,end)
    const value=mentionOutcome(!!reply,readAt,reads?.[id],index)
    const state=value==='pending'?(!member?'已失效':member.kind==='agent'?'未签收':'未读'):
      {replied:'已回复',acknowledged:'已签收',read:'已读'}[value]
    return [{id,name,state,time:reply?.time??readAt,reply,pending:value==='pending'&&!!member}]
  })
}

// One row per message even when someone is mentioned twice. Only index a
// thread after finding an outgoing reminder belonging to this exact account.
export function sentMentions(requirements:Requirement[],userId:string,people:Map<string,Person>){
  const sent=[]
  for(const req of requirements){
    let index:ReturnType<typeof discussionIndex>|undefined
    for(const [position,comment] of req.comments.entries()){
      if(comment.byId!==userId||!comment.mentions?.length)continue
      index??=discussionIndex(req.comments)
      const targets=mentionStatus(comment,position,req.reads,people,index.replies.get(comment.id))
      const waiting=targets.filter(target=>target.pending)
      sent.push({req,comment,targets,waiting})
    }
  }
  return sent.sort((left,right)=>right.comment.time.localeCompare(left.comment.time))
}
