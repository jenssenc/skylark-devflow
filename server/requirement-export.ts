import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { fail } from './core.ts'
import { transaction, type Database } from './db.ts'
import { requirementExportHours } from './optional-hours.ts'
import { scope } from './projects.ts'
import { buildWorkbook, type XlsxSheet } from './xlsx.ts'

const datePattern = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const validDate = (value: string) => {
  if (!datePattern.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
const optionalDate = z.string().trim().refine(v => v === '' || validDate(v), '日期格式不正确').optional()
const exportSchema = z.strictObject({
  source: z.enum(['board', 'pool']),
  ids: z.array(z.string().trim().min(1).max(64)).max(5000).optional(),
  scopeLabel: z.string().trim().max(120).optional(),
  filterSummary: z.string().trim().max(400).optional(),
  testFrom: optionalDate,
  testTo: optionalDate,
  version: z.string().trim().max(64).optional(),
  allVersions: z.boolean().optional(),
})

function beijingDate(iso?: string): string {
  if (!iso) return ''
  if (validDate(iso)) return iso
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
}

function beijingDateTime(iso?: string): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')
}

function plainSummary(markdown = '', max = 220): string {
  const clean = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > max ? clean.slice(0, max) + '…' : clean
}

function matchesDateRange(req: any, from?: string, to?: string): boolean {
  if (!from && !to) return true
  const lo = from && to && from > to ? to : from
  const hi = from && to && from > to ? from : to
  const days: string[] = []
  if (req.expectedTestDate && validDate(req.expectedTestDate)) days.push(req.expectedTestDate)
  const submittedDay = beijingDate(req.testSubmittedAt)
  if (submittedDay) days.push(submittedDay)
  for (const t of req.tasks ?? []) {
    if (t.expectedTestDate && validDate(t.expectedTestDate)) days.push(t.expectedTestDate)
  }
  if (!days.length) return false
  return days.some(day => (!lo || day >= lo) && (!hi || day <= hi))
}

function sumCenti(values: Array<number | null | undefined>): number {
  let total = 0
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) total += Math.round(v * 100)
  }
  return total / 100
}

function safeFilename(raw: string): string {
  return raw.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, '').slice(0, 80) || '导出'
}

