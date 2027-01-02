import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { transaction, type Connection, type Database } from '../db.ts'
import { fail, type Context } from '../core.ts'
import { scope } from '../projects.ts'
import { actions,agentCommands,autonomousOrder,executionProfile,id,pickupProfile,PROFILE_FEATURES,runnerBlocks,type RunnerBlock,WORKFLOW_PROTOCOL } from './contract.ts'
import { activeAgent, activeRunCount, inScope, manager, policy, readySince, rights, type Candidate, type Row } from './queue.ts'
import { permits,policyForWork,versionOpen } from './limits.ts'
import { canAggregate, executionOrder, independent, orderReadiness, profileReason, runOccupancy, stepFor, workerOccupied, workerReason, workerUnresolved } from './autonomy.ts'
import {supportRecipient} from './coordination.ts'
import {replaceablePlanner} from './continuity.ts'
import { checkDeliveryTarget } from './delivery-authority.ts'
import { permitsDuty } from '../../src/roles.ts'
import {materialReadiness} from './material-readiness.ts'
import {templateAssessment} from './templates.ts'
import {templateKinds} from './contract.ts'
import {currentRunnerSql} from './presence.ts'

const update=z.strictObject({instance:z.uuid(),sequence:z.int().positive(),profile:executionProfile,
  status:z.enum(['ready','busy','blocked','stopped']),ack:z.int().nonnegative().optional(),
  preflightUntil:z.iso.datetime({offset:true}).optional(),blockReason:z.enum(Object.keys(runnerBlocks) as RunnerBlock[]).optional()})

const draft=z.strictObject({id:id.optional(),version:id,ends:z.array(id).max(64),
  uploads:z.array(z.string().max(2048)).max(96).optional(),target:autonomousOrder.omit({budget:true}),metered:z.boolean()})
const readinessInput=z.union([draft,z.strictObject({orderId:id})])

// A stopped instance supersedes older advertisements for the same worker.
type Instances=Awaited<ReturnType<typeof runnerList>>
export function currentRunners(instances:Instances){
  const newest=new Set<string>()
  return instances.filter(i=>{
    const key=i.agentId+'/'+i.worker
    if(newest.has(key))return false
    newest.add(key)
    return true
  })
}
export function liveRunners(instances:Instances){
  return currentRunners(instances).filter(i=>i.status==='ready'||i.status==='busy')
}

// Support selection before the PM has filled in every field. A worker's
// labels are exact suggestions only. Never infer an alias or change a grant.
export function registeredEnds(ctx:Context,instances:Instances,input?:Pick<z.infer<typeof draft>,'id'|'version'|'target'>&{base?:string}){
  const req={id:input?.id,version:input?.version,autonomy:input?.target}
  const limits=policyForWork(ctx,policy(ctx))({kind:'requirement',item:req,req})
  if(limits.mode!=='auto'||limits.paused||!limits.capabilities.includes('develop')||
    input&&(!versionOpen(ctx,input.version)||limits.versions.length&&!limits.versions.includes(input.version)))return []
  const order=input&&{...input.target,base:input.base??input.target.source?.base}
  const ends=new Set<string>()
  for(const {agentId,profile} of liveRunners(instances)){
    if(!permits(limits,agentId,'develop')||!activeAgent(ctx,agentId)?.capabilities.includes('develop')||
      !profile.steps.includes('develop')||order&&profileReason(ctx,order,profile,'develop',[]))continue
    for(const end of profile.ends)if(!limits.ends.length||limits.ends.includes(end))ends.add(end)
  }
  return [...ends].sort()
}

// Do not create a draft, allocate a number or reserve a lease. The first
// worker pins a local base, so every advertised path must fit one base.
function orderPreview(ctx:Context,input:z.infer<typeof draft>,instances:Awaited<ReturnType<typeof runnerList>>,documents:string[]=[]){
  const saved=input.id?ctx.data.requirements.find(r=>r.id===input.id):undefined
  if(input.id&&(!saved||saved.version||saved.tasks?.length||saved.state!=='待评估'))return '需求已变化，请重新核对首次排期。'
  if(!(saved?.ends??input.ends).length)return '请先选择涉及端。'
  return executionPath(ctx,{...input,ends:saved?.ends??input.ends},instances,documents)
}

