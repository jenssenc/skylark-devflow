# 03 · 工作项与协作引擎接口

## 本轮补缺接口 · 给 1、4、5 和协调线

沿用 act 和项目快照，下列 task 命令都带子任务 {id,revision}，返回最新任务。原有命令不带新增字段仍可用。

已对齐第 4 线 R08。新建时直接排期、从池中排期和改期只允许「进行中」「待发布」，拒绝「草拟」「已上线」「复盘」。

### R06 / R14 交回与解除预指派 · 给 1、5、协调线

- **补充给 1、5** 继续用 task.handoff，参数不变。pm/admin 可解除未领取的真实开发 Agent 预指派，含有效、已撤权、已过期、members 已无该身份的委托。按 agents 核对 owner，若有成员记录则须同 ID、非样例且为 Agent。task.assignedTo 必须等于 owner，新建任务有 assignedToId 时须核对。仅限「待领取」（有决定等待时看 resumeState）、无 claimedAt、无交付、无该任务的任何运行。保持原编号、原拆分记录和其他等待，不自动授予执行权。冻结、接管及待核对运行仍走 automation.requeue。
- 真人在办时移除会得到 HANDOFF_REQUIRED。完成后成员可移出，之后预览退回或复验驳回会重新进入待返工。该情况 pm/admin 可凭最后一轮交付 by 与 byId 核对原真人，须无 issuedBy、无同名或同 ID 的 Agent 且非样例。页面若缺少原成员仅在这类可核对的返工任务提供交回，禁止仅凭姓名交回未知身份。无需页面上送原身份字段。

- task.handoff {id,revision,checked:true,reason,summary,next,evidence?,risk?}，返回最新任务。本人或 pm/admin 核对工作区和未提交成果后交回真人持有的「待领取」「进行中」「待返工」任务，待协助时按 resumeState 判断。原因、接续摘要和下一步必填，证据和风险选填，单字段最长 4000 字符。不要填写令牌或凭据。
- 已交付待联调、待测试、已完成或无主任务不可交回。Agent 执行中、冻结、接管、失败或等待核对时保留 automation.requeue 路径，task.handoff 不代替它。交回保留编号、前置关系、原交付与验证人、协助和决策等待。owner 置空，通常为待领取，有协助或决定时保持待协助并将 resumeState 设为待领取。须经正常取活检查，绝不直接启动执行端。
- data.handoffs[] 追加 {id,runId:'',kind:'task',action:'develop',workId,workRevision,round,by,byId,time,previousOwner,fromOwner,fromOwnerId,summary,next,evidence,risk,reason,checked:true}。workRevision 为交回后的任务修订，round 为交付轮次，无交付为 0。previousOwner 与 fromOwner 都存原负责人的姓名。工作项模块向 ctx.emit 传 handoffId，公开活动只保留目标编号和修订等摘要。第 1 线按 kind 和 workId 查交接记录，MCP get_work 按职责筛选。交回不创建运行，清空个人工作树和截止时间，保留原拆分范围作为领取建议。主需求由 PM 用 requirement.schedule {id,revision,version:原版本,owner:''} 释放人工协调人。

### R15 工作范围和协商

- task.create、task.claim 可附 worktree（工作树别名，不填本机路径）、resources:string[]、resourceUntil（含时区）。范围标签可写「规则/导出权限」「表/字段」等，按去首尾空白和小写后的相同标签匹配。工作树单独匹配，显示「工作树/别名」。相同名称只提示，不拦截领取或交付。已与第 5 线对齐，受托开发端传入 workspace 时，task.claim 使用该别名作为 worktree。执行端可读 worktree、resourceUntil，不下发对方协商细节和完整历史。
- task.resources {id,revision,worktree?,resources?,resourceUntil?,reason}。任务负责人、需求协调人或 pm/admin 更新当前占用，字段省略保留，空串或空数组清除，三项全清即释放。任务保留 resourceRevision 和 resourceHistory[]，每项含 by、time、reason、worktree、resources、resourceUntil、owner、resourceRevision。完成或到期后不占用。task.claim 在前次声明到期后只采用本次提交的范围与期限，旧声明仅留作历史。
- task.negotiate {id,revision,peer:另一个任务编号,peerRevision:对方当前任务修订,state:'协商中'|'已解除',reason}。可跨同项目需求，参与任一方的负责人、需求协调人或 pm/admin 操作。双方 task.negotiations[] 追加同一记录 {id,by,time,state,reason,common:string[],left,right}，left/right 含 id、owner、resourceRevision（旧数据默认 0）、worktree、resources、resourceUntil。取这对任务的最后一条，两边 owner 与 resourceRevision 都未变且状态为已解除时收起提示。仍有重叠可再次协商。保留完整历史。完成、到期、无交集均不允许对旧提示操作。

