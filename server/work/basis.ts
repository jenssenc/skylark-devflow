import { check, required, text, type Basis, type Delivery, type Requirement, type Task } from './model.ts'
import {contributed} from '../../src/work/coverage.ts'

type Scope = Pick<Requirement, 'scopeRevision' | 'criteria'> & Partial<Pick<Requirement,'stage'>>
export const overall = '整体复核'
export const applicable = (r: Scope, t: Partial<Task>) => t.criteria?.length ? t.criteria : r.criteria ?? []

// Scope edits replace inherited criteria but keep extra checks promised with the build.
export function reviewTerms(r: Scope, t: Partial<Task>, d: Delivery) {
  const current = [...new Set([...applicable(r, t), ...(d.extraCriteria ?? d.criteria ?? [])])]
  return current.length ? current : [overall]
}

function base(d: Delivery, criterion: string): Basis {
  return { criterion, code: d.code, build: d.build, api: d.api ?? '', schema: d.schema ?? '', environment: d.environment ?? '' }
}
export function submittedBasis(d: Delivery, value: unknown) {
  const terms = d.criteria.length ? d.criteria : [overall]
  const rows = new Map(terms.map(term => [term, base(d, term)]))
  if (value !== undefined) {
    check(Array.isArray(value) && value.length <= terms.length, '请按每条验收条款填写一份交付依据')
    const seen = new Set<string>()
    for (const item of value) {
      const criterion = required(item?.criterion, '交付依据对应的验收条款', 4000)
      const row = rows.get(criterion)
      check(row && !seen.has(criterion), '条款不属于本次交付或依据重复')
      seen.add(criterion)
      for (const kind of ['api','schema','environment'] as const) {
        if (item[kind] !== undefined) row[kind] = text(item[kind], '条款依据')
      }
    }
  }
  return [...rows.values()]
}

export function basisFor(d: Delivery, terms: string[]) {
  const byName = new Map(d.basis?.map(row => [row.criterion, row]))
  return terms.map(term => ({ ...(byName.get(term) ?? base(d, term)) }))
}
export function updateBasis(d: Delivery, rows: Basis[]) {
  // Rounds written before the basis contract may have valid independent checks.
  // Once adopted, only the old prefix can lack basis snapshots.
  if (!d.basis) d.basisFromCheck = d.checks?.length ?? 0
  d.basis = rows
}
function matches(expected: Basis, actual: Basis | undefined) {
  return !!actual && expected.criterion === actual.criterion && expected.build === actual.build && expected.code === actual.code &&
    expected.api === actual.api && expected.schema === actual.schema && expected.environment === actual.environment
}

// Used by product signoff and the release gate. A check index, unlike a wall
// clock timestamp, is unambiguous for multiple writes in one millisecond.
export function evidenceCurrent(r: Scope, t: Partial<Task>): boolean {
  const d = t.rounds?.at(-1)
  if (t.pendingImpact || t.needsReview?.length || t.state !== '已完成' || !d || !d.pass || !d.tester || !d.by ||
      !d.code || d.code !== t.code || !d.build || d.build !== t.build || d.round !== t.round || !d.evidence ||
      d.evidence !== t.evidence || d.feedback?.length || !d.checks?.length) return false
  const scope = r.scopeRevision ?? 1
  const last = d.checks.at(-1)!
  if (last.scopeRevision !== scope || last.verdict !== d.verdict || last.by !== d.tester) return false
  const terms = reviewTerms(r, t, d)
  const current = new Map(d.basis?.map(row => [row.criterion, row]))
  if (d.basis && (current.size !== terms.length || d.basis.length !== terms.length ||
      terms.some(term => current.get(term)?.code !== d.code || current.get(term)?.build !== d.build))) return false
  const after = new Map<string, number>()
  for (const invalidation of d.invalidations ?? []) {
    if (invalidation.scopeRevision !== scope || invalidation.afterChecks === undefined) continue
    for (const term of invalidation.criteria) after.set(term, Math.max(after.get(term) ?? 0, invalidation.afterChecks))
  }
  const valid = new Set<string>()
  for (const [index, verification] of d.checks.entries()) {
    if (verification.scopeRevision !== scope) continue
    if (verification.pass !== true || !verification.by || !verification.verdict || verification.build !== d.build ||
        verification.by === t.owner || verification.by === d.by || (verification.byId && verification.byId === d.byId)) return false
    // Ignore a contributor's old checks. A later independent recheck can
    // supply those criteria again without rewriting the original record.
    if(r.stage!=='已上线'&&contributed(t.rounds,verification.by,verification.byId,verification.issuedBy))continue
    for (const term of verification.criteria ?? []) {
      if (index < (after.get(term) ?? 0)) continue
      const expected = current.get(term)
      if (expected && index >= (d.basisFromCheck ?? 0) && !matches(expected, verification.basis?.find(b => b.criterion === term))) return false
      if (!expected && verification.basis) return false
      valid.add(term)
    }
  }
  return terms.every(term => valid.has(term))
}
