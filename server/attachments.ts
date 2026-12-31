import { fileResponse } from './conditional.ts'
import { createHash } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { fail, uid, type Context } from './core.ts'
import { readConnection, transaction, type Connection, type Database } from './db.ts'
import { authorize } from './permissions.ts'
import * as automation from './automation/index.ts'
import { scope } from './projects.ts'

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_REQUIREMENT = 32

export type AttachmentRef = {
  id: string
  name: string
  url: string
  mime: string
  size: number
}

const attachmentParams = z.object({ id: z.uuid(), attachmentId: z.uuid() })
const LOCAL_URL_RE = /^\/api\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const INLINE_ATTACHMENT_RE = /\/api\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi
const INLINE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'])

export function extractInlineAttachmentUrls(text?: string): string[] {
  if (!text) return []
  const urls: string[] = []
  INLINE_ATTACHMENT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INLINE_ATTACHMENT_RE.exec(text)) !== null) {
    urls.push(`/api/projects/${match[1].toLowerCase()}/attachments/${match[2].toLowerCase()}`)
  }
  return [...new Set(urls)]
}

const ALLOWED_EXTENSIONS: Record<string, { mime: string; check: 'text' | 'pdf' | 'zip' | 'ole' | 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' }> = {
  html: { mime: 'text/html; charset=utf-8', check: 'text' },
  htm: { mime: 'text/html; charset=utf-8', check: 'text' },
  md: { mime: 'text/markdown; charset=utf-8', check: 'text' },
  markdown: { mime: 'text/markdown; charset=utf-8', check: 'text' },
  txt: { mime: 'text/plain; charset=utf-8', check: 'text' },
  csv: { mime: 'text/csv; charset=utf-8', check: 'text' },
  json: { mime: 'application/json; charset=utf-8', check: 'text' },
  pdf: { mime: 'application/pdf', check: 'pdf' },
  doc: { mime: 'application/msword', check: 'ole' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: 'zip' },
  xls: { mime: 'application/vnd.ms-excel', check: 'ole' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: 'zip' },
  ppt: { mime: 'application/vnd.ms-powerpoint', check: 'ole' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: 'zip' },
  zip: { mime: 'application/zip', check: 'zip' },
  png: { mime: 'image/png', check: 'png' },
  jpg: { mime: 'image/jpeg', check: 'jpeg' },
  jpeg: { mime: 'image/jpeg', check: 'jpeg' },
  gif: { mime: 'image/gif', check: 'gif' },
  webp: { mime: 'image/webp', check: 'webp' },
  avif: { mime: 'image/avif', check: 'avif' },
}

export function attachmentUrl(projectId: string, attachmentId: string): string {
  return `/api/projects/${projectId}/attachments/${attachmentId}`
}

export function parseLocalAttachmentUrl(url: string): { projectId: string; attachmentId: string } | null {
  const match = LOCAL_URL_RE.exec(url)
  if (!match) return null
  return { projectId: match[1].toLowerCase(), attachmentId: match[2].toLowerCase() }
}

function sanitizeName(raw: string): string {
  let text = ''
  try { text = decodeURIComponent(raw) } catch { text = raw }
  text = text
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (!text) fail(400, '请提供有效的文件名', 'INVALID_ATTACHMENT')
  if (text.length > 180) {
    const dot = text.lastIndexOf('.')
    const suffix = dot > 0 && text.length - dot <= 12 ? text.slice(dot) : ''
    text = text.slice(0, 180 - suffix.length) + suffix
  }
  return text
}

function asciiFallbackName(name: string, ext: string): string {
  const base = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^_+|_+$/g, '')
  if (!base || base === '.' || base === '..') return `attachment.${ext}`
  return base.slice(0, 120)
}

