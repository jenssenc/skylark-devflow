import {recordWorkEstimate} from './optional-hours.ts'
import {builtIns,builtInSelection,extraRolesSql,hydrateRoles,matchesRoles,memberRole,saveExtras,setRoles} from './member-roles.ts'
import {customRole,permitted,permitsDuty,type RoleGrant} from '../src/roles.ts'
import {z} from 'zod'
import {authorize,forCommand,delegatableCapabilities,isAutomationManager} from './permissions.ts'
import {saveProjectRadii} from './appearance.ts'
import {sealReceipt,openReceipt} from './receipts.ts'
import {agentDigest,digest,session,secret,display,password,username,hashPassword} from './identity.ts'
import {remoteMcpResource} from '../src/mcpResource.ts'
import {type Actor,type Context,type ProjectData,uid,fail,emptyData} from './core.ts'
import {projectRead,projectStamp,readConnection,transaction,type Database,type Connection} from './db.ts'
import * as automation from './automation/index.ts'
import {pick} from './automation/view.ts'
import {agentCommands,briefHttpQuery} from './automation/contract.ts'
import {projectBrief,validateRiskProposal,usesRiskId} from './automation/brief.ts'
import {canWaitForMaterials,materialReadiness,recordMaterialReceipt} from './automation/material-readiness.ts'
import {restoreIdentities} from './automation/operation-identity.ts'
import {applyPresence,currentRunnerSql,presenceSql} from './automation/presence.ts'
import {availableReviewers,checkClaimInstance,inspectionWait,loadRunnerStatus,executionPath,liveRunners,registeredEnds,runnerList,pickupPreference} from './automation/runners.ts'
import {profileReason} from './automation/autonomy.ts'
import {recordReady} from './automation/insights.ts'
import {observeQueue,renewalWindow,sampleQueue,watchProjectLock,type QueueObservation} from './automation/capacity.ts'
import {checkDeliveryTarget,deliveryCandidate,deliveryTargets,refreshTargets,reserveDelivery} from './automation/delivery-authority.ts'
import {changeRollout,reserveRollout,rolloutCandidate,rolloutOptions,rolloutQueue} from './automation/rollout.ts'
import {acknowledgeMention,canReply,mentionTargets} from './automation/mentions.ts'
import {taskQuery,workQuery} from './automation/task-list.ts'
import {MEMORY_CAPABILITIES,operationId as operation,STATELESS_AGENT_CAPABILITIES,WORKFLOW_PROTOCOL,type Capability} from './automation/contract.ts'
import * as work from './work/index.ts'
import {captureScenario} from './work/scenarios.ts'
import {importSignals} from './work/signals.ts'
import {convert} from './work/discussion.ts'
import {bodyTargets} from './work/body-links.ts'
import {archiveOutdatedGuide} from './work/requirements.ts'
import * as extra from './extra/index.ts'
import {acknowledge,checkDecision,manageDecision,notifyDecision} from './decision-notices.ts'
import {readCatalog,commitCatalog} from './catalog.ts'
import {scenarioCheck,withExecutionGuides} from './base-skills.ts'
import {resolveBugMedia} from './media.ts'
import {resolveRequirementAttachments} from './attachments.ts'
import {changeKnowledge,knowledgeScope,readKnowledge} from './knowledge.ts'
import {projectMemory} from './project-memory.ts'
import type {FastifyRequest} from 'fastify'

const nameParams=z.object({id:z.uuid()})
const reservationFor=(type:string)=>type==='automation.reserveDelivery'?reserveDelivery:
  type==='automation.reserveRollout'?reserveRollout:undefined
const readCommands=new Set(['discussion.targets','agent.discussionTargets','requirement.list','proposal.list','bug.list','version.list','skill.list','version.lookup','version.check','version.preview','skill.check','skill.stats','knowledge.read','memory.search','automation.inspect','automation.context','automation.productQueue','automation.template','automation.preview','automation.deliveryCandidate','automation.rolloutCandidate','automation.rolloutQueue'])
const command=z.strictObject({type:z.string().regex(/^[a-z]+\.[a-zA-Z]+$/),payload:z.record(z.string(),z.unknown()).default({}),operationId:operation,expectedActorId:z.uuid().optional()})
const person=z.strictObject({username,password,name:display,role:memberRole,roles:builtInSelection})
const mcpResource=z.string().trim().transform(remoteMcpResource).pipe(z.string())
const agent=z.strictObject({name:display,capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(automation.CAPABILITIES.length),expiresAt:z.iso.datetime({offset:true}),memory:z.boolean().optional(),knowledge:knowledgeScope.optional(),mcpResource:mcpResource.optional()})
  .refine(g=>!g.memory||g.capabilities.some(c=>MEMORY_CAPABILITIES.includes(c)))
const agentRotate=z.strictObject({expiresAt:z.iso.datetime({offset:true}),capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(automation.CAPABILITIES.length).optional(),memory:z.boolean().optional(),knowledge:knowledgeScope.optional(),mcpResource:mcpResource.nullish(),previousMcpResource:mcpResource.nullish()})

