import {fail,type Actor,type ProjectData} from './core.ts'
import {combinedRoles,groups,permitted,permitsDuty,permitsParticipation} from '../src/roles.ts'
export {groups,available,bases,delegatableCapabilities,isAutomationManager} from '../src/roles.ts'
function required(type:string,p:Record<string,any>,data?:ProjectData){
  const [area,action]=type.split('.')
  if(['project.radii','requirement.read','requirement.readNotices','requirement.readRejection','requirement.readTestDate','decision.ack','version.confirm','automation.complete'].includes(type))return []
  switch(area){
    case 'scenario':return ['verify']
    case 'discussion':return ['discuss']
    case 'requirement':
      if(action==='claim'||action==='deliver'||action==='finish')return []
      if(['comment','assist','resume'].includes(action))return ['discuss']
      if(action==='prototype')return ['request']
      if(action==='merge'||action==='unmerge')return ['request','decide','plan']
      if(action==='accept')return ['accept']
      if(action==='move'&&p.stage==='待测试'&&p.before===undefined){
        const r=data?.requirements.find(r=>r.id===p.id)
        if(!r?.hold&&r?.stage==='已验收')return ['accept']
        if(!r?.hold&&r?.stage==='联调中')return ['verify']
      }
      if(action==='create'||action==='edit')return action==='create'&&(p.version||p.owner||p.urgent)?['request','plan']:['request']
      if(['reject','restore'].includes(action))return ['decide']
      return ['plan']
    case 'decision':return [action==='create'||(action==='manage'&&p.action==='提交补证')?'discuss':'decide']
    case 'task':
      if(['claim','deliver','read','plan','edit'].includes(action))return []
      if(action==='reassign')return ['plan']
      if(['assist','resume'].includes(action))return ['discuss']
      if(['create','dependencies','handoff'].includes(action))return ['plan']
      if(['integrate','verify','invalidate','changeBasis','reviewImpact'].includes(action))return ['verify']
      if(action==='feedback')return ['accept']
      return ['develop']
    case 'proposal':return [['create','import','prototype'].includes(action)?'proposal':'decide']
    case 'bug':
      if(action==='observe')return ['bug']
      if(['claim','fix'].includes(action))return ['develop']
      if(action==='handoff')return ['plan']
      if(action==='retest')return ['verify']
      return ['bug']
    case 'version':return [['release','transition','approveRollout','revokeRollout'].includes(action)?'publish':'version']
    case 'skill':return action==='grant'?['author','delegate']:[['install','use','check'].includes(action)?'skill':'author']
    case 'knowledge':case 'agent':case 'automation':return ['delegate']
    default:return ['unknown']
  }
}
export function authorize(actor:Actor,type:string,p:Record<string,any>={},data?:ProjectData){
  if(type==='project.radii'){
    if(actor.kind!=='human'||actor.platformAdmin!==true)fail(403,'仅平台管理员可修改组件圆角','FORBIDDEN')
    return
  }
  if(actor.kind!=='human'||(!actor.roles?.length&&!actor.profileId)||actor.role==='admin')return
  const has=(key:string)=>permitted(actor,key)
  // Check the sender before forCommand narrows a multi-role account to its
  // authoring role. Keeping an existing mention does not send a new message.
  if(['requirement.create','requirement.edit','bug.create','bug.edit','bug.observe'].includes(type)&&
      Array.isArray(p.bodyMarks?.mentions)&&p.bodyMarks.mentions.length&&!has('discuss')){
    const kept=type==='requirement.edit'?data?.requirements.find(r=>r.id===p.id)?.bodyMarks?.mentions:
      type==='bug.edit'?data?.bugs.find(b=>b.id===p.id)?.bodyMarks?.mentions:undefined
    if(p.bodyMarks.mentions.some((m:{id?:string})=>!kept?.some((old:{id:string})=>old.id===m?.id)))
      fail(403,'当前项目角色未获讨论权限，不能发送点名提醒','ROLE_PERMISSION')
  }
  // Project participation covers one's own work only. Keep scheduling,
  // managing others, verification and agent delegation independently gated.
  if(type==='bug.retest'&&permitsParticipation(actor,'verify'))return
  if(type==='requirement.move'&&permitsParticipation(actor,'plan')&&(!p.id||data?.requirements.some(r=>r.id===p.id&&r.hold?.owner===actor.name)))return
  if(type==='task.create'||type==='requirement.testDate'){
    const id=type==='task.create'?p.req:p.id
    if(data?.requirements.some(r=>r.id===id&&r.owner===actor.name))return
  }
  if(type==='requirement.resume'&&p.outcome==='withdraw'&&data?.requirements.some(r=>r.id===p.id&&r.hold?.byId===actor.id))return
  if(type==='task.reassign'&&data?.requirements.some(r=>r.owner===actor.name&&r.tasks.some((t:{id:string})=>t.id===p.id)))return
  if(type==='task.resume'&&p.outcome==='withdraw'&&data?.requirements.some(r=>r.tasks.some((t:any)=>t.id===p.id&&t.assists?.at(-1)?.byId===actor.id)))return
  if(type==='task.handoff'&&data?.requirements.some(r=>r.tasks.some((t:{id:string,owner:string})=>t.id===p.id&&t.owner===actor.name)))return
  // Either duty can reach the command. resources.ts checks each duty against
  // its own side of the overlap, including the other task in a negotiation.
  if(type==='task.resources'||type==='task.negotiate'){
    if(has('plan')||has('develop'))return
    fail(403,'当前项目角色未获任务协调或开发授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='automation.maintenance'){
    if((permitsDuty(actor,'delegate','pm'))||(permitsDuty(actor,'develop','dev')))return
    fail(403,'当前项目角色未获维护任务授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='automation.pause'||type==='automation.takeover'||type==='automation.requeue'){
    if(permitsDuty(actor,'delegate','pm'))return
    const run=data?.runs?.find((r:any)=>r.id===p.id)
    if(type==='automation.pause'&&run&&data?.agents?.some((a:any)=>a.id===run.agentId&&a.issuedBy===actor.id))return
    if(run){
      if(run.action==='verify'){if(permitsDuty(actor,'verify','qa'))return}
      else if(run.action==='plan'){if(permitsDuty(actor,'plan','dev'))return}
      else if(permitsDuty(actor,'develop','dev'))return
    }else if((permitsDuty(actor,'verify','qa'))||(permitsDuty(actor,'develop','dev')||permitsDuty(actor,'plan','dev')))return
    fail(403,'当前项目角色未获此运行管理授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='knowledge.grant'&&data?.agents.some(a=>a.id===p.agentId&&a.issuedBy===actor.id))return
  if(type==='skill.revoke'){
    const install=data?.installs?.find((i:any)=>i.id===p.id)
    if(!install||install.userId===actor.id)return
    if(install.kind==='agent'){
      if(permitsDuty(actor,'delegate','pm'))return
      if(data?.agents?.some((a:any)=>a.id===install.userId&&a.issuedBy===actor.id))return
    }
    fail(403,'当前项目角色未获撤销此技能授权的权限，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='skill.grant'&&p.agentId&&data?.agents?.some((a:any)=>a.id===p.agentId&&a.issuedBy===actor.id)){
    if(has('skill'))return
    fail(403,'当前项目角色未获授权「技能使用与个人安装」，请联系平台管理员','ROLE_PERMISSION')
  }
  for(const key of required(type,p,data))if(!has(key)){
    const name=groups.find(g=>g[0]===key)?.[1]??'此操作'
    fail(403,'当前项目角色未获授权「'+name+'」，请联系平台管理员','ROLE_PERMISSION')
  }
}

export function forCommand(actor:Actor,type:string,p:Record<string,any>,data:ProjectData):Actor{
  if(!actor.roles?.length||actor.role==='admin')return actor
  const keys=required(type,p,data)
  if(keys.length===0||type==='bug.retest'||type.startsWith('automation.')||type.startsWith('skill.')||type.startsWith('knowledge.')||type==='task.resources'||type==='task.negotiate')return actor
  const roles=combinedRoles(actor).filter(grant=>keys.every(key=>permitsDuty(grant,key)))
  return {...actor,roles:roles.length?roles:[{role:'member',profileId:'restricted',permissions:[]}]}
}
