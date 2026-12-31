import type { Context } from '../core.ts'
import type { Capability, Policy } from './contract.ts'
import type { Row, Work } from './queue.ts'

export type EffectivePolicy = Policy & {agentIds?:string[],limits?:{kind:string,id:string,revision:number}[],expiresAt?:string,restriction?:string,humanAcceptance?:boolean}
const modes = ['manual','mixed','auto']

// Build an index per snapshot or command. Do not cache across a policy change
// or merge a submitted override directly into the project grant.
export function policyForWork(ctx:Context, project:Policy) {
  const index = new Map<string,Row>()
  for (const row of ctx.data.itemPolicies ?? []) index.set(row.kind+'/'+row.id,row)
  return (work:Work,environment=work.item.incident?.environment??work.item.routine?.environment??work.req?.autonomy?.environment):EffectivePolicy => {
    if (!index.size) return project
    const keys = [work.kind+'/'+work.item.id]
    if (work.kind!=='requirement' && work.req) keys.push('requirement/'+work.req.id)
    if (work.kind==='bug' && work.task) keys.push('task/'+work.task.id)
    const effective:EffectivePolicy = {...project,limits:[]}
    for (const key of keys) {
      const p=index.get(key)
      if (!p) continue
      effective.limits!.push({kind:p.kind,id:p.id,revision:p.revision})
      if(p.humanAcceptance)effective.humanAcceptance=true
      if (p.paused) effective.paused=true
      if(p.expiresAt&&(!effective.expiresAt||Date.parse(p.expiresAt)<Date.parse(effective.expiresAt)))effective.expiresAt=p.expiresAt
      if(p.expiresAt&&!(Date.parse(p.expiresAt)>Date.parse(ctx.now)))effective.restriction='单项授权已到期'
      if(p.environments&&!p.environments.includes(environment))effective.restriction='当前环境未获单项授权'
      if(p.maxCost!=null){
        if(effective.maxCost!=null&&effective.costUnit!==p.costUnit)effective.restriction='单项与上级费用单位不一致'
        effective.maxCost=Math.min(effective.maxCost??Infinity,p.maxCost)
        effective.costUnit=p.costUnit
      }
      if(effective.restriction)effective.paused=true
      if (p.mode && modes.indexOf(p.mode)<modes.indexOf(effective.mode)) effective.mode=p.mode
      if (p.agentIds) effective.agentIds=effective.agentIds?.filter(id=>p.agentIds.includes(id)) ?? p.agentIds
      if (p.capabilities) effective.capabilities=effective.capabilities.filter(c=>p.capabilities.includes(c))
      for (const field of ['leaseSeconds','maxMinutes','maxRetries'] as const) {
        if (p[field]!==undefined) effective[field]=Math.min(effective[field],p[field])
      }
    }
    return effective
  }
}

export function permits(rules:EffectivePolicy, id:string, action:Capability) {
  return !rules.restriction&&rules.capabilities.includes(action) && (!rules.agentIds || rules.agentIds.includes(id))
}

export const isOpenVersion = (version:Row) => version.state==='进行中' || version.state==='待发布'
export function versionOpen(ctx:Context, name:string) {
  return ctx.data.versions.some(v=>v.name===name && isOpenVersion(v))
}

// Cost comes from a single cumulative meter, never from estimates or the sum
// of individual Skill receipts. A looser policy only affects the next lease.
export function costLimit(run:Row, policy:Policy) {
  const previous:number|null=run.maxCost ?? null
  const ceiling=policy.maxCost
  const mismatch=ceiling!=null && !!run.costUnit && run.costUnit!==policy.costUnit
  const maxCost=ceiling==null || mismatch ? previous : Math.min(previous ?? ceiling,ceiling)
  const costUnit:string=run.costUnit || (ceiling!=null ? policy.costUnit : '')
  const reached=maxCost===0 || (maxCost!=null && run.cost!=null && run.cost>=maxCost)
  const reason=mismatch ? '费用上限单位已变更，请核对本轮实际费用与现场' :
    reached ? '已达到单轮费用上限，请核对实际费用、外部作业和工作区' : ''
  return {maxCost,costUnit,reason}
}