export function projectContext(id:string,prefix:string,data:ProjectData,actor:Actor){
  const now=new Date().toISOString()
  const ctx:Context={data,prefix,actor,projectId:id,now,
    emit(type,detail){
      // Never copy a client payload, unredacted credentials or a run lease into activity.
      const event={id:uid(),type,by:actor.name,actorId:actor.id,time:now,subject:detail?.id??detail?.workId??'',revision:detail?.revision}
      data.events.push(event)
      if(data.events.length>300)data.events.splice(0,data.events.length-300)
    },
    dispatch(type,p){
      if(!readCommands.has(type))authorize(actor,type,p,ctx.data)
      const previousActor=ctx.actor
      ctx.actor=readCommands.has(type)?actor:forCommand(actor,type,p,ctx.data)
      try{
        automation.guard(ctx,type,p)
        if(type==='project.radii')return saveProjectRadii(ctx,p)
        if(type==='task.signal')return importSignals(ctx,p)
        if(type==='discussion.targets')return p.document===undefined?mentionTargets(ctx,p.id):bodyTargets(ctx,p.document)
        if(type==='discussion.convert')return convert(ctx,p)
        if(type==='scenario.capture')return captureScenario(ctx,p)
        const group=type.split('.')[0]
        if(group==='knowledge')return changeKnowledge(ctx,type,p)
        if(group==='automation'||group==='agent')return automation.handle(ctx,type,p)
        if(['requirement','task','decision','comment'].includes(group)){
          if(type==='decision.manage')return manageDecision(ctx,p)
          if(type==='decision.resolve'||type==='decision.resolveGroup')checkDecision(ctx,type,p)
          const result=work.handle(ctx,type,p)
          if(type==='decision.resolve')notifyDecision(ctx,result)
          if(type==='decision.resolveGroup'&&'decisions' in result)for(const decision of result.decisions)notifyDecision(ctx,decision)
          return result
        }
        if(['version','bug','skill','proposal'].includes(group))return extra.handle(ctx,type,p)
        fail(400,'未知业务操作','UNKNOWN_COMMAND')
      }finally{ctx.actor=previousActor}
    }}
  return ctx
}
export async function scope(conn:Connection,req:FastifyRequest,mode:boolean|'access'|'heartbeat'|'tools'|'file'=false,readPool?:Database,observation?:QueueObservation){
  const {id}=nameParams.parse(req.params)
  let access=await session(conn,req)
  if(access.project_id && access.project_id!==id)fail(404,'项目不可用','NOT_FOUND')
  const write=mode===true
  const limited=typeof mode==='string'&&(mode!=='file'||access.kind==='human')
  if(mode==='tools'&&access.kind!=='agent')fail(403,'工具目录仅供受托 Agent 读取','FORBIDDEN')
  if(mode==='heartbeat'){
    await conn.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',[id,access.id])
    await session(conn,req)
  }
  const extras=mode==='tools'?',skills jsonb,installs jsonb':''
  // Only project the caller's live workflow steps. The tool menu does not load task bodies or other runs.
  const steps=mode==='tools' ? ",(jsonb_path_exists(p.state,'$.requirements[*].autonomy') OR jsonb_path_exists(p.state,'$.maintenanceRules[*].routine')) AS workflow,"+
    "ARRAY(SELECT DISTINCT r->>'step' FROM jsonb_array_elements(p.state->'runs') r WHERE r->>'agentId'=m.principal_id::text AND (r ? 'orderId' OR r ? 'incidentId' OR r ? 'routineId') AND r->>'state'='运行中' AND r->>'expiresAt'>to_char(now() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')) AS steps" : ''
  // A cache hit replaces only the state bytes. A writer still takes the row
  // lock and reloads both the session and the membership following any wait.
  const read=!limited&&readPool ? projectRead(readPool,id.toLowerCase()) : undefined
  const state=read ? projectStamp+' AS stamp, CASE WHEN '+projectStamp+'=$3::text THEN NULL ELSE p.state::text END AS state' : 'p.state'
  const fields=limited ? (access.kind==='human' ? 'NULL AS state' :
    `(SELECT to_jsonb(grants) FROM jsonb_to_record(p.state) AS grants(agents jsonb,members jsonb,policies jsonb${extras})) AS state`) :
    `${state},p.read_marks,${presenceSql}`
  const beforeRead=performance.now()
  const stop=write&&access.kind==='agent'?watchProjectLock(conn,observation):undefined
  const {rows:[row]}=await conn.query(
    `SELECT p.id,p.name,p.prefix,p.revision,m.role,m.profile_id,r.name AS profile_name,r.permissions,${extraRolesSql},${fields}${steps}
     FROM df_project p JOIN df_member m ON p.id=m.project_id LEFT JOIN df_access_role r ON r.id=m.profile_id
     WHERE p.id=$1 AND m.principal_id=$2 AND m.active`+(write?' FOR UPDATE OF p':''),
    read ? [id,access.id,read.stamp] : [id,access.id]).finally(stop)
  const readWithLock=performance.now()-beforeRead
  if(!row)fail(404,'项目不可用','NOT_FOUND')
  if(read)row.state=read.decode(row)
  if(limited)row.state=Object.assign(emptyData(),row.state)
  if(row.read_marks)for(const r of row.state.requirements){
    if(Object.hasOwn(row.read_marks,r.id))r.reads=row.read_marks[r.id]
  }
  if(write){
    // A writer may have waited behind a role change. Read both grants again
    // after taking the project lock, before dispatching any privileged operation.
    access=await session(conn,req)
    const {rows:[member]}=await conn.query(`SELECT m.role,m.profile_id,r.name AS profile_name,r.permissions,${extraRolesSql} FROM df_member m LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE project_id=$1 AND principal_id=$2 AND active`,[id,access.id])
    if(!member)fail(404,'项目不可用','NOT_FOUND')
    Object.assign(row,member)
  }
  applyPresence(row.state,row.presence)
  const user:Actor={id:access.id,name:access.name,kind:access.kind,role:row.role}
  if(access.kind==='human'&&access.platform_admin)user.platformAdmin=true
  hydrateRoles(user,row)
  const project={id,name:row.name,prefix:row.prefix,role:row.role,...(user.roles?{roles:user.roles}:{})}
  for(const r of row.state.requirements)if(r.guide&&r.history?.length)archiveOutdatedGuide(r)
  const ctx=projectContext(id,row.prefix,row.state,user)
  if(access.kind==='agent'){
    const grant=automation.activeAgent(ctx,user.id)
    if(!grant)fail(403,'授权已失效','FORBIDDEN')
    if(grant.mcpResource!==req.headers['x-devflow-mcp-resource'])fail(403,'远程 MCP 地址不匹配','FORBIDDEN')
    if(grant.knowledge?.length)user.knowledge=grant.knowledge
    user.capabilities=grant.capabilities
    user.expiresAt=grant.expiresAt
  }
  if(!limited)await restoreIdentities(conn,row.id,row.revision,row.state)
  return {project,user,ctx,revision:Number(row.revision),steps:row.steps as string[]|undefined,workflow:row.workflow===true,readWithLock}
}
export async function snapshot(db:Database,req:FastifyRequest,sourceFile?:string){
  return readConnection(db,async conn=>{
    const view=req.headers['x-devflow-view']
    const {project,user,ctx,revision,steps,workflow}=await scope(conn,req,view==='tools'?'tools':false,db)
    if(view!=='tools')await refreshTargets(ctx,sourceFile)
    const context=view==='context'||view==='brief'||view==='overview'
    if((view==='tasks'||view==='watch'||view==='work'||view==='inbox'||view==='project-brief'||context)&&user.kind!=='agent')fail(403,'执行端视图仅供受托 Agent 读取','FORBIDDEN')
    if(view==='inbox'){
      automation.publicData(ctx,view)
      return {view,project,user,revision,data:ctx.data}
    }
    const catalogRevision=view==='watch'?undefined:await readCatalog(conn,ctx)
    if(user.kind==='agent'&&ctx.data.agents.some(a=>a.id===user.id&&a.memory))user.memory=true
    if(view==='tools')return {view,project,user,data:automation.toolData(ctx,steps,workflow),revision}
    if(view==='project-brief'){
      const {kind,id,riskOffset}=briefHttpQuery.parse(req.query)
      const brief=projectBrief(ctx,revision,kind&&id?{kind,id}:undefined,false,riskOffset)
      return {view,project,user,data:{brief},revision}
    }
    if(view==='work'){
      const target=workQuery.parse(req.query)
      const brief=!target.sentComment&&req.headers['x-devflow-brief']==='1'?projectBrief(ctx,revision,target,true):undefined
      const data=automation.workData(ctx,target)
      if(brief&&data.detail)Object.assign(data.detail,{projectBrief:brief})
      return {view,project,user,target,data,revision}
    }
    if(view==='tasks'||view==='watch'){
      const filters=view==='tasks'?taskQuery.parse(req.query):undefined
      return {view,project,user,data:automation.taskData(ctx,filters),revision}
    }
    if(context){
      const brief=req.headers['x-devflow-brief']==='1'?projectBrief(ctx,revision):undefined
      automation.publicData(ctx,view)
      if(brief)Object.assign(ctx.data,{brief})
      const {specialty}=z.object({specialty:z.string().trim().min(1).max(100).optional()}).parse(req.query)
      if(specialty){
        const guide=scenarioCheck(specialty)
        if(!guide)fail(404,'未找到该工作场景','NOT_FOUND')
        return {view,project,user,data:{...ctx.data,specialty:guide},revision}
      }
      return {view,project,user,data:ctx.data,revision}
    }
    if(user.kind==='human'&&isAutomationManager(user)&&ctx.data.policies[0]?.mode==='auto'){
      const instances=await loadRunnerStatus(conn,ctx)
      if(instances.length&&permitsDuty(user,'plan','pm')&&permitsDuty(user,'request','pm'))
        ctx.data.executionEnds=registeredEnds(ctx,instances)
      // A broken optional bridge must not prevent opening the ordinary workspace.
      if(sourceFile)ctx.data.executionTargets=await deliveryTargets(ctx,sourceFile).catch(()=>[])
    }
    automation.publicData(ctx)
    if(user.kind==='human'){
      if(!isAutomationManager(user)){
        const ownAgentIds=new Set(ctx.data.agents.filter(a=>a.issuedBy===user.id).map(a=>a.id))
        ctx.data.installs=ctx.data.installs.filter(i=>i.userId===user.id||ownAgentIds.has(i.userId))
      }
      else if(user.role!=='admin')ctx.data.installs=ctx.data.installs.filter(i=>i.userId===user.id||i.kind==='agent')
    }
    return {project,user,data:ctx.data,revision,...(user.kind==='human'?{catalogRevision}:{})}
  })
}
// An outbox entry is an invalidation, never a dispatch. No business text,
// grant or lease is copied. The project revision orders concurrent writers.
export async function queueChange(conn:Connection,ctx:Context,revision:number,command:string,subject:unknown){
  if(command==='automation.progress'&&ctx.data.runs.find(r=>r.id===subject)?.state==='运行中')return
  if(!ctx.data.agents?.length||['automation.renew','automation.signal'].includes(command))return
  const last=ctx.data.events.at(-1)
  const event=last?.time===ctx.now?last:undefined
  await conn.query('INSERT INTO df_work_outbox(project_id,revision,command,subject,object_revision,cause) VALUES ($1,$2,$3,$4,$5,$6)',
    [ctx.projectId,revision,command,typeof event?.subject==='string'&&event.subject|| (typeof subject==='string'?subject:null),
      Number.isSafeInteger(event?.revision)?event!.revision:null,event?.id])
  if(revision%256===0)await conn.query(
    "DELETE FROM df_work_outbox WHERE project_id=$1 AND revision<$2 AND created_at<now()-interval '7 days'",
    [ctx.projectId,revision-1000])
}
// Only a successful, discussion-only read can take this path. Mixed batches
// also modify notices and must persist the complete transaction as before.
function readMarks(ctx:Context,type:string,p:Record<string,any>){
  if(type==='requirement.read')return {[p.id]:ctx.data.requirements.find(r=>r.id===p.id)!.reads}
  if(type!=='requirement.readNotices'||!p.notices.every((n:{kind:string})=>n.kind==='discussion'))return
  const ids=new Set(p.notices.map((n:{id:string})=>n.id))
  return Object.fromEntries(ctx.data.requirements.filter(r=>ids.has(r.id)).map(r=>[r.id,r.reads]))
}
// Reading a notice still advances the project revision for other devices.
// It cannot make work eligible or wake the technical queue and its webhooks.
const personalReceipts=new Set(['requirement.read','requirement.readNotices','requirement.readRejection',
  'requirement.readTestDate','task.read','decision.ack','agent.ackMention','agent.ackDecision'])
