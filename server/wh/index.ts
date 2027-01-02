import {axes, shareOwner, targetCode, workAxis} from '../../src/wh/plan.ts'
import {extraRolesSql,hydrateRoles} from '../member-roles.ts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { fail, type Actor, type ProjectData } from '../core.ts'
import { projectRead, projectStamp, transaction, type Connection, type Database } from '../db.ts'
import { digest, session } from '../identity.ts'
import { operationId as operationSchema } from '../automation/contract.ts'
import {
  WH_ALL_KINDS,
  WH_CORE_KINDS,
  WH_SHEETS,
  DETAIL_SHEETS,
  ROLE_DIRECTION,
  addDays,
  aggregateAgentRuns,
  buildDailySuggestions,
  buildProjectCatalog,
  currentShares,
  daysInMonth,
  defaultRule,
  deviationFor,
  effectiveMinutesPerDay,
  effectiveStepMinutes,
  hasWhPermission,
  isoWeekday,
  minutesToHours,
  mondayOf,
  monthEnd,
  personDaysForEntries, rawDays, withDays, historyDays, estimateDays, estimateHistory,
  round2,
  todayInTimezone,
  type EstimateRecord,
  type MonthStatus,
  type SheetName,
  type TargetKind,
  type WorkEntry,
  type WorkKind,
  type WorkRule,
} from './model.ts'
import {ensureEnabled,settingsFor} from './config.ts'
import { buildWorkbook, type XlsxSheet } from './xlsx.ts'

const uuidSchema = z.uuid()
const monthSchema = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/)
const dateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).refine(validCalendarDate, '工作日期无效')
const workKindSchema = z.enum(WH_ALL_KINDS)
const targetKindSchema = z.enum(['requirement', 'task', 'bug', 'maintenance', 'other'])
const requestOrderSchema = z.enum(['dateAsc', 'dateDesc', 'daysAsc', 'daysDesc'])
const groupKindsSchema = z.string().max(128).transform(value => value.split(',')).pipe(z.array(workKindSchema).min(1).max(WH_ALL_KINDS.length))

export function stable(x: any): any {
  if (Array.isArray(x)) return x.map(stable)
  if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k, stable(x[k])]))
  return x
}

function validCalendarDate(dateStr: string): boolean {
  const [y, m, d] = dateStr.split('-').map(Number)
  return y > 0 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(dateStr.slice(0,7))
}

export interface AuthorizedProject {
  linkDates?: boolean
  id: string
  name: string
  prefix: string
  revision: number
  data: ProjectData
  actor: Actor
  planning?: boolean
  perms: {
    log: boolean
    summary: boolean
    detail: boolean
    export: boolean
    admin: boolean
  }
}

export async function humanSession(conn: Connection, req: FastifyRequest) {
  const access = await session(conn, req)
  if (access.kind !== 'human') fail(403, '外部 Agent 无权访问研发工时接口', 'FORBIDDEN')
  return access
}

function actorFromRow(access: { id: string; name: string }, row: any): Actor {
  const actor: Actor = { id: access.id, name: access.name, kind: 'human', role: row.role }
  return hydrateRoles(actor,row)
}

export function permsOf(actor: Actor) {
  return {
    log: hasWhPermission(actor, 'wh_log'),
    summary: hasWhPermission(actor, 'wh_summary'),
    detail: hasWhPermission(actor, 'wh_detail'),
    export: hasWhPermission(actor, 'wh_export'),
    admin: hasWhPermission(actor, 'wh_admin'),
  }
}

export async function loadAuthorizedProjects(conn: Connection, access: { id: string; name: string }, stateFor: string | null, db?:Database, includeDisabled=false): Promise<AuthorizedProject[]> {
  const read=db && stateFor && stateFor!=='all' ? projectRead(db,stateFor) : undefined
  const { rows } = await conn.query(
    `SELECT p.id, p.name, p.prefix, ${projectStamp} AS stamp,
            CASE WHEN ($2::text='all' OR p.id::text=$2) AND ${projectStamp} IS DISTINCT FROM $3::text THEN p.state::text END AS state,
            p.revision, COALESCE(cfg.planning,true) AS planning, m.role, m.profile_id, r.name AS profile_name, r.permissions, ${extraRolesSql}
     FROM df_project p
     JOIN df_member m ON p.id = m.project_id
     LEFT JOIN df_access_role r ON r.id = m.profile_id
     LEFT JOIN df_wh_config cfg ON cfg.project_id = p.id
     WHERE m.principal_id = $1 AND m.active AND ($4::boolean OR COALESCE(cfg.enabled,true))
     ORDER BY p.created_at, p.id`,
    [access.id, stateFor, read?.stamp??null, includeDisabled],
  )
  return rows.map((row: any) => {
    const actor = actorFromRow(access, row)
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      revision: Number(row.revision),
      planning: row.planning,
      data: read && row.id===stateFor ? read.decode(row) : row.state && JSON.parse(row.state),
      actor,
      perms: permsOf(actor),
    }
  })
}

export async function loadRuleMap(conn: Connection, projectIds: string[]): Promise<Map<string, WorkRule>> {
  const map = new Map<string, WorkRule>()
  for (const id of projectIds) map.set(id, defaultRule(id))
  if (!projectIds.length) return map
  const { rows } = await conn.query(
    `SELECT project_id, minutes_per_day, step_minutes, require_on_deliver, allow_non_req,
            timezone, workdays, effective_month, revision, updated_by_name, updated_at
     FROM df_work_hour_rule WHERE project_id = ANY($1::uuid[])`,
    [projectIds],
  )
  for (const r of rows) {
    map.set(r.project_id, {
      projectId: r.project_id,
      minutesPerDay: Number(r.minutes_per_day),
      stepMinutes: Number(r.step_minutes),
      requireOnDeliver: Boolean(r.require_on_deliver),
      allowNonReq: Boolean(r.allow_non_req),
      timezone: r.timezone,
      workdays: (r.workdays || [1, 2, 3, 4, 5]).map(Number),
      effectiveMonth: r.effective_month || '',
      revision: Number(r.revision),
      updatedByName: r.updated_by_name || '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
    })
  }
  return map
}

async function loadMonthMap(conn: Connection, projectIds: string[], months?: string[]): Promise<Map<string, MonthStatus>> {
  const map = new Map<string, MonthStatus>()
  if (!projectIds.length) return map
  const { rows } = months?.length
    ? await conn.query(
        `SELECT project_id, month, locked, report_version, frozen_minutes_per_day, frozen_step_minutes,
                revision, locked_by_name, locked_at, reason, history
         FROM df_work_hour_month WHERE project_id = ANY($1::uuid[]) AND month = ANY($2::text[])`,
        [projectIds, months],
      )
    : await conn.query(
        `SELECT project_id, month, locked, report_version, frozen_minutes_per_day, frozen_step_minutes,
                revision, locked_by_name, locked_at, reason, history
         FROM df_work_hour_month WHERE project_id = ANY($1::uuid[])`,
        [projectIds],
      )
  for (const r of rows) {
    map.set(`${r.project_id}|${r.month}`, {
      projectId: r.project_id,
      month: r.month,
      locked: Boolean(r.locked),
      reportVersion: Number(r.report_version),
      frozenMinutesPerDay: r.frozen_minutes_per_day == null ? null : Number(r.frozen_minutes_per_day),
      frozenStepMinutes: r.frozen_step_minutes == null ? null : Number(r.frozen_step_minutes),
      revision: Number(r.revision),
      lockedByName: r.locked_by_name || '',
      lockedAt: r.locked_at ? new Date(r.locked_at).toISOString() : null,
      reason: r.reason || '',
      history: Array.isArray(r.history) ? r.history : [],
    })
  }
  return map
}

function defaultMonthStatus(projectId: string, month: string): MonthStatus {
  return {
    projectId,
    month,
    locked: false,
    reportVersion: 1,
    frozenMinutesPerDay: null,
    frozenStepMinutes: null,
    revision: 0,
    lockedByName: '',
    lockedAt: null,
    reason: '',
    history: [],
  }
}

async function loadEstimates(conn: Connection, projectIds: string[], reqId?: string, plansFor?: Pick<AuthorizedProject, 'id' | 'data'>[]): Promise<Map<string, EstimateRecord>> {
  const map = new Map<string, EstimateRecord>()
  if (!projectIds.length) return map
  const { rows } = await conn.query(
    `SELECT project_id, req_id, minutes, centidays, basis, samples, revision, updated_by_name, updated_at, history
     FROM df_work_hour_estimate WHERE project_id = ANY($1::uuid[]) AND ($2::text IS NULL OR req_id=$2)`,
    [projectIds, reqId ?? null],
  )
  for (const r of rows) {
    map.set(`${r.project_id}|${r.req_id}`, {
      projectId: r.project_id,
      reqId: r.req_id,
      minutes: Number(r.minutes),
      centidays: r.centidays,
      basis: r.basis || '',
      samples: Array.isArray(r.samples) ? r.samples : [],
      revision: Number(r.revision),
      updatedByName: r.updated_by_name || '',
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
      history: Array.isArray(r.history) ? r.history : [],
    })
  }
  if (!plansFor) return map
  const activeShares = new Map(plansFor.map(project => [project.id, currentShares(project.data)]))
  // 需求在领取/详情页或工时排期表中填写的按岗位预估工时（df_wh_plan），同步计入需求投入与偏差。
  const { rows: plans } = await conn.query(
    `SELECT p.project_id, p.fields->>'req' AS req_id, p.contributions, p.revision,
            COALESCE(c.created_at, p.created_at) AS updated_at,
            COALESCE(c.writer, '') AS writer
     FROM df_wh_plan p
     LEFT JOIN LATERAL (
       SELECT writer, created_at FROM df_wh_plan_change
       WHERE project_id = p.project_id AND plan_id = p.id
       ORDER BY revision DESC LIMIT 1
     ) c ON true
     WHERE p.project_id = ANY($1::uuid[]) AND p.removed_at IS NULL AND p.fields->>'req' <> ''
       AND ($2::text IS NULL OR p.fields->>'req' = $2)`,
    [projectIds, reqId ?? null],
  )
  for (const p of plans) {
    const entries = Array.isArray(p.contributions) ? activeShares.get(p.project_id)?.(p.contributions) ?? [] : []
    const hasContribution = entries.some(axis => axis && Object.keys(axis).length > 0)
    if (!hasContribution) continue
    const byAxis = axes.map((_, i) =>
      Object.values(entries[i] ?? {}).reduce((sum, n) => sum + Math.round(Number(n) * 100), 0),
    )
    const centidays = byAxis.reduce((sum, n) => sum + n, 0)
    const planUpdatedAt = p.updated_at ? new Date(p.updated_at).toISOString() : ''
    const key = `${p.project_id}|${p.req_id}`
    const existing = map.get(key)
    const parts = axes
      .map((label, i) => (byAxis[i] > 0 ? `${label} ${byAxis[i] / 100}` : ''))
      .filter(Boolean)
    map.set(key, {
      projectId: p.project_id,
      reqId: p.req_id,
      contributions: entries,
      minutes: Math.round((centidays * 480) / 100),
      centidays,
      basis: parts.length ? `岗位预估：${parts.join(' · ')} 人天` : '岗位预估 0 人天',
      samples: existing?.samples ?? [],
      revision: Number(p.revision),
      updatedByName: p.writer || existing?.updatedByName || '',
      updatedAt: planUpdatedAt,
      history: existing?.history ?? [],
    })
  }
  return map
}

type ReportEntry = Pick<WorkEntry, 'id' | 'projectId' | 'principalId' | 'personName' | 'workDate' | 'month' |
  'targetKind' | 'targetId' | 'targetTitle' | 'reqId' | 'versionName' | 'direction' | 'workKind' | 'minutes' | 'centidays' | 'runId'>

function mapReportEntry(r: any): ReportEntry {
  const workDate = r.work_date instanceof Date
    ? r.work_date.toISOString().slice(0, 10)
    : String(r.work_date).slice(0, 10)
  const minutes = Number(r.minutes)
  return {
    id: r.id,
    projectId: r.project_id,
    principalId: r.principal_id,
    personName: r.current_name || r.person_name,
    workDate,
    month: workDate.slice(0, 7),
    targetKind: (r.target_kind || 'requirement') as TargetKind,
    targetId: r.target_id || '',
    targetTitle: r.target_title,
    reqId: r.req_id || '',
    versionName: r.version_name || '未关联',
    direction: r.direction || '通用',
    workKind: r.work_kind as WorkKind,
    minutes,
    centidays: r.centidays,
    runId: r.run_id || '',
  }
}

function mapEntryRow(r: any, projectNames: Map<string, string>): WorkEntry {
  const entry = mapReportEntry(r)
  return {
    ...entry,
    projectName: projectNames.get(r.project_id) ?? '',
    hours: minutesToHours(entry.minutes),
    note: r.note || '',
    sourceRef: r.source_ref || '',
    revision: Number(r.revision),
    voidedAt: r.voided_at ? new Date(r.voided_at).toISOString() : null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : '',
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : '',
  }
}

type EntryQuery = {
  projectIds: string[]
  principalId?: string
  dateFrom?: string
  dateTo?: string
  reqId?: string
  entryId?: string
  entryIds?: string[]
  includeVoided?: boolean
  targetKind?: TargetKind
  targetId?: string
  workKind?: WorkKind
  groupKinds?: WorkKind[]
  direction?: string
  version?: string
}

async function queryEntryRows(conn: Connection, opts: EntryQuery, summaryOnly: boolean) {
  if (!opts.projectIds.length) return []
  const where: string[] = ['w.project_id = ANY($1::uuid[])']
  const params: any[] = [opts.projectIds]
  if (!opts.includeVoided) where.push('w.voided_at IS NULL')
  if (opts.principalId) { params.push(opts.principalId); where.push(`w.principal_id = $${params.length}`) }
  if (opts.dateFrom) { params.push(opts.dateFrom); where.push(`w.work_date >= $${params.length}::date`) }
  if (opts.dateTo) { params.push(opts.dateTo); where.push(`w.work_date <= $${params.length}::date`) }
  if (opts.reqId !== undefined) { params.push(opts.reqId); where.push(`w.req_id = $${params.length}`) }
  if (opts.entryId) { params.push(opts.entryId); where.push(`w.id = $${params.length}`) }
  if (opts.entryIds) { params.push(opts.entryIds); where.push(`w.id = ANY($${params.length}::text[])`) }
  if (opts.targetKind) { params.push(opts.targetKind); where.push(`w.target_kind = $${params.length}`) }
  if (opts.targetId) { params.push(opts.targetId); where.push(`w.target_id = $${params.length}`) }
  if (opts.workKind) { params.push(opts.workKind); where.push(`w.work_kind = $${params.length}`) }
  if (opts.groupKinds) { params.push(opts.groupKinds); where.push(`w.work_kind = ANY($${params.length}::text[])`) }
  if (opts.direction) { params.push(opts.direction); where.push(`COALESCE(NULLIF(w.direction,''),'通用') = $${params.length}`) }
  if (opts.version) { params.push(opts.version); where.push(`COALESCE(NULLIF(w.version_name,''),'未关联') = $${params.length}`) }

  const details = summaryOnly ? '' : ', w.note, w.source_ref, w.revision, w.voided_at, w.created_at, w.updated_at'
  const { rows } = await conn.query(
    `SELECT w.id, w.project_id, w.principal_id, w.person_name, p.name AS current_name,
            to_char(w.work_date, 'YYYY-MM-DD') AS work_date,
            w.target_kind, w.target_id, w.target_title, w.req_id, w.version_name, w.direction, w.work_kind, w.minutes, w.centidays, w.run_id${details}
     FROM df_work_hour w
     LEFT JOIN df_principal p ON p.id = w.principal_id
     WHERE ${where.join(' AND ')}
     ORDER BY w.work_date DESC, w.id DESC`,
    params,
  )
  return rows
}

