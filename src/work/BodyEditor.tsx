import {useLayoutEffect,useMemo,useRef,useState,type ComponentProps,type SetStateAction} from 'react'
import {useQuery} from '@tanstack/react-query'
import {AtSign,Hash} from 'lucide-react'
import {MentionInput,type MentionInputHandle,type MentionValue} from '@arc/mention-input/mention-input'
import type {BodyMarks} from '../types'
import {roleNames} from '../roles'
import {useWork} from './context'
import {Btn,Link} from './controls'
import {roles} from './model'
import {RequirementMarkdownEditor} from './RequirementMarkdown'
import {DiscussionReferencePicker} from './DiscussionReferencePicker'
import {discussionContent} from './discussionThread'
import {editDraft,insertReference,projectReferences,type WorkReference} from './discussionReferences'
import {WorkBody} from './WorkBody'

function restore(text:string,marks?:BodyMarks):MentionValue{
  const mentions=[...(marks?.mentions??[]).map(m=>({...m,kind:'person' as const,label:text.slice(m.start+1,m.end)})),
    ...(marks?.references??[]).map(m=>({...m,kind:'channel' as const,label:m.id}))]
  return {text,mentions:mentions.sort((a,b)=>a.start-b.start)}
}

export function useBodyDraft(text:string,marks?:BodyMarks){
  const [initial]=useState(()=>restore(text,marks))
  const [draft,setDraft]=useState(initial)
  const setText=(value:SetStateAction<string>)=>setDraft(current=>editDraft(current,typeof value==='string'?value:value(current.text)))
  const content=useMemo(()=>discussionContent(draft),[draft])
  const {mentions,references}=content
  const changed=draft.text!==initial.text||JSON.stringify(draft.mentions)!==JSON.stringify(initial.mentions)
  // Only submit ranges when the user edited this field. An empty object clears
  // the last selected recipient even if the author retyped identical text.
  const fields=changed&&(initial.mentions.length||draft.mentions.length)?{
    bodyMarks:{...(mentions.length&&{mentions}),...(references.length&&{references})}
  }:{}
  return {draft,setDraft,setText,changed,fields,initial,invalid:mentions.length>32||references.length>32}
}

type Scope={kind:'requirement',id?:string,version:string,ends:string[],owner:string}|
  {kind:'bug',req:string,task:string,owner:string}
type Props=Omit<ComponentProps<typeof RequirementMarkdownEditor>,'discussion'|'documentLinks'|'onChange'|'value'> & {
  body:ReturnType<typeof useBodyDraft>,scope:Scope
}
export function BodyEditor({scope,body,...props}:Props){
  const {data,user,project,act,can,members,execution}=useWork()
  const {draft,setDraft,setText}=body
  const self=scope.kind==='requirement'?scope.id:''
  const parent=scope.kind==='bug'?scope.req:self??''
  const version=scope.kind==='requirement'?scope.version:execution.reqs.get(parent)?.version??''
  const editor=useRef<MentionInputHandle|null>(null)
  const caret=useRef<number|null>(null)
  const [picking,setPicking]=useState(false)
  const enabled=can('discuss')
  const selecting=enabled&&draft.text.includes('@')
  const targets=useQuery<string[]>({queryKey:['project',user.id,project?.id,'discussion.targets',scope,execution.reqs.get(parent)?.revision],
    enabled:selecting&&members.some(m=>m.kind==='agent'),queryFn:()=>act('discussion.targets',{document:scope}),retry:false})
  const people=useMemo(()=>{
    const allowed=new Set(targets.data)
    return selecting?members.filter(m=>m.id!==user.id&&(m.kind==='human'||allowed.has(m.id)))
      .map(m=>({id:m.id,name:m.name,role:roleNames(m,roles)})):[]
  },[selecting,user.id,targets.data,members])
  const needIndex=picking||draft.text.includes('#')
  const rows=useMemo(()=>needIndex?Array.from(projectReferences(data,{id:parent,version}).values()).filter(r=>r.id!==self):[],
    [needIndex,data,parent,self,version])
  const channels=useMemo(()=>rows.map(r=>({id:r.id,name:r.id,description:[r.title,r.state,r.version,r.owner,r.id.replace('-','')].filter(Boolean).join(' · ')})),[rows])
  const mentions=draft.mentions.filter(m=>m.kind==='person')
  const references=draft.mentions.filter(m=>m.kind==='channel')
  const previous=new Set(body.initial.mentions.filter(m=>m.kind==='person').map(m=>m.id))
  const count=new Set(mentions.filter(m=>!previous.has(m.id)).map(m=>m.id)).size
  useLayoutEffect(()=>{
    if(caret.current==null)return
    editor.current?.focus()
    editor.current?.textarea?.setSelectionRange(caret.current,caret.current)
    caret.current=null
  },[draft])
  function choose(item:WorkReference){
    const area=editor.current?.textarea
    const start=area?.selectionStart??draft.text.length,end=area?.selectionEnd??start
    caret.current=start+item.id.length+2
    setDraft(current=>insertReference(current,item.id,start,end))
    setPicking(false)
  }
  function mention(){
    setPicking(false)
    // The toolbar can also be invoked from rich text or preview. Wait for
    // Markdown to remount before inserting at the recovered caret.
    requestAnimationFrame(()=>{
      editor.current?.focus()
      editor.current?.openSuggestions('person')
    })
  }
  return <>
    <RequirementMarkdownEditor {...props} value={draft.text} onChange={setText} documentLinks={{
      actions:<>
        {enabled&&<Btn icon={AtSign} size="sm" variant="ghost" aria-label="提醒成员或 Agent" title="@ 提醒成员或 Agent"
          onMouseDown={e=>e.preventDefault()} onClick={mention}>提及</Btn>}
        <Btn icon={Hash} size="sm" variant="ghost" aria-label="引用需求、Bug 或子任务" title="# 引用需求、Bug 或子任务"
          aria-expanded={picking} onMouseDown={e=>e.preventDefault()} onClick={()=>setPicking(true)}>引用</Btn>
        <span className="work-md-sep" aria-hidden/>
      </>,
      picker:picking&&<DiscussionReferencePicker rows={rows} choose={choose} close={restore=>{setPicking(false);if(restore)editor.current?.focus()}}/>,
      input:(attach,attrs)=><MentionInput {...attrs} ref={handle=>{editor.current=handle;attach(handle?.textarea??null)}}
        className="discussion-input" minRows={props.compact?7:10} maxRows={props.compact?13:19}
        channelLabel="需求、Bug 或子任务" people={people} channels={channels} maxSuggestions={Math.max(12,people.length)}
        value={draft} onChange={setDraft}/>,
      preview:<WorkBody preview text={draft.text} id={self} bug={scope.kind==='bug'} marks={{mentions,references}}/>
    }}/>
    {body.invalid?<small role="alert" className="red">正文最多提及 32 次、引用 32 次。</small>:
      selecting&&<small className="muted" role="status">{count?'保存后将提醒 '+count+' 位新选中的成员或 Agent。':mentions.length?'已提醒过的成员不会重复收到通知。':'从候选中选择提醒对象，普通文字不会发送通知。'}</small>}
    {selecting&&targets.isError&&<Link onClick={()=>void targets.refetch()}>未能核对 Agent 授权，点击重试</Link>}
  </>
}
