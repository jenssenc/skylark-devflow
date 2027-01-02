import {useEffect,useId,useImperativeHandle,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactElement,type Ref} from 'react'
import * as Popover from '@radix-ui/react-popover'
import center from '@admin/features/notifications/archive/notification-center/notification-center.module.css'
import {soundPreferences} from './appearance/soundPreferences'
import {captureSoundScope,emitSoundEvent,unlockSoundFromGesture} from './appearance/soundService'
import {HandHelping,AtSign,ArrowLeft,ArrowUpRight,Bell,Monitor,MonitorCheck,Volume2,VolumeX,X,CalendarClock,Check,CheckCheck,ChevronRight,CircleAlert,FileX2,History,ListChecks,MessageSquare,Search,type LucideIcon} from 'lucide-react'
import {bodyNoticeActive,inboxEntries,type InboxEntry} from './inbox'
import {desktopAlerts,type DesktopAlerts} from './desktopAlerts'
import {Btn,Count,Link,SearchBox,Strip,Tool,Unread,useTabPanel} from './controls'
import {useWork} from './context'
import {usePageState} from '../client'
import {canDecide,closed,decisionAssignedTo,isPM,needsTransfer,ref,requirementStatus,scheduled,stamp,type Entity,type Requirement} from './model'
import {Discussion} from './discussion'
import {discussionPosition,sentMentions,type ReadingPosition} from './discussionThread'
import {markdownPlainSummary} from './RequirementMarkdown'
import {SectionLinks} from './Section'
import {mergeUpdates} from './updates'
import {useProgressAlerts} from './ProgressSummary'
import './notifications.css'

const events:Record<string,string>={'requirement.create':'新建需求','requirement.edit':'更新需求','requirement.schedule':'排期','requirement.unschedule':'撤回需求池','requirement.move':'调整阶段','requirement.accept':'产品验收','requirement.reject':'否决需求','requirement.restore':'恢复评估','requirement.claim':'领取需求','requirement.comment':'发表讨论','task.create':'拆分任务','task.claim':'领取任务','task.signal':'同步开发记录','task.reference':'补充依据','task.deliver':'提交联调','task.feedback':'预览退回','task.integrate':'完成联调','task.verify':'提交验证结论','task.invalidate':'要求复验','task.assist':'请求协助','task.resume':'处理协助','decision.create':'请求决策','decision.resolve':'答复决策','bug.create':'提交缺陷','bug.fix':'提交修复','bug.retest':'复测','version.release':'登记发布','proposal.adopt':'采纳提案'}
Object.assign(events,{'requirement.testDate':'更新预计提测日','decision.manage':'跟进决定','decision.ack':'确认收到决定','agent.ackDecision':'执行端确认收到决定',
  'task.resources':'更新工作范围','task.negotiate':'协商重叠','task.changeBasis':'更新交付依据','task.reviewImpact':'核对复验范围',
  'requirement.assist':'请求协助','requirement.resume':'处理协助请求','task.reassign':'调整子任务指派','task.handoff':'交回开发任务','bug.handoff':'交回缺陷','proposal.review':'提交复盘'})

type ReadTarget={id:string,revision:number} & ({kind:'discussion',lastCommentId:string}|{kind:'testDate',noticeRevision:number}|{kind:'bodyMention',noticeId:string})
interface Notice {
  key:string
  title:string
  code?:string
  meta?:string
  time?:string
  badge:string
  icon:LucideIcon
  tone?:string
  unread?:number
  read?:ReadTarget
  onClick?:()=>void
  reason?:string
  recipients?:string
  related?:string
}

// Retain the selected list item even if the reader moves to an earlier unread message.
type Thread=ReadingPosition & {id:string,reading?:ReadingPosition}
type NotificationView={tab:number,query:string,category:string,top:number,thread?:Thread,focus?:string}
const tabs=['全部','未读','待处理','动态','讨论','@我']
const categories=[['','全部未读'],['discussion','讨论'],['body','正文提及'],['task','任务'],['date','提测'],['decision','决定'],['reject','否决']]
const unreadCount=(rows:Notice[])=>rows.reduce((sum,row)=>sum+(row.unread||0),0)
const newest=(left:Notice,right:Notice)=>(right.time||'').localeCompare(left.time||'')

