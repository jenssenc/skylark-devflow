import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {copyFile,link,mkdir,open,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {randomUUID} from 'node:crypto'
import {commitId} from '../../server/automation/contract.ts'
import {digest,unsafe} from './files.ts'
import {checksumFile} from './delivery-program.ts'
import {editable,privateData,type RoutineChange} from './routine-policy.ts'

const exec=promisify(execFile)
const ref='refs/heads/awf-routine'
const environment=(root:string)=>({PATH:process.env.PATH,HOME:root,TMPDIR:root,LANG:'C',LC_ALL:'C',
  GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',
  GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_LITERAL_PATHSPECS:'1',
  GIT_AUTHOR_NAME:'AWF',GIT_AUTHOR_EMAIL:'local@invalid',GIT_COMMITTER_NAME:'AWF',GIT_COMMITTER_EMAIL:'local@invalid'})
export type SourceFile={file:string,text:string,sha256:string,mode:string}
// No worktree checkout, hooks, smudge filters, network transport or source
// commands. Only the private bare repositories ever have a writable index.
export function routineRepo(root:string,source:string,base:string){
  const git=async(dir:string,...args:string[])=>{
    const {stdout}=await exec('git',['--no-pager','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-C',dir,...args],
      {env:environment(root),encoding:'buffer',timeout:30000,killSignal:'SIGKILL',maxBuffer:512*1024})
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(stdout)
  }
  const oid=async(dir:string,...args:string[])=>commitId.parse((await git(dir,...args)).trim())
  async function read(files:string[],dir=source,code=base){
    const raw=await git(dir,'ls-tree','-lz','--full-tree',code,'--',...files)
    const list=new Map<string,{mode:string,hash:string,size:number}>()
    for(const entry of raw.split('\0').filter(Boolean)){
      const m=/^(100644|100755) blob ([a-f\d]{40,64}) +([0-9]+)\t(.+)$/.exec(entry)
      if(!m||Number(m[3])>128000)throw unsafe()
      list.set(m[4],{mode:m[1],hash:commitId.parse(m[2]),size:Number(m[3])})
    }
    const result:SourceFile[]=[]
    for(const file of files){
      const blob=list.get(file)
      if(!blob)throw unsafe()
      const text=await git(dir,'cat-file','blob',blob.hash)
      if(text.includes('\0')||Buffer.byteLength(text)!==blob.size||privateData.test(text))throw unsafe()
      result.push({file,text,mode:blob.mode,sha256:digest(text)})
    }
    return result
  }
  async function init(name:string){
    const dir=join(root,name)
    await mkdir(dir,{mode:0o700})
    await git(dir,'init','--quiet','--bare','--template=','--object-format='+(base.length===64?'sha256':'sha1'))
    await git(dir,'fetch','--no-tags','--no-recurse-submodules','--no-write-fetch-head',source,base)
    if(await oid(dir,'rev-parse','--verify',base+'^{commit}')!==base)throw unsafe()
    // Incremental bundles require a reachable prerequisite, not a dangling
    // object. The ref belongs only to this private per-stage bare repository.
    await git(dir,'update-ref','refs/heads/awf-approved-base',base)
    return dir
  }
  async function repair(changes:RoutineChange[]){
    const dir=await init('work')
    await git(dir,'read-tree',base)
    for(const change of changes){
      if(!editable(change.file,change.text))throw unsafe()
      const file=join(root,'replacement-'+randomUUID())
      await writeFile(file,change.text,{mode:0o600,flag:'wx'})
      const hash=await oid(dir,'hash-object','-w','--no-filters','--',file)
      await git(dir,'update-index','--cacheinfo','100644',hash,change.file)
    }
    const tree=await oid(dir,'write-tree')
    const code=await oid(dir,'commit-tree',tree,'-p',base,'-m','周期维护受托本地修复')
    if(code===base)throw unsafe()
    await git(dir,'update-ref',ref,code)
    const bundle=join(root,'repair.bundle')
    await git(dir,'bundle','create',bundle,ref,'^'+base)
    return {bundle,code,build:await checksumFile(bundle)}
  }
  async function verify(artifact:{bundle:string,code:string,build:string},changes:RoutineChange[],files:string[]){
    const {bundle,code,build}=artifact
    const dir=await init('regression')
    if(await checksumFile(bundle)!==build)throw unsafe()
    await git(dir,'bundle','verify',bundle)
    await git(dir,'fetch','--no-tags','--no-recurse-submodules','--no-write-fetch-head',bundle,ref+':'+ref)
    if(await oid(dir,'rev-parse',ref)!==code||(await git(dir,'rev-list','--parents','-n','1',code)).trim()!==code+' '+base)throw unsafe()
    const paths=(await git(dir,'diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,code,'--')).split('\0').filter(Boolean)
    if(paths.length!==changes.length||changes.some(row=>!paths.includes(row.file)))throw unsafe()
    const fresh=await read(files,dir,code)
    for(const change of changes){
      const blob=fresh.find(row=>row.file===change.file)
      if(blob?.mode!=='100644'||blob.sha256!==change.after)throw unsafe()
    }
    if(await checksumFile(bundle)!==build)throw unsafe()
    return fresh
  }
  return {read,repair,verify}
}

// Publish only a completely copied local artifact. Never overwrite an older
// run's file, even across filesystems or after an interrupted copy.
export async function archiveBundle(store:string,artifact:{bundle:string,build:string}){
  const path=join(store,'routine-'+artifact.build+'.bundle'),tmp=join(store,'.new-'+randomUUID())
  await copyFile(artifact.bundle,tmp,constants.COPYFILE_EXCL)
  try{
    if(await checksumFile(tmp)!==artifact.build)throw unsafe()
    const file=await open(tmp,'r')
    try{await file.sync()}finally{await file.close()}
    try{await link(tmp,path)}catch(err:any){if(err.code!=='EEXIST')throw err}
    const dir=await open(store,'r')
    try{await dir.sync()}finally{await dir.close()}
    if(await checksumFile(path)!==artifact.build)throw unsafe()
  }finally{await unlink(tmp)}
  return path
}
