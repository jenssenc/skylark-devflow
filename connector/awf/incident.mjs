// Read the exact release from the local mirror. Nothing is checked out, built,
// installed or executed from that repository. Recovery depends on signed facts.
import {writeFile} from 'node:fs/promises'
import {z} from 'zod'
import {incidentChannel,note} from '../../server/automation/contract.ts'
import {diagnosticPolicy,incidentChanges} from './advisory.ts'
import {digest} from './files.ts'
import {advise} from './advisor.mjs'

if(process.channel)process.once('disconnect',()=>{
  try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}
})
process.umask(0o077)
const config=JSON.parse(process.env.AWF_INCIDENT)
const {source,profile,incident:policy}=config
const emit=e=>process.stdout.write(JSON.stringify(e)+'\n')
const id=z.string().trim().min(1).max(128)
const instant=z.iso.datetime({offset:true})
const reading=z.strictObject({eventId:id,evidence:id})
const commit=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const incidentSchema=z.object({req:id,release:id,deployment:id,eventId:id,code:commit,build:id,channel:incidentChannel.default('monitor'),
  occurrences:z.int().positive(),observed:instant,openedAt:instant.optional(),evidence:id.optional(),
  resolution:z.object({kind:z.enum(['recovered','false_alarm']),eventId:id,at:instant,evidence:z.string().trim().min(1).max(4000),
    fixed:z.object({req:id,release:id,version:id,runId:z.uuid(),build:id,deployment:id,original:id}).optional()}).optional(),
  investigation:z.object({at:instant,evidence:note,next:note,repairBasis:note.optional()}).optional(),
  verifiedRepair:z.object({id,round:z.int().positive(),code:commit,build:z.string().trim().min(1).max(256),testedAt:instant}).optional()})
