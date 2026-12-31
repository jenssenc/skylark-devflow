import {createHash,randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {link,lstat,mkdir,open,readdir,realpath,rename,rmdir,unlink} from 'node:fs/promises'
import {basename,dirname,isAbsolute,join,relative,sep} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ApiError} from '../api.ts'

export const digest=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
export const unsafe=()=>new ApiError(409,'LOCAL_STATE','本机状态与当前作业不一致，请保全现场并核对')
export const missing=(err:unknown)=>(err as NodeJS.ErrnoException)?.code==='ENOENT'
export const contains=(dir:string,other:string)=>{
  const child=relative(dir,other)
  return !isAbsolute(child)&&child!=='..'&&!child.startsWith('..'+sep)
}

export async function privateDir(path:string){
  try{await mkdir(path,{mode:0o700})}catch(err:any){if(err.code!=='EEXIST')throw err}
  return checkPrivateDir(path)
}
export async function checkPrivateDir(path:string){
  const info=await lstat(path)
  if(!info.isDirectory()||info.uid!==process.getuid?.()||(info.mode&0o077)||await realpath(path)!==path)throw unsafe()
  return path
}
// Only first admission needs a lock. Publish all target locks before the
// second scope check, so a racing parent and child cannot both see empty
// directories. Always lock in the same order. A losing project leaves no
// permanent binding in its other directories.
const admission='.awf-binding.lock'
const bindingBusy=()=>new ApiError(409,'WORKER_BUSY','其他执行端正在核对目录归属，请稍后重试')
async function checkAdmission(dir:string){
  const entries=await readdir(join(dir,admission)).catch(err=>{if(!missing(err))throw err})
  if(!entries)return
  // An interrupted first registration leaves no authority behind. The owner
  // of that path can reclaim its stale mutex through the normal mutex code.
  if(entries.length!==1||!/^\d+-[0-9a-f-]{36}$/.test(entries[0])||!absent(Number(entries[0].split('-')[0])))throw bindingBusy()
}
async function admit(dirs:string[],apply:()=>Promise<void>){
  const ordered=[...new Set(dirs)].sort()
  for(let attempt=0;;attempt++){
    const unlock:(()=>Promise<void>)[]=[]
    try{
      for(const dir of ordered)unlock.push(await mutex(join(dir,admission)))
      return await apply()
    }catch(err){
      if(!(err instanceof ApiError)||err.code!=='WORKER_BUSY'||attempt>=20)throw err
    }finally{await Promise.all(unlock.map(fn=>fn()))}
    await delay(15+Math.floor(Math.random()*20))
  }
}
// Sibling roots can share a parent. Never nest a new root, store, login or
// capacity directory inside an already bound directory, even via a symlink.
export async function checkJobParent(path:string,admitting=false){
  const resolved=await realpath(path)
  for(let dir=resolved;dir!==dirname(dir);dir=dirname(dir)){
    if(admitting&&dir!==resolved)await checkAdmission(dir)
    if(dir!==resolved&&await lstat(join(dir,'.awf-binding')).catch(err=>{if(!missing(err))throw err})){
      throw new ApiError(409,'WORKSPACE_SCOPE','目录位于已绑定的执行端目录内，请改用互相独立的目录')
    }
    if(!/^job-[a-f0-9-]{36}$/i.test(basename(dir)))continue
    for(const file of ['job.json','evidence.json']){
      try{await lstat(join(dir,file))}catch(err){if(missing(err))continue;throw err}
      throw new ApiError(409,'WORKSPACE_SCOPE','作业或产物目录位于已有作业内，请使用独立目录')
    }
  }
}

// A source mirror can be shared deliberately. It must not resolve to the
// writable workspace, private client or cache of a different registration.
export async function checkExternalDirectory(path:string,allowNew=false){
  if(allowNew&&!await lstat(path).catch(err=>{if(!missing(err))throw err})){
    await checkExternalDirectory(dirname(path))
    return
  }
  await checkJobParent(path)
  if(await lstat(join(path,'.awf-binding')).catch(err=>{if(!missing(err))throw err}))
    throw new ApiError(409,'WORKSPACE_SCOPE','目录已登记为执行端的工作区、缓存或私有目录')
}

