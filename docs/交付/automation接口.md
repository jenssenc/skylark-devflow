# 第 5 线 · Agent、自动化与 MCP 接口

与 DEV-COORDINATION.md 同用。时间均为 ISO 字符串，项目内用原对象 id，owner、agent 为成员 name。前端调用 act(type,payload)，由根加 operationId，返回下列实体。所有命令均按项目事务串行，失败整笔回滚，禁止吞掉子命令异常。

## 给根和 2

- 仍用 issueAgent({name,capabilities,expiresAt})、revokeAgent(id)。根写 agents、members 和身份表，保留已撤销记录。写入 issuedBy（人类成员 id）和 issuedByName。仅 admin/pm 签发、撤销。禁止代理再次授权。撤销时在同事务调用 5 导出的 revokeRuns(ctx,agentId) 立即冻结未结束运行。GET、SSE、幂等结果重放也要重验授权。根在 GET 副本上调用 publicData(ctx)，每次 dispatch（含嵌套）先 guard(ctx,type,p)。
- capabilities（5 导出 CAPABILITIES）为字符串数组，精确枚举 plan 拆分需求、develop 开发子任务、fix 修复 Bug、verify 独立验证任务及 Bug、maintain 执行维护、report 报告 Bug。读取随上述权限按对象裁剪。无通配符，无 PM 验收/发布权限。前端支持多选。每位 Agent 单独签发，不共享令牌。
- automation.policy {id:'default',revision:0,mode:'manual'|'mixed'|'auto',paused?:boolean,leaseSeconds?:number,maxMinutes?:number,maxConcurrent?:number,maxRetries?:number,versions?:string[],ends?:string[],capabilities?:string[]} → policy。初始 policies=[]，默认 manual，首次 revision=0，之后传 policies[0].revision。空 versions/ends 不限，capabilities 缺省全选，空数组禁用。默认租约 120 秒、单轮 60 分钟、项目并发 4、重试 2 次。manual 停止新取活并冻结存量执行权，mixed 仅按编号主动领取，auto 可无人轮询。paused=true 冻结现有运行，解除后需核对再入队。修改规则按新权限重查。仅 admin/pm。
- automation.maintenance {source,key,title,desc?,dueAt?,version?,end?} → maintenance，按 source+key 在项目内去重，默认立即到期。admin/pm/dev。maintenance[] 有 id,title,desc,source,key,dueAt,version,end,owner,state,revision,updated,evidence?，状态 待领取/进行中/已完成。
- automation.pause / automation.takeover / automation.requeue 均传 {id:运行id,revision:运行修订,reason:string} → run。pause 立即冻结。takeover 与 requeue 必传 checked:true 表示人工已核对旧进程、工作区和未提交成果，可加 summary,next。接管转给操作人，交回恢复同编号队列。admin/pm 可管理，dev/qa 可按岗位接管、交回本人的工作。automation.complete {id:维护项id,revision,evidence:string} 供接管人完成维护。
- runs[] 从末尾看最近。字段 id,revision,kind:'requirement'|'task'|'bug'|'maintenance',workId,title,action:'plan'|'develop'|'fix'|'verify'|'maintain',agentId,agent,issuedBy?,round,policyRevision,state,startedAt,updated,expiresAt,heartbeatAt,progress,next,risk,reason,workspace?,endedAt?,takenBy?。state 为 运行中/已暂停/状态未知/已撤销/已接管/已交回/已失败/等待中/已完成。只有 运行中 消耗并发。心跳不更新业务进展。handoffs[] 包含 id,runId,workId,by,summary,next,risk,time。无页面能启动外部客户端。lease 不下发给前端，GET 只读派生超期状态。

## 给 3、4

领取由 5 在同一事务内同步 ctx.dispatch('requirement.claim'|'task.claim'|'bug.claim',{id,revision})，复测不改原 owner。要求 3/4 在授权后允许 actor.kind='agent' 以本人身份进行下列技术动作，自身仍做对象级和状态校验。人类走原接口。5.guard 阻止第三方抢占已持有或冻结的执行权。接管/交回由 5 核对并变更原 owner、state 和修订并发事件，验证类不改开发 owner。字段见 [工作项](work接口.md) 和 [扩展业务](extra接口.md)。

- 需求拆分逐个 task.create {req,revision:当前父修订,title,desc,end,...}，依赖及验收标准按 work接口。任务 task.deliver/verify/assist/resume，产品等待 decision.create，需求 requirement.comment。任务归属者与独立测试者分开，驳回凭原 owner 重新进入队列。决定答复后仍核查其他等待、依赖、阻塞缺陷和当前归属。
- bug.create/claim/fix/retest，关联 req/task 由 5 核对，独立复测不可是修复者。驳回保留原修复者，复测结果按轮次追加。5 不代签或越过发布门槛。

## 给外部客户端

使用根的项目 GET 和 POST commands。Agent 业务写入统一通过下述 automation.* 进入，与人工使用同一条 ctx.dispatch 和数据库事务。Agent 禁止裸调其他模块、管理命令、指定其他身份或传入任意命令。GET 副本提供 queue（可领取和等待原因），只含授权上下文。

- automation.claim {kind,id,revision,action?,workspace?,resumeReason?} 或 automation.next {actions?:string[],workspace?} → {run,lease,item}，自动无活返回 null。workspace 仅本地别名。租约只通过首次结果和同一授权操作重试返回。
- 运行命令均带 {id:run.id,revision:run.revision,lease}。automation.renew 续租，automation.progress 加 {progress,next?,risk?}，automation.handoff 加 {summary,next,risk?}，automation.fail 加 {reason,retryable?}，automation.release 加 {reason}。返回 run，后续用最新 revision。冻结、超期、失联或撤权后旧租约不可续、不可回写。
- automation.execute 另加 {command,payload}。command 为 plan（payload={revision:需求修订,tasks:[...]}）、task.deliver/verify/assist/integrate、decision.create、requirement.comment、bug.create/fix/retest、maintenance.complete。payload 为对应业务对象参数，必须带业务修订（创建例外）。返回 {run,result}。交付/送测、验证、等待、拆分等结束本轮并释放槽位。技术动作与 PM 签收分别记录。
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
