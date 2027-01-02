import {execFile} from 'node:child_process'
import {realpath} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {isDeepStrictEqual,promisify} from 'node:util'
import {z} from 'zod'
import {commitId,distinctBuild,id,incidentChannel,note} from '../../server/automation/contract.ts'
import {checksum} from '../../server/automation/provider.ts'
import {ApiError,type Json} from '../api.ts'
import {checkJobParent,checkPrivateDir,contains,digest,loadBytes,unsafe} from './files.ts'
import {checksumFile} from './delivery-program.ts'

// The first read and a sealed result reopened after a restart must agree
// about which observation can close this incident and which build was tested.
const instant=z.iso.datetime({offset:true})
export const incidentSnapshot=z.object({req:id,release:id,deployment:id,eventId:id,code:commitId,build:id,channel:incidentChannel.default('monitor'),
  occurrences:z.int().positive(),observed:instant,openedAt:instant.optional(),evidence:id.optional(),
  resolution:z.object({kind:z.enum(['recovered','false_alarm']),eventId:id,at:instant,evidence:note,
    fixed:z.object({req:id,release:id,version:id,runId:z.uuid(),build:id,deployment:id,original:id}).optional()}).optional(),
  investigation:z.object({at:instant,evidence:note,next:note,repairBasis:note.optional()}).optional(),
  verifiedRepair:z.object({id,round:z.int().positive(),code:commitId,build:z.string().trim().min(1).max(256),testedAt:instant}).optional(),
}).refine(({code,build,observed,openedAt,eventId,release,resolution,verifiedRepair})=>{
  const latest=Date.parse(observed)
  if(!distinctBuild(code,build)||latest>Date.now()+60000||openedAt&&latest<Date.parse(openedAt))return false
  if(!resolution)return !verifiedRepair
  if(resolution.eventId===eventId||Date.parse(resolution.at)!==latest||openedAt&&latest<=Date.parse(openedAt))return false
  const {fixed}=resolution
  if(fixed&&(resolution.kind!=='recovered'||fixed.original!==eventId||fixed.build===build||fixed.release===release))return false
  return !verifiedRepair||distinctBuild(verifiedRepair.code,verifiedRepair.build)&&verifiedRepair.build!==build&&
    Date.parse(verifiedRepair.testedAt)<=latest
})

// An observation may change without a work revision. It must still be this
// lease, deployment and scope. A different snapshot alone proves nothing.
export function newerIncident(basis:Json,current:Json,run:Json){
  const live=current?.run,scope=current?.scope
  if(!basis?.contentId||!basis.snapshotId||!current?.contentId||!current.snapshotId||current.stale!==false||basis.contentId===current.contentId||
    run.kind!=='maintenance'||run.action!=='maintain'||run.step!=='maintain'||run.incidentId!==run.workId||
    run.state!=='运行中'||run.endedAt||live?.id!==run.id||live.revision!==run.revision||live.workId!==run.workId||
    live.workRevision!==run.workRevision||live.kind!==run.kind||live.action!==run.action||
    live.deadline!==run.deadline||live.expiresAt!==run.expiresAt||
    scope?.actorId!==run.agentId||scope.id!==run.id||scope.round!==run.round||scope.workspace!==run.workspace||
    scope.workId!==run.workId||scope.workRevision!==run.workRevision||!scope.capabilities?.includes('maintain')||
    !isDeepStrictEqual(scope,basis.scope)||!isDeepStrictEqual(current.project,basis.project)||!isDeepStrictEqual(current.version,basis.version)||
    current.workflow?.step!=='maintain'||current.workflow.template?.kind!=='incident'||!basis.workflow?.incident||!current.workflow.incident)return false
  const {incident:prior,...original}=basis.workflow,{incident:next,...workflow}=current.workflow
  const stable=({observed,eventId,evidence,occurrences,resolution,verifiedRepair,investigation,...origin}:Json)=>origin
  if(!isDeepStrictEqual(original,workflow)||!isDeepStrictEqual(stable(prior),stable(next))||
    !(Date.parse(next.observed)>Date.parse(prior.observed))||!incidentSnapshot.safeParse(next).success)return false
  const opened=next.eventId!==prior.eventId&&!!next.eventId&&Number.isSafeInteger(next.occurrences)&&next.occurrences>prior.occurrences
  // A new symptom archives the past investigation. It cannot provide a
  // replacement diagnosis under this lease or change the source deployment.
  if(!(opened&&next.investigation===undefined)&&!isDeepStrictEqual(prior.investigation,next.investigation))return false
  if(!next.resolution)return opened
  return next.resolution.eventId!==prior.resolution?.eventId&&
    (opened||next.eventId===prior.eventId&&next.occurrences===prior.occurrences&&next.evidence===prior.evidence)
}

