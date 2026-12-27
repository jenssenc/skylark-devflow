import {permitted,permitsDuty} from '../../src/roles.ts'
import { uid, type Context } from '../core.ts'
import { active, allow, check, checkExecution, ensure, instant, list, pm, record, required, revision, stamp, taskById,
  text, touchTask, type Input, type Negotiation, type Occupation, type Requirement, type Resources, type Task } from './model.ts'

const key = (label: string) => label.trim().toLowerCase()
function distinct(labels: string[]) {
  const seen = new Set<string>()
  return labels.filter(label => !seen.has(key(label)) && seen.add(key(label)))
}
export function declaration(ctx: Context, p: Input, existing?: Task, claim = false): Resources {
  // A new claimant declares a fresh scope. Do not immediately expire a new
  // worktree, or silently revive unconfirmed labels from a previous window.
  const expired = claim && existing?.resourceUntil && Date.parse(existing.resourceUntil) <= Date.parse(ctx.now)
  const previous = expired ? undefined : existing
  const worktree = p.worktree === undefined ? previous?.worktree ?? '' : text(p.worktree, '工作树别名', 80)
  check(!worktree || /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(worktree), '工作树请使用别名，不要填写本机路径')
  const labels = list(p.resources, '工作范围')
  const prior = previous?.resources ?? []
  const resources = distinct(claim ? [...prior, ...labels] : p.resources === undefined ? prior : labels)
  const resourceUntil = p.resourceUntil === undefined ? previous?.resourceUntil ?? '' : instant(p.resourceUntil, '预计占用截止时间')
  if (p.resourceUntil !== undefined) check(!resourceUntil || Date.parse(resourceUntil) > Date.parse(ctx.now), '占用截止时间须晚于当前时间')
  return { worktree, resources, resourceUntil }
}
function occupation(t: Task): Occupation {
  return { id: t.id, owner: t.owner, resourceRevision: t.resourceRevision ?? 0,
    worktree: t.worktree ?? '', resources: [...(t.resources ?? [])], resourceUntil: t.resourceUntil ?? '' }
}
function occupied(ctx: Context, t: Task) {
  return !!t.owner && t.state !== '已完成' && (!t.resourceUntil || Date.parse(t.resourceUntil) > Date.parse(ctx.now))
}
export function noteDeclaration(ctx: Context, t: Task, reason: string) {
  if (!t.resources?.length && !t.worktree && !t.resourceUntil && !t.resourceHistory?.length) return
  t.resourceRevision = (t.resourceRevision ?? 0) + 1
  t.resourceHistory ??= []
  t.resourceHistory.push({ ...stamp(ctx), ...occupation(t), reason })
}
export function completeResources(ctx: Context, t: Task) {
  if (t.state !== '已完成' || (!t.worktree && !t.resources?.length)) return
  // Keep the original declaration visible, without reoccupying it on a future recheck.
  if (!t.resourceUntil || Date.parse(t.resourceUntil) > Date.parse(ctx.now)) t.resourceUntil = ctx.now
  noteDeclaration(ctx, t, '任务完成，结束占用')
}
function involved(ctx: Context, r: Requirement, t: Task) {
  const actor=ctx.actor
  const can=(key:string)=>permitted(actor,key)
  return (permitsDuty(actor,'plan','pm') || (permitsDuty(actor,'plan','dev') && actor.name===r.owner)) ||
    (can('develop') && actor.name===t.owner)
}
export function updateResources(ctx: Context, r: Requirement, t: Task, p: Input) {
  allow(involved(ctx, r, t), '仅任务负责人、需求协调人或产品负责人可修改工作范围')
  ensure(t.state !== '已完成', '已完成任务不再占用工作范围')
  checkExecution(ctx, t)
  const reason = required(p.reason, '更新原因')
  const next = declaration(ctx,p,t)
  check(next.worktree !== (t.worktree ?? '') || next.resourceUntil !== (t.resourceUntil ?? '') ||
    JSON.stringify(next.resources) !== JSON.stringify(t.resources ?? []), '工作范围没有变化')
  const previous = occupation(t)
  Object.assign(t, next)
  if (!t.resourceHistory?.length && (previous.worktree || previous.resources.length || previous.resourceUntil)) {
    // Preserve old declarations without attributing them to the current actor.
    t.resourceHistory = [{ ...previous, by: '', byId: '', time: '', reason: '变更前的历史声明' }]
  }
  noteDeclaration(ctx, t, reason)
}

function shared(left: Occupation, right: Occupation) {
  const other = new Set(right.resources.map(key))
  const common = left.resources.filter(label => other.has(key(label)))
  if (left.worktree && key(left.worktree) === key(right.worktree)) common.push('工作树/' + left.worktree)
  return distinct(common)
}
function sameSide(t: Task, row: Occupation) {
  return t.id === row.id && t.owner === row.owner && (t.resourceRevision ?? 0) === row.resourceRevision
}
export function negotiate(ctx: Context, r: Requirement, t: Task, p: Input) {
  check(t.id !== p.peer, '请选择另一个任务')
  const { r: parent, t: peer } = taskById(ctx, p.peer)
  allow(involved(ctx, r, t) || involved(ctx, parent, peer), '仅参与任务的负责人、协调人或产品负责人可协商')
  active(ctx, parent)
  revision(peer, p.peerRevision)
  ensure(occupied(ctx,t) && occupied(ctx,peer), '当前任务未占用资源，或占用已结束')
  const left = occupation(t), right = occupation(peer)
  const common = shared(left,right)
  ensure(common.length, '双方已无重叠范围')
  const state = p.state
  check(state === '协商中' || state === '已解除', '请选择协商状态')
  const reason = required(p.reason, '协商内容或解除依据')
  const last = t.negotiations?.findLast(n => (n.left.id === t.id ? n.right.id : n.left.id) === peer.id)
  if (state === '已解除' && last?.state === state) {
    const [a,b] = last.left.id === t.id ? [last.left,last.right] : [last.right,last.left]
    ensure(!sameSide(t,a) || !sameSide(peer,b), '本轮重叠提示已经解除')
  }
  const entry: Negotiation = { ...stamp(ctx), id: uid(), state, reason, common, left, right }
  for (const item of [t,peer]) {
    item.negotiations ??= []
    item.negotiations.push(entry)
    // An advisory discussion must not stale an active external client's lease.
    const run = ctx.data.runs.findLast(run => run.kind === 'task' && run.workId === item.id)
    if (run?.state !== '运行中') touchTask(ctx,item)
  }
  const action = '范围' + state + ' · ' + t.id + ' / ' + peer.id + ' · ' + reason
  const detail = { id: t.id, task: t.id, revision: t.revision, peer: peer.id, negotiation: entry.id, state }
  record(ctx,r,'task.negotiate',action,detail)
  if (parent !== r) record(ctx,parent,'task.negotiate',action,{ ...detail, id: peer.id, task: peer.id, revision: peer.revision, peer: t.id })
  return t
}
