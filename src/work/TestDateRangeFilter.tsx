import {useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties} from 'react'
import {createPortal} from 'react-dom'
import {CalendarRange} from 'lucide-react'
import dateStyles from '@arc/date-picker/date-picker.module.css'
import {Input} from '../ui'
import {Btn,Link} from './controls'
import {formatTestRangeLabel} from './model'
import {testDay} from './testDate'

function addDays(day:string,offset:number){
  const [y,m,d]=day.split('-').map(Number)
  return new Date(Date.UTC(y,m-1,d+offset)).toISOString().slice(0,10)
}
function weekBounds(day:string,weekOffset=0){
  const [y,m,d]=day.split('-').map(Number)
  const wd=new Date(Date.UTC(y,m-1,d)).getUTCDay()
  const mondayOffset=(wd===0?-6:1-wd)+weekOffset*7
  const start=addDays(day,mondayOffset)
  return [start,addDays(start,6)] as const
}
function monthBounds(day:string){
  const [y,m]=day.split('-').map(Number)
  const start=`${y}-${String(m).padStart(2,'0')}-01`
  const last=new Date(Date.UTC(y,m,0)).getUTCDate()
  return [start,`${y}-${String(m).padStart(2,'0')}-${String(last).padStart(2,'0')}`] as const
}
function computePopoverStyle(anchor:HTMLElement):CSSProperties{
  const rect=anchor.getBoundingClientRect()
  const vw=window.innerWidth,vh=window.innerHeight
  const width=Math.min(368,vw-24)
  const estimated=272
  const below=vh-rect.bottom-12
  const above=rect.top-12
  const openAbove=below<estimated&&above>below
  const top=openAbove?Math.max(12,rect.top-Math.min(estimated,above)-6):Math.min(vh-12,rect.bottom+6)
  const left=Math.max(12,Math.min(rect.left,vw-width-12))
  return {position:'fixed',zIndex:1200,top,left,width,maxHeight:Math.max(180,openAbove?above-6:below-6),right:'auto',bottom:'auto'}
}

export function TestDateRangeFilter({
  from,
  to,
  onChange,
  version,
  allVersions,
  onAllVersions,
}:{
  from?:string
  to?:string
  onChange:(from?:string,to?:string)=>void
  version?:string
  allVersions?:boolean
  onAllVersions?:()=>void
}){
  const today=testDay(Date.now())
  const [open,setOpen]=useState(false)
  const [style,setStyle]=useState<CSSProperties>({})
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const popover=useRef<HTMLElement>(null)
  const panelId=useId()
  const active=Boolean(from||to)
  const label=active?formatTestRangeLabel(from,to,today):'提测时间'

  useLayoutEffect(()=>{
    if(!open||!trigger.current)return
    const update=()=>{if(trigger.current)setStyle(computePopoverStyle(trigger.current))}
    update()
    window.addEventListener('resize',update)
    window.addEventListener('scroll',update,true)
    return ()=>{window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true)}
  },[open])

  useEffect(()=>{
    if(!open)return
    const panel=popover.current
    const selected=panel?.querySelector<HTMLElement>('[aria-pressed="true"], .df-dt-input')
    selected?.focus({preventScroll:true})
    const onDown=(e:PointerEvent|FocusEvent)=>{
      if(e.target instanceof Element&&!root.current?.contains(e.target)&&!popover.current?.contains(e.target)){
        setOpen(false)
      }
    }
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&!e.defaultPrevented){
        e.stopPropagation()
        setOpen(false)
        requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}))
      }
    }
    document.addEventListener('focusin',onDown)
    document.addEventListener('pointerdown',onDown)
    document.addEventListener('keydown',onKey)
    return ()=>{document.removeEventListener('focusin',onDown);document.removeEventListener('pointerdown',onDown);document.removeEventListener('keydown',onKey)}
  },[open])

  const presets:[string,string,string][]=[
    ['本周',...weekBounds(today,0)],
    ['下周',...weekBounds(today,1)],
    ['本月',...monthBounds(today)],
    ['近 7 天',addDays(today,-6),today],
    ['未来 14 天',today,addDays(today,13)],
  ]

  function applyRange(nextFrom?:string,nextTo?:string){
    const cleanFrom=nextFrom?.trim()||undefined
    const cleanTo=nextTo?.trim()||undefined
    onChange(cleanFrom,cleanTo)
  }

  return <div ref={root} className="work-range-wrap">
    <Btn
      ref={trigger}
      icon={CalendarRange}
      aria-label={label}
      className={active?'chosen':''}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open?panelId:undefined}
      aria-pressed={active}
      title={active?`${label}（点击调整或清除）`:'按预计/实际提测时间范围筛选需求'}
      onClick={()=>setOpen(v=>!v)}
    >
      <span className="work-range-label">{label}</span>
    </Btn>
    {open&&typeof document!=='undefined'&&createPortal(
      <aside id={panelId} ref={popover} role="dialog" aria-label="按提测时间筛选"
        onKeyDown={event=>{
          if(event.key!=='Tab'||event.defaultPrevented||popover.current?.querySelector('.df-dt-popover'))return
          const controls=event.currentTarget.querySelectorAll<HTMLElement>('input:not([type=hidden]):enabled,button:enabled')
          if(event.target===controls[event.shiftKey?0:controls.length-1]){
            event.preventDefault();setOpen(false);trigger.current?.focus({preventScroll:true})
          }
        }}
        className={[dateStyles.popover,'df-dt-popover','work-range-popover'].join(' ')} style={style}>
        <div className="work-range-head">
          <b>按提测时间筛选</b>
          {active&&<Link onClick={()=>applyRange(undefined,undefined)}>清除</Link>}
        </div>
        <div className="row wrap work-range-presets" role="group" aria-label="快捷时间范围">
          {presets.map(([name,s,e])=>(
            <button key={name} type="button" aria-pressed={from===s&&to===e}
              onClick={()=>applyRange(s,e)}>{name}</button>
          ))}
        </div>
        <div className="work-range-inputs">
          <Input type="date" label="开始日期" value={from||''} max={to||undefined}
            onChange={e=>applyRange(e.target.value,to)}/>
          <Input type="date" label="结束日期" value={to||''} min={from||undefined}
            onChange={e=>applyRange(from,e.target.value)}/>
        </div>
        {!allVersions&&onAllVersions&&version&&(
          <div className="work-range-scope">
            <span>当前仅查版本 {version}</span>
            <Link onClick={onAllVersions}>跨全部版本查</Link>
          </div>
        )}
        <small className="work-range-note">匹配预计提测日、实际提测日或子任务预计提测日在该时间段内的需求。</small>
      </aside>,
      document.body,
    )}
  </div>
}