// The preview, intake receipt and automatic first pick must agree on which
// combinations can reach an independent review without changing base.
function deliveryPaths(ctx:Context,input:z.infer<typeof draft>,instances:Instances,documents:string[],budgetUnit?:string,capacity=''){
  const {ends}=input
  const req={id:input.id,version:input.version,ends,autonomy:input.target}
  const w={kind:'requirement' as const,item:req,req}
  const limits=policyForWork(ctx,policy(ctx))(w,input.target.environment)
  if(!versionOpen(ctx,input.version)||limits.paused||limits.mode!=='auto'||!inScope(w,limits))return '版本或涉及端未开放自主执行。'
  if(limits.maxCost===0)return '单轮费用上限为零，当前只能排队。'
  const {missing}=orderReadiness(ctx,req)
  const grantsNeeded=missing.length?'尚缺'+missing.map(role=>({develop:'开发',verify:'测试',plan:'协调'})[role]).join('、')+'授权。':''
  const unit=budgetUnit??(limits.maxCost!=null||input.metered?limits.costUnit:undefined)
  const order={...input.target,base:input.target.source?.base}
  const live=liveRunners(instances)
  const grants=new Map(ctx.data.agents.map(a=>[a.id,activeAgent(ctx,a.id)]))
  const needed=[
    ...(ends.length>1?[{step:'plan',label:'多端拆分',ends}]:[]),
    ...ends.map(end=>({step:'develop',label:'「'+end+'」开发',ends:[end]})),
    ...ends.map(end=>({step:'verify',label:'「'+end+'」独立复验',ends:[end]})),
    {step:'integrate',label:'组合构建',ends},{step:'review',label:'独立回归',ends},
  ]
  type Runner=typeof live[number]
  const distinct=(a:Runner,b:Runner)=>a.agentId!==b.agentId&&a.worker!==b.worker
  function match(entry:typeof needed[number]){
    const {step}=entry
    const role=step==='develop'?'develop':step==='verify'||step==='review'?'verify':'plan'
    const allowed=(id:string)=>permits(limits,id,role)&&grants.get(id)?.capabilities.includes(role)
    const pool=live.filter(i=>allowed(i.agentId)&&i.profile.steps.includes(step))
    const mismatch=(i:Runner)=>{
      const missing=documents.filter(format=>!i.profile.documents?.includes(format))
      return profileReason(ctx,order,i.profile,step,entry.ends,unit)||(missing.length?'未确认可读取 '+missing.join('、').toUpperCase():'')
    }
    const reasons=pool.map(mismatch)
    const checks=!pool.length?instances.flatMap(i=>i.status==='blocked'&&i.blockReason&&allowed(i.agentId)&&!mismatch(i)?[runnerBlocks[i.blockReason]]:[]):[]
    return {...entry,role,pool:pool.filter((_,index)=>!reasons[index]),
      reason:missing.includes(role)?'':!pool.length?[...new Set(checks)].join('、')||'没有就绪的执行端':[...new Set(reasons.filter(Boolean))].join('、')}
  }
  const steps=needed.map(match)
  // A missing later role does not prevent an earlier step. Count sibling
  // work only on a base where the planner can actually create that split.
  const blocked=(i:number,reason:string)=>{
    const {step,label}=steps[i]
    let reach=''
    if(step==='develop'&&ends.length>1){
      const planned=new Set(steps[0].pool.map(p=>p.profile.base))
      const others=steps.some(s=>s!==steps[i]&&s.step==='develop'&&s.pool.some(p=>planned.has(p.profile.base)))
      reach='可先拆分，'+(others?'其他匹配的方向可按依赖推进。':'')
    }else if(step==='develop'&&match({step:'plan',label:'拆分',ends}).pool.length)reach='可先拆分，'
    else if(step==='verify')reach='可先开发，'
    else if(step==='integrate')reach='可先开发并分项复验，'
    else if(step==='review')reach='可推进到组合构建，'
    const start=capacity?capacity+(reach?'有空位后'+reach:''):reach||'提交后先排队，'
    return start+'等待'+label+'。'+(reason?reason+'。':'')+grantsNeeded
  }
  // Independent review cannot be the same worker or principal as an
  // implementation or integration. A preflight never promises a specific slot.
  let bases=new Set<string>(steps[0].pool.map(p=>p.profile.base))
  for(const [i,s] of steps.entries()){
    if(!s.pool.length)return blocked(i,s.reason)
    bases=new Set(s.pool.map(p=>p.profile.base).filter(b=>bases.has(b)))
    if(!bases.size)return blocked(i,'各步骤的仓库基线不同')
    if(s.step==='verify'){
      const developers=steps.find(d=>d.step==='develop'&&d.ends[0]===s.ends[0])!.pool
      bases=new Set(s.pool.filter(q=>bases.has(q.profile.base)&&developers.some(p=>
        p.profile.base===q.profile.base&&distinct(p,q))).map(q=>q.profile.base))
      if(!bases.size)return blocked(i,'还需与开发分开的独立测试端')
    }
  }
  const verify=new Map(steps.filter(s=>s.step==='verify').map(s=>[s.ends[0],s.pool]))
  const authors=steps.filter(s=>s.role!=='verify').map(s=>s.role!=='develop'?s.pool:
    s.pool.filter(p=>verify.get(s.ends[0])?.some(q=>q.profile.base===p.profile.base&&distinct(p,q))))
  const reviewers=steps.at(-1)!.pool.filter(qa=>bases.has(qa.profile.base)&&authors.every(pool=>
    pool.some(p=>p.profile.base===qa.profile.base&&distinct(p,qa))))
  if(!reviewers.length)return blocked(steps.length-1,'还需与研发和集成分开的独立测试端')
  return {reviewers,authors,live,verify,limits,grants,distinct,order,unit}
}

