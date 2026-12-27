import {permitsDuty} from '../roles'
import {Section,SectionLinks} from './Section'
import {useId,useRef,useState} from 'react'
import {Bug,Clock3,Eye,HandHelping} from 'lucide-react'
import {Alert,Textarea} from '../ui'
import {InlineHoursField,useInlineHours} from '../wh/InlineHours'
import {canWh} from '../wh/api'
import {Btn,Checks,Fact,Link,Reference,Sheet,Status,Who,useFields} from './controls'
import {isBlocking} from './blockers'
import {useWork} from './context'
import {canWork,canSplit,canDeliverRequirement,canDiscussRequirement,canHandoff,canPlan,canTest,closed,dependencies,ends,lines,onHold,stamp,type Requirement,type Task} from './model'
import {executionHeld,independent,relations,reviewCriteria} from './relations'
import {ProposedScope,ScopeActions,ScopeEditor,ScopeFields,ScopeHistory,ScopeSummary,scopeDraft,scopeInput,type ScopeAction} from './Scope'
import {BasisDialog,BasisFields,BasisHistory,BasisLine,BasisList,ImpactAlert} from './BasisView'
import {RunDetails} from './RunStatus'
import {HandoffDialog,HandoffNotes} from './Handoff'
import {deliveryBasis} from './coverage'
import {iso,useRevision} from './revision'

