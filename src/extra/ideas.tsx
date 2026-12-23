import { Fragment, useState } from 'react'
import { CircleCheck, CircleDot, CircleMinus, FileText, FileUp, Inbox, Layers, Plus, Rocket, Search, Sparkles, Star } from 'lucide-react'
import { useDevflow } from '../client'
import { Alert, Checkbox, Input, Textarea } from '../ui'
import { Btn, Choice, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, ReqLink, SearchBox, Seg, Status, Table, Who, errorText, type Dismiss } from './common'
import { blankFilters, costs, dateTime, ideaList, ideaStates, importSummary, levels, ratingsLabel, parseProposals, periodCounts, periodLabel, periodLabels, periodMembers, priorities, proposalBuilds, ref, reviewable, sources, terms, unique, type Proposal, type Revision } from './model'
import { ObservationFields, RecordedReview, ReleaseLink } from './review'

const icons = [CircleDot,Search,Inbox,Rocket,CircleCheck,CircleMinus,Layers]
const hues = ['blue','jade','orange','violet','green','muted','']
const views = ['提案池','提案文件']
type FileEntry = {id:string;name:string;period:string;author:string;time:string;count:number;content?:string;ids?:string[];itemIds?:string[];items?:Partial<Proposal>[]}
type Popup = 'create'|'import'|'batch'|'research'|FileEntry|null

