import {isAutomationManager,permitsDuty} from '../roles'
import {Section} from './Section'
import {useState} from 'react'
import {useExpiry} from './expiry'
import {useQuery} from '@tanstack/react-query'
import {command} from '../client'
import {ArrowDownToLine, Clock3, Download, Ellipsis, History, Inbox, Pencil, ExternalLink} from 'lucide-react'
import {Alert,Checkbox,Input,Select} from '../ui'
import {Btn, Checks, Create, Empty, AttachmentLink, External, Fact, Link, OtherMatches, Reference, Sheet, Status, Strip, Table, Tool, Tools, Unknown, Unread, Urgent, Who, useFields, useTabPanel} from './controls'
import {useWork, type Panel} from './context'
import {canWh,EstimateField,QuickHoursModal,useClaimEstimate,useInlineHours} from '../workHours'
import {acceptanceStep, blockers, canUnschedule, completed, ends, matched, moveStages, ownsRequirement, previewExpired, requirementAuthorId, requirementStatus, schedulingVersions, stamp, tags, unique, waiting, type Attachment, type Requirement} from './model'
import {AttachmentEditor, CriteriaEditor} from './RequirementAttachments'
import {repeatedCriteria} from './coverage'
import {DeliveryEvidence} from './DeliveryEvidence'
import {executionState} from './execution'
import {markdownPlainSummary} from './RequirementMarkdown'
import {PrototypeView,adoptedDraft} from './Prototype'
import {BodyEditor,useBodyDraft} from './BodyEditor'
import {WorkBody} from './WorkBody'
import {checklist} from './guide'
import {evidenceGap} from './relations'
import {useRevision} from './revision'
import {scenarioText,type Scenario} from './scenario-data'
import {similar} from './reuse'
import {Discussion, HistoryView} from './discussion'
import {TestDateChoices,useCompletion} from './TestDateField'
import {useRequirementNotices} from './Assistance'
import {downloadRequirementsExcel} from './exportExcel'

function downloadChecklist(r:Requirement){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([checklist(r)],{type:'text/markdown;charset=utf-8'}));a.download=r.id+'-验收清单.md';a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}

