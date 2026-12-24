import { fail, type Context } from '../core.ts'
import { allow, check, human, type Input } from './model.ts'
import { handleRequirement } from './requirements.ts'
import { handleTask } from './tasks.ts'
import { handleDecision } from './decisions.ts'
import { listRequirements } from './list.ts'

// The root authenticates the actor and calls automation.guard on every dispatch.
// Restrict the business commands independently of any caller-supplied role.
const technical = new Map<string, string[]>([
  ['requirement.claim', ['plan']], ['requirement.testDate', ['plan']], ['task.create', ['plan']], ['task.claim', ['develop']],
  ['task.deliver', ['develop']], ['task.assist', ['develop']], ['task.resume', ['develop']],
  ['task.integrate', ['verify']], ['task.verify', ['verify']], ['decision.create', ['plan', 'develop']],
  ['requirement.comment', ['plan', 'develop', 'verify', 'fix']],
])
// Ownership survives a role change so a manager can reconcile and hand off.
// It must not grant the former role's authority to start or advance work.
const workingRoles: Record<string, string[]> = {
  'task.create': ['pm','dev'], 'task.dependencies': ['pm','dev'], 'task.deliver': ['dev'],
  'task.resources': ['pm','dev'], 'task.negotiate': ['pm','dev'],
}
export function handle(ctx: Context, type: string, p: Input) {
  const { actor, data } = ctx
  allow(data.members.some(m => !m.disabled && m.id === actor.id && m.kind === actor.kind && m.role === actor.role && m.name === actor.name), '没有当前项目访问权限')
  if (actor.kind === 'agent') {
    const agent = data.agents.find(a => a.id === actor.id && a.name === actor.name)
    allow(agent && !agent.revokedAt && Date.parse(agent.expiresAt) > Date.parse(ctx.now) &&
      (!actor.expiresAt || Date.parse(actor.expiresAt) > Date.parse(ctx.now)) &&
      technical.get(type)?.some(c => agent.capabilities?.includes(c) && actor.capabilities?.includes(c)), '当前执行端未获得该动作授权')
  } else if (Object.hasOwn(workingRoles, type)) allow(human(ctx, ...workingRoles[type]))
  check(p && typeof p === 'object' && !Array.isArray(p), '参数应为对象')
  if (type === 'requirement.list') return listRequirements(ctx, p)
  if (type.startsWith('requirement.')) return handleRequirement(ctx, type, p)
  if (type.startsWith('task.')) return handleTask(ctx, type, p)
  if (type.startsWith('decision.')) return handleDecision(ctx, type, p)
  fail(400, '未支持的工作项操作', 'UNKNOWN_COMMAND')
}
