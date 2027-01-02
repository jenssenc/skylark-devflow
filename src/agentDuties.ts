// A role describes the current grant. It is never itself an authorization.
export const dutyActions={pm:['request','schedule','accept'],dev:['plan','develop','fix'],qa:['verify','report'],ops:['maintain']} as const
export type Duty=keyof typeof dutyActions|'reader'
export function agentDuties(actions:readonly string[]):Duty[]{
  const roles=(Object.keys(dutyActions) as (keyof typeof dutyActions)[]).filter(role=>
    dutyActions[role].some(action=>actions.includes(action)))
  return roles.length?roles:['reader']
}
export const dutyLabels:Record<Duty,string>={pm:'产品',dev:'研发',qa:'测试',ops:'运维',reader:'查阅'}
export const dutyGuide:Record<Duty,string>={
  pm:'先看需求缺口、待决问题和阻塞缺陷。核对现行规则与相似提案，有新依据再提建议。',
  dev:'对照原需求、验收条款、历史交付和前置依赖，先澄清矛盾，再开发、自测和交付。',
  qa:'从原需求和现行规则独立设计正反用例。逐条实测本轮构建，复测还要重走原失败步骤。',
  ops:'核对维护来源、影响范围和近期交付。恢复或回退前先查原操作和本次批准。',
  reader:'查看授权范围内的进展和点名，按原编号核对依据。',
}
