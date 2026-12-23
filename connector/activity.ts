import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {signal} from '../server/automation/contract.ts'

type Input=Record<string,any>
const result=(s?:string)=>s==='success'?'passed':['failed','error','failure','timed_out'].includes(s??'')?'failed':s?'unknown':'pending'
// A trusted local adapter may call these converters. Only send allowlisted
// identifiers, never commit messages, paths, payloads, variables or logs.
export function gitEvent(task:string,cwd=process.cwd()){
  const git=(...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const code=git('rev-parse','--verify','HEAD^{commit}')
  const at=git('show','--no-patch','--format=%cI',code)
  const files=git('diff-tree','--no-commit-id','--name-only','--root','-r','-z',code).split('\0').filter(Boolean).length
  return signal.parse({kind:'git',task,code,at,files,key:'git-'+code})
}
export function githubEvent(task:string,p:Input,sha?:string){
  const pr=p.pull_request,run=p.workflow_run,build=p.deployment_status,release=p.release,head=p.head_commit
  if(pr)return signal.parse({task,kind:'pr',code:pr.head.sha,pr:String(pr.number),at:pr.updated_at,key:'pr-'+pr.id+'-'+pr.updated_at})
  if(run)return signal.parse({task,kind:'ci',code:run.head_sha,status:result(run.conclusion),at:run.updated_at,key:'ci-'+run.id+'-'+run.run_attempt+'-'+run.updated_at})
  if(build)return signal.parse({task,kind:'build',code:p.deployment.sha,status:result(build.state),at:build.created_at,
    build:String(p.deployment.id),key:'build-'+build.id})
  if(release?.published_at&&!release.draft&&p.action==='published')return signal.parse({task,kind:'release',code:sha,
    at:release.published_at,build:release.tag_name,key:'release-'+release.id})
  if(head)return signal.parse({task,kind:'git',code:head.id,at:head.timestamp,key:'git-'+head.id})
  throw new Error('未支持的事件')
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [, ,source,task]=process.argv
    if(!task||!['git','github'].includes(source))throw Error()
    let raw=''
    if(source==='github')for await(const chunk of process.stdin.setEncoding('utf8')){
      raw+=chunk
      if(raw.length>4*1024*1024)throw Error()
    }
    const event=source==='git'?gitEvent(task):githubEvent(task,JSON.parse(raw),process.env.GITHUB_SHA)
    console.log(JSON.stringify({type:'signal',event}))
  }catch{console.error('未提取事件，请核对来源、任务编号和输入。');process.exitCode=1}
}
