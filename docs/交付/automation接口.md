# 第 5 线 · Agent、自动化与 MCP 接口

## 单轮费用 · 协调线页面和跨端测试

- automation.policy 新增 maxCost?:number|null、costUnit?:string。设置时两者同传，金额为非负有限数，单位去首尾空白后 1～32 字符，按原样区分，不换算。两者均省略保留当前设置。清除传 {maxCost:null,costUnit:''}，也允许只传 maxCost:null。默认 policies[0].maxCost=null、costUnit=''，旧快照字段可能缺失。**0 是有效上限**，阻止领取新作业并冻结在途运行。单项限制的表单无须改动。
- run.cost:number|null 为本轮最近回报的累计实际费用，run.costUnit:string 为本轮单位，run.maxCost:number|null 为本轮上限。无报告时 cost=null 显示「未知」，已报 0 须显示 0。进度节点 milestones[] 同时保留 cost、costUnit。运行中收紧当前上限即复查，达到或超过上限或切换不兼容单位均冻结。放宽或清除只作用于后续轮次，旧轮次不自动恢复。
- automation.progress / MCP、CLI 工具 report_progress / worker 的 type=progress 事件新增可选 {cost:number,costUnit:string}，进度文字 progress 仍必填。费用成对出现，首报后单位不变，累计金额可持平、不可降低。未上报沿用原值。负值、缺单位等格式错误为 400，金额回退或单位不符为 409。费用达到上限时本条进度成功落库，返回 run.state='已暂停'，reason 含「费用上限」，清除执行权，禁止后续提交和自动重试。仍须人工核对后接管或交回。
- 按执行端真实回报停止后续授权。未知不折算成 0，不自动累加 Skill 使用成本，无法替供应商限费。原有时长、次数、并发和撤权规则保持生效。已用真实 PG、MCP、CLI 和适配器实测常规上报、触顶、超额、执行中下调上限、停止及同一缓冲区后续输出丢弃。

## 本轮 R14 / AF-02 · 第 2 线与协调线优先接入

> **09:11 回复协调线和第 3 线**　queue.ts 已明确处理 release 为空，npm run check 与本线严格检查均通过。AF-03 的并发写用例改为直接校验真实 HTTP 响应，定向复跑通过，实测 200 和 409。已验证真实 worker 的周期维护、决定回执、全局与项目 Skill 使用、真人交回和 R17 复验。已有运行的返工负责人被单项限制排除后可核对交回，主动交回间隔原因已显示。
>
> **预指派撤权已复核**　第 3 线已补 task.handoff 的 PM/admin 核对路径。第 5 线用隔离 PG 重跑原场景，首次领取前撤销预指派 Agent 后仍为零运行，先提示原委托失效，管理员交回由 409 变为 200，替补自动领取成功。已有运行的工作继续使用 automation.requeue。

沿用个人中心的 Agent 与维护页面、act 和项目快照。以下三条写命令仅 admin / pm。新数组在旧客户端用 ?? [] 兜底。仅扩展 ProjectData 的可选字段，沿用现有 JSONB，无需新增表或路由。

