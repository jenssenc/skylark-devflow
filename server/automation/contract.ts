// Shared by the synchronous command handler and MCP/CLI input schemas. No server imports.
import { z } from 'zod'

const safeFieldKey = /^[A-Za-z0-9_.-]{1,64}$/
export function invalidField(issue?: { code?: string, path?: PropertyKey[], keys?: string[] }) {
  const prefix = issue?.path?.length ? issue.path.map(String).join('.') : ''
  if (issue?.code === 'unrecognized_keys' && issue.keys?.length) {
    const names = issue.keys.slice(0, 3).filter(key => safeFieldKey.test(key))
    if (names.length) return names.map(key => prefix ? `${prefix}.${key}` : key).join('、')
    return prefix ? `${prefix} 的未知字段` : '未知字段'
  }
  return prefix || '参数'
}

export const CAPABILITIES = ['propose', 'request', 'schedule', 'plan', 'develop', 'verify', 'report', 'fix', 'accept', 'maintain', 'read'] as const
export type Capability = typeof CAPABILITIES[number]
export const MEMORY_CAPABILITIES: readonly Capability[] = ['read', 'plan', 'develop', 'fix', 'verify', 'request', 'schedule', 'accept']
export const actions = ['plan', 'develop', 'fix', 'verify', 'maintain'] as const
export const kinds = ['requirement', 'task', 'bug', 'maintenance'] as const
export type Action = typeof actions[number]
export type Kind = typeof kinds[number]
export const id = z.string().trim().min(1).max(128)
export const knowledgeQuery = z.strictObject({
  phase:z.enum(['intro','live','plan']), q:z.string().trim().max(120).optional(), id:id.optional(),
  work:z.strictObject({kind:z.enum(kinds),id}).optional(), offset:z.int().nonnegative().optional(),
})
// A standalone dot segment cannot be retrieved through /operations/{id}.
// Keep this constraint visible in the generated schema as well as at call time.
export const operationId = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9:_.-]{1,128}$/)
export const note = z.string().trim().min(1).max(4000)
export const revision = z.int().positive()
const labels = z.array(id).max(64)
const remarks = z.string().trim().max(2000).optional()
const scope = { workspace: z.string().regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u).optional(), resources: labels.optional() }
// Local aliases are selectors only. They can narrow an existing grant, never enlarge it.
export const alias = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
export const commitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const executionProfile = z.strictObject({
  worker:alias,repository:alias,environment:alias,base:commitId,ends:labels,
  browser:z.boolean(), metered:z.boolean().optional(), steps:z.array(z.enum(['plan','develop','assist','fix','verify','integrate','review'])).min(1).max(7),
})
export const autonomousOrder = z.strictObject({repository:alias,environment:alias,browser:z.boolean(),
  budget:z.strictObject({limit:z.number().positive(),unit:z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F-\u009F]+$/)}).optional()})
