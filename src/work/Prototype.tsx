import {prototypeScope, reviewedFiles, verifiedView, type PrototypeSource} from './prototypeAssets'
import {interactiveSource,stepSample} from './prototypeRuntime'
import {permitsDuty} from '../roles'
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {getArcPalette} from '@admin/app/arcTokens'
import {ArrowDownToLine, ArrowUp, ArrowDown, ChevronLeft, ChevronRight, ExternalLink, FileCode, Image, Link2, Maximize2, Minimize2, Monitor, Plus, RotateCcw, Smartphone, Upload, X} from 'lucide-react'
import {appUrl} from '../basePath'
import {command} from '../client'
import {Alert, Input, Textarea} from '../ui'
import {useWork} from './context'
import {Btn, External, Link, Pick, Sheet, Strip, Tool, useTabPanel} from './controls'
import {isLocalAttachmentUrl, previewURL, scheduled, type Attachment, type PrototypeRow, type Requirement} from './model'
import {RequirementMarkdown, RequirementMarkdownEditor, uploadInlineAttachment} from './RequirementMarkdown'
import {useRevision} from './revision'
import type {Proposal} from '../extra/model'

const isHtml=(a:Attachment)=>isLocalAttachmentUrl(a.url)&&a.mime?.split(';')[0]==='text/html'
const supported=(a:Attachment)=>isHtml(a)||!!previewURL(a.url)
// Uploaded documents are untrusted. Allow self-contained graphics and styles
// in an isolated frame. External prototypes only open by explicit link.
const policy=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">`
// Only opt-in HTML receives a palette. All colors come from the local Arc
// tokens. No account data or extra script permissions enter the sandbox.
function previewSource(text:string, dark:boolean, accent?:string|null){
  const marker='<html data-skylark-theme '
  if(!text.startsWith(marker))return text
  const p=getArcPalette(dark,accent)
  const colors={accent:p.primary,ink:p.primaryInk,hover:p.primaryHover,link:p.link,
    surface:p.surface,subtle:p.muted,page:p.background,text:p.foreground,secondary:p.secondary,
    muted:p.subdued,border:p.border,stroke:p.strongBorder}
  const vars=Object.entries(colors).map(([key,value])=>'--skylark-'+key+':'+value).join(';')
  const theme=dark?'dark':'light'
  return marker+'class="'+theme+'" data-theme="'+theme+'" style="'+vars+'" '+text.slice(marker.length)
}

// A slow request for the previous step must never replace the current one.
type ReviewedFiles=Awaited<ReturnType<typeof reviewedFiles>>
type ReviewedEntry=ReviewedFiles extends Map<string,infer V>?V:never
type CachedHtml={source:string;view?:string}
const noScripts:ReviewedFiles=new Map()
const MAX_PROTOTYPE_CACHE=32
const prototypeCache=new Map<string,CachedHtml>()
const prototypeInflight=new Map<string,Promise<CachedHtml>>()

function cacheKey(url:string,entry?:ReviewedEntry){
  return entry?url+'\0'+entry[0]+'\0'+entry[1]:url+'\0'
}
function readCachedHtml(url:string,entry?:ReviewedEntry){
  const key=cacheKey(url,entry)
  const hit=prototypeCache.get(key)
  if(!hit)return undefined
  prototypeCache.delete(key)
  prototypeCache.set(key,hit)
  return hit
}
function writeCachedHtml(url:string,entry:ReviewedEntry|undefined,value:CachedHtml){
  if(!value.source)return
  if(entry&&value.view!==entry[0])return
  const key=cacheKey(url,entry)
  prototypeCache.delete(key)
  prototypeCache.set(key,value)
  if(prototypeCache.size>MAX_PROTOTYPE_CACHE){
    const oldest=prototypeCache.keys().next().value
    if(oldest!==undefined)prototypeCache.delete(oldest)
  }
}
function loadHtmlDocument(url:string,entry:ReviewedEntry|undefined,force=false):Promise<CachedHtml>{
  const key=cacheKey(url,entry)
  if(!force){
    const hit=readCachedHtml(url,entry)
    if(hit)return Promise.resolve(hit)
    const pending=prototypeInflight.get(key)
    if(pending)return pending
  }else{
    prototypeCache.delete(key)
  }
  let task:Promise<CachedHtml>|undefined
  task=(async()=>{
    try {
      const response=await fetch(appUrl(url),{credentials:'same-origin',redirect:'error'})
      if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='text/html')return {source:''}
      const bytes=await response.arrayBuffer()
      const view=await verifiedView(entry,bytes).catch(()=>undefined)
      const source=new TextDecoder().decode(bytes).replace(/^\s*<!doctype[^>]*>/i,'').trimStart()
      const result={source,view}
      writeCachedHtml(url,entry,result)
      return result
    } catch {
      return {source:''}
    } finally {
      if(prototypeInflight.get(key)===task)prototypeInflight.delete(key)
    }
  })()
  prototypeInflight.set(key,task)
  return task
}

