import type {Context} from '../core.ts'
import {contributed} from '../../src/work/coverage.ts'
import {distinctBuild} from './contract.ts'
import {versionOpen} from './limits.ts'
import {confirmsDeployment,unsettledRollout} from './assurance.ts'
import type {ProviderEvent} from './provider.ts'
import {checkRevision,conflict,deny,frozen,invalid,manager,running,type Row} from './queue.ts'

// The reporter cannot authorize repairs. A human may link an existing bug or
// use the normal bug command against an already approved, separate work item.
export function incidentRepair(ctx:Context,p:Row){
  if(!manager(ctx))deny()
  const item=ctx.data.maintenance.find(m=>m.id===p.id&&m.incident)
  if(!item)deny('找不到原故障')
  checkRevision(item,p.revision)
  const incident=item.incident
  if(item.state!=='等待恢复'||incident.resolution&&!repairStatus(ctx,incident).reason||!incident.investigation||incident.eventId!==p.eventId||
      !ctx.data.requirements.some(r=>r.id===incident.req&&r.release===incident.release&&r.stage==='已上线')){
    conflict('请核对原故障、调查和恢复进度')
  }
  const previous=incident.repair
  if(previous){
    const old=ctx.data.bugs.find(b=>b.id===previous.id)
    if(!old||old.state!=='已撤销'||ctx.data.runs.some(r=>r.kind==='bug'&&r.workId===old.id&&[running,...frozen].includes(r.state))){
      conflict('已关联修复，请继续处理原 Bug 或先核对原执行权')
    }
  }
  const target=p.target
  const existing=target.kind==='bug'?ctx.data.bugs.find(b=>b.id===target.id):undefined
  if(target.kind==='bug'){
    if(!existing||existing.state==='已撤销'||existing.reportedBuild!==incident.build)conflict('请选择原告警构建对应的有效 Bug')
    checkRevision(existing,target.revision)
  }
  const reqId=existing?existing.req:target.id
  const req=reqId&&ctx.data.requirements.find(r=>r.id===reqId)
  if(reqId&&(!req||reqId===incident.req||req.autonomy&&req.autonomy.repository!==incident.repository))invalid('请使用对应仓库的独立修复范围，保留原发布记录')
  let bug=existing
  if(!bug){
    if(!req?.autonomy||req.state!=='已排期'||req.hold||req.manualHold||!versionOpen(ctx,req.version)||
        ['已验收','已上线'].includes(req.stage)||!req.ends.some((e:string)=>incident.ends.includes(e)))conflict('请选择已批准且可执行的自主修复需求')
    checkRevision(req,target.revision)
    // Nested dispatch checks the caller's own Bug permissions. The source key
    // remains stable across retries of this particular repair decision.
    const source='incident/'+item.id,key=incident.eventId+'/'+item.revision
    if(ctx.data.bugs.some(b=>b.source===source&&b.key===key))conflict('已存在该来源记录，请核对并关联原 Bug')
    bug=ctx.dispatch('bug.create',{req:req.id,source,key,title:item.title,desc:target.desc,expect:target.expect,
      priority:'高',block:true,build:incident.build,evidence:target.evidence})
  }
  if(!bug||!bug.id)conflict('修复记录未保存')
  if(previous)(incident.previousRepairs??=[]).push(previous)
  incident.repair={id:bug.id,req:bug.req,revision:bug.revision,eventId:incident.eventId,at:ctx.now,byId:ctx.actor.id,reason:p.reason}
  item.revision++;item.updated=ctx.now
  ctx.emit('automation.incidentRepair',{id:item.id,revision:item.revision})
  return {id:item.id,revision:item.revision,bug:bug.id}
}

// Monitoring and delivery use independent sources. A healthy sample cannot
// settle an outstanding deployment query or certify a rolled-back version.
function healthyDeployment(candidate:Row,environment:string){
  const facts:ProviderEvent[]=candidate.providerFacts??[]
  const deployment=facts.findLast(f=>f.kind==='deployment'&&f.environment===environment)
  if(deployment?.kind!=='deployment'||deployment.runningBuild!==candidate.build||deployment.runningCode!==candidate.code||
     deployment.health!=='passed'||unsettledRollout(candidate)||facts.some(f=>f.kind==='rollback'))return
  const launch=candidate.rollouts?.find((a:Row)=>a.action==='release'&&a.intent&&
    a.intent.operationId===deployment.operationId&&a.environment===environment&&a.observed?.permitted)
  const probe=facts.findLast(f=>f.kind==='recovery'&&f.operationId===deployment.operationId)
  if(launch&&probe?.kind==='recovery'&&confirmsDeployment(candidate,deployment,launch,probe))return {deployment,probe}
}

// A delayed signal emitted during an outage cannot certify the recovery that
// followed it. Keep the first good probe per interruption, so later routine
// reads of the same healthy deployment do not move the cutoff again.
export function rememberRecovery(candidate:Row,environment:string){
  if(!candidate.incidentBarrier||candidate.incidentRecovery?.barrier===candidate.incidentBarrier)return
  const current=healthyDeployment(candidate,environment)
  if(!current||Date.parse(current.probe.at)<Date.parse(candidate.incidentBarrier))return
  const {eventId,at,operationId,externalId}=current.probe
  candidate.incidentRecovery={barrier:candidate.incidentBarrier,eventId,at,operationId,externalId}
}

