import {access, lstat, readFile, realpath, stat} from 'node:fs/promises'
import {constants} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {z} from 'zod'
import {alias,commitId,executionProfile,id,type RunnerBlock} from '../../server/automation/contract.ts'
import {ApiError,config as connectionConfig} from '../api.ts'
import type {Local} from '../adapter.ts'
import {checkBase,checkClient,checkPreview,executable,targetHead} from './preflight.ts'
import {capacity} from './capacity.ts'
import {documentReaders} from './documents.ts'
import {analysis,diagnosticPolicy} from './advisory.ts'
import {preflightMeter,type MeterPolicy} from './meter.ts'
import {approvedPrograms,routinePolicy} from './routine-policy.ts'
import {bindPrivateArea,bindWorkspace,checkExternalDirectory,checkJobParent,contains,digest,missing,serviceAddress} from './files.ts'
export {contains}

const command=z.array(z.string().min(1).max(16384).refine(s=>!s.includes('\0'))).min(1).max(32)
const path=z.string().refine(isAbsolute)
const origin=z.string().refine(value=>{
  const url=URL.parse(value)
  return url?.protocol==='https:'&&(value===url.origin||value===url.origin+'/')
}).transform(value=>new URL(value).origin)
const upstream=z.strictObject({project:z.uuid(),provider:alias,target:id,
  expiresAt:z.iso.datetime({offset:true}),previewOrigins:z.array(origin).max(32).default([]),
  approvedBases:z.array(commitId).max(32).default([]),
  artifactFile:z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/).optional()})
const config=z.strictObject({
  profile:executionProfile, source:path, root:path, store:path, client:path.optional(),
  provider:z.enum(['codex','claude']).default('codex'),
  test:command.optional(), build:command.optional(), browserTest:command.optional(),
  incident:z.strictObject({enabled:z.literal(true),project:z.uuid(),agentId:z.uuid(),expiresAt:z.iso.datetime({offset:true}),analysis:analysis.optional()}).optional(),
  routine:routinePolicy.optional(),
  prepare:command.optional(),probe:command.optional(),
  upstream:upstream.optional(),capacity:capacity.optional(),meter:path.optional(),
  output:z.string().regex(/^[\w-]+(?:\/[\w-]+)*$/).default('dist'),
  previewPort:z.int().min(1024).max(65535).optional(),timeoutMs:z.int().min(1000).max(86400000).default(1800000),
  preflightSeconds:z.int().min(15).max(1800).default(180),
  writePaths:z.array(z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_. -]*)*$/u)).min(1).max(128).optional(),
}).superRefine((c,ctx)=>{
  if(c.profile.waitDraft&&(!c.profile.steps.includes('develop')||!c.writePaths?.length))
    ctx.addIssue({code:'custom',message:'等待草稿需要开发职责和明确的写入路径'})
  const onlyMaintenance=c.profile.steps.length===1&&c.profile.steps[0]==='maintain'
  const mixed=c.incident||c.routine?
    !onlyMaintenance||c.incident&&c.routine||c.upstream||c.meter||c.profile.browser||c.client||c.test||c.prepare||c.probe||c.build||c.browserTest||c.previewPort||c.writePaths:
    !c.client||!c.test||c.profile.steps.includes('maintain')
  if(mixed)ctx.addIssue({code:'custom',message:'维护诊断与模型执行必须独立登记'})
  const r=c.routine,declared=c.profile.routine
  if(declared&&(!r||declared.ruleId!==r.ruleId||declared.repair!==!!r.repair)||r&&(c.profile.ends.length!==1||c.profile.ends[0]!==r.end||c.profile.metered||c.profile.costUnit))
    ctx.addIssue({code:'custom',message:'本机周期规则与执行能力不一致'})
})
export type OrderConfig=z.infer<typeof config>
export type OrderLocal={settings:OrderConfig,file:string,delivery?:string,platform?:string,tokenFile?:string,meter?:MeterPolicy,version:string,controlled:boolean,fingerprint:string,validUntil:number,
  blockReason?:RunnerBlock,analysisUntil?:number,
  project?:string,serviceFile?:string,transfer?:string,clientHome?:string,analysisProvider?:string,requestedBrowser?:boolean,documents?:Awaited<ReturnType<typeof documentReaders>>,unavailable?:string[],refresh:(force?:boolean)=>Promise<void>}
