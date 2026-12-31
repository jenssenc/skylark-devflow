import {extraRolesSql,matchesRoles,saveExtras,setRoles,validateRoles} from './member-roles.ts'
import {grants,permitted,permitsDuty,type RoleGrant} from '../src/roles.ts'
import type {FastifyRequest} from 'fastify'
import {z} from 'zod'
import {fail,uid,type Context} from './core.ts'
import {session,username,password,display,hashPassword,type Access} from './identity.ts'
import {transaction,type Database,type Connection} from './db.ts'
import {hoursAvailable} from './optional-hours.ts'
import {available,bases,delegatableCapabilities,groups} from './permissions.ts'
import {projectContext,modifyMember,revokeIssued,ensureAdmin,retireReceipts,queueChange} from './projects.ts'

const base=z.enum(['member','pm','dev','qa','release'])
const role=z.enum(['member','pm','dev','qa','release','admin'])
const revision=z.number().int().positive()
const profile=z.strictObject({role,profileId:z.uuid().nullable(),profileRevision:revision.optional()})
const selection=z.union([profile,z.array(profile).min(1).max(64)]).nullable()
const payload=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('create'),username,password,name:display}),
  z.strictObject({action:z.literal('access'),id:z.uuid(),projectId:z.uuid(),previous:selection,next:selection}),
  z.strictObject({action:z.literal('account'),id:z.uuid(),revision,change:z.enum(['disable','enable','signout','promote','demote'])}),
  z.strictObject({action:z.literal('profile'),id:z.uuid().optional(),revision:revision.optional(),name:display,base,permissions:z.array(z.string().max(24)).max(groups.length)}),
  z.strictObject({action:z.literal('deleteProfile'),id:z.uuid(),revision}),
])
type Action=z.infer<typeof payload>
type Profile={id:string;name:string;base:keyof typeof bases;permissions:string[];revision:number}
type Account={id:string;name:string;username:string;disabled_at:Date|null;platform_admin:boolean;account_revision:number}
async function administrator(conn:Connection,req:FastifyRequest){
  const a=await session(conn,req)
  if(a.kind!=='human'||!a.platform_admin)fail(403,'仅平台管理员可以管理全站账号和角色','FORBIDDEN')
  return a
}
function conflict():never{return fail(409,'授权信息已变化，请刷新后重新确认','REVISION_CONFLICT')}
async function audit(conn:Connection,a:Access,action:string,subject:string,detail:string,project?:string){
  await conn.query('INSERT INTO df_admin_event(actor_id,action,subject,detail,project_id) VALUES($1,$2,$3,$4,$5)',[a.id,action,subject,detail,project??null])
}
export async function directory(db:Database,req:FastifyRequest){
  return transaction(db,async conn=>{
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    await administrator(conn,req)
    const users=(await conn.query(
      'SELECT id,name,username,created_at AS "createdAt",platform_admin AS "platformAdmin",account_revision AS revision,disabled_at as "disabledAt" FROM df_principal WHERE kind=$1 ORDER BY created_at,id',['human'])).rows
    const memberships=(await conn.query(`SELECT ${extraRolesSql},m.principal_id AS "userId",m.project_id AS "projectId",m.role,m.profile_id AS "profileId",r.revision AS "profileRevision" FROM df_member m LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE active AND role<>$1 ORDER BY project_id`,['agent'])).rows.map(({extra_roles,...row})=>extra_roles?{...row,roles:[{role:row.role,profileId:row.profileId,profileRevision:row.profileRevision},...extra_roles]}:row)
    const projects=(await conn.query('SELECT id,name,prefix FROM df_project ORDER BY created_at,id')).rows
    const profiles=(await conn.query('SELECT id,name,base,permissions,revision FROM df_access_role ORDER BY name,id')).rows
    const events=(await conn.query('SELECT e.id,e.created_at AS "createdAt",p.name AS actor,p.username,e.action,e.subject,e.detail,j.name AS project FROM df_admin_event e JOIN df_principal p ON p.id=e.actor_id LEFT JOIN df_project j ON j.id=e.project_id ORDER BY e.id DESC LIMIT 200')).rows
    // Keep existing role grants intact when the optional module is absent.
    return {users,memberships,projects,profiles,events,groups:hoursAvailable()?groups:groups.filter(([key])=>!key.startsWith('wh_')),bases}
  })
}
async function lockProject(conn:Connection,a:Access,id:string){
  const {rows:[p]}=await conn.query('SELECT id,name,prefix,state FROM df_project WHERE id=$1 FOR UPDATE',[id])
  if(!p)fail(404,'项目已不可用','NOT_FOUND')
  return projectContext(p.id,p.prefix,p.state,{id:a.id,kind:'human',name:a.name,role:'admin'})
}
async function commitProject(conn:Connection,ctx:Context,subject:string){
  // The platform admin need not be a member. Do not grant membership or
  // impersonate a local administrator to create a project activity entry.
  ctx.emit('access.changed',{id:subject})
  const {rows:[row]}=await conn.query('UPDATE df_project SET state=$2,revision=revision+1 WHERE id=$1 RETURNING revision',[ctx.projectId,ctx.data])
  await queueChange(conn,ctx,Number(row.revision),'access.changed',subject)
}
async function profileFor(conn:Connection,id:string,expected?:number){
  const {rows:[p]}=await conn.query<Profile>('SELECT * FROM df_access_role WHERE id=$1',[id])
  if(!p||p.revision!==expected)conflict()
  return p
}
async function setProfile(conn:Connection,a:Access,v:Extract<Action,{action:'profile'|'deleteProfile'}>){
  const old=v.id?await profileFor(conn,v.id,v.revision):undefined
  const id=v.id??uid()
  const members=(await conn.query('SELECT project_id,principal_id FROM df_member WHERE profile_id=$1 AND active UNION SELECT project_id,principal_id FROM df_member_role WHERE profile_id=$1 ORDER BY project_id',[id])).rows
  if(v.action==='deleteProfile'){
    if(members.length)fail(409,'仍有成员使用这个角色，请先调整项目授权','ROLE_IN_USE')
    await conn.query('DELETE FROM df_access_role WHERE id=$1',[id])
    await audit(conn,a,'删除角色',old!.name,'未分配给成员')
    return {id}
  }
  if(old&&old.base!==v.base)fail(409,'要改变基础职责，请另建角色并重新分配','BASE_CHANGED')
  const choices=available(v.base),allowed=choices.filter(key=>v.permissions.includes(key))
  if(allowed.length!==v.permissions.length||[...Object.values(bases),'平台管理员','管理员','项目管理员','外部 Agent'].includes(v.name))fail(400,'角色名已保留或包含基础职责之外的权限','INVALID_ROLE')
  // Give role editors a stable domain error instead of leaking the generic
  // database uniqueness message. The advisory lock in administer serializes
  // this check with every other account and role mutation.
  const {rows:[sameName]}=await conn.query<{id:string}>('SELECT id FROM df_access_role WHERE name=$1 AND id<>$2',[v.name,id])
  if(sameName)fail(409,'已有同名自定义角色，请换一个名称','ROLE_NAME_TAKEN')
  if(!old)await conn.query('INSERT INTO df_access_role (id,name,base,permissions) VALUES($1,$2,$3,$4)',[id,v.name,v.base,allowed])
  else{
    // Lock every affected project in the same order as account changes. Writers
    // re-read the profile after acquiring the row lock.
    for(const projectId of new Set<string>(members.map(m=>m.project_id))){
      const ctx=await lockProject(conn,a,projectId)
      const affected=ctx.data.members.filter(m=>grants(m).some(grant=>grant.profileId===id))
      if(old.permissions.some(k=>!allowed.includes(k)))await retireReceipts(conn,projectId,affected.map(m=>m.id))
      for(const m of affected){
        setRoles(m,grants(m).map(grant=>grant.profileId===id?{...grant,profileName:v.name,permissions:allowed}:grant))
        if(ctx.data.decisions.some(d=>d.state==='待决策'&&(
          (!permitsDuty(m,'decide','pm')&&d.assignedId===m.id)||
          (!permitted(m,'discuss')&&d.supplement?.actorId===m.id))))fail(409,ctx.prefix+' 的 '+m.name+' 仍有裁决或补证，请先转交或恢复裁决','DECISION_REQUIRED')
        const ceiling=delegatableCapabilities(m)
        await revokeIssued(conn,ctx,m.id,a=>!a.capabilities?.length||!a.capabilities.every((c:any)=>ceiling.includes(c)))
      }
      await commitProject(conn,ctx,id)
    }
    await conn.query('UPDATE df_access_role SET name=$1,permissions=$2,revision=revision+1 WHERE id=$3',[v.name,allowed,id])
  }
  const changes=groups.filter(([k])=>!!old?.permissions.includes(k)!==allowed.includes(k)).map(([k,n])=>(allowed.includes(k)?'＋':'−')+n)
  await audit(conn,a,old?'调整角色':'新建角色',v.name,[bases[v.base],...(old&&old.name!==v.name?['原名 '+old.name]:[]),...changes,members.length+' 条授权'].join(' · '))
  return {id}
}
async function assign(conn:Connection,a:Access,u:Account,v:Extract<Action,{action:'access'}>){
  const ctx=await lockProject(conn,a,v.projectId)
  const member=ctx.data.members.find(m=>m.id===u.id)
  const resolve=async (input:typeof v.next)=>{
    if(!input)return null
    const entries:RoleGrant[]=[]
    for(const ref of Array.isArray(input)?input:[input]){
      const selected=ref.profileId?await profileFor(conn,ref.profileId,ref.profileRevision):undefined
      if(selected&&selected.base!==ref.role)fail(400,'请核对角色的基础职责','INVALID_ROLE')
      entries.push(selected?{role:ref.role,profileId:selected.id,profileName:selected.name,permissions:selected.permissions}:{role:ref.role})
    }
    return validateRoles(entries)
  }
  const before=await resolve(v.previous)
  if(before?(!member||!matchesRoles(member,before)):!!member)conflict()
  const after=await resolve(v.next)
  if(!after&&!member)conflict()
  if(after&&u.disabled_at)fail(409,'请先启用该账号','DISABLED')
  const names:Record<string,string>={...bases,admin:'项目管理员'}
  const describe=(list:RoleGrant[])=>list.map(grant=>grant.profileName??names[grant.role]).join('、')
  const from=before?describe(before):'未加入'
  const to=after?describe(after):'移出项目'
  if(member)await modifyMember(conn,ctx,member,after)
  else if(after){
    if(ctx.data.members.some(m=>m.name===u.name))fail(409,'项目内已存在同名成员','NAME_TAKEN')
    const result=await conn.query('INSERT INTO df_member(project_id,principal_id,name,role,profile_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,principal_id) DO UPDATE SET role=excluded.role,active=true,profile_id=excluded.profile_id WHERE NOT df_member.active',[v.projectId,u.id,u.name,after[0].role,after[0].profileId??null])
    if(!result.rowCount)conflict()
    await saveExtras(conn,v.projectId,u.id,after)
    ctx.data.members.push(setRoles({id:u.id,kind:'human',name:u.name,role:'member'},after))
  }
  await commitProject(conn,ctx,u.id)
  await audit(conn,a,'调整项目授权',u.username,from+' → '+to,v.projectId)
}
async function changeAccount(conn:Connection,a:Access,u:Account,v:Extract<Action,{action:'account'}>){
  const op=v.change
  if(u.account_revision!==v.revision)conflict()
  if(op==='disable'||op==='enable'){
    const off=op==='disable'
    if(off===!!u.disabled_at)conflict()
    const {rows}=await conn.query('SELECT project_id FROM df_member WHERE principal_id=$1 AND active ORDER BY project_id',[u.id])
    for(const row of rows){
      const ctx=await lockProject(conn,a,row.project_id)
      const m=ctx.data.members.find(m=>m.id===u.id)
      if(!m)continue
      if(off){
        if(m.role==='admin')await ensureAdmin(conn,ctx.projectId,u.id)
        await retireReceipts(conn,ctx.projectId,[m.id])
        m.disabled=true
        await revokeIssued(conn,ctx,u.id)
      }else delete m.disabled
      await commitProject(conn,ctx,u.id)
    }
    await conn.query('UPDATE df_principal SET disabled_at=CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1',[u.id,off])
  }else if(op!=='signout'){
    if(u.disabled_at||u.platform_admin===(op==='promote'))conflict()
    await conn.query('UPDATE df_principal SET platform_admin=$1 WHERE id=$2',[op==='promote',u.id])
  }
  await conn.query('UPDATE df_principal SET account_revision=account_revision+1 WHERE id=$1',[u.id])
  await conn.query('UPDATE df_session SET revoked_at=now() WHERE principal_id=$1 AND revoked_at IS NULL',[u.id])
  const titles={disable:'停用账号',enable:'启用账号',signout:'退出全部会话',promote:'授予平台管理',demote:'撤销平台管理'}
  await audit(conn,a,titles[op],u.username,op==='disable'?'登录会话和该账号签发的 Agent 委托均已撤销':'需重新登录')
}
export async function administer(db:Database,req:FastifyRequest){
  const v=payload.parse(req.body)
  if(v.action==='create')await transaction(db,conn=>administrator(conn,req))
  const hash=v.action==='create'?await hashPassword(v.password):null
  return transaction(db,async conn=>{
    await conn.query('SELECT pg_advisory_xact_lock(714091124)')
    const a=await administrator(conn,req)
    if(v.action==='create'){
      const id=uid()
      await conn.query("INSERT INTO df_principal(id,name,username,kind,password_hash) VALUES($1,$2,$3,'human',$4)",[id,v.name,v.username,hash])
      await audit(conn,a,'新建账号',v.username,'未分配项目')
      return {id}
    }
    if(v.action==='profile'||v.action==='deleteProfile')return setProfile(conn,a,v)
    if(v.id===a.id)fail(403,'不能在平台管理中调整自己的授权或停用本人账号','SELF_MANAGEMENT')
    const {rows:[u]}=await conn.query<Account>("SELECT id,name,username,disabled_at,platform_admin,account_revision FROM df_principal WHERE id=$1 AND kind='human' FOR UPDATE",[v.id])
    if(!u)fail(404,'未找到该账号','NOT_FOUND')
    if(v.action==='access')await assign(conn,a,u,v)
    else await changeAccount(conn,a,u,v)
    return {id:u.id}
  })
}