const jobName=/^job-[a-f0-9-]{36}$/i
const ledgerName=/^\.awf(?:-deliveries|-waits)?$/
const artifactName=/^(?:(?:routine-)?[a-f0-9]{40,64}\.bundle|preview-[a-f0-9]{32}|candidate-[a-f0-9-]{36}\.json|artifact-[a-f0-9-]{36})$/i
// Only a previously unbound root needs the reverse check. Inspect directory
// entries, never file contents, and do not follow links or descend into a
// bound project. Existing job and artifact trees stay off the polling path.
async function checkChildren(root:string,admitting=false,checkArtifacts=false){
  const dirs=[{dir:root,ledger:ledgerName.test(basename(root))}]
  while(dirs.length){
    const {dir,ledger}=dirs.pop()!
    const entries=await readdir(dir,{withFileTypes:true}).catch(err=>{if(!missing(err)||dir===root)throw err;return []})
    for(const child of entries){
      // Delivery and queue setup may have created empty subdirectories. A
      // nested legacy project's journal must also protect its parent from
      // being claimed, even when the old project has lost its marker.
      if(jobName.test(child.name)||checkArtifacts&&artifactName.test(child.name)||
        ledger&&/\.(json|outcome|receipt)$/.test(child.name))
        throw new ApiError(409,'WORKSPACE_SCOPE','已有作业或产物缺少原目录绑定，请保留现场并核对原项目')
      if(dir!==root&&(child.name==='.awf-binding'||child.name==='.awf-platform'||child.name==='.awf-role'))
        throw new ApiError(409,'WORKSPACE_SCOPE','所选目录包含已绑定的执行端目录，请改用独立目录')
      if(child.name===admission){
        if(admitting&&dir!==root){
          await checkAdmission(dir)
          // A peer may have published the marker and released its lock
          // between readdir and checkAdmission.
          if(await lstat(join(dir,'.awf-binding')).catch(err=>{if(!missing(err))throw err}))throw bindingBusy()
        }
      }else if(child.isDirectory())dirs.push({dir:join(dir,child.name),ledger:ledger||ledgerName.test(child.name)})
    }
  }
}

