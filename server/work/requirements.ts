import {hasDuty,permitsDuty} from '../../src/roles.ts'
import {commentMentions} from '../automation/mentions.ts'
import {commentReferences} from './discussion.ts'
import {saveBodyLinks} from './body-links.ts'
import { enableOrder,stepFor } from '../automation/autonomy.ts'
import {replaceablePlanner} from '../automation/continuity.ts'
import { directExecution, remind } from './tasks.ts'
import { singleScope } from '../../src/work/direct.ts'
import { fail, nextId, uid, type Context } from '../core.ts'
import { extractInlineAttachmentUrls, readResolvedAttachment } from '../attachments.ts'
import { authorize } from '../permissions.ts'
import { active, agentCap, allow, canReceive, check, checkExecution, checkOwnerChange, contentRevision, ensure, flag, human, link, list, member, noteTestSubmission, openVersion, pm, record, refreshStage,
  required, requirement, requirements, revision, saveTask, stamp, text, touchTask, unblocked, unclaimedRequirement, plannedDay, completionTime,
  type Input, type Requirement, type Stage } from './model.ts'
import {lookupScenario} from './scenarios.ts'
import {mergeDrafts, unmergeDrafts} from './merge.ts'
import { accept, criteria, deliver, scopeChanged } from './evidence.ts'
import { acknowledgeActorWork, clearRequirementLifecycleNotices } from './notices.ts'

function parentCriteria(raw:unknown,autonomous:boolean){
  const terms=criteria(raw)
  // Ordinary forms historically collapse duplicates. Do not discard a PM's
  // second obligation while issuing a versioned autonomous order.
  if(autonomous&&Array.isArray(raw))check(raw.length===terms.length,'自主需求有同名验收条款，请区分各项的验收结果')
  return terms
}

