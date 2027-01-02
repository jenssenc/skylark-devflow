import {contributed} from '../work/coverage'
import {permitsDuty} from '../roles'
import {Section} from '../work/Section'
import { useMemo, useRef, useState } from 'react'
import { Bug as BugIcon, Clock3, Paperclip, Pencil, Plus, ShieldAlert } from 'lucide-react'
import {canWh,QuickHoursModal,useInlineHours} from '../workHours'
import { Alert, Input, Textarea } from '../ui'
import { useDevflow, usePageState } from '../client'
import { ReturnLink, Strip, useTabPanel } from '../work/controls'
import {regressions,similar} from '../work/reuse'
import {scenarioText,type Scenario} from '../work/scenario-data'
import { markdownFirstPlainLine } from '../work/RequirementMarkdown'
import { BodyEditor, useBodyDraft } from '../work/BodyEditor'
import { WorkBody } from '../work/WorkBody'
import { useBugBodyNotices } from '../work/Assistance'
import { useExpiry } from '../work/expiry'
import { useWork } from '../work/context'
import { isBlocking } from '../work/blockers'
import { Btn, Choice, command, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, ReqLink, SearchBox, Status, Table, Tick, Who, type Dismiss } from './common'
import { BugMediaField, BugMediaGallery } from './BugMedia'
import { bugHandoff, mayReturnBug, bugRights, bugStates, can, closed, dateTime, levels, matches, ref, repairCandidates, unique, type Bug, type BugMedia } from './model'

function BugPriority({ level }: { level?: string }) {
  const rank = level === '高' ? 3 : level === '中' ? 2 : 1
  const tone = level === '高' ? 'high' : level === '中' ? 'mid' : 'low'
  return <span className={`bug-priority is-${tone}`}>
    <svg className="bug-signal" width="15" height="14" viewBox="0 0 15 14" aria-hidden="true">
      <rect className={rank >= 1 ? 'is-on' : 'is-off'} x="1" y="8" width="3" height="5" rx="1.2" />
      <rect className={rank >= 2 ? 'is-on' : 'is-off'} x="6" y="4.5" width="3" height="8.5" rx="1.2" />
      <rect className={rank >= 3 ? 'is-on' : 'is-off'} x="11" y="1" width="3" height="12" rx="1.2" />
    </svg>
    <span>{level || '低'}</span>
  </span>
}

function totalMediaCount(b: Bug) {
  return (b.media?.length ?? 0) +
    (b.observations?.reduce((n, o) => n + (o.media?.length ?? 0), 0) ?? 0) +
    (b.rounds?.reduce((n, r) => n + (r.media?.length ?? 0) + (r.retestMedia?.length ?? 0), 0) ?? 0)
}

