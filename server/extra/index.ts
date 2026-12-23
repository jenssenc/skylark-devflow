import type { Context } from '../core.ts'
import { bugCommand } from './bugs.ts'
import { proposalCommand } from './proposals.ts'
import { versionCommand } from './versions.ts'
import { skillCommand } from './skills.ts'
import { list } from './list.ts'
import { denied, record, unsupported } from './shared.ts'

export function handle(ctx: Context, type: string, p: any): any {
  const { actor } = ctx
  if (!ctx.data.members.some(m => !m.disabled && m.id === actor.id && m.name === actor.name && m.role === actor.role && m.kind === actor.kind)) denied('没有当前项目访问权限')
  const input = record(p)
  if (type.endsWith('.list')) return list(ctx, type, input)
  switch (type.split('.')[0]) {
    case 'bug': return bugCommand(ctx, type, input)
    case 'proposal': return proposalCommand(ctx, type, input)
    case 'version': return versionCommand(ctx, type, input)
    case 'skill': return skillCommand(ctx, type, input)
    default: return unsupported()
  }
}