function useNotices(query:string,tab:number,category:string,discuss:(thread:Thread)=>void,save:(command:string,payload:Record<string,unknown>,done:()=>void)=>void){
  const {inbox,data,user,execution,items,open,show,go,drafts,openBodyNotice}=useWork()
  const alerts=useProgressAlerts(isPM(user)&&tab!==-1)
  const includeRecent=tab===0||tab===3
  const updates=useMemo(()=>includeRecent?mergeUpdates(data.events.filter(event=>Object.hasOwn(events,event.type))):[],[data.events,includeRecent])
  if(tab===-1)return {actions:[],messages:[],followUp:[],recent:[],history:[]}
  const keyword=query.trim().toLowerCase()
  const matches=(row:Notice)=>!keyword||[row.code,row.title,row.badge,row.meta,row.related,row.reason,stamp(row.time,true)]
    .some(value=>value?.toLowerCase().includes(keyword))
  const decisions=new Map(data.decisions.map(decision=>[decision.id,decision]))
  const actions:Notice[]=[],messages:Notice[]=[],followUp:Notice[]=[]
  const requested=new Set(inbox.decisions)
  const decisionRow=(decision:Entity,req:Requirement,badge:string,meta:string,tone:string):Notice=>({
    key:'decision/'+decision.id,code:decision.id,title:decision.title,badge,meta,tone,icon:ListChecks,
    time:decision.resolvedAt||decision.time,related:req.id+' '+req.title,unread:requested.has(decision)?1:0,
    onClick:()=>open({kind:'resolve',req,decision})
  })
  for(const item of items)if(item.tab===11&&item.decision&&item.req){
    actions.push(decisionRow(item.decision,item.req,'等我决定',item.sub,'amber'))
  }
  for(const decision of data.decisions){
    const req=execution.reqs.get(decision.req)
    if(!req||!scheduled(req)||closed(req))continue
    if(requested.has(decision)&&decision.state==='已解决'){
      actions.push(decisionRow(decision,req,'待确认',[decision.resolvedBy,decision.answer].filter(Boolean).join(' · '),'blue'))
      continue
    }
    if(decision.state!=='待决策')continue
    const transfer=needsTransfer(decision,data.members)
    const waiting=decisionAssignedTo(decision,user)&&(decision.supplement||Date.parse(decision.revisitAt)>Date.now())
    if(!requested.has(decision)&&!waiting&&!(transfer&&canDecide(user)&&!decisionAssignedTo(decision,user)))continue
    const badge=transfer?'待转交':decision.supplement?'待补证':'待复看'
    const meta=transfer?'原裁决人无法处理，需明确转交':(decision.supplement?.name||'推迟')+' · '+stamp(decision.revisitAt)
    actions.push(decisionRow(decision,req,badge,meta,transfer?'orange':'amber'))
  }
  const notified=new Set<string>()
  const previews=new Set<string>()
  for(const n of inbox.tasks){
    const child=execution.tasks.get(n.workId)
    const req=child?.req??execution.reqs.get(n.workId)
    if(!req)continue
    if(n.label==='可体验'){
      previews.add('candidate/'+req.id)
      messages.push({key:'task/'+n.id,code:req.id,title:req.title,badge:n.label,icon:ListChecks,tone:'jade',
        time:n.time,unread:1,meta:'组合版本 '+req.executionSummary?.build+' · 已通过独立回归',onClick:()=>open({kind:'preview',req})})
      continue
    }
    const task=child?.task
    const requests=task?task.assists:req.assistance
    const request=n.requestId?requests?.find(a=>a.id===n.requestId):requests?.at(-1)
    const help=n.label==='请求协助'
    const note=n.handoffId?data.handoffs.find(h=>h.id===n.handoffId)?.reason:
      help||n.label==='协助已撤回'?request?.reason:n.label==='协助已回复'||n.label==='无法协助'?request?.result:
      task?.state==='待领取'&&task.dependsOn?.some(id=>execution.tasks.get(id)?.task.state!=='已完成')?'等待前置任务':task?.state
    const target=help?actions:messages
    notified.add(n.workId)
    target.push({key:'task/'+n.id,code:n.workId,title:task?.title??req.title,badge:n.label,icon:task&&!help?ListChecks:HandHelping,
      time:n.time,related:task?req.id+' '+req.title:undefined,unread:1,meta:[n.by,note].filter(Boolean).join(' · '),
      onClick:()=>task?open({kind:'task',req,task,requestId:n.requestId}):open({kind:'reqAssist',req,requestId:n.requestId})})
  }
  // Reading removes the dot. Keep unresolved requests available in the bell.
  for(const {task,req,tab,id} of items){
    if(tab!==3||!req||notified.has(id))continue
    const request=task?task.assists?.at(-1):req.assistance?.at(-1)
    if(request?.recipientId?request.recipientId!==user.id:task?.helper!==user.name)continue
    actions.push({key:'help/'+id,code:id,title:task?.title??req.title,badge:'待我协助',icon:HandHelping,
      time:task?.updated??req.updated,meta:[request?.by??task?.owner,task?.reason??request?.reason].filter(Boolean).join(' · '),
      onClick:()=>task?open({kind:'task',req,task}):open({kind:'reqAssist',req})})
  }
  // Reserved work stays out of the claim queue until dependencies are done.
  if(tab===0||tab===2)for(const {task,req} of execution.tasks.values()){
    if(!scheduled(req)||closed(req)||task.owner!==user.name||task.state!=='待领取'||notified.has(task.id))continue
    const waiting=task.dependsOn?.filter(id=>execution.tasks.get(id)?.task.state!=='已完成')
    if(waiting?.length)followUp.push({key:'reserved/'+task.id,code:task.id,title:task.title,badge:'等待前置',icon:ListChecks,
      time:task.updated,meta:waiting.join('、')+' 完成后可领取',onClick:()=>open({kind:'task',req,task})})
  }
  for(const alert of alerts){
    if(previews.has(alert.key))continue
    const urgent=alert.tone==='red'||alert.tone==='amber'
    const group=urgent?actions:followUp
    group.push({...alert,icon:urgent?CircleAlert:ListChecks})
  }
  for(const {req,comments} of inbox.threads){
    const match=keyword?comments.findLast(comment=>[comment.by,comment.body].some(value=>value.toLowerCase().includes(keyword))):undefined
    const mention=comments.find(comment=>comment.mentions?.length)
    const latest=match||mention||comments.at(-1)!
    const prefix='【'+latest.by+'】'
    const body=latest.body.startsWith(prefix)?latest.body.slice(prefix.length).trimStart():latest.body
    messages.push({key:'discussion/'+req.id,code:req.id,title:req.title,icon:mention?AtSign:MessageSquare,badge:mention?'@我':'未读讨论',tone:'blue',
      meta:latest.by+' · '+markdownPlainSummary(body),time:latest.time,unread:comments.length,
      read:{kind:'discussion',...ref(req),lastCommentId:req.comments.at(-1)!.id},
      onClick:()=>discuss(discussionPosition(req,comments[0].id,match?.id??mention?.id))})
  }
  for(const {req,notice} of inbox.dates){
    const row:Notice={key:'date/'+req.id,code:req.id,title:req.title,icon:CalendarClock,badge:'提测日期',time:notice.time,unread:1,
      meta:notice.by+' · 预计提测日 '+(notice.from||'待确定')+' → '+(notice.to||'待确定'),
      read:{kind:'testDate',...ref(req),noticeRevision:notice.revision}}
    row.onClick=()=>save('requirement.readTestDate',{...ref(req),noticeRevision:notice.revision},()=>show(req,2))
    messages.push(row)
  }
  for(const {req,notice} of inbox.rejections){
    const row:Notice={key:'reject/'+req.id+'/'+notice.revision,code:req.id,title:req.title,icon:FileX2,badge:'需求否决',tone:'red',
      time:notice.time,unread:1,reason:notice.reason,meta:notice.by+(notice.restoredAt?' · 此后已恢复评估':'')}
    row.onClick=()=>save('requirement.readRejection',{...ref(req),rejectionRevision:notice.revision},()=>show(req,req.version?2:0))
    messages.push(row)
  }
  const recent=updates.filter(({event})=>tab!==0||!notified.has(event.subject)||
    !['task.create','task.reassign','task.handoff','task.assist','task.resume','requirement.assist','requirement.resume'].includes(event.type)).map(({event,count}):Notice=>{
    const subject=event.subject
    const area=event.type.split('.')[0]
    const decision=area==='decision'||event.type==='agent.ackDecision'?decisions.get(subject):undefined
    const child=area==='task'?execution.tasks.get(subject):undefined
    const req=child?.req??execution.reqs.get(decision?.req??subject)
    const bug=area==='bug'?execution.bugs.get(subject):undefined
    const proposal=area==='proposal'?data.proposals.find(item=>item.id===subject):undefined
    const version=area==='version'?data.versions.find(item=>item.id===subject):undefined
    const target=decision||child?.task||req||bug||proposal
    const state=decision?.answer||decision?.state||child?.task.state||(req&&requirementStatus(req))||bug?.state||proposal?.state
    const meta=[event.by,state,count>1?'合并 '+count+' 条':''].filter(Boolean).join(' · ')
    const onClick=()=>{
      if(decision&&req)open({kind:'resolve',req,decision})
      else if(child)open({kind:'task',req:child.req,task:child.task})
      else if(req)show(req,event.type==='requirement.comment'?1:0)
      else if(bug)go('bugs',bug.id)
      else if(proposal)go('ideas',proposal.id)
      else if(version)go('versions',version.id)
    }
    return {key:event.id,code:subject?.length<20?subject:'',title:target?.title||version?.name||events[event.type],badge:events[event.type],
      meta,time:event.time,icon:History,related:req?.id,onClick:req||bug||proposal||version?onClick:undefined}
  })
  const history:Notice[]=[]
  for(const n of (tab===5?data.bodyNotices??[]:inbox.bodies)){
    if(n.recipientId!==user.id)continue
    const item=n.kind==='bug'?execution.bugs.get(n.workId):execution.reqs.get(n.workId)
    if(!item)continue
    const source=n.observation==null?item:item.observations?.[n.observation]
    const text:string=n.observation==null?item.desc:source?.detail
    if(!text)continue
    const range=source.bodyMarks?.mentions?.find((mark:{id:string})=>mark.id===user.id)
    const offset=Math.max(0,(range?.start??0)-30)
    const excerpt=(offset?'…':'')+markdownPlainSummary(text.slice(offset,offset+160))
    const origin=n.kind==='requirement'?'需求正文':n.observation==null?'Bug 描述':'补充复现'
    const settled=!!n.readAt||!bodyNoticeActive(n,execution.reqs,execution.bugs)
    const read:ReadTarget={kind:'bodyMention',...ref(item),noticeId:n.id}
    const jump=()=>openBodyNotice(n)
    const row:Notice={key:'body/'+n.id,code:item.id,title:item.title,icon:AtSign,time:n.time,
      badge:settled?'已读':'@我',tone:settled?'':'blue',meta:n.by+' · '+origin+' · '+excerpt,related:keyword?text:undefined,
      unread:settled?0:1,read:settled?undefined:read,
      onClick:settled?jump:()=>save('requirement.readNotices',{notices:[read]},jump)}
    if(!settled)messages.push(row)
    if(tab===5&&matches(row))history.push(row)
  }
  if(tab===5){
    const pending=new Map(inbox.threads.map(({req,comments})=>[req.id,comments[0].id]))
    for(const req of data.requirements){
      for(const [index,comment] of req.comments.entries()){
        if(!comment.mentions?.some(target=>target.id===user.id))continue
        const unread=index>=(req.reads?.[user.id]??0)
        const row:Notice={key:'mention/'+comment.id,code:req.id,title:req.title,icon:AtSign,
          time:comment.time,badge:unread?'@我':'已读',tone:unread?'blue':'',meta:comment.by+' · '+markdownPlainSummary(comment.body),unread:unread?1:0,
          onClick:()=>discuss(discussionPosition(req,pending.get(req.id),comment.id))}
        if(matches(row))history.push(row)
      }
    }
    history.sort(newest)
  }
  if(tab===4&&!category){
    const firstUnread=new Map(inbox.threads.map(thread=>[thread.req.id,thread.comments[0].id]))
    for(const req of data.requirements){
      const draft=drafts.get(req.id).text.trim()
      const last=req.comments.at(-1)
      if(!last&&!draft)continue
      const found=keyword?req.comments.findLast(comment=>[comment.body,comment.by].some(value=>value.toLowerCase().includes(keyword))):undefined
      const preview=found||last
      const first=firstUnread.get(req.id)
      const row:Notice={key:'history/'+req.id,code:req.id,title:req.title,icon:MessageSquare,
        time:preview?.time,badge:draft?'草稿':req.unread?'未读讨论':'已读',tone:draft?'amber':req.unread?'blue':'',
        meta:draft&&!found?markdownPlainSummary(draft):preview&&preview.by+' · '+markdownPlainSummary(preview.body),unread:req.unread,
        onClick:()=>discuss(discussionPosition(req,first,found?.id))}
      if(matches(row))history.push(row)
    }
    history.sort((left,right)=>Number(right.badge==='草稿')-Number(left.badge==='草稿')||newest(left,right))
  }
  return {actions:actions.filter(matches),messages:messages.filter(matches).sort(newest),followUp:followUp.filter(matches),recent:recent.filter(matches),history}
}
function NoticeItem({row,activity,busy,mark}:{row:Notice,activity:boolean,busy:boolean,mark:(rows:ReadTarget[])=>void}){
  const Icon=row.icon
  const target=row.read
  const readLabel='标记 '+row.code+(target?.kind==='discussion'?' 的讨论':target?.kind==='bodyMention'?' 的正文提及':' 的提测通知')+'为已读'
  return <div className={center.item+' work-notify-item notify-entry'+(activity?' work-notify-activity':'')}>
    <button type="button" className="work-notify-row" data-notice={row.key} aria-label={row.reason?'查看 '+row.code+' 并标为已读':undefined} disabled={!row.onClick||busy} onClick={row.onClick}>
      <span className={center.eventIcon+' notify-symbol '+(row.tone||'')}><Icon size={18} strokeWidth={1.7} aria-hidden/></span>
      <span className="work-notify-main">
        <span className="work-notify-top">
          {!!row.unread&&<span className={center.unreadDot} aria-hidden/>}
          {row.code&&<span className="work-notify-code">{row.code}</span>}
          <span className="work-notify-title" title={row.title}>{row.title}</span>
          {row.unread!=null&&row.unread>1&&<Unread n={row.unread}/>}
        </span>
        {row.reason&&<span className="work-notify-reason noteText">{row.reason}</span>}
        {row.recipients&&<span className="notify-receipts" title={row.recipients}>{row.recipients}</span>}
        <span className="notify-caption">
          <span className={'notify-label '+(row.tone||'')}>{row.badge}</span>
          {row.meta&&<span className="work-notify-meta" title={row.meta}>{row.meta}</span>}
          {row.time&&<time title={stamp(row.time,true)}>{stamp(row.time)}</time>}
        </span>
        {row.reason&&<span className="link">查看 {row.code} 并标为已读</span>}
      </span>
      {!target&&row.onClick&&<ChevronRight className="work-notify-arrow" size={15} aria-hidden/>}
    </button>
    {target&&<Tool label={readLabel} icon={Check} disabled={busy} onClick={()=>mark([target])}/>}
  </div>
}

