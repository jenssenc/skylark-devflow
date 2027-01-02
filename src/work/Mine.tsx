import {permitsDuty} from '../roles'
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Bot, Bug, ChevronDown, ChevronUp, Clock3, Code2, FileText, Inbox, SquareCheck, Zap} from 'lucide-react'
import {Textarea} from '../ui'
import {CopyButton} from '@arc/copy-button/copy-button'
import {AgentFilter} from './RunStatus'
import {executionState} from './execution'
import {useExpiry} from './expiry'
import {useWork} from './context'
import {Btn,Count,Create, Empty, Fact, JumpMenu, Pick, Reference, SearchBox, Sheet, Status, Strip, Table, Toggle, Tool, Who, useTabPanel} from './controls'
import {canWh,useInlineHours} from '../workHours'
import {TestDateHint} from './TestDateField'
import {canWork,canDevelop,ends,filterQueue,inTab,isPM,ownMaintenance,scheduled,stamp,tabs,unique,type Entity,type Filters,type QueueItem} from './model'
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
  const inlineHours=useInlineHours(hoursInput,setHoursInput,{targetKind:'maintenance',targetId:item.id})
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
    {inlineHours.fields(hoursError)}
  </Sheet>
}

function QueueType({item,compact=false}:{item:QueueItem,compact?:boolean}){
  const demand=item.type==='需求',development=item.type==='开发任务'
  if(compact&&!demand&&!development)return item.type
  const Icon=demand?FileText:development?Code2:item.route==='bugs'?Bug:item.route==='agents'?Bot:SquareCheck
  const tone=demand?'mine-kind blue':development?'mine-kind jade':'row'
  const size=demand||development?(compact?12:14):(compact?13:16)
  return <span className={tone}><Icon size={size} className={demand||development?undefined:'blue'} aria-hidden/>{item.type}</span>
}

function QueueMeta({item}:{item:QueueItem}){
  const {notify}=useWork()
  const {task,sub,req}=item
  const now=useExpiry([req?.id===item.id&&req.executionSummary?.verified===false?req.executionSummary.expiresAt:undefined])
  const token=[task?.code,task?.build].find(value=>value&&value.length>24&&sub.split('　').includes(value))
  const short=token&&token.slice(0,token.startsWith('sha256:')?17:10)+'…'
  return <small title={sub}>{token&&short?sub.replace(token,short):sub}
    {token&&<span className="queue-copy" onClick={e=>e.stopPropagation()}><CopyButton iconOnly variant="plain" value={token} label="复制完整标识" onCopied={()=>notify('已复制完整标识')}/></span>}
    {req?.executionSummary&&item.id===req.id&&<span>　{executionState(req,now)}</span>}
    {task&&!task.direct?task.expectedTestDate&&<span>　子任务预计提测 {task.expectedTestDate}</span>:req&&<TestDateHint req={req}/>}</small>
}