import {candidate,suggestions} from './brief'
import {ScenarioList} from './Scenarios'
import {ActivityFeed} from './Throughput'
function Prerequisites({tasks,ids,set}:{tasks:Task[],ids:string[],set:(v:string[])=>void}) {
  return <Checks label="前置任务" items={tasks.map(t=>({id:t.id,label:t.id+' · '+t.title+' · '+t.state}))} value={ids} onChange={set}/>
}
export function Split({r}:{r:Requirement}){
  const {user,data,members,close,act,notify}=useWork()
  const rev=useRevision(r,data.requirements.find(item=>item.id===r.id),false,true)
  const [dependsOn,setDepends]=useState<string[]>([])
  const [key]=useState(()=>crypto.randomUUID())
  const fields=useFields({owner:'待领取',end:r.ends.length===1?r.ends[0]:'通用'})
  const {choice,set,values:v}=fields
  const developers=members.filter(m=>m.kind==='agent'?data.agents.some(a=>a.id===m.id&&a.capabilities?.includes('develop')):canWork(m))
  const rows=(v.title||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(title=>({
    title,end:title.match(/^(前端|后端|数据层|移动端|设计|测试|数据(?=[:：\s]))/)?.[1].replace('数据层','数据')||v.end
  }))
  const customCriteria=lines(v.criteria)
  async function submit(){
    if(!rows.length)throw Error('请填写子任务名称')
    const result=await act('task.create',{key,req:r.id,revision:rev.base.revision,...(rows.length===1?rows[0]:{items:rows}),desc:v.desc,owner:v.owner==='待领取'?'':v.owner,dependsOn,criteria:customCriteria})
    close();notify(result.createdIds?'已添加 '+result.createdIds.length+' 个子任务':'已添加子任务 '+result.id)
  }
  function submitShortcut(e:React.KeyboardEvent<HTMLTextAreaElement>){
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit()}
  }
  return <Sheet title="拆分子任务" label="添加子任务" close={close} disabled={rev.changed||!canSplit(user,rev.base)} submit={submit}>
    {rev.notice}<Reference item={rev.base}/>
    <Textarea className="work-title-area" label="子任务名称" rows={3} required placeholder="每行一项，可用前端、后端、测试等开头自动识别方向" value={v.title||''} onChange={e=>set('title',e.target.value)} onKeyDown={submitShortcut}/>
    {rows.length>0&&<small className="work-split-preview" aria-live="polite">将创建 {rows.length} 项 · {rows.map(row=>row.end).join('、')}</small>}
    <div className="df-columns work-split-assignee">{choice('end','默认方向',['通用',...ends,'测试',...r.ends])}{choice('owner','指派给',['待领取',...developers.map(m=>m.name)])}</div>
    <small>{v.owner==='待领取'?'未指派，项目成员均可领取。':'仅进入 '+v.owner+' 的待办。'}</small>
    <Section title="交付要求" hint="选填">
      <div className="df-columns">
        <Textarea className="work-compact-area" label="补充说明（可选）" rows={2} placeholder="留空沿用需求说明" value={v.desc||''} onChange={e=>set('desc',e.target.value)} onKeyDown={submitShortcut}/>
        <Textarea className="work-compact-area" label="验收条款" rows={2} placeholder="每行一条，留空沿用需求验收条款" value={v.criteria||''} onChange={e=>set('criteria',e.target.value)} onKeyDown={submitShortcut}/>
      </div>
      {!!r.criteria?.length&&!customCriteria.length&&<small className="work-split-inherit">默认沿用需求验收 · {r.criteria.join('、')}</small>}
      <Prerequisites tasks={rev.base.tasks} ids={dependsOn} set={setDepends}/>
    </Section>
  </Sheet>
}
function AutomaticFacts({facts,reason}:{facts:Record<string,any>,reason?:string}) {
  const status=facts.tests?.status
  const outcome=status==='passed'?'通过':status==='failed'?'失败':'未知'
  return <Fact label="自动回写">
    {stamp(facts.time,true)} · 执行端自测{outcome==='未知'?'结果未知':outcome}
    {facts.tests?.summary&&<p className="noteText">{facts.tests.summary}</p>}
    {reason&&<><Alert tone="warning" title={'未生成交付 · '+reason}/>
      <p className="noteText">提交标识 {facts.code||'未知'} · 构建 {facts.build||'未知'} · 证据 {facts.evidence||'未知'}</p></>}
    <small className="noteText">环境 {facts.environment||'未知'} · 下一步 {facts.next||'未知'} · 风险 {facts.risk||'未知'}</small>
  </Fact>
}
export function Evidence({t}:{t:Task}) {
  if(!t.rounds?.length)return t.code?<Fact label="提交标识">{t.code} · {t.evidence||'缺少验证记录'}</Fact>:null
  return <div className="work-evidence">{t.rounds.toReversed().map(d=><Section key={d.round} title={<>第 {d.round} 轮 · {d.build} · {d.by}</>}>
    <div className="fields"><Fact label="提交标识">{d.repo} {d.code} · {stamp(d.time,true)}</Fact>
      {d.criteria?.length>0&&<Fact label="交付条款">{d.criteria.join('、')}</Fact>}
      <Fact label="自测说明"><span className="noteText">{d.evidence}</span></Fact>
      {d.automatic?<AutomaticFacts facts={d.automatic}/>:<>
        {d.environment&&<Fact label="环境">{d.environment}</Fact>}{d.risk&&<Fact label="遗留风险">{d.risk}</Fact>}
      </>}
      <BasisHistory round={d}/>
      {d.checks?.map((c:any,j:number)=><Fact key={j} label={c.pass?'验证通过':'验证驳回'}>{c.by} · {stamp(c.time,true)} · 范围修订 {c.scopeRevision||'—'}<p>{c.verdict}</p><small>{c.criteria?.join('、')}</small><BasisList title="验证时依据" rows={c.basis}/></Fact>)}
      {!d.checks?.length&&d.verdict&&<Fact label="验证记录">{d.tester} · {d.verdict}</Fact>}
      {d.feedback?.map((f:any,j:number)=><Fact key={j} label="退回反馈">{f.by} · {f.reason}<small>{[f.path,f.device,f.criterion,f.region].filter(Boolean).join(' · ')}</small>{f.basis&&<BasisLine row={f.basis}/>}</Fact>)}
      {d.invalidations?.map((f:any,j:number)=><Fact key={j} label="复验原因">{f.reason}<small>{f.criteria?.join('、')}</small></Fact>)}
    </div>
  </Section>)}</div>
}
// A delivery receipt is final even when the separate hours write is retried.
// Both entry points bind hours to the execution record returned by the server.
function useDelivery(fields:ReturnType<typeof useFields>,criteria:string[],target:{id:string,revision:number},task?:Task,autonomous=false){
  const {act,close,notify}=useWork()
  const {field,values:v}=fields
  const deliveryTerms=[...new Set([...criteria,...lines(v.extraCriteria)])]
  const buildId=useId(),basisId=useId(),contextId=useId()
  const [hoursInput,setHoursInput]=useState('')
  const [hoursError,setHoursError]=useState('')
  const [deliverDone,setDeliverDone]=useState(false)
  const delivered=useRef<Task|null>(null)
  const inlineHours=useInlineHours(hoursInput,setHoursInput)
  async function submit(){
    const preErr=inlineHours.validateBeforeParent()
    if(preErr)throw Error(preErr)
    if(!delivered.current){
      const receipt:Task=await act(task?'task.deliver':'requirement.deliver',{
        ...target,criteria:deliveryTerms,api:v.api,schema:v.schema,basis:deliveryBasis(deliveryTerms,v),
        code:v.code,evidence:v.evidence,repo:v.repo,build:v.build,environment:v.environment,preview:v.preview,
        expiresAt:iso(v.expiresAt),path:v.path,device:v.device,risk:v.risk,
      })
      delivered.current=receipt
      setDeliverDone(true)
    }
    try{
      const h=await inlineHours.submitHours({targetKind:'task',targetId:delivered.current.id,
        workKind:task?.state==='待返工'?'验收返工':'需求开发',note:delivered.current.evidence||v.evidence,sourceRef:delivered.current.code})
      close();notify(target.id+' · '+delivered.current.state+(h.skipped?'':'（已登记 '+h.personDays+' 人天）'))
    }catch(e:any){setHoursError(e.message)}
  }
  const shortcuts:[string,string][]=[[buildId,'构建与预览'],[basisId,'条款依据']]
  if(task)shortcuts.push([contextId,'需求与开发记录'])
  const form=<>{!deliverDone&&<><SectionLinks items={shortcuts}/>{field('code','提交标识',autonomous?'试验仓的完整 Git 提交号':'例如 e84a93c','text',true)}{field('evidence','自测说明','说明测试环境、过程与结果','area',true)}</>}
      <InlineHoursField state={inlineHours} hoursError={hoursError}/>
      {!deliverDone&&<><Section id={buildId} title="候选构建、预览和风险" hint={autonomous?'自主单须填写构建':'选填'}><div className="df-columns">
        {field('build','候选构建',autonomous?'填写本次构建，须与提交号不同':'留空使用提交标识','text',autonomous)}{field('repo','仓库')}
        {field('preview','预览地址','HTTPS 或本机地址','url')}{field('expiresAt','预览有效期（北京时间）','','datetime-local')}
        {field('environment','测试环境')}{field('device','设备尺寸')}{field('path','操作路径')}{field('risk','遗留风险')}
      </div></Section><BasisFields id={basisId} fields={fields} terms={deliveryTerms}/></>}</>
  return {done:deliverDone,submit,form,contextId}
}
export function DirectDelivery({r}:{r:Requirement}){
  const {user,close,data,execution}=useWork()
  const current=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(r,current)
  const fields=useFields()
  const delivery=useDelivery(fields,rev.base.criteria??[],rev.ref,undefined,!!r.executionSummary)
  const available=current&&canDeliverRequirement(user,current)&&!executionHeld(execution.latest.get('requirement/'+r.id),user.name)
  return <Sheet title="提交交付" label={delivery.done?'重试登记工时':'提交联调'} close={close}
    disabled={!delivery.done&&(!available||rev.changed)} submit={delivery.submit}>
    {!delivery.done&&rev.notice}
    <Reference item={rev.base}/>
    {!available&&!delivery.done&&<Alert tone="warning" title="需求已变化，请返回核对分工和当前阶段"/>}
    {delivery.form}
  </Sheet>
}

