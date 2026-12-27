import {permitsDuty} from '../roles'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Bot, Bug, ChevronRight, Clock3, Inbox, SquareCheck, Zap} from 'lucide-react'
import {Textarea} from '../ui'
import {CopyButton} from '@arc/copy-button/copy-button'
import {AgentFilter} from './RunStatus'
import {useWork} from './context'
import {Btn,Count,Create, Empty, Fact, JumpMenu, Pick, Reference, SearchBox, Sheet, Status, Strip, Table, Toggle, Tool, Who, useTabPanel} from './controls'
import {InlineHoursField,useInlineHours} from '../wh/InlineHours'
import {canWh} from '../wh/api'
import {TestDateHint} from '../wh/TestDateField'
import {canWork,canDevelop,ends,filterQueue,inTab,isPM,ownMaintenance,scheduled,stamp,tabs,type Entity,type Filters,type QueueItem} from './model'
import {Detail} from './Iteration'
import {Changes} from './Throughput'
import {prioritize} from './updates'
import {useRevision} from './revision'
import {usePageState} from '../client'
import {ReturnLink} from './controls'

// Personal maintenance never mounts the delegation console, even on a direct link.
function Maintenance({item,onComplete}:{item:Entity;onComplete:(m:Entity)=>void}){
  const {act,go,notify}=useWork()
  const [evidence,setEvidence]=useState('')
  const [hoursInput,setHoursInput]=useState('')
  const [hoursError,setHoursError]=useState('')
  const [done,setDone]=useState(false)
  const completed=useRef(false)
  const inlineHours=useInlineHours(hoursInput,setHoursInput)
  const rev=useRevision(item,item)
  const m=rev.base
  const close=()=>go('mine')
  return <Sheet title="维护任务" close={close} label={done?'重试登记工时':'完成维护'} disabled={!done&&(rev.changed||!evidence.trim())} submit={async()=>{
    const preErr=inlineHours.validateBeforeParent()
    if(preErr)throw Error(preErr)
    if(!completed.current){
      await act('automation.complete',{...rev.ref,evidence:evidence.trim()})
      completed.current=true
      setDone(true)
      onComplete(m)
    }
    try{
      const h=await inlineHours.submitHours({targetKind:'maintenance',targetId:m.id,workKind:'技术维护',note:evidence.trim()})
      close();notify(h.skipped?'维护任务已完成':'维护任务已完成，已登记 '+h.personDays+' 人天')
    }catch(e:any){
      setHoursError(e.message)
    }
  }}>
    {!done&&rev.notice}<Reference item={{id:m.id,title:m.title}}><Status s={done?'已完成':m.state}/></Reference>
    {m.desc&&<p className="noteText">{m.desc}</p>}
    <Fact label="来源">{m.source} · {m.key}</Fact><Fact label="计划时间">{stamp(m.dueAt,true)}</Fact>
    <Fact label="执行者"><Who name={m.owner}/></Fact>
    {!done&&<Textarea label="完成依据" rows={4} required maxLength={4000} placeholder="记录变更、验证结果和证据引用" value={evidence} onChange={e=>setEvidence(e.target.value)}/>}
    <InlineHoursField state={inlineHours} hoursError={hoursError}/>
  </Sheet>
}

function QueueMeta({item}:{item:QueueItem}){
  const {notify}=useWork()
  const {task,sub,req}=item
  const token=[task?.code,task?.build].find(value=>value&&value.length>24&&sub.split('　').includes(value))
  const short=token&&token.slice(0,token.startsWith('sha256:')?17:10)+'…'
  return <small title={sub}>{token&&short?sub.replace(token,short):sub}
    {token&&<span className="queue-copy" onClick={e=>e.stopPropagation()}><CopyButton iconOnly variant="plain" value={token} label="复制完整标识" onCopied={()=>notify('已复制完整标识')}/></span>}
    {req&&<TestDateHint req={req}/>}</small>
}

