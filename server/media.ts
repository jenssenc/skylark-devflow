import {permitted} from '../src/roles.ts'
import { createHash } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { fail, uid, type Actor, type Context } from './core.ts'
import { transaction, type Connection, type Database } from './db.ts'
import { scope } from './projects.ts'

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_MEDIA_PER_SUBMISSION = 10

export type BugMediaRef = {
  id: string
  name: string
  mime: string
  kind: 'image' | 'video'
  size: number
}

const mediaParams = z.object({ id: z.uuid(), mediaId: z.uuid() })
const uuidList = z.array(z.uuid()).max(MAX_MEDIA_PER_SUBMISSION)

const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42',
  'M4V ', 'M4VH', 'M4VP', 'avc1', '3gp4', '3gp5', '3gp6', 'dash', 'msnv', 'mp71',
])

export function detectMedia(buf: Buffer, declaredMime = '', fileName = ''): { mime: string; kind: 'image' | 'video'; ext: string } {
  if (!buf.length) fail(400, '上传文件不能为空', 'INVALID_MEDIA')
  const lowerMime = declaredMime.split(';')[0].trim().toLowerCase()
  const lowerName = fileName.trim().toLowerCase()
  if (lowerMime === 'image/svg+xml' || lowerName.endsWith('.svg')) {
    fail(400, '暂不支持 SVG 矢量图，请上传 PNG/JPG/WebP/GIF/AVIF 或常见视频', 'INVALID_MEDIA')
  }
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: 'image/png', kind: 'image', ext: 'png' }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', kind: 'image', ext: 'jpg' }
  }
  if (buf.length >= 6) {
    const head6 = buf.subarray(0, 6).toString('ascii')
    if (head6 === 'GIF87a' || head6 === 'GIF89a') return { mime: 'image/gif', kind: 'image', ext: 'gif' }
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', kind: 'image', ext: 'webp' }
  }
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii')
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', kind: 'image', ext: 'avif' }
    if (brand === 'qt  ') return { mime: 'video/quicktime', kind: 'video', ext: 'mov' }
    if (MP4_BRANDS.has(brand) || lowerMime === 'video/mp4' || lowerMime === 'video/quicktime' || lowerName.endsWith('.mp4') || lowerName.endsWith('.mov')) {
      if (lowerMime === 'video/quicktime' || lowerName.endsWith('.mov')) {
        return { mime: 'video/quicktime', kind: 'video', ext: 'mov' }
      }
      return { mime: 'video/mp4', kind: 'video', ext: 'mp4' }
    }
  }
  if (buf.length >= 8 && ['wide', 'moov', 'mdat', 'free'].includes(buf.subarray(4, 8).toString('ascii')) &&
      (lowerMime === 'video/quicktime' || lowerName.endsWith('.mov'))) {
    return { mime: 'video/quicktime', kind: 'video', ext: 'mov' }
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mime: 'video/webm', kind: 'video', ext: 'webm' }
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { mime: 'video/ogg', kind: 'video', ext: 'ogv' }
  }
  fail(400, '仅支持常见图片（PNG/JPG/WebP/GIF/AVIF）或视频（MP4/WebM/MOV/OGG）', 'INVALID_MEDIA')
}

function sanitizeName(raw: string, kind: 'image' | 'video', ext: string): string {
  let text = ''
  try { text = decodeURIComponent(raw) } catch { text = raw }
  text = text
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (!text) return `${kind === 'video' ? '录屏' : '截图'}.${ext}`
  if (text.length > 180) {
    const dot = text.lastIndexOf('.')
    const suffix = dot > 0 && text.length - dot <= 12 ? text.slice(dot) : ''
    text = text.slice(0, 180 - suffix.length) + suffix
  }
  return text
}

function asciiFallbackName(name: string, ext: string): string {
  const base = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^_+|_+$/g, '')
  if (!base || base === '.' || base === '..') return `media.${ext}`
  return base.slice(0, 120)
}

function canUploadBugMedia(actor: Actor): boolean {
  if (actor.disabled || actor.example) return false
  if (actor.kind === 'agent') {
    return !!actor.capabilities?.some(c => c === 'report' || c === 'fix' || c === 'verify')
  }
  return ['bug','develop','verify'].some(key=>permitted(actor,key))
}

