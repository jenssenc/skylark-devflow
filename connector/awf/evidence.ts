import {createPublicKey,verify} from 'node:crypto'
import {realpath} from 'node:fs/promises'
import {join,isAbsolute} from 'node:path'
import {z} from 'zod'
import {alias,autonomousOrder,commitId,id,revision} from '../../server/automation/contract.ts'
import {checksum} from '../../server/automation/provider.ts'
import {ApiError} from '../api.ts'
import {checkExternalDirectory,checkJobParent,digest,loadJson,mutex,privateDir,saveJson} from './files.ts'
import {contains,localConfiguration} from './settings.ts'
import {checkBase} from './preflight.ts'
import {checksumFile} from './delivery-program.ts'
import {readBundle,readSite} from './artifacts.ts'
import {canonical,deploymentKey,exact,isProvider,maintenance,observation,observationOrder,reconcile,removedPreview,slot,topics,
  validReturn,when,type Observation} from './observations.ts'

const refused=(reason:string)=>new ApiError(409,'SOURCE_CHECK',reason)
const dir=z.string().refine(isAbsolute)
const origin=z.string().refine(value=>{const u=URL.parse(value);return u?.protocol==='https:'&&u.origin===value})
export const authority=z.strictObject({project:z.uuid(),provider:alias,repository:alias,target:id,expiresAt:z.iso.datetime({offset:true}),
  inbox:dir,state:dir,topics:z.array(topics.or(z.literal('intent'))).min(1),
  environments:z.array(z.strictObject({name:alias,origins:z.array(origin).max(32)})).min(1).max(16),
  publicKey:z.string().max(1024).startsWith('-----BEGIN PUBLIC KEY-----')})
const inputs=z.strictObject({kind:z.enum(['task','bug']),id,code:commitId,build:z.string().min(1).max(256),round:revision,revision,
  manualSubmission:z.boolean().optional()})
export const candidate=z.strictObject({project:z.uuid(),repository:alias,workId:id,runId:z.uuid(),base:commitId,code:commitId,
  manifest:checksum,digest:checksum,build:checksum,source:autonomousOrder.shape.source.unwrap(),sources:z.array(inputs).min(1),
  environment:alias,createdAt:z.iso.datetime({offset:true}),bundleDigest:checksum.optional(),file:z.boolean().optional(),
  previewKey:z.string().regex(/^[0-9a-f]{32}$/).optional()})
const envelope=z.strictObject({event:observation,signature:z.base64().length(88)})
const batch=z.array(envelope).max(4096)
type Registration=z.infer<typeof authority>
export type Candidate=z.infer<typeof candidate>