async function queryEntries(conn: Connection, projectNames: Map<string,string>, opts: EntryQuery) {
  const rows = await queryEntryRows(conn, opts, false)
  return rows.map(row => mapEntryRow(row, projectNames))
}

export async function previousWhOp(
  conn: Connection,
  projectId: string,
  principalId: string,
  opId: string,
  fingerprint?: string,
  checkAccess?: (command:string)=>void,
) {
  const { rows: [saved] } = await conn.query(
    `SELECT o.command, o.fingerprint, o.result, o.project_revision, m.active AND o.project_revision >= m.receipt_floor AS allowed
     FROM df_work_hour_op o
     JOIN df_member m USING (project_id, principal_id)
     WHERE o.project_id = $1 AND o.principal_id = $2 AND o.operation_id = $3`,
    [projectId, principalId, opId],
  )
  if (!saved) return null
  if (!saved.allowed) fail(403, '项目授权已变更，原操作结果不可再读取', 'RECEIPT_EXPIRED')
  if (fingerprint && saved.fingerprint !== fingerprint) fail(409, '该操作标识已用于另一项操作', 'IDEMPOTENCY_CONFLICT')
  checkAccess?.(saved.command)
  return { result: saved.result, revision: Number(saved.project_revision) }
}

export async function lockMemberProject(conn: Connection, req: FastifyRequest, projectId: string, expectedActorId?: string, allowSettings=false) {
  const access = await humanSession(conn, req)
  if (expectedActorId && expectedActorId !== access.id) fail(403, '登录账号已变更，请刷新后再操作', 'ACCOUNT_CHANGED')
  // Lock principal first, then project, in a consistent global order to prevent deadlocks
  await conn.query('SELECT id FROM df_principal WHERE id = $1 FOR UPDATE', [access.id])
  const { rows: [row] } = await conn.query(
    `SELECT p.id, p.name, p.prefix, p.state, p.revision, m.role, m.profile_id, r.name AS profile_name, r.permissions, ${extraRolesSql}
     FROM df_project p
     JOIN df_member m ON p.id = m.project_id
     LEFT JOIN df_access_role r ON r.id = m.profile_id
     WHERE p.id = $1 AND m.principal_id = $2 AND m.active
     FOR UPDATE OF p`,
    [projectId, access.id],
  )
  if (!row) fail(404, '项目不可用', 'NOT_FOUND')
  await humanSession(conn, req)
  const { rows: [member] } = await conn.query(
    `SELECT m.role, m.profile_id, r.name AS profile_name, r.permissions, ${extraRolesSql}
     FROM df_member m LEFT JOIN df_access_role r ON r.id = m.profile_id
     WHERE m.project_id = $1 AND m.principal_id = $2 AND m.active`,
    [projectId, access.id],
  )
  if (!member) fail(404, '项目不可用', 'NOT_FOUND')
  if (!allowSettings) await ensureEnabled(conn,projectId)
  Object.assign(row, member)
  const actor = actorFromRow(access, row)
  return {
    access,
    project: {
      id: row.id as string,
      name: row.name as string,
      prefix: row.prefix as string,
      revision: Number(row.revision),
      data: row.state as ProjectData,
      actor,
      perms: permsOf(actor),
    },
  }
}

export async function bumpProjectRevision(conn: Connection, projectId: string, principalId: string, command: string, subject: string) {
  const { rows: [{ revision }] } = await conn.query(
    'UPDATE df_project SET revision = revision + 1 WHERE id = $1 RETURNING revision',
    [projectId],
  )
  await conn.query(
    'INSERT INTO df_event(project_id, principal_id, revision, command, subject) VALUES($1, $2, $3, $4, $5)',
    [projectId, principalId, revision, command, subject],
  )
  return Number(revision)
}

export async function getWhOperation(db: Database, req: FastifyRequest) {
  const { projectId, operationId } = z.object({ projectId: uuidSchema, operationId: operationSchema }).parse(req.params)
  return transaction(db, async conn => {
    const access = await humanSession(conn, req)
    const project = (await loadAuthorizedProjects(conn,access,null,undefined,true)).find(p=>p.id===projectId)
    if (!project) fail(404,'项目不可用','NOT_FOUND')
    const cfg=await settingsFor(conn,projectId)
    const found = await previousWhOp(conn,projectId,access.id,operationId,undefined,command=>{
      const settings=command==='wh.plan.settings'
      if(!settings && (!cfg.enabled || (command.startsWith('wh.plan.')||command==='wh.estimate') && !cfg.planning ||
        !cfg.apply && ['wh.plan.apply','wh.plan.undo'].includes(command)))fail(403,'该功能已关闭','WH_DISABLED')
      const permission=settings||command==='wh.rule'||command.startsWith('wh.month.')?'admin':
        command==='wh.estimate'?'summary':'log'
      if(!project.perms[permission])fail(403,'当前角色无权读取此记录','ROLE_PERMISSION')
    })
    if (!found) fail(404, '未找到操作结果', 'NOT_FOUND')
    return found
  })
}

// A scheduled operation is a selectable target, never an automatic time entry.
async function catalogFor(conn:Connection,project:AuthorizedProject,rule:WorkRule) {
  const items=buildProjectCatalog(project.id,project.name,project.data,rule.allowNonReq)
  if (!rule.allowNonReq) return items
  const {rows}=await conn.query(
    `SELECT id, fields->>'kind' AS kind, fields->>'title' AS title FROM df_wh_plan p
       LEFT JOIN df_wh_config cfg USING (project_id)
       WHERE p.project_id=$1 AND removed_at IS NULL AND COALESCE(cfg.planning,true)
         AND fields->>'kind' IN ('运维','其他') ORDER BY created_at DESC`,[project.id])
  for(const item of rows)items.push({projectId:project.id,projectName:project.name,targetKind:'other',targetId:item.id,
    targetTitle:item.title,reqId:'',reqTitle:'',versionName:'未关联',direction:'',defaultKind:item.kind==='运维'?'技术维护':'其他',stage:item.kind})
  return items
}

export async function getWhWeek(db: Database, req: FastifyRequest) {
  const q = z.object({
    projectId: uuidSchema,
    week: dateSchema.optional(),
    date: dateSchema.optional(),
  }).parse(req.query)

  return transaction(db, async conn => {
    const access = await humanSession(conn, req)
    const projects = await loadAuthorizedProjects(conn, access, q.projectId, db)
    const proj = projects.find(p => p.id === q.projectId)
    if (!proj) fail(404, '项目不可用', 'NOT_FOUND')
    if (!proj.perms.log) fail(403, '当前项目角色未获授权「填报和更正本人研发工时」', 'ROLE_PERMISSION')

    const rules = await loadRuleMap(conn, [proj.id])
    const rule = rules.get(proj.id)!
    const today = todayInTimezone(rule.timezone)
    const anchorDate = q.date && validCalendarDate(q.date) ? q.date : today
    const weekStart = q.week && validCalendarDate(q.week) ? mondayOf(q.week) : mondayOf(anchorDate)
    const weekDates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
    const weekEnd = weekDates[6]
    const touchedMonths = [...new Set([...weekDates.map(d => d.slice(0, 7)), anchorDate.slice(0, 7), today.slice(0, 7)])]
    const months = await loadMonthMap(conn, [proj.id], touchedMonths)

    const projectNames = new Map([[proj.id, proj.name]])
    const dateFrom = anchorDate < weekStart ? anchorDate : weekStart
    const dateTo = anchorDate > weekEnd ? anchorDate : weekEnd
    const entries = await queryEntries(conn, projectNames, {
      projectIds: [proj.id],
      principalId: access.id,
      dateFrom,
      dateTo,
    })

    const weekEntries = entries.filter(e => e.workDate >= weekStart && e.workDate <= weekEnd)
    const dayEntries = entries.filter(e => e.workDate === anchorDate)
    const catalog = await catalogFor(conn,proj,rule)
    const suggestions = buildDailySuggestions(proj.id, proj.name, proj.data, proj.actor, anchorDate, dayEntries, rule.timezone, catalog)

    const days = weekDates.map(date => {
      const m = date.slice(0, 7)
      const ms = months.get(`${proj.id}|${m}`) ?? defaultMonthStatus(proj.id, m)
      const wd = isoWeekday(date)
      return {
        date,
        month: m,
        weekday: wd,
        isToday: date === today,
        isFuture: date > today,
        isWeekend: !rule.workdays.includes(wd),
        locked: ms.locked,
      }
    })

    const monthStates: Record<string, MonthStatus> = {}
    for (const m of touchedMonths) monthStates[m] = months.get(`${proj.id}|${m}`) ?? defaultMonthStatus(proj.id, m)

    const canSummaryAny = projects.some(p => p.perms.summary)
    const canAdminAny = projects.some(p => p.perms.admin)
    return {
      project: { id: proj.id, name: proj.name, prefix: proj.prefix, role: proj.actor.role },
      actor: { id: proj.actor.id, name: proj.actor.name, role: proj.actor.role },
      permissions: { ...proj.perms, summaryAny: canSummaryAny, adminAny: canAdminAny },
      today,
      anchorDate,
      weekStart,
      weekEnd,
      days,
      rule,
      months: monthStates,
      catalog,
      entries: weekEntries.map(e=>withDays(e,rules,months)),
      dayEntries: dayEntries.map(e=>withDays(e,rules,months)),
      suggestions: suggestions.map(s=>({...s, loggedDays:personDaysForEntries(dayEntries.filter(e=>e.targetId===s.targetId && e.targetKind===s.targetKind),rules,months)})),
    }
  })
}

export async function getWhEntries(db: Database, req: FastifyRequest) {
  const q = z.object({
    projectId: z.union([uuidSchema, z.literal('all')]).optional(),
    mine: z.enum(['0', '1']).optional(),
    entryId: z.string().max(64).optional(),
    month: monthSchema.optional(),
    dateFrom: dateSchema.optional(),
    dateTo: dateSchema.optional(),
    reqId: z.string().max(64).optional(),
    targetKind: targetKindSchema.optional(),
    targetId: z.string().max(64).optional(),
    personId: uuidSchema.optional(),
    workKind: workKindSchema.optional(),
    groupKinds: groupKindsSchema.optional(),
    onlyUnattributed: z.enum(['0','1']).optional(),
    direction: z.string().max(32).optional(),
    version: z.string().max(64).optional(),
    includeHistory: z.enum(['0', '1']).optional(),
  }).parse(req.query)

  return transaction(db, async conn => {
    const access = await humanSession(conn, req)
    const projects = await loadAuthorizedProjects(conn, access, null)
    const mine = q.mine === '1'

    let targetProjects: AuthorizedProject[]
    if (q.projectId && q.projectId !== 'all') {
      const found = projects.find(p => p.id === q.projectId)
      if (!found) fail(404, '项目不可用', 'NOT_FOUND')
      if (mine) {
        if (!found.perms.log) fail(403, '当前角色无权查看个人工时', 'ROLE_PERMISSION')
      } else if (!found.perms.detail) {
        fail(403, '当前角色未获授权「查看团队工时逐笔明细」', 'ROLE_PERMISSION')
      }
      targetProjects = [found]
    } else if (mine) {
      targetProjects = projects.filter(p => p.perms.log)
    } else {
      targetProjects = projects.filter(p => p.perms.detail)
      if (!targetProjects.length) fail(403, '当前角色未获授权「查看团队工时逐笔明细」', 'ROLE_PERMISSION')
    }

    const projectNames = new Map(targetProjects.map(p => [p.id, p.name]))
    const dateFrom = q.dateFrom ?? (q.month ? `${q.month}-01` : undefined)
    const dateTo = q.dateTo ?? (q.month ? monthEnd(q.month) : undefined)
    if (dateFrom && dateTo && dateFrom > dateTo) fail(400,'开始日期不能晚于结束日期','INVALID_DATE')
    if (q.onlyUnattributed === '1' && q.reqId) fail(400, '非需求工作不能同时指定需求编号', 'INVALID_INPUT')
    const entries = await queryEntries(conn, projectNames, {
      projectIds: targetProjects.map(p => p.id),
      principalId: mine ? access.id : q.personId,
      dateFrom,
      dateTo,
      reqId: q.onlyUnattributed === '1' ? '' : q.reqId,
      groupKinds: q.groupKinds,
      entryId: q.entryId,
      targetKind: q.targetKind,
      targetId: q.targetId,
      workKind: q.workKind,
      direction: q.direction,
      version: q.version,
    })

    const ids = targetProjects.map(p => p.id)
    const rules = await loadRuleMap(conn, ids)
    const months = await loadMonthMap(conn, ids)
    const historyByEntry: Record<string, any[]> = {}
    if (q.includeHistory === '1' && entries.length) {
      const { rows } = await conn.query(
        `SELECT entry_id, project_id, revision, action, actor_name, reason, before_data, after_data, created_at
         FROM df_work_hour_history
         WHERE entry_id = ANY($1::text[])
         ORDER BY revision DESC, id DESC`,
        [entries.map(e => e.id)],
      )
      for (const h of rows) {
        (historyByEntry[h.entry_id] ??= []).push({
          revision: Number(h.revision),
          action: h.action,
          by: h.actor_name,
          reason: h.reason || '',
          ...historyDays(h,rules,months),
          time: h.created_at ? new Date(h.created_at).toISOString() : '',
        })
      }
    }

    const totalMinutes = entries.reduce((s, e) => s + e.minutes, 0)
    return { entries: entries.map(e=>withDays(e,rules,months)), historyByEntry, totalDays:personDaysForEntries(entries,rules,months), totalMinutes, totalHours: minutesToHours(totalMinutes) }
  })
}