export function Mine(){
  const {id,items,mineTab,mineDetail,selected,setMineTab,mineFilters:f,setMineFilters:setFilters,open,go,show,data,user,allowedPage,can,dialog,fromDiscussion}=useWork()
  const [focus,setFocus]=usePageState('mine.focus',false)
  const [optionsOpen,setOptionsOpen]=useState(false)
  const more=useRef<HTMLButtonElement>(null)
  const filterCount=[f.queueType,f.owner,f.version,f.end,f.agent,f.hot].filter(Boolean).length
  const previous=useRef<{row:string;top:number;left:number}|null>(null)
  const categories=useRef<HTMLDivElement>(null)
  // A live update can arrive before the scheduling receipt. Keep a single
  // discussion mounted until evaluation hands off its reading position.
  const detail=dialog?.kind!=='evaluate'&&selected?.req&&scheduled(selected.req)?selected.req:undefined
  function leaveDetail(){
    previous.current=null
    go('mine')
  }
  const setTab=(next:number)=>{
    if(mineDetail)leaveDetail()
    if(next!==mineTab&&f.queueType)setFilters({...f,queueType:''})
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
    setOptionsOpen(false)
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
  const types=useMemo(()=>unique([...(tab===1?['需求','开发任务']:[]),
    ...items.filter(item=>inTab(item,tab)).map(item=>item.type),f.queueType||'']),[items,tab,f.queueType])
  const filtered=useMemo(()=>filterQueue(items,{...f,queueType:''}),[items,f])
  const group=useMemo(()=>{
    const rows=filtered.filter(item=>inTab(item,tab)&&(!f.queueType||item.type===f.queueType))
    return tab?rows:prioritize(rows)
  },[filtered,tab,f.queueType])
  const counts=useMemo(()=>{
    const totals=tabs.map(()=>0)
    for(const row of filtered){
      if(inTab(row,0))totals[0]++
      if(row.tab)totals[row.tab]++
    }
    totals[tab]=group.length
    return totals
  },[filtered,tab,group])
  const current=detail&&(group.find(x=>x.req?.id===detail.id&&x.tab+'-'+x.id===previous.current?.row)??
    group.find(x=>x.id===detail.id)??group.find(x=>x.req?.id===detail.id))
  const hasQuickDialog=(x:QueueItem)=>!x.route&&!!x.req&&(
    x.tab===3&&!x.task&&!!x.req.hold?.assistanceId||!!x.task||!!x.decision||x.tab===1||
    x.type==='产品验收'||x.type==='核对验收依据'
  )
  const nextAction=(x:QueueItem)=>x.decision?'答复':x.tab===1?'领取':x.tab===2?'交付':x.tab===3&&x.type==='待我协助'?'答复':x.tab===5?'联调':x.tab===6?'返工':x.tab===8?'验证':x.type==='产品验收'?'验收':x.tab===4?'核对':'查看'
  function remember(x:QueueItem){
    const main=document.querySelector('.work-mine')
    previous.current={row:x.tab+'-'+x.id,top:detail?previous.current?.top??0:main?.closest('.canvas')?.scrollTop??0,
      left:detail?previous.current?.left??0:main?.querySelector('.tableScroll')?.scrollLeft??0}
  }
  function openOrigin(x:QueueItem){
    remember(x)
    if(x.route)return go(x.route,x.id)
    if(x.req)return show(x.req)
  }
  function select(x:QueueItem){
    remember(x)
    if(x.route)return go(x.route,x.id)
    if(!x.req)return
    if(x.tab===3&&!x.task&&x.req.hold?.assistanceId)return open({kind:'reqAssist',req:x.req})
    if(x.task)return open({kind:'task',req:x.req,task:x.task})
    if(x.decision)return open({kind:'resolve',req:x.req,decision:x.decision})
    if(x.tab===1)return open({kind:'claim',req:x.req})
    if(x.type==='产品验收'||x.type==='核对验收依据')return open({kind:'accept',req:x.req})
    show(x.req)
  }
  const create=()=>open({kind:'create'})
  const rows=detail?[]:group.map(x=>{
    const quick=hasQuickDialog(x)
    const verb=nextAction(x)
    return <tr key={x.tab+'-'+x.id} onClick={()=>openOrigin(x)}><td><QueueType item={x}/></td>
      <td className="subject"><button type="button" className="textbtn" data-queue-row={x.tab+'-'+x.id}
        title={x.route?'查看原文':'查看需求'}
        onClick={e=>{e.stopPropagation();openOrigin(x)}}>{x.title}</button><QueueMeta item={x}/></td>
      <td><Status s={x.state}/></td>
      <td><Who name={x.owner}/></td><td>{stamp(x.updated)}</td>
      <td><button type="button" className="mine-row-act" aria-label={(quick?verb:'查看')+' · '+x.title}
        onClick={e=>{e.stopPropagation();select(x)}}>{quick?verb:'查看'}</button></td></tr>
  })
  const matchedTabs=visible.filter(index=>index>0&&index!==tab&&counts[index]>0)
  const crossTabTarget=!f.queueType&&filtered.length>0?(
    matchedTabs.length===1?matchedTabs[0]:tab!==0&&counts[0]>0?0:matchedTabs[0]
  ):undefined
  const emptyState=f.queueType||filtered.length!==items.length?(
    crossTabTarget!==undefined
      ?<Empty title={'「'+tabs[tab]+'」无匹配项'}
          detail={(crossTabTarget===0?'全部待办中有 '+counts[0]:'「'+tabs[crossTabTarget]+'」有 '+counts[crossTabTarget])+' 条符合当前条件的事项。'}
          action={crossTabTarget===0?'查看全部待办':'查看「'+tabs[crossTabTarget]+'」'}
          onClick={()=>setTab(crossTabTarget)}
          secondary={{label:'清除筛选',onClick:()=>set({})}}/>
      :<Empty onClick={()=>set({})}/>
  ):!items.length?<Empty title="暂无待办" detail="新任务和需要你处理的事项会在这里显示。" action="查看需求看板" icon={Inbox} onClick={()=>go('board')}/>
    :tab?<Empty title="该分组暂无事项" detail="可以切换到其他责任分组。" action="查看全部待办" icon={Inbox} onClick={()=>setTab(0)}/>
    :<Empty title="暂无待办" detail="新任务和需要你处理的事项会在这里显示。" action="查看需求看板" icon={Inbox} onClick={()=>go('board')}/>
  return <main className={'workspace work-mine'+(detail?' iter work-iter'+(focus?' focus':''):'')}><section className="panel inset">
    <div className="mine-tabs row" ref={categories}>
      <Strip panelId={panel.id} labels={visible.map(i=>tabs[i])} counts={visible.map(i=>counts[i])} active={active} onChange={i=>setTab(visible[i])}/>
      <JumpMenu title="全部分类" caption="分类" labels={visible.map(i=>tabs[i])} counts={visible.map(i=>counts[i])} active={active} onChange={i=>setTab(visible[i])}/>
      <button type="button" role="switch" className="mine-tab-switch" aria-label="精简显示待办分类" aria-checked={compactTabs}
        title="隐藏没有待办的分类，保留全部待办和我发起的" onClick={()=>toggleCompact(!compactTabs)}>
        精简显示<span aria-hidden="true"/>
      </button>
    </div>
    <div className="toolbar mine-tools" onKeyDown={event=>{
      // Escape in a portalled Select belongs to the menu first.
      if(event.key!=='Escape'||event.defaultPrevented||!optionsOpen||!more.current?.offsetWidth||
          !event.currentTarget.contains(event.target as Node)||event.target instanceof HTMLInputElement)return
      event.preventDefault()
      setOptionsOpen(false)
      more.current.focus()
    }}>
      {!fromDiscussion&&<ReturnLink/>}
      <SearchBox label="搜索待办" value={f.q} onChange={q=>set({...f,q})}/>
      {detail&&<Btn ref={more} className="mine-more" aria-controls="mine-options" aria-expanded={optionsOpen}
        onClick={()=>setOptionsOpen(!optionsOpen)}>筛选与操作{filterCount>0&&<Count n={filterCount}/>}
        {optionsOpen?<ChevronUp size={14} aria-hidden/>:<ChevronDown size={14} aria-hidden/>}</Btn>}
      <div id="mine-options" className="mine-options">
        {(types.length>1||!!f.queueType)&&<Pick label="全部类型" value={f.queueType} values={types} onChange={queueType=>set({...f,queueType})} width={112}/>}
        <Pick label="负责人" value={f.owner} values={['未指派',...data.members.map(m=>m.name)]} onChange={owner=>set({...f,owner})} width={120}/>
        <Pick label="全部版本" value={f.version} values={data.versions.map(v=>v.name)} onChange={version=>set({...f,version})}/>
        <Pick label="全部方向" value={f.end} values={[...ends,...items.map(x=>x.end||'')]} onChange={end=>set({...f,end})} width={108}/>
        <AgentFilter rows={runs} value={f.agent} onChange={agent=>{set({...f,agent});if(agent&&tab!==12&&tab!==13)setTab(0)}}/>
        <Toggle label="只看加急" icon={Zap} checked={f.hot} onClick={()=>set({...f,hot:!f.hot})}/><span className="grow"/>
        {allowedPage('agents')&&<Tool label="Agent 授权与运行" icon={Bot} secondary onClick={()=>go('agents')}/>}
        {canWh(user,'wh_log')&&<Btn icon={Clock3} onClick={()=>go('wh-week')}>我的工时</Btn>}
        <Create onClick={create}/>
      </div>
    </div>
    </section>
    {detail?<div {...panel} className="iterGrid">
      <aside className="panel reqrail" aria-label={tabs[tab]}>
        <h3 className="row"><SquareCheck size={16}/>{tabs[tab]}<Count n={group.length}/></h3>
        <div className="reqscroll">{group.map(x=><button key={x.tab+'-'+x.id} onClick={()=>select(x)}
          className={current===x?'selected':''} aria-current={current===x?'true':undefined} title={x.title}>
          <span>{x.title}</span>
          <small>{x.id} · <QueueType item={x} compact/>{hasQuickDialog(x)&&' · '+nextAction(x)}</small><Status s={x.state}/>
        </button>)}
        {!group.length&&<small>当前分类暂无匹配事项</small>}</div>
      </aside>
      <Detail key={detail.id} r={detail} focus={focus} setFocus={setFocus}/>
    </div>:<div {...panel} className="panel inset mine-results">
    {tab===0&&<Changes/>}
    <Table cls="taskTable" cols={['类型','事项','状态','负责人','更新','']} rows={rows} empty={emptyState}/>
    </div>}
    {mineDetail&&!selected?.req&&<Sheet title="事项不可用" close={()=>go('mine')}><p>请检查当前项目和访问权限。</p></Sheet>}
    {id&&!mineDetail&&(maintenance?<Maintenance key={id} item={maintenance} onComplete={setHeldMaint}/>:<Sheet title="维护任务" close={()=>go('mine')}><p>当前没有可由你处理的这项维护任务。</p></Sheet>)}
  </main>
}