export function useReviewedPrototypes(requirement:PrototypeSource,enabled=true){
  const {project,data}=useWork()
  const origin=requirement.source?data.proposals.find(p=>p.id===requirement.source&&p.req===requirement.id):undefined
  const scope=enabled&&project&&prototypeScope(project.id,requirement,origin)
  const urls=requirement.prototypes?.filter(isHtml).map(file=>file.url)??[]
  const signature=scope&&urls.length?JSON.stringify([scope,urls]):''
  const [resolved,resolve]=useState<{signature:string,files:ReviewedFiles}>()
  useEffect(()=>{
    if(!signature)return
    let current=true
    const [identity,paths]=JSON.parse(signature)
    void reviewedFiles(identity,paths).catch(()=>noScripts).then(files=>{if(current)resolve({signature,files})})
    return ()=>{current=false}
  },[signature])
  return !signature?noScripts:resolved?.signature===signature?resolved.files:undefined
}

function useHtmlPrototype(file:Attachment,reviewed:ReviewedFiles|undefined,generation:number,plate?:string,params?:string,sample?:{current:string|undefined}) {
  const ref=useRef<HTMLIFrameElement>(null)
  const {dark,appearance}=useWork()
  const entry=reviewed?.get(file.url)
  const pending=!reviewed
  const cached=!pending&&isHtml(file)?readCachedHtml(file.url,entry):undefined
  const [loaded,setLoaded]=useState<{url:string,source:string,view?:string,entry:typeof entry}>()
  const [retryState,setRetryState]=useState({url:'',n:0})
  const retryCount=retryState.url===file.url?retryState.n:0
  useEffect(()=>{
    if(!isHtml(file)||pending)return
    const hit=retryCount===0?readCachedHtml(file.url,entry):undefined
    if(hit){
      setLoaded({url:file.url,entry,view:hit.view,source:hit.source})
      return
    }
    let active=true
    setLoaded(undefined)
    void loadHtmlDocument(file.url,entry,retryCount>0).then(result=>{
      if(active)setLoaded({url:file.url,entry,view:result.view,source:result.source})
    })
    return ()=>{active=false}
  },[file.url,file.mime,retryCount,entry,pending])
  const resolved=loaded?.url===file.url&&loaded.entry===entry?loaded
    :cached?{url:file.url,entry,view:cached.view,source:cached.source}:undefined
  const ready=!pending&&!!resolved
  const view=ready?resolved.view:undefined
  const raw=resolved?.source
  // Reset must discard an embedded draft even if the first file is already open.
  // Zooming and entering fullscreen must keep the same document and its inputs.
  const source=useMemo(()=>{
    if(!ready||!raw)return ''
    const html=previewSource(raw,dark,appearance?.themeColor)
    // A short preview can finish mounting before postMessage gets a turn.
    return view?interactiveSource(html,view,plate,params,sample?.current,Array.from(reviewed?.values()??[],entry=>entry[0])):'<!doctype html>'+policy+html
  },[ready,raw,dark,appearance?.themeColor,view,plate,params,sample,reviewed,generation])
  const frame=!ready?<div className="rpEmpty" role="status">正在读取原型…</div>
    :!resolved.source?<div className="rpEmpty" role="alert">原型暂时无法预览，请检查文件或项目权限。<Link onClick={()=>setRetryState(s=>({url:file.url,n:s.url===file.url?s.n+1:1}))}>重试</Link></div>
    :<iframe ref={ref} key={file.url+':'+view} className="rpFrame" sandbox={view?'allow-scripts allow-downloads':''} referrerPolicy="no-referrer" srcDoc={source} title={file.name}/>
  return {frame,ref,view,ready}
}

