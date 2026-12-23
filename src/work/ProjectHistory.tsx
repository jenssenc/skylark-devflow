import {useMemo,useState} from 'react'
import {Link,SearchBox,Sheet} from './controls'
import {useWork} from './context'
import {projectHistory,type Entry} from './history.ts'
import {stamp} from './model'

export function ProjectHistory(){
  const {data,close,go,show,open}=useWork()
  const [query,setQuery]=useState('')
  const [limit,setLimit]=useState(25)
  const [related,setRelated]=useState('')
  const rows=useMemo(()=>projectHistory(data,query,related),[data,query,related])
  function visit({route,req,id,task,decision,tab}:Entry){
    if(route)return go(route,id)
    if(!req)return
    if(decision)open({kind:'resolve',req,decision})
    else if(task)open({kind:'task',req,task})
    else show(req,tab)
  }
  return <Sheet title="项目记忆" close={close} wide>
    <SearchBox label="搜索决定、依据、编号或提交" value={query} onChange={value=>{setQuery(value);setLimit(25)}}/>
    {related&&<div className="row wrap"><b>{related} · 关联记录</b><span className="grow"/>
      <Link onClick={()=>{setRelated('');setQuery('');setLimit(25)}}>返回全部记录</Link></div>}
    <small>{rows.length?'共 '+rows.length+' 条记录，点击标题查看原文':'未找到符合条件的项目记录'}</small>
    {rows.slice(0,limit).map((item,i)=>{
      const key=query.trim().toLowerCase()
      const line=item.details.find(detail=>key&&detail.toLowerCase().includes(key))??item.details.slice(0,4).join(' · ')
      const start=Math.max(0,line.toLowerCase().indexOf(key)-40)
      return <section className="ref" key={item.id+'-'+i}>
        <div className="row wrap"><small>{item.category} · {item.label} · {stamp(item.date,true)}</small>
          {!related&&item.req&&<><span className="grow"/><Link onClick={()=>{setRelated(item.req!.id);setQuery('');setLimit(25)}}>追溯 {item.req.id}</Link></>}
        </div>
        <Link onClick={()=>visit(item)}>{item.category==='发布'?'版本':item.id} · {item.title}</Link>
        <p className="noteText">{start>0?'…':''}{line.slice(start,start+180)}{line.length>start+180?'…':''}</p>
      </section>
    })}
    {rows.length>limit&&<Link onClick={()=>setLimit(limit+25)}>加载更多</Link>}
  </Sheet>
}