export function Source({r,attribution=false}:{r:Requirement,attribution?:boolean}) {
  const {data,go}=useWork()
  const p=data.proposals.find(p=>p.id===r.source||p.req===r.id)
  if(p)return <><Link icon={ExternalLink} onClick={()=>go('ideas',p.id)}>AI 提案 {p.id}</Link>　·　{p.author} 提案{attribution&&' · '+r.author+' 创建需求'}</>
  return <>{r.source==='人工'?'人工提交':r.source||'—'}{attribution&&'　·　'+r.author+' 提出'}</>
}
export function Pool() {
  const {data,user,project,open,id,selected,can,poolFilters:f,setPoolFilters:change,go,setTab,searchIndex,returnLabel,back,notify}=useWork()
  const [exporting,setExporting]=useState(false)
  const all=data.requirements.filter(r=>!r.version&&!r.mergedInto)
  const rows=matched(all,f,searchIndex)
  const other=!rows.length&&f.status&&(f.q?.trim()||f.tag||f.by||f.hot||f.unread)?matched(all,{...f,status:''},searchIndex):[]
  const status=other.length?requirementStatus(other[0]):''
  const poolFilterSummary=[f.q?.trim(),f.tag&&`标签：${f.tag}`,f.by&&`提出人：${f.by}`,f.status,f.hot&&'加急',f.unread&&'未读'].filter(Boolean).join(' · ')
  async function handleExport(){
    if(!project||exporting||!rows.length)return
    setExporting(true)
    try{
      await downloadRequirementsExcel(project.id,{
        source:'pool',
        ids:rows.map(r=>r.id),
        scopeLabel:'需求池',
        filterSummary:poolFilterSummary||undefined,
      })
      notify(`已导出 ${rows.length} 条需求池记录到 Excel`)
    }catch(e){
      notify(e instanceof Error?e.message:'导出 Excel 失败，请稍后重试')
    }finally{setExporting(false)}
  }
  const create=()=>open({kind:'create'})
  if(id&&!selected?.req)return <Unknown onClick={()=>go('board')}/>
  return <main className="workspace"><section className="panel inset"><div className="toolbar">{returnLabel&&<Btn size="sm" onClick={back}>{returnLabel}</Btn>}<Tools kind="pool" f={f} rows={all} change={change}/><span className="grow"/><Btn icon={Download} loading={exporting} disabled={!rows.length} onClick={()=>void handleExport()}>导出 Excel</Btn><Create onClick={create}/></div>
    <Table cols={['编号','需求','来源','状态','操作','提出人','子任务上线','更新']} cls="poolTable" rows={rows.map(r=>{
      function evaluate(){setTab(0);go('pool',r.id)}
      return <tr key={r.id} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea'))return;evaluate()}}><td>{r.id} <Unread n={r.unread}/></td><td className="summaryCol"><button className="textbtn" onClick={evaluate}>{r.title}</button><small>{markdownPlainSummary(r.desc)}</small></td>
        <td>{data.proposals.some(p=>p.id===r.source||p.req===r.id)?'AI 提案':'人工提交'}</td><td><Status s={r.state}/></td><td><div className="row pool-actions">
          {r.state==='已否决'?<Link onClick={evaluate}>查看原因</Link>:permitsDuty(user,'plan','pm')&&<Btn size="sm" onClick={()=>open({kind:'schedule',req:r})}>排期</Btn>}
          <Tool label={'处理 '+r.id} icon={Ellipsis} secondary onClick={evaluate}/></div></td>
        <td><Who name={r.author}/></td><td>{r.tasks.length?'0 / '+r.tasks.length:'暂无子任务'}</td><td>{stamp(r.updated)}</td></tr>
    })} empty={!all.length?<Empty title="暂无未排期需求" detail="可以新建需求，或从提案评审中采纳。" action="新建需求" onClick={can('request')?create:undefined} icon={Inbox}/>:
      status&&f.status?<OtherMatches current={f.status} target={status} count={other.length} show={()=>change({...f,status})} clear={()=>change({})} result=".poolTable .textbtn"/>:
      <Empty onClick={()=>change({})}/>}/>
  </section></main>
}
function useReadiness(draft:Record<string,unknown>,enabled:boolean){
  const {project,user,automationReadiness}=useWork()
  return useQuery({enabled,queryKey:['project',user.id,project?.id,'order-readiness',draft],
    queryFn:({signal})=>automationReadiness(draft,signal),retry:false,staleTime:0,gcTime:0,refetchInterval:30000})
}
function Readiness({query,fallback}:{query:ReturnType<typeof useReadiness>,fallback:string}){
  const files=query.data?.materials
  return <><small role="status">{query.isError||query.isPaused?fallback+'暂时无法核对执行端。':query.data?.detail??'正在核对执行端…'}执行端需保持运行，产品验收仍由真人确认。</small>
    {files&&<small role="status" className={files.warnings.length?'orange':''}>已核对 {files.count} 项材料。{files.warnings.length?
      files.warnings.slice(0,3).join('。')+(files.warnings.length>3?'，另有 '+(files.warnings.length-3)+' 项需核对':'')+'。提交后会等待材料补齐再开工。':
      files.documents.length?'执行端提取文档后会核对全部正文是否超过 1.5 MB。扫描件或加密文件请换成可读文本。':'实际读取由执行端确认。'}</small>}</>
}
function intakeMessage(result:{autonomy?:{intake?:string,materialIssues?:string[]}}){
  const order=result.autonomy
  if(!order)return '请在需求详情核对自主执行状态'
  if(order.materialIssues?.length)return '已提交自主执行，等待补齐需求材料'
  return '已提交自主执行'+(order.intake?'。'+order.intake:'，等待执行端领取')
}
function useAutonomy(enabled:boolean,ends:string[],scope:{version:string,id?:string,desc?:string,criteria?:string[],attachments?:Attachment[]}) {
  const {data,user}=useWork()
  const policy=data.policies?.[0]
  const [selected,setSelected]=useState(false)
  const [choice,choose]=useState('local')
  const [budget,cap]=useState<{limit:string,unit?:string}>({limit:''})
  const invalidBudget=!!budget.limit&&(!policy?.costUnit||policy.costUnit!==budget.unit||!(Number(budget.limit)>0)||!Number.isFinite(Number(budget.limit)))
  const targets=(data.executionTargets??[]).map(target=>({target,value:JSON.stringify(target),
    label:target.repository+' / '+target.source.target+' · '+target.environment+' · '+target.source.base.slice(0,8)}))
  const target=targets.find(t=>t.value===choice)?.target
  const available=enabled&&isAutomationManager(user)&&policy?.mode==='auto'&&!policy.paused
  const stale=available&&selected&&choice!=='local'&&!target
  const readiness=data.executionReadiness
  const roles=(list:string[])=>list.map(role=>({plan:'协调',develop:'开发',verify:'测试'}[role])).join('、')
  const gap=readiness?.missing.length?'尚缺'+roles(readiness.missing)+'授权。':readiness?.independent===false?'还需独立的测试端。':
    readiness?.unseen.length?'近两分钟未联系到'+roles(readiness.unseen)+'端。':''
  const missing=[!scope.desc?.trim()&&'需求说明',!ends.length&&'涉及端',!scope.criteria?.some(c=>c.trim())&&'验收条款'].filter(Boolean)
  const destination={...(target??{repository:'default',environment:'local'}),browser:!!target||ends.some(e=>['前端','移动端','Web'].includes(e))}
  const uploads=selected&&!scope.id?[...new Set([...(scope.attachments??[]).map(a=>a.url),
    ...scope.desc?.match(/\/api\/projects\/[0-9a-f-]{36}\/attachments\/[0-9a-f-]{36}/ig)??[]])]:undefined
  // Keep a previous explicit choice visible when the form or policy changes.
  // Silently submitting an ordinary order would leave the PM expecting a build.
  const unavailable=selected&&!available
  const duplicates=selected?repeatedCriteria(scope.criteria):[]
  const checking=available&&selected&&!stale&&!invalidBudget&&!!scope.version
  const query=useReadiness({id:scope.id,version:scope.version,ends,target:destination,metered:!!budget.limit,uploads},checking)
  const registered=checking&&!query.isError?query.data?.registeredEnds??[]:[]
  const unmatched=registered.length?ends.filter(end=>!registered.includes(end)):[]
  const option=unavailable?<Alert tone="warning" title="当前条件已不支持自主执行">
    {enabled?'请核对自动化权限和项目设置。':'请保留计划版本和未指派状态。'}
    <Link onClick={()=>setSelected(false)}>取消自主执行，按普通需求继续</Link>
  </Alert>:available&&<><Checkbox label="由已授权的 Agent 自主执行至可体验版本" checked={selected} onCheckedChange={v=>setSelected(v===true)}/>
    {selected&&(!!targets.length||stale)&&<Select label="执行仓库与测试环境" value={choice} onValueChange={choose}
      options={[{value:'local',label:'本地试验 · default / local'},...targets.map(({value,label})=>({value,label}))]}/>}
    {stale&&<Alert title="执行目标已更新，请重新选择" tone="warning"/>}
    {selected&&target&&<small>须通过 {target.source.requiredChecks.join('、')} 和非作者审查。此操作只委托测试交付。</small>}
    {selected&&(!!policy.costUnit||invalidBudget)&&<Input type="number" step="any" min="0" label={'整单费用上限（'+(policy.costUnit||'待核对单位')+'，选填）'}
      value={budget.limit} onChange={e=>cap({limit:e.target.value,unit:policy.costUnit})}/>}
    {selected&&invalidBudget&&<small>请核对当前费用单位并填写正数，留空沿用原单轮规则。</small>}
    {selected&&!!budget.limit&&!invalidBudget&&<small>整单限额按原运行逐轮结算。上一轮完成结算后才会继续领取。</small>}
    {!!unmatched.length&&<small className="orange" role="status">当前开发端未登记「{unmatched.join('、')}」。已登记「{registered.join('、')}」。
      {scope.id?'如需更改，请先编辑原需求的涉及端。':'请按实际范围选择涉及端。'}保留原选择会等待匹配的执行端。</small>}
    {selected&&!stale&&!invalidBudget&&(duplicates.length?<small className="orange" role="status">第 {duplicates.join('、')} 条验收内容重复，请{scope.id?'在原需求中':''}区分各项的验收结果。</small>:
      missing.length?<small>自主执行前请先{scope.id?'在原需求中':''}补齐{missing.join('、')}。</small>:
      <Readiness query={query} fallback={gap}/>)}</>
  return {option,registered,stale:unavailable||stale||selected&&(invalidBudget||!!missing.length||!!duplicates.length),selected,payload:available&&selected&&!stale?{autonomy:{...destination,
    ...(budget.limit&&{budget:{limit:Number(budget.limit),unit:budget.unit}})}}:{}}
}
export function Editor({req:r,scenario}:{req?:Requirement,scenario?:Scenario}) {
  const {user,project,version,data,page,close,coordinators,locate,notify,can,show}=useWork()
  const pm=permitsDuty(user,'plan','pm')&&permitsDuty(user,'request','pm')
  const versions=schedulingVersions(data.versions)
  const [initialFields]=useState(()=>({
    title:r?.title??scenario?.criterion.slice(0,256)??'',
    version:pm&&page!=='pool'&&versions.includes(version?.name)?version?.name:'暂不排期',
    owner:'未指派',
    tag:r?.tag||'',
    baseline:r?.baseline||'',
    design:r?.design||'',
  }))
  const {values:v,set,field,choice}=useFields(initialFields)
  const description=useBodyDraft(r?.desc??(scenario?scenarioText(scenario):''),r?.bodyMarks)
  const desc=description.draft.text
  const [urgent,setUrgent]=useState(!!r?.urgent)
  const [selected,setSelected]=useState<string[]>(r?.ends??[])
  const owners=coordinators(selected)
  const invalidOwner=!r&&v.owner!=='未指派'&&!owners.includes(v.owner)
  const [criteriaRows,setCriteriaRows]=useState<string[]>(() => {
    const initial = r?.criteria?.length ? r.criteria : (scenario?.criterion ? [scenario.criterion] : [])
    return initial.length ? [...initial] : ['']
  })
  const [attachments,setAttachments]=useState<Attachment[]>(() => (r?.attachments ?? []).map(a => ({ ...a })))
  const automation=useAutonomy(!r&&pm&&v.version!=='暂不排期'&&v.owner==='未指派',selected,{version:v.version,desc,criteria:criteriaRows,attachments})
  const editOrder=!!r?.executionSummary&&pm&&isAutomationManager(user)
  const directions=useReadiness({orderId:r?.id},editOrder)
  const extraEnds=editOrder?directions.data?.registeredEnds??[]:
    r&&!r.version&&!r.tasks.length&&pm&&isAutomationManager(user)?data.executionEnds??[]:automation.registered
  const requiredEnds=r?.executionSummary?unique(r.tasks.map(t=>t.end)).filter(end=>!selected.includes(end)):[]
  const [uploading,setUploading]=useState(false)
  const [uploadingDesc,setUploadingDesc]=useState(false)
  const [pendingLink,setPendingLink]=useState(false)
  const busyUpload=uploading||uploadingDesc
  const blank={id:'',revision:0}
  const edit=useRevision(r||blank,r?data.requirements.find(x=>x.id===r.id):blank,false,true)
  function prepare(){
    if(!v.title.trim())throw Error('请填写需求标题')
    if(busyUpload)throw Error('图片或附件正在上传，请等待完成后再提交')
    if(pendingLink)throw Error('请先点击「添加外链」或「清空外链」处理未完成的附件')
    const duplicates=r?.executionSummary||automation.selected?repeatedCriteria(criteriaRows):[]
    if(duplicates.length)throw Error('第 '+duplicates.join('、')+' 条验收内容重复，请区分各项的验收结果。')
    const criteria = unique(criteriaRows.map(s => s.trim()))
    const normalizedAttachments = attachments.map(a => ({ name: a.name, url: a.url }))
    const body={title:v.title.trim(),desc,...description.fields,ends:selected,tag:v.tag,criteria,attachments:normalizedAttachments,baseline:v.baseline,design:v.design,...(pm?{urgent}:{})}
    if(r){
      // Send only edited fields so a confirmed retry preserves other concurrent edits.
      const changes=Object.fromEntries(Object.entries(body).filter(([key,value])=>{
        if(key==='bodyMarks'&&description.changed)return true
        const before=key==='attachments'?(r.attachments??[]).map(a=>({name:a.name,url:a.url})):r[key]
        return JSON.stringify(before??(Array.isArray(value)?[]:''))!==JSON.stringify(value)
      }))
      if(!Object.keys(changes).length)throw Error('需求内容没有变化')
      return command('requirement.edit',{...edit.ref,...changes},()=>{close();notify('已更新 '+r.id)})
    }
    return command('requirement.create',{...body,...automation.payload,...(scenario&&{sourceScenario:scenario.id}),version:v.version==='暂不排期'?'':v.version,owner:v.owner==='未指派'?'':v.owner},created=>{
      locate(created);notify(created.id+(automation.selected?' '+intakeMessage(created):created.version?' 已排期':' 已加入需求池'))
    })
  }
  const urgentToggle=<Checkbox label="标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
  const outdated=!r&&v.version!=='暂不排期'&&!versions.includes(v.version)
  const dirty=description.changed||automation.selected||busyUpload||pendingLink||Object.entries(initialFields).some(([key,value])=>v[key]!==value)||urgent!==!!r?.urgent||
    JSON.stringify([selected,criteriaRows.filter(Boolean),attachments])!==JSON.stringify([r?.ends??[],r?.criteria??(scenario?[scenario.criterion]:[]),r?.attachments??[]])
  return <Sheet title={r?'编辑需求':'新建需求'} close={close} dirty={dirty} label={busyUpload?'上传中…':r?'保存修改':'创建需求'} disabled={edit.changed||outdated||busyUpload||invalidOwner||automation.stale||description.invalid||!!requiredEnds.length} prepare={prepare}>
    <div className="work-optional work-req-form work-req-doc">
      {edit.notice}
      {scenario&&<small>沿用 {scenario.req} · {scenario.build} 的操作场景</small>}
      <div className="work-req-doc-head">
        <div className="work-req-title-row">
          {r&&<span className="pill gray">{r.id}</span>}
          <input
            type="text"
            className="work-req-title-input"
            aria-label="需求标题"
            required
            maxLength={256}
            placeholder="输入需求标题"
            value={v.title||''}
            onChange={e=>set('title',e.target.value)}
          />
          <Who name={r?.author||user.name}/>
        </div>
        {!r&&similar(v.title,data.requirements.filter(x=>!x.mergedInto)).map(x=><small key={x.id} className="work-req-similar">可能已有能力 · <Link onClick={()=>show(x)}>{x.id} · {x.title} · {requirementStatus(x)}</Link></small>)}
        <div className="work-req-meta-strip">
          {!r&&pm&&<div className="work-req-meta-pick">{choice('version','计划版本',['暂不排期',...versions])}</div>}
          {!r&&pm&&<div className="work-req-meta-pick">{choice('owner','负责人',['未指派',...owners])}</div>}
          <div className="work-req-meta-pick">{choice('tag','标签',[...tags,...data.requirements.map(x=>x.tag)],'选择标签（可选）')}</div>
          <div className="work-req-meta-ends"><Checks label="涉及端" items={unique([...ends,...extraEnds,...(r?.ends??[]),...selected]).map(id=>({id,label:id}))} value={selected} onChange={setSelected}/></div>
          {pm && <div className="work-req-meta-urgent">{urgentToggle}</div>}
          {!r&&!pm&&<small className="muted">新需求将进入需求池，等待产品负责人评估。</small>}
        </div>
        {automation.option}
        {!!requiredEnds.length&&<small className="orange" role="status">已有子任务使用「{requiredEnds.join('、')}」，请保留对应的涉及端。</small>}
        {invalidOwner&&<Alert tone="warning" title="请重新选择负责人">成员或授权范围已变化，多端需求需选择真人成员或可拆分任务的 Agent。</Alert>}
        {outdated&&<Alert title="计划版本已停止接收需求，请重新选择" tone="warning"/>}
      </div>

      <BodyEditor body={description} scope={{kind:'requirement',id:r?.id,ends:selected,
        version:r?.version??(v.version==='暂不排期'?'':v.version),owner:r?.owner??(v.owner==='未指派'?'':v.owner)}}
        projectId={project?.id ?? ''}
        placeholder="输入需求正文，@ 提醒成员，# 引用需求、Bug 或子任务，支持 Markdown 和粘贴图片…"
        onUploadingChange={setUploadingDesc}
      />

      <div className="work-req-extras-grid">
        <CriteriaEditor rows={criteriaRows} onChange={setCriteriaRows}/>
        <div className="work-req-extras-col">
          <div className="work-req-section">
            <div className="work-req-section-head">
              <div className="row"><b>设计稿与基线</b><small>可选 · 用于交付预览和变更对照</small></div>
            </div>
            <div className="pair">
              {field('design','设计稿','https://','url')}
              {field('baseline','线上基线','https://','url')}
            </div>
          </div>

          {project && <AttachmentEditor
            projectId={project.id}
            items={attachments}
            onChange={setAttachments}
            onUploadingChange={setUploading}
            onPendingLinkChange={setPendingLink}
          />}
        </div>
      </div>

      {r?.guide&&<small>修改标题含义、说明、涉及端、验收条款或设计基线会归档原场景示例。</small>}
      {r?.tasks.length?<small>实质范围变化会撤回验收，标题末尾的句号不影响验证。</small>:null}
    </div>
  </Sheet>
}
export function RequirementDialog({panel}:{panel:Extract<Panel,{kind:'evaluate'|'reject'|'restore'|'schedule'|'unschedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview'}>}) {
  const {user,data,version,waitOwners,can,coordinators,close,open,go,show,locate,act,notify,tab,setTab,page}=useWork()
  const {kind,req:r}=panel
  const versions=schedulingVersions(data.versions)
  const live=data.requirements.find(x=>x.id===r.id)
  useRequirementNotices(kind==='evaluate'?(live??r):undefined,kind==='evaluate'&&tab===0)
  const now=useExpiry([kind==='accept'?(live??r).executionSummary?.expiresAt:undefined])
  const hasPrototype=kind==='evaluate'&&!!live&&!!(live.prototypes?.length||live.prototypeTitle||live.prototypeBody||live.prototypeRules?.length||live.prototypeCopy?.length||
    (permitsDuty(user,'request','pm')&&adoptedDraft(live,data.proposals)))
  const sections=(hasPrototype?[0,3,1,2]:[0,1,2]).filter(section=>section!==1||!(live??r).mergedInto)
  const evaluationTab=Math.max(0,sections.indexOf(tab))
  const evaluationPanel=useTabPanel(evaluationTab)
  const rev=useRevision(r,live,kind==='claim')
  const pm=permitsDuty(user,'plan','pm')
  const [testDate,setTestDate]=useState<string>()
  const [quickHours,setQuickHours]=useState(false)
  const [moveHours,setMoveHours]=useState('')
  const [moveHoursError,setMoveHoursError]=useState('')
  const [moveDone,setMoveDone]=useState(false)
  const planned=testDate??rev.base.expectedTestDate??''
  const release=stamp(data.versions.find(v=>v.name===rev.base.version)?.date,true).slice(0,10)
  const [urgent,setUrgent]=useState(r.urgent)
  const authorId=requirementAuthorId(r)
  const canNotify=data.members.some(m=>m.kind==='human'&&!m.example&&m.id===authorId)
  const {field,choice,values:v}=useFields({version:(versions.includes(r.version)?r.version:versions.includes(version?.name)?version?.name:versions[0])||'',owner:r.owner||'未指派',stage:panel.stage||r.hold?.from||(moveStages(user,r).includes('受阻')?'受阻':'待测试'),responsible:'默认责任人'})
  const claimEstimate=useClaimEstimate({id:r.id,title:r.title,ends:r.ends},kind==='claim')
  const movingToTest=kind==='move'&&!rev.base.hold&&rev.base.stage==='联调中'&&v.stage==='待测试'
  const finish=useCompletion()
  const finishOwner=movingToTest&&rev.base.owner===user.name&&!!rev.base.claimedAt&&!rev.base.completedAt&&rev.base.tasks.every(task=>!task.direct)
  const moveInlineHours=useInlineHours(moveHours,setMoveHours,{targetKind:'requirement',targetId:r.id,reqId:r.id,optionalOnly:!finishOwner,disabled:!movingToTest,completedAt:finishOwner?finish.completedAt:undefined})
  const targetVersion=v.version===r.version?rev.base.version:v.version
  const automation=useAutonomy(!r.version&&!r.tasks.length&&pm&&v.owner==='未指派',r.ends,{id:r.id,version:targetVersion,desc:r.desc,criteria:r.criteria})
  const head=<Reference item={rev.base}><Status s={requirementStatus(rev.base)}/></Reference>
  const common={close,disabled:rev.changed}
  const run=async (command:string,payload:object={},message='')=>{
    const result=await act('requirement.'+command,{...rev.ref,...payload})
    if((command==='schedule'||command==='unschedule')&&page!=='mine')locate(result)
    else close()
    if(command==='schedule'&&automation.selected)notify(result.id+' '+intakeMessage(result))
    else notify(command==='reject'&&result.rejections?.at(-1)?.recipientId?'已保留否决原因并通知提出人':message||result.id+' · '+requirementStatus(result))
  }
  switch(kind){
    case 'evaluate': {
      const row=live||r, rejected=row.state==='已否决'
      const target=row.mergedInto&&data.requirements.find(x=>x.id===row.mergedInto)
      const decide=can('decide')&&permitsDuty(user,'decide','pm')
      const actionable=!row.mergedInto&&(rejected?decide:pm)
      return <Sheet title={row.mergedInto?'原需求记录':'需求评估'} wide close={close} label={actionable?rejected?'恢复评估':'排期与加急':undefined}
        submit={actionable?()=>rejected?run('restore'):open({kind:'schedule',req:row}):undefined} disabled={!live||rejected&&rev.changed}
        other={!row.mergedInto&&<>{decide&&!rejected&&<Btn variant="danger" onClick={()=>open({kind:'reject',req:row})}>否决</Btn>}{can('request')&&(permitsDuty(user,'request','pm')||!rejected&&ownsRequirement(user,row))&&<Tool label="编辑需求" icon={Pencil} onClick={()=>open({kind:'edit',req:row})}/>}</>}>
        <div className="work-optional work-evaluate">
          <div className="work-evaluate-head">
            <div className="row wrap work-evaluate-top">
              <b>{row.id}</b>
              <Status s={row.state}/>
              {target&&<Link onClick={()=>show(target)}>查看合并后的需求 {target.id}</Link>}
              {!!row.mergedFrom?.length&&<Link onClick={()=>setTab(2)}>查看合并来源</Link>}
              {row.urgent&&<Urgent/>}
              <span className="grow"/>
              <Who name={row.author}/>
              {!row.mergedInto&&canWh(user,'wh_summary')&&user.workHours?.planning&&<Link icon={History} onClick={()=>go('wh-estimate',row.id)}>历史估时参考</Link>}
              {!row.mergedInto&&canWh(user,'wh_log')&&<Link icon={Clock3} onClick={()=>setQuickHours(true)}>登记工时</Link>}
            </div>
            <QuickHoursModal target={quickHours?{targetKind:'requirement',targetId:row.id,title:row.title,reqId:row.id,defaultKind:'需求分析'}:null} close={()=>setQuickHours(false)}/>
            <div className="row wrap work-evaluate-title-row">
              <h2 className="work-evaluate-title">{row.title}</h2>
              <Strip labels={sections.map(section=>['需求详情','讨论','记录','原型与规则'][section])} counts={sections.map(section=>section===1?row.comments.length:undefined)} active={evaluationTab} onChange={index=>setTab(sections[index])} panelId={evaluationPanel.id}/>
            </div>
          </div>
          <div {...evaluationPanel} className="work-evaluate-panel">
            {tab===1&&!row.mergedInto?<Discussion r={row}/>:tab===2?<HistoryView r={row}/>:tab===3&&hasPrototype?<PrototypeView key={row.id} r={row}/>:
            <article className="prose work-evaluate-prose">
              {rejected&&<Alert title="否决原因" tone="warning">{row.reason||'未记录否决原因'}</Alert>}
              {!rejected&&row.reason&&<Alert title="已恢复评估 · 上次否决原因" tone="info">{row.reason}</Alert>}
              <div className="work-detail-meta">
                <div className="row wrap work-detail-meta-row">
                  <span>来源：<Source r={row} attribution/></span>
                  <span>更新时间：{stamp(row.updated,true)}</span>
                  {row.design&&<span>设计稿：<External url={row.design}>查看原页</External></span>}
                  {row.baseline&&<span>线上基线：<External url={row.baseline}>查看原页</External></span>}
                </div>
                <div className="row wrap work-detail-meta-row">
                  <span><b>涉及范围</b>　{row.ends.join('、')||'等待确认'}{row.tag?`　·　${row.tag}`:''}</span>
                  {!row.mergedInto&&<EstimateField key={'eval-est-'+row.id} req={{id:row.id,title:row.title,ends:row.ends}}/>}
                  {row.owner&&<span><b>意向负责人</b>　<Who name={row.owner}/></span>}
                  {row.tasks.length>0&&<span><b>关联子任务</b>　{row.tasks.length} 项</span>}
                </div>
              </div>
              {row.desc?<WorkBody text={row.desc} marks={row.bodyMarks} id={row.id}/>:<p className="noteText">暂无说明</p>}
              <div className="row tags wrap work-detail-files">
                {!row.mergedInto&&<Btn icon={ArrowDownToLine} className="filebtn" title="根据当前需求与验收条款导出 Markdown 验收清单" onClick={()=>downloadChecklist(row)}>导出验收清单</Btn>}
                {row.attachments?.map((a,i)=><AttachmentLink key={a.id??a.url+'-'+i} attachment={a}/>)}
              </div>
              <h2>验收条款</h2>
              {row.criteria?.length?<ul>{row.criteria.map((c,i)=><li key={c}><WorkBody plain text={c} id={row.id} part={'criterion/'+i}/></li>)}</ul>:<p className="noteText">尚未单独列出验收条款。</p>}
              {!!row.tasks.length&&<><h3>子任务</h3><Table cls="rules" scrollLabel="子任务" cols={['子任务','方向','状态']} rows={row.tasks.map(t=><tr key={t.id}><td>{t.id} · {t.title}</td><td>{t.end||'通用'}</td><td>{t.state}</td></tr>)}/></>}
              {(row.rejections?.length??0)>1&&<Section title={<>全部否决记录 · {row.rejections?.length}</>}>{row.rejections?.toReversed().map(n=><p key={n.revision} className="noteText">{n.by} · {stamp(n.time,true)} · {n.reason}</p>)}</Section>}
            </article>}
          </div>
          {rejected&&rev.notice}
        </div>
      </Sheet>
    }
    case 'reject':return <Sheet title="否决与原因" {...common} label="确认否决" danger submit={()=>run('reject',{reason:v.reason},'已保留否决原因')}>{rev.notice}{head}{field('reason','原因','说明当前判断和后续建议','area',true)}<Alert title={canNotify?'将通知提出人':'提出人无可用项目账号'} tone="warning">原需求仍可查阅，后续可以恢复评估。{!canNotify&&'本次仅保留记录。'}</Alert></Sheet>
    case 'schedule':{
      const unschedulable=pm&&canUnschedule(rev.base,data.runs)
      return <Sheet title="排期与加急" {...common} disabled={automation.stale||rev.changed||!!versions.length&&!versions.includes(targetVersion)} label={versions.length?'确认排期':'前往版本管理'}
        other={unschedulable&&<Btn variant="ghost" onClick={()=>open({kind:'unschedule',req:rev.base})}>撤回需求池</Btn>}
        submit={()=>versions.length?run('schedule',{...automation.payload,version:targetVersion,owner:v.owner===(r.owner||'未指派')?undefined:v.owner==='未指派'?'':v.owner,urgent:urgent===r.urgent?undefined:urgent},r.id+' 已安排到 '+targetVersion):go('versions')}>
      {rev.notice}{head}{versions.length?<>{choice('version','目标版本',versions)}{choice('owner','负责人',['未指派',r.owner,...coordinators(r.ends,r.tasks)])}<Checkbox label="在看板优先标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
        {automation.option}
        {versions.includes(targetVersion)?<Fact label="计划发布">{stamp(data.versions.find(x=>x.name===targetVersion)?.date,true)}</Fact>:<Alert title="目标版本已停止接收需求，请重新选择" tone="warning"/>}
        {r.version&&v.version!==r.version&&(unschedulable
          ?<Alert title="改期后保持待领取" tone="info">需求尚未开始领取，调整版本后会在目标版本中继续保持待领取状态。</Alert>
          :<Alert title="改期需重新核对交付" tone="warning">已有 {r.tasks.length} 个任务，{blockers(r,data.bugs).length} 项阻塞。改期后原验收失效。</Alert>)}
      </>:<Alert title="暂无可排期版本">请先在版本管理中新建版本。</Alert>}
    </Sheet>
    }
    case 'unschedule':{
      const allowed=pm&&canUnschedule(rev.base,data.runs)
      return <Sheet title="撤回需求池" {...common} disabled={rev.changed||!allowed} label="确认撤回" submit={()=>run('unschedule',{},r.id+' 已撤回需求池')}>
        {rev.notice}{head}
        {allowed
          ?<Alert title={'将从版本 ' + rev.base.version + ' 撤回需求池'} tone="warning">撤回后需求回到「待评估」，原版本、预指派负责人与加急标记会清除；需求正文、讨论、附件和历史记录均保留。</Alert>
          :<Alert title="当前不可撤回需求池" tone="warning">需求已开始领取、存在已领取子任务或已有执行记录，不能直接撤回需求池。</Alert>}
      </Sheet>
    }
    case 'claim':return <Sheet title="领取需求" {...common} label="确认领取" submit={async()=>{
      const estErr=claimEstimate.validate()
      if(estErr)throw new Error(estErr)
      await act('requirement.claim',{...rev.ref,...claimEstimate.payload,...(testDate===undefined?{}:{expectedTestDate:testDate})})
      close()
      notify('已领取 '+r.id)
    }}>{rev.notice}{head}
      <Fact label="版本与范围">{r.version} · {r.ends.length?r.ends.join('、'):'待确认'}</Fact>
      {r.author&&<Fact label="发起人"><Who name={r.author}/></Fact>}
      {r.desc&&<div className="work-claim-box"><h4>需求说明</h4><WorkBody text={r.desc} marks={r.bodyMarks} id={r.id} compact preview/></div>}
      {!!r.criteria?.length&&<div className="work-claim-box"><h4>验收条款</h4><ul>{r.criteria.map(item=><li key={item}>{item}</li>)}</ul></div>}
      <div className="row wrap work-task-actions"><Btn size="sm" icon={ExternalLink} onClick={()=>show(r)}>查看完整详情</Btn></div>
      <div>预计提测日（选填）<TestDateChoices value={planned} choose={setTestDate}/>
        {planned&&release!=='—'&&planned>release.replaceAll('/','-')&&<small className="orange">晚于计划发版日 {release}</small>}</div>
      {claimEstimate.fields()}
      <small>领取后可直接交付，也可以添加子任务请同事协作。</small></Sheet>
    case 'move':{
      const restoring=!!rev.base.hold, rollback=rev.base.stage==='已验收'
      const stages=moveStages(user,rev.base)
      const needsOwner=!restoring&&waiting.includes(v.stage)
      const owner=needsOwner&&v.responsible!=='默认责任人'?v.responsible:undefined
      const lostOwner=!!owner&&!waitOwners.includes(owner)
      return <Sheet title={restoring?'解除等待':rollback?'撤回验收':'调整阶段'} {...common} disabled={!moveDone&&(rev.changed||!stages.includes(v.stage)||lostOwner)} label={moveDone?'重试登记工时':restoring?'确认恢复':'确认调整'} submit={async()=>{
        if(movingToTest){
          const preErr=moveInlineHours.validateBeforeParent()
          if(preErr)throw new Error(preErr)
        }
        if(!moveDone){
          await act('requirement.move',{...rev.ref,stage:v.stage,reason:v.reason,owner,...(finishOwner?{finishDevelopment:true,completedAt:finish.completedAt}:{})})
          if(movingToTest&&moveHours.trim())setMoveDone(true)
          else{close();notify(r.id+' · '+v.stage);return}
        }
        try{
          const h=await moveInlineHours.submitHours({targetKind:'requirement',targetId:r.id,workKind:finishOwner?'需求开发':'联调测试',note:v.reason?.trim()||r.title})
          close();notify(r.id+' · 待测试'+(h.skipped?'':'（已登记 '+h.personDays+' 人天）'))
        }catch(e:any){setMoveHoursError(e.message)}
      }}>
        {!moveDone&&<>{rev.notice}{head}{restoring&&<Alert title={'等待 '+rev.base.hold.owner} tone="warning">{rev.base.hold.reason}</Alert>}{choice('stage','目标阶段',stages)}
        {needsOwner&&choice('responsible','责任人',['默认责任人',...waitOwners])}
        {lostOwner&&<Alert title="原责任人已无法解除等待，请重新选择" tone="warning"/>}
        {field('reason',restoring?'处理结果':'变更原因','说明原因和下一步','area',needsOwner||rollback)}</>}
        {finishOwner&&!moveDone&&finish.field}
        {movingToTest&&moveInlineHours.fields(moveHoursError)}
      </Sheet>
    }
    case 'accept':{
      const row=live??r
      const blocks=blockers(row,data.bugs)
      const pending=data.decisions.filter(d=>d.req===r.id&&d.state==='待决策')
      const ready=acceptanceStep(row,!!blocks.length,!!pending.length,now)==='产品验收'
      const summary=row.executionSummary
      const providerStamp=r.executionSummary?.providerStamp
      const reviewRun=r.executionSummary?.reviewRun
      const stampChanged=providerStamp!==summary?.providerStamp||r.executionSummary?.manifest!==summary?.manifest||r.executionSummary?.build!==summary?.build||reviewRun!==summary?.reviewRun
      const candidateGap=summary&&!summary.verified?executionState(row,now):previewExpired(summary,now)?'预览已失效，请等待可体验版本后再验收':''
      const hasPreview=!!(row.design||row.baseline||summary?.preview||row.tasks.some(t=>t.rounds?.length))
      return <Sheet title="产品验收" {...common} label="确认验收" disabled={!ready||rev.changed||stampChanged||row.signingConflict}
        other={hasPreview&&<Btn variant="ghost" onClick={()=>open({kind:'preview',req:row})}>预览交付</Btn>} submit={()=>run('accept',{evidence:v.evidence,...(providerStamp&&{providerStamp}),...(reviewRun&&{reviewRun})})}>
        {rev.notice}{head}
        {row.signingConflict&&<Alert tone="warning" title="你参与了本需求的开发或修复，请由其他产品负责人验收"/>}
        {stampChanged&&!rev.changed&&<Alert tone="warning" title="候选版本或受测环境已变化，请重新查看候选"/>}
        {summary&&<Fact label="组合候选">
          {summary.build?`${summary.build} · 回归 ${summary.checks??0}/${row.criteria?.length??0} · 修复 ${summary.repairs??0} 项`:summary.state}
          {summary.evidence&&<p className="noteText">{summary.evidence}</p>}
          {summary.risk&&<small>遗留风险　{summary.risk}</small>}
          <DeliveryEvidence summary={summary}/>
        </Fact>}
        {row.tasks.map(t=>{
          const round=t.rounds?.at(-1),gap=evidenceGap(t,row.scopeRevision??1,row)
          return <Fact key={t.id} label={t.id}>{t.title} · {t.state} · {t.build||'无构建'} · {round?.tester||'待验证'}
            {gap&&gap!==t.state&&<small className="orange">{gap}</small>}
            <Link onClick={()=>open({kind:'task',req:row,task:t})}>{t.pendingImpact?'人工复核影响':'查看任务与验证记录'}</Link>
            {round?.verdict&&<small>第 {round.round} 轮 · {round.verdict}</small>}
          </Fact>
        })}
        {!ready&&<Alert tone="warning" title="验收条件未满足">完成 {completed(row)} / {row.tasks.length}，未结阻塞 {blocks.length}，待决定 {pending.length}。{[candidateGap,row.hold?.reason].filter(Boolean).join(' · ')}</Alert>}
        {pending.map(decision=><Link key={decision.id} onClick={()=>open({kind:'resolve',req:row,decision})}>{decision.id} · {decision.title}</Link>)}
        {blocks.map(b=><Link key={b.id} onClick={()=>go('bugs',b.id)}>{b.id} · {b.title}</Link>)}{field('evidence','验收说明','核对的条款与证据','area')}
      </Sheet>
    }
    default:return null
  }
}
