import {DiscussionActions} from './DiscussionActions'
import {ScenarioGuide} from './ScenarioGuide'
import {useEffect, useRef, useState} from 'react'
import {History, Send} from 'lucide-react'
import {Textarea} from '../ui'
import {Btn, Link, Who} from './controls'
import {useWork} from './context'
import {ref, stamp, type Requirement} from './model'

export function Discussion({r,compact=false}:{r:Requirement,compact?:boolean}) {
  const {drafts,setDrafts,act,refresh,notify,can}=useWork()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [readError,setReadError]=useState(false)
  const draft=drafts[r.id]??''
  const last=useRef('')
  function mark(){
    if(!r.unread||document.hidden)return
    const key=r.id+'/'+r.revision+'/'+r.comments.length
    if(last.current===key)return
    last.current=key
    setReadError(false)
    act('requirement.read',ref(r)).catch(()=>{last.current='';setReadError(true)})
  }
  useEffect(()=>{mark();document.addEventListener('visibilitychange',mark);return ()=>document.removeEventListener('visibilitychange',mark)},[r.id,r.revision,r.unread])
  async function send(){
    if(!draft.trim()||busy)return
    setBusy(true);setError('')
    try {
      await act('requirement.comment',{...ref(r),body:draft.trim()})
      setDrafts(prev=>({...prev,[r.id]:''}));notify('已添加评论')
    } catch(e:any){setError(e.message);if(e.status===409)await refresh().catch(()=>{})}
    finally {setBusy(false)}
  }
  return <article className={compact?'work-compact-discussion':'prose'}>
    {!compact&&<h2>讨论 · {r.comments.length}</h2>}
    {readError&&<Link onClick={mark}>未能同步已读，重试</Link>}
    {r.comments.map(c=><div className="comment" key={c.id}><div className="row"><Who name={c.by} avatar/><small>{stamp(c.time,true)}</small></div><p className="noteText">{c.body}</p><DiscussionActions r={r} c={c}/></div>)}
    {can('discuss')&&<div className="reply"><Textarea label="添加讨论" placeholder="写下进展或需要确认的问题…" rows={4} disabled={busy} value={draft} onChange={e=>{const value=e.target.value;setDrafts(prev=>({...prev,[r.id]:value}))}}/>
      {error&&<small role="alert" className="red">{error}</small>}
      <div className="row"><span className="grow"/><Btn onClick={send} disabled={!draft.trim()} loading={busy} variant="primary" icon={Send}>发布评论</Btn></div>
    </div>}
  </article>
}
export function HistoryView({r}:{r:Requirement}) {
  return <article className="prose"><h2>操作记录</h2>
    {!r.logs.length&&<p>暂无操作记录</p>}
    {r.logs.toReversed().map((line,i)=><div key={i} className="history row"><History size={17} className="blue"/><b>{line.by}</b><span>{line.action}</span><span className="grow"/><small>{stamp(line.time,true)}</small></div>)}
    {r.history?.length>0&&<><h2>历史修订</h2>{r.history.toReversed().map((entry:any)=><details key={entry.revision}><summary>修订 {entry.revision} · {entry.title} · {entry.version||'未排期'}</summary><p className="noteText">{entry.desc}</p><p>{entry.criteria?.join('、')}</p>{entry.guide&&<><h3>原场景示例 · 已归档</h3><ScenarioGuide g={entry.guide}/></>}</details>)}</>}
    {r.acceptances?.map((a:any)=><div key={a.revision} className="comment"><b>{a.by} · {a.version} · {r.acceptance?.revision===a.revision?'当前验收':'历史验收'}</b><p>{a.evidence}</p><small>{a.tasks?.map((t:any)=>t.id+' '+t.build).join('、')}</small></div>)}
  </article>
}
