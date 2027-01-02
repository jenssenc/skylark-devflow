// Shared by the synchronous command handler and MCP/CLI input schemas. No server imports.
import { z } from 'zod'
export const WORKFLOW_PROTOCOL='awf/1' as const
// Additive profile fields require explicit support even on the same protocol.
export const PROFILE_FEATURES={hostedProfile:true,assistAction:true,previewRestore:true,runnerPreflight:true,inspectAllocation:true,emptyClaimReceipt:true,projectBrief:true} as const
export {runnerBlocks,type RunnerBlock} from '../../src/extra/runner-status.ts'
// Intake can check stored text. Parsed office and PDF output is counted by the Worker.
export const MATERIAL_LIMITS={files:64,images:8,imageBytes:4_000_000,totalBytes:8_000_000,textBytes:128_000,totalTextBytes:1_500_000} as const
const materialHash=z.string().regex(/^[0-9a-f]{64}$/)
export const materialReceipt=z.strictObject({
  contentId:materialHash,
  files:z.array(z.strictObject({id:z.uuid(),kind:z.enum(['attachment','bugMedia']),sha256:materialHash})).min(1).max(MATERIAL_LIMITS.files),
})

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
// Product acceptance uses its own authorization and receipt, never an execution lease.
export const dispatchActions = [...actions,'accept'] as const
export const kinds = ['requirement', 'task', 'bug', 'maintenance'] as const
export const templateKinds=['requirement','bug','incident','maintenance'] as const
export type TemplateKind=typeof templateKinds[number]
export type Action = typeof actions[number]
export type Kind = typeof kinds[number]
export const id = z.string().trim().min(1).max(128)
export const briefQuery=z.strictObject({kind:z.enum(kinds).optional(),id:id.optional(),riskOffset:z.int().nonnegative().optional()})
  .refine(p=>!!p.kind===!!p.id,{path:['id']})
// The query string encodes the offset as text. Keep kind/id paired in both transports.
export const briefHttpQuery=z.strictObject({...briefQuery.shape,
  riskOffset:z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).optional()}).pipe(briefQuery)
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
// A Git object name is still the same commit in upper case. Preserve the
// build identifier exactly as submitted for all other comparisons.
export function distinctBuild(code:unknown,build:unknown){
  return typeof code==='string'&&typeof build==='string'&&!!build.trim()&&build.trim().toLowerCase()!==code.toLowerCase()
}
const meterUnit=z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F-\u009F]+$/)
export const executionProfile = z.strictObject({
  worker:alias,repository:alias,environment:alias,base:commitId,ends:labels,
  hosted:z.strictObject({project:z.uuid(),provider:alias,target:id,expiresAt:z.iso.datetime({offset:true})}).optional(),
  assistAction:z.enum(['develop','plan']).optional(),
  previewRestore:z.literal(true).optional(),
  waitDraft:z.literal(true).optional(),
  documents:z.array(z.enum(['pdf','doc','docx','xlsx','pptx'])).max(5).optional(),
  routine:z.strictObject({ruleId:id,repair:z.boolean()}).optional(),
  client:alias.optional(),clientVersion:z.string().regex(/^[a-zA-Z0-9_.+-]{1,64}$/).optional(),
  costUnit:meterUnit.optional(),
  browser:z.boolean(), metered:z.boolean().optional(), steps:z.array(z.enum(['plan','develop','assist','fix','verify','integrate','review','maintain'])).min(1).max(8),
})
export type ExecutionProfile=z.infer<typeof executionProfile>
// A local action filter can narrow a successful preflight. Publish and claim
// with the same steps, without changing the machine's full recovery profile.
export function pickupProfile<T extends {steps:readonly string[],assistAction?:'develop'|'plan'}>(profile:T,requested:readonly string[]):T|undefined{
  const help=(['develop','plan'] as const).filter(a=>requested.includes(a)&&(!profile.assistAction||profile.assistAction===a))
  const steps=profile.steps.filter(step=>{
    if(step==='assist')return !!help.length
    const action=step==='integrate'?'plan':step==='review'?'verify':step
    return actions.some(a=>a===action&&requested.includes(a))
  })
  if(!steps.length)return
  return {...profile,steps,...(steps.includes('assist')&&help.length===1&&{assistAction:help[0]})}
}
export const autonomousOrder = z.strictObject({repository:alias,environment:alias,browser:z.boolean(),
  source:z.strictObject({provider:alias,base:commitId,target:id,requiredChecks:z.array(id).min(1).max(64),production:alias.optional()}).optional(),
  budget:z.strictObject({limit:z.number().positive(),unit:z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F-\u009F]+$/)}).optional()})