// Giving technical advice also consumes independence for the final review.
// Check the full order, including scope, instead of counting verify grants.
export function availableReviewers(ctx:Context,req:Row,peers:Instances){
  const parent={kind:'requirement' as const,item:req,req},a=executionOrder(ctx,req)
  const rules=policyForWork(ctx,policy(ctx))(parent)
  if(!a?.base||rules.mode!=='auto'||rules.paused||rules.maxCost===0||!inScope(parent,rules))return []
  const unit=a.budget?.unit??(rules.maxCost!=null?rules.costUnit:undefined)
  if(a.budget&&rules.maxCost!=null&&unit!==rules.costUnit)return []
  return peers.filter(i=>{
    if(profileReason(ctx,a,i.profile,'review',req.ends,unit)||!permits(rules,i.agentId,'verify')||
      a.documents?.some((f:string)=>!i.profile.documents?.includes(f)))return false
    const agent=activeAgent(ctx,i.agentId)
    return agent?.capabilities.includes('verify')&&canAggregate(ctx,req,'verify',i.agentId)&&
      independent(ctx,req,i.profile,undefined,parent,true,agent)
  })
}

// Independence follows both the principal and the worker, even when two
// grants use one executor. Never redirect an assignment or a retry.
function preserveVerifier(ctx:Context,c:Candidate,live:Instances,worker:string){
  const {req,item,kind,action,rules,last}=c
  if(!req?.autonomy?.base)return ''
  const independentOfPick=(i:Instances[number])=>i.agentId!==ctx.actor.id&&i.worker!==worker
  if(!live.some(i=>!independentOfPick(i)&&i.profile.steps.some((s:string)=>s==='verify'||s==='review')))return ''
  const planning=kind==='requirement'&&action==='plan'
  if(planning){
    // A supplemental plan is authorship too. A replacement may compete
    // only after the original planner has actually lost its priority.
    if(last&&last.state!=='已完成')return ''
    if(stepFor(ctx,c)==='plan'&&req.owner&&!replaceablePlanner(ctx,c))return ''
  }else if(last||item.state!=='待领取'||item.owner||item.assignedTo||item.claimedAt||
    !(kind==='task'&&action==='develop'||kind==='bug'&&action==='fix')||kind==='task'&&supportRecipient(req,item)===ctx.actor.id)return ''
  const order=executionOrder(ctx,req)
  const peers=live.filter(i=>i.profile.base===order.base&&i.profile.repository===order.repository&&
    i.profile.environment===order.environment&&(!order.documents||order.documents.every((f:string)=>i.profile.documents?.includes(f))))
  const pools=[{step:'review',eligible:availableReviewers(ctx,req,peers)}]
  if(!planning){
    const unit=order.budget?.unit??(rules.maxCost!=null?rules.costUnit:undefined)
    const eligible=peers.filter(i=>{
      if(profileReason(ctx,order,i.profile,'verify',c.task?[c.task.end]:req.ends,unit)||!permits(rules,i.agentId,'verify'))return false
      const agent=activeAgent(ctx,i.agentId)
      return agent?.capabilities.includes('verify')&&independent(ctx,req,i.profile,undefined,c,false,agent)
    })
    pools.push({step:'verify',eligible})
  }
  const needed=pools.filter(p=>p.eligible.length&&!p.eligible.some(independentOfPick))
  if(!needed.length)return ''
  const available=peers.some(i=>{
    if(!permits(rules,i.agentId,action))return false
    // A developer's other worker can be safe if only the machine overlaps.
    // The alternative must leave someone independent in every existing pool.
    if(pools.some(p=>p.eligible.length&&!p.eligible.some(q=>q.agentId!==i.agentId&&q.worker!==i.worker)))return false
    const agent=activeAgent(ctx,i.agentId)
    if(!agent?.capabilities.includes(action)||planning&&!canAggregate(ctx,req,'plan',i.agentId))return false
    const reason=workerReason(ctx,c,{profile:i.profile},agent)
    if(i.status==='ready')return !reason
    // The same developer may need to do two sibling tasks sequentially.
    // Do not count a generic busy heartbeat or an expired lease as a fallback.
    return reason===workerOccupied&&ctx.data.runs.some(r=>r.orderId===req.id&&r.agentId===i.agentId&&
      r.worker===i.worker&&r.state==='运行中'&&Date.parse(r.expiresAt)>Date.parse(ctx.now))
  })
  return available?'优先由同一需求的其他执行端接手，保留独立'+(needed.some(p=>p.step==='review')?'回归':'复验')+'资格':''
}

