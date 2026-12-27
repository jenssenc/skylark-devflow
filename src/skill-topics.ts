// A work condition narrows a project supplement. It never grants a capability
// or creates a separate installable Skill. Keep stored workRole values stable.
export const scenarios = {
  'handoff': {guide:'workspace',name:'冲突协调与任务接续',when:'有交接记录或工作范围冲突时'},
  'technical-plan': {guide:'review-helper',name:'技术方案与任务拆分',when:'领取需求拆分时'},
  'product-acceptance': {guide:'review-helper',name:'产品验收',when:'获准验收的产品人员查看已提测需求时'},
  'bug-fix': {guide:'branch-preview',name:'Bug 分析与修复',when:'领取 Bug 修复时，独立复测除外'},
  'integration': {guide:'branch-preview',name:'多端集成与联调',when:'多端、待联调或有前置任务的开发与验证时'},
  'test-deploy': {guide:'branch-preview',name:'测试环境部署',when:'开发、修复或维护涉及测试环境部署时'},
  'data-change': {guide:'branch-preview',name:'数据库与数据变更',when:'工作涉及数据库、数据迁移或表结构时'},
  'code-review': {guide:'test-review',name:'独立代码审查',when:'开发或独立验证涉及代码审查时'},
  'ux-review': {guide:'test-review',name:'UI 与用户体验验收',when:'开发、修复、验证或验收涉及界面时'},
  'performance': {guide:'test-review',name:'性能与稳定性检查',when:'工作涉及性能、容量或稳定性时'},
  'maintenance': {guide:'release-check',name:'自动巡检与维护',when:'领取维护或周期巡检时'},
  'incident-response': {guide:'release-check',name:'线上故障响应',when:'修复或维护涉及线上故障时'},
  'release-rollback': {guide:'release-check',name:'发布执行与回退',when:'维护涉及发布或回退时'},
  'knowledge-care': {guide:'docs-sync',name:'知识维护与经验沉淀',when:'工作涉及知识维护、复盘或 Skill 改进时'},
} as const

export type Scenario = keyof typeof scenarios
export type GuideSlug = typeof scenarios[Scenario]['guide']
export const scenarioKeys=Object.keys(scenarios) as Scenario[]
export const isScenario=(key:string):key is Scenario=>Object.hasOwn(scenarios,key)
export const scenariosFor=(slug:string)=>scenarioKeys.filter(key=>scenarios[key].guide===slug)
export const generalRoles={dev:'开发、修复与维护',qa:'测试与复测',pm:'需求评审与拆分'}
export const generalRoleWhen:Record<keyof typeof generalRoles,string>={
  dev:'执行开发任务、修复 Bug 或运行维护时',
  qa:'独立验证子任务或复测 Bug 时',
  pm:'拆分需求，或持产品权限评审、验收需求时',
}
export const workRoles = {
  ...generalRoles,
  ...Object.fromEntries(scenarioKeys.map(key=>[key,scenarios[key].name])) as Record<Scenario,string>,
}
export type WorkRole = keyof typeof workRoles
export const workRoleWhen=(role:string)=>isScenario(role)
  ? scenarios[role].when
  : Object.hasOwn(generalRoleWhen,role) ? generalRoleWhen[role as keyof typeof generalRoleWhen] : ''

// Keep the catalog query and the in-page filter on the same visible fields.
type SearchableSkill = {
  name?:string; desc?:string; author?:string; slug?:string; type?:string; builtin?:boolean; source?:string
  workRole?:WorkRole; instructions?:string[]; triggers?:string[]
}
export function matchesSkill(s:SearchableSkill, query:string) {
  const term=query.trim().toLowerCase()
  if(!term)return true
  const role=s.workRole && Object.hasOwn(workRoles,s.workRole) ? workRoles[s.workRole] : undefined
  const roleWhen=s.workRole ? workRoleWhen(s.workRole) : undefined
  const checks=s.builtin && s.slug ? scenariosFor(s.slug).flatMap(key=>[key,scenarios[key].name,scenarios[key].when]) : []
  return [s.name,s.desc,s.author,s.slug,s.type,s.source,s.workRole,role,roleWhen,...checks,s.instructions?.join(' '),s.triggers?.join(' ')]
    .join(' ').toLowerCase().includes(term)
}
