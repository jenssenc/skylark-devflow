import {useState} from 'react'
import {command} from '../client'
import {Ellipsis, Inbox, Pencil, MessageCircle, ExternalLink} from 'lucide-react'
import {Alert,Checkbox} from '../ui'
import {Btn, Checks, Create, Empty, External, Fact, Link, Reference, Sheet, Status, Table, Tool, Tools, Unknown, Unread, Who, useFields} from './controls'
import {useWork, type Panel} from './context'
import {blockers, closed, completed, ends, isPM, lines, matched, moveStages, scheduled, schedulingVersions, stamp, tags, unique, waiting, type Requirement} from './model'
import {evidenceGap} from './relations'
import {useRevision} from './revision'
import {scenarioText,type Scenario} from './scenario-data'
import {similar} from './reuse'
import {Discussion} from './discussion'

export function Source({r,attribution=false}:{r:Requirement,attribution?:boolean}) {
  const {data,go}=useWork()
  const p=data.proposals.find(p=>p.id===r.source||p.req===r.id)
  if(p)return <><Link icon={ExternalLink} onClick={()=>go('ideas',p.id)}>AI 提案 {p.id}</Link>　·　{p.author} 提案{attribution&&' · '+r.author+' 创建需求'}</>
  return <>{r.source==='人工'?'人工提交':r.source||'—'}{attribution&&'　·　'+r.author+' 提出'}</>
}
export function Pool() {
  const {data,open,id,selected,can,poolFilters:f,setPoolFilters:change,go,setTab}=useWork()
  const all=data.requirements.filter(r=>!r.version)
  const rows=matched(all,f)
  const create=()=>open({kind:'create'})
  if(id&&!selected?.req)return <Unknown onClick={()=>go('board')}/>
  return <main className="workspace"><section className="panel inset"><div className="toolbar"><Tools kind="pool" f={f} rows={all} change={change}/><span className="grow"/><Create onClick={create}/></div>
    <Table cols={['编号','需求','来源','状态','操作','提出人','子任务上线','更新']} cls="poolTable" rows={rows.map(r=>{
      function evaluate(){setTab(0);go('pool',r.id)}
      return <tr key={r.id}><td>{r.id} <Unread n={r.unread}/></td><td className="summaryCol"><button className="textbtn" onClick={evaluate}>{r.title}</button><small>{r.desc}</small></td>
        <td>{data.proposals.some(p=>p.id===r.source||p.req===r.id)?'AI 提案':'人工提交'}</td><td><Status s={r.state}/></td><td><Tool label={'处理 '+r.id} icon={Ellipsis} secondary onClick={evaluate}/></td>
        <td><Who name={r.author}/></td><td>{r.tasks.length?'0 / '+r.tasks.length:'暂无子任务'}</td><td>{stamp(r.updated)}</td></tr>
    })} empty={all.length?<Empty onClick={()=>change({})}/>:<Empty title="暂无未排期需求" detail="可以新建需求，或从提案评审中采纳。" action="新建需求" onClick={can('request')?create:undefined} icon={Inbox}/>}/>
  </section></main>
}
export function Editor({req:r,scenario}:{req?:Requirement,scenario?:Scenario}) {
  const {user,version,data,page,close,coordinators,locate,notify,can,show}=useWork()
  const pm=isPM(user)&&can('plan')
  const versions=schedulingVersions(data.versions)
  const {values:v,field,choice}=useFields({title:r?.title??scenario?.criterion.slice(0,256)??'',desc:r?.desc??(scenario?scenarioText(scenario):''),version:pm&&page!=='pool'&&versions.includes(version?.name)?version?.name:'暂不排期',owner:'未指派',tag:r?.tag||'',criteria:r?.criteria?.join('\n')??scenario?.criterion??'',baseline:r?.baseline||'',design:r?.design||'',attachments:(r?.attachments||[]).map((a:any)=>a.name+' | '+a.url).join('\n')})
  const [urgent,setUrgent]=useState(!!r?.urgent)
  const [selected,setSelected]=useState<string[]>(r?.ends??[])
  const blank={id:'',revision:0}
  const edit=useRevision(r||blank,r?data.requirements.find(x=>x.id===r.id):blank,false,true)
  function prepare(){
    if(!v.title.trim())throw Error('请填写需求标题')
    const attachments=lines(v.attachments).map(line=>{
      const index=line.indexOf('|')
      if(index<1)throw Error('附件按「名称 | 地址」逐行填写')
      return {name:line.slice(0,index).trim(),url:line.slice(index+1).trim()}
    })
    const body={title:v.title.trim(),desc:v.desc,ends:selected,tag:v.tag,criteria:lines(v.criteria),attachments,baseline:v.baseline,design:v.design,...(pm?{urgent}:{})}
    if(r){
      // Send only edited fields so a confirmed retry preserves other concurrent edits.
      const changes=Object.fromEntries(Object.entries(body).filter(([key,value])=>{
        // PG JSONB need not preserve object key order. Reconstruct links using
        // the editor's order before detecting substantive attachment changes.
        const before=key==='attachments'?(r.attachments??[]).map((a:{name:string,url:string})=>({name:a.name,url:a.url})):r[key]
        return JSON.stringify(before??(Array.isArray(value)?[]:''))!==JSON.stringify(value)
      }))
      if(!Object.keys(changes).length)throw Error('需求内容没有变化')
      return command('requirement.edit',{...edit.ref,...changes},()=>{close();notify('已更新 '+r.id)})
    }
    return command('requirement.create',{...body,...(scenario&&{sourceScenario:scenario.id}),version:v.version==='暂不排期'?'':v.version,owner:v.owner==='未指派'?'':v.owner},created=>{
      locate(created);notify(created.id+(created.version?' 已排期':' 已加入需求池'))
    })
  }
  const urgentToggle=<Checkbox label="标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
  const outdated=!r&&v.version!=='暂不排期'&&!versions.includes(v.version)
  return <Sheet title={r?'编辑需求':'新建需求'} close={close} label={r?'保存修改':'创建需求'} disabled={edit.changed||outdated} prepare={prepare}>
    {edit.notice}{r&&<Fact label="需求编号">{r.id}</Fact>}
    {scenario&&<small>沿用 {scenario.req} · {scenario.build} 的操作场景</small>}
    {field('title','需求标题','简要描述需要解决的问题','text',true)}
    {!r&&similar(v.title,data.requirements).map(x=><small key={x.id}>可能已有能力 · <Link onClick={()=>show(x)}>{x.id} · {x.title} · {x.stage}</Link></small>)}{field('desc','需求说明','补充场景或预期结果（可选）','area')}
    {!r&&pm&&<div className="pair">{choice('version','计划版本',['暂不排期',...versions])}{choice('owner','负责人',['未指派',...coordinators])}</div>}
    {outdated&&<Alert title="计划版本已停止接收需求，请重新选择" tone="warning"/>}
    {!r&&!pm&&<small>新需求将进入需求池，等待产品负责人评估。</small>}
    <details className="work-more"><summary>涉及端{!r&&pm?'与加急':''}{selected.length?' · '+selected.join('、'):''}{!r&&urgent?' · 加急':''}</summary><div className="fields">
    <Checks label="涉及端" items={unique([...ends,...selected]).map(id=>({id,label:id}))} value={selected} onChange={setSelected}/>
    {!r&&pm&&urgentToggle}
    </div></details>
    {r&&pm&&urgentToggle}
    <details className="work-more"><summary>标签、验收条款与附件</summary><div className="fields">
      {choice('tag','标签',[...tags,...data.requirements.map(r=>r.tag)])}{field('criteria','验收条款','每行一条','area')}
      {field('baseline','线上基线','https://','url')}{field('design','设计稿','https://','url')}{field('attachments','附件引用','名称 | HTTPS 地址，每行一条','area')}
    </div></details>
    {r?.guide&&<small>修改标题含义、说明、涉及端、验收条款或设计基线会归档原场景示例。</small>}
    {r?.tasks.length?<small>实质范围变化会撤回验收，标题末尾的句号不影响验证。</small>:null}
  </Sheet>
}
export function RequirementDialog({panel}:{panel:Extract<Panel,{kind:'evaluate'|'reject'|'restore'|'schedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview'}>}) {
  const {user,data,version,waitOwners,can,coordinators,close,open,go,locate,act,notify,tab,setTab}=useWork()
  const {kind,req:r}=panel
  const versions=schedulingVersions(data.versions)
  const live=data.requirements.find(x=>x.id===r.id)
  const rev=useRevision(r,live,kind==='claim')
  const pm=isPM(user)
  const [urgent,setUrgent]=useState(r.urgent)
  const authorId=r.authorId??(r.logs[0]?.action.startsWith('创建需求')&&r.logs[0]?.by===r.author?r.logs[0].byId:undefined)
  const canNotify=data.members.some(m=>m.kind==='human'&&!m.example&&m.id===authorId)
  const {field,choice,values:v}=useFields({version:(versions.includes(r.version)?r.version:versions.includes(version?.name)?version?.name:versions[0])||'',owner:r.owner||'未指派',stage:panel.stage||r.hold?.from||(moveStages(user,r).includes('受阻')?'受阻':'待测试'),responsible:'默认责任人'})
  const targetVersion=v.version===r.version?rev.base.version:v.version
  const head=<Reference item={rev.base}><Status s={scheduled(rev.base)?rev.base.stage:rev.base.state}/></Reference>
  const common={close,disabled:rev.changed}
  const run=async (command:string,payload:object={},message='')=>{
    const result=await act('requirement.'+command,{...rev.ref,...payload})
    if(command==='schedule')locate(result)
    else close()
    notify(command==='reject'&&result.rejections?.at(-1)?.recipientId?'已保留否决原因并通知提出人':message||result.id+' · '+(result.version?result.stage:result.state))
  }
  switch(kind){
    case 'evaluate': {
      const row=live||r, rejected=row.state==='已否决'
      return <Sheet title="需求评估" close={close} label={pm&&can(rejected?'decide':'plan')?rejected?'恢复评估':'排期与加急':undefined}
        submit={pm&&can(rejected?'decide':'plan')?()=>rejected?run('restore'):open({kind:'schedule',req:row}):undefined} disabled={!live||rejected&&rev.changed}
        other={<>{pm&&can('decide')&&!rejected&&<Btn variant="danger" onClick={()=>open({kind:'reject',req:row})}>否决</Btn>}{can('request')&&(pm||!rejected&&row.author===user.name)&&<Tool label="编辑需求" icon={Pencil} onClick={()=>open({kind:'edit',req:row})}/>}</>}>
        <Reference item={row}><Status s={row.state}/></Reference>
        <Fact label="提出人"><Who name={row.author}/></Fact><Fact label="来源"><Source r={row}/></Fact>
        <p className="noteText">{row.desc||'暂无说明'}</p>
        {row.criteria?.length?<Fact label="验收条款">{row.criteria.join('、')}</Fact>:null}
        {row.attachments?.map((a:any)=><External key={a.url} url={a.url}>{a.name}</External>)}
        {rejected&&<Alert title="否决原因" tone="warning">{row.reason||'未记录否决原因'}</Alert>}
        {!rejected&&row.reason&&<Alert title="已恢复评估 · 上次否决原因" tone="info">{row.reason}</Alert>}
        {(row.rejections?.length??0)>1&&<details><summary>全部否决记录 · {row.rejections?.length}</summary>{row.rejections?.toReversed().map(n=><p key={n.revision} className="noteText">{n.by} · {stamp(n.time,true)} · {n.reason}</p>)}</details>}
        <Link icon={MessageCircle} onClick={()=>setTab(tab===1?0:1)}>{tab===1?'收起讨论':'讨论 · '+row.comments.length}</Link>
        {tab===1&&<Discussion r={row} compact/>}
        {rejected&&rev.notice}
      </Sheet>
    }
    case 'reject':return <Sheet title="否决与原因" {...common} label="确认否决" danger submit={()=>run('reject',{reason:v.reason},'已保留否决原因')}>{rev.notice}{head}{field('reason','原因','说明当前判断和后续建议','area',true)}<Alert title={canNotify?'将通知提出人':'提出人无可用项目账号'} tone="warning">原需求仍可查阅，后续可以恢复评估。{!canNotify&&'本次仅保留记录。'}</Alert></Sheet>
    case 'schedule':return <Sheet title="排期与加急" {...common} disabled={rev.changed||!!versions.length&&!versions.includes(targetVersion)} label={versions.length?'确认排期':'前往版本管理'} submit={()=>versions.length?run('schedule',{version:targetVersion,owner:v.owner===(r.owner||'未指派')?undefined:v.owner==='未指派'?'':v.owner,urgent:urgent===r.urgent?undefined:urgent},r.id+' 已安排到 '+targetVersion):go('versions')}>
      {rev.notice}{head}{versions.length?<>{choice('version','目标版本',versions)}{choice('owner','负责人',['未指派',r.owner,...coordinators])}<Checkbox label="在看板优先标记为加急" checked={urgent} onCheckedChange={v=>setUrgent(v===true)}/>
        {versions.includes(targetVersion)?<Fact label="计划发布">{stamp(data.versions.find(x=>x.name===targetVersion)?.date,true)}</Fact>:<Alert title="目标版本已停止接收需求，请重新选择" tone="warning"/>}
        {r.version&&v.version!==r.version&&<Alert title="改期需重新核对交付" tone="warning">已有 {r.tasks.length} 个任务，{blockers(r,data.bugs).length} 项阻塞。改期后原验收失效。</Alert>}
      </>:<Alert title="暂无可排期版本">请先在版本管理中新建版本。</Alert>}
    </Sheet>
    case 'claim':return <Sheet title="领取需求" {...common} label="确认领取" submit={()=>run('claim',{},'已领取 '+r.id)}>{rev.notice}{head}<Fact label="版本">{r.version}</Fact><p>{r.desc}</p><Alert title="领取需求协调工作">可拆分和跟踪子任务，子任务仍需独立领取。</Alert></Sheet>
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
      const ready=!closed(row)&&row.tasks.length>0&&row.tasks.every(t=>!evidenceGap(t,row.scopeRevision??1,row))&&!blocks.length&&!pending.length&&!row.hold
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
        {blocks.map(b=><Link key={b.id} onClick={()=>go('bugs',b.id)}>{b.id} · {b.title}</Link>)}{field('evidence','验收说明','核对的条款与证据','area')}
      </Sheet>
    }
    default:return null
  }
}
