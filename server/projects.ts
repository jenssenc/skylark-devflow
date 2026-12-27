import {builtIns,builtInSelection,extraRolesSql,hydrateRoles,matchesRoles,memberRole,saveExtras,setRoles} from './member-roles.ts'
import {customRole,permitted,permitsDuty,type RoleGrant} from '../src/roles.ts'
import {z} from 'zod'
import {authorize,forCommand,delegatableCapabilities,isAutomationManager} from './permissions.ts'
import {saveProjectRadii} from './appearance.ts'
import {sealReceipt,openReceipt} from './receipts.ts'
import {digest,session,secret,display,password,username,hashPassword} from './identity.ts'
import {type Actor,type Context,type ProjectData,uid,fail,emptyData} from './core.ts'
import {projectRead,projectStamp,transaction,type Database,type Connection} from './db.ts'
import * as automation from './automation/index.ts'
import {acknowledgeMention,canReply,mentionTargets} from './automation/mentions.ts'
import {taskQuery,workQuery} from './automation/task-list.ts'
import {MEMORY_CAPABILITIES,operationId as operation,STATELESS_AGENT_CAPABILITIES,type Capability} from './automation/contract.ts'
import * as work from './work/index.ts'
import {captureScenario} from './work/scenarios.ts'
import {importSignals} from './work/signals.ts'
import {convert} from './work/discussion.ts'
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
const readCommands=new Set(['discussion.targets','agent.discussionTargets','requirement.list','proposal.list','bug.list','version.list','skill.list','version.lookup','version.check','version.preview','skill.check','skill.stats','knowledge.read','memory.search','automation.inspect','automation.context'])
const command=z.strictObject({type:z.string().regex(/^[a-z]+\.[a-zA-Z]+$/),payload:z.record(z.string(),z.unknown()).default({}),operationId:operation,expectedActorId:z.uuid().optional()})
const person=z.strictObject({username,password,name:display,role:memberRole,roles:builtInSelection})
const agent=z.strictObject({name:display,capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(automation.CAPABILITIES.length),expiresAt:z.iso.datetime({offset:true}),memory:z.boolean().optional(),knowledge:knowledgeScope.optional()})
  .refine(g=>!g.memory||g.capabilities.some(c=>MEMORY_CAPABILITIES.includes(c)))
