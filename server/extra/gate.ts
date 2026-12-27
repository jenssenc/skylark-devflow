import {hasDuty} from '../../src/roles.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '../core.ts'
import { latestCandidate, signedCandidate } from '../automation/autonomy.ts'
import { evidenceCurrent } from '../work/evidence.ts'
import { eligibleHuman, type Row } from './shared.ts'

export function planned(ctx: Context, version: Row): Row[] {
  return ctx.data.requirements.filter(r => r.version === version.name)
}
// A prior release is evidence for a shipped requirement only while the same
// acceptance, tasks and verified submissions are still attached to that release.
function accepted(ctx: Context, req: Row, previous: Row | undefined, archived: Row | undefined) {
  const sign = req.acceptance
  if(req.autonomy){
    const candidate=latestCandidate(ctx,req)
    if(!candidate || !signedCandidate(sign,candidate))return false
  }
  if (req.state !== '已排期' || req.hold || req.pendingDecisions?.length) return false
  if (archived) {
    if (req.stage !== '已上线' || !previous || req.release !== previous.id || archived.source !== req.source ||
        !isDeepStrictEqual(archived.acceptance, sign) || archived.tasks?.length !== req.tasks?.length) return false
  } else if (req.stage !== '已验收' || req.release) return false
  if (!sign?.by || sign.version !== req.version || sign.scopeRevision !== (req.scopeRevision ?? 1)) return false
  const tasks: Row[] = req.tasks ?? []
  if (!tasks.length || sign.tasks?.length !== tasks.length) return false
  const priorTasks = new Map<string, Row>(archived?.tasks.map((t: Row) => [t.id, t]))
  const signed = new Map<string, Row>(sign.tasks.map((t: Row) => [t.id, t]))
  const tasksOk = tasks.every(task => {
    const current = task.rounds?.at(-1)
    const s = signed.get(task.id)
    if (archived && !isDeepStrictEqual(priorTasks.get(task.id)?.delivery, current)) return false
    return current && s && s.code === current.code && s.build === current.build && s.round === current.round && s.tester === current.tester
  })
  if (!tasksOk) return false
  if (!sign.bugs?.length) return true
  const liveBugs = new Map<string, Row>(ctx.data.bugs.map((b: Row) => [b.id, b]))
  return sign.bugs.every((sb: Row) => {
    const live = liveBugs.get(sb.id)
    if (!live || live.req !== req.id || (live.task || '') !== (sb.task || '')) return false
    const last = live.rounds?.at(-1)
    const signedFix = archived ? live.rounds?.find((fix: Row) => fix.round === sb.round) : last
    if (!signedFix?.pass || signedFix.code !== sb.code || (signedFix.build || signedFix.code) !== sb.build ||
        signedFix.round !== sb.round || signedFix.tester !== sb.tester) return false
    if (archived && live.state === '已撤销') return true
    return live.state === '已关闭' && last?.pass === true && !!last.tester && last.round >= sb.round
  })
}
function verified(req: Row, task: Row) {
  const d = task.rounds?.at(-1)
  // Product acceptance and release must agree about per-criterion evidence,
  // including the last invalidation and the current API/schema/environment.
  return !task.pendingImpact && !task.pendingDecisions?.length && !task.helper &&
    d?.pass === true && d.checks?.at(-1)?.pass === true && evidenceCurrent(req, task)
}
export function relevantBugs(ctx: Context, scope: Row[]): Row[] {
  const reqs = new Set(scope.map(r => r.id))
  const tasks = new Set(scope.flatMap(r => r.tasks?.map((t: Row) => t.id) ?? []))
  return ctx.data.bugs.filter(b => (!b.req && !b.task) || reqs.has(b.req) || tasks.has(b.task))
}
function missingSignatures(ctx: Context, v: Row): string[] {
  const required: string[] = v.signers ?? []
  const current = ctx.data.members.filter(m => eligibleHuman(m,'version.confirm') && v.confirmations?.some((c: Row) =>
    c.noteRevision === v.noteRevision && c.by === m.name && (c.byId === m.id || (!v.signerIds && !c.byId))))
  if (required.length) return required.filter((name,i) => !current.some(m => m.name === name && (!v.signerIds || v.signerIds[i] === m.id)))
  return current.some(m => hasDuty(m,'release')) ? [] : ['发布负责人']
}

