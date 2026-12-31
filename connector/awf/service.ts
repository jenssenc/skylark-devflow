import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,mkdir,open,readFile,realpath,unlink,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {z} from 'zod'
import {actions,alias,pickupProfile} from '../../server/automation/contract.ts'
import {ApiError,api} from '../api.ts'
import {bindWorkspace,checkExternalDirectory,checkJobParent,checkPrivateDir,digest,loadJson,missing,mutex,privateDir,saveJson} from './files.ts'
import {draftDirectory} from './drafts.ts'
import {bindClientHome,contains,localConfiguration} from './settings.ts'
import {canonical} from './observations.ts'

const file=z.string().refine(value=>isAbsolute(value)&&!/[\u0000-\u001f]/.test(value))
const common={name:alias,config:file}
const service=z.discriminatedUnion('role',[
  z.strictObject({...common,role:z.literal('worker'),url:z.string(),project:z.uuid(),tokenFile:file,
    actions:z.array(z.enum(actions)).min(1).max(actions.length),pollMs:z.int().min(100).max(30000).default(1000),
    clientHome:file.optional(),toolPath:z.array(file).max(16).optional(),delivery:file.optional(),transfer:file.optional()}),
  z.strictObject({...common,role:z.literal('preview')}),
  z.strictObject({...common,role:z.literal('product'),tokenFile:file}),
  z.strictObject({...common,role:z.literal('rollout'),tokenFile:file}),
  z.strictObject({...common,role:z.literal('relay'),execution:file,evidence:file}),
])
type Support=Exclude<z.infer<typeof service>,{role:'worker'|'preview'}>
const run=promisify(execFile)
const failure=(summary:string)=>new ApiError(400,'SERVICE',summary)
const worker=fileURLToPath(new URL('../worker.ts',import.meta.url))
const preview=fileURLToPath(new URL('preview.mjs',import.meta.url))
const mac=process.platform==='darwin'
const scope='gui/'+process.getuid?.()
const xml=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const quote=(s:string)=>'"'+s.replaceAll('%','%%').replaceAll('$','$$').replaceAll('\\','\\\\').replaceAll('"','\\"')+'"'

async function checkPaths(paths:string[],isolated:string[]){
  if(new Set(paths).size!==paths.length)throw failure('托管、执行及凭据须分开登记')
  for(const p of paths){
    if(await realpath(p)!==p||isolated.some(dir=>contains(dir,p)))
      throw failure('托管和凭据文件须独立于作业、状态和共享目录，使用真实路径')
    await checkJobParent(p)
  }
}
// These independent daemons use the same registration validators as the
// foreground commands. Their user services never inherit a developer token.
async function supportRegistration(path:string,def:Support){
  if(def.role==='relay'){
    const env={DEVFLOW_AWF_CONFIG:def.execution,DEVFLOW_AWF_EVIDENCE:def.evidence,DEVFLOW_AWF_RELAY:def.config}
    const {relayRegistration}=await import('./relay.ts')
    const {config,p,src,pin:policy}=await relayRegistration(env)
    const isolated=await Promise.all([src.inbox,src.state,config.root,config.store,config.source,
      ...(config.capacity?[config.capacity.directory]:[])].map(d=>realpath(d)))
    await checkPaths([path,def.execution,def.evidence,def.config,p.keyFile,p.tokenFile],isolated)
    for(const name of [p.tokenFile,p.keyFile]){
      const stat=await lstat(name)
      if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid?.()||stat.mode&0o077||!stat.size||stat.size>16384)
        throw failure('请核对来源凭据文件及权限')
    }
    const identity=digest(canonical([def.role,p.url,p.project,p.agentId,p.provider,p.repository,src.target,src.state,config.store]))
    return {def,workerName:config.profile.worker,pin:digest(canonical([def,policy])),identity,
      support:{...env,DEVFLOW_AWF_DAEMON_PIN:policy}}
  }
  const p=def.role==='product'?await (await import('./product.ts')).productRegistration(def.config,[path,def.tokenFile]):
    await (await import('./rollout.ts')).rolloutRegistration(def.config)
  const dirs=[p.stateDir,...('capacity' in p&&p.capacity?[p.capacity.directory]:[])]
  await checkPaths([path,def.config,def.tokenFile,...('program' in p?[p.identityFile,p.program]:[])],dirs)
  const identity=digest(canonical([def.role,p.url,p.project,p.agentId,p.worker,p.stateDir,
    ...('provider' in p?[p.provider,p.repository,p.target,p.environment]:[])]))
  return {def,workerName:p.worker,pin:digest(canonical([def,p])),identity,
    support:{DEVFLOW_URL:p.url,DEVFLOW_PROJECT:p.project,DEVFLOW_AWF_DAEMON_PIN:digest(canonical(p)),
      ...(def.role==='product'?{DEVFLOW_AWF_PRODUCT:def.config}:{DEVFLOW_AWF_ROLLOUT:def.config})}}
}