### R17 交付依据与复验

- task.deliver 新增可选 api、schema（接口版本和数据结构版本字符串，和 environment 一样可作为共同依据）、basis:[{criterion,api?,schema?,environment?}]（逐条覆盖共同依据）。条款用 task.criteria 非空时优先，否则用需求条款，合并交付额外条款，均无时用「整体复核」。最后一轮 d=task.rounds.at(-1)，d.basis 为每条当前依据，含 criterion、code、build、api、schema、environment。d.checks[].basis 保存本次验证引用的快照。
- task.changeBasis {id,revision,build,round,kind:'api'|'schema'|'environment',from,to,reason}。pm/qa/admin 对当前交付声明一项变化。from 为旧标识，空串表示影响不明。精确匹配时仅命中条款进入 task.needsReview，未记录该类依据或无法定位范围时写 task.pendingImpact={kind,from,to,reason,by,time,...}，需人工核对，禁止直接验证通过。撤回旧签收，保留原检查和 d.invalidations[]。相关下游沿显式依赖复验。
- task.reviewImpact {id,revision,build,round,criteria:string[],reason}。pm/qa/admin 对 pendingImpact 人工圈定需复验的有效条款，至少一条，更新选中条款依据，解除人工复核，仍须独立验证。d.changes[] 保留变化和人工处理记录，含 by、time、kind、from、to、reason、criteria、state、before、after。task.verify 继续按 needsReview 选条款。已与第 1、5 线对齐，pendingImpact 时显示人工核对入口并停用通常验证，禁止执行端自动领取。受托交付可选传 api、schema、basis，读取时可见 d.basis 和历次检查依据。
- 已与 4 对齐。server/extra/gate.ts 的 verified 和产品验收共同调用 server/work/evidence.ts 导出的 evidenceCurrent(req,task)，false 时不得登记。该函数核对逐条依据和最后一次失效之后的独立检查，兼容旧交付。pendingImpact 一律禁止放行。签收撤回与 task.state、needsReview 保持现有语义。

### R11 预览反馈

- task.feedback 沿用 build、path、device、criterion、reason、region，建议同时传 round、code。criterion 从全部当前有效条款选一，包含额外交付条款，无任何条款用「整体复核」。到期时预览和反馈只读，旧构建、过期、无效条款都不得退回。反馈保存 round、code、scopeRevision 及对应依据。历史记录可读。
- 兼容旧版没有预览地址、未声明任何条款且未传 round 和 code 的文本反馈。此时正文只作 criterionNote 备注，实际条款固定为「整体复核」。正式预览页已传 round 和 code，服务端要求提交当前有效条款。有效期只限制预览和预览退回，不替代按构建核对的独立测试。

按 DEV-COORDINATION.md 调用 act(type,payload) 或 ctx.dispatch(type,payload)。除创建和查询，传当前对象 {id,revision}，再加下表字段。req、task 均为编号，人员填项目成员 name，version 为版本 name，时间为 ISO。未指派、未排期用空串。返回操作后的实体，除非另有注明。错误 400 字段、403 权限、404 不存在、409 修订冲突或当前状态不允许。冲突时保留表单，刷新最新归属和修订。项目持久化、operationId 重试及授权租约归根和 5。

## 需求与讨论 · 给 1、4 和根