// The preference ends at the stall threshold. An explicit invitation or
// by-ID claim follows the original rules without using this projection.
export function pickupPreference(ctx:Context,instances:Instances):NonNullable<Context['pickupWait']>{
  const live=liveRunners(instances)
  return (c,worker,base)=>{
    const {req,action,rules}=c,a=req?.autonomy
    if(!a||!req||!live.some(i=>i.agentId===ctx.actor.id&&i.worker===worker&&i.profile.base===base))return ''
    const since=Date.parse(readySince(c,action)??a.approvedAt)
    if(!(Date.parse(ctx.now)-since<(rules.orderLimits?.stallMinutes??rules.maxMinutes)*60000))return ''
    if(req.tasks.length)return preserveVerifier(ctx,c,live,worker)
    if(c.kind!=='requirement'||c.last||req.owner||req.stage!=='待领取')return ''
    const set=deliveryPaths(ctx,{id:req.id,version:req.version,ends:req.ends,target:a,metered:!!a.budget},live,a.documents??[],a.budget?.unit)
    if(typeof set==='string')return ''
    const {authors,reviewers,distinct}=set
    const viable=authors[0].filter(i=>reviewers.some(q=>q.profile.base===i.profile.base&&distinct(i,q)))
    if(!viable.some(i=>i.status==='ready'))return ''
    if(action==='plan'&&req.ends.length===1){
      if(reviewers.some(q=>q.profile.base===base&&q.agentId!==ctx.actor.id&&q.worker!==worker))return ''
    }else if(viable.some(i=>i.agentId===ctx.actor.id&&i.worker===worker&&i.profile.base===base))return ''
    return '优先由能在同一基线上完成开发、集成和独立复验的执行端领取'
  }
}

export function executionPath(ctx:Context,input:z.infer<typeof draft>,instances:Instances,documents:string[]=[],budgetUnit?:string){
  const capacity=activeRunCount(ctx)>=policy(ctx).maxConcurrent?'项目执行槽位已满，提交后先排队。':''
  const set=deliveryPaths(ctx,input,instances,documents,budgetUnit,capacity)
  if(typeof set==='string')return set
  const {reviewers,authors,live,verify,limits,grants,distinct,order,unit}=set
  type Runner=typeof live[number]
  const {ends}=input
  // Evaluate fallback paths on one viable base. A second repository checkout
  // or the final reviewer cannot stand in for a missing repair worker.
  const plans=reviewers.map(qa=>{
    const base=qa.profile.base
    const matches=(i:Runner,step:string,ends:string[])=>i.profile.base===base&&
      documents.every(format=>i.profile.documents?.includes(format))&&!profileReason(ctx,order,i.profile,step,ends,unit)
    const allowed=(i:Runner,role:'develop'|'fix'|'report')=>permits(limits,i.agentId,role)&&grants.get(i.agentId)?.capabilities.includes(role)
    const needsRepair=ends.filter(end=>!live.some(i=>allowed(i,'fix')&&distinct(i,qa)&&matches(i,'fix',[end])&&
      verify.get(end)?.some(t=>t.profile.base===base&&distinct(i,t))))
    const developers=authors.slice(ends.length>1?1:0,-1).map(pool=>pool.filter(i=>i.profile.base===base&&distinct(i,qa)))
    const report=ends.every((end,k)=>verify.get(end)?.some(i=>i.profile.base===base&&allowed(i,'report')&&
      developers[k].some(dev=>distinct(i,dev))))
    const helpers=new Set(live.filter(i=>allowed(i,'develop')&&distinct(i,qa)&&matches(i,'assist',[])).map(i=>i.agentId))
    const missingHelp=ends.length<2?[]:ends.filter((_,index)=>!developers[index].some(dev=>helpers.has(dev.agentId)&&
      developers.some((other,k)=>k!==index&&other.some(peer=>peer.agentId!==dev.agentId))))
    const busy=!authors[0].some(i=>i.profile.base===base&&distinct(i,qa)&&i.status==='ready')
    return [capacity||(busy?'首步执行端正忙，提交后先排队。':''),needsRepair.length?needsRepair.join('、')+'缺少可独立复测的修复端。':'',
      missingHelp.length?missingHelp.join('、')+'暂不能跨端接办代码协助。':'',report?'':'部分测试端不可单独登记缺陷，可退回原任务。'].filter(Boolean)
  })
  return '已找到同一基线的拆分或开发、验证和集成端。'+plans.sort((a,b)=>a.length-b.length)[0].join('')+'领取时重新核对授权与空闲情况。'
}

