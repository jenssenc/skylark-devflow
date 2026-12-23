import { useDevflow } from '../client'
import Ideas from './ideas'
import Bugs from './bugs'
import Versions from './versions'
import Skills from './skills'
import Agents from './agents'
import {Empty} from './common'
import './extra.css'

const pages = {ideas:Ideas,bugs:Bugs,versions:Versions,skills:Skills,agents:Agents}
export default function Extra({page}:{page:string}) {
  const {project,user,navigate,can}=useDevflow()
  if (!project || !user || !Object.hasOwn(pages,page)) return null
  if(page==='agents' && (!can('delegate')||!['pm','admin'].includes(project.role)))return <main className="workspace"><section className="panel"><Empty title="无权管理 Agent" detail="只有获授权的项目产品负责人或管理员可以管理委托和自动执行。" action="返回我的任务" onClick={()=>navigate('mine')}/></section></main>
  const Page=pages[page as keyof typeof pages]
  // An empty custom role and the built-in role have opposite defaults.
  return <Page key={[project.id,user.id,page,project.role,user.profileId,user.permissions?.join(','),user.canPublishSkills].join('/')}/>
}
