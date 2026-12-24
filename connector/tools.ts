import { z } from 'zod'
import { actions, agentCommands, commands, id, kinds, objectRef, operationId, runRef, type Command } from '../server/automation/contract.ts'
import { ApiError, type Api, type Json } from './api.ts'

const target = { kind:z.enum(kinds), id }
const notFound = () => { throw new ApiError(404,'NOT_FOUND','目标不在可见范围') }
function find(items: Json[], id: string): Json { return items.find(x => x.id === id) ?? notFound() }
export function currentDecision(d:Json) {
  return d.state==='已解决' && typeof d.answer==='string' && !!d.answer.trim() && !d.obsolete && !d.supersededBy
}
// An assigned worker can read a decision while a dependency still blocks the
// claim. Never acknowledge every search hit or another worker's inbox.
function assignedDecisions(d:Json, name:string, actions:string[]) {
  const owned=d.queue.filter((q:Json)=>q.owner===name && actions.includes(q.action) &&
    (q.action==='plan'||q.action==='develop') && q.mode==='auto' && !q.paused)
  return d.decisions.filter((row:Json)=>currentDecision(row) && !row.acknowledgedAt && owned.some((q:Json)=>{
    if ((q.req ?? q.id)!==row.req) return false
    return (!row.tasks?.length && !row.task) || row.tasks?.includes(q.id) || row.task===q.id
  }))
}
export function itemContext(d: Json, kind: string, id: string) {
  const queued = d.queue.find((q:Json) => q.kind === kind && q.id === id)
  const req = kind === 'requirement'
    ? d.requirements.find((r:Json) => r.id === id)
    : kind === 'task'
      ? d.requirements.find((r:Json) => r.id === queued?.req || r.tasks?.some((t:Json) => t.id === id))
      : d.requirements.find((r:Json) => r.id === (queued?.req ?? d.bugs.find((b:Json) => b.id === id)?.req))
  const item = kind === 'requirement' ? req : kind === 'task' ? find(req?.tasks ?? [],id) :
    find(kind === 'bug' ? d.bugs : d.maintenance,id)
  if (!item) return notFound()
  const decisions = d.decisions.filter((x:Json) => x.req === req?.id &&
    (kind === 'requirement' || (!x.tasks?.length && !x.task) || x.tasks?.includes(id) || x.task === id))
  const last=d.handoffs.findLast((x:Json)=>x.workId===id&&x.kind===kind)
  const latest=d.runs.findLast((x:Json)=>x.workId===id&&x.kind===kind)
  const brief={current:item.state??item.stage,delivery:item.build??null,progress:latest?.progress||last?.summary||null,
    next:queued?.reason||latest?.next||last?.next||null,latestEvent:item.signals?.at(-1)?.event??null,
    decisions:decisions.filter(currentDecision).map((x:Json)=>({id:x.id,answer:x.answer})),
    waiting:(item.dependencies??[]).filter((t:Json)=>t.state!=='已完成').map((t:Json)=>t.id)}
  return {item, queue:queued ?? null,brief, ...(req && kind !== 'requirement' ? {requirement:{id:req.id,revision:req.revision,
    title:req.title,desc:req.desc,version:req.version,criteria:req.criteria,ends:req.ends}} : {}),
    ...(queued?.action==='develop' ? {skills:d.skills} : {}),
    decisions, handoffs:d.handoffs.filter((x:Json) => x.workId === id && x.kind===kind)}
}
function readableList(d: Json): Json[] {
  const rows: Json[] = []
  for (const r of d.requirements ?? []) {
    rows.push({ kind:'requirement', id:r.id, title:r.title, revision:r.revision, state:r.stage ?? r.state,
      version:r.version ?? '', end:'', owner:r.owner ?? '', claimable:false, reason:'仅查阅授权' })
    for (const t of r.tasks ?? []) {
      rows.push({ kind:'task', id:t.id, req:r.id, title:t.title, revision:t.revision, state:t.state,
        version:r.version ?? '', end:t.end ?? '', owner:t.owner ?? '', claimable:false, reason:'仅查阅授权' })
    }
  }
  for (const b of d.bugs ?? []) {
    const parent = d.requirements?.find((r:Json) => r.id === b.req)
    rows.push({ kind:'bug', id:b.id, ...(b.req ? {req:b.req} : {}), title:b.title, revision:b.revision, state:b.state,
      version:parent?.version ?? '', end:'', owner:b.owner ?? '', claimable:false, reason:'仅查阅授权' })
  }
  return rows
}
function list(d: Json, p: Json, hasExecution: boolean) {
  const source = !hasExecution && p.claimable !== true && p.action === undefined && !d.queue.length ? readableList(d) : d.queue
  const rows = source.filter((x:Json) => ['kind','version','state','action','claimable'].every(k => p[k] === undefined || x[k] === p[k]))
  const offset = p.cursor ?? 0
  const end = offset + (p.limit ?? 30)
  return {items:rows.slice(offset,end), total:rows.length, nextCursor:end < rows.length ? end : null,
    counts:Object.fromEntries(kinds.map(k => [k,rows.filter((x:Json) => x.kind === k).length]))}
}
type Tool = {description:string, schema:z.ZodObject, readOnly:boolean, call:(p:Json)=>unknown}
// Dynamic per-call registry. Both list and call refresh the live delegation.
export function registry(client: Api, snapshot: Json) {
  const {data:d,user,project,revision} = snapshot
  const capabilities: string[] = find(d.agents,user.id).capabilities
  const has = (...cs:string[]) => cs.some(c=>capabilities.includes(c))
  const tools = new Map<string,Tool>()
  function read(name:string, description:string, shape:z.ZodRawShape, call:Tool['call']) {
    tools.set(name,{description,schema:z.strictObject(shape),readOnly:true,call})
  }
  function write(name:string, description:string, shape:z.ZodRawShape, type:string, transform?:(p:Json)=>Json) {
    tools.set(name,{description:description + '。operationId 用唯一标识，超时重试须保持全部输入一致。',
      schema:z.strictObject({operationId,...shape}),readOnly:false,
      call:({operationId,...params})=>client.command(type,transform ? transform(params) : params,operationId)})
  }
  function execute(name:string, description:string, command:Command) {
    write(name,description,{...runRef,payload:commands[command]},'automation.execute',p=>({...p,command}))
  }
  read('get_project_context','读取项目、本人授权和策略。includeRuns=false 省略运行历史，decisionActions 可选读取本人所负责工作中尚未确认的决定。',
    {includeRuns:z.boolean().optional(),decisionActions:z.array(z.enum(actions)).max(actions.length).optional()},
    p=>({project,revision,agent:find(d.agents,user.id),policy:d.policies[0],versions:d.versions,
      ...(p.decisionActions ? {decisions:assignedDecisions(d,user.name,p.decisionActions)} : {}),
      ...(p.includeRuns===false ? {} : {runs:d.runs}),
      skills:d.skills.map(({id,name,version}:Json)=>({id,name,version}))}))
  read('list_tasks','按版本、类型、动作和状态列出工作。claimable 只筛选可领性，cursor 为结果偏移。',
    {kind:z.enum(kinds).optional(),action:z.enum(actions).optional(),version:id.optional(),state:id.optional(),
      claimable:z.boolean().optional(),cursor:z.int().nonnegative().optional(),limit:z.int().min(1).max(100).optional()},p=>list(d,p,has(...actions)))
  read('get_work','读取单项正文、交接记录、当前决定和可领条件。',target,p=>itemContext(d,p.kind,p.id))
  if (has('read','plan','develop','verify','fix')) {
    if(user.memory)read('search_project_history','按当前委托范围查找已排期需求、决策、交付与验证、关联提案、发布和复盘。obsolete 为 true 的决定已被替代。',
      {query:z.string().trim().max(256),req:id.optional(),limit:z.int().min(1).max(50).optional(),cursor:z.int().nonnegative().optional()},
      async p=>(await client.command('memory.search',p)).result)
    read('search_decisions','按编号、问题、理由或依据查找当前授权工作中的产品决定。obsolete 为 true 的结论已被取代。',
      {query:z.string().trim().max(256),limit:z.int().min(1).max(50).optional()},p=>{
        const items=d.decisions.filter((q:Json)=>[q.req,q.id,q.title,q.reason,q.answer,q.rationale,q.evidence,q.resolutionEvidence]
          .join(' ').toLowerCase().includes(p.query.toLowerCase()))
        return {total:items.length,items:items.slice(-(p.limit??20)).reverse()}
      })
    read('get_requirement','读取授权范围内的需求、验收条款和子任务。',{id},p=>itemContext(d,'requirement',p.id))
    read('get_dependencies','查看可见前置任务、证据和未满足条件。受限依赖仅返回数量。',{id},p=>{
      const {item,queue}=itemContext(d,'task',p.id)
      return {dependencies:item.dependencies ?? [], hidden:item.hiddenDependencies ?? 0, reason:queue?.reason ?? ''}
    })
  }
  if (has('plan','develop','verify','fix')) {
    write('ack_decision','确认已读取本人获准的有效决定。只用实际收到的决定编号和修订，不领取工作或上报开工',objectRef,
      'agent.ackDecision',p=>{
        const row=find(d.decisions,p.id)
        if (!currentDecision(row) || row.revision!==p.revision) throw new ApiError(409,'STALE_DECISION','请重新读取当前有效决定')
        return p
      })
  }
  if (has('read','fix','verify','report')) read('get_bug','查看复现条件和候选构建的修复、复测轮次。',{id},p=>itemContext(d,'bug',p.id))
  if (d.skills.length) read('get_skill','按本人当前授权读取技能指定版本。',{id,version:id},p=>{
    const s = find(d.skills,p.id)
    return s.version === p.version ? s : notFound()
  })
  read('get_operation_result','按当前受托身份查询原操作的结果。',{operationId},p=>client.operation(p.operationId))
  write('client_heartbeat','记录本客户端最近联系时间和运行方式',agentCommands['agent.heartbeat'].shape,'agent.heartbeat')
  if (has('report')) {
    const leaseMode = has('plan','develop','verify','fix')
    const shape = leaseMode
      ? { operationId, id:runRef.id.optional(), revision:runRef.revision.optional(), lease:runRef.lease.optional(), payload:commands['bug.create'] }
      : { operationId, payload:commands['bug.create'] }
    tools.set('report_bug',{
      description:(leaseMode
        ? '登记当前工作可复现的问题，按问题标识去重。持有运行租约时传 id、revision、lease 与 payload；未持有租约时可省略运行引用并传入含 req 或 task 的 payload'
        : '在授权范围内为已排期需求或任务登记可复现的问题，按问题标识去重') + '。operationId 用唯一标识，超时重试须保持全部输入一致。',
      schema:z.strictObject(shape),readOnly:false,
      call:({operationId:opId,id:runId,revision:runRev,lease,payload})=>{
        if (runId!==undefined || runRev!==undefined || lease!==undefined) {
          if (!runId || !runRev || !lease) throw new ApiError(400,'INVALID_INPUT','使用运行租约报告缺陷时请同时提供 id、revision 和 lease')
          return client.command('automation.execute',{id:runId,revision:runRev,lease,command:'bug.create',payload},opId)
        }
        return client.command('automation.reportBug',payload,opId)
      },
    })
  }
  if (!has(...actions)) return tools
  read('get_execution_context','按运行 id、lease 和 workId 读取当前执行上下文。传入原 snapshotId 可检查 stale。只有 contentId 未变且运行修订已核对时才可自动沿用原工作。',
    agentCommands['automation.context'].shape,async p=>(await client.command('automation.context',p)).result)
  const lifecycle = [
    ['claim_task','按原编号及修订领取，保存 run 和 lease。本人已收到技术协助时可传 resumeReason 说明结果并重新领取','automation.claim'],
    ['renew_execution','续期并返回新运行修订，心跳不代表进展','automation.renew'],
    ['report_progress','回写本轮进展、风险和下一步。可附单轮累计实际费用 cost 与 costUnit，保持同单位且累计不减。达到费用上限会返回已暂停，请立即停止作业并等待核对','automation.progress'],
    ['write_handoff','保存可交接的工作摘要，不传对话原文和凭据','automation.handoff'],
    ['release_execution','确认外部已停止并主动交还执行权','automation.release'],
    ['report_failure','确认作业已停止，登记失败和可重试性','automation.fail'],
  ] as const
  for (const [name,description,type] of lifecycle) write(name,description,agentCommands[type].shape,type)
  if (d.policies[0]?.mode === 'auto') write('claim_next','原子领取下一项就绪工作，无活返回 null',agentCommands['automation.next'].shape,'automation.next')
  if (has('plan')) execute('plan_requirement','按父修订批量拆分，expectedTestDate 可填写整条需求预计提测日 YYYY-MM-DD，dependsOn 引用本次计划内唯一的 key','plan')
  if (has('develop')) {
    write('sync_activity','按当前执行权同步同一任务的提交、PR、CI、构建或发布事实，不代交付和签收',agentCommands['automation.signal'].shape,'automation.signal')
    write('report_delivery','本轮开发结束后一次性回报事实。使用最新运行 revision、实际开发所依据的 workRevision 和 snapshotId。未测请留空或标 unknown，测试失败或缺少 code、build、evidence 时记录异常并结束本轮，不生成交付',
      agentCommands['automation.report'].shape,'automation.report')
    if (d.skills.length) execute('record_skill_use','登记当前开发任务中实际使用的已授权技能版本。只记录事实并保留执行权','skill.use')
    execute('submit_delivery','按任务修订提交变更、自测证据、候选构建和预览','task.deliver')
    execute('request_assistance','保留归属，helper 填有协作权限的真人项目成员姓名','task.assist')
  }
  if (has('plan','develop')) execute('request_decision','请求产品负责人裁决，暂停当前工作','decision.create')
  if (has('plan','develop','verify','fix')) execute('comment_requirement','向关联需求追加讨论','requirement.comment')
  if (has('fix')) execute('submit_fix','提交修复轮次、构建和证据','bug.fix')
  if (has('verify')) {
    execute('transition_work','将待联调子任务送入独立测试阶段','task.integrate')
    execute('submit_verification','绑定任务当前构建和轮次独立通过或退回','task.verify')
    execute('submit_retest','绑定缺陷修复构建和轮次独立复测','bug.retest')
  }
  if (has('maintain')) execute('complete_maintenance','按维护项修订提交维护证据','maintenance.complete')
  return tools
}
// Hot-path tools that the server validates directly per transaction without
// needing a prior full project snapshot fetch.
const directTools: Record<string, { always?: boolean, schema: z.ZodObject, call: (client: Api, args: Json) => unknown }> = {
  get_operation_result: {
    always: true,
    schema: z.strictObject({ operationId }),
    call: (client, args) => client.operation(args.operationId),
  },
  client_heartbeat: {
    always: true,
    schema: z.strictObject({ operationId, ...agentCommands['agent.heartbeat'].shape }),
    call: (client, { operationId: opId, ...rest }) => client.command('agent.heartbeat', rest, opId),
  },
  get_execution_context: {
    schema: z.strictObject(agentCommands['automation.context'].shape),
    call: async (client, args) => (await client.command('automation.context', args)).result,
  },
  renew_execution: {
    schema: z.strictObject({ operationId, ...runRef }),
    call: (client, { operationId: opId, ...rest }) => client.command('automation.renew', rest, opId),
  },
  report_progress: {
    schema: z.strictObject({ operationId, ...agentCommands['automation.progress'].shape }),
    call: (client, { operationId: opId, ...rest }) => client.command('automation.progress', rest, opId),
  },
}
export async function listTools(client: Api, onTools?: (signature: string) => void) {
  const tools = registry(client,await client.snapshot())
  onTools?.([...tools.keys()].sort().join(','))
  return [...tools.entries()].map(([name,t]) => {
    const schema = z.toJSONSchema(t.schema,{target:'draft-7'})
    delete schema.$schema
    // The server enforces this pair on the same command used by all clients.
    if (name==='report_progress') schema.dependencies={cost:['costUnit'],costUnit:['cost']}
    return {name,description:t.description,inputSchema:{...schema,type:'object' as const},
      annotations:{readOnlyHint:t.readOnly,destructiveHint:false,idempotentHint:true,openWorldHint:false}}
  })
}
export async function callTool(client: Api, name:string, input:unknown, onTools?: (signature: string) => void) {
  const direct = Object.hasOwn(directTools, name) ? directTools[name] : undefined
  if (direct) {
    const args = direct.schema.safeParse(input)
    if (args.success) return direct.call(client, args.data)
    if (direct.always) throw new ApiError(400,'INVALID_INPUT','请核对输入字段 ' + args.error.issues[0].path.join('.'))
  }
  const tools = registry(client,await client.snapshot())
  onTools?.([...tools.keys()].sort().join(','))
  const tool = tools.get(name)
  if (!tool) throw new ApiError(403,'FORBIDDEN','工具不可用')
  const args = tool.schema.safeParse(input)
  if (!args.success) throw new ApiError(400,'INVALID_INPUT','请核对输入字段 ' + args.error.issues[0].path.join('.'))
  return tool.call(args.data)
}
