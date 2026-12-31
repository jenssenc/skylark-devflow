import {permitsDuty} from '../roles'
import {Section,SectionLinks} from './Section'
import {useTaskNotice} from './Assistance'
import {useId,useRef,useState} from 'react'
import {Bug,Clock3,Eye,GitBranch,HandHelping,MessageCircle,Pencil,RotateCcw,UserRound} from 'lucide-react'
import {Alert,Input,Textarea} from '../ui'
import {canWh,QuickHoursModal,useInlineHours,useClaimEstimate} from '../workHours'
import {TestDateChoices,useCompletion} from './TestDateField'
import {Btn,Checks,Fact,Link,Reference,Sheet,Status,Who,useFields} from './controls'
import {isBlocking} from './blockers'
import {useWork} from './context'
import {canWork,canSplit,canEditTask,canDeliverRequirement,canDiscussRequirement,canHandoff,canRedirect,canPlan,canTest,closed,dependencies,ends,lines,onHold,stamp,unique,type Requirement,type Task} from './model'
import {executionHeld,independent,relations,reviewCriteria} from './relations'
import {ProposedScope,ScopeActions,ScopeEditor,ScopeFields,ScopeHistory,ScopeSummary,scopeDraft,scopeInput,type ScopeAction} from './Scope'
import {BasisDialog,BasisFields,BasisHistory,BasisLine,BasisList,ImpactAlert} from './BasisView'
import {RunDetails} from './RunStatus'
import {HandoffDialog,HandoffNotes,RedirectDialog} from './Handoff'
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
  const autonomous=!!r.executionSummary
  const directions=autonomous?r.ends:['通用',...ends,'测试',...r.ends]
  const fields=useFields({owner:'待领取',end:autonomous||r.ends.length===1?r.ends[0]??'':'通用'})
  const {choice,set,values:v}=fields
  const developers=members.filter(m=>m.kind==='agent'?data.agents.some(a=>a.id===m.id&&a.capabilities?.includes('develop')):canWork(m))
  const rows=(v.title||'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(title=>{
    const explicit=autonomous&&r.ends.find(end=>title.startsWith(end)&&/^[:：\s]/.test(title.slice(end.length)))
    const inferred=title.match(/^(前端|后端|数据层|移动端|设计|测试|数据(?=[:：\s]))/)?.[1].replace('数据层','数据')
    return {title,end:explicit||inferred||v.end}
  })
  const outside=autonomous?unique(rows.map(row=>row.end).filter(end=>!r.ends.includes(end))):[]
  const customCriteria=lines(v.criteria)
  async function submit(){
    if(!rows.length)throw Error('请填写子任务名称')
    const result=await act('task.create',{key,req:r.id,revision:rev.base.revision,...(rows.length===1?rows[0]:{items:rows}),desc:v.desc,owner:v.owner==='待领取'?'':v.owner,dependsOn,criteria:customCriteria})
    close();notify(result.createdIds?'已添加 '+result.createdIds.length+' 个子任务':'已添加子任务 '+result.id)
  }
  function submitShortcut(e:React.KeyboardEvent<HTMLTextAreaElement>){
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit()}
  }
  return <Sheet title="拆分子任务" label="添加子任务" close={close} disabled={rev.changed||!canSplit(user,rev.base)||!!outside.length} submit={submit}>
    {rev.notice}<Reference item={rev.base}/>
    <Textarea className="work-title-area" label="子任务名称" rows={3} required placeholder={autonomous?'每行一项，可用需求中的方向加冒号开头':'每行一项，可用前端、后端、测试等开头自动识别方向'} value={v.title||''} onChange={e=>set('title',e.target.value)} onKeyDown={submitShortcut}/>
    {rows.length>0&&<small className="work-split-preview" aria-live="polite">将创建 {rows.length} 项 · {rows.map(row=>row.end).join('、')}</small>}
    {!!outside.length&&<small className="orange" role="status">「{outside.join('、')}」超出原需求。请使用已确认的方向，或先在原需求中补充涉及端。</small>}
    <div className="df-columns work-split-assignee">{choice('end','默认方向',directions)}{choice('owner','指派给',['待领取',...developers.map(m=>m.name)])}</div>
    <small>{v.owner==='待领取'?dependsOn.length?'前置完成后，项目成员均可领取。':'未指派，项目成员均可领取。':
      data.agents.some(a=>a.name===v.owner)?'预留给 '+v.owner+'，由获权执行端领取。':
      dependsOn.length?'仅通知 '+v.owner+'，前置完成后由本人领取。':'仅进入 '+v.owner+' 的「我进行中」。'}</small>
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
function useDelivery(fields:ReturnType<typeof useFields>,criteria:string[],target:{id:string,revision:number},task?:Task,autonomous=false,reqId?:string){
  const {act,close,notify}=useWork()
  const {field,values:v}=fields
  const deliveryTerms=[...new Set([...criteria,...lines(v.extraCriteria)])]
  const buildId=useId(),basisId=useId(),contextId=useId()
  const [hoursInput,setHoursInput]=useState('')
  const [hoursError,setHoursError]=useState('')
  const [deliverDone,setDeliverDone]=useState(false)
  const delivered=useRef<Task|null>(null)
  const finish=useCompletion()
  const inlineHours=useInlineHours(hoursInput,setHoursInput,{targetKind:task&&!task.direct?'task':'requirement',
    targetId:task?.direct&&reqId?reqId:target.id,reqId:reqId||(!task?target.id:undefined),completedAt:finish.completedAt})
  async function submit(){
    const preErr=inlineHours.validateBeforeParent()
    if(preErr)throw Error(preErr)
    if(!delivered.current){
      const receipt:Task=await act(task?'task.deliver':'requirement.deliver',{
        ...target,completedAt:finish.completedAt,criteria:deliveryTerms,api:v.api,schema:v.schema,basis:deliveryBasis(deliveryTerms,v),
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
      {!deliverDone&&finish.field}
      {inlineHours.fields(hoursError)}
      {!deliverDone&&<><Section id={buildId} title="候选构建、预览和风险" hint={autonomous?'自主单须填写构建':'选填'}><div className="df-columns">
        {field('build','候选构建',autonomous?'填写本次构建，须与提交号不同':'留空使用提交标识','text',autonomous)}{field('repo','仓库')}
        {field('preview','预览地址','HTTPS 或本机地址','url')}{field('expiresAt','预览有效期（北京时间）','','datetime-local')}
        {field('environment','测试环境')}{field('device','设备尺寸')}{field('path','操作路径')}{field('risk','遗留风险')}
      </div></Section><BasisFields id={basisId} fields={fields} terms={deliveryTerms}/></>}</>
  return {done:deliverDone,submit,form,contextId}
}
export function FinishRequirement({row,close}:{row:Requirement;close:()=>void}){
  const {act,notify}=useWork()
  const [base]=useState(row)
  const [value,setValue]=useState('')
  const [done,setDone]=useState(false)
  const [error,setError]=useState('')
  const finish=useCompletion()
  const hours=useInlineHours(value,setValue,{targetKind:'requirement',targetId:row.id,reqId:row.id,completedAt:finish.completedAt})
  const stale=!done&&row.revision!==base.revision
  async function submit(){
    const issue=hours.validateBeforeParent()
    if(issue)throw Error(issue)
    if(!done){
      await act('requirement.finish',{id:base.id,revision:base.revision,completedAt:finish.completedAt})
      setDone(true)
    }
    try{
      await hours.submitHours({targetKind:'requirement',targetId:base.id,workKind:'需求开发',note:base.title})
      close()
      notify(base.id+' · 已登记本人开发完成')
    }catch(reason){setError((reason as Error).message)}
  }
  return <Sheet title="完成需求开发" label={done?'重试登记工时':'确认完成'} close={close} submit={submit} disabled={stale}>
    <Reference item={base}/>
    {stale&&<Alert tone="warning" title="需求有更新，请重新打开核对"/>}
    {!done&&finish.field}
    {hours.fields(error)}
    <small>登记本人完成情况，提测和验收仍按原流程进行。</small>
  </Sheet>
}
export function DirectDelivery({r}:{r:Requirement}){
  const {user,close,data,execution}=useWork()
  const current=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(r,current)
  const fields=useFields()
  const delivery=useDelivery(fields,rev.base.criteria??[],rev.ref,undefined,!!r.executionSummary,r.id)
  const available=current&&canDeliverRequirement(user,current)&&!executionHeld(execution.latest.get('requirement/'+r.id),user.name)
  return <Sheet title="提交交付" label={delivery.done?'重试登记工时':'提交联调'} close={close}
    disabled={!delivery.done&&(!available||rev.changed)} submit={delivery.submit}>
    {!delivery.done&&rev.notice}
    <Reference item={rev.base}/>
    {!available&&!delivery.done&&<Alert tone="warning" title="需求已变化，请返回核对分工和当前阶段"/>}
    {delivery.form}
  </Sheet>
}

function EditTask({req,task,back}:{req:Requirement,task:Task,back:()=>void}){
  const {data,user,act,close,notify}=useWork()
  const live=req.tasks.find(item=>item.id===task.id)
  const rev=useRevision(task,live)
  const base=rev.base
  const baseState=base.resumeState??base.state
  const canEditDeps=baseState==='待领取'
  const canEditDate=!['待测试','已完成'].includes(baseState)
  const available=canEditTask(data,user,req,base)
  const fields=useFields({
    title:base.title,
    end:base.end||'通用',
    desc:base.desc||'',
    criteria:(base.criteria||[]).join('\n'),
  })
  const {choice,set,values:v}=fields
  const [dependsOn,setDepends]=useState<string[]>(base.dependsOn||[])
  const [day,setDay]=useState<string>(base.expectedTestDate||'')
  const graph=relations(req.tasks,base.id)
  const depOptions=req.tasks.filter(item=>item.id!==base.id&&!graph.after.has(item.id))
  const nextTitle=(v.title||'').trim()
  const nextEnd=(v.end||'').trim()
  const nextDesc=(v.desc||'').trim()
  const nextCriteria=lines(v.criteria)
  const depsChanged=canEditDeps&&JSON.stringify(dependsOn)!==JSON.stringify(base.dependsOn||[])
  const dateChanged=canEditDate&&day!==(base.expectedTestDate||'')
  const dirty=nextTitle!==base.title||nextEnd!==(base.end||'')||nextDesc!==(base.desc||'')||
    JSON.stringify(nextCriteria)!==JSON.stringify(base.criteria||[])||depsChanged||dateChanged
  const endChoices=req.executionSummary?req.ends:unique(['通用',...ends,'测试',...req.ends,base.end])

  function submitShortcut(e:React.KeyboardEvent<HTMLTextAreaElement>){
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit()}
  }
  async function submit(){
    if(!nextTitle)throw Error('请填写子任务名称')
    const saved=await act('task.edit',{
      ...rev.ref,
      title:nextTitle,
      end:nextEnd,
      desc:nextDesc,
      criteria:nextCriteria,
      ...(depsChanged?{dependsOn}:{}),
      ...(dateChanged?{expectedTestDate:day}:{}),
    })
    close()
    notify('已更新子任务 '+saved.id)
  }

  return <Sheet title="编辑子任务" label="保存修改" close={back} dirty={dirty}
    disabled={!available||rev.changed||!nextTitle||!dirty} submit={submit}>
    {rev.notice}
    {!available&&<Alert tone="warning" title="当前状态或权限已变化，请重新打开核对"/>}
    <Reference item={base}><Who name={base.owner}/><Status s={base.state}/></Reference>
    <Input label="子任务名称" required maxLength={256} value={v.title||''} onChange={e=>set('title',e.target.value)}/>
    {choice('end','涉及方向',endChoices)}
    {canEditDate
      ? <div>预计提测日<TestDateChoices value={day} choose={setDay}/>{day>(req.expectedTestDate||'9999')&&<small className="orange">晚于需求预计提测日 {req.expectedTestDate}</small>}</div>
      : <Fact label="预计提测日">{base.expectedTestDate||'待确定'}<small>已提测或已完成的子任务不可修改</small></Fact>}
    <Section title="交付要求" hint="选填">
      <div className="df-columns">
        <Textarea className="work-compact-area" label="补充说明（可选）" rows={3} placeholder="留空沿用需求说明" value={v.desc||''} onChange={e=>set('desc',e.target.value)} onKeyDown={submitShortcut}/>
        <Textarea className="work-compact-area" label="验收条款" rows={3} placeholder="每行一条，留空沿用需求验收条款" value={v.criteria||''} onChange={e=>set('criteria',e.target.value)} onKeyDown={submitShortcut}/>
      </div>
      {!!req.criteria?.length&&!nextCriteria.length&&<small className="work-split-inherit">{req.executionSummary&&!base.criteria?.length?'原任务没有明确关联，请填写要覆盖的条款':'默认沿用需求验收'} · {req.criteria.join('、')}</small>}
      {canEditDeps&&depOptions.length>0&&<Prerequisites tasks={depOptions} ids={dependsOn} set={setDepends}/>}
    </Section>
  </Sheet>
}

type Mode = 'claim'|'deliver'|'assist'|'resume'|'verify'|'integrate'|'invalidate'|'dependencies'|'view'
const labels:Record<Mode,[string,string]>={claim:['任务领取','确认领取'],deliver:['提交联调','提交联调'],assist:['请求协助','发送协助请求'],resume:['处理协助请求','解除协助'],verify:['独立验证','提交验证结论'],integrate:['联调提测','完成联调并提测'],invalidate:['要求复验','确认复验'],dependencies:['调整前置任务','保存依赖'],view:['任务详情','']}
export function TaskDialog({r,task,requestId}:{r:Requirement,task:Task,requestId?:string}) {
  const {data,user,helpers,open,close,dismiss,act,notify,show,go,execution,refresh,can,allowedPage}=useWork()
  const req=data.requirements.find(x=>x.id===r.id)??r
  const self=task.owner===user.name
  const request=task.assists?.at(-1)
  const requester=request?.byId?request.byId===user.id:self&&can('discuss')
  const helper=task.helper===user.name&&(!request?.recipientId||request.recipientId===user.id)
  const [declining,setDeclining]=useState(false)
  useTaskNotice(task.id,requestId)
  const currentRun=execution.byRequirement.get(req.id)?.find(row=>row.run.workId===task.id&&(!row.run.kind||row.run.kind==='task'))
  const latestRun=currentRun?.run
  const queue=execution.queued.get('task/'+task.id)
  const locked=executionHeld(latestRun,user.name)
  // Links from previous messages must never act on a newer request.
  const archived=!!requestId&&requestId!==request?.id
  const editable=!closed(req)&&!locked&&!archived
  const missing=dependencies(req,task)
  const blocked=!!(onHold(req)||task.pendingDecisions?.length||task.helper||missing.length)
  const canClaim=editable&&canWork(user)&&req.stage!=='待领取'&&task.state==='待领取'&&(!task.owner||self)&&!blocked
  const canDeliver=editable&&self&&canWork(user)&&['进行中','待返工'].includes(task.state)&&!blocked
  const canResume=editable&&task.helper&&(requester||can('discuss')&&(helper||permitsDuty(user,'discuss','pm')))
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
  const [redirect,setRedirect]=useState(false)
  const [quickHours,setQuickHours]=useState(false)
  const [planning,setPlanning]=useState(false)
  const [editing,setEditing]=useState(false)
  const [day,setDay]=useState<string>()
  const estimate=useClaimEstimate({id:req.id,title:t.title,taskId:t.id,ends:[t.end]},!t.direct&&(mode==='claim'||mode==='deliver'))
  const planFields=<>
    <div>预计提测日<TestDateChoices value={day??t.expectedTestDate??''} choose={setDay}/></div>
    {(day??t.expectedTestDate??'')>(req.expectedTestDate||'9999')&&<small className="orange">晚于需求预计提测日 {req.expectedTestDate}</small>}
    {estimate.fields()}
  </>
  function planPayload(){
    const issue=estimate.validate()
    if(issue)throw Error(issue)
    return {...estimate.payload,...(day!==undefined?{expectedTestDate:day}:{})}
  }
  const [integrateHoursInput,setIntegrateHoursInput]=useState('')
  const [integrateHoursError,setIntegrateHoursError]=useState('')
  const [integrateDone,setIntegrateDone]=useState(false)
  const integrateInlineHours=useInlineHours(integrateHoursInput,setIntegrateHoursInput,{
    targetKind:task.direct?'requirement':'task',
    targetId:task.direct?req.id:task.id,
    reqId:req.id,
    optionalOnly:true,
    disabled:mode!=='integrate',
  })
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
  const delivery=useDelivery(fields,currentCriteria,rev.ref,t,!!req.executionSummary,req.id)
  const deliverDone=delivery.done
  const canChange=can('verify')&&!!d&&req.stage!=='已上线'&&['待联调','待测试','已完成'].includes(t.state)&&(!locked||t.state==='已完成')&&(permitsDuty(user,'verify','pm')||canTest(user))
  const [title,label]=mode!=='resume'?labels[mode]:requester?['等待协助','撤回协助请求']:
    helper?['处理协助请求',declining?'确认无法协助':'提交回复']:labels.resume
  const changedRequest=mode==='resume'&&(t.helper!==task.helper||t.assists?.length!==task.assists?.length||t.assists?.at(-1)?.id!==request?.id)
  const latest=t.assists?.at(-1)
  const response=archived?t.assists?.find(entry=>entry.id===requestId):latest
  const support=response?.supportTask?req.tasks.find(child=>child.id===response.supportTask):undefined
  const history=t.assists?.filter(entry=>entry.resolvedAt)??[]
  const stage=['claim','view','deliver','verify','integrate','resume'].includes(mode)
  async function submit(){
    if(mode==='deliver')return delivery.submit()
    if(mode==='integrate'){
      const preErr=integrateInlineHours.validateBeforeParent()
      if(preErr)throw Error(preErr)
      if(!integrateDone){
        const reply=await act('task.integrate',{...rev.ref,evidence:v.integration})
        if(integrateHoursInput.trim())setIntegrateDone(true)
        else{close();notify(t.id+' · '+reply.state);return}
      }
      try{
        const h=await integrateInlineHours.submitHours({
          targetKind:t.direct?'requirement':'task',
          targetId:t.direct?req.id:t.id,
          workKind:'联调测试',
          note:v.integration?.trim()||t.title,
        })
        close();notify(t.id+' · 已联调提测'+(h.skipped?'':'（已登记 '+h.personDays+' 人天）'))
      }catch(e:any){setIntegrateHoursError(e.message)}
      return
    }
    const build={round:d?.round,code:d?.code,build:d?.build}
    let payload:Record<string,unknown>={}
    switch(mode){
      case 'claim':payload={...scopeInput(v,t),...planPayload()};break
      case 'assist':payload={helper:v.helper,reason:v.help};break
      case 'resume':payload={requestId:request?.id,...(requester?{outcome:'withdraw'}:helper?
        {outcome:declining?'decline':'reply',reason:declining?v.decline:v.result}:{reason:v.result})};break
      case 'verify':payload={...build,pass:v.verdict==='通过',evidence:v.test,criteria};break
      case 'invalidate':payload={...build,reason:v.reason,criteria:invalid.filter(term=>applicable.includes(term))};break
      case 'dependencies':payload={dependsOn};break
      case 'view':return dismiss()
    }
    const reply=await act('task.'+mode,{...rev.ref,...payload})
    close()
    if(mode==='assist')notify('已通知 '+v.helper+'，可在「我的任务 → 协助请求」查看或撤回。')
    else if(mode==='resume')notify((requester?'已撤回':declining?'已告知对方无法协助':'已处理')+' · '+t.id+' '+(reply.state==='待协助'?'仍在等待决策':reply.state))
    else notify(t.id+' · '+reply.state)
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
  if(editing)return <EditTask req={req} task={t} back={()=>setEditing(false)}/>
  if(redirect)return <RedirectDialog req={req} task={t} back={()=>setRedirect(false)}/>
  if(planning)return <Sheet title="子任务计划" label="保存计划" close={()=>setPlanning(false)}
    disabled={mustReopen||rev.changed||!canDeliver||(!estimate.payload.workEstimate&&(day??t.expectedTestDate)===t.expectedTestDate)} submit={async()=>{
      await act('task.plan',{...rev.ref,...planPayload()})
      close()
      notify(t.id+' · 已保存子任务计划')
    }}>{rev.notice}<Reference item={t}/>{planFields}</Sheet>
  if(handoff)return <HandoffDialog req={req} task={t} back={()=>setHandoff(false)}/>
  if(basis)return <BasisDialog req={req} task={t} back={()=>setBasis(false)}/>
  if(scope)return <ScopeEditor action={scope} task={t} back={()=>setScope(undefined)}/>
  const related=<><Fact label="所属需求"><Link onClick={()=>show(req)}>{r.id} · {req.title}</Link></Fact>
    <Fact label="版本与方向">{req.version} · {t.end}</Fact>
    <Fact label="负责人"><Who name={t.owner}/>{t.author&&<small>创建人 {t.author}</small>}</Fact>
    {t.desc&&<div className="work-claim-box"><h4>交付要求</h4><p>{t.desc}</p></div>}
    {currentCriteria.length>0&&<div className="work-claim-box"><h4>验收条款</h4><ul>{currentCriteria.map(item=><li key={item}>{item}</li>)}</ul></div>}
  </>
  const records=<>
    <HandoffNotes task={t}/>
    {mode!=='claim'&&<ScopeHistory task={t}/>}
    <ActivityFeed req={req} task={liveTask??t} editable={mode==='deliver'&&canDeliver&&!rev.changed}/>
    <ScenarioList r={req} task={t}/>
    <Evidence t={t}/>
  </>
  const extra=<div className="row wrap work-task-actions">
    {canEditTask(data,user,req,t)&&editable&&!deliverDone&&!integrateDone&&<Btn size="sm" icon={Pencil} onClick={()=>setEditing(true)}>编辑子任务</Btn>}
    {d&&<Btn size="sm" icon={Eye} onClick={()=>open({kind:'preview',req,task:t})}>预览交付</Btn>}
    {can('discuss')&&editable&&t.state!=='已完成'&&(canDiscussRequirement(user,req)||self)&&<Btn size="sm" icon={MessageCircle} onClick={()=>open({kind:'decision',req,task:t})}>请求决策</Btn>}
    {can('plan')&&editable&&canPlan(user,req)&&t.state==='待领取'&&req.tasks.length>1&&<Btn size="sm" icon={GitBranch} onClick={()=>setMode('dependencies')}>调整依赖</Btn>}
    {mode!=='claim'&&canWh(user,'wh_log')&&<Btn size="sm" icon={Clock3} onClick={()=>setQuickHours(true)}>登记工时</Btn>}
    {mode==='deliver'&&!t.direct&&!deliverDone&&<Btn size="sm" onClick={()=>setPlanning(true)}>子任务计划</Btn>}
    {mode!=='claim'&&can('bug')&&<Btn size="sm" icon={Bug} onClick={()=>go('bugs','new-'+t.id)}>提交关联 Bug</Btn>}
    {mode!=='claim'&&<ScopeActions req={req} task={t} edit={setScope}/>}
    {canRedirect(data,user,req,t)&&!deliverDone&&<Btn size="sm" icon={UserRound} onClick={()=>setRedirect(true)}>{t.owner?'撤回或改派':'指派子任务'}</Btn>}
    {(can('plan')||self)&&canHandoff(data,user,req,t)&&<Btn size="sm" icon={RotateCcw} onClick={()=>setHandoff(true)}>{data.agents.some(a=>a.name===t.owner)?'解除预指派':'交回共享队列'}</Btn>}
  </div>
  return <Sheet title={title} close={dismiss} label={(mode==='deliver'&&deliverDone)||(mode==='integrate'&&integrateDone)?'重试登记工时':label} submit={submit} disabled={!(deliverDone||integrateDone)&&(mustReopen||changedRequest||rev.changed||blocked&&['deliver','verify','claim','integrate'].includes(mode)||staleInvalid||mode==='verify'&&(!v.verdict||!criteria.length||!!t.pendingImpact)||mode==='assist'&&!helpers.includes(v.helper))} other={<>
    {mode==='resume'&&helper&&<Link onClick={()=>setDeclining(!declining)}>{declining?'返回回复':'无法协助'}</Link>}
    {mode==='deliver'&&!deliverDone&&can('discuss')&&<Btn icon={HandHelping} onClick={()=>setMode('assist')}>请求协助</Btn>}
    {mode==='assist'&&<Link onClick={()=>setMode('deliver')}>返回交付</Link>}
    {canIntegrate&&mode==='verify'&&<Btn onClick={()=>setMode('integrate')}>仅提测</Btn>}
    {canVerify&&mode==='integrate'&&<Link onClick={()=>setMode('verify')}>独立验证</Link>}
    {!!canRecheck&&mode==='view'&&<Btn onClick={()=>setMode('invalidate')}>要求复验</Btn>}
  </>}>
    {!followReport&&rev.notice}{!followReport&&mustReopen&&!rev.changed&&<Alert tone="warning" title="状态、执行权或构建已变化">请重新打开任务，核对当前交付。</Alert>}<Reference item={t}><Status s={t.state}/></Reference>
    {mode==='resume'&&<><Fact label={requester?'协作人':'发起人'}>{requester?t.helper:latest?.by||t.owner}</Fact>
      <Fact label="需要协助"><span className="noteText">{t.reason}</span></Fact>
      {changedRequest?<Alert tone="warning" title="协助请求已变更，请重新打开任务"/>:requester?
        <small>对方尚未回复。撤回后无需对方确认，其他等待和前置任务仍保留。</small>:
        <>{field(declining?'decline':'result',declining?'无法协助的原因':'处理结果',declining?'选填，可建议其他协作人':'说明结论或给出可用的资料','area',helper&&!declining)}
        <small>{helper?t.owner?'提交后通知发起人，任务仍由原负责人处理。':'提交后通知发起人，其他等待解除后可重新领取。':'代为解除时请先核对处理情况。'}</small></>}
    </>}
    {(mode==='deliver'||requestId)&&response?.resolvedAt&&<Fact label={response.withdrawn?'协助已撤回':response.declined?'无法协助':'协助回复'}>
      <span className="noteText">{response.resolvedBy} · {response.withdrawn?response.reason:response.result||'已处理'}</span></Fact>}
    {draft.failed&&draft.code===v.code&&mode==='deliver'&&<small className="red">最近同步的检查未通过，请核对后再交付。</small>}
    {stage&&<>{mode!=='deliver'&&related}
      {t.dependsOn?.length?<Fact label="前置任务">{t.dependsOn.join('、')}<small>{missing.length?'未完成 '+missing.join('、'):'已全部完成'}</small></Fact>:null}
      {req.hold&&<Alert tone="warning" title={req.hold.stage}>{req.hold.owner} · {req.hold.reason}</Alert>}
      {mode!=='claim'&&<ScopeSummary req={req} task={t} edit={setScope}/>}
      {t.pendingImpact&&<ImpactAlert change={t.pendingImpact}/>}
      {canChange&&<Link onClick={()=>setBasis(true)}>{t.pendingImpact?'人工复核影响':'记录依据变更'}</Link>}
      {t.needsReview?.length?<Alert title="需复验" tone="warning">{t.needsReview.join('、')}</Alert>:null}
      {req.executionSummary&&response&&(!response.withdrawn||response.verifiedOnly)&&!response.declined&&(response.newTask||response.supportTask)&&
        <Fact label="代码协助">{support?<Link onClick={()=>open({kind:'task',req,task:support})}>{support.id} · {support.title}</Link>:
          response.newTask?response.newTask.end+' · '+response.newTask.title:response.supportTask}
          {response.replacement&&<small>{response.replacement.reason}，由 {response.helper} 接替 {response.replacement.from}</small>}
          <small>{response.verifiedOnly?'协助端离线未回复，主责已接回第 '+response.verifiedOnly.round+' 轮复验通过的提交 '+response.verifiedOnly.code.slice(0,12):
            response.receivedAt?'主责已接回':response.resolvedAt?'已回复，等待主责接回':support?
            support.state==='已完成'?'已完成，等待协助端回复':['待联调','待测试'].includes(support.state)?
              support.state+' · 等待独立复验':support.state:response.supportTask?'需核对协助任务':'等待协调端确认补项'}
            {response.supportCode&&' · 提交 '+response.supportCode.slice(0,12)}</small>
        </Fact>}
      {t.helper&&mode!=='resume'&&<Fact label={archived?'当前协助':'协助请求'}>{t.helper} · {t.reason}</Fact>}
      {data.decisions.filter(dec=>(t.pendingDecisions||[]).includes(dec.id)||req.pendingDecisions?.includes(dec.id)).map(dec=><Link key={dec.id} onClick={()=>open({kind:'resolve',req,decision:dec})}>等待决策 · {dec.title}</Link>)}
      {currentRun&&allowedPage('agents')&&<div className="work-activity"><Link onClick={()=>go('agents',currentRun.run.id)}>{currentRun.agent} · {currentRun.tab===13?'待接管 · ':''}{currentRun.state} · 查看运行与交接</Link><RunDetails row={currentRun}/></div>}
      {latestRun?.report&&<AutomaticFacts facts={latestRun.report} reason={latestRun.reason}/>}
      {queue?.reason&&!currentRun?.tab&&mode!=='deliver'&&mode!=='claim'&&mode!=='resume'&&<small>受托队列 · {queue.reason}</small>}
    </>}
    {stage&&!t.direct&&(t.expectedTestDate||t.completedAt)&&<div className="row wrap">
      {t.expectedTestDate&&<small>预计提测 {t.expectedTestDate}</small>}
      {t.completedAt&&<small>第 {t.round} 轮实际完成 {stamp(t.completedAt,true)}</small>}
    </div>}
    {stage&&extra}
    {mode==='claim'&&!t.direct&&planFields}
    {mode==='claim'&&<><Section title="声明工作范围" hint="选填"><div className="fields"><ScopeFields fields={fields} simple/></div></Section><ProposedScope task={t} values={v}/></>}
    {mode==='deliver'&&delivery.form}
    {mode==='assist'&&<>{choice('helper','协作人',helpers)}{!helpers.length?<small>请先添加有讨论权限的项目成员。</small>:<small>对方会收到铃铛通知。等待期间暂停本任务，可从「我的任务 → 协助请求」撤回。</small>}{field('help','需要对方做什么','描述阻塞原因和需要的帮助','area',true)}</>}

    {mode==='dependencies'&&<Prerequisites tasks={req.tasks.filter(item=>item.id!==t.id&&!graph.after.has(item.id))} ids={dependsOn} set={setDepends}/>}
    {mode==='integrate'&&<>{!integrateDone&&field('integration','联调说明','记录各端联调过程与结果','area')}{integrateInlineHours.fields(integrateHoursError)}</>}
    {mode==='verify'&&<>
      {openBugs.length>0&&<Fact label="未关闭 Bug">{openBugs.map(b=><div key={b.id} className="row wrap"><span className={isBlocking(b)?'red':'muted'}>{isBlocking(b)?'阻塞上线':'非阻塞'}</span>{b.id} · {b.title} · {b.state}</div>)}</Fact>}
      <Checks label="本次覆盖条款" value={criteria} onChange={setCriteria} items={pending.map(id=>({id,label:id}))}
        action={<Link onClick={()=>setCriteria(criteria.length===pending.length?[]:[...pending])}>{criteria.length===pending.length?'清空选择':'全部覆盖'}</Link>}/>
      <small>只勾选本次实际验证的条款，退回时勾选发现问题的条款。</small>
      {choice('verdict','验证结论',['通过','退回返工'],'请选择验证结论')}{field('test','验证证据','填写独立测试环境、结果和依据','area',true)}</>}
    {stage&&<>
      {mode==='deliver'&&<Section id={delivery.contextId} title="所属需求、交付要求与协作">{related}</Section>}
      {(mode==='deliver'||mode==='claim')&&queue?.reason&&!currentRun?.tab&&<small>受托队列 · {queue.reason}</small>}
      {mode==='resume'?<details><summary>交接与开发记录</summary>{records}</details>:records}
      {history.length>0&&<details><summary>协助记录 · {history.length}</summary>{history.map((a,i)=><p key={a.id??i}>{a.by} → {a.helper} · {a.reason}　{a.resolvedBy} {a.withdrawn?'已撤回':a.declined?'无法协助':a.resolvedAt?'已回复':'等回复'} {a.result}</p>)}</details>}
    </>}
    {mode==='invalidate'&&<>{staleInvalid&&<Alert tone="warning" title="所选条款已变化"><Link onClick={()=>setInvalid(invalid.filter(term=>applicable.includes(term)))}>清除已移除的条款后核对</Link></Alert>}{!!graph.recheck.length&&<Alert title="关联任务也将重新验证" tone="warning">{graph.recheck.map(s=>s.id+' · '+s.title).join('、')}</Alert>}<Checks label="复验范围（留空为全部）" value={invalid} onChange={setInvalid} items={applicable.map(id=>({id,label:id}))}/>{field('reason','复验原因','说明接口、环境或条款的变化','area',true)}</>}
    <QuickHoursModal target={quickHours?{targetKind:'task',targetId:t.id,title:t.title,reqId:req.id}:null} close={()=>setQuickHours(false)}/>
  </Sheet>
}
