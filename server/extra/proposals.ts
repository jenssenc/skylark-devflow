import { createHash } from 'node:crypto'
import { nextId, uid, type Context } from '../core.ts'
import { readResolvedAttachment } from '../attachments.ts'
import { prototypeChanges, prototypeFiles, prototypeRows } from '../work/requirements.ts'
import { activeAgent } from '../automation/queue.ts'
import { change, choice, conflict, denied, entity, event, expected, human, invalid, isSelf, optional, record, required, state, strings, unsupported, type Row } from './shared.ts'

function safeUrl(value: unknown, label: string): string {
  const s = optional(value, label, 2048)
  if (!s) return ''
  try {
    const parsed = new URL(s)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') invalid(label + '仅支持 http/https 链接')
    return parsed.toString()
  } catch {
    invalid(label + '链接格式不正确')
  }
}

function rawAttachments(value: unknown): { name: string; url: string }[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 32) invalid('附件列表格式或数量有误')
  return value.map(item => {
    const rec = record(item)
    const url = optional(rec.url, '附件地址', 2048)
    if (!url) invalid('请提供附件地址')
    if (url.startsWith('/api/projects/')) {
      return { name: optional(rec.name, '附件名称', 256), url }
    }
    return { name: required(rec.name, '附件名称', 256), url: safeUrl(url, '附件') }
  })
}

function resolveAttachments(ctx: Context, list: { name: string; url: string }[]) {
  return list.map(item => {
    if (item.url.startsWith('/api/projects/')) {
      const resolved = readResolvedAttachment(ctx, item.url)
      if (!resolved) invalid('附件不存在或不属于当前项目，请重新上传')
      return { id: resolved.id, name: item.name || resolved.name, url: resolved.url, size: resolved.size, mime: resolved.mime }
    }
    return { name: item.name, url: item.url }
  })
}

function criteriaList(value: unknown): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 32) invalid('验收条款需为列表且不超过 32 项')
  return [...new Set(value.map(item => required(item, '验收条款', 500)))]
}