export const runRef = { id, revision, lease: id }
export const objectRef = { id, revision }
const proof = { build: z.string().trim().min(1).max(256), round: revision, pass: z.boolean() }
const basis = z.strictObject({criterion:note,api:remarks,schema:remarks,environment:remarks})
const amount = z.number().nonnegative()
// JSON Schema consumers also validate this pattern without JS unicode flags.
const unit = z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F-\u009F]+$/)
export const reportedCost = { cost:amount.optional(), costUnit:unit.optional() }
export const policySchema = z.strictObject({
  id: z.literal('default'), revision: z.int().nonnegative(), mode: z.enum(['manual', 'mixed', 'auto']),
  paused: z.boolean().optional(), leaseSeconds: z.int().min(5).max(3600).optional(),
  maxMinutes: z.int().min(1).max(1440).optional(), maxConcurrent: z.int().min(1).max(128).optional(),
  maxRetries: z.int().min(0).max(20).optional(), versions: labels.optional(), ends: labels.optional(),
  maxCost: amount.nullable().optional(), costUnit: z.union([unit,z.literal('')]).optional(),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).optional(),
})
export type Policy = Required<z.infer<typeof policySchema>>
export const defaults: Policy = {
  id: 'default', revision: 0, mode: 'manual', paused: false, leaseSeconds: 120, maxMinutes: 60,
  maxConcurrent: 4, maxRetries: 2, maxCost:null, costUnit:'', versions: [], ends: [], capabilities: [...CAPABILITIES],
}
const task = z.strictObject({
  key: id, title: id, end: id, desc: remarks, criteria: z.array(note).max(32).optional(),
  dependsOn: labels.optional(), resources: labels.optional(),
})
export const discussionMentions = z.array(z.strictObject({id,start:z.int().nonnegative(),end:z.int().positive()})).max(32)
export const discussionCapabilities = ['plan','develop','fix','verify','request','schedule','accept'] as const
export const commands = {
  plan: z.strictObject({ revision, expectedTestDate: z.iso.date().optional(), tasks: z.array(task).min(1).max(50) }),
  'task.deliver': z.strictObject({ ...objectRef, code: proof.build, evidence: note, build: proof.build.optional(),
    preview: remarks, expiresAt: z.iso.datetime({offset:true}).optional(), environment: remarks, path: remarks, device: remarks, risk: remarks, repo: remarks,
    api:remarks, schema:remarks, basis:z.array(basis).max(64).optional(), criteria: z.array(note).max(32).optional() }),
  'workflow.integrate': z.strictObject({...objectRef, manifest:commitId, code:commitId, build:proof.build,
    preview:z.url().max(1024), evidence:note, expiresAt:z.iso.datetime({offset:true}), risk:remarks}),
  'workflow.review': z.strictObject({...objectRef, manifest:commitId,code:commitId,build:proof.build,
    checks:z.array(z.strictObject({id,pass:z.boolean(),evidence:note})).min(1).max(32), returnTo:id.optional()}),
  'task.resume': z.strictObject({...objectRef,reason:note,declined:z.boolean().optional()}),
  'task.assist': z.strictObject({ ...objectRef, helper: id, reason: note,kind:z.enum(['consult','change','conflict']).optional(),supportTask:id.optional() }),
  'skill.use': z.strictObject({skill:id,version:id,permission:z.string().trim().min(1).max(120).optional(),
    cost:z.number().nonnegative().optional(),costUnit:z.string().trim().min(1).max(32).optional()}),
  'task.integrate': z.strictObject({ ...objectRef, evidence: note.optional() }),
  'task.verify': z.strictObject({ ...objectRef, ...proof, evidence: note, code: proof.build.optional(), criteria: z.array(note).max(64).optional(),
    defect:z.strictObject({title:id,desc:note,expect:note}).optional() }),
  'decision.create': z.strictObject({ req: id, revision, task: id.optional(), title: id,
    options: z.array(id).max(12).optional(), reason: remarks, against: remarks, evidence: remarks, dueAt: id.optional() }),
  'requirement.comment': z.strictObject({ ...objectRef, body: note, mentions: discussionMentions.optional(),
    notify:z.array(z.uuid()).min(1).max(32).optional() }),
  'bug.create': z.strictObject({ req: id.optional(), task: id.optional(), title: id, desc: note,
    expect: note, key: id.optional(), build: id.optional(), evidence: note.optional(), priority: z.enum(['高','中','低']).optional(), block: z.boolean().optional(),
    mediaIds: z.array(z.uuid()).max(10).optional() }),
  'bug.fix': z.strictObject({ ...objectRef, fix: note, code: id, build: id, evidence: note, mediaIds: z.array(z.uuid()).max(10).optional() }),
  'bug.retest': z.strictObject({ ...objectRef, ...proof, verdict: note, mediaIds: z.array(z.uuid()).max(10).optional() }),
  'maintenance.complete': z.strictObject({ ...objectRef, evidence: note }),
}
export type Command = keyof typeof commands
const managerTarget = { ...objectRef, reason: note, checked: z.literal(true), summary: remarks, next: remarks,
  risk: remarks, evidence: note.optional() }
