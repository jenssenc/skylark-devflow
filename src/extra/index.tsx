import { useDevflow } from '../client'
import Ideas,{Review} from './ideas'
import Bugs,{BugDetails} from './bugs'
import Versions from './versions'
import Skills from './skills'
import Agents,{RunDetail} from './agents'
import {Empty,Missing} from './common'
import {useWork} from '../work/context'
import type {Bug,Proposal,Run} from './model'
import './extra.css'

const pages = {ideas:Ideas,bugs:Bugs,versions:Versions,skills:Skills,agents:Agents}
export function QueueDialog(){
  const {dialog,close,allowedPage}=useWork()
  const {data}=useDevflow()
  if(dialog?.kind!=='queue')return null
  const {route,id}=dialog
  if(route==='bugs'){
    const bug=data.bugs.find(row=>row.id===id)
    if(bug)return <BugDetails current={bug as Bug} close={close}/>
  }
  if(route==='ideas'){
    const idea=data.proposals.find(row=>row.id===id)
    if(idea)return <Review current={idea as Proposal} close={close}/>
  }
  if(route==='agents'&&allowedPage(route)){
    const run=data.runs.find(row=>row.id===id)
    if(run)return <RunDetail current={run as Run} close={close}/>
  }
  return <Missing close={close}/>
}
export default function Extra({page}:{page:string}) {
  const {project,user,navigate}=useDevflow()
  if (!project || !user || !Object.hasOwn(pages,page)) return null
  if(page==='agents' && (user.kind!=='human'||user.disabled||user.example))return <main className="workspace"><section className="panel"><Empty title="无权管理 Agent" detail="请使用有效的项目成员账号管理外部 Agent 授权。" action="返回我的任务" onClick={()=>navigate('mine')}/></section></main>
  const Page=pages[page as keyof typeof pages]
  // An empty custom role and the built-in role have opposite defaults.
  return <Page key={[project.id,user.id,page,project.role,JSON.stringify(user.roles),user.profileId,user.permissions?.join(','),user.canPublishSkills].join('/')}/>
}