const defaultFilters = {tab:'待我处理',priority:'',owner:'',q:'',block:false}
export default function Bugs() {
  const {data,id,navigate,user,can:permit} = useDevflow()
  const [f,set] = usePageState('bugs.filters',defaultFilters)
  const active=bugStates.indexOf(f.tab)
  const panel=useTabPanel(active)
  const change = (patch:Partial<typeof f>) => set({...f,...patch})
  const all = data.bugs as Bug[]
  const {execution:{reqs,tasks},backFromRecord}=useWork()
  const latest=useMemo(()=>new Map(data.runs.filter(run=>run.kind==='bug').map(run=>[run.workId,run] as const)),[data.runs])
  const rows = useMemo(()=>all.filter(b=>{
    if(f.priority&&b.priority!==f.priority || f.block&&!isBlocking(b) || f.owner&&b.owner!==f.owner)return false
    if(!f.q.trim())return true
    const req=reqs.get(b.req||'')
    const linked=tasks.get(b.task||'')
    return matches(f.q,b.id,b.title,b.req,b.task,b.author,b.owner,req?.version,req?.title,linked&&linked.req===req?linked.task.title:'')
  }),[all,f.priority,f.block,f.owner,f.q,reqs,tasks])
  const counts=new Map<string,number>()
  const group:Bug[]=[]
  for(const bug of rows){
    const mine=bugRights(bug,user!,user!.name,latest.get(bug.id),user!.id,permit).mine
    counts.set(bug.state,(counts.get(bug.state)??0)+1)
    if(mine)counts.set('待我处理',(counts.get('待我处理')??0)+1)
    if(f.tab==='全部'||f.tab===bug.state||f.tab==='待我处理'&&mine)group.push(bug)
  }
  counts.set('全部',rows.length)
  const create = permit('bug')?()=>navigate('bugs','new'):undefined
  const filtered=!!(f.q.trim()||f.priority||f.owner||f.block)
  const matchedStates=bugStates.filter(state=>state!=='全部'&&state!==f.tab&&(counts.get(state)??0)>0)
  const crossTabBug=filtered&&f.tab!=='全部'&&rows.length>0?(matchedStates.length===1?matchedStates[0]:'全部'):''
  const empty=!all.length?<Empty icon={BugIcon} title="尚无 Bug" detail={create?'记录复现步骤、实际表现与预期结果。':'当前角色无权提交 Bug。其他成员提交后可在这里查看。'} action="提交 Bug" onClick={create}/>:
    filtered?(crossTabBug
      ?<Empty title={'「'+f.tab+'」无匹配 Bug'}
          detail={crossTabBug==='全部'?'全部 Bug 中有 '+rows.length+' 条符合当前条件。':'「'+crossTabBug+'」有 '+counts.get(crossTabBug)+' 条符合当前条件的 Bug。'}
          action={crossTabBug==='全部'?'查看全部 Bug':'查看「'+crossTabBug+'」'}
          onClick={()=>change({tab:crossTabBug})}
          secondary={{label:'清除筛选',onClick:()=>set({...defaultFilters,tab:f.tab})}}/>
      :<Empty onClick={()=>set({...defaultFilters,tab:f.tab})}/>):
    <Empty icon={BugIcon} title={'「'+f.tab+'」暂无 Bug'} detail="" action="查看全部 Bug" onClick={()=>set({...defaultFilters,tab:'全部'})}/>
  const close = ()=>{if(!backFromRecord())navigate('bugs')}
  const current = all.find(b=>b.id===id)
  const report = id==='new' || id.startsWith('new-')
  const scene=id.startsWith('new-case-')?data.requirements.flatMap(r=>r.scenarios??[]).find(s=>s.id===id.slice('new-case-'.length)):undefined
  const preset = scene?.task??(report?id.slice(4):'')
  const parent = preset && data.requirements.find(r=>r.id===preset || r.tasks?.some((t:{id:string})=>t.id===preset))
  return <main className="workspace ex-page"><section className="panel inset">
    <Strip labels={bugStates} panelId={panel.id} active={active} counts={bugStates.map(s=>counts.get(s)??0)} onChange={i=>change({tab:bugStates[i]})}/>
    <div {...panel} className="inset">
    <div className="toolbar">
      <ReturnLink/>
      <SearchBox label="搜索 Bug、任务、版本或成员" value={f.q} onChange={q=>change({q})}/>
      <Filter label="优先级" items={levels} value={f.priority} onChange={priority=>change({priority})}/>
      <Filter label="修复人员" items={unique(all.map(b=>b.owner))} width={130} value={f.owner} onChange={owner=>change({owner})}/>
      <Btn icon={ShieldAlert} aria-pressed={f.block} className={f.block?'chosen':''} onClick={()=>change({block:!f.block})}>只看阻塞</Btn>
      <span className="grow"/>{create&&<Btn icon={Plus} variant="primary" onClick={create}>提交 Bug</Btn>}
    </div>
    <Table className="bugTable" cols={['编号','问题','关联需求或任务','优先级','状态','修复人员','提报人','更新']} empty={empty}>
      {group.map(b=>{const mediaCount=totalMediaCount(b);return <tr key={b.id} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea'))return;navigate('bugs',b.id)}}><td>{b.id}</td><td className="subject"><button className="textbtn" onClick={()=>navigate('bugs',b.id)}>{b.title}</button>
        <small>{b.block && <Pill hue={closed(b.state)?'gray':'red'} icon={ShieldAlert}>{closed(b.state)?'阻塞已解除':'阻塞'}</Pill>} {reqs.get(b.req || '')?.version}{mediaCount>0 && <span className="bug-media-count" title={`共 ${mediaCount} 个图片/视频附件`}><Paperclip size={11} aria-hidden />{mediaCount}</span>}</small></td>
        <td><ReqLink id={b.req}/>{b.task && <small><ReqLink id={b.req} task={b.task}/></small>}</td><td><BugPriority level={b.priority}/></td>
        <td><Status state={b.state}/></td><td><Who name={b.owner}/>{b.state==='待领取' && b.owner && <small>已预指派</small>}</td><td><Who name={b.author}/></td><td>{dateTime(b.updated)}</td></tr>})}
    </Table>
    </div>
  </section>
  {id && (report && !create?<Modal title="无权提交 Bug" close={close} cancel="返回列表"><p>请联系项目管理员核对缺陷提交权限。</p></Modal>:
    report && (!preset || parent) ? <Report key={id} close={close} reset={bug=>set({...defaultFilters,tab:bug&&bugRights(bug,user!,user!.name,undefined,user!.id,permit).mine?'待我处理':'全部'})} req={parent?parent.id:''} task={parent && preset!==parent.id?preset:''} scenario={scene}/> : current ? <BugDetails key={id} current={current} close={close}/> : <Missing close={close}/>)}
  </main>
}

