import {useEffect,useMemo,useRef,useState} from 'react'
import {Link,External} from './controls'
import {useWork} from './context'
import {isPM,ref,stamp,type Entity,type Requirement,type Task} from './model'
import {brief,parallel,signalText} from './brief'
import {mergeUpdates} from './updates'

// The bookmark contains an opaque event ID only. It is distinct from a read
// receipt and never advances for a background tab or an unopened project.
export function Changes({req}:{req?:Requirement}){
  const {data,project,user,show,open,go,items}=useWork()
  const scope='devflow.last.'+project!.id+'.'+user.id+'.'+(req?.id??'mine')
  const latest=data.events.at(-1)?.id
  const prior=useMemo(()=>{try{return localStorage.getItem(scope)??latest}catch{return latest}},[scope])
  useEffect(()=>{
    const save=()=>{try{if(!document.hidden&&latest)localStorage.setItem(scope,latest)}catch{}}
    const timer=setTimeout(save,900)
    document.addEventListener('visibilitychange',save)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',save)}
  },[latest,scope])
  const {blocked,available}=useMemo(()=>req?{blocked:[],available:[]}:parallel(data,user),[data,user,req])
  const start=data.events.findIndex(e=>e.id===prior)
  const relevant=new Set(items.map(x=>x.id))
  const changes=prior?data.events.slice(start+1).flatMap(e=>{
    if(e.actorId===user.id||!e.subject||['automation.renew','agent.heartbeat','requirement.read','decision.ack'].includes(e.type))return []
    const id=data.runs.find(a=>a.id===e.subject)?.workId??e.subject
    const d=data.decisions.find(d=>d.id===id),b=data.bugs.find(b=>b.id===id),v=data.versions.find(v=>v.id===id)
    const r=data.requirements.find(r=>r.id===(d?.req||b?.req||id)||r.tasks.some(t=>t.id===id))
    if(req?r?.id!==req.id:!isPM(user)&&!relevant.has(id)&&b?.author!==user.name&&b?.owner!==user.name&&r?.owner!==user.name&&r?.author!==user.name&&!r?.tasks.some(t=>t.owner===user.name||t.helper===user.name))return []
    if(!r&&!b&&!v)return []
    return [{...e,time:e.time,subject:id,type:'item',original:e.type,r,d,b,v}]
  }):[]
  const rows=mergeUpdates(changes)
  if(!rows.length&&(!blocked.length||req)&&!(prior&&start<0))return null
  return <details className="work-more work-changes">
    <summary>{[rows.length>0&&'上次查看后有 '+rows.length+' 项变化',!req&&blocked.length>0&&blocked.length+' 项在等待',!req&&blocked.length>0&&available.length>0&&available.length+' 项可先做',prior&&start<0&&'仅显示近期变化'].filter(Boolean).join(' · ')}</summary>
    <div className="fields">
      {rows.map(({event:e,count})=>{
        const {r,d,b,v,subject:id}=e,t=r?.tasks.find(x=>x.id===id)
        const state=d?.answer||d?.state||b?.state||v?.state||(e.original==='task.signal'&&t?.signals?.length?signalText(t.signals.at(-1)):t?.state)||
          (e.original==='requirement.comment'?r?.comments.at(-1)?.body:r?.stage)
        return <div className="row wrap" key={id}><Link onClick={()=>{
          if(b)go('bugs',b.id);else if(v)go('versions',v.id);else if(r){
            if(t)open({kind:'task',req:r,task:t});else if(d)open({kind:'resolve',req:r,decision:d});else show(r,e.original==='requirement.comment'?1:0)
          }
        }}>{v?.name||id} · {t?.title||b?.title||d?.title||r?.title} · {state}</Link><small>{count>1?'合并 '+count+' 条 · ':''}{stamp(e.time)}</small></div>
      })}
      {!req&&blocked.map(({r,t,reason})=><div key={t.id}><Link onClick={()=>open({kind:'task',req:r,task:t})}>{t.id} · {t.title}</Link>　等待 {reason}</div>)}
      {!req&&!!blocked.length&&!!available.length&&<div className="row wrap">可先做 {available.slice(0,5).map(({r,t})=><Link key={t.id} onClick={()=>open({kind:'task',req:r,task:t})}>{t.id} · {t.title}</Link>)}</div>}
    </div>
  </details>
}

