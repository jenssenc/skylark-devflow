import type { Context } from '../core.ts'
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
      const filter = exact('author', 'period', 'priority', 'impact', 'cost', 'tag', 'source')
      const by = choice(p.sort ?? '按优先级', '排序', ['按优先级', '按时间'])
      const rank = (r: Row) => ['高', '中', '低', '待评估'].indexOf(r.priority || '待评估')
      const time = (r: Row) => Date.parse(r.created || r.time || r.updated) || 0
      rows = data.proposals.filter(i => filter(i) && match(i.id, i.title, i.desc, i.author, i.tag, i.source))
      rows.sort((a, b) => (by === '按优先级' && rank(a) - rank(b)) || time(b) - time(a) || b.id.localeCompare(a.id, 'zh', { numeric: true }))
      break
    }
    case 'bug.list': {
      const filter = exact('author', 'req', 'task', 'owner', 'priority')
      const version = optional(p.version, '版本', 80)
      const block = p.block === undefined ? undefined : bool(p.block, '阻塞标记')
      const parents = new Map<string, Row>(data.requirements.map(r => [r.id, r]))
      rows = data.bugs.filter(b => {
        const r = parents.get(b.req)
        return filter(b) && (!version || version === r?.version) && (block === undefined || b.block === block) &&
          match(b.id, b.title, b.req, b.task, b.author, b.owner, r?.version, r?.title, r?.tasks?.find((t: Row) => t.id === b.task)?.title)
      })
      break
    }
    case 'version.list': {
      const filter = exact('author')
      rows = data.versions.filter(v => filter(v) && match(v.name, v.build, v.author))
      break
    }
    case 'skill.list': {
      const filter = exact('author', 'type', 'scope')
      rows = data.skills.filter(s => filter(s) && match(s.name, s.desc, s.slug, s.author, s.source))
      break
    }
    default: return unsupported()
  }
  const desired = optional(p.state, '状态', 32)
  if (desired && desired !== '全部') rows = rows.filter(r => (r.state ?? (type === 'skill.list' ? '已发布' : '')) === desired)
  const count = new Map<string, number>()
  for (const row of rows) {
    const key = type === 'skill.list' ? row.type : row.state
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize, groups: Object.fromEntries(count) }
}
