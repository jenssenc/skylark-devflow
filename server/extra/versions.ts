import { fail, uid, type Context } from '../core.ts'
import { clearRequirementLifecycleNotices } from '../work/notices.ts'
import { gate, planned, relevantBugs } from './gate.ts'
import { releasedOrigin } from '../../src/work/proposalOrigin.ts'
import { preview } from './preview.ts'
import { change, choice, conflict, denied, eligibleHuman, entity, event, expected, human, invalid, optional, required, stamp, state, strings, unsupported, type Row } from './shared.ts'

function instant(value: unknown, label: string) {
  const raw = required(value, label, 64)
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})?)?$/.exec(raw)
  if (!match) invalid(label + '格式无效')
  const calendar = new Date(match[1])
  const time = Date.parse(match[1] + 'T' + (match[2] ?? '00:00') + (match[3] ?? '+08:00'))
  if (!Number.isFinite(time) || !Number.isFinite(+calendar) || calendar.toISOString().slice(0, 10) !== match[1]) invalid(label + '无效')
  return new Date(time).toISOString()
}
function create(ctx: Context, p: Row) {
  human(ctx, 'pm', 'release')
  const name = required(p.name, '版本号', 80).replace(/^v(?=\d)/i, '')
  if (!/^\d+(?:\.\d+){0,3}(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(name)) invalid('版本号格式不正确，例如 1.7.0')
  if (ctx.data.versions.some(v => v.name.toLowerCase() === name.toLowerCase())) conflict('版本号已存在')
  const signers = strings(p.signers, '签收人')
  const signerIds = signers.map(name => {
    const m = ctx.data.members.find(m => m.name === name && eligibleHuman(m,'version.confirm'))
    if (!m) invalid('须知签收人应为本项目可确认须知的真人成员')
    return m.id
  })
  const note = optional(p.note, '发布须知', 64000)
  const initial = choice(p.state ?? '进行中', '新版本状态', ['草拟', '进行中'])
  const version = {
    id: uid(), name, state: initial, date: instant(p.date, '计划时间'), note, noteRevision: note ? 1 : 0,
    history: [{ from: '', to: initial, ...stamp(ctx), reason: '' }],
    confirmations: [], signers, signerIds, noteHistory: [], revision: 1, author: ctx.actor.name, authorId: ctx.actor.id, created: ctx.now, updated: ctx.now,
  }
  ctx.data.versions.unshift(version)
  return event(ctx, 'version.create', version)
}
function transition(ctx: Context, v: Row, p: Row) {
  human(ctx, 'pm', 'release')
  const to = required(p.state, '目标阶段', 20)
  const from = v.state
  let reason = optional(p.reason, '变更原因', 2000)
  const repeat = from === '已上线' && to === '待发布'
  if (repeat) {
    human(ctx, 'release')
    reason = required(reason, '本次发布原因')
    const prior = ctx.data.releases.find(r => r.versionId === v.id && r.id === v.release)
    if (!prior?.requirements?.length || !prior.details?.length || prior.build !== v.build) conflict('缺少上次发布明细，请先核对版本归档')
    // Member removal is allowed after shipping. Verify that the original
    // signers can still sign before clearing receipts for another build.
    const unavailable = (v.signers ?? []).filter((name: string, index: number) => {
      const signer = prior.confirmations?.find((c: Row) => c.by === name && c.noteRevision === prior.noteRevision)
      const id = v.signerIds?.[index] ?? signer?.byId
      return !ctx.data.members.some(m => m.name === name && (!id || m.id === id) && eligibleHuman(m,'version.confirm'))
    })
    if (unavailable.length) conflict('请先恢复指定签收人的项目成员资格，再准备登记。缺少 ' + unavailable.join('、'))
  } else if (!(from === '草拟' && to === '进行中' || from === '进行中' && to === '待发布' || from === '已上线' && to === '复盘')) {
    conflict(to === '已上线' ? '请通过发布检查后登记上线' : '当前版本不能转入该阶段')
  }
  const entry = { from, to, ...stamp(ctx), reason }
  return change(ctx, 'version.transition', v, {
    state: to, history: [...(v.history ?? []), entry], ...(repeat ? { confirmations: [] } : {}),
  }, { from, to })
}
function notes(ctx: Context, v: Row, p: Row) {
  human(ctx, 'release')
  const note = required(p.note, '发布须知', 64000)
  if (note === v.note) conflict('发布须知未变更')
  const noteRevision = (v.noteRevision ?? 0) + 1
  const noteHistory = [...(v.noteHistory ?? [])]
  if (v.noteRevision) noteHistory.push({ note: v.note, noteRevision: v.noteRevision, confirmations: v.confirmations,
    by: v.noteBy ?? v.author, byId: v.noteById ?? v.authorId, time: v.noteAt ?? v.created })
  return change(ctx, 'version.notes', v, { note, noteRevision, noteHistory, noteBy: ctx.actor.name, noteById: ctx.actor.id, noteAt: ctx.now, confirmations: [] }, { noteRevision })
}
function confirm(ctx: Context, v: Row, p: Row) {
  if (!eligibleHuman(ctx.actor,'version.confirm')) denied('当前身份不能签收须知')
  if (v.signers?.length) {
    const index = v.signers.indexOf(ctx.actor.name)
    if (index < 0 || (v.signerIds && v.signerIds[index] !== ctx.actor.id)) denied('请由指定签收人本人确认')
  } else human(ctx, 'release')
  if (!v.note?.trim() || !v.noteRevision || p.noteRevision !== v.noteRevision) conflict('请重新核对当前须知修订')
  if (v.confirmations.some((c: Row) => c.by === ctx.actor.name && (!c.byId || c.byId === ctx.actor.id) && c.noteRevision === v.noteRevision)) return v
  const entry = { by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, noteRevision: v.noteRevision }
  return change(ctx, 'version.confirm', v, { confirmations: [...v.confirmations, entry] }, { noteRevision: v.noteRevision })
}

function requirementSnapshot(r: Row) {
  const tasks = r.tasks.map((t: Row) => ({
    id: t.id, title: t.title, revision: t.revision, code: t.code, build: t.build,
    end: t.end, owner: t.owner, dependsOn: t.dependsOn ?? [], delivery: t.rounds.at(-1),
  }))
  return { id: r.id, title: r.title, revision: r.revision, source: r.source, acceptance: r.acceptance, tasks,
    ...(r.mergedFrom?.length && {mergedFrom: r.mergedFrom.map(({id,source}:Row)=>({id,source}))}) }
}
function release(ctx: Context, version: Row, p: Row) {
  human(ctx, 'release')
  const build = required(p.build, '实际发布构建', 256)
  const { data, now, actor } = ctx
  const existing = data.releases.find(r => r.versionId === version.id && r.build === build)
  expected(version, p, !!existing)
  if (existing) return existing
  state(version, '进行中', '待发布')
  const scope = planned(ctx, version)
  const related = relevantBugs(ctx, scope)
  const result = gate(ctx, version, scope, related)
  if (p.noteRevision !== undefined && p.noteRevision !== version.noteRevision) conflict('须知已更新')
  if (p.scopeRevision !== undefined && p.scopeRevision !== result.scopeRevision) conflict('版本范围或证据已变化，请重新检查')
  if (p.requirements !== undefined) {
    const expectedIds = new Set(strings(p.requirements, '发布范围', 10000))
    if (expectedIds.size !== scope.length || scope.some(r => !expectedIds.has(r.id))) conflict('本次登记需覆盖完整版本范围')
  }
  if (!result.ready) fail(409, result.blockers.join('。'), 'RELEASE_BLOCKED')
  if(scope.some(r=>r.autonomy?.source&&r.acceptance?.candidateBuild!==build))conflict('实际发布构建与已验收的托管候选不一致')
  if (p.scopeRevision !== result.scopeRevision) conflict('请先检查本次登记的发布范围')
  if (p.rollbackChecked !== true) invalid('请核对本次发布的回退方案')
  if (p.published !== true) invalid('请确认实际发布的构建与范围')
  const visibleAt = p.visibleAt ? instant(p.visibleAt, '用户可见时间') : null
  if (visibleAt && Date.parse(visibleAt) > Date.parse(now)) invalid('用户可见时间不能晚于登记时间')
  // Project-wide defects block release while open. Closing one does not imply
  // that its fix was shipped with every future version.
  const bugs = related.filter(b => b.req || b.task).map(b => ({
    id: b.id, title: b.title, req: b.req, task: b.task, revision: b.revision, block: b.block, state: b.state,
    fix: b.state === '已关闭' && b.rounds?.at(-1)?.pass === true ? b.rounds.at(-1) : undefined,
  }))
  // Snapshot only the acceptance and verification facts used for this release,
  // never references to the mutable planning records or discussion threads.
  const reason = version.history?.at(-1)?.reason ?? ''
  const release = structuredClone({
    id: uid(), revision: 1, version: version.name, versionId: version.id, build, by: actor.name, byId: actor.id,
    rollbackChecked: true, published: true,
    time: now, visibleAt, audience: optional(p.audience, '覆盖人群', 1000), flags: optional(p.flags, '开关', 1000),
    migration: optional(p.migration, '迁移依据'), rollbackEvidence: optional(p.rollbackEvidence, '回退依据'),
    previousRelease: version.release ?? '', reason,
    noteRevision: version.noteRevision, note: version.note, confirmations: version.confirmations, signers: version.signers ?? [], signerIds: version.signerIds,
    checks: result.checks,
    scopeRevision: result.scopeRevision, requirements: result.requirements, details: scope.map(requirementSnapshot), bugs,
  })
  data.releases.unshift(release)
  for (const r of scope) {
    clearRequirementLifecycleNotices(ctx, r, true)
    const log = { by: actor.name, byId: actor.id, action: '登记上线 ' + version.name + ' · ' + build, time: now }
    change(ctx, 'requirement.released', r, { stage: '已上线', release: release.id, logs: [...(r.logs ?? []), log] },
      { req: r.id, stage: '已上线', release: release.id })
  }
  const included = new Set(result.requirements)
  for (const proposal of data.proposals) {
    if (proposal.state === '已采纳' && (included.has(proposal.req) || releasedOrigin(release,proposal.req,proposal.id))) {
      change(ctx, 'proposal.published', proposal, { state: '待复盘', release: release.id, releasedAt: now, visibleAt },
        { req: proposal.req, release: release.id })
    }
  }
  const entry = { ...stamp(ctx), from: version.state, to: '已上线', reason, release: release.id, build }
  change(ctx, 'version.release', version, { state: '已上线', release: release.id, build, releasedAt: now,
    history: [...(version.history ?? []), entry] }, { release: release.id })
  return release
}

// Match historical as well as current deliveries. A single commit may appear in
// multiple tasks. Only attach a release when its immutable manifest matches.
function lookup(ctx: Context, p: Row) {
  const code = required(p.code, '提交标识', 256)
  const matches = new Map<string, Row>()
  const published = new Set<string>()
  function add(req: string, task: string, bug: string, title: string, version: string, round: Row, release?: Row) {
    if (round?.code !== code) return
    const key = JSON.stringify([req, task, bug, round.round, round.build, version])
    if (!release && published.has(key)) return
    if (release) published.add(key)
    matches.set(key + '/' + (release?.id ?? ''), { code, req, task, bug, title, version, round: round.round, build: round.build,
      pass: round.pass, release: release?.id ?? '', releaseBuild: release?.build ?? '' })
  }
  for (const release of ctx.data.releases) {
    for (const r of release.details ?? []) {
      for (const t of r.tasks ?? []) add(r.id, t.id, '', t.title, release.version, t.delivery, release)
    }
    for (const b of release.bugs ?? []) add(b.req, b.task, b.id, b.title, release.version, b.fix, release)
  }
  const versions = new Map(ctx.data.requirements.map(r => [r.id, r.version]))
  for (const r of ctx.data.requirements) {
    for (const t of r.tasks ?? []) {
      for (const d of t.rounds?.length ? t.rounds : [t]) add(r.id, t.id, '', t.title, r.version, d)
    }
  }
  for (const b of ctx.data.bugs) {
    for (const d of b.rounds ?? []) add(b.req, b.task, b.id, b.title, versions.get(b.req) ?? '', d)
  }
  return { matches: [...matches.values()] }
}

export function versionCommand(ctx: Context, type: string, p: Row) {
  human(ctx)
  if (type === 'version.create') return create(ctx, p)
  if (type === 'version.lookup') return lookup(ctx, p)
  const v = entity(ctx.data.versions, p.id, '版本')
  if (type === 'version.check') {
    const requested = optional(p.releaseId, '发布编号', 128)
    const archived = requested ? entity(ctx.data.releases.filter(r => r.versionId === v.id), requested, '本版本发布记录') :
      ctx.data.releases.find(r => r.versionId === v.id && r.id === v.release)
    if (requested || (['已上线', '复盘'].includes(v.state) && archived?.checks)) {
      if (!archived?.checks) conflict('本次发布缺少归档检查证据')
      return { ready: false, archived: true, releaseId: archived.id, build: archived.build, checks: archived.checks, blockers: ['版本已登记上线'],
        requirements: archived.requirements, scopeRevision: archived.scopeRevision, noteRevision: archived.noteRevision }
    }
    return gate(ctx, v)
  }
  if (type === 'version.preview') {
    human(ctx, 'pm', 'release')
    return preview(ctx, v, p)
  }
  if (type === 'version.release') return release(ctx, v, p)
  expected(v, p)
  if (type === 'version.transition') return transition(ctx, v, p)
  if (type === 'version.notes') {
    state(v, '草拟', '进行中', '待发布')
    return notes(ctx, v, p)
  }
  if (type === 'version.confirm') {
    state(v, '进行中', '待发布')
    return confirm(ctx, v, p)
  }
  return unsupported()
}