export async function getWhItemSummary(db: Database, req: FastifyRequest) {
  const q = z.object({
    projectId: uuidSchema,
    targetKind: targetKindSchema,
    targetId: z.string().trim().min(1).max(64),
    reqId: z.string().trim().max(64).optional(),
  }).parse(req.query)

  return transaction(db, async conn => {
    const access = await humanSession(conn, req)
    const projects = await loadAuthorizedProjects(conn, access, q.projectId, db)
    const proj = projects.find(p => p.id === q.projectId)
    if (!proj) fail(404, '项目不可用', 'NOT_FOUND')
    if (!proj.perms.log && !proj.perms.summary) fail(403, '当前角色无权查看工时汇总', 'ROLE_PERMISSION')

    const target = buildProjectCatalog(proj.id,proj.name,proj.data,true).find(item =>
      item.targetKind===q.targetKind && item.targetId===q.targetId)
    const reqId = target?.reqId || ''
    if (q.reqId && reqId!==q.reqId) fail(400,'工时事项与所属需求不匹配','INVALID_REQUIREMENT')

    const rules = await loadRuleMap(conn, [proj.id])
    const months = await loadMonthMap(conn, [proj.id])
    const myItemRows = (await queryEntryRows(conn, {
      projectIds: [proj.id],
      principalId: access.id,
      targetKind: q.targetKind,
      targetId: q.targetId,
    }, true)).map(mapReportEntry)
    let myItemDays = personDaysForEntries(myItemRows, rules, months)
    let myItemCount = myItemRows.length

    let directDays = 0
    let subtaskDays = 0
    let bugDays = 0
    let reqTotalDays = 0
    let myReqDays = myItemDays
    let mySubtaskDays = 0
    let estimateDaysVal: number | null = null

    if (reqId) {
      const reqRows = (await queryEntryRows(conn, {
        projectIds: [proj.id],
        reqId,
        principalId: proj.perms.summary ? undefined : access.id,
      }, true)).map(mapReportEntry)
      const reqObj = (proj.data.requirements || []).find((r: any) => r.id === reqId)
      const directTaskIds = new Set<string>((reqObj?.tasks || []).filter((t: any) => t.direct).map((t: any) => t.id))
      const isDirect = (e: ReportEntry) => e.targetKind === 'requirement' || (e.targetKind === 'task' && directTaskIds.has(e.targetId))
      const isSubtask = (e: ReportEntry) => e.targetKind === 'task' && !directTaskIds.has(e.targetId)
      if (q.targetKind==='requirement') {
        const own = reqRows.filter(entry=>entry.principalId===access.id && isDirect(entry))
        myItemDays=personDaysForEntries(own,rules,months)
        myItemCount=own.length
      }
      directDays = personDaysForEntries(reqRows.filter(isDirect), rules, months)
      subtaskDays = personDaysForEntries(reqRows.filter(isSubtask), rules, months)
      bugDays = personDaysForEntries(reqRows.filter(e => e.targetKind === 'bug'), rules, months)
      reqTotalDays = personDaysForEntries(reqRows, rules, months)
      myReqDays = personDaysForEntries(reqRows.filter(e => e.principalId === access.id), rules, months)
      mySubtaskDays = personDaysForEntries(reqRows.filter(e => e.principalId === access.id && isSubtask(e)), rules, months)
      const est = (await loadEstimates(conn, [proj.id], reqId, [proj])).get(`${proj.id}|${reqId}`)
      if (est) estimateDaysVal = round2(estimateDays(est, rules, months))
    }

    return {
      reqId,
      myItemDays,
      myItemCount,
      team: proj.perms.summary,
      directDays,
      subtaskDays,
      bugDays,
      reqTotalDays,
      myReqDays,
      mySubtaskDays,
      estimateDays: estimateDaysVal,
    }
  })
}

const daysSchema = z.number().nonnegative().max(1250).refine(n => Math.round(n*100)/100===n, '工时最多保留两位小数')
const duration = {
  minutes: z.number().int().min(0).max(1440).optional(),
  personDays: daysSchema.optional(),
}
const createEntryBody = z.strictObject({
  action: z.literal('create'),
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  workDate: dateSchema,
  targetKind: targetKindSchema,
  targetId: z.string().trim().min(1).max(64),
  workKind: workKindSchema,
  ...duration,
  note: z.string().max(2000).optional(),
  direction: z.string().trim().max(32).optional(),
  sourceRef: z.string().trim().max(200).optional(),
  runId: z.string().trim().max(64).optional(),
})

const updateEntryBody = z.strictObject({
  action: z.literal('update'),
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  id: z.string().trim().min(1).max(64),
  revision: z.number().int().positive(),
  workDate: dateSchema.optional(),
  workKind: workKindSchema.optional(),
  ...duration,
  note: z.string().max(2000).optional(),
  direction: z.string().trim().max(32).optional(),
  reason: z.string().max(500).optional(),
})

const voidEntryBody = z.strictObject({
  action: z.literal('void'),
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  id: z.string().trim().min(1).max(64),
  revision: z.number().int().positive(),
  reason: z.string().max(500).optional(),
})

const batchItemSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('create'),
    workDate: dateSchema,
    targetKind: targetKindSchema,
    targetId: z.string().trim().min(1).max(64),
    workKind: workKindSchema,
    ...duration,
    note: z.string().max(2000).optional(),
    direction: z.string().trim().max(32).optional(),
    sourceRef: z.string().trim().max(200).optional(),
  }),
  z.strictObject({
    mode: z.literal('update'),
    id: z.string().trim().min(1).max(64),
    revision: z.number().int().positive(),
    ...duration,
    note: z.string().max(2000).optional(),
    reason: z.string().max(500).optional(),
  }),
  z.strictObject({
    mode: z.literal('void'),
    id: z.string().trim().min(1).max(64),
    revision: z.number().int().positive(),
    reason: z.string().max(500).optional(),
  }),
])

const batchEntryBody = z.strictObject({
  action: z.literal('batch'),
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  items: z.array(batchItemSchema).min(1).max(100),
})

const entryActionSchema = z.discriminatedUnion('action', [
  createEntryBody,
  updateEntryBody,
  voidEntryBody,
  batchEntryBody,
])

type Duration = {minutes?:number; personDays?:number}
function normalizeDuration(item: Duration, rule:WorkRule, month:string, previous?:WorkEntry) {
  if (item.minutes !== undefined && item.personDays !== undefined) fail(400,'工时不能重复指定单位','INVALID_DURATION')
  if (item.minutes === undefined && item.personDays === undefined && previous) {
    if (previous.month === month || previous.centidays == null) return {minutes:previous.minutes,centidays:previous.centidays ?? null}
    item = {personDays:previous.centidays/100}
  }
  if (item.personDays !== undefined) {
    const centidays = Math.round(item.personDays*100)
    const standard = effectiveMinutesPerDay(rule,null,month)
    if (centidays > 125000) fail(400,'单笔工时不能超过 1250 人天','INVALID_DURATION')
    return {minutes:Math.min(600000, Math.round(centidays*standard/100)),centidays}
  }
  if (item.minutes === undefined) fail(400,'请填写人天数','INVALID_DURATION')
  if (item.minutes % effectiveStepMinutes(rule,null,month)) fail(400,'旧工时不满足项目步长，请按人天重新填写','INVALID_STEP')
  return {minutes:item.minutes,centidays:null}
}

async function checkMonthUnlocked(conn: Connection, projectId: string, month: string) {
  const { rows: [m] } = await conn.query(
    'SELECT locked FROM df_work_hour_month WHERE project_id = $1 AND month = $2',
    [projectId, month],
  )
  if (m?.locked) {
    const [y, mm] = month.split('-')
    fail(409, `${y} 年 ${Number(mm)} 月已封存，无法新增、更正或作废工时`, 'MONTH_LOCKED')
  }
}

// Legacy minute-based daily entries keep the 24h cross-project daily cap.
// Modern person-day entries (centidays != null) represent item-level actuals (e.g. 5 person-days
// logged on requirement delivery) and are not bounded by a single calendar day.
async function checkCrossProjectDailyCap(conn:Connection,principalId:string,days:string[]) {
  if (!days.length) return
  const {rows:[over]}=await conn.query(
    `SELECT to_char(w.work_date,'YYYY-MM-DD') AS day
       FROM df_work_hour w
      WHERE w.principal_id=$1 AND w.work_date=ANY($2::date[]) AND w.voided_at IS NULL AND w.centidays IS NULL
      GROUP BY w.work_date
      HAVING SUM(w.minutes * 100) > 144000
      ORDER BY w.work_date LIMIT 1`, [principalId,days])
  if(over)fail(400,`${over.day} 跨项目合计超过单日上限，请调小人天数，本次未修改`,'DAILY_CAP_EXCEEDED')
}

