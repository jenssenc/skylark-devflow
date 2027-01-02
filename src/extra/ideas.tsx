import {hasDuty} from '../roles'
import {Section} from '../work/Section'
import { Fragment, useMemo, useState } from 'react'
import { CopyButton } from '@arc/copy-button/copy-button'
import {proposalFragments} from './proposalFragments'
import { CircleCheck, CircleDot, CircleMinus, FileText, FileUp, Inbox, Layers, Plus, Rocket, Search, Sparkles, Star } from 'lucide-react'
import { useDevflow, usePageState } from '../client'
import { OtherMatches, RecordLink, ReturnLink, Strip, useCompactLayout, useTabPanel } from '../work/controls'
import { PrototypeView } from '../work/Prototype'
import { useWork } from '../work/context'
import { Alert, Checkbox, Input, Textarea } from '../ui'
import { AttachmentLink, External } from '../work/controls'
import { AttachmentEditor, CriteriaEditor } from '../work/RequirementAttachments'
import { RequirementMarkdown, RequirementMarkdownEditor, markdownPlainSummary } from '../work/RequirementMarkdown'
import type { Attachment } from '../work/model'
import { Btn, Choice, command, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, ReqLink, SearchBox, Seg, Status, Table, Who, errorText, type Dismiss } from './common'
import { blankFilters, costs, dateTime, ideaList, ideaStates, importSummary, levels, ratingsLabel, parseProposals, periodCounts, periodLabel, periodLabels, periodMembers, priorities, proposalBuilds, ref, reviewable, sources, terms, unique, type Proposal, type Revision } from './model'
import { ObservationFields, RecordedReview, ReleaseLink } from './review'

const icons = [CircleDot,Search,Inbox,Rocket,CircleCheck,CircleMinus,Layers]
const hues = ['blue','jade','orange','violet','green','muted','']
const views = ['提案池','提案文件']
type FileEntry = {id:string;name:string;period:string;author:string;time:string;count:number;content?:string;ids?:string[];itemIds?:string[];items?:Partial<Proposal>[]}
type Popup = 'create'|'import'|'batch'|'research'|FileEntry|null

