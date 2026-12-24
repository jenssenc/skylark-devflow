import {useLayoutEffect, useRef, useState, type ComponentProps} from 'react'
import {ArrowUpRight, Blocks, CalendarCheck, ChevronLeft, ChevronRight, CircleCheck, CircleDot, CirclePlay, Clock3, HandHelping, Handshake, Inbox, MessagesSquare, Monitor, Network, Pencil, Rocket, ScanLine, Server, Smartphone, SquarePen, UserRoundCheck, Zap, type LucideIcon} from 'lucide-react'
import {isMotionReduced} from '@admin/app/motionPreferences'
import {KanbanBoard, Progress, Segmented, t} from '../ui'
import {Btn, Count, Create, Empty, Sheet, Status, Table, Tool, Tools, Unread, Who, options} from './controls'
import {AgentFilter,CardActivity} from './RunStatus'
import {visibleActivity} from './execution'
import {useWork} from './context'
import {TestDateField,TestDateHint} from '../wh/TestDateField'
import {compareTestDates} from '../wh/testDate'
import {canCoordinate, due, ends, isPM, matched, moveStages, onHold, ref, stages, stamp, totals, unique, waiting, type Requirement} from './model'

const icons = [CircleDot,SquarePen,CirclePlay,Handshake,UserRoundCheck,HandHelping,MessagesSquare,Blocks,Clock3,CircleCheck,Rocket]
const hues = ['blue','amber','violet','amber','orange','violet','red','blue','jade','jade','blue']
const columns = stages.map((name,i)=>({id:String(i),name}))
const stats:[string,LucideIcon,string][]=[['待领取',CircleDot,'blue'],['进行中',CirclePlay,'violet'],['待测试',Clock3,'jade'],['已验收',CircleCheck,'green'],['已上线',Rocket,'blue']]
export function EndIcon({end}:{end:string}) {
  const Icon=[Monitor,Server,Network,Smartphone,Pencil][ends.indexOf(end)]??Blocks
  return <Icon size={14} aria-hidden/>
}
function StageIcon({i}:{i:number}) {const Icon=icons[i]||CircleDot;return <Icon aria-hidden size={16} className={hues[i]}/>}
function Summary() {
  const {version:v,versionRows,go}=useWork()
  const counts=totals(versionRows)
  return <div className="summary panel"><button className="release" onClick={()=>go('versions',v?.id)}>
    <span className="tile blue"><CalendarCheck size={25}/></span><div><b>{v?.name||'暂无版本'} <ArrowUpRight size={14}/></b>
    <small>{v?(['已上线','复盘'].includes(v.state)?'已发布':v.state==='草拟'?'草拟':'计划发布')+'　'+stamp(v.date,true):'前往版本管理'}</small></div></button>
    {stats.map(([label,Icon,color],i)=><div key={label} className="stat"><span className={'tile '+color}><Icon size={19}/></span>
      <div><small>{label}</small><b>{counts[i]}{i===4&&<em> / {versionRows.length}</em>}</b></div>
      {i===4&&<Progress value={counts[i]} max={versionRows.length||1} aria-label="上线进度"/>}</div>)}
  </div>
}
function Card({r}:{r:Requirement}) {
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
    <TestDateHint req={r}/>
    <div className="row cardfooter">{r.owner?<Who name={r.owner}/>:'暂无负责人'}<span className="grow"/><span>{due(r)}</span></div></div>
}
function rail() {return document.querySelector<HTMLElement>('.rental-kanban [class*="kanban-board_scroller"]')}
function moveTo(i:number) {
  const scroll=rail(), target=scroll?.querySelectorAll<HTMLElement>('[class*="kanban-board_columnHead"]')[i]
  if(target&&scroll){
    scroll.scrollBy({left:target.getBoundingClientRect().left-scroll.getBoundingClientRect().left,behavior:isMotionReduced()?'instant':'smooth'})
    target.tabIndex=-1;target.focus({preventScroll:true})
  }
}
function BoardCards({rows}:{rows:Requirement[]}) {
  const {user,show,act,open,notify,refresh,can}=useWork()
  const [saving,setSaving]=useState(false)
  const origin=useRef('')
  const refs=new Map(rows.map(r=>[r.id,r]))
  const owners=unique(rows.map(r=>r.owner||'未指派'))
  const cards=rows.map(r=>({id:r.id,title:r.title,column:String(Math.max(0,stages.indexOf(r.stage))),assignee:String(owners.indexOf(r.owner||'未指派'))}))
  const reorder=isPM(user)&&can('plan')
  const movable=(r:Requirement)=>reorder||moveStages(user,r).length>0||r.stage==='待领取'&&canCoordinate(user)&&(!r.owner||r.owner===user.name)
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
    if(stage==='进行中'&&r.stage==='待领取'&&canCoordinate(user)&&!onHold(r)&&(!r.owner||r.owner===user.name))return open({kind:'claim',req:r})
    if(stage==='已验收'||stage==='已上线')return notify('请先核对交付记录，通过产品验收或版本管理完成操作')
    if(r.hold?stage!==r.hold.from:!waiting.includes(stage)&&!(stage==='待测试'&&['已验收','联调中'].includes(r.stage)))return notify(r.hold?'请先恢复到'+r.hold.from:'请通过领取、交付或验证更新该阶段')
    if(!moveStages(user,r).includes(stage))return notify('当前身份无权调整该阶段')
    open({kind:'move',req:r,stage})
  }
  // ZELO's disabled flag also blocks Enter and marks the board as busy.
  // Suppress only the drag gesture on read-only cards. Click and Enter still open them.
  const start=(e:React.PointerEvent|React.KeyboardEvent)=>{
    if(!(e.target instanceof Element))return
    origin.current=e.target.closest<HTMLElement>('[data-card-id]')?.dataset.cardId||''
    const r=refs.get(origin.current)
    if(!r||saving||movable(r))return
    e.stopPropagation()
    if('key' in e){e.preventDefault();show(r)}
  }
  return <div className="work-kanban" onPointerDownCapture={start} onKeyDownCapture={e=>{if(e.key===' ')start(e)}}>
    <KanbanBoard bridge={bridge} columns={columns} people={owners.map((name,i)=>({name,id:String(i)}))} cards={cards} onCardsChange={move} title="需求看板"/>
  </div>
}
export function Board({state}:{state?:React.ReactNode}) {
  const {can,versionRows,project,data,execution,version,chooseVersion,page,go,open,show,scroll,boardFilters:f,setBoardFilters:change}=useWork()
  const [locating,setLocating]=useState(false)
  const list=page==='list'
  const activity=versionRows.flatMap(r=>execution.byRequirement.get(r.id)??[])
  const takeovers=visibleActivity(activity,f.agent,true).length
  const rows=matched(versionRows,f).filter(r=>!f.agent&&!f.takeover||visibleActivity(execution.byRequirement.get(r.id)??[],f.agent,f.takeover).length)
  const order=f.testDateSort
  if(list&&order)rows.sort((a,b)=>compareTestDates(a,b,order))
  const dateHeader=<button type="button" className="wh-plan-link" onClick={()=>change({...f,testDateSort:order===1?-1:order===-1?undefined:1})}
    aria-label={'预计提测，'+(order===1?'升序':order===-1?'降序':'未排序')}>预计提测 {order===1?'↑':order===-1?'↓':'↕'}</button>
  const create=()=>open({kind:'create'})
  // Only position on entry, version or filter changes. Live updates must not
  // move the board while someone is reading, and explicit returns take priority.
  const hasCards=!list&&!state&&rows.length>0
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
    if(!pos.id||state)return
    if(!rows.some(row=>row.id===pos.id)){
      scroll.current={left:0,top:0,id:'',view:''}
      return
    }
    const frame=requestAnimationFrame(()=>{
      const item=Array.from(document.querySelectorAll<HTMLElement>('.board [data-card-id],.board [data-work-id]')).find(el=>(el.dataset.cardId||el.dataset.workId)===pos.id)
      if(!item)return
      const target=rail()||document.querySelector<HTMLElement>('.board>.panel:not(.summary)')
      if(target&&pos.view===page){target.scrollTop=pos.top;(target.querySelector('.tableScroll')||target).scrollLeft=pos.left}
      if(pos.view==='locate')item.scrollIntoView({block:'nearest',inline:'nearest'})
      item.focus({preventScroll:true});scroll.current={left:0,top:0,id:'',view:''}
    })
    return ()=>cancelAnimationFrame(frame)
  },[page,rows.length,state,version?.id])
  return <main className="workspace board work-board"><div className="heading"><h1>需求看板{!state&&<Count n={rows.length}/>}</h1><div className="row gap">{!state&&<>
      {(!!takeovers||f.takeover)&&<Btn size="sm" className={f.takeover?'chosen':''} aria-pressed={!!f.takeover} onClick={()=>change({...f,takeover:!f.takeover})}>待接管 {takeovers}</Btn>}
      <AgentFilter rows={activity} value={f.agent} onChange={agent=>change({...f,agent})}/><Create onClick={create}/></>}</div></div>
    {project&&!state&&<Summary/>}
    {!state&&<div className="toolbar"><Tools kind="board" f={f} change={change} rows={versionRows} version={version?.name} onVersion={v=>{chooseVersion(v);change({})}}/>
      <span className="grow"/><div className="row tools-end">{!list&&<div className="locator">
        <Tool label="向左移动" icon={ChevronLeft} onClick={()=>rail()?.scrollBy({left:-300,behavior:isMotionReduced()?'instant':'smooth'})}/>
        <Btn icon={ScanLine} variant="ghost" disabled={!rows.length} onClick={()=>setLocating(true)}>定位列</Btn>
        <Tool label="向右移动" icon={ChevronRight} onClick={()=>rail()?.scrollBy({left:300,behavior:isMotionReduced()?'instant':'smooth'})}/></div>}
        <Segmented label="显示方式" className="segments" options={options(['看板','列表'])} value={list?'列表':'看板'} onValueChange={v=>go(v==='列表'?'list':'board')}/></div></div>}
    {state||!rows.length?<div className="panel blank">{state || (versionRows.length?<Empty onClick={()=>change({})}/>:data.requirements.length?<Empty title="当前版本暂无需求" detail="可以从需求池安排版本，或选择其他版本查看。" action="查看需求池" icon={Inbox} onClick={()=>go('pool')}/>:<Empty title="这个项目还没有需求" detail="创建第一条需求，安排到版本或留在需求池。" action="新建需求" icon={Inbox} onClick={can('request')?create:undefined}/>)}</div>:
      list?<div className="panel"><Table cls="wh-plan-list" cols={['编号','需求','状态','负责人',dateHeader,'方向','子任务','更新']} rows={rows.map(r=><tr key={r.id} onClick={()=>show(r)}><td>{r.id} <Unread n={r.unread}/></td><td><button className="link" data-work-id={r.id}>{r.title}</button><CardActivity req={r}/></td><td><Status s={r.stage}/></td><td><Who name={r.owner}/></td><td><TestDateField req={r}/></td><td>{r.ends.join('、')||'待拆分'}</td><td>{due(r)}</td><td>{stamp(r.updated)}</td></tr>)}/></div>:<BoardCards rows={rows}/>}
    {locating&&<Sheet title="定位列" close={()=>setLocating(false)}><div className="locateGrid">{stages.map((name,i)=><button key={name} type="button" className="row" onClick={()=>{setLocating(false);requestAnimationFrame(()=>moveTo(i))}}><StageIcon i={i}/>{name}<span className="grow"/><Count n={rows.filter(r=>r.stage===name).length}/></button>)}</div></Sheet>}
  </main>
}
