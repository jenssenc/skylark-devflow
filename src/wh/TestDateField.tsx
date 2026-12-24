import {useEffect,useRef,useState} from 'react'
import {CalendarClock} from 'lucide-react'
import {DateTimeField} from '../ui'
import {useWork} from '../work/context'
import {canPlan,ref,scheduled,type Requirement} from '../work/model'
import {executionHeld} from '../work/relations'
import {testDateStatus} from './testDate'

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
export function TestDateField({req}:{req:Requirement}){
  const {user,act,notify,execution,refresh,data}=useWork()
  const {label,tone,done}=useDateStatus(req)
  const [base,edit]=useState<Requirement>()
  const [busy,setBusy]=useState(false)
  const root=useRef<HTMLDivElement>(null)
  const button=useRef<HTMLButtonElement>(null)
  const editable=!done&&scheduled(req)&&canPlan(user,req)&&
    data.versions.some(v=>v.name===req.version&&['进行中','待发布'].includes(v.state))&&
    !executionHeld(execution.latest.get('requirement/'+req.id),user.name)
  useEffect(()=>{
    if(!base)return
    if(!editable||base.id!==req.id){edit(undefined);return}
    const dismiss=(e:PointerEvent)=>{
      if(e.target instanceof Element&&!root.current?.contains(e.target)&&!e.target.closest('.df-dt-popover'))edit(undefined)
    }
    document.addEventListener('pointerdown',dismiss)
    root.current?.querySelector('button')?.focus({preventScroll:true})
    return ()=>document.removeEventListener('pointerdown',dismiss)
  },[base,editable,req.id])
  function close(){
    edit(undefined)
    requestAnimationFrame(()=>button.current?.focus({preventScroll:true}))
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
  if(!editable)return text
  return <div ref={root} onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close()}}}>
    {base?<TestDateChoices value={base.expectedTestDate||''} choose={save} disabled={busy}/>:
      <button type="button" ref={button} className="wh-plan-link" aria-label={req.id+' 预计提测 '+label}
        disabled={busy} onClick={()=>edit(req)}><CalendarClock size={14}/>{text}</button>}
  </div>
}
