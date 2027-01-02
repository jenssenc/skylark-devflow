import {DeliveryEvidence} from "./DeliveryEvidence"
import {permitsDuty} from '../roles'
import {useEffect,useRef,useState,type PointerEvent} from 'react'
import {Eye,SquareDashedMousePointer} from 'lucide-react'
import {Alert,Checkbox,Select} from '../ui'
import {useExpiry} from './expiry'
import {BasisHistory,BasisLine,BasisList,ImpactAlert} from './BasisView'
import {Btn,External,Fact,RecordLink,Sheet,useFields} from './controls'
import {useWork} from './context'
import {isPM,previewExpired,previewURL,stamp,type Requirement,type Task} from './model'
import {executionHeld,relations,reviewCriteria} from './relations'
import {CaptureScenario} from './Scenarios'
import {useRevision} from './revision'

type Choice={value:string,label:string,url:string,candidate?:Requirement['executionSummary'],expiresAt?:string,task?:Task,round?:Record<string,any>}
type Point={x:number,y:number}
function previewWarning(item:Choice,now:number){
  // 普通交付可不设期限，组合版本必须有能核实的有效期。
  const unavailable=item.candidate?previewExpired(item.candidate,now):!!item.expiresAt&&!(Date.parse(item.expiresAt)>now)
  if(!unavailable)return ''
  return Date.parse(item.expiresAt??'')<=now?'此预览已过期':'此预览已失效'
}
function currentCandidate(item:Choice,live?:Requirement){
  const pinned=item.candidate,latest=live?.executionSummary
  return !pinned||!!latest?.verified&&pinned.manifest===latest.manifest&&pinned.build===latest.build&&
    pinned.code===latest.code&&pinned.providerStamp===latest.providerStamp&&pinned.preview===latest.preview&&pinned.reviewRun===latest.reviewRun
}
type CaptureSource=Parameters<typeof CaptureScenario>[0]['source']
function View({item,mark,record}:{item:Choice,mark?:(region:string,device:string)=>void,record?:CaptureSource}){
  const [loaded,setLoaded]=useState(false)
  const [drawing,setDrawing]=useState(false)
  const [area,setArea]=useState<{left:number,top:number,width:number,height:number}>()
  const now=useExpiry([item.expiresAt])
  const start=useRef<Point|null>(null)
  const frame=useRef<HTMLIFrameElement>(null)
  const url=previewURL(item.url)
  const warning=previewWarning(item,now)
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
    {warning?<Alert title={warning} tone="warning">{item.candidate?'请等待可用的体验版本。仍可查阅构建和验证记录。':'仍可查阅构建和验证记录。'}</Alert>:url?<>
      <div className="row wrap"><External url={url}>单独打开</External><small>{new URL(url).host}{item.expiresAt&&' · 有效至 '+stamp(item.expiresAt,true)}</small><span className="grow"/>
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
  const candidate=r.executionSummary
  if(candidate?.verified&&candidate.preview)for(const t of r.tasks){
    const round=t.rounds?.at(-1)
    if(round)entries.push({value:'candidate/'+t.id,label:'组合版本 · '+t.id+' '+t.title,url:candidate.preview,
      task:t,round,candidate,expiresAt:candidate.expiresAt})
  }
  for(const t of r.tasks)for(const d of t.rounds?.toReversed()||[])entries.push({value:t.id+'/'+d.round,label:t.id+' · '+d.build+' · 第 '+d.round+' 轮',url:d.preview,task:t,round:d,expiresAt:d.expiresAt})
  if(r.baseline)entries.push({value:'baseline',label:'线上基线',url:r.baseline})
  if(r.design)entries.push({value:'design',label:'设计稿',url:r.design})
  return entries
}
export function Preview({r,task}:{r:Requirement,task?:Task}){
  const {dismiss,user,can,act,notify}=useWork()
  const all=choices(r)
  const [selected,setSelected]=useState((task && all.find(c=>c.task?.id===task.id)?.value)||all[0]?.value)
  const [against,setAgainst]=useState('none')
  const current=all.find(c=>c.value===selected)
  const compare=all.find(c=>c.value===against&&c!==current)
  const seen=useRef('')
  const noticeId=current?.candidate?.previewNotice?.id
  useEffect(()=>{
    if(!noticeId||seen.current===noticeId||previewExpired(current?.candidate))return
    seen.current=noticeId
    void act('task.read',{id:r.id,noticeId}).catch(()=>notify('交付提醒仍未读，可从铃铛再次打开。'))
  },[noticeId,current?.candidate,r.id,act,notify])
  if(!current)return <Sheet title="预览交付" close={dismiss}>暂无候选构建或参考链接。</Sheet>
  const t=current.task
  const canReturn=(!r.executionSummary||!!current.candidate)&&isPM(user)&&can('accept')&&r.stage!=='已上线'&&t&&['待联调','待测试','已完成'].includes(t.state)&&current.round===t.rounds?.at(-1)
  return <Comparison key={current.value} r={r} item={current} compare={compare} target={canReturn?t:undefined} selectors={<div className="pair">
    <Select label="当前预览" options={all} value={current.value} onValueChange={s=>{if(s){setSelected(s);if(s===against)setAgainst('none')}}}/>
    <Select label="并排对照" options={[{value:'none',label:'不对照'},...all.filter(c=>c!==current)]} value={compare?.value||'none'} onValueChange={s=>{if(s)setAgainst(s)}}/>
  </div>}/>
}
function Comparison({r,item,compare,target,selectors}:{r:Requirement,item:Choice,compare?:Choice,target?:Task,selectors:React.ReactNode}){
  const {data,act,close,dismiss,notify,user,go,allowedPage,can}=useWork()
  const live=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(target||r,target?live?.tasks.find(t=>t.id===target.id):live)
  const now=useExpiry([item.expiresAt])
  const expired=!!previewWarning(item,now)
  const d=item.round
  const dependencyChecks=target?relations(live?.tasks??r.tasks,target.id).recheck:[]
  const run=target?data.runs.findLast(entry=>entry.workId===target.id):undefined
  const locked=executionHeld(run,user.name)
  const {field,set,values:v}=useFields({path:d?.path||'',device:d?.device||'',criterion:target?reviewCriteria(r,target)[0]||'':''})
  const current=target&&live?.tasks.find(t=>t.id===target.id)
  const terms=current&&live?reviewCriteria(live,current):[]
  const valid=terms.includes(v.criterion)
  const changed=!currentCandidate(item,live)
  const stale=!!target && (changed||!current||current.build!==d?.build||current.code!==d?.code||current.rounds?.at(-1)?.round!==d?.round||!['待联调','待测试','已完成'].includes(current.state)||live?.stage==='已上线')
  const editable=!!target&&!expired&&!current?.pendingImpact&&!stale
  const latest=editable&&!rev.changed?current?.rounds?.at(-1):undefined
  const scene=item.task&&live?.tasks.find(t=>t.id===item.task?.id)
  const choices=scene&&live?reviewCriteria(live,scene):[]
  const [selectedTerm,selectTerm]=useState('')
  const [newScope,setNewScope]=useState(false)
  const maySuggest=!!item.candidate&&can('proposal')
  const suggest=maySuggest&&newScope
  const recording=!changed&&!!scene&&!!d&&live&&scene.revision===item.task?.revision&&live.scopeRevision===r.scopeRevision&&can('verify')&&permitsDuty(user,'verify','pm','qa','dev')&&live.stage!=='已上线'&&!expired&&
    !scene.pendingImpact&&['待联调','待测试','已完成'].includes(scene.state)&&scene.rounds?.at(-1)?.round===d.round&&scene.build===d.build&&scene.code===d.code
    ?{task:scene,revision:live.scopeRevision??1,term:target?(valid?v.criterion:''):selectedTerm||choices[0],round:d}:undefined
  async function submit(){
    if(newScope){
      if(!suggest||!editable||!item.candidate||!target)throw Error('请核对当前版本和提案权限')
      const desc=v.reason?.trim()
      if(!desc)throw Error('请填写新增建议')
      // A new idea belongs to the existing proposal review. Never invalidate
      // the tested version, append requirements or send it back to a worker.
      await act('proposal.create',{title:desc.split('\n')[0].slice(0,200),desc,source:'交付预览 · '+r.id,
        evidence:[r.id,target.id,'组合构建 '+item.candidate.build,v.path,v.device,v.region].filter(Boolean).join(' · ')})
      close();notify('已提交待审核提案，当前交付保持不变')
      return
    }
    if(!valid||!editable)throw Error('请核对当前构建与验收条款')
    await act('task.feedback',{...rev.ref,...(item.candidate&&{candidateBuild:item.candidate.build,manifest:item.candidate.manifest,
      providerStamp:item.candidate.providerStamp,reviewRun:item.candidate.reviewRun}),build:d?.build,code:d?.code,round:d?.round,reason:v.reason,criterion:v.criterion,path:v.path,device:v.device,region:v.region})
    close();notify('已将 '+item.label+' 退回返工')
  }
  return <Sheet title="预览交付" wide close={dismiss} label={editable?suggest?'提交提案':'退回返工':'完成'} danger={editable&&!suggest} disabled={editable&&(rev.changed||!valid||locked||newScope&&!maySuggest)} submit={editable?submit:dismiss}>
    <Fact label={r.id}>{r.title}</Fact>{selectors}
    {item.candidate&&<Fact label="组合版本">{item.candidate.previewRestored?<>
      原构建已恢复并复验 · {item.candidate.build?.slice(0,14)}
      <RecordLink title="恢复时的核对记录">
        <p className="noteText">构建　{item.candidate.build}<br/>{item.candidate.evidence}</p>
      </RecordLink>
    </>:<>{item.candidate.build} · {item.candidate.evidence}</>}
      {item.candidate.expiresAt&&<small>　预览有效至 {stamp(item.candidate.expiresAt,true)}</small>}
      <DeliveryEvidence summary={item.candidate}/>
      {item.candidate.risk&&<small>遗留风险　{item.candidate.risk}</small>}
    </Fact>}
    {recording&&!target&&choices.length>1&&<Select label="验收条款" options={choices.map(value=>({value,label:value}))} value={recording.term} onValueChange={selectTerm}/>}
    <div className={compare?'work-compare':''}>
      {!changed&&<View item={latest?{...item,round:latest}:item} record={recording} mark={editable&&!rev.changed&&!locked?(area,device)=>{set('region',area);set('device',device)}:undefined}/>}
      {compare&&(currentCandidate(compare,live)?<View key={compare.value} item={compare}/>:<Alert title="对照版本已变更，请重新查看" tone="warning"/>)}
    </div>
    {target&&rev.notice}{(stale||changed)&&<Alert title="构建或受测环境已变更，请重新查看当前交付" tone="warning"/>}
    {r.executionSummary&&!item.candidate&&isPM(user)&&can('accept')&&r.stage!=='已上线'&&item.task&&<small>{r.executionSummary.verified?'自主执行需求需在「组合版本」视角退回返工或提交提案。':'组合版本回归通过后，可在「组合版本」视角退回返工或提交提案。'}</small>}
    {target&&current?.pendingImpact&&<ImpactAlert change={current.pendingImpact}/>}
    {editable&&<>
      {maySuggest&&<Checkbox label="新增范围，单独提案" checked={suggest} onCheckedChange={v=>setNewScope(v===true)}/>}
      {suggest?<>
        <small>建议将进入提案审核。当前验收条款和交付进度保持不变。</small>
        {field('reason','新增建议','描述想补充的内容','area',true)}
      </>:<>
      {locked&&run&&<Alert title="须先核对执行权" tone="warning">{allowedPage('agents')?<Btn onClick={()=>go('agents',run.id)}>查看运行与交接</Btn>:'请由有授权的项目负责人核对运行与交接。'}</Alert>}
      {!!dependencyChecks.length&&<Alert tone="warning" title="退回后关联任务须重新验证">{dependencyChecks.map(t=>t.id+' · '+t.title).join('、')}</Alert>}
      <small>将退回左侧当前构建 {item.candidate?.build||d?.build}。可直接填写问题区域，或在预览上圈选。</small>
      <div className="pair">{field('path','操作路径','','text',true)}{field('device','设备尺寸','','text',true)}</div>
      <div className="pair"><Select label="验收条款" placeholder="重新选择当前条款" options={terms.map(value=>({value,label:value}))} value={valid?v.criterion:''} onValueChange={s=>{if(s)set('criterion',s)}}/>{field('region','问题区域')}</div>
      {!valid&&<Alert title="原条款已移除，请重新选择" tone="warning"/>}
      {field('reason','反馈说明','描述实际结果和期望行为','area',true)}</>}</>}
  </Sheet>
}