function verifyBytes(buf: Buffer, check: typeof ALLOWED_EXTENSIONS[string]['check'], ext: string) {
  switch (check) {
    case 'text': {
      if (buf.includes(0)) fail(400, `文件 .${ext} 包含非法二进制字符`, 'INVALID_ATTACHMENT')
      try { new TextDecoder('utf-8', { fatal: true }).decode(buf) }
      catch { fail(400, `文本文件 .${ext} 需使用 UTF-8 编码`, 'INVALID_ATTACHMENT') }
      return
    }
    case 'pdf':
      if (buf.length < 5 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        fail(400, 'PDF 文件内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    case 'zip':
      if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b || ![0x03, 0x05, 0x07].includes(buf[2])) {
        fail(400, `文件 .${ext} 内容校验失败`, 'INVALID_ATTACHMENT')
      }
      return
    case 'ole':
      if (buf.length < 8 || buf[0] !== 0xd0 || buf[1] !== 0xcf || buf[2] !== 0x11 || buf[3] !== 0xe0) {
        fail(400, `文件 .${ext} 内容校验失败`, 'INVALID_ATTACHMENT')
      }
      return
    case 'png':
      if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
          buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a) {
        fail(400, 'PNG 图片内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    case 'jpeg':
      if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
        fail(400, 'JPG 图片内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    case 'gif': {
      const head = buf.subarray(0, 6).toString('ascii')
      if (buf.length < 6 || (head !== 'GIF87a' && head !== 'GIF89a')) {
        fail(400, 'GIF 图片内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    }
    case 'webp':
      if (buf.length < 12 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
        fail(400, 'WebP 图片内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    case 'avif': {
      const brand = buf.length >= 12 ? buf.subarray(8, 12).toString('ascii') : ''
      if (buf.length < 12 || buf.subarray(4, 8).toString('ascii') !== 'ftyp' || (brand !== 'avif' && brand !== 'avis')) {
        fail(400, 'AVIF 图片内容校验失败', 'INVALID_ATTACHMENT')
      }
      return
    }
  }
}

export function detectAttachment(buf: Buffer, fileName: string, declaredMime = ''): { name: string; mime: string; ext: string } {
  if (!buf.length) fail(400, '上传文件不能为空', 'INVALID_ATTACHMENT')
  if (buf.length > MAX_ATTACHMENT_BYTES) fail(413, '单个附件大小不能超过 20 MB', 'ATTACHMENT_TOO_LARGE')
  const lowerMime = declaredMime.split(';')[0].trim().toLowerCase()
  if (lowerMime === 'image/svg+xml' || lowerMime === 'application/xhtml+xml' || lowerMime.includes('javascript')) {
    fail(400, '为保障安全，不支持上传 SVG 或脚本文件', 'INVALID_ATTACHMENT')
  }
  const name = sanitizeName(fileName)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  const rule = Object.hasOwn(ALLOWED_EXTENSIONS, ext) ? ALLOWED_EXTENSIONS[ext] : undefined
  if (!rule) {
    fail(400, '不支持该文件类型，请上传 HTML 原型、Markdown、文本、PDF、Office 文档、压缩包或常见图片', 'INVALID_ATTACHMENT')
  }
  verifyBytes(buf, rule.check, ext)
  return { name, mime: rule.mime, ext }
}

type RequirementFiles = {
  attachments?: {url?:string}[]; desc?:string
  prototypes?: {url?:string}[]; prototypeBody?:string
}
function linkedFiles(row: RequirementFiles): string[] {
  return [...(row.attachments ?? []), ...(row.prototypes ?? [])].flatMap(a => a.url ? [a.url.toLowerCase()] : [])
    .concat(extractInlineAttachmentUrls(row.desc), extractInlineAttachmentUrls(row.prototypeBody))
}

function isAttachmentReferenced(data: Context['data'], url: string): boolean {
  const lower = url.toLowerCase()
  for (const req of data.requirements ?? []) {
    if (linkedFiles(req).includes(lower) || req.history?.some((h: RequirementFiles) => linkedFiles(h).includes(lower))) return true
    if (req.comments?.some((comment: {body:string}) => extractInlineAttachmentUrls(comment.body).includes(lower))) return true
  }
  for (const prop of data.proposals ?? []) {
    if (linkedFiles(prop).includes(lower) || prop.prototypeHistory?.some((h: RequirementFiles) => linkedFiles(h).includes(lower))) return true
    for (const field of [prop.desc, prop.observation, prop.suggestion, prop.evidence]) {
      if (typeof field === 'string' && field.toLowerCase().includes(lower)) return true
    }
  }
  return false
}

export async function uploadAttachment(db: Database, req: FastifyRequest): Promise<AttachmentRef> {
  const body = req.body
  if (!Buffer.isBuffer(body)) fail(400, '请上传有效的文件内容', 'INVALID_ATTACHMENT')
  const rawName = typeof req.headers['x-file-name'] === 'string'
    ? req.headers['x-file-name']
    : typeof (req.query as Record<string, unknown> | undefined)?.name === 'string'
      ? String((req.query as Record<string, unknown>).name)
      : ''
  const declaredMime = typeof req.headers['x-file-type'] === 'string'
    ? req.headers['x-file-type']
    : String(req.headers['content-type'] ?? '')
  const detected = detectAttachment(body, rawName, declaredMime)
  const sha256 = createHash('sha256').update(body).digest('hex')
  const id = uid()
  return transaction(db, async conn => {
    const { project, user } = await scope(conn, req, 'access')
    if (user.kind !== 'human' || user.disabled || user.example) {
      fail(403, '仅在职项目成员可上传需求附件', 'FORBIDDEN')
    }
    if (req.headers['x-attachment-purpose'] === 'discussion') authorize(user, 'requirement.comment')
    else {
      try {
        authorize(user, 'requirement.create')
      } catch {
        authorize(user, 'proposal.create')
      }
    }
    await conn.query(
      'INSERT INTO df_attachment(id,project_id,principal_id,name,mime,size,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, project.id, user.id, detected.name, detected.mime, body.length, sha256, body],
    )
    return { id, name: detected.name, url: attachmentUrl(project.id, id), mime: detected.mime, size: body.length }
  })
}

export async function readAttachment(db: Database, req: FastifyRequest, reply: FastifyReply) {
  const { attachmentId } = attachmentParams.parse(req.params)
  const row = await readConnection(db, async conn => {
    const { project, user, ctx } = await scope(conn, req, 'file', db)
    const targetUrl = attachmentUrl(project.id, attachmentId)
    if (user.kind === 'agent') {
      const view = { ...ctx, data: structuredClone(ctx.data) }
      automation.publicData(view)
      const visibleIds = new Set((view.data.requirements ?? []).map((r: { id: string }) => r.id))
      const visiblePropIds = new Set((view.data.proposals ?? []).map((p: { id: string }) => p.id))
      const unread = new Map<string, Set<string>>()
      for (const { id, comment } of view.data.mentions ?? []) {
        const messages = unread.get(id) ?? new Set<string>()
        messages.add(comment)
        unread.set(id, messages)
      }
      const lowerUrl = targetUrl.toLowerCase()
      // Prototype files are available only during this agent's live autonomous execution.
      const activeOrders = new Set(view.data.runs.filter(r=>r.orderId && r.agentId===user.id && r.state==='运行中' &&
        Date.parse(r.expiresAt)>Date.parse(ctx.now)).map(r=>r.orderId))
      const accessible = (ctx.data.requirements ?? []).some((r: RequirementFiles & { id: string; comments?: { id: string; body: string }[] }) =>
        visibleIds.has(r.id) && (
          r.attachments?.some(a => a.url?.toLowerCase() === lowerUrl) ||
          (activeOrders.has(r.id) && (r.prototypes?.some(a=>a.url?.toLowerCase()===lowerUrl) ||
            extractInlineAttachmentUrls(r.prototypeBody).includes(lowerUrl))) ||
          (typeof r.desc === 'string' && r.desc.toLowerCase().includes(lowerUrl)) ||
          (unread.has(r.id) && r.comments?.some(comment => unread.get(r.id)?.has(comment.id) &&
            extractInlineAttachmentUrls(comment.body).includes(lowerUrl)))
        )) || (ctx.data.proposals ?? []).some((p: { id: string; desc?: string; observation?: string; suggestion?: string; evidence?: string; attachments?: { url?: string }[] }) =>
        visiblePropIds.has(p.id) && (
          p.attachments?.some(a => a.url?.toLowerCase() === lowerUrl) ||
          [p.desc, p.observation, p.suggestion, p.evidence].some(f => typeof f === 'string' && f.toLowerCase().includes(lowerUrl))
        ))
      if (!accessible) return null
    }
    return fileResponse(conn,req,reply,'df_attachment',attachmentId,project.id)
  })
  if (!row) fail(404, '附件不存在或无权访问', 'NOT_FOUND')
  if (row.status===304) return reply.code(304).send()
  const dot = String(row.name).lastIndexOf('.')
  const ext = dot > 0 ? String(row.name).slice(dot + 1).toLowerCase() : 'bin'
  const forceDownload = (req.query as Record<string, unknown> | undefined)?.download === '1'
  const disposition = !forceDownload && INLINE_IMAGE_MIMES.has(String(row.mime)) ? 'inline' : 'attachment'
  return reply
    .code(200)
    .header('Content-Type', row.mime)
    .header('Content-Length', row.length)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header(
      'Content-Disposition',
      `${disposition}; filename="${asciiFallbackName(row.name, ext)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    )
    .send(row.bytes??undefined)
}

export async function deleteAttachment(db: Database, req: FastifyRequest) {
  const { attachmentId } = attachmentParams.parse(req.params)
  return transaction(db, async conn => {
    const { project, user, ctx } = await scope(conn, req, true)
    const { rows: [found] } = await conn.query(
      'SELECT id,principal_id FROM df_attachment WHERE id=$1 AND project_id=$2',
      [attachmentId, project.id],
    )
    if (!found) fail(404, '附件不存在', 'NOT_FOUND')
    if (found.principal_id !== user.id) fail(403, '仅上传人可移除未提交的附件', 'FORBIDDEN')
    if (isAttachmentReferenced(ctx.data, attachmentUrl(project.id, attachmentId))) {
      fail(409, '附件已关联到需求记录，不能删除', 'ATTACHMENT_IN_USE')
    }
    await conn.query('DELETE FROM df_attachment WHERE id=$1 AND project_id=$2 AND principal_id=$3', [attachmentId, project.id, user.id])
    return { deleted: true }
  })
}

const resolvedAttachmentsByCtx = new WeakMap<Context, Map<string, AttachmentRef>>()

const ATTACHMENT_COMMANDS = new Set([
  'requirement.comment',
  'requirement.create',
  'requirement.edit',
  'requirement.prototype',
  'proposal.create',
  'proposal.prototype',
  'proposal.import',
  'proposal.adopt',
  'proposal.batch',
])

export async function resolveRequirementAttachments(
  conn: Connection,
  ctx: Context,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  if (!ATTACHMENT_COMMANDS.has(type)) return
  const localIds: string[] = []
  const collectAttachments = (raw: unknown) => {
    if (!Array.isArray(raw)) return
    if (raw.length > MAX_ATTACHMENTS_PER_REQUIREMENT) fail(400, '附件数量超出上限', 'INVALID_INPUT')
    for (const item of raw) {
      const url = typeof (item as { url?: unknown })?.url === 'string' ? (item as { url: string }).url.trim() : ''
      if (!url.startsWith('/api/projects/')) continue
      const parsed = parseLocalAttachmentUrl(url)
      if (!parsed) fail(400, '附件地址无效', 'INVALID_ATTACHMENT')
      if (parsed.projectId !== ctx.projectId.toLowerCase()) fail(403, '不能引用其他项目的附件', 'FORBIDDEN')
      localIds.push(parsed.attachmentId)
    }
  }
  const collectInline = (rawText: unknown) => {
    const inlineUrls = typeof rawText === 'string' ? extractInlineAttachmentUrls(rawText) : []
    if (inlineUrls.length > MAX_ATTACHMENTS_PER_REQUIREMENT) fail(400, '正文图片引用数量超出上限', 'INVALID_INPUT')
    for (const url of inlineUrls) {
      const parsed = parseLocalAttachmentUrl(url)
      if (!parsed) fail(400, '正文图片地址无效', 'INVALID_ATTACHMENT')
      if (parsed.projectId !== ctx.projectId.toLowerCase()) fail(403, '不能在正文中引用其他项目的图片', 'FORBIDDEN')
      localIds.push(parsed.attachmentId)
    }
  }
  const existingUrls = new Set<string>()
  const collectProposalExisting = (prop: any) => {
    if (!prop) return
    for (const a of [...(prop.attachments ?? []), ...(prop.prototypes ?? [])]) {
      if (typeof a?.url === 'string') {
        existingUrls.add(a.url.toLowerCase())
        collectAttachments([a])
      }
    }
    for (const field of [prop.desc, prop.observation, prop.suggestion, prop.evidence, prop.prototypeBody]) {
      for (const u of extractInlineAttachmentUrls(field)) {
        existingUrls.add(u)
        const parsed = parseLocalAttachmentUrl(u)
        if (parsed && parsed.projectId === ctx.projectId.toLowerCase()) localIds.push(parsed.attachmentId)
      }
    }
  }

  const prototype = type === 'requirement.prototype' || type === 'proposal.prototype'
  if (type === 'requirement.comment') collectInline(payload.body)
  else {
    collectAttachments(prototype ? payload.prototypes : payload.attachments)
    collectInline(prototype ? payload.prototypeBody : payload.desc)
  }
  if (type === 'proposal.create') {
    collectAttachments(payload.prototypes)
    collectInline(payload.observation)
    collectInline(payload.suggestion)
    collectInline(payload.evidence)
  } else if (type === 'proposal.import' && Array.isArray(payload.items)) {
    for (const item of payload.items) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      collectAttachments(rec.attachments)
      collectInline(rec.desc)
      collectInline(rec.observation)
      collectInline(rec.suggestion)
      collectInline(rec.evidence)
    }
  } else if (type === 'proposal.adopt' && typeof payload.id === 'string') {
    collectProposalExisting(ctx.data.proposals?.find((p: { id: string }) => p.id === payload.id))
  } else if (type === 'proposal.batch' && payload.action === 'adopt' && Array.isArray(payload.items)) {
    for (const item of payload.items) {
      const id = typeof (item as { id?: unknown })?.id === 'string' ? (item as { id: string }).id : ''
      if (id) collectProposalExisting(ctx.data.proposals?.find((p: { id: string }) => p.id === id))
    }
  } else if (type === 'proposal.prototype' && typeof payload.id === 'string') {
    const proposal = ctx.data.proposals?.find(p => p.id === payload.id)
    if (proposal) for (const url of linkedFiles(proposal)) existingUrls.add(url)
  } else if ((type === 'requirement.edit' || type === 'requirement.prototype') && typeof payload.id === 'string') {
    const target = ctx.data.requirements?.find((r: { id: string }) => r.id === payload.id)
    if (target) for (const revision of [target, ...target.history ?? []]) {
      for (const url of linkedFiles(revision)) existingUrls.add(url)
    }
  }

  const uniqueIds = [...new Set(localIds)]
  if (!uniqueIds.length) return
  const { rows } = await conn.query(
    'SELECT id,principal_id,name,mime,size FROM df_attachment WHERE project_id=$1 AND id = ANY($2::uuid[])',
    [ctx.projectId, uniqueIds],
  )
  const byId = new Map<string, { id: string; principal_id: string; name: string; mime: string; size: string | number }>(
    rows.map((r: any) => [String(r.id).toLowerCase(), r]),
  )
  const map = resolvedAttachmentsByCtx.get(ctx) ?? new Map<string, AttachmentRef>()
  for (const id of uniqueIds) {
    const row = byId.get(id)
    if (!row) fail(400, '部分附件不存在或不属于当前项目，请重新上传', 'INVALID_ATTACHMENT')
    const url = attachmentUrl(ctx.projectId, row.id)
    if (row.principal_id !== ctx.actor.id && !existingUrls.has(url.toLowerCase())) {
      fail(403, '不能引用其他成员未关联的附件', 'FORBIDDEN')
    }
    map.set(url, { id: row.id, name: row.name, url, mime: row.mime, size: Number(row.size) })
  }
  resolvedAttachmentsByCtx.set(ctx, map)
}

export function readResolvedAttachment(ctx: Context, url: string): AttachmentRef | undefined {
  return resolvedAttachmentsByCtx.get(ctx)?.get(url)
}