const stepName=(file:Attachment)=>isHtml(file)?file.name.replace(/\.html?$/i,'')||file.name:file.name

// The host owns fullscreen. Neither moving nor reloading the sandbox is needed.
function usePrototypeFullscreen(){
  const container=useRef<HTMLDivElement>(null)
  const pending=useRef(false)
  const [mode,setMode]=useState<'inline'|'browser'|'window'>('inline')
  const [message,setMessage]=useState('')
  function restore(node:HTMLElement){
    setMode('inline')
    setMessage('')
    node.scrollTo(0,0)
    requestAnimationFrame(()=>{
      if(!node.isConnected)return
      window.getSelection()?.removeAllRanges()
      const trigger=node.querySelector<HTMLButtonElement>('.rpExpand')??node.querySelector<HTMLButtonElement>('[aria-current=step]')
      trigger?.focus({preventScroll:true})
    })
  }
  async function toggle(){
    const node=container.current
    if(!node||pending.current)return
    if(node.hasAttribute('popover')){
      node.hidePopover()
      node.removeAttribute('popover')
      restore(node)
      return
    }
    const exiting=document.fullscreenElement===node
    pending.current=true
    setMessage('')
    try{
      window.getSelection()?.removeAllRanges()
      if(exiting)await document.exitFullscreen()
      else await node.requestFullscreen({navigationUI:'hide'})
    }catch{
      if(!node.isConnected)return
      if(exiting){setMessage('未能退出全屏，请按 Esc。');return}
      // Embedded browsers can deny fullscreen. Keep the original frame in
      // the top layer and distinguish window enlargement from real fullscreen.
      try{
        node.popover='manual'
        node.showPopover()
        setMode('window')
        setMessage('浏览器未允许全屏，已在窗口内放大。')
      }catch{
        node.removeAttribute('popover')
        setMessage('浏览器未允许全屏，已保留当前预览。')
      }
    }finally{pending.current=false}
  }
  useLayoutEffect(()=>{
    const node=container.current!
    let wasFull=false
    const sync=()=>{
      const active=document.fullscreenElement===node
      if(active===wasFull)return
      wasFull=active
      if(active)setMode('browser')
      else restore(node)
    }
    // Escape must not dismiss the underlying requirement or proposal.
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.isComposing)return
      if(document.fullscreenElement!==node&&!node.hasAttribute('popover'))return
      event.preventDefault()
      event.stopPropagation()
      void toggle()
    }
    document.addEventListener('fullscreenchange',sync)
    window.addEventListener('keydown',escape,true)
    return ()=>{
      document.removeEventListener('fullscreenchange',sync)
      window.removeEventListener('keydown',escape,true)
    }
  },[])
  return {container,full:mode!=='inline',toggle,message,windowOnly:mode==='window'}
}