export async function mutateWhEntry(db: Database, req: FastifyRequest) {
  const input = entryActionSchema.parse(req.body)
  const fingerprint = digest(JSON.stringify(['wh.' + input.action, stable(input)]))

  return transaction(db, async conn => {
    const { access, project } = await lockMemberProject(conn, req, input.projectId, input.expectedActorId)
    if (!project.perms.log) fail(403, '当前项目角色未获授权「填报和更正本人研发工时」', 'ROLE_PERMISSION')

    const prior = await previousWhOp(conn, project.id, access.id, input.operationId, fingerprint)
    if (prior) return prior

    const rules = await loadRuleMap(conn, [project.id])
    const rule = rules.get(project.id)!
    const today = todayInTimezone(rule.timezone)
    const projectNames = new Map([[project.id, project.name]])

    const loadOwnEntry = async (id: string, expectedRevision: number) => {
      const { rows: [row] } = await conn.query(
        `SELECT w.*, p.name AS current_name, to_char(w.work_date, 'YYYY-MM-DD') AS work_date
         FROM df_work_hour w LEFT JOIN df_principal p ON p.id = w.principal_id
         WHERE w.id = $1 AND w.project_id = $2`,
        [id, project.id],
      )
      if (!row || row.voided_at) fail(404, '未找到有效的工时记录', 'NOT_FOUND')
      if (row.principal_id !== access.id) fail(403, '只能修改或作废本人的工时记录', 'FORBIDDEN')
      if (Number(row.revision) !== expectedRevision) {
        fail(409, `该记录已在其他窗口更新（当前修订 ${row.revision}），请刷新核对后再试`, 'REVISION_CONFLICT')
      }
      return mapEntryRow(row, projectNames)
    }

    let targets:Map<string,ReturnType<typeof buildProjectCatalog>[number]>|undefined
    const doCreate = async (item: {
      workDate: string
      targetKind: TargetKind
      targetId: string
      workKind: WorkKind
      minutes?: number
      personDays?: number
      note?: string
      direction?: string
      sourceRef?: string
      runId?: string
    }) => {
      if (!validCalendarDate(item.workDate)) fail(400, '工作日期无效', 'INVALID_DATE')
      if (item.workDate > today) fail(400, '不能登记未来日期的实际工时，请放入预计工时', 'FUTURE_DATE')
      const month = item.workDate.slice(0, 7)
      await checkMonthUnlocked(conn, project.id, month)
      const {minutes,centidays} = normalizeDuration(item,rule,month)

      if (item.targetKind === 'other' && !rule.allowNonReq) {
        fail(403, '当前项目未开启非需求工时类别', 'NON_REQ_DISABLED')
      }
      targets ??= new Map((await catalogFor(conn,project,rule))
        .map(target=>[target.targetKind+':'+target.targetId,target]))
      const target = targets.get(item.targetKind+':'+item.targetId)
      if (!target) fail(404, `未在当前项目找到工作事项 ${item.targetId}`, 'TARGET_NOT_FOUND')

      const parent = project.data.requirements.find(row => row.id === target.reqId)
      const role = workAxis(project.actor, item.targetKind === 'task' ? [target.direction] : parent?.ends, item.workKind === '需求分析')
      const auto = item.workKind === '需求分析' ? '产品' : item.targetKind === 'task' || item.targetKind === 'requirement'
        ? role === 4 ? ROLE_DIRECTION[project.actor.role] : axes[role] : target.direction
      const direction = (item.direction || auto || ROLE_DIRECTION[project.actor.role] || '通用').slice(0, 32)
      const note = (item.note ?? '').trim() || (minutes === 0 ? '当日无项目投入' : target.targetTitle)
      const { rows: [{ seq }] } = await conn.query("SELECT nextval('df_work_hour_seq') AS seq")
      const id = `WH-${seq}`

      await conn.query(
        `INSERT INTO df_work_hour(
           id, project_id, principal_id, person_name, work_date, target_kind, target_id,
           target_title, req_id, version_name, direction, work_kind, minutes, note, source_ref, run_id, revision, centidays
         ) VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,1,$17)`,
        [
          id, project.id, access.id, project.actor.name, item.workDate, target.targetKind, target.targetId,
          target.targetTitle, target.reqId, target.versionName, direction, item.workKind, minutes,
          note, item.sourceRef || '', item.runId || '', centidays,
        ],
      )

      const created: WorkEntry = {
        id,
        projectId: project.id,
        projectName: project.name,
        principalId: access.id,
        personName: project.actor.name,
        workDate: item.workDate,
        month,
        targetKind: target.targetKind,
        targetId: target.targetId,
        targetTitle: target.targetTitle,
        reqId: target.reqId,
        versionName: target.versionName,
        direction,
        workKind: item.workKind,
        minutes, centidays,
        hours: minutesToHours(minutes),
        note,
        sourceRef: item.sourceRef || '',
        runId: item.runId || '',
        revision: 1,
        voidedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      await conn.query(
        `INSERT INTO df_work_hour_history(entry_id, project_id, revision, action, actor_id, actor_name, reason, before_data, after_data)
         VALUES ($1,$2,1,'create',$3,$4,'',NULL,$5::jsonb)`,
        [id, project.id, access.id, project.actor.name, JSON.stringify({
          workDate: created.workDate, workKind: created.workKind, minutes, centidays, note: created.note, direction: created.direction,
        })],
      )
      return withDays(created,rules,new Map())
    }

    const doUpdate = async (item: {
      existing: WorkEntry
      workDate?: string
      workKind?: WorkKind
      minutes?: number
      personDays?: number
      note?: string
      direction?: string
      reason?: string
    }) => {
      const old = item.existing
      const nextDate = item.workDate ?? old.workDate
      if (!validCalendarDate(nextDate)) fail(400, '工作日期无效', 'INVALID_DATE')
      if (nextDate > today) fail(400, '不能修改为未来日期', 'FUTURE_DATE')
      await checkMonthUnlocked(conn, project.id, old.month)
      const nextMonth = nextDate.slice(0, 7)
      if (nextMonth !== old.month) await checkMonthUnlocked(conn, project.id, nextMonth)

      const {minutes:nextMinutes,centidays} = normalizeDuration(item,rule,nextMonth,old)
      const nextKind = item.workKind ?? old.workKind
      const nextNote = item.note !== undefined ? item.note.trim() : old.note
      const nextDirection = item.direction !== undefined && item.direction.trim() ? item.direction.trim() : old.direction
      const nextRev = old.revision + 1

      await conn.query(
        `UPDATE df_work_hour
         SET work_date = $1::date, work_kind = $2, minutes = $3, note = $4, direction = $5,
             revision = $6, centidays = $8, updated_at = clock_timestamp()
         WHERE id = $7`,
        [nextDate, nextKind, nextMinutes, nextNote, nextDirection, nextRev, old.id, centidays],
      )
      await conn.query(
        `INSERT INTO df_work_hour_history(entry_id, project_id, revision, action, actor_id, actor_name, reason, before_data, after_data)
         VALUES ($1,$2,$3,'update',$4,$5,$6,$7::jsonb,$8::jsonb)`,
        [
          old.id, project.id, nextRev, access.id, project.actor.name, (item.reason || '').trim(),
          JSON.stringify({ workDate: old.workDate, workKind: old.workKind, minutes: old.minutes, centidays: old.centidays, note: old.note, direction: old.direction }),
          JSON.stringify({ workDate: nextDate, workKind: nextKind, minutes: nextMinutes, centidays, note: nextNote, direction: nextDirection }),
        ],
      )
      return withDays({
        ...old, centidays,
        workDate: nextDate,
        month: nextMonth,
        workKind: nextKind,
        minutes: nextMinutes,
        hours: minutesToHours(nextMinutes),
        note: nextNote,
        direction: nextDirection,
        revision: nextRev,
        updatedAt: new Date().toISOString(),
      },rules,new Map())
    }

    const doVoid = async (existing: WorkEntry, reason?: string) => {
      await checkMonthUnlocked(conn, project.id, existing.month)
      const nextRev = existing.revision + 1
      const cleanReason = (reason || '').trim() || '本人清除记录'
      await conn.query(
        `UPDATE df_work_hour
         SET voided_at = clock_timestamp(), void_reason = $1, revision = $2, updated_at = clock_timestamp()
         WHERE id = $3`,
        [cleanReason, nextRev, existing.id],
      )
      await conn.query(
        `INSERT INTO df_work_hour_history(entry_id, project_id, revision, action, actor_id, actor_name, reason, before_data, after_data)
         VALUES ($1,$2,$3,'void',$4,$5,$6,$7::jsonb,NULL)`,
        [
          existing.id, project.id, nextRev, access.id, project.actor.name, cleanReason,
          JSON.stringify({ workDate: existing.workDate, workKind: existing.workKind, minutes: existing.minutes, centidays: existing.centidays, note: existing.note }),
        ],
      )
      return withDays({ ...existing, revision: nextRev, voidedAt: new Date().toISOString() },rules,new Map())
    }

    let result: any
    let subject = ''
    if (input.action === 'create') {
      result = await doCreate(input)
      subject = result.id
    } else if (input.action === 'update') {
      const existing = await loadOwnEntry(input.id, input.revision)
      result = await doUpdate({ existing, ...input })
      subject = result.id
    } else if (input.action === 'void') {
      const existing = await loadOwnEntry(input.id, input.revision)
      result = await doVoid(existing, input.reason)
      subject = result.id
    } else {
      const loaded = new Map<string, WorkEntry>()
      for (const item of input.items) {
        if (item.mode === 'create') continue
        if (loaded.has(item.id)) fail(400, '同一批量请求不能重复操作同一条记录', 'DUPLICATE_IN_BATCH')
        loaded.set(item.id,await loadOwnEntry(item.id,item.revision))
      }
      const created: WorkEntry[] = []
      const updated: WorkEntry[] = []
      const voided: WorkEntry[] = []
      for (const item of input.items) {
        if (item.mode === 'create') created.push(await doCreate(item))
        else if (item.mode === 'update') updated.push(await doUpdate({ existing: loaded.get(item.id)!, ...item }))
        else voided.push(await doVoid(loaded.get(item.id)!, item.reason))
      }
      result = { created, updated, voided, count: created.length + updated.length + voided.length }
      subject = created[0]?.id || updated[0]?.id || voided[0]?.id || 'batch'
    }

    const changed:WorkEntry[] = input.action==='batch' ? [...result.created,...result.updated] : input.action==='void' ? [] : [result]
    const legacyDays = [...new Set(changed.filter(e=>e.centidays==null).map(e=>e.workDate))]
    await checkCrossProjectDailyCap(conn,access.id,legacyDays)
    const revision = await bumpProjectRevision(conn, project.id, access.id, 'wh.' + input.action, subject)
    await conn.query(
      `INSERT INTO df_work_hour_op(project_id, principal_id, operation_id, fingerprint, command, project_revision, result)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [project.id, access.id, input.operationId, fingerprint, 'wh.' + input.action, revision, JSON.stringify(result)],
    )
    return { result, revision }
  })
}

interface ReportQueryParams {
  month: string
  requestOrder?: z.infer<typeof requestOrderSchema>
  workDate?: string
  groupKinds?: WorkKind[]
  includeEntries?: boolean
  preview?: boolean
  projectId?: string
  detailProjectId?: string
  version?: string
  personId?: string
  direction?: string
  workKind?: WorkKind
  reqId?: string
  allTime?: boolean
  targetReqId?: string
  entire?: boolean
}

function groupEntries(entries:ReportEntry[], keyFor:(row:ReportEntry)=>string) {
  const groups=new Map<string,ReportEntry[]>()
  for(const entry of entries){
    const key=keyFor(entry)
    const group=groups.get(key)
    if(group)group.push(entry)
    else groups.set(key,[entry])
  }
  return groups
}

function minutesByKind(entries:ReportEntry[], kinds:WorkKind[]){
  const minutes:Record<string,number>=Object.fromEntries(kinds.map(kind=>[kind,0]))
  for(const entry of entries)minutes[entry.workKind]+=entry.minutes
  return minutes
}

// 同一项目同一个月可能既有旧分钟记录，也有按人天填写的新记录。分组保留两套原始量，避免重复折算。
async function recordedMonths(conn: Connection, projectIds: string[]) {
  const { rows } = await conn.query<{ month: string }>(
    `SELECT to_char(recorded, 'YYYY-MM') AS month
       FROM (SELECT DISTINCT date_trunc('month', work_date::timestamp) AS recorded
               FROM df_work_hour WHERE project_id = ANY($1::uuid[]) AND voided_at IS NULL) history
      UNION SELECT month FROM df_work_hour_month WHERE project_id = ANY($1::uuid[])
      ORDER BY month DESC`,
    [projectIds],
  )
  return rows.map(row => row.month)
}

async function priorMonths(conn: Connection, projectIds: string[], startDate: string) {
  const { rows } = await conn.query(
    `SELECT project_id, req_id, to_char(work_date,'YYYY-MM') AS month,
            sum(minutes) AS minutes, sum(centidays) AS centidays, bool_or(work_kind='人工复核') AS reviewed,
            bool_or(work_kind='需求分析') AS analyzed
       FROM df_work_hour
      WHERE project_id = ANY($1::uuid[]) AND work_date < $2::date AND voided_at IS NULL
      GROUP BY project_id, req_id, to_char(work_date,'YYYY-MM'), (centidays IS NULL)
      ORDER BY month DESC`,
    [projectIds, startDate],
  )
  const totals = new Map<string, Pick<ReportEntry, 'projectId' | 'month' | 'minutes' | 'centidays'>[]>()
  let reviewed = false
  let analyzed = false
  for (const row of rows) {
    reviewed ||= row.reviewed
    analyzed ||= row.analyzed
    if (!row.req_id) continue
    const key = row.project_id + '|' + row.req_id
    const group = totals.get(key) ?? []
    group.push({ projectId: row.project_id, month: row.month, minutes: Number(row.minutes),
      centidays: row.centidays == null ? null : Number(row.centidays) })
    totals.set(key, group)
  }
  return { totals, reviewed, analyzed }
}

async function monthFacets(conn: Connection, projectIds: string[], start: string, end: string) {
  const { rows } = await conn.query(
    `SELECT latest.principal_id AS "principalId", p.name AS "personName",
            COALESCE(NULLIF(latest.version_name,''),'未关联') AS "versionName",
            COALESCE(NULLIF(latest.direction,''),'通用') AS direction
       FROM (
         SELECT principal_id, version_name, direction, work_date, max(id) AS id
           FROM df_work_hour
          WHERE project_id = ANY($1::uuid[]) AND voided_at IS NULL AND work_date BETWEEN $2::date AND $3::date
          GROUP BY principal_id, version_name, direction, work_date
       ) latest JOIN df_principal p ON p.id = latest.principal_id
      ORDER BY latest.work_date DESC, latest.id DESC`,
    [projectIds, start, end],
  )
  const { rows: [review] } = await conn.query(
    `SELECT bool_or(work_kind='人工复核') AS reviewed, bool_or(work_kind='需求分析') AS analyzed
      FROM df_work_hour WHERE project_id = ANY($1::uuid[])
      AND work_date <= $2::date AND voided_at IS NULL AND work_kind IN ('人工复核','需求分析')`,
    [projectIds, end],
  )
  return { rows, reviewed: review.reviewed, analyzed: review.analyzed }
}

const isRework=(entry:ReportEntry)=>entry.workKind==='需求变更'||entry.workKind==='缺陷修复'||entry.workKind==='验收返工'

async function computeReportData(
  db: Database,
  conn: Connection,
  access: { id: string; name: string },
  params: ReportQueryParams,
  requireExport = false,
) {
  const allProjects = await loadAuthorizedProjects(conn, access, params.projectId || 'all', db)
  const summaryProjects = allProjects.filter(p => p.perms.summary)

  let scopedProjects: AuthorizedProject[]
  if (params.projectId && params.projectId !== 'all') {
    const found = allProjects.find(p => p.id === params.projectId)
    if (!found) fail(404, '项目不可用', 'NOT_FOUND')
    if (!found.perms.summary) fail(403, '当前角色未获授权「查看团队工时汇总与分析」', 'ROLE_PERMISSION')
    if (requireExport && !found.perms.export) fail(403, '当前角色未获授权「导出工时 Excel 工作簿」', 'ROLE_PERMISSION')
    scopedProjects = [found]
  } else {
    scopedProjects = requireExport ? summaryProjects.filter(p => p.perms.export) : summaryProjects
    if (!scopedProjects.length) {
      fail(403, requireExport ? '当前角色未获授权「导出工时 Excel 工作簿」' : '当前角色未获授权「查看团队工时汇总与分析」', 'ROLE_PERMISSION')
    }
  }

  const projectIds = scopedProjects.map(p => p.id)
  const projectNames = new Map(scopedProjects.map(p => [p.id, p.name]))
  const rules = await loadRuleMap(conn, projectIds)
  const monthsMap = await loadMonthMap(conn, projectIds)

  const month = params.month
  const endDate = monthEnd(month)
  const startDate = `${month}-01`
  const primaryRule = rules.get(scopedProjects[0].id)!
  const today = todayInTimezone(primaryRule.timezone)

  const canDetailAll = scopedProjects.every(p => p.perms.detail)
  const includeEntries = canDetailAll && params.includeEntries !== false
  const monthly = !params.reqId && params.targetReqId === undefined
  const preview = monthly && includeEntries && params.preview
  const singleReq = !requireExport && !params.entire && params.targetReqId === undefined ? params.reqId : undefined
  const estimates = await loadEstimates(conn, projectIds, singleReq, params.targetReqId === undefined ? scopedProjects : undefined)
  const facets = singleReq ? await monthFacets(conn, projectIds, startDate, endDate) : undefined
  const prior = monthly ? await priorMonths(conn, projectIds, startDate) : undefined
  const scope = { projectIds, reqId: singleReq, dateFrom: monthly ? startDate : undefined, dateTo: params.targetReqId === undefined ? endDate : undefined }
  const historical = (includeEntries && !preview) || (params.reqId && canDetailAll && !requireExport)
    ? await queryEntries(conn, projectNames, scope)
    : (await queryEntryRows(conn, scope, true)).map(mapReportEntry)
  const allUpToMonth = scope.dateTo ? historical : historical.filter(entry => entry.workDate <= endDate)
  const monthAll = monthly ? allUpToMonth : allUpToMonth.filter(e => e.workDate >= startDate)
  const requirementKey=(entry:ReportEntry)=>entry.projectId+'|'+entry.reqId
  const cumulative=groupEntries(allUpToMonth,requirementKey)

  // Available filter options from the month's data + project metadata
  const versionSet = new Set<string>()
  const directionSet = new Set<string>()
  const peopleMap = new Map<string, { id: string; name: string; direction: string }>()
  const reqTitleMap = new Map<string, { title: string; version: string; stage: string; ends: string[]; projectId: string; projectName: string }>()

  for (const p of scopedProjects) {
    for (const v of p.data.versions || []) versionSet.add(v.name)
    for (const m of p.data.members || []) {
      if (m.kind === 'human' && !m.example) {
        peopleMap.set(m.id, { id: m.id, name: m.name, direction: ROLE_DIRECTION[m.role] || '协作' })
      }
    }
    for (const r of p.data.requirements || []) {
      reqTitleMap.set(`${p.id}|${r.id}`, {
        title: r.title,
        version: r.version || '未排期',
        stage: r.version ? (r.stage || '待领取') : (r.state || '待评估'),
        ends: r.ends || [],
        projectId: p.id,
        projectName: p.name,
      })
      for (const e of r.ends || []) directionSet.add(e)
      for (const t of r.tasks || []) if (t.end) directionSet.add(t.end)
    }
  }
  for (const e of facets?.rows ?? monthAll) {
    if (e.versionName) versionSet.add(e.versionName)
    if (e.direction) directionSet.add(e.direction)
    if (!peopleMap.has(e.principalId)) {
      peopleMap.set(e.principalId, { id: e.principalId, name: e.personName, direction: e.direction || '通用' })
    }
  }

  // Apply active filters unless entire=true (entire must clear filters across ALL tables, calendar, and agent runs!)
  const effVersion = params.entire ? undefined : params.version
  const effPersonId = params.entire ? undefined : params.personId
  const effDirection = params.entire ? undefined : params.direction
  const effWorkKind = params.entire ? undefined : params.workKind
  const effReqId = params.entire ? undefined : params.reqId

  const workDate = effReqId ? params.workDate : undefined
  const groupKinds = effReqId ? params.groupKinds : undefined
  const filterNarrowed = Boolean(effPersonId || effDirection || effWorkKind || workDate || groupKinds)
  const unfilteredScope = !effVersion && !effPersonId && !effDirection && !effWorkKind && !effReqId
  const filteredMonth = unfilteredScope
    ? monthAll
    : monthAll.filter(e => {
        if (effVersion && e.versionName !== effVersion) return false
        if (effPersonId && e.principalId !== effPersonId) return false
        if (effDirection && e.direction !== effDirection) return false
        if (effWorkKind && e.workKind !== effWorkKind) return false
        if (workDate && e.workDate !== workDate) return false
        if (groupKinds && !groupKinds.includes(e.workKind)) return false
        if (effReqId && e.reqId !== effReqId) return false
        return true
      })

  const hasHumanReview = facets?.reviewed ?? (prior?.reviewed || allUpToMonth.some(e => e.workKind === '人工复核'))
  const hasAnalysis = facets?.analyzed ?? (prior?.analyzed || allUpToMonth.some(entry => entry.workKind === '需求分析'))
  const activeKinds: WorkKind[] = (hasHumanReview ? WH_ALL_KINDS : WH_CORE_KINDS).filter(kind => kind !== '需求分析' || hasAnalysis)

  // 原分钟与小时字段供旧客户端读取。表内每个分组分别按原记录合计，最后才保留两位小数。
  const daysFor = (rows: ReportEntry[]) => personDaysForEntries(rows, rules, monthsMap)
  const unroundedDays = (rows: ReportEntry[]) => personDaysForEntries(rows, rules, monthsMap, false)
  const percentage = (amount: number, total: number) => total > 0 ? Math.round(amount * 1000 / total) / 10 : 0
  const rawByKind = (rows: ReportEntry[]) => {
    const groups = groupEntries(rows, entry => entry.workKind)
    return Object.fromEntries(activeKinds.map(kind => [kind, unroundedDays(groups.get(kind) ?? [])]))
  }
  const roundedKinds = (raw: Record<string,number>) => Object.fromEntries(activeKinds.map(k => [k, round2(raw[k])]))
  const versionDays = (rows: ReportEntry[], byKind = roundedKinds(rawByKind(rows))) => ({
    devDays: byKind['需求开发'],
    testDays: byKind['联调测试'],
    changeDays: byKind['需求变更'],
    reworkDays: daysFor(rows.filter(e => e.workKind === '缺陷修复' || e.workKind === '验收返工')),
    otherDays: daysFor(rows.filter(e => e.workKind === '需求分析' || e.workKind === '技术维护' || e.workKind === '人工复核' || e.workKind === '其他')),
  })
  const totalMinutes = filteredMonth.reduce((s, e) => s + e.minutes, 0)
  const totalHours = minutesToHours(totalMinutes)
  const rawTotalDays = unroundedDays(filteredMonth)
  const totalDays = round2(rawTotalDays)
  const peopleTotalsByKind = minutesByKind(filteredMonth,activeKinds)
  const rawTotalsByKind = rawByKind(filteredMonth)
  const peopleTotalsByKindDays = roundedKinds(rawTotalsByKind)
  const totalByCategory = versionDays(filteredMonth, peopleTotalsByKindDays)
  const reworkMinutes = peopleTotalsByKind['缺陷修复'] + peopleTotalsByKind['验收返工']
  const reqBuckets = monthly && unfilteredScope ? cumulative : groupEntries(filteredMonth,requirementKey)
  let reqCount = 0
  for(const rows of reqBuckets.values())if(rows[0].reqId)reqCount++

  // 1. People summary table
  const byPerson = groupEntries(filteredMonth,entry=>entry.principalId)
  const peopleRows = [...byPerson.entries()].map(([principalId, rows]) => {
    const byKind = minutesByKind(rows,activeKinds)
    const minutes = rows.reduce((s, r) => s + r.minutes, 0)
    const dirCounts = new Map<string, number>()
    for (const r of rows) dirCounts.set(r.direction, (dirCounts.get(r.direction) ?? 0) + rawDays(r, rules, monthsMap))
    const primaryDir = [...dirCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || peopleMap.get(principalId)?.direction || '通用'
    return {
      principalId,
      personName: rows[0].personName,
      direction: primaryDir,
      byKindMinutes: byKind,
      byKindDays: roundedKinds(rawByKind(rows)),
      totalMinutes: minutes,
      totalHours: minutesToHours(minutes),
      personDays: daysFor(rows),
      entryCount: rows.length,
    }
  }).sort((a, b) => b.personDays - a.personDays || a.personName.localeCompare(b.personName, 'zh-CN'))

  // 2. Calendar rows
  const numDays = daysInMonth(month)
  const hasCalendar = primaryRule.workdays.length > 0
  const calendarDates = Array.from({ length: numDays }, (_, i) => {
    const d = i + 1
    const date = `${month}-${String(d).padStart(2, '0')}`
    const wd = isoWeekday(date)
    return {
      day: d,
      date,
      weekday: wd,
      isWeekend: hasCalendar ? !primaryRule.workdays.includes(wd) : false,
      isToday: date === today,
      isFuture: date > today,
    }
  })

  // Include active project members even if they have 0 entries when unfiltered, so missing days are visible!
  const calendarPeopleIds = new Set<string>(peopleRows.map(p => p.principalId))
  if (!effPersonId && !effWorkKind && !effDirection && !effVersion && !effReqId) {
    for (const [id] of peopleMap) calendarPeopleIds.add(id)
  } else if (effPersonId && peopleMap.has(effPersonId)) {
    calendarPeopleIds.add(effPersonId)
  }

  const standardDaily = effectiveMinutesPerDay(primaryRule, monthsMap.get(`${scopedProjects[0].id}|${month}`), month)

  const calendarRows = [...calendarPeopleIds].map(pid => {
    const own = byPerson.get(pid) ?? []
    const byDay = groupEntries(own,entry=>entry.workDate)
    const name = own[0]?.personName ?? peopleMap.get(pid)?.name ?? ''
    const totalMin = own.reduce((s, e) => s + e.minutes, 0)
    const cells = calendarDates.map(cd => {
      const dayList = byDay.get(cd.date) ?? []
      const mins = dayList.reduce((s, e) => s + e.minutes, 0)
      const dailyDays = unroundedDays(dayList)
      const hasEntries = dayList.length > 0
      const explicitZero = hasEntries && dailyDays === 0
      let status: 'filled' | 'zero' | 'weekend' | 'missing' | 'future' | 'filtered_empty' | 'no_calendar'
      if (hasEntries) status = explicitZero ? 'zero' : 'filled'
      else if (cd.isFuture) status = 'future'
      else if (!hasCalendar) status = 'no_calendar'
      else if (cd.isWeekend) status = 'weekend'
      else status = unfilteredScope ? 'missing' : 'filtered_empty'
      return {
        day: cd.day,
        date: cd.date,
        minutes: mins,
        hours: minutesToHours(mins),
        personDays: round2(dailyDays),
        entryCount: dayList.length,
        status,
        overStandard: dailyDays > 1 + Number.EPSILON,
      }
    })
    return {
      principalId: pid,
      personName: name,
      totalMinutes: totalMin,
      totalHours: minutesToHours(totalMin),
      personDays: daysFor(own),
      cells,
    }
  }).filter(r => r.personName).sort((a, b) => b.personDays - a.personDays || a.personName.localeCompare(b.personName, 'zh-CN'))

  // 3. Request investment rows (deduplicated by entry ID; non-requirement entries grouped separately!)
  const requestRows = [...reqBuckets.entries()].map(([key, rows]) => {
    const {projectId:projId,reqId} = rows[0]
    const meta = reqId ? reqTitleMap.get(key) : undefined
    const monthMinutes = rows.reduce((s, e) => s + e.minutes, 0)
    // Cumulative & estimate ALWAYS computed on full requirement scope (never partial person slice!)
    const earlier = prior?.totals.get(key)
    const current = cumulative.get(key) ?? []
    const fullCumRows = earlier ? [...current, ...earlier] : current
    const cumulativeMinutes = reqId ? fullCumRows.reduce((s, e) => s + e.minutes, 0) : null
    const cumulativeDays = reqId ? personDaysForEntries(fullCumRows, rules, monthsMap, false) : null
    const est = reqId ? estimates.get(key) : undefined
    const estimateMinutes = est ? est.minutes : null
    const estimatedDays = est ? estimateDays(est, rules, monthsMap) : null
    const deviation = cumulativeMinutes !== null && cumulativeDays !== null
      ? deviationFor(cumulativeMinutes, estimateMinutes, cumulativeDays, estimatedDays) : null

    return {
      projectId: projId,
      projectName: projectNames.get(projId) ?? '',
      reqId,
      title: reqId ? (meta?.title || rows[0].targetTitle) : '非需求工作（维护、评审与其他）',
      versionName: [...new Set(rows.map(entry => entry.versionName))].join('、'),
      workStart: rows[rows.length - 1].workDate,
      workEnd: rows[0].workDate,
      memberCount: new Set(rows.map(r => r.principalId)).size,
      monthMinutes,
      monthHours: minutesToHours(monthMinutes),
      monthDays: daysFor(rows),
      cumulativeMinutes,
      cumulativeHours: cumulativeMinutes === null ? null : minutesToHours(cumulativeMinutes),
      cumulativeDays: cumulativeDays === null ? null : round2(cumulativeDays),
      estimateMinutes,
      estimateHours: estimateMinutes === null ? null : minutesToHours(estimateMinutes),
      estimateDays: estimatedDays === null ? null : round2(estimatedDays),
      estimateRevision: est?.revision ?? 0,
      estimateBasis: est?.basis ?? '',
      deviation,
      filterNarrowed,
      entryCount: rows.length,
    }
  }).sort((a, b) => {
    if (!a.reqId && b.reqId) return 1
    if (a.reqId && !b.reqId) return -1
    const order = params.requestOrder
    const primary = order === 'daysDesc' ? b.monthDays - a.monthDays : order === 'daysAsc' ? a.monthDays - b.monthDays
      : order === 'dateDesc' ? b.workStart.localeCompare(a.workStart) || b.workEnd.localeCompare(a.workEnd) : 0
    return primary || a.workStart.localeCompare(b.workStart) || a.workEnd.localeCompare(b.workEnd) ||
      a.reqId.localeCompare(b.reqId, 'zh-CN', { numeric: true }) || a.projectId.localeCompare(b.projectId)
  })

  // 4. Project & Version rows (deduplicating people and requirements per version AND in cross-version total)
  const verBuckets = groupEntries(filteredMonth,entry=>entry.projectId+'|'+entry.versionName)
  const versionRows = [...verBuckets.values()].map(rows => {
    const {projectId:projId,versionName} = rows[0]
    const minutes=minutesByKind(rows,activeKinds)
    const totalMin = rows.reduce((s, r) => s + r.minutes, 0)
    return {
      projectId: projId,
      projectName: projectNames.get(projId) ?? '',
      versionName,
      reqCount: new Set(rows.filter(r => r.reqId).map(r => r.reqId)).size,
      memberCount: new Set(rows.map(r => r.principalId)).size,
      ...versionDays(rows),
      devMinutes: minutes['需求开发'],
      testMinutes: minutes['联调测试'],
      changeMinutes: minutes['需求变更'],
      reworkMinutes: minutes['缺陷修复'] + minutes['验收返工'],
      otherMinutes: (minutes['需求分析'] ?? 0) + minutes['技术维护'] + (minutes['人工复核'] ?? 0) + minutes['其他'],
      totalMinutes: totalMin,
      totalHours: minutesToHours(totalMin),
      personDays: daysFor(rows),
      entryCount: rows.length,
    }
  }).sort((a, b) => b.personDays - a.personDays || a.projectName.localeCompare(b.projectName, 'zh-CN'))

  const versionTotal = {
    reqCount,
    memberCount: byPerson.size,
    ...totalByCategory,
    devMinutes: peopleTotalsByKind['需求开发'],
    testMinutes: peopleTotalsByKind['联调测试'],
    changeMinutes: peopleTotalsByKind['需求变更'],
    reworkMinutes: reworkMinutes,
    otherMinutes: (peopleTotalsByKind['需求分析'] ?? 0) + peopleTotalsByKind['技术维护'] + (peopleTotalsByKind['人工复核'] ?? 0) + peopleTotalsByKind['其他'],
    totalMinutes,
    totalHours,
    personDays: totalDays,
  }

  // 5. Analysis (work kind distribution + Agent runs)
  const counts=new Map<WorkKind,number>()
  let linkedReviews=0
  for (const row of filteredMonth) {
    counts.set(row.workKind,(counts.get(row.workKind)??0)+1)
    if (row.workKind==='人工复核' && row.runId) linkedReviews++
  }
  const kindBars = activeKinds.map(kind => {
    const mins = peopleTotalsByKind[kind]
    return {
      kind,
      minutes: mins,
      hours: minutesToHours(mins),
      personDays: peopleTotalsByKindDays[kind],
      pct: percentage(rawTotalsByKind[kind], rawTotalDays),
      entryCount: counts.get(kind) ?? 0,
    }
  })

  const humanReviewMinutes=peopleTotalsByKind['人工复核']??0
  const agentRuns = aggregateAgentRuns(
    scopedProjects.map(p => ({ id: p.id, name: p.name, data: p.data })),
    month,
    { projectId: params.projectId && params.projectId !== 'all' ? params.projectId : undefined, version: effVersion, reqId: effReqId },
    primaryRule.timezone,
  )

  const canExportAll = scopedProjects.every(p => p.perms.export)
  const canAdminAny = allProjects.some(p => p.perms.admin)
  const canLogAny = allProjects.some(p => p.perms.log)

  // 6. Single requirement detail (if requested; prefer explicit detailProjectId to avoid cross-project reqId collisions)
  let detail: any = null
  if (params.reqId && !requireExport) {
    const matchProj = params.detailProjectId
      ? scopedProjects.find(p => p.id === params.detailProjectId)
      : params.projectId && params.projectId !== 'all'
        ? scopedProjects[0]
        : scopedProjects.find(p => p.data.requirements?.some((r: any) => r.id === params.reqId))
          ?? scopedProjects.find(p => cumulative.has(p.id+'|'+params.reqId))
    if (matchProj) {
      const key = `${matchProj.id}|${params.reqId}`
      const meta = reqTitleMap.get(key)
      const fullCum = cumulative.get(key) ?? []
      const monthOnly = reqBuckets.get(key) ?? []
      const activeRows = params.allTime !== false ? fullCum : monthOnly
      const activeMin = activeRows.reduce((s, e) => s + e.minutes, 0)
      const cumMin = fullCum.reduce((s, e) => s + e.minutes, 0)
      const est = estimates.get(key)
      const estimatedDays = est ? estimateDays(est, rules, monthsMap) : null
      const cumulativeDays = unroundedDays(fullCum)
      const activeDays = unroundedDays(activeRows)
      const members = [...groupEntries(activeRows, e => e.principalId)].map(([principalId, rows]) => {
        const minutes = rows.reduce((sum,row) => sum + row.minutes, 0)
        return { principalId, personName: rows[0].personName, minutes, hours: minutesToHours(minutes),
          personDays: daysFor(rows), entryCount: rows.length }
      }).sort((a, b) => b.personDays - a.personDays)
      const detailDays = rawByKind(activeRows)
      const detailMinutes = minutesByKind(activeRows,activeKinds)
      const detailBars = activeKinds.map(kind => {
        const mins = detailMinutes[kind]
        return {
          kind,
          minutes: mins,
          hours: minutesToHours(mins),
          personDays: round2(detailDays[kind]),
          pct: percentage(detailDays[kind], activeDays),
        }
      })
      const detailHistory: Record<string, any[]> = {}
      let detailEntries: WorkEntry[] = []
      if (matchProj.perms.detail && activeRows.length) {
        if (canDetailAll) {
          detailEntries = activeRows.filter((row): row is WorkEntry => 'note' in row)
        } else {
          const visible = new Set(activeRows.map(row => row.id))
          const entries = await queryEntries(conn, projectNames, { projectIds: [matchProj.id], reqId: params.reqId, dateTo: endDate })
          detailEntries = entries.filter(entry => visible.has(entry.id))
        }
        const { rows: hRows } = await conn.query(
          `SELECT entry_id, project_id, revision, action, actor_name, reason, before_data, after_data, created_at
           FROM df_work_hour_history
           WHERE entry_id = ANY($1::text[])
           ORDER BY revision DESC, id DESC`,
          [activeRows.map(e => e.id)],
        )
        for (const h of hRows) {
          (detailHistory[h.entry_id] ??= []).push({
            revision: Number(h.revision),
            action: h.action,
            by: h.actor_name,
            reason: h.reason || '',
            ...historyDays(h, rules, monthsMap),
            time: h.created_at ? new Date(h.created_at).toISOString() : '',
          })
        }
      }
      const reqObj = matchProj.data.requirements?.find((r: any) => r.id === params.reqId)
      const directTaskIds = new Set<string>((reqObj?.tasks ?? []).filter((t: any) => t.direct).map((t: any) => t.id))
      const isDirect = (e: ReportEntry) => e.targetKind === 'requirement' || (e.targetKind === 'task' && directTaskIds.has(e.targetId))
      const isSubtask = (e: ReportEntry) => e.targetKind === 'task' && !directTaskIds.has(e.targetId)
      const directDays = daysFor(activeRows.filter(isDirect))
      const subtaskDays = daysFor(activeRows.filter(isSubtask))
      const bugDays = daysFor(activeRows.filter(e => e.targetKind === 'bug'))
      const workItems = []
      if (matchProj.perms.detail) {
        const tasks = new Map<string, string>((reqObj?.tasks ?? []).map((task: { id: string; title: string }) => [task.id, task.title]))
        const names = new Map(matchProj.data.members.map(member => [member.id, member.name]))
        const work = new Map<string, { targetId: string; targetKind: TargetKind; title: string; principalId: string;
          personName: string; planned: number | null; entries: ReportEntry[] }>()
        const line = (targetKind: TargetKind, targetId: string, title: string, principalId: string) => {
          const key = [targetKind, targetId, principalId].join('|')
          let item = work.get(key)
          if (!item) {
            item = { targetId, targetKind, title, principalId, personName: names.get(principalId) ?? '原成员', planned: null, entries: [] }
            work.set(key, item)
          }
          return item
        }
        for (const entry of activeRows) {
          const item = isDirect(entry)
            ? line('requirement', params.reqId, meta?.title ?? entry.targetTitle, entry.principalId)
            : line(entry.targetKind, entry.targetId, entry.targetTitle, entry.principalId)
          item.entries.push(entry)
          item.personName = entry.personName
        }
        for (const contributions of est?.contributions ?? []) {
          for (const [key, amount] of Object.entries(contributions)) {
            const { taskId, personId } = shareOwner(key)
            const item = taskId ? line('task', taskId, tasks.get(taskId) ?? taskId, personId)
              : line('requirement', params.reqId, meta?.title ?? params.reqId, personId)
            item.planned = (item.planned ?? 0) + Math.round(amount * 100)
          }
        }
        for (const { planned, entries, ...item } of work.values()) {
          if (params.allTime === false && !entries.length) continue
          workItems.push({ ...item, estimateDays: planned === null ? null : planned / 100,
            actualDays: entries.length ? daysFor(entries) : null, workStart: entries.at(-1)?.workDate ?? '', workEnd: entries[0]?.workDate ?? '' })
        }
        workItems.sort((left, right) => Number(right.targetKind === 'requirement') - Number(left.targetKind === 'requirement') ||
          left.targetId.localeCompare(right.targetId, 'zh-CN', { numeric: true }) || left.workStart.localeCompare(right.workStart) ||
          left.personName.localeCompare(right.personName, 'zh-CN'))
      }
      detail = {
        projectId: matchProj.id,
        projectName: matchProj.name,
        reqId: params.reqId,
        title: meta?.title || fullCum[0]?.targetTitle || params.reqId,
        versionName: meta?.version || fullCum[0]?.versionName || '未排期',
        stage: meta?.stage || '',
        estimateMinutes: est ? est.minutes : null,
        estimateHours: est ? minutesToHours(est.minutes) : null,
        estimateDays: estimatedDays === null ? null : round2(estimatedDays),
        estimateRevision: est?.revision ?? 0,
        estimateBasis: est?.basis ?? '',
        estimateHistory: est ? estimateHistory(est, rules, monthsMap) : [],
        cumulativeMinutes: cumMin,
        cumulativeHours: minutesToHours(cumMin),
        cumulativeDays: round2(cumulativeDays),
        deviation: fullCum.length ? deviationFor(cumMin, est?.minutes ?? null, cumulativeDays, estimatedDays)
          : { status: 'unreported', diffMinutes: null, diffHours: null, diffDays: null, pct: null },
        scopeMinutes: activeMin,
        scopeHours: minutesToHours(activeMin),
        scopeDays: round2(activeDays),
        directDays,
        subtaskDays,
        bugDays,
        scopeMemberCount: members.length,
        workItems,
        allTime: params.allTime !== false,
        bars: detailBars,
        members,
        entries: detailEntries.map(entry => withDays(entry, rules, monthsMap)),
        historyByEntry: detailHistory,
        canDetail: matchProj.perms.detail,
      }
    }
  }

  // 7. Historical estimate samples (WH-R10)
  let estimateData: any = null
  if (params.targetReqId !== undefined) {
    const targetProj = params.detailProjectId ? scopedProjects.find(p => p.id === params.detailProjectId) : scopedProjects[0]
    if (!targetProj) fail(404, '项目不可用', 'NOT_FOUND')
    if (targetProj.planning===false) fail(403,'估时与预排已关闭','WH_DISABLED')
    const targetReq = params.targetReqId
      ? targetProj.data.requirements?.find((r: any) => r.id === params.targetReqId)
      : undefined
    const targetEnds = new Set<string>(targetReq?.ends || [])
    const targetTag = targetReq?.tag || ''

    // Gather all historical entries (not limited to selected month) across authorized summary projects
    const entriesByReq = groupEntries(historical,requirementKey)

    const samples: any[] = []
    const excluded: any[] = []
    for (const p of scopedProjects) {
      if (p.planning===false) continue
      for (const r of p.data.requirements || []) {
        if (p.id === targetProj.id && r.id === params.targetReqId) continue
        if (!['已验收', '已上线'].includes(r.stage)) continue
        const key = `${p.id}|${r.id}`
        const rows = entriesByReq.get(key) ?? []
        const totalMin = rows.reduce((s, e) => s + e.minutes, 0)
        if (totalMin <= 0) {
          excluded.push({ projectId: p.id, projectName: p.name, reqId: r.id, title: r.title, reason: '无已核实的实际工时记录' })
          continue
        }
        const rework = rows.filter(isRework)
        const reworkMin = rework.reduce((s, e) => s + e.minutes, 0)
        const devMin = totalMin - reworkMin
        const overlapEnds = (r.ends || []).filter((e: string) => targetEnds.has(e))
        const similar = !targetReq || !targetEnds.size || overlapEnds.length > 0 || (targetTag && r.tag === targetTag)
        samples.push({
          key,
          projectId: p.id,
          projectName: p.name,
          reqId: r.id,
          title: r.title,
          versionName: r.version || '未排期',
          stage: r.stage,
          ends: r.ends || [],
          tag: r.tag || '',
          completedAt: r.acceptance?.time || r.updated || '',
          devMinutes: devMin,
          devHours: minutesToHours(devMin),
          devDays: daysFor(rows.filter(e => !isRework(e))),
          reworkMinutes: reworkMin,
          reworkHours: minutesToHours(reworkMin),
          reworkDays: daysFor(rework),
          totalMinutes: totalMin,
          totalHours: minutesToHours(totalMin),
          totalDays: daysFor(rows),
          entryCount: rows.length,
          recommended: Boolean(similar),
        })
      }
    }
    samples.sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.completedAt.localeCompare(a.completedAt))

    const currentEst = params.targetReqId ? estimates.get(`${targetProj.id}|${params.targetReqId}`) ?? null : null
    estimateData = {
      targetProjectId: targetProj.id,
      targetProjectName: targetProj.name,
      targets: targetProj.data.requirements.filter(r=>!r.mergedInto).map(({id,title}) => ({id,title})),
      targetReqId: params.targetReqId || '',
      targetReqTitle: targetReq?.title || '',
      targetEnds: targetReq?.ends || [],
      currentEstimate: currentEst
        ? {
            minutes: currentEst.minutes,
            hours: minutesToHours(currentEst.minutes),
            personDays: round2(estimateDays(currentEst, rules, monthsMap)),
            basis: currentEst.basis,
            samples: currentEst.samples,
            revision: currentEst.revision,
            updatedByName: currentEst.updatedByName,
            updatedAt: currentEst.updatedAt,
            history: estimateHistory(currentEst, rules, monthsMap),
          }
        : null,
      samples,
      excluded,
    }
  }

  const reportVersions: Record<string, { locked: boolean; reportVersion: number; minutesPerDay: number }> = {}
  for (const p of scopedProjects) {
    const ms = monthsMap.get(`${p.id}|${month}`) ?? defaultMonthStatus(p.id, month)
    const rule = rules.get(p.id)!
    reportVersions[p.id] = {
      locked: ms.locked,
      reportVersion: ms.reportVersion,
      minutesPerDay: effectiveMinutesPerDay(rule, ms, month),
    }
  }

  let detailEntries: WorkEntry[]=[]
  if (preview && filteredMonth.length) {
    const ids = new Set(filteredMonth.slice(0,6).map(row=>row.id))
    let reworkCount=0
    for (const row of filteredMonth) {
      if (!isRework(row)) continue
      ids.add(row.id)
      if (++reworkCount === 6) break
    }
    detailEntries=await queryEntries(conn,projectNames,{projectIds,entryIds:[...ids]})
  } else if (includeEntries) {
    detailEntries=filteredMonth.filter((entry): entry is WorkEntry => 'note' in entry)
  }
  return {
    month,
    today,
    daysInMonth: numDays,
    hasCalendar,
    standardDailyMinutes: standardDaily,
    standardDailyHours: minutesToHours(standardDaily),
    timezone: primaryRule.timezone,
    lockedAll: scopedProjects.every(p => reportVersions[p.id].locked),
    lockedSome: scopedProjects.some(p => reportVersions[p.id].locked),
    reportVersions,
    permissions: {
      log: canLogAny,
      summary: true,
      detail: canDetailAll,
      export: canExportAll,
      admin: canAdminAny,
    },
    filterOptions: {
      months: await recordedMonths(conn, projectIds),
      projects: summaryProjects.map(p => ({ id: p.id, name: p.name, canDetail: p.perms.detail, canExport: p.perms.export, canAdmin: p.perms.admin, planning: p.planning })),
      versions: [...versionSet].sort(),
      people: [...peopleMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      directions: [...directionSet].sort(),
      kinds: [...WH_ALL_KINDS],
    },
    activeKinds,
    kpis: {
      totalMinutes,
      totalHours,
      totalDays,
      memberCount: byPerson.size,
      reqCount,
      reworkMinutes,
      reworkHours: minutesToHours(reworkMinutes),
      reworkDays: totalByCategory.reworkDays,
      reworkPct: percentage(rawTotalsByKind['缺陷修复'] + rawTotalsByKind['验收返工'], rawTotalDays),
      entryCount: filteredMonth.length,
    },
    peopleRows,
    peopleTotalsByKind,
    peopleTotalsByKindDays,
    calendarDates,
    calendarRows,
    requestRows,
    versionRows,
    versionTotal,
    analysis: {
      kindBars,
      agentRuns,
      humanReviewMinutes,
      humanReviewHours: minutesToHours(humanReviewMinutes),
      humanReviewDays: peopleTotalsByKindDays['人工复核'] ?? 0,
      humanReviewWithRunCount: linkedReviews,
    },
    detail,
    estimate: estimateData,
    detailEntries: detailEntries.map(entry => withDays(entry, rules, monthsMap)),
    scopedProjects: scopedProjects.map(p => ({ id: p.id, name: p.name })),
  }
}

export async function getWhReport(db: Database, req: FastifyRequest) {
  const q = z.object({
    month: monthSchema,
    requestOrder: requestOrderSchema.optional(),
    workDate: dateSchema.optional(),
    groupKinds: groupKindsSchema.optional(),
    includeEntries: z.enum(['0','1']).optional(),
    preview: z.enum(['0','1']).optional(),
    projectId: z.union([uuidSchema, z.literal('all')]).optional(),
    detailProjectId: uuidSchema.optional(),
    version: z.string().max(64).optional(),
    personId: uuidSchema.optional(),
    direction: z.string().max(32).optional(),
    workKind: workKindSchema.optional(),
    reqId: z.string().max(64).optional(),
    allTime: z.enum(['0', '1']).optional(),
    targetReqId: z.string().max(64).optional(),
    entire: z.enum(['0', '1']).optional(),
  }).parse(req.query)

  return transaction(db, async conn => {
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const access = await humanSession(conn, req)
    return computeReportData(db, conn, access, {
      month: q.month,
      requestOrder: q.requestOrder,
      workDate: q.workDate,
      groupKinds: q.groupKinds,
      includeEntries: q.includeEntries !== '0',
      preview: q.preview === '1',
      projectId: q.projectId,
      detailProjectId: q.detailProjectId,
      version: q.version || undefined,
      personId: q.personId || undefined,
      direction: q.direction || undefined,
      workKind: q.workKind,
      reqId: q.reqId || undefined,
      allTime: q.allTime !== '0',
      targetReqId: q.targetReqId,
      entire: q.entire === '1',
    })
  })
}

export async function getWhSettings(db: Database, req: FastifyRequest) {
  const q = z.object({
    projectId: uuidSchema,
    month: monthSchema,
  }).parse(req.query)

  return transaction(db, async conn => {
    const access = await humanSession(conn, req)
    const projects = await loadAuthorizedProjects(conn, access, null)
    const proj = projects.find(p => p.id === q.projectId)
    if (!proj) fail(404, '项目不可用', 'NOT_FOUND')
    if (!proj.perms.admin) fail(403, '当前角色未获授权「配置工时规则与月度封存」', 'ROLE_PERMISSION')

    const rules = await loadRuleMap(conn, [proj.id])
    const months = await loadMonthMap(conn, [proj.id], [q.month])
    const rule = rules.get(proj.id)!
    const monthStatus = months.get(`${proj.id}|${q.month}`) ?? defaultMonthStatus(proj.id, q.month)

    const { rows: [stats] } = await conn.query(
      `SELECT COALESCE(SUM(minutes), 0)::int AS minutes,
              COALESCE(SUM(centidays),0) AS centidays,
              COALESCE(SUM(minutes) FILTER(WHERE centidays IS NULL),0) AS legacy,
              COUNT(*)::int AS entry_count,
              COUNT(DISTINCT principal_id)::int AS member_count
       FROM df_work_hour
       WHERE project_id = $1 AND work_date >= $2::date AND work_date <= $3::date AND voided_at IS NULL`,
      [proj.id, `${q.month}-01`, monthEnd(q.month)],
    )

    return {
      project: { id: proj.id, name: proj.name, prefix: proj.prefix },
      adminProjects: projects.filter(p => p.perms.admin).map(p => ({ id: p.id, name: p.name })),
      months: await recordedMonths(conn, [proj.id]),
      canSummary: proj.perms.summary,
      canLog: proj.perms.log,
      rule,
      monthStatus,
      monthSummary: {
        minutes: Number(stats?.minutes ?? 0),
        hours: minutesToHours(Number(stats?.minutes ?? 0)),
        personDays: round2(Number(stats.centidays)/100 + Number(stats.legacy)/effectiveMinutesPerDay(rule,monthStatus,q.month)),
        entryCount: Number(stats?.entry_count ?? 0),
        memberCount: Number(stats?.member_count ?? 0),
      },
    }
  })
}

const ruleBodySchema = z.strictObject({
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  revision: z.number().int().min(0),
  minutesPerDay: z.union([z.literal(420), z.literal(450), z.literal(480)]),
  stepMinutes: z.union([z.literal(15), z.literal(30)]),
  requireOnDeliver: z.boolean(),
  allowNonReq: z.boolean(),
  workdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  effectiveMonth: z.union([z.literal(''), monthSchema]).optional(),
})

export async function saveWhRule(db: Database, req: FastifyRequest) {
  const input = ruleBodySchema.parse(req.body)
  const fingerprint = digest(JSON.stringify(['wh.rule', stable(input)]))

  return transaction(db, async conn => {
    const { access, project } = await lockMemberProject(conn, req, input.projectId, input.expectedActorId)
    if (!project.perms.admin) fail(403, '当前角色未获授权「配置工时规则与月度封存」', 'ROLE_PERMISSION')

    const prior = await previousWhOp(conn, project.id, access.id, input.operationId, fingerprint)
    if (prior) return prior

    const rules = await loadRuleMap(conn, [project.id])
    const current = rules.get(project.id)!
    if (current.revision !== input.revision) {
      fail(409, '工时规则已被其他管理员更新，请刷新核对后再保存', 'REVISION_CONFLICT')
    }
    const nextRev = current.revision + 1
    const effMonth = input.effectiveMonth ?? ''
    const nextWorkdays = input.workdays !== undefined ? [...new Set(input.workdays)].sort((a, b) => a - b) : current.workdays

    if (current.revision === 0) {
      await conn.query(
        `INSERT INTO df_work_hour_rule(
           project_id, minutes_per_day, step_minutes, require_on_deliver, allow_non_req,
           workdays, effective_month, revision, updated_by, updated_by_name
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8,$9)`,
        [project.id, input.minutesPerDay, input.stepMinutes, input.requireOnDeliver, input.allowNonReq, nextWorkdays, effMonth, access.id, project.actor.name],
      )
    } else {
      await conn.query(
        `UPDATE df_work_hour_rule
         SET minutes_per_day = $1, step_minutes = $2, require_on_deliver = $3, allow_non_req = $4,
             workdays = $5, effective_month = $6, revision = $7, updated_by = $8, updated_by_name = $9, updated_at = clock_timestamp()
         WHERE project_id = $10`,
        [input.minutesPerDay, input.stepMinutes, input.requireOnDeliver, input.allowNonReq, nextWorkdays, effMonth, nextRev, access.id, project.actor.name, project.id],
      )
    }

    const result: WorkRule = {
      ...current,
      minutesPerDay: input.minutesPerDay,
      stepMinutes: input.stepMinutes,
      requireOnDeliver: input.requireOnDeliver,
      allowNonReq: input.allowNonReq,
      workdays: nextWorkdays,
      effectiveMonth: effMonth,
      revision: nextRev,
      updatedByName: project.actor.name,
      updatedAt: new Date().toISOString(),
    }
    const revision = await bumpProjectRevision(conn, project.id, access.id, 'wh.rule', project.id)
    await conn.query(
      `INSERT INTO df_work_hour_op(project_id, principal_id, operation_id, fingerprint, command, project_revision, result)
       VALUES ($1,$2,$3,$4,'wh.rule',$5,$6::jsonb)`,
      [project.id, access.id, input.operationId, fingerprint, revision, JSON.stringify(result)],
    )
    return { result, revision }
  })
}

const monthActionSchema = z.strictObject({
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  month: monthSchema,
  action: z.enum(['lock', 'reopen']),
  revision: z.number().int().min(0),
  reason: z.string().trim().max(500).optional(),
})

export async function mutateWhMonth(db: Database, req: FastifyRequest) {
  const input = monthActionSchema.parse(req.body)
  const fingerprint = digest(JSON.stringify(['wh.month', stable(input)]))

  return transaction(db, async conn => {
    const { access, project } = await lockMemberProject(conn, req, input.projectId, input.expectedActorId)
    if (!project.perms.admin) fail(403, '当前角色未获授权「配置工时规则与月度封存」', 'ROLE_PERMISSION')

    const prior = await previousWhOp(conn, project.id, access.id, input.operationId, fingerprint)
    if (prior) return prior

    const rules = await loadRuleMap(conn, [project.id])
    const rule = rules.get(project.id)!
    const months = await loadMonthMap(conn, [project.id], [input.month])
    const current = months.get(`${project.id}|${input.month}`) ?? defaultMonthStatus(project.id, input.month)

    if (current.revision !== input.revision) {
      fail(409, '该月份封存状态已发生变化，请刷新后再核对', 'REVISION_CONFLICT')
    }
    if (input.action === 'lock' && current.locked) {
      fail(409, '该月份已经封存', 'ALREADY_LOCKED')
    }
    if (input.action === 'reopen') {
      if (!current.locked) fail(409, '该月份尚未封存，无需重新开放', 'NOT_LOCKED')
      if (!input.reason?.trim()) fail(400, '重新开放已封存月份必须填写原因', 'REASON_REQUIRED')
    }

    const nextRev = current.revision + 1
    const nextReportVersion = current.revision === 0 && input.action === 'lock' ? 1 : current.reportVersion + 1
    const nowIso = new Date().toISOString()
    const mpd = effectiveMinutesPerDay(rule, null, input.month)
    const step = effectiveStepMinutes(rule, null, input.month)
    const nextHistory = [
      {
        action: input.action,
        by: project.actor.name,
        byId: access.id,
        time: nowIso,
        reason: input.reason?.trim() || '',
        reportVersion: nextReportVersion,
        minutesPerDay: mpd,
      },
      ...current.history,
    ]

    const locked = input.action === 'lock'
    const frozenMpd = locked ? mpd : current.frozenMinutesPerDay
    const frozenStep = locked ? step : current.frozenStepMinutes

    if (current.revision === 0) {
      await conn.query(
        `INSERT INTO df_work_hour_month(
           project_id, month, locked, report_version, frozen_minutes_per_day, frozen_step_minutes,
           revision, locked_by, locked_by_name, locked_at, reason, history
         ) VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,clock_timestamp(),$9,$10::jsonb)`,
        [project.id, input.month, locked, nextReportVersion, frozenMpd, frozenStep, access.id, project.actor.name, input.reason?.trim() || '', JSON.stringify(nextHistory)],
      )
    } else {
      await conn.query(
        `UPDATE df_work_hour_month
         SET locked = $1, report_version = $2, frozen_minutes_per_day = $3, frozen_step_minutes = $4,
             revision = $5, locked_by = $6, locked_by_name = $7, locked_at = clock_timestamp(),
             reason = $8, history = $9::jsonb
         WHERE project_id = $10 AND month = $11`,
        [locked, nextReportVersion, frozenMpd, frozenStep, nextRev, access.id, project.actor.name, input.reason?.trim() || '', JSON.stringify(nextHistory), project.id, input.month],
      )
    }

    const result: MonthStatus = {
      projectId: project.id,
      month: input.month,
      locked,
      reportVersion: nextReportVersion,
      frozenMinutesPerDay: frozenMpd,
      frozenStepMinutes: frozenStep,
      revision: nextRev,
      lockedByName: project.actor.name,
      lockedAt: nowIso,
      reason: input.reason?.trim() || '',
      history: nextHistory,
    }
    const revision = await bumpProjectRevision(conn, project.id, access.id, 'wh.month.' + input.action, input.month)
    await conn.query(
      `INSERT INTO df_work_hour_op(project_id, principal_id, operation_id, fingerprint, command, project_revision, result)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [project.id, access.id, input.operationId, fingerprint, 'wh.month.' + input.action, revision, JSON.stringify(result)],
    )
    return { result, revision }
  })
}

