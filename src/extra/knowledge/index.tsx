import {useLayoutEffect, useMemo} from 'react'
import {ArrowLeft, BookOpen, Eye, Folder, History, Plus} from 'lucide-react'
import {useDevflow, usePageState} from '../../client'
import type {KnowledgeEntry, KnowledgeView} from '../../knowledge'
import {Select} from '../../ui'
import {Btn, Empty, Pill, SearchBox} from '../common'
import {activeGrants} from '../model'
import {Library, useLibrary, type Session, type Grant, type Topic} from './shared'
import {Browse} from './Browse'
import {Editor} from './Editor'
import {Preview} from './Preview'
import '@knowledge-layout.css'
import './knowledge.css'

function groupTopics(records:KnowledgeEntry[]){
  const groups=new Map<string,Topic>()
  for(const row of records){
    if(row.phase==='intro')continue
    const key=row.phase+':'+row.topic
    const group=groups.get(key)??{phase:row.phase,title:row.topic,rows:[] as KnowledgeEntry[]}
    group.rows.push(row)
    groups.set(key,group)
  }
  return Array.from(groups.values())
}

function Directory({view,target}:{view:string;target:string}){
  const {kb,topics,session,go,query,search}=useLibrary()
  const record=session.edits.get(target)??kb.drafts.find(d=>d.id===target)??kb.records.find(r=>r.id===target)
  const location=topics.find(topic=>topic.phase===record?.phase&&topic.title===record.topic)
  const current=query.trim()?'':view==='sources'?'sources':location?'rule:'+location.rows[0].id:'home'
  const items=[
    {value:'home',label:'项目概览',Icon:BookOpen},
    {value:'sources',label:'来源与版本',Icon:History},
    ...topics.map(t=>({value:'rule:'+t.rows[0].id,label:t.title,Icon:Folder}))
  ]
  return <nav className="kbRail panel" aria-label="知识目录">
    <SearchBox label="搜索项目知识" value={query} onChange={search}/>
    <div className="kbMenu">{items.map(({value,label,Icon},i)=>{
      const topic=topics[i-2]
      return <div key={value}>
        {i===2&&<h4>业务主题</h4>}
        <button type="button" className={'kbNavItem'+(current===value?' on':'')} aria-current={current===value?'page':undefined} onClick={()=>go(value)}>
          <Icon size={16}/><span>{label}</span>{topic?.phase==='plan'?<Pill hue="amber">仅规划</Pill>:topic&&<small>{topic.rows.length}</small>}
        </button>
      </div>
    })}</div>
    <div className="kbJump"><Select label="切换知识主题" placeholder="切换主题" value={current} onValueChange={go}
      options={items.map(({value,label},i)=>({value,label:label+(topics[i-2]?.phase==='plan'?' · 仅规划':'')}))}/></div>
  </nav>
}

function Workspace({now,kb,session}:{now:number;kb:KnowledgeView;session:Session}){
  const {data,user,id,navigate,origin,back,backTo,visit}=useDevflow()
  const [,view,target='',restore]=id.split(':')
  const [query,search]=usePageState('kb-query','')
  const topics=useMemo(()=>groupTopics(kb.records),[kb.records])
  const available=(data.agents as Grant[]).filter(a=>kb.manage||a.issuedBy===user?.id)
  const active=activeGrants(data.members,available,now)
  const preview=view==='preview', editing=view==='edit'
  const go=(target:string)=>{
    if(id==='kb:'+target)search('')
    else navigate('skills','kb:'+target)
  }
  const open=(row:KnowledgeEntry)=>{
    const detail='rule:'+row.id
    // A search can start on the very rule that matches it. Keep that result list as its own return target.
    if(query.trim()&&(id==='kb:'+detail||origin?.id==='kb:'+detail))go(detail+':result-'+visit.depth)
    else go(row.phase==='intro'&&!query.trim()?'home':detail)
  }
  const edit=(key:string,rev?:number)=>go('edit:'+key+(rev?':'+rev:''))
  const previous=origin?.page==='agents'?'返回 Agent 授权':'返回项目知识'
  const source=origin?.page==='skills'&&origin.id.startsWith('kb:')?origin:undefined
  const editBack=source?.values.get('kb-query')?'返回搜索结果':source?.id==='kb:sources'?'返回来源与版本':
    source?.id.startsWith('kb:rule:')||(!source&&kb.records.some(r=>r.id===target&&r.phase!=='intro'))?'返回规则':'返回项目知识'
  function leaveEdit(){
    if(source&&back())return
    go(editBack==='返回规则'?'rule:'+target:'home')
  }
  const create=()=>{
    const key=crypto.randomUUID()
    const related=kb.records.find(r=>r.id===target)
    if(related&&related.phase!=='intro')session.edits.set(key,{id:key,topic:related.topic,phase:related.phase,title:'',body:'',doc:'',section:'',excerpt:'',checks:[],allow:false,rev:0,draftRev:0})
    edit(key)
  }
  useLayoutEffect(()=>{
    if(!visit.position)document.querySelector('.canvas')?.scrollTo(0,0)
  },[visit])
  return <Library.Provider value={{kb,topics,session,available,active,query,search,go,open,edit}}>
    <main className="workspace ex-page kb" data-kb={view}>
      <div className="heading">
        <h1>{editing?<Btn size="sm" icon={ArrowLeft} onClick={leaveEdit}>{editBack}</Btn>:!preview&&<Btn className="iconbtn" icon={ArrowLeft} aria-label="返回 Skill 管理" title="返回 Skill 管理" onClick={()=>{if(!backTo('skills'))navigate('skills','','menu')}}/>}{preview?'Agent 视角':'项目知识'}</h1>
        <div className="row">{preview?<Btn icon={ArrowLeft} onClick={()=>back()||go('home')}>{previous}</Btn>:<>
          <Btn icon={Eye} onClick={()=>go('preview')}>Agent 视角</Btn>
          {kb.manage&&!editing&&<Btn variant="primary" icon={Plus} onClick={create}>新增知识</Btn>}
        </>}</div>
      </div>
      {preview?<Preview now={now} requested={target}/>:<div className="kbLayout">
        <Directory view={view} target={target}/>
        {!query.trim()&&editing?<Editor id={target} restore={restore?Number(restore):undefined}/>:<Browse view={view} target={target}/>}
      </div>}
    </main>
  </Library.Provider>
}

export default function Knowledge({now}:{now:number}){
  const {data,visit,navigate}=useDevflow()
  // This reference lives with the project's visits. Keep unfinished input while checking a source or grant.
  const [session]=usePageState<Session>('kb-session',()=>({edits:new Map(),agent:''}))
  const kb=data.knowledge as KnowledgeView|undefined
  if(!kb)return <main className="workspace"><section className="panel"><Empty title="项目知识当前不可用" detail="请刷新后重试。" action="返回 Skill 管理" onClick={()=>navigate('skills')}/></section></main>
  return <Workspace key={visit.key} now={now} kb={kb} session={session}/>
}
