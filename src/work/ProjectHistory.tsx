import {Section} from './Section'
import {useMemo} from 'react'
import {usePageState} from '../client'
import {Link,SearchBox,Sheet} from './controls'
import {useWork} from './context'
import {projectHistory,type Entry} from './history.ts'
import {answer,questions} from './answers'
import {stamp} from './model'

export function ProjectHistory(){
  const {data,user,close,go,show,open}=useWork()
  const [query,setQuery]=usePageState('history.query','')
  const [related,setRelated]=usePageState('history.related','')
  // A keyword can occur in both a question and the original project text.
  const rows=useMemo(()=>projectHistory(data,query,related),[data,query,related])
  const answers=useMemo(()=>related?undefined:answer(data,user,query),[data,query,related,user])
  function trace(id:string){setRelated(id);setQuery('')}
  function visit({route,req,id,task,decision,tab,category}:Entry){
    if(route)return go(route,id)
    if(!req)return
    if(category==='构建'&&task)open({kind:'preview',req,task})
    else if(decision)open({kind:'resolve',req,decision})
    else if(task)open({kind:'task',req,task})
    else show(req,tab)
  }
  return <Sheet title="项目记忆" close={close} wide>
    <SearchBox label="搜索决定、依据、编号或提交" value={query} onChange={setQuery}/>
    {!related&&<Section title="问项目"><div className="row wrap">{questions.map(q=><Link key={q} onClick={()=>setQuery(q)}>{q}</Link>)}</div></Section>}
    {related&&<div className="row wrap"><b>{related} · 关联记录</b><span className="grow"/>
      <Link onClick={()=>trace('')}>返回全部记录</Link></div>}
    {rows.length>0&&<Results key={'history/'+related+'/'+query} label="项目原文" rows={rows} query={query} visit={visit} trace={related?undefined:trace}/>}
    {!!answers?.length&&<Results key={'answers/'+query} label="项目问答" rows={answers} query={query} visit={visit} trace={trace}/>}
    {!rows.length&&!answers?.length&&<small>{answers?'当前可见记录不足以回答。':'未找到符合条件的项目记录'}</small>}
  </Sheet>
}

function Results({label,rows,query,visit,trace}:{label:string,rows:Entry[],query:string,visit:(item:Entry)=>void,trace?:(id:string)=>void}){
  const [expanded,expand]=usePageState('history.limit/'+label,{query:'',limit:25})
  const limit=expanded.query===query?expanded.limit:25
  const key=query.trim().toLowerCase()
  return <div className="fields" role="group" aria-label={label}>
    <small>{label} · 共 {rows.length} 条记录，点击标题查看原文</small>
    {rows.slice(0,limit).map((item,i)=>{
      const reqId=item.req?.id
      const line=item.details.find(detail=>key&&detail.toLowerCase().includes(key))??item.details.slice(0,4).join(' · ')
      const start=Math.max(0,line.toLowerCase().indexOf(key)-40)
      return <section className="ref" key={item.id+'-'+i} data-return-key={[label,item.category,item.id,item.date].join('/')}>
        <div className="row wrap"><small>{item.category} · {item.label}{item.date&&' · '+stamp(item.date,true)}</small>
          {trace&&reqId&&<><span className="grow"/><Link onClick={()=>trace(reqId)}>追溯 {reqId}</Link></>}
        </div>
        <Link onClick={()=>visit(item)}>{item.category==='发布'||item.category==='版本'?'版本':item.id} · {item.title}</Link>
        <p className="noteText">{start>0?'…':''}{line.slice(start,start+180)}{line.length>start+180?'…':''}</p>
      </section>
    })}
    {rows.length>limit&&<Link onClick={()=>expand({query,limit:limit+25})}>加载更多</Link>}
  </div>
}
