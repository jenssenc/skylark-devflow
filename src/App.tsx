import {isAutomationManager} from './roles'
import {WorkHours,canManageHours} from './workHours'
import {Component,lazy,Suspense,useEffect,type ReactNode} from 'react'
import {CloudOff, Folder, LoaderCircle, LockKeyhole} from 'lucide-react'
import {useDevflow} from './client'
import {pageLabel} from './navigation'
import {Workspace, useWork} from './work/context'
import {Account, Header, Login} from './work/account'
import {Empty, Unknown} from './work/controls'
import {Board} from './work/Board'
import {Editor, Pool, RequirementDialog} from './work/requirements'
import {BoardDetail,Iteration} from './work/Iteration'
import {Mine} from './work/Mine'
import {RequirementAssist} from './work/Assistance'
import {DirectDelivery, Split, TaskDialog} from './work/tasks'
import {Decision, Resolve} from './work/decisions'
import {Preview} from './work/preview'
import './work/appearance/appearance.css'
import './work/work.css'

const Extra=lazy(()=>import('./extra/index'))
const QueueDialog=lazy(()=>import('./extra/index').then(m=>({default:m.QueueDialog})))
const Admin=lazy(()=>import('./Admin'))
const AppearancePage=lazy(()=>import('./work/appearance/AppearancePage').then(m=>({default:m.AppearancePage})))
const AccountPage=lazy(()=>import('./work/AccountPage').then(m=>({default:m.AccountPage})))

