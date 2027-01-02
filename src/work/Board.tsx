import {permitsDuty} from '../roles'
import {memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps} from 'react'
import {ArrowUpRight, Blocks, CalendarCheck, ChevronLeft, ChevronRight, CircleCheck, CircleDot, CirclePlay, Clock3, Download, HandHelping, Handshake, Inbox, Layers, Maximize2, MessagesSquare, Minimize2, Monitor, Network, Pencil, Rocket, ScanLine, Server, Smartphone, SquarePen, UserRoundCheck, Zap, type LucideIcon} from 'lucide-react'
import {isMotionReduced} from '@admin/app/motionPreferences'
import {KanbanBoard, Progress, Segmented, t} from '../ui'
import {Btn, Count, Create, Empty, ReturnLink, Sheet, Status, Table, Tool, Tools, Unread, Who, options, useCompactLayout} from './controls'
import {AgentFilter,CardActivity} from './RunStatus'
import {visibleActivity} from './execution'
import {useWork} from './context'
import {usePageState} from '../client'
import {TestDateField} from './TestDateField'
import {Gantt} from './Gantt'
import {ganttFacts} from './ganttModel'
import {compareTestDates} from './testDate'
import {downloadRequirementsExcel} from './exportExcel'
import {canWork, due, ends, formatTestRangeLabel, matched, moveStages, onHold, ref, scheduled, stages, stamp, totals, waiting, type Requirement} from './model'