const bad=(message:string)=>new ApiError(400,'LOCAL_CONFIG',message)
export async function readConfig(file:string){
  if(!isAbsolute(file))throw bad('请使用已批准的本机执行配置绝对路径')
  try{
    await checkJobParent(file)
    const info=await stat(file)
    if(!info.isFile()||info.size>256*1024||info.mode&0o022||![0,process.getuid?.()].includes(info.uid))throw bad('配置文件无效')
    return config.parse(JSON.parse(await readFile(file,'utf8')))
  }catch(error){
    if(error instanceof ApiError&&error.code==='WORKSPACE_SCOPE')throw error
    throw bad('本机执行配置未通过校验，请核对文件、路径及能力声明')
  }
}
// Network-free path checks are shared by the Worker and the delivery-only
// entry points. Those entry points must not start a model or probe a login.
export async function localConfiguration(file:string){
  if(process.platform==='win32')throw bad('此适配器需要支持进程组的执行环境')
  const c=await readConfig(file)
  const original=JSON.stringify(c)
  const paths=await Promise.all([c.source,c.root,c.store].map(async dir=>{
    if(!(await stat(dir)).isDirectory())throw bad('本机执行目录不可用')
    return realpath(dir)
  }))
  const filePath=await realpath(file)
  if(paths.some((p,i)=>paths.some((other,j)=>i!==j&&contains(p,other))||contains(p,filePath)))throw bad('源码、作业、产物与配置须相互隔离')
  ;[c.source,c.root,c.store]=paths
  await Promise.all([checkJobParent(c.root),checkJobParent(c.store),checkExternalDirectory(c.source)])
  if(c.capacity){
    const dir=await realpath(c.capacity.directory)
    if(contains(dir,filePath)||paths.some(path=>contains(path,dir)||contains(dir,path))||c.capacity.projectSlots>c.capacity.slots)
      throw bad('请将共享调度目录与项目现场分离，并核对整机和项目槽位')
    await bindPrivateArea(dir,['capacity'],true)
    c.capacity.directory=dir
  }
  c.profile.metered=false
  delete c.profile.hosted
  delete c.profile.documents
  delete c.profile.costUnit
  delete c.profile.client
  delete c.profile.clientVersion
  if(c.routine){
    const info=await stat(file)
    if(filePath!==file||info.uid!==process.getuid?.()||info.nlink!==1||info.mode&0o077)throw bad('周期维护端需要本人私有的真实配置文件')
    c.profile.routine={ruleId:c.routine.ruleId,repair:!!c.routine.repair}
    c.profile.client='routine-worker'
    c.profile.clientVersion=process.versions.node
  }
  if(c.upstream&&!c.upstream.approvedBases.includes(c.profile.base))c.upstream.approvedBases.unshift(c.profile.base)
  return {settings:c,original,fingerprint:digest(JSON.stringify(c))}
}
// A private login is not a cache shared by all workers on the same machine.
// Check without writing during preflight. Pin it only under the live project
// before claiming or resuming work, never for a receipt-only lookup.
export async function bindClientHome(local:Pick<OrderLocal,'settings'|'clientHome'|'analysisProvider'|'platform'|'file'|'serviceFile'|'tokenFile'|'delivery'|'transfer'>,
    project:string|undefined,readOnly:boolean){
  const {clientHome:home,platform,settings:c}=local
  if(!home)return
  // Removing the pool configuration must not turn an existing project login
  // into a general-purpose one. Never register a legacy personal directory.
  if(!c.capacity){
    if(!await realpath(home).catch(err=>{if(!missing(err))throw err}))return
    await checkJobParent(home)
    if(!await lstat(join(home,'.awf-binding')).catch(err=>{if(!missing(err))throw err}))return
    readOnly=true
  }
  if(!project||!platform)throw bad('请指定共享执行机登录目录所属的 DEVFLOW_PROJECT 和服务地址')
  const dirs=[c.source,c.root,c.store,...(c.capacity?[c.capacity.directory]:[]),...(local.transfer?[await realpath(local.transfer)]:[])]
  const files=[await realpath(local.file),local.serviceFile,local.tokenFile,local.delivery]
  if(!isAbsolute(home)||dirs.some(dir=>contains(dir,home)||contains(home,dir))||files.some(f=>f&&contains(home,f)))
    throw bad('共享执行机的客户端登录目录须独立于源码、作业、产物、调度、交接与配置文件')
  await bindPrivateArea(home,[c.incident?'incident':'client',serviceAddress(platform),project,local.analysisProvider??c.provider],readOnly)
}
// Only the local operator selects executables. Credentials stay on the Worker,
// and the client gets a much smaller environment than its parent process.
export async function orderSettings(env=process.env,deferred=false):Promise<Local>{
  const file=env.DEVFLOW_AWF_CONFIG??''
  const {settings:c,original,fingerprint}=await localConfiguration(file)
  if(env.DEVFLOW_AWF_SERVICE_PIN&&env.DEVFLOW_AWF_SERVICE_PIN!==fingerprint)throw bad('托管启动期间执行配置已变化')
  const maintenance=c.incident??c.routine
  if(maintenance&&(env.DEVFLOW_AWF_DELIVERY||env.DEVFLOW_AWF_ROLLOUT||env.DEVFLOW_PROJECT&&env.DEVFLOW_PROJECT!==maintenance.project||
    c.routine&&env.DEVFLOW_URL!==c.routine.url||env.DEVFLOW_ACTIONS&&env.DEVFLOW_ACTIONS.trim()!=='maintain'))
    throw bad('维护端须单独配置项目、服务地址和维护职责')
  if(!c.profile.ends.length)throw bad('请在本机配置执行端可处理的涉及端')
  const requestedSteps=[...c.profile.steps],requestedBrowser=c.profile.browser
  const clientEnv:Record<string,string>={LANG:'C.UTF-8',CI:'1'}
  const homeKey=c.provider==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR'
  const sharedClient=!!c.capacity&&!c.meter&&!maintenance
  const inherited=['PATH','USER','TMPDIR']
  if(!c.meter&&!maintenance)inherited.push('HOME',homeKey)
  for(const k of inherited)if(env[k])clientEnv[k]=env[k]!
  const clientHome=clientEnv[homeKey]
  if(sharedClient){
    delete clientEnv.HOME
    if(clientHome)Object.assign(clientEnv,{HOME:clientHome,XDG_CACHE_HOME:join(clientHome,'cache')})
  }
  if(c.provider==='claude')Object.assign(clientEnv,{CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'})
  const local:Local={adapter:fileURLToPath(new URL(c.incident?'./incident.mjs':c.routine?'./routine.ts':'./codex.mjs',import.meta.url)),root:c.root,profile:c.profile,
    timeoutMs:c.timeoutMs,mode:'trusted'}
  // Use the same default address as the transport so a default-address Worker
  // binds and resumes its store with the same service checks as an explicit URL.
  const awf:OrderLocal={settings:c,file,delivery:env.DEVFLOW_AWF_DELIVERY,platform:connectionConfig(env).url,tokenFile:env.DEVFLOW_AWF_SERVICE_TOKEN_FILE,
    serviceFile:env.DEVFLOW_AWF_SERVICE_FILE,
    project:env.DEVFLOW_PROJECT||undefined,transfer:env.DEVFLOW_AWF_TRANSFER,clientHome,requestedBrowser,
    version:'',controlled:false,fingerprint,validUntil:0,refresh:async(force=false)=>{
    if(!force && Date.now()<awf.validUntil)return
    awf.validUntil=0
    delete awf.blockReason
    delete awf.analysisUntil
    c.profile.metered=false
    delete c.profile.hosted
    delete c.profile.costUnit
    delete awf.meter
    try{
      const current=await localConfiguration(file)
      if(current.original!==original||current.fingerprint!==fingerprint)throw bad('本机执行配置或实际目录有变化，请核对后重启执行端')
      if(awf.project)await bindWorkspace(c,awf.project,awf.platform,true)
      if(!maintenance)await bindClientHome(awf,awf.project,true)
      for(const dir of [c.root,c.store])await access(dir,constants.R_OK|constants.W_OK|constants.X_OK)
      if(maintenance){
        let expires=Date.parse(maintenance.expiresAt),client=c.routine?'routine-worker':'incident-reader',clientVersion=process.versions.node
        if(expires<=Date.now())throw bad('维护端登记已到期')
        const PATH=clientEnv.PATH??'/usr/bin:/bin'
        await checkBase(c.source,c.profile.base,{PATH,LANG:'C'})
        if(c.incident?.analysis){
          const advisor=await diagnosticPolicy(c.incident,[c.source,c.root,c.store,await realpath(file),
            ...(awf.serviceFile?[awf.serviceFile]:[]),...(awf.tokenFile?[awf.tokenFile]:[]),...(c.capacity?[c.capacity.directory]:[])])
          const home=advisor.clientHome
          Object.assign(awf,{clientHome:home,analysisProvider:advisor.provider})
          await bindClientHome(awf,c.incident.project,true)
          const status=await checkClient(advisor.client,advisor.provider,{PATH,HOME:home,LANG:'C.UTF-8',CI:'1',
            [advisor.provider==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR']:home,DISABLE_AUTOUPDATER:'1'},c.root)
          if(status.controlled)throw bad('故障分析端需要独立登记的非交互客户端')
          awf.analysisUntil=Date.parse(advisor.expiresAt)
          expires=Math.min(expires,awf.analysisUntil)
          if(expires<=Date.now())throw bad('故障分析端登记已到期')
          client='incident-'+advisor.provider
          clientVersion=status.version.match(/\d+\.\d+\.\d+/)?.[0]??''
        }
        if(c.routine){
          const {files}=await approvedPrograms(c,file)
          const {routineRepo}=await import('./routine-repo.ts')
          await routineRepo(c.root,c.source,c.profile.base).read(files)
            .catch(()=>{throw bad('周期维护的本机基线文件不存在、不可解析或不在可检查范围')})
        }
        Object.assign(c.profile,{client,clientVersion})
        Object.assign(awf,{version:client+'/'+clientVersion,validUntil:Math.min(expires,Date.now()+c.preflightSeconds*1000)})
        local.env=c.routine?{PATH,AWF_ROUTINE_FILE:file,AWF_ROUTINE_PIN:fingerprint}:
          {PATH,AWF_INCIDENT:JSON.stringify({profile:c.profile,incident:c.incident,source:c.source})}
        return
      }
      if(!c.client||!c.test)throw bad('执行端缺少本机客户端或验证命令')
      awf.documents=await documentReaders()
      c.profile.documents=executionProfile.shape.documents.parse(awf.documents.available)
      const unavailable:string[]=[]
      const checkProgram=async(program:string)=>{
        const executablePath=await realpath(program)
        if([c.source,c.root,c.store,...(c.capacity?[c.capacity.directory]:[])].some(root=>contains(root,executablePath)))
          throw bad('执行程序须与源码、作业、产物及共享调度目录分离')
        await checkJobParent(executablePath)
        await executable(program)
      }
      for(const program of [c.client,c.test[0],c.prepare?.[0],c.probe?.[0]])if(program)await checkProgram(program)
      async function optional(program:string|undefined,reason:string){
        if(program)try{await checkProgram(program);return true}catch(err){if(err instanceof ApiError&&err.code==='LOCAL_CONFIG')throw err}
        unavailable.push(reason)
        return false
      }
      const browser=requestedBrowser&&await optional(c.browserTest?.[0],'浏览器验证工具未就绪，不能领取需要浏览器的验证')
      const build=requestedSteps.includes('integrate')&&await optional(c.build?.[0],'构建程序未就绪，不能领取集成')
      let steps=requestedSteps.filter(step=>step!=='integrate'||build)
      if(c.upstream&&steps.includes('review')&&(!browser||!c.upstream.previewOrigins.length)){
        steps=steps.filter(step=>step!=='review')
        unavailable.push('托管回归缺少浏览器或批准的预览来源')
      }
      if(steps.some(step=>step==='integrate'||step==='review')){
        try{
          if(!c.previewPort)throw bad('缺少预览端口')
          await checkPreview(c.previewPort,c.store)
        }catch{
          steps=steps.filter(step=>step!=='integrate'&&step!=='review')
          unavailable.push('本机预览服务未就绪，不能领取集成或整单回归')
        }
      }
      awf.unavailable=unavailable
      if(!steps.length)throw bad(unavailable.join('，'))
      // Check the independently registered file digest before asking a scoped
      // client for even local, non-billable version and capability metadata.
      const verified=c.meter?await preflightMeter(awf,awf.project):undefined
      // A controlled, offline adapter has no login. A real client must never
      // fall back to the operating system user's personal login in a pool.
      const noLogin=sharedClient&&!clientHome
      const {version,controlled}=await checkClient(c.client,c.provider,clientEnv,c.root,!!verified||noLogin)
      if(noLogin&&!controlled)throw bad('共享执行机请按项目配置独立的 '+homeKey+'，托管端请设置 clientHome')
      const clientVersion=version.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0]
      if(!clientVersion||clientVersion.length>64)throw bad('无法识别当前客户端版本')
      c.profile.client=controlled?'controlled':c.provider
      c.profile.clientVersion=clientVersion
      if(c.upstream&&Date.parse(c.upstream.expiresAt)<=Date.now())throw bad('本机登记的托管仓来源授权已到期')
      const base=c.upstream?await targetHead(c.source,c.upstream.target,clientEnv):c.profile.base
      if(c.upstream&&!c.upstream.approvedBases.includes(base))throw bad('目标分支已变化，等待本机批准新基线')
      await checkBase(c.source,base,clientEnv)
      Object.assign(c.profile,{base,browser,steps})
      // Advertise the checked target only. Private paths, executables and
      // the list of approved preview hosts stay on the execution machine.
      if(c.upstream&&steps.some(step=>step==='integrate'||step==='review')){
        const {project,provider,target,expiresAt}=c.upstream
        c.profile.hosted={project,provider,target,expiresAt}
      }
      if(verified){
        if(controlled)throw bad('离线受控客户端不具备实际费用计量能力')
        if(Date.parse(verified.expiresAt)<=Date.now())throw bad('计量预检已到期')
        c.profile.costUnit=verified.costUnit
        c.profile.metered=true
        awf.meter=verified
      }
      Object.assign(awf,{version,controlled,validUntil:Math.min(Date.now()+c.preflightSeconds*1000,
        c.upstream?Date.parse(c.upstream.expiresAt):Infinity,awf.meter?Date.parse(awf.meter.expiresAt):Infinity)})
      const {capacity:pool,meter:privateMeter,...isolated}=c
      local.env={...clientEnv,AWF_LOCAL:JSON.stringify({...isolated,version,controlled})}
    }catch(err){
      awf.validUntil=0
      const reason=err instanceof ApiError&&'blockReason' in err&&err.blockReason
      awf.blockReason=reason==='interactive'||reason==='startup'?reason:'config'
      if(err instanceof ApiError)throw err
      throw bad('作业目录、产物目录或工具无法访问，请在本机核对')
    }
  }}
  local.awf=awf
  if(!deferred)await awf.refresh()
  return local
}

export function checkMaintenance(config:OrderConfig,project:string,agent:string){
  if(config.upstream&&config.upstream.project!==project)
    throw new ApiError(403,'FORBIDDEN','托管仓来源不属于当前项目')
  const rule=config.incident??config.routine
  if(rule&&(rule.project!==project||rule.agentId!==agent||Date.parse(rule.expiresAt)<=Date.now()))
    throw new ApiError(403,'FORBIDDEN','维护端的主体、项目或授权期限不匹配')
}