export const runRef = { id, revision, lease: id }
export const objectRef = { id, revision }
// A push is a hint for one exact revision, never a lease or an authority.
export const dispatchTarget=z.strictObject({...objectRef,kind:z.enum(kinds),action:z.enum(actions)})
export const dispatchNotice=z.union([dispatchTarget,z.strictObject({...objectRef,kind:z.literal('requirement'),action:z.literal('accept')})])
export const dispatchRequest=z.strictObject({actions:z.array(z.enum(dispatchActions)).min(1).max(dispatchActions.length),
  afterParallelDelivery:z.literal(true).optional(),
  ends:labels.min(1).optional(),profile:executionProfile.optional(),instance:z.uuid().optional(),...scope,
  timeoutSeconds:z.int().min(1).max(900).optional()})
export type DispatchRequest=z.infer<typeof dispatchRequest>
export type DispatchTarget=z.infer<typeof dispatchTarget>
const proof = { build: z.string().trim().min(1).max(256), round: revision, pass: z.boolean() }
const repairProof=z.strictObject({code:commitId,build:proof.build,evidence:note})
const routineResult=z.strictObject({ruleId:id,occurrence:revision,check:z.enum(['passed','failed']),checkEvidence:note,
  repair:repairProof.optional(),regression:repairProof.extend({pass:z.literal(true)}).optional()})
