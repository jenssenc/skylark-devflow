import {randomUUID} from 'node:crypto'
import {lstat,mkdir,realpath,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {z} from 'zod'
import {commitId} from '../../server/automation/contract.ts'
import type {Json} from '../api.ts'
import {previewKey,readBundle,readPreviewPage,readSite,verifyCandidateBundle} from './artifacts.ts'
import {digest,loadBytes,saveJson,unsafe} from './files.ts'
import {canonical} from './observations.ts'
import {checkPreview} from './preflight.ts'
import type {OrderConfig} from './settings.ts'
import {checkComposition,sourceBuilds,sourceInputs} from './workflow.ts'

const sha=z.string().regex(/^[0-9a-f]{64}$/)
const prior=z.strictObject({runId:z.uuid(),code:commitId,build:sha,manifest:sha,
  preview:z.string().max(1024),expiresAt:z.iso.datetime({offset:true})})
type Original=z.infer<typeof prior>
type Site=Awaited<ReturnType<typeof readSite>>

// Never expose local filenames or Git diagnostics. A missing original is a
// reason to pause the restoration, not a compile failure of a source task.
export class PreviewError extends Error {
  category='approval'
  summary:string
  constructor(summary:string){super(summary);this.summary=summary}
}
async function checked<T>(reason:string,read:()=>Promise<T>){
  try{return await read()}catch{throw new PreviewError(reason)}
}

function request(c:OrderConfig,ctx:Json){
  const {workflow:f,run}=ctx
  const old=prior.parse(f.restorePreview)
  if(f.step!=='integrate'||f.source!==undefined||f.external!==undefined||f.candidate!==undefined||
    run.kind!=='requirement'||run.action!=='plan'||old.runId===z.uuid().parse(run.id)||
    f.manifest!==old.manifest||Date.parse(old.expiresAt)>Date.now()||ctx.hiddenDependencies>0||f.mergeInputs===null||
    !c.profile.steps.includes('integrate')||c.profile.base!==f.base||c.profile.repository!==f.repository||
    c.profile.environment!==f.environment||!c.previewPort||c.routine||c.incident)throw unsafe()
  checkComposition(ctx)
  sourceBuilds(ctx,{})
  return old
}

// The previous port may have been retired. The old URL is only a locator in
// the bound store. Never request it, refresh its expiry or edit its files.
async function original(c:OrderConfig,old:Original,job?:string,ctx?:Json,pinned?:string){
  const site=await checked('原预览封存缺失或文件与原构建不符，请核对原站点',async()=>{
    const s=await readSite(c.store,previewKey(old.preview),old,true)
    const {runId,bundleDigest,restoreFrom}=s.meta
    // Older manifests have neither pin. The platform still binds the exact
    // original URL, expiry, commit, source manifest and content-derived build.
    if(runId!==undefined||bundleDigest!==undefined||restoreFrom!==undefined){
      if(runId!==old.runId||!sha.safeParse(bundleDigest).success||pinned&&bundleDigest!==pinned)throw unsafe()
    }
    return s
  })
  const expected=pinned??site.meta.bundleDigest
  const bundleDigest=await checked('原提交包缺失、损坏或未包含本轮基线和全部来源，请核对原包',async()=>
    ctx&&job?verifyCandidateBundle(c.store,job,old.code,[ctx.workflow.base,...sourceInputs(ctx).keys()],expected):
      (await readBundle(c.store,old.code,expected)).build)
  return {site,bundleDigest}
}

function evidence(old:Original,site:Site,bundleDigest:string){
  return '已从原集成 '+old.runId+' 恢复 '+site.files+' 个文件（'+site.bytes+' 字节），核对基线、全部来源、提交包 SHA-256 '+
    bundleDigest+' 及新预览首页，等待独立回归'
}

async function newSite(c:OrderConfig,old:Original,runId:string,key:string,expiresAt:string,bundleDigest:string,live:boolean){
  return checked('新预览文件、地址或有效期无法核实，请保留原件并检查本机预览服务',async()=>{
    if(!c.previewPort||key===previewKey(old.preview)||!expiresAt)throw unsafe()
    const site=await readSite(c.store,key,{...old,expiresAt},!live)
    if(site.meta.runId!==runId||site.meta.restoreFrom!==old.runId||site.meta.bundleDigest!==bundleDigest)throw unsafe()
    const preview='http://127.0.0.1:'+c.previewPort+'/'+key+'/'
    if(live){
      await checkPreview(c.previewPort,c.store)
      await readPreviewPage(preview,old.code,old.build,site.index,expiresAt)
    }
    return {site,preview}
  })
}

export async function restorePreview(c:OrderConfig,ctx:Json,job:string){
  const old=request(c,ctx),runId=ctx.run.id
  const {site,bundleDigest}=await original(c,old,job,ctx)
  const key=randomUUID().replaceAll('-',''),dir=join(c.store,'preview-'+key)
  const {code,build,manifest}=old
  const expiresAt=await checked('原封存读取或新站点写入失败，请核对原件和本机存储',async()=>{
    await mkdir(dir,{mode:0o700})
    // readSite matched every entry to a regular file on disk. Recheck bytes
    // while copying, and keep the original manifest order for the build ID.
    const files=site.meta.files
    for(const [name,hash] of Object.entries(files)){
      const from=join(site.root,name),to=join(dir,'site',name)
      if(await realpath(from)!==from||(await lstat(from)).nlink!==1)throw unsafe()
      const bytes=await loadBytes(from,false,16777216,true)
      if(!bytes||digest(bytes)!==hash)throw unsafe()
      await mkdir(dirname(to),{recursive:true,mode:0o700})
      if(await realpath(dirname(to))!==dirname(to))throw unsafe()
      await writeFile(to,bytes,{flag:'wx',mode:0o600})
    }
    // The preview server cannot open a partially copied site.
    const until=new Date(Date.now()+86400000).toISOString()
    if(!await saveJson(join(dir,'manifest'),{code,build,manifest,files,runId,bundleDigest,restoreFrom:old.runId,expiresAt:until},true))throw unsafe()
    return until
  })
  const {preview}=await newSite(c,old,runId,key,expiresAt,bundleDigest,true)
  return {proof:{restoration:old,bundleDigest,previewKey:key,expiresAt,inputs:[{code,build:bundleDigest}]},
    payload:{manifest,code,build,restoreFrom:old.runId,preview,expiresAt,evidence:evidence(old,site,bundleDigest)}}
}

// A live submission always re-opens the bundle, both sites and the HTTP
// endpoint. Offline handoff only inspects sealed bytes, even after expiry.
export async function checkRestoration(c:OrderConfig,v:Json,terminal?:Json,ctx?:Json){
  const old=prior.parse(v.restoration),runId=z.uuid().parse(v.id),pin=sha.parse(v.bundleDigest)
  if(v.step!=='integrate'||v.outcome!=='workflow.integrate'||v.source||v.digest||v.checkout||v.tested||v.exitCode!=null||
    !Array.isArray(v.checks)||v.checks.length||v.code!==old.code||v.manifest!==old.manifest||v.build!==old.build||
    old.runId===runId||canonical(v.inputs)!==canonical([{code:old.code,build:pin}]))throw unsafe()
  if(ctx&&(!terminal||canonical(request(c,ctx))!==canonical(old)||ctx.run.id!==runId||
     ctx.run.workId!==v.workId||ctx.run.workRevision!==v.references?.workRevision||ctx.workflow.base!==v.base||
     canonical(ctx.workflow.sources)!==canonical(v.sources)))throw unsafe()
  const {site}=await original(c,old,join(c.root,v.workspace),ctx,pin)
  const fresh=await newSite(c,old,runId,v.previewKey,v.expiresAt,pin,!!ctx)
  if(terminal&&canonical(terminal)!==canonical({type:'command',command:'workflow.integrate',payload:{
    id:v.workId,revision:v.references.workRevision,manifest:old.manifest,code:old.code,build:old.build,
    restoreFrom:old.runId,preview:fresh.preview,expiresAt:v.expiresAt,evidence:evidence(old,site,pin)}}))throw unsafe()
  return fresh.site
}
