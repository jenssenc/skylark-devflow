import {fail,type Actor,type ProjectData} from './core.ts'
import type {Capability} from './automation/contract.ts'

// Custom profiles narrow human duties. Product invariants and ownership checks
// still apply independently in each handler, including nested dispatches.
export const bases={member:'项目成员',pm:'产品负责人',dev:'研发',qa:'测试',release:'发布负责人'}
const all=Object.keys(bases)
export const groups=[
  ['request','提出与编辑需求',all],['discuss','发表评论与请求协作',all],['proposal','提交提案与导入',all],
  ['bug','提交缺陷，产品和测试可跟进状态',all],['skill','技能使用与个人安装',all],
  ['plan','排期、拆分与任务协调',['pm','dev']],['decide','产品裁决与提案评审',['pm']],
  ['accept','产品验收与退回',['pm']],['develop','开发领取、交付与修复',['dev']],
  ['verify','联调提测、复核或独立验证（按职责）',['dev','qa','pm']],['version','维护版本与发布须知',['pm','release']],
  ['publish','版本状态变更，发布负责人可登记上线',['pm','release']],['author','维护技能与用例',['pm','dev','qa','release']],
  ['delegate','Agent 授权与自动化',['pm']],
  ['wh_log','填报和更正本人研发工时',all],['wh_summary','查看团队工时汇总与分析',['pm']],
  ['wh_detail','查看团队工时逐笔明细',['pm']],['wh_export','导出工时 Excel 工作簿',['pm']],
  ['wh_admin','配置工时规则与月度封存',['pm']],
] as const
export function available(base:string){return groups.filter(g=>(g[2] as readonly string[]).includes(base)).map(g=>g[0] as string)}
// Every active human project member can delegate external Agents, strictly bounded
// by their own account's current effective permissions in this project.
type Delegator=Pick<Actor,'kind'|'role'>&{disabled?:boolean,example?:boolean,profileId?:string|null,permissions?:string[]}
export function delegatableCapabilities(actor:Delegator):Capability[]{
  if(actor.kind!=='human'||actor.disabled||actor.example)return []
  const has=(key:string)=>actor.role==='admin'||!actor.profileId||actor.permissions?.includes(key)===true
  if(actor.role==='admin')return ['propose','request','schedule','plan','develop','verify','report','fix','accept','maintain','read']
  const list:Capability[]=[]
  if(has('proposal'))list.push('propose')
  if(actor.role==='pm'&&has('request'))list.push('request')
  if(actor.role==='pm'&&has('plan'))list.push('schedule')
  if(actor.role==='pm'&&has('delegate')){
    list.push('plan','develop','verify','report','fix')
    if(has('accept'))list.push('accept')
    list.push('maintain','read')
    return list
  }
  if((actor.role==='pm'||actor.role==='dev')&&has('plan'))list.push('plan')
  if(actor.role==='dev'&&has('develop'))list.push('develop')
  if(actor.role==='qa'&&has('verify'))list.push('verify')
  if(has('bug'))list.push('report')
  if(actor.role==='dev'&&has('develop'))list.push('fix')
  if(actor.role==='pm'&&has('accept'))list.push('accept')
  if(actor.role==='dev'&&has('develop'))list.push('maintain')
  list.push('read')
  return list
}
export function isAutomationManager(actor:Delegator){
  return actor.kind==='human'&&!actor.disabled&&!actor.example&&['pm','admin'].includes(actor.role)&&(!actor.profileId||actor.permissions?.includes('delegate')===true)
}
function required(type:string,p:Record<string,any>,data?:ProjectData){
  const [area,action]=type.split('.')
  if(['requirement.read','requirement.readRejection','requirement.readTestDate','decision.ack','version.confirm','automation.complete'].includes(type))return []
  switch(area){
    case 'scenario':return ['verify']
    case 'discussion':return ['discuss']
    case 'requirement':
      if(action==='claim'||action==='deliver')return []
      if(action==='comment')return ['discuss']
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
      if(action==='claim'||action==='deliver')return []
      if(['assist','resume'].includes(action))return ['discuss']
      if(['create','dependencies','handoff'].includes(action))return ['plan']
      if(['integrate','verify','invalidate','changeBasis','reviewImpact'].includes(action))return ['verify']
      if(action==='feedback')return ['accept']
      return ['develop']
    case 'proposal':return [['create','import'].includes(action)?'proposal':'decide']
    case 'bug':
      if(action==='observe')return ['bug']
      if(['claim','fix'].includes(action))return ['develop']
      if(action==='handoff')return ['plan']
      if(action==='retest')return ['verify']
      return ['bug']
    case 'version':return [['release','transition'].includes(action)?'publish':'version']
    case 'skill':return action==='grant'?['author','delegate']:[['install','use','check'].includes(action)?'skill':'author']
    case 'agent':case 'automation':return ['delegate']
    default:return ['unknown']
  }
}
export function authorize(actor:Actor,type:string,p:Record<string,any>={},data?:ProjectData){
  if(actor.kind!=='human'||!actor.profileId)return
  const has=(key:string)=>actor.permissions?.includes(key)===true
  // Project participation covers one's own work only. Keep scheduling,
  // managing others, verification and agent delegation independently gated.
  if(type==='task.create'||type==='requirement.testDate'){
    const id=type==='task.create'?p.req:p.id
    if(data?.requirements.some(r=>r.id===id&&r.owner===actor.name))return
  }
  if(type==='task.handoff'&&data?.requirements.some(r=>r.tasks.some((t:{id:string,owner:string})=>t.id===p.id&&t.owner===actor.name)))return
  // Either duty can reach the command. resources.ts checks each duty against
  // its own side of the overlap, including the other task in a negotiation.
  if(type==='task.resources'||type==='task.negotiate'){
    if(has('plan')||has('develop'))return
    fail(403,'当前项目角色未获任务协调或开发授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='automation.maintenance'){
    if((actor.role==='pm'&&has('delegate'))||(actor.role==='dev'&&has('develop')))return
    fail(403,'当前项目角色未获维护任务授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='automation.pause'||type==='automation.takeover'||type==='automation.requeue'){
    if(actor.role==='pm'&&has('delegate'))return
    const run=data?.runs?.find((r:any)=>r.id===p.id)
    if(type==='automation.pause'&&run&&data?.agents?.some((a:any)=>a.id===run.agentId&&a.issuedBy===actor.id))return
    if(run){
      if(run.action==='verify'){if(actor.role==='qa'&&has('verify'))return}
      else if(run.action==='plan'){if(actor.role==='dev'&&has('plan'))return}
      else if(actor.role==='dev'&&has('develop'))return
    }else if((actor.role==='qa'&&has('verify'))||(actor.role==='dev'&&(has('develop')||has('plan'))))return
    fail(403,'当前项目角色未获此运行管理授权，请联系平台管理员','ROLE_PERMISSION')
  }
  if(type==='skill.revoke'){
    const install=data?.installs?.find((i:any)=>i.id===p.id)
    if(!install||install.userId===actor.id)return
    if(install.kind==='agent'){
      if(actor.role==='pm'&&has('delegate'))return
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
