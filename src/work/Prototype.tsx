import {permitsDuty} from '../roles'
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {getArcPalette} from '@admin/app/arcTokens'
import {ArrowDownToLine, ArrowUp, ArrowDown, ChevronLeft, ChevronRight, ExternalLink, FileCode, Image, Link2, Maximize2, Minimize2, Monitor, Plus, RotateCcw, Smartphone, Upload, X} from 'lucide-react'
import {appUrl} from '../basePath'
import {command} from '../client'
import {MediaPreviewDialog} from '../MediaPreviewDialog'
import {Alert, Input, Textarea} from '../ui'
import {useWork} from './context'
import {Btn, External, Link, Sheet, Strip, Tool, useTabPanel} from './controls'
import {isLocalAttachmentUrl, previewURL, scheduled, type Attachment, type PrototypeRow, type Requirement} from './model'
import {RequirementMarkdown, RequirementMarkdownEditor, uploadInlineAttachment} from './RequirementMarkdown'
import {useRevision} from './revision'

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

// Keep the document with the viewer when moving it into the full-screen
// dialog. A slow request for the previous step must never replace this one.
function useHtmlPrototype(file:Attachment) {
  const {dark,appearance}=useWork()
  const [loaded,setLoaded]=useState<{url:string,source:string}>()
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!isHtml(file))return
    const controller=new AbortController()
    setLoaded(undefined)
    void (async()=>{
      try {
        const response=await fetch(appUrl(file.url),{signal:controller.signal,credentials:'same-origin',redirect:'error'})
        if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='text/html')throw Error()
        const text=await response.text()
        if(!controller.signal.aborted)setLoaded({url:file.url,source:text.replace(/^\s*<!doctype[^>]*>/i,'').trimStart()})
      } catch {if(!controller.signal.aborted)setLoaded({url:file.url,source:''})}
    })()
    return ()=>controller.abort()
  },[file.url,file.mime,attempt])
  const source=useMemo(()=>loaded?.source?'<!doctype html>'+policy+previewSource(loaded.source,dark,appearance?.themeColor):'',
    [loaded,dark,appearance?.themeColor])
  if(loaded?.url!==file.url)return <div className="rpEmpty" role="status">正在读取原型…</div>
  if(!loaded.source)return <div className="rpEmpty" role="alert">原型暂时无法预览，请检查文件或项目权限。<Link onClick={()=>retry(n=>n+1)}>重试</Link></div>
  return <iframe key={file.url} className="rpFrame" sandbox="" referrerPolicy="no-referrer" srcDoc={source} title={file.name}/>
}