function validate(event:Observation,registration:Registration,current:Candidate){
  if(event.project!==current.project||event.repository!==current.repository||event.provider!==current.source.provider||
    event.workId!==current.workId||event.runId!==current.runId||event.manifest!==current.manifest||
    !registration.topics.includes(event.kind)||when(event)>Date.now()+60000||when(event)<Date.parse(current.createdAt)-60000)
    throw refused('观察记录与当前项目、来源、候选或有效时间不符')
  if(/dfa_[a-z0-9_-]{20,}|Bearer +[A-Za-z0-9_.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(canonical(event)))
    throw refused('来源记录中不能包含凭据')
  if('environment' in event&&event.environment){
    const env=registration.environments.find(e=>e.name===event.environment)
    if(!env||![current.environment,current.source.production].includes(event.environment))throw refused('未登记的工作环境')
    if(event.kind==='deployment'&&!env.origins.includes(new URL(event.preview).origin))throw refused('预览地址不在本机批准的来源内')
  }
  if(event.kind==='build'&&new Set(event.checks.map(c=>c.name)).size!==event.checks.length)throw refused('检查项名称重复')
  if(!validReturn(event,current.sources))throw refused('退回需要本轮交付中的具体子任务、失败结论和依据')
  if(event.kind==='merge'&&(!current.source.production||event.target!==current.source.target)||
     event.kind==='rollback'&&event.environment!==current.source.production||
     event.kind==='deployment'&&event.environment===current.source.production&&!event.operationId)
    throw refused('生产观察缺少原操作号或与批准目标不匹配')
  if(event.kind==='monitor'&&(!exact(event,current)||event.runningBuild!==current.build||event.environment!==current.source.production))
    throw refused('监控来源不是当前候选的生产环境和运行版本')
  if(event.kind==='monitor'&&event.recoveryOf&&(event.signal!=='recovered'||event.probe!=='passed'||
     event.recoveryOf.eventId===event.eventId||!current.sources.some(source=>source.kind==='bug')))
    throw refused('跨版本恢复须引用原告警、含缺陷修复的发布候选与通过的恢复探针')
  if(event.kind==='cleanup'&&(!exact(event,current)||event.environment!==current.environment||event.environment===current.source.production))
    throw refused('清理结果须对应获准的原测试环境与候选版本')
  if(event.kind==='intent'){
    if(!exact(event,current))throw refused('操作意图的候选内容有变化')
    if(['merge','release','rollback'].includes(event.action)&&(!event.environment||event.environment!==current.source.production))throw refused('没有匹配的目标环境')
    if(event.action==='deployment'&&event.environment!==current.environment)throw refused('测试部署环境不匹配')
  }
}

function activity(current:Candidate,items:Observation[]){
  const latest=new Map<string,Observation>()
  const observedAt=new Map<string,number>()
  const facts=({eventId,at,...value}:Observation)=>canonical(value)
  const deployments=new Map<string,Extract<Observation,{kind:'deployment'}>>()
  const productionSlot=canonical(['deployment',current.source.production])
  const cleanup:Extract<Observation,{kind:'cleanup'}>[]=[]
  const original=new Set<string>()
  for(const item of items){
    const key=slot(item),prior=latest.get(key),sampled=observedAt.get(key)
    const same=prior&&['pr','review','build','deployment','recovery'].includes(item.kind)&&facts(prior)===facts(item)
    if(sampled===when(item)){
      if(same)continue
      throw refused('同一观察槽位和时间有不同的记录')
    }
    observedAt.set(key,when(item))
    if(prior&&item.kind==='intent')throw refused('同一外部操作意图被替换')
    if(item.kind==='recovery'&&prior?.kind==='recovery'){
      // A single deployment can fail and recover between two exports. Keep
      // every change of the signed facts, including a change back to green.
      // An unchanged probe that predates the production deployment cannot
      // replace the first signed receipt obtained after that deployment.
      const live=latest.get(productionSlot)
      const firstAfter=live?.kind==='deployment'&&live.operationId===item.operationId&&
        live.deployment===item.externalId&&exact(live,item)&&when(prior)<when(live)&&when(item)>=when(live)
      if(!same||firstAfter)original.add(prior.eventId)
      // A later absence may be the first reading after an explicit retry.
      else if(item.outcome!=='absent')continue
    }else if(same){
      // A later sample of the same operation can contradict an intervening
      // absence. Relay the first such sample without moving the original
      // PR/review clock or refreshing a deployment on every poll.
      if('operationId' in item&&item.operationId){
        const probe=latest.get(canonical(['recovery',item.operationId]))
        if(probe?.kind==='recovery'&&probe.outcome==='absent'&&sampled!==undefined&&
           sampled<=when(probe)&&when(probe)<when(item))original.add(item.eventId)
      }
      // An unchanged verdict can be the first fresh observation after a
      // different PR revision. Likewise a deployment after a refreshed CI.
      const boundary=item.kind==='review'?latest.get('pr'):
        item.kind==='deployment'&&item.environment===current.environment?latest.get('build'):undefined
      if(!boundary||boundary.kind==='pr'&&item.kind==='review'&&item.pr!==boundary.pr||when(prior)>=when(boundary))continue
    }
    // Detached exports can contain A -> B -> A. The intermediate head,
    // withdrawal or failed check must invalidate the old approval even if
    // the newest row looks identical to the first signed observation.
    if(['pr','review','build','merge','rollback'].includes(item.kind))original.add(item.eventId)
    if(item.kind==='deployment'){
      if(item.operationId)deployments.set(deploymentKey(item),item)
      // Preserve each real change, including short outages and validity
      // extensions. The platform derives continuousPreview from adjacent facts.
      original.add(item.eventId)
    }
    if(item.kind==='cleanup'){
      const deployment=deployments.get(deploymentKey(item))
      if(!deployment||!exact(deployment,item)||when(item)<when(deployment))
        throw refused('清理结果缺少同环境、部署号和原操作号的在先签名部署')
      if(prior?.kind==='cleanup'&&prior.outcome==='removed'&&item.outcome!=='removed')
        throw refused('已移除的测试预览不能通过后续清理记录重新启用')
      original.add(deployment.eventId)
      cleanup.push(item)
    }
    latest.set(key,item)
  }
  const rows=[...latest.values()]
  // Keep local intents for offline checks only. A proof referenced for a
  // rollback must come from the same signed sequence selected for relay.
  const retained=items.filter(e=>e.kind==='monitor'||e.kind==='cleanup'||original.has(e.eventId)||latest.get(slot(e))===e)
  const operations=reconcile(items)
  const pr=rows.find(e=>e.kind==='pr'),build=rows.find(e=>e.kind==='build')
  const checks=new Set(current.source.requiredChecks)
  const reviews=rows.filter(e=>e.kind==='review').filter(r=>pr&&r.pr===pr.pr&&when(r)>=when(pr))
  for(const review of reviews)for(const name of review.requiredChecks)checks.add(name)
  const reasons:string[]=[]
  if(!pr||!exact(pr,current)||pr.target!==current.source.target)reasons.push('目标分支、提交或合并请求尚未匹配')
  if(!reviews.some(r=>exact(r,current)&&r.verdict==='approved'&&r.reviewer.trim().toLowerCase()!==r.author.trim().toLowerCase())||
    reviews.some(r=>!exact(r,current)||r.author!==pr?.author||r.target!==pr?.target||r.verdict==='changes'||r.unresolved))reasons.push('缺少非作者批准或仍有阻塞意见')
  if(!build||!exact(build,current)||build.build!==current.build||build.status!=='passed'||build.checks.some(c=>c.status!=='passed')||
    !checks.size||[...checks].some(name=>build.checks.filter(c=>c.name===name).length!==1))reasons.push('缺少本轮产物或必需检查未通过')
  if(operations.some(i=>i.outcome==='unknown')||rows.some(e=>e.kind==='recovery'&&(!exact(e,current)||e.outcome==='unknown')))
    reasons.push('外部操作结果尚未核清')
  function deployment(environment?:string){
    const d=rows.find(e=>e.kind==='deployment'&&e.environment===environment)
    if(!build||d?.kind!=='deployment'||!exact(d,current)||d.runningCode!==current.code||d.runningBuild!==current.build||
      d.health!=='passed'||when(d)<when(build)||Date.parse(d.expiresAt)<=Date.now())return
    return d
  }
  const deliveryChecked=!reasons.length
  const test=deployment(current.environment)
  const latestTest=rows.find(e=>e.kind==='deployment'&&e.environment===current.environment)
  const removed=latestTest?.kind==='deployment'&&removedPreview(cleanup,latestTest)
  if(removed)reasons.push('当前测试预览已移除，请核对后重新生成候选')
  else if(!test)reasons.push('尚未确认当前测试环境的版本、健康和有效期')
  const production=deployment(current.source.production)
  const release=items.findLast(e=>e.kind==='intent'&&e.action==='release')
  const restore=items.findLast(e=>e.kind==='intent'&&e.action==='rollback')
  // Preserve late observations for reconciliation, but they cannot establish
  // that the action happened during the approved execution window.
  const within=(event:Observation,intent:Extract<Observation,{kind:'intent'}>)=>
    when(event)>=when(intent)&&when(event)<=Date.parse(intent.expiresAt)
  const confirmed=(op:string)=>operations.some(o=>o.operationId===op&&o.outcome==='confirmed'&&o.observed)
  const released=rows.find(e=>e.kind==='deployment'&&e.environment===current.source.production)
  // A failed or expired deployment may still be recoverable. Inspect the
  // signed backup and probe for this deployment, independent of preview health.
  function recoveryAt(until:number){
    if(release?.kind!=='intent'||released?.kind!=='deployment'||!exact(released,current)||
       released.operationId!==release.operationId||!within(released,release)||!confirmed(release.operationId)||
       released.health==='unknown'||!release.compatible||!release.backup||!release.rollbackCode||!release.rollbackBuild||
       release.rollbackCode===current.code||release.rollbackBuild===current.build)return
    const probe=retained.findLast(e=>e.kind==='recovery'&&e.operationId===release.operationId&&when(e)<=until)
    if(probe?.kind==='recovery'&&exact(probe,current)&&when(probe)>=when(released)&&probe.externalId===released.deployment&&
       probe.outcome==='confirmed'&&probe.compatible&&probe.backup===release.backup&&probe.rollbackBuild===release.rollbackBuild&&
       probe.probe!=='unknown')return probe
  }
  const recovery=recoveryAt(Infinity)
  const merge=items.findLast(e=>e.kind==='merge'),rollback=items.findLast(e=>e.kind==='rollback')
  const mergeIntent=items.findLast(e=>e.kind==='intent'&&e.action==='merge')
  const merged=merge?.kind==='merge'&&mergeIntent?.kind==='intent'&&mergeIntent.operationId===merge.operationId&&
    within(merge,mergeIntent)&&exact(merge,current)&&merge.mergedCode===current.code&&pr?.pr===merge.pr
  const releaseObserved=!!(production&&recovery?.probe==='passed'&&merged&&release?.kind==='intent'&&
    merge&&when(merge)<=when(release)&&!restore&&!rollback&&deliveryChecked)
  // A new probe after the rollback cannot retroactively establish its basis.
  // A later contradiction must still invalidate an earlier confirmation.
  const beforeRestore=restore&&recoveryAt(when(restore))
  const rollbackObserved=!!(rollback?.kind==='rollback'&&restore?.kind==='intent'&&release?.kind==='intent'&&
    recovery&&beforeRestore&&confirmed(restore.operationId)&&
    restore.operationId===rollback.operationId&&within(rollback,restore)&&exact(rollback,current)&&
    rollback.health==='passed'&&rollback.probe==='passed'&&release.rollbackCode===rollback.runningCode&&
    release.rollbackBuild===rollback.runningBuild&&restore.backup===release.backup&&restore.compatible&&
    restore.rollbackCode===release.rollbackCode&&restore.rollbackBuild===release.rollbackBuild)
  return {reasons,checks:[...checks],preview:reasons.length?undefined:test?.preview,releaseObserved,rollbackObserved,operations,
    cleanup:cleanup.map(({eventId,at,environment,deployment,operationId,outcome,evidence})=>
      ({eventId,at,environment,deployment,operationId,outcome,evidence})),signals:maintenance(retained),
    // Keep negative observations for the platform's own policy evaluation.
    // Never reinterpret local readiness as release approval or as a deployment.
    // Send the open observation before a later recovery, even on offline catch-up.
    events:retained.filter(isProvider)}
}

// Consume only local, authenticated, append-only exports. This process has no
// credentials for upstream writes and never follows a URL from an observation.
export async function readEvidence(file:string,authorityPath:string,runId:string,registrationDigest?:string,pendingId?:string){
  if(!z.uuid().safeParse(runId).success||!isAbsolute(authorityPath))throw refused('需要本机来源配置和原集成运行号')
  const {settings:c}=await localConfiguration(file),approved=c.upstream
  await checkJobParent(authorityPath)
  const registration=authority.parse(await loadJson(authorityPath))
  if(registrationDigest&&digest(canonical(registration))!==registrationDigest)throw refused('来源登记已变更，不能沿用原转发权限')
  if(!approved||registration.project!==approved.project||registration.provider!==approved.provider||
    registration.repository!==c.profile.repository||registration.target!==approved.target||Date.parse(approved.expiresAt)<=Date.now()||
    Date.parse(registration.expiresAt)<=Date.now()||
    registration.environments.length!==new Set(registration.environments.map(e=>e.name)).size)throw refused('本机登记的来源已过期或不匹配')
  const [source,root,store,inbox,state]=await Promise.all([c.source,c.root,c.store,registration.inbox,registration.state].map(path=>realpath(path)))
  await Promise.all([checkExternalDirectory(inbox),checkExternalDirectory(state)])
  const isolated=[source,root,store,...(c.capacity?[c.capacity.directory]:[])]
  for(const dir of [...isolated,inbox])if(contains(dir,state)||contains(state,dir)||contains(dir,await realpath(authorityPath)))
    throw refused('来源配置和核对记录须保存在独立目录')
  if(isolated.some(dir=>contains(dir,inbox)||contains(inbox,dir)))throw refused('上游只读资料须与工作区及共享调度目录隔离')
  const record=candidate.parse(await loadJson(join(store,'candidate-'+runId+'.json')))
  if(record.project!==approved.project||record.runId!==runId||record.repository!==c.profile.repository||!approved.approvedBases.includes(record.base)||
    record.source.base!==record.base||record.source.target!==approved.target||record.source.provider!==approved.provider||
    record.environment!==c.profile.environment||!registration.environments.some(e=>e.name===record.environment||
      e.name===record.source.production&&registration.topics.every(kind=>['monitor','rollback','merge','deployment','recovery','intent'].includes(kind))))
    throw refused('集成记录和本机授权不一致')
  // An observation of an already released build must stay attributable to
  // its original commit even after the target branch has advanced.
  await checkBase(source,record.base,{PATH:process.env.PATH??'',LANG:'C.UTF-8'})
  if(!record.bundleDigest)throw refused('原执行端未记录提交包摘要')
  try{await readBundle(store,record.code,record.bundleDigest)}catch{throw refused('合并候选与本地提交包不匹配')}
  // Historical, signed observations survive preview expiration. Surface missing
  // artifact bytes separately so a failure signal can still be investigated.
  let localArtifact:'verified'|'unavailable'='unavailable'
  try{
    if(record.file){
      if(await checksumFile(join(store,'artifact-'+runId))===record.digest)localArtifact='verified'
    }else if(record.previewKey&&record.digest===record.build){
      await readSite(store,record.previewKey,record,true)
      localArtifact='verified'
    }
  }catch{ /* Never turn a missing local build into a verified artifact. */ }
  const key=createPublicKey(registration.publicKey)
  if(key.asymmetricKeyType!=='ed25519')throw refused('来源公钥类型与核验方式不符')
  const archive=await privateDir(join(await privateDir(state),digest(canonical([registration.project,registration.provider]))))
  const unlock=await mutex(join(archive,'lock'))
  try{
    const path=join(archive,runId+'.json')
    const current=batch.parse(await loadJson(path,true,16777216)??[])
    const incoming=batch.parse(await loadJson(join(inbox,runId+'.json'),false,8388608)??[])
    const known=new Map<string,z.infer<typeof envelope>>()
    const indexes=new Map<string,string>()
    for(const entry of [...current,...incoming]){
      const {event,signature}=entry
      const data=canonical(event)
      if(!verify(null,Buffer.from(data),key,Buffer.from(signature,'base64')))throw refused('无法确认本地记录来自登记的提供方')
      validate(event,registration,record)
      const fingerprint=digest(data),index=join(archive,digest(event.eventId)+'.id')
      const existing=known.get(event.eventId)
      if(existing&&canonical(existing.event)!==data)throw refused('来源事件号相同，载荷不同')
      if(!existing){
        const prev=await loadJson<{fingerprint:string}>(index)
        if(prev&&prev.fingerprint!==fingerprint)throw refused('事件号已用于其他来源事实')
        if(!prev)indexes.set(index,fingerprint)
        known.set(event.eventId,entry)
      }
    }
    const merged=[...known.values()].sort((a,b)=>observationOrder(a.event,b.event))
    if(merged.length>4096||Buffer.byteLength(JSON.stringify(merged))>16777216)throw refused('单一候选的来源记录超限，请先归档核对')
    const findings=activity(record,merged.map(r=>r.event))
    // Unknown outcomes must be reconciled from authenticated bytes, even
    // after a later version has replaced that observation in the summary.
    if(pendingId){
      const event=known.get(pendingId)?.event
      if(!event||!isProvider(event))throw refused('找不到未决事件的原始签名记录')
      findings.events=[event,...findings.events.filter(e=>e.eventId!==pendingId)]
    }
    if(findings.preview&&!approved.previewOrigins.includes(new URL(findings.preview).origin)){
      findings.preview=undefined
      findings.reasons.push('本机尚未批准该测试预览来源')
    }
    // Do not consume event IDs from a rejected or incompletely linked batch.
    for(const [index,fingerprint] of indexes)await saveJson(index,{fingerprint},true)
    if(merged.length!==current.length)await saveJson(path,merged)
    // A late, identical snapshot can become the first observation in a slot.
    // The relay also needs the original acknowledged IDs to avoid replaying
    // that older snapshot over more recent platform state.
    const history=registrationDigest?merged.map(row=>row.event).filter(isProvider):undefined
    return {runId,workId:record.workId,manifest:record.manifest,code:record.code,build:record.build,digest:record.digest,history,
      authorityDigest:digest(canonical(registration)),localArtifact,
      sources:record.sources,observations:merged.length,...findings}
  }finally{await unlock()}
}