// Pin the directories created exclusively for this job, not the configured
// parent, worker name or the shared store. A rename followed by a new clone
// at the same pathname and commit must not satisfy a pending verification.
export async function checkoutIdentity(root:string,workspace:string){
  if(!/^job-[a-f0-9-]{36}$/.test(workspace))throw unsafe()
  const job=join(root,workspace),cwd=join(job,'work')
  const ids=await Promise.all([job,cwd,join(cwd,'.git')].map(async path=>{
    const info=await lstat(path,{bigint:true})
    if(!info.isDirectory()||info.ino===0n||Number(info.uid)!==process.getuid?.()||(info.mode&0o077n)||
       await realpath(path)!==path)throw unsafe()
    return [info.dev,info.ino,info.birthtimeNs].join(':')
  }))
  if(new Set(ids).size!==ids.length)throw unsafe()
  return digest(JSON.stringify(ids))
}
export async function loadBytes(path:string,privateFile=true,limit=1024*1024,allowEmpty=false){
  let handle
  try{
    handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const info=await handle.stat()
    if(!info.isFile()||!allowEmpty&&info.size<1||info.size>limit||privateFile&&(info.uid!==process.getuid?.()||info.mode&0o077))throw unsafe()
    const bytes=await handle.readFile()
    if(bytes.length!==info.size)throw unsafe()
    return bytes
  }catch(err){if(missing(err))return;throw unsafe()}
  finally{await handle?.close()}
}
export async function loadJson<T>(path:string,privateFile=true,limit=1024*1024):Promise<T|undefined>{
  const bytes=await loadBytes(path,privateFile,limit)
  if(!bytes)return
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as T}catch{throw unsafe()}
}
// Never expose a partial intent, even if power is lost between a write and a receipt.
export async function saveJson(path:string,value:unknown,create=false){
  const tmp=join(dirname(path),'.new-'+randomUUID())
  const file=await open(tmp,'wx',0o600)
  try{
    try{await file.writeFile(JSON.stringify(value));await file.sync()}finally{await file.close()}
    if(create){
      try{await link(tmp,path)}catch(err:any){if(err.code==='EEXIST')return false;throw err}
    }else await rename(tmp,path)
    const parent=await open(dirname(path),'r')
    try{await parent.sync()}finally{await parent.close()}
    return true
  }finally{await unlink(tmp).catch(err=>{if(!missing(err))throw err})}
}
export function absent(pid:number){
  if(!Number.isSafeInteger(pid)||Math.abs(pid)<2)return false
  try{process.kill(pid,0);return false}catch(err:any){return err.code==='ESRCH'}
}
export function serviceAddress(platform:string){
  const url=new URL(platform)
  return url.origin+url.pathname.replace(/\/+$/,'')
}
// These private directories must never be mistaken for a working root or
// artifact store. Use the same exclusive marker as bindWorkspace so two
// competing first admissions cannot claim the same directory for both roles.
export async function bindPrivateArea(dir:string,scope:readonly string[],readOnly:boolean,beforeBind?:()=>Promise<void>){
  await checkPrivateDir(dir)
  const path=join(dir,'.awf-binding'),binding=digest(JSON.stringify(scope))
  const mismatch=()=>new ApiError(409,'WORKSPACE_SCOPE','目录已用于其他项目、服务或执行用途，请使用独立目录')
  const unbound=async()=>{
    const marker=await loadJson<{binding:string}>(path)
    if(marker===undefined){
      if(await loadJson(join(dir,'.awf-platform'))!==undefined||await loadJson(join(dir,'.awf-role'))!==undefined)throw mismatch()
      return true
    }
    if(marker?.binding!==binding)throw mismatch()
    return false
  }
  const fresh=await unbound()
  if(fresh||readOnly)await checkJobParent(dir)
  if(!fresh)return
  // An older transfer directory may already contain verified Git bundles.
  // A login or a capacity ledger must never adopt that cache.
  if(readOnly)return checkChildren(dir,false,scope[0]!=='draft')
  await admit([dir],async()=>{
    if(!await unbound())return
    await checkJobParent(dir,true)
    await checkChildren(dir,true,scope[0]!=='draft')
    await beforeBind?.()
    if(!await saveJson(path,{binding},true)&&(await loadJson<{binding:string}>(path))?.binding!==binding)throw mismatch()
  })
}
// Project IDs can be shared by a local snapshot and its hosted installation.
// Keep the previous binding readable and add a separate service-address pin.
export async function bindWorkspace(settings:{root:string,store:string,profile:{repository:string,environment:string},
    upstream?:{project:string},routine?:{project:string},incident?:{project:string}},project:string,platform?:string,readOnly:boolean|'mirror'=false){
  const {root,store,profile}=settings
  const mismatch=()=>new ApiError(409,'WORKSPACE_SCOPE','作业或产物目录的用途、平台、项目、仓库或环境不匹配')
  if(!project||[settings.upstream,settings.incident,settings.routine].some(s=>s&&s.project!==project)||
    contains(root,store)||contains(store,root))throw mismatch()
  const binding=digest(JSON.stringify([project,profile.repository,profile.environment]))
  const service=platform&&digest(serviceAddress(platform))
  // Include the platform in the first atomic write. A power loss before
  // .awf-platform is linked cannot transfer this project to a second server.
  type Marker={binding:string,role?:string,service?:string}
  const matches=(saved:Marker|undefined,value:Marker)=>saved?.binding===value.binding&&
    (saved.role===undefined||saved.role===value.role)&&(saved.service===undefined||saved.service===service)
  // Check *both* directories before claiming either. A new work root must
  // not mask a different project's existing store or be bound by that error.
  const markers=[root,store].flatMap(dir=>[
    {dir,path:join(dir,'.awf-binding'),value:{binding,role:dir===root?'root':'store',service} as Marker},
    {dir,path:join(dir,'.awf-platform'),value:service?{binding:service} as Marker:undefined}])
  const inspect=()=>Promise.all(markers.map(async({dir,path,value})=>{
    let saved=await loadJson<Marker>(path)
    if(saved===undefined){
      if(!value)return
      if(!value.role||await loadJson(join(dir,'.awf-platform'))===undefined&&await loadJson(join(dir,'.awf-role'))===undefined)
        return {dir,path,value,legacy:false}
      // A concurrent registration can publish both pins between our reads.
      saved=await loadJson<Marker>(path)
    }
    if(!saved||!value||!matches(saved,value))throw mismatch()
    // Keep the original legacy binding byte-for-byte. Infer incompatible
    // uses from known top-level names only. Pin the role on first live use.
    if(value.role&&!saved.role){
      const rolePath=join(dir,'.awf-role'),role=await loadJson<Marker>(rolePath)
      if(role!==undefined){
        if(!matches(role,value)||role?.role!==value.role)throw mismatch()
        return
      }
      const names=await readdir(dir)
      if(names.some(name=>dir===root?name==='.awf-deliveries'||artifactName.test(name):
        name==='.awf'||name==='.awf-waits'||jobName.test(name)))throw mismatch()
      return {dir,path:rolePath,value,legacy:true}
    }
  }))
  const pending=await inspect()
  if(!pending.some(Boolean))return true
  const dirs=pending.flatMap(m=>m?[m.dir]:[])
  for(const dir of new Set(dirs))await checkJobParent(dir)
  if(readOnly){
    // Only a separately authorized read-only evidence mirror can contain
    // imported artifacts without a local Worker registration.
    for(const marker of pending)if(marker?.value.role&&!marker.legacy)
      await checkChildren(marker.dir,false,readOnly!=='mirror'||marker.dir!==store)
    return !pending.some(marker=>marker&&!marker.legacy)
  }
  await admit(dirs,async()=>{
    const fresh=await inspect()
    for(const marker of fresh)if(marker){
      if(!dirs.includes(marker.dir))throw mismatch()
      if(marker.value.role){
        await checkJobParent(marker.dir,true)
        if(!marker.legacy)await checkChildren(marker.dir,true,true)
      }
    }
    for(const marker of fresh)if(marker){
      const {path,value}=marker
      if(!await saveJson(path,value,true)&&!matches(await loadJson<Marker>(path),value))throw mismatch()
    }
  })
  return true
}
// One local owner per worker. Publish the non-empty directory atomically. A peer
// may remove only the exact marker it observed for a process that no longer exists.
export async function mutex(path:string){
  const marker=process.pid+'-'+randomUUID(),staging=path+'.'+marker
  const release=async(dir:string)=>{await unlink(join(dir,marker));await rmdir(dir)}
  await mkdir(staging,{mode:0o700})
  await saveJson(join(staging,marker),{started:new Date().toISOString()})
  let held=false
  try{
    for(let pass=0;pass<2;pass++){
      try{await rename(staging,path);held=true;return ()=>release(path)}
      catch(err:any){if(!['ENOTEMPTY','EEXIST'].includes(err.code))throw err}
      if(await realpath(path)!==path)throw unsafe()
      const current=await readdir(path)
      if(current.length!==1||!/^\d+-[0-9a-f-]{36}$/.test(current[0])||!absent(Number(current[0].split('-')[0])))break
      try{await unlink(join(path,current[0]));await rmdir(path)}catch{break}
    }
    throw new ApiError(409,'WORKER_BUSY','同一执行端或资源已有在途作业')
  }finally{if(!held)await release(staging)}
}