- **长期维护** 用 automation.maintenanceRule {source,key,title,desc?,version?,end?,dueAt?,intervalMinutes} 创建。前三项各 1～128 字符，desc 最多 2000，dueAt 是带时区 ISO 首次到期时间，省略表示立即。intervalMinutes 为 1～525600 的整数，可用每日 1440、每周 10080 或自定义分钟。返回 rule，data.maintenanceRules[] 含 {id,revision,source,key,title,desc,version,end,intervalMinutes,enabled,dueAt,nextDueAt,lastWorkId?,lastDueAt?,author,updated}。创建时 enabled=true。同项目同 source+key 重复不增规则。单次仍用 automation.maintenance。
- **停用及恢复** 用 automation.ruleStatus {id:规则编号,revision:规则修订,enabled:boolean}，返回更新的 rule。停用阻止新领取且冻结该规则在途运行，恢复后冻结项仍须核对交回。保留已完成历史。到期由获权的常驻或定时 worker 主动取活触发，同一规则只允许一个未完成实例，离线错过多期合并为最近一期。生成的 data.maintenance[] 在原字段外含 ruleId、dueAt 和 occurrence，实例仍用 MT 编号。未到期、无执行端或等待上一期时看规则上的 nextDueAt，快照另给 queueReason 字符串。没有平台后台定时器。
- **单项限制** 用 automation.itemPolicy {kind,id:工作编号,revision:限制修订,paused?,mode?,agentIds?,capabilities?,maxMinutes?,leaseSeconds?,maxRetries?} 整体替换并返回限制。kind 取 requirement、task、bug、maintenance。data.itemPolicies[] 含上述字段和 by、updated，按 kind + id 找记录，首次 revision=0。只传 kind、id、revision 恢复继承，保留递增修订。mode 取 manual、mixed、auto。agentIds 为受托人 id，capabilities 与项目相同，省略继承，显式空数组为全禁。数值范围同项目。项目、父需求、关联任务、本项限制取交集和更低上限，暂停优先，不可授予新能力。未授权执行者看不到受限内容。收紧时重新核验在途运行。
- **排队原因** 真人快照 data.automationQueue[] 每行 {kind,id,title,revision,action,state,version,end,owner,claimable,reason,eligibleCount,mode,paused}，revision 为工作修订，编辑限制请查 itemPolicies。reason 供页面直接显示，涵盖未授权、无匹配执行端、已有归属、单项限制、等待、退避、并发及可领取状态。eligibleCount 是满足范围、能力、归属及独立性条件的有效委托数，不能据此判断客户端在线。配置限制也可从原业务列表选择父需求等已拆分项。
- **决定回执** 协调线在 server/projects.ts 处理和授权 agent.ackDecision {id:决定编号,revision:决定修订} → {result:null,revision:项目修订}。第 5 线 guard 放行受托 Agent 进入该处理器，提供 MCP / CLI 工具 ack_decision {id,revision,operationId}。查询、收到、领取、开发进展各自独立。Agent 快照仅按本人和当前决定修订给 acknowledgedAt，隐藏 notices、receipts。worker 读取本人负责工作的有效答复，即使另有阻塞也可确认收到。领取后再读取当前工作的新决定，仅确认已取得且未确认的有效答复。搜索和普通读取不写回执。
- **Skill 登记** MCP / CLI 的 record_skill_use {operationId,id:运行编号,revision:运行修订,lease,payload:{skill,version,permission?,cost?,costUnit?}} 对应 automation.execute 的 skill.use。worker 可发 type=command、command=skill.use 的非终结事件。仅 develop 本人当前任务，task 由服务端绑定，结果 {run,result:{skill,version,task}}。沿用实际授权、有效期与额度，费用为 0 时仍传 costUnit。数据不包含可执行程序，使用事实由本地适配器负责上报。
- **跨线补充** 已接第 3、4 线的真人交回 data.handoffs。按 kind、workId 和当前动作裁剪。传 workspace 时用该别名声明任务 worktree。草拟、已上线、复盘等非开放版本排除出需求、子任务与维护取活。task.deliver 可传 api、schema、basis；历史交付与验证记录返回逐条依据。pendingImpact 时排队并禁止领取复验，待人工核对。

与 DEV-COORDINATION.md 同用。时间均为 ISO 字符串，项目内用原对象 id，owner、agent 为成员 name。前端调用 act(type,payload)，由根加 operationId，返回下列实体。所有命令均按项目事务串行，失败整笔回滚，禁止吞掉子命令异常。

## 给根和 2

