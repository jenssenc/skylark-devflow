import {z} from 'zod'
import {authorize} from './permissions.ts'
import {saveProjectRadii} from './appearance.ts'
import {sealReceipt,openReceipt} from './receipts.ts'
import {digest,session,secret,display,password,username,hashPassword} from './identity.ts'
import {type Actor,type Context,type ProjectData,uid,fail} from './core.ts'
import {transaction,type Database,type Connection} from './db.ts'
import * as automation from './automation/index.ts'
import {operationId as operation} from './automation/contract.ts'
import * as work from './work/index.ts'
import {captureScenario} from './work/scenarios.ts'
import {importSignals} from './work/signals.ts'
import {convert} from './work/discussion.ts'
import {archiveOutdatedGuide} from './work/requirements.ts'
import * as extra from './extra/index.ts'
import {acknowledge,checkDecision,manageDecision,notifyDecision} from './decision-notices.ts'
import {readCatalog,commitCatalog} from './catalog.ts'
import {projectMemory} from './project-memory.ts'
import type {FastifyRequest} from 'fastify'

const nameParams=z.object({id:z.uuid()})
const readCommands=new Set(['requirement.list','proposal.list','bug.list','version.list','skill.list','version.lookup','version.check','version.preview','skill.check','skill.stats','memory.search','automation.context'])
const command=z.strictObject({type:z.string().regex(/^[a-z]+\.[a-zA-Z]+$/),payload:z.record(z.string(),z.unknown()).default({}),operationId:operation,expectedActorId:z.uuid().optional()})
const person=z.strictObject({username,password,name:display,role:z.enum(['pm','dev','qa','release','member'])})
const agent=z.strictObject({name:display,capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(6),expiresAt:z.iso.datetime({offset:true}),memory:z.boolean().optional()})
  .refine(g=>!g.memory||g.capabilities.some(c=>['plan','develop','fix','verify'].includes(c)))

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
      automation.guard(ctx,type,p)
      if(type==='project.radii')return saveProjectRadii(ctx,p)
      if(type==='task.signal')return importSignals(ctx,p)
      if(type==='discussion.convert')return convert(ctx,p)
      if(type==='scenario.capture')return captureScenario(ctx,p)
      const group=type.split('.')[0]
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
    }}
  return ctx
}
export async function scope(conn:Connection,req:FastifyRequest,write=false){
  const {id}=nameParams.parse(req.params)
  const access=await session(conn,req)
  if(access.project_id && access.project_id!==id)fail(404,'项目不可用','NOT_FOUND')
  const {rows:[row]}=await conn.query('SELECT p.id,p.name,p.prefix,p.state,p.revision,m.role,m.profile_id,r.name AS profile_name,r.permissions FROM df_project p JOIN df_member m ON p.id=m.project_id LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE p.id=$1 AND m.principal_id=$2 AND m.active'+(write?' FOR UPDATE OF p':''),[id,access.id])
  if(!row)fail(404,'项目不可用','NOT_FOUND')
  if(write){
    // A writer may have waited behind a role change. Read both grants again
    // after taking the project lock, before dispatching any privileged operation.
    await session(conn,req)
    const {rows:[member]}=await conn.query('SELECT m.role,m.profile_id,r.name AS profile_name,r.permissions FROM df_member m LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE project_id=$1 AND principal_id=$2 AND active',[id,access.id])
    if(!member)fail(404,'项目不可用','NOT_FOUND')
    Object.assign(row,member)
  }
  const user:Actor={id:access.id,name:access.name,kind:access.kind,role:row.role}
  if(row.profile_id)Object.assign(user,{profileId:row.profile_id,profileName:row.profile_name,permissions:row.permissions??[]})
  if(access.kind==='agent'){
    const grant=row.state.agents.find((a:Actor)=>a.id===user.id)
    if(!grant||grant.revokedAt||Date.parse(grant.expiresAt)<=Date.now())fail(403,'授权已失效','FORBIDDEN')
    user.capabilities=grant.capabilities
    user.expiresAt=grant.expiresAt
  }
  const project={id,name:row.name,prefix:row.prefix,role:row.role}
  for(const r of row.state.requirements)if(r.guide&&r.history?.length)archiveOutdatedGuide(r)
  const ctx=projectContext(id,row.prefix,row.state,user)
  return {project,user,ctx,revision:Number(row.revision)}
}
export async function snapshot(db:Database,req:FastifyRequest){
  return transaction(db,async conn=>{
    const {project,user,ctx,revision}=await scope(conn,req)
    const catalogRevision=await readCatalog(conn,ctx)
    if(user.kind==='agent'&&ctx.data.agents.some(a=>a.id===user.id&&a.memory))user.memory=true
    const readers=new Set(ctx.data.agents.filter(a=>a.memory).map(a=>a.id))
    automation.publicData(ctx)
    if(user.kind==='human'){
      for(const a of ctx.data.agents)if(readers.has(a.id))a.memory=true
      if(!['admin','pm'].includes(user.role)||user.profileId&&!user.permissions?.includes('delegate'))ctx.data.installs=ctx.data.installs.filter(i=>i.userId===user.id)
      else if(user.role==='pm')ctx.data.installs=ctx.data.installs.filter(i=>i.userId===user.id||i.kind==='agent')
    }
    return {project,user,data:ctx.data,revision,...(user.kind==='human'?{catalogRevision}:{})}
  })
}
async function store(conn:Connection,ctx:Context,command:string,subject:unknown){
  const {rows:[{revision}]}=await conn.query('UPDATE df_project SET state=$1,revision=revision+1 WHERE id=$2 RETURNING revision',[ctx.data,ctx.projectId])
  await conn.query('INSERT INTO df_event(project_id,principal_id,revision,command,subject) VALUES($1,$2,$3,$4,$5)',[ctx.projectId,ctx.actor.id,revision,command,typeof subject==='string'?subject:null])
  return Number(revision)
}
function stable(x:any):any{
  if(Array.isArray(x))return x.map(stable)
  if(x && typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(key=>[key,stable(x[key])]))
  return x
}
async function previous(conn:Connection,ctx:Context,req:FastifyRequest,opId:string,hash?:string){
  const {rows:[saved]}=await conn.query(
    'SELECT o.fingerprint,o.result,o.revision,m.active AND o.revision>=m.receipt_floor AS allowed FROM df_operation o JOIN df_member m USING(project_id,principal_id) WHERE project_id=$1 AND principal_id=$2 AND operation_id=$3',
    [ctx.projectId,ctx.actor.id,opId])
  if(!saved)return null
  if(!saved.allowed)fail(403,'项目授权已变更，原操作结果不可再读取','RECEIPT_EXPIRED')
  if(hash && saved.fingerprint!==hash)fail(409,'该操作标识已用于另一项操作','IDEMPOTENCY_CONFLICT')
  if(ctx.actor.kind==='agent' && saved.result){
    saved.result=openReceipt(req,opId,saved.result)
    const run=saved.result.run??saved.result
    const view={...ctx,data:structuredClone(ctx.data)}
    automation.publicData(view)
    if(!view.data.runs.some(r=>r.id===run.id&&r.agentId===ctx.actor.id))fail(403,'当前授权无法读取此操作','FORBIDDEN')
    if(saved.result.lease && !view.data.runs.some(r=>r.id===run.id&&r.state==='运行中'))fail(409,'原执行权已经结束，请读取当前任务','LEASE_ENDED')
    if(saved.result.lease && saved.result.context){
      // A claim receipt must never replay now-hidden dependency or bug data.
      const {lease,context:{snapshotId}}=saved.result
      const current=ctx.dispatch('automation.context',{id:run.id,workId:run.workId,lease,snapshotId})
      if(current.stale){
        saved.result.context={snapshotId,stale:true}
        saved.result.item={id:run.workId,revision:run.workRevision}
        saved.result.run.conflicts=[]
      }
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
    const {ctx,revision:initial}=await scope(conn,req,!readOnly)
    // An old tab may still hold a draft when another account replaces its session cookie.
    if(expectedActorId && expectedActorId!==ctx.actor.id)fail(403,'登录账号已变更，请刷新后再操作','ACCOUNT_CHANGED')
    if(type==='memory.search')return {revision:initial,result:projectMemory(ctx,payload)}
    if(type==='automation.context')return {revision:initial,result:ctx.dispatch(type,payload)}
    // A successful transition changes the stage used to authorize it. Check
    // the receipt against the current grant before testing a new transition.
    const prior=await previous(conn,ctx,req,operationId,hash)
    if(prior)return prior
    if(!readOnly)authorize(ctx.actor,type,payload,ctx.data)
    const skill=type.startsWith('skill.')||(type==='automation.execute'&&payload.command==='skill.use')
    if(skill)await readCatalog(conn,ctx,readOnly?undefined:type)
    const receipt=type==='agent.ackDecision'||type==='decision.ack'
    if(receipt)automation.guard(ctx,type,payload)
    const duplicate=receipt&&!acknowledge(ctx,type,payload)
    const result=receipt?null:(ctx.dispatch(type,payload)??null)
    if(readOnly || (type==='automation.next'&&result===null))return {revision:initial,result}
    if(skill)await commitCatalog(conn,ctx,type,result)
    const revision=duplicate?initial:await store(conn,ctx,type,payload.id??result?.id??result?.run?.workId)
    await conn.query('INSERT INTO df_operation(project_id,principal_id,operation_id,command,fingerprint,result,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',[ctx.projectId,ctx.actor.id,operationId,type,hash,JSON.stringify(ctx.actor.kind==='agent'?sealReceipt(req,operationId,result):result),revision])
    return {result,revision}
  })
}
export async function membership(db:Database,req:FastifyRequest,action:'member'|'grant'|'revoke'){
  const memberInput=action==='member'?person.parse(req.body):null
  const pw=memberInput?await hashPassword(memberInput.password):null
  return transaction(db,async conn=>{
    const {ctx,user}=await scope(conn,req,true)
    if(user.kind!=='human'||!(user.role==='admin'||(action!=='member'&&user.role==='pm')))fail(403,'当前成员没有管理权限','FORBIDDEN')
    if(action!=='member')authorize(user,'agent.issue')
    if(action==='revoke'){
      const {agentId}=z.object({agentId:z.uuid()}).parse(req.params)
      const found=ctx.data.agents.find(a=>a.id===agentId)
      if(!found)fail(404,'没有此授权','NOT_FOUND')
      if(!found.revokedAt){
        found.revokedAt=ctx.now
        await conn.query('UPDATE df_session SET revoked_at=now() WHERE principal_id=$1 AND project_id=$2',[agentId,ctx.projectId])
        automation.revokeRuns(ctx,agentId)
        ctx.emit('agent.revoke',found)
        await store(conn,ctx,'agent.revoke',agentId)
      }
      return {revoked:true}
    }
    const id=uid()
    const grant=!memberInput?agent.parse(req.body):null
    const name=(memberInput?.name??grant!.name)
    if(ctx.data.members.some(m=>m.name===name))fail(409,'项目内已存在该名称','NAME_TAKEN')
    const role=memberInput?.role??'agent'
    const kind=grant?'agent':'human'
    const publicMember={id,name,role,kind} as Actor
    await conn.query('INSERT INTO df_principal (id,name,kind,username,password_hash) VALUES($1,$2,$3,$4,$5)',[id,name,kind,memberInput?.username??null,pw])
    await conn.query('INSERT INTO df_member (project_id,principal_id,role,name) VALUES($1,$2,$3,$4)',[ctx.projectId,id,role,name])
    ctx.data.members.push(publicMember)
    let result:any=publicMember
    if(grant){
      const ttl=Date.parse(grant.expiresAt)-Date.now()
      if(ttl<=0||ttl>90*86400000)fail(400,'授权需在未来 90 天内到期','INVALID_EXPIRY')
      const token='dfa_'+secret()
      const agent={...publicMember,capabilities:[...new Set(grant.capabilities)],expiresAt:grant.expiresAt,issuedBy:user.id,issuedByName:user.name,createdAt:ctx.now,...(grant.memory?{memory:true}:{})}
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

const memberRole=z.enum(['pm','dev','qa','release','member'])
const accessPayload=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('link'),username,name:display,role:memberRole}),
  z.strictObject({action:z.literal('role'),id:z.uuid(),role:memberRole,previous:memberRole}),
  z.strictObject({action:z.literal('remove'),id:z.uuid(),previous:memberRole}),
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
      data.members.push({...target,role:input.role})
    }else{
      id=input.id
      const member=data.members.find(m=>m.id===id)
      if(!member||member.kind!=='human'||member.example||member.role==='admin'||member.id===user.id)fail(403,'该成员不支持此操作','FORBIDDEN')
      if(member.profileId||member.disabled)fail(403,'此成员须由平台管理员调整','FORBIDDEN')
      if(member.role!==input.previous)fail(409,'项目角色已变更，请重新核对','REVISION_CONFLICT')
      await modifyMember(conn,ctx,member,input.action==='remove'?null:input.role)
    }
    const type='member.'+input.action
    ctx.emit(type,{id});await store(conn,ctx,type,id)
    return {id,action:input.action}
  })
}