const stepName=(file:Attachment)=>isHtml(file)?file.name.replace(/\.html?$/i,'')||file.name:file.name
function Viewer({files,index,select}:{files:Attachment[],index:number,select:(url:string)=>void}){
  const [phone,setPhone]=useState(false)
  const [expanded,expand]=useState(false)
  const [generation,reset]=useState(0)
  const active=useRef<HTMLButtonElement>(null)
  const container=useRef<HTMLDivElement>(null)
  const wasExpanded=useRef(false)
  const file=files[index]
  const frame=useHtmlPrototype(file)
  const html=isHtml(file)
  const names=files.map(stepName)
  const compact=names.map(name=>name.replace(/^(营运端|企业端)[-－]/,''))
  const move=(i:number)=>{if(files[i])select(files[i].url)}
  // The inline trigger unmounts while the modal owns the viewer. Restore
  // focus to its replacement, or the selected step for external links.
  useEffect(()=>{
    if(wasExpanded.current&&!expanded){
      const target=container.current?.querySelector<HTMLButtonElement>('.rpExpand')??active.current
      target?.focus({preventScroll:true})
    }
    wasExpanded.current=expanded
  },[expanded])
  useLayoutEffect(()=>{
    const button=active.current,rail=button?.parentElement
    if(!button||!rail)return
    const center=()=>{rail.scrollLeft=button.offsetLeft+(button.offsetWidth-rail.clientWidth)/2}
    center()
    const observer=new ResizeObserver(center)
    observer.observe(rail)
    return ()=>observer.disconnect()
  },[index,expanded,files.length])
  const viewer=<div ref={container} className="rpViewer">
    {html&&<div className="row rpFrameTools">
      <div className="row rpDevices" role="group" aria-label="预览尺寸">
        <Btn variant="ghost" icon={Monitor} aria-pressed={!phone} onClick={()=>setPhone(false)}>电脑端</Btn>
        <Btn variant="ghost" icon={Smartphone} aria-pressed={phone} onClick={()=>setPhone(true)}>手机端</Btn>
      </div>
      <span className="grow"/>
      <a className="rpDownload" aria-label="下载原型" href={appUrl(file.url)+'?download=1'} download={file.name} title="当前为只读预览，下载后可在浏览器操作原型"><ArrowDownToLine size={15}/></a>
      <Btn variant="ghost" className="rpReset" icon={RotateCcw} aria-label="重置" onClick={()=>{move(0);setPhone(false);reset(n=>n+1)}}><span>重置</span></Btn>
      <Btn variant="ghost" className="rpExpand" icon={expanded?Minimize2:Maximize2} onClick={()=>expand(!expanded)}>{expanded?'退出全屏':'全屏'}</Btn>
    </div>}
    {html?<div className={'rpCanvas'+(phone?' rpPhone':'')}><div className="rpStage" key={generation}>{frame}</div></div>:
      <div className="rpEmpty"><Link2 size={24}/><b>{file.name}</b><External url={file.url}>打开原型 <ExternalLink size={14}/></External></div>}
    {files.length>1&&<nav aria-label="原型步骤" className="rpNavigator">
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
  return expanded?<MediaPreviewDialog title={file.name} className="modal rpLightbox" onClose={()=>expand(false)}>{viewer}</MediaPreviewDialog>:viewer
}

function Notes({r}:{r:Requirement}){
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

export function PrototypeView({r}:{r:Requirement}) {
  const {user}=useWork()
  const [selected,select]=useState('')
  const [editing,edit]=useState<Requirement>()
  const files=r.prototypes??[]
  const index=Math.max(0,files.findIndex(a=>a.url===selected))
  const current=files[index]
  const editable=permitsDuty(user,'request','pm')&&scheduled(r)&&r.stage!=='已上线'
  const empty=!current&&!r.prototypeBody&&!r.prototypeRules?.length&&!r.prototypeCopy?.length
  const action=editable&&<Btn className="rpAdd" size="sm" icon={Plus} title="补充原型与规则" onClick={()=>edit(r)}>添加原型</Btn>
  return <section className="rpGallery" aria-label="原型与规则">
    {empty?<div className="rpEmpty"><Image size={24} className="muted"/><b>还没有原型或规则说明</b>{action}</div>:<>
      <div className="row wrap rpHeading">
        <h3>{r.prototypeTitle||(current?stepName(current):'原型与规则')}</h3>
        {current&&<span className="row rpKind">{isHtml(current)?<><FileCode size={15}/>HTML 原型</>:<><Link2 size={15}/>原型链接</>}</span>}
        <span className="grow"/>{action}
      </div>
      {current&&<Viewer files={files} index={index} select={select}/>}
      <Notes r={r}/>
    </>}
    {editing&&<PrototypeEditor initial={editing} current={r} editable={editable} close={()=>edit(undefined)} select={select}/>}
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

function PrototypeEditor({initial,current,editable,close,select}:{initial:Requirement,current:Requirement,editable:boolean,close:()=>void,select:(url:string)=>void}) {
  const {project,notify}=useWork()
  const revision=useRevision(initial,current,false,true)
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
    if(!editable||busy||revision.changed)throw Error('请确认当前权限、需求修订与上传状态')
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
    return command('requirement.prototype',{...revision.ref,prototypeBody:body,prototypes,prototypeTitle,prototypeRules,prototypeCopy},()=>{
      const added=prototypes.find(a=>!initial.prototypes?.some(b=>b.url===a.url))
      if(added)select(added.url)
      close();notify('已保存原型与规则')
    })
  }
  return <Sheet title="补充原型与规则" label={busy?'上传中…':'保存原型与规则'} close={close} wide prepare={prepare} disabled={!editable||busy||revision.changed}>
    <div className="work-optional rpForm">
      <div className="row rpBelongs"><b>{current.id}</b><span>{current.title}</span></div>
      {revision.notice}
      {!editable&&<Alert title="当前需求已不可编辑，请关闭窗口后核对权限和状态。" tone="warning"/>}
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
        {!!reusable.length&&<div className="row wrap rpReuse"><small>从需求附件选用</small>{reusable.map(a=><Link key={a.url} icon={Plus} onClick={()=>setFiles([...files,a])}>{a.name}</Link>)}</div>}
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