function Viewer({requirement,files,index:requested,select}:{requirement:PrototypeSource,files:Attachment[],index:number,select:(url:string)=>void}){
  const [phone,setPhone]=useState(false)
  const {container,full,toggle,message,windowOnly}=usePrototypeFullscreen()
  const [generation,reset]=useState(0)
  const active=useRef<HTMLButtonElement>(null)
  const file=files[requested]
  const reviewed=useReviewedPrototypes(requirement)
  const [plate,setPlate]=useState<string>()
  const [params,setParams]=useState<string>()
  // Only verified steps in this viewer share a short-lived example. Nothing is
  // persisted or passed to another requirement or to an unverified document.
  const sample=useRef<string | undefined>(undefined)
  const previous=useRef<string | undefined>(undefined)
  const {frame,ref,view,ready}=useHtmlPrototype(file,reviewed,generation,plate,params,sample)
  useEffect(()=>{
    if(!ready||!reviewed||files.length<=1)return
    const order:Attachment[]=[]
    for(const offset of [1,-1]){
      const candidate=files[requested+offset]
      if(candidate&&isHtml(candidate))order.push(candidate)
    }
    for(const candidate of files){
      if(candidate!==file&&isHtml(candidate)&&!order.includes(candidate))order.push(candidate)
    }
    let cancelled=false
    const timer=window.setTimeout(()=>{
      void (async()=>{
        for(const item of order){
          if(cancelled)return
          const entry=reviewed.get(item.url)
          if(readCachedHtml(item.url,entry))continue
          await loadHtmlDocument(item.url,entry)
        }
      })()
    },180)
    return ()=>{cancelled=true;window.clearTimeout(timer)}
  },[ready,reviewed,files,requested,file])
  const inline=useRef<{frame:Window;steps:Set<string>} | undefined>(undefined)
  const [reported,report]=useState<string>()
  useLayoutEffect(()=>{
    report(undefined)
    const receive=(event:MessageEvent)=>{
      if(!view||!event.source||event.source!==ref.current?.contentWindow||event.origin!=='null')return
      const {previewStep,previewTarget,previewLink,plate,previewParams,previewSample,requestSample}=event.data??{}
      const target=(key:string)=>files.find(item=>reviewed?.get(item.url)?.[0]===key)
      if(view.startsWith('retail_')){
        // Keep a live order or rule form only for destinations offered by this
        // frame and bound to reviewed files in the same prototype.
        if(Array.isArray(event.data?.inlineSteps)){
          const steps=new Set<string>()
          for(const key of event.data.inlineSteps){
            if(typeof key==='string'&&key.startsWith('retail_')&&target(key))steps.add(key)
          }
          inline.current={frame:ref.current.contentWindow,steps}
          return
        }
        if(requestSample===true){ref.current.contentWindow?.postMessage({sample:sample.current??''},'*');return}
        if(typeof previewSample==='string'&&previewSample.length<=4096){sample.current=previewSample;return}
        if(typeof previewTarget==='string'&&previewTarget.startsWith('retail_')){
          const back=previewTarget==='retail_back'
          const dest=back?files.find(f=>f.url===previous.current)??files[0]:target(previewTarget)
          if(dest&&dest.url!==file.url&&reviewed?.get(dest.url)?.[0].startsWith('retail_')){
            previous.current=back?undefined:file.url
            setParams(!back&&typeof previewParams==='string'&&previewParams.length<2000?previewParams:undefined)
            select(dest.url)
            return
          }
        }
      }
      if(typeof previewStep==='string'){
        report(target(previewStep)?.url)
        return
      }
      const back=view==='official_vehicle_add'&&previewTarget==='official_vehicles'
      const vehicle=view==='vehicle_status_list'&&previewTarget==='low_voltage'&&typeof plate==='string'&&/^[A-Z0-9-]{1,20}$/.test(plate)
      const next=(back||vehicle)&&target(previewTarget)
      if(next){setPlate(vehicle?plate:undefined);select(next.url)}
      else if(previewTarget||previewLink)ref.current.contentWindow?.postMessage({previewMissing:true},'*')
    }
    window.addEventListener('message',receive)
    return ()=>window.removeEventListener('message',receive)
  },[view,ref,select,generation,file.url,reviewed,files])
  const current=files.findIndex(a=>a.url===reported)
  const index=current<0?requested:current
  const html=isHtml(file)
  const names=files.map(stepName)
  const compact=names.map(name=>name.replace(/^(营运端|企业端)[-－]/,''))
  const choices=compact.map((name,i)=>String(i+1).padStart(2,'0')+' '+name)
  const move=(i:number)=>{
    if(!files[i])return
    const destination=reviewed?.get(files[i].url)?.[0]
    const activeFrame=ref.current?.contentWindow
    if(destination&&activeFrame&&inline.current?.frame===activeFrame&&inline.current.steps.has(destination)){
      activeFrame.postMessage({inlineStep:destination},'*')
      return
    }
    if(i===index)return
    if(i===requested)reset(value=>value+1)
    sample.current=stepSample(sample.current,destination)
    setPlate(undefined)
    setParams(undefined)
    previous.current=undefined
    select(files[i].url)
  }
  useLayoutEffect(()=>{
    const button=active.current,rail=button?.parentElement
    if(!button||!rail)return
    const center=()=>{rail.scrollLeft=button.offsetLeft+(button.offsetWidth-rail.clientWidth)/2}
    center()
    const observer=new ResizeObserver(center)
    observer.observe(rail)
    return ()=>observer.disconnect()
  },[index,full,files.length])
  return <div ref={container} className="rpViewer" role={full?'dialog':undefined} aria-modal={full||undefined} aria-label={full?file.name:undefined}>
    {(html||full)&&<div className="row rpFrameTools">
      {html&&<div className="row rpDevices" role="group" aria-label="预览尺寸">
        <Btn variant="ghost" icon={Monitor} aria-pressed={!phone} onClick={()=>setPhone(false)}>电脑端</Btn>
        <Btn variant="ghost" icon={Smartphone} aria-pressed={phone} onClick={()=>setPhone(true)}>手机端</Btn>
      </div>}
      <span className="grow"/>
      {html&&<a className="rpDownload" aria-label="下载原型" href={appUrl(files[index].url)+'?download=1'} download={files[index].name} title={view?"下载交互原型":"当前为只读预览，下载后可在浏览器操作原型"}><ArrowDownToLine size={15}/></a>}
      <Btn variant="ghost" className="rpReset" icon={RotateCcw} aria-label="重置" onClick={()=>{sample.current=previous.current=undefined;setParams(undefined);select(files[0].url);setPlate(undefined);setPhone(false);reset(value=>value+1)}}><span>重置</span></Btn>
      <Btn variant="ghost" className="rpExpand" icon={full?Minimize2:Maximize2} title={windowOnly?'退出放大（Esc）':full?'退出浏览器全屏（Esc）':'浏览器全屏'} onClick={toggle}>{windowOnly?'退出放大':full?'退出全屏':'全屏'}</Btn>
    </div>}
    {message&&<div className="rpFullscreenMessage" role="status">{message}</div>}
    {html?<div className={'rpCanvas'+(phone?' rpPhone':'')}><div className="rpStage" key={generation}>{frame}</div></div>:
      <div className="rpEmpty"><Link2 size={24}/><b>{file.name}</b><External url={file.url}>打开原型 <ExternalLink size={14}/></External></div>}
    {files.length>1&&<nav aria-label="原型步骤" className="rpNavigator">
      {files.length>8&&!full&&<Pick label="跳到原型步骤" all={false} width={196} values={choices}
        value={choices[index]} onChange={name=>move(choices.indexOf(name))}/>}
      <div className="rpSteps">{files.map((a,i)=>{
        const name=compact[i]&&compact.indexOf(compact[i])===compact.lastIndexOf(compact[i])?compact[i]:names[i]
        return <button key={a.url} type="button" ref={i===index?active:undefined} aria-current={i===index?'step':undefined}
          title={a.name} onClick={()=>move(i)}>
          {i>0&&<ChevronRight size={16} aria-hidden/>}
          <span>{String(i+1).padStart(2,'0')} {name}</span>
        </button>
      })}</div>
      <Tool label="上一步" icon={ChevronLeft} secondary disabled={!index} onClick={()=>move(index-1)}/>
      <Tool label="下一步" icon={ChevronRight} secondary disabled={index===files.length-1} onClick={()=>move(index+1)}/>
    </nav>}
  </div>
}

