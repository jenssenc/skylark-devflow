import { useDevflow } from '../client'
import Ideas from './ideas'
import Bugs from './bugs'
import Versions from './versions'
import Skills from './skills'
import Agents from './agents'
import './extra.css'

const pages = {ideas:Ideas,bugs:Bugs,versions:Versions,skills:Skills,agents:Agents}
export default function Extra({page}:{page:string}) {
  const {project,user}=useDevflow()
  if (!project || !user || !Object.hasOwn(pages,page)) return null
  const Page=pages[page as keyof typeof pages]
  return <Page key={project.id+'/'+user.id+'/'+page}/>
}
