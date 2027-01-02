import { extractInlineAttachmentUrls } from '../attachments.ts'
import type { Context } from '../core.ts'
import { allow, check, ensure, list, pm, record, required, requirement, revision, text, type Input, type Requirement } from './model.ts'
import { criteria, scopeChanged } from './evidence.ts'

type Snapshot = (ctx: Context, row: Requirement) => void
type Files = NonNullable<Requirement['attachments']>
type Notes = NonNullable<Requirement['prototypeRules']>
type ValidateNotes = (rows: unknown, label: string) => Notes

// A merge consumes the exact adopted drafts seen by the PM, including the
// destination. It cannot absorb work already started or a second merge.
function checkDraft(ctx: Context, row: Requirement, state: '待评估' | '已并入') {
  ensure(row.state === state && !row.version && !row.owner && !row.urgent && !row.autonomy &&
    !row.tasks.length && !row.claimedAt && !row.hold && !row.acceptance && row.stage === '待领取' &&
    !row.pendingDecisions?.length && !ctx.data.decisions.some(d => d.req === row.id && d.state === '待决策') &&
    !ctx.data.runs.some(run => run.orderId === row.id || run.workId === row.id) &&
    !ctx.data.bugs.some(b => b.req === row.id), row.id + ' 已有安排或关联工作，不能变更归属')
  ensure(ctx.data.proposals.some(p => p.id === row.source && p.state === '已采纳' && p.req === row.id),
    row.id + ' 需要能核对原始提案和采纳记录')
}

function union(rows: Requirement[], key: 'attachments' | 'prototypes'): Files {
  const files = new Map<string, Files[number]>()
  for (const row of rows) for (const file of row[key] ?? []) {
    if (!files.has(file.url)) files.set(file.url, file)
  }
  check(files.size <= 32, '合并后的附件或原型超过 32 项，请核对范围')
  return [...files.values()]
}

// Only the order and display names are editable here. File identity, type and
// ownership come exclusively from already bound files of the locked records.
function arrange(files: Files, ordered: unknown): Files {
  if (ordered === undefined) return files
  const remaining = new Map(files.map(f => [f.url, f]))
  check(Array.isArray(ordered) && ordered.length === files.length, '请保留所有不同的原型')
  return ordered.map(step => {
    const file = remaining.get(step?.url)
    check(file, '原型重复或未关联到本组需求')
    remaining.delete(file.url)
    return {...file, name: required(step.name, '步骤名称', 256)}
  })
}

export function mergeDrafts(ctx: Context, target: Requirement, p: Input, snapshot: Snapshot, validate: ValidateNotes) {
  allow(pm(ctx))
  check(Array.isArray(p.members) && p.members.length >= 2 && p.members.length <= 32, '请核对需要合并的需求')
  const members = p.members.map(entry => {
    const row = requirement(ctx, entry?.id)
    revision(row, entry.revision)
    checkDraft(ctx, row, '待评估')
    ensure(!row.mergedFrom && !row.mergedInto && !row.comments.length && !row.bodyMarks && !row.guide &&
      !row.sourceScenario && !row.executionTitle && row.baseline === target.baseline && row.design === target.design,
      row.id + ' 有独立关联或讨论，请先核对原内容')
    return {row, label: text(entry.label, '环节名称', 48)}
  })
  const rows = members.map(m => m.row)
  check(rows.includes(target) && new Set(rows).size === rows.length, '主需求必须在合并范围内，每条只能选一次')
  const originals = rows.filter(row => row !== target)
  const mergedFrom = originals.map(({id, source, title, revision}) => ({id, source, title, revision}))
  const title = required(p.title, '合并后的需求标题', 256)
  const desc = required(p.desc, '合并后的需求说明', 64000)
  const retained = new Set(rows.flatMap(row => extractInlineAttachmentUrls(row.desc)))
  check(extractInlineAttachmentUrls(desc).every(url => retained.has(url)), '新增正文附件请通过需求编辑保存')
  const notes = (key:'prototypeRules'|'prototypeCopy', name:string) => validate(members.flatMap(({row,label}) =>
    (row[key] ?? []).map(note => ({item: label ? label + ' · ' + note.item : note.item, value: note.value}))), name)
  const patch = {
    title, desc, mergedFrom, mergeRevision: target.revision + 1,
    ends: list([...new Set(rows.flatMap(row => row.ends))], '涉及端'),
    criteria: criteria([...new Set(rows.flatMap(row => row.criteria ?? []))]),
    attachments: union(rows, 'attachments'), prototypes: arrange(union(rows, 'prototypes'), p.steps),
    prototypeRules: notes('prototypeRules', '交互规则'), prototypeCopy: notes('prototypeCopy', '界面文案'),
    prototypeTitle: text(p.prototypeTitle ?? target.prototypeTitle, '原型名称', 256),
    prototypeBody: text(rows.map(row => row.prototypeBody).filter(Boolean).join('\n\n'), '原型说明', 64000),
  }
  snapshot(ctx, target)
  Object.assign(target, patch)
  scopeChanged(ctx, target, '合并需求')
  for (const row of originals) {
    row.mergedInto = target.id
    row.state = '已并入'
    record(ctx, row, 'requirement.merged', '已并入 ' + target.id, {mergedInto: target.id})
  }
  const ids = originals.map(row => row.id)
  record(ctx, target, 'requirement.merge', '合并需求 ' + ids.join('、'), {sources: ids})
}

// A later edit, discussion, or schedule must never be overwritten by undo.
export function unmergeDrafts(ctx: Context, target: Requirement, snapshot: Snapshot) {
  allow(pm(ctx))
  checkDraft(ctx, target, '待评估')
  const before = target.history?.at(-1)
  ensure(target.mergedFrom?.length && target.mergeRevision === target.revision && before &&
    before.revision + 1 === target.revision, '没有可撤回的合并，或合并后已有变更')
  const originals = target.mergedFrom.map(old => {
    const row = requirement(ctx, old.id)
    checkDraft(ctx, row, '已并入')
    ensure(row.mergedInto === target.id && row.source === old.source && row.revision === old.revision + 1,
      '原需求已变化，请重新核对')
    return row
  })
  snapshot(ctx, target)
  const keys = ['title', 'desc', 'ends', 'criteria', 'attachments', 'prototypes', 'prototypeTitle',
    'prototypeBody', 'prototypeCopy', 'prototypeRules'] as const
  for (const key of keys) {
    if (before[key] === undefined) delete target[key]
    else Object.assign(target, {[key]: structuredClone(before[key])})
  }
  delete target.mergedFrom
  delete target.mergeRevision
  scopeChanged(ctx, target, '撤回合并')
  for (const row of originals) {
    delete row.mergedInto
    row.state = '待评估'
    record(ctx, row, 'requirement.unmerged', '从 ' + target.id + ' 恢复独立评估')
  }
  record(ctx, target, 'requirement.unmerge', '撤回合并 ' + originals.map(row => row.id).join('、'))
}
