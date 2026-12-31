import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Bug,CheckSquare,FileText,Search,X} from 'lucide-react'
import {searchReferences,type WorkReference} from './discussionReferences'

const filters=['全部','需求','Bug','子任务'] as const
export const referenceIcons={'需求':FileText,'Bug':Bug,'子任务':CheckSquare}

export function DiscussionReferencePicker({rows,choose,close}:{rows:WorkReference[],choose:(item:WorkReference)=>void,close:(restore:boolean)=>void}){
  const [kind,setKind]=useState<typeof filters[number]>('全部')
  const [query,setQuery]=useState('')
  const [cursor,setCursor]=useState(0)
  const [limit,setLimit]=useState(30)
  const listId=useId(),root=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null)
  const matches=useMemo(()=>searchReferences(rows,query),[rows,query])
  const options=useMemo(()=>kind==='全部'?matches:matches.filter(row=>row.kind===kind),[kind,matches])
  const index=Math.min(cursor,options.length-1)
  const active=index>=0?listId+'-'+index:undefined
  useLayoutEffect(()=>{
    search.current?.focus({preventScroll:true})
    root.current?.scrollIntoView({block:'nearest'})
  },[])
  useLayoutEffect(()=>{if(active)document.getElementById(active)?.scrollIntoView({block:'nearest'})},[active,kind,query])
  useEffect(()=>{
    const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))close(false)}
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[close])
  function reset(){setCursor(0);setLimit(30);search.current?.focus()}
  return <div className="discussion-picker" role="group" aria-label="引用项目内容" ref={root}
    onKeyDown={event=>{
      if(event.nativeEvent.isComposing)return
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return}
      if(event.target!==search.current)return
      if(event.key==='Enter'){event.preventDefault();event.stopPropagation()}
      if(!options.length)return
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault()
        const next=(index+(event.key==='ArrowUp'?-1:1)+options.length)%options.length
        setCursor(next);setLimit(size=>Math.max(size,next+1))
      }else if(event.key==='Enter'){
        choose(options[index])
      }
    }}>
    <div className="discussion-search">
      <Search size={16} aria-hidden/>
      <input ref={search} value={query} onChange={event=>{setQuery(event.target.value);reset()}}
        role="combobox" aria-label="搜索需求、Bug 或子任务" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active} placeholder="搜编号、标题、负责人或版本"/>
      <button type="button" aria-label="关闭引用搜索" onClick={()=>close(true)}><X size={15}/></button>
    </div>
    <div className="discussion-types">{filters.map(filter=>
      <button type="button" key={filter} aria-pressed={kind===filter} onClick={()=>{setKind(filter);reset()}}>{filter}</button>)}
      <small aria-live="polite">{options.length} 项</small>
    </div>
    <div className="discussion-results" role="listbox" id={listId} aria-label="引用结果"
      onScroll={event=>{
        const list=event.currentTarget
        if(limit<options.length&&list.scrollTop+list.clientHeight>=list.scrollHeight-48)setLimit(size=>size+30)
      }}>
      {options.slice(0,limit).map((row,offset)=>{
        const Icon=referenceIcons[row.kind]
        return <button type="button" role="option" tabIndex={-1} key={row.id} id={listId+'-'+offset} aria-selected={index===offset}
          aria-setsize={options.length} aria-posinset={offset+1} onPointerMove={event=>{if(event.pointerType==='mouse')setCursor(offset)}}
          onClick={()=>choose(row)} title={row.title}>
          <Icon size={15} className={row.kind==='Bug'?'red':'blue'} aria-hidden/>
          <span><b>{row.title}</b><small>{[row.id,row.related?'当前需求':row.parent,row.version,row.owner].filter(Boolean).join(' · ')}</small></span>
          <small>{row.state}</small>
        </button>
      })}
    </div>
    {!options.length&&<div className="discussion-no-match">没有匹配项，试试编号或更短的关键词。
      <button type="button" onClick={()=>{setKind('全部');setQuery('');reset()}}>查看全部</button></div>}
  </div>
}