export function period(value: unknown): string {
  return Number.isSafeInteger(value) ? String(value) : optional(value, '期次', 80)
}
function ratings(p: Row) {
  return {
    impact: choice(optional(p.impact, '影响', 32), '影响', ['', '高', '中', '低']),
    cost: choice(optional(p.cost, '成本', 32), '成本', ['', '小', '中', '大']),
    priority: choice(optional(p.priority, '优先级', 32) || '待评估', '优先级', ['高', '中', '低', '待评估']),
  }
}
function fields(p: Row) {
  const criteria = criteriaList(p.criteria)
  const design = safeUrl(p.design, '设计稿')
  const attachments = rawAttachments(p.attachments)
  return {
    title: required(p.title, '提案标题', 200), desc: required(p.desc, '提案说明', 64000),
    externalId: optional(p.externalId, '外部编号', 200), tag: optional(p.tag, '标签', 60),
    source: optional(p.source, '提案来源', 120) || '团队建议', evidence: optional(p.evidence, '依据', 16000),
    observation: optional(p.observation, '观察', 16000), suggestion: optional(p.suggestion, '建议', 16000),
    ...(criteria.length ? { criteria } : {}),
    ...(design ? { design } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...ratings(p),
  }
}
type Fields = ReturnType<typeof fields>
function create(ctx: Context, input: Fields, issue: string, file = '') {
  const { actor, data, now } = ctx
  if (input.externalId) {
    const existing = data.proposals.find(x => x.externalId === input.externalId)
    if (existing) return existing
  }
  const attachments = input.attachments ? resolveAttachments(ctx, input.attachments) : undefined
  const row = {
    ...input,
    ...(attachments?.length ? { attachments } : {}),
    id: nextId(data, 'P'), author: actor.name, authorId: actor.id, state: '待审核', period: issue,
    revision: 1, req: '', reason: '', file, created: now, updated: now, reviews: [],
  }
  data.proposals.unshift(row)
  return event(ctx, 'proposal.create', row, { file })
}

export function sourceFingerprint(issue:string,rows:Row[],content:string){
  return createHash('sha256').update(JSON.stringify([issue,rows.map(fields),content])).digest('hex')
}

function importFile(ctx: Context, p: Row) {
  const name = required(p.name, '文件名', 240)
  const issue = period(p.period)
  if (!issue) invalid('请填写文件期次')
  const sourceId = optional(p.sourceId, '文件来源编号', 200)
  const content = p.content ?? ''
  if (typeof content !== 'string' || content.includes('\0') || content.length > 500_000) invalid('原始文件格式或大小不正确')
  if (!Array.isArray(p.items) || !p.items.length || p.items.length > 300) invalid('每份文件需包含 1 至 300 条提案')
  // Validate the complete file before allocating IDs. Keep original input separate
  // from assessments so re-import cannot overwrite a reviewer’s decision.
  const items = p.items.map((item: unknown) => fields(record(item)))
  if (/^[\[{]/.test(content.trimStart())) {
    let original: unknown
    try { original = JSON.parse(content.trimStart()) } catch { invalid('提案文件不是有效的 JSON') }
    const raw = Array.isArray(original) ? original : record(original).items
    if (!Array.isArray(raw) || raw.length !== items.length || raw.some((item, i) =>
      JSON.stringify(fields(record(item))) !== JSON.stringify(items[i]))) invalid('提案条目与原始文件不一致')
  }
  const fingerprint = sourceFingerprint(issue,items,content)
  const { data } = ctx
  const bound = sourceId && data.files.find(f => f.sourceId === sourceId || f.sourceAliases?.includes(sourceId))
  const existing = bound || data.files.find(f => f.fingerprint === fingerprint)
  if (existing) {
    if (existing.fingerprint !== fingerprint) conflict('该文件来源编号已对应不同内容')
    // Two source records can refer to one original. Reserve both identifiers
    // in the locked project snapshot without duplicating the original rows.
    if (sourceId && !bound) change(ctx, 'proposal.importAlias', existing, {
      sourceAliases: [...(existing.sourceAliases ?? []), sourceId],
    })
    return { file: existing, proposals: existing.ids.map((id: string) => entity(data.proposals, id, '提案')), duplicate: true }
  }
  const id = uid()
  const byId = new Map<string, Row>()
  // Preserve each source row even if multiple observations resolve to the
  // same proposal. The separate ids array is still unique for period counts.
  const itemIds: string[] = []
  for (const item of items) {
    const proposal = create(ctx, item, issue, id)
    itemIds.push(proposal.id)
    byId.set(proposal.id, proposal)
  }
  const file = {
    id, revision: 1, name, period: issue, author: ctx.actor.name, authorId: ctx.actor.id, time: ctx.now, sourceId, content,
    fingerprint, items, itemIds, ids: [...byId.keys()], count: byId.size,
  }
  data.files.unshift(file)
  event(ctx, 'proposal.import', file, { count: file.count })
  return { file, proposals: [...byId.values()], duplicate: false }
}

function metric(value: unknown, label: string) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return optional(value, label, 1000) || null
}
function unobserved(value: number | string | null) {
  return value == null || (typeof value === 'string' && /^(?:|未测|未观测|未知|无数据|暂无数据|待采集|未提供|n\/?a|[-—]+)$/i.test(value))
}
function review(ctx: Context, row: Row, p: Row) {
  state(row, '待复盘')
  const contains = (r: Row) => r.requirements?.includes(row.req) &&
    r.details?.some((item: Row) => item.id === row.req && item.source === row.id)
  const original = ctx.data.releases.find(r => r.id === row.release && contains(r))
  const releaseId = optional(p.releaseId, '发布编号', 128) || row.release
  const release = ctx.data.releases.find(r => r.id === releaseId && r.versionId === original?.versionId && contains(r))
  if (!row.req || !original?.versionId || !release) {
    conflict('请先核对原提案、需求与发布登记的关联')
  }
  const decision = choice(p.decision ?? '继续观察', '复盘决定', ['保留', '调整', '回退', '继续观察'])
  const actual = metric(p.actual, '实测结果')
  const evidence = optional(p.evidence, '复盘证据')
  const guardrailActual = metric(p.guardrailActual, '保护指标实测值')
  const guardrailEvidence = optional(p.guardrailEvidence, '保护指标证据')
  const causalEvidence = optional(p.causalEvidence, '因果证据')
  const gaps: string[] = []
  if (!release.visibleAt || !(Date.parse(release.visibleAt) <= Date.parse(ctx.now))) gaps.push('用户可见时间')
  if (unobserved(actual)) gaps.push('实测结果')
  if (unobserved(evidence)) gaps.push('复盘证据')
  if (row.guardrail?.trim()) {
    if (unobserved(guardrailActual)) gaps.push('保护指标实测值')
    if (unobserved(guardrailEvidence)) gaps.push('保护指标证据')
  }
  const nextReview = optional(p.nextReview, '下次复盘日期', 10)
  if (nextReview && (!/^\d{4}-\d{2}-\d{2}$/.test(nextReview) || !Number.isFinite(Date.parse(nextReview)) ||
    new Date(nextReview).toISOString().slice(0, 10) !== nextReview)) invalid('请填写有效的下次复盘日期')
  const review = {
    by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, release: release.id, req: row.req, visibleAt: release.visibleAt ?? null,
    result: required(p.result, '复盘说明'), decision, actual, evidence, limitations: optional(p.limitations, '观测限制'), nextReview,
    baseline: row.baseline ?? null, target: row.target ?? null, window: row.window ?? '', guardrail: row.guardrail ?? '',
    guardrailActual, guardrailEvidence, causalEvidence, gaps, assessment: gaps.length ? '证据不足' : '已记录观测',
  }
  return change(ctx, 'proposal.review', row, {
    state: decision === '继续观察' ? '待复盘' : '已结案', reviews: [...(row.reviews ?? []), review],
  }, { req: row.req, release: release.id, decision })
}

// Keep item-level business validation separate from writes. A failed nested
// requirement command or event must still abort the outer project transaction.
function prepare(ctx: Context, type: string, p: Row): () => Row {
  const row = entity(ctx.data.proposals, p.id, '提案')
  if (isSelf(ctx, row.authorId, row.author)) denied('不能审核本人提交的提案')
  if (type === 'proposal.adopt' && row.req) {
    expected(row, p, true)
    if (entity(ctx.data.requirements, row.req, '已关联需求').source !== row.id) conflict('请核对提案的原始需求映射')
    return () => row
  }
  expected(row, p)
  if (type === 'proposal.review') return () => review(ctx, row, p)
  state(row, '待审核', '待调研')
  if (row.req || ctx.data.requirements.some(r => r.source === row.id)) conflict('请核对提案与既有需求的关联')
  const reason = type === 'proposal.reject' ? required(p.reason, '未采纳原因') : optional(p.reason, '评审说明')
  const stamp = { by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, action: type, reason }
  if (type === 'proposal.research' || type === 'proposal.reject') {
    if (type === 'proposal.research') state(row, '待审核')
    const next = type === 'proposal.research' ? '待调研' : '未采纳'
    const history = [...(row.history ?? []), stamp]
    return () => change(ctx, type, row, { state: next, reason, history }, { state: next })
  }
  if (type !== 'proposal.adopt') return unsupported()
  const input = {
    [Symbol.for('devflow.proposal')]: row,
    title: required(p.title ?? row.title, '需求标题', 200), desc: required(p.desc ?? row.desc, '需求说明', 64000),
    source: row.id, tag: optional(p.tag ?? row.tag, '标签', 60), ends: strings(p.ends, '需求端', 32),
    criteria: p.criteria !== undefined ? criteriaList(p.criteria) : (row.criteria ?? []),
    design: safeUrl(p.design ?? row.design, '设计稿'),
    attachments: p.attachments !== undefined ? rawAttachments(p.attachments) : (row.attachments ?? []).map((a: { name: string; url: string }) => ({ name: a.name, url: a.url })),
  }
  const assessment = ratings({ ...row, ...p })
  const history = [...(row.history ?? []), { ...stamp, before: ratings(row), after: assessment }]
  const plan = {
    baseline: metric(p.baseline, '基线'), target: metric(p.target, '目标'),
    window: optional(p.window, '观察期', 500), guardrail: optional(p.guardrail, '保护指标', 1000),
  }
  return () => {
    const req = ctx.dispatch('requirement.create', input)
    if (!req?.id || req.version || req.source !== row.id) conflict('未能确认入池需求与提案的关联')
    // 只沿用本次评审的已存步骤，不接受采纳请求另带的原型。
    const prototypes = row.prototypes ?? row.attachments?.filter((a:Row) => a.mime?.split(';')[0] === 'text/html')
    if (prototypes?.length || row.prototypeBody || row.prototypeRules?.length || row.prototypeCopy?.length) {
      const {prototypeTitle, prototypeRules, prototypeCopy, prototypeBody} = row
      Object.assign(req, structuredClone({prototypeTitle, prototypes, prototypeRules, prototypeCopy, prototypeBody}))
    }
    return change(ctx, type, row, {
      ...assessment, ...plan, reason: reason || row.reason, req: req.id, adoptedBy: ctx.actor.name, adoptedById: ctx.actor.id, adoptedAt: ctx.now, state: '已采纳', history,
    }, { req: req.id })
  }
}
function batch(ctx: Context, p: Row) {
  const action = choice(p.action, '批量操作', ['research', 'reject', 'adopt'])
  if (!Array.isArray(p.items) || !p.items.length || p.items.length > 300) invalid('批量处理需选择 1 至 300 条提案')
  const results = p.items.map((raw: unknown) => {
    let apply: () => Row
    let id = ''
    try {
      const item = record(raw)
      id = required(item.id, '提案编号', 128)
      apply = prepare(ctx, 'proposal.' + action, { reason: p.reason, ...item })
    } catch (error: any) {
      if (![400, 403, 404, 409].includes(error.status ?? error.statusCode)) throw error
      return { id, ok: false, error: error.message, code: error.code }
    }
    return { id, ok: true, result: apply() }
  })
  return { results }
}
export function proposalCommand(ctx: Context, type: string, p: Row) {
  if (ctx.actor.kind === 'agent') {
    if (!['proposal.create', 'proposal.import'].includes(type)) denied('提案审核与复盘须由真人产品负责人操作')
    const grant = activeAgent(ctx, ctx.actor.id)
    if (!grant || !grant.capabilities?.includes('propose') || !ctx.actor.capabilities?.includes('propose')) {
      denied('当前执行端未获得提交提案授权')
    }
    if (type === 'proposal.create') return create(ctx, fields(p), period(p.period))
    return importFile(ctx, p)
  }
  human(ctx)
  // Only the original submitter can supplement an unreviewed proposal. A
  // reviewer holding the old revision must re-open it before deciding.
  if (type === 'proposal.prototype') {
    const row = entity(ctx.data.proposals, p.id, '提案')
    if (row.authorId !== ctx.actor.id || row.file) denied('仅提交人可补充本人直接提交的提案原型')
    expected(row, p)
    state(row, '待审核')
    if (row.req || ctx.data.requirements.some(r => r.source === row.id)) conflict('请在关联需求中补充原型与规则')
    const {fields} = prototypeChanges(ctx, row, p)
    const {revision, prototypeTitle, prototypes, prototypeRules, prototypeCopy, prototypeBody} = row
    const previous = {revision, prototypeTitle, prototypes, prototypeRules, prototypeCopy, prototypeBody}
    return change(ctx, type, row, {...fields, prototypeHistory:[...(row.prototypeHistory ?? []), previous]})
  }
  if (type === 'proposal.create') {
    const input = fields(p)
    if (p.prototypes !== undefined) {
      if (!Array.isArray(p.prototypes) || !p.prototypes.length) invalid('请提供原型步骤')
      Object.assign(input, {
        prototypeTitle: optional(p.prototypeTitle, '原型名称', 256), prototypes: prototypeFiles(ctx, p.prototypes),
        prototypeRules: prototypeRows(p.prototypeRules ?? [], '交互规则'), prototypeCopy: prototypeRows(p.prototypeCopy ?? [], '界面文案'),
      })
    }
    return create(ctx, input, period(p.period))
  }
  if (type === 'proposal.import') return importFile(ctx, p)
  human(ctx, 'pm')
  if (type === 'proposal.batch') return batch(ctx, p)
  return prepare(ctx, type, p)()
}
