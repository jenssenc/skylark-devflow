import {useRef,useState,type PointerEvent} from 'react'
import {Eye,SquareDashedMousePointer} from 'lucide-react'
import {Alert,Select} from '../ui'
import {useExpiry} from './expiry'
import {BasisHistory,BasisLine,BasisList,ImpactAlert} from './BasisView'
import {Btn,External,Fact,Sheet,useFields} from './controls'
import {useWork} from './context'
import {isPM,previewURL,stamp,type Requirement,type Task} from './model'
import {executionHeld,relations,reviewCriteria} from './relations'
import {CaptureScenario} from './Scenarios'
import {useRevision} from './revision'

type Choice={value:string,label:string,url:string,expiresAt?:string,task?:Task,round?:Record<string,any>}
type Point={x:number,y:number}
type CaptureSource=Parameters<typeof CaptureScenario>[0]['source']
function View({item,mark,record}:{item:Choice,mark?:(region:string,device:string)=>void,record?:CaptureSource}){
  const [loaded,setLoaded]=useState(false)
  const [drawing,setDrawing]=useState(false)
  const [area,setArea]=useState<{left:number,top:number,width:number,height:number}>()
  const now=useExpiry([item.expiresAt])
  const start=useRef<Point|null>(null)
  const frame=useRef<HTMLIFrameElement>(null)
  const url=previewURL(item.url)
  const expired=item.expiresAt && !(Date.parse(item.expiresAt)>now)
  function draw(e:PointerEvent<HTMLDivElement>){
    const rect=e.currentTarget.getBoundingClientRect()
    const x=Math.max(0,Math.min(rect.width,e.clientX-rect.left)), y=Math.max(0,Math.min(rect.height,e.clientY-rect.top))
    if(e.type==='pointerdown'){e.currentTarget.setPointerCapture(e.pointerId);start.current={x,y};setArea(undefined)}
    const origin=start.current
    if(!origin)return
    const box={left:Math.min(x,origin.x),top:Math.min(y,origin.y),width:Math.abs(x-origin.x),height:Math.abs(y-origin.y)}
    setArea(box)
    if(e.type==='pointerup'){
      start.current=null
      mark?.('左上角 ('+Math.round(box.left)+', '+Math.round(box.top)+')，宽高 '+Math.round(box.width)+' × '+Math.round(box.height)+' px',Math.round(rect.width)+' × '+Math.round(rect.height)+' px')
      setDrawing(false)
    }
  }
  return <div className="work-view">
    {expired?<Alert title="此预览已过期" tone="warning">仍可查阅构建和验证记录。</Alert>:url?<>
      <div className="row wrap"><External url={url}>单独打开</External><small>{new URL(url).host}</small><span className="grow"/>
        <Btn icon={Eye} size="sm" onClick={()=>setLoaded(!loaded)}>{loaded?'关闭预览':'加载预览'}</Btn>
        {mark&&loaded&&<Btn size="sm" icon={SquareDashedMousePointer} onClick={()=>setDrawing(!drawing)}>{drawing?'取消圈选':'圈选问题'}</Btn>}</div>
      {loaded&&<div className="work-frame"><iframe ref={frame} title={item.label} sandbox="allow-scripts" src={url} referrerPolicy="no-referrer"/>
        {drawing&&mark&&<div className="work-draw" onPointerDown={draw} onPointerMove={draw} onPointerUp={draw} onPointerCancel={()=>{start.current=null;setDrawing(false)}}/>}
        {area&&<span style={area}/>}</div>}
      {loaded&&record&&<CaptureScenario frame={frame} source={record}/>}
    </>:<small>此构建未提供可用预览地址</small>}
    {item.round&&<div className="work-proof"><small>{item.round.by} · {stamp(item.round.time,true)} · 提交 {item.round.code} · 需求修订 {item.round.reqRevision||'—'}</small>
      <p className="noteText">{item.round.evidence}</p>
      <small>{[item.round.environment,item.round.path,item.round.device,item.round.risk].filter(Boolean).join(' · ')}</small>
      <BasisHistory round={item.round}/>
      {item.round.checks?.map((c:any,i:number)=><div key={i}><p>{c.by} · {c.pass?'验证通过':'验证驳回'} · {c.verdict}<small>{c.criteria?.join('、')}</small></p><BasisList title="验证时依据" rows={c.basis}/></div>)}
      {item.round.feedback?.map((c:any,i:number)=><div key={i}><p>{c.by} · {c.reason}<small>{[c.path,c.device,c.criterion,c.region].filter(Boolean).join(' · ')}</small></p>{c.basis&&<BasisLine row={c.basis}/>}</div>)}
      {item.round.invalidations?.map((c:any,i:number)=><p key={i}>需复验 · {c.reason} · {c.criteria?.join('、')}</p>)}
    </div>}
  </div>
}
function choices(r:Requirement){
  const entries:Choice[]=[]
  for(const t of r.tasks)for(const d of t.rounds?.toReversed()||[])entries.push({value:t.id+'/'+d.round,label:t.id+' · '+d.build+' · 第 '+d.round+' 轮',url:d.preview,task:t,round:d,expiresAt:d.expiresAt})
  if(r.baseline)entries.push({value:'baseline',label:'线上基线',url:r.baseline})
  if(r.design)entries.push({value:'design',label:'设计稿',url:r.design})
  return entries
}
export function Preview({r,task}:{r:Requirement,task?:Task}){
  const {close,user,can}=useWork()
  const all=choices(r)
  const [selected,setSelected]=useState((task && all.find(c=>c.task?.id===task.id)?.value)||all[0]?.value)
  const [against,setAgainst]=useState('none')
  const current=all.find(c=>c.value===selected)
  const compare=all.find(c=>c.value===against&&c!==current)
  if(!current)return <Sheet title="预览交付" close={close}>暂无候选构建或参考链接。</Sheet>
  const t=current.task
  const canReturn=isPM(user)&&can('accept')&&r.stage!=='已上线'&&t&&['待联调','待测试','已完成'].includes(t.state)&&current.round===t.rounds?.at(-1)
  return <Comparison key={current.value} r={r} item={current} compare={compare} target={canReturn?t:undefined} selectors={<div className="pair">
    <Select label="当前预览" options={all} value={current.value} onValueChange={s=>{if(s){setSelected(s);if(s===against)setAgainst('none')}}}/>
    <Select label="并排对照" options={[{value:'none',label:'不对照'},...all.filter(c=>c!==current)]} value={compare?.value||'none'} onValueChange={s=>{if(s)setAgainst(s)}}/>
  </div>}/>
}
function Comparison({r,item,compare,target,selectors}:{r:Requirement,item:Choice,compare?:Choice,target?:Task,selectors:React.ReactNode}){
  const {data,act,close,notify,user,go,allowedPage,can}=useWork()
  const live=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(target||r,target?live?.tasks.find(t=>t.id===target.id):live)
  const now=useExpiry([item.expiresAt])
  const expired=!!item.expiresAt&&!(Date.parse(item.expiresAt)>now)
  const d=item.round
  const dependencyChecks=target?relations(live?.tasks??r.tasks,target.id).recheck:[]
  const run=target?data.runs.findLast(entry=>entry.workId===target.id):undefined
  const locked=executionHeld(run,user.name)
  const {field,set,values:v}=useFields({path:d?.path||'',device:d?.device||'',criterion:target?reviewCriteria(r,target)[0]||'':''})
  const current=target&&live?.tasks.find(t=>t.id===target.id)
  const terms=current&&live?reviewCriteria(live,current):[]
  const valid=terms.includes(v.criterion)
  const stale=!!target && (!current||current.build!==d?.build||current.code!==d?.code||current.rounds?.at(-1)?.round!==d?.round||!['待联调','待测试','已完成'].includes(current.state)||live?.stage==='已上线')
  const editable=!!target&&!expired&&!current?.pendingImpact&&!stale
  const latest=editable&&!rev.changed?current?.rounds?.at(-1):undefined
  const scene=item.task&&live?.tasks.find(t=>t.id===item.task?.id)
  const choices=scene&&live?reviewCriteria(live,scene):[]
  const [selectedTerm,selectTerm]=useState('')
  const recording=!!scene&&!!d&&live&&scene.revision===item.task?.revision&&live.scopeRevision===r.scopeRevision&&can('verify')&&['pm','qa','dev','admin'].includes(user.role)&&live.stage!=='已上线'&&!expired&&
    !scene.pendingImpact&&['待联调','待测试','已完成'].includes(scene.state)&&scene.rounds?.at(-1)?.round===d.round&&scene.build===d.build&&scene.code===d.code
    ?{task:scene,revision:live.scopeRevision??1,term:target?(valid?v.criterion:''):selectedTerm||choices[0],round:d}:undefined
  async function submit(){
    if(!valid||!editable)throw Error('请核对当前构建与验收条款')
    await act('task.feedback',{...rev.ref,build:d?.build,code:d?.code,round:d?.round,reason:v.reason,criterion:v.criterion,path:v.path,device:v.device,region:v.region})
    close();notify('已将 '+item.label+' 退回返工')
  }
  return <Sheet title="预览交付" wide close={close} label={editable?'退回返工':'完成'} danger={editable} disabled={editable&&(rev.changed||!valid||locked)} submit={editable?submit:close}>
    <Fact label={r.id}>{r.title}</Fact>{selectors}
    {recording&&!target&&choices.length>1&&<Select label="验收条款" options={choices.map(value=>({value,label:value}))} value={recording.term} onValueChange={selectTerm}/>}
    <div className={compare?'work-compare':''}><View item={latest?{...item,round:latest}:item} record={recording} mark={editable&&!rev.changed&&!locked?(area,device)=>{set('region',area);set('device',device)}:undefined}/>{compare&&<View key={compare.value} item={compare}/>}</div>
    {target&&rev.notice}{stale&&<Alert title="构建已变更，请重新查看当前交付" tone="warning"/>}
    {target&&current?.pendingImpact&&<ImpactAlert change={current.pendingImpact}/>}
    {editable&&<>
      {locked&&run&&<Alert title="须先核对执行权" tone="warning">{allowedPage('agents')?<Btn onClick={()=>go('agents',run.id)}>查看运行与交接</Btn>:'请由有授权的项目负责人核对运行与交接。'}</Alert>}
      {!!dependencyChecks.length&&<Alert tone="warning" title="退回后关联任务须重新验证">{dependencyChecks.map(t=>t.id+' · '+t.title).join('、')}</Alert>}
      <small>将退回左侧当前构建 {d?.build}。可直接填写问题区域，或在预览上圈选。</small>
      <div className="pair">{field('path','操作路径','','text',true)}{field('device','设备尺寸','','text',true)}</div>
      <div className="pair"><Select label="验收条款" placeholder="重新选择当前条款" options={terms.map(value=>({value,label:value}))} value={valid?v.criterion:''} onValueChange={s=>{if(s)set('criterion',s)}}/>{field('region','问题区域')}</div>
      {!valid&&<Alert title="原条款已移除，请重新选择" tone="warning"/>}
      {field('reason','反馈说明','描述实际结果和期望行为','area',true)}</>}
  </Sheet>
}
