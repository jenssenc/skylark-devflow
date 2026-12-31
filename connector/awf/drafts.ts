import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {checksumFile} from './delivery-program.ts'
import {chmod,copyFile,link,readdir,realpath,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'
import {commitId,id} from '../../server/automation/contract.ts'
import {ApiError,type Json} from '../api.ts'
import {readBundle} from './artifacts.ts'
import {bindPrivateArea,bindWorkspace,contains,digest,loadJson,missing,saveJson,serviceAddress,unsafe} from './files.ts'
import {localConfiguration,type OrderLocal} from './settings.ts'
import {handoff} from './handoff.ts'
import {canonical} from './observations.ts'

const manifest=z.strictObject({version:z.literal(1),platform:z.string().length(64),project:z.uuid(),workId:id,
  repository:id,environment:id,step:z.enum(['develop','fix']),runId:z.uuid(),round:z.int().positive(),base:commitId,
  code:commitId,build:z.string().regex(/^[a-f0-9]{64}$/)})
const address=(url:string)=>digest(new URL(url).href.replace(/\/+$/,''))
const name=(work:string,code:string)=>digest(canonical([work,code]))+'.json'
export async function draftDirectory(local:Pick<OrderLocal,'settings'|'transfer'|'platform'>,project:string,readOnly=true){
  const {settings:config,transfer}=local
  if(!transfer||!local.platform||!transfer.startsWith('/')||await realpath(transfer)!==transfer||
     [config.root,config.store,config.source,config.capacity?.directory].some(dir=>dir&&(contains(dir,transfer)||contains(transfer,dir))))throw unsafe()
  if(!project)throw unsafe()
  const {repository,environment}=config.profile,platform=local.platform
  await bindPrivateArea(transfer,['draft',serviceAddress(platform),project,repository,environment],readOnly,async()=>{
    // Only the first export upgrades a legacy directory. Never strand another
    // project's handoff by stamping our own scope over its existing manifests.
    const entries=await readdir(transfer),known=new Set<string>()
    const conflict=()=>new ApiError(409,'WORKSPACE_SCOPE','原草稿交接目录的归属不一致或缺少清单，请保留原包并另选独立目录')
    for(const entry of entries){
      if(!/^[a-f0-9]{64}\.json$/.test(entry))continue
      const meta=manifest.safeParse(await loadJson(join(transfer,entry)))
      if(!meta.success)throw conflict()
      const v=meta.data
      if(entry!==name(v.workId,v.code)||v.project!==project||v.platform!==address(platform)||
        v.repository!==repository||v.environment!==environment)throw conflict()
      known.add(v.code+'.bundle')
    }
    if(entries.some(entry=>entry.endsWith('.bundle')&&!known.has(entry)))throw conflict()
  })
  return transfer
}
async function transferBundle(source:string,destination:string,code:string,build:string){
  const original=await readBundle(source,code,build)
  const tmp=join(destination,'.transfer-'+randomUUID())
  try{
    await copyFile(original.path,tmp,constants.COPYFILE_EXCL)
    await chmod(tmp,0o600)
    if(await checksumFile(tmp)!==build)throw unsafe()
    try{await link(tmp,join(destination,code+'.bundle'))}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
  }finally{await unlink(tmp).catch(err=>{if(!missing(err))throw err})}
  await readBundle(destination,code,build)
}
export async function exportDraft(file:string,project:string,platform:string,workspace:string,transfer:string){
  if(!workspace)throw unsafe()
  const result:Json=await handoff(file,project,platform,workspace)
  if(result.active||result.evidence!=='matched'||result.stop!=='confirmed'||!result.draft||!result.build)throw unsafe()
  const local=await localConfiguration(file),cfg=local.settings
  if(!await bindWorkspace(cfg,project,platform,true))throw unsafe()
  const meta=manifest.parse({...result.draft,code:result.code,build:result.build,version:1,platform:address(platform),
    project,repository:cfg.profile.repository,environment:cfg.profile.environment,runId:result.runId,round:result.round})
  const dir=await draftDirectory({settings:cfg,transfer,platform},project,false)
  await transferBundle(cfg.store,dir,meta.code,meta.build)
  const path=join(dir,name(meta.workId,meta.code))
  if(!await saveJson(path,meta,true)&&canonical(await loadJson(path))!==canonical(meta))throw unsafe()
  return {workId:meta.workId,runId:meta.runId,round:meta.round,code:meta.code,build:meta.build}
}
export async function importDraft(local:Pick<OrderLocal,'settings'|'transfer'|'platform'>,context:Json,signal:AbortSignal){
  const flow=context.workflow,code=flow?.failedTestDraft
  if(!code)return
  const {store}=local.settings
  try{
    commitId.parse(code)
    const {profile}=local.settings
    if(!['develop','fix'].includes(flow.step)||context.stale||!local.platform||
      flow.repository!==profile.repository||flow.environment!==profile.environment||flow.base!==profile.base||
      !await bindWorkspace(local.settings,context.project.id,local.platform,true))throw unsafe()
    // A local retry uses the original project and service binding. The
    // settings entry point supplies the transport default when no URL was set.
    const existing=await readBundle(store,code).catch(error=>{if(!missing(error))throw error})
    if(existing&&!local.transfer)return existing.build
    const dir=await draftDirectory(local,context.project.id)
    const offered=await loadJson(join(dir,name(context.run.workId,code)))
    // A previous import or local checkout can have the same Git head but
    // different bundle bytes. Never bypass a supplied handoff on a cache hit.
    if(existing&&offered===undefined)return existing.build
    const meta=manifest.parse(offered)
    if(meta.platform!==address(local.platform)||meta.project!==context.project.id||meta.workId!==context.run.workId||
       meta.repository!==flow.repository||meta.environment!==flow.environment||meta.base!==flow.base||meta.step!==flow.step||
       !Number.isSafeInteger(context.scope.round)||meta.round>=context.scope.round||meta.runId===context.run.id||meta.code!==code||
       existing&&meta.build!==existing.build||
       !await bindWorkspace(local.settings,meta.project,local.platform,true))throw unsafe()
    signal.throwIfAborted()
    if(!existing)await transferBundle(dir,store,code,meta.build)
    return meta.build
  }catch{signal.throwIfAborted();throw new ApiError(409,'MATERIAL_MISSING','原轮草稿与当前授权范围或交接包不符，已停止开工')}
}
