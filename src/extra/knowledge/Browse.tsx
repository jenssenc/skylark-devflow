import {Bot, ChevronRight, FileText, History, LockKeyhole, Pencil} from 'lucide-react'
import {useDevflow, usePageState} from '../../client'
import {knowledgeMatch, type KnowledgeEntry} from '../../knowledge'
import {Btn, Empty, Filter, Link, Pill} from '../common'
import {Badge, Cases, Head, Meta, Source, Versions, shortDate, useLibrary, visibility} from './shared'

function EditAction({id}:{id:string}){
  const {kb,session,edit}=useLibrary()
  const draft=kb.drafts.some(d=>d.id===id)||session.edits.has(id)
  return kb.manage?<Btn icon={Pencil} onClick={()=>edit(id)}>{draft?'继续编辑':id==='intro'?'编辑概览':'编辑规则'}</Btn>:null
}

function RuleRow({row,summary=false}:{row:KnowledgeEntry;summary?:boolean}){
  const {kb,session,open}=useLibrary()
  const draft=kb.drafts.some(d=>d.id===row.id)||session.edits.has(row.id)
  return <button type="button" className="kbRuleRow" data-kb-row={row.id} onClick={()=>open(row)}>
    <span className="kbRowLead"><FileText size={16}/><span>{row.title}
      {summary&&<small>{row.topic||'项目概览'} · {row.body}</small>}
    </span></span>
    {draft&&kb.manage&&<Pill>有草稿</Pill>}
    {row.phase==='plan'?<Badge phase={row.phase}/>:!summary&&<small>{row.topic}</small>}<ChevronRight size={15}/>
  </button>
}

function BackLink(){
  const {origin,back}=useDevflow()
  const {go}=useLibrary()
  const from=origin?.page==='skills'&&origin.id.startsWith('kb:')?origin:undefined
  const title=from?.values.get('kb-query')?'返回搜索结果':from?.id==='kb:sources'?'返回来源与版本':from?.id.startsWith('kb:rule:')?'返回上一条':'项目概览'
  return <Link onClick={()=>from&&back()||go('home')}>{title}</Link>
}

function Overview(){
  const {project,origin}=useDevflow()
  const {kb,session,open,go,edit,topics}=useLibrary()
  const intro=kb.records.find(r=>r.id==='intro')
  const common=kb.records.filter(r=>r.phase==='live').slice(0,4)
  const drafts=new Map(kb.drafts.map(d=>[d.id,d.title]))
  session.edits.forEach((r,key)=>{if(key===r.id&&(r.body.trim()||r.title.trim()))drafts.set(r.id,r.title)})
  drafts.delete('intro')
  return <article className="panel kbPaper">
    {origin?.page==='skills'&&(origin.values.get('kb-query')||origin.id==='kb:sources')?<div className="kbPath"><BackLink/></div>:null}
    <Head title={intro?.title||project!.name} meta={intro?<Meta row={intro}/>:<small>待填写</small>} action={<EditAction id="intro"/>}/>
    <p className="kbText">{intro?.body||'尚未填写项目介绍。'}</p>
    {kb.manage&&drafts.size>0&&<section className="kbBlock"><h3>我的草稿</h3>
      {[...drafts].map(([id,title])=><button key={id} type="button" className="kbRuleRow" onClick={()=>edit(id)}>
        <span className="kbRowLead"><FileText size={16}/>{title||'未命名知识'}</span><small>{kb.records.some(r=>r.id===id)?'继续编辑':'继续新增'}</small><ChevronRight size={15}/>
      </button>)}
    </section>}
    {topics.length>0&&<section className="kbBlock"><h3>业务范围</h3><div className="kbGridTable">
      <div className="kbGridLabels"><span>业务主题</span><span>业务状态</span><span>适用范围</span></div>
      {topics.map(({phase,title,rows})=><button key={rows[0].id} type="button" onClick={()=>open(rows[0])}>
        <b>{title}</b><span>{phase==='plan'?<Badge phase={phase}/>:<Pill hue="green">现行</Pill>}</span>
        <span>{rows[0].body}</span><ChevronRight size={15}/>
      </button>)}
    </div></section>}
    {common.length>0&&<section className="kbBlock"><h3>常用规则</h3>{common.map(r=><RuleRow key={r.id} row={r}/>)}</section>}
    <footer className="kbBottom">{intro&&<Source row={intro}/>}<span className="grow"/>
      {intro&&<Versions row={intro}/>}<Link onClick={()=>go('sources')}><History size={15}/>查看全部来源</Link>
    </footer>
  </article>
}

