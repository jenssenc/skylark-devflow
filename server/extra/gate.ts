import {hasDuty} from '../../src/roles.ts'
import {contributed} from '../../src/work/coverage.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '../core.ts'
import { deliveryStatus, latestCandidate, signedCandidate, repairConflict } from '../automation/autonomy.ts'
import { assurance } from '../automation/assurance.ts'
import { rolloutState } from '../automation/rollout-state.ts'
import { evidenceCurrent } from '../work/evidence.ts'
import { eligibleHuman, type Row } from './shared.ts'

export function planned(ctx: Context, version: Row): Row[] {
  return ctx.data.requirements.filter(r => r.version === version.name)
}
function conflictingRepair(sign: Row, bug: Row) {
  return contributed(bug.rounds, sign.by, sign.byId, sign.issuedBy) || repairConflict(bug)
}
// Earlier signoffs omitted fixes with no commit. Only use the original
// timeline to flag a later reopening, never to manufacture a signed round.
function reopenedLegacyRepair(sign: Row, bug: Row) {
  const at = Date.parse(sign.time)
  if (!bug.rounds?.some((fix: Row) => fix.pass === true && !fix.code && Date.parse(fix.testedAt) <= at)) return false
  return bug.logs?.findLast((e: Row) => Date.parse(e.time) <= at)?.to === '已关闭' &&
    bug.logs.some((e: Row) => e.action === 'bug.reopen' && Date.parse(e.time) > at)
}
// A prior release is evidence for a shipped requirement only while the same
// acceptance, tasks and verified submissions are still attached to that release.
function accepted(ctx: Context, req: Row, previous: Row | undefined, archived: Row | undefined, liveBugs: ReadonlyMap<string,Row>, status?:ReturnType<typeof deliveryStatus>) {
  const sign = req.acceptance
  if(req.autonomy){
    const {candidate,proof,ready}=status??deliveryStatus(ctx,req)
    if(!ready||!candidate||!signedCandidate(sign,candidate)||proof.stamp!==sign.providerStamp)return false
  }
  if (req.state !== '已排期' || req.hold || req.pendingDecisions?.length) return false
  if (archived) {
    if (req.stage !== '已上线' || !previous || req.release !== previous.id || archived.source !== req.source ||
        !isDeepStrictEqual(archived.acceptance, sign) || archived.tasks?.length !== req.tasks?.length) return false
  } else if (req.stage !== '已验收' || req.release) return false
  if (!sign?.by || sign.version !== req.version || sign.scopeRevision !== (req.scopeRevision ?? 1)) return false
  const tasks: Row[] = req.tasks ?? []
  if (!tasks.length || sign.tasks?.length !== tasks.length) return false
  const priorTasks = archived && new Map<string, Row>(archived.tasks.map((t: Row) => [t.id, t]))
  const signed = new Map<string, Row>(sign.tasks.map((t: Row) => [t.id, t]))
  if (signed.size !== tasks.length || (priorTasks && priorTasks.size !== tasks.length)) return false
  const tasksOk = tasks.every(task => {
    // Recheck older unshipped approvals against the authors recorded at
    // submission. The original release snapshot must stay reproducible.
    if(!archived&&contributed(task.rounds,sign.by,sign.byId,sign.issuedBy))return false
    const current = task.rounds?.at(-1)
    const s = signed.get(task.id)
    if (priorTasks && !isDeepStrictEqual(priorTasks.get(task.id)?.delivery, current)) return false
    return current && s && s.code === current.code && s.build === current.build && s.round === current.round && s.tester === current.tester
  })
  if (!tasksOk) return false
  if (!sign.bugs?.length) return true
  return sign.bugs.every((sb: Row) => {
    const live = liveBugs.get(sb.id)
    if (!live || live.req !== req.id || (live.task || '') !== (sb.task || '')) return false
    if (!archived && conflictingRepair(sign, live)) return false
    const last = live.rounds?.at(-1)
    const signedFix = archived ? live.rounds?.find((fix: Row) => fix.round === sb.round) : last
    if (signedFix?.pass !== true || (signedFix.code ?? '') !== sb.code || (signedFix.build || signedFix.code || '') !== sb.build ||
        signedFix.round !== sb.round || signedFix.tester !== sb.tester) return false
    if (archived && live.state === '已撤销') return true
    return live.state === '已关闭' && last?.pass === true && !!last.tester && last.round >= sb.round
  })
}
// Reuse the release check on the same snapshot. A shipped item keeps its
// archived approval and is never sent back through pre-release withdrawal.
export function needsSignoffReview(ctx:Context,req:Row,liveBugs:ReadonlyMap<string,Row>,status:ReturnType<typeof deliveryStatus>){
  return req.stage==='已验收'&&!req.release&&!accepted(ctx,req,undefined,undefined,liveBugs,status)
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
export function gate(ctx: Context, version: Row, scope = planned(ctx, version), related = relevantBugs(ctx, scope)) {
  const ids = scope.map(r => r.id)
  const tasks: Row[] = scope.flatMap(r => r.tasks ?? [])
  const waiting = new Set(ctx.data.decisions.filter(d => d.state === '待决策').map(d => d.req))
  const previous = version.release && ctx.data.releases.find(r => r.versionId === version.id && r.id === version.release)
  const archived = new Map<string, Row>(previous?.details?.map((r: Row) => [r.id, r]))
  const current = new Set(ids)
  const intact = current.size === ids.length && (!version.release || (previous?.build === version.build && previous?.requirements?.length > 0 &&
    previous.requirements.length === archived.size && previous.details.length === archived.size &&
    new Set(previous.requirements).size === archived.size && previous.requirements.every((id: string) => current.has(id) && archived.has(id))))
  // A repair submitted after signoff is absent from sign.bugs. Recheck its
  // authors before first release, without reopening an archived approval.
  const unshipped = new Map<string, Row>()
  for (const r of scope) if (r.acceptance && !archived.has(r.id)) {
    unshipped.set(r.id, r)
    for (const task of r.tasks ?? []) unshipped.set(task.id, r)
  }
  const liveBugs = new Map<string, Row>()
  for (const bug of related) {
    liveBugs.set(bug.id, bug)
    const r = unshipped.get(bug.req) ?? unshipped.get(bug.task)
    if (r && ((bug.state === '已关闭' && conflictingRepair(r.acceptance, bug)) ||
        reopenedLegacyRepair(r.acceptance, bug))) waiting.add(r.id)
  }
  const unresolved = scope.filter(r => waiting.has(r.id) || !accepted(ctx, r, previous, archived.get(r.id), liveBugs))
  // Keep the complete blocking set, in scope order, for release and older clients.
  // A completed stage alone is not proof of a valid acceptance for this build.
  const pending = unresolved.map(r => r.id)
  const recheckIds = unresolved.filter(r => r.stage === '已验收' || r.stage === '已上线').map(r => r.id)
  const missing = scope.flatMap(r => r.tasks?.length
    ? r.tasks.filter((t: Row) => !verified(r, t)).map((t: Row) => t.id) : [r.id])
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
  const controlled=scope.filter(r=>r.autonomy?.source)
  const releases=controlled.map(r=>{
    const candidate=latestCandidate(ctx,r)
    const proof=assurance(ctx,r,candidate,true)
    if(!candidate?.rollouts?.some((a:Row)=>a.intent))return proof
    // A queued sibling must not hide an actual production failure. Keep
    // every blocked ID and the same scope stamps for approval checks.
    const s=rolloutState(ctx,r,candidate)
    const risk=s.restore?s.restored&&!s.mismatch?'已核实回退结果，停止本次发布':(s.mismatch?.reason||s.restoreReason)+'，停止并升级':
      s.failed?'生产部署或业务检查异常，停止推广并核对恢复条件':s.mismatch?.reason
    if(risk)return {...proof,reason:risk,urgent:true}
    if(candidate.rollouts.some((a:Row)=>a.intent&&!a.observed))return {...proof,reason:'发布操作结果未明，请按原操作号核对'}
    return proof
  })
  if(controlled.length){
    const pending=controlled.filter((_,i)=>releases[i].reason).map(r=>r.id)
    const reason=releases.find(r=>'urgent' in r)?.reason||releases.find(r=>r.reason)?.reason
    checks.push(check('runtime','发布环境与回退',!pending.length,reason||'已核实受测产物、运行版本、恢复条件及健康结果',pending))
  }
  const blockers = checks.filter(c => !c.ok).map(c => c.detail)
  const scopeRevision = createHash('sha256').update(JSON.stringify([
    version.id, version.revision, scope.map(r => [r.id, r.revision]),
    tasks.map(t => [t.id, t.revision]), related.map(b => [b.id, b.revision]),
    ...(controlled.length?[releases.map(r=>r.stamp)]:[]),
  ])).digest('hex')
  return { ready: !blockers.length, checks, blockers, requirements: ids, scopeRevision, noteRevision: version.noteRevision }
}