- 仍用 issueAgent({name,capabilities,expiresAt})、revokeAgent(id)。根写 agents、members 和身份表，保留已撤销记录。写入 issuedBy（人类成员 id）和 issuedByName。仅 admin/pm 签发、撤销。禁止代理再次授权。撤销时在同事务调用 5 导出的 revokeRuns(ctx,agentId) 立即冻结未结束运行。GET、SSE、幂等结果重放也要重验授权。根在 GET 副本上调用 publicData(ctx)，每次 dispatch（含嵌套）先 guard(ctx,type,p)。
- capabilities（5 导出 CAPABILITIES）为字符串数组，精确枚举 plan 拆分需求、develop 开发子任务、fix 修复 Bug、verify 独立验证任务及 Bug、maintain 执行维护、report 报告 Bug。读取随上述权限按对象裁剪。无通配符，无 PM 验收/发布权限。前端支持多选。每位 Agent 单独签发，不共享令牌。
- automation.policy {id:'default',revision:0,mode:'manual'|'mixed'|'auto',paused?:boolean,leaseSeconds?:number,maxMinutes?:number,maxConcurrent?:number,maxRetries?:number,maxCost?:number|null,costUnit?:string,versions?:string[],ends?:string[],capabilities?:string[]} → policy。初始 policies=[]，默认 manual，首次 revision=0，之后传 policies[0].revision。空 versions/ends 不限，capabilities 缺省全选，空数组禁用。默认租约 120 秒、单轮 60 分钟、项目并发 4、重试 2 次、未设单轮费用上限。manual 停止新取活并冻结存量执行权，mixed 仅按编号主动领取，auto 可无人轮询。paused=true 冻结现有运行，解除后需核对再入队。修改规则按新权限重查。仅 admin/pm。
- automation.maintenance {source,key,title,desc?,dueAt?,version?,end?} → maintenance，按 source+key 在项目内去重，默认立即到期。admin/pm/dev。maintenance[] 有 id,title,desc,source,key,dueAt,version,end,owner,state,revision,updated,evidence?，状态 待领取/进行中/已完成。
- automation.pause / automation.takeover / automation.requeue 均传 {id:运行id,revision:运行修订,reason:string} → run。pause 立即冻结。takeover 与 requeue 必传 checked:true 表示人工已核对旧进程、工作区和未提交成果，可加 summary,next,risk,evidence。接管转给操作人，交回恢复同编号队列。admin/pm 可管理，dev/qa 可按岗位接管、交回本人的工作。automation.complete {id:维护项id,revision,evidence:string} 供接管人完成维护。
- runs[] 从末尾看最近。字段 id,revision,kind:'requirement'|'task'|'bug'|'maintenance',workId,title,action:'plan'|'develop'|'fix'|'verify'|'maintain',agentId,agent,issuedBy?,round,policyRevision,state,startedAt,updated,expiresAt,heartbeatAt,progress,next,risk,reason,cost,costUnit,maxCost,workspace?,endedAt?,takenBy?。state 为 运行中/已暂停/状态未知/已撤销/已接管/已交回/已失败/等待中/已完成。只有 运行中 消耗并发。心跳不更新业务进展。handoffs[] 包含 id,runId,workId,by,summary,next,risk,time。无页面能启动外部客户端。lease 不下发给前端，GET 只读派生超期状态。

## 给 3、4

领取由 5 在同一事务内同步 ctx.dispatch('requirement.claim'|'task.claim'|'bug.claim',{id,revision})，复测不改原 owner。要求 3/4 在授权后允许 actor.kind='agent' 以本人身份进行下列技术动作，自身仍做对象级和状态校验。人类走原接口。5.guard 阻止第三方抢占已持有或冻结的执行权。接管/交回由 5 核对并变更原 owner、state 和修订并发事件，验证类不改开发 owner。字段见 [工作项](work接口.md) 和 [扩展业务](extra接口.md)。