function Report({close,reset,req,task,scenario}:Dismiss & {reset:(bug?:Bug)=>void;req:string;task:string;scenario?:Scenario}) {
  const {data,notify,user,project,navigate} = useDevflow()
  const [parent,setParent] = useState(req)
  const [ownerId,assign]=useState('')
  const now=useExpiry(data.agents.map(a=>a.expiresAt))
  const manager=permitsDuty(user!,'bug','pm')
  const choices=manager?repairCandidates(data.members,data.agents,now):[]
  const owner=choices.find(m=>m.id===ownerId)
  const unavailable=!!ownerId && !owner
  const [selected,setSelected]=useState(task)
  const body=useBodyDraft(scenario?scenarioText(scenario):'')
  const {draft:{text:description},setText:setDescription}=body
  const [expected,setExpected]=useState(scenario?.criterion)
  const [build,setBuild]=useState(scenario?.build)
  const [reportTitle,setReportTitle]=useState(scenario?'复现 · '+scenario.criterion.slice(0,234):'')
  const [scene,linkScenario]=useState(scenario)
  const [observed,markObserved]=useState('')
  const [priority,setPriority]=useState('中')
  const [block,setBlock]=useState(false)
  const [evidence,setEvidence]=useState('')
  const [media,setMedia]=useState<BugMedia[]>([])
  const [uploadingMedia,setUploadingMedia]=useState(false)
  const [uploadingDesc,setUploadingDesc]=useState(false)
  const busyUpload=uploadingMedia||uploadingDesc
  const requirement=data.requirements.find(r=>r.id===parent)
  const tasks = requirement?.tasks || []
  const target=tasks.find((t:{id:string})=>t.id===selected)
  const terms=target?.criteria?.length?target.criteria:requirement?.criteria
  function selectTask(id:string) {
    setSelected(id)
    setExpected(undefined)
    if(scene){
      const original=scenarioText(scene)
      setDescription(value=>value.startsWith(original)?value.slice(original.length).trimStart():value)
      setReportTitle(value=>value==='复现 · '+scene.criterion.slice(0,234)?'':value)
    }
    linkScenario(undefined)
    setBuild(undefined)
  }
  const autoTitle=markdownFirstPlainLine(description).slice(0,240)
  const candidates=data.bugs.filter(b=>(b.req||'')===parent&&(!selected||!b.task||b.task===selected)) as Bug[]
  const twins=similar(reportTitle||autoTitle,candidates)
  const prior=scene?candidates.filter(b=>b.scenario===scene.id||b.observations?.some(x=>x.scenario===scene.id)):[]
  const related=[...new Map([...prior,...twins].map(b=>[b.id,b])).values()].slice(0,3)
  const dirty=!observed&&!!(busyUpload||media.length||evidence||ownerId||block||priority!=='中'||parent!==req||selected!==task||
    body.changed||reportTitle!==(scenario?'复现 · '+scenario.criterion.slice(0,234):'')||
    expected!==scenario?.criterion||build!==scenario?.build)
  return <Modal size="doc" title={scene?'沿用场景报告缺陷':'提交 Bug'} submit="提交 Bug" close={close} dirty={dirty} disabled={unavailable||!!observed||busyUpload||body.invalid} onSubmit={({assignee,...f},intent)=>{
    if(observed)return
    if(busyUpload)throw new Error('附件仍在上传中，请稍候完成后再提交')
    if(!description.trim())throw new Error('请填写复现步骤与实际结果')
    if(intent){
      const b=related.find(item=>item.id===intent)
      if(!b || !description.trim())throw new Error('请核对原缺陷和复现内容')
      const same=scene&&scene.req===b.req&&scene.task===b.task&&scene.build===build
      return command('bug.observe',{...ref(b),build:build??target?.build,detail:description,...body.fields,...(same&&{scenario:scene.id}),...(media.length&&{mediaIds:media.map(m=>m.id)})},result=>{
        markObserved(result.id);notify('已补充复现 · '+result.id)
      })
    }
    if (assignee && !owner) throw new Error('请重新选择预指派修复人')
    const resolvedTitle=(f.title||'').trim()||autoTitle
    if(!resolvedTitle)throw new Error('请填写问题标题或在描述中输入文字说明')
    return command('bug.create',{...f,desc:description,...body.fields,title:resolvedTitle,block:!!f.block,...(scene&&scene.build===f.build&&{scenario:scene.id}),...(owner && {owner:owner.name}),...(media.length&&{mediaIds:media.map(m=>m.id)})},bug=>{
      notify('已提交 '+bug.id);reset(bug);close()
    })
  }}>
    {/* Enter in the title must never select the first suggested issue or skip validation. */}
    {!!related.length && <button hidden type="submit" disabled={unavailable||!!observed||busyUpload}/>}
    <div className="bug-report-head">
      <div className="bug-report-meta-row">
        <Choice label="关联需求" name="req" items={data.requirements.filter(r=>!r.mergedInto).map(r=>({value:r.id,label:r.id+' · '+r.title}))} value={parent} onChange={id=>{setParent(id);selectTask('')}} empty="项目级问题"/>
        {!!tasks.length && <Choice key={parent} label="关联子任务" name="task" empty="仅关联需求" value={selected} onChange={selectTask} items={tasks.map((t:{id:string;title:string})=>({value:t.id,label:t.id+' · '+t.title}))}/>}
        <Choice label="优先级" name="priority" items={levels} value={priority} onChange={setPriority}/>
        <div className="bug-report-block"><Tick name="block" label="阻塞上线" onChange={setBlock}/></div>
      </div>
    </div>

    <div className="bug-report-editor-wrap">
      <div className="bug-report-editor-head">
        <b>复现步骤与实际结果</b>
        <small>支持 Markdown、富文本、直接粘贴或拖入截图，标题自动只取首行纯文本</small>
      </div>
      <BodyEditor body={body} scope={{kind:'bug',req:parent,task:selected,owner:owner?.name??''}}
        projectId={project?.id ?? ''}
        label="复现步骤与实际结果"
        name="desc"
        required
        compact
        showTemplate={false}
        allowFiles={false}
        uploadTarget="media"
        delegateMedia
        placeholder="输入复现步骤与实际结果，@ 提醒成员，# 引用需求、Bug 或子任务，可直接粘贴截图…"
        onUploadingChange={setUploadingDesc}
      />
    </div>

    <div className="bug-report-title-row">
      <Input name="title" label="问题标题" maxLength={240} value={reportTitle} onChange={e=>setReportTitle(e.target.value)} placeholder={autoTitle||'自动提取上方步骤中的首行纯文本，可留空'}/>
    </div>

    <div className="bug-report-lower-grid">
      <div className="bug-report-expect">
        <Textarea label="预期结果" name="expect" required rows={5} placeholder="正确时应该看到什么" value={expected??terms?.join('\n')??''} onChange={e=>setExpected(e.target.value)}/>
        {scene&&<small>沿用操作场景 · {scene.build} · {scene.task}</small>}
      </div>
      <BugMediaField
        label="截图或录屏"
        media={media}
        onMediaChange={setMedia}
        onUploadingChange={setUploadingMedia}
        onInlineImage={saved=>{
          if (!project?.id) return
          const safeAlt=saved.name.replace(/[\[\]\r\n]/g,' ').trim()||'截图'
          const snippet=`![${safeAlt}](/api/projects/${project.id}/media/${saved.id})`
          setDescription(prev=>prev.trim()?`${prev.replace(/\s+$/,'')}\n${snippet}`:snippet)
        }}
        onRemoveImage={saved=>{
          const path='/api/projects/'+project?.id+'/media/'+saved.id
          setDescription(prev=>prev.replace(/!\[[^\]\n]*\]\(([^)\n]+)\)(\n?)/g,
            (match, url, end, offset)=>url===path ? end && offset && prev[offset-1]!=='\n' ? end : '' : match))
        }}
      />
    </div>

    {!!related.length&&<Section className="ex-options" title="可能是同一问题">{related.map(b=><div className="row wrap" key={b.id}>
      <Link onClick={()=>navigate('bugs',b.id)}>{b.id} · {b.title} · {b.state}</Link>
      <Btn size="sm" type="submit" value={b.id} formNoValidate disabled={!!observed||!description.trim()||busyUpload||body.invalid}>补充复现</Btn>
    </div>)}</Section>}
    {observed&&<Alert title={'已保留到原缺陷 '+observed}><Link onClick={()=>navigate('bugs',observed)}>查看缺陷和复现</Link></Alert>}

    <Section className="bug-report-extra" title="指派与复现环境" hint="选填">
      <div className="bug-report-extra-row">
        {(manager || unavailable) && <Choice name="assignee" label="预指派修复人" empty="不指定，开放领取" value={ownerId} onChange={assign}
          items={choices.map(m=>({value:m.id!,label:m.name+(m.kind==='agent'?' · Agent':'')}))}/>}
        <Input label="报告构建" name="build" maxLength={256} placeholder="例如 build-1.7.0" value={build??target?.build??''} onChange={e=>setBuild(e.target.value)}/>
        <Input name="evidence" label="证据引用" placeholder="日志、提交号或链接" value={evidence} onChange={e=>setEvidence(e.target.value)}/>
      </div>
      {unavailable && <Alert title="预指派修复人已不可用" tone="warning">请重新选择修复人或改为开放领取。</Alert>}
      {(!parent || manager) && <small className="muted">{[!parent && '项目级问题标记阻塞后，会影响本项目所有版本。', manager && '预指派仅指定成员可领取，不会启动执行端。'].filter(Boolean).join(' ')}</small>}
    </Section>
  </Modal>
}

