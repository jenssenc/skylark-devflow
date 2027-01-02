import { receivesComment } from '../../src/types.ts'
import type { Context } from '../core.ts'
import { check, flag, requirements, text, type Input, type Requirement } from './model.ts'

// Project members have access to the shared working set. Agent discovery uses
// automation.publicData instead, with a narrower scope and queue-specific rules.
export function listRequirements(ctx: Context, p: Input) {
  const page = p.page === undefined ? 1 : p.page
  const pageSize = p.pageSize === undefined ? 50 : p.pageSize
  check(typeof page === 'number' && Number.isSafeInteger(page) && page >= 1 && page <= 1_000_000, '页码超出范围')
  check(typeof pageSize === 'number' && Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 200, '每页应有 1 到 200 项')
  const scope = text(p.scope, '需求范围', 16) || 'all'
  check(['all', 'pool', 'scheduled'].includes(scope), '需求范围无效')
  const version = text(p.version, '版本', 128), q = text(p.q, '关键词', 256).toLowerCase()
  const stage = text(p.stage, '阶段', 32), state = text(p.state, '状态', 32)
  const end = text(p.end, '涉及端', 128), tag = text(p.tag, '标签', 128)
  const owner = text(p.owner, '负责人', 128), by = text(p.author ?? p.by, '提出人', 128)
  const urgent = p.urgent === undefined ? undefined : flag(p.urgent, '加急')
  const unreadOnly = p.unread === undefined ? false : flag(p.unread, '未读')
  const start = (page - 1) * pageSize
  const items: (Requirement & { unread: number })[] = []
  const groups: Record<string, number> = {}
  let total = 0, unread = 0
  for (const r of requirements(ctx)) {
    // Original numbers remain addressable, but only their target is a planning item.
    if (r.mergedInto && (scope !== 'all' || state !== '已并入')) continue
    const scheduled = !!r.version && r.state === '已排期'
    if ((scope === 'pool' && scheduled) || (scope === 'scheduled' && !scheduled)) continue
    if ((version && r.version !== version) || (stage && (!scheduled || stage !== r.stage)) || (state && state !== r.state) ||
      (by && by !== r.author) || (tag && tag !== r.tag) || (urgent !== undefined && urgent !== r.urgent)) continue
    if (end && !r.ends.includes(end) && !r.tasks.some(t => t.end === end)) continue
    if (owner && owner !== (r.owner || '未指派') && !r.tasks.some(t => t.owner === owner)) continue
    if (q && ![r.id, r.title, r.author, r.owner, ...(r.mergedFrom ?? []).flatMap(old => [old.id, old.title, old.source]), ...r.tasks.flatMap(t => [t.id, t.title, t.owner])]
      .join(' ').toLowerCase().includes(q)) continue
    const comments = r.comments ?? []
    const waterline = Math.max(0, r.reads?.[ctx.actor.id] ?? 0)
    let count = 0
    for (let i = waterline; i < comments.length; i++) {
      const c = comments[i]
      if (receivesComment(c,ctx.actor)) count++
    }
    if (unreadOnly && count === 0) continue
    const group = scheduled ? r.stage : r.state
    groups[group] = (groups[group] ?? 0) + 1
    unread += count
    if (total >= start && items.length < pageSize) items.push({ ...r, unread: count })
    total++
  }
  return { items, total, groups, unread, page, pageSize }
}