const icons = [CircleDot,SquarePen,CirclePlay,Handshake,UserRoundCheck,HandHelping,MessagesSquare,Blocks,Clock3,CircleCheck,Rocket]
const hues = ['blue','amber','violet','amber','orange','violet','red','blue','jade','jade','blue']
const columns = stages.map((name,i)=>({id:String(i),name}))
const stats:[string,LucideIcon,string][]=[['待领取',CircleDot,'blue'],['推进中',CirclePlay,'violet'],['待测试',Clock3,'jade'],['已验收',CircleCheck,'green'],['已上线',Rocket,'blue']]
export function EndIcon({end}:{end:string}) {
  const Icon=[Monitor,Server,Network,Smartphone,Pencil][ends.indexOf(end)]??Blocks
  return <Icon size={14} aria-hidden/>
}
function StageIcon({i}:{i:number}) {const Icon=icons[i]||CircleDot;return <Icon aria-hidden size={16} className={hues[i]}/>}
function Summary({rows,allVersions,filtered}:{rows:Requirement[],allVersions:boolean,filtered:boolean}) {
  const {version:v,data,go}=useWork()
  const counts=totals(rows)
  const dev=rows.filter(r=>r.stage==='进行中').length
  const integrating=rows.filter(r=>r.stage==='联调中').length
  return <div className="summary panel">
    {allVersions
      ? <div className="release"><span className="tile blue"><Layers size={25}/></span><div><b>全部版本</b><small>{filtered&&'版本汇总 · '}{data.versions.length} 个版本　·　{rows.length} 条需求</small></div></div>
      : <button className="release" onClick={()=>go('versions',v?.id)}>
          <span className="tile blue"><CalendarCheck size={25}/></span><div><b>{v?.name||'暂无版本'} <ArrowUpRight size={14}/></b>
          <small>{filtered&&'版本汇总 · '}{v?(['已上线','复盘'].includes(v.state)?'已发布':v.state==='草拟'?'草拟':'计划发布')+'　'+stamp(v.date,true):'前往版本管理'}</small></div></button>}
    {stats.map(([label,Icon,color],i)=><div key={label} className="stat"><span className={'tile '+color}><Icon size={19}/></span>
      <div><small>{label}</small><b>{counts[i]}{i===4&&<em> / {rows.length}</em>}</b>{i===1&&<small className="board-progress-parts">开发 {dev} · 联调 {integrating} · 等待 {counts[1]-dev-integrating}</small>}</div>
      {i===4&&<Progress value={counts[i]} max={rows.length||1} aria-label="上线进度"/>}</div>)}
  </div>
}
const Card=memo(function Card({r}:{r:Requirement}) {
  // Keep the original task directions for filtering and detail views.
  const labels=r.ends.filter(end=>{
    const parts=end.split(/[/／]/)
    return parts.length===1||parts.some(part=>!r.ends.includes(part.trim()))
  })
  return <div className="cardbody"><div className="row"><span>{r.id}</span><Unread n={r.unread}/>{r.urgent&&<Zap size={14} className="orange" aria-label="加急"/>}<span className="grow"/>{r.version}</div>
    <strong>{r.title}</strong>
    {(labels.length>0||r.urgent)&&<div className="row tags">{labels.map(end=><span key={end} className="pill gray"><EndIcon end={end}/>{end}</span>)}{r.urgent&&<span className="pill orange">加急</span>}</div>}
    {r.hold&&<small className="work-clamp">{r.hold.owner} · {r.hold.reason}</small>}
    <CardActivity req={r}/>
    <div className="row cardfooter">{r.owner?<Who name={r.owner}/>:'暂无负责人'}<span className="grow"/><span>{due(r)}</span></div>
    <TestDateField req={r} card/>
  </div>
})
function rail() {return document.querySelector<HTMLElement>('.rental-kanban [class*="kanban-board_scroller"]')}
function moveTo(i:number) {
  const scroll=rail(), target=scroll?.querySelectorAll<HTMLElement>('[class*="kanban-board_columnHead"]')[i]
  if(target&&scroll){
    scroll.scrollBy({left:target.getBoundingClientRect().left-scroll.getBoundingClientRect().left,behavior:isMotionReduced()?'instant':'smooth'})
    target.tabIndex=-1;target.focus({preventScroll:true})
  }
}
function BoardCards({rows}:{rows:Requirement[]}) {
  const {user,show,act,open,notify,refresh}=useWork()
  const [saving,setSaving]=useState(false)
  const origin=useRef('')
  const stopPan=useRef<(() => void)|null>(null)
  useEffect(()=>()=>{stopPan.current?.()},[])
  const {refs,people,cards}=useMemo(()=>{
    const refs=new Map<string,Requirement>()
    const owners=new Map<string,string>()
    const cards=rows.map(row=>{
      refs.set(row.id,row)
      const owner=row.owner||'未指派'
      const assignee=owners.get(owner)??String(owners.size)
      owners.set(owner,assignee)
      return {id:row.id,title:row.title,column:String(Math.max(0,stages.indexOf(row.stage))),assignee}
    })
    return {refs,people:Array.from(owners,([name,id])=>({name,id})),cards}
  },[rows])
  const reorder=permitsDuty(user,'plan','pm')
  const movable=(r:Requirement)=>reorder||moveStages(user,r).length>0||r.stage==='待领取'&&canWork(user)&&(!r.owner||r.owner===user.name)
  const bridge={disabled:saving,t,cardLabel:(c:{id:string})=>c.id,canCreate:()=>false,onCreate:()=>open({kind:'create'}),
    onOpen:(id:string)=>{const r=refs.get(id);if(r)show(r)},
    renderCard:(c:{id:string})=>{const r=refs.get(c.id);return r?<Card r={r}/>:null},
    renderHeader:(c:{id:string,name:string})=><span className="row"><StageIcon i={+c.id}/>{c.name}</span>,
    renderEmpty:()=><div className="emptycol"><Inbox size={16}/>暂无需求</div>}
  const move: NonNullable<ComponentProps<typeof KanbanBoard>['onCardsChange']> = async next=>{
    if(saving)return
    const changed=next.find(c=>refs.get(c.id)?.stage!==stages[+c.column])
    const r=refs.get(changed?.id??origin.current)
    if(!r)return
    const stage=changed ? stages[+changed.column] : r.stage
    if(r.stage==='已上线')return notify('已上线的需求不可调整')
    if(!changed){
      const sorted=next.filter(c=>stages[+c.column]===stage).map(c=>c.id)
      const previous=rows.filter(x=>x.stage===stage).map(x=>x.id)
      if(sorted.indexOf(r.id)===previous.indexOf(r.id))return
      if(!reorder)return notify('仅有排期权限的产品负责人可调整列内顺序')
      setSaving(true)
      try {await act('requirement.move',{...ref(r),stage,before:sorted[sorted.indexOf(r.id)+1]||''});notify('已调整卡片顺序')}
      catch(e:any){notify(e.message);await refresh().catch(()=>{})}finally{setSaving(false)}
      return
    }
    if(stage==='进行中'&&r.stage==='待领取'&&canWork(user)&&!onHold(r)&&(!r.owner||r.owner===user.name))return open({kind:'claim',req:r})
    if(stage==='已验收'||stage==='已上线')return notify('请先核对交付记录，通过产品验收或版本管理完成操作')
    if(r.hold?stage!==r.hold.from:!waiting.includes(stage)&&!(stage==='待测试'&&['已验收','联调中'].includes(r.stage)))return notify(r.hold?'请先恢复到'+r.hold.from:'请通过领取、交付或验证更新该阶段')
    if(!moveStages(user,r).includes(stage))return notify('当前身份无权调整该阶段')
    open({kind:'move',req:r,stage})
  }
  // ZELO's disabled flag also blocks Enter and marks the board as busy.
  // Suppress only the drag gesture on read-only cards. Click and Enter still open them.
  const start=(e:React.PointerEvent|React.KeyboardEvent)=>{
    if(!(e.target instanceof Element))return
    if(e.target.closest('.wh-plan-wrap,.wh-date-popover'))return
    origin.current=e.target.closest<HTMLElement>('[data-card-id]')?.dataset.cardId||''
    const r=refs.get(origin.current)
    if(!r||saving||movable(r))return
    e.stopPropagation()
    if('key' in e){e.preventDefault();show(r)}
  }
  const panStart=(e:React.PointerEvent)=>{
    if(e.button!==0||e.pointerType!=='mouse'||!(e.target instanceof Element))return
    if(e.target.closest('[data-card-id],button,a,input,textarea,select,[role=button],[contenteditable]'))return
    const scroller=e.target.closest<HTMLElement>('[class*="kanban-board_scroller"]')
    if(!scroller||scroller.scrollWidth<=scroller.clientWidth+1)return
    const rect=scroller.getBoundingClientRect()
    if(e.clientX-rect.left>scroller.clientWidth||e.clientY-rect.top>scroller.clientHeight)return
    stopPan.current?.()
    const startX=e.clientX, startScrollLeft=scroller.scrollLeft
    let active=false
    scroller.dataset.panning='ready'
    const finish=(restore=false)=>{
      window.removeEventListener('pointermove',onMove)
      window.removeEventListener('pointerup',onUp)
      window.removeEventListener('pointercancel',onUp)
      window.removeEventListener('blur',onUp)
      window.removeEventListener('keydown',onKey,true)
      if(restore)scroller.scrollLeft=startScrollLeft
      delete scroller.dataset.panning
      stopPan.current=null
    }
    const onMove=(ev:PointerEvent)=>{
      const dx=ev.clientX-startX
      if(!active&&Math.abs(dx)<4)return
      if(!active){
        active=true
        scroller.dataset.panning='active'
        window.getSelection()?.removeAllRanges()
      }
      scroller.scrollLeft=startScrollLeft-dx
    }
    const onUp=()=>finish(false)
    const onKey=(ev:KeyboardEvent)=>{
      if(ev.key!=='Escape')return
      if(active){ev.preventDefault();ev.stopImmediatePropagation()}
      finish(active)
    }
    stopPan.current=()=>finish(false)
    window.addEventListener('pointermove',onMove)
    window.addEventListener('pointerup',onUp)
    window.addEventListener('pointercancel',onUp)
    window.addEventListener('blur',onUp)
    window.addEventListener('keydown',onKey,true)
  }
  return <div className="work-kanban" onPointerDownCapture={start} onPointerDown={panStart} onKeyDownCapture={e=>{if(e.key===' ')start(e)}}>
    <KanbanBoard bridge={bridge} columns={columns} people={people} cards={cards} onCardsChange={move} title="需求看板"/>
  </div>
}
export function Board({state,detail}:{state?:React.ReactNode,detail?:React.ReactNode}) {
  const {can,versionRows,project,data,execution,searchIndex,version,chooseVersion,page,go,switchBoardView,open,show,scroll,today,notify,
    selected,returnView,boardFilters:f,setBoardFilters:change}=useWork()
  const compact=useCompactLayout()
  const [filterOpen,setFilterOpen]=useState(false)
  const [locating,setLocating]=useState(false)
  const [exporting,setExporting]=useState(false)
  const [expanded,setExpanded]=usePageState('board.expanded',false)
  const expandTrigger=useRef<HTMLButtonElement>(null)
  const lastPosition=useRef(scroll.current)
  const detailId=detail?selected?.req?.id:undefined
  useLayoutEffect(()=>{
    if(!detailId)return
    const previous=lastPosition.current
    if(!scroll.current.id){
      scroll.current=previous.id===detailId&&previous.view===returnView
        ? previous : {left:0,top:0,canvas:0,id:detailId,view:'locate'}
    }
    lastPosition.current=scroll.current
    const canvas=document.querySelector<HTMLElement>('.canvas')
    if(canvas)canvas.scrollTop=0
  },[detailId,returnView,scroll])
  const list=page==='list'
  const gantt=page==='gantt'||page==='wh-gantt'
  const allVersions=!!f.allVersions
  const scopeRows=useMemo(()=>allVersions?data.requirements.filter(scheduled):versionRows,[allVersions,data.requirements,versionRows])
  const activity=useMemo(()=>scopeRows.flatMap(r=>execution.byRequirement.get(r.id)??[]),[scopeRows,execution])
  const takeovers=useMemo(()=>visibleActivity(activity,f.agent,true).length,[activity,f.agent])
  const filtered=useMemo(()=>{
    const result=matched(scopeRows,f,searchIndex)
    if(!f.agent&&!f.takeover)return result
    return result.filter(r=>visibleActivity(execution.byRequirement.get(r.id)??[],f.agent,f.takeover).length)
  },[scopeRows,f,execution,searchIndex])
  const order=f.testDateSort
  const rows=useMemo(()=>{
    if(list&&order)return filtered.toSorted((left,right)=>compareTestDates(left,right,order))
    return gantt&&f.risks?filtered.filter(req=>ganttFacts(req,today,data.versions).risk):filtered
  },[filtered,list,order,gantt,f.risks,today,data.versions])
  const conditions=[f.end,f.tag,f.owner,formatTestRangeLabel(f.testFrom,f.testTo,today),f.hot&&'加急',f.unread&&'未读',
    f.agent&&(activity.find(a=>a.agentId===f.agent)?.agent||'指定 Agent'),f.takeover&&'待接管',gantt&&f.risks&&'风险'].filter(Boolean)
  const filters=[f.q?.trim(),...conditions].filter(Boolean).join(' · ')
  async function handleExport(){
    if(!project||exporting||!rows.length)return
    setExporting(true)
    try{
      await downloadRequirementsExcel(project.id,{
        source:'board',
        ids:rows.map(r=>r.id),
        scopeLabel:allVersions?'全部版本':version?.name||'',
        filterSummary:filters||undefined,
        testFrom:f.testFrom||undefined,
        testTo:f.testTo||undefined,
        version:version?.name||undefined,
        allVersions,
      })
      notify(`已导出 ${rows.length} 条需求到 Excel`)
    }catch(e){
      notify(e instanceof Error?e.message:'导出 Excel 失败，请稍后重试')
    }finally{setExporting(false)}
  }
  const windowOpen=expanded&&!detail&&!state&&(!gantt||filtered.length>0)
  function clearFilters(){
    // The inline clear action disappears with the last filter.
    if(gantt&&windowOpen)expandTrigger.current?.focus({preventScroll:true})
    change({allVersions,week:f.week,testDateSort:order})
  }
  useLayoutEffect(()=>{
    if(!windowOpen)return
    const background=document.querySelectorAll<HTMLElement>('#app>.topbar:not([inert]),.gantt-board>:is(.heading,.summary,.toolbar):not([inert])')
    background.forEach(element=>{element.inert=true})
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.repeat||event.ctrlKey||event.metaKey||event.altKey)return
      if(document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"],.df-dt-popover,[data-dragging],[data-card-id][data-lifted],[data-panning="active"]'))return
      event.preventDefault()
      expandTrigger.current?.focus({preventScroll:true})
      setExpanded(false)
    }
    window.addEventListener('keydown',escape)
    return ()=>{
      window.removeEventListener('keydown',escape)
      background.forEach(element=>{element.inert=false})
    }
  },[windowOpen,gantt])
  const dateHeader=<button type="button" className="wh-plan-link" onClick={()=>change({...f,testDateSort:order===1?-1:order===-1?undefined:1})}
    aria-label={'预计提测，'+(order===1?'升序':order===-1?'降序':'未排序')}>预计提测 {order===1?'↑':order===-1?'↓':'↕'}</button>
  const create=()=>open({kind:'create'})
  // Only position on entry, version or filter changes. Live updates must not
  // move the board while someone is reading, and explicit returns take priority.
  const hasCards=!detail&&!list&&!gantt&&!state&&rows.length>0
  useLayoutEffect(()=>{
    if(!hasCards||rows.some(r=>r.id===scroll.current.id))return
    const frame=requestAnimationFrame(()=>{
      const scroller=rail()
      if(!scroller)return
      const cards=scroller.querySelectorAll<HTMLElement>('[data-card-id]')
      if(!cards.length)return
      scroller.scrollTop=0
      const left=scroller.getBoundingClientRect().left, right=left+scroller.clientWidth
      if(!Object.values(f).some(Boolean)){
        scroller.scrollLeft=0
        for(const card of cards){
          const box=card.getBoundingClientRect()
          if(box.left<right&&box.right>left)return
        }
      }
      const box=cards[0].getBoundingClientRect()
      if(box.left<left||box.right>right)scroller.scrollLeft+=box.left-left-9
    })
    return ()=>cancelAnimationFrame(frame)
  },[f,hasCards,version?.id])
  useLayoutEffect(()=>{
    const pos=scroll.current
    if(!pos.id||state||detail)return
    if(!rows.some(row=>row.id===pos.id)){
      scroll.current={left:0,top:0,canvas:0,id:'',view:''}
      return
    }
    const frame=requestAnimationFrame(()=>{
      const item=Array.from(document.querySelectorAll<HTMLElement>('.board [data-card-id],.board [data-work-id]')).find(el=>(el.dataset.cardId||el.dataset.workId)===pos.id)
      if(!item)return
      const viewKey=gantt?'gantt':page
      const target=gantt
        ? document.querySelector<HTMLElement>('.gx-scroll')
        : rail()||document.querySelector<HTMLElement>('.board>.panel:not(.summary)')
      if(target&&pos.view===viewKey){
        target.scrollTop=pos.top
        const canvas=document.querySelector<HTMLElement>('.canvas')
        if(canvas)canvas.scrollTop=pos.canvas
        const inner=target.querySelector('.tableScroll')||target
        inner.scrollLeft=pos.left
      }
      const box=item.getBoundingClientRect(),bounds=target?.getBoundingClientRect()
      if(pos.view==='locate'||bounds&&(box.right<=bounds.left||box.left>=bounds.right||box.bottom<=bounds.top||box.top>=bounds.bottom)){
        item.scrollIntoView({block:'nearest',inline:'nearest'})
      }
      item.focus({preventScroll:true});scroll.current={left:0,top:0,canvas:0,id:'',view:''}
    })
    return ()=>cancelAnimationFrame(frame)
  },[detail,gantt,page,rows.length,state,version?.id])
  if(detail&&!state)return detail
  const handleVersion=(selected:string)=>{
    if(selected==='全部版本'){change({...f,allVersions:true,week:undefined});return}
    chooseVersion(selected)
    change(gantt?{...f,allVersions:false,week:undefined}:{})
  }
  const switchView=(next:string)=>{
    if(next!=='甘特表'&&(f.risks||f.week!==undefined)){
      const {risks:_r,week:_w,...rest}=f
      change(rest)
    }
    if(gantt||next==='甘特表')setExpanded(false)
    switchBoardView(next==='甘特表'?'gantt':next==='列表'?'list':'board')
  }
  const expandButton=<Btn ref={expandTrigger} size="sm" icon={windowOpen?Minimize2:Maximize2} className={(gantt?'gx-expand':'board-expand')+(windowOpen?' chosen':'')}
    aria-pressed={windowOpen} aria-label={windowOpen?'退出放大':'放大窗口'} title={windowOpen?'退出放大（Esc）':'放大窗口'}
    onClick={()=>setExpanded(!windowOpen)}>{windowOpen?'退出放大':'放大窗口'}</Btn>
  const agentOptions=<>
      {(!!takeovers||f.takeover)&&<Btn size="sm" className={f.takeover?'chosen':''} aria-pressed={!!f.takeover} onClick={()=>change({...f,takeover:!f.takeover})}>待接管 {takeovers}</Btn>}
      <AgentFilter rows={activity} value={f.agent} onChange={agent=>change({...f,agent})}/>
    </>
  const tools={f,change,rows:scopeRows,version:version?.name,allowAllVersions:true,onVersion:handleVersion}
  return <>{windowOpen&&<div className="gx-backdrop" aria-hidden="true" onClick={()=>setExpanded(false)}/>}
  <main className={'workspace board work-board'+(gantt?' gantt-board':windowOpen?' board-expanded':'')} data-wh={gantt?'wh-gantt':undefined} aria-label="需求看板">
    <div className="heading"><h1>需求看板{!state&&(filters?<span className="counter" aria-live="polite">匹配 {rows.length} / {scopeRows.length}</span>:<Count n={rows.length}/>)}</h1><div className="row gap">{!state&&<>
      <ReturnLink/>
      {!compact&&agentOptions}
      <Btn icon={Download} title="导出 Excel" aria-label="导出 Excel" className={compact?'iconbtn':''} loading={exporting} disabled={!rows.length} onClick={()=>void handleExport()}>{!compact&&'导出 Excel'}</Btn>
      <Create onClick={create}/></>}</div></div>
    {project&&!state&&<Summary rows={scopeRows} allVersions={allVersions} filtered={!!filters}/>}
    {!state&&<div className={'toolbar'+(compact?' compact-board-tools':gantt||windowOpen?' gx-show':'')}>
      <Tools kind="board" {...tools} part={compact?'primary':undefined}/>
      {compact&&<>
        <Btn size="sm" className="board-filters" aria-controls="board-filters" aria-expanded={filterOpen} onClick={()=>setFilterOpen(!filterOpen)}>{filterOpen?'收起':'筛选'}{conditions.length?' '+conditions.length:''}</Btn>
        <div id="board-filters" className="board-facets row wrap" hidden={!filterOpen}>
          <Tools kind="board" part="secondary" {...tools}/>{agentOptions}
        </div>
        {conditions.length>0&&<div className="board-selected row"><span>{conditions.join(' · ')}</span>{(gantt?filtered.length:rows.length)>0&&<Btn size="sm" variant="ghost" onClick={clearFilters}>清除筛选</Btn>}</div>}
      </>}
      <span className="grow"/><div className="row tools-end">{!list&&!gantt&&<div className="locator">
        <Tool label="向左移动" icon={ChevronLeft} onClick={()=>rail()?.scrollBy({left:-300,behavior:isMotionReduced()?'instant':'smooth'})}/>
        <Btn icon={ScanLine} variant="ghost" aria-label="定位列" title="定位列" disabled={!rows.length} onClick={()=>setLocating(true)}>定位列</Btn>
        <Tool label="向右移动" icon={ChevronRight} onClick={()=>rail()?.scrollBy({left:300,behavior:isMotionReduced()?'instant':'smooth'})}/></div>}
        {!gantt&&expandButton}
        <Segmented label="显示方式" className="segments" options={options(['看板','列表','甘特表'])} value={gantt?'甘特表':list?'列表':'看板'} onValueChange={switchView}/>
      </div></div>}
    {state||(gantt?!filtered.length:!rows.length)?<div className="panel blank">{state || (scopeRows.length?<Empty onClick={clearFilters}/>:data.requirements.length?<Empty title={allVersions?'当前项目暂无已排期需求':'当前版本暂无需求'} detail="可以从需求池安排版本，或选择其他版本查看。" action="查看需求池" icon={Inbox} onClick={()=>go('pool')}/>:<Empty title="这个项目还没有需求" detail="创建第一条需求，安排到版本或留在需求池。" action="新建需求" icon={Inbox} onClick={can('request')?create:undefined}/>)}</div>:
      gantt?<Gantt filters={filters} total={scopeRows.length} onClearFilters={clearFilters} rows={rows} filtered={filtered} versions={data.versions} version={version} today={today} allVersions={allVersions} risks={!!f.risks} expanded={windowOpen} week={f.week} onWeek={week=>change({...f,week})} onRisks={risks=>change({...f,risks})} expandButton={expandButton} onOpen={r=>show(r)} onPool={()=>go('pool')}/>:
      list?<div className="panel"><Table cls="wh-plan-list" cols={['编号','需求','状态','负责人',dateHeader,'方向','子任务','更新']} rows={rows.map(r=><tr key={r.id} onClick={()=>show(r)}><td>{r.id} <Unread n={r.unread}/>{allVersions&&<small>{r.version}</small>}</td><td><button className="link" data-work-id={r.id}>{r.title}</button><CardActivity req={r}/></td><td><Status s={r.stage}/></td><td><Who name={r.owner}/></td><td><TestDateField req={r}/></td><td>{r.ends.join('、')||'待拆分'}</td><td>{due(r)}</td><td>{stamp(r.updated)}</td></tr>)}/></div>:<BoardCards rows={rows}/>}
    {locating&&<Sheet title="定位列" close={()=>setLocating(false)}><div className="locateGrid">{stages.map((name,i)=><button key={name} type="button" className="row" onClick={()=>{setLocating(false);requestAnimationFrame(()=>moveTo(i))}}><StageIcon i={i}/>{name}<span className="grow"/><Count n={rows.filter(r=>r.stage===name).length}/></button>)}</div></Sheet>}
  </main></>
}
