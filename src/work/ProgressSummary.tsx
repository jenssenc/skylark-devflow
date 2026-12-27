import {useWork} from './context'
import {previewURL} from './model'
import {useExpiry} from './expiry'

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
  const {data,execution,open,go,allowedPage,can}=useWork()
  const candidates=enabled?data.requirements.filter(r=>r.stage!=='已上线').flatMap(req=>req.tasks.flatMap(task=>{
    const delivery=task.rounds?.at(-1)
    return delivery&&previewURL(delivery.preview)&&delivery.build===task.build?[{req,task,delivery}]:[]
  })):[]
  const now=useExpiry(candidates.map(c=>c.delivery.expiresAt))
  if(!enabled)return []

  const alerts:ProgressAlert[]=[]
  const delegate=allowedPage('agents')
  const active=delegate?execution.all.filter(a=>a.tab===12||a.tab===13):[]
  for(const a of active.filter(a=>a.tab===13||a.run.risk||a.reason)){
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
  for(const {req,task} of data.requirements.flatMap(req=>req.tasks.filter(t=>t.pendingImpact||t.needsReview?.length).map(task=>({req,task})))){
    alerts.push({
      key:'missing/'+task.id,
      code:task.id,
      title:task.title,
      badge:task.pendingImpact?'影响待核对':'需复验',
      tone:'amber',
      onClick:()=>open({kind:'task',req,task})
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