// Inspect the latest registration before matching the profile. An older
// ready row must never stand in for a stopped or reconfigured instance.
async function registration(conn:Connection,ctx:Context,profile:z.infer<typeof executionProfile>,lock:boolean){
  const {agent}=rights(ctx)
  const key=[ctx.projectId,agent.id]
  if(lock)await conn.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',key)
  const {rows:[latest]}=await conn.query(
    'SELECT instance,status,profile=$4::jsonb AS matches,block_reason,preflight_until,preflight_until<=clock_timestamp() AS expired, '+
    "checked_at>clock_timestamp()-interval '120 seconds' AS recent "+currentRunnerSql+
    'AND principal_id=$2 AND worker=$3 ORDER BY checked_at DESC,instance DESC LIMIT 1',
    [...key,profile.worker,profile])
  return latest
}

function timedRunner(row:Row|undefined){
  return row?.recent&&row.status!=='stopped'&&(row.preflight_until||row.block_reason)
}

// A matching profile alone cannot identify a live instance. The read and
// the locked claim use the same comparison without revealing its successor.
function replaced(row:Row|undefined,instance:string){
  return row?.instance!==instance.toLowerCase()||row.status==='stopped'||!row.matches
}
const replacedReason='执行端已停止或更换，请核对原作业'

// Inspection is read-only. It tells an operator what a new check would need
// to fix without reserving a slot or disclosing the actual instance id.
export async function inspectionWait(conn:Connection,ctx:Context,payload:Row):Promise<NonNullable<Context['inspection']>>{
  const {profile,instance}=agentCommands['automation.inspect'].parse(payload)
  const row=await registration(conn,ctx,profile,false)
  if(instance){
    if(replaced(row,instance))return {code:'RUNNER_REPLACED',reason:replacedReason}
    if(!row.recent)return {code:'RUNNER_NOT_READY',reason:'请先重新核对当前实例的就绪状态'}
  }else if(!timedRunner(row))return {reason:''}
  // Legacy daemons inspect their profile before attaching the registered
  // instance at claim time. Preserve that match and disclose the requirement.
  const reason=row.block_reason?runnerBlocks[row.block_reason as RunnerBlock]:
    row.status==='busy'?workerOccupied:row.expired?runnerBlocks.expired:
    row.status!=='ready'||!row.matches?'请先按当前执行档案重新登记就绪状态':''
  return {reason,...(!instance?{instanceRequired:true}:reason?{code:'RUNNER_NOT_READY'}:{})}
}

// A replacement may register between two heartbeats. Serialize both direct
// and automatic claims with registration, after replaying old receipts.
export async function checkClaimInstance(conn:Connection,ctx:Context,type:'automation.next'|'automation.claim',payload:Row){
  const {instance,profile}=agentCommands[type].parse(payload)
  if(!profile)fail(400,'实例取活须同时提供原执行档案','INVALID_ARGUMENT')
  const latest=await registration(conn,ctx,profile,true)
  // A legacy one-shot pick still works when no current timed registration
  // owns this name. Omitting the instance must not bypass a negotiated TTL.
  if(!instance){
    if(timedRunner(latest))
      fail(409,'请由已登记的执行端携带当前实例号取活','RUNNER_NOT_READY')
    return latest?.recent&&latest.status==='ready'&&latest.matches?latest.instance as string:undefined
  }
  if(replaced(latest,instance))fail(409,replacedReason,'RUNNER_REPLACED')
  if(!latest.recent||latest.expired||latest.status!=='ready')fail(409,'请先重新核对当前实例的就绪状态','RUNNER_NOT_READY')
  return latest.instance as string
}

