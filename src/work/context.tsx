import {permitsParticipation} from '../roles'
import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ganttFacts} from '../wh/ganttModel'
import {executionIndex,visibleActivity} from './execution'
import type {DiscussionDraft} from './discussionThread'
import {projectInbox} from './inbox'
import type {Scenario} from './scenario-data'
import {useExpiry} from './expiry'
import {testDay} from '../wh/testDate'
import {useDevflow,usePageState} from '../client'
import {capturePosition,useRestorePosition} from '../navigation'
import type {WorkReference} from './discussionReferences'
import {singleScope} from './direct'
import {matched, normalize, permits, queue, scheduled, selectItem, selectVersion, type Entity, type Filters, type Person, type Requirement, type Snapshot, type Task} from './model'

export type Panel =
  | {kind:'account'|'project'|'newProject'|'members'|'member'|'password'|'history'|'notifications'}
  | {kind:'access',memberId?:string,remove?:boolean}
  | {kind:'create',scenario?:Scenario}
  | {kind:'queue',route:'ideas'|'bugs'|'agents',id:string}
  | {kind:'evaluate'|'reject'|'restore'|'schedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview', req:Requirement, stage?:string, task?:Task, decision?:Entity}
  | {kind:'deliver',req:Requirement}
  | {kind:'task',req:Requirement,task:Task}
  | {kind:'resolve',req:Requirement,decision:Entity}