// First inspection and recovery must observe the same release history, even
// when a replacement mirror still contains the tip but lacks its ancestry.
export async function incidentChanges(source:string,base:string,code:string){
  commitId.parse(base)
  commitId.parse(code)
  const env={PATH:process.env.PATH,LANG:'C',GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'}
  const exec=promisify(execFile)
  const git=async(...args:string[])=>(await exec('git',['--no-pager','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-C',source,...args],
    {env,timeout:15000,maxBuffer:2*1024*1024,killSignal:'SIGKILL'})).stdout
  if((await git('rev-parse','--verify',code+'^{commit}')).trim()!==code)throw unsafe()
  await git('merge-base','--is-ancestor',base,code)
  const revisions=(await git('rev-list','--count',base+'..'+code)).trim()
  if(!/^\d+$/.test(revisions))throw unsafe()
  const changes=await git('diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',base,code,'--')
  const names=changes.split('\0').filter(Boolean)
  const paths=names.filter(name=>!/(?:^|\/)\.|[\x00-\x1f]|\.(key|pem|env)$/i.test(name)&&name.length<=256).slice(0,64)
  return {paths,files:names.length,changeDigest:digest(changes),commits:Number(revisions)}
}

const path=z.string().refine(isAbsolute)
export const analysis=z.strictObject({file:path,sha256:checksum})
const advisor=z.strictObject({enabled:z.literal(true),purpose:z.enum(['product','incident']),project:z.uuid(),agentId:z.uuid(),
  expiresAt:z.iso.datetime({offset:true}),provider:z.enum(['codex','claude']),client:path,clientHome:path,clientSha256:checksum})
export async function checkAdvisor(raw:unknown,purpose:string,project:string,agentId:string,excluded:string[]=[]){
  const cfg=advisor.parse(raw)
  await checkJobParent(cfg.client)
  if(cfg.purpose!==purpose||cfg.project!==project||cfg.agentId!==agentId||Date.parse(cfg.expiresAt)<=Date.now()||
     await realpath(cfg.client)!==cfg.client||await checksumFile(cfg.client,true)!==cfg.clientSha256)throw unsafe()
  const home=await checkPrivateDir(cfg.clientHome)
  if(excluded.some(dir=>contains(dir,home)||contains(home,dir)||contains(dir,cfg.client))||contains(home,cfg.client))
    throw new ApiError(409,'WORKSPACE_SCOPE','分析端登录目录、程序、托管登记和调度凭据须与项目现场分开存放')
  return cfg
}
export async function diagnosticPolicy(rule:{project:string,agentId:string,analysis?:z.infer<typeof analysis>},excluded:string[]){
  if(!rule.analysis)throw unsafe()
  const {file,sha256}=rule.analysis
  await checkJobParent(file)
  if(await realpath(file)!==file||excluded.some(dir=>contains(dir,file)))throw unsafe()
  const bytes=await loadBytes(file,true,65536)
  if(!bytes||digest(bytes)!==sha256)throw unsafe()
  return checkAdvisor(JSON.parse(bytes.toString('utf8')),'incident',rule.project,rule.agentId,excluded)
}