export function Mine(){
  const {id,items,mineTab,mineDetail,selected,setMineTab,mineFilters:f,setMineFilters:setFilters,open,go,show,data,user,allowedPage,can}=useWork()
  const [focus,setFocus]=usePageState('mine.focus',false)
  const previous=useRef<{row:string;top:number;left:number}|null>(null)
  const categories=useRef<HTMLDivElement>(null)
  const detail=selected?.req&&scheduled(selected.req)?selected.req:undefined
  function leaveDetail(){
    previous.current=null
    go('mine')
  }
  const setTab=(next:number)=>{
    if(mineDetail)leaveDetail()
    setMineTab(next)
  }
  const set=(next:Filters)=>{
    if(detail&&!filterQueue(items,next).some(x=>inTab(x,mineTab)&&x.req?.id===detail.id))leaveDetail()
    setFilters(next)
  }
  useLayoutEffect(()=>{
    const main=document.querySelector('.work-mine')
    if(id){
      if(detail){
        main?.querySelector('.reqscroll .selected')?.scrollIntoView({block:'nearest',inline:'nearest'})
        main?.querySelector<HTMLElement>('.detailTitle h2')?.focus({preventScroll:true})
      }
      return
    }
    setFocus(false)
    const saved=previous.current
    if(!saved)return
    const canvas=main?.closest('.canvas'),table=main?.querySelector('.tableScroll')
    if(canvas)canvas.scrollTop=saved.top
    if(table)table.scrollLeft=saved.left
    const row=Array.from(main?.querySelectorAll<HTMLElement>('[data-queue-row]')??[])
      .find(node=>node.dataset.queueRow===saved.row)
    // A live update can remove the item while its detail is open.
    const target=row??main?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[id,detail?.id])
  const preference='devflow.mine.compact-tabs.'+user.id
  const [compactTabs,setCompactTabs]=useState(()=>{
    try{return localStorage.getItem(preference)==='1'}catch{return false}
  })
  const [heldMaint,setHeldMaint]=useState<Entity|null>(null)
  useEffect(()=>{if(!id&&heldMaint)setHeldMaint(null)},[id,heldMaint])
  const maintenance=id&&(data.maintenance.find(m=>m.id===id&&ownMaintenance(data,user,m))||(heldMaint?.id===id?heldMaint:undefined))
  const dev=canDevelop(user),pm=isPM(user),verify=can('verify')
  const occupied=useMemo(()=>new Set(items.map(row=>row.tab)),[items])
  const display=tabs.map((_,i)=>i).filter(i=>occupied.has(i)||[0,10].includes(i)||
    [1,2,6].includes(i)&&canWork(user)||i===3&&can('discuss')||i===4&&(can('plan')||pm&&can('accept'))||
    i===7&&dev||i===5&&verify&&permitsDuty(user,'verify','dev','qa')||
    i===8&&verify&&permitsDuty(user,'verify','qa')||[9,11].includes(i)&&pm&&can('decide')||[12,13].includes(i)&&(pm&&can('delegate')||data.agents.some(a=>a.issuedBy===user.id)))
  // Preserve the original role-based list. Compact mode only removes empty groups.
  const visible=compactTabs?display.filter(i=>i===0||i===10||occupied.has(i)):display
  const tab=visible.includes(mineTab)?mineTab:0
  const active=visible.indexOf(tab)
  const panel=useTabPanel(active)
  useLayoutEffect(()=>{
    const list=categories.current?.querySelector<HTMLElement>('[role=tablist]')
    const viewport=list?.parentElement
    if(!list||!viewport)return
    const observer=new ResizeObserver(()=>{
      const item=list.querySelector('[aria-selected=true]')?.getBoundingClientRect()
      if(!item||!viewport.clientWidth)return
      const bounds=viewport.getBoundingClientRect()
      if(item.left<bounds.left+34||item.right>bounds.right-34)
        viewport.scrollLeft+=(item.left+item.right-bounds.left-bounds.right)/2
    })
    observer.observe(viewport)
    observer.observe(list)
    return ()=>observer.disconnect()
  },[active])
  useEffect(()=>{if(tab!==mineTab)setMineTab(tab)},[tab,mineTab,setMineTab])
  function toggleCompact(next:boolean){
    setCompactTabs(next)
    try{localStorage.setItem(preference,next?'1':'0')}catch{}
  }
  const runs=useMemo(()=>items.flatMap(x=>x.activity?[x.activity]:[]),[items])
  const filtered=useMemo(()=>filterQueue(items,f),[items,f])
  const counts=useMemo(()=>{
    const totals=tabs.map(()=>0)
    for(const row of filtered){
      if(inTab(row,0))totals[0]++
      if(row.tab)totals[row.tab]++
    }
    return totals
  },[filtered])
  const group=useMemo(()=>tab?filtered.filter(x=>inTab(x,tab)):prioritize(filtered.filter(x=>inTab(x,0))),[filtered,tab])
  const current=detail&&(group.find(x=>x.req?.id===detail.id&&x.tab+'-'+x.id===previous.current?.row)??
    group.find(x=>x.id===detail.id)??group.find(x=>x.req?.id===detail.id))
  function select(x:QueueItem){
    const main=document.querySelector('.work-mine')
    previous.current={row:x.tab+'-'+x.id,top:detail?previous.current?.top??0:main?.closest('.canvas')?.scrollTop??0,
      left:detail?previous.current?.left??0:main?.querySelector('.tableScroll')?.scrollLeft??0}
    if(x.route)return go(x.route,x.id)
    if(!x.req)return
    if(x.task)return open({kind:'task',req:x.req,task:x.task})
    if(x.decision)return open({kind:'resolve',req:x.req,decision:x.decision})
    if(x.tab===1)return open({kind:'claim',req:x.req})
    if(x.type==='产品验收'||x.type==='核对验收依据')return open({kind:'accept',req:x.req})
    show(x.req)
  }
  const create=()=>open({kind:'create'})
  const rows=detail?[]:group.map(x=>{
    const Icon=x.route==='bugs'?Bug:x.route==='agents'?Bot:SquareCheck
    return <tr key={x.tab+'-'+x.id} onClick={()=>select(x)}><td><span className="row"><Icon size={16} className="blue"/>{x.type}</span></td>
      <td className="subject"><button className="textbtn" data-queue-row={x.tab+'-'+x.id}>{x.title}</button><QueueMeta item={x}/></td><td><Status s={x.state}/></td>
      <td><Who name={x.owner}/></td><td>{stamp(x.updated)}</td><td><ChevronRight size={15}/></td></tr>
  })
  return <main className={'workspace work-mine'+(detail?' iter work-iter'+(focus?' focus':''):'')}><section className="panel inset">
    <div className="mine-tabs row" ref={categories}>
      <Strip panelId={panel.id} labels={visible.map(i=>tabs[i])} counts={visible.map(i=>counts[i])} active={active} onChange={i=>setTab(visible[i])}/>
      <JumpMenu title="全部分类" caption="分类" labels={visible.map(i=>tabs[i])} counts={visible.map(i=>counts[i])} active={active} onChange={i=>setTab(visible[i])}/>
      <button type="button" role="switch" className="mine-tab-switch" aria-label="精简显示待办分类" aria-checked={compactTabs}
        title="隐藏没有待办的分类，保留全部待办和我发起的" onClick={()=>toggleCompact(!compactTabs)}>
        精简显示<span aria-hidden="true"/>
      </button>
    </div>
    <div className="toolbar"><ReturnLink/><SearchBox label="搜索待办" value={f.q} onChange={q=>set({...f,q})}/>
      <Pick label="负责人" value={f.owner} values={['未指派',...data.members.map(m=>m.name)]} onChange={owner=>set({...f,owner})} width={120}/>
      <Pick label="全部版本" value={f.version} values={data.versions.map(v=>v.name)} onChange={version=>set({...f,version})}/>
      <Pick label="全部方向" value={f.end} values={[...ends,...items.map(x=>x.end||'')]} onChange={end=>set({...f,end})} width={108}/>
      <AgentFilter rows={runs} value={f.agent} onChange={agent=>{set({...f,agent});if(agent&&tab!==12&&tab!==13)setTab(0)}}/>
      <Toggle label="只看加急" icon={Zap} checked={f.hot} onClick={()=>set({...f,hot:!f.hot})}/><span className="grow"/>
      {allowedPage('agents')&&<Tool label="Agent 授权与运行" icon={Bot} secondary onClick={()=>go('agents')}/>}
      {canWh(user,'wh_log')&&<Btn icon={Clock3} onClick={()=>go('wh-week')}>我的工时</Btn>}
      <Create onClick={create}/></div>
    </section>
    {detail?<div {...panel} className="iterGrid">
      <aside className="panel reqrail" aria-label={tabs[tab]}>
        <h3 className="row"><SquareCheck size={16}/>{tabs[tab]}<Count n={group.length}/></h3>
        <div className="reqscroll">{group.map(x=><button key={x.tab+'-'+x.id} onClick={()=>select(x)}
          className={current===x?'selected':''} aria-current={current===x?'true':undefined} title={x.title}>
          <span>{x.title}</span>
          <small>{x.id} · {x.type}</small><Status s={x.state}/>
        </button>)}
        {!group.length&&<small>当前分类暂无匹配事项</small>}</div>
      </aside>
      <Detail key={detail.id} r={detail} focus={focus} setFocus={setFocus}/>
    </div>:<div {...panel} className="panel inset mine-results">
    {tab===0&&<Changes/>}
    <Table cls="taskTable" cols={['类型','事项','状态','负责人','更新','']} rows={rows} empty={filtered.length!==items.length?<Empty onClick={()=>set({})}/>:tab?<Empty title="该分组暂无事项" detail="可以切换到其他责任分组。" action="查看全部待办" icon={Inbox} onClick={()=>setTab(0)}/>:<Empty title="暂无待办" detail="新任务和需要你处理的事项会在这里显示。" action="查看需求看板" icon={Inbox} onClick={()=>go('board')}/>}/>
    </div>}
    {mineDetail&&!selected?.req&&<Sheet title="事项不可用" close={()=>go('mine')}><p>请检查当前项目和访问权限。</p></Sheet>}
    {id&&!mineDetail&&(maintenance?<Maintenance key={id} item={maintenance} onComplete={setHeldMaint}/>:<Sheet title="维护任务" close={()=>go('mine')}><p>当前没有可由你处理的这项维护任务。</p></Sheet>)}
  </main>
}
