import {useState} from 'react'
import {Bot, Bug, ChevronRight, Inbox, SquareCheck, Zap} from 'lucide-react'
import {AgentFilter} from './RunStatus'
import {useWork} from './context'
import {Create, Empty, Pick, SearchBox, Status, Strip, Table, Toggle, Tool, Who} from './controls'
import {ends,filterQueue,inTab,stamp,tabs,type Filters,type QueueItem} from './model'

export function Mine(){
  const {items,mineTab:tab,setMineTab:setTab,open,go,show,data}=useWork()
  const [f,set]=useState<Filters>({})
  const runs=items.flatMap(x=>x.activity?[x.activity]:[])
  const filtered=filterQueue(items,f)
  const group=filtered.filter(x=>inTab(x,tab))
  function select(x:QueueItem){
    if(x.route)return go(x.route,x.id)
    if(!x.req)return
    if(x.task)return open({kind:'task',req:x.req,task:x.task})
    if(x.decision)return open({kind:'resolve',req:x.req,decision:x.decision})
    if(x.tab===1)return open({kind:'claim',req:x.req})
    if(x.type==='产品验收')return open({kind:'accept',req:x.req})
    show(x.req)
  }
  const create=()=>open({kind:'create'})
  const rows=group.map(x=>{
    const Icon=x.route==='bugs'?Bug:x.route==='agents'?Bot:SquareCheck
    return <tr key={x.tab+'-'+x.id} onClick={()=>select(x)}><td><span className="row"><Icon size={16} className="blue"/>{x.type}</span></td>
      <td className="subject"><button className="textbtn">{x.title}</button><small title={x.sub}>{x.sub}</small></td><td><Status s={x.state}/></td>
      <td><Who name={x.owner}/></td><td>{stamp(x.updated)}</td><td><ChevronRight size={15}/></td></tr>
  })
  return <main className="workspace work-mine"><section className="panel inset"><Strip labels={tabs} counts={tabs.map((_,i)=>filtered.filter(x=>inTab(x,i)).length)} active={tab} onChange={setTab}/>
    <div className="toolbar"><SearchBox label="搜索待办" value={f.q} onChange={q=>set({...f,q})}/>
      <Pick label="负责人" value={f.owner} values={['未指派',...data.members.map(m=>m.name)]} onChange={owner=>set({...f,owner})} width={120}/>
      <Pick label="全部版本" value={f.version} values={data.versions.map(v=>v.name)} onChange={version=>set({...f,version})}/>
      <Pick label="全部方向" value={f.end} values={[...ends,...items.map(x=>x.end||'')]} onChange={end=>set({...f,end})} width={108}/>
      <AgentFilter rows={runs} value={f.agent} onChange={agent=>{set({...f,agent});if(agent&&tab!==12&&tab!==13)setTab(0)}}/>
      <Toggle label="只看加急" icon={Zap} checked={f.hot} onClick={()=>set({...f,hot:!f.hot})}/><span className="grow"/>
      <Tool label="Agent 授权与运行" icon={Bot} secondary onClick={()=>go('agents')}/><Create onClick={create}/></div>
    <Table cls="taskTable" cols={['类型','事项','状态','负责人','更新','']} rows={rows} empty={filtered.length!==items.length?<Empty onClick={()=>set({})}/>:tab?<Empty title="该分组暂无事项" detail="可以切换到其他责任分组。" action="查看全部待办" icon={Inbox} onClick={()=>setTab(0)}/>:<Empty title="暂无待办" detail="新任务和需要你处理的事项会在这里显示。" action="查看需求看板" icon={Inbox} onClick={()=>go('board')}/>}/>
  </section></main>
}