function attachments(ctx: Context, value: unknown) {
  if (value == null) return []
  check(Array.isArray(value) && value.length <= 32, '附件列表格式或数量有误')
  return value.map(item => {
    const rawUrl = text(item?.url, '附件地址', 2048)
    check(rawUrl, '请提供附件地址')
    if (rawUrl.startsWith('/api/projects/')) {
      const resolved = readResolvedAttachment(ctx, rawUrl)
      check(resolved, '附件不存在或不属于当前项目，请重新上传')
      const name = text(item?.name, '附件名称', 256) || resolved.name
      return { id: resolved.id, name, url: resolved.url, size: resolved.size, mime: resolved.mime }
    }
    const url = link(rawUrl, '附件')
    check(url, '请提供附件地址')
    return { name: required(item?.name, '附件名称', 256), url }
  })
}
function create(ctx: Context, p: Input) {
  const version = text(p.version, '版本', 128)
  const urgent = p.urgent === undefined ? false : flag(p.urgent, '加急')
  const source = text(p.source, '需求来源', 128) || '人工'
  const canSchedule = pm(ctx) || agentCap(ctx, 'schedule')
  allow(canSchedule || !(version || p.owner || urgent || source !== '人工'), '仅产品负责人或具备需求排期授权的执行端可排期、指派或加急')
  if (version) openVersion(ctx, version)
  const ends = list(p.ends, '涉及端')
  const owner = member(ctx, p.owner, '需求负责人', singleScope(ends) ? 'direct' : 'plan')
  if (source !== '人工') {
    allow(pm(ctx), '提案采纳须由产品负责人人工审核')
    const proposal = ctx.data.proposals.find(item => item.id === source)
    check(proposal, '请核对需求来源')
    // Only the proposal handler can provide the live row. JSON cannot express
    // this symbol key or preserve object identity across the HTTP boundary.
    allow(Reflect.get(p, Symbol.for('devflow.proposal')) === proposal, '请通过提案采纳操作创建关联需求')
    allow(proposal.authorId ? proposal.authorId !== ctx.actor.id : proposal.author !== ctx.actor.name, '不可自行评审提案')
    ensure(!proposal.req && ['待审核', '待调研'].includes(proposal.state) && !requirements(ctx).some(row => row.source === source), '来源已关联或不再可评审')
    ensure(!version, '采纳提案须先入池')
  }
  const scenario=p.sourceScenario===undefined?undefined:lookupScenario(ctx,p.sourceScenario)
  const r: Requirement = {
    title: required(p.title, '需求标题', 256), desc: text(p.desc, '需求说明', 64000), tag: text(p.tag, '标签', 128),
    ends, criteria: parentCriteria(p.criteria,p.autonomy!==undefined), attachments: attachments(ctx, p.attachments),
    baseline: link(p.baseline, '基线'), design: link(p.design, '设计'), source, author: ctx.actor.name, authorId: ctx.actor.id, owner, version,
    urgent, state: version ? '已排期' : '待评估', stage: '待领取', revision: 1, scopeRevision: 1, updated: ctx.now,
    tasks: [], logs: [], comments: [], reads: {}, id: nextId(ctx.data, ctx.prefix),
    ...(scenario&&{sourceScenario:scenario.id}),
  }
  if (p.autonomy !== undefined) enableOrder(ctx,r,p.autonomy)
  const bodyMarks=saveBodyLinks(ctx,'requirement',r,p.bodyMarks)
  if(bodyMarks)r.bodyMarks=bodyMarks
  requirements(ctx).unshift(r)
  record(ctx, r, 'requirement.create', version ? '创建并排期至 ' + version : '创建需求 · ' + source, { version, source, owner })
  return r
}
function snapshot(ctx: Context, r: Requirement) {
  r.history ??= []
  r.history.push({ ...stamp(ctx), revision: r.revision, scopeRevision: r.scopeRevision, version: r.version,
    owner: r.owner, title: r.title, desc: r.desc, ...(r.bodyMarks&&{bodyMarks:r.bodyMarks}), criteria: [...(r.criteria ?? [])], ends: [...r.ends], tag: r.tag,
    urgent: r.urgent, baseline: r.baseline, design: r.design, attachments: r.attachments?.map(a => ({ ...a })),
    prototypeBody: r.prototypeBody, prototypes: r.prototypes?.map(a => ({ ...a })),
    prototypeTitle: r.prototypeTitle, prototypeRules: r.prototypeRules?.map(row=>({...row})),
    prototypeCopy: r.prototypeCopy?.map(row=>({...row})) })
}
export function prototypeRows(input:unknown, label:string) {
  check(Array.isArray(input) && input.length <= 100, label + '格式或数量有误')
  const rows = input.map(row => ({item:required(row?.item,label+'名称',128), value:required(row?.value,label+'内容',4000)}))
  check(rows.reduce((n,row)=>n+row.item.length+row.value.length,0)<=64000,label+'过长')
  return rows
}
export function prototypeFiles(ctx: Context, files: unknown) {
  const entries = attachments(ctx, files)
  check(new Set(entries.map(a => a.url)).size === entries.length, '同一原型请勿重复添加')
  for (const entry of entries) {
    if (entry.id) check(entry.mime?.split(';')[0] === 'text/html', '交互原型仅支持 HTML 文件，图片请插入业务说明')
  }
  return entries
}
type PrototypeFields = Pick<Requirement, 'prototypeBody'|'prototypes'|'prototypeTitle'|'prototypeRules'|'prototypeCopy'>
// Both editors submit the same document. Authorization and revision history
// belong to the record being edited, never to the document payload.
export function prototypeChanges(ctx: Context, r: PrototypeFields, p: Input) {
  check(typeof p.prototypeBody === 'string' && Array.isArray(p.prototypes), '请提交完整的原型与规则')
  const body = text(p.prototypeBody, '原型与规则', 64000)
  const entries = prototypeFiles(ctx, p.prototypes)
  const before = r.prototypes ?? []
  // Older clients submit only the body and files. Omission preserves the
  // structured notes. An explicit empty array clears its own table.
  if (p.prototypeTitle !== undefined) check(typeof p.prototypeTitle === 'string','原型名称格式有误')
  const title = p.prototypeTitle === undefined ? r.prototypeTitle ?? '' : text(p.prototypeTitle,'原型名称',256)
  const rules = p.prototypeRules === undefined ? r.prototypeRules ?? [] : prototypeRows(p.prototypeRules,'交互规则')
  const copy = p.prototypeCopy === undefined ? r.prototypeCopy ?? [] : prototypeRows(p.prototypeCopy,'界面文案')
  const changed = (rows:typeof rules, previous:typeof rules=[]) => rows.length!==previous.length ||
    rows.some((row,i)=>row.item!==previous[i].item || row.value!==previous[i].value)
  const populated = !!(body || entries.length || rules.length || copy.length)
  check(populated || !title || p.prototypeTitle===undefined, '请补充原型、业务说明、规则或文案')
  check(title !== (r.prototypeTitle ?? '') || changed(rules,r.prototypeRules) || changed(copy,r.prototypeCopy) ||
    body !== (r.prototypeBody ?? '') || entries.length !== before.length ||
    entries.some((a, i) => a.url !== before[i]?.url || a.name !== before[i]?.name), '原型与规则没有变化')
  return {populated, fields:{prototypeBody:body, prototypes:entries, prototypeTitle:populated ? title : '',
    prototypeRules:rules, prototypeCopy:copy}}
}
// Supplemental material has its own save action. Only a requirement edit can
// change the agreed scope, acceptance criteria or completed verification.
function savePrototype(ctx: Context, r: Requirement, p: Input) {
  allow(pm(ctx), '仅产品负责人或管理员可补充原型与规则')
  // 采纳后可以先评估原型，无需为补材料临时排期。必须双向匹配，来源文字不能代替采纳记录。
  const adopted = !r.version && r.state === '待评估' && ctx.data.proposals.some(p => p.id === r.source && p.req === r.id && p.state === '已采纳')
  ensure(r.stage !== '已上线' && (adopted || (r.state === '已排期' && !!r.version)), '请在已采纳的待评估需求或未上线的已排期需求中补充原型与规则')
  const {fields, populated} = prototypeChanges(ctx, r, p)
  snapshot(ctx, r)
  Object.assign(r, fields)
  record(ctx, r, 'requirement.prototype', populated ? '更新了原型与规则' : '清空了原型与规则')
}
// Older demo projects may still carry an example after an edit. Resolve this
// from the saved pre-edit content, without depending on a particular demo ID.
const titleText = (s: string) => s.replace(/。$/, '')
export function archiveOutdatedGuide(r: Requirement) {
  if (!r.guide || !r.history?.length) return
  const keys = ['title', 'desc', 'criteria', 'ends', 'design', 'baseline'] as const
  const prior = r.history.find((old, i, history) => {
    const next = history[i+1] ?? r
    return keys.some(key => key === 'title' ? titleText(old.title) !== titleText(next.title)
      : JSON.stringify(old[key] ?? '') !== JSON.stringify(next[key] ?? ''))
  })
  if (prior) {
    prior.guide ??= r.guide
    delete r.guide
  }
}
function originalAuthorId(r: Requirement) {
  const creator = r.logs[0]
  return r.authorId ?? (creator?.by === r.author && creator.action.startsWith('创建需求') ? creator.byId : undefined)
}
function edit(ctx: Context, r: Requirement, p: Input) {
  // Display names can change or be reused. Older records use the creation log.
  // If neither source identifies the author, the PM can use existing edit rights.
  const authorId = originalAuthorId(r)
  const isAuthor = !!authorId && authorId === ctx.actor.id
  const canRequest = pm(ctx) || agentCap(ctx, 'request')
  allow(canRequest || (!r.version && isAuthor && r.state === '待评估'))
  ensure(r.stage !== '已上线', '已上线需求不可再编辑')
  if (p.urgent !== undefined && p.urgent !== r.urgent) {
    authorize(ctx.actor,'requirement.schedule')
    allow((pm(ctx) && permitsDuty(ctx.actor,'plan','pm')) || agentCap(ctx, 'schedule'), '仅产品负责人或具备需求排期授权的执行端可调整加急')
  }
  const patch = {
    title: p.title === undefined ? r.title : required(p.title, '需求标题', 256),
    desc: p.desc === undefined ? r.desc : text(p.desc, '需求说明', 64000),
    tag: p.tag === undefined ? r.tag : text(p.tag, '标签', 128),
    urgent: p.urgent === undefined ? r.urgent : flag(p.urgent, '加急'),
    ends: p.ends === undefined ? r.ends : [...new Set([...list(p.ends, '涉及端'), ...r.tasks.map(t => t.end)])],
    criteria: p.criteria === undefined ? r.criteria : parentCriteria(p.criteria,!!r.autonomy),
    baseline: p.baseline === undefined ? r.baseline : link(p.baseline, '基线'),
    design: p.design === undefined ? r.design : link(p.design, '设计'),
    attachments: p.attachments === undefined ? r.attachments : attachments(ctx, p.attachments),
  }
  const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter(k => JSON.stringify(patch[k]) !== JSON.stringify(r[k]))
  const marks=p.bodyMarks!==undefined||patch.desc!==r.desc?saveBodyLinks(ctx,'requirement',{...r,...patch},p.bodyMarks,r):r.bodyMarks
  const linksChanged=JSON.stringify(marks)!==JSON.stringify(r.bodyMarks)
  check(changed.length||linksChanged, '需求内容没有变化')
  snapshot(ctx, r)
  const punctuation = titleText(patch.title) === titleText(r.title)
  if (!punctuation) delete r.executionTitle
  else if (changed.includes('title')) r.executionTitle ??= r.title
  Object.assign(r, patch)
  if(marks)r.bodyMarks=marks
  else delete r.bodyMarks
  archiveOutdatedGuide(r)
  const substantive = changed.some(k => !['urgent', 'tag'].includes(k) && !(k === 'title' && punctuation))
  if (substantive) scopeChanged(ctx, r, '需求内容已变更', changed.length === 1 && changed[0] === 'desc')
  record(ctx, r, 'requirement.edit', substantive ? '编辑需求内容' : !changed.length?'调整正文提及或引用':changed.includes('title') ? '调整标题标点' : '调整加急或标签', { changed, scopeRevision: r.scopeRevision })
}
function schedule(ctx: Context, r: Requirement, p: Input) {
  allow(pm(ctx) || agentCap(ctx, 'schedule'))
  ensure(r.state !== '已否决' && r.stage !== '已上线', '已否决或已上线的需求不可排期')
  const version = required(p.version, '计划版本', 128)
  openVersion(ctx, version)
  const owner = p.owner === undefined && version === r.version ? r.owner :
    member(ctx, p.owner === undefined ? r.owner : p.owner, '需求负责人', singleScope(r.ends,r.tasks) ? 'direct' : 'plan')
  const urgent = p.urgent === undefined ? r.urgent : flag(p.urgent, '加急')
  const from = r.version
  const wasUnclaimed = unclaimedRequirement(r)
  if (owner !== r.owner) checkOwnerChange(ctx, r)
  snapshot(ctx, r)
  if (owner !== r.owner) delete r.claimedAt
  Object.assign(r, { owner, version, urgent, state: '已排期' })
  if(p.autonomy!==undefined){
    ensure(!from&&!r.tasks.length&&!r.autonomy,'仅首次排期时可启用自主执行')
    enableOrder(ctx,r,p.autonomy)
  }
  if (from && from !== version) scopeChanged(ctx, r, '改期至 ' + version)
  else if (r.stage !== '已验收' && !wasUnclaimed) refreshStage(r)
  record(ctx, r, 'requirement.schedule', (from ? '调整排期至 ' : '排期至 ') + version, { version, from, owner })
}
function unschedule(ctx: Context, r: Requirement) {
  allow(pm(ctx))
  ensure(!!r.version && r.state === '已排期', '仅已排期的需求可撤回需求池')
  ensure(unclaimedRequirement(r), '需求已开始领取或存在已领取子任务，不能撤回需求池')
  ensure(!ctx.data.runs.some(run => run.orderId===r.id || (run.workId === r.id && run.kind === 'requirement') ||
    r.tasks.some(t => run.workId === t.id && (!run.kind || run.kind === 'task'))),
    '需求已有执行记录，不能撤回需求池', 'RUN_REVIEW_REQUIRED')
  const from = r.version
  snapshot(ctx, r)
  // Revoking an unclaimed schedule removes execution rights immediately,
  // while preserving the original cohort without copying its authority.
  if(r.autonomy)r.history!.at(-1)!.withdrawnApproval=r.autonomy.approvedAt
  delete r.claimedAt
  delete r.expectedTestDate
  clearRequirementLifecycleNotices(ctx, r)
  delete r.testSubmittedAt
  delete r.acceptance
  delete r.autonomy
  Object.assign(r, { version: '', owner: '', state: '待评估', stage: '待领取', urgent: false })
  record(ctx, r, 'requirement.unschedule', '撤回需求池 · 原版本 ' + from, { from })
}
const waits: Stage[] = ['受阻', '待协作', '待发起人确认', '待讨论', '待完善']
function waitOwner(ctx: Context, r: Requirement, stage: Stage, value: unknown) {
  const explicit = member(ctx, value, '等待负责人')
  if (explicit) {
    // Agents can coordinate the requirement, but cannot release a manual hold.
    check(ctx.data.members.some(m => m.name === explicit && m.kind === 'human'), '人工等待须指定可解除等待的真人成员')
    return explicit
  }
  const { members } = ctx.data
  const author = stage === '待发起人确认' && members.find(m => m.name === r.author && (!r.authorId || m.id === r.authorId))
  if (author && canReceive(author,'requirement.move')) return author.name
  const fallback = members.find(m => m.name === r.owner && canReceive(m,'requirement.move')) ??
    members.find(m => m.id === ctx.actor.id && canReceive(m,'requirement.move'))
  check(fallback, '请指定可处理此次等待的项目成员')
  return fallback.name
}
function move(ctx: Context, r: Requirement, p: Input) {
  active(ctx, r, true)
  const stage = required(p.stage, '目标阶段', 32) as Stage
  const coordinator = pm(ctx) || (human(ctx, 'dev') && r.owner === ctx.actor.name)
  if (p.before !== undefined) {
    allow(pm(ctx))
    const rows = requirements(ctx)
    const before = text(p.before, '下一需求编号', 128)
    const sameColumn = (a: Requirement) => a.stage === r.stage && a.version === r.version
    ensure(stage === r.stage && (!before || (before !== r.id && rows.some(a => a.id === before && sameColumn(a)))), '只支持同版本同列排序')
    rows.splice(rows.indexOf(r), 1)
    const index = before ? rows.findIndex(a => a.id === before) : rows.findLastIndex(sameColumn) + 1
    rows.splice(index, 0, r)
    record(ctx, r, 'requirement.move', '调整列内顺序', { before })
    return
  }
  const from = r.stage
  const reason = text(p.reason, '变更原因')
  if (r.hold) {
    ensure(!r.hold.assistanceId,'请在协助请求中回复或撤回')
    allow(coordinator || r.hold.owner === ctx.actor.name)
    ensure(stage === r.hold.from, '请先恢复到等待前的阶段')
    delete r.hold
    refreshStage(r)
  } else if (r.stage === '已验收') {
    allow(pm(ctx) || agentCap(ctx, 'accept'))
    ensure(stage === '待测试', '已验收需求只可撤回至待测试')
    check(reason, '请填写撤回原因')
    delete r.acceptance
    r.stage = stage
  } else if (waits.includes(stage)) {
    allow(coordinator)
    check(reason, '请填写等待原因')
    const owner = waitOwner(ctx,r,stage,p.owner)
    r.hold = { ...stamp(ctx), stage, from, owner, reason }
    r.stage = stage
  } else if (r.stage === '联调中' && stage === '待测试') {
    allow(coordinator || human(ctx, 'qa'))
    unblocked(r)
    ensure(r.tasks.length && r.tasks.every(t => ['待联调', '待测试', '已完成'].includes(t.state) && t.rounds?.length), '请先完成各端交付')
    const submitted = r.tasks.filter(t => t.state === '待联调')
    if (p.finishDevelopment===true || p.completedAt !== undefined) finishDevelopment(ctx,r,p.completedAt)
    // Batch integration cannot give a planning-only profile a second path to task.integrate.
    if (submitted.length) authorize(ctx.actor,'task.integrate')
    for (const t of submitted) checkExecution(ctx, t)
    for (const t of submitted) {
      t.state = '待测试'
      touchTask(ctx, t)
    }
    if (submitted.length) noteTestSubmission(ctx, r)
    refreshStage(r)
  } else fail(409, '该阶段需通过领取、任务交付、验证、验收或发布操作进入', 'INVALID_STATE')
  record(ctx, r, 'requirement.move', from + ' → ' + r.stage + (reason ? ' · ' + reason : ''), { from, owner: r.hold?.owner || r.owner })
}
// This is a calendar day, not a timestamp or an estimate of hours. The claim
// and its optional date share a single revision and operation receipt.
function updateTestDate(ctx: Context, r: Requirement, input: unknown) {
  const value = plannedDay(input)
  const from = r.expectedTestDate ?? ''
  if (from === value) return ''
  r.expectedTestDate = value
  // Keep one actionable notice per requirement. Earlier changes stay in the log.
  const pending = ctx.data.members.filter(m => m.kind === 'human' && !m.example && !m.disabled &&
    hasDuty(m,'pm') && m.id !== ctx.actor.id).map(m => m.id)
  r.testDateNotice = { ...stamp(ctx), revision:r.revision+1, from, to:value, pending }
  return '预计提测日 · ' + (from || '待确定') + ' → ' + (value || '待确定')
}
function markDiscussion(ctx: Context, row: Requirement) {
  row.reads ??= {}
  row.reads[ctx.actor.id] = row.comments.length
}

