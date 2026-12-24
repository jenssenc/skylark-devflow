import {useEffect,useLayoutEffect,useState} from 'react'
import {Bot, Bug, ChevronRight, Inbox, SquareCheck, Zap} from 'lucide-react'
import {Textarea} from '../ui'
import {AgentFilter} from './RunStatus'
import {useWork} from './context'
import {Create, Empty, Fact, Pick, Reference, SearchBox, Sheet, Status, Strip, Table, Toggle, Tool, Who, useTabPanel} from './controls'
import {canCoordinate,canDevelop,ends,filterQueue,inTab,isPM,ownMaintenance,scheduled,stamp,tabs,type Entity,type Filters,type QueueItem} from './model'
import {Changes} from './Throughput'
import {prioritize} from './updates'
import {useRevision} from './revision'

// Personal maintenance never mounts the delegation console, even on a direct link.
function Maintenance({item}:{item:Entity}){
  const {act,go,notify}=useWork()
  const [evidence,setEvidence]=useState('')
  const rev=useRevision(item,item)
  const m=rev.base
  const close=()=>go('mine')
  return <Sheet title="维护任务" close={close} label="完成维护" disabled={rev.changed||!evidence.trim()} submit={async()=>{
    await act('automation.complete',{...rev.ref,evidence:evidence.trim()})
    close();notify('维护任务已完成')
  }}>
    {rev.notice}<Reference item={{id:m.id,title:m.title}}><Status s={m.state}/></Reference>
    {m.desc&&<p className="noteText">{m.desc}</p>}
    <Fact label="来源">{m.source} · {m.key}</Fact><Fact label="计划时间">{stamp(m.dueAt,true)}</Fact>
    <Fact label="执行者"><Who name={m.owner}/></Fact>
    <Textarea label="完成依据" rows={4} required maxLength={4000} placeholder="记录变更、验证结果和证据引用" value={evidence} onChange={e=>setEvidence(e.target.value)}/>
  </Sheet>
}