function EditBug({bug,current,onReload,onSaved,close}:{bug:Bug;current:Bug;onReload:()=>void;onSaved:(next:Bug)=>void;close:()=>void}) {
  const {data,user,project} = useDevflow()
  const now=useExpiry(data.agents.map(a=>a.expiresAt))
  const canEditAssign = bug.state==='待领取' && !bug.claimedAt && !bug.rounds?.length && !data.runs.some(r=>r.kind==='bug' && r.workId===bug.id)
  const manager = canEditAssign && permitsDuty(user!,'bug','pm')
  const choices = manager ? repairCandidates(data.members,data.agents,now) : []
  const initialOwnerId = canEditAssign && bug.owner ? (bug.assignedToId || choices.find(m=>m.name===bug.owner)?.id || '') : ''
  const [parent,setParent] = useState(bug.req ?? '')
  const [selected,setSelected] = useState(bug.task ?? '')
  const [ownerId,assign] = useState(initialOwnerId)
  const owner = choices.find(m=>m.id===ownerId)
  const unavailable = manager && !!ownerId && !owner
  const body = useBodyDraft(bug.desc ?? '', bug.bodyMarks)
  const {draft:{text:description},setText:setDescription} = body
  const [title,setTitle] = useState(bug.title ?? '')
  const [expected,setExpected] = useState(bug.expect ?? '')
  const [priority,setPriority] = useState(bug.priority || '中')
  const [block,setBlock] = useState(!!bug.block)
  const [build,setBuild] = useState(bug.reportedBuild ?? '')
  const [evidence,setEvidence] = useState(bug.reportEvidence ?? '')
  const [media,setMedia] = useState<BugMedia[]>(()=>bug.media ? [...bug.media] : [])
  const [uploadingMedia,setUploadingMedia] = useState(false)
  const [uploadingDesc,setUploadingDesc] = useState(false)
  const busyUpload = uploadingMedia || uploadingDesc
  const requirement = data.requirements.find(r=>r.id===parent)
  const tasks = requirement?.tasks || []
  const autoTitle = markdownFirstPlainLine(description).slice(0,240)
  const prevMedia = bug.media ?? []
  const mediaChanged = media.length !== prevMedia.length || media.some((m,i)=>m.id !== prevMedia[i]?.id)
  const ownerChanged = manager && (owner?.name ?? '') !== (bug.owner ?? '')
  const dirty = !!(busyUpload || body.changed || mediaChanged || ownerChanged ||
    title.trim() !== (bug.title ?? '') || expected.trim() !== (bug.expect ?? '') ||
    priority !== (bug.priority || '中') || block !== !!bug.block ||
    parent !== (bug.req ?? '') || selected !== (bug.task ?? '') ||
    build.trim() !== (bug.reportedBuild ?? '') || evidence.trim() !== (bug.reportEvidence ?? ''))
  return <Modal size="doc" title={'编辑缺陷 · '+bug.id} submit="保存修改" cancel="返回详情" revision={bug.revision} current={current.revision} onReload={onReload} close={close} dirty={dirty} disabled={unavailable || busyUpload || body.invalid || !dirty} onSubmit={()=>{
    if (busyUpload) throw new Error('附件仍在上传中，请稍候完成后再提交')
    if (!description.trim()) throw new Error('请填写复现步骤与实际结果')
    if (!expected.trim()) throw new Error('请填写预期结果')
    if (manager && ownerId && !owner) throw new Error('请重新选择预指派修复人')
    const resolvedTitle = title.trim() || autoTitle
    if (!resolvedTitle) throw new Error('请填写问题标题或在描述中输入文字说明')
    return command('bug.edit', {
      ...ref(bug),
      req: parent,
      task: selected,
      priority,
      block,
      title: resolvedTitle,
      desc: description,
      expect: expected,
      build,
      evidence,
      ...body.fields,
      ...(mediaChanged && { mediaIds: media.map(m=>m.id) }),
      ...(ownerChanged && { owner: owner?.name ?? '' }),
    }, result => onSaved(result))
  }}>
    <div className="bug-report-head">
      <div className="bug-report-meta-row">
        <Choice label="关联需求" name="req" items={data.requirements.filter(r=>!r.mergedInto).map(r=>({value:r.id,label:r.id+' · '+r.title}))} value={parent} onChange={v=>{setParent(v);setSelected('')}} empty="项目级问题"/>
        {!!tasks.length && <Choice key={parent} label="关联子任务" name="task" empty="仅关联需求" value={selected} onChange={setSelected} items={tasks.map((t:{id:string;title:string})=>({value:t.id,label:t.id+' · '+t.title}))}/>}
        <Choice label="优先级" name="priority" items={levels} value={priority} onChange={setPriority}/>
        <div className="bug-report-block"><Tick name="block" label="阻塞上线" initial={block} onChange={setBlock}/></div>
      </div>
    </div>

    <div className="bug-report-editor-wrap">
      <div className="bug-report-editor-head">
        <b>复现步骤与实际结果</b>
        <small>支持 Markdown、富文本、直接粘贴或拖入截图，标题自动只取首行纯文本</small>
      </div>
      <BodyEditor body={body} scope={{kind:'bug',req:parent,task:selected,owner:manager?(owner?.name??''):(bug.owner??'')}}
        projectId={project?.id ?? ''}
        label="复现步骤与实际结果"
        name="desc"
        required
        compact
        showTemplate={false}
        allowFiles={false}
        uploadTarget="media"
        delegateMedia
        placeholder="输入复现步骤与实际结果，@ 提醒成员，# 引用需求、Bug 或子任务，可直接粘贴截图…"
        onUploadingChange={setUploadingDesc}
      />
    </div>

    <div className="bug-report-title-row">
      <Input name="title" label="问题标题" maxLength={240} value={title} onChange={e=>setTitle(e.target.value)} placeholder={autoTitle||'自动提取上方步骤中的首行纯文本，可留空'}/>
    </div>

    <div className="bug-report-lower-grid">
      <div className="bug-report-expect">
        <Textarea label="预期结果" name="expect" required rows={5} placeholder="正确时应该看到什么" value={expected} onChange={e=>setExpected(e.target.value)}/>
      </div>
      <BugMediaField
        label="截图或录屏"
        media={media}
        preserveInitial
        onMediaChange={setMedia}
        onUploadingChange={setUploadingMedia}
        onInlineImage={saved=>{
          if (!project?.id) return
          const safeAlt=saved.name.replace(/[\[\]\r\n]/g,' ').trim()||'截图'
          const snippet=`![${safeAlt}](/api/projects/${project.id}/media/${saved.id})`
          setDescription(prev=>prev.trim()?`${prev.replace(/\s+$/,'')}\n${snippet}`:snippet)
        }}
        onRemoveImage={saved=>{
          const path='/api/projects/'+project?.id+'/media/'+saved.id
          setDescription(prev=>prev.replace(/!\[[^\]\n]*\]\(([^)\n]+)\)(\n?)/g,
            (match, url, end, offset)=>url===path ? end && offset && prev[offset-1]!=='\n' ? end : '' : match))
        }}
      />
    </div>

    <Section className="bug-report-extra" title="指派与复现环境" hint="选填">
      <div className="bug-report-extra-row">
        {(manager || unavailable) && <Choice name="assignee" label="预指派修复人" empty="不指定，开放领取" value={ownerId} onChange={assign}
          items={choices.map(m=>({value:m.id!,label:m.name+(m.kind==='agent'?' · Agent':'')}))}/>}
        <Input label="报告构建" name="build" maxLength={256} placeholder="例如 build-1.7.0" value={build} onChange={e=>setBuild(e.target.value)}/>
        <Input name="evidence" label="证据引用" placeholder="日志、提交号或链接" value={evidence} onChange={e=>setEvidence(e.target.value)}/>
      </div>
      {unavailable && <Alert title="预指派修复人已不可用" tone="warning">请重新选择修复人或改为开放领取。</Alert>}
      {(!parent || manager) && <small className="muted">{[!parent && '项目级问题标记阻塞后，会影响本项目所有版本。', manager && '预指派仅指定成员可领取，不会启动执行端。'].filter(Boolean).join(' ')}</small>}
    </Section>
  </Modal>
}