type Handle={getFile:()=>Promise<File>}
export function ActivityFeed({req,task,editable}:{req:Requirement,task:Task,editable:boolean}){
  const {data,act,show}=useWork()
  const [file,watch]=useState<Handle>()
  const [message,say]=useState('')
  const last=useRef('')
  const pending=useRef<{text:string,operation:string}|undefined>(undefined)
  const facts:Entity[]=task.signals??[]
  const summary=brief(data,req,task)
  const sources=req.comments.flatMap(c=>c.links?.filter(l=>l.id===task.id).map(l=>({c,l}))??[])
  const picker=(window as Window&{showOpenFilePicker?:(options:unknown)=>Promise<Handle[]>}).showOpenFilePicker
  useEffect(()=>{
    if(!file||!editable)return
    let cancelled=false,reading=false
    async function poll(){
      if(document.hidden||reading||cancelled)return
      reading=true
      try{
        const f=await file!.getFile()
        if(f.size>256000)throw Error('文件过大，请仅选当前任务的事件记录')
        const text=await f.text()
        if(cancelled||!text.trim()||last.current===text)return
        const events=text.trim().split(/\r?\n/).map(line=>JSON.parse(line)).map(row=>row.event??row)
        if(events.some(e=>e.task!==task.id)||events.length>100)throw Error('仅支持当前任务的 1～100 条事件')
        if(pending.current&&pending.current.text!==text)throw Error('上次同步结果待核对，请先查看任务记录')
        const operation=pending.current?.operation??crypto.randomUUID()
        pending.current={text,operation}
        const result=await act('task.signal',{...ref(task),events},operation)
        if(cancelled)return
        last.current=text;pending.current=undefined
        say('已同步 '+result.added+' 条记录')
      }catch(e:any){if(!cancelled){say(e instanceof SyntaxError?'请选择连接器生成的事件文件':e.message);watch(undefined);if(e.code!=='OUTCOME_UNKNOWN')pending.current=undefined}}
      finally{reading=false}
    }
    void poll();const timer=setInterval(poll,5000)
    return ()=>{cancelled=true;clearInterval(timer)}
  },[file,editable,task.id,task.revision])
  if(!editable&&!summary.lines.length&&!sources.length&&!summary.waiting.length)return null
  return <details className="work-more"><summary>{facts.length?'开发记录 · '+signalText(facts.at(-1)!):'交接摘要'}{editable&&!facts.length?'与开发记录':''}</summary>
    <div className="fields">{summary.lines.map((s,i)=><small key={i}>{s}</small>)}<b>下一步 · {summary.next}</b>
      {sources.map(({c,l})=><Link key={c.id+l.kind} onClick={()=>show(req,1)}>{l.kind} · {l.build} {c.by} · {c.body}</Link>)}
      {facts.toReversed().map(s=><div key={s.event.key}>{signalText(s)}　<small>{s.by} · {stamp(s.time)}</small> {s.event.preview&&s.event.status==='passed'&&<External url={s.event.preview}>打开预览</External>}</div>)}
      {editable&&<>{file&&picker?<Link onClick={()=>watch(undefined)}>停止同步</Link>:picker?<Link onClick={async()=>{try{watch((await picker({multiple:false}))[0])}catch(e:any){if(e.name!=='AbortError')say('无法打开文件')}}}>同步本机开发记录</Link>:<input type="file" aria-label="导入开发记录" accept=".ndjson,.jsonl,.json" onChange={e=>{const f=e.target.files?.[0];if(f)watch({getFile:async()=>f})}}/>}
        <small>仅读取所选任务的事件文件。{picker?'打开任务期间自动同步更新。':'更新后可重新选择文件。'}不自动交付或登记上线。</small>{message&&<small role="status">{message}</small>}</>}
    </div></details>
}
