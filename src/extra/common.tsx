import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, CircleCheck, CircleDashed, CircleDot, CirclePlay, CircleX, Clock3, RefreshCw, Search, UserRound, type LucideIcon } from 'lucide-react'
import { Alert, Button, Checkbox, DataTableStatus, Dialog, DialogContent, Segmented, Select } from '../ui'
import { appUrl } from '../basePath'
import { command, useDevflow, type PendingCommand } from '../client'
import { OperationNumber } from '../ReceiptStatus'
import { useDiscardGuard } from '../work/controls'
import { useWork } from '../work/context'
export {command}

export function Btn({icon:Icon, children, variant='secondary', type='button', ...rest}: ComponentProps<typeof Button> & {icon?:LucideIcon}) {
  return <Button type={type} variant={variant} data-rental-arc-button="" data-button-kind={variant} {...rest}>{Icon && <Icon size={16} strokeWidth={1.75} aria-hidden/>}{children}</Button>
}
export function Refresh() {
  const {refresh,notify} = useDevflow()
  const [busy,setBusy] = useState(false)
  return <Btn icon={RefreshCw} size="sm" title="刷新" aria-label="刷新" className="iconbtn" loading={busy} onClick={async () => {
    setBusy(true)
    try { await refresh() } catch (e) { notify(errorText(e)) } finally { setBusy(false) }
  }}/>
}
export function Link({children,onClick,arrow=false}: {children:ReactNode;onClick:()=>void;arrow?:boolean}) {
  return <button type="button" className="link" onClick={onClick}>{arrow && <ArrowUpRight size={14}/>}{children}</button>
}
export function ReqLink({id,task,full=false}: {id?:string;task?:string;full?:boolean}) {
  const {execution,go:navigate} = useWork()
  const r = id && execution.reqs.get(id)
  if (!r) return <span className="muted">{id ? '关联内容不可用' : '项目级'}</span>
  return <Link arrow onClick={()=>navigate(r.version?'detail':'pool', (r.version && task) || r.id)}>{task || r.id}{full && ' · ' + r.title}</Link>
}
export function Pill({children,hue='gray',icon:Icon}: {children:ReactNode; hue?:string; icon?:LucideIcon}) {
  return <span className={'pill '+hue}>{Icon && <Icon size={13} aria-hidden/>}{children}</span>
}
export function Who({name}: {name?:string}) {
  const {data} = useDevflow()
  const i = data.members.filter(m=>m.kind==='agent').findIndex(m=>m.name===name)
  return <span className="who">{i>=0 ? <img alt="" src={appUrl('/brand/assistant-'+['blue','jade','orange','violet'][i%4]+'.svg')}/> : <UserRound size={14}/>}{name || '未指派'}</span>
}
export function Status({state}: {state:string}) {
  const tone = /已关闭|已验收|已上线|已完成|已采纳|已结案|已安装|已授权|已通过/.test(state)?'success':
    /否决|驳回|未采纳|阻塞|失败|已撤销|已过期/.test(state)?'error':
    /待复测|待评估|待调研|待复盘|等待|已挂起|暂停|未知/.test(state)?'warning':
    /进行中|修复中|运行中|已接管/.test(state)?'active':/待领取|待审核|测试/.test(state)?'info':'neutral'
  const icons = {active:CirclePlay,success:CircleCheck,error:CircleX,warning:Clock3,info:CircleDot,neutral:CircleDashed}
  return <DataTableStatus tone={tone} variant="soft" icon={icons[tone]}>{state}</DataTableStatus>
}
export {SearchBox} from '../work/controls'
type Options = (string | {value:string;label:string})[]
const options = (list:Options) => list.map(x=>typeof x==='string'?{value:x,label:x}:x)
type PickProps = {label:string;items:Options;value:string;onChange:(v:string)=>void}
export function Filter({label,items,value,onChange,width=116,all=true}: PickProps & {width?:number;all?:boolean}) {
  return <div className="pick compact" style={{width}}><Select label={label} options={options(all?[{label,value:'__any__'},...items]:items)} value={value || '__any__'} onValueChange={v=>onChange(v==='__any__'?'':v)}/></div>
}
export function Choice({label,items,name,initial,value,onChange,empty}: {label:string;items:Options;name:string;initial?:string;value?:string;onChange?:(v:string)=>void;empty?:string}) {
  const list = options(items)
  const [local,set] = useState(initial ?? (empty?'':list[0]?.value ?? ''))
  const current = value ?? local
  return <><Select label={label} options={empty?[{value:'__none__',label:empty},...list]:list} value={current || (empty?'__none__':'')} placeholder="请选择" onValueChange={v=>{const next=v==='__none__'?'':v;set(next);onChange?.(next)}}/><input type="hidden" name={name} value={current}/></>
}
export function Seg({label,items,value,onChange}:PickProps) {
  return <Segmented label={label} options={options(items)} value={value} onValueChange={onChange} className="segments"/>
}
export function Empty({title='没有符合条件的记录',detail='调整关键词或筛选条件后再试。',action='清除筛选',onClick,secondary,icon:Icon=Search}: {title?:string;detail?:string;action?:string;onClick?:()=>void;secondary?:{label:string;onClick:()=>void};icon?:LucideIcon}) {
  return <div className="empty"><div className="tile blue"><Icon size={24}/></div><b>{title}</b><span>{detail}</span>{(onClick||secondary)&&<div className="row wrap">{onClick && <Btn onClick={onClick}>{action}</Btn>}{secondary && <Btn variant="ghost" onClick={secondary.onClick}>{secondary.label}</Btn>}</div>}</div>
}
export function Table({cols,children,empty,className=''}:{cols:string[];children:ReactNode[];empty:ReactNode;className?:string}) {
  return <div className="tableScroll"><table aria-hidden={!children.length||undefined} className={'data '+className}><thead><tr>{cols.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{children}</tbody></table>{!children.length && empty}</div>
}
export function Fact({label,children}: {label:string;children:ReactNode}) {
  return <div className="fact"><small>{label}</small><div>{children}</div></div>
}
export function Reference({id,title,children}: {id:string;title:string;children?:ReactNode}) {
  return <section className="ref"><div className="row wrap"><b>{id}</b>{children}</div><strong>{title}</strong></section>
}
export function Tick({name,label,initial=false,value='yes',required=false,onChange}:{name:string;label:string;initial?:boolean;value?:string;required?:boolean;onChange?:(checked:boolean)=>void}) {
  const [checked,set]=useState(initial)
  return <><Checkbox label={label} checked={checked} required={required} onCheckedChange={v=>{set(v===true);onChange?.(v===true)}}/>{checked && <input type="hidden" name={name} value={value}/>}</>
}
export const errorText = (reason:unknown) => reason instanceof Error?reason.message:'请求失败，请稍后重试'
export const values = (form:FormData) => Object.fromEntries(Array.from(form,([k,v])=>[k,String(v).trim()])) as Record<string,string>
export type Submit = (fields:Record<string,string>, intent:string, data:FormData)=>void | PendingCommand | Promise<void>
export type Dismiss = {close:()=>void}

type ModalProps = Dismiss & {
  title:string; children:ReactNode; submit?:string; onSubmit?:Submit; extra?:ReactNode; danger?:boolean
  disabled?:boolean; dirty?:boolean; watchFields?:boolean; cancel?:string; revision?:number; current?:number; onReload?:()=>void; size?:'default'|'wide'|'doc'
  reloadLabel?:string
}
// Detail and confirmation steps can replace the portal. Keep their trigger scoped to this page.
const openers = new WeakMap<HTMLElement,HTMLElement>()
function focusContent(dialog:HTMLElement) {
  const heading=dialog.querySelector<HTMLElement>('h2')
  if(heading) heading.tabIndex=-1
  const input=dialog.querySelector<HTMLElement>('input:not([type=hidden],[type=checkbox],[type=radio],[type=file],:disabled), textarea:enabled')
  const scroll=dialog.querySelector('.ex-scroll')
  if(scroll) scroll.scrollTop=0
  const visible=(!dialog.querySelector('.bug-report-head')||window.innerWidth>760) && input && scroll && input.getClientRects().length && input.getBoundingClientRect().bottom<=scroll.getBoundingClientRect().bottom
  const target=visible ? input : heading ?? dialog
  target.focus({preventScroll:true})
}
export function Modal({title,children,submit,onSubmit,extra,danger,disabled,dirty=false,watchFields=false,close,cancel,revision,current,onReload,reloadLabel,size='default'}:ModalProps) {
  const {act,receipt,refresh} = useDevflow()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [pending,hold] = useState<PendingCommand>()
  const [missing,setMissing] = useState(false)
  const lock = useRef(false)
  const page = useRef<HTMLElement | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const stale = revision !== undefined && revision !== current
  useLayoutEffect(()=>{
    const dialog=form.current?.closest<HTMLElement>('[role=dialog]')
    if(dialog)focusContent(dialog)
    setError('')
  },[title])
  useLayoutEffect(()=>{
    if(!busy && error) feedback.current?.focus()
  },[busy,error])

  async function submitAction(event?:FormEvent<HTMLFormElement>,retry=false) {
    event?.preventDefault()
    if (lock.current || (event && (pending || stale || !onSubmit)) || (retry && (!missing || stale || disabled))) return
    const button = (event?.nativeEvent as SubmitEvent | undefined)?.submitter as HTMLButtonElement | null
    if (event && disabled && !button?.value) return
    let action=pending
    const checking=!!action && !retry
    lock.current=true
    setBusy(true)
    setMissing(false)
    setError('')
    try {
      if (event && onSubmit) {
        const data=new FormData(event.currentTarget)
        const result=await onSubmit(values(data),button?.value || '',data)
        if (!result) return
        action=result
      }
      if (!action) return
      const {type,payload,operationId,done}=action
      // A changed revision can be our own SSE event. It must not block a read.
      const result=checking ? (await receipt(operationId)).result : await act(type,payload,operationId)
      if(checking)await refresh()
      if(!form.current)return
      hold(undefined)
      await done(result)
    } catch (err) {
      const {status,code}=err as {status?:number;code?:string}
      if(checking){
        const absent=status===404 && code==='NOT_FOUND'
        setMissing(absent)
        setError(absent?'尚未查到回执。可再次核对，或用原操作号和原内容重试。':
          err instanceof TypeError?'网络中断，暂时无法核对原操作回执。':errorText(err))
      }else if(action && code==='OUTCOME_UNKNOWN'){
        hold(action)
        setError('提交结果暂时未知，请先核对原操作回执。关闭弹窗后可在本页个人中心核对。')
      }else{
        hold(undefined)
        setError(errorText(err))
      }
      if (status===409 || status===403) await refresh().catch(()=>{})
    } finally { setBusy(false); lock.current=false }
  }
  // Uncontrolled form fields and UIArc choices share the submitted values.
  const original=useRef<string|null>(null)
  const [edited,setEdited]=useState(false)
  function checkFields(){
    if(!watchFields||!form.current||lock.current||pending)return
    const value=JSON.stringify(Array.from(new FormData(form.current)).filter(([,v])=>typeof v==='string'))
    original.current??=value
    setEdited(value!==original.current)
  }
  // The dialog portal mounts after the owner, so take the baseline on form attachment.
  const attachForm=useCallback((node:HTMLFormElement|null)=>{
    form.current=node
    if(!node||!watchFields)return
    checkFields()
    // UIArc choices write hidden fields without a native change event.
    const observer=new MutationObserver(checkFields)
    observer.observe(node,{subtree:true,childList:true,attributes:true,attributeFilter:['value']})
    return ()=>{observer.disconnect();form.current=null}
  },[watchFields,pending])
  const {dismiss,prompt}=useDiscardGuard((dirty||edited)&&!pending,close,form)
  return <Dialog open onOpenChange={open=>{if(!open && !lock.current) dismiss()}}>
    <DialogContent aria-describedby={undefined} title={title} className={'modal ex-modal'+(size==='doc'?' ex-doc':size==='wide'?' ex-wide':'')}
      onEscapeKeyDown={event=>{
        if(event.isComposing||document.activeElement?.closest('.discussion-picker,.discussion-input [aria-expanded="true"]'))event.preventDefault()
      }}
      onOpenAutoFocus={e=>{
        const root=page.current=document.querySelector<HTMLElement>('.ex-page,.work-mine')
        const trigger=document.activeElement
        if(root && trigger instanceof HTMLElement && root.contains(trigger))openers.set(root,trigger)
        if(e.target instanceof HTMLElement){e.preventDefault();focusContent(e.target)}
      }}
      onCloseAutoFocus={e=>{
        e.preventDefault()
        const root=page.current
        if(!root?.isConnected || document.querySelector('[role=dialog]'))return
        const trigger=openers.get(root)
        openers.delete(root)
        if(trigger?.isConnected && trigger.getClientRects().length && !trigger.matches(':disabled'))trigger.focus({preventScroll:true})
        else {root.tabIndex=-1;root.focus({preventScroll:true})}
      }}>
      <form ref={attachForm} onChange={watchFields?checkFields:undefined} onSubmit={submitAction} aria-busy={busy}>
        <div className="ex-scroll"><fieldset className="ex-fieldset" disabled={busy || !!pending}>
          <div className="fields">{children}
            {stale && !pending && <Alert title="记录已更新，草稿仍在" tone="warning">当前表单基于修订 {revision}，最新修订 {current ?? '不可用'}。请先核对最新内容。{onReload && <Link onClick={onReload}>{reloadLabel??'放弃输入并重新载入'}</Link>}</Alert>}
          </div>
        </fieldset>
        {error && <div ref={feedback} className="red ex-error" role="alert" tabIndex={-1}>{error}</div>}
        {pending && <OperationNumber id={pending.operationId}/>}
        </div>
        <fieldset className="ex-fieldset" disabled={busy}>
          <div className="footer row wrap"><span className="grow"/><Btn onClick={dismiss}>{pending?'关闭':cancel || (submit?'取消':'关闭')}</Btn>
            {pending ? <>
              {missing && !stale && !disabled && <Btn onClick={()=>submitAction(undefined,true)}>按原内容重试</Btn>}
              <Btn variant="primary" loading={busy} onClick={()=>submitAction()}>核对原操作回执</Btn>
            </> : <>
              {submit && <Btn type="submit" loading={busy} disabled={disabled || stale} variant={danger?'danger':'primary'}>{submit}</Btn>}
              {extra && <div className="row wrap ex-extra">{extra}</div>}
            </>}
          </div>
        </fieldset>
      </form>
      {prompt}
    </DialogContent>
  </Dialog>
}
export function Missing({close}:Dismiss) {
  return <Modal title="内容不可用" close={close} cancel="返回列表"><p>请核对当前项目和访问权限。</p></Modal>
}
