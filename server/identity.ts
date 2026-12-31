import {extraRolesSql} from './member-roles.ts'
import {randomBytes,scrypt,createHash,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {z} from 'zod'
import {fail,uid,emptyData,type Actor,type ProjectData} from './core.ts'
import type {Connection,Database} from './db.ts'
import type {FastifyRequest} from 'fastify'

const stretch=promisify(scrypt)
export const secret=()=>randomBytes(32).toString('base64url')
export const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
// The remote gateway is a transport for this same project grant. Separate
// the audience at lookup too, including on routes outside project scope.
export const agentDigest=(token:string,resource?:string)=>digest(resource===undefined?token:JSON.stringify(['mcp',resource,token]))
export const username=z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/)
export const display=z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F]+$/)
export const password=z.string().min(10).max(128)
export const projectBody=z.strictObject({name:z.string().trim().min(1).max(40),prefix:z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,9}$/)})
export type Access={platform_admin:boolean;id:string;kind:'human'|'agent';name:string;project_id:string|null;expires_at:Date;digest:string}
export async function hashPassword(value:string){
  const salt=secret()
  return salt+':'+(await stretch(value,salt,64) as Buffer).toString('base64')
}
export async function matches(value:string,encoded:string){
  const [salt,hash]=encoded.split(':')
  const input=await stretch(value,salt,64) as Buffer
  return timingSafeEqual(input,Buffer.from(hash,'base64'))
}
export function sessionDigest(req:FastifyRequest){
  const auth=req.headers.authorization
  if(auth){
    const resource=req.headers['x-devflow-mcp-resource']
    if(resource!==undefined&&(typeof resource!=='string'||!resource||resource.length>512))fail(401,'远程 MCP 地址不匹配','UNAUTHENTICATED')
    return agentDigest(/^Bearer ([a-zA-Z0-9_-]+)$/.exec(auth)?.[1] || '',resource)
  }
  const name=req.server.getDecorator<string>('devflowCookie')
  return digest(req.headers.cookie?.split(';').find(s=>s.trim().startsWith(name+'='))?.split('=')[1]??'')
}
export async function session(db:Database|Connection,req:FastifyRequest):Promise<Access>{
  const {rows:[a]}=await db.query<Access>('SELECT p.id,p.name,p.kind,p.platform_admin,s.project_id,s.expires_at,s.digest FROM df_session s JOIN df_principal p ON p.id=s.principal_id WHERE s.digest=$1 AND p.disabled_at IS NULL AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()',[sessionDigest(req)])
  if(!a)fail(401,'请重新登录或检查授权','UNAUTHENTICATED')
  return a
}
export async function projectList(db:Database,a:Access){
  return (await db.query(`SELECT p.id,p.name,p.prefix,m.role,${extraRolesSql},m.profile_id,r.name AS profile_name FROM df_member m JOIN df_project p ON m.project_id=p.id LEFT JOIN df_access_role r ON r.id=m.profile_id WHERE m.principal_id=$1 AND m.active AND ($2::uuid IS NULL OR p.id=$2) ORDER BY p.created_at`,[a.id,a.project_id])).rows.map(({extra_roles,profile_id,profile_name,...project})=>extra_roles?{...project,roles:[{role:project.role,profileId:profile_id,profileName:profile_name},...extra_roles]}:project)
}
export async function createProject(conn:Connection,owner:Actor,name:string,prefix:string,state:ProjectData=emptyData()){
  const id=uid()
  state.members.unshift({id:owner.id,role:'admin',name:owner.name,kind:'human'})
  await conn.query('INSERT INTO df_project(id,name,prefix,state) VALUES($1,$2,$3,$4)',[id,name,prefix,state])
  await conn.query('INSERT INTO df_member(project_id,principal_id,role,name) VALUES($1,$2,$3,$4)',[id,owner.id,'admin',owner.name])
  await conn.query('INSERT INTO df_event(project_id,principal_id,revision,command) VALUES($1,$2,1,$3)',[id,owner.id,'project.create'])
  return {name,prefix,id,role:'admin'}
}
