import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type CSSProperties} from 'react'
import {createPortal} from 'react-dom'
import {CalendarClock} from 'lucide-react'
import {Calendar} from '@arc/calendar/calendar'
import dateStyles from '@arc/date-picker/date-picker.module.css'
import {DateTimeField,Input} from '../ui'
import {useWork} from './context'
import {canSplit,ref,scheduled,type Requirement} from './model'
import {executionHeld} from './relations'
import {testDateStatus} from './testDate'

const pad=(n:number)=>String(n).padStart(2,'0')
export function useCompletion() {
  const [value,change]=useState('')
  const completedAt=value?value+'+08:00':undefined
  const field=<Input label="实际完成时间（北京时间）" type="datetime-local" value={value}
    placeholder="默认本次提交时间" onChange={event=>change(event.target.value)}/>
  return {completedAt,field}
}
const formatKey=(date:Date)=>`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`
function parseLocalDate(raw?:string):Date|undefined{
  if(!raw)return undefined
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if(!match)return undefined
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3])
  const date=new Date(year,month-1,day)
  return date.getFullYear()===year&&date.getMonth()===month-1&&date.getDate()===day?date:undefined
}
function monthStart(date:Date){return new Date(date.getFullYear(),date.getMonth(),1)}
function computeStyle(anchor:HTMLElement,host:HTMLElement):CSSProperties{
  const rect=anchor.getBoundingClientRect()
  const vw=window.innerWidth,vh=window.innerHeight
  const width=Math.min(312,vw-24)
  const estimated=386
  const below=vh-rect.bottom-12
  const above=rect.top-12
  const openAbove=below<estimated&&above>below
  const top=openAbove?Math.max(12,rect.top-Math.min(estimated,above)-6):Math.min(vh-12,rect.bottom+6)
  const left=Math.max(12,Math.min(rect.left,vw-width-12))
  const maxHeight=Math.max(200,openAbove?above-6:below-6)
  let offsetLeft=0,offsetTop=0
  if(host!==document.body){
    const cs=getComputedStyle(host)
    if(cs.transform&&cs.transform!=='none'){
      const hostRect=host.getBoundingClientRect()
      offsetLeft=hostRect.left
      offsetTop=hostRect.top
    }
  }
  return {position:'fixed',zIndex:1200,top:top-offsetTop,left:left-offsetLeft,width,maxHeight,right:'auto',bottom:'auto'}
}