// A failed chunk load should leave navigation and project switching available.
class PageBoundary extends Component<{children:ReactNode}>{
  state={failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  render(){
    return this.state.failed?<Empty title="页面暂时无法打开" detail="请检查连接，重新载入当前页面。" action="重新载入" icon={CloudOff} onClick={()=>location.reload()}/>:this.props.children
  }
}

function Overlay(){
  const {dialog:p}=useWork()
  if(!p||p.kind==='notifications')return null
  if(p.kind==='queue')return <PageBoundary><Suspense fallback={<Loading/>}><QueueDialog key={p.route+p.id}/></Suspense></PageBoundary>
  if(!('req' in p))return p.kind==='create'?<Editor scenario={p.scenario}/>:<Account key={p.kind+(p.kind==='access'?(p.memberId??'')+(p.remove?'-rm':''):'')} kind={p.kind} memberId={p.kind==='access'?p.memberId:undefined} removeMode={p.kind==='access'?p.remove:undefined}/>
  switch(p.kind){
    case 'reqAssist':return <RequirementAssist key={p.req.id} initial={p.req} create={p.create} requestId={p.requestId}/>
    case 'task':return <TaskDialog key={p.task.id} r={p.req} task={p.task} requestId={p.requestId}/>
    case 'deliver':return <DirectDelivery key={p.req.id} r={p.req}/>
    case 'split':return <Split r={p.req}/>
    case 'edit':return <Editor req={p.req}/>
    case 'decision':return <Decision r={p.req} task={p.task} previous={p.decision}/>
    case 'resolve':return <Resolve r={p.req} decision={p.decision}/>
    case 'preview':return <Preview r={p.req} task={p.task}/>
    default:return <RequirementDialog key={p.kind} panel={p}/>
  }
}
function Loading({text='正在读取需求…'}:{text?:string}){return <div className="skeleton" role="status" aria-busy="true"><LoaderCircle className="work-spin" size={20}/>{text}</div>}
function Main(){
  const {page,id,go,project,open,error,failureKind,refresh,notify,loading,user,allowedPage,items}=useWork()
  const restricted=page==='agents'&&!allowedPage(page)
  const nonManager=!isAutomationManager(user)
  // Older maintenance links pointed at the delegation console. Resolve only
  // the current member's own open item and replace the obsolete history entry.
  const personalLink=page==='agents'&&nonManager&&!loading&&!error&&!!project&&!!id&&items.some(x=>x.route==='mine'&&x.id===id)
  useEffect(()=>{if(personalLink)window.location.replace('#mine/'+encodeURIComponent(id))},[personalLink,id])
  if(page==='admin')return user.platformAdmin===true?<Admin/>:<Empty title="无平台管理权限" action="返回工作台" onClick={()=>go('board')} icon={LockKeyhole}/>
  if(page==='appearance')return <AppearancePage/>
  if(page==='account')return <AccountPage/>
  if(loading||personalLink||error){
    const board=['board','list','gantt','wh-gantt'].includes(page)&&!id
    const state=loading||personalLink?<Loading text={board?'正在读取需求…':'正在读取项目数据…'}/>:failureKind==='denied'?
      <Empty title="当前项目不可访问" detail="请切换到你已加入的项目。" action="切换项目" icon={LockKeyhole} onClick={()=>open({kind:'project'})}/>:
      <Empty title={board?'需求暂时无法加载':'项目数据暂时无法加载'} detail={failureKind==='network'?'网络连接中断，请检查网络后重试。':'服务暂时不可用，请稍后重试。'} action="重新加载" icon={CloudOff} onClick={()=>void refresh().catch(e=>notify(e.message))}/>
    return board?<Board state={state}/>:<main className="workspace"><div className="heading"><h1>{page==='detail'&&!id?'迭代记录':pageLabel({page,id})}</h1></div><div className="panel blank">{state}</div></main>
  }
  if(!project)return <Empty title="尚未加入项目" detail="可以新建项目以开始协作。" action="新建项目" icon={Folder} onClick={()=>open({kind:'newProject'})}/>
  if(restricted)return <Empty icon={LockKeyhole} title="当前身份无权访问" action="返回我的任务" onClick={()=>go('mine')}/>
  switch(page){
    case 'board':case 'list':case 'gantt':case 'wh-gantt':return <Board detail={id?<BoardDetail/>:null}/>
    case 'pool':return <Pool/>
    case 'detail':return <Iteration/>
    case 'mine':return <Mine/>
    case 'agents':case 'ideas':case 'bugs':case 'versions':case 'skills':return <Extra key={page} page={page}/>
    case 'wh-week':case 'wh-entry':case 'wh-draft':case 'wh-people':case 'wh-calendar':case 'wh-requests':case 'wh-detail':case 'wh-versions':case 'wh-analysis':case 'wh-estimate':case 'wh-export':case 'wh-settings':
    case 'wh-plan':case 'wh-plan-year':case 'wh-plan-settings':case 'wh-plan-export':
      if(!WorkHours||!user.workHours?.installed)return <Unknown onClick={()=>go('mine')}/>
      if((!user.workHours.enabled||(page.startsWith('wh-plan')||page==='wh-estimate'&&!id.includes(':'))&&!user.workHours.planning)&&!(page==='wh-plan-settings'&&canManageHours(user)))
        return <Empty title={user.workHours.enabled?'估时与预排已关闭':'工时模块已关闭'} action="返回我的任务" onClick={()=>go('mine')}/>
      return <WorkHours page={page}/>
    default:return <Unknown onClick={()=>go('board')}/>
  }
}
function Shell(){
  const {page,dialog,error}=useWork()
  useEffect(()=>{
    const focusSearch=(event:KeyboardEvent)=>{
      if(event.key!=='/'||event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return
      if(!(event.target instanceof Element)||event.target.closest('input,textarea,select,[contenteditable]'))return
      if(document.querySelector('[role=alertdialog],[role=listbox],[role=menu]'))return
      // A shortcut in a dialog must never move focus to a search field behind it.
      const dialog=event.target.closest('[role=dialog]')
      if(!dialog&&document.querySelector('[role=dialog]'))return
      const scope=dialog??document.querySelector('.canvas')
      const search=scope?.querySelector<HTMLInputElement>('input[aria-keyshortcuts="/"]:enabled')
      if(search){event.preventDefault();search.focus()}
    }
    window.addEventListener('keydown',focusSearch)
    return ()=>window.removeEventListener('keydown',focusSearch)
  },[])
  return <><Header/><div className="canvas" key={page==='list'||page==='gantt'||page==='wh-gantt'?'board':page.startsWith('wh-')?'wh':page}>
    <PageBoundary><Suspense fallback={<div className="skeleton" role="status">正在载入页面…</div>}><Main/></Suspense></PageBoundary>
  </div>{dialog&&(!error||dialog.kind==='project'||dialog.kind==='account'||dialog.kind==='newProject')&&
    <PageBoundary key={dialog.kind}><Suspense fallback={<Loading text="正在载入表单…"/>}><Overlay/></Suspense></PageBoundary>}</>
}
export function App(){
  const {user,loading,project}=useDevflow()
  if(!user)return loading?<Loading/>:<Login/>
  return <Workspace key={[user.id,project?.id,project?.role,JSON.stringify(user.roles),user.profileId,user.permissions?.join(','),user.disabled].join('/')}><Shell/></Workspace>
}
export default App