function dateRead(ctx: Context, row: Requirement, expected: unknown) {
  const notice = row.testDateNotice
  allow(pm(ctx) && !!notice && notice.pending.includes(ctx.actor.id), '当前账号没有此提测通知')
  ensure(notice.revision === expected, '提测日期已更新，请查看最新通知')
  return () => { notice.pending = notice.pending.filter(id => id !== ctx.actor.id) }
}

function readNotices(ctx: Context, notices: unknown) {
  allow(ctx.actor.kind === 'human')
  check(Array.isArray(notices) && notices.length > 0 && notices.length <= 500, '每次可处理 1 至 500 项通知')
  const rows = new Map(requirements(ctx).map(row => [row.id, row]))
  const personal = new Map(ctx.data.bodyNotices?.filter(n=>n.recipientId===ctx.actor.id).map(n=>[n.id,n]))
  const seen = new Set<string>()
  const writes = notices.map(item => {
    if(item?.kind==='bodyMention'){
      const notice=personal.get(item.noticeId)
      if(!notice||notice.workId!==item.id)fail(404,'未找到当前账号的正文提醒','NOT_FOUND')
      const key='body/'+notice.id
      check(!seen.has(key),'通知重复')
      seen.add(key)
      const source=notice.kind==='bug'?ctx.data.bugs.find(b=>b.id===item.id):rows.get(item.id)
      if(!source)fail(404,'原工作项已不可用','NOT_FOUND')
      revision(source,item.revision)
      return ()=>{notice.readAt??=ctx.now}
    }
    check(typeof item?.id === 'string' && (item.kind === 'discussion' || item.kind === 'testDate'), '只可标记讨论和提测通知')
    const key = item.kind + '/' + item.id
    check(!seen.has(key), '通知重复')
    seen.add(key)
    const row = rows.get(item.id)
    if (!row) fail(404, '未找到需求', 'NOT_FOUND')
    revision(row, item.revision)
    if (item.kind === 'testDate') return dateRead(ctx, row, item.noticeRevision)
    ensure(!!item.lastCommentId && row.comments.at(-1)?.id === item.lastCommentId, '讨论已更新，请查看最新消息')
    return () => markDiscussion(ctx, row)
  })
  for (const write of writes) write()
  return {count: writes.length}
}

