import {Section} from './Section'
import {DiscussionActions,DiscussionLinks,useDiscussionActions} from './DiscussionActions'
import {ScenarioGuide} from './ScenarioGuide'
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {ArrowDown,ArrowUp,CornerUpLeft,History,MessageSquare,Reply} from 'lucide-react'
import './mentions.css'
import {Btn, Link, Who} from './controls'
import {useWork} from './context'
import {ref,stamp,unreadComments,type Requirement} from './model'
import {DiscussionMessage} from './DiscussionMessage'
import {DiscussionComposer} from './DiscussionComposer'
import {discussionIndex,mentionStatus,type ReadingPosition} from './discussionThread'
import {markdownPlainSummary} from './RequirementMarkdown'
import {projectReferences,type WorkReference} from './discussionReferences'

export function Discussion({r,compact=false,position,onPosition}:{r:Requirement,compact?:boolean,position?:ReadingPosition,onPosition?:(next:ReadingPosition)=>void}) {
  const {act,can,user,project,data,openReference,members,drafts,visit}=useWork()
  const posting=useSyncExternalStore(drafts.subscribe,()=>!!drafts.get(r.id).post)
  const [readError,setReadError]=useState(false)
  const items=useMemo(()=>projectReferences(data,r),[data,r])
  const index=useMemo(()=>discussionIndex(r.comments),[r.comments])
  const actions=useDiscussionActions(r)
  const people=new Map(members.map(person=>[person.id,person]))
  const composer=useRef<(id:string)=>void>(null)
  const messages=useRef(new Map<string,HTMLDivElement>())
  const [back,setBack]=useState<{at:string,to:string}>()
  function locate(id:string,from?:string){
    const message=messages.current.get(id)
    if(!message)return
    setBack(from?{at:id,to:from}:undefined)
    message.focus({preventScroll:true})
    message.scrollIntoView({block:'center'})
  }
  // Keep rendered Markdown links mounted on workspace or draft updates,
  // while each click still resolves against the latest project visit.
  const handler=useRef(openReference)
  useLayoutEffect(()=>{handler.current=openReference},[openReference])
  const onOpen=useCallback((item:WorkReference)=>handler.current(item),[])
  const last=useRef('')
  const start=useRef<HTMLDivElement>(null)
  const [reading,setReading]=useState<ReadingPosition>(()=>{
    if(position)return position
    const match=visit.values.get('discussion.match') as (ReadingPosition & {id:string})|undefined
    return match?.id===r.id?match:{anchor:'',through:r.comments.length}
  })
  // The bell and the underlying discussion may show the same requirement.
  // Each visit keeps its own boundary, including the page behind the bell.
  useLayoutEffect(()=>{
    if(!position)visit.values.set('discussion.match',{...reading,id:r.id})
  },[visit,r.id,reading,position])
  const pending=r.unread?unreadComments(r,user,reading.through):[]
  const skipped=pending.findIndex(comment=>comment.id===reading?.anchor)>0
  function readPending(){
    const next={anchor:pending[0].id,through:r.comments.length}
    setReading(next)
    onPosition?.(next)
  }
  useLayoutEffect(()=>{
    if(!reading?.anchor||!start.current)return
    const marker=start.current
    function reveal(){
      marker.focus({preventScroll:true})
      marker.scrollIntoView({block:'start'})
    }
    if(position)return reveal()
    // Let the detail pane reset its mobile scroll or the evaluation dialog
    // take initial focus before locating the selected comment.
    const frame=requestAnimationFrame(reveal)
    return ()=>cancelAnimationFrame(frame)
  },[reading])
  function mark(){
    if(!r.unread||document.hidden||pending.length)return
    const key=r.id+'/'+r.revision+'/'+r.comments.length
    if(last.current===key)return
    last.current=key
    setReadError(false)
    act('requirement.read',ref(r)).catch(()=>{last.current='';setReadError(true)})
  }
  useEffect(()=>{mark();document.addEventListener('visibilitychange',mark);return ()=>document.removeEventListener('visibilitychange',mark)},[r.id,r.revision,r.unread,pending.length])
  return <article className={compact?'work-compact-discussion':'prose'}>
    {!compact&&<h2>讨论 · {r.comments.length}</h2>}
    {pending.length>0?<div className="notify-incoming" role="status">
      <Btn icon={skipped?ArrowUp:ArrowDown} size="sm" onClick={readPending}>
        {skipped?'从首条查看 '+pending.length+' 条未读':'查看 '+pending.length+' 条新消息'}
      </Btn>
    </div>
      :readError&&<Link onClick={mark}>未能同步已读，重试</Link>}
    {!r.comments.length&&<div className="discussion-empty"><MessageSquare size={16}/>还没有讨论</div>}
    {r.comments.map((comment,i)=>{
      const mine=comment.byId===user.id
      const original=comment.replyTo?index.byId.get(comment.replyTo):undefined
      const recipient=!mine&&comment.byId&&people.get(comment.byId)
      const status=mine?mentionStatus(comment,i,r.reads,people,index.replies.get(comment.id)):[]
      return <div className="comment discussion-message" key={comment.id} tabIndex={-1} data-return-key={'message/'+comment.id}
        ref={node=>{if(node)messages.current.set(comment.id,node);else messages.current.delete(comment.id)}}>
      {reading?.anchor===comment.id&&<div className="notify-divider" ref={start} tabIndex={-1}>从这里开始阅读</div>}
      <div className="row discussion-author"><Who name={comment.by} avatar/>
        {mine&&<small className="discussion-self">我</small>}
        <time dateTime={comment.time}>{stamp(comment.time,true)}</time>
        <span className="comment-tools">
          {recipient&&can('discuss')&&<button type="button" className="discussion-answer" aria-label={'回复 '+recipient.name}
            disabled={posting} onClick={()=>composer.current?.(comment.id)}><Reply size={14} aria-hidden/>回复</button>}
          {!position&&<DiscussionActions r={r} c={comment} actions={actions}/>}
        </span>
        {back?.at===comment.id&&<Link icon={CornerUpLeft} onClick={()=>locate(back.to)}>返回刚才的消息</Link>}
      </div>
      {original&&<button type="button" className="discussion-source" onClick={()=>locate(original.id,comment.id)}
        aria-label={'查看 '+original.by+' 的原消息'}><CornerUpLeft size={14} aria-hidden/><b>{original.by}</b>
        <span>{markdownPlainSummary(original.body)}</span></button>}
      <DiscussionMessage commentId={comment.id} body={comment.body} mentions={comment.mentions} references={comment.references} items={items}
        projectId={project!.id} userId={user.id} onOpen={onOpen}/>
      {status.length>0&&<div className="discussion-receipts" aria-label="提醒状态">
        {status.map(({id,name,state,time,reply})=>reply?
          <button type="button" key={id} title={stamp(time,true)} onClick={()=>locate(reply.id,comment.id)}>{name} 已回复 <ArrowDown size={12} aria-hidden/></button>
          :<span key={id} title={time?stamp(time,true):undefined}>{name} {state}</span>)}
      </div>}
      {!position&&!!comment.links?.length&&<DiscussionLinks r={r} c={comment}/>}
    </div>})}
    {can('discuss')&&<DiscussionComposer key={r.id} req={r} items={items} compact={compact} onOpen={onOpen} ref={composer} comments={index.byId}/>}
  </article>
}
export function HistoryView({r}:{r:Requirement}) {
  const {go,openReference}=useWork()
  return <article className="prose">
    {!!r.mergedFrom?.length&&<><h2>合并来源</h2>
      <p>下列需求已并入 {r.id}。排期、开发和验收在本条需求中办理。</p>
      {r.mergedFrom.map(old=><div key={old.id} className="row wrap history">
        <Link onClick={()=>openReference({kind:'需求',id:old.id,parent:''},'需求详情')}>{old.id}</Link>
        <span>{old.title}</span><span className="grow"/><Link onClick={()=>go('ideas',old.source)}>提案 {old.source}</Link>
      </div>)}
    </>}
    <h2>操作记录</h2>
    {!r.logs.length&&<p>暂无操作记录</p>}
    {r.logs.toReversed().map((line,i)=><div key={i} className="history row"><History size={17} className="blue"/><b>{line.by}</b><span>{line.action}</span><span className="grow"/><small>{stamp(line.time,true)}</small></div>)}
    {r.history?.length>0&&<><h2>历史修订</h2>{r.history.toReversed().map((entry:any)=><Section key={entry.revision} title={<>修订 {entry.revision} · {entry.title} · {entry.version||'未排期'}</>}><p className="noteText">{entry.desc}</p><p>{entry.criteria?.join('、')}</p>{entry.guide&&<><h3>原场景示例 · 已归档</h3><ScenarioGuide g={entry.guide}/></>}</Section>)}</>}
    {r.acceptances?.map((a:any)=><div key={a.revision} className="comment"><b>{a.by} · {a.version} · {r.acceptance?.revision===a.revision?'当前验收':'历史验收'}</b><p>{a.evidence}</p><small>{a.tasks?.map((t:any)=>t.id+' '+t.build).join('、')}</small></div>)}
  </article>
}
