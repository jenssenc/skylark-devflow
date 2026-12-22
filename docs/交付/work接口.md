# 03 · 工作项与协作引擎接口

按 DEV-COORDINATION.md 调用 act(type,payload) 或 ctx.dispatch(type,payload)。除创建和查询，传当前对象 {id,revision}，再加下表字段。req、task 均为编号，人员填项目成员 name，version 为版本 name，时间为 ISO。未指派、未排期用空串。返回操作后的实体，除非另有注明。错误 400 字段、403 权限、404 不存在、409 修订冲突或当前状态不允许。冲突时保留表单，刷新最新归属和修订。项目持久化、operationId 重试及授权租约归根和 5。

## 需求与讨论 · 给 1、4 和根

| 命令 | 参数、结果和权限 |
|---|---|
| requirement.create | {title,desc?,version?,owner?,urgent?:boolean,tag?,ends?:string[],source?,criteria?:string[]}。成员可建未排期需求，直接排期、指派和加急由 pm/admin 操作。人工来源默认「人工」，采纳传 source=提案编号。返回需求，初始 revision=1、stage=待领取，version 为空时 state=待评估，否则已排期 |
| requirement.edit | {title?,desc?,tag?,ends?,urgent?,criteria?}。pm/admin 或未排期提出人，只有 pm/admin 可改加急。保留编号和来源 |
| requirement.schedule | {version,owner?,urgent?}。pm/admin 排期或改期，版本必须仍开放，已否决先恢复。owner 是需求协调人，领取子任务不覆盖 |
| requirement.reject / restore | 未排期项由 pm/admin 否决 {reason} 或恢复评估。否决原因保留于 reason 和历史 |
| requirement.claim | dev/pm/admin 或受托 plan 领取已排期、待领取的需求。已预指派仅本人可领 |
| requirement.move | {stage,reason?,owner?}。协调人或 pm/admin 可转入 受阻、待讨论、待完善、待协作、待发起人确认，写明原因和责任人，恢复回原阶段。回退写 reason。不能拖动代替领取、交付、验收或上线 |
| requirement.accept | pm/admin，{evidence?,note?}。仅已排期且全部子任务独立验证通过、无未决等待和未结阻塞可验收。写 acceptance 和 stage=已验收。上线仅归 4 |
| requirement.comment / read | comment {body} 追加 comments[{id,by,body,time}]，返回需求。read 打开讨论时标记本人已读，reads[user.id] 为已读评论条数。未读计算为 comments.slice(reads?.[user.id] ?? 0) 中非本人评论数。read 不推进业务修订。logs[{by,action,time}] 按发生顺序追加 |

## 子任务和决定 · 给 1、4、5

| 命令 | 参数、结果和权限 |
|---|---|
| task.create | {req,revision:当前父需求修订,title,end,desc?,owner?,dependsOn?:string[],criteria?:string[],key?,resources?:string[]}。已排期需求 pm/admin 或协调人拆分，按项目共用编号，返回子任务。未指派待领取，指派给真人进行中。Agent 拆分不指派他人。dependsOn 为已存在的同需求任务编号，key 可在父项内幂等复用 |
| task.claim | {id:子任务编号,revision:子任务修订,resources?:string[]}。dev/admin 或受托 develop。前置完成、无其他等待才可领。待返工保留原 owner，原人可直接再交或重新领取 |
| task.deliver | 仅执行本人 {code,evidence,build?,preview?,environment?,path?,device?,risk?,repo?,criteria?}。code 提交标识，evidence 自测说明，均必填。build 默认 code。进入待联调，可直接独立验证，可先 task.integrate 转待测试 |
| task.assist / resume | 执行人 {helper,reason} 请求另一成员协助，保留 owner，写 helper、reason 和待协助。协作人、执行人或 pm/admin 用 resume {reason?} 解除本次求助。其他等待仍有效 |
| task.verify | qa/admin 或受托 verify，禁止本人复测。{pass:boolean,evidence,build?,round?,code?}，可带当前构建、轮次和提交校验。通过已完成，驳回待返工。task.rounds[] 追加 {round,code,build,evidence,by,time,pass?,verdict?,tester?,testedAt?,...}，顶层 code、build、evidence 保留最近交付 |
| decision.create | {req,revision:父需求修订,task?,tasks?:string[],title,options:string[],reason?,against?,evidence?,dueAt?}。执行人、协调人或 pm/admin 提问。可一次关联多任务。返回决定 {id,req,task?,tasks,title,options,state:'待决策',by,time,revision,...} |
| decision.resolve | pm/admin 传 {id:决定编号,revision:决定修订,answer,reason?,evidence?,review?}，answer 为 options 之一。返回决定，state=已解决，含 answer、resolvedBy、resolvedAt、ready:string[]、blocked:string[]。仅解除该决定等待，不替执行人开工 |
| decision.resolveGroup | pm/admin 传 {decisions:[{id,revision},...],answer,reason,evidence?,review?}。同一项目中选择 2 至 50 条问题、备选方案相同的待决请求，可跨需求。共同理由必填，改判须单独处理。任一请求修订过期或所属范围失效则整组拒绝。返回 {decisions,ready,blocked}，每条决定独立保留、grouped 保存整组编号，汇总按解除全部所选等待后可继续或仍受阻的任务编号去重 |

- 所有子任务变更更新父需求 revision、updated 和日志。子任务 revision 单独递增，不传父修订代替。每次 task.create 后重读父修订。父项按当前任务汇总为进行中、待协作、联调中、待测试。全部任务已完成时等待 PM 验收，绝不自动签字。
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
