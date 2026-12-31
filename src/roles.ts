import type {Capability} from '../server/automation/contract.ts'

export const bases={member:'项目成员',pm:'产品',dev:'研发',qa:'测试',release:'发布负责人'}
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

export interface RoleGrant {
  role:string
  profileId?:string|null
  profileName?:string
  permissions?:string[]
}
export type RoleUser = Partial<RoleGrant> & {roles?:RoleGrant[],kind?:string,disabled?:boolean,example?:boolean}
export type RoleInput = RoleUser|string
export function grants(user:RoleInput):RoleGrant[]{
  if(typeof user==='string')return [{role:user}]
  return user.roles?.length?user.roles:[{role:user.role??'',profileId:user.profileId,profileName:user.profileName,permissions:user.permissions}]
}
export function hasDuty(user:RoleInput,...roles:string[]){
  return grants(user).some(grant=>grant.role==='admin'||roles.includes(grant.role))
}
export function permitsDuty(user:RoleInput,key:string,...roles:string[]){
  return grants(user).some(grant=>grant.role==='admin'||((!roles.length||roles.includes(grant.role))&&
    (grant.profileId?grant.permissions?.includes(key)===true:available(grant.role).includes(key))))
}
type HoursPermission = 'wh_log'|'wh_summary'|'wh_detail'|'wh_export'|'wh_admin'
export function hasWhPermission(user:RoleUser,key:HoursPermission){
  return user.kind==='human'&&!user.disabled&&permitsDuty(user,key)
}
export function allowsHours(user:(RoleUser & {workHours?:{enabled:boolean;installed?:boolean;planning:boolean;apply:boolean}})|null|undefined,
                            key:HoursPermission){
  return !!(user?.workHours?.installed&&user.workHours.enabled&&hasWhPermission(user,key))
}
export function permitted(user:RoleUser,key:string){
  return !user.disabled&&(user.roles?.length?permitsDuty(user,key):!user.profileId||user.permissions?.includes(key)===true)
}
export function permitsParticipation(user:RoleUser,key:'plan'|'verify'){
  return user.kind==='human'&&!user.disabled&&!user.example&&grants(user).some(grant=>!grant.profileId||grant.permissions?.includes(key))
}
export function roleNames(user:RoleUser,labels:Record<string,string>){
  return grants(user).map(grant=>grant.profileName||labels[grant.role]).join('、')
}
export function customRole(user:RoleUser){return grants(user).some(grant=>!!grant.profileId)}
export function combinedRoles(user:RoleUser){
  const byBase=new Map<string,RoleGrant>()
  for(const grant of grants(user)){
    const prior=byBase.get(grant.role)
    if(!prior||!grant.profileId)byBase.set(grant.role,grant)
    else if(prior.profileId)byBase.set(grant.role,{...prior,permissions:[...new Set([...(prior.permissions??[]),...(grant.permissions??[])])]})
  }
  return [...byBase.values()]
}
function capabilitiesOf(actor:RoleGrant):Capability[]{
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
export function delegatableCapabilities(actor?:RoleUser|null,roleOverride?:string):Capability[]{
  if(!actor||actor.kind!=='human'||actor.disabled||actor.example)return []
  if(!actor.roles?.length)return capabilitiesOf({...actor,role:roleOverride??actor.role??''})
  const granted=new Set(combinedRoles(actor).flatMap(capabilitiesOf))
  return capabilitiesOf({role:'admin'}).filter(cap=>granted.has(cap))
}
export function isAutomationManager(actor:RoleUser){
  return actor.kind==='human'&&!actor.disabled&&!actor.example&&permitsDuty(actor,'delegate','pm')
}
