import {hasDuty} from '../../src/roles.ts'
import { fail, type Actor, type Context } from '../core.ts'
import { authorize } from '../permissions.ts'

// The project snapshot is shared with the other command handlers. Never merge a
// raw request into a record. Only persist fields validated by the owning action.
export type Row = Record<string, any>

export function invalid(message: string): never {
  return fail(400, message, 'INVALID_INPUT')
}
export function denied(message = '当前身份无权执行此操作'): never {
  return fail(403, message, 'FORBIDDEN')
}
export function conflict(message: string): never {
  return fail(409, message, 'STATE_CONFLICT')
}
export function human(ctx: Context, ...roles: string[]) {
  if (ctx.actor.kind !== 'human' || (roles.length && !hasDuty(ctx.actor,...roles))) denied()
}
// Check the proposed recipient against the same custom role policy as dispatch.
// The caller still checks the domain role, ownership and current work state.
export function eligibleHuman(member: Actor, command: string) {
  if (member.kind !== 'human' || member.disabled || member.example) return false
  if (!member.profileId && !member.roles) return true
  try { authorize(member, command); return true }
  catch (error) {
    if ((error as { code?: string }).code === 'ROLE_PERMISSION') return false
    throw error
  }
}
export function stamp(ctx: Context) {
  const issuedBy = ctx.actor.kind === 'agent' && ctx.data.agents.find(a => a.id === ctx.actor.id)?.issuedBy
  return { by: ctx.actor.name, byId: ctx.actor.id, time: ctx.now, ...(issuedBy ? { issuedBy } : {}) }
}
export function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('参数应为对象')
  return value as Row
}
export function optional(value: unknown, label: string, limit = 8000): string {
  if (value == null) return ''
  if (typeof value !== 'string' || value.includes('\0') || value.length > limit) invalid(label + '格式不正确或超长')
  return value.trim()
}
export function required(value: unknown, label: string, limit = 8000): string {
  const result = optional(value, label, limit)
  if (!result) invalid('请填写' + label)
  return result
}
export function choice(value: unknown, label: string, options: readonly string[]): string {
  if (typeof value !== 'string' || !options.includes(value)) invalid(label + '不在允许范围内')
  return value
}
export function bool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') invalid(label + '需为布尔值')
  return value
}
export function strings(value: unknown, label: string, max = 50): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max) invalid(label + '需为列表且不超过 ' + max + ' 项')
  return [...new Set(value.map(item => required(item, label, 120)))]
}
export function entity(rows: Row[], id: unknown, label: string): Row {
  const key = required(id, '编号', 128)
  const row = rows.find(item => item.id === key)
  if (!row) fail(404, label + '不存在', 'NOT_FOUND')
  return row
}
export function expected(row: Row, payload: Row, replay = false) {
  if (!Number.isSafeInteger(payload.revision) || payload.revision < 1) invalid('请提供当前修订号')
  if (replay && payload.revision < row.revision) return
  if (row.revision !== payload.revision) fail(409, '记录已更新，请刷新后重试', 'REVISION_CONFLICT')
}
export function state(row: Row, ...allowed: string[]) {
  if (!allowed.includes(row.state)) conflict('当前状态不允许此操作，请刷新后核对')
}
export function event(ctx: Context, type: string, row: Row, detail: Row = {}) {
  ctx.emit(type, { id: row.id, revision: row.revision, ...stamp(ctx), ...detail })
  return row
}
export function change(ctx: Context, type: string, row: Row, patch: Row, detail: Row = {}) {
  Object.assign(row, patch, { revision: row.revision + 1, updated: ctx.now })
  return event(ctx, type, row, detail)
}
export function isSelf(ctx: Context, id: unknown, name: unknown) {
  return id ? ctx.actor.id === id : ctx.actor.name === name
}
export function unsupported(): never {
  return fail(400, '不支持的业务命令', 'UNKNOWN_COMMAND')
}
