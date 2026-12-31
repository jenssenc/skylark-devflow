import {execFile} from 'node:child_process'
import {realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {commitId} from '../../server/automation/contract.ts'
import {absent,checkPrivateDir,checkoutIdentity,digest,loadBytes,missing,unsafe} from './files.ts'
import type {LocalRecord} from './handoff.ts'

export async function worktreeSummary(root:string,row:LocalRecord & {pid?:number,stoppedAt?:string}){
  if(!['develop','fix'].includes(row.step??'')||!row.run||!row.base||!row.stoppedAt&&(!row.pid||!absent(-row.pid)))return
  try{
    const job=await checkPrivateDir(join(root,row.workspace))
    const identity=await checkoutIdentity(root,row.workspace)
    if(row.checkout!==undefined&&row.checkout!==identity)throw unsafe()
    const cwd=join(job,'work'),meta=join(cwd,'.git')
    if(await realpath(cwd)!==cwd||await realpath(meta)!==meta)throw unsafe()
    const git=async(...args:string[])=>(await promisify(execFile)('git',[
      '--no-pager','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{
        cwd,timeout:10000,maxBuffer:16*1024*1024,killSignal:'SIGKILL',encoding:'buffer',
        env:{PATH:process.env.PATH,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',
          GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'}})).stdout
    const ref=async(...args:string[])=>(await git(...args)).toString().trim()
    if(await ref('rev-parse','--absolute-git-dir')!==meta||await ref('symbolic-ref','HEAD')!=='refs/heads/awf-'+row.workspace)throw unsafe()
    const head=commitId.parse(await ref('rev-parse','HEAD'))
    await git('merge-base','--is-ancestor',commitId.parse(row.base),head)
    const status=()=>git('status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignore-submodules=none')
    const snapshot=await status(),entries=new TextDecoder('utf8',{fatal:true}).decode(snapshot).split('\0').filter(Boolean)
    // A staged edit and its inverse in the working tree cancel out in
    // diff HEAD. Preserve the staged object IDs as separate evidence.
    const staged=()=>git('diff','--cached','--no-ext-diff','--no-textconv','--no-renames','--raw','--no-abbrev','-z','HEAD','--')
    const index=await staged()
    const diff=await git('diff','--no-ext-diff','--no-textconv','--no-renames','--binary','HEAD','--')
    const extra=entries.filter(line=>line.startsWith('?? ')).map(line=>line.slice(3))
    if(extra.length>512)throw unsafe()
    const fingerprints=[]
    let remaining=16*1024*1024
    for(const relative of extra){
      const path=join(cwd,relative)
      if(relative.split('/').includes('..')||await realpath(path)!==path)throw unsafe()
      const bytes=await loadBytes(path,false,remaining,true)
      if(!bytes)throw unsafe()
      remaining-=bytes.length
      fingerprints.push(digest(bytes))
    }
    if(head!==await ref('rev-parse','HEAD')||!snapshot.equals(await status())||!index.equals(await staged())||
      await checkoutIdentity(root,row.workspace)!==identity)throw unsafe()
    return {head,changed:entries.length,untracked:extra.length,staged:index.length>0,
      sha256:digest(JSON.stringify([head,digest(snapshot),digest(index),digest(diff),fingerprints]))}
  }catch(error){return {state:missing(error)?'unavailable':'unconfirmed'}}
}
