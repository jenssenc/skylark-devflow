import {permitsDuty} from '../roles'
import {Section} from './Section'
import {useState} from 'react'
import {command} from '../client'
import {ArrowDownToLine, Clock3, Ellipsis, History, Inbox, Pencil, ExternalLink} from 'lucide-react'
import {Alert,Checkbox} from '../ui'
import {Btn, Checks, Create, Empty, AttachmentLink, External, Fact, Link, Reference, Sheet, Status, Strip, Table, Tool, Tools, Unknown, Unread, Urgent, Who, useFields, useTabPanel} from './controls'
import {useWork, type Panel} from './context'
import {canWh} from '../wh/api'
import {acceptanceStep, blockers, completed, ends, matched, moveStages, ownsRequirement, requirementAuthorId, requirementStatus, schedulingVersions, stamp, tags, unique, waiting, type Attachment, type Requirement} from './model'
import {AttachmentEditor, CriteriaEditor} from './RequirementAttachments'
import {RequirementMarkdown, RequirementMarkdownEditor, markdownPlainSummary} from './RequirementMarkdown'
import {checklist} from './guide'
import {evidenceGap} from './relations'
import {useRevision} from './revision'
import {scenarioText,type Scenario} from './scenario-data'
import {similar} from './reuse'
import {Discussion, HistoryView} from './discussion'
import {TestDateChoices} from '../wh/TestDateField'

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
  const {data,user,open,id,selected,can,poolFilters:f,setPoolFilters:change,go,setTab,searchIndex,returnLabel,back}=useWork()
  const all=data.requirements.filter(r=>!r.version)
  const rows=matched(all,f,searchIndex)
  const create=()=>open({kind:'create'})
  if(id&&!selected?.req)return <Unknown onClick={()=>go('board')}/>
  return <main className="workspace"><section className="panel inset"><div className="toolbar">{returnLabel&&<Btn size="sm" onClick={back}>{returnLabel}</Btn>}<Tools kind="pool" f={f} rows={all} change={change}/><span className="grow"/><Create onClick={create}/></div>
    <Table cols={['编号','需求','来源','状态','操作','提出人','子任务上线','更新']} cls="poolTable" rows={rows.map(r=>{
      function evaluate(){setTab(0);go('pool',r.id)}
      return <tr key={r.id}><td>{r.id} <Unread n={r.unread}/></td><td className="summaryCol"><button className="textbtn" onClick={evaluate}>{r.title}</button><small>{markdownPlainSummary(r.desc)}</small></td>
        <td>{data.proposals.some(p=>p.id===r.source||p.req===r.id)?'AI 提案':'人工提交'}</td><td><Status s={r.state}/></td><td><div className="row pool-actions">
          {r.state==='已否决'?<Link onClick={evaluate}>查看原因</Link>:permitsDuty(user,'plan','pm')&&<Btn size="sm" onClick={()=>open({kind:'schedule',req:r})}>排期</Btn>}
          <Tool label={'处理 '+r.id} icon={Ellipsis} secondary onClick={evaluate}/></div></td>
        <td><Who name={r.author}/></td><td>{r.tasks.length?'0 / '+r.tasks.length:'暂无子任务'}</td><td>{stamp(r.updated)}</td></tr>
    })} empty={all.length?<Empty onClick={()=>change({})}/>:<Empty title="暂无未排期需求" detail="可以新建需求，或从提案评审中采纳。" action="新建需求" onClick={can('request')?create:undefined} icon={Inbox}/>}/>
  </section></main>
}
function useAutonomy(enabled:boolean,ends:string[]) {
  const {data}=useWork()
  const policy=data.policies?.[0]
  const [selected,setSelected]=useState(false)
  const available=enabled&&policy?.mode==='auto'&&!policy.paused
  const readiness=data.executionReadiness
  const roles=(list:string[])=>list.map(role=>({plan:'协调',develop:'开发',verify:'测试'}[role])).join('、')
  const gap=readiness?.missing.length?'尚缺'+roles(readiness.missing)+'授权。':readiness?.independent===false?'还需独立的测试端。':
    readiness?.unseen.length?'近两分钟未联系到'+roles(readiness.unseen)+'端。':''
  const option=available&&<><Checkbox label="由已授权的 Agent 自主执行至可体验版本" checked={selected} onCheckedChange={v=>setSelected(v===true)}/>
    {selected&&<small>{gap}执行端需保持运行。没有匹配端时将等待，产品验收仍由真人确认。</small>}</>
  return {option,selected:available&&selected,payload:available&&selected?{autonomy:{repository:'default',environment:'local',browser:ends.some(e=>['前端','移动端','Web'].includes(e))}}:{}}
}
export function Editor({req:r,scenario}:{req?:Requirement,scenario?:Scenario}) {
  const {user,project,version,data,page,close,coordinators,locate,notify,can,show}=useWork()
  const pm=permitsDuty(user,'plan','pm')&&permitsDuty(user,'request','pm')
  const versions=schedulingVersions(data.versions)
  const [initialFields]=useState(()=>({
    title:r?.title??scenario?.criterion.slice(0,256)??'',
    desc:r?.desc??(scenario?scenarioText(scenario):''),
    version:pm&&page!=='pool'&&versions.includes(version?.name)?version?.name:'暂不排期',
    owner:'未指派',
    tag:r?.tag||'',
    baseline:r?.baseline||'',
    design:r?.design||'',
  }))
  const {values:v,set,field,choice}=useFields(initialFields)
  const [urgent,setUrgent]=useState(!!r?.urgent)
  const [selected,setSelected]=useState<string[]>(r?.ends??[])
  const owners=coordinators(selected)
  const automation=useAutonomy(!r&&pm&&v.version!=='暂不排期'&&v.owner==='未指派',selected)
  const invalidOwner=!r&&v.owner!=='未指派'&&!owners.includes(v.owner)
  const [criteriaRows,setCriteriaRows]=useState<string[]>(() => {
    const initial = r?.criteria?.length ? r.criteria : (scenario?.criterion ? [scenario.criterion] : [])
    return initial.length ? [...initial] : ['']
  })
  const [attachments,setAttachments]=useState<Attachment[]>(() => (r?.attachments ?? []).map(a => ({ ...a })))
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
    const criteria = unique(criteriaRows.map(s => s.trim()))
    const normalizedAttachments = attachments.map(a => ({ name: a.name, url: a.url }))
    const body={title:v.title.trim(),desc:v.desc,ends:selected,tag:v.tag,criteria,attachments:normalizedAttachments,baseline:v.baseline,design:v.design,...(pm?{urgent}:{})}
    if(r){
      // Send only edited fields so a confirmed retry preserves other concurrent edits.
      const changes=Object.fromEntries(Object.entries(body).filter(([key,value])=>{
        const before=key==='attachments'?(r.attachments??[]).map(a=>({name:a.name,url:a.url})):r[key]
        return JSON.stringify(before??(Array.isArray(value)?[]:''))!==JSON.stringify(value)
      }))
      if(!Object.keys(changes).length)throw Error('需求内容没有变化')
      return command('requirement.edit',{...edit.ref,...changes},()=>{close();notify('已更新 '+r.id)})
    }
    return command('requirement.create',{...body,...automation.payload,...(scenario&&{sourceScenario:scenario.id}),version:v.version==='暂不排期'?'':v.version,owner:v.owner==='未指派'?'':v.owner},created=>{
      locate(created);notify(created.id+(created.version?' 已排期':' 已加入需求池'))
    })
  }
  const urgentToggle=<Checkbox label="标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
  const outdated=!r&&v.version!=='暂不排期'&&!versions.includes(v.version)
  const dirty=automation.selected||busyUpload||pendingLink||Object.entries(initialFields).some(([key,value])=>v[key]!==value)||urgent!==!!r?.urgent||
    JSON.stringify([selected,criteriaRows.filter(Boolean),attachments])!==JSON.stringify([r?.ends??[],r?.criteria??(scenario?[scenario.criterion]:[]),r?.attachments??[]])
  return <Sheet title={r?'编辑需求':'新建需求'} close={close} dirty={dirty} label={busyUpload?'上传中…':r?'保存修改':'创建需求'} disabled={edit.changed||outdated||busyUpload||invalidOwner} prepare={prepare}>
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
        {!r&&similar(v.title,data.requirements).map(x=><small key={x.id} className="work-req-similar">可能已有能力 · <Link onClick={()=>show(x)}>{x.id} · {x.title} · {requirementStatus(x)}</Link></small>)}
        <div className="work-req-meta-strip">
          {!r&&pm&&<div className="work-req-meta-pick">{choice('version','计划版本',['暂不排期',...versions])}</div>}
          {!r&&pm&&<div className="work-req-meta-pick">{choice('owner','负责人',['未指派',...owners])}</div>}
          <div className="work-req-meta-pick">{choice('tag','标签',[...tags,...data.requirements.map(x=>x.tag)],'选择标签（可选）')}</div>
          <div className="work-req-meta-ends"><Checks label="涉及端" items={unique([...ends,...selected]).map(id=>({id,label:id}))} value={selected} onChange={setSelected}/></div>
          {pm && <div className="work-req-meta-urgent">{urgentToggle}</div>}
          {!r&&!pm&&<small className="muted">新需求将进入需求池，等待产品负责人评估。</small>}
        </div>
        {automation.option}
        {invalidOwner&&<Alert tone="warning" title="请重新选择负责人">成员或授权范围已变化，多端需求需选择真人成员或可拆分任务的 Agent。</Alert>}
        {outdated&&<Alert title="计划版本已停止接收需求，请重新选择" tone="warning"/>}
      </div>

      <RequirementMarkdownEditor
        projectId={project?.id ?? ''}
        value={v.desc}
        onChange={next=>set('desc',next)}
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
export function RequirementDialog({panel}:{panel:Extract<Panel,{kind:'evaluate'|'reject'|'restore'|'schedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview'}>}) {
  const {user,project,data,version,waitOwners,can,coordinators,close,open,go,locate,act,notify,tab,setTab,page}=useWork()
  const {kind,req:r}=panel
  const evaluationTab=tab===1?1:tab===2?2:0
  const evaluationPanel=useTabPanel(evaluationTab)
  const versions=schedulingVersions(data.versions)
  const live=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(r,live,kind==='claim')
  const pm=permitsDuty(user,'plan','pm')
  const [testDate,setTestDate]=useState<string>()
  const planned=testDate??rev.base.expectedTestDate??''
  const release=stamp(data.versions.find(v=>v.name===rev.base.version)?.date,true).slice(0,10)
  const [urgent,setUrgent]=useState(r.urgent)
  const authorId=requirementAuthorId(r)
  const canNotify=data.members.some(m=>m.kind==='human'&&!m.example&&m.id===authorId)
  const {field,choice,values:v}=useFields({version:(versions.includes(r.version)?r.version:versions.includes(version?.name)?version?.name:versions[0])||'',owner:r.owner||'未指派',stage:panel.stage||r.hold?.from||(moveStages(user,r).includes('受阻')?'受阻':'待测试'),responsible:'默认责任人'})
  const automation=useAutonomy(!r.version&&pm&&v.owner==='未指派',r.ends)
  const targetVersion=v.version===r.version?rev.base.version:v.version
  const head=<Reference item={rev.base}><Status s={requirementStatus(rev.base)}/></Reference>
  const common={close,disabled:rev.changed}
  const run=async (command:string,payload:object={},message='')=>{
    const result=await act('requirement.'+command,{...rev.ref,...payload})
    if(command==='schedule'&&page!=='mine')locate(result)
    else close()
    notify(command==='reject'&&result.rejections?.at(-1)?.recipientId?'已保留否决原因并通知提出人':message||result.id+' · '+requirementStatus(result))
  }
  switch(kind){
    case 'evaluate': {
      const row=live||r, rejected=row.state==='已否决'
      const decide=can('decide')&&permitsDuty(user,'decide','pm')
      const actionable=rejected?decide:pm
      return <Sheet title="需求评估" wide close={close} label={actionable?rejected?'恢复评估':'排期与加急':undefined}
        submit={actionable?()=>rejected?run('restore'):open({kind:'schedule',req:row}):undefined} disabled={!live||rejected&&rev.changed}
        other={<>{decide&&!rejected&&<Btn variant="danger" onClick={()=>open({kind:'reject',req:row})}>否决</Btn>}{can('request')&&(permitsDuty(user,'request','pm')||!rejected&&ownsRequirement(user,row))&&<Tool label="编辑需求" icon={Pencil} onClick={()=>open({kind:'edit',req:row})}/>}</>}>
        <div className="work-optional work-evaluate">
          <div className="work-evaluate-head">
            <div className="row wrap work-evaluate-top">
              <b>{row.id}</b>
              <Status s={row.state}/>
              {row.urgent&&<Urgent/>}
              <span className="grow"/>
              <Who name={row.author}/>
              {canWh(user,'wh_summary')&&<Link icon={History} onClick={()=>go('wh-estimate',row.id)}>历史估时参考</Link>}
              {canWh(user,'wh_log')&&<Link icon={Clock3} onClick={()=>go('wh-entry','requirement:'+row.id)}>登记工时</Link>}
            </div>
            <div className="row wrap work-evaluate-title-row">
              <h2 className="work-evaluate-title">{row.title}</h2>
              <Strip labels={['需求详情','讨论','记录']} counts={[undefined,row.comments.length]} active={evaluationTab} onChange={setTab} panelId={evaluationPanel.id}/>
            </div>
          </div>
          <div {...evaluationPanel} className="work-evaluate-panel">
            {evaluationTab===1?<Discussion r={row}/>:evaluationTab===2?<HistoryView r={row}/>:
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
                  {row.owner&&<span><b>意向负责人</b>　<Who name={row.owner}/></span>}
                  {row.tasks.length>0&&<span><b>关联子任务</b>　{row.tasks.length} 项</span>}
                </div>
              </div>
              {row.desc?<RequirementMarkdown text={row.desc} projectId={project?.id ?? ''}/>:<p className="noteText">暂无说明</p>}
              <div className="row tags wrap work-detail-files">
                <Btn icon={ArrowDownToLine} className="filebtn" title="根据当前需求与验收条款导出 Markdown 验收清单" onClick={()=>downloadChecklist(row)}>导出验收清单</Btn>
                {row.attachments?.map((a,i)=><AttachmentLink key={a.id??a.url+'-'+i} attachment={a}/>)}
              </div>
              <h2>验收条款</h2>
              {row.criteria?.length?<ul>{row.criteria.map(c=><li key={c}>{c}</li>)}</ul>:<p className="noteText">尚未单独列出验收条款。</p>}
              {!!row.tasks.length&&<><h3>子任务</h3><Table cls="rules" cols={['子任务','方向','状态']} rows={row.tasks.map(t=><tr key={t.id}><td>{t.id} · {t.title}</td><td>{t.end||'通用'}</td><td>{t.state}</td></tr>)}/></>}
              {(row.rejections?.length??0)>1&&<Section title={<>全部否决记录 · {row.rejections?.length}</>}>{row.rejections?.toReversed().map(n=><p key={n.revision} className="noteText">{n.by} · {stamp(n.time,true)} · {n.reason}</p>)}</Section>}
            </article>}
          </div>
          {rejected&&rev.notice}
        </div>
      </Sheet>
    }
    case 'reject':return <Sheet title="否决与原因" {...common} label="确认否决" danger submit={()=>run('reject',{reason:v.reason},'已保留否决原因')}>{rev.notice}{head}{field('reason','原因','说明当前判断和后续建议','area',true)}<Alert title={canNotify?'将通知提出人':'提出人无可用项目账号'} tone="warning">原需求仍可查阅，后续可以恢复评估。{!canNotify&&'本次仅保留记录。'}</Alert></Sheet>
    case 'schedule':return <Sheet title="排期与加急" {...common} disabled={rev.changed||!!versions.length&&!versions.includes(targetVersion)} label={versions.length?'确认排期':'前往版本管理'} submit={()=>versions.length?run('schedule',{...automation.payload,version:targetVersion,owner:v.owner===(r.owner||'未指派')?undefined:v.owner==='未指派'?'':v.owner,urgent:urgent===r.urgent?undefined:urgent},r.id+' 已安排到 '+targetVersion):go('versions')}>
      {rev.notice}{head}{versions.length?<>{choice('version','目标版本',versions)}{choice('owner','负责人',['未指派',r.owner,...coordinators(r.ends,r.tasks)])}<Checkbox label="在看板优先标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
        {automation.option}
        {versions.includes(targetVersion)?<Fact label="计划发布">{stamp(data.versions.find(x=>x.name===targetVersion)?.date,true)}</Fact>:<Alert title="目标版本已停止接收需求，请重新选择" tone="warning"/>}
        {r.version&&v.version!==r.version&&<Alert title="改期需重新核对交付" tone="warning">已有 {r.tasks.length} 个任务，{blockers(r,data.bugs).length} 项阻塞。改期后原验收失效。</Alert>}
      </>:<Alert title="暂无可排期版本">请先在版本管理中新建版本。</Alert>}
    </Sheet>
    case 'claim':return <Sheet title="领取需求" {...common} label="确认领取" submit={()=>run('claim',testDate===undefined?{}:{expectedTestDate:testDate},'已领取 '+r.id)}>{rev.notice}{head}<Fact label="版本">{r.version}</Fact>
      <div>预计提测日（选填）<TestDateChoices value={planned} choose={setTestDate}/>
        {planned&&release!=='—'&&planned>release.replaceAll('/','-')&&<small className="orange">晚于计划发版日 {release}</small>}</div>
      {r.desc&&<RequirementMarkdown text={r.desc} projectId={project?.id ?? ''} compact/>}<small>领取后可直接交付，也可以添加子任务请同事协作。</small></Sheet>
    case 'move':{
      const restoring=!!rev.base.hold, rollback=rev.base.stage==='已验收'
      const stages=moveStages(user,rev.base)
      const needsOwner=!restoring&&waiting.includes(v.stage)
      const owner=needsOwner&&v.responsible!=='默认责任人'?v.responsible:undefined
      const lostOwner=!!owner&&!waitOwners.includes(owner)
      return <Sheet title={restoring?'解除等待':rollback?'撤回验收':'调整阶段'} {...common} disabled={rev.changed||!stages.includes(v.stage)||lostOwner} label={restoring?'确认恢复':'确认调整'} submit={()=>run('move',{stage:v.stage,reason:v.reason,owner})}>
        {rev.notice}{head}{restoring&&<Alert title={'等待 '+rev.base.hold.owner} tone="warning">{rev.base.hold.reason}</Alert>}{choice('stage','目标阶段',stages)}
        {needsOwner&&choice('responsible','责任人',['默认责任人',...waitOwners])}
        {lostOwner&&<Alert title="原责任人已无法解除等待，请重新选择" tone="warning"/>}
        {field('reason',restoring?'处理结果':'变更原因','说明原因和下一步','area',needsOwner||rollback)}
      </Sheet>
    }
    case 'accept':{
      const row=live??r
      const blocks=blockers(row,data.bugs)
      const pending=data.decisions.filter(d=>d.req===r.id&&d.state==='待决策')
      const ready=acceptanceStep(row,!!blocks.length,!!pending.length)==='产品验收'
      return <Sheet title="产品验收" {...common} label="确认验收" disabled={!ready||rev.changed} submit={()=>run('accept',{evidence:v.evidence})}>
        {rev.notice}{head}{row.tasks.map(t=>{
          const round=t.rounds?.at(-1),gap=evidenceGap(t,row.scopeRevision??1,row)
          return <Fact key={t.id} label={t.id}>{t.title} · {t.state} · {t.build||'无构建'} · {round?.tester||'待验证'}
            {gap&&gap!==t.state&&<small className="orange">{gap}</small>}
            <Link onClick={()=>open({kind:'task',req:row,task:t})}>{t.pendingImpact?'人工复核影响':'查看任务与验证记录'}</Link>
            {round?.verdict&&<small>第 {round.round} 轮 · {round.verdict}</small>}
          </Fact>
        })}
        {!ready&&<Alert tone="warning" title="验收条件未满足">完成 {completed(row)} / {row.tasks.length}，未结阻塞 {blocks.length}，待决定 {pending.length}。{row.hold?.reason}</Alert>}
        {pending.map(decision=><Link key={decision.id} onClick={()=>open({kind:'resolve',req:row,decision})}>{decision.id} · {decision.title}</Link>)}
        {blocks.map(b=><Link key={b.id} onClick={()=>go('bugs',b.id)}>{b.id} · {b.title}</Link>)}{field('evidence','验收说明','核对的条款与证据','area')}
      </Sheet>
    }
    default:return null
  }
}