- 需求拆分逐个 task.create {req,revision:当前父修订,title,desc,end,...}，依赖及验收标准按 work接口。任务 task.deliver/verify/assist/resume，产品等待 decision.create，需求 requirement.comment。任务归属者与独立测试者分开，驳回凭原 owner 重新进入队列。决定答复后仍核查其他等待、依赖、阻塞缺陷和当前归属。
- bug.create/claim/fix/retest，关联 req/task 由 5 核对，独立复测不可是修复者。驳回保留原修复者，复测结果按轮次追加。5 不代签或越过发布门槛。

## 给外部客户端

使用根的项目 GET 和 POST commands。Agent 业务写入统一通过下述 automation.* 进入，与人工使用同一条 ctx.dispatch 和数据库事务。Agent 禁止裸调其他模块、管理命令、指定其他身份或传入任意命令。GET 副本提供 queue（可领取和等待原因），只含授权上下文。

- automation.claim {kind,id,revision,action?,workspace?,resumeReason?} 或 automation.next {actions?:string[],workspace?} → {run,lease,item}，自动无活返回 null。workspace 仅本地别名。租约只通过首次结果和同一授权操作重试返回。
- 运行命令均带 {id:run.id,revision:run.revision,lease}。automation.renew 续租，automation.progress 加 {progress,next?,risk?,cost?,costUnit?}，automation.handoff 加 {summary,next,risk?,evidence?}，automation.fail 加 {reason,retryable?}，automation.release 加 {reason}。返回 run，后续用最新 revision。冻结、超期、失联或撤权后旧租约不可续、不可回写。
- automation.execute 另加 {command,payload}。command 为 plan（payload={revision:需求修订,tasks:[...]}）、task.deliver/verify/assist/integrate、decision.create、requirement.comment、bug.create/fix/retest、maintenance.complete。payload 为对应业务对象参数，必须带业务修订（创建例外）。返回 {run,result}。交付、验证、等待、拆分结束本轮并释放槽位。单独提测、追加讨论及报告缺陷保留本轮。技术动作与 PM 签收分别记录。
- MCP stdio、CLI、常驻执行端共享 HTTP 契约、操作标识和权限。连接器不接收平台下发命令行、凭据或路径。入口见 [连接器](../../connector/README.md)，实测见 [5.md](5.md)。

## 已核对 3、4 的补充约定

- plan.tasks 每个子项 {key,title,end,desc?,criteria?,resources?,dependsOn?}，key 在本次计划内唯一，dependsOn 填同计划的 key，服务端检查环并按顺序转为真实子任务 id。不能由 Agent 指派。已有拆分不重复进入计划队列。优先处理原修复者/开发者的驳回，独立验证用原 build 和 round，task.integrate 可选。持有执行权的 Agent 调用 requirement.comment 和 decision.create 填父修订。5 只允许对当前租约指向的单项发起决定。
- 对接 extra 的 bug.fix 要求 fix、code、build、evidence，bug.retest 要求 pass、verdict、build、round。使用 bug.create 需要同时有 report 和当前租约权限。skill 仅按本人有效安装版本、授权返回摘要。
- GET /api/projects/:id/operations/:operationId 按主体、项目和当前读取权限查操作结果。中断后可使用相同 operationId 和原内容重试，改内容会被拒绝。审计与 SSE 不传 lease、令牌。

## 已实现补充