type Mode = 'claim'|'deliver'|'assist'|'resume'|'verify'|'integrate'|'invalidate'|'dependencies'|'view'
const labels:Record<Mode,[string,string]>={claim:['任务领取','确认领取'],deliver:['提交联调','提交联调'],assist:['请求协助','发送协助请求'],resume:['处理协助请求','解除协助'],verify:['独立验证','提交验证结论'],integrate:['联调提测','完成联调并提测'],invalidate:['要求复验','确认复验'],dependencies:['调整前置任务','保存依赖'],view:['任务详情','']}
export function TaskDialog({r,task}:{r:Requirement,task:Task}) {
  const {data,user,helpers,open,close,dismiss,act,notify,show,go,execution,refresh,can,allowedPage}=useWork()
  const req=data.requirements.find(x=>x.id===r.id)??r
  const self=task.owner===user.name
  const currentRun=execution.byRequirement.get(req.id)?.find(row=>row.run.workId===task.id&&(!row.run.kind||row.run.kind==='task'))
  const latestRun=currentRun?.run
  const queue=execution.queued.get('task/'+task.id)
  const locked=executionHeld(latestRun,user.name)
  const editable=!closed(req)&&!locked
  const missing=dependencies(req,task)
  const blocked=!!(onHold(req)||task.pendingDecisions?.length||task.helper||missing.length)
  const canClaim=editable&&canWork(user)&&task.state==='待领取'&&(!task.owner||self)&&!blocked
  const canDeliver=editable&&self&&canWork(user)&&['进行中','待返工'].includes(task.state)&&!blocked
  const canResume=can('discuss')&&editable&&task.helper&&(self||task.helper===user.name||permitsDuty(user,'discuss','pm'))
  const canVerify=editable&&!task.pendingImpact&&canTest(user)&&independent(task,user)&&!blocked&&['待联调','待测试'].includes(task.state)
  const canIntegrate=can('verify')&&editable&&!task.pendingImpact&&!blocked&&task.state==='待联调'&&permitsDuty(user,'verify','dev','qa','pm')
  const canRecheck=can('verify')&&req.stage!=='已上线'&&task.state==='已完成'&&task.rounds?.length&&(canTest(user)||permitsDuty(user,'verify','pm'))
  const [mode,setMode]=useState<Mode>(canClaim?'claim':canDeliver?'deliver':canResume?'resume':canVerify?'verify':canIntegrate?'integrate':'view')
  const liveTask=req.tasks.find(t=>t.id===task.id)
  const rev=useRevision(task,liveTask,mode==='claim')
  // A read-only task can follow the incoming report. Keep the revision pinned
  // for every editable mode so no draft is submitted against an unseen build.
  const followReport=mode==='view' && liveTask?.rounds?.at(-1)?.automatic && liveTask.state==='待联调'
  const t=followReport && liveTask ? liveTask : rev.base
  const submissionChanged=t.rounds?.at(-1)?.round!==task.rounds?.at(-1)?.round || t.build!==task.build || t.code!==task.code
  const mustReopen=!!(locked&&mode!=='view' || submissionChanged || mode!=='view'&&(task.state!==t.state||task.owner!==t.owner))
  const [scope,setScope]=useState<ScopeAction>()
  const [basis,setBasis]=useState(false)
  const [handoff,setHandoff]=useState(false)
  const draft=candidate(liveTask??t)
  const fields=useFields({...scopeDraft(task),helper:helpers[0]||'',verdict:''},
    canDeliver&&!rev.changed?edits=>suggestions(draft,edits):undefined)
  const {field,choice,values:v}=fields
  const [dependsOn,setDepends]=useState<string[]>(t.dependsOn||[])
  const d=t.rounds?.at(-1)
  const applicable=reviewCriteria(req,t)
  const pending:string[]=t.needsReview?.length?t.needsReview:applicable
  const [selected,setCriteria]=useState<string[]>([])
  const openBugs=mode==='verify'?data.bugs.filter(b=>!['已关闭','已撤销'].includes(b.state)&&(b.task===t.id||!b.task&&b.req===req.id)):[]
  // A concurrent partial check or scope edit can retire previously selected
  // terms. Use the same visible subset for the controls and the command.
  const criteria=selected.filter(term=>pending.includes(term))
  const [invalid,setInvalid]=useState<string[]>([])
  const currentCriteria:string[]=t.criteria?.length?t.criteria:req.criteria??[]
  const delivery=useDelivery(fields,currentCriteria,rev.ref,t,!!req.executionSummary)
  const deliverDone=delivery.done
  const canChange=can('verify')&&!!d&&req.stage!=='已上线'&&['待联调','待测试','已完成'].includes(t.state)&&(!locked||t.state==='已完成')&&(permitsDuty(user,'verify','pm')||canTest(user))
  const [title,label]=labels[mode]
  const stage=['claim','view','deliver','verify','integrate','resume'].includes(mode)
  async function submit(){
    if(mode==='deliver')return delivery.submit()
    const build={round:d?.round,code:d?.code,build:d?.build}
    let payload:Record<string,unknown>={}
    switch(mode){
      case 'claim':payload=scopeInput(v,t);break
      case 'assist':payload={helper:v.helper,reason:v.help};break
      case 'resume':payload={reason:v.result};break
      case 'integrate':payload={evidence:v.integration};break
      case 'verify':payload={...build,pass:v.verdict==='通过',evidence:v.test,criteria};break
      case 'invalidate':payload={...build,reason:v.reason,criteria:invalid.filter(term=>applicable.includes(term))};break
      case 'dependencies':payload={dependsOn};break
      case 'view':return dismiss()
    }
    const reply=await act('task.'+mode,{...rev.ref,...payload})
    close();notify(t.id+' · '+reply.state)
  }
  const graph=relations(req.tasks,t.id)
  const staleInvalid=mode==='invalidate'&&invalid.some(term=>!applicable.includes(term))
  if(rev.taken){
    const current=rev.taken
    return <Sheet key="conflict" title="领取冲突" close={dismiss} label="刷新待办" submit={async()=>{await refresh();close()}}>
      <Alert tone="warning" title={current.owner?'任务已被领取':'任务状态已变更'}>当前负责人为 {current.owner||'未指派'}，未覆盖其他成员的操作。</Alert>
      <Reference item={current}><Who name={current.owner}/><Status s={current.state}/></Reference>
    </Sheet>
  }
  if(handoff)return <HandoffDialog req={req} task={t} back={()=>setHandoff(false)}/>
  if(basis)return <BasisDialog req={req} task={t} back={()=>setBasis(false)}/>
  if(scope)return <ScopeEditor action={scope} task={t} back={()=>setScope(undefined)}/>
  const related=<><Fact label="所属需求"><Link onClick={()=>show(req)}>{r.id} · {req.title}</Link></Fact>
    <Fact label="版本与方向">{req.version} · {t.end}</Fact><Fact label="负责人"><Who name={t.owner}/></Fact>
    {t.desc&&<Alert title="交付要求">{t.desc}</Alert>}
    {currentCriteria.length>0&&<Fact label="验收条款">{currentCriteria.join('、')}</Fact>}
  </>
  const extra=<div className="row wrap work-task-actions">
    {d&&<Link icon={Eye} onClick={()=>open({kind:'preview',req,task:t})}>预览交付</Link>}
    {can('discuss')&&editable&&t.state!=='已完成'&&(canDiscussRequirement(user,req)||self)&&<Link onClick={()=>open({kind:'decision',req,task:t})}>请求决策</Link>}
    {can('plan')&&editable&&canPlan(user,req)&&t.state==='待领取'&&req.tasks.length>1&&<Link onClick={()=>setMode('dependencies')}>调整依赖</Link>}
    {canWh(user,'wh_log')&&<Link icon={Clock3} onClick={()=>go('wh-entry','task:'+t.id)}>登记工时</Link>}
    {can('bug')&&<Link icon={Bug} onClick={()=>go('bugs','new-'+t.id)}>提交关联 Bug</Link>}
    {mode!=='claim'&&<ScopeActions req={req} task={t} edit={setScope}/>}
    {(can('plan')||self)&&canHandoff(data,user,req,t)&&<Link onClick={()=>setHandoff(true)}>{data.agents.some(a=>a.name===t.owner)?'解除预指派':'交回共享队列'}</Link>}
  </div>
  return <Sheet title={title} close={dismiss} label={mode==='deliver'&&deliverDone?'重试登记工时':label} submit={submit} disabled={!deliverDone&&(mustReopen||rev.changed||blocked&&['deliver','verify','claim','integrate'].includes(mode)||staleInvalid||mode==='verify'&&(!v.verdict||!criteria.length||!!t.pendingImpact)||mode==='assist'&&!helpers.includes(v.helper))} other={<>
    {mode==='deliver'&&can('discuss')&&<Btn icon={HandHelping} onClick={()=>setMode('assist')}>请求协助</Btn>}
    {mode==='assist'&&<Link onClick={()=>setMode('deliver')}>返回交付</Link>}
    {canIntegrate&&mode==='verify'&&<Btn onClick={()=>setMode('integrate')}>仅提测</Btn>}
    {canVerify&&mode==='integrate'&&<Link onClick={()=>setMode('verify')}>独立验证</Link>}
    {!!canRecheck&&mode==='view'&&<Btn onClick={()=>setMode('invalidate')}>要求复验</Btn>}
  </>}>
    {!followReport&&rev.notice}{!followReport&&mustReopen&&!rev.changed&&<Alert tone="warning" title="状态、执行权或构建已变化">请重新打开任务，核对当前交付。</Alert>}<Reference item={t}><Status s={t.state}/></Reference>
    {stage&&extra}
    {draft.failed&&draft.code===v.code&&mode==='deliver'&&<small className="red">最近同步的检查未通过，请核对后再交付。</small>}
    {stage&&<>{mode!=='deliver'&&related}
      {t.dependsOn?.length?<Fact label="前置任务">{t.dependsOn.join('、')}<small>{missing.length?'未完成 '+missing.join('、'):'已全部完成'}</small></Fact>:null}
      {req.hold&&<Alert tone="warning" title={req.hold.stage}>{req.hold.owner} · {req.hold.reason}</Alert>}
      {mode!=='claim'&&<ScopeSummary req={req} task={t} edit={setScope}/>}
      {t.pendingImpact&&<ImpactAlert change={t.pendingImpact}/>}
      {canChange&&<Link onClick={()=>setBasis(true)}>{t.pendingImpact?'人工复核影响':'记录依据变更'}</Link>}
      {t.needsReview?.length?<Alert title="需复验" tone="warning">{t.needsReview.join('、')}</Alert>:null}
      {t.helper&&<Fact label="协助请求">{t.helper} · {t.reason}</Fact>}
      {data.decisions.filter(dec=>(t.pendingDecisions||[]).includes(dec.id)||req.pendingDecisions?.includes(dec.id)).map(dec=><Link key={dec.id} onClick={()=>open({kind:'resolve',req,decision:dec})}>等待决策 · {dec.title}</Link>)}
      {currentRun&&allowedPage('agents')&&<div className="work-activity"><Link onClick={()=>go('agents',currentRun.run.id)}>{currentRun.agent} · {currentRun.tab===13?'待接管 · ':''}{currentRun.state} · 查看运行与交接</Link><RunDetails row={currentRun}/></div>}
      {latestRun?.report&&<AutomaticFacts facts={latestRun.report} reason={latestRun.reason}/>}
      {queue?.reason&&!currentRun?.tab&&mode!=='deliver'&&mode!=='claim'&&<small>受托队列 · {queue.reason}</small>}
    </>}
    {mode==='claim'&&<><Section title="声明工作范围" hint="选填"><div className="fields"><ScopeFields fields={fields}/></div></Section><ProposedScope task={t} values={v}/></>}
    {mode==='deliver'&&delivery.form}
    {mode==='assist'&&<>{choice('helper','协作人',helpers)}{!v.helper&&<small>请先添加其他项目成员。</small>}{field('help','需要对方做什么','描述阻塞原因和需要的帮助','area',true)}</>}
    {mode==='resume'&&field('result','处理结果','记录已解决的问题或仍需确认的事项','area')}
    {mode==='dependencies'&&<Prerequisites tasks={req.tasks.filter(item=>item.id!==t.id&&!graph.after.has(item.id))} ids={dependsOn} set={setDepends}/>}
    {mode==='integrate'&&field('integration','联调说明','记录各端联调过程与结果','area')}
    {mode==='verify'&&<>
      {openBugs.length>0&&<Fact label="未关闭 Bug">{openBugs.map(b=><div key={b.id} className="row wrap"><span className={isBlocking(b)?'red':'muted'}>{isBlocking(b)?'阻塞上线':'非阻塞'}</span>{b.id} · {b.title} · {b.state}</div>)}</Fact>}
      <Checks label="本次覆盖条款" value={criteria} onChange={setCriteria} items={pending.map(id=>({id,label:id}))}
        action={<Link onClick={()=>setCriteria(criteria.length===pending.length?[]:[...pending])}>{criteria.length===pending.length?'清空选择':'全部覆盖'}</Link>}/>
      <small>只勾选本次实际验证的条款，退回时勾选发现问题的条款。</small>
      {choice('verdict','验证结论',['通过','退回返工'],'请选择验证结论')}{field('test','验证证据','填写独立测试环境、结果和依据','area',true)}</>}
    {stage&&<>
      {mode==='deliver'&&<Section id={delivery.contextId} title="所属需求、交付要求与协作">{related}</Section>}
      {(mode==='deliver'||mode==='claim')&&queue?.reason&&!currentRun?.tab&&<small>受托队列 · {queue.reason}</small>}
      <HandoffNotes task={t}/>
      {mode!=='claim'&&<ScopeHistory task={t}/>}
      <ActivityFeed req={req} task={liveTask??t} editable={mode==='deliver'&&canDeliver&&!rev.changed}/>
      <ScenarioList r={req} task={t}/>
      <Evidence t={t}/>
      {t.assists?.length>0&&<Section title={<>协助记录 · {t.assists.length}</>}>{t.assists.map((a:any,i:number)=><p key={i}>{a.by} → {a.helper} · {a.reason}　{a.resolvedBy} {a.result}</p>)}</Section>}
    </>}
    {mode==='invalidate'&&<>{staleInvalid&&<Alert tone="warning" title="所选条款已变化"><Link onClick={()=>setInvalid(invalid.filter(term=>applicable.includes(term)))}>清除已移除的条款后核对</Link></Alert>}{!!graph.recheck.length&&<Alert title="关联任务也将重新验证" tone="warning">{graph.recheck.map(s=>s.id+' · '+s.title).join('、')}</Alert>}<Checks label="复验范围（留空为全部）" value={invalid} onChange={setInvalid} items={applicable.map(id=>({id,label:id}))}/>{field('reason','复验原因','说明接口、环境或条款的变化','area',true)}</>}
  </Sheet>
}
