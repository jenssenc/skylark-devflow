import {useEffect,useRef,useState} from 'react'
import {hasDuty} from '../roles'
import {useWork} from './context'
import {Fact,Link,RecordLink,Reference,Sheet,useFields} from './controls'
import {useRevision} from './revision'
import {closed,ref,scheduled,type Requirement} from './model'
import {testDateNoticeActive} from './testDate'

// Capture only the reminder visible when opening. A later one needs its own read.
export function useTaskNotice(workId:string|undefined,requestId?:string){
  const {data,user,act,notify}=useWork()
  const [notice]=useState(()=>data.taskNotices?.find(n=>n.workId===workId&&n.recipientId===user.id&&(!requestId||requestId===n.requestId)))
  const read=useRef(false)
  useEffect(()=>{
    if(!notice||read.current)return
    read.current=true
    void act('task.read',{id:workId,noticeId:notice.id}).catch(()=>notify('任务通知仍未读，可从铃铛再次打开。'))
  },[notice,workId,act,notify])
}

// Sync personal notices when a user opens a requirement directly outside the bell.
export function useRequirementNotices(req:Requirement|undefined,active:boolean){
  const {data,user,act}=useWork()
  const seenDate=useRef('')
  const seenBody=useRef('')
  const seenReject=useRef('')
  useEffect(()=>{
    if(!active||!req||user.kind!=='human'||user.example||user.disabled)return
    const dateNotice=req.testDateNotice
    if(hasDuty(user,'pm')&&testDateNoticeActive(req)&&dateNotice?.pending.includes(user.id)){
      const key=req.id+'/'+dateNotice.revision
      if(seenDate.current!==key){
        seenDate.current=key
        void act('requirement.readTestDate',{...ref(req),noticeRevision:dateNotice.revision}).catch(()=>{seenDate.current=''})
      }
    }
    if(!closed(req)&&req.state!=='已否决'){
      const unread=(data.bodyNotices??[]).filter(n=>n.kind==='requirement'&&n.workId===req.id&&n.recipientId===user.id&&!n.readAt)
      if(unread.length){
        const key=req.id+'/'+unread.map(n=>n.id).sort().join(',')
        if(seenBody.current!==key){
          seenBody.current=key
          void act('requirement.readNotices',{notices:unread.map(n=>({kind:'bodyMention',...ref(req),noticeId:n.id}))}).catch(()=>{seenBody.current=''})
        }
      }
    }
    if(!scheduled(req)&&!closed(req)){
      const unread=(req.rejections??[]).filter(n=>n.recipientId===user.id&&!n.readAt)
      if(unread.length){
        const key=req.id+'/'+unread.map(n=>n.revision).join(',')
        if(seenReject.current!==key){
          seenReject.current=key
          void (async()=>{
            for(const notice of unread){
              await act('requirement.readRejection',{...ref(req),rejectionRevision:notice.revision})
            }
          })().catch(()=>{seenReject.current=''})
        }
      }
    }
  },[active,req,data.bodyNotices,user,act])
}

// Sync unread body mentions when a user opens a bug directly outside the bell.
export function useBugBodyNotices(bug:{id:string,revision:number,state:string}|undefined,active:boolean){
  const {data,user,act}=useWork()
  const seen=useRef('')
  useEffect(()=>{
    if(!active||!bug||user.kind!=='human'||user.example||user.disabled||['已关闭','已撤销'].includes(bug.state))return
    const unread=(data.bodyNotices??[]).filter(n=>n.kind==='bug'&&n.workId===bug.id&&n.recipientId===user.id&&!n.readAt)
    if(!unread.length)return
    const key=bug.id+'/'+unread.map(n=>n.id).sort().join(',')
    if(seen.current===key)return
    seen.current=key
    void act('requirement.readNotices',{notices:unread.map(n=>({kind:'bodyMention',id:bug.id,revision:bug.revision,noticeId:n.id}))}).catch(()=>{seen.current=''})
  },[active,bug,data.bodyNotices,user,act])
}

export function RequirementAssist({initial,create=false,requestId}:{initial:Requirement,create?:boolean,requestId?:string}){
  const {data,user,helpers,act,close,dismiss,notify,show,can}=useWork()
  useTaskNotice(create?undefined:initial.id,requestId)
  const current=data.requirements.find(x=>x.id===initial.id)
  const rev=useRevision(initial,current)
  const [declining,setDeclining]=useState(false)
  const {field,choice,values:v}=useFields({helper:helpers[0]||''})
  const request=requestId?initial.assistance?.find(item=>item.id===requestId):initial.assistance?.at(-1)
  const pending=!!request&&initial.hold?.assistanceId===request.id
  const withdraw=pending&&request?.byId===user.id
  const reply=pending&&request?.recipientId===user.id&&can('discuss')
  const stale=(create||pending)&&initial.hold?.assistanceId!==current?.hold?.assistanceId
  const action=create?'发送协助请求':withdraw?'撤回协助请求':reply?(declining?'确认无法协助':'提交回复'):undefined
  const submit=async()=>{
    if(!create&&!request)throw Error('协助请求不存在，请重新打开')
    const payload=create?{helper:v.helper,reason:v.reason}:{requestId:request?.id,
      outcome:withdraw?'withdraw':declining?'decline':'reply',reason:declining?v.decline:v.result}
    const updated=await act(create?'requirement.assist':'requirement.resume',{...rev.ref,...payload})
    close()
    notify(create?'已通知 '+v.helper+'，可在「我的任务 → 协助请求」撤回。':updated.id+' · '+updated.stage)
  }
  const history=initial.assistance?.filter(item=>item.resolvedAt&&(create||item!==request))??[]
  return <Sheet title={create?'请求协助':withdraw?'等待协助':reply?'处理协助请求':'协助记录'} close={dismiss}
    label={action} submit={action?submit:undefined} disabled={stale||rev.changed||create&&!helpers.includes(v.helper)}
    other={reply?<Link onClick={()=>setDeclining(!declining)}>{declining?'返回回复':'无法协助'}</Link>:undefined}>
    {action&&rev.notice}
    <Reference item={initial}/>
    {create?<>{choice('helper','协作人',helpers)}
      <small>{helpers.length?'对方会收到铃铛通知。等待期间暂停本需求，可随时撤回。':'请先添加有讨论权限的其他项目成员。'}</small>
      {field('reason','需要对方做什么','描述阻塞原因和需要的帮助','area',true)}</>:request&&<>
      <Fact label="协助双方">{request.by} → {request.helper}</Fact>
      <Fact label="需要协助"><span className="noteText">{request.reason}</span></Fact>
      {stale?<small>请求已变化，请重新打开。</small>:withdraw?<small>撤回无需对方确认。其他等待仍保留。</small>:reply?
        declining?field('decline','无法协助的原因','选填，可建议其他协作人','area'):field('result','处理结果','说明结论或给出可用的资料','area',true):
        pending?<small>等待 {request.helper} 回复。</small>:
        <Fact label={request.outcome==='withdraw'?'已撤回':request.outcome==='decline'?'无法协助':'协助回复'}><span className="noteText">{request.resolvedBy} {request.result}</span></Fact>}
      <Link onClick={()=>show(current??initial)}>查看需求</Link>
    </>}
    {history.length>0&&<RecordLink title={'历史协助 · '+history.length+' 条'}>
      {history.map(h=><p key={h.id}>{h.by} → {h.helper} · {h.reason}　{h.outcome==='withdraw'?'已撤回':h.outcome==='decline'?'无法协助':'已回复'} {h.result}</p>)}</RecordLink>}
  </Sheet>
}