export async function store(conn:Connection,ctx:Context,command:string,subject:unknown,marks?:ReturnType<typeof readMarks>){
  const receipt=personalReceipts.has(command)
  if(!receipt&&!marks)recordReady(ctx,command,subject)
  const {rows:[{revision}]}=await conn.query(marks
    ? 'UPDATE df_project SET read_marks=read_marks||$1::jsonb,state_token=coalesce(state_token,gen_random_uuid()),revision=revision+1 WHERE id=$2 RETURNING revision'
    : "UPDATE df_project SET state=$1,read_marks='{}',revision=revision+1 WHERE id=$2 RETURNING revision",[marks??ctx.data,ctx.projectId])
  await conn.query('INSERT INTO df_event(project_id,principal_id,revision,command,subject) VALUES($1,$2,$3,$4,$5)',[ctx.projectId,ctx.actor.id,revision,command,typeof subject==='string'?subject:null])
  if(!receipt)await queueChange(conn,ctx,Number(revision),command,subject)
  return Number(revision)
}
function stable(x:any):any{
  if(Array.isArray(x))return x.map(stable)
  if(x && typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(key=>[key,stable(x[key])]))
  return x
}
// Only expose a newly requested interface to a worker that can develop it
// and return the result. Rebuild this hint on a read or receipt replay.
async function guidedContext(conn:Connection,ctx:Context,result:any,revision:number){
  const input=result?.context,flow=input?.workflow
  // Negotiate outside the business hash so in-flight jobs keep their original basis.
  if(!input?.stale&&flow?.materials?.attachments?.length){
    flow.materials.receiptVersion=1
    const run=ctx.data.runs.find(r=>r.id===input.run.id&&r.agentId===ctx.actor.id)
    if(run?._materialBasis)flow.materials.receiptRequired=true
    if(run&&canWaitForMaterials(run)&&run._materialBasis===input.contentId)flow.materials.retryOnReplacement=true
  }
  if(flow?.step==='develop'&&(input.changeTargets||input.assistanceTargets||input.coordinationTargets)){
    const list=await runnerList(conn,ctx)
    const req=ctx.data.requirements.find(r=>r.id===input.requirement?.id)
    const live=liveRunners(list)
    const reviewers=req?.autonomy?availableReviewers(ctx,req,live):[]
    const canDevelop=new Set<string>(),canAnswer=new Set<string>(),canCoordinate=new Set<string>()
    const machines=new Map<string,Set<string>>()
    const unit=req?.autonomy?.budget?.unit??(input.scope.maxCost!=null?input.scope.costUnit:undefined)
    for(const i of live){
      const p=i.profile
      if(req?.autonomy?.documents?.some((f:string)=>!p.documents?.includes(f)))continue
      const offer=(set:Set<string>,key:string)=>{
        set.add(key)
        if(!machines.has(i.agentId))machines.set(i.agentId,new Set())
        machines.get(i.agentId)!.add(i.worker)
      }
      if(!profileReason(ctx,flow,p,'assist',[],unit))offer(canAnswer,i.agentId)
      if(!profileReason(ctx,flow,p,'assist',[],unit,'plan'))offer(canCoordinate,i.agentId)
      if(!profileReason(ctx,flow,p,'develop',[],unit))for(const end of p.ends)offer(canDevelop,i.agentId+'/'+end)
    }
    const names=new Map(ctx.data.agents.map(a=>[a.name,a.id]))
    const advertised=new Set(list.map(i=>i.agentId))
    for(const key of ['changeTargets','assistanceTargets','coordinationTargets']){
      if(!input[key])continue
      const available=input[key].filter((a:{owner:string,end?:string})=>{
        const id=names.get(a.owner)
        if(!id)return false
        // Retain by-ID consultation for older clients without a runner profile.
        if(key!=='changeTargets'&&!advertised.has(id))return true
        if(key==='coordinationTargets')return canCoordinate.has(id)
        return canAnswer.has(id)&&(key!=='changeTargets'||canDevelop.has(id+'/'+a.end))
      })
      if(!available.length){delete input[key];continue}
      // Prefer a helper who leaves an independent final review possible. This
      // is an advisory list, not a reassignment of a previously claimed task.
      if(!reviewers.length||key==='assistanceTargets'){input[key]=available;continue}
      type Option={owner:string,end?:string}
      const preferred=available.filter((a:Option)=>{
        const id=names.get(a.owner)!,workers=machines.get(id)
        return workers&&reviewers.some(q=>q.agentId!==id&&!workers.has(q.worker))
      })
      const covered=new Set(preferred.map((a:Option)=>a.end))
      input[key]=available.filter((a:Option)=>!covered.has(a.end)||preferred.includes(a))
    }
  }
  const current=withExecutionGuides(result)
  // Build after sealing the receipt. A replay must see only today's grant,
  // never a copy of historical knowledge captured at claim time.
  if(input?.run&&!input.stale&&!result.stale){
    const brief=projectBrief(ctx,revision,{kind:input.run.kind,id:input.run.workId},true)
    if(brief)current.context.brief=brief
  }
  return current
}
async function previous(conn:Connection,ctx:Context,req:FastifyRequest,opId:string,currentRevision:number,hash?:string,sourceFile?:string){
  const {rows:[saved]}=await conn.query(
    'SELECT o.fingerprint,o.command,o.result,o.revision,m.active AND o.revision>=m.receipt_floor AS allowed FROM df_operation o JOIN df_member m USING(project_id,principal_id) WHERE project_id=$1 AND principal_id=$2 AND operation_id=$3',
    [ctx.projectId,ctx.actor.id,opId])
  if(!saved)return null
  if(!saved.allowed)fail(403,'项目授权已变更，原操作结果不可再读取','RECEIPT_EXPIRED')
  if(saved.command==='project.radii')authorize(ctx.actor,saved.command)
  if(['automation.observe','automation.incidentRepair','automation.repairRoute','automation.selectTemplate','automation.orderBudget','automation.ackAttention','knowledge.suggest'].includes(saved.command)&&!isAutomationManager(ctx.actor))fail(403,'当前授权无法读取此操作','FORBIDDEN')
  if(hash && saved.fingerprint!==hash)fail(409,'该操作标识已用于另一项操作','IDEMPOTENCY_CONFLICT')
  if(ctx.actor.kind==='agent' && saved.result){
    saved.result=openReceipt(req,opId,saved.result)
    if(['automation.reserveDelivery','automation.reserveRollout'].includes(saved.command)){
      const view=await (saved.command==='automation.reserveDelivery'?deliveryCandidate:rolloutCandidate)(ctx,sourceFile,saved.result.runId)
      if(!view.intents.some(i=>i.operationId===opId&&i.action===saved.result.action))fail(403,'当前授权无法核对该操作','FORBIDDEN')
      return {result:saved.result,revision:Number(saved.revision)}
    }
    if(saved.command==='automation.decline')return {result:{id:saved.result.id,declined:true},revision:Number(saved.revision)}
    if(saved.command==='agent.replyMention'){
      const reqRow=ctx.data.requirements.find(row=>row.id===saved.result.id)
      if(!reqRow||!canReply(ctx,reqRow))fail(403,'当前授权无法读取此操作','FORBIDDEN')
      return {result:saved.result,revision:Number(saved.revision)}
    }
    if(Object.hasOwn(STATELESS_AGENT_CAPABILITIES,saved.command)){
      automation.statelessReceipt(ctx,saved.command,saved.result)
      return {result:saved.result,revision:Number(saved.revision)}
    }
    const run=saved.result.run??saved.result
    const view={...ctx,data:structuredClone(ctx.data)}
    automation.publicData(view)
    const live=view.data.runs.find(r=>r.id===run.id&&r.agentId===ctx.actor.id)
    if(!live)fail(403,'当前授权无法读取此操作','FORBIDDEN')
    automation.executionReceipt(ctx,live,saved.command,saved.result)
    if(run.command==='bug.create'&&run.resultId!==live.resultId&&saved.command!=='automation.execute')delete run.resultId
    // Apply publicData's current conflict visibility to every receipt shape.
    // Preserve the original run and business result instead of replaying a newer run.
    const visible=new Set<string>(view.data.queue.map((q:{id:string})=>q.id))
    if(run.conflicts)run.conflicts=run.conflicts.map((c:{workId?:string,resources?:string[]})=>
      visible.has(c.workId??'')?c:{resources:c.resources})
    if(saved.result.lease && !view.data.runs.some(r=>r.id===run.id&&r.state==='运行中'))fail(409,'原执行权已经结束，请读取当前任务','LEASE_ENDED')
    if(saved.result.lease && saved.result.context){
      // A claim receipt must never replay now-hidden dependency or bug data.
      const {lease,context:{snapshotId}}=saved.result
      let current
      try{
        current=ctx.dispatch('automation.context',{id:run.id,workId:run.workId,lease,snapshotId})
      }catch(error){
        // Only an explicit lookup can recover an interrupted closing action.
        // Replaying a claim POST must never look like a fresh executable job.
        if(hash!==undefined||!['automation.next','automation.claim'].includes(saved.command)||run.agentId!==ctx.actor.id||
          run.kind!=='task'||!(error instanceof Error&&'code' in error))throw error
        const original=ctx.data.runs.find(r=>r.id===run.id&&r.agentId===ctx.actor.id)
        if(!original||original.workspace!==run.workspace||original.round!==run.round||original.workId!==run.workId)throw error
        const refusal=error.code==='ASSISTANCE_RESTRICTED'&&run.step==='assist'&&run.action==='develop'
        const item=refusal?{id:run.workId,revision:run.workRevision}:
          error.code==='STALE_CONTEXT'&&run.step==='verify'&&run.action==='verify'&&automation.verificationHandback(ctx,run,lease)
        if(!item)throw error
        return {revision:Number(saved.revision),result:{restricted:refusal?'ASSISTANCE_RESTRICTED':'VERIFICATION_BLOCKED',lease,
          run:{...pick(run,'id agentId workspace workId workRevision round kind action step state revision metered orderId'),worker:original.worker},
          item,context:{stale:true}}}
      }
      if(current.stale){
        saved.result.context={snapshotId,stale:true}
        saved.result.item={id:run.workId,revision:run.workRevision}
        saved.result.run.conflicts=[]
      }else {
        for(const key of ['assistanceTargets','changeTargets','coordinationTargets','improvementTopics']){
          if(current.context[key])saved.result.context[key]=current.context[key]
          else delete saved.result.context[key]
        }
        saved.result=await guidedContext(conn,ctx,saved.result,currentRevision)
      }
    }
  }
  return {result:saved.result,revision:Number(saved.revision)}
}
export async function operationResult(db:Database,req:FastifyRequest,sourceFile?:string){
  return readConnection(db,async conn=>{
    const {ctx,revision}=await scope(conn,req,false,db)
    const opId=z.object({operationId:operation}).parse(req.params).operationId
    if(ctx.actor.kind==='agent')await refreshTargets(ctx,sourceFile)
    return await previous(conn,ctx,req,opId,revision,undefined,sourceFile)??fail(404,'未找到操作结果','NOT_FOUND')
  })
}
// A principal without verification rights can still share a worker with
// the only reviewer. Use the same live set for push, preview and pickup.
export async function preparePickup(conn:Connection,ctx:Context,payload:Record<string,unknown>){
  if(ctx.actor.kind==='agent'&&payload.profile&&ctx.actor.capabilities?.some(a=>(a==='plan'||a==='develop'||a==='fix')&&
      (!Array.isArray(payload.actions)||payload.actions.includes(a)))&&
    ctx.data.requirements.some(r=>r.autonomy&&r.state==='已排期'&&!r.acceptance&&
      (r.tasks.length||!r.owner&&r.stage==='待领取'))){
    ctx.pickupWait=pickupPreference(ctx,await runnerList(conn,ctx))
  }
}
export async function execute(db:Database,req:FastifyRequest,sourceFile?:string){
  const started=performance.now(),arrival=Date.now()
  const {type,payload,operationId,expectedActorId}=command.parse(req.body)
  const observation=observeQueue(db,type)
  const hash=digest(JSON.stringify([type,stable(payload)]))
  const readOnly=readCommands.has(type)
  const run=readOnly?readConnection:transaction
  return run(db,async conn=>{
    const heartbeat=type==='agent.heartbeat'
    const {ctx,revision:initial,readWithLock}=await scope(conn,req,heartbeat?'heartbeat':!readOnly,db,observation)
    if(!heartbeat)await refreshTargets(ctx,sourceFile)
    const protocol=req.headers['x-devflow-protocol']
    if(ctx.actor.kind==='agent'&&!readOnly&&protocol!==undefined&&protocol!==WORKFLOW_PROTOCOL){
      fail(409,'不支持该写入协议，请重新读取接入契约','WORKFLOW_PROTOCOL')
    }
    // An old tab may still hold a draft when another account replaces its session cookie.
    if(expectedActorId && expectedActorId!==ctx.actor.id)fail(403,'登录账号已变更，请刷新后再操作','ACCOUNT_CHANGED')
    if(type==='automation.next'||type==='automation.inspect')await preparePickup(conn,ctx,payload)
    if(type==='automation.deliveryCandidate'){
      const {runId}=agentCommands['automation.deliveryCandidate'].parse(payload)
      return {revision:initial,result:await deliveryCandidate(ctx,sourceFile,runId)}
    }
    if(type==='automation.rolloutQueue')return {revision:initial,result:await rolloutQueue(ctx,sourceFile,payload)}
    if(type==='automation.rolloutCandidate'){
      const {runId}=agentCommands['automation.rolloutCandidate'].parse(payload)
      return {revision:initial,result:await rolloutCandidate(ctx,sourceFile,runId)}
    }
    if(type==='knowledge.read'){
      const result=readKnowledge(ctx,payload,target=>{
        // The work filter is a convenience, never a separate route to a hidden item.
        const {detail}=automation.workData({...ctx,data:structuredClone(ctx.data)},target)
        return detail ? {item:detail.item,req:detail.requirement} : undefined
      })
      return {revision:initial,result}
    }
    if(type==='memory.search')return {revision:initial,result:projectMemory(ctx,payload)}
    if(type==='automation.inspect'||type==='automation.productQueue'){
      if(type==='automation.inspect')ctx.inspection=await inspectionWait(conn,ctx,payload)
      // Tool transports unwrap result. Keep the snapshot revision on the page
      // so a receiver never acknowledges a wake-up using a later contract read.
      return {revision:initial,result:{...ctx.dispatch(type,payload),revision:initial}}
    }
    if(['agent.discussionTargets','automation.template'].includes(type))return {revision:initial,result:ctx.dispatch(type,payload)}
    if(type==='automation.preview'){
      automation.requireWorkflowAccess(ctx)
      const input=agentCommands['automation.preview'].parse(payload)
      // Only run platform checks on a detached snapshot. External execution,
      // human approval, lease issuance and receipt creation stay out of preview.
      const reserve=reservationFor(input.command)
      if(!reserve&&!Object.hasOwn(STATELESS_AGENT_CAPABILITIES,input.command)&&!['automation.execute','automation.report'].includes(input.command)){
        fail(400,'此动作不支持预演，领取资格请用只读预检','UNSUPPORTED')
      }
      const copy=projectContext(ctx.projectId,ctx.prefix,structuredClone(ctx.data),structuredClone(ctx.actor))
      copy.unavailableTargets=ctx.unavailableTargets
      copy.rebuildTargets=ctx.rebuildTargets
      try{
        if(reserve){
          // The proposed tool's key is independent of the read request ID.
          // Never describe replaying an existing receipt as a fresh permission.
          const {operationId:key,...params}=input.payload
          const proposed=operation.parse(key)
          const prior=await conn.query('SELECT 1 FROM df_operation WHERE project_id=$1 AND principal_id=$2 AND operation_id=$3',
            [ctx.projectId,ctx.actor.id,proposed])
          if(prior.rowCount)return {revision:initial,result:{allowed:false,code:'OPERATION_EXISTS',reason:'该操作号已有记录，请先按原号查询回执'}}
          authorize(copy.actor,input.command,params,copy.data)
          await reserve(copy,sourceFile,params,proposed)
          return {revision:initial,result:{allowed:true,reason:'当前可申请预留，尚未占用操作号。启动前仍须核对原候选和授权'}}
        }
        const proposed=copy.dispatch(input.command,input.payload)
        const allowed=proposed?.run?.state!=='已失败'
        return {revision:initial,result:{allowed,reason:allowed?'提交时将重新核对权限、对象和修订':'缺少放行依据或轮次已超限'}}
      }catch(e:any){
        if(!e.status||e.status>=500)throw e
        return {revision:initial,result:{allowed:false,code:e.code,reason:e.status===403?'无此动作权限':'请重新核对当前工作、修订、授权和依据'}}
      }
    }
    if(type==='automation.context')return {revision:initial,result:await guidedContext(conn,ctx,ctx.dispatch(type,payload),initial)}
    if(heartbeat){
      const prior=await previous(conn,ctx,req,operationId,initial,hash)
      if(prior)return prior
      ctx.dispatch(type,payload)
      await conn.query(
        `INSERT INTO df_agent_presence(project_id,principal_id,client_mode,last_seen)
         VALUES($1,$2,$3,$4::timestamptz)
         ON CONFLICT(project_id,principal_id)
         DO UPDATE SET client_mode=excluded.client_mode,last_seen=excluded.last_seen`,
        [ctx.projectId,ctx.actor.id,payload.mode,ctx.now])
      await conn.query(
        `DELETE FROM df_operation
         WHERE project_id=$1 AND principal_id=$2 AND command='agent.heartbeat'
           AND created_at < now() - interval '1 day'`,
        [ctx.projectId,ctx.actor.id])
      await conn.query(
        'INSERT INTO df_operation(project_id,principal_id,operation_id,command,fingerprint,result,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [ctx.projectId,ctx.actor.id,operationId,type,hash,'null',initial])
      return {result:null,revision:initial}
    }
    // A successful transition changes the stage used to authorize it. Check
    // the receipt against the current grant before testing a new transition.
    const prior=await previous(conn,ctx,req,operationId,initial,hash,sourceFile)
    if(prior)return prior
    const boundInstance=(type==='automation.next'||type==='automation.claim')&&(payload.instance!==undefined||payload.profile!==undefined)
      ?await checkClaimInstance(conn,ctx,type,payload):undefined
    if(!readOnly)authorize(ctx.actor,type,payload,ctx.data)
    if(type==='automation.proposalCreate')validateRiskProposal(ctx,payload,operationId)
    if(type==='automation.proposalImport'&&Array.isArray(payload.items)&&payload.items.some((item:unknown)=>usesRiskId(item)))
      fail(400,'项目风险须逐项核实，请使用简报中的原编号单独提交提案','INVALID_INPUT')
    if(type==='automation.ackAttention'&&isAutomationManager(ctx.actor))await loadRunnerStatus(conn,ctx)
    if((type==='requirement.create'||type==='requirement.schedule')&&payload.autonomy!==undefined){
      if(!isAutomationManager(ctx.actor))fail(403,'选择自主执行须有当前项目的自动化管理权限','ROLE_PERMISSION')
      await checkDeliveryTarget(ctx,sourceFile,payload.autonomy)
    }
    const skill=type.startsWith('skill.')||(type==='automation.execute'&&payload.command==='skill.use')
    if(skill)await readCatalog(conn,ctx,readOnly?undefined:type)
    if(!readOnly)await resolveBugMedia(conn,ctx,type,payload)
    if(!readOnly)await resolveRequirementAttachments(conn,ctx,type,payload)
    if(type==='automation.progress'&&payload.materialReceipt!==undefined)await recordMaterialReceipt(conn,ctx,payload)
    const mention=type==='agent.ackMention'
    const receipt=mention||type==='agent.ackDecision'||type==='decision.ack'
    if(receipt)automation.guard(ctx,type,payload)
    const duplicate=receipt&&!(mention?acknowledgeMention(ctx,payload):acknowledge(ctx,type,payload))
    if(type==='automation.renew'&&typeof payload.id==='string')renewalWindow(ctx,payload.id,arrival,observation)
    if(type==='automation.fail'&&payload.transient){
      const run=ctx.data.runs.find(r=>r.id===payload.id&&r.agentId===ctx.actor.id&&r.orderId&&r.worker)
      if(run){
        // The same instance must predate the lease. A new process reporting
        // presence is not a witness that an old process has stopped.
        const {rows:[instance]}=await conn.query(
          'SELECT instance,status '+currentRunnerSql+'AND principal_id=$2 AND worker=$3 '+
          "AND checked_at>clock_timestamp()-interval '120 seconds' ORDER BY checked_at DESC,instance DESC LIMIT 1",
          [ctx.projectId,ctx.actor.id,run.worker])
        if(instance&&['ready','busy'].includes(instance.status)&&run._instance===instance.instance)ctx.confirmedRunner=run.id
      }
    }
    const dispatch=()=>{
      try{return ctx.dispatch(type,payload)??null}
      catch(e){
        if(type==='automation.renew'&&observation?.nearExpiry!==undefined)sampleQueue(ctx,type,started,readWithLock,observation,true)
        throw e
      }
    }
    const reserve=reservationFor(type)
    const result=receipt?null:
      reserve?await reserve(ctx,sourceFile,payload,operationId):
      type==='version.approveRollout'||type==='version.revokeRollout'?await changeRollout(ctx,sourceFile,type,payload):
      dispatch()
    // Cache only the formats confirmed by storage, including inline references.
    // Matching a worker must not download or parse every document in the queue.
    if(['requirement.create','requirement.schedule','requirement.edit','requirement.prototype'].includes(type)){
      const req=ctx.data.requirements.find(r=>r.id===(payload.id??result?.id))
      if(req?.autonomy){
        const materials=await materialReadiness(conn,ctx,req.id)
        const order=req.autonomy
        order.documents=materials?.documents??[]
        const blocked=!!order.materialIssues?.length
        if(materials?.warnings.length)order.materialIssues=materials.warnings
        else delete order.materialIssues
        if(type==='requirement.edit'||type==='requirement.prototype'){
          // One save may affect several leases. Keep just the project event
          // revision so the report can distinguish it from a cosmetic edit.
          if(automation.recheckMaterials(ctx,req)||blocked!==!!order.materialIssues?.length)
            (order._materialChanges??=[]).push(initial+1)
        }
        if(payload.autonomy!==undefined&&(type==='requirement.create'||type==='requirement.schedule')){
          // Pin the original answer for replay. Only the live queue decides
          // what can run after a grant, attachment or worker has changed.
          const path=executionPath(ctx,{id:req.id,version:req.version,ends:req.ends,target:order,
            metered:!!order.budget},await runnerList(conn,ctx),order.documents,order.budget?.unit)
          // The project row is locked. Distinguish approval from an immediate
          // human follow-up, including two changes in the same millisecond.
          order.approvedRevision=initial+1
          order.intake=(order.materialIssues?.length?'提交时有 '+order.materialIssues.length+' 项材料问题，补齐后才能开工。':'')+path
        }
      }
    }
    if(type==='bug.edit'&&payload.mediaIds!==undefined){
      const req=ctx.data.requirements.find(r=>r.id===result.req)
      if(req?.autonomy&&automation.recheckMaterials(ctx,req))(req.autonomy._materialChanges??=[]).push(initial+1)
    }
    if(type==='version.check'){
      const version=ctx.data.versions.find(v=>v.id===payload.id)
      // An explicitly requested archive is immutable, even when it is the
      // newest release. Only the version-level check carries live actions.
      if(version&&!payload.releaseId){
        const rows=await rolloutOptions(ctx,version,result,sourceFile)
        if(rows.length)result.rollouts=rows
      }
    }
    // A peer may win between inspection and pickup. An opted-in losing
    // claim keeps only a null receipt under the same project lock. It must
    // never advance the project, enqueue a wake-up, or claim a later item.
    const empty=type==='automation.next'&&result===null
    if(readOnly || (empty&&payload.keepEmptyReceipt!==true)){
      if(empty)sampleQueue(ctx,type,started,readWithLock,observation)
      return {revision:initial,result}
    }
    if(skill)await commitCatalog(conn,ctx,type,result)
    if(!duplicate&&!empty)await recordWorkEstimate(conn,ctx,type,payload)
    if(boundInstance&&result?.run?.orderId){
      const run=ctx.data.runs.at(-1)
      if(run?.id===result.run.id)run!._instance=boundInstance
    }
    const revision=duplicate||empty?initial:await store(conn,ctx,type,payload.id??result?.id??result?.run?.workId,readMarks(ctx,type,payload))
    await conn.query('INSERT INTO df_operation(project_id,principal_id,operation_id,command,fingerprint,result,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',[ctx.projectId,ctx.actor.id,operationId,type,hash,JSON.stringify(ctx.actor.kind==='agent'?sealReceipt(req,operationId,result):result),revision])
    sampleQueue(ctx,type,started,readWithLock,observation)
    return {result:!empty&&(type==='automation.claim'||type==='automation.next')?await guidedContext(conn,ctx,result,revision):result,revision}
  })
}
export async function membership(db:Database,req:FastifyRequest,action:'member'|'grant'|'revoke'|'rotate'){
  const memberInput=action==='member'?person.parse(req.body):null
  const pw=memberInput?await hashPassword(memberInput.password):null
  return transaction(db,async conn=>{
    const {ctx,user}=await scope(conn,req,true)
    if(user.kind!=='human'||user.disabled||user.example)fail(403,'当前成员没有操作权限','FORBIDDEN')
    if(action==='member'&&user.role!=='admin')fail(403,'当前成员没有管理权限','FORBIDDEN')
    if(action==='revoke'||action==='rotate'){
      const {agentId}=z.object({agentId:z.uuid()}).parse(req.params)
      const found=ctx.data.agents.find(a=>a.id===agentId)
      if(!found)fail(404,'没有此授权','NOT_FOUND')
      if(!isAutomationManager(user)&&found.issuedBy!==user.id)fail(403,'仅管理员、产品负责人或原授权人可管理此 Agent','FORBIDDEN')
      if(action==='revoke'){
        if(!found.revokedAt){
          found.revokedAt=ctx.now
          await conn.query('UPDATE df_session SET revoked_at=now() WHERE principal_id=$1 AND project_id=$2',[agentId,ctx.projectId])
          automation.revokeRuns(ctx,agentId)
          ctx.emit('agent.revoke',found)
          await store(conn,ctx,'agent.revoke',agentId)
        }
        return {revoked:true}
      }
      if(found.revokedAt)fail(409,'已撤销的授权不能轮换，请新建授权','AGENT_REVOKED')
      const input=agentRotate.parse(req.body)
      // Old clients omit both fields. A change requires the original binding
      // so a stale editor cannot silently clear a newer restriction.
      if(input.mcpResource!==undefined){
        if((input.previousMcpResource??null)!==(found.mcpResource??null))fail(409,'远程 MCP 地址已变化，请重新核对','AGENT_CHANGED')
        if(input.mcpResource)found.mcpResource=input.mcpResource
        else delete found.mcpResource
      }
      const ttl=Date.parse(input.expiresAt)-Date.now()
      if(ttl<=0||ttl>90*86400000)fail(400,'授权需在未来 90 天内到期','INVALID_EXPIRY')
      const ceiling=delegatableCapabilities(user)
      const nextCaps=[...new Set((input.capabilities??found.capabilities??[]) as Capability[])]
      if(!nextCaps.length)fail(400,'请至少选择一项能力','INVALID_INPUT')
      const disallowed=nextCaps.filter(c=>!ceiling.includes(c))
      if(disallowed.length)fail(403,'所选能力超出本人账号权限范围：'+disallowed.join('、'),'FORBIDDEN')
      const nextMemory=input.memory===undefined?!!found.memory:input.memory
      if(nextMemory&&!nextCaps.some(c=>MEMORY_CAPABILITIES.includes(c)))fail(400,'项目记忆需有查阅、建子任务、开发、修复、验证或产品管理能力','INVALID_INPUT')
      const token='dfa_'+secret()
      await conn.query('UPDATE df_session SET revoked_at=now() WHERE principal_id=$1 AND project_id=$2 AND revoked_at IS NULL',[agentId,ctx.projectId])
      await conn.query('INSERT INTO df_session (digest,principal_id,project_id,expires_at) VALUES($1,$2,$3,$4)',[agentDigest(token,found.mcpResource),agentId,ctx.projectId,input.expiresAt])
      await retireReceipts(conn,ctx.projectId,[agentId])
      found.capabilities=nextCaps
      found.expiresAt=input.expiresAt
      found.issuedBy=user.id
      found.issuedByName=user.name
      found.rotatedAt=ctx.now
      if(input.knowledge)found.knowledge=input.knowledge
      if(nextMemory)found.memory=true
      else delete found.memory
      automation.pauseAgentRuns(ctx,agentId,'令牌已轮换，请核对旧进程和工作区后再交回队列')
      ctx.emit('agent.rotate',found)
      await store(conn,ctx,'agent.rotate',agentId)
      return {token,agent:found}
    }
    const id=uid()
    const grant=!memberInput?agent.parse(req.body):null
    if(grant){
      const ceiling=delegatableCapabilities(user)
      if(!ceiling.length)fail(403,'当前账号无权授权外部 Agent','FORBIDDEN')
      const requested=[...new Set(grant.capabilities)]
      const disallowed=requested.filter(c=>!ceiling.includes(c))
      if(disallowed.length)fail(403,'所选能力超出本人账号权限范围：'+disallowed.join('、'),'FORBIDDEN')
    }
    const name=(memberInput?.name??grant!.name)
    if(ctx.data.members.some(m=>m.name===name))fail(409,'项目内已存在该名称','NAME_TAKEN')
    const role=memberInput?.role??'agent'
    const kind=grant?'agent':'human'
    const publicMember={id,name,role,kind} as Actor
    await conn.query('INSERT INTO df_principal (id,name,kind,username,password_hash) VALUES($1,$2,$3,$4,$5)',[id,name,kind,memberInput?.username??null,pw])
    await conn.query('INSERT INTO df_member (project_id,principal_id,role,name) VALUES($1,$2,$3,$4)',[ctx.projectId,id,role,name])
    if(memberInput){
      const selected=builtIns(memberInput.role,memberInput.roles)
      setRoles(publicMember,selected)
      await saveExtras(conn,ctx.projectId,id,selected)
    }
    ctx.data.members.push(publicMember)
    let result:any=publicMember
    if(grant){
      const ttl=Date.parse(grant.expiresAt)-Date.now()
      if(ttl<=0||ttl>90*86400000)fail(400,'授权需在未来 90 天内到期','INVALID_EXPIRY')
      const token='dfa_'+secret()
      const agent={...publicMember,...(grant.mcpResource&&{mcpResource:grant.mcpResource}),capabilities:[...new Set(grant.capabilities)],expiresAt:grant.expiresAt,issuedBy:user.id,issuedByName:user.name,createdAt:ctx.now,...(grant.memory?{memory:true}:{}),...(grant.knowledge?.length?{knowledge:grant.knowledge}:{})}
      ctx.data.agents.push(agent)
      await conn.query('INSERT INTO df_session (digest,principal_id,project_id,expires_at) VALUES($1,$2,$3,$4)',[agentDigest(token,grant.mcpResource),id,ctx.projectId,agent.expiresAt])
      result={token,agent}
    }
    const type=grant?'agent.issue':'member.create'
    ctx.emit(type,publicMember)
    await store(conn,ctx,type,id)
    return result
  })
}

const accessPayload=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('link'),username,name:display,role:memberRole,roles:builtInSelection}),
  z.strictObject({action:z.literal('role'),id:z.uuid(),role:memberRole,roles:builtInSelection,previous:memberRole,previousRoles:builtInSelection}),
  z.strictObject({action:z.literal('remove'),id:z.uuid(),previous:memberRole,previousRoles:builtInSelection}),
])
export async function accessChange(db:Database,req:FastifyRequest){
  const input=accessPayload.parse(req.body)
  return transaction(db,async conn=>{
    // Serialize links to existing accounts with account disable and role edits.
    await conn.query('SELECT pg_advisory_xact_lock(714091124)')
    const {ctx,user,project}=await scope(conn,req,true)
    if(user.kind!=='human'||user.role!=='admin')fail(403,'只有项目管理员可以管理成员','FORBIDDEN')
    const data=ctx.data
    let id:string
    if(input.action==='link'){
      const {rows:[target]}=await conn.query("SELECT id,name,kind FROM df_principal WHERE kind='human' AND disabled_at IS NULL AND username=$1 AND name=$2",[input.username,input.name])
      if(!target)fail(404,'未找到姓名与用户名均匹配的账号','NOT_FOUND')
      if(data.members.some(m=>m.id===target.id||m.name===target.name))fail(409,'项目中已有此成员或同名记录','CONFLICT')
      id=target.id
      await conn.query('INSERT INTO df_member(project_id,principal_id,role,name) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,principal_id) DO UPDATE SET role=excluded.role,active=true,profile_id=NULL',[project.id,id,input.role,target.name])
      const selected=builtIns(input.role,input.roles)
      await saveExtras(conn,project.id,id,selected)
      data.members.push(setRoles({...target,role:input.role},selected))
    }else{
      id=input.id
      const member=data.members.find(m=>m.id===id)
      if(!member||member.kind!=='human'||member.example||member.role==='admin'||member.id===user.id)fail(403,'该成员不支持此操作','FORBIDDEN')
      if(customRole(member)||member.disabled)fail(403,'此成员须由平台管理员调整','FORBIDDEN')
      if(!matchesRoles(member,builtIns(input.previous,input.previousRoles)))fail(409,'项目角色已变更，请重新核对','REVISION_CONFLICT')
      await modifyMember(conn,ctx,member,input.action==='remove'?null:builtIns(input.role,input.roles))
    }
    const type='member.'+input.action
    ctx.emit(type,{id});await store(conn,ctx,type,id)
    return {id,action:input.action}
  })
}