export function TestDateChoices({value,choose,disabled}:{value:string,choose:(day:string)=>void,disabled?:boolean}){
  const {today,tomorrow}=useWork()
  return <div className="row wrap compact wh-plan-options" role="group" aria-label="预计提测日">
    {[today,tomorrow].map((day,i)=><button key={day} type="button" disabled={disabled} aria-pressed={value===day}
      onClick={()=>choose(day)}>{i?'明天':'今天'}</button>)}
    <DateTimeField mode="date" label="自选提测日期" placeholder="选日期" pickerOnly disabled={disabled}
      value={value} onChange={e=>choose(e.target.value)}/>
    {value&&<button type="button" className="link" disabled={disabled} onClick={()=>choose('')}>清除</button>}
  </div>
}
function useDateStatus(req:Requirement){
  const {today,tomorrow,data}=useWork()
  return testDateStatus(req,today,tomorrow,data.versions.find(v=>v.name===req.version)?.date)
}
export function TestDateHint({req}:{req:Requirement}){
  const {label,tone,done}=useDateStatus(req)
  if(done||!scheduled(req)||(!req.expectedTestDate&&!req.claimedAt))return null
  return <span className={'wh-plan-hint '+tone}>预计提测 {label}</span>
}
export function TestDateField({req,card=false}:{req:Requirement;card?:boolean}){
  const {user,act,notify,execution,refresh,data,today,tomorrow}=useWork()
  const {label,tone,done}=useDateStatus(req)
  const [base,edit]=useState<Requirement>()
  const [busy,setBusy]=useState(false)
  const [style,setStyle]=useState<CSSProperties>({})
  const root=useRef<HTMLDivElement>(null)
  const button=useRef<HTMLButtonElement>(null)
  const popoverId=useId()
  const popover=useRef<HTMLElement>(null)
  const parsed=useMemo(()=>parseLocalDate(base?.expectedTestDate??req.expectedTestDate),[base?.expectedTestDate,req.expectedTestDate])
  const fallbackDate=useMemo(()=>parseLocalDate(today)??new Date(),[today])
  const [month,setMonth]=useState(()=>monthStart(parsed??fallbackDate))
  const editable=!done&&scheduled(req)&&canSplit(user,req)&&
    data.versions.some(v=>v.name===req.version&&['进行中','待发布'].includes(v.state))&&
    !executionHeld(execution.latest.get('requirement/'+req.id),user.name)
  const host=()=>(root.current?.closest('[role="dialog"]') as HTMLElement|null)??document.body
  useLayoutEffect(()=>{
    if(!base||!button.current)return
    const update=()=>{if(button.current)setStyle(computeStyle(button.current,host()))}
    update()
    window.addEventListener('resize',update)
    window.addEventListener('scroll',update,true)
    return ()=>{window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true)}
  },[base])
  useEffect(()=>{
    if(!base)return
    if(!editable||base.id!==req.id){edit(undefined);return}
    const dismiss=(e:PointerEvent|FocusEvent)=>{
      if(e.target instanceof Element&&!root.current?.contains(e.target)&&!popover.current?.contains(e.target))edit(undefined)
    }
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.stopPropagation();close()}
    }
    document.addEventListener('focusin',dismiss)
    document.addEventListener('pointerdown',dismiss,true)
    document.addEventListener('keydown',onKey)
    return ()=>{document.removeEventListener('focusin',dismiss);document.removeEventListener('pointerdown',dismiss,true);document.removeEventListener('keydown',onKey)}
  },[base,editable,req.id])
  function close(){
    edit(undefined)
    requestAnimationFrame(()=>button.current?.focus({preventScroll:true}))
  }
  function openPicker(event:React.MouseEvent<HTMLButtonElement>){
    if(base){close();return}
    setMonth(monthStart(parseLocalDate(req.expectedTestDate)??fallbackDate))
    edit(req)
    if(event.detail===0)requestAnimationFrame(()=>popover.current?.querySelector<HTMLButtonElement>('.wh-date-quick button')?.focus({preventScroll:true}))
  }
  async function save(day:string){
    if(!base||busy)return
    if((base.expectedTestDate||'')===day)return close()
    setBusy(true)
    try{
      await act('requirement.testDate',{...ref(base),expectedTestDate:day})
      notify(req.id+(day?' 预计提测 '+day:' 已清除预计提测日'))
    }catch(e){
      notify(e instanceof Error?e.message:'更新失败，请核对最新日期')
      await refresh().catch(()=>{})
    }finally{setBusy(false);close()}
  }
  const text=<span className={tone} title={req.expectedTestDate}>{label}</span>
  if(!editable)return card?<TestDateHint req={req}/>:text
  const currentValue=base?.expectedTestDate||''
  return <div ref={root} className="wh-plan-wrap" onClick={e=>e.stopPropagation()}
    onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>{if(event.key!=='Escape')event.stopPropagation()}}>
    <button type="button" ref={button} className="wh-plan-link" aria-label={req.id+' 预计提测 '+label}
      aria-controls={base?popoverId:undefined} aria-expanded={!!base} disabled={busy} onClick={openPicker}><CalendarClock size={14}/>{card?<span className={tone}>预计提测 {label}</span>:text}</button>
    {base&&typeof document!=='undefined'&&createPortal(
      <aside id={popoverId} ref={popover} className={[dateStyles.popover,'df-dt-popover','wh-date-popover'].join(' ')}
        role="region" aria-label="预计提测日 日历" style={style} onClick={e=>e.stopPropagation()}>
        <div className="row wrap wh-date-quick" role="group" aria-label="快捷提测日期">
          {[today,tomorrow].map((day,index)=><button key={day} type="button" disabled={busy}
            aria-pressed={currentValue===day} onClick={()=>save(day)}>{index?'明天':'今天'}</button>)}
          <span className="grow"/>
          {currentValue&&<button type="button" className="link" disabled={busy} onClick={()=>save('')}>清除</button>}
        </div>
        <Calendar value={parsed} onChange={date=>save(date?formatKey(date):'')} month={month} onMonthChange={setMonth} locale="zh-CN"/>
      </aside>,
      host(),
    )}
  </div>
}