// Both administration paths use the same handoff and delegation invariants.
export async function revokeIssued(conn:Connection,ctx:Context,id:string){
  for(const a of ctx.data.agents.filter(a=>a.issuedBy===id&&!a.revokedAt)){
    a.revokedAt=ctx.now
    await conn.query('UPDATE df_session SET revoked_at=now() WHERE project_id=$1 AND principal_id=$2',[ctx.projectId,a.id])
    automation.revokeRuns(ctx,a.id)
  }
}
export async function retireReceipts(conn:Connection,projectId:string,ids:string[]){
  await conn.query('UPDATE df_member m SET receipt_floor=p.revision+1 FROM df_project p WHERE m.project_id=p.id AND p.id=$1 AND m.principal_id=ANY($2::uuid[])',[projectId,ids])
}
export async function modifyMember(conn:Connection,ctx:Context,member:Actor,next:Actor['role']|null,profile?:{id:string;name:string;permissions:string[]}){
  const {data,projectId}=ctx
  const {id}=member,remove=next===null,role=next??member.role
  const canDecide=!remove&&['pm','admin'].includes(role)&&(!profile||profile.permissions.includes('decide'))
  const canSupply=!remove&&(!profile||profile.permissions.includes('discuss'))
  if(data.decisions.some(d=>d.state==='待决策'&&((!canSupply&&d.supplement?.actorId===id)||
    (!canDecide&&d.assignedId===id))))fail(409,'此成员仍有裁决或补证，请先转交或恢复裁决','DECISION_REQUIRED')
  if(remove&&data.versions.some(v=>!['已上线','复盘'].includes(v.state)&&v.signers?.includes(member.name)))fail(409,'该成员仍是待发布版本的指定签收人','SIGNER_REQUIRED')
  if(remove&&[...data.requirements.flatMap(r=>r.stage==='已上线'?[]:[r,...r.tasks]),...data.bugs,...data.maintenance].some(i=>(i.owner===member.name||i.helper===member.name)&&!['已完成','已关闭','已撤销'].includes(i.state)))fail(409,'请先交接该成员的在办工作','HANDOFF_REQUIRED')
  if(member.role==='admin'&&(remove||role!=='admin'))await ensureAdmin(conn,projectId,id)
  if(remove||member.role!==role||member.profileId!==profile?.id)await retireReceipts(conn,projectId,[id])
  await conn.query('UPDATE df_member SET active=$1,role=$2,profile_id=$3 WHERE project_id=$4 AND principal_id=$5',[!remove,role,profile?.id??null,projectId,id])
  if(remove){
    data.members=data.members.filter(m=>m.id!==id)
    for(const row of data.installs.filter(i=>i.userId===id&&i.state==='已安装'))Object.assign(row,{state:'已撤销',revision:row.revision+1,revokedAt:ctx.now})
  }else{
    member.role=role
    if(profile)Object.assign(member,{profileId:profile.id,profileName:profile.name,permissions:profile.permissions})
    else {delete member.profileId;delete member.profileName;delete member.permissions}
  }
  if(remove||!['admin','pm'].includes(role)||(profile&&!profile.permissions.includes('delegate')))await revokeIssued(conn,ctx,id)
}
export async function ensureAdmin(conn:Connection,projectId:string,id:string){
  const other=await conn.query("SELECT 1 FROM df_member m JOIN df_principal p ON m.principal_id=p.id WHERE project_id=$1 AND active AND role='admin' AND p.disabled_at IS NULL AND p.id<>$2",[projectId,id])
  if(!other.rowCount)fail(409,'请先为项目保留一位可登录的管理员','LAST_ADMIN')
}
