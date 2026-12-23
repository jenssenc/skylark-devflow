import {Select} from '../ui'
import {useWork} from './context'
import {activityText,visibleActivity,type Activity} from './execution'
import {stamp,type Requirement} from './model'

export function AgentFilter({rows,value,onChange}:{rows:Activity[],value?:string,onChange:(key:string)=>void}){
  const agents=new Map(rows.filter(a=>a.agentId).map(a=>[a.agentId,a.agent]))
  if(!agents.size&&!value)return null
  if(value&&!agents.has(value))agents.set(value,'已无待办')
  return <div className="pick compact work-agent"><Select label="筛选 Agent" value={value||'*'}
    options={[{value:'*',label:'全部 Agent'},...Array.from(agents,([value,label])=>({value,label}))]}
    onValueChange={v=>{if(v)onChange(v==='*'?'':v)}}/></div>
}
export function CardActivity({req}:{req:Requirement}){
  const {execution,boardFilters:f}=useWork()
  const rows=visibleActivity(execution.byRequirement.get(req.id)??[],f.agent,f.takeover)
  const current=rows.filter(row=>row.tab)
  const visible=current.length?current:rows.slice(0,1)
  if(!visible.length)return null
  return <div className="work-activity" title={visible.map(row=>row.agent+' · '+activityText(row)).join('\n')}>
    {visible.slice(0,2).map(row=><small className={'work-clamp'+(row.tab===13?' orange':'')} key={row.run.id}>
      {row.agent} · {activityText(row)}
    </small>)}
    {visible.length>2&&<small>另有 {visible.length-2} 项委托</small>}
  </div>
}
export function RunDetails({row}:{row:Activity}){
  return <><p>{row.reason&&<span className="orange">{row.reason}　</span>}{row.progress||'尚未报告进展'}{row.next&&'　下一步 '+row.next}</p>
    <small>{row.time&&stamp(row.time,true)}{row.run.risk&&' · '+row.run.risk}</small></>
}