// Both administration paths use the same handoff and delegation invariants.
export async function revokeIssued(conn:Connection,ctx:Context,id:string,match:(a:any)=>boolean=()=>true){
  for(const a of ctx.data.agents.filter(a=>a.issuedBy===id&&!a.revokedAt&&match(a))){
    a.revokedAt=ctx.now
    await conn.query('UPDATE df_session SET revoked_at=now() WHERE project_id=$1 AND principal_id=$2',[ctx.projectId,a.id])
    automation.revokeRuns(ctx,a.id)
  }
}
export async function retireReceipts(conn:Connection,projectId:string,ids:string[]){
  await conn.query('UPDATE df_member m SET receipt_floor=p.revision+1 FROM df_project p WHERE m.project_id=p.id AND p.id=$1 AND m.principal_id=ANY($2::uuid[])',[projectId,ids])
}
export async function modifyMember(conn:Connection,ctx:Context,member:Actor,next:RoleGrant[]|null){
  const {data,projectId}=ctx
  const {id}=member,remove=next===null,role=next?.[0].role??member.role
  const target=next?setRoles({...member},next):null
  const canDecide=target&&permitsDuty(target,'decide','pm')
  const canSupply=target&&permitted(target,'discuss')
  if(data.decisions.some(d=>d.state==='待决策'&&((!canSupply&&d.supplement?.actorId===id)||
    (!canDecide&&d.assignedId===id))))fail(409,'此成员仍有裁决或补证，请先转交或恢复裁决','DECISION_REQUIRED')
  if(remove&&data.versions.some(v=>!['已上线','复盘'].includes(v.state)&&v.signers?.includes(member.name)))fail(409,'该成员仍是待发布版本的指定签收人','SIGNER_REQUIRED')
  if(remove&&[...data.requirements.flatMap(r=>r.stage==='已上线'?[]:[r,...r.tasks]),...data.bugs,...data.maintenance].some(i=>(i.owner===member.name||i.helper===member.name)&&!['已完成','已关闭','已撤销'].includes(i.state)))fail(409,'请先交接该成员的在办工作','HANDOFF_REQUIRED')
  if(member.role==='admin'&&(remove||role!=='admin'))await ensureAdmin(conn,projectId,id)
  if(remove||!matchesRoles(member,next))await retireReceipts(conn,projectId,[id])
  await conn.query('UPDATE df_member SET active=$1,role=$2,profile_id=$3 WHERE project_id=$4 AND principal_id=$5',[!remove,role,next?.[0].profileId??null,projectId,id])
  await saveExtras(conn,projectId,id,next??[])
  if(remove){
    data.members=data.members.filter(m=>m.id!==id)
    for(const row of data.installs.filter(i=>i.userId===id&&i.state==='已安装'))Object.assign(row,{state:'已撤销',revision:row.revision+1,revokedAt:ctx.now})
    await revokeIssued(conn,ctx,id)
  }else{
    const replacedSingle=!member.roles&&next.length===1&&member.role!==role
    setRoles(member,next)
    const ceiling=delegatableCapabilities(member)
    await revokeIssued(conn,ctx,id,a=>replacedSingle||!a.capabilities?.length||!a.capabilities.every((cap:string)=>ceiling.includes(cap as Capability)))
  }
}
export async function ensureAdmin(conn:Connection,projectId:string,id:string){
  const other=await conn.query("SELECT 1 FROM df_member m JOIN df_principal p ON m.principal_id=p.id WHERE project_id=$1 AND active AND role='admin' AND p.disabled_at IS NULL AND p.id<>$2",[projectId,id])
  if(!other.rowCount)fail(409,'请先为项目保留一位可登录的管理员','LAST_ADMIN')
}
