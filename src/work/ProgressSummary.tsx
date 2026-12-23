import {useWork} from './context'
import {Link} from './controls'
import {activityText} from './execution'
import {previewURL,stamp} from './model'
import {useExpiry} from './expiry'

export function ProgressSummary(){
  const {data,execution,open,go,show,allowedPage,can}=useWork()
  const candidates=data.requirements.filter(r=>r.stage!=='已上线').flatMap(req=>req.tasks.flatMap(task=>{
    const delivery=task.rounds?.at(-1)
    return delivery&&previewURL(delivery.preview)&&delivery.build===task.build?[{req,task,delivery}]:[]
  }))
  const now=useExpiry(candidates.map(c=>c.delivery.expiresAt))
  const previews=candidates.filter(({delivery,task})=>(!delivery.expiresAt||Date.parse(delivery.expiresAt)>now)&&
    !delivery.feedback?.length&&delivery.pass!==false&&!task.pendingImpact&&!task.needsReview?.length)
  const delegate=allowedPage('agents')
  const active=delegate?execution.all.filter(a=>a.tab===12||a.tab===13):[]
  const risks=active.filter(a=>a.tab===13||a.run.risk||a.reason)
  const bugs=data.bugs.filter(b=>b.block&&!['已关闭','已撤销'].includes(b.state))
  const missing=data.requirements.flatMap(req=>req.tasks.filter(t=>t.pendingImpact||t.needsReview?.length).map(task=>({req,task})))
  const accepted=data.requirements.filter(r=>['已验收','已上线'].includes(r.stage))
  const reviews=data.proposals.filter(p=>p.state==='待复盘').sort((a,b)=>(a.reviews?.at(-1)?.nextReview||'9999').localeCompare(b.reviews?.at(-1)?.nextReview||'9999'))
  return <>
    <details><summary>可以体验 · {previews.length}</summary>{previews.map(({req,task,delivery})=>
      <p key={task.id}><Link onClick={()=>open({kind:'preview',req,task})}>{task.id} · {task.title} · {delivery.build}</Link></p>)}</details>
    <details><summary>需要关注 · {risks.length+bugs.length+missing.length}</summary>
      {risks.map(a=><p key={a.run.id}><Link onClick={()=>go('agents',a.run.id)}>{a.agent} · {activityText(a)} {a.run.risk}</Link></p>)}
      {bugs.map(b=><p key={b.id}><Link onClick={()=>go('bugs',b.id)}>{b.id} · {b.title} · {b.state}</Link></p>)}
      {missing.map(({req,task})=><p key={task.id}><Link onClick={()=>open({kind:'task',req,task})}>{task.id} · {task.pendingImpact?'影响待核对':'需复验'} · {task.title}</Link></p>)}
    </details>
    {delegate&&<details><summary>执行进展 · {active.length}</summary>{active.map(a=><p key={a.run.id}>
      <Link onClick={()=>go('agents',a.run.id)}>{a.agent} · {activityText(a)}</Link> <small>{stamp(a.time,true)}</small></p>)}</details>}
    <details><summary>已验收或上线 · {accepted.length}</summary>{accepted.map(req=><p key={req.id}>
      <Link onClick={()=>show(req)}>{req.id} · {req.title} · {req.stage}</Link></p>)}</details>
    {can('decide')&&<details><summary>待复盘 · {reviews.length}</summary>{reviews.map(p=><p key={p.id}>
      <Link onClick={()=>go('ideas',p.id)}>{p.id} · {p.title} · {p.reviews?.at(-1)?.nextReview||'未定日期'}</Link></p>)}</details>}
  </>
}