const maintenance = z.strictObject({ source: id, key: id, title: id, desc: remarks,
  dueAt: z.iso.datetime({offset:true}).optional(), version: z.string().trim().max(128).optional(),
  end: z.string().trim().max(128).optional() })
const itemPolicy = policySchema.pick({mode:true,paused:true,maxMinutes:true,leaseSeconds:true,maxRetries:true,
  capabilities:true}).partial().extend({kind:z.enum(kinds),id,revision:policySchema.shape.revision,agentIds:labels.optional()})
export const management = {
  'automation.policy': policySchema,
  'automation.itemPolicy': itemPolicy,
  'automation.maintenance': maintenance,
  'automation.maintenanceRule': maintenance.extend({intervalMinutes:z.int().min(1).max(525600)}),
  'automation.ruleStatus': z.strictObject({...objectRef,enabled:z.boolean()}),
  'automation.pause': z.strictObject({ ...objectRef, reason: note }),
  'automation.takeover': z.strictObject(managerTarget),
  'automation.requeue': z.strictObject(managerTarget),
  'automation.complete': commands['maintenance.complete'],
}
// Only transport public identifiers and counts. Never forward raw webhook payloads.
export const signal=z.strictObject({key:id,task:id,at:z.iso.datetime({offset:true}),kind:z.enum(['git','pr','ci','build','release']),
  code:proof.build,pr:id.optional(),files:z.int().nonnegative().optional(),build:proof.build.optional(),preview:z.string().max(1024).optional(),
  status:z.enum(['passed','failed','pending','unknown']).optional()})
