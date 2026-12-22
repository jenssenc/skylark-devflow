// Shared by the synchronous command handler and MCP/CLI input schemas. No server imports.
import { z } from 'zod'

export const CAPABILITIES = ['plan', 'develop', 'fix', 'verify', 'maintain', 'report'] as const
export const actions = ['plan', 'develop', 'fix', 'verify', 'maintain'] as const
export const kinds = ['requirement', 'task', 'bug', 'maintenance'] as const
export type Action = typeof actions[number]
export type Kind = typeof kinds[number]
export const id = z.string().trim().min(1).max(128)
export const note = z.string().trim().min(1).max(4000)
export const revision = z.int().positive()
const labels = z.array(id).max(64)
const remarks = z.string().trim().max(2000).optional()
const scope = { workspace: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u).optional(), resources: labels.optional() }
export const runRef = { id, revision, lease: id }
export const objectRef = { id, revision }
const proof = { build: id, round: revision, pass: z.boolean() }
export const policySchema = z.strictObject({
  id: z.literal('default'), revision: z.int().nonnegative(), mode: z.enum(['manual', 'mixed', 'auto']),
  paused: z.boolean().optional(), leaseSeconds: z.int().min(5).max(3600).optional(),
  maxMinutes: z.int().min(1).max(1440).optional(), maxConcurrent: z.int().min(1).max(128).optional(),
  maxRetries: z.int().min(0).max(20).optional(), versions: labels.optional(), ends: labels.optional(),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).optional(),
})
export type Policy = Required<z.infer<typeof policySchema>>
export const defaults: Policy = {
  id: 'default', revision: 0, mode: 'manual', paused: false, leaseSeconds: 120, maxMinutes: 60,
  maxConcurrent: 4, maxRetries: 2, versions: [], ends: [], capabilities: [...CAPABILITIES],
}
const task = z.strictObject({
  key: id, title: id, end: id, desc: remarks, criteria: z.array(note).max(32).optional(),
  dependsOn: labels.optional(), resources: labels.optional(),
})
export const commands = {
  plan: z.strictObject({ revision, tasks: z.array(task).min(1).max(50) }),
  'task.deliver': z.strictObject({ ...objectRef, code: id, evidence: note, build: id.optional(),
    preview: remarks, expiresAt: z.iso.datetime({offset:true}).optional(), environment: remarks, path: remarks, device: remarks, risk: remarks, repo: remarks,
    criteria: z.array(note).max(32).optional() }),
  'task.assist': z.strictObject({ ...objectRef, helper: id, reason: note }),
  'task.integrate': z.strictObject({ ...objectRef, evidence: note.optional() }),
  'task.verify': z.strictObject({ ...objectRef, ...proof, evidence: note, code: id.optional(), criteria: z.array(note).max(32).optional() }),
  'decision.create': z.strictObject({ req: id, revision, task: id.optional(), title: id,
    options: z.array(id).min(2).max(12), reason: remarks, against: remarks, evidence: remarks, dueAt: id.optional() }),
  'requirement.comment': z.strictObject({ ...objectRef, body: note }),
  'bug.create': z.strictObject({ req: id.optional(), task: id.optional(), title: id, desc: note,
    expect: note, key: id.optional(), build: id.optional(), evidence: note.optional(), priority: z.enum(['高','中','低']).optional(), block: z.boolean().optional() }),
  'bug.fix': z.strictObject({ ...objectRef, fix: note, code: id, build: id, evidence: note }),
  'bug.retest': z.strictObject({ ...objectRef, ...proof, verdict: note }),
  'maintenance.complete': z.strictObject({ ...objectRef, evidence: note }),
}
export type Command = keyof typeof commands
const managerTarget = { ...objectRef, reason: note, checked: z.literal(true), summary: remarks, next: remarks,
  risk: remarks, evidence: note.optional() }
export const management = {
  'automation.policy': policySchema,
  'automation.maintenance': z.strictObject({ source: id, key: id, title: id, desc: remarks,
    dueAt: z.iso.datetime({offset:true}).optional(), version: z.string().trim().max(128).optional(),
    end: z.string().trim().max(128).optional() }),
  'automation.pause': z.strictObject({ ...objectRef, reason: note }),
  'automation.takeover': z.strictObject(managerTarget),
  'automation.requeue': z.strictObject(managerTarget),
  'automation.complete': commands['maintenance.complete'],
}
export const agentCommands = {
  'agent.heartbeat': z.strictObject({ mode: z.enum(['interactive','scheduled','daemon']) }),
  'automation.claim': z.strictObject({ ...objectRef, kind: z.enum(kinds), action: z.enum(actions).optional(),
    resumeReason:note.optional(), ...scope }),
  'automation.next': z.strictObject({ actions: z.array(z.enum(actions)).min(1).max(actions.length).optional(), ...scope }),
  'automation.renew': z.strictObject(runRef),
  'automation.progress': z.strictObject({ ...runRef, progress: note, next: remarks, risk: remarks }),
  'automation.handoff': z.strictObject({ ...runRef, summary: note, next: note, risk: remarks, evidence: note.optional() }),
  'automation.release': z.strictObject({ ...runRef, reason: note }),
  'automation.fail': z.strictObject({ ...runRef, reason: note, retryable: z.boolean().optional() }),
  'automation.execute': z.strictObject({ ...runRef, command: z.enum(Object.keys(commands) as Command[]), payload: z.record(z.string(),z.unknown()) }),
}