type BoardMode = 'board'|'list'|'gantt'
type ResumePanel = Extract<Panel,{kind:'queue'}> | {kind:'task',id:string} | {kind:'resolve',id:string} | {kind:'history'|'notifications'}
const BOARD_VIEW_KEY = 'devflow.boardView'
function readBoardView():BoardMode {
  try {
    const v=sessionStorage.getItem(BOARD_VIEW_KEY)
    return v==='list'||v==='gantt'?'list'===v?'list':'gantt':'board'
  } catch { return 'board' }
}
function saveBoardView(mode:BoardMode) {
  try { sessionStorage.setItem(BOARD_VIEW_KEY,mode) } catch {}
}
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
  const requirements=useMemo(()=>normalize(data.requirements,user!),[data.requirements,user])
  const searchIndex=useMemo(()=>new WeakMap<Requirement,string>(),[requirements])
  const snapshot:Snapshot=useMemo(()=>({...data,requirements}),[data,requirements])
  const deadlines=useMemo(()=>[...snapshot.runs.filter(r=>r.state==='运行中'||r.state==='已暂停'&&!r.endedAt).map(r=>r.expiresAt),
    ...snapshot.agents.filter(a=>!a.revokedAt).map(a=>a.expiresAt),
    ...snapshot.decisions.filter(d=>d.state==='待决策'&&!d.supplement&&d.revisitAt).map(d=>d.revisitAt)],[snapshot])
  // Refresh all visible date labels together at Beijing midnight.
  const calendarNow=Date.now()
  const today=testDay(calendarNow)
  const tomorrow=testDay(calendarNow+86400000)
  const now=useExpiry([...deadlines,tomorrow+'T00:00:00+08:00'])
  const expired=deadlines.filter(value=>Date.parse(value)<=now).length
  const execution=useMemo(()=>executionIndex(snapshot),[snapshot,expired])
  const items=useMemo(()=>queue(snapshot,actor,execution),[snapshot,user,actor.role,execution])
  const inbox=useMemo(()=>projectInbox(snapshot,actor),[snapshot,user,actor.role])
  const [dialog,setDialog]=useState<Panel|null>(null)
  const [versionName,chooseVersion]=usePageState('version','')
  const [boardFilters,setBoardFilters]=usePageState<Filters>('boardFilters',{})
  const [poolFilters,setPoolFilters]=usePageState<Filters>('poolFilters',{})
  const [mineFilters,setMineFilters]=usePageState<Filters>('mineFilters',{})
  const [tab,setTab]=usePageState('section',0)
  const [mineTab,setMineTab]=usePageState('mineTab',0)
  useRestorePosition(client.visit,client.loading)
  const [drafts,setDrafts]=useState<Record<string,DiscussionDraft>>({})
  const boardView=page==='board'||page==='list'||page==='gantt'||page==='wh-gantt'
  const currentBoardMode:BoardMode|null=page==='list'?'list':page==='gantt'||page==='wh-gantt'?'gantt':page==='board'?'board':null
  const boardMode=useRef<BoardMode>(currentBoardMode??readBoardView())
  if(currentBoardMode){
    boardMode.current=currentBoardMode
    saveBoardView(currentBoardMode)
  }
  const returnView=page==='mine'?'mine':page==='list'?'list':page==='gantt'||page==='wh-gantt'?'gantt':'board'
  const mineDetail=page==='mine'&&id.match(/^(\d+):(.+)$/)
  const scroll=useRef({left:0,top:0,canvas:0,id:'',view:''})
  const selected = mineDetail ? selectItem(snapshot.requirements,mineDetail[2]) :
    (boardView||page==='detail'||page==='pool') && id ? selectItem(snapshot.requirements,id) : undefined
  const version=selectVersion(snapshot.versions,boardView ? versionName : selected?.req?.version || versionName)
  const versionRows=useMemo(()=>requirements.filter(r=>scheduled(r)&&r.version===version?.name),[requirements,version?.name])
  const members=useMemo(()=>{
    const grants=new Set(snapshot.agents.filter(a=>!a.revokedAt&&Date.parse(a.expiresAt)>now).map(a=>a.id))
    return snapshot.members.filter(m=>!m.example&&!m.disabled&&(m.kind==='human'||grants.has(m.id)))
  },[snapshot.members,snapshot.agents,expired])
  const waitOwners=members.filter(m=>permitsParticipation(m,'plan')).map(m=>m.name)
  const helpers=members.filter(m=>m.name!==actor.name&&m.kind==='human'&&permits(m,'discuss')).map(m=>m.name)
  const coordinators=(ends:string[],tasks:Task[]=[])=>members.filter(m=>m.kind==='human'||snapshot.agents.some(a=>
    a.id===m.id&&(a.capabilities?.includes('plan')||singleScope(ends,tasks)&&a.capabilities?.includes('develop')))).map(m=>m.name)
  const hasDraft=Object.values(drafts).some(v=>v.text.trim())
  useEffect(()=>{
    if(!hasDraft)return
    const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',prevent)
    return ()=>window.removeEventListener('beforeunload',prevent)
  },[hasDraft])
  function confirmLeave(){return !hasDraft||window.confirm('还有未发布的讨论。确定放弃草稿并离开当前项目吗？')}
  function forgetDialog(){
    client.visit.values.delete('resume')
    delete client.visit.label
  }
  function open(next:Panel){
    if(dialog?.kind==='history'||dialog?.kind==='notifications'){
      client.visit.values.set('lookup',{kind:dialog.kind,position:capturePosition()})
    }else if(!dialog)client.visit.values.delete('lookup')
    setDialog(next)
  }
  function dismiss(){
    const lookup=client.visit.values.get('lookup') as {kind:'history'|'notifications',position:ReturnType<typeof capturePosition>}|undefined
    if(!lookup)return close()
    client.visit.values.delete('lookup')
    forgetDialog()
    client.visit.position=lookup.position
    setDialog({kind:lookup.kind})
  }
  function close(){
    client.visit.values.delete('lookup')
    forgetDialog()
    setDialog(null)
    if(page==='pool' && id){if(!backFromRecord())client.navigate('pool');return}
    if(mineDetail&&selected?.req&&!scheduled(selected.req))goBack()
    if((boardView||page==='detail') && selected?.task&&!backFromRecord())client.navigate(page,selected.req?.id)
  }
  const fromRecord=!!(id&&client.origin&&client.visit.depth===client.origin.depth+1)
  const fromLookup=dialog?.kind==='history'||dialog?.kind==='notifications'||((dialog?.kind==='task'||dialog?.kind==='resolve')&&client.visit.values.has('lookup'))
  function backFromRecord(){return fromRecord&&client.back()}
  function rememberDialog(){
    forgetDialog()
    if(!dialog)return
    const {visit}=client
    if(dialog.kind==='task'){
      visit.label='任务详情'
      visit.values.set('resume',{kind:'task',id:dialog.task.id})
    }else if(dialog.kind==='resolve'){
      visit.label='决策详情'
      visit.values.set('resume',{kind:'resolve',id:dialog.decision.id})
    }else if(dialog.kind==='queue'){
      visit.label={bugs:'缺陷详情',ideas:'提案详情',agents:'运行详情'}[dialog.route]
      visit.values.set('resume',dialog)
    }else if(dialog.kind==='history'||dialog.kind==='notifications'){
      visit.label=dialog.kind==='history'?'项目记忆':'通知'
      visit.values.set('resume',{kind:dialog.kind})
    }
  }
  function go(next:string,key?:string,menu=false) {
    const {origin}=client
    if(!menu&&key&&fromLookup){
      rememberDialog()
      setDialog(null)
      client.navigate(next,key,'related')
      return
    }
    if(!menu&&key&&next==='detail'&&origin&&['board','list','gantt','wh-gantt','mine'].includes(origin.page)&&
        (origin.page==='mine'?origin.id.split(':')[1]:origin.id)===key&&client.back())return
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
    if(!menu)rememberDialog()
    setDialog(null)
    const target=next==='board'&&!key?boardMode.current:next
    if(target!=='detail'||key!==id)setTab(0)
    if(target==='mine' && page!=='mine' && !page.startsWith('wh-')){setMineTab(0);setMineFilters({})}
    client.navigate(target,key,menu?'menu':'link')
  }
  function goMenu(next:string){go(next,undefined,next!=='account')}
  function switchBoardView(mode:BoardMode){
    boardMode.current=mode
    saveBoardView(mode)
    setDialog(null)
    setTab(0)
    client.navigate(mode)
  }
  function show(r: Requirement, section=0) {
    if(fromLookup){
      go(scheduled(r)?'detail':'pool',r.id)
      setTab(section)
      return
    }
    if(!boardView&&page!=='mine'&&id!==r.id)rememberDialog()
    if(page==='mine'){
      setDialog(null)
      setTab(section)
      client.navigate('mine',mineTab+':'+r.id)
      return
    }
    if(!scheduled(r)) {go('pool',r.id);setTab(section);if(page==='pool'&&id===r.id)setDialog({kind:'evaluate',req:r});return}
    if(boardView){
      if(!id){
        if(!boardFilters.allVersions)chooseVersion(r.version)
        const rail=document.querySelector<HTMLElement>(returnView==='gantt'?'.gx-scroll':
          returnView==='list'?'.board>.panel:not(.summary)':'.rental-kanban [class*="kanban-board_scroller"]')
        const inner=rail?.querySelector('.tableScroll')||rail
        const canvas=document.querySelector<HTMLElement>('.canvas')?.scrollTop||0
        scroll.current={left:inner?.scrollLeft||0,top:rail?.scrollTop||0,canvas,id:r.id,view:returnView}
      }
      setDialog(null)
      setTab(section)
      if(id!==r.id)client.navigate(page,r.id)
      return
    }
    chooseVersion(r.version)
    go('detail',r.id)
    setTab(section)
  }
  // A cited record is a temporary detour. Keep the discussion's visit even
  // when both records live under the same board or iteration URL prefix.
  const fromDiscussion=client.origin?.page===page&&client.origin.label==='讨论'
  function openReference(item:WorkReference){
    if(item.kind==='Bug')return go('bugs',item.id)
    const req=execution.reqs.get(item.parent||item.id)
    if(!req)return
    if(!scheduled(req))return go('pool',item.id)
    if(dialog||!boardView&&page!=='detail')return go('detail',item.id)
    client.visit.label='讨论'
    setTab(0)
    client.navigate(page,item.id,'related')
  }
  function goBack(){
    if((page==='detail'||fromDiscussion)&&client.back())return
    go(returnView,undefined,true)
  }
  // Independent iteration browsing has no caller. Locate this requirement in
  // the last board view without reusing a filter that would hide the row.
  function locateOnBoard(r:Requirement){
    if(!scheduled(r))return locate(r)
    const f=boardFilters
    if(!matched([r],f,searchIndex).length||
      (f.agent||f.takeover)&&!visibleActivity(execution.byRequirement.get(r.id)??[],f.agent,f.takeover).length||
      boardMode.current==='gantt'&&f.risks&&!ganttFacts(r,today,snapshot.versions).risk){
      setBoardFilters({allVersions:f.allVersions,testDateSort:f.testDateSort,week:f.week})
    }
    chooseVersion(r.version)
    scroll.current={left:0,top:0,canvas:0,id:r.id,view:'locate'}
    go('board',undefined,true)
  }
  function locate(r: Requirement) {
    setBoardFilters({}); setPoolFilters({})
    chooseVersion(r.version||'')
    scroll.current={left:0,top:0,canvas:0,id:r.id,view:'locate'}
    go(scheduled(r)?boardMode.current:'pool',undefined,true)
  }
  // A deep link is resolved only inside the freshly selected project.
  useEffect(()=>{
    setDialog(null)
    if(mineDetail)setMineTab(Number(mineDetail[1]))
    if(client.loading||client.error)return
    const resume=client.visit.values.get('resume') as ResumePanel|undefined
    if(resume){
      if(resume.kind==='task'){
        const {req,task}=selectItem(requirements,resume.id)
        if(req&&task){setDialog({kind:'task',req,task});return}
        forgetDialog()
      }else if(resume.kind==='resolve'){
        const decision=snapshot.decisions.find(item=>item.id===resume.id)
        const req=decision&&execution.reqs.get(decision.req)
        if(req&&decision){setDialog({kind:'resolve',req,decision});return}
        forgetDialog()
      }else{setDialog(resume);return}
    }
    if(!id||!selected?.req)return
    const {req,task}=selected
    if(page==='pool' && scheduled(req)) {client.navigate('detail',req.id,'replace');return}
    if((boardView||page==='detail') && !scheduled(req)) {client.navigate('pool',req.id,'replace');return}
    if(boardView){
      if(!versionName&&!boardFilters.allVersions)chooseVersion(req.version)
      if(task)setDialog({kind:'task',req,task})
    }
    if(page==='pool'||mineDetail&&!scheduled(req))setDialog({kind:'evaluate',req})
    if(page==='detail'){
      chooseVersion(req.version)
      if(task)setDialog({kind:'task',req,task})
    }
  },[client.visit,client.loading,client.error,selected?.req?.id,selected?.task?.id])
  return { ...client,user:actor,allowedPage,today,tomorrow,data:snapshot,items,execution,searchIndex,version,versionRows,chooseVersion,boardFilters,setBoardFilters,
    poolFilters,setPoolFilters,mineFilters,setMineFilters,dialog,open,close,dismiss,go,switchBoardView,show,locate,locateOnBoard,tab,setTab,mineTab,setMineTab,
    drafts,setDrafts,members,waitOwners,helpers,coordinators,confirmLeave,returnView,inbox,
    mineDetail:!!mineDetail,backFromDetail:goBack,openReference,fromDiscussion,goMenu,fromRecord,backFromRecord,scroll,selected }
}
export function Workspace({children}:{children:ReactNode}) {
  const value=useWorkspace()
  return <Context.Provider value={value}>{children}</Context.Provider>
}