function finishDevelopment(ctx:Context, row:Requirement, value:unknown) {
  allow(ctx.actor.kind==='human' && row.owner===ctx.actor.name,'仅需求领取人可登记本人完成时间')
  ensure(row.claimedAt && !row.completedAt && !row.hold && row.tasks.length && row.tasks.every(task=>
    !task.direct && task.rounds?.length && ['待联调','待测试','已完成'].includes(task.state)), '请核对需求归属、完成记录及各子任务交付')
  row.completedAt=completionTime(ctx,value)
}

export function handleRequirement(ctx: Context, type: string, p: Input) {
  if (type === 'requirement.readNotices') return readNotices(ctx, p.notices)
  if (type === 'requirement.create') return create(ctx, p)
  const r = requirement(ctx, p.id)
  if (type === 'requirement.edit' || type === 'requirement.comment' || type === 'requirement.prototype') contentRevision(r, p.revision)
  else revision(r, p.revision)
  ensure(!r.mergedInto || type === 'requirement.read' || type === 'requirement.readRejection',
    '原需求已并入 ' + r.mergedInto + '，请在合并后的需求上操作')
  switch (type) {
    case 'requirement.merge': mergeDrafts(ctx, r, p, snapshot, prototypeRows); break
    case 'requirement.unmerge': unmergeDrafts(ctx, r, snapshot); break
    case 'requirement.edit': edit(ctx, r, p); break
    case 'requirement.prototype': savePrototype(ctx, r, p); break
    case 'requirement.schedule': schedule(ctx, r, p); break
    case 'requirement.unschedule': unschedule(ctx, r); break
    case 'requirement.reject': {
      allow(pm(ctx))
      ensure(!r.version && r.state === '待评估', '只可否决待评估需求')
      r.reason = required(p.reason, '否决原因')
      r.state = '已否决'
      const authorId = originalAuthorId(r)
      const recipient = ctx.data.members.find(m => m.kind === 'human' && !m.example && m.id === authorId)
      r.rejections ??= []
      r.rejections.push({ ...stamp(ctx), revision: r.revision + 1, reason: r.reason, recipientId: recipient?.id })
      record(ctx, r, type, '否决需求 · ' + r.reason, { author: r.author })
      break
    }
    case 'requirement.readRejection': {
      const notice = r.rejections?.find(n => n.revision === p.rejectionRevision)
      allow(!!notice && notice.recipientId === ctx.actor.id && ctx.actor.kind === 'human', '仅提出人可标记本次否决已读')
      notice.readAt ??= ctx.now
      break
    }
    case 'requirement.restore': {
      allow(pm(ctx))
      ensure(!r.version && r.state === '已否决', '只可恢复已否决需求')
      r.state = '待评估'
      const notice = r.rejections?.at(-1)
      if (notice) notice.restoredAt = ctx.now
      record(ctx, r, type, '恢复评估', { author: r.author })
      break
    }
    case 'requirement.readTestDate': {
      dateRead(ctx, r, p.noticeRevision)()
      break
    }
    case 'requirement.testDate': {
      allow(pm(ctx) || agentCap(ctx, 'schedule') || r.owner === ctx.actor.name, '仅需求负责人或产品负责人可调整提测日')
      active(ctx,r)
      ensure(!r.testSubmittedAt && r.stage !== '待测试', '已提测的需求不能修改预计提测日')
      const change = updateTestDate(ctx,r,p.expectedTestDate)
      if (change) record(ctx,r,type,change)
      break
    }
    case 'requirement.assist': {
      active(ctx,r)
      unblocked(r)
      allow(ctx.actor.kind==='human'&&r.owner===ctx.actor.name)
      ensure(r.stage==='进行中'&&!r.tasks.length,'有子任务时请从具体任务请求协助')
      const helper=member(ctx,p.helper,'协作人','assist')
      const recipient=ctx.data.members.find(m=>m.name===helper)
      check(recipient&&helper!==ctx.actor.name,'请选择其他协作人')
      const reason=required(p.reason,'协助内容')
      const id=uid()
      r.assistance??=[]
      r.assistance.push({...stamp(ctx),id,helper,recipientId:recipient.id,reason})
      r.hold={...stamp(ctx),stage:'待协作',from:r.stage,owner:helper,reason,assistanceId:id}
      refreshStage(r)
      remind(ctx,r,recipient.id,'请求协助',id)
      record(ctx,r,type,'向 '+helper+' 请求协助 · '+reason)
      break
    }
    case 'requirement.resume': {
      active(ctx,r)
      const request=r.assistance?.at(-1)
      ensure(request&&!request.resolvedAt&&request.id===r.hold?.assistanceId&&request.id===p.requestId,'协助请求已变化，请重新打开')
      const outcome=p.outcome
      check(outcome==='reply'||outcome==='withdraw'||outcome==='decline','请选择有效的协助操作')
      const withdraw=outcome==='withdraw'
      allow(ctx.actor.kind==='human'&&(withdraw?request.byId:request.recipientId)===ctx.actor.id)
      const result=outcome==='reply'?required(p.reason,'处理结果'):withdraw?'':text(p.reason,'无法协助的原因')
      const label=withdraw?'协助已撤回':outcome==='reply'?'协助已回复':'无法协助'
      Object.assign(request,{outcome,result,resolvedAt:ctx.now,resolvedBy:ctx.actor.name})
      delete r.hold
      refreshStage(r)
      if(ctx.data.taskNotices)ctx.data.taskNotices=ctx.data.taskNotices.filter(n=>n.workId!==r.id||n.label!=='请求协助')
      remind(ctx,r,withdraw?request.recipientId:request.byId,label,request.id)
      record(ctx,r,type,label+(result?' · '+result:''))
      break
    }
    case 'requirement.finish': {
      active(ctx,r,true)
      finishDevelopment(ctx,r,p.completedAt)
      record(ctx,r,type,'需求负责人完成开发 · '+r.completedAt)
      break
    }
    case 'requirement.deliver': {
      allow(ctx.actor.kind === 'human')
      const t = directExecution(ctx, r)
      deliver(ctx, r, t, p)
      acknowledgeActorWork(ctx, r)
      return saveTask(ctx, r, t, 'task.deliver', '直接交付需求 · ' + t.code)
    }
    case 'requirement.claim': {
      allow(ctx.actor.kind === 'human' || agentCap(ctx, 'plan') ||
        (singleScope(r.ends, r.tasks) && agentCap(ctx, 'develop')))
      active(ctx, r)
      unblocked(r)
      const supplement=ctx.actor.kind==='agent'&&agentCap(ctx,'plan')&&p.supplement===true&&r.autonomy&&r.tasks.length&&
        (!r.owner||replaceablePlanner(ctx,{kind:'requirement',item:r,req:r}))&&stepFor(ctx,{kind:'requirement',item:r,req:r})==='plan'
      ensure(supplement||r.stage === '待领取' && (!r.owner || r.owner === ctx.actor.name), '需求已由他人负责或不可领取', 'CLAIM_CONFLICT')
      const change = p.expectedTestDate === undefined ? '' : updateTestDate(ctx,r,p.expectedTestDate)
      r.owner = ctx.actor.name
      r.claimedAt = ctx.now
      if(!supplement)r.stage = '进行中'
      record(ctx, r, type, supplement?'接续补充拆分':change ? '领取需求 · '+change : '领取需求', { owner: r.owner })
      break
    }
    case 'requirement.move': move(ctx, r, p); break
    case 'requirement.accept':
      active(ctx, r)
      accept(ctx, r, p)
      record(ctx, r, type, '产品验收通过', { version: r.version })
      break
    case 'requirement.comment': {
      const body=required(p.body,'讨论内容')
      for (const url of extractInlineAttachmentUrls(body)) check(readResolvedAttachment(ctx,url), '请先上传本项目的讨论附件')
      check(!body.includes('](#uploading-'), '请等待文件上传完成或清除未完成的占位内容')
      const targets=commentMentions(ctx,r,body,p.mentions)
      // A link to a message is only valid when its author is also a verified recipient.
      // Resolve by immutable account in this requirement, never by display name.
      if(p.replyTo!==undefined){
        const source=r.comments.find(entry=>entry.id===p.replyTo)
        check(typeof p.replyTo==='string'&&source?.byId&&targets.mentions?.some(target=>target.id===source.byId),
          '请回复本需求中的原消息，并点名原作者')
      }
      const comment = { id: uid(), body, ...stamp(ctx), ...targets, ...commentReferences(ctx,body,p.references,targets.mentions),
        ...(typeof p.replyTo==='string'&&{replyTo:p.replyTo}) }
      r.comments.push(comment)
      record(ctx, r, type, '发表讨论', { comment: comment.id, owner: r.owner, author: r.author })
      break
    }
    case 'requirement.read':
      markDiscussion(ctx, r)
      return r
    default: fail(400, '未支持的需求操作', 'UNKNOWN_COMMAND')
  }
  if (!['requirement.readRejection', 'requirement.readTestDate', 'requirement.comment'].includes(type)) {
    acknowledgeActorWork(ctx, r)
  }
  return r
}
