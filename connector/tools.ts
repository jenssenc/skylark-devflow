import { z } from 'zod'
import { actions, agentCommands, briefQuery, commands, decisionReceiptCapabilities, discussionCapabilities, dispatchRequest, id, invalidField, knowledgeQuery, objectRef, operationId, runRef, WORKFLOW_PROTOCOL, type Command } from '../server/automation/contract.ts'
import { ApiError, checkPickupFeatures, inboxSnapshot, lookupAfterDisconnect, requireRejectionRecovery, supportsEmptyClaimReceipt, type Api, type Json } from './api.ts'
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
type LocalHandoff=(client:Api)=>Promise<Json>
// Dynamic per-call registry. Both list and call refresh the live delegation.
export function registry(client: Api, snapshot: Json, inactive?:Map<string,Command>,local?:LocalHandoff) {
  const {data:d,user,project,revision} = snapshot
  const agent = find(d.agents,user.id)
  const capabilities: string[] = agent.capabilities
  const knowledge = knowledgeQuery.shape.phase.options.filter(phase=>Array.isArray(user.knowledge) && user.knowledge.includes(phase))
  const has = (...cs:string[]) => cs.some(c=>capabilities.includes(c))
  const scopes = watchScopes(capabilities)
  const policy=d.policies[0]
  const steps:string[]=policy?.steps??[]
  const compatible=policy?.protocol===WORKFLOW_PROTOCOL
  const acceptDispatch=has('accept')&&policy?.features?.acceptDispatch===true
  const dispatchable=compatible&&policy.mode==='auto'&&!policy.paused&&policy.features?.dispatch===true&&(has(...actions)||acceptDispatch)
  const mismatch=policy?.protocol!==undefined&&!compatible
  // Keep the existing watch arguments for clients with an explicit reminder
  // schedule. Dispatch recipients should not be prompted for another timer.
  const polling = has('plan','develop','fix') && !policy?.paused && !mismatch ? {
    requiresConfirmation:true, defaultEnabled:false, intervalMinutes:5, scopes,
    ...(dispatchable&&{askOnConnect:false}),
    question:watchQuestion(scopes),
    tool:'list_tasks', arguments:{watch:true,limit:100},
  } : undefined
  const tools = new Map<string,Tool>()
  async function currentContract(){
    const info=await client.contract()
    if(info.project!==project.id||info.principal!==user.id||info.protocol!==policy.protocol)
      throw new ApiError(409,'WORKFLOW_PROTOCOL','请核对当前项目、执行身份和协议版本')
    return info
  }
  // Profile features are usually inline. The special QA resubmission is
  // negotiated separately, without putting a gate on original receipt reads.
  async function checkProfile(profile:Json){
    checkPickupFeatures(profile,policy?.protocol&&!policy.features?await currentContract():policy)
  }
  function read(name:string, description:string, shape:z.ZodRawShape, call:Tool['call']) {
    tools.set(name,{description,schema:z.strictObject(shape),readOnly:true,call})
  }
  function write(name:string, description:string, shape:z.ZodRawShape, type:string, transform?:(p:Json)=>Json) {
    const marker=Object.hasOwn(shape,'verificationBlock')?'verificationBlock':Object.hasOwn(shape,'productKey')?'productKey':''
    const guidance=name==='claim_next'?'领取失联后只查原 operationId，查不到回执不能推断未领取或重发。':
      name==='submit_candidate'?'恢复预览失联后只查原 operationId，不得重新生成站点或重发。':
      lookupAfterDisconnect(type,{})?'连接中断后只查原 operationId，暂未查到也不得重发。':
      marker?'带 '+marker+' 的写入失联后只查原 operationId，不重发。':'超时后先查原回执，重试须保持全部输入一致。'
    tools.set(name,{description:description.replace(/。$/,'')+'。operationId 用唯一标识，'+guidance,
      schema:z.strictObject({operationId,...shape}),readOnly:false,
      call:async({operationId,...params})=>{
        if((type==='automation.claim'||type==='automation.next')&&(params.profile?.hosted||params.profile?.assistAction||params.profile?.previewRestore))await checkProfile(params.profile)
        if(name==='submit_candidate'&&params.payload?.restoreFrom)await checkProfile({previewRestore:true})
        if(name==='submit_verification'&&params.verificationBlock!==undefined)requireRejectionRecovery(await currentContract())
        return client.command(type,transform ? transform(params) : params,operationId)
      }})
  }
  function execute(name:string, description:string, command:Command, live=true) {
    if(!live){inactive?.set(name,command);return}
    const recovery=command==='task.verify'&&has('report')&&compatible&&enabled
    write(name,description+(recovery?'。仅在 recoverRejection 可用且已核实原报障时，带 verificationBlock 续交同轮原驳回结论，不得附加 defect。':''),
      {...runRef,payload:commands[command],...(recovery&&{verificationBlock:id.optional()})},'automation.execute',p=>({...p,command}))
  }
  if(policy?.protocol!==undefined)read('get_workflow_contract','读取当前项目与本人接入协议、动作范围、回执格式、错误恢复及降级方式。',{},()=>client.contract())
  const enabled=policy?.mode==='auto'&&!policy.paused
  const autonomous=compatible&&enabled&&policy.workflow===true
  if(capabilities.length&&enabled&&compatible){
    read('get_workflow_template','查看受支持的模板版本、角色、前置、停止条件与缺口',agentCommands['automation.template'].shape,
      async p=>(await client.command('automation.template',p)).result)
    read('preview_workflow_action','只读预演时 command 填平台命令，如 automation.requirementCreate，payload 填业务字段。领取预检用 list_tasks 的 inspection。提交时仍会核权。'+
      (has('plan','maintain')?'契约支持 reservationPreview 时，预演 automation.reserveDelivery 或 automation.reserveRollout 须在 payload 内带拟用的 operationId。':''),agentCommands['automation.preview'].shape,
      async p=>(await client.command('automation.preview',p)).result)
    if(has('propose','request','schedule','accept'))read('list_product_work','发现可见产品待办。自动补缺或排期只用 available 行的 key 作为 productKey。其他行有 suggestion 时可用其操作号和 payload 补充 body 提交需求讨论，不代签或裁决。',agentCommands['automation.productQueue'].shape,
      async p=>(await client.command('automation.productQueue',p)).result)
  }
  if(capabilities.length&&autonomous){
    if(has(...actions))execute('suggest_improvement','按当前工作 improvementTopics 的编号与指纹提出用例、知识或 Skill 改进建议，不代编辑或发布','workflow.improve',steps.length>0)
    if(has(...actions))write('settle_execution_cost','按原运行号、轮次和相同单位补回已经结束但缺少最终实报的计量作业',agentCommands['automation.settleCost'].shape,'automation.settleCost')
    if(has('plan')){
      read('get_delivery_candidate','核对托管候选的获准动作、来源、原操作号和预留时间。缺少 reservedAt 时不能凭未发生的回执结清原操作',agentCommands['automation.deliveryCandidate'].shape,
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
  if(compatible&&policy.features?.projectBrief)read('get_project_brief','按职责读取可见进展、待办、风险、现行知识和历史。接入时留空，领单前同时传 kind、id 复核原需求与交付。按 nextRiskOffset 续传 riskOffset，风险变化时回到首页。摘要引用须回查全文。',
    briefQuery.shape,async p=>{
      const b=await client.brief(p)
      if(b.principal!==user.id)throw new ApiError(403,'FORBIDDEN','项目简报的受托身份已变化')
      return b
    })
  if(local&&enabled&&compatible)read('get_wake_context','收到云雀提醒后先查看本轮交接。仅本机专用对话可读，无需传参。按原交接核对工作、本人消息或产品风险。无交接时不猜测任务或重复办理。',{},()=>local(client))
  read('get_project_context','首次接入主动读取项目、授权与基础 Skill。brief 包含本人职责、进度、风险、获准的知识和历史。用 get_work 核对收到的点名和具体工作。获准自动办理且有 dispatch 时优先等云雀派工。已有派工或唤醒安排时不另问轮询。定时提醒用 polling，未同意不开启。includeRuns=false 省略运行历史。',
    {includeRuns:z.boolean().optional(),includeBaseSkills:z.boolean().optional(),specialty:z.string().trim().min(1).max(100).optional(),decisionActions:z.array(z.enum(actions)).max(actions.length).optional()},
    p=>({project,revision,...(d.brief&&{brief:d.brief}),...(d.mentions&&{mentions:d.mentions}),agent:knowledge.length ? {...agent,knowledge} : agent,policy:d.policies[0],versions:d.versions,
      ...(dispatchable&&{dispatch:{tool:'wait_for_dispatch',actions:[...actions.filter(a=>has(a)),...(acceptDispatch?['accept']:[])],target:'dispatch',reservation:false,
        ...(has(...actions)&&{claim:'claim_next'}),...(acceptDispatch&&{accept:'accept_requirement',dispatched:true})}}),
      ...(knowledge.includes('intro') && d.knowledgeIntro && {knowledgeIntro:d.knowledgeIntro}),
      ...(p.includeBaseSkills===false ? {} : {baseSkills:d.baseSkills ?? [],...(polling && {polling})}),
      ...(p.specialty && {specialty:d.specialty?.slug===p.specialty ? d.specialty : notFound()}),
      ...(has('schedule') ? {members:d.members} : {}),
      ...(p.decisionActions ? {decisions:assignedDecisions(d,user.name,p.decisionActions)} : {}),
      ...(p.includeRuns===false ? {} : {runs:d.runs}),
      skills:d.skills.map(({id,name,version}:Json)=>({id,name,version}))}))
  read('get_operation_result','按当前受托身份查询原操作。受限领取不可启动作业或推断结论。核对停止、费用和交回，VERIFICATION_BLOCKED 仅在契约支持时可续交原封存驳回。',{operationId},p=>client.operation(p.operationId))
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
        if(params.inspection.profile.hosted||params.inspection.profile.assistAction||params.inspection.profile.previewRestore)await checkProfile(params.inspection.profile)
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
    read('get_proposal','读取单条提案详情、验收条款、评审历史和复盘记录。',{id},p=>find(d.proposals ?? [],p.id))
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
    write('create_proposal','先查 list_proposals。主动评估时只提交经核实的新建议，沿用本轮风险的 externalId 和 operationId，写明依据 evidence、建议 suggestion 和影响。相同问题不重复提案，采纳另行审核',agentCommands['automation.proposalCreate'].shape,'automation.proposalCreate')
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
    write('accept_requirement','对所有子任务已完成独立验证且无阻塞缺陷和待决策的常规需求执行产品验收通过，自主需求由真人产品负责人签收。派工触发时附 dispatched=true 并沿用原需求修订。',agentCommands['automation.requirementAccept'].shape,'automation.requirementAccept')
    write('reopen_acceptance','将已验收需求撤回至待测试并说明原因',agentCommands['automation.requirementReopenAccept'].shape,'automation.requirementReopenAccept')
    write('feedback_task','对已交付或已验证的常规子任务提交产品退回反馈，退回至待返工，自主需求由真人产品负责人反馈',agentCommands['automation.taskFeedback'].shape,'automation.taskFeedback')
  }
  if(has(...discussionCapabilities)){
    read('list_discussion_targets','用需求 id 查可点名的同事。withRoles=true 可查授权职责和需求作者，优先联系能回答问题的人。执行中传 run={id,revision,lease}，产品授权可省略。可按 name 精确查找。',
      agentCommands['agent.discussionTargets'].shape,async params=>(await client.command('agent.discussionTargets',params)).result)
    write('reply_mention','处理本人收到的未读点名。在原需求用 body 回复发件人并签收原消息，传需求 id、当前需求 revision 和消息 comment。无需领取。含 replyTo 时，仅 canReply 为 true 的真人追问可答复。其他回信只签收。',
      agentCommands['agent.replyMention'].shape,'agent.replyMention')
    const product=has('request','schedule','accept')
    const execution=has('plan','develop','verify','fix')
    const optionalRun={id:runRef.id.optional(),revision:runRef.revision.optional(),lease:runRef.lease.optional()}
    tools.set('comment_requirement',{
      description:'在关联需求发讨论。payload 包含需求 id、revision、body。用 list_discussion_targets 取接收人 id 列表传 payload.notify 自动点名，勿与 mentions 同传。'+
        (execution?'执行端须带运行 id、revision、lease。发问不会让本轮执行自动暂停。若答案影响交付，在执行权有效期内用 get_work 的 sentComment 核对答复状态并从原讨论读回结论。继续工作前刷新执行上下文。':'')+(product?'产品授权可直接提交 payload。':'')+'先查已有决定和回信，相同问题不重复发言。连接中断后只用原 operationId 查回执。',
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
  if(dispatchable)read('wait_for_dispatch','等待云雀按 actions 和可选 ends 推送目标。执行档案需配 workspace，已登记端同时带 instance。默认 45 秒，可重连。独立并行任务可用 afterParallelDelivery=true 等首轮交齐再推测试。技术动作把 dispatch 原样传给 claim_next。accept 只供受托产品核对 list_product_work 和交付后按原修订调用 accept_requirement，须带 dispatched=true。',dispatchRequest.shape,async p=>{
    if(p.profile)await checkProfile(p.profile)
    if(p.actions.some((a:string)=>!has(a)||a==='accept'&&!acceptDispatch))throw new ApiError(403,'FORBIDDEN','请只选择本人获准的派工职责')
    const result=await client.waitForDispatch(p)
    if(result.principal!==user.id)throw new ApiError(409,'WORKFLOW_PROTOCOL','派工身份已变化，请重新核对接入身份')
    if(result.type==='dispatch'&&policy.features?.projectBrief){
      const {kind,id,revision}=result.dispatch
      const brief=await client.brief({kind,id}).catch(error=>{
        if(!(error instanceof ApiError)||error.status!==404)throw error
        // Periodic maintenance work is materialized by the claim.
        if(kind==='maintenance')return client.brief()
      })
      if(!brief||brief.principal!==user.id||brief.paused||brief.mode!=='auto'||brief.focus&&brief.focus.revision!==revision)
        throw new ApiError(409,'DISPATCH_STALE','派工或授权已有变化，请重新等待本次职责的工作')
      return {...result,brief}
    }
    return result
  })
  if (!has(...actions)) return tools
  read('get_execution_context','用领取回执 result.run.id、result.lease、result.run.workId 分别填 id、lease、workId。传入原 snapshotId 可检查 stale。只有 contentId 未变且运行修订已核对时才可自动沿用原工作。',
    agentCommands['automation.context'].shape,async p=>(await client.command('automation.context',p)).result)
  const lifecycle = [
    ['claim_task','按原编号及修订领取，保存 run 和 lease。已登记体检期限的执行端须带原 instance 和 profile。未拆分的单端需求可指定 action="develop" 直接开发，后续使用返回的任务编号。本人收到技术协助后可传 resumeReason 重新领取','automation.claim'],
    ['renew_execution','续期并返回新运行修订，心跳不代表进展','automation.renew'],
    ['report_progress','回写本轮进展、风险和下一步。资料清单声明 receiptVersion=1 时，读齐原件后附 materialReceipt，按来源和编号去重，提交本轮 contentId 和原件 SHA-256。receiptRequired=true 时须先报齐再交成果。可附单轮累计实际费用 cost 与 costUnit，保持同单位且累计不减。达到费用上限会返回已暂停，请立即停止作业并等待核对','automation.progress'],
    ['write_handoff','保存可交接的工作摘要，不传对话原文和凭据','automation.handoff'],
    ['release_execution','确认外部已停止并主动交还执行权。恢复 VERIFICATION_BLOCKED 时，最终费用回报和交回均带 verificationBlock 指明原阻塞 Bug 编号。','automation.release'],
    ['report_failure','确认作业已停止后登记失败。仅执行器核实无外部副作用、无未决操作时可附 transient 停机依据，evidence 为 awf:运行号:轮次:64位小写摘要，限流、断网或资源不足用 environment 且 retryable 为 true。retryOnReplacement=true 且首次读件失败、尚未开工时可附 unreadMaterials，填本轮 contentId、notStarted=true、effects=none，单件位置 position 从 1 数。此时用 approval 且 retryable=false。不能依据模型文字推断。结果未知先按原操作号核对。','automation.fail'],
  ] as const
  for (const [name,description,type] of lifecycle) {
    if(type==='automation.claim'&&!enabled&&(policy?.mode!=='mixed'||policy.paused))continue
    if(type==='automation.renew'){
      const pulse=dispatchable&&policy.features?.dispatchHeartbeat===true
      write(name,description+(pulse?'。dispatchHeartbeat 仅供绑定的原派工宿主持原租约与最新到期时间保活，不修改运行修订。普通续期不传此字段。':''),
        pulse?agentCommands[type].shape:runRef,type)
      continue
    }
    write(name,description,agentCommands[type].shape,type)
  }
  if (enabled) {
    const keep=supportsEmptyClaimReceipt(policy)
    const next=agentCommands['automation.next']
    const {keepEmptyReceipt,dispatch,ends,...base}=next.shape
    const shape={...base,...(keep&&{keepEmptyReceipt}),...(dispatchable&&{dispatch,ends})}
    write('claim_next','原子领取下一项就绪工作，无活返回 null'+(dispatchable?'。接到推送时附原 dispatch 和原筛选条件，ends 可限定方向。只领该修订，DISPATCH_STALE 时重新等待，不得省略目标重领':'')+(keep?
      '。预检有可领项时，携带 profile、workspace 和 keepEmptyReceipt=true 可查回竞争后未领到的结果':''),
      shape,'automation.next')
  }
  if(autonomous&&has(...actions))write('decline_invitation','拒绝本人尚未领取的自主执行邀约，释放优先领取时段，不改工作归属',agentCommands['automation.decline'].shape,'automation.decline')
  if (has('plan')) execute('submit_candidate','按原清单提交集成、构建及可体验入口'+(policy?.features?.previewRestore?
    '。仅在收到 restorePreview 时，以原 runId 填写 restoreFrom，核对原封存件并恢复到新地址，提交后须重新独立回归':''),'workflow.integrate',steps.includes('integrate'))
  if (has('verify')) execute('review_candidate','在同一候选上逐条回归，未测不得签过','workflow.review',steps.includes('review'))
  if (has('plan')) execute('plan_requirement','按当前父需求修订批量拆分。普通需求讨论后，刷新 get_execution_context，将 context.requirement.revision 用作 payload.revision，顶层 revision 取 context.run.revision。expectedTestDate 可填写整条需求预计提测日 YYYY-MM-DD，dependsOn 引用本次计划唯一的 key，补项也可引用同一父需求已有任务的明确编号。普通需求不传 evidence 和 adjustment。自主需求可用 evidence 交接脱敏的分析、复用和影响依据，有 workflow.coordination 时须用 adjustment.id 回应本轮请求，可补项或按修订调整未开工任务的前置。业务取舍另请产品决定。回执 result.result 是任务摘要数组，按 key 对应 id 和 revision。正文在领取回执 result.item.desc。','plan')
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
    execute('transition_work','将待联调子任务送入独立测试阶段。后续验证沿用原执行权，分别核对最新运行修订和任务修订','task.integrate')
    execute('submit_verification','绑定当前构建和轮次独立通过或退回。criteria 填实测待验条款原文，普通任务省略时覆盖全部待验项，自主执行必须逐项提交。待联调先用 transition_work。具备 report 权限且需阻塞时，在同一次驳回中传 pass=false 和 defect 登记 Bug，无需重复调用 report_bug。核对返回的任务状态和 needsReview','task.verify')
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
  const keep=tools.get('claim_next')?.schema.shape.keepEmptyReceipt
  const recover=tools.get('submit_verification')?.schema.shape.verificationBlock
  return [...tools.keys(),...phases,...(keep?['claim_next.keepEmptyReceipt']:[]),
    ...(recover?['submit_verification.verificationBlock']:[]),
    ...(inspection?['list_tasks.inspection',...Object.keys(inspection.unwrap().shape).map(k=>'inspection.'+k)]:[])].sort().join(',')
}
export async function listTools(client: Api, onTools?: (signature: string) => void,local?:LocalHandoff) {
  const tools = registry(client,await client.snapshot('tools'),undefined,local)
  onTools?.(toolSignature(tools))
  return [...tools.entries()].map(([name,t]) => {
    const schema = z.toJSONSchema(t.schema,{target:'draft-7'})
    delete schema.$schema
    // The server enforces this pair on the same command used by all clients.
    if (name==='report_progress') schema.dependencies={cost:['costUnit'],costUnit:['cost']}
    if (name==='claim_next'&&t.schema.shape.keepEmptyReceipt) schema.dependencies={keepEmptyReceipt:['profile','workspace']}
    if (name==='wait_for_dispatch') schema.dependencies={profile:['workspace'],instance:['profile']}
    if (name==='get_project_brief') schema.dependencies={id:['kind'],kind:['id']}
    return {name,description:t.description,inputSchema:{...schema,type:'object' as const},
      annotations:{readOnlyHint:t.readOnly,destructiveHint:false,idempotentHint:name!=='claim_next',openWorldHint:false}}
  })
}
export async function callTool(client: Api, name:string, input:unknown, onTools?: (signature: string) => void,local?:LocalHandoff) {
  if(name==='get_wake_context'&&!local)throw new ApiError(403,'FORBIDDEN','本轮交接仅供本机绑定的专用对话读取')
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
  const contractRead=['get_project_brief','get_wake_context','get_workflow_contract','wait_for_dispatch','list_discussion_targets','get_workflow_template','list_product_work','get_delivery_candidate','get_rollout_candidate','list_rollout_work'].includes(name)
  const view=context??(needsContent&&!contractRead?undefined:'tools')
  const specialty=context && input && typeof input==='object' && 'specialty' in input && typeof input.specialty==='string'
    ? input.specialty.trim() : undefined
  const snapshot=query?.success?await client.snapshot('tasks',query.data):work?.success?await client.snapshot('work',work.data)
    :await client.snapshot(view,specialty && specialty.length<=100?{specialty}:undefined)
  const policy=snapshot.data.policies[0]
  const inactive=policy?.protocol===WORKFLOW_PROTOCOL && policy.mode==='auto' && !policy.paused &&
    input && typeof input==='object' && 'operationId' in input ? new Map<string,Command>() : undefined
  const tools = registry(client,snapshot,inactive,local)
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
  if(!args.success&&name==='claim_next'&&!tool.schema.shape.dispatch&&input&&typeof input==='object'&&('dispatch' in input||'ends' in input))
    throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未开放主动派工，请保留原目标并核对协议')
  if(!args.success && name==='claim_next' && !tool.schema.shape.keepEmptyReceipt &&
    input && typeof input==='object' && 'keepEmptyReceipt' in input && input.keepEmptyReceipt===true)
    throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未声明支持空领取回执，请按原号核对')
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
