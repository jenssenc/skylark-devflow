import { useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, CircleCheck, CircleDashed, CircleDot, CirclePlay, CircleX, Clock3, RefreshCw, Search, UserRound, type LucideIcon } from 'lucide-react'
import { Alert, Button, Checkbox, DataTableStatus, Dialog, DialogContent, SearchField, Segmented, Select, Tabs, TabsList, TabsTrigger } from '../ui'
import { useDevflow } from '../client'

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
  const {data,navigate} = useDevflow()
  const r = data.requirements.find(row=>row.id===id)
  if (!r) return <span className="muted">{id ? '关联内容不可用' : '项目级'}</span>
  return <Link arrow onClick={()=>navigate(r.version?'detail':'pool', (r.version && task) || r.id)}>{task || r.id}{full && ' · ' + r.title}</Link>
}
export function Pill({children,hue='gray',icon:Icon}: {children:ReactNode; hue?:string; icon?:LucideIcon}) {
  return <span className={'pill '+hue}>{Icon && <Icon size={13} aria-hidden/>}{children}</span>
}
export function Who({name}: {name?:string}) {
  const {data} = useDevflow()
  const i = data.members.filter(m=>m.kind==='agent').findIndex(m=>m.name===name)
  return <span className="who">{i>=0 ? <img alt="" src={'/brand/assistant-'+['blue','jade','orange','violet'][i%4]+'.svg'}/> : <UserRound size={14}/>}{name || '未指派'}</span>
}
export function Status({state}: {state:string}) {
  const tone = /已关闭|已验收|已上线|已完成|已采纳|已结案|已安装|已授权|已通过/.test(state)?'success':
    /否决|驳回|未采纳|阻塞|失败|已撤销|已过期/.test(state)?'error':
    /待复测|待评估|待调研|待复盘|等待|已挂起|暂停|未知/.test(state)?'warning':
    /进行中|修复中|运行中|已接管/.test(state)?'active':/待领取|待审核|测试/.test(state)?'info':'neutral'
  const icons = {active:CirclePlay,success:CircleCheck,error:CircleX,warning:Clock3,info:CircleDot,neutral:CircleDashed}
  return <DataTableStatus tone={tone} variant="soft" icon={icons[tone]}>{state}</DataTableStatus>
}
export function SearchBox({label,value,onChange}: {label:string;value:string;onChange:(v:string)=>void}) {
  return <div className="search compact"><SearchField label={label} placeholder={label} value={value} onValueChange={onChange}/>{!value && <kbd>/</kbd>}</div>
}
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
export function Strip({items,value,onChange,counts}: {items:string[];value:string;onChange:(v:string)=>void;counts:number[]}) {
  return <Tabs value={value} className="strip" onValueChange={onChange}><TabsList aria-label="切换分组">{items.map((label,i)=><TabsTrigger key={label} value={label}><span className="tabname">{label}<span className="counter">{counts[i]}</span></span></TabsTrigger>)}</TabsList></Tabs>
}
export function Empty({title='没有符合条件的记录',detail='调整关键词或筛选条件后再试。',action='清除筛选',onClick,icon:Icon=Search}: {title?:string;detail?:string;action?:string;onClick?:()=>void;icon?:LucideIcon}) {
  return <div className="empty"><div className="tile blue"><Icon size={24}/></div><b>{title}</b><span>{detail}</span>{onClick && <Btn onClick={onClick}>{action}</Btn>}</div>
}
export function Table({cols,children,empty,className=''}:{cols:string[];children:ReactNode[];empty:ReactNode;className?:string}) {
  return <div className="tableScroll"><table className={'data '+className}><thead><tr>{cols.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{children}</tbody></table>{!children.length && empty}</div>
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
export type Submit = (fields:Record<string,string>, intent:string, data:FormData)=>unknown
export type Dismiss = {close:()=>void}

type ModalProps = Dismiss & {
  title:string; children:ReactNode; submit?:string; onSubmit?:Submit; extra?:ReactNode; danger?:boolean
  disabled?:boolean; cancel?:string; revision?:number; current?:number; onReload?:()=>void
}
// Keep the editor mounted on failures. An incoming SSE refresh may not upgrade a draft's revision.
export function Modal({title,children,submit,onSubmit,extra,danger,disabled,close,cancel,revision,current,onReload}:ModalProps) {
  const {refresh} = useDevflow()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const lock = useRef(false)
  const parent = useRef<HTMLElement | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const stale = revision !== undefined && revision !== current
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (lock.current || stale || !onSubmit) return
    const button = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    if (disabled && !button?.value) return
    const form = new FormData(e.currentTarget)
    lock.current=true
    setBusy(true)
    setError('')
    try { await onSubmit(values(form), button?.value || '', form) }
    catch (err) {
      setError(errorText(err))
      const status=(err as {status?:number})?.status
      if (status===409 || status===403) await refresh().catch(()=>{})
      requestAnimationFrame(()=>feedback.current?.scrollIntoView({block:'nearest'}))
    } finally { setBusy(false); lock.current=false }
  }
  return <Dialog open onOpenChange={open=>{if(!open && !lock.current) close()}}>
    <DialogContent aria-describedby={undefined} title={title} className="modal ex-modal"
      onOpenAutoFocus={()=>{parent.current=document.activeElement as HTMLElement}}
      onCloseAutoFocus={e=>{if(parent.current?.isConnected && !document.querySelector('[role=dialog]')) {e.preventDefault();parent.current.focus({preventScroll:true})}}}>
      <form onSubmit={send} aria-busy={busy}>
        <div className="ex-scroll"><fieldset className="ex-fieldset" disabled={busy}>
          <div className="fields">{children}
            {stale && <Alert title="记录已更新，草稿仍在" tone="warning">当前表单基于修订 {revision}，最新修订 {current ?? '不可用'}。请先核对最新内容。{onReload && <Link onClick={onReload}>放弃输入并重新载入</Link>}</Alert>}
            {error && <div ref={feedback} className="red" role="alert">{error}</div>}
          </div>
        </fieldset></div>
        <fieldset className="ex-fieldset" disabled={busy}>
          <div className="footer row wrap"><span className="grow"/><Btn onClick={close}>{cancel || (submit?'取消':'关闭')}</Btn>
            {submit && <Btn type="submit" loading={busy} disabled={disabled || stale} variant={danger?'danger':'primary'}>{submit}</Btn>}
            {extra && <div className="row wrap ex-extra">{extra}</div>}
          </div>
        </fieldset>
      </form>
    </DialogContent>
  </Dialog>
}
export function Missing({close}:Dismiss) {
  return <Modal title="内容不可用" close={close} cancel="返回列表"><p>请核对当前项目和访问权限。</p></Modal>
}
