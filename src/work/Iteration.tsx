import {CoordinationDetails,DeliveryEvidence,DeliveryArchive} from "./DeliveryEvidence"
import {isAutomationManager,permitsDuty} from '../roles'
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {ArrowDownToLine,ArrowUpDown,Bot,Bug,CalendarClock,Clock3,Eye,Files,Inbox,Layers,Maximize2,Minimize2,Pencil,Plus,Undo2,X,Zap} from 'lucide-react'
import {AttachmentLink,Btn,Count,Create,Empty,External,Link,ReturnLink,Status,Strip,Table,Tool,Tools,Unknown,Urgent,Who,Sheet,useCompactLayout,useTabPanel} from './controls'
import {useWork} from './context'
import {TestDateField} from './TestDateField'
import {useRequirementNotices} from './Assistance'
import {FinishRequirement} from './tasks'
import {usePageState} from '../client'
import {canWh,EffortLink,EstimateField,QuickHoursModal,RequirementEstimateModal} from '../workHours'
import {checklist} from './guide'
import {ScenarioGuide} from './ScenarioGuide'
import {RequirementMarkdown,markdownPlainSummary} from './RequirementMarkdown'
import {WorkBody} from './WorkBody'
import {Differences,ScenarioList} from './Scenarios'
import {Changes} from './Throughput'
import {DependencyView} from './DependencyView'
import {activity,executionState,requirementLinks} from './execution'
import {RunDetails} from './RunStatus'
import {HandoffList} from './Handoff'
import {executionHeld} from './relations'
import {useExpiry} from './expiry'
import {EndIcon} from './Board'
import {Discussion,HistoryView} from './discussion'
import {ArrowLeft,ArrowRight,ArrowUpRight,MessageCircle} from 'lucide-react'
import {PrototypeView} from './Prototype'
import './detail.css'
import {acceptanceStep,blockers,canUnschedule,canWork,canDiscussRequirement,canSplit,canDeliverRequirement,closed,completed,isPM,matched,moveStages,onHold,previewExpired,scheduled,stamp,type Attachment,type Entity,type Filters,type Requirement} from './model'