// The unit only references a local registration file. Platform credentials are
// never copied into launchd, the systemd manager, process arguments or logs.
async function readService(path:string){
  await checkJobParent(file.parse(path))
  const parsed=service.safeParse(await loadJson(path,true,65536))
  if(!parsed.success)throw failure('请核对私有托管配置、服务名称、项目和执行职责')
  const def=parsed.data
  if(def.role!=='worker'&&def.role!=='preview')return supportRegistration(path,def)
  const {settings:cfg,fingerprint}=await localConfiguration(def.config)
  if(def.role==='worker'&&!pickupProfile(cfg.profile,def.actions))
    throw failure('托管动作与本机可执行步骤没有交集，请核对 actions 和 profile.steps')
  const privatePaths=[path,def.config,...(cfg.meter?[cfg.meter]:[]),...(def.role==='worker'?[def.tokenFile,...(def.delivery?[def.delivery]:[])]:[])]
  if(def.role==='worker'&&cfg.upstream&&cfg.upstream.project!==def.project)throw failure('托管项目与执行登记不一致')
  if(cfg.meter&&def.role==='worker'&&def.clientHome)throw failure('独立计量作业不能沿用共享登录目录')
  const maintenance=cfg.incident??cfg.routine
  if(maintenance&&(def.role!=='worker'||def.project!==maintenance.project||def.actions.length!==1||def.actions[0]!=='maintain'||
    cfg.routine&&def.url!==cfg.routine.url||def.clientHome||def.delivery))throw failure('每类维护须由独立的维护服务托管')
  const isolated=[cfg.source,cfg.root,cfg.store,...(cfg.capacity?[cfg.capacity.directory]:[])]
  await checkPaths(privatePaths,isolated)
  if(def.role==='worker'){
    // Reject an in-place project switch before loading the service token.
    await bindWorkspace(cfg,def.project,def.url,true)
    if(def.transfer){
      const dir=await draftDirectory({settings:cfg,transfer:def.transfer,platform:def.url},def.project)
      if(maintenance||privatePaths.some(path=>contains(dir,path)))
        throw failure('交接目录须独立于维护作业、项目现场及登记文件')
      isolated.push(dir)
    }
    if(def.clientHome){
      const home=await checkPrivateDir(def.clientHome)
      if(isolated.some(dir=>contains(dir,home)||contains(home,dir))||privatePaths.some(path=>contains(home,path)))
        throw failure('客户端登录目录须与业务目录、共享调度、托管登记及平台凭据分开')
      await bindClientHome({settings:cfg,file:def.config,platform:def.url,clientHome:home},def.project,true)
    }
    for(const extra of def.toolPath??[]){
      const dir=await realpath(extra)
      await checkExternalDirectory(dir)
      if(extra.includes(':')||!(await lstat(dir)).isDirectory()||isolated.some(root=>contains(root,dir)))
        throw failure('附加工具目录须独立于各业务和调度目录')
    }
  }
  if(def.role==='preview'&&!cfg.previewPort)throw failure('预览托管需要本机端口')
  const pin=digest(JSON.stringify([def,cfg]))
  const identity=digest(JSON.stringify([def.role,cfg.profile.worker,cfg.profile.repository,cfg.profile.environment,cfg.root,cfg.store,
    def.role==='worker'?[def.project,def.url]:cfg.previewPort]))
  return {def,cfg,pin,identity,fingerprint,workerName:cfg.profile.worker}
}
async function schedulingToken(path:string){
  const handle=await open(path,constants.O_NOFOLLOW|constants.O_NONBLOCK|constants.O_RDONLY)
  let token:string
  try{
    const info=await handle.stat()
    if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid?.()||(info.mode&0o077)||info.size>4096)throw failure('调度凭据须由本人私有保管')
    token=(await handle.readFile('utf8')).trim()
  }finally{await handle.close()}
  return token
}
export async function serviceEnvironment(path:string,expected?:string):Promise<NodeJS.ProcessEnv>{
  const registration=await readService(path)
  if(expected&&registration.pin!==expected)throw failure('登记的本机配置已变化，请核对并升级服务')
  if('support' in registration){
    if(!expected)throw failure('请通过独立托管登记启动该服务')
    const env:NodeJS.ProcessEnv={...registration.support}
    if(registration.def.role==='relay')return env
    const token=await schedulingToken(registration.def.tokenFile)
    api({project:env.DEVFLOW_PROJECT!,url:env.DEVFLOW_URL!,token})
    return {...env,DEVFLOW_TOKEN:token}
  }
  const {def,cfg,fingerprint}=registration
  if(def.role!=='worker')throw failure('此配置仅用于本机预览服务')
  const token=await schedulingToken(def.tokenFile)
  api({project:def.project,url:def.url,token})
  const pathEnv=[dirname(process.execPath),...(def.toolPath??[]),'/usr/local/bin','/usr/bin','/bin'].join(':')
  return {DEVFLOW_URL:def.url,DEVFLOW_PROJECT:def.project,DEVFLOW_TOKEN:token,DEVFLOW_AWF_CONFIG:def.config,
    DEVFLOW_ACTIONS:def.actions.join(','),DEVFLOW_POLL_MS:String(def.pollMs),HOME:homedir(),PATH:pathEnv,DEVFLOW_AWF_SERVICE_PIN:fingerprint,
    DEVFLOW_AWF_SERVICE_TOKEN_FILE:def.tokenFile,DEVFLOW_AWF_SERVICE_FILE:path,
    ...(def.delivery&&{DEVFLOW_AWF_DELIVERY:def.delivery}),
    ...(def.transfer&&{DEVFLOW_AWF_TRANSFER:def.transfer}),
    ...(def.clientHome&&{[cfg.provider==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR']:def.clientHome})}
}
function unit(label:string,args:string[],config?:string){
  // Explicitly managed per-user services. No sudo, system service or shell.
  if(mac)return ['<?xml version="1.0" encoding="UTF-8"?>','<plist version="1.0"><dict>',
    '<key>Label</key><string>'+label+'</string>','<key>ProgramArguments</key><array>',
    ...args.map(arg=>'<string>'+xml(arg)+'</string>'),'</array>',
    ...(config?['<key>EnvironmentVariables</key><dict><key>DEVFLOW_AWF_CONFIG</key><string>'+xml(config)+'</string></dict>']:[]),
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    '<key>ThrottleInterval</key><integer>30</integer><key>ExitTimeOut</key><integer>30</integer>',
    '<key>Umask</key><integer>63</integer></dict></plist>',''].join('\n')
  return ['[Unit]','Description=Skylark '+label,'After=network.target','','[Service]','Type=simple','UMask=0077',
    ...(config?['Environment='+quote('DEVFLOW_AWF_CONFIG='+config)]:[]),'ExecStart='+args.map(quote).join(' '),
    'Restart=on-failure','RestartSec=30','TimeoutStopSec=30','KillMode=control-group','NoNewPrivileges=true',
    'StandardOutput=null','StandardError=null','','[Install]','WantedBy=default.target',''].join('\n')
}
async function system(...args:string[]){
  try{return await run(mac?'/bin/launchctl':'/usr/bin/systemctl',mac?args:['--user',...args],{timeout:30000,maxBuffer:1024*1024})}
  catch{throw failure('本机用户服务操作未确认，请核对服务状态和当前登录会话')}
}
type Version={text:string,sha256:string,role:z.infer<typeof service>['role'],config:string,worker:string,
  path?:string,pin?:string,identity?:string}
type History={current:Version,previous?:Version}
async function managedText(path:string){
  const info=await lstat(path).catch(err=>{if(!missing(err))throw err})
  if(!info)return
  if(!info.isFile()||info.uid!==process.getuid?.()||info.mode&0o022||info.size>65536||await realpath(path)!==path)
    throw failure('用户服务文件的类型、路径或归属发生变化')
  return readFile(path,'utf8')
}
// A missing service is a specific result. Permission errors or a disconnected
// user bus must not be interpreted as permission to replace a running unit.
async function inspect(target:string,path:string){
  if(mac){
    try{
      const {stdout}=await run('/bin/launchctl',['print',target],{timeout:8000,maxBuffer:1024*1024})
      if(!stdout.split('\n').some(line=>line.trim()==='path = '+path))throw failure('此服务名已被其他登记使用')
      return {running:/state = running/.test(stdout),loaded:true}
    }catch(err:any){
      if(err.code===113&&/Could not find service/i.test(err.stderr))return {running:false,loaded:false}
      throw failure('无法确认本机登录服务的状态，请核对服务名及会话')
    }
  }
  const {stdout}=await run('/usr/bin/systemctl',['--user','show',target,'--property=LoadState,ActiveState,UnitFileState,FragmentPath'],
    {timeout:8000,maxBuffer:1024*1024}).catch((err:any)=>{
    if(err.code===4&&/^LoadState=not-found$/m.test(err.stdout))return {stdout:'LoadState=not-found'}
    throw failure('无法确认本机服务的来源或运行状态')
  })
  const fields=Object.fromEntries(String(stdout).trim().split('\n').map(s=>[s.split('=')[0],s.slice(s.indexOf('=')+1)]))
  if(fields.LoadState==='not-found')return {running:false,loaded:false}
  if(fields.FragmentPath!==path||fields.LoadState!=='loaded'||!fields.ActiveState)throw failure('无法确认本机服务的来源或运行状态')
  return {running:fields.ActiveState==='active',loaded:!['inactive','failed'].includes(fields.ActiveState)||
    !['disabled','static'].includes(fields.UnitFileState)}
}
async function validateVersion(v:Version){
  if(digest(v.text)!==v.sha256||!v.path||!v.pin)throw failure('请先用独立版本路径重新登记原服务')
  const {pin,identity}=await readService(v.path)
  if(pin!==v.pin||identity!==v.identity)throw failure('托管配置与原版本不符，请核对原登记或显式升级')
  if(v.role!=='preview')await serviceEnvironment(v.path,v.pin)
}
// launchd/systemd can only attest the service unit. Re-open the pinned
// worker's journal read-only, without loading the platform token or issuing
// a command. A missing registration or unreadable job cannot mean idle.
async function stopScope(v:Version){
  const base={scope:'service',role:v.role}
  if(v.role==='preview')return base
  if(v.role!=='worker')return {...base,remote:'unchecked',next:'check-receipts'}
  const scope={...base,remote:'unchecked',next:'check-job'}
  try{
    if(v.path&&v.pin&&v.identity){
      const registration=await readService(v.path)
      if('cfg' in registration&&registration.def.role==='worker'&&registration.pin===v.pin&&registration.identity===v.identity){
        const {inspectJob}=await import('./diagnostics.ts')
        const {cfg,def}=registration
        const job=await inspectJob(cfg,def.project,def.url)
        // No raw paths, credential data, work text or identifiers in unit status.
        return {...scope,job:'stopped' in job?{pending:true,stopped:job.stopped,next:job.next}:{pending:false},
          ...(def.delivery&&{receipts:'unchecked'})}
      }
    }
  }catch{/* Keep status and stop usable when the job needs manual inspection. */}
  return {...scope,job:{pending:null,stopped:'unconfirmed'}}
}
export async function manageService(action:string,value:string){
  if(!mac&&process.platform!=='linux')throw failure('仅支持本机 launchd 和 systemd 用户服务')
  if(action==='check'){
    const {def,pin}=await readService(value)
    if(def.role!=='preview')await serviceEnvironment(value,pin)
    return {name:def.name,role:def.role,local:true,scope:'registration',startRequested:false}
  }
  if(!['install','upgrade','rollback','start','stop','status','remove'].includes(action))throw failure('请指定有效的服务管理动作')
  const install=action==='install'||action==='upgrade'
  const registration=install?await readService(value):undefined
  const name=registration?.def.name??alias.parse(value)
  const label='dev.skylark.awf.'+name
  const target=mac?scope+'/'+label:label+'.service'
  const folder=join(homedir(),mac?'Library/LaunchAgents':'.config/systemd/user')
  const path=join(folder,label+(mac?'.plist':'.service'))
  const dir=await privateDir(join(homedir(),'.skylark-awf'))
  const history=join(dir,label+'.json')
  const unlock=await mutex(join(dir,label+'.lock'))
  try{
    const before=await loadJson<History>(history)
    const text=await managedText(path)
    if(text!==undefined&&(!before||digest(text)!==before.current.sha256||text!==before.current.text))
      throw failure('用户服务文件与原登记不一致，已保留原文件')
    if(action==='status'){
      if(!before)return {name,installed:false,running:false}
      const state=await inspect(target,path)
      return {name,installed:true,...state,registeredForLogin:text!==undefined,rollback:!!before.previous,
        ...await stopScope(before.current)}
    }
    if((action==='install')===!!before)throw failure('请先核对已有服务或使用独立的升级动作')
    if(before){
      const state=await inspect(target,path)
      if(state.loaded&&text===undefined)throw failure('本机仍有同名服务在运行，请先核实原登记')
      if(action==='stop'){
        if(state.loaded){
          if(mac)await system('bootout',target)
          else await system('disable','--now',target)
          if((await inspect(target,path)).loaded)throw failure('服务仍在停止中，暂不更换登记')
        }
        if(text!==undefined){
          if(await managedText(path)!==text)throw failure('停止期间服务文件已变化')
          await unlink(path)
          if(!mac)await system('daemon-reload')
        }
        return {name,stopped:true,...await stopScope(before.current)}
      }
      if(action==='start'){
        await validateVersion(before.current)
        if(state.loaded)return {name,...state,startRequested:false}
        await mkdir(folder,{recursive:true,mode:0o700})
        if(await realpath(folder)!==folder)throw failure('本机用户服务目录不可用')
        if(text===undefined)await writeFile(path,before.current.text,{mode:0o600,flag:'wx'})
        if(await managedText(path)!==before.current.text)throw failure('服务文件与私有版本不一致')
        if(mac)await system('bootstrap',scope,path)
        else{await system('daemon-reload');await system('enable','--now',target)}
        return {name,startRequested:true}
      }
      if(state.loaded||text!==undefined)throw failure('请先停止服务并保全在途作业，核清后再升级、回退或移除')
      if(action==='remove'){
        await unlink(history)
        return {name,removed:true}
      }
    }
    let next=before?.previous
    if(registration){
      const {def,workerName,pin,identity}=registration
      const args=[process.execPath,...(def.role==='preview'?[preview,digest(await readFile(def.config))]:[worker,'--serve',value,pin])]
      const content=unit(label,args,def.role==='preview'?def.config:undefined)
      next={text:content,sha256:digest(content),role:def.role,config:def.config,worker:workerName,path:value,pin,identity}
    }
    if(!next)throw failure('未找到完整的上一版服务配置')
    if(before&&(before.current.role!==next.role||before.current.worker!==next.worker||
      before.current.identity&&before.current.identity!==next.identity))throw failure('升级不能更换服务身份、项目或工作区')
    await validateVersion(next)
    // A saved definition cannot autostart until the separate start command.
    await saveJson(history,{current:next,previous:before?.current})
    return {name,installed:true,role:next.role,startRequested:false,rollback:!!before}
  }finally{await unlock()}
}
