import type { Context } from '../core.ts'
import { agentCommands } from './contract.ts'
import { conflict, deny, findWork, frozen, lastRuns, rights, running, takenOver, workKey, type Row } from './queue.ts'

// Grant exactly one nested dispatch, tied to the server-created payload identity.
// A JSON caller cannot forge the permit or use an extra lease field on raw commands.
const permits = new WeakMap<object, { actor: string, project: string, type: string }>()
export function dispatch(ctx: Context, type: string, payload: Row) {
  permits.set(payload, { actor:ctx.actor.id, project:ctx.projectId, type })
  try { return ctx.dispatch(type, payload) }
  finally { permits.delete(payload) }
}
export function guard(ctx: Context, type: string, p: any): void {
  if (ctx.actor.kind === 'agent') {
    rights(ctx)
    // The root verifies the decision's current audience and revision, then
    // records the receipt separately from work ownership and lease commands.
    if (type === 'agent.ackDecision' || Object.hasOwn(agentCommands,type)) return
    const permit = permits.get(p)
    if (!permit || permit.type !== type || permit.project !== ctx.projectId || permit.actor !== ctx.actor.id) deny('请通过有效的自动化执行权操作')
    permits.delete(p)
    return
  }
  if (!p || !['requirement.assist','requirement.resume','requirement.deliver','requirement.finish','requirement.claim','requirement.testDate','task.create','task.edit','task.claim','task.plan','task.resume','task.deliver','task.integrate','task.verify',
    'bug.claim','bug.fix','bug.retest'].includes(type)) return
  const key = type === 'task.create' ? workKey('requirement',p.req) : workKey(type.split('.')[0],p.id)
  const reason=executionConflict(ctx,type,lastRuns(ctx).get(key))
  if(reason)conflict(reason)
}
function executionConflict(ctx:Context,type:string,current?:Row){
  if (!current) return ''
  if (current.state === running || frozen.includes(current.state)) return '工作存在未交回的执行权，请先核对并接管'
  if (current.state === '已接管' && current.action === 'verify' && ['bug.retest','task.verify','task.integrate'].includes(type)
      && ctx.actor.name !== current.takenBy && takenOver(current,findWork(ctx,current).item,ctx.data.events)) return '此轮验证已被其他成员接管'
  return ''
}

// Feedback is already authorized by its own command. Checking the lease must
// not consume another dispatch permit or give a product agent integration rights.
export function feedbackWait(ctx:Context,task:Row,runs=lastRuns(ctx)){
  return task.state==='已完成'?'':executionConflict(ctx,'task.integrate',runs.get(workKey('task',task.id)))
}
