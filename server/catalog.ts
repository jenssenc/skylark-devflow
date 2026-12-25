import {fail,type Context} from './core.ts'
import type {Connection} from './db.ts'
import {catalogDefaults} from './base-skills.ts'

// Consumers see only the reviewed definition. Project members, suggestions,
// replay cases, private history and installations never enter this table.
function publicFields(skill:Record<string,any>){
  const {id,slug,name,author,desc,type,source,scope,version,permissions,revision,updated}=skill
  return {id,slug,name,author,desc,type,source,scope,version,permissions,revision,updated,
    shared:true,state:'已发布'}
}

// Load only into the working copy. An install in another project is pinned
// to the publishing revision, even if a rollback restores the same version.
export async function readCatalog(conn:Connection,ctx:Context,writeType?:string){
  const lock=!writeType?'':publications.has(writeType)?' FOR UPDATE':' FOR SHARE'
  const {rows:[registry]}=await conn.query('SELECT publisher_id,revision FROM df_skill_registry'+lock)
  const {actor,data}=ctx
  if(actor.kind==='human')actor.canPublishSkills=actor.role==='admin'&&registry.publisher_id===actor.id
  const {rows}=await conn.query('SELECT definition FROM df_global_skill WHERE origin_id<>$1 ORDER BY slug',[ctx.projectId])
  const published=new Map(rows.map(row=>[row.definition.id,row.definition]))
  // Resolve defaults at read time for old, new, restored and team projects alike.
  // Installations below still bind a project, subject, revision and quota.
  for(const entry of catalogDefaults([...data.skills,...published.values()]))published.set(entry.id,entry)
  for(const install of data.installs){
    if(install.state!=='已安装')continue
    const agent=install.kind==='agent'&&data.agents.find(a=>a.id===install.userId)
    if(agent?.revokedAt){
      Object.assign(install,{state:'已撤销',revision:install.revision+1,revokedAt:agent.revokedAt})
    }else if([install.expiresAt,agent?.expiresAt].some(at=>at&&Date.parse(at)<=Date.parse(ctx.now))){
      Object.assign(install,{state:'已过期',revision:install.revision+1})
    }else if(install.catalogRevision!=null&&published.get(install.skill)?.revision!==install.catalogRevision){
      Object.assign(install,{state:'需重新授权',revision:install.revision+1})
    }
  }
  data.skills.push(...published.values())
  return Number(registry.revision)
}

const publications=new Set(['skill.create','skill.update','skill.rollback','skill.approve','skill.enable','skill.disable'])
export async function commitCatalog(conn:Connection,ctx:Context,type:string,skill:Record<string,any>){
  ctx.data.skills=ctx.data.skills.filter(s=>!s.shared)
  if(!publications.has(type))return
  if(skill.scope!=='全局'&&!skill.listed)return
  if(!ctx.actor.canPublishSkills)fail(403,'全局发布仅限实例管理员在所管理的项目中操作','FORBIDDEN')
  if(skill.scope==='全局'&&skill.state==='已发布'){
    // An old, local-only definition needs a new, explicitly published version.
    if(!skill.listed&&type!=='skill.create'&&type!=='skill.update')return
    const result=await conn.query(
      'INSERT INTO df_global_skill(skill_id,origin_id,slug,definition) VALUES($1,$2,$3,$4) '+
      'ON CONFLICT(slug) DO UPDATE SET definition=excluded.definition '+
      'WHERE df_global_skill.skill_id=excluded.skill_id AND df_global_skill.origin_id=excluded.origin_id',
      [skill.id,ctx.projectId,skill.slug,publicFields(skill)])
    if(!result.rowCount)fail(409,'全局目录已有同名来源标识','DUPLICATE')
    skill.listed=true
  }else{
    await conn.query('DELETE FROM df_global_skill WHERE skill_id=$1 AND origin_id=$2',[skill.id,ctx.projectId])
    if(skill.scope!=='全局')delete skill.listed
  }
  await conn.query('UPDATE df_skill_registry SET revision=revision+1')
}
