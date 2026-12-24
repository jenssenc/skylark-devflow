import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {executionIndex} from './execution'
import type {Scenario} from './scenario-data'
import {useExpiry} from './expiry'
import {testDay} from '../wh/testDate'
import {useDevflow} from '../client'
import {canCoordinate, normalize, permits, queue, scheduled, selectItem, selectVersion, type Entity, type Filters, type Person, type Requirement, type Snapshot, type Task} from './model'

export type Panel =
  | {kind:'account'|'project'|'newProject'|'members'|'member'|'password'|'history'|'notifications'}
  | {kind:'access',memberId?:string,remove?:boolean}
  | {kind:'create',scenario?:Scenario}
  | {kind:'queue',route:'ideas'|'bugs'|'agents',id:string}
  | {kind:'evaluate'|'reject'|'restore'|'schedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview', req:Requirement, stage?:string, task?:Task, decision?:Entity}
  | {kind:'task',req:Requirement,task:Task}
  | {kind:'resolve',req:Requirement,decision:Entity}

type Work = ReturnType<typeof useWorkspace>
const Context = createContext<Work|null>(null)
export function useWork() {
  const value=useContext(Context)
  if (!value) throw new Error('当前项目未就绪')
  return value
}
function useWorkspace() {
  const client=useDevflow()
  const {page,id,project,user,data}=client
  const actor:Person={...user!,role:project?.role??user!.role}
  const allowedPage=(name:string)=>name!=='agents'||(actor.kind==='human'&&!actor.disabled&&!actor.example)
  const snapshot:Snapshot=useMemo(()=>({...data,requirements:normalize(data.requirements,user!)}),[data,user])
  const deadlines=[...snapshot.runs.filter(r=>r.state==='运行中'||r.state==='已暂停'&&!r.endedAt).map(r=>r.expiresAt),
    ...snapshot.agents.filter(a=>!a.revokedAt).map(a=>a.expiresAt),
    ...snapshot.decisions.filter(d=>d.state==='待决策'&&!d.supplement&&d.revisitAt).map(d=>d.revisitAt)]
  // Refresh all visible date labels together at Beijing midnight.
  const calendarNow=Date.now()
  const today=testDay(calendarNow)
  const tomorrow=testDay(calendarNow+86400000)
  const now=useExpiry([...deadlines,tomorrow+'T00:00:00+08:00'])
  const expired=deadlines.filter(value=>Date.parse(value)<=now).length
  const execution=useMemo(()=>executionIndex(snapshot),[snapshot,expired])
  const items=useMemo(()=>queue(snapshot,actor,execution),[snapshot,actor.id,actor.role,actor.name,execution])
  const [dialog,setDialog]=useState<Panel|null>(null)
  const [versionName,chooseVersion]=useState('')
  const [boardFilters,setBoardFilters]=useState<Filters>({})
  const [poolFilters,setPoolFilters]=useState<Filters>({})
  const [mineFilters,setMineFilters]=useState<Filters>({})
  const [tab,setTab]=useState(0)
  const [mineTab,setMineTab]=useState(0)
  const [drafts,setDrafts]=useState<Record<string,string>>({})
  const [returnView,setReturnView]=useState('board')
  const mineDetail=page==='mine'&&id.match(/^(\d+):(.+)$/)
  const scroll=useRef({left:0,top:0,id:'',view:''})
  const selected = mineDetail ? selectItem(snapshot.requirements,mineDetail[2]) :
    (page==='detail'||page==='pool') && id ? selectItem(snapshot.requirements,id) : undefined
  const version=selectVersion(snapshot.versions,selected?.req?.version || versionName)
  const versionRows=snapshot.requirements.filter(r=>scheduled(r)&&r.version===version?.name)
  const members=snapshot.members.filter(m=>!m.example&&!m.disabled&&(m.kind==='human'||snapshot.agents.some(a=>a.id===m.id&&!a.revokedAt&&Date.parse(a.expiresAt)>Date.now())))
  const waitOwners=members.filter(m=>m.kind==='human'&&permits(m,'plan')).map(m=>m.name)
  const helpers=members.filter(m=>m.name!==actor.name&&m.kind==='human'&&permits(m,'discuss')).map(m=>m.name)
  const coordinators=members.filter(m=>m.kind==='agent'?snapshot.agents.some(a=>a.id===m.id&&a.capabilities?.includes('plan')):canCoordinate(m)).map(m=>m.name)
  const hasDraft=Object.values(drafts).some(v=>v.trim())
  useEffect(()=>{
    if(!hasDraft)return
    const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',prevent)
    return ()=>window.removeEventListener('beforeunload',prevent)
  },[hasDraft])
  function confirmLeave(){return !hasDraft||window.confirm('还有未发布的讨论。确定放弃草稿并离开当前项目吗？')}
  function close(){
    setDialog(null)
    if(page==='pool' && id)client.navigate('pool')
    if(mineDetail&&selected?.req&&!scheduled(selected.req))goBack()
    if(page==='detail' && selected?.task)client.navigate('detail',selected.req?.id)
  }
  function go(next:string,key?:string,from?:'board'|'list') {
    if(page==='mine'&&key){
      if(next==='detail'||next==='pool'){
        const {req,task}=selectItem(snapshot.requirements,key)
        if(req){
          if(task)setDialog({kind:'task',req,task})
          else show(req)
          return
        }
      }
      if(next==='bugs'&&snapshot.bugs.some(b=>b.id===key)||
         next==='ideas'&&snapshot.proposals.some(p=>p.id===key)||
         next==='agents'&&allowedPage(next)&&snapshot.runs.some(r=>r.id===key)){
        setDialog({kind:'queue',route:next,id:key})
        return
      }
    }
    setDialog(null)
    if(next!=='detail'||key!==id)setTab(0)
    if(next==='mine' && page!=='mine' && !page.startsWith('wh-')){setMineTab(0);setMineFilters({})}
    // Preserve the source across detail tabs and browser back/forward only.
    if(from || next!=='detail' || page!=='detail')setReturnView(from??'board')
    client.navigate(next,key)
  }
  function show(r: Requirement, section=0) {
    if(page==='mine'){
      setDialog(null)
      setTab(section)
      client.navigate('mine',mineTab+':'+r.id)
      return
    }
    const from=page==='list'?'list':undefined
    if(!scheduled(r)) {go('pool',r.id,from);setTab(section);if(page==='pool'&&id===r.id)setDialog({kind:'evaluate',req:r});return}
    if(page==='board'||page==='list') {
      const rail = document.querySelector<HTMLElement>('.rental-kanban [class*="kanban-board_scroller"],.board>.panel:not(.summary)')
      const inner=rail?.querySelector('.tableScroll')
      scroll.current={left:inner?.scrollLeft||rail?.scrollLeft||0,top:rail?.scrollTop||0,id:r.id,view:page}
    }
    chooseVersion(r.version)
    go('detail',r.id,from)
    setTab(section)
  }
  function goBack(){
    go(page==='mine'?'mine':returnView==='list'?'list':'board')
  }
  function locate(r: Requirement) {
    setBoardFilters({}); setPoolFilters({})
    chooseVersion(r.version||'')
    scroll.current={left:0,top:0,id:r.id,view:'locate'}
    go(scheduled(r)?'board':'pool')
  }
  // A deep link is resolved only inside the freshly selected project.
  useEffect(()=>{
    setDialog(null)
    if(mineDetail)setMineTab(Number(mineDetail[1]))
    if(!id||!selected?.req)return
    const {req,task}=selected
    if(page==='pool' && scheduled(req)) {client.navigate('detail',req.id);return}
    if(page==='detail' && !scheduled(req)) {client.navigate('pool',req.id);return}
    if(page==='pool'||mineDetail&&!scheduled(req))setDialog({kind:'evaluate',req})
    if(page==='detail'){
      chooseVersion(req.version)
      if(task)setDialog({kind:'task',req,task})
    }
  },[page,id,selected?.req?.id,selected?.task?.id])
  return { ...client,user:actor,allowedPage,today,tomorrow,data:snapshot,items,execution,version,versionRows,chooseVersion,boardFilters,setBoardFilters,
    poolFilters,setPoolFilters,mineFilters,setMineFilters,dialog,open:setDialog,close,go,show,locate,tab,setTab,mineTab,setMineTab,
    drafts,setDrafts,members,waitOwners,helpers,coordinators,confirmLeave,returnView:page==='mine'?'mine':returnView,
    mineDetail:!!mineDetail,backFromDetail:goBack,scroll,selected }
}
export function Workspace({children}:{children:ReactNode}) {
  const value=useWorkspace()
  return <Context.Provider value={value}>{children}</Context.Provider>
}
