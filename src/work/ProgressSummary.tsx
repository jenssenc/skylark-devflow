import {useWork} from './context'
import {closed,previewExpired,previewURL,scheduled} from './model'
import {useExpiry} from './expiry'
import {isAutomationManager} from '../roles'

export interface ProgressAlert{
  key:string
  code?:string
  title:string
  time?:string
  meta?:string
  badge:string
  tone:'red'|'amber'|'jade'|'gray'
  onClick:()=>void
}

// Surface only actionable PM alerts in the notification dialog; omit zero counts and passive status lists.
export function useProgressAlerts(enabled:boolean):ProgressAlert[]{
  const {data,user,execution,open,show,go,allowedPage,can}=useWork()
  const orders=enabled?data.requirements.filter(r=>r.executionSummary&&!['已验收','已上线'].includes(r.stage)):[]
  const candidates=enabled?data.requirements.filter(r=>scheduled(r)&&!closed(r)&&!r.executionSummary).flatMap(req=>req.tasks.flatMap(task=>{
    const delivery=task.rounds?.at(-1)
    return delivery&&previewURL(delivery.preview)&&delivery.build===task.build?[{req,task,delivery}]:[]
  })):[]
  const now=useExpiry([...candidates.map(c=>c.delivery.expiresAt),...orders.map(req=>req.executionSummary?.expiresAt)])
  if(!enabled)return []

  const alerts:ProgressAlert[]=[]
  const delegate=allowedPage('agents')
  const active=delegate?execution.all.filter(a=>a.tab===12||a.tab===13):[]
  const alertedRunIds=new Set<string>()
  for(const a of active.filter(a=>a.tab===13||a.run.risk||a.reason)){
    alertedRunIds.add(a.run.id)
    alerts.push({
      key:'risk/'+a.run.id,
      code:a.run.workId,
      title:a.agent+' · '+a.state,
      time:a.time,
      meta:[...new Set([a.run.risk,a.reason,a.progress,a.next&&'下一步 '+a.next].filter(Boolean))].join(' · '),
      badge:a.tab===13?'待接管':'需关注',
      tone:'red',
      onClick:()=>go('agents',a.run.id)
    })
  }
  for(const b of data.bugs.filter(b=>b.block&&!['已关闭','已撤销'].includes(b.state))){
    alerts.push({
      key:'bug/'+b.id,
      code:b.id,
      title:b.title,
      meta:b.state,
      badge:'阻塞缺陷',
      tone:'red',
      onClick:()=>go('bugs',b.id)
    })
  }
  for(const {req,task} of data.requirements.filter(req=>scheduled(req)&&!closed(req)).flatMap(req=>req.tasks.filter(t=>t.pendingImpact||t.needsReview?.length).map(task=>({req,task})))){
    alerts.push({
      key:'missing/'+task.id,
      code:task.id,
      title:task.title,
      badge:task.pendingImpact?'影响待核对':'需复验',
      tone:'amber',
      onClick:()=>open({kind:'task',req,task})
    })
  }
  for(const req of orders){
    const s=req.executionSummary!
    if(s.notice&&!alertedRunIds.has(s.notice.runId)){
      alerts.push({
        key:'order-notice/'+req.id+'/'+s.notice.runId,
        code:s.notice.workId,
        title:req.title,
        meta:s.notice.reason,
        badge:'需核对',
        tone:'red',
        time:req.updated,
        onClick:()=>delegate?go('agents',s.notice!.runId):show(req)
      })
    }
    if(!s.verified&&!s.active&&(s.missing.length>0||s.independent===false||(s.state&&/上限|超限|未核实|未核清|变化|暂停/.test(s.state)))){
      const detail=s.missing.length?'缺少'+s.missing.map(role=>({plan:'协调',develop:'开发',verify:'测试'}[role])).join('、')+'授权':
        s.independent===false?'还需独立的测试端':s.state
      alerts.push({
        key:'order-stop/'+req.id,
        code:req.id,
        title:req.title,
        meta:detail,
        badge:'自主受阻',
        tone:'amber',
        time:req.updated,
        onClick:()=>isAutomationManager(user)&&delegate&&/上限|超限|未核实|暂停/.test(detail)?go('agents','policy:requirement:'+req.id):show(req)
      })
    }
    if(s.verified&&s.preview&&!previewExpired(s,now)&&can('accept'))alerts.push({
      key:'candidate/'+req.id,code:req.id,title:req.title,meta:'组合版本 '+s.build+' · '+s.checks+' 条已回归',
      badge:'可体验',tone:'jade',time:req.updated,onClick:()=>open({kind:'preview',req})
    })
    else if(s.verified&&previewExpired(s,now)&&can('accept'))alerts.push({
      key:'candidate-expired/'+req.id,code:req.id,title:req.title,meta:'组合版本 '+s.build+' 预览已过期，可查看验证记录',
      badge:'预览过期',tone:'amber',time:req.updated,onClick:()=>show(req)
    })
  }
  const previews=candidates.filter(({delivery,task})=>(!delivery.expiresAt||Date.parse(delivery.expiresAt)>now)&&
    !delivery.feedback?.length&&delivery.pass!==false&&!task.pendingImpact&&!task.needsReview?.length)
  for(const {req,task,delivery} of previews){
    alerts.push({
      key:'preview/'+task.id,
      code:task.id,
      title:task.title,
      meta:delivery.build,
      badge:'可体验',
      tone:'jade',
      onClick:()=>open({kind:'preview',req,task})
    })
  }
  if(can('decide')){
    const reviews=data.proposals.filter(p=>p.state==='待复盘').sort((a,b)=>(a.reviews?.at(-1)?.nextReview||'9999').localeCompare(b.reviews?.at(-1)?.nextReview||'9999'))
    for(const p of reviews){
      alerts.push({
        key:'review/'+p.id,
        code:p.id,
        title:p.title,
        meta:p.reviews?.at(-1)?.nextReview||'未定日期',
        badge:'待复盘',
        tone:'gray',
        onClick:()=>go('ideas',p.id)
      })
    }
  }
  return alerts
}

export function ProgressSummary(){
  const alerts=useProgressAlerts(true)
  if(!alerts.length)return null
  return <div className="work-notify-list">{alerts.map(item=>
    <button type="button" key={item.key} className="work-notify-item work-notify-row" onClick={item.onClick}>
      <span className="work-notify-main">
        <span className="work-notify-top">{item.code&&<span className="work-notify-code">{item.code}</span>}<span className="work-notify-title">{item.title}</span></span>
        {item.meta&&<span className="work-notify-meta">{item.meta}</span>}
      </span>
      <span className="work-notify-side"><span className={'pill '+item.tone}>{item.badge}</span></span>
    </button>
  )}</div>
}