const record={provider:'incident-reader',step:'maintain',started:new Date().toISOString()}
let category='approval'
async function diagnose(input){
  const {context,item}=input,{workflow:flow,scope,run}=context
  if(!policy.enabled||policy.project!==context.project.id||policy.agentId!==scope.actorId||!scope.capabilities.includes('maintain')||
    Date.parse(policy.expiresAt)<=Date.now()||flow.step!=='maintain'||flow.template?.kind!=='incident'||![1,2].includes(flow.template.version)||
    profile.steps.length!==1||profile.steps[0]!=='maintain'||profile.repository!==flow.repository||profile.environment!==flow.environment||
    flow.base!==profile.base||run.workId!==item.id||run.workRevision!==item.revision||run.kind!=='maintenance'||run.action!=='maintain')throw Error()
  const incident=incidentSchema.parse(flow.incident)
  const {code,build,eventId,req,release,deployment,occurrences,openedAt,observed,resolution,channel,investigation,verifiedRepair}=incident
  const fixed=resolution?.fixed
  if(fixed&&(resolution.kind!=='recovered'||fixed.original!==eventId||fixed.build===build||fixed.release===release))throw Error()
  if(verifiedRepair&&(!resolution||verifiedRepair.code===verifiedRepair.build||verifiedRepair.build===build||
    Date.parse(verifiedRepair.testedAt)>Date.parse(resolution.at)))throw Error()
  if(code===build||openedAt&&Date.parse(openedAt)>Date.parse(observed)||Date.parse(observed)>Date.now()+60000||resolution&&(Date.parse(resolution.at)!==Date.parse(observed)||
    resolution.eventId===eventId))throw Error()
  Object.assign(record,{id:run.id,workId:item.id,project:policy.project,template:flow.template,release,req,deployment,code,build,base:flow.base,
    eventId,channel,occurrences,openedAt,observed,contentId:context.contentId,round:input.round,previous:investigation?.at,
    ...(incident.evidence&&{alertDigest:digest(incident.evidence)}),
    ...(verifiedRepair&&{verifiedRepair}),...(resolution&&{probeDigest:digest(resolution.evidence)}),
    resolution:resolution?.eventId,...(fixed&&{fixed}),workspace:input.workspace,description:digest(JSON.stringify([item.title,item.desc]))})
  await writeFile('job.json',JSON.stringify(record),{flag:'wx',mode:0o600})
  category='environment'
  emit({type:'progress',progress:'只读核对原告警、部署和发布提交'})
  const start=performance.now()
  let paths=[]
  try{
    const {paths:visible,...proof}=await incidentChanges(source,flow.base,code)
    Object.assign(record,proof)
    paths=visible
  }finally{record.activeMs=Math.floor(performance.now()-start)}
  category='approval'
  if(!(Date.parse(policy.expiresAt)>Date.now()))throw Error()
  const revision={id:item.id,revision:item.revision}
  const origin={monitor:'监控告警',feedback:'用户反馈',ticket:'外部工单'}[channel]
  const basis='故障模板 v'+flow.template.version+' · 发布 '+release+' · 部署 '+deployment+' · 构建 '+build+' · '+origin+' '+eventId+' 共 '+occurrences+' 次。'+
    '已核对本机发布提交 '+code+'，相对基线有 '+record.commits+' 次提交、'+record.files+' 个文件变化。'
  if(resolution){
    const verify=verifiedRepair?'独立复测 '+verifiedRepair.id+' 第 '+verifiedRepair.round+' 轮，提交 '+verifiedRepair.code+
      '，构建 '+verifiedRepair.build+'，时间 '+verifiedRepair.testedAt+'。':''
    const probe=resolution.evidence.length<=128&&!/dfa_[a-z0-9_-]{20,}|Bearer |PRIVATE KEY|[\r\n]/i.test(resolution.evidence)?
      '恢复探针依据 '+resolution.evidence+'。':'恢复探针依据摘要 '+record.probeDigest+'。'
    const evidence=basis+verify+'来源已核实'+(resolution.kind==='recovered'?'恢复':'误报')+'，事件 '+resolution.eventId+'，时间 '+resolution.at+'。'+
      (fixed?'修复版本 '+fixed.version+'，发布 '+fixed.release+'，部署 '+fixed.deployment+'，运行构建 '+fixed.build+'。':'')+
      probe+(investigation?.repairBasis?'原调查提供的缺陷依据见 '+investigation.at+' 的调查记录。':'')
    return {type:'command',command:'maintenance.complete',payload:{...revision,evidence:note.parse(evidence)}}
  }
  if(policy.analysis){
    if(scope.maxCost!=null)throw Error()
    const advisor=await diagnosticPolicy(policy,[source,process.cwd()])
    // Older platforms can advance eventId without replacing the original
    // description. Only a single opening has an unambiguous fallback.
    const prefix=(channel==='monitor'?'':origin+' · ')+'运行版本 '+build+' · '
    const readingNow=reading.safeParse({eventId,evidence:incident.evidence??(occurrences===1&&item.desc?.startsWith(prefix)?
      item.desc.slice(prefix.length):undefined)})
    const observation=readingNow.success?readingNow.data:undefined
    const subject={title:item.title,description:item.desc,channel,release,deployment,code,build,eventId,occurrences,openedAt,observed,observation,
      changes:{count:record.files,paths}}
    let result
    try{result=await advise(advisor,'incident',policy.project,policy.agentId,subject,process.cwd(),[source])}
    catch(error){
      if(['interactive','startup','incomplete'].includes(error.blockReason))record.blockReason=error.blockReason
      throw error
    }finally{record.activeMs=Math.floor(performance.now()-start)}
    const summary=z.string().trim().min(1).max(1800)
    const {evidence,next,repairBasis:request,repairSource}=z.strictObject({evidence:summary,next:summary,
      repairBasis:note.optional().catch(undefined),repairSource:reading.optional().catch(undefined)}).parse(result.answer)
    if(Math.min(Date.parse(policy.expiresAt),Date.parse(advisor.expiresAt))<=Date.now())throw Error()
    // A valid investigation can stand on its own. A reference to another
    // signal, the version, a path or the recommendation alone cannot escalate.
    const repairBasis=request&&observation&&repairSource?.eventId===eventId&&repairSource.evidence===observation.evidence&&
      ![eventId,build,code,observation.evidence,next,...paths].includes(request)?request:undefined
    record.analysis={input:result.input,result:result.result,version:result.version,registration:policy.analysis.sha256,
      ...(repairBasis&&{repairBasisDigest:digest(repairBasis)})}
    const attribution=repairBasis?'已提供代码缺陷归因依据，待复核。':!observation||request?
      '本次告警与归因依据未核实，仅保留调查建议。':'尚无可核实的代码缺陷归因。'
    return {type:'command',command:'maintenance.investigate',payload:{...revision,evidence:note.parse(basis+attribution+'外部客户端分析（待复核） '+evidence),next,
      ...(repairBasis&&{repairBasis})}}
  }
  const evidence=basis+'最后观察时间 '+observed+'。仅核对本机版本，故障根因和恢复情况待核。'
  const next='由值班人核查'+(occurrences>1?'重复告警的共同触发条件和影响范围':'部署后的运行异常及影响范围')+'，等待受信来源提交通过探针的恢复或误报依据。'
  return {type:'command',command:'maintenance.investigate',payload:{...revision,evidence,next}}
}
let terminal
try{
  const chunks=[]
  for await(const chunk of process.stdin)chunks.push(chunk)
  terminal=await diagnose(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}catch{
  const reason={interactive:'故障分析客户端需要本机交互审批，已停止，未提交调查结果',
    startup:'故障分析客户端启动失败，请核对本机登记和登录状态',
    incomplete:'故障分析未返回完整结果，保留原作业等待核对'}[record.blockReason]
  terminal={type:'fail',retryable:false,category,reason:reason??(category==='environment'?'本机只读镜像未能核实当前发布提交和基线':'维护授权、告警或恢复依据不完整，已停止核对')}
}
await writeFile('evidence.json',JSON.stringify({...record,finished:new Date().toISOString(),outcome:terminal.command??terminal.type}),{flag:'wx',mode:0o600})
emit(terminal)
process.channel?.unref()