function isMediaReferenced(data: Context['data'], mediaId: string): boolean {
  const lower = mediaId.toLowerCase()
  for (const bug of data.bugs ?? []) {
    if (bug.media?.some((m: { id?: string }) => m.id === mediaId)) return true
    if (typeof bug.desc === 'string' && bug.desc.toLowerCase().includes(lower)) return true
    if (bug.observations?.some((o: { detail?: string; media?: { id?: string }[] }) =>
      o.media?.some(m => m.id === mediaId) || (typeof o.detail === 'string' && o.detail.toLowerCase().includes(lower))
    )) return true
    if (bug.rounds?.some((r: { media?: { id?: string }[]; retestMedia?: { id?: string }[] }) =>
      r.media?.some(m => m.id === mediaId) || r.retestMedia?.some(m => m.id === mediaId)
    )) return true
  }
  return false
}

export async function uploadMedia(db: Database, req: FastifyRequest): Promise<BugMediaRef> {
  const body = req.body
  if (!Buffer.isBuffer(body)) fail(400, '请上传有效的图片或视频文件', 'INVALID_MEDIA')
  const rawNameHeader = typeof req.headers['x-file-name'] === 'string'
    ? req.headers['x-file-name']
    : typeof (req.query as Record<string, unknown> | undefined)?.name === 'string'
      ? String((req.query as Record<string, unknown>).name)
      : ''
  const detected = detectMedia(body, req.headers['content-type'] ?? '', rawNameHeader)
  const limit = detected.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES
  if (body.length > limit) {
    fail(413, detected.kind === 'video' ? '视频大小不能超过 50 MB' : '图片大小不能超过 15 MB', 'MEDIA_TOO_LARGE')
  }
  const name = sanitizeName(rawNameHeader, detected.kind, detected.ext)
  const sha256 = createHash('sha256').update(body).digest('hex')
  const id = uid()
  return transaction(db, async conn => {
    const { project, user } = await scope(conn, req, 'access')
    if (!canUploadBugMedia(user)) fail(403, '当前账号没有上传缺陷附件的权限', 'FORBIDDEN')
    await conn.query(
      'INSERT INTO df_media(id,project_id,principal_id,name,mime,kind,size,sha256,bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [id, project.id, user.id, name, detected.mime, detected.kind, body.length, sha256, body],
    )
    return { id, name, mime: detected.mime, kind: detected.kind, size: body.length }
  })
}

function byteRange(header: string, total: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    return Number.isSafeInteger(suffix) && suffix > 0 ? { start: Math.max(0, total - suffix), end: total - 1 } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
  return Number.isSafeInteger(start) && start < total && end >= start ? { start, end } : null
}

export async function readMedia(db: Database, req: FastifyRequest, reply: FastifyReply) {
  const { mediaId } = mediaParams.parse(req.params)
  const header = req.headers.range?.trim()
  const row = await transaction(db, async conn => {
    const { project } = await scope(conn, req, 'access')
    const { rows: [found] } = await conn.query(
      'SELECT name,mime,octet_length(bytes) AS total, CASE WHEN NOT $3::boolean THEN bytes END AS bytes FROM df_media WHERE id=$1 AND project_id=$2',
      [mediaId, project.id, !!header],
    )
    if (!header || !found) return found
    const range = byteRange(header, found.total)
    if (!range) return found
    const { rows: [part] } = await conn.query(
      'SELECT substring(bytes FROM $3::int FOR $4::int) AS bytes FROM df_media WHERE id=$1 AND project_id=$2',
      [mediaId, project.id, range.start + 1, range.end - range.start + 1],
    )
    return part && { ...found, range, bytes: part.bytes }
  })
  if (!row) fail(404, '附件不存在或无权访问', 'NOT_FOUND')
  const {total, range, bytes} = row
  const ext = String(row.mime).split('/')[1]?.replace('jpeg', 'jpg').replace('quicktime', 'mov') || 'bin'
  const download = (req.query as Record<string, unknown> | undefined)?.download === '1'
  reply
    .header('Content-Type', row.mime)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header('Accept-Ranges', 'bytes')
    .header(
      'Content-Disposition',
      `${download ? 'attachment' : 'inline'}; filename="${asciiFallbackName(row.name, ext)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    )

  if (header && !range) return reply.code(416).header('Content-Range', `bytes */${total}`).send()
  if (range) reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${total}`)
  return reply.header('Content-Length', bytes.length).send(bytes)
}

