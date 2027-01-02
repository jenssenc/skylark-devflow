import {memo, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode} from 'react'
import {ArrowDownToLine, ArrowLeft, Menu, CirclePlay, CircleCheck, CircleX, Clock3, CircleDot, CircleDashed, UserRound, Inbox, Search, Plus, Zap, MessageCircle, RotateCcw, Paperclip, ExternalLink, type LucideIcon} from 'lucide-react'
import {Alert, Avatar, Button, Checkbox, DataTableStatus, Dialog, DialogContent, Input, SearchField, Select, Tabs, TabsList, TabsTrigger, Textarea} from '../ui'
import {appUrl} from '../basePath'
import {useDevflow,useMemberNames,type PendingCommand} from '../client'
import {OperationNumber} from '../ReceiptStatus'
import {ends, formatBytes, isLocalAttachmentUrl, previewURL, stages, tags, unique, type Attachment, type Filters, type Requirement} from './model'
import {TestDateRangeFilter} from './TestDateRangeFilter'

export const options = (arr:string[]) => unique(arr).map(value=>({value,label:value}))
export function Btn({icon:Icon,children,variant='secondary', ...props}:ComponentProps<typeof Button> & {icon?:LucideIcon}) {
  return <Button data-rental-arc-button="" data-button-kind={variant} type="button" variant={variant} {...props}>
    {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden/>}{children}
  </Button>
}
export function Tool({label,icon,onClick,secondary=false,disabled,pressed}:{label:string,icon:LucideIcon,onClick:()=>void,secondary?:boolean,disabled?:boolean,pressed?:boolean}) {
  return <Btn icon={icon} className={'iconbtn'+(pressed?' chosen':'')} title={label} aria-label={label} aria-pressed={pressed} size="sm" onClick={onClick} disabled={disabled} variant={secondary?'secondary':'ghost'}/>
}
export function Create({onClick}:{onClick:()=>void}) {return useDevflow().can('request')?<Btn variant="primary" icon={Plus} onClick={onClick}>新建需求</Btn>:null}
export function ReturnLink(){
  const {returnLabel,back}=useDevflow()
  return returnLabel?<Btn size="sm" icon={ArrowLeft} onClick={back}>{returnLabel}</Btn>:null
}
export function Link({children, icon:Icon, onClick}:{children:ReactNode,icon?:LucideIcon,onClick:()=>void}) {
  return <button type="button" className="link" onClick={onClick}>{Icon && <Icon size={14} aria-hidden/>}{children}</button>
}
export function External({url,children}:{url:string,children:ReactNode}) {
  const href = previewURL(url)
  return href ? <a className="link" href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{children}</a> : <small>链接不可用</small>
}
export function AttachmentLink({attachment}:{attachment:Attachment}) {
  if (isLocalAttachmentUrl(attachment.url)) {
    const size = formatBytes(attachment.size)
    const isHtml = /\.html?$/i.test(attachment.name)
    const tip = attachment.name + (size ? ' · ' + size : '') + (isHtml ? ' · 下载后用浏览器打开' : '')
    return <a className="work-file-chip is-local" href={`${appUrl(attachment.url)}?download=1`} download={attachment.name} title={tip}>
      <ArrowDownToLine size={13} aria-hidden/><span>{attachment.name}</span>{size && <small>{size}</small>}
    </a>
  }
  const href = previewURL(attachment.url)
  if (!href) return <small>链接不可用</small>
  return <a className="work-file-chip" href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" title={href}>
    <Paperclip size={13} aria-hidden/><span>{attachment.name}</span><ExternalLink size={12} aria-hidden/>
  </a>
}
export function Count({n}:{n:number}) {return <span className="counter">{n}</span>}
export function Unread({n}:{n:number}) {return n>0 ? <span className="unread" role="img" aria-label={n+' 条未读'}>{n}</span>:null}
export function Urgent(){return <span className="pill orange"><Zap size={13}/>加急</span>}
export const Who=memo(function Who({name,avatar=false}:{name?:string,avatar?:boolean}) {
  const {agents,me}=useMemberNames()
  const i=agents.get(name??'')??-1
  return <span className="who" title={name}>{i>=0 ? <img src={appUrl('/brand/assistant-'+['blue','jade','orange','violet'][i%4]+'.svg')} alt="Agent"/> : avatar && name && name===me ? <Avatar name={name} size="sm" src={appUrl('/brand/profile.svg')}/> : <UserRound size={14}/>}{name||'未指派'}</span>
})
const statusIcons = {active:CirclePlay,success:CircleCheck,error:CircleX,warning:Clock3,info:CircleDot,neutral:CircleDashed}
export function Status({s}:{s:string}) {
  const tone = /已关闭|已验收|已上线|已完成|已结案|已解决/.test(s)?'success':/否决|驳回|受阻|失败|待返工/.test(s)?'error':/待复测|待评估|协助|待.*确认|待完善|等待|讨论|待联调|待协作|待决策|已暂停/.test(s)?'warning':/进行中|修复中|联调中|运行中/.test(s)?'active':/待领取|待审核|测试/.test(s)?'info':'neutral'
  return <DataTableStatus tone={tone} variant="soft" icon={statusIcons[tone]}>{s}</DataTableStatus>
}
// These views reuse a single content region outside the ZELO tab strip.
export function useTabPanel(active:number){
  const id=useId()
  return {id,role:'tabpanel','aria-labelledby':id+'-tab-'+active,tabIndex:0}
}
export function Strip({labels,counts=[],active,onChange,panelId}:{labels:string[],counts?:(number|undefined)[],active:number,onChange:(tab:number)=>void,panelId?:string}) {
  return <Tabs className="strip" value={String(active)} onValueChange={v=>onChange(+v)}><TabsList aria-label="切换分组">{labels.map((name,i)=><TabsTrigger key={name} value={String(i)}
    {...(panelId?{id:panelId+'-tab-'+i,'aria-controls':panelId}:{})}><span className="tabname">{name}{counts[i]!=null && <Count n={counts[i]}/>}</span></TabsTrigger>)}</TabsList></Tabs>
}
export function JumpMenu({title,labels,counts=[],active,onChange,caption}:{title:string,labels:string[],counts?:(number|undefined)[],active:number,onChange:(index:number)=>void,caption?:string}){
  const [shown,setShown]=useState(false)
  return <><button type="button" className="work-jump" aria-label={title} aria-haspopup="dialog" aria-expanded={shown} title={title} onClick={()=>setShown(true)}>{caption||<Menu size={18}/>}</button>
    {shown&&<Sheet title={title} close={()=>setShown(false)}><div className="work-jump-grid">
      {labels.map((label,i)=><button key={label} type="button" aria-current={active===i?'page':undefined}
        onClick={()=>{setShown(false);onChange(i)}}>{label}{counts[i]!=null&&<Count n={counts[i]}/>}</button>)}
    </div></Sheet>}
  </>
}
type EmptyAction=NonNullable<ComponentProps<typeof Btn>['onClick']>
export function Empty({title='没有符合条件的记录',detail='调整关键词或筛选条件后再试。',action='清除筛选',onClick,secondary,icon:Icon=Search,className=''}:{title?:string,detail?:string,action?:string,onClick?:EmptyAction,secondary?:{label:string,onClick:EmptyAction},icon?:LucideIcon,className?:string}) {
  return <div className={'empty '+className}><div className="tile blue"><Icon size={24}/></div><b>{title}</b><span>{detail}</span>{(onClick||secondary)&&<div className="row wrap">{onClick && <Btn onClick={onClick}>{action}</Btn>}{secondary && <Btn variant="ghost" onClick={secondary.onClick}>{secondary.label}</Btn>}</div>}</div>
}
export function OtherMatches({current,target,count,show,clear,result}:{current:string;target:string;count:number;show:()=>void;clear:()=>void;result:string}) {
  const reveal=(change:()=>void,selector:string):EmptyAction=>event=>{
    const page=event.currentTarget.closest('main')
    change()
    requestAnimationFrame(()=>{
      if(!page?.isConnected||document.activeElement!==document.body)return
      const item=page.querySelector<HTMLElement>(selector)
      item?.focus({preventScroll:true})
      item?.scrollIntoView({block:'nearest'})
    })
  }
  return <Empty className="other-matches" title={'「'+current+'」无匹配项'} detail={(target==='全部'?'其他分组':'「'+target+'」')+'有 '+count+' 条符合当前条件。'}
    action={target==='全部'?'查看全部匹配':'查看「'+target+'」'} onClick={reveal(show,result)}
    secondary={{label:'清除筛选',onClick:reveal(clear,'input[type="search"]')}}/>
}
// Read-only tables need a keyboard stop only while some columns are off screen.
function focusScrollableTable(el:HTMLDivElement|null){
  if(!el)return
  const update=()=>{if(el.scrollWidth>el.clientWidth)el.tabIndex=0;else el.removeAttribute('tabindex')}
  const observer=new ResizeObserver(update)
  observer.observe(el)
  if(el.firstElementChild)observer.observe(el.firstElementChild)
  update()
  return ()=>observer.disconnect()
}
export function Table({cols,rows,cls='',empty,scrollLabel}:{cols:ReactNode[],rows:ReactNode[],cls?:string,empty?:ReactNode,scrollLabel?:string}) {
  return <div className="tableScroll" ref={scrollLabel?focusScrollableTable:undefined} role={scrollLabel?'region':undefined} aria-label={scrollLabel}>
    <table className={'data '+cls}><thead><tr>{cols.map((c,i)=><th scope="col" key={i}>{c}</th>)}</tr></thead><tbody>{rows}</tbody></table>{!rows.length && empty}</div>
}
export function SearchBox({value='',onChange,label='搜索编号、需求或任务'}:{value?:string,onChange:(s:string)=>void,label?:string}) {
  return <div className="search compact"><SearchField aria-keyshortcuts="/" label={label} placeholder={label} value={value} onValueChange={onChange}/>{!value && <kbd>/</kbd>}</div>
}
export function Pick({label,value,values,onChange,width=116,all=true}:{label:string,value?:string,values:string[],onChange:(s:string)=>void,width?:number,all?:boolean}) {
  const items=all ? [{label,value:'*'},...unique(values).map(s=>({value:'='+s,label:s}))] : options(values)
  return <div className="pick compact" style={{width}}><Select label={label} options={items} value={all ? (value?'='+value:'*') : value||''} placeholder="暂无版本" disabled={!items.length} onValueChange={v=>{if(v)onChange(all?v.slice(1):v)}}/></div>
}
export function Toggle({label,icon,onClick,checked,title}:{label:string,icon:LucideIcon,onClick:()=>void,checked?:boolean,title?:string}) {
  return <Btn icon={icon} title={title} className={checked?'chosen':''} aria-pressed={!!checked} onClick={onClick}>{label}</Btn>
}
export function useCompactLayout(){
  const [compact,set]=useState(()=>window.matchMedia('(max-width:760px)').matches)
  useEffect(()=>{
    const query=window.matchMedia('(max-width:760px)')
    const update=()=>set(query.matches)
    update();query.addEventListener('change',update)
    return ()=>query.removeEventListener('change',update)
  },[])
  return compact
}
export function Tools({kind,rows,f,change,version,onVersion,allowAllVersions,part}:{part?:'primary'|'secondary',kind:'board'|'pool'|'detail',rows:Requirement[],f:Filters,change:(f:Filters)=>void,version?:string,onVersion?:(v:string)=>void,allowAllVersions?:boolean}) {
  const {data}=useDevflow()
  const patch = (p:Filters)=>change({...f,...p})
  const versionValues=data.versions.map(v=>v.name)
  const pickVersions=allowAllVersions&&versionValues.length?['全部版本',...versionValues]:versionValues
  return <>
    {part!=='secondary'&&<><SearchBox value={f.q} onChange={q=>patch({q})} label={kind==='board'?undefined:'搜索需求、提出人或协作者'}/>
    {onVersion && <Pick label="选择版本" all={false} values={pickVersions} value={allowAllVersions&&f.allVersions?'全部版本':version} onChange={onVersion} width={allowAllVersions?116:100}/>}</>}
    {part!=='primary'&&<>{kind==='board' && <Pick label="全部方向" values={[...ends,...rows.flatMap(r=>r.ends)]} value={f.end} onChange={end=>patch({end})} width={108}/>}
    {(kind!=='pool'||f.tag||rows.some(r=>r.tag)) && <Pick label="全部标签" values={kind==='pool'?rows.map(r=>r.tag):[...tags,...rows.map(r=>r.tag)]} value={f.tag} onChange={tag=>patch({tag})} width={kind==='pool'?138:undefined}/>}
    {kind==='board' ? <Pick label="负责人" values={rows.flatMap(r=>[r.owner||'未指派',...r.tasks.map(t=>t.owner)])} value={f.owner} onChange={owner=>patch({owner})} width={128}/> : <>
      <Pick label="提出人" values={rows.map(r=>r.author)} value={f.by} onChange={by=>patch({by})} width={120}/>
      <Pick label="全部状态" values={kind==='pool'?['待评估','已否决']:stages} value={f.status} onChange={status=>patch({status})} width={132}/></>}
    {kind==='board' && <TestDateRangeFilter from={f.testFrom} to={f.testTo} onChange={(testFrom,testTo)=>patch({testFrom,testTo})}
      version={version} allVersions={f.allVersions} onAllVersions={allowAllVersions&&onVersion?()=>onVersion('全部版本'):undefined}/>}
    <Toggle label="只看加急" icon={Zap} onClick={()=>patch({hot:!f.hot})} checked={f.hot}/>
    <Toggle title={(kind==='pool'?'需求池':f.allVersions?'全部版本':'当前版本')+'的未读消息总数，不随搜索和其他筛选变化'} label={'未读 '+rows.reduce((total,r)=>total+r.unread,0)} icon={MessageCircle} onClick={()=>patch({unread:!f.unread})} checked={f.unread}/>
    <Tool label="重置筛选" icon={RotateCcw} secondary onClick={()=>change({allVersions:f.allVersions,week:f.week,testDateSort:f.testDateSort})}/></>}
  </>
}
export function Fact({label,children}:{label:string,children:ReactNode}) {return <div className="fact"><small>{label}</small><div>{children}</div></div>}
export function Reference({item,children}:{item:{id:string,title:string},children?:ReactNode}) {return <section className="ref"><div className="row"><b>{item.id}</b>{children}</div><strong>{item.title}</strong></section>}
export function useFields(initial:Record<string,string>={},defaults?:(edits:Record<string,string>)=>Record<string,string>) {
  const [edits,setValues]=useState(initial)
  // Derived suggestions follow live data until the user edits a field, including clearing it.
  const values:Record<string,string>=defaults?{...defaults(edits),...edits}:edits
  const set=(key:string,value:string)=>setValues(v=>({...v,[key]:value}))
  function field(key:string,label:string,placeholder='',type='text',required=false){
    const base={key,label,placeholder,required,value:values[key]||'',onChange:(e:{target:{value:string}})=>set(key,e.target.value)}
    const {key:id,...props}=base
    return type==='area'?<Textarea key={id} rows={4} {...props}/>:<Input key={id} type={type} {...props}/>
  }
  function choice(key:string,label:string,arr:string[],placeholder='请选择') {
    return <Select key={key} label={label} options={options(arr)} value={values[key]||''} placeholder={placeholder} onValueChange={v=>{if(v)set(key,v)}}/>
  }
  const base=useRef(initial)
  const changed=Object.keys(edits).some(key=>(edits[key]??'')!==(base.current[key]??''))
  return {values,set,field,choice,changed}
}
export function Checks({label,items,value,onChange,action}:{label:string,items:{id:string,label:string}[],value:string[],onChange:(s:string[])=>void,action?:ReactNode}) {
  if(!items.length)return null
  return <div className="work-checks" role="group" aria-label={label}><b>{label} {action}</b>{items.map(i=><Checkbox key={i.id} label={i.label} checked={value.includes(i.id)} onCheckedChange={checked=>onChange(checked?[...value,i.id]:value.filter(s=>s!==i.id))}/>)}</div>
}
// Keep the original form mounted, including its editor, uploads and undo history.
export function useDiscardGuard(dirty:boolean,close:()=>void,form:React.RefObject<HTMLFormElement|null>){
  const {visit}=useDevflow()
  const [asking,ask]=useState(false)
  const previous=useRef<HTMLElement|null>(null)
  const lastField=useRef<HTMLElement|null>(null)
  const latest=useRef(close)
  useLayoutEffect(()=>{latest.current=close},[close])
  function dismiss(){
    if(!dirty)return latest.current()
    const field=lastField.current
    previous.current=field?.getClientRects().length?field:document.activeElement as HTMLElement|null
    ask(true)
  }
  useLayoutEffect(()=>{
    if(!dirty)return
    // Treat browser Back like Esc in the topmost editor. Keep the form mounted.
    const previousGuard=visit.guard
    const guard=()=>{if(!document.querySelector('[data-resume]'))dismiss()}
    visit.guard=guard
    // Clicking the X first moves focus to that button. Resume in the field the user was editing.
    const remember=()=>{
      const el=document.activeElement
      if(el instanceof HTMLElement&&form.current?.contains(el)&&el.matches('textarea,input:not([type=hidden]),[contenteditable=true],[role=combobox]'))lastField.current=el
    }
    remember()
    document.addEventListener('focusin',remember)
    const warn=(event:BeforeUnloadEvent)=>event.preventDefault()
    window.addEventListener('beforeunload',warn)
    return ()=>{
      document.removeEventListener('focusin',remember)
      if(visit.guard===guard)visit.guard=previousGuard
      window.removeEventListener('beforeunload',warn)
    }
  },[dirty,visit])
  const prompt=asking&&<Dialog open onOpenChange={ask}><DialogContent title="放弃未提交的内容？" description="放弃后，填写的内容和附件选择将丢失。"
    onOpenAutoFocus={e=>{if(e.target instanceof HTMLElement){e.preventDefault();e.target.querySelector<HTMLButtonElement>('[data-resume]')?.focus()}}}
    onCloseAutoFocus={e=>{e.preventDefault();const target=previous.current
      if(target?.isConnected){target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'})}
    }}>
    <div className="row"><span className="grow"/><Btn data-resume="" onClick={()=>ask(false)}>继续编辑</Btn><Btn variant="danger" onClick={()=>{ask(false);latest.current()}}>确认放弃</Btn></div>
  </DialogContent></Dialog>
  return {dismiss,prompt}
}
export function Sheet({title,children,close,dirty=false,submit,prepare,label,other,closeLabel,danger,wide,disabled=false,onEscapeKeyDown,onKeyDown,fallbackFocus}:{title:string,children:ReactNode,close:()=>void,dirty?:boolean,submit?:()=>Promise<unknown>|void,prepare?:()=>PendingCommand,label?:string,other?:ReactNode,closeLabel?:string,danger?:boolean,wide?:boolean,disabled?:boolean,fallbackFocus?:()=>HTMLElement|null|undefined} & Pick<ComponentProps<typeof DialogContent>,'onEscapeKeyDown'|'onKeyDown'>) {
  const {refresh,act,receipt}=useDevflow()
  const [pending,hold]=useState<PendingCommand>()
  const [missing,setMissing]=useState(false)
  const form=useRef<HTMLFormElement>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const lock=useRef(false)
  const [trigger]=useState(()=>document.activeElement)
  async function run(retry=false) {
    if(lock.current||(!submit&&!prepare)||((!pending||retry)&&disabled)||(retry&&!missing))return
    let action=pending
    const lookup=!!action&&!retry
    lock.current=true
    setBusy(true); setError(''); setMissing(false)
    try {
      if(!prepare)return await submit?.()
      // An SSE update may already reflect our write. Read the original receipt
      // even when this open editor is now based on an outdated revision.
      action??=prepare()
      const {type,payload,operationId,done}=action
      const result=lookup?(await receipt(operationId)).result:await act(type,payload,operationId)
      if(lookup)await refresh()
      if(!form.current)return
      hold(undefined);done(result)
    } catch(e:any) {
      if(lookup){
        const absent=e.status===404&&e.code==='NOT_FOUND'
        setMissing(absent)
        setError(absent?'未查到回执，可再次核对或按原内容重试。':e instanceof TypeError?'暂时无法核对回执，请检查网络。':e.message)
      }else{
        hold(e.code==='OUTCOME_UNKNOWN'?action:undefined)
        setError(e.message||'未能完成操作，请重试')
      }
      if(e.status===409||e.status===403)await refresh().catch(()=>{})
      requestAnimationFrame(()=>document.querySelector('.work-error')?.scrollIntoView({block:'nearest'}))
    } finally {setBusy(false); lock.current=false}
  }
  const {dismiss,prompt}=useDiscardGuard(dirty&&!pending,close,form)
  return <Dialog open onOpenChange={v=>{if(!v&&!lock.current)dismiss()}}><DialogContent title={title} className={'modal work-modal'+(wide?' work-wide':'')} aria-describedby={undefined}
    onEscapeKeyDown={event=>{
      if(event.isComposing||document.activeElement?.closest('.discussion-picker,.discussion-input [aria-expanded="true"]'))event.preventDefault()
      else onEscapeKeyDown?.(event)
    }} onKeyDown={onKeyDown}
    onOpenAutoFocus={e=>{
      if(!label||window.innerWidth<=760||!(e.target instanceof HTMLElement))return
      const input=e.target.querySelector<HTMLInputElement>('.work-req-title-input:enabled')
      if(input){e.preventDefault();input.focus({preventScroll:true})}
    }}
    onCloseAutoFocus={e=>{
      // Some actions replace their last available trigger with a result link.
      const target=trigger instanceof HTMLElement&&trigger.isConnected?trigger:fallbackFocus?.()
      if(target?.isConnected){e.preventDefault();target.focus({preventScroll:target===trigger})}
    }}>
    <form ref={form} onSubmit={e=>{e.preventDefault();e.stopPropagation();void run()}}><div className="work-scroll"><fieldset disabled={busy||!!pending} className="fields work-fields">{children}{error&&<div className="work-error" role="alert"><Alert tone="danger" title={error}/></div>}</fieldset></div>
      {pending&&<OperationNumber id={pending.operationId}/>}
      {(label||other||closeLabel)&&<div className="footer row wrap">{!busy&&!pending&&other}<span className="grow"/>
        <Btn disabled={busy} onClick={dismiss}>{closeLabel??(label&&!pending?'取消':'关闭')}</Btn>
        {pending&&missing&&<Btn disabled={disabled||busy} onClick={()=>void run(true)}>按原内容重试</Btn>}
        {label&&<Btn type="submit" variant={danger?'danger':'primary'} loading={busy} disabled={busy||(disabled&&!pending)}>{pending?'核对原操作回执':label}</Btn>}
      </div>}
    </form>{prompt}</DialogContent></Dialog>
}
// Secondary records open on demand without changing the current route or form.
export function RecordLink({title,label,children}:{title:string,label?:string,children:ReactNode}){
  const [visible,setVisible]=useState(false)
  const body=useRef<HTMLDivElement>(null)
  // A fast Esc can arrive before the nested Radix layer has registered with its parent.
  useLayoutEffect(()=>{
    if(!visible)return
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing)return
      const layer=body.current?.closest('[role=dialog]')
      if(!layer||layer!==Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=listbox],[role=menu]')).at(-1))return
      event.preventDefault();event.stopPropagation();setVisible(false)
    }
    window.addEventListener('keydown',escape,true)
    return ()=>window.removeEventListener('keydown',escape,true)
  },[visible])
  return <><Link onClick={()=>setVisible(true)}>{label??'查看'+title}</Link>
    {visible&&<Sheet title={title} close={()=>setVisible(false)} closeLabel="返回">
      <div ref={body} className="work-records">{children}</div>
    </Sheet>}
  </>
}
export function Unknown({onClick}:{onClick:()=>void}) {return <Empty title="无法打开此项" detail="请检查当前项目和访问权限。" action="返回需求看板" icon={Inbox} onClick={onClick}/>}