| 命令 | 参数、结果和权限 |
|---|---|
| requirement.create | {title,desc?,version?,owner?,urgent?:boolean,tag?,ends?:string[],source?,criteria?:string[]}。成员可建未排期需求，直接排期、指派和加急由 pm/admin 操作。人工来源默认「人工」，采纳传 source=提案编号。返回需求，初始 revision=1、stage=待领取，version 为空时 state=待评估，否则已排期 |
| requirement.edit | {title?,desc?,tag?,ends?,urgent?,criteria?}。pm/admin 或待评估的提出人，只有 pm/admin 可改加急。标题、说明、涉及端、验收条款、设计或基线变更时，原 guide 归档到对应的 history 修订，当前正文和下载不再使用。单改标签或加急保留示例 |
| requirement.schedule | {version,owner?,urgent?}。pm/admin 排期或改期，版本必须仍开放，已否决先恢复。owner 是需求协调人，领取子任务不覆盖 |
| requirement.reject / restore | 未排期项由 pm/admin 否决 {reason} 或恢复评估。每次在 rejections 追加人员、时间、原因、否决修订和原提出人账号。恢复后保留 reason 和历史并记 restoredAt。按 authorId 或原创建记录确认收件人，离开项目、演示身份或无法确认主体时只保留记录 |
| requirement.readRejection | {id, revision, rejectionRevision}。仅原收件人可标记对应轮次已读，重复操作保留第一次 readAt。不更改需求修订或讨论水位，旧修订返回冲突 |
| requirement.claim | dev/pm/admin 或受托 plan 领取已排期、待领取的需求。已预指派仅本人可领 |
| requirement.move | {stage,reason?,owner?}。协调人或 pm/admin 可转入 受阻、待讨论、待完善、待协作、待发起人确认，写明原因和责任人，恢复回原阶段。回退写 reason。不能拖动代替领取、交付、验收或上线 |
| requirement.accept | pm/admin，{evidence?,note?}。仅已排期且全部子任务独立验证通过、无未决等待和未结阻塞可验收。写 acceptance 和 stage=已验收。上线仅归 4 |
| requirement.comment / read | comment {body} 追加 comments[{id,by,body,time}]，返回需求。read 打开讨论时标记本人已读，reads[user.id] 为已读评论条数。未读计算为 comments.slice(reads?.[user.id] ?? 0) 中非本人评论数。read 不推进业务修订。logs[{by,action,time}] 按发生顺序追加 |

## 子任务和决定 · 给 1、4、5

| 命令 | 参数、结果和权限 |
|---|---|
| task.create | {req,revision:当前父需求修订,title,end,desc?,owner?,dependsOn?:string[],criteria?:string[],key?,resources?:string[]}。已排期需求 pm/admin 或协调人拆分，按项目共用编号，返回子任务。指派时保存 assignedTo 与 assignedToId。仅指派给真人且前置已满足时直接进行中，其余待领取。Agent 拆分不指派他人。dependsOn 为已存在的同需求任务编号，key 可在父项内幂等复用 |
| task.claim | {id:子任务编号,revision:子任务修订,resources?:string[]}。dev/admin 或受托 develop。前置完成、无其他等待才可领。待返工保留原 owner，原人可直接再交或重新领取 |
| task.deliver | 仅执行本人 {code,evidence,build?,preview?,environment?,path?,device?,risk?,repo?,criteria?}。code 提交标识，evidence 自测说明，均必填。build 默认 code。进入待联调，可直接独立验证，可先 task.integrate 转待测试 |
| task.assist / resume | 执行人 {helper,reason} 请求另一成员协助，保留 owner，写 helper、reason 和待协助。协作人、执行人或 pm/admin 用 resume {reason?} 解除本次求助。其他等待仍有效 |
| task.verify | qa/admin 或受托 verify，禁止本人复测。{pass:boolean,evidence,build?,round?,code?}，可带当前构建、轮次和提交校验。通过已完成，驳回待返工。task.rounds[] 追加 {round,code,build,evidence,by,time,pass?,verdict?,tester?,testedAt?,...}，顶层 code、build、evidence 保留最近交付 |
| decision.create | {req,revision:父需求修订,task?,tasks?:string[],title,options:string[],reason?,against?,evidence?,dueAt?}。执行人、协调人或 pm/admin 提问。可一次关联多任务。返回决定 {id,req,task?,tasks,title,options,state:'待决策',by,time,revision,...} |
| decision.resolve | pm/admin 传 {id:决定编号,revision:决定修订,answer,reason?,evidence?,review?}，answer 为 options 之一。返回决定，state=已解决，含 answer、resolvedBy、resolvedAt、ready:string[]、blocked:string[]。仅解除该决定等待，不替执行人开工 |
| decision.resolveGroup | pm/admin 传 {decisions:[{id,revision},...],answer,reason,evidence?,review?}。同一项目中选择 2 至 50 条问题、备选方案相同的待决请求，可跨需求。共同理由必填，改判须单独处理。任一请求修订过期或所属范围失效则整组拒绝。返回 {decisions,ready,blocked}，每条决定独立保留、grouped 保存整组编号，汇总按解除全部所选等待后可继续或仍受阻的任务编号去重 |

