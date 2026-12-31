import {Fragment,useLayoutEffect,useMemo,useRef,type ReactNode,type Ref} from 'react'
import * as Popover from '@radix-ui/react-popover'
import {roleNames} from '../roles'
import type {BodyMarks} from '../types'
import {useWork} from './context'
import {Who} from './controls'
import type {ReferenceKind} from './discussionReferences'
import {roles,scheduled} from './model'
import {RequirementMarkdown} from './RequirementMarkdown'
import './mentions.css'

export function MentionLink({id,label,ref}:{id:string,label:string,ref?:Ref<HTMLButtonElement>}){
  const {members,user}=useWork()
  const member=members.find(person=>person.id===id)
  if(!member)return <span title="原成员已不可用">{label}</span>
  return <Popover.Root>
    <Popover.Trigger ref={ref} type="button" className="work-body-link work-mention" data-self={id===user.id}
      aria-label={'查看 '+label+' 的项目身份'}>{label}</Popover.Trigger>
    <Popover.Portal><Popover.Content className="work-person-card" sideOffset={6} collisionPadding={12}
      aria-label="项目身份"><Who name={member.name} avatar/><small>{roleNames(member,roles)}</small>
    </Popover.Content></Popover.Portal>
  </Popover.Root>
}

type Span={start:number,end:number,content:ReactNode}
// Match whole IDs next to Chinese text without turning paths, e-mail addresses,
// URL fragments or part of another identifier into project links. The Markdown
// renderer additionally excludes inline code, code blocks and existing links.
const number=/(?:https?:\/\/|www\.)[^\s，。；、！？【】（）]+|(?<![\w@#./\\%=&+-])#?([a-z][a-z0-9]{1,9}-\d+)(?![\w@/\\-]|\.[a-z0-9])/gi

export function WorkBody({text,marks,id,bug=false,compact=false,plain=false,preview=false,part='description'}:{
  text:string,marks?:BodyMarks,id?:string,bug?:boolean,compact?:boolean,plain?:boolean,preview?:boolean,part?:string
}){
  const {execution,openReference,project,page,visit,user}=useWork()
  const anchor=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if(preview||id!==visit.id||visit.values.get('body.mention')!==part)return
    const frame=requestAnimationFrame(()=>{
      if(!anchor.current)return
      visit.values.delete('body.mention')
      anchor.current.focus({preventScroll:true})
      anchor.current.scrollIntoView({block:'center'})
    })
    return ()=>cancelAnimationFrame(frame)
  },[visit,part,id,preview])
  const links=useMemo(()=>{
    const spans:Span[]=[]
    const add=(raw:string,start:number,end:number)=>{
      const key=raw.toUpperCase()
      if(key===id)return
      const child=execution.tasks.get(key),issue=execution.bugs.get(key)
      const req=child?.req??execution.reqs.get(key)
      const item=issue??child?.task??req
      if(!item)return
      const kind:ReferenceKind=issue?'Bug':child?'子任务':'需求'
      const target={kind,id:key,parent:child?.req.id??issue?.req??''}
      const route=issue?'bugs':req&&!scheduled(req)?'pool':['board','list','gantt','wh-gantt','detail'].includes(page)?page:'board'
      const title=[item.title,item.stage||item.state,req?.version].filter(Boolean).join(' · ')
      spans.push({start,end,content:<a className="work-body-link" href={'#'+route+'/'+encodeURIComponent(key)}
        title={title} aria-label={'查看'+kind+' '+key+' '+item.title} data-work-id={key} data-kind={kind}
        data-return-key={['body',id,part,start].join('/')} target={preview?'_blank':undefined} rel={preview?'noopener':undefined}
        onClick={event=>{
          if(preview||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return
          event.preventDefault()
          event.currentTarget.focus({preventScroll:true})
          openReference(target,bug?'缺陷详情':'需求详情')
        }}>{text.slice(start,end)}</a>})
    }
    const first=marks?.mentions?.find(m=>m.id===user.id)
    for(const {id:person,start,end} of marks?.mentions??[]){
      spans.push({start,end,content:<MentionLink ref={start===first?.start?anchor:undefined} id={person} label={text.slice(start,end)}/>})
    }
    for(const ref of marks?.references??[])add(ref.id,ref.start,ref.end)
    const selected=spans.slice().sort((a,b)=>a.start-b.start)
    let cursor=0
    for(const hit of text.matchAll(number)){
      if(!hit[1])continue
      const start=hit.index,end=start+hit[0].length
      while(cursor<selected.length&&selected[cursor].end<=start)cursor++
      if(cursor<selected.length&&selected[cursor].start<end)continue
      add(hit[1],start,end)
    }
    return spans.sort((a,b)=>a.start-b.start)
  },[text,marks,id,bug,part,preview,execution,page,openReference,user.id])
  if(!plain)return <RequirementMarkdown text={text} bodyLinks={links} projectId={project?.id??''} compact={compact}/>
  return <>{links.map(({start,end,content},index)=><Fragment key={start}>{text.slice(links[index-1]?.end??0,start)}{content}</Fragment>)}{text.slice(links.at(-1)?.end??0)}</>
}
