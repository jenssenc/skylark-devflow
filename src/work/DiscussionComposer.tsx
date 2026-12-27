import {roleNames} from '../roles'
import {useImperativeHandle,useLayoutEffect,useMemo,useRef,useState,type Ref} from 'react'
import {AtSign,Hash,Reply,Send,X} from 'lucide-react'
import {MentionInput,type MentionInputHandle,type MentionValue} from '@arc/mention-input/mention-input'
import {useQuery} from '@tanstack/react-query'
import {Btn,Link,Tool} from './controls'
import {useWork} from './context'
import {usePageState} from '../client'
import {OperationNumber} from '../ReceiptStatus'
import {ref,roles,type Requirement} from './model'
import {markdownPlainSummary,RequirementMarkdownEditor} from './RequirementMarkdown'
import {discussionContent,type Comment,type DiscussionDraft,type DiscussionPost} from './discussionThread'
import {DiscussionMessage} from './DiscussionMessage'
import {DiscussionReferencePicker} from './DiscussionReferencePicker'
import {editDraft,insertReference,type WorkReference} from './discussionReferences'

const emptyDraft:DiscussionDraft={text:'',mentions:[]}
export function DiscussionComposer({req,compact,items,onOpen,ref:replyRef,comments}:{
  req:Requirement,compact:boolean,items:Map<string,WorkReference>,onOpen:(item:WorkReference)=>void,
  ref:Ref<(id:string)=>void>,comments:Map<string,Comment>
}){
  const {drafts,setDrafts,act,receipt,refresh,notify,user,members,project}=useWork()
  const [mode,setMode]=usePageState<'edit'|'split'|'preview'>('discussion.mode/'+(compact?'notice/':'')+req.id,'edit')
  const lock=useRef(false)
  const focusReply=useRef(false)
  const [uploading,setUploading]=useState(false)
  const [error,setError]=useState('')
  const [picking,setPicking]=useState(false)
  const [editorKey,resetEditor]=useState(0)
  const draft=drafts[req.id]??emptyDraft
  const editor=useRef<MentionInputHandle|null>(null)
  const composerBox=useRef<HTMLDivElement>(null)
  const caret=useRef<{start:number,end:number}|null>(null)
  const {post}=draft
  const busy=post?.state==='sending'
  const original=draft.replyTo?comments.get(draft.replyTo):undefined
  const recipient=original?.byId?members.find(member=>member.id===original.byId):undefined
  const selecting=draft.text.includes('@')||recipient?.kind==='agent'
  const targets=useQuery<string[]>({queryKey:['project',user.id,project?.id,'discussion.targets',req.id,req.revision],
    enabled:selecting&&members.some(member=>member.kind==='agent'),queryFn:()=>act('discussion.targets',{id:req.id}),retry:false})
  const eligible=new Set(targets.data)
  const people=selecting?members.filter(member=>member.id!==user.id&&(member.kind==='human'||eligible.has(member.id)))
    .map(member=>({id:member.id,name:member.name,role:roleNames(member,roles)})):[]
  const candidates=useMemo(()=>Array.from(items.values()).filter(item=>item.id!==req.id),[items,req.id])
  const channels=useMemo(()=>candidates.map(item=>({id:item.id,name:item.id,description:
    [item.title,item.state,item.version,item.owner,item.id.replace('-','')].filter(Boolean).join(' · ')})),[candidates])
  const mentions=useMemo(()=>draft.mentions.filter(mark=>mark.kind==='person'),[draft.mentions])
  const references=useMemo(()=>draft.mentions.filter(mark=>mark.kind==='channel'),[draft.mentions])
  const content=useMemo(()=>discussionContent(draft,recipient),[draft,recipient])
  const recipients=new Set(content.mentions.map(target=>target.id)).size
  const {body}=content
  const waiting=uploading||body.includes('](#uploading-')
  const checking=recipient?.kind==='agent'&&targets.isPending
  const unavailable=draft.replyTo&&(!recipient||recipient.kind==='agent'&&!checking&&(targets.isError||!eligible.has(recipient.id)))
  const invalid=content.mentions.length>32||references.length>32||body.length>8000
  const projectId=project!.id
  function update(change:(current:MentionValue)=>MentionValue){
    setError('')
    setDrafts(previous=>{
      const current=previous[req.id]??emptyDraft
      return current.post?previous:{...previous,[req.id]:{...current,...change(current)}}
    })
  }
  function reply(id?:string){
    if(post)return
    setError('');setPicking(false)
    if(mode==='preview')setMode('edit')
    focusReply.current=true
    setDrafts(prev=>({...prev,[req.id]:{...(prev[req.id]??emptyDraft),replyTo:id}}))
  }
  useImperativeHandle(replyRef,()=>reply)
  useLayoutEffect(()=>{
    const box=composerBox.current,thread=compact&&box?.closest<HTMLElement>('.notify-thread')
    if(!box||!thread)return
    // Reopening a notification keeps its reading position. Only make room
    // for Send once editing resumes, and never push the field under Unread.
    const resize=new ResizeObserver(()=>{
      const area=editor.current?.textarea
      if(!area||area!==document.activeElement||area.getAttribute('aria-expanded')==='true')return
      const hidden=thread.scrollHeight-thread.scrollTop-thread.clientHeight
      if(hidden<=1)return
      const top=thread.querySelector('.notify-incoming')?.getBoundingClientRect().bottom??thread.getBoundingClientRect().top
      if(area.getBoundingClientRect().top-hidden>=top)thread.scrollTop+=hidden
    })
    const focus=(event:FocusEvent)=>{if(event.target===editor.current?.textarea)resize.observe(box)}
    const blur=()=>resize.disconnect()
    box.addEventListener('focusin',focus)
    box.addEventListener('focusout',blur)
    return ()=>{blur();box.removeEventListener('focusin',focus);box.removeEventListener('focusout',blur)}
  },[compact])
  useLayoutEffect(()=>{
    const area=editor.current?.textarea
    if(area&&focusReply.current){
      focusReply.current=false
      area.focus({preventScroll:true})
      area.setSelectionRange(area.value.length,area.value.length)
      const composer=area.closest('.discussion-reply')
      if(composer&&composer.clientHeight<window.innerHeight/2)composer.scrollIntoView({block:'end'})
      else area.scrollIntoView({block:'center'})
    }
    if(!area||!caret.current)return
    area.setSelectionRange(caret.current.start,caret.current.end)
    caret.current=null
  },[draft])
  function resolve(token:string,markdown:string){
    const area=editor.current?.textarea
    if(area&&area.value.includes(token)){
      const start=area.value.indexOf(token)
      const shift=(position:number)=>position<=start?position:start+markdown.length+Math.max(0,position-start-token.length)
      caret.current={start:shift(area.selectionStart),end:shift(area.selectionEnd)}
    }
    update(current=>{
      const start=current.text.indexOf(token)
      if(start<0)return current
      return editDraft(current,current.text.slice(0,start)+markdown+current.text.slice(start+token.length),start)
    })
  }
  function choose(item:WorkReference){
    const area=editor.current?.textarea
    const start=area?.selectionStart??draft.text.length,end=area?.selectionEnd??start
    const after=start+item.id.length+2
    caret.current={start:after,end:after}
    update(current=>insertReference(current,item.id,start,end))
    setPicking(false)
    editor.current?.focus()
  }
  const blocked=!draft.text.trim()||waiting||invalid||!!unavailable||checking
  async function send(retry=false){
    if(lock.current||busy||(!post&&blocked)||(retry&&post?.state!=='missing'))return
    const operationId=post?.operationId??crypto.randomUUID()
    const payload=post?.payload??{...ref(req),body,...(content.mentions.length&&{mentions:content.mentions}),
      ...(content.references.length&&{references:content.references}),...(draft.replyTo&&{replyTo:draft.replyTo})}
    const lookup=!!post&&!retry
    function hold(state?:DiscussionPost['state']){
      setDrafts(prev=>({...prev,[req.id]:{...draft,post:state?{operationId,payload,state}:undefined}}))
    }
    lock.current=true;hold('sending');setError('')
    try {
      // Closing the bell and returning through the requirement must not turn
      // an unknown write into a second comment with a different operation ID.
      if(lookup){await receipt(operationId);await refresh().catch(()=>{})}
      else await act('requirement.comment',payload,operationId)
      setDrafts(prev=>prev[req.id]?.post?.operationId===operationId?{...prev,[req.id]:emptyDraft}:prev)
      setMode('edit')
      resetEditor(key=>key+1)
      setPicking(false);notify('已添加评论')
    } catch(failure:any){
      const missing=lookup&&failure.status===404&&failure.code==='NOT_FOUND'
      hold(missing?'missing':lookup||failure.code==='OUTCOME_UNKNOWN'?'unknown':undefined)
      if(!lookup&&failure.code!=='OUTCOME_UNKNOWN')setError(failure.message)
      if(failure.status===409||failure.status===403)await refresh().catch(()=>{})
    }finally{lock.current=false}
  }
  return <div className="reply discussion-reply" ref={composerBox}>
    {draft.replyTo&&<div className="discussion-reply-target">
      <Reply size={14} aria-hidden/><b>回复 @{recipient?.name??original?.by??'原作者'}</b>
      <span>{markdownPlainSummary(original?.body)}</span>
      {!post&&<Tool label="取消回复" icon={X} onClick={()=>reply()}/>}
    </div>}
    {picking&&<DiscussionReferencePicker rows={candidates} choose={choose} close={restore=>{
      setPicking(false);if(restore)editor.current?.focus()
    }}/>}
    <RequirementMarkdownEditor key={editorKey} projectId={projectId} compact showTemplate={false} label="讨论" value={draft.text}
      onChange={next=>update(current=>editDraft(current,next))} onUploadingChange={setUploading}
      discussion={{disabled:!!post,resolve,mode,setMode,
        actions:<>
          <Btn icon={AtSign} size="sm" variant="ghost" disabled={!!post} aria-label="提醒成员或 Agent" onMouseDown={event=>event.preventDefault()}
            onClick={()=>{editor.current?.focus();editor.current?.openSuggestions('person')}}>提及</Btn>
          <Btn icon={Hash} size="sm" variant="ghost" disabled={!!post} aria-label="引用需求、Bug 或子任务" aria-expanded={picking}
            onMouseDown={event=>event.preventDefault()} onClick={()=>setPicking(true)}>引用</Btn>
        </>,
        input:attach=><MentionInput ref={handle=>{editor.current=handle;attach(handle?.textarea??null)}} className="discussion-input" aria-label="添加讨论"
          placeholder="写下进展或问题，@ 提醒成员，# 引用需求或 Bug" minRows={compact?2:3} maxRows={compact?6:12}
          channelLabel="需求、Bug 或子任务" channels={channels} maxSuggestions={Math.max(people.length,12)} people={people}
          value={draft} disabled={!!post} onChange={value=>update(()=>value)}/>,
        preview:<DiscussionMessage body={draft.text} mentions={mentions} references={references} projectId={projectId} userId={user.id} items={items} onOpen={onOpen}/>,
      }}/>
    {(selecting||recipient)&&!unavailable&&<small className="muted">{recipients?'仅提醒选中的 '+recipients+' 位，项目成员仍可查看讨论。':'从候选列表选择提醒对象。未选中时按普通讨论发布。'}</small>}
    {selecting&&targets.isError&&<Link onClick={()=>void targets.refetch()}>未能核对 Agent 授权，点击重试</Link>}
    {!post&&unavailable&&!targets.isError&&<small role="alert" className="red">原作者当前无法接收提醒。取消回复后可保留正文，重新选择收件人。</small>}
    {(error||invalid)&&<small role="alert" className="red">{error||(body.length>8000?'讨论内容最多 8000 字符':'每条讨论最多提及 32 次、引用 32 次')}</small>}
    {post&&!busy?<div className="row wrap discussion-recover">
      <OperationNumber id={post.operationId}/>
      <small role="status">{post.state==='missing'?'未查到回执，可按原内容重试。':'发送结果待核对，请先查回执。'}</small>
      <Btn size="sm" onClick={()=>send()}>核对发送结果</Btn>
      {post.state==='missing'&&<Btn size="sm" onClick={()=>send(true)}>按原内容重试</Btn>}
    </div>:<div className="row">
      <small className="muted">{body.length>7000?body.length+' / 8000':'支持 Markdown，可粘贴或拖入图片和文件'}</small>
      <span className="grow"/>
      <Btn onClick={()=>send()} disabled={blocked} loading={busy} variant="primary" icon={Send}>{original?'发送回复':'发布评论'}</Btn>
    </div>}
  </div>
}