export async function deleteMedia(db: Database, req: FastifyRequest) {
  const { mediaId } = mediaParams.parse(req.params)
  return transaction(db, async conn => {
    const { project, user, ctx } = await scope(conn, req, true)
    const { rows: [found] } = await conn.query(
      'SELECT id,principal_id FROM df_media WHERE id=$1 AND project_id=$2',
      [mediaId, project.id],
    )
    if (!found) fail(404, '附件不存在', 'NOT_FOUND')
    if (found.principal_id !== user.id) fail(403, '仅上传人可移除未提交的附件', 'FORBIDDEN')
    if (isMediaReferenced(ctx.data, mediaId)) fail(409, '附件已关联到缺陷记录，不能删除', 'MEDIA_IN_USE')
    await conn.query('DELETE FROM df_media WHERE id=$1 AND project_id=$2 AND principal_id=$3', [mediaId, project.id, user.id])
    return { deleted: true }
  })
}

const BUG_MEDIA_COMMANDS = new Set(['bug.create', 'bug.observe', 'bug.fix', 'bug.retest'])
const resolvedByCtx = new WeakMap<Context, Map<string, BugMediaRef>>()

async function loadRefs(conn: Connection, ctx: Context, rawIds: unknown): Promise<BugMediaRef[]> {
  const parsed = uuidList.safeParse(rawIds)
  if (!parsed.success) fail(400, '附件列表无效，最多 10 个有效附件', 'INVALID_INPUT')
  const ids = [...new Set(parsed.data)]
  if (!ids.length) return []
  const { rows } = await conn.query(
    'SELECT id,principal_id,name,mime,kind,size FROM df_media WHERE project_id=$1 AND id = ANY($2::uuid[])',
    [ctx.projectId, ids],
  )
  const byId = new Map<string, { id: string; principal_id: string; name: string; mime: string; kind: 'image' | 'video'; size: string | number }>(
    rows.map((r: any) => [r.id, r]),
  )
  const resolved: BugMediaRef[] = []
  for (const id of ids) {
    const row = byId.get(id)
    if (!row) fail(400, '部分附件不存在或不属于当前项目，请重新上传', 'INVALID_MEDIA')
    if (row.principal_id !== ctx.actor.id) fail(403, '不能引用其他成员未关联的附件', 'FORBIDDEN')
    resolved.push({ id: row.id, name: row.name, mime: row.mime, kind: row.kind, size: Number(row.size) })
  }
  return resolved
}

export async function resolveBugMedia(
  conn: Connection,
  ctx: Context,
  type: string,
  payload: Record<string, unknown>,
): Promise<void> {
  let rawIds: unknown
  if (BUG_MEDIA_COMMANDS.has(type) || type === 'automation.reportBug') {
    rawIds = payload.mediaIds
  } else if (type === 'automation.execute' && typeof payload.command === 'string' && BUG_MEDIA_COMMANDS.has(payload.command) &&
      payload.payload && typeof payload.payload === 'object' && !Array.isArray(payload.payload)) {
    rawIds = (payload.payload as Record<string, unknown>).mediaIds
  }
  if (rawIds === undefined) return
  const refs = await loadRefs(conn, ctx, rawIds)
  const map = resolvedByCtx.get(ctx) ?? new Map<string, BugMediaRef>()
  for (const ref of refs) map.set(ref.id, ref)
  resolvedByCtx.set(ctx, map)
}

export function readResolvedMedia(ctx: Context, rawIds: unknown): BugMediaRef[] {
  if (rawIds === undefined) return []
  const parsed = uuidList.safeParse(rawIds)
  if (!parsed.success) fail(400, '附件列表无效，最多 10 个有效附件', 'INVALID_INPUT')
  const ids = [...new Set(parsed.data)]
  if (!ids.length) return []
  const map = resolvedByCtx.get(ctx)
  return ids.map(id => map?.get(id) ?? fail(400, '部分附件不存在或尚未上传，请重新上传', 'INVALID_MEDIA'))
}