function deploymentPending(candidate:Row,environment:string,expected:Row,at:string){
  const current=healthyDeployment(candidate,environment)
  if(!current||current.deployment.deployment!==expected.deployment||candidate.build!==expected.build)return true
  const {incidentBarrier:barrier,incidentRecovery:first}=candidate
  if(!barrier)return false
  const proof=first?.barrier===barrier&&first.operationId===current.probe.operationId&&
    first.externalId===current.probe.externalId?first:current.probe
  return !(proof.eventId&&Date.parse(at)>Date.parse(barrier)&&Date.parse(proof.at)>=Date.parse(barrier)&&Date.parse(at)>=Date.parse(proof.at))
}

// A closed item is a historical verdict. Until then a signed signal is only
// a proposed resolution, including when its originating lease is still live.
export function resolutionHold(ctx:Context,item:Row){
  return item.state!=='已完成'&&item.incident?.resolution?repairStatus(ctx,item.incident).reason:''
}

// Re-evaluate the original repair through the latest real submission. A test
// against another build, a reopened bug or an old probe cannot close an alert.
export function repairStatus(ctx:Context,incident:Row){
  const probe=incident.resolution
  // A new open invalidates the old receipt. An explicit false alarm is still
  // an allowed conclusion for the original deployment, never for a new one.
  if(probe&&(!['recovered','false_alarm'].includes(probe.kind)||!probe.evidence?.trim()||!probe.eventId||
     probe.eventId===incident.eventId||!Number.isFinite(Date.parse(probe.at))||
     (incident.openedAt&&!(Date.parse(probe.at)>Date.parse(incident.openedAt)))||
     (incident.observed&&!(Date.parse(probe.at)>=Date.parse(incident.observed)))))
    return {reason:'请核对最近一次告警之后的恢复或误报依据'}
  if(probe&&!probe.fixed){
    const source=ctx.data.requirements.find(r=>r.id===incident.req&&r.release===incident.release)
    const candidate=source?.autonomy?.candidates.at(-1)
    if(!source||source.autonomy?.source&&(source.stage!=='已上线'||!candidate||candidate.code!==incident.code||
       deploymentPending(candidate,incident.environment,incident,probe.at)))
      return {reason:'原部署已变化或运行结果未核清，请核对当前版本并重新确认恢复或误报'}
  }
  if(!incident.repair)return {reason:probe?.fixed?'请核对恢复版本所关联的修复记录':''}
  const bug=ctx.data.bugs.find(b=>b.id===incident.repair.id&&b.req===incident.repair.req)
  const last=bug?.rounds?.at(-1)
  if(!bug||bug.state==='已撤销')return {reason:'修复已撤销，需重新核对关联 Bug'}
  if(bug.state!=='已关闭'||!last?.pass||!last.byId||!last.testerId||!last.tester||last.tester===last.by||
     contributed(bug.rounds,last.tester,last.testerId,last.testerIssuedBy)||
     !last.code||!distinctBuild(last.code,last.build)||last.build===incident.build||!last.verdict||!last.evidence||
     last.round!==bug.round||last.code!==bug.code||last.build!==bug.build||!Number.isFinite(Date.parse(last.testedAt)))return {reason:'等待关联 Bug 在当前修复构建上独立复测通过'}
  const verified={id:bug.id,round:last.round,code:last.code,build:last.build,testedAt:last.testedAt}
  if(!probe||Date.parse(probe.at)<Date.parse(last.testedAt))return {reason:'等待复测通过后的恢复探针',verified}
  const target=ctx.data.requirements.find(r=>r.id===incident.repair.req)
  if(target?.autonomy?.source||probe.fixed){
    const fixed=probe.fixed
    const release=fixed&&ctx.data.releases.find(r=>r.id===fixed.release&&r.requirements?.includes(fixed.req))
    const candidate=target?.autonomy?.candidates.at(-1)
    const delivered=release?.bugs?.find((b:Row)=>b.id===verified.id&&b.req===target?.id)?.fix
    // The probe may have been received before the maintenance worker woke
    // up. Recheck the original deployment and any subsequent rollback here.
    if(!target||!fixed||probe.kind!=='recovered'||fixed.original!==incident.eventId||target.id!==fixed.req||target.stage!=='已上线'||
       !release||target.release!==release.id||release.build!==fixed.build||candidate?.runId!==fixed.runId||candidate.build!==fixed.build||
       release.id===incident.release||fixed.build===incident.build||deploymentPending(candidate,incident.environment,fixed,probe.at)||
       Date.parse(probe.at)<Date.parse(release.time)||Date.parse(release.time)<Date.parse(last.testedAt)||
       !delivered?.pass||delivered.code!==verified.code||delivered.build!==verified.build||delivered.round!==verified.round||
       !candidate.sources?.some((s:Row)=>s.kind==='bug'&&s.id===verified.id&&s.code===verified.code&&s.round===verified.round&&s.build===verified.build))
      return {reason:'等待含本轮修复的正式发布及该版本的恢复探针',verified}
  }
  return {reason:'',verified}
}