function Notes({r}:{r:PrototypeSource}){
  const {project}=useWork()
  const [tab,setTab]=useState(0)
  const panel=useTabPanel(tab)
  const rows=tab?r.prototypeCopy:r.prototypeRules
  return <div className="rpNotes">
    <Strip labels={['交互规则','界面文案']} active={tab} onChange={setTab} panelId={panel.id}/>
    <div {...panel}>
      {!!rows?.length&&<table className="rpMatrix"><thead><tr><th scope="col">{tab?'位置':'规则项'}</th><th scope="col">{tab?'文案':'说明'}</th></tr></thead>
        <tbody>{rows.map((row,i)=><tr key={i}><td>{row.item}</td><td>{row.value}</td></tr>)}</tbody></table>}
      {!tab&&r.prototypeBody&&<RequirementMarkdown text={r.prototypeBody} projectId={project!.id}/>}
      {!rows?.length&&(tab===1||!r.prototypeBody)&&<p className="muted">{tab?'暂无界面文案':'暂无交互规则'}</p>}
    </div>
  </div>
}

export function adoptedDraft(r:Requirement,proposals:{id:string;state?:string;req?:string}[]){
  return !r.version&&r.state==='待评估'&&proposals.some(p=>p.id===r.source&&p.req===r.id&&p.state==='已采纳')
}

