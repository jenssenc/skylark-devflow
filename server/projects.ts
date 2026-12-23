import {z} from 'zod'
import {sealReceipt,openReceipt} from './receipts.ts'
import {digest,session,secret,display,password,username,hashPassword} from './identity.ts'
import {type Actor,type Context,type ProjectData,uid,fail} from './core.ts'
import {transaction,type Database,type Connection} from './db.ts'
import * as automation from './automation/index.ts'
import * as work from './work/index.ts'
import {archiveOutdatedGuide} from './work/requirements.ts'
import * as extra from './extra/index.ts'
import {acknowledge,checkDecision,manageDecision,notifyDecision} from './decision-notices.ts'
import {readCatalog,commitCatalog} from './catalog.ts'
import {projectMemory} from './project-memory.ts'
import type {FastifyRequest} from 'fastify'

const nameParams=z.object({id:z.uuid()})
const operation=z.string().regex(/^[A-Za-z0-9:_.-]{1,128}$/)
const readCommands=new Set(['requirement.list','proposal.list','bug.list','version.list','skill.list','version.lookup','version.check','version.preview','skill.check','skill.stats','memory.search'])
const command=z.strictObject({type:z.string().regex(/^[a-z]+\.[a-zA-Z]+$/),payload:z.record(z.string(),z.unknown()).default({}),operationId:operation})
const person=z.strictObject({username,password,name:display,role:z.enum(['pm','dev','qa','release','member'])})
const agent=z.strictObject({name:display,capabilities:z.array(z.enum(automation.CAPABILITIES)).min(1).max(6),expiresAt:z.iso.datetime({offset:true}),memory:z.boolean().optional()})
  .refine(g=>!g.memory||g.capabilities.some(c=>['plan','develop','fix','verify'].includes(c)))