function download(r:Requirement){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([checklist(r)],{type:'text/markdown;charset=utf-8'}));a.download=r.id+'-验收清单.md';a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
function TaskSummary({r,next}:{r:Requirement,next:string}){
  const {open}=useWork()
  if(!r.tasks.length)return r.owner?r.owner+(r.stage==='待领取'?' · 待领取':' · '+r.stage):'待项目成员领取'
  if(r.tasks.length===1&&r.tasks[0].direct){
    const task=r.tasks[0]
    return <>直接交付 · {task.owner} · <Link onClick={()=>open({kind:'task',req:r,task})}>{task.state==='待测试'?'待独立验证':task.state}</Link>{task.state==='已完成'&&' · '+next}</>
  }
  const total=r.tasks.length,done=completed(r)
  if(done===total){
    return total+' 个任务已全部做完，'+next+'。'
  }
  const groups=new Map<string,Requirement['tasks']>()
  for(const task of r.tasks){
    if(task.state==='已完成')continue
    const state=task.pendingImpact?'待人工复核':task.state==='待测试'?'待独立验证':task.state
    if(!groups.has(state))groups.set(state,[])
    groups.get(state)!.push(task)
  }
  return <>已完成 {done} / {total} 项{Array.from(groups,([state,tasks])=>
    <span key={state}>，{state} {tasks.length} 项（{tasks.map((t,i)=><span key={t.id}>{i>0&&'、'}<Link onClick={()=>open({kind:'task',req:r,task:t})}>{t.end||t.title}{t.owner&&' · '+t.owner}</Link></span>)}）</span>)}。</>
}
function Attribution({r,proposal}:{r:Requirement,proposal?:Entity}) {
  const {go}=useWork()
  const author=proposal?.author||r.author
  return <div className="rpAttribution" role="group" aria-label="需求来源与负责人">
    <span title={'提出人 · '+author}><Who name={author}/></span>
    {proposal?<button type="button" className="pill violet" title="查看原提案" onClick={()=>go('ideas',proposal.id)}>AI 提案 {proposal.id}<ArrowUpRight size={12}/></button>:<span className="pill gray">{r.source==='人工'?'人工提交':r.source||'来源未记录'}</span>}
    {proposal&&r.author!==author&&<span>{r.author} 创建</span>}
    <span>负责人 {r.owner?<Who name={r.owner}/>:'未指派'}</span>
  </div>
}
function DiscussionSummary({r}:{r:Requirement}) {
  const {show}=useWork()
  const last=r.comments.at(-1),pending=r.stage==='待讨论'
  if(!pending&&!last)return null
  return <section className={'rpDiscussion'+(pending?' rpPending':'')}>
    <div className="row wrap"><MessageCircle size={15} className={pending?'orange':'muted'}/><b>{pending?'待讨论':'最新讨论'}</b>
      {last&&<Who name={last.by}/>}<span className="grow"/><Link icon={ArrowRight} onClick={()=>show(r,1)}>{pending?'参与讨论':'查看讨论'}</Link></div>
    {pending&&<strong>{r.hold?.reason||r.title}</strong>}
    {last&&<div className="rpExcerpt">{markdownPlainSummary(last.body)}</div>}
  </section>
}
function DocumentView({r,links}:{r:Requirement,links:ReturnType<typeof requirementLinks>}){
  const [finishOpen,setFinishOpen]=useState(false)
  const {data,user,open,go,can,allowedPage,setTab}=useWork()
  const [quickHours,setQuickHours]=useState(false)
  const discuss=canDiscussRequirement(user,r),pm=isPM(user),active=!closed(r)
  const {runs,manual,parent,notes,latestById}=links
  const decisions=data.decisions.filter(d=>d.req===r.id)
  const pending=decisions.some(decision=>decision.state==='待决策')
  const blocked=blockers(r,data.bugs).length>0
  const summary=r.executionSummary
  const now=useExpiry([summary?.expiresAt])
  const step=r.signingConflict?'核对验收依据':acceptanceStep(r,blocked,pending,now)
  const expired=previewExpired(summary,now)
  const next=summary?.recheckSignoff?'等待复核签收':closed(r)?r.stage:r.hold?'等待 '+r.hold.owner+' 处理':pending?'等待产品答复':blocked?'等待解除阻塞缺陷':r.signingConflict?'等待其他产品负责人验收':step==='产品验收'?'等待产品验收':'请核对验收依据'
  const status=summary?executionState(r,now):''
  const released=data.releases.filter(v=>v.requirements?.includes(r.id))
  const own=r.tasks.filter(t=>t.owner===user.name&&t.state!=='已完成')
  const hasPreview=r.design||r.baseline||!!summary?.preview||r.tasks.some(t=>t.rounds?.length)
  const held=executionHeld(parent,user.name)
  const claim=canWork(user)&&!onHold(r)&&!held&&r.stage==='待领取'&&(!r.owner||r.owner===user.name)
  return <article className="prose">
    {r.stage==='待讨论'&&<DiscussionSummary r={r}/>}
    <div className="progressnote">{summary?<>
      自主执行 · {active&&summary.verified&&expired?'等待更新体验版本':status}
      {summary.recheckSignoff&&<small>　{blocked?'有关联阻塞缺陷。':''}如需修复或重新交付，先撤回验收。</small>}
      {summary.missing.length>0&&<small>　缺少{summary.missing.map(role=>({plan:'协调',develop:'开发',verify:'测试'}[role])).join('、')}授权</small>}
      {summary.independent===false&&!summary.missing.length&&!summary.verified&&<small>　还需独立的测试端</small>}
      {summary.notice&&<small>　{allowedPage('agents')?<Link onClick={()=>go('agents',summary.notice!.runId)}>{summary.notice.workId} · {summary.notice.reason}</Link>:<>{summary.notice.workId} · {summary.notice.reason}</>}</small>}
      <CoordinationDetails summary={summary}/>
      {summary.verified&&!expired&&active&&!status.includes(next)&&<small>　{next}</small>}
      {summary.build&&<>　<span title={summary.build}>{summary.build.slice(0,14)}</span>{summary.checks!=null&&<> · 回归 {summary.checks}/{r.criteria?.length??0}</>}{!!summary.repairs&&<> · 修复 {summary.repairs} 项</>}</>}
      {summary.risk&&<small>　遗留风险 {summary.risk}</small>}
      <DeliveryEvidence summary={summary} requirement={r} onRecords={()=>setTab(2)}/>
      {summary.verified&&!expired&&summary.preview&&<>　<External url={summary.preview}>体验版本</External>{summary.previewRestored&&<small>　原构建已恢复并复验</small>}{summary.expiresAt&&<small>（有效至 {stamp(summary.expiresAt,true)}）</small>}</>}
      {summary.verified&&expired&&<small>　{summary.expiresAt?'体验预览已过期（'+stamp(summary.expiresAt,true)+'）':'预览有效期待核实'}，仍可查阅验证记录</small>}
      {isAutomationManager(user)&&allowedPage('agents')&&<>　<Link onClick={()=>go('agents','policy:requirement:'+r.id)}>限额与单项限制</Link></>}
    </>:<TaskSummary r={r} next={next}/>}</div>
    <Changes key={r.id} req={r}/>
    <div className="work-detail-meta">
      {(r.design||r.baseline)&&<div className="row wrap work-detail-meta-row">
        {r.design&&<span>设计稿：<External url={r.design}>查看原页</External></span>}
        {r.baseline&&<span>线上基线：<External url={r.baseline}>查看原页</External></span>}
      </div>}
      <div className="row wrap wh-detail-plan">
        <span><b>涉及范围</b>　{r.ends.join('、')||'等待确认'}{!r.guide&&r.tag&&'　'+r.tag}</span>
        <span className="wh-detail-plan-item"><b>预计提测</b><TestDateField key={r.id} req={r}/></span>
        <EstimateField key={'est-'+r.id} req={{id:r.id,title:r.title,ends:r.ends}}/>
        {r.testSubmittedAt&&<span className="wh-detail-plan-item"><b>实际提测</b><span>{stamp(r.testSubmittedAt,true)}</span></span>}
        {r.completedAt&&<span className="wh-detail-plan-item"><b>实际完成</b><span>{stamp(r.completedAt,true)}</span></span>}
      </div>
    </div>
    {r.desc?<WorkBody text={r.desc} marks={r.bodyMarks} id={r.id}/>:<p className="noteText">暂无说明</p>}
    <h3>{r.guide?'验收条款':'验收条件'}</h3>{r.criteria?.length?<ul>{r.criteria.map((c,i)=><li key={c}><WorkBody plain text={c} id={r.id} part={'criterion/'+i}/></li>)}</ul>:<p>尚未单独列出验收条款。</p>}
    <div className="row tags wrap work-detail-files"><Btn icon={ArrowDownToLine} className="filebtn" title="根据当前需求、验收条款与子任务导出 Markdown 验收清单" onClick={()=>download(r)}>导出验收清单</Btn>
      {r.attachments?.map((a,i)=><AttachmentLink key={a.id??a.url+'-'+i} attachment={a}/>)}
    </div>
    {r.guide&&<ScenarioGuide g={r.guide}/>}
    {!!r.assistance?.at(-1)?.resolvedAt&&<Link onClick={()=>open({kind:'reqAssist',req:r})}>查看协助记录</Link>}
    {r.hold&&<p className="orange">{r.hold.owner} · {r.hold.stage}　{r.stage!=='待讨论'&&r.hold.reason}</p>}
    <div className="row wrap work-actions">
      {claim&&<Btn size="sm" variant="primary" onClick={()=>open({kind:'claim',req:r})}>领取需求</Btn>}
      {!held&&canDeliverRequirement(user,r)&&<Btn size="sm" variant="primary" onClick={()=>open({kind:'deliver',req:r})}>提交交付</Btn>}
      {!held&&!r.hold&&r.owner===user.name&&!!r.claimedAt&&!r.completedAt&&r.stage!=='已上线'&&r.tasks.length>0&&
        r.tasks.every(task=>!task.direct&&task.rounds?.length&&['待联调','待测试','已完成'].includes(task.state))&&
        <Btn size="sm" variant="primary" onClick={()=>setFinishOpen(true)}>完成需求开发</Btn>}
      {finishOpen&&<FinishRequirement key={r.id} row={r} close={()=>setFinishOpen(false)}/>}
      {!held&&canDeliverRequirement(user,r)&&can('discuss')&&<Btn size="sm" onClick={()=>open({kind:'reqAssist',req:r,create:true})}>请求协助</Btn>}
      {r.hold?.assistanceId&&(r.hold.byId===user.id||r.assistance?.at(-1)?.recipientId===user.id&&can('discuss'))&&
        <Btn size="sm" onClick={()=>open({kind:'reqAssist',req:r})}>{r.hold.byId===user.id?'撤回协助请求':'处理协助请求'}</Btn>}
      {moveStages(user,r).length>0&&<Btn size="sm" onClick={()=>open({kind:'move',req:r})}>{r.hold?'解除等待':active?'调整阶段':'撤回验收'}</Btn>}
      {active&&can('discuss')&&(discuss||own.length>0)&&<Btn size="sm" onClick={()=>open({kind:'decision',req:r,task:!discuss?own[0]:undefined})}>请求决策</Btn>}
      {hasPreview&&<Btn size="sm" icon={Eye} onClick={()=>open({kind:'preview',req:r})}>预览交付</Btn>}
      {canWh(user,'wh_log')&&<Btn size="sm" icon={Clock3} onClick={()=>setQuickHours(true)}>登记工时</Btn>}
      {active&&pm&&can('accept')&&r.tasks.length>0&&<Btn size="sm" variant={step==='产品验收'?'primary':'secondary'} onClick={()=>open({kind:'accept',req:r})}>{step==='产品验收'?'产品验收':'查看验收条件'}</Btn>}
    </div>
    <QuickHoursModal target={quickHours?{targetKind:'requirement',targetId:r.id,title:r.title,reqId:r.id}:null} close={()=>setQuickHours(false)}/>
    {decisions.length>0&&<><h2>产品决策</h2>{decisions.toReversed().map(d=><div className="comment" key={d.id}>
      <div className="row wrap"><Link onClick={()=>open({kind:'resolve',req:r,decision:d})}>{d.id} · {d.title}</Link><Status s={d.state}/></div>
      <small>{d.answer||(d.informational?'等待答复 · 开发可继续':d.tasks?.length?d.tasks.join('、')+' 等待答复':'整条需求等待答复')}　{d.resolvedBy||d.by} {d.supersededBy&&' · 已被 '+d.supersededBy+' 替代'}</small>
    </div>)}</>}
    <ScenarioList r={r}/><Differences r={r}/>
    {r.stage!=='待讨论'&&<DiscussionSummary r={r}/>}
    {!!r.tasks.length&&<><h3>任务与验证</h3><Table cls="rules" cols={['子任务','交付要求','前置任务','构建与验证']} rows={r.tasks.map(t=><tr key={t.id}>
      <td><Link onClick={()=>open({kind:'task',req:r,task:t})}>{t.id} · {t.title}</Link></td><td>{t.criteria?.join('、')||t.desc||(r.criteria?.length?'沿用需求验收':'—')}</td><td>{t.dependsOn?.join('、')||'无'}</td><td>{t.build||t.code||'未交付'} · {t.state}{t.pendingImpact?' · 待人工复核':!!t.needsReview?.length&&' · 需复验'}</td>
    </tr>)}/><DependencyView req={r}/></>}
    {r.acceptance&&<p>产品验收　{r.acceptance.by} · {stamp(r.acceptance.time,true)}{r.acceptance.evidence?`　${r.acceptance.evidence}`:''}{!!r.acceptance.bugs?.length&&`　· 含闭环修复：${r.acceptance.bugs.map((b:any)=>`${b.id} (${b.code||b.build||'第 '+b.round+' 轮'})`).join('、')}`}</p>}
    {released.map(v=><p key={v.id}><Link onClick={()=>go('versions',v.id)}>发布记录 · {v.version} · {v.build}</Link></p>)}
    <HandoffList entries={manual}/>
    {allowedPage('agents')&&runs.length>0&&<><h2>执行与接续</h2>{runs.toReversed().map(run=>{
      const current=latestById.get(run.id)
      const row=current??activity(run)
      return <div key={run.id} className="comment"><Link icon={Bot} onClick={()=>go('agents',run.id)}>{run.agent} · {run.workId} · {current?(row.tab===13?'待接管 · ':'')+row.state:'历史运行'}</Link><RunDetails row={row}/>
      {notes.get(run.id)?.map(h=><p key={h.id}>{h.by} · {h.summary}　{h.next}　{h.risk}</p>)}</div>})}</>}
  </article>
}
function ProposalSource({proposal}:{proposal:Entity}){
  const {go,project}=useWork()
  return <article className="prose">
    <h2>{proposal.title}</h2>
    <div className="row wrap">{proposal.id}<Who name={proposal.author}/><span className="grow"/>
      <Link icon={ArrowUpRight} onClick={()=>go('ideas',proposal.id)}>查看提案</Link>
    </div>
    {proposal.desc?<RequirementMarkdown text={proposal.desc} projectId={project!.id}/>:<p className="muted">暂无提案说明</p>}
    {!!proposal.attachments?.length&&<div className="row wrap work-detail-files">
      {proposal.attachments.map((a:Attachment,i:number)=><AttachmentLink key={a.id??a.url+i} attachment={a}/>)}
    </div>}
  </article>
}
// Existing notification and return routes use section 1 for discussion and 2 for history.
const sectionNames=['详情','讨论','记录','原型与规则','提案原文']
export function Detail({r,focus,setFocus}:{r:Requirement,focus:boolean,setFocus:(v:boolean)=>void}){
  const {user,data,execution,open,tab,show,go,returnView,backFromDetail,fromDiscussion,returnLabel,locateOnBoard,can,page,id,origin,visit}=useWork()
  useRequirementNotices(r,tab===0&&(page!=='detail'||id===r.id))
  const reading=useRef<HTMLDivElement>(null)
  const proposal=data.proposals.find(p=>p.id===r.source||p.req===r.id)
  const sections=proposal?[0,3,4,1,2]:[0,3,1,2]
  const active=Math.max(0,sections.indexOf(tab))
  const panel=useTabPanel(active)
  const [aside,setAside]=usePageState('aside/'+r.id,0)
  const [quickHours,setQuickHours]=useState(false)
  const asidePanel=useTabPanel(aside)
  const links=useMemo(()=>requirementLinks(r,data,execution.byRequirement.get(r.id)),[r,data,execution])
  const {bugs}=links
  // On narrow screens the article and tasks share the outer scroller. Reset
  // that scroller only on navigation, leaving live updates and desktop panes alone.
  useLayoutEffect(()=>{
    if(reading.current)reading.current.scrollTop=0
  },[r.id,tab,focus])
  const split=!executionHeld(links.parent,user.name)&&canSplit(user,r)&&!closed(r)&&!onHold(r)
  const splitTask=()=>open({kind:'split',req:r})
  const returnText=fromDiscussion?returnLabel:returnView==='mine'?'返回我的任务':returnView==='gantt'?'返回甘特表':returnView==='list'?'返回需求列表':'返回看板'
  return <section className="detail panel"><div className="row detailTools">
    <div className="detailReturn">{page==='detail'?(origin?<ReturnLink/>:<Btn size="sm" icon={ArrowLeft} title={'在需求看板定位 '+r.id} onClick={()=>locateOnBoard(r)}>返回看板</Btn>):
      <Btn size="sm" variant="ghost" className="detail-back iconbtn" aria-label={returnText} title={returnText} onClick={backFromDetail}>
        <X className="detail-close-icon" size={16} aria-hidden/><span className="detail-back-label"><ArrowLeft size={15} aria-hidden/>{returnText}</span>
      </Btn>}</div>
    <b>{r.id}</b><Status s={r.stage}/>{r.urgent&&<Urgent/>}<span className="grow"/>
    <div className="row detail-actions">
    {isPM(user)&&r.stage!=='已上线'&&<>{permitsDuty(user,'request','pm')&&<Tool label="编辑需求" icon={Pencil} onClick={()=>open({kind:'edit',req:r})}/>}{permitsDuty(user,'plan','pm')&&canUnschedule(r,data.runs)&&<Btn size="sm" icon={Undo2} onClick={()=>open({kind:'unschedule',req:r})}>撤回需求池</Btn>}{permitsDuty(user,'plan','pm')&&<Btn size="sm" icon={CalendarClock} onClick={()=>open({kind:'schedule',req:r})}>排期与加急</Btn>}</>}
    {can('bug')&&<Tool label="提交关联 Bug" icon={Bug} onClick={()=>go('bugs','new-'+r.id)}/>}<Tool label={focus?'退出专注':'专注阅读'} icon={focus?Minimize2:Maximize2} onClick={()=>setFocus(!focus)}/>
    </div>
  </div>
    <div className="row detailTitle"><div className="rpTitle"><h2 tabIndex={-1}>{r.title}</h2><Attribution r={r} proposal={proposal}/></div>
      <div className="row rpTitleActions">
      {canWh(user,'wh_summary')?<EffortLink reqId={r.id} req={{id:r.id,title:r.title,ends:r.ends}}/>:canWh(user,'wh_log')?<Link icon={Clock3} onClick={()=>setQuickHours(true)}>{user.workHours?.planning!==false?'预估工时':'登记工时'}</Link>:null}
      <Strip panelId={panel.id} labels={sections.map(i=>sectionNames[i])} active={active} counts={sections.map(i=>i===1?r.comments.length:undefined)} onChange={i=>show(r,sections[i])}/></div></div>
    {user.workHours?.planning!==false
      ?<RequirementEstimateModal req={quickHours?{id:r.id,title:r.title,ends:r.ends}:null} close={()=>setQuickHours(false)}/>
      :<QuickHoursModal target={quickHours?{targetKind:'requirement',targetId:r.id,title:r.title,reqId:r.id}:null} close={()=>setQuickHours(false)}/>}
    <div className="reading" ref={reading}><section key={r.id+'/'+tab} className="bodyScroll" {...panel}>{tab===1?<Discussion key={visit.key} r={r}/>:tab===2?<><DeliveryArchive r={r}/><HistoryView r={r}/></>:tab===3?<PrototypeView r={r}/>:tab===4&&proposal?<ProposalSource proposal={proposal}/>:<DocumentView r={r} links={links}/>}</section>
      <aside className="tasksAside"><div className="row rpAsideTabs">
        <Strip panelId={asidePanel.id} labels={[r.tasks.some(t=>t.direct)?'交付与协作':'子任务','关联 Bug']} active={aside} counts={[r.tasks.length,bugs.length]} onChange={setAside}/>
        <span className="grow"/>{aside?can('bug')&&<Tool label="新建关联 Bug" icon={Plus} onClick={()=>go('bugs','new-'+r.id)}/>:split&&<Tool label="拆分子任务" icon={Plus} onClick={splitTask}/>}</div>
        <div {...asidePanel}>{aside?bugs.length?bugs.map(b=><button key={b.id} className="subtask" onClick={()=>go('bugs',b.id)}>
          <div className="row"><span className="tile red"><Bug size={16}/></span><div><b>{b.title}</b><small>{b.id}　{b.block&&!['已关闭','已撤销'].includes(b.state)?'阻塞上线':b.priority&&b.priority+'优先级'}</small></div></div>
          <div className="row"><Who name={b.owner}/><span className="grow"/><Status s={b.state}/></div></button>):<small className="rpNoBug">暂无关联 Bug</small>:<>
        {r.tasks.map(t=><button key={t.id} className="subtask" onClick={()=>open({kind:'task',req:r,task:t})}>
          <div className="row"><span className={'tile '+(t.end==='后端'?'jade':'blue')}><EndIcon end={t.end}/></span><div><b>{t.direct?'需求交付':t.title}</b><small>{t.id}　/　{t.end}</small></div></div>
          {t.helper&&<small>{t.helper===user.name?'待我协助':'等待 '+t.helper+' 协助'}</small>}
          {!t.direct&&t.expectedTestDate&&<small>预计提测 {t.expectedTestDate}</small>}
          {!t.direct&&t.completedAt&&<small>实际完成 {stamp(t.completedAt,true)}</small>}
          <div className="row"><Who name={t.owner}/><span className="grow"/><Status s={t.state}/></div></button>)}
        {!r.tasks.length&&(split?<Btn aria-label="首次拆分子任务" icon={Plus} onClick={splitTask}>拆分子任务</Btn>:<small>暂无子任务</small>)}
        </>}</div></aside>
    </div></section>
}
export function BoardDetail(){
  const {selected,backFromDetail,dialog}=useWork()
  const [focus,setFocus]=usePageState('board.focus',false)
  const main=useRef<HTMLElement>(null)
  const req=selected?.req
  useLayoutEffect(()=>{
    main.current?.querySelector<HTMLElement>('.detailTitle h2')?.focus({preventScroll:true})
  },[req?.id])
  useEffect(()=>{
    const onKeyDown=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey)return
      if(dialog)return
      if(document.querySelector('[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"],[data-radix-popper-content-wrapper],.df-dt-popover,.wh-plan-options'))return
      if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable]'))return
      event.preventDefault()
      backFromDetail()
    }
    window.addEventListener('keydown',onKeyDown)
    return ()=>window.removeEventListener('keydown',onKeyDown)
  },[dialog,backFromDetail])
  if(!req)return <Unknown onClick={backFromDetail}/>
  return <main ref={main} className={'workspace iter work-iter'+(focus?' focus':'')}>
    <Detail key={req.id} r={req} focus={focus} setFocus={setFocus}/>
  </main>
}
export function Iteration(){
  const {data,versionRows,version,chooseVersion,selected,id,show,go,open,setTab,searchIndex,can}=useWork()
  const compact=useCompactLayout()
  // Searching the phone picker must not change the document (or mark another discussion read).
  const [picker,pick]=useState<{id:string;filters:Filters;version?:string}>()
  const choosing=compact?picker:undefined
  useEffect(()=>{if(!compact)pick(undefined)},[compact])
  const [focus,setFocus]=usePageState('iteration.focus',false)
  const [urgent,setUrgent]=usePageState('iteration.urgent',false)
  const [filters,set]=usePageState<Filters>('iteration.filters',{})
  const f=choosing?.filters??filters,versionName=choosing?.version??version?.name
  const allVersions=!!f.allVersions
  const scopeRows=allVersions?data.requirements.filter(scheduled):versionName===version?.name?versionRows:
    data.requirements.filter(row=>scheduled(row)&&row.version===versionName)
  const list=matched(scopeRows,f,searchIndex)
  if(urgent)list.sort((a,b)=>Number(b.urgent)-Number(a.urgent))
  // Reading a discussion changes its unread filter result. Keep its identity
  // pinned, otherwise the next row would mount and mark itself read as well.
  const r=selected?.req??(choosing?data.requirements.find(item=>item.id===choosing.id):list[0])
  const outside=!choosing&&!!r&&!list.some(x=>x.id===r.id)
  useEffect(()=>{document.querySelector('.reqscroll .selected')?.scrollIntoView({block:'nearest',inline:'nearest'})},[r?.id,focus])
  if(id&&!selected?.req)return <Unknown onClick={()=>go('board')}/>
  function change(next:Filters){
    if(choosing){pick({...choosing,filters:next});return}
    set(next);setTab(0)
    const nextScope=next.allVersions?data.requirements.filter(scheduled):versionRows
    if(id&&!matched(nextScope,next,searchIndex).some(row=>row.id===id))go('detail')
  }
  function handleVersion(name:string){
    if(choosing){
      pick(name==='全部版本'?{...choosing,filters:{...f,allVersions:true}}:{...choosing,filters:{},version:name})
      return
    }
    if(name==='全部版本'){set({...f,allVersions:true});go('detail');return}
    set({});chooseVersion(name);go('detail')
  }
  const newProject=!data.requirements.length&&!version
  const create=()=>open({kind:'create'})
  const toolbar=<div className="toolbar"><Tools rows={scopeRows} kind="detail" f={f} change={change} version={versionName} allowAllVersions onVersion={handleVersion}/><span className="grow"/>{!compact&&<Create onClick={create}/>}</div>
  const rail=r&&(!choosing||list.length>0)?<aside className="panel reqrail"><h3 className="row"><Files size={16}/>需求列表 <Count n={list.length}/><span className="grow"/><Tool label="加急优先" icon={ArrowUpDown} pressed={urgent} onClick={()=>setUrgent(!urgent)}/></h3>
      <b className="row versionline"><Layers size={16} className="blue"/>{allVersions?'全部版本':versionName||'暂无版本'}<small>{list.length} 条需求</small></b>
      <small className="railmetrics">已上线 {list.filter(x=>x.stage==='已上线').length}　 已验收 {list.filter(x=>x.stage==='已验收').length}</small>
      <div className="reqscroll">{outside&&<button className="selected" onClick={()=>change(allVersions?{allVersions:true}:{})}><span>{r.id} 已不符合筛选，重置筛选</span></button>}{list.map(x=><button key={x.id} onClick={()=>{if(choosing){set(f);pick(undefined)}show(x)}} className={x===r?'selected':''} title={x.title}><span><small>{x.id}</small>{x.title}</span>{x.urgent&&<Zap size={13} className="orange"/>}<Status s={x.stage}/></button>)}</div></aside>:null
  return <main className={'workspace iter work-iter'+(focus&&r?' focus':'')}>
    {!newProject&&(!focus||!r)&&(compact&&(r||choosing)?<div className="row iteration-mobile">
      <Btn size="sm" icon={Files} onClick={()=>r&&pick({id:r.id,filters,version:version?.name})}>切换需求 · {list.length}</Btn>
      <small>{outside?'不在筛选结果中':allVersions?'全部版本':version?.name}</small><span className="grow"/><Create onClick={create}/>
    </div>:toolbar)}
    {choosing&&<Sheet title="切换需求" close={()=>pick(undefined)} closeLabel="返回正文"><div className="iteration-list">{toolbar}{rail??(scopeRows.length?<Empty onClick={()=>change({allVersions})}/>:<Empty title="此版本尚无需求" action="查看全部版本" onClick={()=>handleVersion('全部版本')}/>)}</div></Sheet>}
    {!r?<section className="panel iterEmpty">
      <ReturnLink/>
      {newProject?<Empty title="这个项目还没有需求" detail={can('request')?'创建第一条需求，安排到版本或留在需求池。':'需求排进版本后会显示在这里。'} icon={Inbox} action="新建需求" onClick={can('request')?create:undefined}/>:
        scopeRows.length?<Empty onClick={()=>change(allVersions?{allVersions:true}:{})}/>:
        <Empty title={allVersions||!version?'当前项目暂无已排期需求':'此版本尚无需求'} detail="在需求池中安排待评估的需求。" icon={Inbox} action="查看需求池" onClick={()=>go('pool')}/>}
    </section>:<div className={'iterGrid'+(compact?' reading-only':'')}>{!compact&&rail}
      <Detail key={r.id} r={r} focus={focus} setFocus={setFocus}/>
    </div>}
  </main>
}