export default function Ideas() {
  const {data,project,id,navigate,user,can} = useDevflow()
  const create=can('proposal'),decide=can('decide')&&['admin','pm'].includes(project!.role)
  const all = data.proposals as Proposal[]
  const files = data.files as FileEntry[]
  const [view,show] = useState(views[0])
  const [popup,open] = useState<Popup>(null)
  const [f,set] = useState(blankFilters)
  const [checks,select] = useState<Revision[]>([])
  const [returnFile,setReturnFile] = useState<FileEntry>()
  const memberships = periodMembers(files)
  const labels = periodLabels(files,all)
  const {selected,rows} = ideaList(all,f,memberships)
  const counts = periodCounts(selected,memberships)
  const current = all.find(x=>x.id===id)
  const periods = unique([...memberships.keys(),...all.map(x=>String(x.period ?? ''))]).sort((a,b)=>b.localeCompare(a,'zh',{numeric:true}))
  const change = (patch:Partial<typeof f>)=>{set({...f,...patch});select([])}
  const reset = ()=>change({...blankFilters,state:'全部'})
  const close = ()=>{open(id && returnFile || null);setReturnFile(undefined);if(id) navigate('ideas')}
  const go = (item:string)=>{setReturnFile(popup && typeof popup==='object'?popup:undefined);open(null);navigate('ideas',item)}
  const count = (test:(i:Proposal)=>boolean)=>selected.filter(test).length
  const facet = (key:'matrix'|'priority'|'source'|'period',value:string,label:string,n:number,description=label)=>
    <button key={value} aria-pressed={f[key]===value} aria-label={description+' · '+n+' 条'} className={f[key]===value?'selected':''} onClick={()=>change({[key]:f[key]===value?'':value,...(key==='priority'?{star:false}:{})})}>{label}<b>{n}</b></button>
  const openPeriod = (period:string)=>{open(null);show(views[0]);change({...blankFilters,state:'全部',period:String(period)})}
  const available = new Map(rows.filter(i=>decide && ['待审核','待调研'].includes(i.state) && !i.req && reviewable(i,user!,project!.role)).map(i=>[i.id,i.revision]))
  // A refreshed or newly hidden item is never included by a previous selection.
  const chosen = checks.filter(c=>available.get(c.id)===c.revision)
  const mayResearch=chosen.length>0 && chosen.every(c=>all.some(i=>i.id===c.id && i.state==='待审核'))
  const selectedIds = new Set(chosen.map(c=>c.id))
  return <main className="workspace ex-page">
    <div className="row wrap"><Seg label="提案来源" items={views} value={view} onChange={next=>{show(next);select([])}}/><span className="grow"/>
      {create&&(view===views[0]?<Btn icon={Plus} variant="primary" onClick={()=>open('create')}>新建提案</Btn>:<Btn icon={FileUp} variant="primary" onClick={()=>open('import')}>导入文件</Btn>)}
    </div>
    {view===views[1]?<div className="panel inset"><Table cols={['期次','提案文件','提交人','条数','时间','操作']} empty={<Empty title="还没有提案文件" detail={create?'可按期次导入 JSON 文件，保留原始内容与提交人。':'有导入权限的成员上传后，可在这里按期查看原文。'} action="导入文件" icon={FileText} onClick={create?()=>open('import'):undefined}/>}>
      {files.map(file=><tr key={file.id}><td>{periodLabel(file.period)}</td><td><button className="row textbtn" onClick={()=>open(file)}><FileText size={17} className="blue"/>{file.name}</button></td>
        <td><Who name={file.author}/></td><td>{file.count ?? file.ids?.length ?? '—'}</td><td>{dateTime(file.time)}</td><td><Link arrow onClick={()=>openPeriod(file.period)}>查看本期</Link></td></tr>)}
    </Table></div>:<div className="ideasLayout"><aside className="facets"><h4>提案池</h4>
      {ideaStates.map((state,i)=>{const Icon=icons[i];return <button key={state} aria-pressed={state===f.state} className={'sideitem '+(state===f.state?'selected':'')} onClick={()=>change({...blankFilters,state})}>
        <Icon size={14} className={hues[i]}/>{state}<span className="grow"/>{state==='全部'?all.length:all.filter(x=>x.state===state).length}</button>})}
      <h4>影响 × 成本</h4><div className="matrix ex-matrix"><span/>{costs.map(c=><span key={c}>成本{c}</span>)}
        {levels.map(level=><Fragment key={level}><span>影响{level}</span>{costs.map(cost=>facet('matrix',level+'/'+cost,'',count(x=>x.impact===level && x.cost===cost),'影响'+level+'、成本'+cost))}</Fragment>)}
      </div>
      <h4>优先级</h4><div className="row tiles">{priorities.map(p=>facet('priority',p,p,count(x=>(x.priority || '待评估')===p),'优先级'+p))}</div>
      <h4>来源</h4><div className="row tiles sourceGrid">{unique([...sources,...all.map(x=>x.source)]).map(s=>facet('source',s,s,count(x=>x.source===s)))}</div>
      {!!periods.length && <><h4>按期筛选</h4><div className="periods">{periods.map(p=>facet('period',p,labels.get(p) || periodLabel(p),counts.get(p) ?? 0))}</div></>}
    </aside>
    <section className="ideaMain"><div className="toolbar">
      <SearchBox label="搜索编号、标题、提出人" value={f.q} onChange={q=>change({q})}/>
      <Filter label="全部提出人" items={unique(all.map(i=>i.author))} width={132} value={f.author} onChange={author=>change({author})}/>
      <Filter label="全部标签" items={unique(all.map(i=>i.tag))} width={132} value={f.tag} onChange={tag=>change({tag})}/>
      <Btn icon={Star} className={f.star?'chosen':''} aria-pressed={f.star} onClick={()=>change({star:!f.star,priority:''})}>只看高优先级</Btn>
      <Seg label="排序" items={['按优先级','按时间']} value={f.sort} onChange={sort=>change({sort})}/><span className="grow"/><small>{rows.length} 条</small>
    </div>
    {!!chosen.length && <div className="batch row wrap"><b>已选 {chosen.length} 条{chosen.length===300 && '（已达上限）'}</b><Link onClick={()=>select([])}>取消选择</Link><span className="grow"/><Link onClick={()=>open('batch')}>批量处理</Link>{mayResearch && <Btn icon={Search} onClick={()=>open('research')}>转待调研</Btn>}</div>}
    <div className="panel ideaRows">{rows.length?rows.map(i=>{
      const active = selectedIds.has(i.id)
      return <div key={i.id} className="ideaRow" data-checked={active}>
        {decide?<Checkbox checked={active} disabled={!available.has(i.id) || (!active && chosen.length>=300)} aria-label={'选择 '+i.id} onCheckedChange={v=>select(v?[...chosen,ref(i)]:chosen.filter(c=>c.id!==i.id))}/>:<span/>}
        <span className="ideaId">{i.id} {i.priority==='高' && <Star size={13} className="favorite"/>}</span>
        <button className="ideaText" onClick={()=>go(i.id)}><b>{i.title}</b><small>{i.desc}</small><Tags idea={i} period={f.period}/></button>
        <div className="estimate"><b>{!i.priority || i.priority==='待评估'?'待评估':i.priority+'优先级'}</b><small>影响{ i.impact || '待评估'} · 成本{i.cost || '待评估'}</small></div>
        <Status state={i.state}/>
      </div>
    }):all.length?<Empty onClick={reset}/>:<Empty title="还没有提案" detail={create?'可以手动录入，或从提案文件按期次导入。':'当前角色无权提交或导入提案。其他成员提交后可在这里查看。'} icon={Sparkles} action="新建提案" onClick={create?()=>open('create'):undefined}/>}</div></section></div>}
    {id && (current?<Review key={id} current={current} close={close}/>:<Missing close={close}/>)}
    {popup==='create' && <Create close={close} done={()=>{change(blankFilters);close()}}/>}
    {popup==='import' && <Import close={close} done={file=>open(file)}/>}
    {(popup==='batch' || popup==='research') && <Batch direct={popup==='research'} items={chosen} close={close} done={()=>{select([]);close()}}/>}
    {popup && typeof popup==='object' && <Modal title="提案文件" close={close} submit="查看本期" onSubmit={()=>openPeriod(popup.period)}>
      <Reference id={periodLabel(popup.period)} title={popup.name}><Who name={popup.author}/>{dateTime(popup.time)}</Reference>
      {popup.itemIds && <small>文件中共 {popup.itemIds.length} 条，按编号合计 {popup.ids?.length ?? popup.count} 条提案。</small>}
      {popup.ids?.map(key=>{const i=all.find(item=>item.id===key);return i && <Link key={key} onClick={()=>go(key)} arrow>{key} · {i.title}{String(popup.period)!==String(i.period)?' · 复用自'+periodLabel(i.period):''}</Link>})}
      <FileSources file={popup}/>
      {popup.content?<details><summary>查看原文</summary><pre className="ex-original">{popup.content}</pre></details>:<small>没有可供查看的原文</small>}
    </Modal>}
  </main>
}