export function Mine(){
  const {id,items,mineTab,mineReturn,setMineTab:setTab,open,go,show,data,user,allowedPage,can}=useWork()
  const [f,set]=useState<Filters>(()=>mineReturn.current?.filters??{})
  useLayoutEffect(()=>{
    const previous=mineReturn.current
    if(!previous)return
    mineReturn.current=null
    const main=document.querySelector('.work-mine')
    const canvas=main?.closest('.canvas'),table=main?.querySelector('.tableScroll')
    if(canvas)canvas.scrollTop=previous.top
    if(table)table.scrollLeft=previous.left
    const row=Array.from(main?.querySelectorAll<HTMLElement>('[data-queue-row]')??[])
      .find(node=>node.dataset.queueRow===previous.row)
    // A live update can remove the item while its detail is open.
    const target=row??main?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[mineReturn])
  const preference='devflow.mine.compact-tabs.'+user.id
  const [compactTabs,setCompactTabs]=useState(()=>{
    try{return localStorage.getItem(preference)==='1'}catch{return false}
  })
  const maintenance=id&&data.maintenance.find(m=>m.id===id&&ownMaintenance(data,user,m))
  const dev=canDevelop(user),pm=isPM(user),verify=can('verify')
  const display=tabs.map((_,i)=>i).filter(i=>items.some(row=>row.tab===i)||[0,10].includes(i)||
    i===1&&(dev||canCoordinate(user))||i===3&&can('discuss')||i===4&&(can('plan')||pm&&can('accept'))||
    [2,6,7].includes(i)&&dev||i===5&&verify&&['dev','qa','admin'].includes(user.role)||
    i===8&&verify&&['qa','admin'].includes(user.role)||[9,11].includes(i)&&pm&&can('decide')||[12,13].includes(i)&&allowedPage('agents'))
  // Preserve the original role-based list. Compact mode only removes empty groups.
  const visible=compactTabs?display.filter(i=>i===0||i===10||items.some(row=>row.tab===i)):display
  const tab=visible.includes(mineTab)?mineTab:0
  const active=visible.indexOf(tab)
  const panel=useTabPanel(active)
  useEffect(()=>{if(tab!==mineTab)setTab(tab)},[tab,mineTab,setTab])
  function toggleCompact(next:boolean){
    setCompactTabs(next)
    try{localStorage.setItem(preference,next?'1':'0')}catch{}
  }
  const runs=items.flatMap(x=>x.activity?[x.activity]:[])
  const filtered=filterQueue(items,f)
  const group=tab?filtered.filter(x=>inTab(x,tab)):prioritize(filtered.filter(x=>inTab(x,0)))
  function select(x:QueueItem){
    if(x.route)return go(x.route,x.id)
    if(!x.req)return
    if(x.task)return open({kind:'task',req:x.req,task:x.task})
    if(x.decision)return open({kind:'resolve',req:x.req,decision:x.decision})
    if(x.tab===1)return open({kind:'claim',req:x.req})
    if(x.type==='产品验收')return open({kind:'accept',req:x.req})
    if(scheduled(x.req)){
      const main=document.querySelector('.work-mine')
      mineReturn.current={filters:f,row:x.tab+'-'+x.id,top:main?.closest('.canvas')?.scrollTop??0,
        left:main?.querySelector('.tableScroll')?.scrollLeft??0}
    }
    show(x.req)
  }
  const create=()=>open({kind:'create'})
  const rows=group.map(x=>{
    const Icon=x.route==='bugs'?Bug:x.route==='agents'?Bot:SquareCheck
    return <tr key={x.tab+'-'+x.id} onClick={()=>select(x)}><td><span className="row"><Icon size={16} className="blue"/>{x.type}</span></td>
      <td className="subject"><button className="textbtn" data-queue-row={x.tab+'-'+x.id}>{x.title}</button><small title={x.sub}>{x.sub}</small></td><td><Status s={x.state}/></td>
      <td><Who name={x.owner}/></td><td>{stamp(x.updated)}</td><td><ChevronRight size={15}/></td></tr>
  })
  return <main className="workspace work-mine"><section className="panel inset">
    <div className="mine-tabs row">
      <Strip panelId={panel.id} labels={visible.map(i=>tabs[i])} counts={visible.map(i=>filtered.filter(x=>inTab(x,i)).length)} active={active} onChange={i=>setTab(visible[i])}/>
      <button type="button" role="switch" className="mine-tab-switch" aria-label="精简显示待办分类" aria-checked={compactTabs}
        title="隐藏没有待办的分类，保留全部待办和我发起的" onClick={()=>toggleCompact(!compactTabs)}>
        精简显示<span aria-hidden="true"/>
      </button>
    </div>
    <div className="toolbar"><SearchBox label="搜索待办" value={f.q} onChange={q=>set({...f,q})}/>
      <Pick label="负责人" value={f.owner} values={['未指派',...data.members.map(m=>m.name)]} onChange={owner=>set({...f,owner})} width={120}/>
      <Pick label="全部版本" value={f.version} values={data.versions.map(v=>v.name)} onChange={version=>set({...f,version})}/>
      <Pick label="全部方向" value={f.end} values={[...ends,...items.map(x=>x.end||'')]} onChange={end=>set({...f,end})} width={108}/>
      <AgentFilter rows={runs} value={f.agent} onChange={agent=>{set({...f,agent});if(agent&&tab!==12&&tab!==13)setTab(0)}}/>
      <Toggle label="只看加急" icon={Zap} checked={f.hot} onClick={()=>set({...f,hot:!f.hot})}/><span className="grow"/>
      {allowedPage('agents')&&<Tool label="Agent 授权与运行" icon={Bot} secondary onClick={()=>go('agents')}/>} <Create onClick={create}/></div>
    <div {...panel}>
    {tab===0&&<Changes/>}
    <Table cls="taskTable" cols={['类型','事项','状态','负责人','更新','']} rows={rows} empty={filtered.length!==items.length?<Empty onClick={()=>set({})}/>:tab?<Empty title="该分组暂无事项" detail="可以切换到其他责任分组。" action="查看全部待办" icon={Inbox} onClick={()=>setTab(0)}/>:<Empty title="暂无待办" detail="新任务和需要你处理的事项会在这里显示。" action="查看需求看板" icon={Inbox} onClick={()=>go('board')}/>}/>
    </div>
  </section>
    {id&&(maintenance?<Maintenance key={id} item={maintenance}/>:<Sheet title="维护任务" close={()=>go('mine')}><p>当前没有可由你处理的这项维护任务。</p></Sheet>)}
  </main>
}