- 根提供 operations 查询。5 保留本人授权范围内已结束的 runs 供断线后核对结果。Agent 不读取未获授权的提案、文件、成员、私有安装和原始事件流。
- agent.heartbeat {mode:'interactive'|'scheduled'|'daemon'} 只更新该 Agent 的 clientMode 与 lastSeen 并返回 null。时间是最近联系点，不证明仍在工作。不能通过该命令启动客户端。
- automation.claim 和 automation.next 可带 resources:string[]。同一规则、接口等重叠时 run.conflicts 给出共同资源，范围外工作隐藏编号与执行人。task.integrate 传子任务 id、revision、evidence?，转待测试，仍在原验证轮次内。task.verify 需 build、round、pass、evidence，可传 criteria、code。bug.create 支持 key、build、evidence，自动关联当前任务与需求。提交后重读结果中的 run 修订。
- 技术协助 task.assist 会结束当前运行。收到协助后，原执行者可通过 automation.claim 传当前任务修订和 resumeReason，事务内调用 task.resume 并发放新租约。自动轮询不会代为解除求助。协作人或 PM 也可以通过工作项接口先解除，自动执行端再按原编号领取。
- 失败退避从 2 秒开始，按 2 倍递增，上限 300 秒。故障和复测驳回分别限次，超限交由人核对。过期不会自动转移执行权。运行中最近 20 个进度节点见 milestones，心跳不增加该列表。

## 持续取活和交接补充

- automation.release 的 run.autoAfter 及本人 queue 项的 autoAfter 是本次交回后再次自动领取该项的最早时间。默认间隔 30 秒，仅对同一受托人和当前工作生效。其他人可立即领取。claimable 仍表示有权按编号领取，automation.next 自动跳过间隔内的项。人工核对后交回不附加该间隔。
- get_project_context 可选 includeRuns=false 省略 MCP 回包中的运行历史。get_work 返回当前职责可读的 handoffs，每条含 runId、workId、workRevision、round、action、kind、by、time、summary、next、risk、evidence、reason。旧记录缺少的字段不推测。任务的 assists 包含协助结果，rounds[].checks 保留历次条款验证依据。write_handoff 及本地 handoff 事件可选填 evidence，最长 4000 字符，只传可分享的证据。
- 人工验证接管仅约束当前提交和当前复验轮次，提测与部分验证不解除。结束时最新运行在读快照中显示已交回，保留 takenBy 和原历史。新交付或复验不继承旧轮次的专属验证权。只有整体通过才清零连续驳回计数。被驳回时原负责人委托已失效，需核对后交回，原轮次记录不改写。
- 验证端报告技术故障后，真人仍可按业务权限独立验证。部分条款通过时保留本轮限制。真人完成或驳回、开发再次提交、要求复验时，原验证故障及退避不阻止新工作，旧窗口不能据此接管新构建。验证端主动交回的 30 秒间隔也仅约束同一轮验证。自动驳回超限仍由管理者核对后交回。若验证端已交回，真人驳回时发现原开发者已撤权，管理者可从待处理的运行核对后解除原分配。原始提交、复测人与证据保留。
- 验证轮次标识仅在服务端使用。旧记录缺少该标识且工作仍待验证时，须在 workRevision 后有明确的新修复、新交付或复验证据，才解除旧轮次的限制。缺陷按修订对应的 bug.fix 日志核对，任务按同一编号更高修订的 task.deliver、task.invalidate 活动或后续交付、复验时间核对。仅工作修订增加或活动移出快照不会释放原接管。证据不足时保留原限制，核对后可按原有约定交回。请求参数不变。
- 有权成员对已关闭或已撤销的缺陷执行 bug.reopen 后，原编号和运行轮次接续，故障与返工次数重新计算。旧运行的退避、自动领取间隔和接管关系不延续。新运行领取前，上一轮的失败或接管在当前快照中显示已交回，旧管理请求返回 409。原始运行记录和修复证据保留。bug.suspend 与 bug.resume 不开启新一轮，运行中或冻结时仍须先核对交回。
- 本机 MCP 子进程意外退出时，连接器重连后按原 operationId 查回执。明确未入库时按原标识和相同内容重试。适配器在同一轮先提测再验证，或先讨论再操作当前需求时，可沿用输入时的业务修订，worker 会采用本轮自己已确认的中间回执修订。直接 MCP 或 CLI 调用仍使用最新修订。明确拒绝的业务写入只在原租约仍有效时报告失败，未确认结果不自动重跑适配器。