function FileSources({file,id}:{file:FileEntry;id?:string}) {
  if (!file.itemIds?.length || file.items?.length!==file.itemIds.length) return null
  const rows=file.items.map((item,index)=>({item,index,link:file.itemIds![index]})).filter(r=>!id || r.link===id)
  if (!rows.length) return null
  return <details><summary>{id?'本提案的来源条目':'逐条核对来源'} · {rows.length}</summary>
    <div className="ex-cases">{rows.map(({item,index,link})=><section className="ex-record" key={index}>
      <b>第 {index+1} 条 → {link}{item.externalId && ' · '+item.externalId}</b>
      <strong>{item.title}</strong><p>{item.desc}</p><small>{ratingsLabel(item)}</small>
      {item.observation && <Fact label="观察与样本">{item.observation}</Fact>}
      {item.suggestion && <Fact label="建议">{item.suggestion}</Fact>}
      {item.evidence && <Fact label="依据">{item.evidence}</Fact>}
    </section>)}</div>
  </details>
}
function Tags({idea:i,period}:{idea:Proposal;period?:string}) {
  return <div className="row tags"><Pill hue={['blue','jade','orange','violet'][sources.indexOf(i.source)]}>{i.source || '未标注来源'}</Pill>{i.tag && <Pill>{i.tag}</Pill>}<Pill>{periodLabel(period || i.period)}{period && period!==String(i.period) && ' · 复用'}</Pill></div>
}
function Ratings({idea:i}:{idea?:Proposal}) {
  return <><div className="pair"><Choice name="impact" label="影响" items={levels} empty="待评估" initial={i?.impact}/><Choice name="cost" label="成本" items={costs} initial={i?.cost} empty="待评估"/></div>
    <Choice name="priority" label="优先级" items={priorities} initial={i?.priority || '待评估'}/></>
}
function Create({close,done}: Dismiss & {done:()=>void}) {
  const {act,notify} = useDevflow()
  return <Modal title="新建提案" submit="提交提案" close={close} onSubmit={async f=>{
    const created = await act('proposal.create',f)
    notify('已提交 '+created.id);done()
  }}>
    <Input name="title" label="提案标题" maxLength={200} required placeholder="希望解决的具体问题"/>
    <Textarea name="desc" rows={3} label="提案说明" required placeholder="描述使用场景和希望达成的结果"/>
    <div className="pair"><Choice name="source" label="来源" items={sources} initial="团队建议"/><Input label="期次" name="period" maxLength={80}/></div>
    <Input name="tag" label="标签" maxLength={60}/>
    <details><summary>观察、建议与依据</summary><div className="fields"><Textarea label="观察与样本" name="observation"/><Textarea name="suggestion" label="建议"/><Input name="evidence" label="依据"/></div></details>
    <details><summary>影响、成本与优先级</summary><div className="fields"><Ratings/></div></details>
    <small>提交后由另一位有权限的成员审核。</small>
  </Modal>
}
function Import({close,done}: Dismiss & {done:(file:FileEntry)=>void}) {
  const {act,notify,data}=useDevflow()
  const [file,setFile] = useState<{name:string;content:string;items:Record<string,string>[]}>()
  const [period,setPeriod] = useState('')
  const [error,setError]=useState('')
  const info=importSummary(file?.items ?? [],data.proposals)
  return <Modal title="导入提案文件" submit="确认导入" close={close} disabled={!file} onSubmit={async()=>{
    if (!file) return
    const result = await act('proposal.import',{...file,period:period.trim()})
    notify(result.duplicate?'文件已导入，已定位原记录':'已关联 '+result.file.count+' 条提案');done(result.file)
  }}>
    <Input type="file" label="JSON 文件" accept=".json,application/json" required onChange={async e=>{
      const input=e.currentTarget
      const local=input.files?.[0]
      setError('');setFile(undefined);setPeriod('')
      if (!local) return
      try {
        if (local.size>2_000_000) throw new Error('文件过大，请按期次拆分')
        const content=await local.text()
        if (input.files?.[0]!==local) return
        const parsed=parseProposals(content)
        setFile({name:local.name,content,items:parsed.items});setPeriod(parsed.period)
      } catch (err) {if (input.files?.[0]===local) setError(errorText(err))}
    }}/>
    <Input label="期次" required maxLength={80} value={period} onChange={e=>setPeriod(e.target.value)}/>
    <small>使用 JSON 数组或包含 items 数组的对象。每条填写 title 和 desc，可带 externalId 用于跨期去重。文件原文会保留在项目内，请先移除私密信息。</small>
    {error && <div role="alert" className="red">{error}</div>}
    {file && <details open><summary>核对 {file.items.length} 条提案</summary>
      <small>按外部编号预计新建 {info.create} 条、复用 {info.reuse} 条，文件内重复 {info.repeated} 条。复用会保留原提案内容和评审结果，重复导入同一期同一文件不会新建提案。</small>
      <ol className="ex-original">{file.items.map((i,index)=><li key={index}><b>{i.title}</b>
        <small>{i.externalId && i.externalId+' · '}{info.labels[index]}</small><small>{i.desc}</small></li>)}</ol></details>}
  </Modal>
}
type BatchResult = {id:string;ok:boolean;result?:Proposal;error?:string}
function Batch({items,close,done,direct}:Dismiss & {items:Revision[];done:()=>void;direct:boolean}) {
  const {data,act,can} = useDevflow()
  const [targets] = useState(items)
  const [research] = useState(()=>items.every(t=>data.proposals.some(i=>i.id===t.id && i.state==='待审核')))
  const [action,setAction] = useState(research?'research':'')
  const [results,setResults] = useState<BatchResult[]>()
  if (results) return <Modal title="批量处理结果" close={done} cancel="完成">
    <b>已处理 {results.filter(r=>r.ok).length} / {results.length} 条</b>
    {results.map(r=><Fact key={r.id} label={r.id}>{r.ok?<>{r.result?.state} {r.result?.req && <ReqLink id={r.result.req}/>}</>:<span className="red">{r.error}</span>}</Fact>)}
  </Modal>
  return <Modal title={direct?'转待调研':'批量处理'} submit={direct?'确认转待调研 '+targets.length+' 条':'确认处理 '+targets.length+' 条'} danger={action==='reject'} disabled={!action} close={close} onSubmit={async f=>{
    const result = await act('proposal.batch',{action,items:targets,reason:f.reason})
    setResults(result.results)
  }}>
    {direct?<b>将选中的 {targets.length} 条提案转为待调研</b>:<Choice name="action" label="处理方式" empty={research?undefined:'请选择处理方式'} items={[...(research?[{label:'转为待调研',value:'research'}]:[]),{label:'未采纳',value:'reject'},...(can('request')?[{label:'按原文采纳入池',value:'adopt'}]:[])]} value={action} onChange={setAction}/>}
    <Textarea label="评审说明" name="reason" rows={2} required={action==='reject'} placeholder={action==='reject'?'请填写未采纳的原因':'记录判断依据与后续建议'}/>
    <small>仅处理下列选中项。修订冲突会逐条标明。{action==='adopt' && '每条将按原始标题和说明创建一条未排期需求。'}</small>
    {targets.map(t=>{const item=data.proposals.find(i=>i.id===t.id);return <Fact label={t.id} key={t.id}>{item?.title || '记录不可用'}{item?.revision!==t.revision && <small className="orange">修订有变化</small>}</Fact>})}
  </Modal>
}

