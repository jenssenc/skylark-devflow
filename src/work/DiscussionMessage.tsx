import {memo,useMemo} from 'react'
import type {DiscussionReference} from '../types'
import {RequirementMarkdown} from './RequirementMarkdown'
import {MentionLink} from './WorkBody'
import {referenceIcons} from './DiscussionReferencePicker'
import type {WorkReference} from './discussionReferences'

export const DiscussionMessage=memo(function DiscussionMessage({commentId,body,mentions,references,projectId,userId,items,onOpen}:{
  commentId?:string,body:string,mentions?:DiscussionReference[],references?:DiscussionReference[],projectId:string,userId:string,
  items:Map<string,WorkReference>,onOpen:(item:WorkReference)=>void,
}){
  const marks=useMemo(()=>{
    const people=(mentions??[]).map(({id,start,end})=>({start,end,content:
      <MentionLink id={id} label={body.slice(start,end)}/>}))
    const links=(references??[]).map(({id,start,end})=>{
      const item=items.get(id)
      if(!item)return {start,end,content:<span className="muted">#{id}（不可用）</span>}
      const Icon=referenceIcons[item.kind]
      return {start,end,content:<button type="button" className="discussion-link" data-kind={item.kind}
        data-work-id={id} data-return-key={'discussion/'+(commentId??'draft')+'/'+start}
        aria-label={'查看'+item.kind+' '+id+' '+item.title} title={[item.title,item.state,item.version].filter(Boolean).join(' · ')}
        onClick={()=>onOpen(item)}>
        <Icon size={13} aria-hidden/><b>{id}</b><span>{item.title}</span>
      </button>}
    })
    return [...people,...links].sort((left,right)=>left.start-right.start)
  },[commentId,mentions,references,userId,body,items,onOpen])
  return <RequirementMarkdown text={body} projectId={projectId} compact discussionMarks={marks}/>
})