type View = 'handoff'|'detail'|'edit'|'retest'|'suspend'|'resume'|'cancel'|'reopen'
export function BugDetails({current,close}:Dismiss & {current:Bug}) {
  const {notify,user,project,data,can:permit} = useDevflow()
  const {go:navigate,fromRecord,returnLabel,page}=useWork()
  const [view,setView] = useState<View>('detail')
  useBugBodyNotices(current,view==='detail')
  const [b,setRow] = useState(current)
  const [draft,update]=useState<Record<string,string>>({})
  const [hoursInput,setHoursInput]=useState('')
  const [hoursError,setHoursError]=useState('')
  const [quickHours,setQuickHours]=useState(false)
  const [fixDone,setFixDone]=useState(false)
  const [fixMedia,setFixMedia]=useState<BugMedia[]>([])
  const [uploadingFixMedia,setUploadingFixMedia]=useState(false)
  const [retestMedia,setRetestMedia]=useState<BugMedia[]>([])
  const [uploadingRetestMedia,setUploadingRetestMedia]=useState(false)
  const inlineHours=useInlineHours(hoursInput,setHoursInput,{targetKind:'bug',targetId:b.id,reqId:b.req||undefined})
  const input=(name:string)=>({name,value:draft[name] ?? '',onChange:(e:{target:{value:string}})=>update(d=>({...d,[name]:e.target.value}))})
  const last = b.rounds?.at(-1)
  const summary:import('../work/model').Requirement['executionSummary']=data.requirements.find(r=>r.id===b.req)?.executionSummary
  const autonomous=!!summary
  const included=summary?.sources?.some(s=>s.kind==='bug'&&s.id===b.id&&s.round===last?.round&&s.code===last?.code&&s.build===last?.build)
  const scene=b.scenario?data.requirements.flatMap(r=>r.scenarios??[]).find(s=>s.id===b.scenario):undefined
  const known=regressions(b.rounds??[])
  const reproduction=scene&&<Fact label="复用操作场景"><p className="noteText">{scenarioText(scene)}</p><small>来源 {scene.task} · {scene.build} · 第 {scene.round} 轮</small></Fact>
  const runs = data.runs.filter(r=>r.kind==='bug' && r.workId===b.id)
  const run = runs.at(-1)
  const rights = bugRights(b,user!,user!.name,run,user!.id,permit)
  const fixRecord=useRef<HTMLElement>(null)
  const priorFix=b.rounds?.find(r=>contributed([r],user!.name,user!.id))
  const locked = rights.locked
  const now=useExpiry(data.agents.filter(a=>a.name===b.owner).map(a=>a.expiresAt))
  const delegated=can(project!,'pm')&&permit('delegate')
  const handoff=permit('plan')&&mayReturnBug(b,user!,user!.name,data.members,run,{agents:data.agents,hasRepairRun:runs.some(r=>r.action==='fix'),now})
  const reserved=b.state==='待领取' && !!b.owner
  const validOwner=reserved && repairCandidates(data.members,data.agents,now).some(m=>m.name===b.owner && (!b.assignedToId || m.id===b.assignedToId))
  const transfers=data.handoffs.filter(h=>h.kind==='bug' && h.workId===b.id).toReversed()
  // Once the repair is saved, only the independent time entry can be retried.
  const base = {revision:fixDone?undefined:b.revision,current:current.revision,onReload:()=>{setRow(current);setView('detail');update({});setFixMedia([]);setRetestMedia([]);setHoursInput('');setHoursError('')},close:view==='detail'?close:()=>{setRetestMedia([]);setView('detail')}}
  const reference = <Reference id={b.id} title={b.title}><Status state={b.state}/><span>提报人 · {b.author}</span></Reference>
  function commit(action:string, fields:object={}) {
    return command('bug.'+action,{...ref(b),...fields},result=>{
      notify(b.id+' · '+result.state);close()
    })
  }
  if (view==='edit') return <EditBug key={'edit-'+b.revision} bug={b} current={current} onReload={base.onReload} close={()=>setView('detail')} onSaved={result=>{setRow(result);setView('detail');notify(result.id+' · 已保存修改')}}/>
  if (view==='handoff') return <Modal key={view} {...base} title="交回队列" submit="确认交回队列" disabled={!handoff}
    onSubmit={f=>{
      if (!handoff) return
      return command('bug.handoff',bugHandoff(b,f),result=>{
        notify(result.id+' · 已交回队列');close()
      })
    }}>
    {reference}
    <Fact label="修复人员"><Who name={b.owner}/></Fact>
    {handoff?<Alert title={reserved?'解除预指派后将开放领取':'交回后将重新开放领取'}>真人成员或符合授权的执行端可接续同一编号。原始指派、历轮修复和复测证据会保留。{b.block && '本条仍阻塞上线。'}</Alert>:
      <Alert title="当前无法交回" tone="warning">请返回缺陷详情，核对最新负责人和执行权。</Alert>}
    <Textarea name="reason" label="交回原因" rows={2} maxLength={4000} required/>
    <Textarea name="summary" label="接续摘要" defaultValue={[b.id,b.title,b.state,last?.fix].filter(Boolean).join(' · ').slice(0,4000)} rows={3} maxLength={4000} required placeholder="说明已做的变更、尝试和未完成部分"/>
    <Textarea name="next" label="下一步" defaultValue={b.state==='复测驳回'?'根据复测结果继续修复':'按原问题复现并修复'} rows={2} maxLength={4000} required/>
    <Textarea name="evidence" label="可分享证据" defaultValue={[last?.code,last?.build,b.reportedBuild,b.id+' 原始报告'].filter(Boolean).join(' · ')} rows={2} maxLength={4000} required placeholder="填写可复核的提交、测试结果或文档位置"/>
    <Input name="risk" label="风险" maxLength={2000}/>
    <small>只填写可在项目内共享的信息，请勿粘贴凭据或对话原文。</small>
    <Tick name="checked" required label="已核对现场、已有变更和未提交成果"/>
  </Modal>
  if (view==='retest') return <Modal size="wide" key={view} {...base} title="复测结论" submit="通过并关闭" disabled={!rights.retest || uploadingRetestMedia} extra={<Btn type="submit" disabled={!rights.retest || uploadingRetestMedia || b.revision!==current.revision} variant="danger" value="return">退回修复</Btn>} onSubmit={(f,action)=>{
    if (uploadingRetestMedia) throw new Error('附件仍在上传中，请稍候完成后再提交')
    return commit('retest',{pass:action!=='return',verdict:f.verdict,round:last?.round,code:last?.code,build:last?.build,...(retestMedia.length&&{mediaIds:retestMedia.map(m=>m.id)})})
  }}>
    {reference}{!rights.retest && <Alert title="执行权已变更" tone="warning">请返回缺陷详情核对最新运行和接管状态。</Alert>}<Fact label="实际表现"><WorkBody text={b.desc} id={b.id} marks={b.bodyMarks} bug compact preview/></Fact><Fact label="预期结果"><WorkBody text={b.expect} id={b.id} bug plain preview part="expected"/></Fact><Fact label="当前修复">第 {last?.round} 轮 · {last?.build || last?.code || '未标注构建'}</Fact>
    {!!b.media?.length && <Fact label="原始截图与录屏"><BugMediaGallery items={b.media} compact /></Fact>}
    {reproduction}<Fact label="修复依据">{last?.evidence || last?.fix}</Fact>
    {!!last?.media?.length && <Fact label="修复附件"><BugMediaGallery items={last.media} compact /></Fact>}
    <Textarea name="verdict" label="复测结果与依据" placeholder="测试版本、设备、结果和证据位置" rows={4} required/>
    <BugMediaField label="复测截图或录屏" compact media={retestMedia} onMediaChange={setRetestMedia} onUploadingChange={setUploadingRetestMedia}/>
  </Modal>
  if (view!=='detail') {
    const label = {suspend:'挂起',resume:'恢复',cancel:'撤销',reopen:'重新打开'}[view]
    return <Modal key={view} {...base} title={label+'缺陷'} submit={'确认'+label} danger={view==='cancel'} disabled={locked} onSubmit={f=>commit(view,f)}>
      {reference}{locked && <Alert title="当前执行权已变更" tone="warning">请核对最新运行后再处理。</Alert>}{view==='resume'?<Fact label="将恢复为">{b.previousState}</Fact>:<Textarea name="reason" label={label+'原因'} required rows={3}/>}
      {b.block && <Alert tone="warning" title="上线阻塞">{view==='cancel'?'撤销后将解除本条阻塞。':'该问题会继续阻塞上线，直到关闭或撤销。'}</Alert>}
    </Modal>
  }
  const primary = fixDone ? '重试登记工时' : locked?'':rights.claim?'领取修复':rights.fix?(b.state==='复测驳回'?'重新提交复测':'提交复测'):rights.retest?'开始复测':''
  return <Modal size="wide" key={fixDone?'hours-retry':b.revision} {...base} title="缺陷详情" cancel={page==='bugs'&&fromRecord?returnLabel:undefined} submit={primary} disabled={(!fixDone && rights.retest && !last?.evidence) || (!fixDone && rights.fix && uploadingFixMedia)} onSubmit={f=>{
    if (fixDone) {
      const preErr=inlineHours.validateBeforeParent()
      if(preErr){setHoursError(preErr);return}
      return (async()=>{
        try{
          const h=await inlineHours.submitHours({targetKind:'bug',targetId:b.id,workKind:'缺陷修复',note:String(draft.fix||b.title),sourceRef:String(draft.code||'')||undefined})
          notify(b.id+(h.skipped?' · 已提交复测':' · 已登记 '+h.personDays+' 人天'));close()
        }catch(e:any){setHoursError(e.message)}
      })()
    }
    if (rights.retest) return setView('retest')
    if (rights.claim) return commit('claim')
    if (rights.fix) {
      if (uploadingFixMedia) throw Error('附件仍在上传中，请稍候完成后再提交')
      const preErr=inlineHours.validateBeforeParent()
      if(preErr)throw Error(preErr)
      return command('bug.fix',{...ref(b),...f,evidence:f.evidence || f.fix,...(fixMedia.length&&{mediaIds:fixMedia.map(m=>m.id)})},async result=>{
        try{
          const h=await inlineHours.submitHours({targetKind:'bug',targetId:b.id,workKind:'缺陷修复',note:String(f.fix||b.title),sourceRef:String(f.code||'')||undefined})
          notify(b.id+' · '+result.state+(h.skipped?'':'（已登记 '+h.personDays+' 人天）'));close()
        }catch(e:any){
          setRow(result);setFixDone(true)
          setHoursError(e.message)
          notify(b.id+' · '+result.state+'（工时未保存，可在此直接重试）')
        }
      })
    }
  }} extra={!locked && !fixDone && <>
    {rights.edit && <Btn icon={Pencil} onClick={()=>setView('edit')} disabled={b.revision!==current.revision}>编辑</Btn>}
    {canWh(user,'wh_log') && <Btn icon={Clock3} onClick={()=>setQuickHours(true)}>登记工时</Btn>}
    {handoff && <Btn onClick={()=>setView('handoff')} disabled={b.revision!==current.revision}>交回队列</Btn>}
    {rights.manage?<><Btn onClick={()=>setView(b.state==='已挂起'?'resume':'suspend')}>{b.state==='已挂起'?'恢复':'挂起'}</Btn><Btn onClick={()=>setView('cancel')}>撤销</Btn></>:closed(b.state) && permitsDuty(user!,'bug','pm','qa')?<Btn onClick={()=>setView('reopen')}>重新打开</Btn>:null}
  </>}>
    <QuickHoursModal target={quickHours?{targetKind:'bug',targetId:b.id,title:b.title,reqId:b.req||undefined}:null} close={()=>setQuickHours(false)}/>
    {reference}
    {b.state==='待复测'&&!locked&&!rights.delegated&&!rights.retest&&<div className="row wrap">
      {priorFix?<><span>你参与过第 {priorFix.round} 轮修复，请由未参与修复且有验证权限的成员复测。</span>
        <Link onClick={()=>fixRecord.current?.focus()}>查看第 {priorFix.round} 轮修复记录</Link></>:
        <small>由未参与修复且有验证权限的测试成员、报告人或执行端复测。</small>}
    </div>}
    {summary&&b.state==='已关闭'&&current.revision===b.revision&&<Fact label="修复交付">{included?
      '已纳入 '+summary.build+(summary.verified?' · 组合回归已通过':' · 等待组合回归'):
      summary.repository?'等待含本轮修复的组合版本':summary.state}</Fact>}
    {current.revision!==b.revision && <Fact label="最新状态">{current.state} · {current.owner || '未领取'}</Fact>}
    <Fact label="关联需求"><ReqLink id={b.req} full/></Fact>{b.task && <Fact label="关联任务"><ReqLink id={b.req} task={b.task}/></Fact>}
    <Fact label="修复人员"><div className="row wrap"><Who name={b.owner}/>{delegated && <Link arrow onClick={()=>navigate('agents','policy:bug:'+b.id)}>单项限制</Link>}</div></Fact>
    {reserved && <Fact label="预指派">{validOwner?'仅指定修复人可领取':'当前指派已不可用'}{handoff && '，核对后可交回队列。'}</Fact>}
    {b.state==='已挂起' && <Fact label="恢复后">{b.previousState} · {b.reason}</Fact>}
    {!reserved && b.assignedTo && <Fact label="原始指派">{b.assignedTo}</Fact>}
    <Fact label="优先级"><span className="row wrap"><BugPriority level={b.priority}/>{b.block && <span>{closed(b.state)?'· 阻塞已解除':'· 阻塞上线'}</span>}</span></Fact>
    <Fact label="实际表现"><WorkBody text={b.desc} id={b.id} marks={b.bodyMarks} bug/></Fact><Fact label="预期结果"><p className="noteText"><WorkBody text={b.expect} id={b.id} bug plain part="expected"/></p></Fact>
    {!!b.media?.length && <Fact label="截图与录屏"><BugMediaGallery items={b.media} /></Fact>}
    {reproduction}
    {!!b.observations?.length&&<Section className="ex-options" title={<>补充复现 · {b.observations.length}</>}>{b.observations.toReversed().map((o,i)=><Fact key={i} label={o.build||'构建未标注'}><WorkBody text={o.detail} id={b.id} marks={o.bodyMarks} bug compact part={'observation/'+(b.observations!.length-i-1)}/>{!!o.media?.length && <BugMediaGallery items={o.media} compact />}<small>{o.by} · {dateTime(o.time)}</small></Fact>)}</Section>}
    {!!known.length&&<Section className="ex-options" title={<>可复用回归证据 · {known.length}</>}>{known.toReversed().map(row=><Fact key={row.round} label={'第 '+row.round+' 轮 · '+(row.build||row.code||'构建未标注')}>
      <div>{row.verdict}</div><small>{row.tester} · {dateTime(row.testedAt)}</small>
    </Fact>)}</Section>}
    {b.reportedBuild && <Fact label="报告构建">{b.reportedBuild}</Fact>}{b.reportEvidence && <Fact label="报告依据">{b.reportEvidence}</Fact>}
    {rights.delegated && <Fact label="复测接管人">{run?.takenBy}</Fact>}
    {locked && <Alert tone="warning" title="执行权尚未交回">请先核对外部运行与接管状态，再处理缺陷。</Alert>}
    {delegated && run && <Fact label="外部执行"><Link arrow onClick={()=>navigate('agents',run.id)}>{run.agent} · {run.state}</Link><small>{run.progress || run.reason}</small></Fact>}
    {transfers.map(h=><section key={h.id} className="ref"><div className="row wrap"><b>交接 · {h.by}</b>{dateTime(h.time)}{h.checked && ' · 已核对'}</div>
      {h.fromOwner && <Fact label="原修复人">{h.fromOwner}</Fact>}
      {h.reason && <Fact label="原因">{h.reason}</Fact>}<Fact label="接续摘要">{h.summary || '未记录'}</Fact>
      <Fact label="下一步">{h.next || '未记录'}</Fact>{h.evidence && <Fact label="交接证据">{h.evidence}</Fact>}
      {h.risk && <Fact label="风险">{h.risk}</Fact>}
      {delegated && h.runId && <Link arrow onClick={()=>navigate('agents',h.runId)}>查看交接运行</Link>}
    </section>)}
    {b.rounds?.map(r=><section key={r.round} className="ref" tabIndex={-1} data-fix-round={r.round} ref={priorFix===r?fixRecord:undefined}><div className="row wrap"><b>修复记录 · 第 {r.round} 轮</b>{r.by} · {dateTime(r.time)}<Status state={r.pass!=null?(r.pass?'已通过':'复测驳回'):r===last&&b.state==='待复测'?'待复测':r===last&&b.state==='已挂起'&&b.previousState==='待复测'?'复测已挂起':'复测已撤销'}/></div>
      <p>{r.fix}</p>{(r.code || r.build) && <small>提交 {r.code || '—'} · 构建 {r.build || '—'}</small>}
      {r.evidence && r.evidence!==r.fix && <Fact label="自测依据">{r.evidence}</Fact>}
      {!!r.media?.length && <BugMediaGallery items={r.media} compact />}
      {r.verdict && <><small>{r.tester} · {dateTime(r.testedAt)}</small><p>{r.verdict}</p></>}
      {!!r.retestMedia?.length && <BugMediaGallery items={r.retestMedia} compact />}
    </section>)}
    {!last && b.fix && <Fact label="修复记录">{b.fix}</Fact>}{!last && b.verdict && <Fact label="复测记录">{b.verdict}</Fact>}
    {rights.retest && !last?.evidence && <small>当前轮次缺少修复证据，暂不能复测。</small>}
    {b.logs?.filter(x=>x.reason && x.action!=='bug.handoff').map((x,i)=><Fact key={i} label={x.to}>{x.reason}<small>{x.by} · {dateTime(x.time)}</small></Fact>)}
    {(rights.fix || fixDone) && <>{!fixDone && <><Textarea {...input('fix')} label="修复说明" rows={4} required placeholder="填写变更和自测步骤及结果"/>
      {autonomous&&<small>自主执行的修复需填写试验仓完整提交号和独立构建标识，供测试端取回并复验。</small>}
      <div className="pair"><Input label="修复提交" {...input('code')} required={autonomous} maxLength={240}/><Input label="构建标识" {...input('build')} required={autonomous} maxLength={240}/></div><Input {...input('evidence')} label="验证依据" placeholder="留空使用修复说明"/>
      <BugMediaField label="修复截图或录屏" compact media={fixMedia} onMediaChange={setFixMedia} onUploadingChange={setUploadingFixMedia}/></>}
      {inlineHours.fields(hoursError)}</>}
  </Modal>
}
