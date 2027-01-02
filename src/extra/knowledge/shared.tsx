import {useDevflow} from '../../client'
import {createContext, useContext, type ReactNode, useState} from 'react'
import {FileText, History, Link2, RotateCcw} from 'lucide-react'
import type {KnowledgeContent, KnowledgeEntry, KnowledgePhase, KnowledgeView} from '../../knowledge'
import {Link, Modal, Pill} from '../common'
import {dateTime} from '../model'

export type Grant={id:string;name:string;expiresAt:string;issuedBy?:string;issuedByName?:string;revokedAt?:string;capabilities:string[];knowledge?:KnowledgePhase[]}
export type WorkingCopy=KnowledgeContent & {id:string;rev:number;draftRev:number}
export type Session={edits:Map<string,WorkingCopy>;agent:string}
export type Topic={phase:KnowledgePhase; title:string; rows:KnowledgeEntry[]}
type Context={
  kb:KnowledgeView; topics:Topic[]; available:Grant[]; active:Grant[]; session:Session
  query:string; search:(q:string)=>void; go:(target:string)=>void
  open:(r:KnowledgeEntry)=>void; edit:(id:string,restore?:number)=>void
}
export const Library=createContext<Context|null>(null)
export const useLibrary=()=>useContext(Library)!
export const visibility=(r:KnowledgeContent)=>!r.allow?'仅项目成员可读':r.phase==='intro'?'获项目介绍授权的 Agent 可读':r.phase==='plan'?'仅获规划授权的 Agent 可读':'获业务知识授权的 Agent 可读'
export const shortDate=(r:KnowledgeEntry)=>dateTime(r.date).split(' ')[0]
export function Head({title,meta,action}:{title:ReactNode;meta?:ReactNode;action?:ReactNode}){
  return <div className={typeof title==='string'&&title.length>18?'kbHead kbLong':'kbHead'}><div className="kbName"><h2>{title}</h2>{meta}</div>{action}</div>
}
export function Meta({row}:{row:KnowledgeEntry}){
  return <div className="kbMeta"><span>v{row.rev}</span><i/>{row.by} · {shortDate(row)} 更新</div>
}
export function Badge({phase}:{phase:KnowledgePhase}){
  return phase==='plan'?<Pill hue="amber">仅规划</Pill>:<Pill hue="green">当前有效</Pill>
}
export function Cases({row}:{row:KnowledgeContent}){
  return row.checks.length?<div className="kbCases">{row.checks.map(([condition,result],i)=><div key={i}><b>{condition}</b><span>{result}</span></div>)}</div>:null
}
export function Source({row,preview=false}:{row:KnowledgeEntry;preview?:boolean}){
  const [shown,show]=useState(false)
  const {open}=useLibrary()
  if(!row.doc&&!row.section)return <small>暂无来源</small>
  return <>
    <button type="button" className="link kbDoc" onClick={()=>show(true)}><FileText size={15}/><span>{[row.doc,row.section].filter(Boolean).join(' · ')}</span></button>
    {shown&&<Modal title="来源文档" close={()=>show(false)}>
      <div className="fields kbModal"><h3>{row.doc}</h3><div className="row wrap"><Badge phase={row.phase}/>{row.section}</div>
        {row.excerpt?<p className="kbText">{row.excerpt}</p>:<small>已登记来源，暂无章节摘要。</small>}
        {!preview&&<div className="kbBottom"><Link2 size={15}/><Link onClick={()=>{show(false);open(row)}}>{row.title}</Link></div>}
      </div>
    </Modal>}
  </>
}
export function Versions({row,compact=false}:{row:KnowledgeEntry;compact?:boolean}){
  const {kb,edit}=useLibrary()
  const {navigate,data}=useDevflow()
  const [shown,show]=useState(false)
  const history=kb.history[row.id]??[]
  return <>
    <button type="button" className="link" onClick={()=>show(true)}><History size={15}/>{compact?'v'+row.rev:'版本记录'}</button>
    {shown&&<Modal title="版本记录" close={()=>show(false)}>
      <div className="fields kbModal">{[row,...history.toReversed()].map((r,i)=><div key={r.rev}>
        <div className="row wrap">{i===0&&<Pill hue="green">当前版本</Pill>}<Meta row={r}/><span className="grow"/>
          {i>0&&kb.manage&&<Link onClick={()=>{show(false);edit(row.id,r.rev)}}><RotateCcw size={15}/>恢复为草稿</Link>}
        </div>
        <section className="kbCompare"><b>{r.title}</b><small>{r.topic||'项目概览'} · {r.phase==='plan'?'仅规划':'现行'} · {visibility(r)}</small>
          <p className="kbText">{r.body}</p><Cases row={r}/>
          {(r.doc||r.section)&&<small>{[r.doc,r.section].filter(Boolean).join(' · ')}</small>}
          {r.excerpt&&<small className="kbExcerpt">{r.excerpt}</small>}
          {kb.manage&&r.lesson&&<div className="fields">
            <b>回放依据 · {r.lesson.count} 次　{data.requirements.some(item=>item.id===r.lesson!.req)?<Link onClick={()=>navigate('detail',r.lesson!.req)}>原需求 {r.lesson.req}</Link>:'原需求 '+r.lesson.req}</b>
            <small>{r.lesson.sources.join('、')}</small>
            {r.lesson.replay&&<p className="kbText">{dateTime(r.lesson.replay.at)} · {r.lesson.replay.evidence}</p>}
          </div>}
        </section>
      </div>)}{!history.length&&<small>暂无更早的版本。</small>}</div>
    </Modal>}
  </>
}