function Review({current,close}:Dismiss & {current:Proposal}) {
  const {user,project,data,act,notify,navigate,can} = useDevflow()
  const [idea,setIdea] = useState(current)
  const [adopt,setAdopt] = useState(false)
  const [reason,setReason] = useState('')
  const reviewer = can('decide') && reviewable(idea,user!,project!.role)
  const pending = ['待审核','待调研'].includes(idea.state) && !idea.req
  const review = reviewer && pending
  const builds = proposalBuilds(idea,data.releases)
  const [selected,select] = useState('')
  const release = builds.find(b=>b.id===(selected || idea.release))
  const retro = reviewer && idea.state==='待复盘' && !!release
  const req = data.requirements.find(r=>r.id===idea.req)
  const files = data.files.filter(f=>f.ids?.includes(idea.id))
  const base = {revision:idea.revision,current:current.revision,onReload:()=>{setIdea(current);setAdopt(false);setReason('');select('')}}
  if (adopt) return <Modal key="adopt" {...base} title="采纳入池" close={()=>setAdopt(false)} submit="确认入池" onSubmit={async f=>{
    const result = await act('proposal.adopt',{...ref(idea),...f,reason,ends:terms(f.ends || '')})
    notify(result.req+' 已加入需求池');navigate('pool',result.req)
  }}>
    <Fact label="原提案">{idea.id} · {periodLabel(idea.period)} · {idea.author}</Fact>
    <Input name="title" label="需求标题" maxLength={200} defaultValue={idea.title} required/>
    <Textarea name="desc" label="需求说明" defaultValue={idea.desc} rows={4} required/>
    <div className="ex-options"><details><summary>评估与涉及端</summary><div className="fields"><Ratings idea={idea}/><Input label="涉及端" name="ends" placeholder="用逗号分隔"/><Input label="标签" name="tag" defaultValue={idea.tag}/></div></details>
    <details><summary>约定上线后复盘目标</summary><div className="fields"><Input label="基线" name="baseline" maxLength={1000}/><Input label="目标" name="target" maxLength={1000}/><Input label="观察期" name="window" maxLength={500}/><Input label="保护指标" name="guardrail" maxLength={1000} placeholder="例如，导出失败率不高于基线"/><small>基线和目标用于对照。上线后分别记录实际结果与保护指标，缺测请留空。</small></div></details></div>
    <Alert title="将创建一条未排期需求">保留原提案和提出人，之后可以从需求池安排版本。</Alert>
  </Modal>
  const label = review&&can('request')?'采纳入池':retro?'提交复盘':req?'查看关联需求':''
  return <Modal key={idea.revision} {...base} title={idea.state==='待复盘'?'提案复盘':'提案审核'} close={close} submit={label} onSubmit={async (f,intent)=>{
    if (review && !intent) return can('request')?setAdopt(true):undefined
    if (review && intent) {
      if (intent==='reject' && !reason.trim()) throw new Error('请先填写未采纳的原因')
      const res = await act('proposal.'+intent,{...ref(idea),reason})
      notify(idea.id+' · '+res.state);close()
    } else if (retro) {
      const res = await act('proposal.review',{...ref(idea),...f,releaseId:release.id})
      notify('已记录复盘 · '+res.state);close()
    } else if (req) navigate(req.version?'detail':'pool',req.id)
  }} extra={review && <><Btn type="submit" disabled={current.revision!==idea.revision} variant="danger" value="reject">未采纳</Btn>{idea.state==='待审核' && <Btn type="submit" disabled={current.revision!==idea.revision} value="research">转待调研</Btn>}</>}>
    <Reference id={idea.id} title={idea.title}><Status state={idea.state}/></Reference><Tags idea={idea}/>
    <Fact label="提出人">{idea.author} · {dateTime(idea.created || idea.time)}</Fact>
    {idea.externalId && idea.externalId!==idea.id && <Fact label="外部编号">{idea.externalId}</Fact>}
    <Fact label="评估">影响{idea.impact || '待评估'} · 成本{idea.cost || '待评估'}</Fact>
    <Fact label="优先级">{idea.priority || '待评估'}</Fact>
    <p>{idea.desc}</p>
    {idea.observation && <Fact label="观察与样本">{idea.observation}</Fact>}{idea.suggestion && <Fact label="建议">{idea.suggestion}</Fact>}
    <Fact label="依据">{idea.evidence || '尚未提供'}</Fact>
    {files.map(file=><details key={file.id}><summary>{file.name.includes(periodLabel(file.period))?'':periodLabel(file.period)+' · '}{file.name}</summary><small>{file.author} · {dateTime(file.time)}</small><FileSources file={file} id={idea.id}/><pre className="ex-original">{file.content || '未保留原文'}</pre></details>)}
    {idea.reason && <Fact label="评审说明">{idea.reason}</Fact>}
    {!!idea.history?.length && <details><summary>评审记录 · {idea.history.length}</summary>{idea.history.map((row,i)=><section key={i} className="ex-record"><b>{row.by} · {row.action==='proposal.adopt'?'采纳入池':row.action==='proposal.reject'?'未采纳':'转待调研'}</b><small>{dateTime(row.time)}</small>{row.reason && <p>{row.reason}</p>}
      {row.before && row.after && ratingsLabel(row.before)!==ratingsLabel(row.after) && <><Fact label="原评估">{ratingsLabel(row.before)}</Fact><Fact label="采纳时">{ratingsLabel(row.after)}</Fact></>}</section>)}</details>}
    {idea.req && <Fact label="关联需求"><ReqLink id={idea.req} full/></Fact>}
    {builds.length>1 && <Choice label="关联发布构建" name="releaseId" value={selected || idea.release} onChange={select}
      items={builds.map(b=>({value:b.id,label:b.version+' · '+b.build+(b.id===idea.release?' · 首次登记':'')}))}/>}
    {release && <Fact label="发布记录"><ReleaseLink release={release}/><small>{release.visibleAt?'用户可见 '+dateTime(release.visibleAt):'用户可见时间未记录'}{release.audience && ' · '+release.audience}</small>
      <small>登记范围 {release.requirements?.join('、')}{release.flags && ' · 开关 '+release.flags}</small></Fact>}
    {!release && req?.version && <Fact label="版本"><Link arrow onClick={()=>navigate('versions',req.version)}>{req.version}</Link></Fact>}
    {idea.state==='待复盘' && !release && <Alert tone="warning" title="暂时无法提交复盘">
      {idea.req?'发布登记未能匹配本提案和关联需求。':'此提案缺少关联需求。'}请联系项目负责人核对需求来源和发布登记。
    </Alert>}
    {pending && !reviewer && <small>{(idea.authorId?idea.authorId===user!.id:idea.author===user!.name)?'需由其他产品负责人或管理员审核。':'仅获评审权限的产品负责人或管理员可审核。'}</small>}
    {review && !can('request') && <small>当前角色可评审，采纳入池还需要创建需求的权限。</small>}
    {review && <Textarea label="原因" value={reason} onChange={e=>setReason(e.target.value)} rows={3} placeholder="说明当前判断和后续建议"/>}
    {idea.req && <details open={idea.state==='待复盘'}><summary>复盘目标</summary>
      <Fact label="基线">{idea.baseline ?? '未约定'}</Fact><Fact label="目标">{idea.target ?? '未约定'}</Fact>
      <Fact label="观察期">{idea.window || '未约定'}</Fact><Fact label="保护指标">{idea.guardrail || '未约定'}</Fact></details>}
    {idea.reviews?.map((r,i)=><RecordedReview key={i} review={r} builds={builds}/>)}
    {retro && <ObservationFields idea={idea} release={release}/>}
  </Modal>
}