type ProposalEdit = {initial:Proposal;current:Proposal;editable:boolean;saved:(row:Proposal)=>void}
type GalleryProps = {r:Requirement;proposal?:never}|{r:PrototypeSource;proposal:ProposalEdit}
export function PrototypeView({r,proposal}:GalleryProps) {
  const {user,data}=useWork()
  const [selected,select]=useState('')
  const [editing,edit]=useState<Requirement|Proposal>()
  const files=r.prototypes??[]
  const index=Math.max(0,files.findIndex(a=>a.url===selected))
  const current=files[index]
  const target=proposal?proposal.initial:r
  const editable=proposal?proposal.editable:
    permitsDuty(user,'request','pm')&&(scheduled(r)||adoptedDraft(r,data.proposals))&&r.stage!=='已上线'
  const canOpen=editable&&(!proposal||target.revision===proposal.current.revision)
  const empty=!current&&!r.prototypeBody&&!r.prototypeRules?.length&&!r.prototypeCopy?.length
  const action=canOpen&&<Btn className="rpAdd" size="sm" icon={Plus} title="补充原型与规则" onClick={()=>edit(target)}>添加原型</Btn>
  return <section className="rpGallery" aria-label="原型与规则">
    {empty?<div className="rpEmpty"><Image size={24} className="muted"/><b>还没有原型或规则说明</b>{action}</div>:<>
      <div className="row wrap rpHeading">
        <h3>{r.prototypeTitle||(current?stepName(current):'原型与规则')}</h3>
        {current&&<span className="row rpKind">{isHtml(current)?<><FileCode size={15}/>HTML 原型</>:<><Link2 size={15}/>原型链接</>}</span>}
        <span className="grow"/>{action}
      </div>
      {current&&<Viewer key={r.id} requirement={r} files={files} index={index} select={select}/>}
      <Notes r={r}/>
    </>}
    {editing&&<PrototypeEditor initial={editing} current={proposal?proposal.current:r} proposal={proposal}
      editable={editable} close={()=>edit(undefined)} select={select}/>}
  </section>
}

function NoteFields({copy,rows,change}:{copy?:boolean,rows:PrototypeRow[],change:(v:PrototypeRow[])=>void}){
  const label=copy?'界面文案':'交互规则'
  const update=(i:number,patch:Partial<PrototypeRow>)=>change(rows.map((r,k)=>k===i?{...r,...patch}:r))
  return <section className="rpFields" aria-label={label}>
    <div className="row rpIntro"><b>{label}</b><span className="grow"/><Link icon={Plus} onClick={()=>change([...rows,{item:'',value:''}])}>添加{copy?'文案':'规则'}</Link></div>
    {rows.map((row,i)=><div className="rpField" key={i}>
      <Input label={(copy?'位置':'规则项')+(i+1)} placeholder={copy?'位置':'规则项'} maxLength={128} value={row.item} onChange={e=>update(i,{item:e.target.value})}/>
      <Textarea label={(copy?'文案':'说明')+(i+1)} placeholder={copy?'文案':'说明'} rows={1} maxLength={4000} value={row.value} onChange={e=>update(i,{value:e.target.value})}/>
      <Tool label={'移除'+label+(i+1)} icon={X} onClick={()=>change(rows.filter((_,k)=>k!==i))}/>
    </div>)}
  </section>
}