const estimateBodySchema = z.strictObject({
  projectId: uuidSchema,
  operationId: operationSchema,
  expectedActorId: uuidSchema.optional(),
  reqId: z.string().trim().min(1).max(64),
  minutes: z.number().int().min(0).max(600000).optional(),
  personDays: daysSchema.optional(),
  basis: z.string().trim().max(1000).optional(),
  samples: z.array(z.string().max(64)).max(50).optional(),
  revision: z.number().int().min(0),
})

export async function saveWhEstimate(db: Database, req: FastifyRequest) {
  const input = estimateBodySchema.parse(req.body)
  const fingerprint = digest(JSON.stringify(['wh.estimate', stable(input)]))

  return transaction(db, async conn => {
    const { access, project } = await lockMemberProject(conn, req, input.projectId, input.expectedActorId)
    if (!project.perms.summary) fail(403, '当前角色无权维护需求预估工时', 'ROLE_PERMISSION')
    if (!(await settingsFor(conn,project.id)).planning) fail(403,'估时与预排已关闭','WH_DISABLED')

    const prior = await previousWhOp(conn, project.id, access.id, input.operationId, fingerprint)
    if (prior) return prior

    const reqObj = project.data.requirements?.find((r: any) => r.id === input.reqId)
    if (reqObj?.mergedInto) fail(409, '请在合并后的需求中估时', 'INVALID_STATE')
    if (!reqObj) fail(404, `未在当前项目找到需求 ${input.reqId}`, 'NOT_FOUND')

    const estimates = await loadEstimates(conn, [project.id], input.reqId)
    const current = estimates.get(`${project.id}|${input.reqId}`)
    const currentRev = current?.revision ?? 0
    if (currentRev !== input.revision) {
      fail(409, '该需求的预估工时已被更新，请刷新核对后再保存', 'REVISION_CONFLICT')
    }
    const nextRev = currentRev + 1
    const nowIso = new Date().toISOString()
    if ((input.personDays === undefined) === (input.minutes === undefined)) fail(400,'请用一种单位填写预估工时','INVALID_DURATION')
    const rules = await loadRuleMap(conn,[project.id])
    const months = await loadMonthMap(conn,[project.id])
    const rule = rules.get(project.id)!
    const month = todayInTimezone(rule.timezone).slice(0,7)
    const standard = effectiveMinutesPerDay(rule,months.get(project.id+'|'+month),month)
    const centidays = input.personDays===undefined ? null : Math.round(input.personDays*100)
    const minutes = input.minutes ?? Math.round(centidays!*standard/100)
    const cleanBasis = (input.basis || '').trim()
    const cleanSamples = [...new Set(input.samples || [])]
    const nextHistory = [
      {
        revision: nextRev,
        minutes, centidays,
        basis: cleanBasis,
        samples: cleanSamples,
        by: project.actor.name,
        time: nowIso,
      },
      ...(current?.history ?? []),
    ]

    if (!current) {
      await conn.query(
        `INSERT INTO df_work_hour_estimate(
           project_id, req_id, minutes, basis, samples, revision, updated_by, updated_by_name, history, centidays
         ) VALUES ($1,$2,$3,$4,$5::jsonb,1,$6,$7,$8::jsonb,$9)`,
        [project.id, input.reqId, minutes, cleanBasis, JSON.stringify(cleanSamples), access.id, project.actor.name, JSON.stringify(nextHistory),centidays],
      )
    } else {
      await conn.query(
        `UPDATE df_work_hour_estimate
         SET minutes = $1, basis = $2, samples = $3::jsonb, revision = $4,
             updated_by = $5, updated_by_name = $6, updated_at = clock_timestamp(), history = $7::jsonb, centidays=$10
         WHERE project_id = $8 AND req_id = $9`,
        [minutes, cleanBasis, JSON.stringify(cleanSamples), nextRev, access.id, project.actor.name, JSON.stringify(nextHistory), project.id, input.reqId, centidays],
      )
    }

    const estimate: EstimateRecord = {
      projectId: project.id,
      reqId: input.reqId,
      minutes, centidays,
      basis: cleanBasis,
      samples: cleanSamples,
      revision: nextRev,
      updatedByName: project.actor.name,
      updatedAt: nowIso,
      history: nextHistory,
    }
    const result = {...estimate, personDays:round2(estimateDays(estimate,rules,months)), history:estimateHistory(estimate,rules,months)}
    const revision = await bumpProjectRevision(conn, project.id, access.id, 'wh.estimate', input.reqId)
    await conn.query(
      `INSERT INTO df_work_hour_op(project_id, principal_id, operation_id, fingerprint, command, project_revision, result)
       VALUES ($1,$2,$3,$4,'wh.estimate',$5,$6::jsonb)`,
      [project.id, access.id, input.operationId, fingerprint, revision, JSON.stringify(result)],
    )
    return { result, revision }
  })
}

