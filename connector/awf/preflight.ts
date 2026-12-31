import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {access,stat} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {promisify} from 'node:util'
import {ApiError} from '../api.ts'
import {digest} from './files.ts'

const exec=promisify(execFile)
const invalid=(message:string,blockReason:'interactive'|'config'|'startup'='config')=>
  Object.assign(new ApiError(400,'PREFLIGHT',message),{blockReason})
export type ClientKind='codex'|'claude'

export async function executable(path:string){
  if(!isAbsolute(path) || !(await stat(path).catch(()=>null))?.isFile())throw invalid('请核对本机工具的绝对路径')
  await access(path,constants.X_OK).catch(()=>{throw invalid('本机工具没有执行权限')})
}

// Only CLI metadata and login status are queried. Never pass user text to a probe,
// print account details or attempt an interactive login in a background worker.
export async function checkClient(client:string,provider:ClientKind,env:Record<string,string>,cwd:string,scoped=false){
  const read=async(args:string[],message:string,reason:'interactive'|'startup'='startup')=>{
    try{
      const result=await exec(client,args,{env,cwd,timeout:8000,maxBuffer:128*1024,killSignal:'SIGKILL'})
      // The structured auth result is on stdout. Version notices on stderr
      // must neither invalidate it nor be treated as a login confirmation.
      if(args.includes('--json'))return result.stdout
      return result.stdout+'\n'+result.stderr
    }catch{throw invalid(message,reason)}
  }
  const raw=await read(['--version'],'无法读取本地客户端版本')
  const version=raw.split('\n')[0].trim()
  const claude=provider==='claude'
  const format=claude?/^\d+\.\d+\.\d+(?:-[\w.-]+)? \(Claude Code\)$/:/^codex-cli \d+\.\d+\.\d+(?:[-+][\w.-]+)?$/
  if(!format.test(version))throw invalid('执行程序与配置的客户端类型不匹配')
  // The existing controlled adapter advertises its test protocol in the version.
  // It has neither a user session nor an interactive client to authenticate.
  if(!claude && version.endsWith('-test'))return {version,controlled:true}
  const help=await read(claude?['--help']:['exec','--help'],'无法读取客户端的非交互能力')
  const flags=claude?['--print','--verbose','--input-format','--output-format','--permission-mode','--tools','--strict-mcp-config',
    '--mcp-config','--no-session-persistence','--setting-sources','--settings','--disable-slash-commands']:
    ['--output-last-message','--no-subagents','--ignore-user-config','--ephemeral','--sandbox','--color','--json','--image']
  // A longer switch such as --json-schema does not provide --json output.
  const supported=new Set(help.match(/--[a-z][a-z0-9-]*/g))
  if(!flags.every(flag=>supported.has(flag)))throw invalid('客户端缺少非交互执行或隔离参数，请核对版本','interactive')
  // A provider-issued job identity has no access to the interactive account.
  // Its login and hard ceiling must be confirmed by the separate meter.
  if(scoped)return {version,controlled:false}
  const login=await read(claude?['auth','status','--json']:['login','status'],'客户端尚未完成非交互登录，请先在执行机核对授权','interactive')
  let authenticated=false
  if(claude){
    try{authenticated=JSON.parse(login).loggedIn===true}catch{/* Never infer a login from exit code alone. */}
  }else authenticated=/^Logged in\b/im.test(login)
  if(!authenticated)throw invalid('无法确认本机客户端登录状态','interactive')
  return {version,controlled:false}
}

const gitProbe=(env:Record<string,string>)=>({env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
  GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'file',GIT_NO_REPLACE_OBJECTS:'1'},timeout:8000,maxBuffer:16384})
export async function targetHead(source:string,target:string,env:Record<string,string>){
  const ref='refs/heads/'+target,probe=gitProbe(env)
  try{
    await exec('git',['check-ref-format',ref],probe)
    const {stdout}=await exec('git',['-C',source,'rev-parse','--verify',ref+'^{commit}'],probe)
    if(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(stdout.trim()))return stdout.trim()
  }catch{/* A missing or moved reference cannot select a new branch. */}
  throw invalid('无法核实登记的目标分支')
}
export async function checkBase(source:string,base:string,env:Record<string,string>,target?:string){
  const probe=gitProbe(env)
  try{
    const {stdout}=await exec('git',['-C',source,'rev-parse','--verify',base+'^{commit}'],probe)
    if(target&&await targetHead(source,target,env)!==base)throw invalid('目标分支和批准基线不同')
    if(stdout.trim()===base)return
  }catch{/* Never expose paths or git diagnostics to the platform. */}
  throw invalid('已批准的本地仓库或基线提交不可用')
}

export async function checkPreview(port:number,store:string){
  try{
    const res=await fetch('http://127.0.0.1:'+port+'/ready',{signal:AbortSignal.timeout(2000),redirect:'error'})
    if(res.status===204&&res.headers.get('x-awf-store')===digest(store))return
    await res.body?.cancel()
  }catch{/* Offline or not the local preview service. */}
  throw invalid('本机候选预览服务尚未就绪')
}
