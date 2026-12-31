import {Section} from './Section'
import {useLayoutEffect,useMemo,useRef} from 'react'
import {usePageState} from '../client'
import {capturePosition,restorePosition} from '../navigation'
import {Link,SearchBox,Sheet} from './controls'
import {useWork} from './context'
import {projectEntries,searchEntries,type Entry} from './history.ts'
import {markdownPlainSummary} from './RequirementMarkdown'
import {answer,questions} from './answers'
import {stamp,unreadComments} from './model'
import {discussionPosition} from './discussionThread'

export function ProjectHistory(){
  const {data,user,close,go,show,open}=useWork()
  const [query,setQuery]=usePageState('history.query','')
  const [source,setSource]=usePageState<{id:string,query:string,position:ReturnType<typeof capturePosition>}|null>('history.trace',null)
  const related=source?.id??''
  const bar=useRef<HTMLDivElement>(null)
  const restore=useRef<ReturnType<typeof capturePosition>>(null)
  useLayoutEffect(()=>{
    if(related&&bar.current){
      bar.current.querySelector('button')?.focus({preventScroll:true})
      bar.current.closest('.work-scroll')?.scrollTo(0,0)
    }else if(restore.current){
      restorePosition(restore.current)
      restore.current=null
    }
  },[related])
  // A keyword can occur in both a question and the original project text.
  const entries=useMemo(()=>projectEntries(data),[data])
  const rows=useMemo(()=>searchEntries(entries,query,related),[entries,query,related])
  const answers=useMemo(()=>related?undefined:answer(data,user,query),[data,query,related,user])
  function trace(id:string){
    setSource({id,query,position:capturePosition()})
    setQuery('')
  }
  function back(){
    if(!source)return
    restore.current=source.position
    setQuery(source.query)
    setSource(null)
  }
  function visit({route,req,id,task,decision,tab,category,commentId}:Entry){
    if(route)return go(route,id)
    if(!req)return
    if(category==='构建'&&task)open({kind:'preview',req,task})
    else if(decision)open({kind:'resolve',req,decision})
    else if(task)open({kind:'task',req,task})
    else show(req,tab,commentId?discussionPosition(req,unreadComments(req,user)[0]?.id,commentId):undefined)
  }
  return <Sheet title="项目记忆" close={close} wide>
    <SearchBox label="搜索决定、依据、编号或提交" value={query} onChange={setQuery}/>
    {!related&&<Section title="问项目"><div className="row wrap">{questions.map(q=><Link key={q} onClick={()=>setQuery(q)}>{q}</Link>)}</div></Section>}
    {related&&<div ref={bar} className="row wrap"><b>{related} · 关联记录</b><span className="grow"/>
      <Link onClick={back}>{source?.query.trim()?'返回搜索结果':'返回全部记录'}</Link></div>}
    {rows.length>0&&<Results key={'history/'+related+'/'+query} label="项目原文" rows={rows} query={query} visit={visit} trace={related?undefined:trace}/>}
    {!!answers?.length&&<Results key={'answers/'+query} label="项目问答" rows={answers} query={query} visit={visit} trace={trace}/>}
    {!rows.length&&!answers?.length&&<small>{answers?'当前可见记录不足以回答。':'未找到符合条件的项目记录'}</small>}
  </Sheet>
}

function previewText(details:string[],key:string){
  const match=key&&details.find(s=>s.toLowerCase().includes(key))
  const fields=match?[match]:details.slice(0,4)
  return fields.map(raw=>{
    // Keep plain identifiers intact. If the match is a Markdown destination,
    // the original text is the only place the user can see why it matched.
    if(!/(?:^#{1,6}\s|\]\(|\*\*|^>|^[*-] |`|\n)/m.test(raw))return raw
    const plain=markdownPlainSummary(raw)
    return match&&!plain.toLowerCase().includes(key)?raw:plain
  }).join(' · ')
}

function Results({label,rows,query,visit,trace}:{label:string,rows:Entry[],query:string,visit:(item:Entry)=>void,trace?:(id:string)=>void}){
  const [expanded,expand]=usePageState('history.limit/'+(trace?label:'关联记录'),{query:'',limit:25})
  const limit=expanded.query===query?expanded.limit:25
  const key=query.trim().toLowerCase()
  return <div className="fields" role="group" aria-label={label}>
    <small>{label} · 共 {rows.length} 条记录，点击标题查看原文</small>
    {rows.slice(0,limit).map((item,i)=>{
      const reqId=item.req?.id
      const line=previewText(item.details,key)
      const start=Math.max(0,line.toLowerCase().indexOf(key)-40)
      return <section className="ref" key={item.id+'-'+i} data-return-key={[label,item.category,item.id,item.commentId??item.date].join('/')}>
        <div className="row wrap"><small>{item.category} · {item.label}{item.date&&' · '+stamp(item.date,true)}</small>
          {trace&&reqId&&<><span className="grow"/><Link onClick={()=>trace(reqId)}>追溯 {reqId}</Link></>}
        </div>
        <Link onClick={()=>visit(item)}>{item.category==='发布'||item.category==='版本'?'版本':item.id} · {item.title}</Link>
        {line&&<p className="noteText">{start>0?'…':''}{line.slice(start,start+180)}{line.length>start+180?'…':''}</p>}
      </section>
    })}
    {rows.length>limit&&<Link onClick={()=>expand({query,limit:limit+25})}>加载更多</Link>}
  </div>
}