const urlField = z.string().trim().max(2048).optional()
const proposalAttachment = z.strictObject({
  name: z.string().trim().min(1).max(256),
  url: z.string().trim().min(1).max(2048),
})
const proposalItem = z.strictObject({
  title: z.string().trim().min(1).max(200),
  desc: z.string().trim().min(1).max(64000),
  source: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(60).optional(),
  externalId: z.string().trim().max(200).optional(),
  impact: z.enum(['', '高', '中', '低']).optional(),
  cost: z.enum(['', '小', '中', '大']).optional(),
  priority: z.enum(['', '高', '中', '低', '待评估']).optional(),
  evidence: z.string().trim().max(16000).optional(),
  observation: z.string().trim().max(16000).optional(),
  suggestion: z.string().trim().max(16000).optional(),
  criteria: z.array(note).max(32).optional(),
  design: urlField,
  attachments: z.array(proposalAttachment).max(32).optional(),
})
const periodValue = z.union([z.string().trim().max(80), z.int().nonnegative()])
export const agentCommands = {
  'automation.signal':z.strictObject({...runRef,workRevision:revision,event:signal}),
  'automation.inspect':z.strictObject({profile:executionProfile,workspace:scope.workspace.unwrap(),
    actions:z.array(z.enum(actions)).min(1).max(actions.length),cursor:z.int().nonnegative().optional()}),
  'automation.context': z.strictObject({ id, lease:id, workId:id, snapshotId:id.optional() }),
  'automation.report': z.strictObject({ ...runRef, workId:id, workRevision:revision, snapshotId:id,
    code:proof.build.optional(), build:proof.build.optional(), evidence:note.optional(), environment:remarks,
    tests:z.strictObject({status:z.enum(['passed','failed','unknown']),summary:remarks}).optional(),
    progress:note.optional(),next:remarks,risk:remarks }),
  'agent.ackMention': z.strictObject({id,comment:z.uuid()}),
  'agent.replyMention': z.strictObject({...objectRef,comment:z.uuid(),body:note}),
  'agent.discussionTargets': z.strictObject({id,run:z.strictObject(runRef).optional(),name:id.optional()}),
  'agent.heartbeat': z.strictObject({ mode: z.enum(['interactive','scheduled','daemon']) }),
  'automation.claim': z.strictObject({ ...objectRef, kind: z.enum(kinds), action: z.enum(actions).optional(),
    resumeReason:note.optional(), profile:executionProfile.optional(), ...scope }),
  'automation.next': z.strictObject({ actions: z.array(z.enum(actions)).min(1).max(actions.length).optional(), profile:executionProfile.optional(), ...scope }),
  'automation.renew': z.strictObject(runRef),
  'automation.progress': z.strictObject({ ...runRef, progress: note, next: remarks, risk: remarks, ...reportedCost }),
  'automation.handoff': z.strictObject({ ...runRef, summary: note, next: note, risk: remarks, evidence: note.optional() }),
  'automation.release': z.strictObject({ ...runRef, reason: note }),
  'automation.fail': z.strictObject({ ...runRef, reason: note, retryable: z.boolean().optional(), category:z.enum(['compile','test','conflict','environment','approval','interrupted','coverage']).optional(),
    draft:commitId.optional(),rework:z.strictObject({manifest:commitId,task:id}).optional() }),
  'automation.execute': z.strictObject({ ...runRef, command: z.enum(Object.keys(commands) as Command[]), payload: z.record(z.string(),z.unknown()) }),
  'automation.reportBug': commands['bug.create'],
  'automation.proposalCreate': proposalItem.extend({ period: periodValue.optional() }),
  'automation.proposalImport': z.strictObject({
    name: z.string().trim().min(1).max(240),
    period: periodValue,
    sourceId: z.string().trim().max(200).optional(),
    content: z.string().max(500_000).optional(),
    items: z.array(proposalItem).min(1).max(300),
  }),
  'automation.requirementCreate': z.strictObject({
    title: z.string().trim().min(1).max(256),
    desc: z.string().trim().max(64000).optional(),
    version: z.string().trim().max(128).optional(),
    owner: z.string().trim().max(128).optional(),
    urgent: z.boolean().optional(),
    tag: z.string().trim().max(128).optional(),
    ends: labels.optional(),
    criteria: z.array(note).max(32).optional(),
    baseline: urlField,
    design: urlField,
    expectedTestDate: z.iso.date().optional(),
  }),
  'automation.requirementEdit': z.strictObject({
    ...objectRef,
    title: z.string().trim().min(1).max(256).optional(),
    desc: z.string().trim().max(64000).optional(),
    tag: z.string().trim().max(128).optional(),
    urgent: z.boolean().optional(),
    ends: labels.optional(),
    criteria: z.array(note).max(32).optional(),
    baseline: urlField,
    design: urlField,
  }),
  'automation.requirementSchedule': z.strictObject({
    ...objectRef,
    version: id,
    owner: z.string().trim().max(128).optional(),
    urgent: z.boolean().optional(),
    expectedTestDate: z.union([z.iso.date(), z.literal('')]).optional(),
  }),
  'automation.requirementTestDate': z.strictObject({ ...objectRef, expectedTestDate: z.union([z.iso.date(), z.literal('')]) }),
  'automation.requirementComment': commands['requirement.comment'],
  'automation.requirementAccept': z.strictObject({ ...objectRef, evidence: z.string().trim().max(8000).optional() }),
  'automation.requirementReopenAccept': z.strictObject({ ...objectRef, reason: note }),
  'automation.taskFeedback': z.strictObject({
    ...objectRef,
    build: proof.build,
    criterion: note,
    reason: note,
    path: note,
    device: note,
    region: remarks,
    code: proof.build.optional(),
    round: revision.optional(),
  }),
}
export const STATELESS_AGENT_CAPABILITIES: Record<string, readonly Capability[]> = {
  'automation.reportBug': ['report'],
  'automation.proposalCreate': ['propose'],
  'automation.proposalImport': ['propose'],
  'automation.requirementCreate': ['request'],
  'automation.requirementEdit': ['request'],
  'automation.requirementSchedule': ['schedule'],
  'automation.requirementTestDate': ['schedule'],
  'automation.requirementComment': ['request', 'schedule', 'accept'],
  'automation.requirementAccept': ['accept'],
  'automation.requirementReopenAccept': ['accept'],
  'automation.taskFeedback': ['accept'],
}
