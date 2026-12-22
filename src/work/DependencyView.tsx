import {useState} from 'react'
import {ArrowRight} from 'lucide-react'
import {Alert, Select} from '../ui'
import {useWork} from './context'
import {Link, Status} from './controls'
import {overlaps, stamp, type Requirement, type Task} from './model'
import {relations} from './relations'

function Node({task,select}:{task:Task, select?:(id:string)=>void}) {
  const content=<><span className="row wrap"><b>{task.id}</b><Status s={task.state}/></span>
    <span>{task.title}</span><small>{task.owner||'未指派'} · {task.end}</small></>
  return select?<button type="button" onClick={()=>select(task.id)}>{content}</button>:<div aria-current="true">{content}</div>
}
export function DependencyView({req}:{req:Requirement}) {
  const {open,data}=useWork()
  const [selected,setSelected]=useState('')
  const task=req.tasks.find(t=>t.id===selected)??req.tasks.find(t=>t.dependsOn?.length)??req.tasks[0]
  if(!task)return null
  const graph=relations(req.tasks,task.id)
  const resources=task.resources??[]
  const expired=task.resourceUntil && Date.parse(task.resourceUntil)<=Date.now()
  const conflicts=expired||task.state==='已完成'?[]:overlaps(data.requirements,task.id,resources)
  return <details className="work-relations work-more"><summary>依赖与工作范围</summary><div className="fields">
    <Select label="查看任务关系" options={req.tasks.map(t=>({value:t.id,label:t.id+' · '+t.title}))} value={task.id} onValueChange={v=>{if(v)setSelected(v)}}/>
    <div className="work-graph">
      <div><small>直接前置</small>{graph.prerequisites.length?graph.prerequisites.map(t=><Node key={t.id} task={t} select={setSelected}/>):<small>无</small>}</div>
      <ArrowRight aria-hidden size={16}/><div><small>当前任务</small><Node task={task}/></div><ArrowRight aria-hidden size={16}/>
      <div><small>直接后续</small>{graph.dependents.length?graph.dependents.map(t=><Node key={t.id} task={t} select={setSelected}/>):<small>无</small>}</div>
    </div>
    {graph.cycle||graph.missing.length?<Alert tone="warning" title="依赖关系不完整">请核对前置任务，暂时无法评估影响。</Alert>:
      <small>含间接依赖，前置 {graph.before.size} 项，后续 {graph.after.size} 项。{graph.recheck.length>0&&'当前交付退回后需复验 '+graph.recheck.map(t=>t.id).join('、')}</small>}
    <span>工作范围　{resources.join('、')||'未声明'}</span>
    {task.resourceUntil&&<small>{expired?'占用已到期':'预计占用至'} {stamp(task.resourceUntil,true)}</small>}
    {conflicts.map(({task:t,common})=><div key={t.id}>
      <Link onClick={()=>{const parent=data.requirements.find(r=>r.tasks.includes(t));if(parent)open({kind:'task',req:parent,task:t})}}>{t.id} · {t.owner}</Link>
      <small>　范围重叠 · {common.join('、')}{t.resourceUntil&&' · 至 '+stamp(t.resourceUntil,true)}</small>
    </div>)}
    <Link onClick={()=>open({kind:'task',req,task})}>查看 {task.id} 任务详情</Link>
  </div></details>
}
