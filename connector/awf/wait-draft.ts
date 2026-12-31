import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,mkdir,open,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {z} from 'zod'
import {commitId} from '../../server/automation/contract.ts'
import type {Json} from '../api.ts'
import {checkPrivateDir,checkoutIdentity,digest,loadBytes,loadJson,missing,privateDir,saveJson,unsafe} from './files.ts'
import type {OrderConfig} from './settings.ts'
import {confirmWorktree} from './transient.ts'
import {materialStamp} from './materials.ts'

// The only copy of unfinished source stays in the original private checkout.
// A local locator binds the exact files to the original job. Only its digest
// is submitted to the platform. No path or file is provided by an answer.
const checksum=z.string().regex(/^[0-9a-f]{64}$/)
const locator=z.strictObject({workspace:z.string().regex(/^job-[a-f0-9-]{36}$/),head:commitId,
  prepared:checksum.optional(),binding:checksum,files:checksum,materials:checksum.optional(),checkout:checksum.optional()})
type Location=z.infer<typeof locator>
type Job={project:string,agent:string,workId:string,base:string,run:string,round:number}
const binding=(c:OrderConfig,j:Job)=>digest(JSON.stringify([j.project,j.agent,c.profile.worker,c.profile.repository,
  c.profile.environment,j.base,j.workId,j.run,j.round]))
const name=(run:string)=>z.uuid().parse(run)+'.json'
const job=(ctx:Json,prior?:Json):Job=>({project:ctx.project.id,agent:ctx.scope.actorId,workId:ctx.run.workId,
  base:ctx.workflow.base,run:prior?.id??ctx.run.id,round:prior?.round??ctx.scope.round})
// Omit the extra element for existing locators. An additional null or a
// new default would invalidate a request already waiting on the platform.
const fingerprint=(v:Location)=>digest(JSON.stringify([v.binding,v.workspace,v.head,v.prepared,v.files,
  ...(v.materials?[v.materials]:[]),...(v.checkout?[{checkout:v.checkout}]:[])]))