export function NotificationBell({children}:{children:ReactElement}){
  const {visit,dialog,open,close,notify,inbox,user,project}=useWork()
  const expanded=dialog?.kind==='notifications'
  const reveal=useRef<(entry:InboxEntry)=>void>(()=>{})
  const panel=useRef<(view:NotificationView)=>void>(null)
  const desktop=useMemo(()=>desktopAlerts(user.id,project!.id,entry=>reveal.current(entry)),[user.id,project?.id])
  useLayoutEffect(()=>{
    reveal.current=entry=>{
      if(dialog&&!expanded){notify('当前窗口已保留，请在铃铛中查看新通知。');return}
      const next:NotificationView={tab:entry.kind==='mention'?5:1,category:'',query:'',top:0,focus:entry.row}
      if('comment' in entry){
        const group=inbox.threads.find(({req})=>req.id===entry.requirement)
        if(!group?.comments.some(item=>item.id===entry.comment))return
        next.thread=discussionPosition(group.req,group.comments[0].id,entry.comment)
        // A desktop notification can outlive the arrival of later comments.
        if(group.comments.length>1)next.thread.through=0
      }
      if(expanded)panel.current?.(next)
      else {visit.values.set('notifications.view',next);open({kind:'notifications'})}
    }
  })
  useLayoutEffect(()=>desktop.connect(),[desktop])
  useEffect(()=>{
    const arrivals=desktop.update(inboxEntries(inbox)),scope=captureSoundScope()
    const item=arrivals.find(item=>item.kind==='mention')??arrivals[0]
    if(item&&scope)void emitSoundEvent({...scope,id:item.key,mention:item.kind==='mention',
      type:item.kind==='reject'||item.kind==='supplement'?'attention':'notification'})
  },[desktop,inbox])
  return <Popover.Root open={expanded} onOpenChange={next=>{
    if(next)open({kind:'notifications'})
    else if(expanded){visit.values.delete('notifications.view');close()}
  }}>
    <Popover.Trigger asChild>{children}</Popover.Trigger>
    {expanded&&<Notifications desktop={desktop} ref={panel}/>}
  </Popover.Root>
}