export async function exportRequirementsExcel(db: Database, req: FastifyRequest, reply: FastifyReply) {
  const input = exportSchema.parse(req.body ?? {})

  const payload = await transaction(db, async conn => {
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const { project, user, ctx } = await scope(conn, req, false, db)
    if (user.kind !== 'human') fail(403, '仅限项目成员导出需求 Excel', 'FORBIDDEN')

    const allReqs: any[] = ctx.data.requirements ?? []
    const isScheduled = (r: any) => Boolean(r.version && r.state === '已排期')
    const inSource = allReqs.filter(r => (input.source === 'board' ? isScheduled(r) : !r.version && !r.mergedInto))

    let selected: any[]
    if (input.ids) {
      const byId = new Map(inSource.map(r => [r.id, r]))
      const seen = new Set<string>()
      selected = []
      for (const id of input.ids) {
        if (seen.has(id)) continue
        const found = byId.get(id)
        if (found) {
          seen.add(id)
          selected.push(found)
        }
      }
    } else {
      selected = inSource.filter(r => {
        if (input.source === 'board' && !input.allVersions && input.version && r.version !== input.version) return false
        return matchesDateRange(r, input.testFrom || undefined, input.testTo || undefined)
      })
    }

    const hours = await requirementExportHours(conn, project.id, user, selected, ctx.data)
    return {
      projectName: project.name,
      versions: ctx.data.versions ?? [],
      proposals: ctx.data.proposals ?? [],
      requirements: selected,
      hours,
    }
  })

  const { projectName, versions, proposals, requirements, hours } = payload
  const hourLabel = hours.taskScope === 'self' ? '本人' : ''
  const versionDates = new Map<string, string>(versions.map((v: any) => [v.name, beijingDate(v.date)]))
  const proposalIds = new Set<string>(proposals.flatMap((p: any) => [p.id, p.req].filter(Boolean)))
  const nowStr = beijingDateTime(new Date().toISOString())
  const todayStr = nowStr.slice(0, 10)
  const sourceTitle = input.source === 'board' ? '需求看板' : '需求池'
  const dateRangeLabel =
    input.testFrom || input.testTo
      ? `提测 ${input.testFrom || '不限'}～${input.testTo || '不限'}`
      : ''
  const subtitleParts = [
    projectName,
    input.scopeLabel ? `${sourceTitle} · ${input.scopeLabel}` : sourceTitle,
    input.filterSummary || dateRangeLabel || (input.source === 'board' ? '当前筛选范围' : '全部未排期需求'),
    `共 ${requirements.length} 条 · 导出于 ${nowStr}`,
  ]
  const subtitle = subtitleParts.filter(Boolean).join('　/　')
  const sheets: XlsxSheet[] = []

  if (input.source === 'board') {
    const baseHeaders = ['编号', '需求标题', '版本', '阶段状态', '加急', '涉及方向', '标签', '负责人', '提出人', '预计提测日', '实际提测时间', '计划发布日']
    const whHeaders = hours.included ? ['预估工时（人天）', hourLabel + '实际工时（人天）', hourLabel + '需求本体（人天）', hourLabel + '子任务合计（人天）', hourLabel + '关联缺陷（人天）'] : []
    const tailHeaders = ['子任务进度', '更新时间']
    const headers = [...baseHeaders, ...whHeaders, ...tailHeaders]
    const columns = [
      13, 38, 13, 13, 8, 16, 12, 13, 13, 14, 18, 14,
      ...(hours.included ? [16, 18, 18, 20, 18] : []),
      16, 18,
    ]

    const estList: Array<number | null> = []
    const actList: number[] = []
    const directList: number[] = []
    const subList: number[] = []
    const bugList: number[] = []

    const rows = requirements.map(r => {
      const tasks: any[] = r.tasks ?? []
      const done = tasks.filter(t => t.state === '已完成').length
      const progress =
        tasks.length === 1 && tasks[0].direct
          ? `直接交付 · ${tasks[0].state}`
          : tasks.length
            ? `${done} / ${tasks.length}`
            : '未拆任务'
      const h = hours.byReq.get(r.id)
      const estVal = h?.estimateDays ?? null
      const actVal = h?.actualDays ?? 0
      const directVal = h?.directDays ?? 0
      const subVal = h?.subtaskDays ?? 0
      if (hours.included) {
        estList.push(estVal)
        actList.push(actVal)
        directList.push(directVal)
        subList.push(subVal)
        bugList.push(h?.bugDays ?? 0)
      }
      return [
        r.id,
        r.title,
        r.version || '',
        r.stage || r.state || '',
        r.urgent ? '加急' : '',
        (r.ends ?? []).join('、') || '待确认',
        r.tag || '',
        r.owner || '未指派',
        r.author || '',
        r.expectedTestDate || '',
        beijingDateTime(r.testSubmittedAt),
        versionDates.get(r.version) || '',
        ...(hours.included ? [estVal === null ? '' : estVal, actVal, directVal, subVal, h?.bugDays ?? 0] : []),
        progress,
        beijingDateTime(r.updated),
      ]
    })

    const footerRow: Array<string | number> = [
      '合计',
      `共 ${requirements.length} 条需求`,
      '', '', '', '', '', '', '', '', '', '',
      ...(hours.included
        ? [
            estList.some(v => v !== null) ? sumCenti(estList) : '',
            sumCenti(actList),
            sumCenti(directList),
            sumCenti(subList),
            sumCenti(bugList),
          ]
        : []),
      '', '',
    ]

    sheets.push({
      name: '需求看板',
      subtitle,
      headers,
      columns,
      rows,
      footerRow,
      dateHeaders: ['预计提测日', '计划发布日'],
      freezeHeader: true,
      autoFilter: true,
    })
  } else {
    const baseHeaders = ['编号', '需求标题', '来源', '状态', '加急', '涉及方向', '标签', '提出人', '预计提测日']
    const whHeaders = hours.included ? ['预估工时（人天）', hourLabel + '实际工时（人天）'] : []
    const tailHeaders = ['子任务数', '需求说明摘要', '更新时间']
    const headers = [...baseHeaders, ...whHeaders, ...tailHeaders]
    const columns = [
      13, 38, 12, 12, 8, 16, 12, 13, 14,
      ...(hours.included ? [16, 16] : []),
      11, 42, 18,
    ]

    const estList: Array<number | null> = []
    const actList: number[] = []
    let taskCountTotal = 0

    const rows = requirements.map(r => {
      const fromProposal = proposalIds.has(r.source) || proposalIds.has(r.id)
      const h = hours.byReq.get(r.id)
      const estVal = h?.estimateDays ?? null
      const actVal = h?.actualDays ?? 0
      const taskCount = (r.tasks ?? []).length
      taskCountTotal += taskCount
      if (hours.included) {
        estList.push(estVal)
        actList.push(actVal)
      }
      return [
        r.id,
        r.title,
        fromProposal ? 'AI 提案' : '人工提交',
        r.state || '待评估',
        r.urgent ? '加急' : '',
        (r.ends ?? []).join('、') || '待确认',
        r.tag || '',
        r.author || '',
        r.expectedTestDate || '',
        ...(hours.included ? [estVal === null ? '' : estVal, actVal] : []),
        taskCount,
        plainSummary(r.desc),
        beijingDateTime(r.updated),
      ]
    })

    const footerRow: Array<string | number> = [
      '合计',
      `共 ${requirements.length} 条需求`,
      '', '', '', '', '', '', '',
      ...(hours.included ? [estList.some(v => v !== null) ? sumCenti(estList) : '', sumCenti(actList)] : []),
      taskCountTotal,
      '', '',
    ]

    sheets.push({
      name: '需求池',
      subtitle,
      headers,
      columns,
      rows,
      footerRow,
      dateHeaders: ['预计提测日'],
      freezeHeader: true,
      autoFilter: true,
    })
  }

  // Sheet 2: Subtask breakdown (when exported requirements contain subtasks)
  const subtaskRows: Array<Array<string | number>> = []
  const subtaskHours: number[] = []
  for (const r of requirements) {
    for (const t of r.tasks ?? []) {
      const taskDays = hours.byTask.get(t.id)
      if (hours.included && taskDays !== undefined) subtaskHours.push(taskDays)
      subtaskRows.push([
        r.id,
        r.title,
        r.version || '未排期',
        t.id,
        t.direct ? '需求直接交付' : t.title,
        t.end || '',
        t.owner || '未指派',
        t.state || '',
        t.expectedTestDate || (t.direct ? r.expectedTestDate : '') || '',
        beijingDateTime(t.completedAt),
        ...(hours.included
          ? [hours.taskScope === 'all' ? (taskDays ?? 0) : taskDays !== undefined ? taskDays : '']
          : []),
      ])
    }
  }
  if (subtaskRows.length) {
    const subHeaders = [
      '需求编号', '需求标题', '版本', '子任务编号', '子任务标题', '方向', '负责人', '状态', '预计提测日', '实际完成时间',
      ...(hours.included ? [hours.taskScope === 'all' ? '实际工时（人天）' : '本人实际工时（人天）'] : []),
    ]
    sheets.push({
      name: '子任务明细',
      subtitle: `${projectName}　/　${sourceTitle}关联子任务　/　共 ${subtaskRows.length} 项`,
      headers: subHeaders,
      columns: [13, 32, 13, 13, 34, 11, 13, 12, 14, 18, ...(hours.included ? [18] : [])],
      rows: subtaskRows,
      footerRow: [
        '合计',
        `共 ${subtaskRows.length} 项子任务`,
        '', '', '', '', '', '', '', '',
        ...(hours.included ? [sumCenti(subtaskHours)] : []),
      ],
      dateHeaders: ['预计提测日'],
      freezeHeader: true,
      autoFilter: true,
    })
  }

  const buffer = buildWorkbook(sheets)
  const rangePart =
    input.testFrom || input.testTo
      ? `提测${(input.testFrom || '').replaceAll('-', '')}-${(input.testTo || '').replaceAll('-', '')}`
      : input.scopeLabel || todayStr
  const filename = `${safeFilename(projectName)}-${sourceTitle}-${safeFilename(rangePart)}.xlsx`
  const encoded = encodeURIComponent(filename)
  return reply
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="requirements.xlsx"; filename*=UTF-8''${encoded}`)
    .header('Cache-Control', 'private, no-store')
    .send(buffer)
}