function allowed(c:OrderConfig,path:string){
  if(!c.profile.waitDraft||!c.writePaths?.some(p=>path===p||path.startsWith(p+'/'))||
    path.split('/').some(p=>!p||p.startsWith('.')||/[\\:\x00-\x1f\ufffd]/.test(p))||/\.(pem|key|p12|pfx)$/i.test(path))throw unsafe()
}
async function original(cwd:string,paths:string[]){
  const {stdout}=await promisify(execFile)('git',['--literal-pathspecs','-c','core.fsmonitor=false','ls-files','--stage','-z','--',...paths],
    {cwd,timeout:8000,maxBuffer:1024*1024,env:{PATH:process.env.PATH,LANG:'C',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',GIT_NO_REPLACE_OBJECTS:'1'}})
  const index=new Map<string,string>()
  for(const row of stdout.split('\0').filter(Boolean)){
    if(!/^100(644|755) [a-f0-9]+ 0\t/.test(row))throw unsafe()
    const [ref,path]=row.split('\t')
    if(!paths.includes(path))throw unsafe()
    index.set(path,ref)
  }
  return index
}
async function capture(c:OrderConfig,workspace:string,head:string,prepared?:string){
  if(!c.profile.waitDraft||!c.writePaths)throw unsafe()
  const cwd=join(c.root,workspace,'work')
  const changes=await confirmWorktree(c.root,workspace,head,prepared,true)
  if(!changes.length)return
  for(const change of changes)allowed(c,change.name)
  const index=await original(cwd,changes.map(f=>f.name))
  const files=[]
  let limit=2097152
  for(const {name,added} of changes){
    const file=join(cwd,name),ref=index.get(name),info=await lstat(file)
    if(!!ref===added||!info.isFile()||info.nlink!==1||await realpath(file)!==file||
      Boolean(info.mode&0o111)!==!!ref?.startsWith('100755 '))throw unsafe()
    const bytes=await loadBytes(file,false,limit,true)
    if(!bytes||bytes.includes(0))throw unsafe()
    new TextDecoder('utf8',{fatal:true}).decode(bytes)
    limit-=bytes.length
    files.push({name,ref,bytes})
  }
  return {files,hash:digest(JSON.stringify(files.map(f=>[f.name,f.ref,digest(f.bytes)])))}
}

export async function sealWait(c:OrderConfig,context:Json,workspace:string,head:string,prepared?:string){
  const checkout=await checkoutIdentity(c.root,workspace)
  const snapshot=await capture(c,workspace,head,prepared)
  if(await checkoutIdentity(c.root,workspace)!==checkout)throw unsafe()
  if(!snapshot)return
  const info=job(context)
  const location=locator.parse({workspace,head,prepared,checkout,binding:binding(c,info),files:snapshot.hash,
    materials:materialStamp(context.workflow.materials?.files)})
  const dir=await privateDir(join(c.root,'.awf-waits'))
  if(!await saveJson(join(dir,name(info.run)),location,true))throw unsafe()
  return fingerprint(location)
}
async function readWait(c:OrderConfig,info:Job,expected:string){
  const dir=await checkPrivateDir(join(c.root,'.awf-waits'))
  const saved=locator.parse(await loadJson(join(dir,name(info.run))))
  if(saved.binding!==binding(c,info)||fingerprint(saved)!==checksum.parse(expected))throw unsafe()
  if(saved.checkout&&await checkoutIdentity(c.root,saved.workspace)!==saved.checkout)throw unsafe()
  const snapshot=await capture(c,saved.workspace,saved.head,saved.prepared)
  if(!snapshot||snapshot.hash!==saved.files||saved.checkout&&await checkoutIdentity(c.root,saved.workspace)!==saved.checkout)throw unsafe()
  return {saved,files:snapshot.files}
}
export async function verifyWait(c:OrderConfig,context:Json,workspace:string,head:string,expected:string){
  const {saved}=await readWait(c,job(context),expected)
  if(saved.workspace!==workspace||saved.head!==head)throw unsafe()
}

// Only the new disposable checkout is writable. A helper may have changed
// a different file. A change to any original input file requires review.
export async function restoreWait(c:OrderConfig,ctx:Json,workspace:string,head:string,prepared?:string){
  const ref=ctx.workflow.waitDraft
  if(ctx.workflow.step!=='develop'||!(ref.round<ctx.scope.round)||ref.id===ctx.run.id)throw unsafe()
  const {saved,files}=await readWait(c,job(ctx,ref),ref.digest)
  if(saved.workspace===workspace||saved.materials!==materialStamp(ctx.workflow.materials?.files))throw unsafe()
  const checkout=await checkoutIdentity(c.root,workspace)
  await confirmWorktree(c.root,workspace,head,prepared)
  const cwd=join(c.root,workspace,'work'),index=await original(cwd,files.map(f=>f.name))
  for(const f of files){
    if(index.get(f.name)!==f.ref)throw unsafe()
    const path=join(cwd,f.name),info=await lstat(path).catch(error=>{if(!missing(error))throw error})
    if(f.ref?(!info?.isFile()||info.nlink!==1||await realpath(path)!==path):!!info)throw unsafe()
  }
  for(const f of files){
    let parent=cwd
    for(const part of f.name.split('/').slice(0,-1)){
      parent=join(parent,part)
      try{await mkdir(parent,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
      if(await realpath(parent)!==parent)throw unsafe()
    }
    const flags=constants.O_WRONLY|constants.O_NOFOLLOW|(f.ref?0:constants.O_CREAT|constants.O_EXCL)
    const handle=await open(join(cwd,f.name),flags,0o600)
    try{
      const info=await handle.stat()
      if(!info.isFile()||info.nlink!==1)throw unsafe()
      await handle.truncate(0)
      await handle.writeFile(f.bytes)
    }finally{await handle.close()}
  }
  if((await capture(c,workspace,head,prepared))?.hash!==saved.files||await checkoutIdentity(c.root,workspace)!==checkout)throw unsafe()
}