const basis = z.strictObject({criterion:note,api:remarks,schema:remarks,environment:remarks})
const amount = z.number().nonnegative()
// JSON Schema consumers also validate this pattern without JS unicode flags.
const unit = z.string().trim().min(1).max(32).regex(/^[^\u0000-\u001F\u007F-\u009F]+$/)
export const reportedCost = { cost:amount.optional(), costUnit:unit.optional() }
const orderLimits=z.strictObject({
  totalMinutes:z.int().min(1).max(525600).optional(),maxConcurrent:z.int().min(1).max(128).optional(),
  maxFailures:z.int().min(0).max(1000).optional(),maxRework:z.int().min(0).max(1000).optional(),
  sameFailure:z.int().min(1).max(1000).optional(),stallMinutes:z.int().min(1).max(1440).optional(),
  exclusive:labels.optional(),
})
export const policySchema = z.strictObject({
  id: z.literal('default'), revision: z.int().nonnegative(), mode: z.enum(['manual', 'mixed', 'auto']),
  paused: z.boolean().optional(), leaseSeconds: z.int().min(5).max(3600).optional(),
  maxMinutes: z.int().min(1).max(1440).optional(), maxConcurrent: z.int().min(1).max(128).optional(),
  maxRetries: z.int().min(0).max(20).optional(), versions: labels.optional(), ends: labels.optional(),
  maxCost: amount.nullable().optional(), costUnit: z.union([unit,z.literal('')]).optional(),
  capabilities: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length).optional(),
  orderLimits:orderLimits.nullable().optional(),
})
export type Policy = Required<Omit<z.infer<typeof policySchema>,'orderLimits'>>&{orderLimits?:z.infer<typeof orderLimits>|null}
export const defaults: Policy = {
  id: 'default', revision: 0, mode: 'manual', paused: false, leaseSeconds: 120, maxMinutes: 60,
  maxConcurrent: 4, maxRetries: 2, maxCost:null, costUnit:'', versions: [], ends: [], capabilities: [...CAPABILITIES],
}
const task = z.strictObject({
  key: id, title: id, end: id, desc: remarks, criteria: z.array(note).max(32).optional(),
  dependsOn: labels.optional(), resources: labels.optional(),
})
export const discussionMentions = z.array(z.strictObject({id,start:z.int().nonnegative(),end:z.int().positive()})).max(32)
export const decisionReceiptCapabilities = ['plan','develop','fix','verify'] as const
export const discussionCapabilities = [...decisionReceiptCapabilities,'request','schedule','accept'] as const
const waitDigest=z.string().regex(/^[0-9a-f]{64}$/).optional()
export const commands = {
  plan: z.strictObject({ revision, expectedTestDate: z.iso.date().optional(), tasks: z.array(task).max(50), evidence:note.optional(),
    adjustment:z.strictObject({id,supportTask:id.optional(),decline:z.literal(true).optional(),
      reorder:z.array(z.strictObject({...objectRef,dependsOn:labels})).max(50).optional()}).optional() }),
  'task.deliver': z.strictObject({ ...objectRef, code: proof.build, evidence: note, build: proof.build.optional(),
    preview: remarks, expiresAt: z.iso.datetime({offset:true}).optional(), environment: remarks, path: remarks, device: remarks, risk: remarks, repo: remarks,
    api:remarks, schema:remarks, basis:z.array(basis).max(64).optional(), criteria: z.array(note).max(32).optional() }),
  'workflow.integrate': z.strictObject({...objectRef, manifest:commitId, code:commitId, build:proof.build,artifactDigest:z.string().regex(/^[0-9a-f]{64}$/).optional(),
    preview:z.url().max(1024), evidence:note, expiresAt:z.iso.datetime({offset:true}), risk:remarks,restoreFrom:z.uuid().optional()}),
  'workflow.review': z.strictObject({...objectRef, manifest:commitId,code:commitId,build:proof.build,providerStamp:z.string().regex(/^[0-9a-f]{64}$/).optional(),
    checks:z.array(z.strictObject({id,pass:z.boolean(),evidence:note})).min(1).max(32), returnTo:id.optional()}),
  'task.resume': z.strictObject({...objectRef,reason:note,declined:z.boolean().optional()}),
  'task.assist': z.strictObject({ ...objectRef, waitDigest, helper: id, reason: note,kind:z.enum(['consult','change','conflict']).optional(),supportTask:id.optional(),
    newTask:z.strictObject({title:id,end:id,criteria:z.array(note).min(1).max(32)}).optional() }),
  'skill.use': z.strictObject({skill:id,version:id,permission:z.string().trim().min(1).max(120).optional(),
    cost:z.number().nonnegative().optional(),costUnit:z.string().trim().min(1).max(32).optional()}),
  'task.integrate': z.strictObject({ ...objectRef, evidence: note.optional() }),
  'task.verify': z.strictObject({ ...objectRef, ...proof, evidence: note, code: proof.build.optional(), criteria: z.array(note).max(64).optional(),
    defect:z.strictObject({title:id,desc:note,expect:note}).optional() }),
  'decision.create': z.strictObject({ req: id, revision, waitDigest, task: id.optional(), title: id,
    options: z.array(id).max(12).optional(), reason: remarks, against: remarks, evidence: remarks, dueAt: id.optional() }),
  'requirement.comment': z.strictObject({ ...objectRef, body: note, mentions: discussionMentions.optional(),
    notify:z.array(z.uuid()).min(1).max(32).optional() }),
  'bug.create': z.strictObject({ req: id.optional(), task: id.optional(), title: id, desc: note,
    expect: note, key: id.optional(), build: id.optional(), evidence: note.optional(), priority: z.enum(['高','中','低']).optional(), block: z.boolean().optional(),
    mediaIds: z.array(z.uuid()).max(10).optional() }),
  'bug.fix': z.strictObject({ ...objectRef, fix: note, code: id, build: id, evidence: note, mediaIds: z.array(z.uuid()).max(10).optional() }),
  'bug.retest': z.strictObject({ ...objectRef, ...proof, verdict: note, mediaIds: z.array(z.uuid()).max(10).optional() }),
  'maintenance.complete': z.strictObject({ ...objectRef, evidence: note, routine:routineResult.optional() }),
  'maintenance.investigate':z.strictObject({...objectRef,evidence:note,next:note,repairBasis:note.optional()}),
  'workflow.improve':z.strictObject({id:z.uuid(),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),kind:z.enum(['knowledge','skill','case']),suggestion:note,evidence:id}),
}
export type Command = keyof typeof commands
const managerTarget = { ...objectRef, reason: note, checked: z.literal(true), summary: remarks, next: remarks,
  risk: remarks, evidence: note.optional() }
const maintenance = z.strictObject({ source: id, key: id, title: id, desc: remarks,
  dueAt: z.iso.datetime({offset:true}).optional(), version: z.string().trim().max(128).optional(),
  end: z.string().trim().max(128).optional() })
