import type { Context } from '../core.ts'
import { isBlocking } from '../../src/work/blockers.ts'
import { skillView } from '../base-skills.ts'
import { matchesSkill } from '../../src/skill-topics.ts'
import { myBugs } from './bugs.ts'
import { period } from './proposals.ts'
import { bool, choice, human, invalid, optional, unsupported, type Row } from './shared.ts'

function pageNumber(value: unknown, fallback: number, limit = 1_000_000) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > limit) invalid('分页参数超出范围')
  return value
}

// Report groups for the full filtered set, independent of the requested page.
export function list(ctx: Context, type: string, p: Row) {
  human(ctx)
  const page = pageNumber(p.page, 1)
  const pageSize = pageNumber(p.pageSize, 50, 200)
  const q = optional(p.q, '关键字', 256).toLowerCase()
  const match = (...values: unknown[]) => values.join(' ').toLowerCase().includes(q)
  const exact = (...keys: string[]) => {
    const filters = keys.map(k => [k, optional(p[k], '筛选项', 128)])
    return (row: Row) => filters.every(([k, value]) => !value || String(row[k] ?? '') === value)
  }
  const { data } = ctx
  let rows: Row[]
  switch (type) {
    case 'proposal.list': {
      const filter = exact('author', 'impact', 'cost', 'tag', 'source')
      const issue = period(p.period)
      // A later file may reuse an external ID. Match its membership without
      // changing the original issue or counting the same proposal twice.
      const linked = new Set<string>()
      if (issue) for (const file of data.files) {
        if (String(file.period ?? '') === issue) for (const id of file.ids ?? []) linked.add(id)
      }
      const priority = optional(p.priority, '优先级', 32)
      const matrix = optional(p.matrix, '影响与成本', 16)
      if (matrix && !/^[高中低]\/[小中大]$/.test(matrix)) invalid('请核对影响与成本组合')
      const star = p.star !== undefined && bool(p.star, '仅高优先级')
      const by = choice(p.sort ?? '按优先级', '排序', ['按优先级', '按时间'])
      const rank = (r: Row) => ['高', '中', '低', '待评估'].indexOf(r.priority || '待评估')
      const time = (r: Row) => Date.parse(r.created || r.time || r.updated) || 0
      rows = data.proposals.filter(i => filter(i) && (!issue || String(i.period ?? '') === issue || linked.has(i.id)) &&
        (!priority || (i.priority || '待评估') === priority) && (!star || i.priority === '高') &&
        (!matrix || matrix === i.impact + '/' + i.cost) && match(i.id, i.title, i.desc, i.author, i.tag, i.source))
      rows.sort((a, b) => (by === '按优先级' && rank(a) - rank(b)) || time(b) - time(a) || b.id.localeCompare(a.id, 'zh', { numeric: true }))
      break
    }
    case 'bug.list': {
      const filter = exact('author', 'req', 'task', 'owner', 'priority')
      const version = optional(p.version, '版本', 80)
      // The original flag stays queryable after a fix. The release gate uses the live state.
      const block = p.block === undefined ? undefined : bool(p.block, '阻塞标记')
      const blocking = p.blocking === undefined ? undefined : bool(p.blocking, '当前阻塞')
      const parents = new Map<string, Row>(data.requirements.map(r => [r.id, r]))
      rows = data.bugs.filter(b => {
        const r = parents.get(b.req)
        return filter(b) && (!version || version === r?.version) && (block === undefined || b.block === block) &&
          (blocking === undefined || isBlocking(b) === blocking) &&
          match(b.id, b.title, b.req, b.task, b.author, b.owner, r?.version, r?.title, r?.tasks?.find((t: Row) => t.id === b.task)?.title)
      })
      break
    }
    case 'version.list': {
      const filter = exact('author')
      const historical = new Set(data.releases.filter(r => match(r.build)).map(r => r.versionId))
      rows = data.versions.filter(v => filter(v) && (match(v.name, v.build, v.author) || historical.has(v.id)))
      break
    }
    case 'skill.list': {
      const filter = exact('author', 'type', 'scope')
      rows = data.skills.map(skillView).filter(s => filter(s) && matchesSkill(s,q))
      break
    }
    default: return unsupported()
  }
  const desired = optional(p.state, '状态', 32)
  if (type === 'bug.list' && desired === '待我处理') rows = myBugs(ctx, rows)
  else if (desired && desired !== '全部') rows = rows.filter(r => (r.state ?? (type === 'skill.list' ? '已发布' : '')) === desired)
  const count = new Map<string, number>()
  for (const row of rows) {
    const key = type === 'skill.list' ? row.type : row.state
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, groups: Object.fromEntries(count) }
}
