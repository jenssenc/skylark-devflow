import {permitsParticipation} from '../roles'
import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ganttFacts} from './ganttModel'
import {executionIndex,visibleActivity} from './execution'
import type {ReadingPosition} from './discussionThread'
import {discussionDrafts} from './discussionDrafts'
import {projectInbox} from './inbox'
import type {Scenario} from './scenario-data'
import {useExpiry} from './expiry'
import {testDay} from './testDate'
import {useDevflow,usePageState} from '../client'
import {capturePosition,readSavedBoardView,saveBoardView,useRestorePosition,type BoardViewMode} from '../navigation'
import type {WorkReference} from './discussionReferences'
import type {BodyNotice} from '../types'
import {singleScope} from './direct'
import {matched, normalize, permits, queue, scheduled, selectItem, selectVersion, type Entity, type Filters, type Person, type Requirement, type Snapshot, type Task} from './model'

export type Panel =
  | {kind:'account'|'project'|'newProject'|'members'|'member'|'password'|'history'|'notifications'}
  | {kind:'access',memberId?:string,remove?:boolean}
  | {kind:'create',scenario?:Scenario}
  | {kind:'queue',route:'ideas'|'bugs'|'agents',id:string,evaluationPosition?:ReturnType<typeof capturePosition>}
  | {kind:'evaluate'|'reject'|'restore'|'schedule'|'unschedule'|'edit'|'split'|'claim'|'accept'|'decision'|'move'|'preview', req:Requirement, stage?:string, task?:Task, decision?:Entity}
  | {kind:'deliver',req:Requirement}
  | {kind:'reqAssist',req:Requirement,create?:boolean,requestId?:string}
  | {kind:'task',req:Requirement,task:Task,requestId?:string}
  | {kind:'resolve',req:Requirement,decision:Entity}

