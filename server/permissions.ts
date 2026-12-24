import {fail,type Actor,type ProjectData} from './core.ts'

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
] as const
export function available(base:string){return groups.filter(g=>(g[2] as readonly string[]).includes(base)).map(g=>g[0] as string)}
function required(type:string,p:Record<string,any>,data?:ProjectData){
  const [area,action]=type.split('.')
  if(['requirement.read','requirement.readRejection','decision.ack','version.confirm','skill.revoke','automation.complete'].includes(type))return []
  switch(area){
    case 'scenario':return ['verify']
    case 'discussion':return ['discuss']
    case 'requirement':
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
  // Either duty can reach the command. resources.ts checks each duty against
  // its own side of the overlap, including the other task in a negotiation.
  if(type==='task.resources'||type==='task.negotiate'){
    if(actor.permissions?.includes('plan')||actor.permissions?.includes('develop'))return
    fail(403,'当前项目角色未获任务协调或开发授权，请联系平台管理员','ROLE_PERMISSION')
  }
  for(const key of required(type,p,data))if(!actor.permissions?.includes(key)){
    const name=groups.find(g=>g[0]===key)?.[1]??'此操作'
    fail(403,'当前项目角色未获授权「'+name+'」，请联系平台管理员','ROLE_PERMISSION')
  }
}