// The actor lock serializes this client's receipts without locking the business
// project. A later instance cannot acknowledge its predecessor's unseen work.
export function registerRunners(api:FastifyInstance,db:Database,sourceFile?:string){
  api.get('/api/projects/:id/automation/templates',req=>transaction(db,async conn=>{
    const input=z.strictObject({kind:z.enum(templateKinds),version:z.coerce.number().int().positive().optional(),runId:z.uuid().optional()}).parse(req.query)
    const {ctx}=await scope(conn,req,false,db)
    return templateAssessment(ctx,input.kind,input.version,input.runId)
  }))
  api.post('/api/projects/:id/automation/readiness',req=>transaction(db,async conn=>{
    const input=readinessInput.parse(req.body)
    const {ctx}=await scope(conn,req,false,db)
    if(!manager(ctx)||!permitsDuty(ctx.actor,'plan','pm')||('orderId' in input||!input.id)&&!permitsDuty(ctx.actor,'request','pm'))
      fail(403,'仅获权的产品负责人可核对自主排期条件','FORBIDDEN')
    // Editing an order is not a second intake. Only offer registered names
    // for its actual environment, branch baseline and current delegated scope.
    if('orderId' in input){
      const order=ctx.data.requirements.find(r=>r.id===input.orderId)
      if(!order?.autonomy||order.stage==='已上线')fail(409,'请重新核对自主执行需求','INVALID_STATE')
      const ends=registeredEnds(ctx,await runnerList(conn,ctx),{id:order.id,version:order.version,target:order.autonomy,base:order.autonomy.base})
      return {detail:ends.length?'已核对当前开发端登记的方向':'暂未找到匹配的开发端',registeredEnds:ends}
    }
    await checkDeliveryTarget(ctx,sourceFile,input.target)
    const materials=await materialReadiness(conn,ctx,input.id,input.uploads)
    const instances=await runnerList(conn,ctx)
    const forecast=orderPreview(ctx,input,instances,materials?.documents)
    return {detail:materials?.warnings.length?'需先补齐材料。按当前执行端估计，'+forecast:forecast,
      materials,registeredEnds:registeredEnds(ctx,instances,input)}
  }))
  api.get('/api/projects/:id/automation/contract',req=>transaction(db,async conn=>{
    const {ctx,revision}=await scope(conn,req,'tools')
    const {capabilities,rules,agent}=rights(ctx)
    const enabled=!rules.paused&&rules.mode!=='manual'
    const readable=actions.filter(a=>capabilities.includes(a))
    const scoped=enabled?readable:[]
    const automatic=rules.mode==='auto'&&!!scoped.length
    const acceptDispatch=enabled&&rules.mode==='auto'&&capabilities.includes('accept')
    return {protocol:WORKFLOW_PROTOCOL,project:ctx.projectId,principal:ctx.actor.id,revision,
      ...(agent.mcpResource&&{mcpResource:agent.mcpResource}),
      mode:rules.mode,paused:rules.paused,capabilities,actions:scoped,
      discovery:'tools/list',receipt:'get_operation_result',idempotency:['project','principal','operationId','command','payload'],
      features:{inspect:!!readable.length,planAdjustment:automatic&&scoped.includes('plan'),newAssistance:automatic&&scoped.includes('develop'),
        ...PROFILE_FEATURES,documentFormats:automatic?['pdf','doc','docx','xlsx','pptx']:[],materialReceipt:automatic,
        productContext:enabled&&rules.mode==='auto'&&capabilities.some(c=>c==='request'||c==='schedule'),
        productGuard:enabled&&rules.mode==='auto'&&capabilities.some(c=>c==='request'||c==='schedule'),
        reservationPreview:automatic&&(scoped.includes('plan')||scoped.includes('maintain')),
        recoverRejection:automatic&&scoped.includes('verify')&&capabilities.includes('report'),
        ready:'sse',fallback:'poll',receiptLookup:true,profile:automatic,
        transientFailure:automatic,automatic,dispatch:automatic||acceptDispatch,acceptDispatch,dispatchHeartbeat:automatic},
      results:{receipt:{required:['revision','result']},claim:{required:['run','lease','item','context'],emptyNext:null,emptyReceipt:false,emptyReceiptOption:'keepEmptyReceipt'},
        execution:{required:['id','revision','kind','action','workId','round','state']},
        ...((automatic||acceptDispatch)&&{dispatch:{tool:'wait_for_dispatch',target:'dispatch',reservation:false,maxWaitSeconds:900,
          ...(automatic&&{claim:'claim_next'}),...(acceptDispatch&&{accept:'accept_requirement',dispatched:true})}}),
        inspection:{required:['items','nextCursor','revision'],reservation:false,
          optional:['instanceRequired','code','reason'],instanceErrors:['RUNNER_REPLACED','RUNNER_NOT_READY']},failure:{required:['code','error']}},
      fallback:{missingSubscription:'poll_authorized_queue',missingProfile:'ordinary_tasks_only',unknownWrite:'reject',unknownReceipt:'reconcile'},
      recovery:{IDEMPOTENCY_CONFLICT:'reconcile',OPERATION_EXISTS:'lookup',DISPATCH_STALE:'refresh',DISPATCH_PAUSED:'stop',RUNNER_STALE:'register',RUNNER_REPLACED:'stop',RUNNER_NOT_READY:'refresh',RUNNER_CURSOR:'resync',RECEIPT_EXPIRED:'stop',
        ASSISTANCE_RESTRICTED:'stop_and_reconcile',VERIFICATION_BLOCKED:'stop_and_reconcile',MATERIAL_MISSING:'read_materials',
        EVIDENCE_UNKNOWN:'lookup_event',AUTOMATION_CONFLICT:'refresh',OUTCOME_UNKNOWN:'lookup',LEASE_ENDED:'reconcile',STALE_CONTEXT:'refresh',FORBIDDEN:'stop',WORKFLOW_PROTOCOL:'negotiate'}}
  }))
  api.post('/api/projects/:id/automation/runner',req=>transaction(db,async conn=>{
    const body=update.parse(req.body)
    const {ctx,revision}=await scope(conn,req,'heartbeat')
    const {capabilities,rules}=rights(ctx)
    const {profile,instance,sequence,ack}=body
    if(body.blockReason&&body.status!=='blocked'||body.preflightUntil&&body.status!=='ready')
      fail(400,'仅就绪登记可提交体检有效期，仅阻塞登记可说明原因','INVALID_ARGUMENT')
    const until=body.preflightUntil?new Date(body.preflightUntil):null
    const reason=body.blockReason??null
    if(profile.hosted&&profile.hosted.project!==ctx.projectId)fail(403,'托管仓登记不属于本项目','FORBIDDEN')
    const key=[ctx.projectId,ctx.actor.id,instance]
    const enabled=!rules.paused&&rules.mode==='auto'&&!!pickupProfile(profile,capabilities)
    const status=enabled||body.status==='stopped'?body.status:'blocked'
    // The principal lock taken in scope serializes registration and shutdown.
    // Never let a late heartbeat or stop change which instance owns this name.
    const {rows:[prior]}=await conn.query(
      'SELECT status,sequence,offered,preflight_until,block_reason,profile=$4::jsonb AS matches,instance=('+
      'SELECT instance '+currentRunnerSql+'AND principal_id=$2 AND worker=r.worker '+
      'ORDER BY checked_at DESC,instance DESC LIMIT 1) AS latest '+
      'FROM df_agent_runner r WHERE project_id=$1 AND principal_id=$2 AND instance=$3',
      [...key,profile])
    if(prior?(!prior.latest||prior.status==='stopped'&&body.status!=='stopped'):body.status==='stopped')
      fail(409,'执行端实例已停止或已被取代，请停止旧实例并核对原作业','RUNNER_REPLACED')
    if(prior&&(!prior.matches||Number(prior.sequence)>sequence))fail(409,'执行端实例已变化，请重新预检','RUNNER_STALE')
    if(prior&&sequence===Number(prior.sequence)&&(prior.status!==status||prior.block_reason!==reason||
      body.status==='ready'&&prior.preflight_until?.getTime()!==until?.getTime()))fail(409,'同一实例序号已有其他状态','RUNNER_STALE')
    if(body.status==='ready'&&(prior?.preflight_until||prior?.block_reason||until)&&(!until||until.getTime()<=Date.now()))
      fail(409,'体检缺失或已过期，请在执行机重新检查','RUNNER_NOT_READY')
    if(ack!==undefined&&(!prior||ack>Number(prior.offered)||ack>revision))fail(409,'请从已读取的进度继续','RUNNER_CURSOR')
    if(!prior){
      await conn.query("DELETE FROM df_agent_runner WHERE project_id=$1 AND principal_id=$2 AND checked_at<now()-interval '7 days'",key.slice(0,2))
    }
    await conn.query(
      'INSERT INTO df_agent_runner(project_id,principal_id,instance,worker,profile,status,sequence,offered,preflight_until,block_reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) '+
      'ON CONFLICT(project_id,principal_id,instance) DO UPDATE SET checked_at=clock_timestamp(),status=excluded.status,sequence=excluded.sequence,offered=excluded.offered, '+
      'preflight_until=COALESCE(excluded.preflight_until,df_agent_runner.preflight_until),block_reason=excluded.block_reason '+
      'WHERE excluded.sequence>df_agent_runner.sequence',
      [...key,profile.worker,profile,status,sequence,revision,until,reason])
    const cursorKey=[ctx.projectId,ctx.actor.id,profile.worker]
    if(ack!==undefined&&enabled&&status==='ready'&&sequence>Number(prior.sequence))await conn.query(
      'INSERT INTO df_runner_cursor(project_id,principal_id,worker,revision) VALUES($1,$2,$3,$4) '+
      'ON CONFLICT(project_id,principal_id,worker) DO UPDATE SET revision=excluded.revision,checked_at=clock_timestamp() '+
      'WHERE excluded.revision>df_runner_cursor.revision',[...cursorKey,ack])
    const {rows:[checkpoint]}=await conn.query(
      'SELECT COALESCE((SELECT revision FROM df_runner_cursor JOIN df_member USING(project_id,principal_id) '+
      'WHERE project_id=$1 AND principal_id=$2 AND worker=$3 AND revision>=receipt_floor),0) AS cursor, '+
      '(SELECT min(revision) FROM df_work_outbox WHERE project_id=$1) AS oldest, '+
      '(SELECT max(revision) FROM df_work_outbox WHERE project_id=$1 AND revision<=$4) AS latest',
      [...cursorKey,revision])
    const cursor=Number(checkpoint.cursor)
    // Cursor replay is a coalesced invitation to read the current authorized
    // queue. Historical IDs and descriptions never cross this endpoint.
    // A replay did not record a new offer. Never acknowledge work beyond
    // the revision actually offered to this exact instance and sequence.
    const offered=prior&&sequence===Number(prior.sequence)?Number(prior.offered):revision
    return {instance,bindClaims:true,revision:offered,cursor,enabled,changed:enabled&&Number(checkpoint.latest)>cursor,
      resync:!prior||!cursor||cursor<Number(checkpoint.oldest)||cursor>revision}
  }))
  api.get('/api/projects/:id/automation/runners',req=>transaction(db,async conn=>{
    const {ctx}=await scope(conn,req,false,db)
    if(ctx.actor.kind!=='human'||!manager(ctx))fail(403,'仅自动化管理者可核对项目执行端','FORBIDDEN')
    return {items:currentRunners(await runnerList(conn,ctx))}
  }))
}