type BoardMode = BoardViewMode
type ResumePanel = Extract<Panel,{kind:'queue'}> | {kind:'task',id:string,requestId?:string} | {kind:'reqAssist',id:string,requestId?:string} | {kind:'resolve',id:string} | {kind:'history'|'notifications'}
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
    ...snapshot.requirements.flatMap(r=>r.executionSummary?.verified&&r.executionSummary.expiresAt?[r.executionSummary.expiresAt]:[]),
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
  const inbox=useMemo(()=>projectInbox(snapshot,actor),[snapshot,user,actor.role,expired])
  const [dialog,setDialog]=useState<Panel|null>(null)
  const [versionName,chooseVersion]=usePageState('version','')
  const [boardFilters,setBoardFilters]=usePageState<Filters>('boardFilters',{})
  const [poolFilters,setPoolFilters]=usePageState<Filters>('poolFilters',{})
  const [mineFilters,setMineFilters]=usePageState<Filters>('mineFilters',{})
  const [tab,setTab]=usePageState('section',0)
  const [mineTab,setMineTab]=usePageState('mineTab',1)
  useRestorePosition(client.visit,client.loading)
  const [drafts]=useState(discussionDrafts)
  const boardView=page==='board'||page==='list'||page==='gantt'||page==='wh-gantt'
  const currentBoardMode:BoardMode|null=page==='list'?'list':page==='gantt'||page==='wh-gantt'?'gantt':page==='board'?'board':null
  const savedBoardMode=readSavedBoardView(actor.id)
  const boardMode=useRef<BoardMode>(savedBoardMode)
  useEffect(()=>{
    boardMode.current=savedBoardMode
    if(!location.hash&&boardView&&!id&&savedBoardMode!==currentBoardMode){
      client.navigate(savedBoardMode,'','replace')
    }
  },[actor.id,savedBoardMode])
  if(currentBoardMode && location.hash){
    boardMode.current=currentBoardMode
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
  useEffect(()=>{
    const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true}
    const sync=()=>drafts.dirty()?window.addEventListener('beforeunload',prevent):window.removeEventListener('beforeunload',prevent)
    const unsubscribe=drafts.subscribe(sync)
    sync()
    return ()=>{unsubscribe();window.removeEventListener('beforeunload',prevent)}
  },[drafts])
  function confirmLeave(){return !drafts.dirty()||window.confirm('还有未发布的讨论。确定放弃草稿并离开当前项目吗？')}
  function forgetDialog(){
    client.visit.values.delete('resume')
    delete client.visit.label
  }
  function open(next:Panel){
    // Opening an original can unmount both the search and its trigger. Keep
    // the account entry separate from the selected row inside the dialog.
    if(next.kind==='history'||next.kind==='notifications'){
      const values=client.visit.values
      if(page==='account'&&document.activeElement?.closest('main[data-account-page] button'))values.set('lookup.entry',capturePosition())
      else values.delete('lookup.entry')
    }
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
    const entry=client.visit.values.get('lookup.entry') as ReturnType<typeof capturePosition>|undefined
    if(entry&&(dialog?.kind==='history'||dialog?.kind==='notifications'))client.visit.position=entry
    client.visit.values.delete('lookup.entry')
    client.visit.values.delete('lookup')
    forgetDialog()
    // My Tasks presents a linked Bug or proposal in the same modal slot.
    // Reload the parent from current project data when closing that child.
    if(dialog?.kind==='queue'&&dialog.evaluationPosition&&mineDetail&&selected?.req&&!scheduled(selected.req)){
      client.visit.position=dialog.evaluationPosition
      setDialog({kind:'evaluate',req:selected.req})
      return
    }
    setDialog(null)
    if(page==='pool' && id){if(!backFromRecord())client.navigate('pool');return}
    if(mineDetail&&selected?.req&&(!scheduled(selected.req)||selected.task))goBack()
    if((boardView||page==='detail') && selected?.task&&!backFromRecord())client.navigate(page,selected.req?.id)
  }
  const fromRecord=!!(id&&client.origin&&client.visit.depth===client.origin.depth+1)
  const fromLookup=dialog?.kind==='history'||dialog?.kind==='notifications'||((dialog?.kind==='task'||dialog?.kind==='resolve'||dialog?.kind==='reqAssist')&&client.visit.values.has('lookup'))
  function backFromRecord(){return fromRecord&&client.back()}
  function rememberDialog(){
    forgetDialog()
    if(!dialog)return
    const {visit}=client
    if(dialog.kind==='task'){
      visit.label='任务详情'
      visit.values.set('resume',{kind:'task',id:dialog.task.id,requestId:dialog.requestId})
    }else if(dialog.kind==='reqAssist'&&!dialog.create){
      visit.label='协助请求'
      visit.values.set('resume',{kind:'reqAssist',id:dialog.req.id,requestId:dialog.requestId??dialog.req.assistance?.at(-1)?.id})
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
  function openLookupResult(next:string,key:string){
    rememberDialog()
    setDialog(null)
    return client.navigate(next,key,'related')
  }
  function openMineGroup(group:0|11){
    setTab(0)
    setMineTab(group)
    setMineFilters({})
    openLookupResult('mine','')
  }
  function openBodyNotice(notice:BodyNotice){
    const req=execution.reqs.get(notice.workId)
    const next=openLookupResult(notice.kind==='bug'?'bugs':req&&scheduled(req)?'detail':'pool',notice.workId)
    next?.values.set('section',0)
    next?.values.set('body.mention',notice.observation==null?'description':'observation/'+notice.observation)
  }
  function go(next:string,key?:string,menu=false) {
    const {origin}=client
    if(!menu&&key&&fromLookup){
      openLookupResult(next,key)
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
        const evaluationPosition=dialog?.kind==='evaluate'?capturePosition():undefined
        setDialog({kind:'queue',route:next,id:key,evaluationPosition})
        return
      }
    }
    if(!menu)rememberDialog()
    setDialog(null)
    const target=next==='board'&&!key?boardMode.current:next
    if(target!=='detail'||key!==id)setTab(0)
    if(target==='mine' && page!=='mine' && !page.startsWith('wh-')){setMineTab(1);setMineFilters({})}
    // Keep the filtered pool as the caller. The evaluation itself can be
    // replaced by a scheduled detail without leaving a stale dialog in history.
    const evaluating=page==='pool'&&!id&&target==='pool'&&!!key
    client.navigate(target,key,menu?'menu':evaluating?'related':'link')
  }
  function goMenu(next:string){go(next,undefined,next!=='account')}
  function switchBoardView(mode:BoardMode){
    boardMode.current=mode
    saveBoardView(mode,actor.id)
    setDialog(null)
    setTab(0)
    client.navigate(mode)
  }
  function finishDiscussionSchedule(r:Requirement,anchor:string){
    if(dialog?.kind!=='evaluate'||dialog.req.id!==r.id)return
    setDialog(null)
    // My Tasks keeps its category and filters. Replace only a pool evaluation.
    const position=client.visit.values.get('discussion.match') as (ReadingPosition & {id:string})|undefined
    const next=mineDetail?client.visit:client.navigate('detail',r.id,'replace')
    next?.values.set('discussion.match',{id:r.id,anchor,through:position?.id===r.id?position.through:r.comments.length})
  }
  function show(r: Requirement, section=0, reading?:ReadingPosition) {
    if(fromLookup){
      const destination=openLookupResult(scheduled(r)?'detail':'pool',r.id)
      if(section===1&&reading)destination?.values.set('discussion.match',{id:r.id,anchor:reading.anchor,through:reading.through})
      setTab(section)
      return
    }
    if(!scheduled(r)&&selected?.req?.id===r.id&&(mineDetail||page==='pool')){
      // A link to this very requirement changes the pane, not the route.
      setTab(section)
      if(dialog?.kind!=='evaluate')setDialog({kind:'evaluate',req:r})
      return
    }
    if(!boardView&&page!=='mine'&&id!==r.id)rememberDialog()
    if(page==='mine'){
      setDialog(null)
      setTab(section)
      client.navigate('mine',mineTab+':'+r.id)
      return
    }
    if(!scheduled(r)) {go('pool',r.id);setTab(section);return}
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
  const fromDiscussion=client.origin?.page===page&&['讨论','需求详情','缺陷详情'].includes(client.origin.label??'')
  function openReference(item:Pick<WorkReference,'id'|'parent'|'kind'>,source:'讨论'|'需求详情'|'缺陷详情'='讨论'){
    if(source!=='讨论'&&dialog?.kind==='queue'){
      // A Bug opened in My Tasks must resume in its original modal slot.
      const target=execution.reqs.get(item.parent||item.id)
      openLookupResult(item.kind==='Bug'?'bugs':target&&scheduled(target)?'detail':'pool',item.id)
      setTab(0)
      return
    }
    if(item.kind==='Bug')return go('bugs',item.id)
    const req=execution.reqs.get(item.parent||item.id)
    if(!req)return
    const destination=scheduled(req)?'detail':'pool'
    if(fromLookup||dialog&&dialog.kind!=='evaluate')return go(destination,item.id)
    // An evaluation can point to another evaluation. Keep both visits even
    // when they share a page, so closing the second restores the exact link.
    const route=mineDetail?'mine':boardView&&scheduled(req)?page:destination
    setDialog(null)
    client.visit.label=source
    setTab(0)
    client.navigate(route,mineDetail?mineTab+':'+item.id:item.id,'related')
  }
  function goBack(){
    if((page==='detail'||fromDiscussion)&&client.back())return
    go(returnView)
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
        if(req&&task){setDialog({kind:'task',req,task,requestId:resume.requestId});return}
        forgetDialog()
      }else if(resume.kind==='reqAssist'){
        const req=execution.reqs.get(resume.id)
        if(req?.assistance?.length){setDialog({kind:'reqAssist',req,requestId:resume.requestId});return}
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
    else if(mineDetail&&task)setDialog({kind:'task',req,task})
    if(page==='detail'){
      chooseVersion(req.version)
      if(task)setDialog({kind:'task',req,task})
    }
  },[client.visit,client.loading,client.error,selected?.req?.id,selected?.task?.id])
  return { ...client,user:actor,allowedPage,today,tomorrow,data:snapshot,items,execution,searchIndex,version,versionRows,chooseVersion,boardFilters,setBoardFilters,
    poolFilters,setPoolFilters,mineFilters,setMineFilters,dialog,open,close,dismiss,go,switchBoardView,show,locate,locateOnBoard,tab,setTab,mineTab,setMineTab,openMineGroup,
    drafts,members,waitOwners,helpers,coordinators,confirmLeave,returnView,inbox,finishDiscussionSchedule,
    mineDetail:!!mineDetail,backFromDetail:goBack,openReference,openBodyNotice,fromDiscussion,goMenu,fromRecord,backFromRecord,scroll,selected }
}
export function Workspace({children}:{children:ReactNode}) {
  const value=useWorkspace()
  return <Context.Provider value={value}>{children}</Context.Provider>
}