const exportBodySchema = z.strictObject({
  month: monthSchema,
  requestOrder: requestOrderSchema.optional(),
  projectId: z.union([uuidSchema, z.literal('all')]).optional(),
  version: z.string().max(64).optional(),
  personId: uuidSchema.optional(),
  direction: z.string().max(32).optional(),
  workKind: workKindSchema.optional(),
  reqId: z.string().max(64).optional(),
  entire: z.boolean().optional(),
  includeNotes: z.boolean().optional(),
  sheets: z.array(z.enum(WH_SHEETS)).min(1).max(6),
  expectedReportVersions: z.record(z.string(), z.number().int().positive()).optional(),
  expectedLocked: z.record(z.string(), z.boolean()).optional(),
})

export async function exportWhExcel(db: Database, req: FastifyRequest, reply: FastifyReply) {
  const input = exportBodySchema.parse(req.body)
  const selectedSheets = WH_SHEETS.filter(s => input.sheets.includes(s))
  if (!selectedSheets.length) fail(400, '请至少选择一张工作表', 'INVALID_INPUT')

  const report = await transaction(db, async conn => {
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const access = await humanSession(conn, req)
    return computeReportData(db, conn, access, {
      month: input.month,
      includeEntries: selectedSheets.some(sheet=>DETAIL_SHEETS.has(sheet)),
      requestOrder: input.requestOrder,
      projectId: input.projectId,
      version: input.version || undefined,
      personId: input.personId || undefined,
      direction: input.direction || undefined,
      workKind: input.workKind,
      reqId: input.reqId || undefined,
      entire: Boolean(input.entire),
    }, true)
  })

  if (selectedSheets.some(s => DETAIL_SHEETS.has(s)) && !report.permissions.detail) {
    fail(403, '当前角色无权导出明细工作表（工时明细 / Bug 与返工）', 'ROLE_PERMISSION')
  }

  // 整月仍限于预览时的项目。新增授权不会出现在旧版本表的逐项检查里。
  const expectedProjects = input.expectedReportVersions ?? input.expectedLocked
  if (expectedProjects && (report.scopedProjects.length !== Object.keys(expectedProjects).length ||
      report.scopedProjects.some(p => !Object.hasOwn(expectedProjects, p.id)))) {
    fail(409, '项目范围已变更，请重新核对导出范围后再下载', 'REPORT_VERSION_CHANGED')
  }
  if (input.expectedReportVersions) {
    for (const [pid, ver] of Object.entries(input.expectedReportVersions)) {
      const live = report.reportVersions[pid]
      if (!live || live.reportVersion !== ver) {
        fail(409, '月度状态或报表版本已更新，请重新核对导出范围后再下载', 'REPORT_VERSION_CHANGED')
      }
    }
  }
  if (input.expectedLocked) {
    for (const [pid, locked] of Object.entries(input.expectedLocked)) {
      const live = report.reportVersions[pid]
      if (!live || live.locked !== locked) {
        fail(409, '月度封存状态已变更，请重新核对导出范围后再下载', 'REPORT_VERSION_CHANGED')
      }
    }
  }

  if (!report.kpis.entryCount) {
    fail(400, '当前范围没有可导出的工时记录，请调整筛选条件', 'EMPTY_EXPORT')
  }

  const generatedAt = new Date().toISOString()
  const projectScope = input.projectId && input.projectId !== 'all' ? report.scopedProjects[0].name : '全部授权项目'
  const scopeDesc = input.entire
    ? '整月 · ' + projectScope
    : [
        projectScope,
        input.version || '',
        input.personId ? report.filterOptions.people.find(p => p.id === input.personId)?.name || '' : '',
        input.direction || '',
        input.workKind || '',
        input.reqId || '',
      ].filter(Boolean).join(' · ')
  const versionText = report.scopedProjects
    .map(p => `${p.name} v${report.reportVersions[p.id]?.reportVersion ?? 1}${report.reportVersions[p.id]?.locked ? '(已封存)' : '(填报中)'}`)
    .join('；')

  const metaSummary: Array<[string, string]> = [
    ['导出说明', '以下为同批记录生成的报表，不同工作表不跨表累加'],
    ['统计月份', input.month],
    ['项目范围', report.scopedProjects.map(p => p.name).join('、')],
    ['筛选条件', scopeDesc],
    ['时区与单位', `${report.timezone} · 人天（旧记录按所属项目和工作月份的有效标准折算，汇总后取两位小数）`],
    ['报表版本', versionText],
    ['生成时间', generatedAt],
  ]

  const workbookSheets: XlsxSheet[] = []

  if (selectedSheets.includes('月度汇总')) {
    const kinds = report.activeKinds
    const unfiltered = Boolean(input.entire) || (!input.version && !input.personId && !input.direction && !input.workKind && !input.reqId)
    const missingByPerson = new Map<string, number>()
    for (const cr of report.calendarRows) {
      missingByPerson.set(cr.principalId, cr.cells.filter(c => c.status === 'missing').length)
    }
    const rows: Array<Array<string | number>> = report.peopleRows.map(p => [
      p.personName,
      p.direction,
      ...kinds.map(k => p.byKindDays[k] ?? 0),
      p.personDays,
      unfiltered ? (missingByPerson.get(p.principalId) ?? 0) : '—',
    ])
    const totalMissing = unfiltered
      ? report.peopleRows.reduce((s, p) => s + (missingByPerson.get(p.principalId) ?? 0), 0)
      : '—'
    workbookSheets.push({
      name: '月度汇总',
      columns: [16, 12, ...kinds.map(() => 12), 15, 14],
      headers: ['成员', '方向', ...kinds, '合计（人天）', '未填工作日'],
      rows,
      footerRow: [
        '合计',
        '',
        ...kinds.map(k => report.peopleTotalsByKindDays[k] ?? 0),
        report.kpis.totalDays,
        totalMissing,
      ],
      summary: metaSummary,
    })
  }

  if (selectedSheets.includes('每日工时')) {
    const headers = ['成员', ...report.calendarDates.map(d => d.date), '合计（人天）']
    const rows: Array<Array<string | number>> = report.calendarRows.map(r => [
      r.personName,
      ...r.cells.map(c => {
        if (c.status === 'filled') return c.personDays
        if (c.status === 'zero') return 0
        if (c.status === 'weekend') return '休'
        if (c.status === 'missing') return '未填'
        if (c.status === 'future') return ''
        return '—'
      }),
      r.personDays,
    ])
    workbookSheets.push({
      name: '每日工时',
      columns: [16, ...report.calendarDates.map(() => 11), 14],
      headers,
      rows,
      summary: metaSummary,
    })
  }

  if (selectedSheets.includes('需求投入')) {
    const rows: Array<Array<string | number>> = report.requestRows.map(r => [
      r.projectName,
      r.reqId || '非需求工作',
      r.title,
      r.versionName,
      r.memberCount,
      r.monthDays,
      r.cumulativeDays ?? '',
      r.estimateDays ?? '未估时',
      r.deviation
        ? r.deviation.status === 'unestimated'
          ? '未估时'
          : r.deviation.status === 'zero_estimate'
            ? `${r.deviation.diffDays! >= 0 ? '+' : ''}${r.deviation.diffDays} 人天`
            : `${r.deviation.diffDays! >= 0 ? '+' : ''}${r.deviation.diffDays} 人天 (${r.deviation.pct! >= 0 ? '+' : ''}${r.deviation.pct}%)`
        : '—',
      r.workStart,
      r.workEnd,
    ])
    workbookSheets.push({
      name: '需求投入',
      columns: [16, 14, 34, 18, 10, 18, 18, 18, 26, 16, 16],
      headers: ['项目', '需求编号', '需求 / 工作事项', '版本', '参与人数', '本月工时（人天）', '累计工时（人天）', '预估工时（人天）', '累计偏差', '首个工作日', '最后工作日'],
      dateHeaders: ['首个工作日', '最后工作日'],
      rows,
      footerRow: ['合计', '', `${report.kpis.reqCount} 项需求`, '', report.kpis.memberCount, report.kpis.totalDays, '', '', '', '', ''],
      summary: metaSummary,
    })
  }

  if (selectedSheets.includes('工时明细')) {
    const withNotes = input.includeNotes !== false
    // 逐笔保留旧记录折算后的原始数值，便于先汇总后取两位，和在线统计复算。
    const rows: Array<Array<string | number>> = report.detailEntries.map(e => {
      const base: Array<string | number> = [
        e.id,
        e.workDate,
        e.personName,
        e.projectName,
        e.versionName,
        e.reqId || '非需求',
        `${targetCode(e.targetId)} · ${e.targetTitle}`,
        e.direction,
        e.workKind,
        e.rawPersonDays,
      ]
      if (withNotes) base.push(e.note)
      return base
    })
    workbookSheets.push({
      name: '工时明细',
      columns: withNotes ? [12, 13, 14, 16, 12, 12, 32, 10, 12, 12, 36] : [12, 13, 14, 16, 12, 12, 32, 10, 12, 12],
      headers: withNotes
        ? ['工时编号', '工作日期', '成员', '项目', '版本', '归属需求', '直接对象', '方向', '工作类型', '工时（人天）', '工作说明']
        : ['工时编号', '工作日期', '成员', '项目', '版本', '归属需求', '直接对象', '方向', '工作类型', '工时（人天）'],
      rows,
      summary: metaSummary,
    })
  }

  if (selectedSheets.includes('Bug 与返工')) {
    const withNotes = input.includeNotes !== false
    const reworkEntries = report.detailEntries.filter(isRework)
    const rows: Array<Array<string | number>> = reworkEntries.map(e => {
      const base: Array<string | number> = [
        e.id,
        e.workDate,
        e.personName,
        e.projectName,
        e.reqId || '非需求',
        `${targetCode(e.targetId)} · ${e.targetTitle}`,
        e.workKind,
        e.rawPersonDays,
        e.sourceRef || '—',
      ]
      if (withNotes) base.push(e.note)
      return base
    })
    workbookSheets.push({
      name: 'Bug 与返工',
      columns: withNotes ? [12, 13, 14, 16, 12, 32, 12, 12, 18, 36] : [12, 13, 14, 16, 12, 32, 12, 12, 18],
      headers: withNotes
        ? ['工时编号', '工作日期', '成员', '项目', '归属需求', '缺陷 / 事项', '类型', '工时（人天）', '交付或变更依据', '说明']
        : ['工时编号', '工作日期', '成员', '项目', '归属需求', '缺陷 / 事项', '类型', '工时（人天）', '交付或变更依据'],
      rows,
      summary: metaSummary,
    })
  }

  if (selectedSheets.includes('项目与版本')) {
    const rows: Array<Array<string | number>> = report.versionRows.map(v => [
      v.projectName,
      v.versionName,
      v.reqCount,
      v.memberCount,
      v.devDays,
      v.testDays,
      v.changeDays,
      v.reworkDays,
      v.otherDays,
      v.personDays,
    ])
    workbookSheets.push({
      name: '项目与版本',
      columns: [16, 14, 10, 10, 12, 12, 12, 14, 12, 15],
      headers: ['项目', '版本', '需求数', '参与人数', '开发', '联调测试', '变更', '修复与返工', '其他投入', '合计（人天）'],
      rows,
      footerRow: [
        '合计（去重）',
        '',
        report.versionTotal.reqCount,
        report.versionTotal.memberCount,
        report.versionTotal.devDays,
        report.versionTotal.testDays,
        report.versionTotal.changeDays,
        report.versionTotal.reworkDays,
        report.versionTotal.otherDays,
        report.versionTotal.personDays,
      ],
      summary: metaSummary,
    })
  }

  const buffer = buildWorkbook(workbookSheets)
  const [yr, mo] = input.month.split('-')
  const filename = `DevFlow-研发工时统计-${yr}年${Number(mo)}月.xlsx`
  const encoded = encodeURIComponent(filename)
  reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="DevFlow-workhours-${input.month}.xlsx"; filename*=UTF-8''${encoded}`)
    .header('X-DevFlow-Report-Version', encodeURIComponent(versionText))
    .send(buffer)
}

export interface RequirementExportHours {
  included: boolean
  taskScope: 'all' | 'self' | 'none'
  byReq: Map<string, {
    estimateDays: number | null
    actualDays: number
    directDays: number
    subtaskDays: number
    bugDays: number
  }>
  byTask: Map<string, number>
}

export async function loadRequirementExportHours(
  conn: Connection,
  projectId: string,
  actor: Actor,
  requirements: Array<{ id: string; tasks?: Array<{ id: string; direct?: boolean }> }>,
  data: ProjectData,
): Promise<RequirementExportHours> {
  const empty: RequirementExportHours = { included: false, taskScope: 'none', byReq: new Map(), byTask: new Map() }
  const settings = await settingsFor(conn, projectId)
  if (!settings.enabled) return empty
  const hasSummary = hasWhPermission(actor, 'wh_summary')
  const hasLog = hasWhPermission(actor, 'wh_log')
  if (!hasSummary && !hasLog) return empty

  const rules = await loadRuleMap(conn, [projectId])
  const months = await loadMonthMap(conn, [projectId])
  const estimates = await loadEstimates(conn, [projectId], undefined, [{ id: projectId, data }])
  const reqIds = new Set(requirements.map(r => r.id))
  const directTasksByReq = new Map<string, Set<string>>()
  for (const r of requirements) {
    directTasksByReq.set(r.id, new Set((r.tasks ?? []).filter(t => t.direct).map(t => t.id)))
  }

  const allEntries = (await queryEntryRows(conn, { projectIds: [projectId], principalId: hasSummary ? undefined : actor.id }, true))
    .map(mapReportEntry)
    .filter(e => e.reqId && reqIds.has(e.reqId))

  const byReqEntries = new Map<string, ReportEntry[]>()
  const byTaskEntries = new Map<string, ReportEntry[]>()
  for (const e of allEntries) {
    ;(byReqEntries.get(e.reqId) ?? byReqEntries.set(e.reqId, []).get(e.reqId)!).push(e)
    if (e.targetKind === 'task' && e.targetId && (hasSummary || e.principalId === actor.id)) {
      ;(byTaskEntries.get(e.targetId) ?? byTaskEntries.set(e.targetId, []).get(e.targetId)!).push(e)
    }
  }

  const byReq: RequirementExportHours['byReq'] = new Map()
  for (const r of requirements) {
    const rows = byReqEntries.get(r.id) ?? []
    const directIds = directTasksByReq.get(r.id) ?? new Set<string>()
    const isDirect = (e: ReportEntry) => e.targetKind === 'requirement' || (e.targetKind === 'task' && directIds.has(e.targetId))
    const isSubtask = (e: ReportEntry) => e.targetKind === 'task' && !directIds.has(e.targetId)
    const est = estimates.get(`${projectId}|${r.id}`)
    byReq.set(r.id, {
      estimateDays: est ? round2(estimateDays(est, rules, months)) : null,
      actualDays: personDaysForEntries(rows, rules, months),
      directDays: personDaysForEntries(rows.filter(isDirect), rules, months),
      subtaskDays: personDaysForEntries(rows.filter(isSubtask), rules, months),
      bugDays: personDaysForEntries(rows.filter(e => e.targetKind === 'bug'), rules, months),
    })
  }

  const byTask = new Map<string, number>()
  for (const [taskId, rows] of byTaskEntries) {
    byTask.set(taskId, personDaysForEntries(rows, rules, months))
  }

  return {
    included: true,
    taskScope: hasSummary ? 'all' : 'self',
    byReq,
    byTask,
  }
}
