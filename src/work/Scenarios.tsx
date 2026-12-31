import {Section} from './Section'
import {useEffect,useRef,useState,type RefObject} from 'react'
import {Alert} from '../ui'
import {Btn,Link} from './controls'
import {useWork} from './context'
import {ref,stamp,type Requirement,type Task} from './model'
import {scenarioLabel,stepText,trace,type Scenario,type Step} from './scenario-data'
import {differences} from './reuse'

type Source={task:Task,revision:number,term:string,round:Record<string,any>}
export function CaptureScenario({frame,source}:{frame:RefObject<HTMLIFrameElement|null>,source:Source}){
  const {act,can,go}=useWork()
  const [open,start]=useState(false)
  const [steps,stepsTo]=useState<Step[]>([])
  const [saved,save]=useState<Scenario>()
  const [busy,setBusy]=useState(false)
  const [error,fail]=useState('')
  const intent=useRef<{key:string,payload:Record<string,unknown>}|null>(null)
  const route=scenarioLabel.safeParse(source.round.path)
  useEffect(()=>{
    if(!open||saved||intent.current)return
    const read=(e:MessageEvent)=>{
      if(e.source!==frame.current?.contentWindow)return
      const entry=trace.safeParse(e.data)
      if(entry.success&&!intent.current)stepsTo(rows=>rows.length<20?[...rows,entry.data.step]:rows)
    }
    window.addEventListener('message',read)
    return ()=>window.removeEventListener('message',read)
  },[open,frame,saved])
  async function commit(){
    if(busy||!source.term||(!steps.length&&!route.success))return
    const box=frame.current?.getBoundingClientRect()
    const device=box&&box.width>=10&&box.height>=10?Math.round(box.width)+' × '+Math.round(box.height)+' px':undefined
    const {task,revision,round,term}=source
    intent.current??={key:crypto.randomUUID(),payload:{...ref(task),scopeRevision:revision,build:round.build,round:round.round,criterion:term,steps,code:round.code,
      ...(device&&{device}),...(route.success&&{path:route.data})}}
    setBusy(true);fail('')
    try{save(await act('scenario.capture',intent.current.payload,intent.current.key))}
    catch(e){if((e as {code?:string}).code!=='OUTCOME_UNKNOWN')intent.current=null;fail((e as Error).message)}
    finally{setBusy(false)}
  }
  if(saved)return <div className="row wrap"><small>已保存场景 · {saved.build}</small>{can('bug')&&<Link onClick={()=>go('bugs','new-case-'+saved.id)}>用此场景报 Bug</Link>}</div>
  return <section className="ref">
    <div className="row wrap"><b>操作场景</b><small role="status">{open?'记录中 · '+steps.length+' / 20 步':'未开始记录'}</small></div>
    <small>只记录预览主动提供的步骤名称。保存前可核对内容。</small>
    {route.success&&<small>当前路径 · {route.data}</small>}
    {open&&(steps.length>0?<ol>{steps.map((s,i)=><li key={i}>{stepText(s)}</li>)}</ol>:<p>{route.success?'还没有步骤，可只保存路径。':'等待预览提供步骤。未接入时可直接提交关联 Bug。'}</p>)}
    {steps.length===20&&<small>已记录前 20 步。</small>}
    {source.term&&<small>验收条件 · {source.term}</small>}
    {error&&<Alert tone="warning" title={error}/>}
    <div className="row wrap">
      {!open&&<Btn size="sm" onClick={()=>start(true)}>记录操作场景</Btn>}
      <Btn size="sm" loading={busy} disabled={!open||!source.term||(!steps.length&&!route.success)} onClick={commit}>保存场景</Btn>
      {!intent.current&&!!steps.length&&<Link onClick={()=>stepsTo(rows=>rows.slice(0,-1))}>撤销上一步</Link>}
      {open&&!intent.current&&<Link onClick={()=>{stepsTo([]);start(false)}}>取消记录</Link>}</div>
  </section>
}

export function ScenarioList({r,task}:{r:Requirement,task?:Task}){
  const {data,can,go,open,show}=useWork()
  const source=r.sourceScenario?data.requirements.flatMap(row=>row.scenarios??[]).find(s=>s.id===r.sourceScenario):undefined
  const rows=(r.scenarios??[]).filter(s=>!task||s.task===task.id)
  if(!rows.length&&(!source||task))return null
  return <Section title={<>操作场景 · {rows.length+(source&&!task?1:0)}</>}>
    {!task&&source&&<p className="noteText">沿用场景 · {source.criterion}　<Link onClick={()=>{const parent=data.requirements.find(x=>x.id===source.req);if(parent)show(parent)}}>来源 {source.req} · {source.build}</Link></p>}
    {rows.toReversed().map(s=><section key={s.id} className="ref"><b>{s.criterion}</b>
      <small>{s.task} · {s.build} · 第 {s.round} 轮 · {s.by} · {stamp(s.time)}</small>
      <p className="noteText">{[s.path,s.device,...s.steps.map(stepText)].filter(Boolean).join('\n')}</p>
      <div className="row wrap">
        {can('bug')&&<Link onClick={()=>go('bugs','new-case-'+s.id)}>用此场景报 Bug</Link>}
        {can('request')&&<Link onClick={()=>open({kind:'create',scenario:s})}>用于新需求</Link>}
      </div>
    </section>)}
  </Section>
}
export function Differences({r}:{r:Requirement}){
  const {data,open}=useWork()
  const rows=differences(r,data.bugs)
  return rows.length>0&&<Section title={<>实现与验证待核对 · {rows.length}</>}>
    {rows.map(({task,reason},i)=><p key={i}><Link onClick={()=>open({kind:'task',req:r,task})}>{task.id}</Link> · {reason}</p>)}
  </Section>
}
