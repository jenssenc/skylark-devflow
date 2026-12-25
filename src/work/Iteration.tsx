import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {ArrowDownToLine,ArrowUpDown,Bot,Bug,CalendarClock,Clock3,Eye,Files,Inbox,Layers,Maximize2,Minimize2,Pencil,Plus,X,Zap} from 'lucide-react'
import {AttachmentLink,Btn,Count,Create,Empty,External,Link,Status,Strip,Table,Tool,Tools,Unknown,Urgent,Who,useTabPanel} from './controls'
import {useWork} from './context'
import {TestDateField} from '../wh/TestDateField'
import {canWh} from '../wh/api'
import {checklist} from './guide'
import {ScenarioGuide} from './ScenarioGuide'
import {RequirementMarkdown} from './RequirementMarkdown'
import {Differences,ScenarioList} from './Scenarios'
import {Changes} from './Throughput'
import {DependencyView} from './DependencyView'
import {activity} from './execution'
import {RunDetails} from './RunStatus'
import {HandoffNote} from './Handoff'
import {executionHeld} from './relations'
import {EndIcon} from './Board'
import {Discussion,HistoryView} from './discussion'
import {Source} from './requirements'
import {canWork,canDiscussRequirement,canSplit,canDeliverRequirement,closed,completed,isPM,matched,moveStages,onHold,scheduled,stamp,type Filters,type Requirement} from './model'