function DesktopSettings({desktop,back}:{desktop:DesktopAlerts,back:()=>void}){
  const {mode,permission,busy,feedback,temporary}=useSyncExternalStore(desktop.subscribe,desktop.getSnapshot)
  const blocked=permission==='denied'?'浏览器已阻止提醒。请在地址栏的网站设置中允许通知，再回到这里。':
    permission==='insecure'?'请使用 HTTPS 或本机地址打开云雀，再开启桌面提醒。':
    permission==='unsupported'?'当前浏览器不支持桌面提醒，仍可从铃铛查看消息。':''
  const enabled=mode!=='off'&&!blocked
  return <section className="notify-desktop" aria-label="桌面提醒设置" data-sound-silent>
    <div className="row"><strong>桌面提醒{enabled?'已开启':''}</strong><span className="grow"/><Link icon={ArrowLeft} onClick={back}>返回通知</Link></div>
    <p>项目页面在后台时，桌面会提醒你查看新消息。只显示消息类型，隐藏姓名和正文。关闭页面后停止提醒。</p>
    {blocked?<p role="status" className="notify-permission">{blocked}</p>:enabled?<>
      <div className="notify-kinds" role="group" aria-label="桌面提醒范围">
        <button type="button" aria-pressed={mode==='mentions'} onClick={()=>desktop.save('mentions')}>仅 @我</button>
        <button type="button" aria-pressed={mode==='all'} onClick={()=>desktop.save('all')}>全部未读消息</button>
      </div>
      <div className="row wrap"><Btn size="sm" icon={Bell} onClick={desktop.test}>发送测试提醒</Btn>
        <Btn size="sm" variant="ghost" onClick={()=>desktop.save('off')}>关闭桌面提醒</Btn></div>
    </>:<div className="row wrap"><Btn size="sm" variant="primary" icon={Monitor} disabled={busy} onClick={desktop.enable}>
      {busy?'等待浏览器授权…':'开启桌面提醒'}</Btn><span>默认仅提醒 @我</span></div>}
    {temporary?<p>浏览器未能保存偏好，仅在当前页面生效。</p>:enabled&&<small className="muted">设置仅对当前浏览器中的这个账号生效。</small>}
    {feedback&&<p role="status">{feedback}</p>}
  </section>
}

