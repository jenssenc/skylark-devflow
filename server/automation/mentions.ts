import {fail,type Actor,type Context} from '../core.ts'
import {authorize} from '../permissions.ts'
import {agentCommands,discussionCapabilities,discussionMentions} from './contract.ts'
import {permits,policyForWork} from './limits.ts'
import {activeAgent,candidatesFor,inScope,objects,rights,type Candidate,type Row,type Work} from './queue.ts'
import type {Requirement} from '../work/model.ts'
import {mentionOutcome,mentionSeparator} from '../../src/types.ts'

function mentionScope(ctx:Context,queue?:Candidate[]){
  const {rules,capabilities}=rights(ctx)
  const resolve=policyForWork(ctx,rules)
  const parents=queue&&new Set(queue.filter(entry=>!entry.rules.paused&&entry.req).map(entry=>entry.req!.id))
  return (req:Row)=>{
    const work:Work={kind:'requirement',item:req,req}
    const effective=resolve(work)
    if(effective.paused||!inScope(work,effective))return false
    const has=(capability:typeof capabilities[number])=>capabilities.includes(capability)&&permits(effective,ctx.actor.id,capability)
    if(has('request')||has('schedule')||has('accept'))return true
    if(req.state==='已排期'&&req.version&&!['已验收','已上线'].includes(req.stage)&&(has('read')||has('report')))return true
    if(parents)return parents.has(req.id)
    const related=objects({...ctx,data:{...ctx.data,requirements:[req],bugs:ctx.data.bugs.filter(issue=>issue.req===req.id),maintenance:[]}})
    return candidatesFor(ctx,related).some(entry=>!entry.rules.paused)
  }
}

function eligible(ctx:Context,req:Row,member:Actor){
  if(member.id===ctx.actor.id||member.disabled||member.example)return false
  if(member.kind==='human')return true
  const grant=activeAgent(ctx,member.id)
  return !!grant && mentionScope({...ctx,actor:{...member,capabilities:grant.capabilities,expiresAt:grant.expiresAt}})(req)
}

export function mentionTargets(ctx:Context,id:unknown){
  if(ctx.actor.kind!=='human')fail(403,'仅限项目成员选择提醒对象','FORBIDDEN')
  authorize(ctx.actor,'discussion.targets',{id},ctx.data)
  const req=ctx.data.requirements.find(row=>row.id===id)
  if(!req)fail(404,'未找到需求','NOT_FOUND')
  return ctx.data.members.filter(member=>eligible(ctx,req,member)).map(member=>member.id)
}

export function agentTargets(ctx:Context,req:Row,name?:string){
  const involved=new Set([req.authorId,...req.comments.filter((entry:Row)=>entry.mentions?.some((target:Row)=>target.id===ctx.actor.id)).map((entry:Row)=>entry.byId)])
  return ctx.data.members.filter(member=>{
    if(name?member.name!==name:member.kind!=='agent'&&!involved.has(member.id)&&member.name!==req.owner)return false
    return eligible(ctx,req,member)
  }).map(({id,name,kind})=>({id,name,kind}))
}

export function addressedComment(ctx:Context,req:Row,input:Row){
  if(!input.notify)return input
  if(input.mentions!==undefined)fail(400,'notify 与 mentions 只能使用一种','INVALID_INPUT')
  let prefix=''
  const mentions=[...new Set<string>(input.notify)].map(id=>{
    const member=ctx.data.members.find(person=>person.id===id)
    if(!member)fail(409,'提醒对象已失效或不在本需求授权范围','MENTION_UNAVAILABLE')
    const start=prefix.length
    prefix+='@'+member.name+' '
    return {id,start,end:prefix.length-1}
  })
  return {id:input.id,revision:input.revision,body:prefix.trimEnd()+mentionSeparator(input.body)+input.body,mentions}
}

export function canReply(ctx:Context,req:Row){
  const {capabilities}=rights(ctx)
  const allowed=discussionCapabilities.filter(cap=>capabilities.includes(cap))
  return allowed.length>0&&mentionScope({...ctx,actor:{...ctx.actor,capabilities:allowed}})(req)
}

// An outgoing receipt never includes the discussion or recipient directory.
// Match the original unique recipient order, even after a rename or role change.
export function sentMentionReceipt(ctx:Context,id:string,comment:string){
  const req=ctx.data.requirements.find(row=>row.id===id) as Requirement|undefined
  if(!req||ctx.actor.kind!=='agent'||!canReply(ctx,req))return null
  const index=req.comments.findIndex(entry=>entry.id===comment&&entry.byId===ctx.actor.id)
  const targets=req.comments[index]?.mentions
  if(!targets?.length)return null
  const replies=new Set<string>()
  for(let i=index+1;i<req.comments.length;i++){
    const entry=req.comments[i]
    if(entry.replyTo===comment)replies.add(entry.byId)
  }
  const unique=new Map(targets.map(target=>[target.id,target.readAt]))
  const states=Array.from(unique,([target,at])=>mentionOutcome(replies.has(target),at,req.reads?.[target],index))
  return {item:{id,revision:req.revision},mentionReceipt:{comment,states}}
}