export default function Ideas() {
  const {data,project,id,navigate,user,can} = useDevflow()
  const create=can('proposal'),decide=can('decide')&&hasDuty(project!,'pm')
  const all = data.proposals as Proposal[]
  const files = data.files as FileEntry[]
  const {backFromRecord}=useWork()
  const [view,show] = usePageState('ideas.source',views[0])
  const [popup,open] = useState<Popup>(null)
  const [f,set] = usePageState('ideas.filters',blankFilters)
  const [checks,select] = useState<Revision[]>([])
  const compact=useCompactLayout()
  const [filtersOpen,setFiltersOpen]=useState(false)
  const [returnFile,setReturnFile] = useState<FileEntry>()
  const memberships = periodMembers(files)
  const labels = periodLabels(files,all)
  const filterSummary=[f.matrix&&'影响'+f.matrix.replace('/',' · 成本'),f.priority&&f.priority+'优先级',f.source,
    f.period&&(labels.get(f.period)||periodLabel(f.period)),f.author,f.tag,f.star&&'高优先级'].filter(Boolean)
  const {selected,rows,matching} = ideaList(all,f,memberships)
  const filtering=!!(f.q.trim()||f.author||f.tag||f.star||filterSummary.length)
  const otherState=matching.length&&matching.every(item=>item.state===matching[0].state)?matching[0].state:'全部'
  const counts = periodCounts(selected,memberships)
  const current = all.find(x=>x.id===id)
  const periods = unique([...memberships.keys(),...all.map(x=>String(x.period ?? ''))]).sort((a,b)=>b.localeCompare(a,'zh',{numeric:true}))
  const change = (patch:Partial<typeof f>)=>{set({...f,...patch});select([])}
  const reset = ()=>change({...blankFilters,state:f.state,sort:f.sort})
  const close = ()=>{open(id && returnFile || null);setReturnFile(undefined);if(id&&!backFromRecord())navigate('ideas')}
  const go = (item:string)=>{setReturnFile(popup && typeof popup==='object'?popup:undefined);open(null);navigate('ideas',item)}
  const count = (test:(i:Proposal)=>boolean)=>selected.filter(test).length
  const facet = (key:'matrix'|'priority'|'source'|'period',value:string,label:string,n:number,description=label)=>
    <button key={value} aria-pressed={f[key]===value} aria-label={description+' · '+n+' 条'} className={f[key]===value?'selected':''} onClick={()=>change({[key]:f[key]===value?'':value,...(key==='priority'?{star:false}:{})})}>{label}<b>{n}</b></button>
  const openPeriod = (period:string)=>{open(null);show(views[0]);change({...blankFilters,state:'全部',period:String(period)})}
  const available = new Map(rows.filter(i=>decide && ['待审核','待调研'].includes(i.state) && !i.req && reviewable(i,user!,project!)).map(i=>[i.id,i.revision]))
  // A refreshed or newly hidden item is never included by a previous selection.
  const chosen = checks.filter(c=>available.get(c.id)===c.revision)
  const mayResearch=chosen.length>0 && chosen.every(c=>all.some(i=>i.id===c.id && i.state==='待审核'))
  const selectedIds = new Set(chosen.map(c=>c.id))
  const search=<SearchBox label="搜索编号、标题、提出人" value={f.q} onChange={q=>change({q})}/>
  const stateCount=(state:string)=>state==='全部'?matching.length:matching.filter(i=>i.state===state).length
  const quick=f.state==='待调研'?'待审核':'待调研'
  return <main className="workspace ex-page">
    <div className="row wrap"><ReturnLink/><Seg label="提案来源" items={views} value={view} onChange={next=>{show(next);select([])}}/><span className="grow"/>
      {create&&(view===views[0]?<Btn icon={Plus} variant="primary" onClick={()=>open('create')}>新建提案</Btn>:<Btn icon={FileUp} variant="primary" onClick={()=>open('import')}>导入文件</Btn>)}
    </div>
    {view===views[1]?<div className="panel inset"><Table className="ideaFiles" cols={['期次','提案文件','提交人','条数','时间','操作']} empty={<Empty title="还没有提案文件" detail={create?'可按期次导入 JSON 文件，保留原始内容与提交人。':'有导入权限的成员上传后，可在这里按期查看原文。'} action="导入文件" icon={FileText} onClick={create?()=>open('import'):undefined}/>}>
      {files.map(file=><tr key={file.id} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea'))return;open(file)}}><td>{periodLabel(file.period)}</td><td><button className="row textbtn" onClick={()=>open(file)}><FileText size={17} className="blue"/>{file.name}</button></td>
        <td><Who name={file.author}/></td><td>{file.count ?? file.ids?.length ?? '—'}</td><td>{dateTime(file.time)}</td><td><Link arrow onClick={()=>openPeriod(file.period)}>查看本期</Link></td></tr>)}
    </Table></div>:<div className="ideasLayout"><aside className="facets"><h4>提案池</h4>
      {compact?<div className="row idea-state-quick">
        <Filter label="提案状态" all={false} items={ideaStates.map(value=>({value,label:value+' '+stateCount(value)}))} value={f.state} onChange={state=>change({state})}/>
        <Btn size="sm" onClick={()=>change({state:quick})}>{quick} {stateCount(quick)}</Btn>
      </div>:ideaStates.map((state,i)=>{const Icon=icons[i];return <button key={state} aria-pressed={state===f.state} className={'sideitem '+(state===f.state?'selected':'')} onClick={()=>change({state})}>
        <Icon size={14} className={hues[i]}/>{state}<span className="grow"/>{stateCount(state)}</button>})}
      <div className="idea-filter-bar row wrap">{compact&&search}
        <Btn size="sm" aria-expanded={filtersOpen} aria-controls="idea-filters" onClick={()=>setFiltersOpen(!filtersOpen)}>{filtersOpen?'收起筛选':'筛选条件'}{filterSummary.length>0&&' · '+filterSummary.length}</Btn>
        {!!filterSummary.length&&<div className="row idea-active"><small>{filterSummary.join(' · ')}</small><Link onClick={()=>change({matrix:'',priority:'',source:'',period:'',author:'',tag:'',star:false})}>清除</Link></div>}
      </div>
      <div id="idea-filters" className={filtersOpen?'is-open':''}>
      <h4>影响 × 成本</h4><div className="matrix ex-matrix"><span/>{costs.map(c=><span key={c}>成本{c}</span>)}
        {levels.map(level=><Fragment key={level}><span>影响{level}</span>{costs.map(cost=>facet('matrix',level+'/'+cost,'',count(x=>x.impact===level && x.cost===cost),'影响'+level+'、成本'+cost))}</Fragment>)}
      </div>
      <h4>优先级</h4><div className="row tiles">{priorities.map(p=>facet('priority',p,p,count(x=>(x.priority || '待评估')===p),'优先级'+p))}</div>
      <h4>来源</h4><div className="row tiles sourceGrid">{unique([...sources,...all.map(x=>x.source)]).map(s=>facet('source',s,s,count(x=>x.source===s)))}</div>
      {!!periods.length && <><h4>按期筛选</h4><div className="periods">{periods.map(p=>facet('period',p,labels.get(p) || periodLabel(p),counts.get(p) ?? 0))}</div></>}
      </div>
    </aside>
      <section className="ideaMain"><div className="toolbar" hidden={compact&&!filtersOpen}>
        {!compact&&search}
      <Filter label="全部提出人" items={unique(all.map(i=>i.author))} width={132} value={f.author} onChange={author=>change({author})}/>
      <Filter label="全部标签" items={unique(all.map(i=>i.tag))} width={132} value={f.tag} onChange={tag=>change({tag})}/>
      <Btn icon={Star} className={f.star?'chosen':''} aria-pressed={f.star} onClick={()=>change({star:!f.star,priority:''})}>只看高优先级</Btn>
      <Seg label="排序" items={['按优先级','按时间']} value={f.sort} onChange={sort=>change({sort})}/><span className="grow"/><small>{rows.length} 条</small>
    </div>
    {!!chosen.length && <div className="batch row wrap"><b>已选 {chosen.length} 条{chosen.length===300 && '（已达上限）'}</b><Link onClick={()=>select([])}>取消选择</Link><span className="grow"/><Link onClick={()=>open('batch')}>批量处理</Link>{mayResearch && <Btn icon={Search} onClick={()=>open('research')}>转待调研</Btn>}</div>}
    <div className="panel ideaRows">{rows.length?rows.map(i=>{
      const active = selectedIds.has(i.id)
      return <div key={i.id} className="ideaRow" data-checked={active} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea,[role=checkbox]'))return;go(i.id)}}>
        {decide?<Checkbox checked={active} disabled={!available.has(i.id) || (!active && chosen.length>=300)} aria-label={'选择 '+i.id} onCheckedChange={v=>select(v?[...chosen,ref(i)]:chosen.filter(c=>c.id!==i.id))}/>:<span/>}
        <span className="ideaId">{i.id} {i.priority==='高' && <Star size={13} className="favorite"/>}</span>
        <button className="ideaText" onClick={()=>go(i.id)}><b>{i.title}</b><small>{markdownPlainSummary(i.desc)}</small><Tags idea={i} period={f.period}/></button>
        <div className="estimate"><b>{!i.priority || i.priority==='待评估'?'待评估':i.priority+'优先级'}</b><small>影响{ i.impact || '待评估'} · 成本{i.cost || '待评估'}</small></div>
        <Status state={i.state}/>
      </div>
    }):!all.length?<Empty title="还没有提案" detail={create?'可以手动录入，或从提案文件按期次导入。':'当前角色无权提交或导入提案。其他成员提交后可在这里查看。'} icon={Sparkles} action="新建提案" onClick={create?()=>open('create'):undefined}/>:
      filtering&&matching.length?<OtherMatches current={f.state} target={otherState} count={matching.length} result=".ideaText" show={()=>change({state:otherState})} clear={reset}/>:
      filtering?<Empty onClick={reset}/>:<Empty icon={Inbox} title={'「'+f.state+'」暂无提案'} detail="" action="查看全部提案" onClick={()=>change({state:'全部'})}/>}</div></section></div>}
    {id && (current?<Review key={id} current={current} close={close}/>:<Missing close={close}/>)}
    {popup==='create' && <Create close={close} done={()=>{change(blankFilters);close()}}/>}
    {popup==='import' && <Import close={close} done={file=>open(file)}/>}
    {(popup==='batch' || popup==='research') && <Batch direct={popup==='research'} items={chosen} close={close} done={()=>{select([]);close()}}/>}
    {popup && typeof popup==='object' && <Modal size="wide" title="提案文件" close={close} submit="查看本期" onSubmit={()=>openPeriod(popup.period)}>
      <Reference id={periodLabel(popup.period)} title={popup.name}><Who name={popup.author}/>{dateTime(popup.time)}</Reference>
      {popup.itemIds && <small>文件中共 {popup.itemIds.length} 条，按编号合计 {popup.ids?.length ?? popup.count} 条提案。</small>}
      {popup.ids?.map(key=>{const i=all.find(item=>item.id===key);return i && <Link key={key} onClick={()=>go(key)} arrow>{key} · {i.title}{String(popup.period)!==String(i.period)?' · 复用自'+periodLabel(i.period):''}</Link>})}
      <FileSources file={popup}/>
      {popup.content?<Section title="文件原文"><pre className="ex-original">{popup.content}</pre></Section>:<small>没有可供查看的原文</small>}
    </Modal>}
  </main>
}