function Notifications({desktop,ref:panelRef}:{desktop:DesktopAlerts,ref:Ref<(next:NotificationView)=>void>}){
  const {act,show,execution,openMineGroup,inbox,data,user,members,notify,drafts,visit}=useWork()
  const [fromAccount]=useState(()=>visit.values.has('lookup.entry'))
  const {mode,permission}=useSyncExternalStore(desktop.subscribe,desktop.getSnapshot)
  const [settings,setSettings]=useState(false)
  const settingsButton=useRef<HTMLButtonElement>(null)
  const enabled=permission==='granted'&&mode!=='off'
  function endSettings(){setSettings(false);settingsButton.current?.focus()}
  const {mentionEnabled,volume}=useSyncExternalStore(soundPreferences.subscribe,soundPreferences.getSnapshot)
  const soundLabel=mentionEnabled?'关闭 @我的提示音':'开启 @我的提示音'
  const [view,setView]=usePageState<NotificationView>('notifications.view',{tab:0,query:'',category:'',top:0})
  const {tab,query,category,thread}=view
  const [batch,setBatch]=useState<{targets:ReadTarget[],discussions:number,comments:number,more:boolean}>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState('')
  const feed=useRef<HTMLDivElement>(null)
  const toolbar=useRef<HTMLDivElement>(null)
  const recentId=useId()
  const panel=useTabPanel(tab)
  const current=thread&&execution.reqs.get(thread.id)
  const returnFocus=useRef(view.focus??'')
  useImperativeHandle(panelRef,()=>next=>{
    if(busy||batch||current&&drafts.get(current.id).text){notify('当前内容已保留，请在通知中查看新消息。');return}
    setSettings(false);setError('');setFeedback('');returnFocus.current=next.focus??''
    setView(next)
  })
  function restoreList(){
    if(!feed.current||current)return
    feed.current.scrollTop=view.top
    if(returnFocus.current){
      const button=feed.current.querySelector<HTMLButtonElement>('[data-notice="'+CSS.escape(returnFocus.current)+'"]')
      const target=button??feed.current
      target.focus({preventScroll:true})
      button?.scrollIntoView({block:'nearest'})
      returnFocus.current=''
    }
  }
  useLayoutEffect(restoreList,[current?.id,view.focus])
  function reset(nextTab:number,nextQuery:string,nextCategory=nextTab===tab?category:''){
    setView({tab:nextTab,query:nextQuery,category:nextCategory,top:0})
    setError('');setFeedback('');setBatch(undefined)
    if(feed.current)feed.current.scrollTop=0
  }
  function back(){
    if(thread)returnFocus.current=tab===5?'mention/'+thread.anchor:tab===4&&category?'sent/'+thread.anchor:(tab===4?'history/':'discussion/')+thread.id
    setView({...view,thread:undefined})
  }
  async function save(command:string,payload:Record<string,unknown>,done:()=>void){
    if(busy)return
    setBusy(true);setError('');setFeedback('')
    try{
      await act(command,payload)
      if(toolbar.current)done()
    }catch(problem){
      setError(problem instanceof Error?problem.message:'未能同步已读，请重试')
    }finally{setBusy(false);setBatch(undefined)}
  }
  function mark(targets:ReadTarget[]){
    void save('requirement.readNotices',{notices:targets},()=>{
      setFeedback(targets.length===1?'已标为已读':targets.length+' 项已标为已读')
      feed.current?.focus({preventScroll:true})
    })
  }
  function discuss(next:Thread){
    setView({...view,top:feed.current?.scrollTop||0,thread:next})
    setBatch(undefined);setError('');setFeedback('')
  }
  const outgoing=tab===4&&!!category
  const {actions,messages,followUp,recent,history}=useNotices(outgoing?'':query,current?-1:tab,category,discuss,save)
  const showSent=!current&&tab===4
  const sent=useMemo(()=>showSent?sentMentions(data.requirements,user.id,new Map(members.map(person=>[person.id,person]))):[],
    [showSent,data.requirements,user.id,members])
  // Parsing Markdown and formatting dates can dominate a search on long
  // projects. Build searchable text once per snapshot, only for outgoing mail.
  const outgoingRows=useMemo(()=>outgoing?sent.map(({req,comment,targets,waiting})=>{
    const recipients=targets.map(item=>item.name+' '+item.state).join('、')
    const body=markdownPlainSummary(comment.body)
    const search=[req.id,req.id.replaceAll('-',''),req.title,body,recipients,stamp(comment.time,true)].join(' ').toLowerCase()
    const badge=targets.length===1?targets[0].state:waiting.length?waiting.length+' 位未确认':targets.length+' 位收件人'
    return {req,comment,recipients:targets.length>1?recipients:undefined,body,search,badge,pending:waiting.length>0}
  }):[],[outgoing,sent])
  if(outgoing){
    const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const first=new Map(inbox.threads.map(thread=>[thread.req.id,thread.comments[0].id]))
    for(const {req,comment,recipients,body,search,badge,pending} of outgoingRows){
      if(category==='waiting'&&!pending||!words.every(word=>search.includes(word)))continue
      history.push({key:'sent/'+comment.id,code:req.id,title:req.title,icon:AtSign,badge,time:comment.time,
        tone:pending?'amber':'',meta:body,recipients,
        onClick:()=>discuss(discussionPosition(req,first.get(req.id),comment.id))})
    }
  }
  const unread=actions.filter(row=>row.unread).concat(messages)
  const total=unreadCount(unread)
  const filter=(kind:string)=>kind?unread.filter(row=>row.key.startsWith(kind+'/')):unread
  const choices=categories.map(([kind,label])=>({kind,label,count:unreadCount(filter(kind))}))
    .filter(choice=>choice.count||!choice.kind||category===choice.kind)
  const visible=tab===1?filter(category):tab===0?messages:[]
  const priority=tab===0?actions.filter(row=>!row.unread):actions
  const pendingCount=actions.length+followUp.length
  const unreadActions=actions.length-priority.length
  const groups=[
    {name:'优先处理',rows:tab===0||tab===2?priority:[]},
    {name:'未读消息',rows:tab===0?unread:visible},
    {name:'待跟进',rows:tab===0||tab===2?followUp:[]},
    {name:'近期动态',rows:tab===0||tab===3?recent:[],id:recentId},
    {name:tab===5?'提到我的消息':tab===4&&category?'我发出的提醒':'项目讨论',rows:history}
  ].filter(group=>group.rows.length)
  const eligible=visible.filter(row=>row.read)
  function confirmRead(){
    const targets=eligible.slice(0,500)
    const discussions=targets.filter(row=>row.read?.kind==='discussion')
    setBatch({targets:targets.map(row=>row.read!),discussions:discussions.length,comments:unreadCount(discussions),more:eligible.length>targets.length})
    setError('');setFeedback('')
  }
  const hasQuery=!!query.trim()
  const emptyText=hasQuery?'没有匹配的通知':tab===4&&category==='waiting'?'没有待查看或待签收的提醒':category?'这类消息已读完':tab===1?'未读消息已清空':tab===2?'暂无待处理通知':tab===3?'暂无近期动态':tab===4?'暂无讨论':tab===5?'暂时没有人提到你':'暂无通知'
  return <Popover.Portal><Popover.Content aria-label="通知" className={center.panel+' work-notify'} align="center" side="bottom" sideOffset={12} collisionPadding={12}
    onOpenAutoFocus={event=>{
      // The portal mounts after the parent layout effect. A system click
      // should land on the original message or row, not the first header tool.
      if(view.focus){event.preventDefault();restoreList()}
    }}
    onInteractOutside={()=>visit.values.delete('lookup.entry')}
    onCloseAutoFocus={event=>{
      // A linked record places focus at the selected message, even on the same URL.
      if(fromAccount||visit.values.has('resume')||document.querySelector('[role="dialog"]:not(.work-notify)'))event.preventDefault()
    }}
    onEscapeKeyDown={event=>{
      if(settings){event.preventDefault();endSettings();return}
      if(event.isComposing||busy||document.activeElement?.closest('.discussion-picker,.discussion-input [aria-expanded="true"]')){event.preventDefault();return}
      if(current){event.preventDefault();back()}
      else if(batch){event.preventDefault();setBatch(undefined)}
      else if(query){event.preventDefault();reset(tab,'')}
    }} onKeyDown={event=>{
      if(event.nativeEvent.isComposing||event.altKey||event.metaKey||event.ctrlKey)return
      if(event.key==='/'&&!settings&&!current&&!(event.target instanceof HTMLInputElement)){
        event.preventDefault();toolbar.current?.querySelector('input')?.focus()
      }
    }}>
    <div className={center.header+' notify-heading'}>
      <div>
        <div className={center.heading}><h2>通知</h2><span className={center.count}>{inbox.total}</span></div>
        <p>{inbox.total?inbox.total+' 条未读'+(inbox.mentions?'，其中 '+inbox.mentions+' 条提到了你':''):'没有未读消息'}</p>
      </div>
      <div className="notify-buttons">
        <button type="button" ref={settingsButton} className="notify-screen" data-enabled={enabled} aria-expanded={settings}
          aria-label="桌面提醒" title={enabled?mode==='all'?'桌面提醒 · 全部未读消息':'桌面提醒 · 仅 @我':'桌面提醒 · 未开启'}
          onClick={()=>{desktop.sync();setSettings(!settings)}}>
          {enabled?<MonitorCheck size={16}/>:<Monitor size={16}/>}<span>桌面提醒</span>
        </button>
        <button type="button" className={center.close} aria-label={soundLabel} aria-pressed={mentionEnabled} title={volume?soundLabel:'当前音量为 0，可在外观与音效中调整'}
          data-sound-silent onClick={()=>{soundPreferences.update({mentionEnabled:!mentionEnabled});unlockSoundFromGesture()}}>
          {mentionEnabled&&volume?<Volume2 size={16}/>:<VolumeX size={16}/>}
        </button>
        <Popover.Close aria-label="关闭" className={center.close}><X size={17}/></Popover.Close>
      </div>
    </div>
      {settings&&<DesktopSettings desktop={desktop} back={endSettings}/>}
      {current&&thread?<>
        <div className="notify-thread-heading">
          <Btn size="sm" icon={ArrowLeft} onClick={back}>返回通知</Btn>
          <strong>{current.id} · {current.title}</strong>
          <Link icon={ArrowUpRight} onClick={()=>show(current,1,thread.reading??thread)}>查看原文</Link>
        </div>
        <div className="notify-thread">
          <Discussion key={thread.anchor} r={current} compact position={thread.reading??thread}
            onPosition={reading=>setView({...view,thread:{...thread,reading}})}/>
        </div>
      </>:<>
        <div className="notify-toolbar" ref={toolbar}>
          <Strip labels={tabs} counts={[undefined,total,pendingCount,undefined,undefined,inbox.mentions||undefined]} active={tab} panelId={panel.id} onChange={next=>reset(next,query)}/>
          <div className="notify-tools">
            <SearchBox label="搜索编号、标题、成员或内容" value={query} onChange={value=>reset(tab,value)}/>
            {eligible.length>0&&<button type="button" className={center.markAll} onClick={confirmRead} disabled={busy||!!batch}><CheckCheck size={15}/>批量已读</button>}
          </div>
          {tab===1&&(choices.length>2||category)&&<div className="notify-kinds" role="group" aria-label="未读类型">
            {choices.map(({kind,label,count})=><button type="button" key={kind} aria-pressed={kind===category} onClick={()=>reset(tab,query,kind)}>{label} <span>{count}</span></button>)}
          </div>}
          {tab===4&&!!sent.length&&<div className="notify-kinds" role="group" aria-label="讨论范围">
            <button type="button" aria-pressed={!category} onClick={()=>reset(tab,query,'')}>全部讨论</button>
            <button type="button" aria-pressed={category==='sent'} onClick={()=>reset(tab,query,'sent')}>我发出的 @</button>
            <button type="button" aria-pressed={category==='waiting'} onClick={()=>reset(tab,query,'waiting')}>未读或未签收 <span>{sent.filter(item=>item.waiting.length).length}</span></button>
          </div>}
          {batch&&<div className="notify-confirm" role="group" aria-label="核对已读范围">
            <span>{batch.more&&'本次只处理前 500 项。'}将{hasQuery||category?'匹配的':'当前'}{[batch.discussions&&batch.discussions+' 个讨论中的 '+batch.comments+' 条消息',
              ...(['bodyMention','testDate'] as const).map(kind=>{
                const count=batch.targets.filter(t=>t.kind===kind).length
                return count&&count+(kind==='bodyMention'?' 条正文提及':' 条提测通知')
              })].filter(Boolean).join('、')}标为已读？</span>
            <Btn size="sm" onClick={()=>setBatch(undefined)} disabled={busy}>取消</Btn>
            <Btn size="sm" onClick={()=>mark(batch.targets)} loading={busy} variant="primary">确认已读</Btn>
          </div>}
          {error&&<div role="alert" className="notify-feedback red">{error}</div>}
          {feedback&&<div className="notify-feedback" role="status">{feedback}</div>}
        </div>
        <div className={center.list+' notify-feed'} {...panel} ref={feed}>
          {tab===0&&pendingCount>priority.length&&<div className="notify-breakdown row wrap">
            <Link onClick={()=>reset(2,query)}>查看全部待处理 · {pendingCount}</Link>
            <span>{[priority.length&&'优先处理 '+priority.length,unreadActions&&'未读中 '+unreadActions,followUp.length&&'待跟进 '+followUp.length].filter(Boolean).join(' · ')}</span>
          </div>}
          {!groups.length&&<div className="work-notify-blank" role="status">
            {hasQuery?<Search size={22}/>:tab===1?<CheckCheck size={22}/>:<Bell size={22}/>}
            <b>{emptyText}</b>
            {hasQuery||category?<Link onClick={()=>reset(tab,'','')}>清除筛选</Link>:tab!==0?<Link onClick={()=>reset(0,'')}>查看全部通知</Link>:<span>未读讨论、待确认决定或阻塞提醒会显示在这里。</span>}
            {tab!==4&&<Link onClick={()=>reset(4,query)}>查找历史讨论</Link>}
          </div>}
          {groups.map(({name,id,rows},index)=><section className="work-notify-section" key={name}>
            <div className="work-notify-head" id={id} tabIndex={-1}>
              <h3>{name}</h3><Count n={name==='未读消息'?unreadCount(rows):rows.length}/>
              {rows.some(row=>row.badge==='等我决定')&&<Link onClick={()=>openMineGroup(11)}>等我决定</Link>}
              {tab===0&&index===0&&!id&&recent.length>0&&<SectionLinks items={[[recentId,'近期动态 · '+recent.length]]}/>}
            </div>
            <div className="work-notify-list">{rows.map(row=><NoticeItem key={row.key} row={row} activity={!!id} mark={mark} busy={busy}/>)}</div>
          </section>)}
        </div>
      </>}
  </Popover.Content></Popover.Portal>
}