// Only an explicit human follow-up may reopen a reply. An old or missing
// author never turns an automated answer into a new invitation to reply.
function humanFollowUp(ctx:Context,comment:Row){
  return ctx.data.members.some(member=>member.id===comment.byId&&member.kind==='human'&&!member.disabled&&!member.example)
}

export function replyToMention(ctx:Context,input:Row){
  const req=ctx.data.requirements.find(row=>row.id===input.id)
  const original=req?.comments.find((entry:Row)=>entry.id===input.comment)
  const targets=original?.mentions?.filter((target:Row)=>target.id===ctx.actor.id)
  if(!req||!targets?.length||!canReply(ctx,req))fail(403,'此提醒不在当前回复授权范围','FORBIDDEN')
  if(original.replyTo&&!humanFollowUp(ctx,original))fail(409,'这是回复消息，请查阅并签收，不再自动回信','REPLY_TO_REPLY')
  if(targets.every((target:Row)=>target.readAt))fail(409,'这条提醒已经处理','MENTION_HANDLED')
  const payload=addressedComment(ctx,req,{...input,notify:[original.byId]})
  return {payload:{...payload,replyTo:original.id},targets}
}

export function commentMentions(ctx:Context,req:Requirement,body:string,input:unknown){
  if(input===undefined)return {}
  const parsed=discussionMentions.safeParse(input)
  if(!parsed.success)fail(400,'请从候选列表选择成员或 Agent，每条最多提及 32 次','INVALID_INPUT')
  if(!parsed.data.length)return {}
  const checked=new Map<string,string>()
  let previous=0
  for(const {id,start,end} of parsed.data){
    let name=checked.get(id)
    if(!name){
      const member=ctx.data.members.find(person=>person.id===id)
      if(!member||!eligible(ctx,req,member))fail(409,'提醒对象已失效或不在本需求授权范围，请移除后重新选择','MENTION_UNAVAILABLE')
      name=member.name
      checked.set(id,name)
    }
    if(start<previous||end>body.length||body.slice(start,end)!=='@'+name)fail(400,'提及位置与正文不符，请重新选择','INVALID_INPUT')
    previous=end
  }
  return {mentions:parsed.data}
}

export function agentMentions(ctx:Context,requirements:Row[],queue:Candidate[],includeBody:boolean){
  let canReceive:ReturnType<typeof mentionScope>|undefined
  const messages=[]
  for(const req of requirements){
    let allowed:boolean|undefined
    let authored:Set<string>|undefined,replyAllowed:boolean|undefined
    for(const comment of req.comments??[]){
      if(!comment.mentions?.some((target:Row)=>target.id===ctx.actor.id&&!target.readAt))continue
      canReceive??=mentionScope(ctx,queue)
      allowed??=canReceive(req)
      if(!allowed)break
      const message={id:req.id,comment:comment.id,time:comment.time}
      if(!includeBody){messages.push(message);continue}
      const detail:Row={...message,by:comment.by,body:comment.body}
      if(comment.replyTo){
        // Another Agent @mentioned in the same follow-up gets its own message
        // only. Never forward the parent text, attachments or other people's IDs.
        authored??=new Set<string>(req.comments.filter((entry:Row)=>entry.byId===ctx.actor.id).map((entry:Row)=>entry.id))
        if(authored.has(comment.replyTo)){
          detail.replyTo=comment.replyTo
          if(humanFollowUp(ctx,comment)){
            replyAllowed??=canReply(ctx,req)
            detail.canReply=replyAllowed
          }
        }
      }
      messages.push(detail)
    }
  }
  return messages.sort((left,right)=>right.time.localeCompare(left.time))
}

export function acknowledgeMention(ctx:Context,input:unknown){
  if(ctx.actor.kind!=='agent')fail(403,'仅限被提及的执行端确认','FORBIDDEN')
  const parsed=agentCommands['agent.ackMention'].safeParse(input)
  if(!parsed.success)fail(400,'请核对需求和消息编号','INVALID_INPUT')
  const {id,comment}=parsed.data
  const req=ctx.data.requirements.find(row=>row.id===id) as Requirement|undefined
  const targets=req?.comments.find(entry=>entry.id===comment)?.mentions?.filter(target=>target.id===ctx.actor.id)
  if(!req||!targets?.length||!mentionScope(ctx)(req))fail(403,'此提醒不在当前授权范围','FORBIDDEN')
  if(targets.every(target=>target.readAt))return false
  for(const target of targets)target.readAt=ctx.now
  return true
}