// Use the same short-lived snapshot for the queue, escalation, and acknowledgement.
// Never copy machine profiles into a project write or a delivery payload.
export async function loadRunnerStatus(conn:Pick<Connection,'query'>,ctx:Context){
  const instances=currentRunners(await runnerList(conn,ctx))
  if(instances.length||ctx.data.requirements.some(r=>r.autonomy))ctx.runnerInstances=instances
  return instances
}

export async function runnerList(conn:Pick<Connection,'query'>,ctx:Context){
  // Limit after grouping. Restarting a single worker must not crowd other
  // active workers out of the readiness check or revive a stopped instance.
  const {rows}=await conn.query(
    'SELECT r.principal_id,r.instance,r.worker,r.status,r.profile,r.checked_at,c.revision AS cursor, '+
    'r.preflight_until,r.block_reason,r.preflight_until<=clock_timestamp() AS expired, '+
    "r.checked_at>clock_timestamp()-interval '120 seconds' AS recent FROM ("+
    'SELECT DISTINCT ON (principal_id,worker) project_id,principal_id,instance,worker,status,profile,checked_at,preflight_until,block_reason, '+
    'receipt_floor '+currentRunnerSql+'ORDER BY principal_id,worker,checked_at DESC,instance DESC) r '+
    'LEFT JOIN df_runner_cursor c ON (c.project_id,c.principal_id,c.worker)=(r.project_id,r.principal_id,r.worker) '+
    'AND c.revision>=r.receipt_floor ORDER BY r.checked_at DESC,r.instance DESC LIMIT 256',[ctx.projectId])
  // A new heartbeat under the same worker name cannot clear a previous job,
  // even if a replacement principal has already registered on the machine.
  const working=new Set<string>(),unresolved=new Set<string>(),time=Date.parse(ctx.now)
  for(const r of ctx.data.runs){
    if(!r.worker)continue
    const reason=runOccupancy(r,time)
    if(reason)(reason===workerUnresolved?unresolved:working).add(r.worker)
  }
  return rows.flatMap(row=>{
    const agent=activeAgent(ctx,row.principal_id)
    if(!agent)return []
    // A busy job keeps its lease. Expiry only withdraws the next offer.
    const pending=unresolved.has(row.worker)
    const status=!row.recent?'expired':row.status==='stopped'?'stopped':pending?'blocked':row.status!=='ready'?row.status:
      working.has(row.worker)?'busy':row.expired?'blocked':'ready'
    const blockReason:RunnerBlock|undefined=status==='blocked'?(pending?'reconcile':row.block_reason??(row.expired?'expired':undefined)):undefined
    const preflightUntil:string|undefined=row.preflight_until?.toISOString()
    return [{id:row.instance,agentId:agent.id,worker:row.worker,status,blockReason,preflightUntil,
      profile:row.profile,checkedAt:row.checked_at,cursor:row.cursor===null?null:Number(row.cursor)}]
  })
}