- 所有子任务变更更新父需求 revision、updated 和日志。子任务 revision 单独递增，不传父修订代替。task.negotiate 仅向运行中任务附加协商记录，保留该任务的执行修订，避免协商中断客户端。每次 task.create 后重读父修订。父项按当前任务汇总为进行中、待协作、联调中、待测试。全部任务已完成时等待 PM 验收，绝不自动签字。
- 5 调用 requirement.claim 或 task.claim 后按原对象继续执行，verify 不改开发 owner。任务等决定时 state=待协助，pendingDecisions 是未结决定编号，独立求助看 helper。答复仅解除相应等待，恢复原状态。自动队列应同时排除未完成 dependsOn、待协助及父项人工暂停。守卫按自动化接口执行。4 验收和版本检查均检查关联需求、任务及项目级阻塞 Bug，挂起仍阻塞。版本检查可用 stage=已验收、tasks 全部已完成及 code、evidence 和独立验证轮次。
- 进度、扩展命令、实测和待协调事项见 [3.md](3.md)。
## 细节补充 · 给 1

- 人工暂停用 requirement.move {id,revision,stage,reason,owner?}，写 r.hold={stage,from,by,time,owner,reason}。等待责任人 owner 默认当前协调人或操作者，「待发起人确认」默认提出人。恢复传 stage=r.hold.from，服务端重算后返回实际阶段。子任务求助产生的待协作由 task.resume 解除。进入待测试可从联调中用 move 提测或逐项 task.integrate {id,revision,evidence?}。已验收回退到待测试仅 PM 填 reason。支持同列排序，pm/admin 用 move {id,revision,stage:当前列,before:下一需求编号或空串} 调整 requirements 数组相对顺序，不可跨版本、跨列插队。
- requirement.create/edit 可传 baseline、design 预览 URL、attachments:[{name,url}]。task.deliver 可附 preview 和 expiresAt，地址限 https 或本机 http。当前预览看 task.rounds.at(-1)，历次自测、独立验证 checks、反馈 feedback、复验 invalidations 均保留。task.feedback {id,revision,build,reason,path,device,criterion,region?} 由 pm/admin 对当前构建打回待返工，旧验收同时失效。task.invalidate {id,revision,reason,criteria?:string[]} 由 pm/qa/admin 从已完成退回待测试，复验范围为 task.needsReview，省略 criteria 时复核全部。task.verify 可带 criteria 表示本次覆盖条款，默认全部待复验条款。改需求实质内容或改期会撤回签收、更新相关任务修订并要求复核。未改正文仅切加急不撤回。
- decision.create 可提供 supersedes 指向同需求已解决决定。决定未结时，涉及任务 pendingDecisions，整条需求提问时 r.pendingDecisions。范围实质变化后需核对新决定修订再答复。

## 联调后的约束与查询

- task.dependencies {id,revision,dependsOn:string[]} 由 pm/admin 或需求协调人修改尚未开工的任务，拒绝自环、传递环和其他需求的编号。task.claim 可带 resourceUntil（含时区），占用超期只解除范围提示。task.create 指派开发端时要求有效 develop 授权。指定前置项尚未完成或指派给 Agent 时保持待领取，owner 为预留人。task.invalidate、task.feedback 会沿明确前置关系使依赖该交付的验证进入复验，保持无关任务的已有验证。人工批量提测和预览退回需先交回相应执行权。
- 验收签收记录 acceptance 和历史 acceptances 保存签收时的 version、scopeRevision、各任务 id/code/build/round/tester。交付、验证和日志带 byId，受托操作同时保留 issuedBy。task.round 为最近交付轮次。采纳必须由 proposal.adopt 或 proposal.batch 发起，内部使用 [Symbol.for('devflow.proposal')]: row 传递同一提案引用。HTTP 直接创建不填写 source。
- 补充 requirement.list 用于真人成员分页查询。可选 {scope:'all'|'pool'|'scheduled',version,q,stage,state,end,tag,owner,author,urgent:boolean,unread:boolean,page,pageSize}，提出人字段可用 by，page 从 1 起，pageSize 默认 50、最多 200。返回 {items,total,groups,unread,page,pageSize}，items 包含当前页需求及本人 unread，groups 以排期阶段或池状态计数，total、groups、unread 均按全量匹配范围计算。现有页面继续直接使用项目快照。
- 需求协调人限 dev、pm、admin 或持有 plan 的有效执行端，任务开发人限 dev、admin 或持有 develop 的有效执行端。协助和人工等待的责任人可选其他项目成员。演示身份仅用于展示原记录。变更授权、核验负责人和授予新任务均以当前项目快照为准。