// Compute from the locked project snapshot on both check and release. Never use
// client counts, a prior check result or the proposal's state as release approval.
export function gate(ctx: Context, version: Row, scope = planned(ctx, version)) {
  const ids = scope.map(r => r.id)
  const tasks: Row[] = scope.flatMap(r => r.tasks ?? [])
  const waiting = new Set(ctx.data.decisions.filter(d => d.state === '待决策').map(d => d.req))
  const previous = version.release && ctx.data.releases.find(r => r.versionId === version.id && r.id === version.release)
  const archived = new Map<string, Row>(previous?.details?.map((r: Row) => [r.id, r]))
  const current = new Set(ids)
  const intact = !version.release || (previous?.build === version.build && previous?.requirements?.length > 0 &&
    previous.requirements.length === archived.size && previous.requirements.every((id: string) => current.has(id) && archived.has(id)))
  const unresolved = scope.filter(r => !accepted(ctx, r, previous, archived.get(r.id)) || waiting.has(r.id))
  // Keep the complete blocking set, in scope order, for release and older clients.
  // A completed stage alone is not proof of a valid acceptance for this build.
  const pending = unresolved.map(r => r.id)
  const recheckIds = unresolved.filter(r => r.stage === '已验收' || r.stage === '已上线').map(r => r.id)
  const missing = scope.flatMap(r => r.tasks?.length
    ? r.tasks.filter((t: Row) => !verified(r, t)).map((t: Row) => t.id) : [r.id])
  const related = relevantBugs(ctx, scope)
  const blocked = related.filter(b => b.block && !['已关闭', '已撤销'].includes(b.state)).map(b => b.id)
  const unsigned = missingSignatures(ctx, version)
  const hasNotes = Boolean(version.note?.trim() && version.noteRevision > 0)
  const open = ['进行中', '待发布'].includes(version.state)
  function check(key: string, label: string, ok: boolean, detail: string, ids: string[] = []) {
    return { key, label, ok, detail, ids }
  }
  const checks = [
    check('scope', '发布范围', open && intact && ids.length > 0, !open ? '版本已关闭或尚未开放' : !intact ? '上次发布的归档或需求范围不完整' : ids.length ? '共 ' + ids.length + ' 条需求' : '没有已排期的需求', ids),
    { ...check('acceptance', '产品验收', !!ids.length && !pending.length, pending.length ? '待验收或需复核签收 ' + pending.join('、') : ids.length ? '范围内需求均已验收' : '还没有需求', pending), recheckIds },
    check('evidence', '交付与独立验证', !!tasks.length && !missing.length, missing.length ? '缺少有效验证 ' + missing.join('、') : tasks.length ? '已核对 ' + tasks.length + ' 项交付' : '还没有交付记录', missing),
    check('bugs', '阻塞缺陷', !blocked.length, blocked.length ? '尚未解除 ' + blocked.join('、') : '没有未解除的阻塞', blocked),
    check('notes', '发布须知', hasNotes, hasNotes ? '当前修订 ' + version.noteRevision : '请填写发布须知'),
    check('confirmations', '须知确认', hasNotes && !unsigned.length, unsigned.length ? '等待确认 ' + unsigned.join('、') : hasNotes ? '已确认当前修订' : '请先填写须知'),
  ]
  const blockers = checks.filter(c => !c.ok).map(c => c.detail)
  const scopeRevision = createHash('sha256').update(JSON.stringify([
    version.id, version.revision, scope.map(r => [r.id, r.revision]),
    tasks.map(t => [t.id, t.revision]), related.map(b => [b.id, b.revision]),
  ])).digest('hex')
  return { ready: !blockers.length, checks, blockers, requirements: ids, scopeRevision, noteRevision: version.noteRevision }
}