const agentRotate=z.strictObject({expiresAt:z.iso.datetime({offset:true}),capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(automation.CAPABILITIES.length).optional(),memory:z.boolean().optional(),knowledge:knowledgeScope.optional()})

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
        if(type==='discussion.targets')return mentionTargets(ctx,p.id)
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
export async function scope(conn:Connection,req:FastifyRequest,mode:boolean|'access'|'heartbeat'|'tools'=false,readPool?:Database){
  const {id}=nameParams.parse(req.params)
  const access=await session(conn,req)
  if(access.project_id && access.project_id!==id)fail(404,'项目不可用','NOT_FOUND')
  const write=mode===true
  const limited=typeof mode==='string'
  if(mode==='tools'&&access.kind!=='agent')fail(403,'工具目录仅供受托 Agent 读取','FORBIDDEN')
  if(mode==='heartbeat'){
    await conn.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',[id,access.id])
    await session(conn,req)
  }
  const extras=mode==='tools'?',skills jsonb,installs jsonb':''
  // Only project the caller's live workflow steps. The tool menu does not load task bodies or other runs.
  const steps=mode==='tools' ? ",ARRAY(SELECT DISTINCT r->>'step' FROM jsonb_array_elements(p.state->'runs') r WHERE r->>'agentId'=m.principal_id::text AND r ? 'orderId' AND r->>'state'='运行中' AND r->>'expiresAt'>to_char(now() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')) AS steps" : ''
  const read=mode===false&&readPool ? projectRead(readPool,id) : undefined
  const state=read ? projectStamp+' AS stamp, CASE WHEN '+projectStamp+'=$3::text THEN NULL ELSE p.state::text END AS state' : 'p.state'
  const fields=limited ? (access.kind==='human' ? 'NULL AS state' :
    `(SELECT to_jsonb(grants) FROM jsonb_to_record(p.state) AS grants(agents jsonb,members jsonb,policies jsonb${extras})) AS state`) :
    `${state},
       (SELECT COALESCE(jsonb_object_agg(ap.principal_id::text, jsonb_build_object('clientMode', ap.client_mode, 'lastSeen', ap.last_seen)), '{}'::jsonb)
        FROM df_agent_presence ap WHERE ap.project_id = p.id) AS presence`
  const {rows:[row]}=await conn.query(
    `SELECT p.id,p.name,p.prefix,p.revision,m.role,m.profile_id,r.name AS profile_name,r.permissions,${extraRolesSql},${fields}${steps}
     FROM df_project p JOIN df_member m ON p.id=m.project_id LEFT JOIN df_access_role r ON r.id=m.profile_id
     WHERE p.id=$1 AND m.principal_id=$2 AND m.active`+(write?' FOR UPDATE OF p':''),
    read ? [id,access.id,read.stamp] : [id,access.id])
  if(!row)fail(404,'项目不可用','NOT_FOUND')
  if(read)row.state=read.decode(row)
  if(limited)row.state=Object.assign(emptyData(),row.state)
  if(write){
    // A writer may have waited behind a role change. Read both grants again
    // after taking the project lock, before dispatching any privileged operation.
    await session(conn,req)
    const {rows:[member]}=await conn.query(`SELECT m.role,m.profile_id,r.name AS profile_name,r.permissions,${extraRolesSql} FROM df_member m LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE project_id=$1 AND principal_id=$2 AND active`,[id,access.id])
    if(!member)fail(404,'项目不可用','NOT_FOUND')
    Object.assign(row,member)
  }
  if(row.presence && typeof row.presence==='object'){
    for(const a of row.state.agents??[]){
      const live=row.presence[a.id]
      if(!live)continue
      const liveMs=Date.parse(live.lastSeen)
      const storedMs=Date.parse(a.lastSeen??'')
      if(Number.isFinite(liveMs)&&(!Number.isFinite(storedMs)||liveMs>=storedMs)){
        a.clientMode=live.clientMode
        a.lastSeen=new Date(liveMs).toISOString()
      }
    }
  }
  const user:Actor={id:access.id,name:access.name,kind:access.kind,role:row.role}
  hydrateRoles(user,row)
  const project={id,name:row.name,prefix:row.prefix,role:row.role,...(user.roles?{roles:user.roles}:{})}
  for(const r of row.state.requirements)if(r.guide&&r.history?.length)archiveOutdatedGuide(r)
  const ctx=projectContext(id,row.prefix,row.state,user)
  if(access.kind==='agent'){
    const grant=automation.activeAgent(ctx,user.id)
    if(!grant)fail(403,'授权已失效','FORBIDDEN')
    if(grant.knowledge?.length)user.knowledge=grant.knowledge
    user.capabilities=grant.capabilities
    user.expiresAt=grant.expiresAt
  }
  return {project,user,ctx,revision:Number(row.revision),steps:row.steps as string[]|undefined}
}
export async function snapshot(db:Database,req:FastifyRequest){
  return transaction(db,async conn=>{
    const view=req.headers['x-devflow-view']
    const {project,user,ctx,revision,steps}=await scope(conn,req,view==='tools'?'tools':false,db)
    const context=view==='context'||view==='brief'||view==='overview'
    if((view==='tasks'||view==='watch'||view==='work'||view==='inbox'||context)&&user.kind!=='agent')fail(403,'执行端视图仅供受托 Agent 读取','FORBIDDEN')
    if(view==='inbox'){
      automation.publicData(ctx,view)
      return {view,project,user,revision,data:ctx.data}
    }
    const catalogRevision=view==='watch'?undefined:await readCatalog(conn,ctx)
    if(user.kind==='agent'&&ctx.data.agents.some(a=>a.id===user.id&&a.memory))user.memory=true
    if(view==='tools')return {view,project,user,data:automation.toolData(ctx,steps),revision}
    if(view==='work'){
      const target=workQuery.parse(req.query)
      return {view,project,user,target,data:automation.workData(ctx,target),revision}
    }
    if(view==='tasks'||view==='watch'){
      const filters=view==='tasks'?taskQuery.parse(req.query):undefined
      return {view,project,user,data:automation.taskData(ctx,filters),revision}
    }
    if(context){
      automation.publicData(ctx,view)
      const {specialty}=z.object({specialty:z.string().trim().min(1).max(100).optional()}).parse(req.query)
      if(specialty){
        const guide=scenarioCheck(specialty)
        if(!guide)fail(404,'未找到该工作场景','NOT_FOUND')
        return {view,project,user,data:{...ctx.data,specialty:guide},revision}
      }
      return {view,project,user,data:ctx.data,revision}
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
  if(!ctx.data.agents?.length||['automation.progress','automation.renew','automation.signal','agent.ackMention','agent.ackDecision'].includes(command))return
  const last=ctx.data.events.at(-1)
  const event=last?.time===ctx.now?last:undefined
  await conn.query('INSERT INTO df_work_outbox(project_id,revision,command,subject,object_revision,cause) VALUES ($1,$2,$3,$4,$5,$6)',
    [ctx.projectId,revision,command,typeof event?.subject==='string'&&event.subject|| (typeof subject==='string'?subject:null),
      Number.isSafeInteger(event?.revision)?event!.revision:null,event?.id])
  if(revision%256===0)await conn.query(
    "DELETE FROM df_work_outbox WHERE project_id=$1 AND revision<$2 AND created_at<now()-interval '7 days'",
    [ctx.projectId,revision-1000])
}
async function store(conn:Connection,ctx:Context,command:string,subject:unknown){
  const {rows:[{revision}]}=await conn.query('UPDATE df_project SET state=$1,revision=revision+1 WHERE id=$2 RETURNING revision',[ctx.data,ctx.projectId])
  await conn.query('INSERT INTO df_event(project_id,principal_id,revision,command,subject) VALUES($1,$2,$3,$4,$5)',[ctx.projectId,ctx.actor.id,revision,command,typeof subject==='string'?subject:null])
  await queueChange(conn,ctx,Number(revision),command,subject)
  return Number(revision)
}
function stable(x:any):any{
  if(Array.isArray(x))return x.map(stable)
  if(x && typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(key=>[key,stable(x[key])]))
  return x
}
async function previous(conn:Connection,ctx:Context,req:FastifyRequest,opId:string,hash?:string){
  const {rows:[saved]}=await conn.query(
    'SELECT o.fingerprint,o.command,o.result,o.revision,m.active AND o.revision>=m.receipt_floor AS allowed FROM df_operation o JOIN df_member m USING(project_id,principal_id) WHERE project_id=$1 AND principal_id=$2 AND operation_id=$3',
    [ctx.projectId,ctx.actor.id,opId])
  if(!saved)return null
  if(!saved.allowed)fail(403,'项目授权已变更，原操作结果不可再读取','RECEIPT_EXPIRED')
  if(hash && saved.fingerprint!==hash)fail(409,'该操作标识已用于另一项操作','IDEMPOTENCY_CONFLICT')
  if(ctx.actor.kind==='agent' && saved.result){
    saved.result=openReceipt(req,opId,saved.result)
    if(saved.command==='agent.replyMention'){
      const reqRow=ctx.data.requirements.find(row=>row.id===saved.result.id)
      if(!reqRow||!canReply(ctx,reqRow))fail(403,'当前授权无法读取此操作','FORBIDDEN')
      return {result:saved.result,revision:Number(saved.revision)}
    }
    const view={...ctx,data:structuredClone(ctx.data)}
    automation.publicData(view)
    if(Object.hasOwn(STATELESS_AGENT_CAPABILITIES,saved.command)){
      const self=view.data.agents.find((a:any)=>a.id===ctx.actor.id)
      const needed=STATELESS_AGENT_CAPABILITIES[saved.command]
      if(!needed.some(c=>self?.capabilities?.includes(c))){
        fail(403,'当前授权无法读取此操作','FORBIDDEN')
      }
      if(saved.command==='automation.reportBug'&&!view.data.bugs.some((b:any)=>b.id===saved.result.id)){
        fail(403,'当前授权无法读取此操作','FORBIDDEN')
      }
      return {result:saved.result,revision:Number(saved.revision)}
    }
    const run=saved.result.run??saved.result
    if(!view.data.runs.some(r=>r.id===run.id&&r.agentId===ctx.actor.id))fail(403,'当前授权无法读取此操作','FORBIDDEN')
    // Apply publicData's current conflict visibility to every receipt shape.
    // Preserve the original run and business result instead of replaying a newer run.
    const visible=new Set<string>(view.data.queue.map((q:{id:string})=>q.id))
    if(run.conflicts)run.conflicts=run.conflicts.map((c:{workId?:string,resources?:string[]})=>
      visible.has(c.workId??'')?c:{resources:c.resources})
    if(saved.result.lease && !view.data.runs.some(r=>r.id===run.id&&r.state==='运行中'))fail(409,'原执行权已经结束，请读取当前任务','LEASE_ENDED')
    if(saved.result.lease && saved.result.context){
      // A claim receipt must never replay now-hidden dependency or bug data.
      const {lease,context:{snapshotId}}=saved.result
      const current=ctx.dispatch('automation.context',{id:run.id,workId:run.workId,lease,snapshotId})
      if(current.stale){
        saved.result.context={snapshotId,stale:true}
        saved.result.item={id:run.workId,revision:run.workRevision}
        saved.result.run.conflicts=[]
      }else saved.result=withExecutionGuides(saved.result)
    }
  }
  return {result:saved.result,revision:Number(saved.revision)}
}
export async function operationResult(db:Database,req:FastifyRequest){
  return transaction(db,async conn=>{
    const {ctx}=await scope(conn,req)
    const opId=z.object({operationId:operation}).parse(req.params).operationId
    return await previous(conn,ctx,req,opId)??fail(404,'未找到操作结果','NOT_FOUND')
  })
}
export async function execute(db:Database,req:FastifyRequest){
  const {type,payload,operationId,expectedActorId}=command.parse(req.body)
  const hash=digest(JSON.stringify([type,stable(payload)]))
  return transaction(db,async conn=>{
    const readOnly=readCommands.has(type)
    const heartbeat=type==='agent.heartbeat'
    const {ctx,revision:initial}=await scope(conn,req,heartbeat?'heartbeat':!readOnly)
    // An old tab may still hold a draft when another account replaces its session cookie.
    if(expectedActorId && expectedActorId!==ctx.actor.id)fail(403,'登录账号已变更，请刷新后再操作','ACCOUNT_CHANGED')
    if(type==='knowledge.read'){
      const result=readKnowledge(ctx,payload,target=>{
        // The work filter is a convenience, never a separate route to a hidden item.
        const {detail}=automation.workData({...ctx,data:structuredClone(ctx.data)},target)
        return detail ? {item:detail.item,req:detail.requirement} : undefined
      })
      return {revision:initial,result}
    }
    if(type==='memory.search')return {revision:initial,result:projectMemory(ctx,payload)}
    if(type==='agent.discussionTargets'||type==='automation.inspect')return {revision:initial,result:ctx.dispatch(type,payload)}
    if(type==='automation.context')return {revision:initial,result:withExecutionGuides(ctx.dispatch(type,payload))}
    if(heartbeat){
      const prior=await previous(conn,ctx,req,operationId,hash)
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
    const prior=await previous(conn,ctx,req,operationId,hash)
    if(prior)return prior
    if(!readOnly)authorize(ctx.actor,type,payload,ctx.data)
    const skill=type.startsWith('skill.')||(type==='automation.execute'&&payload.command==='skill.use')
    if(skill)await readCatalog(conn,ctx,readOnly?undefined:type)
    if(!readOnly)await resolveBugMedia(conn,ctx,type,payload)
    if(!readOnly)await resolveRequirementAttachments(conn,ctx,type,payload)
    const mention=type==='agent.ackMention'
    const receipt=mention||type==='agent.ackDecision'||type==='decision.ack'
    if(receipt)automation.guard(ctx,type,payload)
    const duplicate=receipt&&!(mention?acknowledgeMention(ctx,payload):acknowledge(ctx,type,payload))
    const result=receipt?null:(ctx.dispatch(type,payload)??null)
    if(readOnly || (type==='automation.next'&&result===null))return {revision:initial,result}
    if(skill)await commitCatalog(conn,ctx,type,result)
    const revision=duplicate?initial:await store(conn,ctx,type,payload.id??result?.id??result?.run?.workId)
    await conn.query('INSERT INTO df_operation(project_id,principal_id,operation_id,command,fingerprint,result,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',[ctx.projectId,ctx.actor.id,operationId,type,hash,JSON.stringify(ctx.actor.kind==='agent'?sealReceipt(req,operationId,result):result),revision])
    return {result:type==='automation.claim'||type==='automation.next'?withExecutionGuides(result):result,revision}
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
      await conn.query('INSERT INTO df_session (digest,principal_id,project_id,expires_at) VALUES($1,$2,$3,$4)',[digest(token),agentId,ctx.projectId,input.expiresAt])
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
      const agent={...publicMember,capabilities:[...new Set(grant.capabilities)],expiresAt:grant.expiresAt,issuedBy:user.id,issuedByName:user.name,createdAt:ctx.now,...(grant.memory?{memory:true}:{}),...(grant.knowledge?.length?{knowledge:grant.knowledge}:{})}
      ctx.data.agents.push(agent)
      await conn.query('INSERT INTO df_session (digest,principal_id,project_id,expires_at) VALUES($1,$2,$3,$4)',[digest(token),id,ctx.projectId,agent.expiresAt])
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