function projectContext(id:string,prefix:string,data:ProjectData,actor:Actor){
  const now=new Date().toISOString()
  const ctx:Context={data,prefix,actor,projectId:id,now,
    emit(type,detail){
      // Never copy a client payload, unredacted credentials or a run lease into activity.
      const event={id:uid(),type,by:actor.name,actorId:actor.id,time:now,subject:detail?.id??detail?.workId??'',revision:detail?.revision}
      data.events.push(event)
      if(data.events.length>300)data.events.splice(0,data.events.length-300)
    },
    dispatch(type,p){
      automation.guard(ctx,type,p)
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
  const {rows:[row]}=await conn.query('SELECT p.id,p.name,p.prefix,p.state,p.revision,m.role FROM df_project p JOIN df_member m ON p.id=m.project_id WHERE p.id=$1 AND m.principal_id=$2 AND m.active'+(write?' FOR UPDATE OF p':''),[id,access.id])
  if(!row)fail(404,'项目不可用','NOT_FOUND')
  if(write){
    // A writer may have waited behind a role change. Read both grants again
    // after taking the project lock, before dispatching any privileged operation.
    await session(conn,req)
    const {rows:[member]}=await conn.query('SELECT role FROM df_member WHERE project_id=$1 AND principal_id=$2 AND active',[id,access.id])
    if(!member)fail(404,'项目不可用','NOT_FOUND')
    row.role=member.role
  }
  const user:Actor={id:access.id,name:access.name,kind:access.kind,role:row.role}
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
      if(!['admin','pm'].includes(user.role))ctx.data.installs=ctx.data.installs.filter(i=>i.userId===user.id)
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
  const {rows:[saved]}=await conn.query('SELECT fingerprint,result,revision FROM df_operation WHERE project_id=$1 AND principal_id=$2 AND operation_id=$3',[ctx.projectId,ctx.actor.id,opId])
  if(!saved)return null
  if(hash && saved.fingerprint!==hash)fail(409,'该操作标识已用于另一项操作','IDEMPOTENCY_CONFLICT')
  if(ctx.actor.kind==='agent' && saved.result){
    saved.result=openReceipt(req,opId,saved.result)
    const run=saved.result.run??saved.result
    const view={...ctx,data:structuredClone(ctx.data)}
    automation.publicData(view)
    if(!view.data.runs.some(r=>r.id===run.id&&r.agentId===ctx.actor.id))fail(403,'当前授权无法读取此操作','FORBIDDEN')
    if(saved.result.lease && !view.data.runs.some(r=>r.id===run.id&&r.state==='运行中'))fail(409,'原执行权已经结束，请读取当前任务','LEASE_ENDED')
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
  const {type,payload,operationId}=command.parse(req.body)
  const hash=digest(JSON.stringify([type,stable(payload)]))
  return transaction(db,async conn=>{
    const readOnly=readCommands.has(type)
    const {ctx,revision:initial}=await scope(conn,req,!readOnly)
    if(type==='memory.search')return {revision:initial,result:projectMemory(ctx,payload)}
    const prior=await previous(conn,ctx,req,operationId,hash)
    if(prior)return prior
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
    const {ctx,user,project}=await scope(conn,req,true)
    if(user.kind!=='human'||user.role!=='admin')fail(403,'只有项目管理员可以管理成员','FORBIDDEN')
    const data=ctx.data
    let id:string
    if(input.action==='link'){
      const {rows:[target]}=await conn.query("SELECT id,name,kind FROM df_principal WHERE kind='human' AND username=$1 AND name=$2",[input.username,input.name])
      if(!target)fail(404,'未找到姓名与用户名均匹配的账号','NOT_FOUND')
      if(data.members.some(m=>m.id===target.id||m.name===target.name))fail(409,'项目中已有此成员或同名记录','CONFLICT')
      id=target.id
      await conn.query('INSERT INTO df_member(project_id,principal_id,role,name) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,principal_id) DO UPDATE SET role=excluded.role,active=true',[project.id,id,input.role,target.name])
      data.members.push({...target,role:input.role})
    }else{
      id=input.id
      const member=data.members.find(m=>m.id===id)
      if(!member||member.kind!=='human'||member.example||member.role==='admin'||member.id===user.id)fail(403,'该成员不支持此操作','FORBIDDEN')
      if(member.role!==input.previous)fail(409,'项目角色已变更，请重新核对','REVISION_CONFLICT')
      const remove=input.action==='remove'
      if(data.decisions.some(d=>d.state==='待决策'&&((remove&&d.supplement?.actorId===id)||
        ((remove||input.role!=='pm')&&d.assignedId===id))))fail(409,'此成员仍有裁决或补证，请先转交或恢复裁决','DECISION_REQUIRED')
      if(remove&&data.versions.some(v=>!['已上线','复盘'].includes(v.state)&&v.signers?.includes(member.name)))fail(409,'该成员仍是待发布版本的指定签收人','SIGNER_REQUIRED')
      if(remove&&[...data.requirements.flatMap(r=>r.stage==='已上线'?[]:[r,...r.tasks]),...data.bugs,...data.maintenance].some(i=>(i.owner===member.name||i.helper===member.name)&&!['已完成','已关闭','已撤销'].includes(i.state)))fail(409,'请先交接该成员的在办工作','HANDOFF_REQUIRED')
      const role=remove?member.role:input.role
      await conn.query('UPDATE df_member SET active=$1,role=$2 WHERE project_id=$3 AND principal_id=$4',[!remove,role,project.id,id])
      if(remove){
        data.members=data.members.filter(m=>m.id!==id)
        for(const row of data.installs.filter(i=>i.userId===id&&i.state==='已安装'))Object.assign(row,{state:'已撤销',revision:row.revision+1,revokedAt:ctx.now})
      }else member.role=role
      if(remove||role!=='pm')for(const a of data.agents.filter(a=>a.issuedBy===id&&!a.revokedAt)){
        a.revokedAt=ctx.now
        await conn.query('UPDATE df_session SET revoked_at=now() WHERE project_id=$1 AND principal_id=$2',[project.id,a.id])
        automation.revokeRuns(ctx,a.id)
      }
    }
    const type='member.'+input.action
    ctx.emit(type,{id});await store(conn,ctx,type,id)
    return {id,action:input.action}
  })
}
