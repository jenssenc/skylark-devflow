import {Component,lazy,Suspense,useEffect,type ReactNode} from 'react'
import {CloudOff, Folder, LoaderCircle, LockKeyhole} from 'lucide-react'
import {useDevflow} from './client'
import {Workspace, useWork} from './work/context'
import {Account, Header, Login} from './work/account'
import {Empty, Unknown} from './work/controls'
import {Board} from './work/Board'
import {Editor, Pool, RequirementDialog} from './work/requirements'
import {BoardDetail,Iteration} from './work/Iteration'
import {Mine} from './work/Mine'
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
const WorkHours=lazy(()=>import('./wh/index'))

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
  if(!p)return null
  if(p.kind==='queue')return <PageBoundary><Suspense fallback={<Loading/>}><QueueDialog key={p.route+p.id}/></Suspense></PageBoundary>
  if(!('req' in p))return p.kind==='create'?<Editor scenario={p.scenario}/>:<Account key={p.kind+(p.kind==='access'?(p.memberId??'')+(p.remove?'-rm':''):'')} kind={p.kind} memberId={p.kind==='access'?p.memberId:undefined} removeMode={p.kind==='access'?p.remove:undefined}/>
  switch(p.kind){
    case 'task':return <TaskDialog key={p.task.id} r={p.req} task={p.task}/>
    case 'deliver':return <DirectDelivery key={p.req.id} r={p.req}/>
    case 'split':return <Split r={p.req}/>
    case 'edit':return <Editor req={p.req}/>
    case 'decision':return <Decision r={p.req} task={p.task} previous={p.decision}/>
    case 'resolve':return <Resolve r={p.req} decision={p.decision}/>
    case 'preview':return <Preview r={p.req} task={p.task}/>
    default:return <RequirementDialog key={p.kind} panel={p}/>
  }
}
function Loading(){return <div className="skeleton" role="status" aria-busy="true"><LoaderCircle className="work-spin" size={20}/>正在读取需求…</div>}
function Main(){
  const {page,id,go,project,open,error,refresh,notify,loading,user,allowedPage,items}=useWork()
  const restricted=page==='agents'&&!allowedPage(page)
  const nonManager=!(['pm','admin'].includes(user.role)&&(!user.profileId||user.permissions?.includes('delegate')===true))
  // Older maintenance links pointed at the delegation console. Resolve only
  // the current member's own open item and replace the obsolete history entry.
  const personalLink=page==='agents'&&nonManager&&!loading&&!error&&!!project&&!!id&&items.some(x=>x.route==='mine'&&x.id===id)
  useEffect(()=>{if(personalLink)window.location.replace('#mine/'+encodeURIComponent(id))},[personalLink,id])
  if(page==='admin')return user.platformAdmin===true?<Admin/>:<Empty title="无平台管理权限" action="返回工作台" onClick={()=>go('board')} icon={LockKeyhole}/>
  if(page==='appearance')return <AppearancePage/>
  if(page==='account')return <AccountPage/>
  if(loading||personalLink)return <Board state={<Loading/>}/>
  if(error){
    const denied=/无权|不可用|无权限|拒绝|无.*访问|已失效/.test(error)&&!error.includes('暂时')
    return <Board state={denied?<Empty title="当前项目不可访问" detail="请切换到你已加入的项目。" action="切换项目" icon={LockKeyhole} onClick={()=>open({kind:'project'})}/>:<Empty title="需求暂时无法加载" detail="筛选条件已保留，请检查网络后重试。" action="重新加载" icon={CloudOff} onClick={()=>void refresh().catch(e=>notify(e.message))}/>}/>
  }
  if(!project)return <Empty title="尚未加入项目" detail="可以新建项目以开始协作。" action="新建项目" icon={Folder} onClick={()=>open({kind:'newProject'})}/>
  if(restricted)return <Empty icon={LockKeyhole} title="当前身份无权访问" action="返回我的任务" onClick={()=>go('mine')}/>
  switch(page){
    case 'board':case 'list':case 'gantt':case 'wh-gantt':return <Board detail={id?<BoardDetail/>:null}/>
    case 'pool':return <Pool/>
    case 'detail':return <Iteration/>
    case 'mine':return <Mine/>
    case 'agents':case 'ideas':case 'bugs':case 'versions':case 'skills':return <Extra key={page} page={page}/>
    case 'wh-week':case 'wh-entry':case 'wh-draft':case 'wh-people':case 'wh-calendar':case 'wh-requests':case 'wh-detail':case 'wh-versions':case 'wh-analysis':case 'wh-estimate':case 'wh-export':case 'wh-settings':return <WorkHours page={page}/>
    default:return <Unknown onClick={()=>go('board')}/>
  }
}
function Shell(){
  const {page,dialog,error}=useWork()
  useEffect(()=>{
    const focusSearch=(event:KeyboardEvent)=>{
      if(event.key!=='/'||event.ctrlKey||event.metaKey||event.altKey||event.isComposing||document.querySelector('[role=dialog],[role=listbox]'))return
      if(event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable]'))return
      const search=document.querySelector<HTMLInputElement>('.canvas .search input')
      if(search){event.preventDefault();search.focus()}
    }
    window.addEventListener('keydown',focusSearch)
    return ()=>window.removeEventListener('keydown',focusSearch)
  },[])
  return <><Header/><div className="canvas" key={page==='list'||page==='gantt'||page==='wh-gantt'?'board':page.startsWith('wh-')?'wh':page}>
    <PageBoundary><Suspense fallback={<div className="skeleton" role="status">正在载入页面…</div>}><Main/></Suspense></PageBoundary>
  </div>{(!error||dialog?.kind==='project'||dialog?.kind==='account'||dialog?.kind==='newProject')&&<Overlay/>}</>
}
export function App(){
  const {user,loading,project}=useDevflow()
  if(!user)return loading?<Loading/>:<Login/>
  return <Workspace key={[user.id,project?.id,project?.role,user.profileId,user.permissions?.join(','),user.disabled].join('/')}><Shell/></Workspace>
}
export default App