function download(r:Requirement){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([checklist(r)],{type:'text/markdown;charset=utf-8'}));a.download=r.id+'-验收清单.md';a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
function taskSummaryLine(r:Requirement){
  if(!r.tasks.length)return r.owner?r.owner+(r.stage==='待领取'?' · 待领取':' · '+r.stage):'待项目成员领取'
  if(r.tasks.length===1&&r.tasks[0].direct)return '直接交付 · '+r.tasks[0].owner+' · '+r.tasks[0].state
  const total=r.tasks.length,done=completed(r)
  if(done===total){
    return total+' 个任务已全部做完'+(r.stage==='已上线'?'，已上线。':r.stage==='已验收'?'，已验收。':'，等待产品验收。')
  }
  const doing=r.tasks.filter(t=>!['已完成','待领取'].includes(t.state))
  const unclaimed=r.tasks.filter(t=>t.state==='待领取')
  const formatTask=(t:Requirement['tasks'][number],withOwner:boolean)=>{
    const base=t.end||t.title
    return withOwner&&t.owner?`${base}（${t.owner}）`:base
  }
  const parts=[`${total} 个任务做完 ${done} 个`]
  if(doing.length){
    parts.push('正在做：'+doing.map(t=>formatTask(t,true)).join('、'))
  }
  if(unclaimed.length){
    parts.push('待领取 · '+unclaimed.map(t=>formatTask(t,true)).join('、'))
  }
  return parts.join('，')+'。'
}
function DocumentView({r}:{r:Requirement}){
  const {data,user,project,open,go,execution,can,allowedPage}=useWork()
  const discuss=canDiscussRequirement(user,r),pm=isPM(user),active=!closed(r)
  const bugs=data.bugs.filter(b=>b.req===r.id||r.tasks.some(t=>t.id===b.task))
  const decisions=data.decisions.filter(d=>d.req===r.id)
  const latest=execution.byRequirement.get(r.id)??[]
  const runs=data.runs.filter(run=>run.workId===r.id||r.tasks.some(t=>t.id===run.workId)||bugs.some(b=>b.id===run.workId))
  const manual=data.handoffs.filter(h=>!h.runId&&h.kind==='task'&&r.tasks.some(t=>t.id===h.workId))
  const released=data.releases.filter(v=>v.requirements?.includes(r.id))
  const own=r.tasks.filter(t=>t.owner===user.name&&t.state!=='已完成')
  const hasPreview=r.design||r.baseline||r.tasks.some(t=>t.rounds?.length)
  const held=executionHeld(runs.findLast(v=>v.workId===r.id),user.name)
  const claim=canWork(user)&&!onHold(r)&&!held&&r.stage==='待领取'&&(!r.owner||r.owner===user.name)
  return <article className="prose">
    <div className="progressnote row wrap">
      <span className="grow">{taskSummaryLine(r)}</span>
      {claim&&<Btn size="sm" variant="primary" onClick={()=>open({kind:'claim',req:r})}>领取需求</Btn>}
      {!held&&canDeliverRequirement(user,r)&&<Btn size="sm" variant="primary" onClick={()=>open({kind:'deliver',req:r})}>提交交付</Btn>}
    </div>
    <Changes key={r.id} req={r}/>
    <div className="work-detail-meta">
      <div className="row wrap work-detail-meta-row">
        <span>来源：<Source r={r} attribution/></span>
        {r.design&&<span>设计稿：<External url={r.design}>查看原页</External></span>}
        {r.baseline&&<span>线上基线：<External url={r.baseline}>查看原页</External></span>}
      </div>
      <div className="row wrap wh-detail-plan">
        <span><b>涉及范围</b>　{r.ends.join('、')||'等待确认'}{!r.guide&&r.tag&&'　'+r.tag}</span>
        <span className="wh-detail-plan-item"><b>预计提测</b><TestDateField key={r.id} req={r}/></span>
        {r.testSubmittedAt&&<span className="wh-detail-plan-item"><b>实际提测</b><span>{stamp(r.testSubmittedAt,true)}</span></span>}
      </div>
    </div>
    {r.desc?<RequirementMarkdown text={r.desc} projectId={project?.id ?? ''}/>:<p className="noteText">暂无说明</p>}
    <div className="row tags wrap work-detail-files"><Btn icon={ArrowDownToLine} className="filebtn" title="根据当前需求、验收条款与子任务导出 Markdown 验收清单" onClick={()=>download(r)}>导出验收清单</Btn>
      {r.attachments?.map((a,i)=><AttachmentLink key={a.id??a.url+'-'+i} attachment={a}/>)}
      {bugs.map(b=><Link key={b.id} icon={Bug} onClick={()=>go('bugs',b.id)}>查看关联 {b.id}<span className="work-bug-state"> · {b.state}{b.block&&!['已关闭','已撤销'].includes(b.state)?' · 阻塞':''}</span></Link>)}
    </div>
    {r.guide&&<ScenarioGuide g={r.guide}/>}
    {r.hold&&<p className="orange">{r.hold.owner} · {r.hold.stage}　{r.hold.reason}</p>}
    <div className="row wrap work-actions">
      {moveStages(user,r).length>0&&<Btn size="sm" onClick={()=>open({kind:'move',req:r})}>{r.hold?'解除等待':active?'调整阶段':'撤回验收'}</Btn>}
      {active&&can('discuss')&&(discuss||own.length>0)&&<Btn size="sm" onClick={()=>open({kind:'decision',req:r,task:!discuss?own[0]:undefined})}>请求决策</Btn>}
      {hasPreview&&<Btn size="sm" icon={Eye} onClick={()=>open({kind:'preview',req:r})}>预览交付</Btn>}
      {canWh(user,'wh_log')&&<Btn size="sm" icon={Clock3} onClick={()=>go('wh-entry','requirement:'+r.id)}>登记工时</Btn>}
      {active&&pm&&can('accept')&&r.tasks.length>0&&<Btn size="sm" variant={completed(r)===r.tasks.length?'primary':'secondary'} onClick={()=>open({kind:'accept',req:r})}>产品验收</Btn>}
    </div>
    {decisions.length>0&&<><h2>产品决策</h2>{decisions.toReversed().map(d=><div className="comment" key={d.id}>
      <div className="row wrap"><Link onClick={()=>open({kind:'resolve',req:r,decision:d})}>{d.id} · {d.title}</Link><Status s={d.state}/></div>
      <small>{d.answer||(d.informational?'等待答复 · 开发可继续':d.tasks?.length?d.tasks.join('、')+' 等待答复':'整条需求等待答复')}　{d.resolvedBy||d.by} {d.supersededBy&&' · 已被 '+d.supersededBy+' 替代'}</small>
    </div>)}</>}
    <ScenarioList r={r}/><Differences r={r}/>
    <h2>{r.guide?'验收条款':'验收条件'}</h2>{r.criteria?.length?<ul>{r.criteria.map(c=><li key={c}>{c}</li>)}</ul>:<p>尚未单独列出验收条款。</p>}
    {!!r.tasks.length&&<><h3>任务与验证</h3><Table cls="rules" cols={['子任务','交付要求','前置任务','构建与验证']} rows={r.tasks.map(t=><tr key={t.id}>
      <td><Link onClick={()=>open({kind:'task',req:r,task:t})}>{t.id} · {t.title}</Link></td><td>{t.criteria?.join('、')||t.desc||(r.criteria?.length?'沿用需求验收':'—')}</td><td>{t.dependsOn?.join('、')||'无'}</td><td>{t.build||t.code||'未交付'} · {t.state}{t.pendingImpact?' · 待人工复核':!!t.needsReview?.length&&' · 需复验'}</td>
    </tr>)}/><DependencyView req={r}/></>}
    {r.acceptance&&<p>产品验收　{r.acceptance.by} · {stamp(r.acceptance.time,true)}{r.acceptance.evidence?`　${r.acceptance.evidence}`:''}{!!r.acceptance.bugs?.length&&`　· 含闭环修复：${r.acceptance.bugs.map((b:any)=>`${b.id} (${b.code})`).join('、')}`}</p>}
    {released.map(v=><p key={v.id}><Link onClick={()=>go('versions',v.id)}>发布记录 · {v.version} · {v.build}</Link></p>)}
    {manual.length>0&&<details className="work-more"><summary>人工交接 · {manual.length}</summary>{manual.toReversed().map(h=><HandoffNote key={h.id} entry={h}/>)}</details>}
    {allowedPage('agents')&&runs.length>0&&<><h2>执行与接续</h2>{runs.toReversed().map(run=>{
      const current=latest.find(a=>a.run.id===run.id)
      const row=current??activity(run)
      return <div key={run.id} className="comment"><Link icon={Bot} onClick={()=>go('agents',run.id)}>{run.agent} · {run.workId} · {current?(row.tab===13?'待接管 · ':'')+row.state:'历史运行'}</Link><RunDetails row={row}/>
      {data.handoffs.filter(h=>h.runId===run.id).map(h=><p key={h.id}>{h.by} · {h.summary}　{h.next}　{h.risk}</p>)}</div>})}</>}
  </article>
}
export function Detail({r,focus,setFocus}:{r:Requirement,focus:boolean,setFocus:(v:boolean)=>void}){
  const {user,data,open,tab,show,go,returnView,backFromDetail,can}=useWork()
  const reading=useRef<HTMLDivElement>(null)
  const panel=useTabPanel(tab)
  // On narrow screens the article and tasks share the outer scroller. Reset
  // that scroller only on navigation, leaving live updates and desktop panes alone.
  useLayoutEffect(()=>{
    if(reading.current)reading.current.scrollTop=0
  },[r.id,tab,focus])
  const split=!executionHeld(data.runs.findLast(v=>v.workId===r.id),user.name)&&canSplit(user,r)&&!closed(r)&&!onHold(r)
  const splitTask=()=>open({kind:'split',req:r})
  return <section className="detail panel"><div className="row detailTools"><b>{r.id}</b><Status s={r.stage}/>{r.urgent&&<Urgent/>}<span className="grow"/>
    {isPM(user)&&r.stage!=='已上线'&&<>{can('request')&&<Tool label="编辑需求" icon={Pencil} onClick={()=>open({kind:'edit',req:r})}/>}{can('plan')&&<Btn size="sm" icon={CalendarClock} onClick={()=>open({kind:'schedule',req:r})}>排期与加急</Btn>}</>}
    {can('bug')&&<Tool label="提交关联 Bug" icon={Bug} onClick={()=>go('bugs','new-'+r.id)}/>}<Tool label={focus?'退出专注':'专注阅读'} icon={focus?Minimize2:Maximize2} onClick={()=>setFocus(!focus)}/><Tool label={returnView==='mine'?'返回我的任务':returnView==='gantt'?'返回甘特表':returnView==='list'?'返回需求列表':'返回看板'} icon={X} onClick={backFromDetail}/></div>
    <div className="row detailTitle"><h2 tabIndex={-1}>{r.title}</h2><span className="grow"/><Who name={r.author}/>
      {canWh(user,'wh_summary')?<Link icon={Clock3} onClick={()=>go('wh-detail',r.id)}>投入</Link>:canWh(user,'wh_log')?<Link icon={Clock3} onClick={()=>go('wh-entry','requirement:'+r.id)}>登记工时</Link>:null}
      <Strip panelId={panel.id} labels={['详情','讨论','记录']} active={tab} counts={[undefined,r.comments.length]} onChange={i=>show(r,i)}/></div>
    <div className="reading" ref={reading}><section key={tab} className="bodyScroll" {...panel}>{tab===1?<Discussion r={r}/>:tab===2?<HistoryView r={r}/>:<DocumentView r={r}/>}</section>
      <aside className="tasksAside"><div className="row"><h3>{r.tasks.some(t=>t.direct)?'交付与协作':'子任务'}</h3><Count n={r.tasks.length}/><span className="grow"/>{split&&<Tool label="拆分子任务" icon={Plus} onClick={splitTask}/>}</div>
        {r.tasks.map(t=><button key={t.id} className="subtask" onClick={()=>open({kind:'task',req:r,task:t})}>
          <div className="row"><span className={'tile '+(t.end==='后端'?'jade':'blue')}><EndIcon end={t.end}/></span><div><b>{t.direct?'需求交付':t.title}</b><small>{t.id}　/　{t.end}</small></div></div>
          <div className="row"><Who name={t.owner}/><span className="grow"/><Status s={t.state}/></div></button>)}
        {!r.tasks.length&&(split?<Btn aria-label="首次拆分子任务" icon={Plus} onClick={splitTask}>拆分子任务</Btn>:<small>暂无子任务</small>)}
      </aside>
    </div></section>
}
export function BoardDetail(){
  const {selected,backFromDetail,dialog}=useWork()
  const [focus,setFocus]=useState(false)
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
  const {data,versionRows,version,chooseVersion,selected,id,show,go,open,setTab}=useWork()
  const [focus,setFocus]=useState(false),[urgent,setUrgent]=useState(false),[f,set]=useState<Filters>({})
  const allVersions=!!f.allVersions
  const scopeRows=allVersions?data.requirements.filter(scheduled):versionRows
  const list=matched(scopeRows,f)
  if(urgent)list.sort((a,b)=>Number(b.urgent)-Number(a.urgent))
  // Reading a discussion changes its unread filter result. Keep its identity
  // pinned, otherwise the next row would mount and mark itself read as well.
  const r=selected?.req??list[0]
  const outside=!!r&&!list.some(x=>x.id===r.id)
  useEffect(()=>{document.querySelector('.reqscroll .selected')?.scrollIntoView({block:'nearest',inline:'nearest'})},[r?.id,focus])
  if(id&&!selected?.req)return <Unknown onClick={()=>go('board')}/>
  function change(next:Filters){set(next);setTab(0);const nextScope=next.allVersions?data.requirements.filter(scheduled):versionRows;if(id&&!matched(nextScope,next).some(row=>row.id===id))go('detail')}
  function handleVersion(name:string){
    if(name==='全部版本'){set({...f,allVersions:true});go('detail');return}
    set({});chooseVersion(name);go('detail')
  }
  return <main className={'workspace iter work-iter'+(focus&&r?' focus':'')}>
    {(!focus||!r)&&<div className="toolbar"><Tools rows={scopeRows} kind="detail" f={f} change={change} version={version?.name} allowAllVersions onVersion={handleVersion}/><span className="grow"/><Create onClick={()=>open({kind:'create'})}/></div>}
    <div className="iterGrid"><aside className="panel reqrail"><h3 className="row"><Files size={16}/>需求列表 <Count n={list.length}/><span className="grow"/><Tool label="加急优先" icon={ArrowUpDown} pressed={urgent} onClick={()=>setUrgent(!urgent)}/></h3>
      <b className="row versionline"><Layers size={16} className="blue"/>{allVersions?'全部版本':version?.name||'暂无版本'}<small>{list.length} 条需求</small></b>
      <small className="railmetrics">已上线 {list.filter(x=>x.stage==='已上线').length}　 已验收 {list.filter(x=>x.stage==='已验收').length}</small>
      <div className="reqscroll">{outside&&<button className="selected" onClick={()=>change(allVersions?{allVersions:true}:{})}><span>{r.id} 已不符合筛选，重置筛选</span></button>}{list.map(x=><button key={x.id} onClick={()=>show(x)} className={x===r?'selected':''} title={x.title}><span>{x.title}</span>{x.urgent&&<Zap size={13} className="orange"/>}<Status s={x.stage}/></button>)}</div></aside>
      {r?<Detail key={r.id} r={r} focus={focus} setFocus={setFocus}/>:<section className="panel">{scopeRows.length?<Empty onClick={()=>change(allVersions?{allVersions:true}:{})}/>:<Empty title={allVersions?'当前项目暂无已排期需求':'此版本尚无需求'} detail="在需求池中安排待评估的需求。" icon={Inbox} action="查看需求池" onClick={()=>go('pool')}/>}</section>}
    </div></main>
}
