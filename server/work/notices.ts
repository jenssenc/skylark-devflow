import type { Context } from '../core.ts'
import type { Requirement, Task } from './model.ts'

// Expected test date notices are only actionable while the requirement is still
// scheduled and has not yet been submitted for test, accepted, or released.
export function testDateNoticeActive(r: { state?: string, stage?: string, testSubmittedAt?: string }) {
  return r.state === '已排期' && !r.testSubmittedAt && !['待测试', '已验收', '已上线'].includes(r.stage ?? '')
}

export function clearTestDateNotice(r: { testDateNotice?: { pending: string[] } }, actorId?: string) {
  if (!r.testDateNotice) return
  if (!actorId) {
    delete r.testDateNotice
    return
  }
  r.testDateNotice.pending = r.testDateNotice.pending.filter(id => id !== actorId)
}

export function clearBodyNotices(ctx: Context, kind: 'requirement' | 'bug', workId: string, actorId?: string) {
  if (!ctx.data.bodyNotices?.length) return
  const humanIds = actorId ? undefined : new Set(
    ctx.data.members.filter(m => m.kind === 'human').map(m => m.id),
  )
  for (const notice of ctx.data.bodyNotices) {
    if (notice.kind !== kind || notice.workId !== workId || notice.readAt) continue
    if (actorId ? notice.recipientId !== actorId : !humanIds!.has(notice.recipientId)) continue
    notice.readAt = ctx.now
  }
}

export function clearTaskNotices(
  ctx: Context,
  workIds: string[],
  options?: { actorId?: string, labels?: readonly string[] },
) {
  if (!ctx.data.taskNotices?.length || !workIds.length) return
  const ids = new Set(workIds)
  const labels = options?.labels ? new Set(options.labels) : undefined
  ctx.data.taskNotices = ctx.data.taskNotices.filter(n => {
    if (!ids.has(n.workId)) return true
    if (options?.actorId && n.recipientId !== options.actorId) return true
    if (labels && !labels.has(n.label)) return true
    return false
  })
}

export function clearRequirementLifecycleNotices(
  ctx: Context,
  r: { id?: string, tasks?: { id?: string }[], testDateNotice?: { pending: string[] } },
  terminal = false,
) {
  clearTestDateNotice(r)
  const ids = [r.id, ...(r.tasks ?? []).map(t => t.id)].filter((id): id is string => typeof id === 'string' && !!id)
  clearTaskNotices(ctx, ids)
  if (terminal && typeof r.id === 'string' && r.id) clearBodyNotices(ctx, 'requirement', r.id)
}

// Keep human notifications synced when the recipient handles the work item
// directly outside the bell, without altering external agent ack contracts.
export function acknowledgeActorWork(ctx: Context, r: Requirement, task?: Task) {
  if (ctx.actor.kind !== 'human') return
  clearTestDateNotice(r, ctx.actor.id)
  clearBodyNotices(ctx, 'requirement', r.id, ctx.actor.id)
  clearTaskNotices(ctx, task ? [r.id, task.id] : [r.id], { actorId: ctx.actor.id })
}