function PrototypeEditor({initial,current,editable,close,select,proposal}:{initial:Requirement|Proposal,current:Requirement|Proposal,editable:boolean,close:()=>void,select:(url:string)=>void,proposal?:ProposalEdit}) {
  const {project,notify}=useWork()
  const revision=useRevision(initial,current,false,!proposal)
  const [name,setName]=useState(initial.prototypeTitle??'')
  const [rules,setRules]=useState(initial.prototypeRules??[])
  const [copy,setCopy]=useState(initial.prototypeCopy??[])
  const [body,setBody]=useState(initial.prototypeBody??'')
  const [files,setFiles]=useState<Attachment[]>(initial.prototypes??[])
  const [url,setUrl]=useState(''),[title,setTitle]=useState('')
  const [uploading,setUploading]=useState(false),[images,setImages]=useState(false)
  const [error,setError]=useState('')
  const input=useRef<HTMLInputElement>(null)
  const busy=uploading||images
  const reusable=(current.attachments??[]).filter(a=>supported(a)&&!files.some(b=>a.url===b.url))
  function moveFile(index:number,delta:number){
    const next=files.slice()
    next.splice(index+delta,0,...next.splice(index,1))
    setFiles(next)
  }
  function linked(){
    const href=previewURL(url.trim())
    if(!href)throw Error('请填写 HTTPS 或本机预览地址')
    if(files.some(a=>a.url===href))throw Error('该原型已添加')
    return {url:href,name:title.trim()||new URL(href).host}
  }
  function addLink(){
    try{setFiles([...files,linked()]);setUrl('');setTitle('');setError('')}
    catch(e){setError((e as Error).message)}
  }
  async function addFiles(list:FileList){
    if(uploading||!list.length)return
    const selected=Array.from(list)
    if(selected.length+files.length>32)return setError('最多添加 32 个原型')
    if(selected.some(f=>!f.size||f.size>20*1024*1024||!(/\.html?$/i.test(f.name))))return setError('请上传非空且不超过 20 MB 的 HTML 文件')
    setUploading(true);setError('')
    try{
      for(const file of selected){
        const saved=await uploadInlineAttachment(project!.id,file)
        setFiles(list=>[...list,saved])
      }
    }catch(e){setError((e as Error).message)}finally{setUploading(false)}
  }
  function prepare(){
    if(!editable||busy||revision.changed)throw Error('请确认当前权限、记录修订与上传状态')
    const entries=url.trim()?[...files,linked()]:files
    if(entries.length>32)throw Error('最多添加 32 个原型')
    const clean=(rows:PrototypeRow[],label:string)=>{
      const filled=rows.filter(row=>row.item.trim()||row.value.trim())
      if(filled.some(row=>!row.item.trim()||!row.value.trim()))throw Error('请填写完整的'+label+'，或移除空行。')
      return filled
    }
    const prototypeRules=clean(rules,'交互规则'),prototypeCopy=clean(copy,'界面文案')
    const empty=!entries.length&&!body.trim()&&!prototypeRules.length&&!prototypeCopy.length
    if(empty&&!initial.prototypeBody&&!initial.prototypes?.length&&!initial.prototypeRules?.length&&!initial.prototypeCopy?.length)throw Error('请补充原型、业务说明、规则或文案')
    const prototypeTitle=empty?'':name.trim()
    const prototypes=entries.map(({name,url})=>({name,url}))
    return command(proposal?'proposal.prototype':'requirement.prototype',{...revision.ref,prototypeBody:body,prototypes,prototypeTitle,prototypeRules,prototypeCopy},result=>{
      proposal?.saved(result)
      const added=prototypes.find(a=>!initial.prototypes?.some(b=>b.url===a.url))
      if(added)select(added.url)
      close();notify('已保存原型与规则')
    })
  }
  const dirty=busy||!!url.trim()||body!==(initial.prototypeBody??'')||name!==(initial.prototypeTitle??'')||
    JSON.stringify([rules.filter(x=>x.item||x.value),copy.filter(x=>x.item||x.value),files])!==
    JSON.stringify([initial.prototypeRules??[],initial.prototypeCopy??[],initial.prototypes??[]])
  return <Sheet dirty={dirty} title="补充原型与规则" label={busy?'上传中…':'保存原型与规则'} close={close} wide prepare={prepare} disabled={!editable||busy||revision.changed}>
    <div className="work-optional rpForm">
      <div className="row rpBelongs"><b>{current.id}</b><span>{current.title}</span></div>
      {revision.notice}
      {!editable&&<Alert title="当前记录已不可编辑，请关闭窗口后核对权限和状态。" tone="warning"/>}
      <div className="rpName"><Input label="原型名称" placeholder="原型名称（选填）" maxLength={256} value={name} onChange={e=>setName(e.target.value)}/></div>
      <div className="work-req-section rpSources">
        <div className="row rpIntro"><b>交互原型</b><small>按添加顺序展示为步骤</small></div>
        {!!files.length&&<div className="row wrap rpFiles">{files.map((a,i)=><span key={a.url} className="work-file-chip">
          {isHtml(a)?<FileCode size={15}/>:<Link2 size={15}/>}<span title={a.name}>{a.name}</span>
          {files.length>1&&<>
            <Tool label={'前移 '+a.name} icon={ArrowUp} disabled={!i} onClick={()=>moveFile(i,-1)}/>
            <Tool label={'后移 '+a.name} icon={ArrowDown} disabled={i===files.length-1} onClick={()=>moveFile(i,1)}/>
          </>}
          <Tool label={'移除原型 '+a.name} icon={X} onClick={()=>setFiles(prev=>prev.filter(v=>v.url!==a.url))}/>
        </span>)}</div>}
        <div className="rpSourceRow">
          <Input label="原型链接" placeholder="粘贴原型链接，如 https://…" value={url} onChange={e=>{setError('');setUrl(e.target.value)}}/>
          {url.trim()&&<><Input label="链接名称" placeholder="名称（选填）" value={title} onChange={e=>setTitle(e.target.value)}/>
            <Btn icon={Plus} onClick={addLink} disabled={uploading||files.length>=32}>添加链接</Btn></>}
          <input ref={input} type="file" aria-label="上传 HTML 原型" className="work-sr-input" accept=".html,.htm" multiple disabled={uploading}
            onChange={e=>{if(e.target.files)void addFiles(e.target.files);e.target.value=''}}/>
          <Btn icon={Upload} disabled={uploading||files.length>=32} onClick={()=>input.current?.click()}
            onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void addFiles(e.dataTransfer.files)}}>上传 HTML</Btn>
        </div>
        {!!reusable.length&&<div className="row wrap rpReuse"><small>{proposal?'从提案附件选用':'从需求附件选用'}</small>{reusable.map(a=><Link key={a.url} icon={Plus} onClick={()=>setFiles([...files,a])}>{a.name}</Link>)}</div>}
        {error&&<Alert title={error} tone="danger"/>}
      </div>
      <NoteFields rows={rules} change={setRules}/>
      <NoteFields rows={copy} change={setCopy} copy/>
      <div className="row rpIntro"><b>原型图与业务说明</b><small>可选</small></div>
      <RequirementMarkdownEditor projectId={project!.id} label="原型图与业务说明" showTemplate={false} allowFiles={false}
        value={body} onChange={setBody} onUploadingChange={setImages} placeholder="补充业务说明，按需粘贴或拖入图片。"/>
    </div>
  </Sheet>
}