const itemPolicy = policySchema.pick({mode:true,paused:true,maxMinutes:true,leaseSeconds:true,maxRetries:true,
  capabilities:true}).partial().extend({kind:z.enum(kinds),id,revision:policySchema.shape.revision,agentIds:labels.optional(),
    inherit:z.array(z.enum(['expiresAt','environments','maxCost'])).min(1).max(3).optional(),
    expiresAt:z.iso.datetime({offset:true}).optional(),environments:z.array(alias).min(1).max(32).optional(),
    maxCost:amount.optional(),costUnit:meterUnit.optional(),humanAcceptance:z.boolean().optional(),pauseDelivery:z.boolean().optional()})
export const incidentChannel=z.enum(['monitor','feedback','ticket'])
export const management = {
  'automation.selectTemplate':z.strictObject({kind:z.enum(templateKinds),version:z.int().positive(),revision:z.int().nonnegative(),assessment:z.string().regex(/^[0-9a-f]{64}$/)}),
  'automation.orderBudget':z.strictObject({...objectRef,prior:amount,unit:meterUnit,limit:z.number().positive(),reason:note}),
  'automation.repairRoute':z.strictObject({...objectRef,routeRevision:z.int().nonnegative(),
    approval:z.strictObject({source:id,release:id,key:operationId,channel:incidentChannel.optional(),agentId:z.uuid(),criterion:note,expiresAt:z.iso.datetime({offset:true})}).nullable()}),
  'automation.incidentRepair':z.strictObject({...objectRef,eventId:operationId,reason:note,
    target:z.discriminatedUnion('kind',[
      z.strictObject({kind:z.literal('bug'),...objectRef}),
      z.strictObject({kind:z.literal('requirement'),...objectRef,desc:note,expect:note,evidence:note}),
    ])}),
  'automation.ackAttention':z.strictObject({...objectRef,key:z.string().regex(/^[a-f0-9]{64}$/)}),
  'automation.observe':z.strictObject({...objectRef,key:operationId,kind:z.enum(['relay','noRelay','regression','noRegression']),
    severity:z.enum(['高','中','低']).optional(),evidence:note}),
  'automation.invite':z.strictObject({...objectRef,kind:z.enum(['requirement','task','bug']),action:z.enum(actions),agentId:z.uuid(),expiresAt:z.iso.datetime({offset:true})}),
  'automation.policy': policySchema,
  'automation.itemPolicy': itemPolicy,
  'automation.maintenance': maintenance,
  'automation.maintenanceRule': maintenance.extend({intervalMinutes:z.int().min(1).max(525600),
    routine:z.strictObject({repository:alias,environment:alias,base:commitId,repair:z.boolean(),agentId:z.uuid()}).optional()}),
  'automation.ruleStatus': z.strictObject({...objectRef,enabled:z.boolean()}),
  'automation.pause': z.strictObject({ ...objectRef, reason: note }),
  'automation.takeover': z.strictObject(managerTarget),
  'automation.requeue': z.strictObject({...managerTarget,carryDraft:commitId.optional()}),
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
  'automation.productQueue':z.strictObject({offset:z.int().nonnegative().optional()}),
  'automation.template':z.strictObject({kind:z.enum(templateKinds),version:z.int().positive().optional(),runId:z.uuid().optional()}),
  'automation.deliveryCandidate':z.strictObject({runId:z.uuid()}),
  'automation.rolloutQueue':z.strictObject({provider:alias,repository:alias,target:id,environment:alias,offset:z.int().nonnegative().optional()}),
  'automation.rolloutCandidate':z.strictObject({runId:z.uuid()}),
  'automation.reserveRollout':z.strictObject({runId:z.uuid(),manifest:z.string().regex(/^[a-f0-9]{64}$/),approvalId:z.uuid(),
    action:z.enum(['merge','release','rollback']),requestDigest:z.string().regex(/^[a-f0-9]{64}$/)}),
  'automation.reserveDelivery':z.strictObject({runId:z.uuid(),manifest:z.string().regex(/^[a-f0-9]{64}$/),
    action:z.enum(['pr','build','deployment']),requestDigest:z.string().regex(/^[a-f0-9]{64}$/)}),
  'automation.preview':z.strictObject({command:id,payload:z.record(z.string(),z.unknown())}),
  'automation.decline':z.strictObject({...objectRef,kind:z.enum(['requirement','task','bug']),invitation:z.uuid(),reason:note}),
  'automation.signal':z.strictObject({...runRef,workRevision:revision,event:signal}),
  'automation.inspect':z.strictObject({profile:executionProfile,workspace:scope.workspace.unwrap(),resources:scope.resources,instance:z.uuid().optional(),
    actions:z.array(z.enum(actions)).min(1).max(actions.length),cursor:z.int().nonnegative().optional()}),
  'automation.context': z.strictObject({ id, lease:id, workId:id, snapshotId:id.optional() }),
  'automation.report': z.strictObject({ ...runRef, workId:id, workRevision:revision, snapshotId:id,
    code:proof.build.optional(), build:proof.build.optional(), evidence:note.optional(), environment:remarks,
    api:remarks,schema:remarks,basis:z.array(basis).max(64).optional(),
    tests:z.strictObject({status:z.enum(['passed','failed','unknown']),summary:remarks}).optional(),
    progress:note.optional(),next:remarks,risk:remarks }),
  'agent.ackMention': z.strictObject({id,comment:z.uuid()}),
  'agent.replyMention': z.strictObject({...objectRef,comment:z.uuid(),body:note}),
  'agent.discussionTargets': z.strictObject({id,run:z.strictObject(runRef).optional(),name:id.optional(),withRoles:z.boolean().optional()}),
  'agent.heartbeat': z.strictObject({ mode: z.enum(['interactive','scheduled','daemon']) }),
  'automation.claim': z.strictObject({ ...objectRef, kind: z.enum(kinds), action: z.enum(actions).optional(),
    resumeReason:note.optional(), profile:executionProfile.optional(), instance:z.uuid().optional(), ...scope }),
  'automation.next': z.strictObject({ actions: z.array(z.enum(actions)).min(1).max(actions.length).optional(), profile:executionProfile.optional(), instance:z.uuid().optional(),
    keepEmptyReceipt:z.literal(true).optional(), dispatch:dispatchTarget.optional(), ends:dispatchRequest.shape.ends, ...scope }),
  'automation.renew': z.strictObject({...runRef,dispatchHeartbeat:z.strictObject({
    dispatch:dispatchTarget,expiresAt:z.iso.datetime({offset:true}),until:z.iso.datetime({offset:true}),
  }).optional()}),
  'automation.progress': z.strictObject({ ...runRef, progress: note, next: remarks, risk: remarks, activeMs:z.int().nonnegative().optional(),
    costFinal:z.literal(true).optional(),costEvidence:id.optional(),materialReceipt:materialReceipt.optional(),verificationBlock:id.optional(),...reportedCost }),
  'automation.settleCost':z.strictObject({id:z.uuid(),round:z.int().positive(),cost:amount,costUnit:meterUnit,evidence:id}),
  'automation.handoff': z.strictObject({ ...runRef, summary: note, next: note, risk: remarks, evidence: note.optional() }),
  'automation.release': z.strictObject({ ...runRef, reason: note, verificationBlock:id.optional() }),
  'automation.fail': z.strictObject({ ...runRef, reason: note, retryable: z.boolean().optional(), category:z.enum(['compile','test','conflict','environment','approval','interrupted','coverage']).optional(),
    unreadMaterials:z.strictObject({contentId:materialHash,position:z.int().positive().optional(),notStarted:z.literal(true),effects:z.literal('none')}).optional(),
    transient:z.strictObject({cause:z.enum(['rate_limit','network','capacity']),stopped:z.literal(true),effects:z.literal('none'),
      evidence:z.string().trim().max(256).regex(/^awf:[a-f0-9-]{36}:[1-9][0-9]*:[a-f0-9]{64}$/),delaySeconds:z.int().min(1).max(3600).optional()}).optional(),
    draft:commitId.optional(),rework:z.strictObject({manifest:commitId,task:id}).optional() }),
  'automation.execute': z.strictObject({ ...runRef, command: z.enum(Object.keys(commands) as Command[]), payload: z.record(z.string(),z.unknown()),
    verificationBlock:id.optional() }),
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
    productKey:z.string().min(1).max(1024).optional(),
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
    productKey:z.string().min(1).max(1024).optional(),
    version: id,
    owner: z.string().trim().max(128).optional(),
    urgent: z.boolean().optional(),
    expectedTestDate: z.union([z.iso.date(), z.literal('')]).optional(),
  }),
  'automation.requirementTestDate': z.strictObject({ ...objectRef, expectedTestDate: z.union([z.iso.date(), z.literal('')]) }),
  'automation.requirementComment': commands['requirement.comment'],
  'automation.requirementAccept': z.strictObject({ ...objectRef, dispatched:z.literal(true).optional(), evidence: z.string().trim().max(8000).optional() }),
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