function SourceText({file,id}:{file:FileEntry;id:string}){
  const content=file.content??''
  const matches=useMemo(()=>proposalFragments(content,file.itemIds??[],id),[content,file.itemIds,id])
  if(!content)return <small>未保留原文</small>
  return <div className="idea-source-text">
    {matches.length?matches.map(({start,end,index})=><pre key={start} className="ex-original" aria-label={id+' · 第 '+(index+1)+' 条原文'}>{content.slice(start,end)}</pre>):
      <small>原文件与条目编号无法一一对应。请在整期原文中核对 {id}。</small>}
    <RecordLink title={'整期原文 · '+file.name} label="查看整期原文">
      <small>{matches.length?id+' · 已标出 '+matches.length+' 条原文':'未定位到 '+id}</small>
      <pre className="ex-original idea-whole-file" tabIndex={0}>{matches.map(({start,end},i)=><Fragment key={start}>
        {content.slice(i?matches[i-1].end:0,start)}<mark ref={node=>{if(node&&!i)requestAnimationFrame(()=>node.isConnected&&node.scrollIntoView({block:'start'}))}}>{content.slice(start,end)}</mark>
      </Fragment>)}{content.slice(matches.at(-1)?.end??0)}</pre>
    </RecordLink>
  </div>
}
function FileSources({file,id}:{file:FileEntry;id?:string}) {
  const {project} = useDevflow()
  if (!file.itemIds?.length || file.items?.length!==file.itemIds.length) return null
  const rows=file.items.map((item,index)=>({item,index,link:file.itemIds![index]})).filter(r=>!id || r.link===id)
  if (!rows.length) return null
  const pid = project?.id ?? ''
  return <Section title={<>{id?'本提案的来源条目':'逐条核对来源'} · {rows.length}</>}>
    <div className="ex-cases">{rows.map(({item,index,link})=><section className="ex-record" key={index}>
      <b>第 {index+1} 条 → {link}{item.externalId && item.externalId!==link && ' · '+item.externalId}</b>
      <strong>{item.title}</strong>
      {item.desc ? <RequirementMarkdown text={item.desc} projectId={pid} compact/> : null}
      <small>{ratingsLabel(item)}</small>
      {item.observation && <Fact label="观察与样本"><RequirementMarkdown text={item.observation} projectId={pid} compact/></Fact>}
      {item.suggestion && <Fact label="建议"><RequirementMarkdown text={item.suggestion} projectId={pid} compact/></Fact>}
      {item.evidence && <Fact label="依据"><RequirementMarkdown text={item.evidence} projectId={pid} compact/></Fact>}
    </section>)}</div>
  </Section>
}
function Tags({idea:i,period}:{idea:Proposal;period?:string}) {
  return <div className="row tags"><Pill hue={['blue','jade','orange','violet'][sources.indexOf(i.source)]}>{i.source || '未标注来源'}</Pill>{i.tag && <Pill>{i.tag}</Pill>}<Pill>{periodLabel(period || i.period)}{period && period!==String(i.period) && ' · 复用'}</Pill></div>
}
function Ratings({idea:i}:{idea?:Proposal}) {
  return <div className="df-triple">
    <Choice name="impact" label="影响" items={levels} empty="待评估" initial={i?.impact}/>
    <Choice name="cost" label="成本" items={costs} initial={i?.cost} empty="待评估"/>
    <Choice name="priority" label="优先级" items={priorities} initial={i?.priority || '待评估'}/>
  </div>
}
function Create({close,done}: Dismiss & {done:()=>void}) {
  const {notify,project,can} = useDevflow()
  const [desc,setDesc] = useState('')
  const [criteriaRows,setCriteriaRows] = useState<string[]>([''])
  const [attachments,setAttachments] = useState<Attachment[]>([])
  const [uploadingDesc,setUploadingDesc] = useState(false)
  const [uploadingFiles,setUploadingFiles] = useState(false)
  const [pendingLink,setPendingLink] = useState(false)
  const canAttach = can('proposal') || can('request')
  const busyUpload = uploadingDesc || uploadingFiles
  return <Modal size="doc" watchFields dirty={!!desc||criteriaRows.some(Boolean)||!!attachments.length||busyUpload||pendingLink} title="新建提案" submit={busyUpload?'上传中…':'提交提案'} disabled={busyUpload} close={close} onSubmit={f=>{
    if (!desc.trim()) throw new Error('请填写提案说明')
    if (busyUpload) throw new Error('图片或附件正在上传，请等待完成后再提交')
    if (pendingLink) throw new Error('请先点击「确认添加」或取消未完成的外链附件')
    const criteria = unique(criteriaRows.map(s=>s.trim()))
    const normalizedAttachments = attachments.map(a=>({name:a.name,url:a.url}))
    return command('proposal.create',{
      ...f,
      desc,
      ...(criteria.length?{criteria}:{}),
      ...(normalizedAttachments.length?{attachments:normalizedAttachments}:{}),
    },created=>{
      notify('已提交 '+created.id);done()
    })
  }}>
    <div className="idea-adopt-doc">
      <Input name="title" label="提案标题" maxLength={200} required placeholder="希望解决的具体问题"/>
      <div className="df-triple"><Choice name="source" label="来源" items={sources} initial="团队建议"/><Input label="期次" name="period" maxLength={80}/><Input name="tag" label="标签" maxLength={60}/></div>
      <div className="idea-editor-block">
        <div className="bug-report-editor-head"><b>提案说明</b><small>支持 Markdown、富文本、HTML 片段预览{canAttach?'，可直接粘贴截图或插入 HTML 原型 / 文档':''}</small></div>
        <RequirementMarkdownEditor label="提案说明" projectId={canAttach?(project?.id ?? ''):''} value={desc} onChange={setDesc} onUploadingChange={setUploadingDesc} compact showTemplate allowFiles={canAttach} placeholder="描述背景、使用场景、具体方案和希望达成的结果（支持 Markdown / HTML 原型片段）..."/>
      </div>
      <div className="idea-adopt-extras">
        <CriteriaEditor rows={criteriaRows} onChange={setCriteriaRows}/>
        <div className="work-req-extras-col">
          <div className="work-req-section">
            <div className="work-req-section-head"><div className="row"><b>设计稿链接</b><small>可选 · 便于评审直接核对原型或设计稿</small></div></div>
            <Input name="design" label="设计稿" type="url" placeholder="https://"/>
          </div>
          {project && canAttach && <AttachmentEditor projectId={project.id} items={attachments} onChange={setAttachments} onUploadingChange={setUploadingFiles} onPendingLinkChange={setPendingLink}/>}
        </div>
      </div>
      <div className="idea-adopt-extras">
        <Section title="观察、建议与依据" hint="选填">
          <div className="df-columns"><Textarea rows={2} label="观察与样本" name="observation"/><Textarea rows={2} name="suggestion" label="建议"/></div>
          <Input name="evidence" label="依据"/>
        </Section>
        <Section title="影响、成本与优先级"><Ratings/></Section>
      </div>
      <small>提交后由另一位有权限的成员审核。</small>
    </div>
  </Modal>
}
function Import({close,done}: Dismiss & {done:(file:FileEntry)=>void}) {
  const {notify,data}=useDevflow()
  const [file,setFile] = useState<{name:string;content:string;items:Record<string,string>[]}>()
  const [period,setPeriod] = useState('')
  const [error,setError]=useState('')
  const info=importSummary(file?.items ?? [],data.proposals)
  return <Modal title="导入提案文件" submit="确认导入" close={close} disabled={!file} onSubmit={()=>{
    if (!file) return
    return command('proposal.import',{...file,period:period.trim()},result=>{
      notify(result.duplicate?'文件已导入，已定位原记录':'已关联 '+result.file.count+' 条提案');done(result.file)
    })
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
    {file && <Section title={<>核对 {file.items.length} 条提案</>}>
      <small>按外部编号预计新建 {info.create} 条、复用 {info.reuse} 条，文件内重复 {info.repeated} 条。复用会保留原提案内容和评审结果，重复导入同一期同一文件不会新建提案。</small>
      <ol className="ex-original">{file.items.map((i,index)=><li key={index}><b>{i.title}</b>
        <small>{i.externalId && i.externalId+' · '}{info.labels[index]}</small><small>{i.desc}</small></li>)}</ol></Section>}
  </Modal>
}
type BatchResult = {id:string;ok:boolean;result?:Proposal;error?:string}
function Batch({items,close,done,direct}:Dismiss & {items:Revision[];done:()=>void;direct:boolean}) {
  const {data,can} = useDevflow()
  const [targets] = useState(items)
  const [research] = useState(()=>items.every(t=>data.proposals.some(i=>i.id===t.id && i.state==='待审核')))
  const [action,setAction] = useState(research?'research':'')
  const [results,setResults] = useState<BatchResult[]>()
  if (results) return <Modal title="批量处理结果" close={done} cancel="完成">
    <b>已处理 {results.filter(r=>r.ok).length} / {results.length} 条</b>
    {results.map(r=><Fact key={r.id} label={r.id}>{r.ok?<>{r.result?.state} {r.result?.req && <ReqLink id={r.result.req}/>}</>:<span className="red">{r.error}</span>}</Fact>)}
  </Modal>
  return <Modal title={direct?'转待调研':'批量处理'} submit={direct?'确认转待调研 '+targets.length+' 条':'确认处理 '+targets.length+' 条'} danger={action==='reject'} disabled={!action} close={close}
    onSubmit={f=>command('proposal.batch',{action,items:targets,reason:f.reason},result=>setResults(result.results))}>
    {direct?<b>将选中的 {targets.length} 条提案转为待调研</b>:<Choice name="action" label="处理方式" empty={research?undefined:'请选择处理方式'} items={[...(research?[{label:'转为待调研',value:'research'}]:[]),{label:'未采纳',value:'reject'},...(can('request')?[{label:'按原文采纳入池',value:'adopt'}]:[])]} value={action} onChange={setAction}/>}
    <Textarea label="评审说明" name="reason" rows={2} required={action==='reject'} placeholder={action==='reject'?'请填写未采纳的原因':'记录判断依据与后续建议'}/>
    <small>仅处理下列选中项。修订冲突会逐条标明。{action==='adopt' && '每条将按原始标题和说明创建一条未排期需求。'}</small>
    {targets.map(t=>{const item=data.proposals.find(i=>i.id===t.id);return <Fact label={t.id} key={t.id}>{item?.title || '记录不可用'}{item?.revision!==t.revision && <small className="orange">修订有变化</small>}</Fact>})}
  </Modal>
}

// Older proposals kept HTML steps among regular attachments. An explicit
// empty list means the author removed them from the prototype.
function withSteps(p:Proposal) {
  return p.prototypes?p:{...p,prototypes:p.attachments?.filter(a=>a.mime?.split(';')[0]==='text/html')}
}

export function Review({current,close}:Dismiss & {current:Proposal}) {
  const {user,project,data,notify,can} = useDevflow()
  const {go:navigate,data:work}=useWork()
  const [tab,setTab]=useState(0)
  const panel=useTabPanel(tab)
  const [idea,setIdea] = useState(current)
  const [adopt,setAdopt] = useState(false)
  const [adoptDesc,setAdoptDesc] = useState(current.desc || '')
  const [adoptCriteria,setAdoptCriteria] = useState<string[]>(() => current.criteria?.length ? [...current.criteria] : [''])
  const [adoptAttachments,setAdoptAttachments] = useState<Attachment[]>(() => (current.attachments ?? []).map(a => ({ ...a })))
  const [uploadingAdopt,setUploadingAdopt] = useState(false)
  const [uploadingAdoptFiles,setUploadingAdoptFiles] = useState(false)
  const [pendingAdoptLink,setPendingAdoptLink] = useState(false)
  const [reason,setReason] = useState('')
  const [reviewEdited,setReviewEdited]=useState(false)
  const reviewer = can('decide') && reviewable(idea,user!,project!)
  const pending = ['待审核','待调研'].includes(idea.state) && !idea.req
  const review = reviewer && pending
  const builds = proposalBuilds(idea,data.releases)
  const [selected,select] = useState('')
  const release = builds.find(b=>b.id===(selected || idea.release))
  const retro = reviewer && idea.state==='待复盘' && !!release
  const original = work.requirements.find(r=>r.id===idea.req && r.source===idea.id)
  const req = original?.mergedInto ? work.requirements.find(r=>r.id===original.mergedInto &&
    r.mergedFrom?.some(old=>old.id===original.id && old.source===idea.id)) : original
  const canSupplement = can('proposal') && !!user && current.authorId===user.id && !current.file &&
    current.state==='待审核' && !current.req && !work.requirements.some(r=>r.source===current.id)
  // Review the live linked requirement without editing or copying it back to the proposal.
  const proposal = {initial:withSteps(idea),current:withSteps(current),editable:canSupplement,saved:setIdea}
  const preview = req ?? {id:idea.id,prototypeTitle:idea.prototypeTitle,prototypeRules:idea.prototypeRules,
    prototypeCopy:idea.prototypeCopy,prototypeBody:idea.prototypeBody,prototypes:proposal.initial.prototypes}
  const files = data.files.filter(f=>f.ids?.includes(idea.id)||f.id===idea.file)
  const linked=req??work.requirements.find(row=>row.id===idea.req)
  const resetAdoptDraft = (target: Proposal) => {
    setAdoptDesc(target.desc || '')
    setAdoptCriteria(target.criteria?.length ? [...target.criteria] : [''])
    setAdoptAttachments((target.attachments ?? []).map(a => ({ ...a })))
    setPendingAdoptLink(false)
  }
  const base = {revision:idea.revision,current:current.revision,onReload:()=>{setIdea(current);setTab(0);setAdopt(false);resetAdoptDraft(current);setReason('');select('')}}
  const busyAdopt = uploadingAdopt || uploadingAdoptFiles
  if (adopt) return <Modal key="adopt" size="doc" {...base} watchFields dirty={busyAdopt||pendingAdoptLink||adoptDesc!==(idea.desc||'')||
      JSON.stringify(adoptCriteria)!==JSON.stringify(idea.criteria?.length?idea.criteria:[''])||JSON.stringify(adoptAttachments)!==JSON.stringify(idea.attachments??[])} title="采纳入池" close={()=>setAdopt(false)} submit={busyAdopt?'上传中…':'确认入池'} disabled={busyAdopt} onSubmit={f=>{
    if (!adoptDesc.trim()) throw new Error('请填写需求说明')
    if (busyAdopt) throw new Error('图片或附件正在上传，请等待完成后再提交')
    if (pendingAdoptLink) throw new Error('请先点击「确认添加」或取消未完成的外链附件')
    const criteria = unique(adoptCriteria.map(s=>s.trim()))
    const normalizedAttachments = adoptAttachments.map(a=>({name:a.name,url:a.url}))
    return command('proposal.adopt',{...ref(idea),...f,desc:adoptDesc,criteria,attachments:normalizedAttachments,reason,ends:terms(f.ends || '')},result=>{
      notify(result.req+' 已加入需求池');navigate('pool',result.req,true)
    })
  }}>
    <div className="idea-adopt-doc">
      <div className="idea-adopt-origin">
        <span className="pill gray">{idea.id}</span>
        <span>{periodLabel(idea.period)}</span>
        <span>·</span>
        <Who name={idea.author}/>
      </div>
      <Input name="title" label="需求标题" maxLength={200} defaultValue={idea.title} required/>
      <div className="idea-editor-block">
        <div className="bug-report-editor-head"><b>需求说明</b><small>支持 Markdown、富文本、HTML 片段预览及直接插入截图、HTML 原型与文档</small></div>
        <RequirementMarkdownEditor label="需求说明" projectId={project?.id ?? ''} value={adoptDesc} onChange={setAdoptDesc} onUploadingChange={setUploadingAdopt}/>
      </div>
      <div className="idea-adopt-extras">
        <CriteriaEditor rows={adoptCriteria} onChange={setAdoptCriteria}/>
        <div className="work-req-extras-col">
          <div className="work-req-section">
            <div className="work-req-section-head"><div className="row"><b>设计稿链接</b><small>可选 · 自动沿用原提案并带入入池需求</small></div></div>
            <Input name="design" label="设计稿" type="url" defaultValue={idea.design || ''} placeholder="https://"/>
          </div>
          {project && <AttachmentEditor projectId={project.id} items={adoptAttachments} onChange={setAdoptAttachments} onUploadingChange={setUploadingAdoptFiles} onPendingLinkChange={setPendingAdoptLink}/>}
        </div>
      </div>
      <div className="idea-adopt-extras">
        <Section title="评估与涉及端">
          <Ratings idea={idea}/>
          <div className="df-columns"><Input label="涉及端" name="ends" placeholder="用逗号分隔"/><Input label="标签" name="tag" defaultValue={idea.tag}/></div>
        </Section>
        <Section title="约定上线后复盘目标" hint="选填">
          <div className="df-columns">
            <Input label="基线" name="baseline" maxLength={1000}/><Input label="目标" name="target" maxLength={1000}/>
            <Input label="观察期" name="window" maxLength={500}/><Input label="保护指标" name="guardrail" maxLength={1000} placeholder="例如，导出失败率不高于基线"/>
          </div>
          <small>基线和目标用于对照。上线后分别记录实际结果与保护指标，缺测请留空。</small>
        </Section>
      </div>
      <Alert title="将创建一条未排期需求">保留原提案和提出人，之后可以从需求池安排版本。</Alert>
    </div>
  </Modal>
  const label = review&&can('request')?'采纳入池':retro?(tab?'返回复盘':'提交复盘'):req?'查看关联需求':''
  const hasInsights = !!(idea.observation || idea.suggestion)
  return <Modal key={idea.revision} size="doc" {...base} title={idea.state==='待复盘'?'提案复盘':'提案审核'} dirty={!!reason.trim()||reviewEdited} close={close} submit={label} onSubmit={(f,intent)=>{
    if (review && !intent) {
      if (!can('request')) return undefined
      resetAdoptDraft(idea)
      setAdopt(true)
      return undefined
    }
    if (review && intent) {
      if (intent==='reject' && !reason.trim()) {setTab(0);throw new Error('请先填写未采纳的原因')}
      return command('proposal.'+intent,{...ref(idea),reason},res=>{notify(idea.id+' · '+res.state);close()})
    } else if (retro) {
      if(tab){setTab(0);return}
      return command('proposal.review',{...ref(idea),...f,releaseId:release.id},res=>{notify('已记录复盘 · '+res.state);close()})
    } else if (req) navigate(req.version?'detail':'pool',req.id)
  }} extra={review && <><Btn type="submit" disabled={current.revision!==idea.revision} variant="danger" value="reject">未采纳</Btn>{idea.state==='待审核' && <Btn type="submit" disabled={current.revision!==idea.revision} value="research">转待调研</Btn>}</>}>
    <div className="idea-review-doc">
      <div className="idea-review-head">
        <div className="row wrap idea-review-top">
          <b>{idea.id}</b>
          <Status state={idea.state}/>
          {idea.externalId && idea.externalId!==idea.id && <Pill>{idea.externalId}</Pill>}
          <span className="grow"/>
          <Who name={idea.author}/>
          <small className="idea-review-time">{dateTime(idea.created || idea.time)}</small>
        </div>
        <div className="row wrap idea-review-switch">
          <h2 className="idea-review-title">{idea.title}</h2>
          <Strip labels={['提案详情','原型与规则']} active={tab} onChange={setTab} panelId={panel.id}/>
        </div>
        {!tab&&<div className="idea-review-meta">
          <Tags idea={idea}/>
          <div className="row wrap idea-review-facts">
            <span><b>影响</b>　{idea.impact || '待评估'}</span>
            <span><b>成本</b>　{idea.cost || '待评估'}</span>
            <span><b>优先级</b>　{idea.priority || '待评估'}</span>
            {idea.design && <span><b>设计稿</b>　<External url={idea.design}>查看原页</External></span>}
            {idea.req && <span><b>关联需求</b>　<ReqLink id={req?.id??idea.req} full/></span>}
            {original?.mergedInto && req && <span><b>原需求</b>　<ReqLink id={original.id}/></span>}
            {!release && req?.version && <span><b>版本</b>　<Link arrow onClick={()=>navigate('versions',req.version)}>{req.version}</Link></span>}
          </div>
        </div>}
      </div>
      <div {...panel} className="idea-review-panel">
      {tab===1&&(idea.req&&!req?<Alert title="关联需求暂不可用，请核对项目和查看权限。" tone="warning"/>:
        <PrototypeView key={preview.id} r={preview} proposal={proposal}/>)}
      <div className="idea-review-details" hidden={tab!==0}>
      <article className="prose idea-review-prose">
        {idea.desc ? <RequirementMarkdown text={idea.desc} projectId={project?.id ?? ''}/> : <p className="noteText">暂无提案说明</p>}
        {!!idea.attachments?.length && <div className="row tags wrap work-detail-files">
          {idea.attachments.map((a,i)=><AttachmentLink key={a.id??a.url+'-'+i} attachment={a}/>)}
        </div>}
        {!!idea.criteria?.length && <div className="idea-review-criteria">
          <h3>验收条款</h3>
          <ul>{idea.criteria.map(c=><li key={c}>{c}</li>)}</ul>
        </div>}
      </article>

      {hasInsights && <div className={'idea-review-insights'+(idea.observation && idea.suggestion ? ' is-pair' : '')}>
        {idea.observation && <section className="idea-review-block"><h3>观察与样本</h3><RequirementMarkdown text={idea.observation} projectId={project?.id ?? ''}/></section>}
        {idea.suggestion && <section className="idea-review-block"><h3>建议</h3><RequirementMarkdown text={idea.suggestion} projectId={project?.id ?? ''}/></section>}
      </div>}

      <section className="idea-review-block">
        <h3>依据</h3>
        {idea.evidence ? <RequirementMarkdown text={idea.evidence} projectId={project?.id ?? ''}/> : <p className="noteText">尚未提供</p>}
      </section>

      {idea.reason && <Alert title="评审说明" tone="info">{idea.reason}</Alert>}

      {builds.length>1 && <Choice label="关联发布构建" name="releaseId" value={selected || idea.release} onChange={select}
        items={builds.map(b=>({value:b.id,label:b.version+' · '+b.build+(b.id===idea.release?' · 首次登记':'')}))}/>}
      {release && <Fact label="发布记录"><ReleaseLink release={release}/><small>{release.visibleAt?'用户可见 '+dateTime(release.visibleAt):'用户可见时间未记录'}{release.audience && ' · '+release.audience}</small>
        <small>登记范围 {release.requirements?.join('、')}{release.flags && ' · 开关 '+release.flags}</small></Fact>}
      {idea.state==='待复盘' && !release && <Alert tone="warning" title="核对发布记录">
          <p>{idea.req?'发布登记与本提案、关联需求不匹配。':'缺少关联需求。'}请联系项目负责人核对原提案编号、采纳生成的需求和实际发布登记。核对后再提交复盘。</p>
          <div className="row wrap">{linked&&<ReqLink id={linked.id}/>}{linked?.version&&<Link onClick={()=>navigate('versions',linked.version)}>核对版本 {linked.version}</Link>}
            <CopyButton label="复制提案编号" value={idea.id}/></div>
        </Alert>}
      {pending && !reviewer && <small>{(idea.authorId?idea.authorId===user!.id:idea.author===user!.name)?'需由其他产品负责人或管理员审核。':'仅获评审权限的产品负责人或管理员可审核。'}</small>}
      {review && !can('request') && <small>当前角色可评审，采纳入池还需要创建需求的权限。</small>}
      {review && <div className="idea-review-decision"><Textarea label="原因" value={reason} onChange={e=>setReason(e.target.value)} rows={3} placeholder="说明当前判断和后续建议"/></div>}
      {idea.req && <Section title="复盘目标">
        <Fact label="基线">{idea.baseline ?? '未约定'}</Fact><Fact label="目标">{idea.target ?? '未约定'}</Fact>
        <Fact label="观察期">{idea.window || '未约定'}</Fact><Fact label="保护指标">{idea.guardrail || '未约定'}</Fact></Section>}
      {retro && <fieldset className="ex-fieldset fields" disabled={tab!==0}><ObservationFields idea={idea} release={release} onDraft={setReviewEdited}/></fieldset>}
      {idea.reviews?.map((r,i)=><RecordedReview key={i} review={r} builds={builds}/>)}
      {!!idea.history?.length && <Section title={<>评审记录 · {idea.history.length}</>}>{idea.history.map((row,i)=><section key={i} className="ex-record"><b>{row.by} · {row.action==='proposal.adopt'?'采纳入池':row.action==='proposal.reject'?'未采纳':'转待调研'}</b><small>{dateTime(row.time)}</small>{row.reason && <p>{row.reason}</p>}
        {row.before && row.after && ratingsLabel(row.before)!==ratingsLabel(row.after) && <><Fact label="原评估">{ratingsLabel(row.before)}</Fact><Fact label="采纳时">{ratingsLabel(row.after)}</Fact></>}</section>)}</Section>}
      {files.map(file=><Section key={file.id} title={<>{file.name.includes(periodLabel(file.period))?'':periodLabel(file.period)+' · '}{file.name}</>}><small>{file.author} · {dateTime(file.time)}</small><FileSources file={file} id={idea.id}/><SourceText file={file} id={idea.id}/></Section>)}
      </div></div>
    </div>
  </Modal>
}
