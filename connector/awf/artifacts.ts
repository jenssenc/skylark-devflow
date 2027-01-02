import {execFile} from 'node:child_process'
import {lstat,mkdtemp,opendir,realpath,rm} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {promisify} from 'node:util'
import {checkPrivateDir,digest,loadJson,unsafe} from './files.ts'
import {checksumFile} from './delivery-program.ts'

const exec=promisify(execFile)
const commit=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const sha=/^[a-f0-9]{64}$/
export function previewKey(url:string,port?:number){
  const v=URL.parse(url)
  if(!v||!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\/$/.test(url)||v.href!==url||port!==undefined&&Number(v.port)!==port)throw unsafe()
  return v.pathname.slice(1,-1)
}

// A matching filename is not proof of a commit. Read the advertised Git ref
// and bytes of the same stable file without importing it into the source repo.
export async function readBundle(store:string,code:string,expected?:string,routine=false){
  if(typeof code!=='string'||!commit.test(code)||expected!=null&&(typeof expected!=='string'||!sha.test(expected))||routine&&!expected)throw unsafe()
  const name=routine?'routine-'+expected:code
  const path=join(store,name+'.bundle')
  const ref=routine?'refs/heads/awf-routine':'HEAD'
  const before=await lstat(path,{bigint:true})
  if(!before.isFile()||before.nlink!==1n||!before.size||await realpath(path)!==path)throw unsafe()
  const build=await checksumFile(path)
  if(expected&&build!==expected)throw unsafe()
  const {stdout}=await exec('git',['--no-pager','bundle','list-heads',path,ref],{cwd:store,timeout:15000,maxBuffer:2048,
    killSignal:'SIGKILL',env:{PATH:process.env.PATH,LANG:'C',GIT_CEILING_DIRECTORIES:dirname(store),GIT_DEFAULT_HASH:code.length===64?'sha256':'sha1',
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:'file',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}})
  const after=await lstat(path,{bigint:true})
  if(stdout.trim()!==code+' '+ref||before.ino!==after.ino||before.dev!==after.dev||before.ctimeNs!==after.ctimeNs||
     before.size!==after.size||after.nlink!==1n)throw unsafe()
  return {path,build}
}

// The advertised HEAD alone does not establish that a bundle can be opened
// on its own, or that the approved base and every source went into it. Use
// only the sealed bytes, in an empty bare repository with no checkout.
export async function verifyCandidateBundle(store:string,job:string,code:string,commits:string[],expected?:string){
  const {path,build}=await readBundle(store,code,expected)
  const refs=[...new Set([code,...commits])]
  if(refs.some(id=>typeof id!=='string'||id.length!==code.length||!commit.test(id)))throw unsafe()
  const cwd=await mkdtemp(join(await checkPrivateDir(job),'.preview-check-'))
  const git=async(...args:string[])=>{
    const {stdout}=await exec('git',['--no-pager','-c','core.hooksPath=/dev/null',...args],{
      cwd,timeout:60000,killSignal:'SIGKILL',maxBuffer:512*1024,
      env:{PATH:process.env.PATH,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
        GIT_ALLOW_PROTOCOL:'file',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}})
    return stdout.trim()
  }
  try{
    await git('init','--bare','--quiet','--template=','--object-format='+(code.length===64?'sha256':'sha1'))
    await git('bundle','unbundle',path)
    await git('fsck','--no-dangling','--no-reflogs','--no-progress',code)
    if(await git('rev-parse','--revs-only',...refs.map(id=>id+'^{commit}'))!==refs.join('\n')||
       await git('rev-list','--max-count=1',...refs,'--not',code)||await checksumFile(path)!==build)throw unsafe()
    return build
  }finally{await rm(cwd,{recursive:true,force:true})}
}

export type Site={code:string,build:string,manifest:string,expiresAt?:string}
type Meta=Site&{expiresAt:string,files:Record<string,string>,runId?:string,bundleDigest?:string,restoreFrom?:string}
// Compare the whole sealed site, including unexpected files, before publishing
// or resuming. Historical handoff may inspect expired bytes, never re-open them.
export async function readSite(store:string,key:string,expected:Site,history=false){
  if(typeof key!=='string'||!/^[0-9a-f]{32}$/.test(key)||typeof expected.code!=='string'||!commit.test(expected.code)||
     typeof expected.build!=='string'||!sha.test(expected.build)||typeof expected.manifest!=='string'||!sha.test(expected.manifest))throw unsafe()
  const dir=join(store,'preview-'+key),root=join(dir,'site')
  if(await realpath(dir)!==dir||await realpath(root)!==root)throw unsafe()
  const meta=await loadJson<Meta>(join(dir,'manifest'),true,2097152)
  if(!meta||meta.code!==expected.code||meta.build!==expected.build||meta.manifest!==expected.manifest||
     expected.expiresAt&&expected.expiresAt!==meta.expiresAt||typeof meta.expiresAt!=='string'||!Number.isFinite(Date.parse(meta.expiresAt))||
     !history&&Date.parse(meta.expiresAt)<=Date.now()||!meta.files?.['index.html']||
     digest(JSON.stringify([meta.code,meta.files]))!==meta.build)throw unsafe()
  let count=0,files=0,total=0
  async function walk(path:string,prefix:string){
    for await(const entry of await opendir(path)){
      if(++count>10000||entry.name.startsWith('.')||entry.name.includes('\\'))throw unsafe()
      const local=join(path,entry.name),name=prefix+entry.name
      if(entry.isDirectory()){
        if(await realpath(local)!==local)throw unsafe()
        await walk(local,name+'/')
        continue
      }
      if(!entry.isFile()||!Object.hasOwn(meta!.files,name))throw unsafe()
      const stat=await lstat(local)
      if(stat.nlink!==1||stat.size>16777216||(total+=stat.size)>134217728||await checksumFile(local)!==meta!.files[name])throw unsafe()
      files++
    }
  }
  await walk(root,'')
  if(files!==Object.keys(meta.files).length||!history&&Date.parse(meta.expiresAt)<=Date.now())throw unsafe()
  return {root,expiresAt:meta.expiresAt,files,bytes:total,index:meta.files['index.html'],meta}
}

export async function readPreviewPage(url:string,code:string,build:string,index:string,expiresAt:string){
  previewKey(url)
  if(!(Date.parse(expiresAt)>Date.now()))throw unsafe()
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000),headers:{'accept-encoding':'identity'}})
  const length=Number(res.headers.get('content-length'))
  if(res.status!==200||!res.body||!Number.isSafeInteger(length)||length<1||length>16777216||
    res.headers.get('x-awf-code')!==code||res.headers.get('x-awf-build')!==build||res.headers.has('content-encoding')||
    res.headers.get('content-type')?.split(';')[0]!=='text/html'){
    await res.body?.cancel()
    throw unsafe()
  }
  const page=Buffer.alloc(length)
  let offset=0
  const reader=res.body.getReader()
  for(;;){
    const chunk=await reader.read()
    if(chunk.done)break
    if(offset+chunk.value.length>length){await reader.cancel();throw unsafe()}
    page.set(chunk.value,offset)
    offset+=chunk.value.length
  }
  if(offset!==length||digest(page)!==index||!page.toString('utf8').trim()||!(Date.parse(expiresAt)>Date.now()))throw unsafe()
}