function Rule({row}:{row:KnowledgeEntry}){
  const {go,topics}=useLibrary()
  const related=topics.find(t=>t.phase===row.phase&&t.title===row.topic)?.rows.filter(r=>r.id!==row.id)??[]
  return <article className="panel kbPaper">
    <div className="kbPath"><BackLink/><ChevronRight size={14}/>{row.topic}</div>
    <Head title={row.title} action={<EditAction id={row.id}/>} meta={<div className="row wrap"><Badge phase={row.phase}/><Meta row={row}/></div>}/>
    <p className="kbText">{row.body}</p>
    {row.checks.length>0&&<section className="kbBlock"><h3>适用情形与处理方式</h3><Cases row={row}/></section>}
    {row.phase==='plan'&&<p className="kbHint"><LockKeyhole size={16}/>仅用于规划评审。相关 PRD 和页面均不作为线上缺陷的验收依据。</p>}
    <div className="kbBottom"><Source row={row}/><span className="grow"/><Versions row={row}/></div>
    {related.length>0&&<section className="kbBlock"><h3>同一主题</h3>{related.map(r=><RuleRow key={r.id} row={r}/>)}</section>}
    <div className="kbBottom"><Bot size={16}/>{visibility(row)}<span className="grow"/><Link onClick={()=>go('preview')}>预览读取内容</Link></div>
  </article>
}

function Sources(){
  const {kb,open,go}=useLibrary()
  const [filter,setFilter]=usePageState('kb-sources','全部来源')
  const rows=kb.records.filter(r=>filter==='全部来源'||(filter==='有历史版本'?kb.history[r.id]?.length:filter==='仅规划'?r.phase==='plan':r.phase!=='plan'))
  return <article className="panel kbPaper kbSources">
    <Head title="来源与版本" action={<Filter label="筛选来源" items={['全部来源','现行资料','仅规划','有历史版本']} value={filter} onChange={setFilter} width={145} all={false}/>}/>
    <div className="kbSourceRow kbGridLabels"><span>知识条目与来源</span><span>维护人</span><span>更新时间</span><span>知识版本</span></div>
    {rows.map(r=><div key={r.id} className="kbSourceRow">
      <div><button type="button" className="textbtn" data-kb-row={r.id} onClick={()=>open(r)}>{r.title}</button> {r.phase==='plan'&&<Badge phase="plan"/>}<div><Source row={r}/></div></div>
      <span>{r.by}</span><small>{shortDate(r)}</small><div><Versions row={r} compact/></div></div>)}
    {!rows.length&&(kb.records.length?<Empty title="没有匹配的来源" detail="" action="全部来源" onClick={()=>setFilter('全部来源')}/>:<Empty title="还没有已发布的知识" detail="" action="返回概览" onClick={()=>go('home')}/>)}
  </article>
}

export function Browse({view,target}:{view:string;target:string}){
  const {kb,query,search,go}=useLibrary()
  if(query.trim()){
    const matches=kb.records.filter(r=>knowledgeMatch(r,query))
    return <article className="panel kbPaper"><Head title={<>搜索结果 <span className="counter">{matches.length}</span></>}/>
      {matches.map(row=><RuleRow key={row.id} row={row} summary/>)}
      {!matches.length&&<Empty title="没有匹配的知识" detail="试试业务名称或规则中的关键词。" onClick={()=>search('')}/>}
    </article>
  }
  if(view==='sources')return <Sources/>
  if(view==='home'||target==='intro')return <Overview/>
  const row=kb.records.find(r=>r.id===target)
  return row?<Rule row={row}/>:<section className="panel"><Empty title="内容不可用" detail="请核对当前项目。" action="返回概览" onClick={()=>go('home')}/></section>
}
