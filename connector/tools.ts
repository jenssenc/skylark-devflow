import { z } from 'zod'
import { actions, agentCommands, commands, decisionReceiptCapabilities, discussionCapabilities, id, invalidField, knowledgeQuery, objectRef, operationId, runRef, WORKFLOW_PROTOCOL, type Command } from '../server/automation/contract.ts'
import { ApiError, checkPickupFeatures, inboxSnapshot, type Api, type Json } from './api.ts'
import { pollingQuestion } from '../server/base-skills.ts'
import { assignedDecisions, currentDecision, taskFilters, taskPage, watchScopes, workDetail, workQuery } from '../server/automation/task-list.ts'
export { currentDecision, watchList, watchScopes } from '../server/automation/task-list.ts'

const target = workQuery.shape
const sentResult=z.object({item:z.object(objectRef),mentionReceipt:z.object({comment:z.uuid(),
  states:z.array(z.enum(['pending','read','acknowledged','replied'])).min(1).max(32)})})
const notFound = () => { throw new ApiError(404,'NOT_FOUND','目标不在可见范围') }
function find(items: Json[], id: string): Json { return items.find(x => x.id === id) ?? notFound() }
export function itemContext(data: Json, kind: string, id: string) {
  const result=Object.hasOwn(data,'detail') ? data.detail : workDetail(data,kind,id)
  return result ?? notFound()
}
export function watchQuestion(scopes:string[],minutes=5,includeMentions=true) {
  const labels:string[]=scopes.map(k=>k==='requirement'?'新需求':k==='task'?'待领取子任务':'新 Bug')
  if(includeMentions)labels.push('讨论点名提醒')
  return pollingQuestion(labels.join('、'),minutes)
}
type Tool = {description:string, schema:z.ZodObject, readOnly:boolean, call:(p:Json)=>unknown}
// Dynamic per-call registry. Both list and call refresh the live delegation.
export function registry(client: Api, snapshot: Json, inactive?:Map<string,Command>) {
  const {data:d,user,project,revision} = snapshot
  const agent = find(d.agents,user.id)
  const capabilities: string[] = agent.capabilities
  const knowledge = knowledgeQuery.shape.phase.options.filter(phase=>Array.isArray(user.knowledge) && user.knowledge.includes(phase))
  const has = (...cs:string[]) => cs.some(c=>capabilities.includes(c))
  const scopes = watchScopes(capabilities)
  const policy=d.policies[0]
  const steps:string[]=policy?.steps??[]
  const compatible=policy?.protocol===WORKFLOW_PROTOCOL
  const mismatch=policy?.protocol!==undefined&&!compatible
  const polling = has('plan','develop','fix') && !policy?.paused && !mismatch ? {
    requiresConfirmation:true, defaultEnabled:false, intervalMinutes:5, scopes,
    question:watchQuestion(scopes),
    tool:'list_tasks', arguments:{watch:true,limit:100},
  } : undefined
  const tools = new Map<string,Tool>()
  // Use this request's tool snapshot. Only transitional servers with no
  // inline feature flags need another read. Receipts never use this gate.
  async function checkProfile(profile:Json){
    if(policy?.protocol&&!policy.features){
      const info=await client.contract()
      if(info.project!==project.id||info.principal!==user.id||info.protocol!==policy.protocol)
        throw new ApiError(409,'WORKFLOW_PROTOCOL','请核对当前项目、执行身份和协议版本')
      checkPickupFeatures(profile,info)
    }else checkPickupFeatures(profile,policy)
  }
  function read(name:string, description:string, shape:z.ZodRawShape, call:Tool['call']) {
    tools.set(name,{description,schema:z.strictObject(shape),readOnly:true,call})
  }
  function write(name:string, description:string, shape:z.ZodRawShape, type:string, transform?:(p:Json)=>Json) {
    tools.set(name,{description:description + '。operationId 用唯一标识，超时重试须保持全部输入一致。',
      schema:z.strictObject({operationId,...shape}),readOnly:false,
      call:async({operationId,...params})=>{
        if((type==='automation.claim'||type==='automation.next')&&(params.profile?.hosted||params.profile?.assistAction))await checkProfile(params.profile)
        return client.command(type,transform ? transform(params) : params,operationId)
      }})
  }
  function execute(name:string, description:string, command:Command, live=true) {
    if(!live){inactive?.set(name,command);return}
    const recovery=command==='task.verify'&&has('report')&&policy?.mode==='auto'
    write(name,description+(recovery?'。仅在 recoverRejection 可用且已核实原报障时，带 verificationBlock 续交同轮原驳回结论，不得附加 defect。':''),
      {...runRef,payload:commands[command],...(recovery&&{verificationBlock:id.optional()})},'automation.execute',p=>({...p,command}))
  }
  if(policy?.protocol!==undefined)read('get_workflow_contract','读取当前项目与本人接入协议、动作范围、回执格式、错误恢复及降级方式。',{},()=>client.contract())
  const enabled=policy?.mode==='auto'&&!policy.paused
  const autonomous=compatible&&enabled&&policy.workflow===true
  if(capabilities.length&&enabled&&compatible){
    read('get_workflow_template','查看受支持的模板版本、角色、前置、停止条件与缺口',agentCommands['automation.template'].shape,
      async p=>(await client.command('automation.template',p)).result)
    read('preview_workflow_action','只读预演一笔受托业务命令，领取改用 list_tasks 的 inspection。结果不能代替正式授权。'+
      (has('plan','maintain')?'契约支持 reservationPreview 时，预演 automation.reserveDelivery 或 automation.reserveRollout 须在 payload 内带拟用的 operationId。':''),agentCommands['automation.preview'].shape,
      async p=>(await client.command('automation.preview',p)).result)
    if(has('propose','request','schedule','accept'))read('list_product_work','发现可见产品待办。自动补缺或排期只用 available 行的 key 作为 productKey。其他行有 suggestion 时可用其操作号和 payload 补充 body 提交需求讨论，不代签或裁决。',agentCommands['automation.productQueue'].shape,
      async p=>(await client.command('automation.productQueue',p)).result)
  }
  if(capabilities.length&&autonomous){
    if(has(...actions))execute('suggest_improvement','按当前工作 improvementTopics 的编号与指纹提出用例、知识或 Skill 改进建议，不代编辑或发布','workflow.improve',steps.length>0)
    if(has(...actions))write('settle_execution_cost','按原运行号、轮次和相同单位补回已经结束但缺少最终实报的计量作业',agentCommands['automation.settleCost'].shape,'automation.settleCost')
    if(has('plan')){
      read('get_delivery_candidate','核对获准托管候选的当前交付动作、来源和原操作号',agentCommands['automation.deliveryCandidate'].shape,
        async p=>(await client.command('automation.deliveryCandidate',p)).result)
      write('reserve_delivery_action','为已登记执行端保留本候选的外部动作，原号回执只证明已保留，启动前须重新核权',agentCommands['automation.reserveDelivery'].shape,'automation.reserveDelivery')
    }
    if(has('maintain')){
      read('list_rollout_work','指定发布端只读查询已批准的单项动作。waiting 只允许核对原操作，执行前重查当前批准。',agentCommands['automation.rolloutQueue'].shape,
        async p=>(await client.command('automation.rolloutQueue',p)).result)
      read('get_rollout_candidate','登记的发布端核对本次批准、目标和未决操作',agentCommands['automation.rolloutCandidate'].shape,
        async p=>(await client.command('automation.rolloutCandidate',p)).result)
      write('reserve_rollout_action','按当前单项批准和门禁保留原操作号，合入、生产和回退逐次授权',agentCommands['automation.reserveRollout'].shape,'automation.reserveRollout')
    }
  }
  read('get_project_context','首次接入读项目、授权、策略、基础 Skill 和项目介绍 knowledgeIntro。按工作附带具体检查项。mentions 按 id 用 get_work 读点名。若有 polling 且尚未选择，主动询问开发人员是否开启轮询，未同意不开启。includeRuns=false 省略运行历史。',
    {includeRuns:z.boolean().optional(),includeBaseSkills:z.boolean().optional(),specialty:z.string().trim().min(1).max(100).optional(),decisionActions:z.array(z.enum(actions)).max(actions.length).optional()},
    p=>({project,revision,...(d.mentions&&{mentions:d.mentions}),agent:knowledge.length ? {...agent,knowledge} : agent,policy:d.policies[0],versions:d.versions,
      ...(knowledge.includes('intro') && d.knowledgeIntro && {knowledgeIntro:d.knowledgeIntro}),
      ...(p.includeBaseSkills===false ? {} : {baseSkills:d.baseSkills ?? [],...(polling && {polling})}),
      ...(p.specialty && {specialty:d.specialty?.slug===p.specialty ? d.specialty : notFound()}),
      ...(has('schedule') ? {members:d.members} : {}),
      ...(p.decisionActions ? {decisions:assignedDecisions(d,user.name,p.decisionActions)} : {}),
      ...(p.includeRuns===false ? {} : {runs:d.runs}),
      skills:d.skills.map(({id,name,version}:Json)=>({id,name,version}))}))
  read('get_operation_result','按当前受托身份查询原操作的结果。领取回执带 restricted 时只核对停止、费用和交回，不得启动作业或推断验证结论。',{operationId},p=>client.operation(p.operationId))
  // A legacy catalog has no protocol. A declared, incompatible protocol
  // permits discovery and receipt reconciliation only, never a new action.
  if(mismatch)return tools
  if (knowledge.length) read('get_project_knowledge',
    '查已发布的项目知识。intro 为项目介绍，live 为现行规则，可用 work 按工作项筛选。仅在明确的规划评审中请求 plan，禁止作为现行依据。q 按词搜索，id 精确定位，offset 从 0 起，每页最多 10 条。',
    {...knowledgeQuery.shape,phase:z.enum(knowledge)},async p=>{
      if (p.work && p.phase!=='live') throw new ApiError(400,'INVALID_INPUT','work 仅用于查询现行规则')
      return (await client.command('knowledge.read',p)).result
    })
  const inspectAllocation=policy?.features?.inspectAllocation===true
  const inspection=inspectAllocation?agentCommands['automation.inspect']:agentCommands['automation.inspect'].omit({resources:true,instance:true})
  read('list_tasks','按版本、类型、动作和状态列出工作。watch=true 只读检查公开或指给本人的需求、子任务与 Bug，含仅查阅项。mentions 单列收到的讨论或正文点名，不代表派工。按 nextCursor 翻页。单独传 inspection 可只读核对自主执行条件。'+
    (inspectAllocation&&has(...actions)?'可带本次领取的 instance 和 resources 核对执行实例及独占资源，不预留名额。':''),
    {...taskFilters.shape,...(compatible&&has(...actions)&&{inspection:inspection.optional()})},async params=>{
      if(params.inspection){
        if(Object.keys(params).length!==1)throw new ApiError(400,'INVALID_INPUT','执行端预检不可与列表筛选混用')
        if(params.inspection.profile.hosted||params.inspection.profile.assistAction)await checkProfile(params.inspection.profile)
        return client.command('automation.inspect',params.inspection).then(r=>r.result)
      }
      return snapshot.view==='tasks'?d.page:taskPage(d,params,capabilities,user.name)
    })
  read('get_work','读取单项正文、交接记录、当前决定和可领条件。baseSkills 是当前工作的通用步骤，skills 是匹配的授权补充。领取后以实际动作和最新上下文为准。查询本人发出的提醒时用 kind=requirement、需求 id 和 sentComment 消息编号，仅返回修订与按点名顺序去重的 mentionReceipt.states。',target,p=>{
    const detail=itemContext(d,p.kind,p.id)
    if(!p.sentComment)return detail
    // Never substitute a full work item when an older server ignores the filter.
    const receipt=sentResult.safeParse(detail)
    if(!receipt.success||receipt.data.mentionReceipt.comment!==p.sentComment||receipt.data.item.id!==p.id)notFound()
    return receipt.data
  })
  read('get_inbox','查看本人的未读点名、待签收决定和指派工作。可订阅 devflow://inbox 收取变化。用 kind（缺省为 requirement）和 id 调 get_work 阅读提醒。有 source 的正文或补充复现只用 ack_mention 签收。讨论可按权限回复。点名不授予执行权。',
    {},async()=>inboxSnapshot(snapshot.view==='inbox'?snapshot:await client.snapshot('inbox')))
  if (has('propose')) {
    read('list_proposals','按状态、期次、来源、优先级、标签或关键词列出项目提案。',
      {state:id.optional(),period:z.union([z.string().trim().max(80),z.int().nonnegative()]).optional(),
        source:id.optional(),priority:id.optional(),tag:id.optional(),query:z.string().trim().max(256).optional(),
        cursor:z.int().nonnegative().optional(),limit:z.int().min(1).max(100).optional()},
      p=>{
        const q=(p.query ?? '').toLowerCase()
        const periodStr=p.period===undefined ? undefined : String(p.period)
        const rows=(d.proposals ?? []).filter((row:Json)=>
          (p.state===undefined || row.state===p.state) &&
          (periodStr===undefined || String(row.period ?? '')===periodStr) &&
          (p.source===undefined || row.source===p.source) &&
          (p.priority===undefined || (row.priority || '待评估')===p.priority) &&
          (p.tag===undefined || row.tag===p.tag) &&
          (!q || [row.id,row.title,row.desc,row.author,row.tag,row.source,row.reason].join(' ').toLowerCase().includes(q)))
        const offset=p.cursor ?? 0
        const end=offset + (p.limit ?? 30)
        return {items:rows.slice(offset,end),total:rows.length,nextCursor:end < rows.length ? end : null}
      })
    read('get_proposal','读取单条提案详情、评审历史和复盘记录。',{id},p=>find(d.proposals ?? [],p.id))
  }
  if (has('request','schedule','accept')) {
    read('list_requirements','用 state 查需求池状态或已排期需求。stage 只筛选已排入版本的看板阶段，可结合版本和关键词。',
      {state:z.enum(['待评估','已排期','已否决']).optional(),stage:id.optional(),version:id.optional(),
        query:z.string().trim().max(256).optional(),cursor:z.int().nonnegative().optional(),limit:z.int().min(1).max(100).optional()},
      p=>{
        const q=(p.query ?? '').toLowerCase()
        const rows=(d.requirements ?? []).filter((r:Json)=>
          (p.state===undefined || r.state===p.state) &&
          (p.stage===undefined || (r.state==='已排期' && !!r.version && r.stage===p.stage)) &&
          (p.version===undefined || r.version===p.version) &&
          (!q || [r.id,r.title,r.desc,r.tag,r.owner,r.author,r.source].join(' ').toLowerCase().includes(q)))
        const offset=p.cursor ?? 0
        const end=offset + (p.limit ?? 30)
        return {
          items:rows.slice(offset,end).map((r:Json)=>({
            id:r.id,title:r.title,state:r.state,stage:r.stage,version:r.version ?? '',owner:r.owner ?? '',
            urgent:!!r.urgent,tag:r.tag ?? '',ends:r.ends ?? [],source:r.source ?? '',
            expectedTestDate:r.expectedTestDate ?? '',revision:r.revision,taskCount:(r.tasks ?? []).length,
            updated:r.updated,
          })),
          total:rows.length,nextCursor:end < rows.length ? end : null,
        }
      })
  }
  if (has('read','plan','develop','verify','fix','request','schedule','accept')) {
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
  if(has('read','report','plan','develop','verify','fix','request','schedule','accept')){
    write('ack_mention','确认读过本人收到的点名提醒。传需求或 Bug 的 id 和消息 comment，不领取或执行任务',agentCommands['agent.ackMention'].shape,'agent.ackMention')
  }
  if (has(...decisionReceiptCapabilities)&&!policy?.paused) {
    write('ack_decision','确认已读取本人获准的有效决定。只用实际收到的决定编号和修订，不领取工作或上报开工',objectRef,
      'agent.ackDecision',p=>{
        const row=find(d.decisions,p.id)
        if(row.canAcknowledge===false)notFound()
        if (!currentDecision(row) || row.revision!==p.revision) throw new ApiError(409,'STALE_DECISION','请重新读取当前有效决定')
        return p
      })
  }
  if (has('read','fix','verify','report','request','schedule','accept')) read('get_bug','查看复现条件和候选构建的修复、复测轮次。',{id},p=>itemContext(d,'bug',p.id))
  if (d.skills.length) read('get_skill','按本人当前授权读取技能指定版本。',{id,version:id},p=>{
    const s = find(d.skills,p.id)
    return s.version === p.version ? s : notFound()
  })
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
  if (has('propose')) {
    write('create_proposal','向项目提案池提交一条 AI 或团队提案，支持带 externalId 去重',agentCommands['automation.proposalCreate'].shape,'automation.proposalCreate')
    write('import_proposals','批量导入一期提案（1 至 300 条），可带 externalId 跨期去重',agentCommands['automation.proposalImport'].shape,'automation.proposalImport')
  }
  if (has('request')) {
    const canAlsoSchedule = has('schedule')
    write('create_requirement',canAlsoSchedule
      ? '新建需求；传入 version 直接排期至对应开放版本，留空则进入需求池待评估'
      : '向需求池提交一条待评估需求（如需直接排期或加急请额外授予「需求排期」能力）',
      agentCommands['automation.requirementCreate'].shape,'automation.requirementCreate')
    write('edit_requirement','编辑需求标题、说明、验收条款、涉及端与链接等字段。已排期需求须保留原条款，指定真人验收时由本人维护条款。受托自动补缺时带 productKey，只填当前缺少的说明、涉及端和条款。',agentCommands['automation.requirementEdit'].shape,'automation.requirementEdit')
  }
  if (has('schedule')) {
    write('schedule_requirement','将需求排期或改期至指定开放版本，可同时指定协调人、加急与预计提测日。受托自动排期时带 productKey，仅选待办给出的版本。',agentCommands['automation.requirementSchedule'].shape,'automation.requirementSchedule')
    write('set_requirement_test_date','设置或清空已排期需求的预计提测日（YYYY-MM-DD 或空字符串）',agentCommands['automation.requirementTestDate'].shape,'automation.requirementTestDate')
  }
  if (has('accept')) {
    write('accept_requirement','对所有子任务已完成独立验证且无阻塞缺陷和待决策的常规需求执行产品验收通过，自主需求由真人产品负责人签收',agentCommands['automation.requirementAccept'].shape,'automation.requirementAccept')
    write('reopen_acceptance','将已验收需求撤回至待测试并说明原因',agentCommands['automation.requirementReopenAccept'].shape,'automation.requirementReopenAccept')
    write('feedback_task','对已交付或已验证的常规子任务提交产品退回反馈，退回至待返工，自主需求由真人产品负责人反馈',agentCommands['automation.taskFeedback'].shape,'automation.taskFeedback')
  }
  if(has(...discussionCapabilities)){
    read('list_discussion_targets','用需求 id 查可以 @ 的相关成员和 Agent。执行中传 run={id,revision,lease}，产品授权可省略。可按 name 精确找其他项目内成员。只返回 id、name、kind。',
      agentCommands['agent.discussionTargets'].shape,async params=>(await client.command('agent.discussionTargets',params)).result)
    write('reply_mention','处理本人收到的未读点名。在原需求用 body 回复发件人并签收原消息，传需求 id、当前需求 revision 和消息 comment。无需领取。含 replyTo 时，仅 canReply 为 true 的真人追问可答复。其他回信只签收。',
      agentCommands['agent.replyMention'].shape,'agent.replyMention')
    const product=has('request','schedule','accept')
    const execution=has('plan','develop','verify','fix')
    const optionalRun={id:runRef.id.optional(),revision:runRef.revision.optional(),lease:runRef.lease.optional()}
    tools.set('comment_requirement',{
      description:'在关联需求发讨论。payload 包含需求 id、revision、body。用 list_discussion_targets 取接收人 id 列表传 payload.notify 自动点名，勿与 mentions 同传。'+
        (execution?'执行端须带运行 id、revision、lease。':'')+(product?'产品授权可直接提交 payload。':'')+'operationId 用唯一标识，超时重试须保持全部输入一致。',
      schema:z.strictObject({operationId,...(execution?product?optionalRun:runRef:{}),payload:commands['requirement.comment']}),readOnly:false,
      call:({operationId:opId,id:runId,revision:runRev,lease,payload})=>{
        if(runId!==undefined||runRev!==undefined||lease!==undefined){
          if(!runId||!runRev||!lease)throw new ApiError(400,'INVALID_INPUT','使用运行租约评论需求时请同时提供 id、revision 和 lease')
          return client.command('automation.execute',{id:runId,revision:runRev,lease,command:'requirement.comment',payload},opId)
        }
        return client.command('automation.requirementComment',payload,opId)
      },
    })
  }
  if (!has(...actions)) return tools
  read('get_execution_context','按运行 id、lease 和 workId 读取当前执行上下文。传入原 snapshotId 可检查 stale。只有 contentId 未变且运行修订已核对时才可自动沿用原工作。',
    agentCommands['automation.context'].shape,async p=>(await client.command('automation.context',p)).result)
  const lifecycle = [
    ['claim_task','按原编号及修订领取，保存 run 和 lease。已登记体检期限的执行端须带原 instance 和 profile。未拆分的单端需求可指定 action="develop" 直接开发，后续使用返回的任务编号。本人收到技术协助后可传 resumeReason 重新领取','automation.claim'],
    ['renew_execution','续期并返回新运行修订，心跳不代表进展','automation.renew'],
    ['report_progress','回写本轮进展、风险和下一步。资料清单声明 receiptVersion=1 且原件已全部读取后，可附 materialReceipt，按来源和编号去重，提交本轮 contentId 和原件 SHA-256。可附单轮累计实际费用 cost 与 costUnit，保持同单位且累计不减。达到费用上限会返回已暂停，请立即停止作业并等待核对','automation.progress'],
    ['write_handoff','保存可交接的工作摘要，不传对话原文和凭据','automation.handoff'],
    ['release_execution','确认外部已停止并主动交还执行权。恢复 VERIFICATION_BLOCKED 时，最终费用回报和交回均带 verificationBlock 指明原阻塞 Bug 编号。','automation.release'],
    ['report_failure','确认作业已停止后登记失败。仅执行器核实无外部副作用、无未决操作时可附 transient 停机依据，evidence 为 awf:运行号:轮次:64位小写摘要，限流、断网或资源不足用 environment 且 retryable 为 true。不能依据模型文字推断。结果未知先按原操作号核对。','automation.fail'],
  ] as const
  for (const [name,description,type] of lifecycle) {
    if(type==='automation.claim'&&!enabled&&(policy?.mode!=='mixed'||policy.paused))continue
    write(name,description,agentCommands[type].shape,type)
  }
  if (enabled) write('claim_next','原子领取下一项就绪工作，无活返回 null',agentCommands['automation.next'].shape,'automation.next')
  if(autonomous&&has(...actions))write('decline_invitation','拒绝本人尚未领取的自主执行邀约，释放优先领取时段，不改工作归属',agentCommands['automation.decline'].shape,'automation.decline')
  if (has('plan')) execute('submit_candidate','按原清单提交集成、构建及可体验入口','workflow.integrate',steps.includes('integrate'))
  if (has('verify')) execute('review_candidate','在同一候选上逐条回归，未测不得签过','workflow.review',steps.includes('review'))
  if (has('plan')) execute('plan_requirement','按父修订批量拆分，expectedTestDate 可填写整条需求预计提测日 YYYY-MM-DD，dependsOn 引用本次计划唯一的 key，补项也可引用同一父需求已有任务的明确编号。自主需求可用 evidence 交接脱敏的分析、复用和影响依据，有 workflow.coordination 时须用 adjustment.id 回应本轮请求，可补项或按修订调整未开工任务的前置。业务取舍另请产品决定。','plan')
  if (has('develop')) {
    write('sync_activity','按当前执行权同步同一任务的提交、PR、CI、构建或发布事实，不代交付和签收',agentCommands['automation.signal'].shape,'automation.signal')
    write('report_delivery','本轮开发结束后一次性回报事实。使用最新运行 revision、实际开发所依据的 workRevision 和 snapshotId。有接口、数据版本或逐条依据时可附 api、schema、basis。未测请留空或标 unknown，测试失败或缺少 code、build、evidence 时记录异常并结束本轮，不生成交付',
      agentCommands['automation.report'].shape,'automation.report')
    if (d.skills.length) execute('record_skill_use','登记当前开发任务中实际使用的已授权技能版本。只记录事实并保留执行权','skill.use')
    execute('submit_delivery','按任务修订提交变更、自测证据、候选构建和预览','task.deliver')
    execute('request_assistance','保留归属，helper 填有协作权限的项目成员姓名，自主需求可选获权开发端。代码协助用已领取的 supportTask，缺接口时从 changeTargets 选择获权端并提交 newTask 的 title、end 和原 criteria，由协调端增补','task.assist')
  }
  if (has('plan','develop')) execute('resolve_assistance','指定执行端交回协助结果或明确拒绝，代码协助需原任务独立验证','task.resume',steps.includes('assist'))
  if (has('plan','develop')) execute('request_decision','请求产品负责人裁决，暂停当前工作','decision.create')
  if (has('fix')) execute('submit_fix','提交修复轮次、构建和证据','bug.fix')
  if (has('verify')) {
    execute('transition_work','将待联调子任务送入独立测试阶段','task.integrate')
    execute('submit_verification','绑定当前构建和轮次独立通过或退回。criteria 填实测待验条款原文，普通任务省略时覆盖全部待验项，自主执行必须逐项提交，另有 report 权限可随驳回附 defect 登记阻塞缺陷。核对返回的任务状态和 needsReview','task.verify')
    execute('submit_retest','绑定缺陷修复构建和轮次独立复测','bug.retest')
  }
  if (has('maintain')) {
    execute('investigate_maintenance','按来源提交调查和下一步，仅已定位代码问题时可附 repairBasis。是否自动登记缺陷取决于单次批准，恢复须核实来源信号。受托周期维护越界时只交建议，等待管理者核对。','maintenance.investigate',steps.includes('maintain'))
    execute('complete_maintenance','按维护项修订提交维护证据。专设周期端还须提交原期检查，修复后须有同一提交和产物的回归证据。','maintenance.complete')
  }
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
// A partial grant change alters the knowledge schema even if the tool stays available.
function toolSignature(tools:Map<string,Tool>) {
  const phases = tools.get('get_project_knowledge')?.schema.shape.phase.options ?? []
  const inspection=tools.get('list_tasks')?.schema.shape.inspection
  return [...tools.keys(),...phases,...(inspection?['list_tasks.inspection',...Object.keys(inspection.unwrap().shape).map(k=>'inspection.'+k)]:[])].sort().join(',')
}
export async function listTools(client: Api, onTools?: (signature: string) => void) {
  const tools = registry(client,await client.snapshot('tools'))
  onTools?.(toolSignature(tools))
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
    if (direct.always) throw new ApiError(400,'INVALID_INPUT','请核对输入字段 ' + invalidField(args.error.issues[0] as any))
  }
  const query=name==='list_tasks'?taskFilters.safeParse(input):undefined
  const kind=name==='get_requirement'?'requirement':name==='get_dependencies'?'task':name==='get_bug'?'bug':undefined
  const work=name==='get_work'?workQuery.safeParse(input):kind && input && typeof input==='object' && 'id' in input
    ?workQuery.safeParse({kind,id:input.id}):undefined
  if(name==='get_work'&&work&&!work.success)throw new ApiError(400,'INVALID_INPUT','请核对输入字段 '+invalidField(work.error.issues[0]))
  const context=name!=='get_project_context'?undefined:input && typeof input==='object' && 'includeRuns' in input && input.includeRuns===false
    ? 'includeBaseSkills' in input && input.includeBaseSkills===false ? 'brief' : 'context'
    : 'overview'
  const needsContent=name==='ack_decision' || /^(get_|list_|search_)/.test(name) && !query && name!=='search_project_history' && name!=='get_project_knowledge'
  if(name==='get_inbox'){
    if(!z.strictObject({}).safeParse(input).success)throw new ApiError(400,'INVALID_INPUT','收件箱不接受其他参数')
    return inboxSnapshot(await client.snapshot('inbox'))
  }
  // These reads obtain their object through an individually authorized API.
  // These calls need the tool projection only, never the full work list.
  const contractRead=['get_workflow_contract','list_discussion_targets','get_workflow_template','list_product_work','get_delivery_candidate','get_rollout_candidate','list_rollout_work'].includes(name)
  const view=context??(needsContent&&!contractRead?undefined:'tools')
  const specialty=context && input && typeof input==='object' && 'specialty' in input && typeof input.specialty==='string'
    ? input.specialty.trim() : undefined
  const snapshot=query?.success?await client.snapshot('tasks',query.data):work?.success?await client.snapshot('work',work.data)
    :await client.snapshot(view,specialty && specialty.length<=100?{specialty}:undefined)
  const policy=snapshot.data.policies[0]
  const inactive=policy?.protocol===WORKFLOW_PROTOCOL && policy.mode==='auto' && !policy.paused &&
    input && typeof input==='object' && 'operationId' in input ? new Map<string,Command>() : undefined
  const tools = registry(client,snapshot,inactive)
  onTools?.(toolSignature(tools))
  const tool = tools.get(name)
  const protocol=policy?.protocol
  if(!tool&&protocol!==undefined&&protocol!==WORKFLOW_PROTOCOL)
    throw new ApiError(409,'WORKFLOW_PROTOCOL','当前协议不兼容，请核对接入版本并按原号查询回执')
  // A completed step leaves discovery immediately. Only a retained, currently
  // readable result may go back through the server's original payload check.
  const command=inactive?.get(name)
  if(command){
    const parsed=z.strictObject({operationId,...runRef,payload:commands[command],
      ...(command==='task.verify'&&{verificationBlock:id.optional()})}).safeParse(input)
    if(parsed.success){
      const {operationId:key,...params}=parsed.data
      const prior=await client.operation(key).catch(error=>{
        if(!(error instanceof ApiError && error.status===404))throw error
      })
      const run=prior?.result?.run
      if(run?.command===command && run.agentId===snapshot.user.id)
        return client.command('automation.execute',{...params,command},key)
    }
  }
  if (!tool) throw new ApiError(403,'FORBIDDEN','工具不可用')
  const args = tool.schema.safeParse(input)
  // A well-formed preflight can outlive the execution grant that exposed it.
  if(!args.success && name==='list_tasks' && protocol===WORKFLOW_PROTOCOL && !tool.schema.shape.inspection &&
    z.strictObject({inspection:agentCommands['automation.inspect']}).safeParse(input).success){
    throw new ApiError(403,'FORBIDDEN','当前委托未包含执行动作')
  }
  if (!args.success && name==='get_project_knowledge' && knowledgeQuery.safeParse(input).success) {
    throw new ApiError(403,'FORBIDDEN','未获此类项目知识的读取授权')
  }
  if (!args.success) throw new ApiError(400,'INVALID_INPUT','请核对输入字段 ' + invalidField(args.error.issues[0] as any))
  return tool.call(args.data)
}
