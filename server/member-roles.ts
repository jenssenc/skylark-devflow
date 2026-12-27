import {z} from 'zod'
import {fail,type Actor} from './core.ts'
import type {Connection} from './db.ts'
import {grants,type RoleGrant} from '../src/roles.ts'

export const memberRole=z.enum(['pm','dev','qa','release','member'])
export const builtInSelection=z.array(memberRole).min(1).max(5).optional()
export const extraRolesSql=`(SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
  'role',mr.role,'profileId',mr.profile_id,'profileName',pr.name,'permissions',pr.permissions,
  'profileRevision',pr.revision)) ORDER BY mr.position)
  FROM df_member_role mr LEFT JOIN df_access_role pr ON pr.id=mr.profile_id
  WHERE mr.project_id=m.project_id AND mr.principal_id=m.principal_id) AS extra_roles`

export function roleKey(grant:RoleGrant){return grant.profileId??grant.role}
export function validateRoles(list:RoleGrant[]){
  if(!list.length||new Set(list.map(roleKey)).size!==list.length)fail(400,'请至少选择一个角色，不能重复分配','INVALID_ROLE')
  return [...list].sort((left,right)=>Number(right.role==='admin')-Number(left.role==='admin'))
}
export function builtIns(first:string,roles?:string[]){
  if(roles&&roles[0]!==first)fail(400,'请核对首个项目角色','INVALID_ROLE')
  return validateRoles((roles??[first]).map(role=>({role})))
}
export function matchesRoles(member:Actor,expected:RoleGrant[]){
  const current=grants(member).map(roleKey)
  return current.length===expected.length&&expected.every((item,index)=>current[index]===roleKey(item)&&grants(member)[index].role===item.role)
}
export function setRoles(member:Actor,list:RoleGrant[]){
  const primary=list[0]
  member.role=primary.role as Actor['role']
  delete member.roles
  delete member.profileId
  delete member.profileName
  delete member.permissions
  if(primary.profileId)Object.assign(member,{profileId:primary.profileId,profileName:primary.profileName,permissions:primary.permissions})
  if(list.length>1)member.roles=list
  return member
}
export function hydrateRoles(actor:Actor,row:any){
  const first:RoleGrant={role:row.role}
  if(row.profile_id)Object.assign(first,{profileId:row.profile_id,profileName:row.profile_name,permissions:row.permissions??[]})
  return setRoles(actor,[first,...(row.extra_roles??[])])
}
export async function saveExtras(conn:Connection,projectId:string,id:string,list:RoleGrant[]){
  await conn.query('DELETE FROM df_member_role WHERE project_id=$1 AND principal_id=$2',[projectId,id])
  for(const [position,grant] of list.entries()){
    if(position)await conn.query('INSERT INTO df_member_role(project_id,principal_id,position,role,profile_id) VALUES ($1,$2,$3,$4,$5)',[projectId,id,position,grant.role,grant.profileId??null])
  }
}
