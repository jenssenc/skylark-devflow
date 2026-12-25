# DF · 研发协作平台 · 开发任务

[文档导航](../文档导航.md) · [需求](DF-研发协作平台-需求.md) · [开发记录](DF-研发协作平台-开发记录.md) · [协作接续](DF-研发协作平台-协作接续.md) · [设计总览](../UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html)

[WH-10 开发排期](../WH-研发工时与投入分析/WH-研发工时与投入分析-开发任务.md#test-date)　DF-05、06、14 提供需求领取、改期记录、项目通知、整单提测和受托拆分入口。

[任务表](#tasks) · [架构](#architecture) · [对象](#objects) · [工作项接口](#work) · [提案、Bug、版本与技能](#extra) · [自动化](#automation) · [外部 Agent](#agent) · [PM 设计对应的验收](#pm-plan)

<a id="tasks"></a>
## 本地集成范围

DF-01～20 的实现与验收按下表逐项核对。每一项的测试入口见 [验收对照](DF-研发协作平台-开发记录.md#coverage)。[整体验收](DF-研发协作平台-开发记录.md#local) 区分设计稿、真实数据库、受控外部执行端和实际生产接入。界面映射见 [UXD 任务表](../UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md)。

| 编号 | 关联 | 负责岗位 | 输入与输出 | 验收与依赖 |
|---|---|---|---|---|
| DF-01 | R01、R10 | 平台 | 成员关系、项目上下文、角色和对象级权限 | 先做。换项目无旧缓存，越权直链无对象事实 |
| DF-02 | R02、R04、R05 | 服务端 | 需求编号、状态、版本引用、事件、未读水位 | 依赖 01。重复创建、并发改期、分页计数、撤销回滚测试 |
| DF-03 | R04、R08 | 产品与研发 | 未排期池、版本目录、排期命令 | 依赖 02。否决按提出人逐轮通知，恢复后保留原因。同一需求不可同时出现在池与当前版本 |
| DF-04 | R03 | 产品与数据 | 期次、提案导入、证据、人工评审与入池 | 依赖 03。文件去重、待评估、重复采纳和批量部分失败 |
| DF-05 | R02、R05 | 前端与研发 | 看板与列表、迭代正文、讨论、附件、记录 | 依赖 03。查询同源、拖放失败还原。看板与列表复用甘特表的放大交互，核对同屏可见量、内层弹窗优先退出、详情返回后放大状态及焦点和滚动恢复 |
| DF-06 | R05、R06 | 协作研发 | 拆分、并发领取、交付、协作、待办聚合 | 依赖 05。双人领取仅一人成功，回退不丢证据 |
| DF-07 | R07 | 测试与研发 | 缺陷、修复与复测 | 依赖 06。阻塞独立于优先级，退回可追溯 |
| DF-08 | R08、R03 | 发布负责人 | 反查、须知修订、签收、发布登记、提案复盘 | 依赖 04、07。范围过时、未核对回退或实际发布时拒绝登记，再次登记不重复 |
| DF-09 | R09 | 平台与技能维护人 | 技能范围、版本、最小授权、个人安装和撤销 | 依赖 01。全局定义跨项目可见。各项目分别核对版本、授权主体、期限和使用次数 |
| DF-10 | R01～R10 | 联合验收 | 贯穿全程的两角色测试、异常、无障碍、对图 | 依赖全部。保存测试项目、版本、构建号、截图和失败重试结果 |
| DF-11 | R11 | 前端与测试 | 需求基线、设计、候选预览和圈选反馈 | 已验证受控预览、过期只读、退回和复验。外站需允许内嵌 |
| DF-12 | R12 | 产品与协作 | 待决定、合并答复、改判和影响 | 置顶、转交、补证、到点复看、同题跨需求答复。通知与回执单列 |
| DF-13 | R13 | 版本负责人 | 范围预演、延期、替换、执行者与回退比较 | 按实际空闲、委托、依赖和阻塞重算可并行项。缺少工时不推算日期 |
| DF-14 | R14 | 接入与协作 | 自动领需求、开发、修复、维护、独立验证和接管 | 项目和单项策略、无人派单、周期维护、限费、撤权、预指派解除、人工交回与真实进程续领 |
| DF-15 | R15 | 研发 | 前置与后续依赖、资源占用和重叠提示 | 拦截循环，过期声明不占用，语义相似性依赖参与者声明 |
| DF-16 | R16 | 技能维护人 | 草案、用例回放、版本、授权变更与统计 | 核对版本及增权，外部技能运行和成本数据由执行方提供 |
| DF-17 | R17 | 测试 | 条款、构建和验证轮次 | 复验沿硬依赖传递，旧结论保留，发布重核有效性 |
| DF-18 | R18 | 项目成员 | 从决定理由回查提案、交付、版本与复盘 | 成员按本项目记录追溯。Agent 须单独开放历史，按当前授权逐次裁剪 |
| DF-19 | R19 | 产品 | 基线、目标、保护指标与上线观测 | 绑定发布事实，区分零与缺测，不替代线上分析 |
| DF-20 | R20 | 联合验收 | 用本机 DevFlow 跟进项目记忆改进 | 已跑隔离项目和实际构建，未在生产团队跨周期试用 |

<a id="efficiency"></a>
### 协作提效实施顺序

按[三批需求](DF-研发协作平台-需求.md#efficiency)逐批核验，沿用原任务依赖。界面见 [UXD 原工作流](../UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md#efficiency)。

1. 第一批 DF-02、05～07、11、14。创建保留标题和可选正文。task.create 支持真人传入 items，每行独立标题和方向，同一操作、同一父修订、同一事务，失败不留下半批。继承父条款，显式子条款优先。报错按当前关联重算可编辑预期、标题和构建，换关联清除旧推断。交接只预填可核实的事实，不代勾核对。
2. 第一批 DF-02、05、17。连续评论保留已读校验，允许期间没有业务写入的编辑、拆分和提问继续。标题末尾中文句号变动保留验收、场景和证据。真实条款、构建或权限变化沿用原门槛。
3. 第一批 DF-06、10、12。全部待办按阻塞、需本人处理、可领取分层，同级保留原次序。动态按对象合并展示最近动作和次数，讨论、决定、补证与否决独立计数，保留原历史。「我的任务」先沿用原角色与实际事项判断，默认保留其中的空分类。只有本人开启精简时才额外收起空分类，始终保留全部待办与我发起的，筛选条件不改变可见分类。
4. 第一批 DF-12、14、15。任务入口预选当前项，需求入口有未完成任务时默认仅提问。明确全局等待才停整条，旧调用保留原语义。验证真人、执行队列与版本预演一致，未决不得产品验收。权限、移交、回执和自动取活仍分开。
5. 第二批依赖第一批。DF-05～08、11、12、14、18 按原消息引用、授权事件去重、差异与交接摘要顺序接入。核对重试、撤权、旧构建、离线恢复、问答引用和无外部接入的人工路径。不得从心跳推算进度或代签发布。
6. 第三批依赖第二批。DF-03、11、15～20 先固定脱敏场景和版本，再核对跨端分歧，最后复用缺陷、回归与技能案例。相似标题不自动合并，不重放有副作用的线上操作。以独立试点核对原指标，保留缺证项。

**第二批实施与核对**

- DF-05～08、11、12。`discussion.convert` 按当前人、原评论与目标修订，在项目事务内复用任务、协助、决策与答复、缺陷、验收条件和排期命令。仅关联依据要记录当轮构建。按评论、动作和目标防重复，返回关联记录，拒绝跨需求与越权操作。
- DF-07、14。开发者选定任务事件文件，受托端用现有执行权调用 `sync_activity`。[接入与样例](../../connector/README.md#activity)区分本机 Git、上游核实的 GitHub 事件与正式交付。检查失败、过期或手改提交时撤掉不适用的建议，手动编辑优先。
- DF-06、12、18。个人变化按账号、项目和查看位置记住本机事件游标，与已读签收分开。合并后回到任务、决定、缺陷、版本或讨论。项目记忆按可见数据回答常用问题，显示能追溯的原对象。缺数据时保留未知。

**第三批实施与核对**

- DF-03、11、15、17、18。记录只从当前预览接收预定义操作标签。保存时核对项目、任务、范围、当前轮次、提交、构建、有效期和条款。保留原场景，换关联清理派生内容。按同条款与同名接口或数据结构的版本对照，差异只作提示。
- DF-11、16～20。原缺陷可补充复现并保留旧结论。只有带构建或提交且独立复测通过的轮次可进入回归案例。当前 Skill 版本实际使用过的任务若关联同一缺陷至少两轮复测失败，可预选为改进素材。复测、回放和审批仍走原入口。试点效果按原范围单独核实。

## 已采用的规则

1. 按需求产品验收，版本登记覆盖完整计划范围。未解除的阻塞不能放行。只读预演不改变排期。
2. 项目默认纯人工。PM 或管理员签发有限委托，技术复核与提交身份分离。签收、合入、部署不会随 Agent 委托自动授予。
3. 提案导入采用结构化 JSON。按源编号核对跨期引用，批量返回逐项结果。详见 [可导入示例](../../src/extra/proposal-example.json)。
4. Skill 的安装和撤销是平台内版本与授权记录。实际使用以客户端、来源和运行环境为准。管理员只在当前项目管理成员及权限。

<a id="architecture"></a>
## 技术选型与架构

### 1. 当前选择

采用独立 Git 单仓库、模块化单体和独立外部执行端。领取、任务依赖、验证、返工、撤权与版本验收都要读同一项目的最新状态。首版把这组写操作放在一个 PostgreSQL 事务里，保证其中任何一步失败都不会只更新一半。浏览器、人工 API 和 Agent 走相同的业务命令。

| 层次 | 已用技术 | 理由与代码 |
|---|---|---|
| 浏览器 | React 19、严格 TypeScript、Vite 8、TanStack Query 5 | [客户端](../../src/client.tsx) 按身份与项目缓存，项目参数和哈希定位对象。切项目取消旧请求，重新核对成员资格 |
| 视觉 | ZELO UIArc、platform-admin、Radix UI、Lucide、Motion | [统一入口](../../src/ui.tsx) 复用看板、弹窗、选择和主题，保留原有横向导航 |
| 同源服务 | Node.js 24、Fastify 5、Zod 4、HTTP JSON | [API](../../server/api.ts) 管登录与请求边界，[应用命令](../../server/projects.ts) 调用业务模块。开发模式由 Vite 代理，构建后通过 @fastify/send 提供产品入口及静态资源，接口与页面同源 |
| 数据 | PostgreSQL 17、pg、[SQL 迁移](../../server/migrations/) | 身份、会话、项目成员、操作回执和审计事件有独立表。每个项目用一行 JSONB 保存工作状态，先获得项目行锁再校验并写入 |
| 通知 | SSE 修订通知、查询刷新、外部客户端轮询 | SSE 向浏览器发送项目与全局技能目录修订号，连接中断后重新获取授权快照。无可领工作时跳过写入 |
| 自动化 | MCP SDK、stdio、CLI、常驻或定时 [worker](../../connector/worker.ts) | 按委托生成工具列表，外部进程负责工作区、代码、构建和验证。服务端无模型依赖 |
| 验证 | node:test、Playwright、隔离 PG、[CI 配置](../../.github/workflows/verify.yml) | 在真实数据库上测试事务和并发，浏览器核对前端，独立子进程验证断线与重启 |

### 2. 职责与进程边界

| 位置 | 拥有的职责 | 必须避免 |
|---|---|---|
| 项目与身份 | 成员、外部主体、角色、委托、项目策略和权限有效期 | 客户端自报的角色成为授权依据 |
| 提案与产品决策 | 来源、审核、版本目标、决策、反例、复盘 | 把 Agent 建议或估值直接当作已批准目标 |
| 工作与协作 | 需求、拆分、依赖、指派、领取、讨论、未读、协助和待办 | 按页面各存一份需求，Agent 另建一套看板 |
| 自动化协调 | 依据现有记录生成可领清单、核对执行权、重试、暂停、接管和事件投递 | 在服务进程内执行外部 Agent 产出的任意代码，或用客户端心跳代替工作进度 |
| 质量与发布 | Bug、验证轮次、证据有效性、版本范围、发布检查和历史事实 | 把登记上线当成实际部署，将计划范围当作构建内容 |
| Skill、接续与审计 | 技能定义、授权、改进、决策引用、操作留痕和交接 | 把个人凭据或整段私人对话写入日志和知识索引 |
| 外部执行端 | 模型与订阅、持续运行、独立工作区、实际开发、检查与提交 | 直连业务库、冒充委托人或把一个项目的上下文复用到另一项目 |

### 3. 一次领取怎样完成

1. 真人提交 task.claim，外部 Agent 通过 claim_task 或 claim_next 请求执行权。服务解析会话、项目和当前角色。Agent 还要满足委托、动作、策略和工作范围。
2. 对同一项目的写操作获取项目行锁。在锁后复核身份、项目成员和对象修订。检查已有操作回执，再根据最新归属、执行权和依赖决定能否领取。
3. 命令同步修改同一份状态，嵌套操作沿用相同上下文。项目修订、事件和写入回执同时提交。持锁期间不调用远程接口，不等测试、模型或用户输入。独立项目不共用这把行锁。
4. 客户端收到新修订后重新查询。重复提交沿用相同 operationId 和输入。相同标识承载不同输入时返回冲突。撤权和接管后，旧执行端无法继续写入。MCP 子进程退出可由仍在线的客户端重连并先查回执。
5. 技术交付、独立验证、产品签收和发布登记分别记录。登记时再次计算版本范围、验证明细、阻塞和须知确认。服务端按最近检查范围核对回退与实际发布确认，历史快照保留当时构建、确认人和验收证据。

### 4. 授权和跨项协作

- MCP、CLI 与常驻执行端使用同一套动态工具和业务命令。领取和里程碑由 PostgreSQL 事务串行核对。客户端轮询生成到期维护实例，离线多期合并。单项规则取父级和本项允许范围的交集。时长、并发和重试有独立限制，费用只能按执行端回报的同一单位累计，未知保留为空。
- [全局目录](../../server/catalog.ts) 的 df_skill_registry 只保存发布人和目录修订，df_global_skill 保存显式发布的公开字段。发布时在项目锁之后锁定目录，安装与使用复核目录修订。跨项目更新不重写所有项目。缓存失效后重新核对，回退到同一版本也不能恢复旧授权。
- [答复记录](../../server/decision-notices.ts) 按收件人和决定修订去重。[项目记忆](../../server/project-memory.ts) 要有单独委托。每次读取用最新规则裁剪工作、决定、提案和构建。缩小范围后，客户端必须按新的上下文工作。
- 评审样例使用 devflow_review_020 独立 schema，启动时明确设置 search_path，不回退到 public。启动器拒绝外接库和生产模式。它与原开发库的样例、用户及项目状态独立。

### 5. 当前容量和演进条件

- 当前适用于小团队试用。快照读取、前端筛选、项目级写入与每个 SSE 连接的修订查询都会随项目增长产生开销。先测快照字节、锁等待、数据库写入量和命令延迟。在单项目并发变大时优先把运行租约、心跳、工作项及证据拆到关系表，保留命令契约与乐观修订。大规模吞吐量没有实测数据。
- 审计事件按事务写入 df_event。页面只保留最近 300 条活动，业务历史在各自对象上。当前没有向第三方投递事件的承诺。需要可靠的外部通知时再引入事务发件箱、消费游标和重放策略。
- 附件和预览使用外部链接与有效期，内嵌还受目标站点策略限制。对象存储、真实仓库合并、CI 构建和部署由团队环境决定。平台登记实际发布，版本预演无法得出的迁移风险或开关状态显示为未知。
- 独立服务的运行目录、环境、首次账号与数据库恢复见 [项目说明](../../README.md)。本机测试采用私有套接字。外部数据库只允许 DevFlow 专用库。源码中的 Sites 文件服务于静态资源交付。

<a id="objects"></a>
## 对象与操作约定

以下为业务对象和验收口径。存储结构见 [实际迁移](../../server/migrations/)，对象可以作为项目快照的子项保存。接口以 [工作项](#work)、[扩展业务](#extra)、[自动化](#automation) 为准。参见 [实现架构](#architecture)、[全自动开发工作流](DF-研发协作平台-需求.md#auto) 与 [工具设计](#agent)。

### 归属和唯一性

| 对象 | 主要内容 | 关系与约束 |
|---|---|---|
| 项目、成员 | 项目 ID、编号前缀、时区、成员、角色、授权起止 | 范围先于查询。展示名可变，稳定 ID 用于引用 |
| 提案文件、提案 | 来源标识、期次、提交人、原文引用、观察、估算、方向、影响、成本、优先级、建议、状态 | 一期多条。原始文件与评审版本分离，采纳关联需求 ID |
| 需求 | 编号、来源、标题、正文、提出人、负责人、端、标签、优先标记、阶段、版本 ID、修订号 | 未排期版本为空。需求和子任务共用项目编号空间，禁止循环引用 |
| 子任务 | 父需求、端、指派与领取时间、阶段、交付证据 | 归属一个父需求，版本随父项变更，保留历史 |
| 讨论、附件、事件 | 对象 ID、读者范围、作者与受托方、发生时间、内容或前后值 | 编辑讨论不改变操作留痕。已读水位按成员与对象分开维护 |
| 缺陷 | 关联对象、复现条件、预期、实际、优先级、阻塞、报告人、修复人、复测人、证据 | 必须能定位项目，关联任务时推导需求，复测轮次追加保存 |
| 版本、交付 | 版本号、计划时间、范围快照、须知修订与确认、发布时刻、提交标识 | 项目和版本号唯一。一个提交可能对应多任务，反查不可强制一对一 |
| 技能、安装 | 类型、维护者、范围、来源、版本、授权项、安装人、状态 | 定义和安装分开。存授权引用，任何普通读模型均不返回私密值 |
| 执行主体、委托 | 人或外部 Agent、委托人、项目、动作、有效期、撤销时间 | 记录实际执行者和代表谁执行。项目权限、委托、当前任务范围取交集 |
| 自动化规则 | 适用工作、准入条件、可执行动作、预算、并发、重试上限、升级人、修订 | 沿用原需求、任务和缺陷，维护更新用任务类型区分。规则变更后重新核对执行资格 |
| 执行权、运行 | 工作类型与 ID、执行者、轮次、期限、策略修订、工作区、心跳、实际进展、下一步 | 同一可独立领取的工作同一时刻至多一个有效执行权。整条需求的协调权与子任务的开发权分别核对 |
| 依赖、占用、协助 | 前置项、资源或规则、影响范围、等待原因、原阶段、责任人 | 排除循环。硬依赖影响可领取性，语义重叠只提示。解除一条等待不能清除其他阻塞 |
| 产品决策 | 问题、可选方案、支持与反对依据、适用修订、相关任务、裁决人、结论、复看条件 | 同一决定可关联多项等待。新结论追加并指向被替代项，旧结论可追溯 |
| 产物、验证轮次 | 需求修订、验收条款、仓库、提交、候选构建、环境、验证者、结果、有效性 | 交付和验证分离。验证结论不覆盖，受影响的证据另标需复验，保留失败和退回历史 |
| 实际发布、发布明细 | 计划版本、构建、不可变范围、签收、用户可见时间 | 计划范围可变。一次发布可以包含多个需求，一个版本可保留多次发布记录 |
| 复盘、接续 | 目标、基线、分母、窗口、实测、限制、后续决定、来源引用 | 来源权限逐项检查。缺测与零分开，记录已验证和仍未验证的工作 |

### 操作前后应保持的事实

| 操作 | 提交前 | 成功 | 失败或重试 |
|---|---|---|---|
| 采纳 | 仍可评审，核对来源和已有映射 | 一次性落需求、关联和事件 | 已采纳返回原编号。批量按单项回报 |
| 排期 | 版本仍接收工作，需求可编辑 | 同步池、看板、版本计数和任务上下文 | 保留输入并显示新旧修订差异 |
| 领取 | 本人可领、记录仍未被占用 | 写唯一归属，更新个人待办 | 读最新归属，禁止静默覆盖 |
| 交付与复测 | 证据可读、责任与状态匹配 | 留存证据、结论和下一责任人 | 证据不全阻止提交，驳回保留上一轮 |
| 登记上线 | 重新核对需求范围、阻塞、须知修订和权限 | 记版本事实并派生复盘待办 | 确认结果未知时先读原操作结果 |
| 技能授权 | 确认授权主体、版本、能力、作用范围 | 显示授权摘要及撤销入口 | 已撤销不可复用，升级增权重新征得同意 |
| 需求拆分 | 当前协调权、父项修订、依赖无环、范围允许 | 一次生成或复用可独立领取的子任务 | 重试不重复拆分，父项变更重新比对 |
| 自动进度与状态 | 当前委托、执行轮次、对象修订、允许迁移、所需证据 | 更新原对象、追加事件和通知，保留最近进度与下一步 | 迟到或重复不倒退，心跳不改变业务阶段 |
| 修复与退回 | 当前修复轮次及候选构建一致，复测主体有权 | 失败回到修复队列，通过时按规则关闭并重算关联项 | 旧构建结论不覆盖新修复，超出重试上限转责任人 |
| 暂停与接管 | 校验操作者权利，核对当前运行与未提交成果 | 失效旧执行权，保存接续，再发新执行权 | 外部进程停止未知时标出风险，避免直接重复执行 |
| PM 决策 | 核对授权、问题修订和方案适用范围 | 保存依据，重算受影响任务并通知 | 有其他依赖时仍等待。输入过期时保留草稿并显示差异 |

读列表返回本次筛选总数、分页数据及明确口径的分组数。写入携带当前范围、对象修订与一次操作标识。服务按真实主体校验，不信任前端提供的角色、统计和可执行标记。时间保存为确定时刻，按项目时区显示。示例默认北京时间。正文和附件只展示允许的内容，代码块不执行。

### 状态不可互相代替

| 事实 | 依据 | 不能据此推断 |
|---|---|---|
| 可接单 | 工作已批准且前置条件满足 | 已有人开工 |
| 客户端在线 | 最近心跳在有效窗口内 | 代码有进展或测试通过 |
| 已完成开发 | 已提交变更与自测证据 | 已独立复测、产品验收或上线 |
| 触发维护或收到缺陷报告 | 新的或已关联的工作记录 | 对所有模块拥有修改权 |
| 已发送决定 | 可追溯的投递事件 | 已收到、已继续或已消除全部阻塞 |
| 已撤销委托 | 新的受控操作被拒绝 | 设备上的外部进程已经停止或已完成操作已回滚 |

<a id="agent"></a>
## 外部 Agent 接入与协作

### 一、谁负责哪部分

DevFlow 连接已有客户端。Codex、Claude Code、本地模型所用的客户端和企业 Agent 都是候选，具体版本和能力须在接入时逐一验证。平台不自建编程 Agent，不接管模型订阅、个人凭据和本地会话。未配置平台模型密钥、没有任何 Agent 在线时，成员也能创建、领取、交付、复测、验收和登记发布。

| 参与方 | 负责 | 边界 |
|---|---|---|
| DevFlow | 项目范围、身份委托、任务、依赖、状态、通知、证据索引、版本和审计 | 不直接操作成员电脑或读取本地工作区，不能凭在线状态宣称任务已执行 |
| 外部 Agent | 在自己的运行环境理解需求、分析仓库、编辑测试、审查、提出建议、提交证据或请求协助 | 依赖客户端本地权限和项目委托，不直连平台数据库，无权代表 PM、测试或发布负责人签字 |
| 人类成员 | 确定目标、授权、选择方案、解决争议、验证和签收 | 按岗位分别负责。维护 Skill 不意味着可以查看个人凭据 |
| 可选本地连接器 | 在用户授权的开发机或 CI 中领取调度指令，调用受支持的客户端，报告执行结果 | 属后续模式 B。只管理获委托的运行，不读取其他对话，不提供模型推理 |

提案、需求拆分草案、审查意见、项目总结和 Skill 改进可以由人工或外部 Agent 提交。每份建议保留来源、依据和采纳人。平台可用确定性规则完成去重、计算依赖和判断发布条件。

### 二、两种接入路径

#### 模式 A · 外部执行端主动领取，覆盖全自动和交互两种使用方式

**全自动是明确的产品目标。** 详见 [全自动开发工作流](DF-研发协作平台-需求.md#auto)。成员一次启用委托和运行规则。常驻或定时运行的外部执行端按事件或轮询持续发现需求、子任务、维护项和 Bug，完成后继续取活。交互式客户端可由成员手动发起同样的动作。两种方式共享记录、接口和规则。

1. 成员进入已加入的项目，选择受托主体和可用动作，明确范围与到期时间。客户端只看到获授权的项目与工具。
2. 客户端在已授权的执行周期内通过 MCP 读取上下文和可领清单。人可直接指派或手动发起一次工作，常驻模式无需每单对话。
3. 服务按真实主体、项目、依赖、工作状态与修订号检查领取请求。若已被他人领取，返回可见的最新归属。重试不能覆盖所有权。领到整条需求时可按授权拆分任务，分配依赖和验收条款。
4. 客户端在自己获准使用的工作树执行，按需读取依赖、申请协助、提交进度。只上传选择的结构化结果和证据引用。遇到产品决策，进入有责任人的等待状态。
5. PM 回答后，平台重算等待条件并记录可继续的任务。客户端再次读取后才能确认已收到。MCP 本身不会唤醒一个关闭的客户端。
6. 提交仓库、提交标识、自测环境、结果、预览和遗留风险。独立测试 Agent、CI 或成员可按规则退回并保留上轮证据。修复、复测和进度回写自动衔接。更换客户端时按授权读取接续摘要，重新核对任务修订和归属。

#### 模式 B · 可选调度，单独评审

平台记录待执行的任务与限制。开发机或 CI 上的轻量连接器在本地策略允许时接受任务，申请有期限的执行权，启动受支持的外部客户端，分配独立工作空间，回传进度和产物。需要单独确认客户端自动化接口、可操作目录、并发限制、预算、网络、取消与清理方式。客户端不支持时保留模式 A。

执行端失联后显示「状态未知」，复核旧运行和现有产物后才允许重新派发。撤权阻止后续受控调用，对已执行的外部操作不能承诺自动撤销。取消要区分已请求、已确认停止和无法确认。运行超时不等于任务自动转给他人。

### 三、MCP 工具与评审对照

现行可调用工具以 [工具注册表](../../connector/tools.ts)、[接入说明](../../connector/README.md) 及当前身份返回的 tools/list 为准。MCP 与 CLI 通过 HTTP 调用同一应用服务。下表保留初版候选与设计约束，名称、入参和未实现设想不能直接作为客户端契约。当前常驻客户端实现模式 A，需由执行方主动运行。

| 工具 | 主要输入与返回 | 约束或失败处理 |
|---|---|---|
| get_project_context | 项目 → 角色、范围、版本和项目约定引用 | 只返回当前范围，私密字段不下发 |
| list_tasks | 项目、版本、工作类型、状态、游标 → 可见的整条需求、子任务、维护项与 Bug | 可见和可领分开判断，筛选与分页同口径。各类型沿用原编号 |
| get_requirement | 需求 → 正文、验收条款、子任务、最新决定和接续引用 | 关联对象再次过滤，旧摘要标出修订 |
| get_dependencies | 工作项 → 前置、等待原因、责任人及可见证据 | 环路明确提示，受限对象不显示标题和正文 |
| claim_task | 工作类型、对象、预期修订 → 归属、当前执行权和期限 | 与人类共用原子领取。冲突刷新，不覆盖。领取 Bug 进入修复流程 |
| request_assistance | 工作项、问题、候选方案、目标角色 → 等待记录 | 区分技术协助和产品决策，不擅自移交所有权 |
| report_progress | 任务、运行、进度及风险 → 新修订或已处理结果 | 晚到的进度不能将已验收的任务回退 |
| submit_delivery | 任务、构建、变更、证据 → 交付轮次和下一责任人 | 证据缺失保留输入，提交不能自动验收 |
| report_bug | 关联项、复现、实际与预期、阻塞依据 → 缺陷编号 | 按项目校验关联，阻塞和优先级分离 |
| get_skill | 技能、指定版本、作用范围 → 可读说明和授权摘要 | 能看目录不代表可执行。权限扩大重新确认 |
| write_handoff | 运行、已做、未做、待决策、风险、证据和下一步 → 接续修订 | 禁止上传私密值和完整私人对话。新会话按当前权限读取 |

**全自动执行还需要的动作。** 下列名称与传输方式可在契约评审时合并。缺少这些能力时，只能称为部分接入。

| 候选动作 | 结果与约束 |
|---|---|
| plan_requirement | 绑定需求修订，幂等提交子任务、依赖和验收条款，超出委托的拆分转人工 |
| renew_execution / release_execution | 按当前轮次续期或交还执行权。撤权、超期和接管后旧执行端不能续期 |
| transition_work | 按类型申请开工、等待、恢复、联调、提测、修复和送复测。校验允许的迁移，禁止直接覆盖状态字段 |
| get_bug / submit_fix | 获取可见复现依据、提交修复轮次和回归证据，不覆盖旧修复记录 |
| submit_verification | 独立验证者绑定构建和条款，提交通过或退回。仅在规则允许时关闭缺陷，产品签收另计 |
| get_operation_result | 断线后查原操作结果。再次核对主体与权限，无权时不透露其他执行记录 |

**所有调用**都以已验证的主体、受托关系、项目和对象范围为准。客户端声称的角色不参与授权。委托权限取委托人当前权限、授权动作和项目规则的交集。每次读取、写入、下载和执行前重新校验有效期与撤销状态。

**写入和重试。** 请求带操作标识，更新既有对象时带预期修订。相同主体、项目、操作和内容重试只产生一次效果。操作标识相同但内容不同应拒绝。超时先查原结果，禁止猜测失败后重复派发。返回冲突详情前先验证读取权。无权访问时不返回对象是否存在的线索。

### 四、多个 Agent 如何共同工作

- **组队。** 简单文案可由一个客户端完成。复杂改动由 PM 确认计划，按能力、可用时间、成本和同类任务的验证记录建议产品、架构、前端、后端、测试和独立审查角色。协调者可由成员或已委托的外部 Agent 承担。分解建议不会自动扩大权限，PM 可更换成员。
- **声明范围。** 开始前列出仓库、分支或工作树标识、模块、表、API、状态机、组件和预计占用时间。用依赖和静态信息做首轮重叠检查。工作树只存项目可见别名，避免公开本机路径。
- **识别冲突。** 退款和取消即使修改不同文件，也可能改变同一订单状态规则。显示冲突依据、双方责任人和先后顺序，支持共定接口、串行处理、确认互不影响。未经核实的语义判断只作提示，硬性阻塞需能定位到明确规则。
- **结束。** 交付、主动释放和超时分别记录。过期声明不再算作当前占用，未合入变更仍需核对。代码合并由仓库原有流程处理。项目记忆串联原始需求、决定、提交、证据和复盘，不复制其他客户端会话。
- **Skill。** 定义、版本、安装和调用授权独立。重复缺陷可形成改进草案，先在有权限的历史用例上比较版本，再由维护人与授权人分别处理发布和增权。报告样本量、覆盖、首次验收率、返工率与可获得的成本，缺失值不按零计算。

### 五、接入验收

[进程联测](DF-研发协作平台-开发记录.md#line-5) 已验证受控脚本、真实 MCP、HTTP 和 PG。外部商业客户端的兼容性、模型效果及主动调度仍需在相应环境核验。

| 场景 | 通过条件 |
|---|---|
| 不接模型和 Agent | 人工全流程可用，AI 来源允许人工录入或文件导入 |
| 两种客户端及成员争抢同一任务 | 仅一人或一个受托主体成功，任务、审计、待办一致 |
| 领取后断线，重试交付，再切换客户端 | 无重复交付，接续可定位已做和未做事项，旧运行无法覆盖新归属 |
| 授权过期、主动撤销或退出项目 | 后续读写都重新校验，禁止访问旧附件、订阅和结果，历史审计保留 |
| PM 决策后仍有其他阻塞 | 只解除本条等待，无客户端回执不得显示已执行 |
| 客户端缺少调度能力 | 可主动领取，不显示可远程启动。模式 B 另做隔离、取消和重复派发测试 |
| 常驻执行端获委托后无人逐单提示 | 按 AF-01～06 验证自动接需求、自动修复与复测、更新状态、继续取活、人工接管和纯人工兼容 |

<a id="work"></a>
## 工作项、需求与讨论接口

[服务模块](../../server/work/) · [本机验收](DF-研发协作平台-开发记录.md#local)

[本轮补缺接口](#work-1) · [需求与讨论](#work-2) · [子任务和决定](#work-3) · [细节补充](#work-4) · [联调后的约束与查询](#work-5)

<a id="work-1"></a>
### 本轮补缺接口

沿用 act 和项目快照，下列 task 命令都带子任务 {id,revision}，返回最新任务。原有命令不带新增字段仍可用。

已对齐第 4 线 R08。新建时直接排期、从池中排期和改期只允许「进行中」「待发布」，拒绝「草拟」「已上线」「复盘」。

#### R06 / R14 交回与解除预指派 · 给 1、5、协调线

- **补充给 1、5** 继续用 task.handoff，参数不变。pm/admin 可解除未领取的真实开发 Agent 预指派，含有效、已撤权、已过期、members 已无该身份的委托。按 agents 核对 owner，若有成员记录则须同 ID、非样例且为 Agent。task.assignedTo 必须等于 owner，新建任务有 assignedToId 时须核对。仅限「待领取」（有决定等待时看 resumeState）、无 claimedAt、无交付、无该任务的任何运行。保持原编号、原拆分记录和其他等待，不自动授予执行权。冻结、接管及待核对运行仍走 automation.requeue。
- 真人在办时移除会得到 HANDOFF_REQUIRED。完成后成员可移出，之后预览退回或复验驳回会重新进入待返工。该情况 pm/admin 可凭最后一轮交付 by 与 byId 核对原真人，须无 issuedBy、无同名或同 ID 的 Agent 且非样例。页面若缺少原成员仅在这类可核对的返工任务提供交回，禁止仅凭姓名交回未知身份。无需页面上送原身份字段。

- task.handoff {id,revision,checked:true,reason,summary,next,evidence?,risk?}，返回最新任务。本人或 pm/admin 核对工作区和未提交成果后交回真人持有的「待领取」「进行中」「待返工」任务，待协助时按 resumeState 判断。原因、接续摘要和下一步必填，证据和风险选填，单字段最长 4000 字符。不要填写令牌或凭据。
- 已交付待联调、待测试、已完成或无主任务不可交回。Agent 执行中、冻结、接管、失败或等待核对时保留 automation.requeue 路径，task.handoff 不代替它。交回保留编号、前置关系、原交付与验证人、协助和决策等待。owner 置空，通常为待领取，有协助或决定时保持待协助并将 resumeState 设为待领取。须经正常取活检查，绝不直接启动执行端。
- data.handoffs[] 追加 {id,runId:'',kind:'task',action:'develop',workId,workRevision,round,by,byId,time,previousOwner,fromOwner,fromOwnerId,summary,next,evidence,risk,reason,checked:true}。workRevision 为交回后的任务修订，round 为交付轮次，无交付为 0。previousOwner 与 fromOwner 都存原负责人的姓名。工作项模块向 ctx.emit 传 handoffId，公开活动只保留目标编号和修订等摘要。第 1 线按 kind 和 workId 查交接记录，MCP get_work 按职责筛选。交回不创建运行，清空个人工作树和截止时间，保留原拆分范围作为领取建议。主需求由 PM 用 requirement.schedule {id,revision,version:原版本,owner:''} 释放人工协调人。

#### R15 工作范围和协商

- task.create、task.claim 可附 worktree（工作树别名，不填本机路径）、resources:string[]、resourceUntil（含时区）。范围标签可写「规则/导出权限」「表/字段」等，按去首尾空白和小写后的相同标签匹配。工作树单独匹配，显示「工作树/别名」。相同名称只提示，不拦截领取或交付。已与第 5 线对齐，受托开发端传入 workspace 时，task.claim 使用该别名作为 worktree。执行端可读 worktree、resourceUntil，不下发对方协商细节和完整历史。
- task.resources {id,revision,worktree?,resources?,resourceUntil?,reason}。任务负责人、需求协调人或 pm/admin 更新当前占用，字段省略保留，空串或空数组清除，三项全清即释放。任务保留 resourceRevision 和 resourceHistory[]，每项含 by、time、reason、worktree、resources、resourceUntil、owner、resourceRevision。完成或到期后不占用。task.claim 在前次声明到期后只采用本次提交的范围与期限，旧声明仅留作历史。
- task.negotiate {id,revision,peer:另一个任务编号,peerRevision:对方当前任务修订,state:'协商中'|'已解除',reason}。可跨同项目需求，参与任一方的负责人、需求协调人或 pm/admin 操作。双方 task.negotiations[] 追加同一记录 {id,by,time,state,reason,common:string[],left,right}，left/right 含 id、owner、resourceRevision（旧数据默认 0）、worktree、resources、resourceUntil。取这对任务的最后一条，两边 owner 与 resourceRevision 都未变且状态为已解除时收起提示。仍有重叠可再次协商。保留完整历史。完成、到期、无交集均不允许对旧提示操作。

#### R17 交付依据与复验

- task.deliver 新增可选 api、schema（接口版本和数据结构版本字符串，和 environment 一样可作为共同依据）、basis:[{criterion,api?,schema?,environment?}]（逐条覆盖共同依据）。条款用 task.criteria 非空时优先，否则用需求条款，合并交付额外条款，均无时用「整体复核」。最后一轮 d=task.rounds.at(-1)，d.basis 为每条当前依据，含 criterion、code、build、api、schema、environment。d.checks[].basis 保存本次验证引用的快照。
- task.changeBasis {id,revision,build,round,kind:'api'|'schema'|'environment',from,to,reason}。pm/qa/admin 对当前交付声明一项变化。from 为旧标识，空串表示影响不明。精确匹配时仅命中条款进入 task.needsReview，未记录该类依据或无法定位范围时写 task.pendingImpact={kind,from,to,reason,by,time,...}，需人工核对，禁止直接验证通过。撤回旧签收，保留原检查和 d.invalidations[]。相关下游沿显式依赖复验。
- task.reviewImpact {id,revision,build,round,criteria:string[],reason}。pm/qa/admin 对 pendingImpact 人工圈定需复验的有效条款，至少一条，更新选中条款依据，解除人工复核，仍须独立验证。d.changes[] 保留变化和人工处理记录，含 by、time、kind、from、to、reason、criteria、state、before、after。task.verify 继续按 needsReview 选条款。已与第 1、5 线对齐，pendingImpact 时显示人工核对入口并停用通常验证，禁止执行端自动领取。受托交付可选传 api、schema、basis，读取时可见 d.basis 和历次检查依据。
- 已与 4 对齐。server/extra/gate.ts 的 verified 和产品验收共同调用 server/work/evidence.ts 导出的 evidenceCurrent(req,task)，false 时不得登记。该函数核对逐条依据和最后一次失效之后的独立检查，兼容旧交付。pendingImpact 一律禁止放行。签收撤回与 task.state、needsReview 保持现有语义。

#### R11 预览反馈

- task.feedback 沿用 build、path、device、criterion、reason、region，建议同时传 round、code。criterion 从全部当前有效条款选一，包含额外交付条款，无任何条款用「整体复核」。到期时预览和反馈只读，旧构建、过期、无效条款都不得退回。反馈保存 round、code、scopeRevision 及对应依据。历史记录可读。
- 兼容旧版没有预览地址、未声明任何条款且未传 round 和 code 的文本反馈。此时正文只作 criterionNote 备注，实际条款固定为「整体复核」。正式预览页已传 round 和 code，服务端要求提交当前有效条款。有效期只限制预览和预览退回，不替代按构建核对的独立测试。

按[项目命令约定](#objects)调用 act(type,payload) 或 ctx.dispatch(type,payload)。除创建和查询，传当前对象 {id,revision}，再加下表字段。req、task 均为编号，人员填项目成员 name，version 为版本 name，时间为 ISO。未指派、未排期用空串。返回操作后的实体，除非另有注明。错误 400 字段、403 权限、404 不存在、409 修订冲突或当前状态不允许。冲突时保留表单，刷新最新归属和修订。项目持久化、operationId 重试及授权租约归根和 5。

<a id="work-2"></a>
### 需求与讨论

| 命令 | 参数、结果和权限 |
|---|---|
| requirement.create | {title,desc?,version?,owner?,urgent?:boolean,tag?,ends?:string[],source?,criteria?:string[]}。成员可建未排期需求，直接排期、指派和加急由 pm/admin 操作。人工来源默认「人工」，采纳传 source=提案编号。返回需求，初始 revision=1、stage=待领取，version 为空时 state=待评估，否则已排期 |
| requirement.edit | {title?,desc?,tag?,ends?,urgent?,criteria?}。pm/admin 或待评估的提出人，只有 pm/admin 可改加急。标题、说明、涉及端、验收条款、设计或基线变更时，原 guide 归档到对应的 history 修订，当前正文和下载不再使用。单改标签、加急或仅增删标题末尾中文句号保留示例和签收 |
| requirement.schedule | {version,owner?,urgent?}。pm/admin 排期或改期，版本必须仍开放，已否决先恢复。owner 是需求协调人，领取子任务不覆盖 |
| requirement.reject / restore | 未排期项由 pm/admin 否决 {reason} 或恢复评估。每次在 rejections 追加人员、时间、原因、否决修订和原提出人账号。恢复后保留 reason 和历史并记 restoredAt。按 authorId 或原创建记录确认收件人，离开项目、演示身份或无法确认主体时只保留记录 |
| requirement.readRejection | {id, revision, rejectionRevision}。仅原收件人可标记对应轮次已读，重复操作保留第一次 readAt。不更改需求修订或讨论水位，旧修订返回冲突 |
| requirement.claim | dev/pm/admin 或受托 plan 领取已排期、待领取的需求。已预指派仅本人可领 |
| requirement.move | {stage,reason?,owner?}。协调人或 pm/admin 可转入 受阻、待讨论、待完善、待协作、待发起人确认，写明原因和责任人，恢复回原阶段。回退写 reason。不能拖动代替领取、交付、验收或上线 |
| requirement.accept | pm/admin，{evidence?,note?}。仅已排期且全部子任务独立验证通过、无未决等待和未结阻塞可验收。写 acceptance 和 stage=已验收。上线仅归 4 |
| requirement.comment / read | comment {body} 追加 comments[{id,by,body,time}]，返回需求。read 打开讨论时标记本人已读，reads[user.id] 为已读评论条数。未读计算为 comments.slice(reads?.[user.id] ?? 0) 中非本人评论数。read 不推进业务修订。连续评论从 discussionBase 起允许 edit、comment、task.create、decision.create 基于该段内的父修订提交。read 仍要求精确修订，其他业务变更终止该段。logs[{by,action,time}] 按发生顺序追加 |

<a id="work-3"></a>
### 子任务和决定

| 命令 | 参数、结果和权限 |
|---|---|
| task.create | {req,revision:当前父需求修订,title,end,desc?,owner?,dependsOn?:string[],criteria?:string[],key?,resources?:string[]}。已排期需求 pm/admin 或协调人拆分，按项目共用编号，返回子任务。指派时保存 assignedTo 与 assignedToId。仅指派给真人且前置已满足时直接进行中，其余待领取。Agent 拆分不指派他人。dependsOn 为已存在的同需求任务编号，key 可在父项内幂等复用。真人可用 items 数组代替 title 和 end，1～64 行各带 title、end，共用其他参数和批次 key，返回首项及 createdIds，操作重试沿用 operationId |
| task.claim | {id:子任务编号,revision:子任务修订,resources?:string[]}。dev/admin 或受托 develop。前置完成、无其他等待才可领。待返工保留原 owner，原人可直接再交或重新领取 |
| task.deliver | 仅执行本人 {code,evidence,build?,preview?,environment?,path?,device?,risk?,repo?,criteria?}。code 提交标识，evidence 自测说明，均必填。build 默认 code。进入待联调，可直接独立验证，可先 task.integrate 转待测试 |
| task.assist / resume | 执行人 {helper,reason} 请求另一成员协助，保留 owner，写 helper、reason 和待协助。协作人、执行人或 pm/admin 用 resume {reason?} 解除本次求助。其他等待仍有效 |
| task.verify | qa/admin 或受托 verify，禁止本人复测。{pass:boolean,evidence,build?,round?,code?}，可带当前构建、轮次和提交校验。通过已完成，驳回待返工。task.rounds[] 追加 {round,code,build,evidence,by,time,pass?,verdict?,tester?,testedAt?,...}，顶层 code、build、evidence 保留最近交付 |
| decision.create | {req,revision:父需求修订,task?,tasks?:string[],title,informational?:boolean,options?:string[],reason?,against?,evidence?,dueAt?}。执行人、协调人或 pm/admin 提问。可一次关联多任务。返回决定 {id,req,task?,tasks,title,options,state:'待决策',by,time,revision,...} |
| decision.resolve | pm/admin 传 {id:决定编号,revision:决定修订,answer,reason?,evidence?,review?}，没有备选时直接写 answer，否则选 options 之一。返回决定，state=已解决，含 answer、resolvedBy、resolvedAt、ready:string[]、blocked:string[]。仅解除该决定等待，不替执行人开工 |
| decision.resolveGroup | pm/admin 传 {decisions:[{id,revision},...],answer,reason,evidence?,review?}。同一项目中选择 2 至 50 条问题、备选方案相同的待决请求，可跨需求。共同理由必填，改判须单独处理。任一请求修订过期或所属范围失效则整组拒绝。返回 {decisions,ready,blocked}，每条决定独立保留、grouped 保存整组编号，汇总按解除全部所选等待后可继续或仍受阻的任务编号去重 |

- 所有子任务变更更新父需求 revision、updated 和日志。子任务 revision 单独递增，不传父修订代替。task.negotiate 仅向运行中任务附加协商记录，保留该任务的执行修订，避免协商中断客户端。每次 task.create 后重读父修订。父项按当前任务汇总为进行中、待协作、联调中、待测试。全部任务已完成时等待 PM 验收，绝不自动签字。
- 5 调用 requirement.claim 或 task.claim 后按原对象继续执行，verify 不改开发 owner。任务等决定时 state=待协助，pendingDecisions 是未结决定编号，独立求助看 helper。答复仅解除相应等待，恢复原状态。自动队列应同时排除未完成 dependsOn、待协助及父项人工暂停。守卫按自动化接口执行。4 验收和版本检查均检查关联需求、任务及项目级阻塞 Bug，挂起仍阻塞。版本检查可用 stage=已验收、tasks 全部已完成及 code、evidence 和独立验证轮次。
- 进度、扩展命令、实测和待协调事项见 [工作项记录](DF-研发协作平台-开发记录.md#line-3)。

<a id="work-4"></a>
### 细节补充

- 人工暂停用 requirement.move {id,revision,stage,reason,owner?}，写 r.hold={stage,from,by,time,owner,reason}。等待责任人 owner 默认当前协调人或操作者，「待发起人确认」默认提出人。恢复传 stage=r.hold.from，服务端重算后返回实际阶段。子任务求助产生的待协作由 task.resume 解除。进入待测试可从联调中用 move 提测或逐项 task.integrate {id,revision,evidence?}。已验收回退到待测试仅 PM 填 reason。支持同列排序，pm/admin 用 move {id,revision,stage:当前列,before:下一需求编号或空串} 调整 requirements 数组相对顺序，不可跨版本、跨列插队。
- requirement.create/edit 可传 baseline、design 预览 URL、attachments:[{name,url}]。task.deliver 可附 preview 和 expiresAt，地址限 https 或本机 http。当前预览看 task.rounds.at(-1)，历次自测、独立验证 checks、反馈 feedback、复验 invalidations 均保留。task.feedback {id,revision,build,reason,path,device,criterion,region?} 由 pm/admin 对当前构建打回待返工，旧验收同时失效。task.invalidate {id,revision,reason,criteria?:string[]} 由 pm/qa/admin 从已完成退回待测试，复验范围为 task.needsReview，省略 criteria 时复核全部。task.verify 可带 criteria 表示本次覆盖条款，默认全部待复验条款。改需求实质内容或改期会撤回签收、更新相关任务修订并要求复核。未改正文仅切加急不撤回。
- decision.create 可提供 supersedes 指向同需求已解决决定。决定未结时，涉及任务 pendingDecisions，整条等待写 r.pendingDecisions。真人在需求入口普通提问默认传 informational=true，不选任务时开发可继续，答复不声称解锁任何任务。不能与指定任务或改判混用。兼容旧调用，未传该标记且任务为空仍为整条等待。待决期间仍拦验收与发布。备选可不传，提供时 2～12 项且互异。范围实质变化后需核对新决定修订再答复。

<a id="work-5"></a>
### 联调后的约束与查询

- task.dependencies {id,revision,dependsOn:string[]} 由 pm/admin 或需求协调人修改尚未开工的任务，拒绝自环、传递环和其他需求的编号。task.claim 可带 resourceUntil（含时区），占用超期只解除范围提示。task.create 指派开发端时要求有效 develop 授权。指定前置项尚未完成或指派给 Agent 时保持待领取，owner 为预留人。task.invalidate、task.feedback 会沿明确前置关系使依赖该交付的验证进入复验，保持无关任务的已有验证。人工批量提测和预览退回需先交回相应执行权。
- 验收签收记录 acceptance 和历史 acceptances 保存签收时的 version、scopeRevision、各任务 id/code/build/round/tester。交付、验证和日志带 byId，受托操作同时保留 issuedBy。task.round 为最近交付轮次。采纳必须由 proposal.adopt 或 proposal.batch 发起，内部使用 [Symbol.for('devflow.proposal')]: row 传递同一提案引用。HTTP 直接创建不填写 source。
- 补充 requirement.list 用于真人成员分页查询。可选 {scope:'all'|'pool'|'scheduled',version,q,stage,state,end,tag,owner,author,urgent:boolean,unread:boolean,page,pageSize}，提出人字段可用 by，page 从 1 起，pageSize 默认 50、最多 200。返回 {items,total,groups,unread,page,pageSize}，items 包含当前页需求及本人 unread，groups 以排期阶段或池状态计数，total、groups、unread 均按全量匹配范围计算。现有页面继续直接使用项目快照。
- 需求协调人限 dev、pm、admin 或持有 plan 的有效执行端，任务开发人限 dev、admin 或持有 develop 的有效执行端。协助和人工等待的责任人可选其他项目成员。演示身份仅用于展示原记录。变更授权、核验负责人和授予新任务均以当前项目快照为准。

<a id="extra"></a>
## 提案、缺陷、版本与技能接口

[服务模块](../../server/extra/) · [本机验收](DF-研发协作平台-开发记录.md#local)

[R07 / R14 预指派与解除 · 已与第 2 线页面和第 5 线自动取活联通](#extra-1) · [R07 / R14 真人交回缺陷](#extra-2) · [R03、R08、R13、R19 补充契约 · 已对接第 2、3、5 线](#extra-3) · [提案和文件](#extra-4) · [缺陷](#extra-5) · [版本和发布](#extra-6) · [Skill](#extra-7) · [跨线补充](#extra-8) · [联调补充 · 已实现](#extra-9) · [Skill 补充](#extra-10) · [分页查询](#extra-11) · [当前联调约定 · 查询与证据](#extra-12)

<a id="extra-1"></a>
### R07 / R14 预指派与解除 · 已与第 2 线页面和第 5 线自动取活联通

- **给第 2 线**　沿用 bug.create，新增可选 owner（成员名），留空仍公开待领取。仅 pm/admin 可指定非样例 dev/admin 真人或持有效 fix 委托的非样例 Agent。返回待领取、owner、assignedTo、assignedToId，未产生运行。已指定的待领取仅本人可领，其他人不计待我处理。自动取活仍受第 5 线项目和单项限制。
- **交回入口**　原 bug.handoff 表单和字段不变。有 owner 且无运行的待领取预指派，pm/admin 可核对后解除，含委托已撤销、到期或原成员已不在项目的情形。修复中、复测驳回的真人维持原规则。此两状态中，负责人已离开项目，或无修复运行的失效 Agent、样例 Agent（含 BUG-03 复测驳回），pm/admin 也可核对后交回。仍持有执行权、冻结、接管、故障等走原运行核对。不要对未确认的运行放开直接交回。交回后仍待领取，清空当前 owner，保留原始指派、历轮结论、关联和阻塞。
- **成员移除**　正式成员移除路径会拦截在办缺陷（409 HANDOFF_REQUIRED）。先交回再移除，移除后旧账号访问项目返回 404。预指派不代表授权，不写入 runs。旧数据已缺员时，交接按已有成员、授权记录、领取日志、修复轮次或原始指派保留原成员编号，无法确认时留空。交回命令不接受请求方代填原成员编号。

<a id="extra-2"></a>
### R07 / R14 真人交回缺陷

- 在缺陷详情加「交回队列」。真人修复人本人或 pm/admin 对「修复中」「复测驳回」且 owner 是真人的 Bug 调用 bug.handoff {id,revision,checked:true,reason,summary,next,evidence,risk?}。checked 表示已核对现场、已有变更和未提交成果。原因、接续摘要、下一步、可分享证据四项各为必填 1～4000 字符，可选风险最长 2000 字符。禁止把凭据或对话原文带入证据。
- 取项目快照里 kind='bug'、workId=缺陷编号的最后一条运行。无运行或其状态为已完成、已交回时才可使用本入口。其他状态（含接管、冻结、故障和等待）保留现有 automation.requeue 等运行核对路径。有权但状态不符返回 409，非修复人且无管理权限返回 403。待复测、挂起、已关闭或已撤销均不能交回。
- 返回更新后的缺陷，状态待领取，owner、claimedAt 置空，保留编号、关联、阻塞标记、历轮证据和 logs。data.handoffs[] 追加 {id,kind:'bug',action:'fix',runId:'',workId,workRevision,round,fromOwner,by,byId,time,checked:true,summary,next,evidence,reason,risk}。workRevision 为交回后的修订，round 为已有修复轮数（未提交为 0）。页面按 kind、workId 查看交接，runId 为空时不跳运行。第 5 线 get_work 沿用现有 action 可见范围，无须创建虚拟运行。

<a id="extra-3"></a>
### R03、R08、R13、R19 补充契约 · 已对接第 2、3、5 线

除下列可选字段及新命令，原请求、字段与只读命令集不变。新需求排期、任务及指定版本的维护取活仅允许进行中和待发布版本。

- **R03 来源与估值**　新导入文件的 itemIds[i] 对应 items[i] 的提案编号，可重复。原 ids 及 count 继续按文件去重。跨期沿用原提案，原文和逐行内容独立保存，不因后续审核改变。采纳的 history 记录 before、after 两份 {impact,cost,priority}。旧文件和历史缺少新增字段时不推算原值。
- **R08 重新签收**　已上线后若原指定签收人离开，准备再次登记返回 409，保留已上线状态和上次签收。管理员重新关联原成员后再准备登记。不会自动替换签收人。
- **R08 新建和阶段**　version.create 增加可选 state，取草拟或进行中，默认仍为进行中。version.transition {id,revision,state,reason?} 返回版本。pm/release/admin 可将草拟转进行中、进行中转待发布、已上线转复盘。复盘是归档状态。只有 version.release 能转已上线，仍兼容进行中直接核验登记。草拟可编辑须知，不签收、不发布。history[] 新增 {from,to,by,time,reason}。
- **R08 再次登记**　已上线且有匹配发布归档时，release/admin 用 version.transition {id,revision,state:'待发布',reason:'本次发布原因'} 准备另一构建。清空本次签收，重新本人确认，再走原 version.check 和 version.release。通过前一归档核验已上线需求，新增需求仍须验收，六项检查照常。相同构建只返回原记录。每次登记独立快照，按 data.releases.filter(r=>r.versionId===v.id) 最新在前，版本 release 指向最新，已关联提案保留原 release 和复盘。version.check {id,releaseId?} 可指定历史记录，归档始终 ready=false。version.lookup 同一提交会分发布编号返回多条，界面行键请包含 release。
- **R13 依据**　version.release 增加 migration、rollbackEvidence 可选文本，和原有 flags 一并归档。version.preview 保留 defer、replace、addExecutors、rollback 等字段，可选传 flags、migration、rollbackEvidence 作为模拟依据。返回原字段并增加 comparison[]，每项 {key,label,before,after,detail} 均为文本，可直接对照呈现。actual[] 和 rollback 增加 id、version、flags、migration、rollbackEvidence。仅当依据缺失时标未知，绝不自动认定回退安全。
- **R13 增员**　version.preview 返回 capacity {before:number,after:number,assignments:[{name,task,req,action}],excluded:[{name,reason}],blocked:[{task,reason}]}。before、after 为本版当前执行中任务数和试算并行数。只试配可独立领取或验证的未占用任务，action 为开发或验证。已占用、角色或授权不符、存在依赖等原因单列。模拟不改变实际负责人和发布资格，不推测工期。
- **R19 复盘**　proposal.review 可选增加 guardrailActual（数字或文本，可为 0）、guardrailEvidence、causalEvidence（文本）。reviews[] 同名保存，另有 guardrail、baseline、target、window、gaps:string[]。有保护指标时缺少其观测或依据、缺少主观测或依据、未记录用户可见时间均为「证据不足」。其余仅为「已记录观测」。单列因果证据，人工保留、调整、回退或继续观察均不自动代表成功。复盘可选传 releaseId，限明确包含该提案和需求的本版发布，未传仍用提案原 release。

供 1、2、3、5 和根接入。通过 act(type, payload) 或 ctx.dispatch(type,payload) 调用。除创建、按文件导入、类型新增、批量及查询外，均传当前对象的 {id,revision} 加下表字段。除注明外返回实体本身。? 表示可选，时间为 ISO 字符串。仅信任当前项目及真实执行者，调用方不代填 author、by、time 等。owner 和 state 仅在下表明确列出的命令中传入。修订过期 409，权限不足 403，字段错误 400，目标不存在 404。状态及主字段沿用根契约。缺陷技术命令和任务技能使用支持受托 Agent，经第 5 线 guard。

<a id="extra-4"></a>
### 提案和文件

| 命令 | 补充参数与返回 |
|---|---|
| proposal.create | {title,desc,source?,period?,impact?,cost?,priority?,tag?,evidence?,observation?,suggestion?,externalId?}。impact 高/中/低，cost 小/中/大，均可空。priority 高/中/低/待评估。source 默认 团队建议。period 统一转字符串 |
| proposal.import | {name,period,items:[同 create],content?,sourceId?}。返回 {file,proposals,duplicate}。files[] 含 {id,name,period,author,time,count,ids,content,...}。每次 1–300 条，原文最多 50 万字符。JSON 原文按条核对后留存，同期相同内容重复提交返回原关联，externalId 相同跨期复用 |
| sourceFingerprint | 服务内部导出 sourceFingerprint(issue,rows,content)，供初始化样例和正式导入共用。期次为字符串，rows 为未去重的原始条目。保留原始文件文本，指纹不包含文件名。重导时仍读取当前评审和需求关联，不据原文回写已修改的评估 |
| proposal.research / reject | research 可带 reason，转待调研。reject 必须带 reason。仅真人 pm/admin 审核他人提案 |
| proposal.batch | {action:'research' 或 'reject' 或 'adopt',items:[{id,revision,...}],reason?}，返回 {results:[{id,ok,result?,error?,code?}]}。每次 1–300 条，逐条校验与回报。子命令或事务异常时整笔回滚 |
| proposal.adopt | {title?,desc?,ends?:string[],tag?,priority?,impact?,cost?,reason?,baseline?,target?,window?,guardrail?}。返回提案，req 是唯一关联需求编号。重复采纳仍返回原映射。内部调用第 3 线创建未排期需求，外部禁止直接填写提案来源 |
| proposal.review | 发布后由其他真人 pm/admin 填 {result,releaseId?,decision?,actual?,evidence?,guardrailActual?,guardrailEvidence?,causalEvidence?,limitations?,nextReview?}。decision 可选保留/调整/回退/继续观察，默认继续观察。result 为复盘说明。继续观察保持待复盘，其余结案。缺测与 0 分开，回退只记录决定 |

<a id="extra-5"></a>
### 缺陷

| 命令 | 补充参数与返回 |
|---|---|
| bug.create | {title,desc,expect,req?,task?,priority?,block?,owner?}，desc 包含复现过程及实际，priority 高/中/低 默认中，block 为布尔，默认 false。仅 pm/admin 可选填预指派修复人。单传任务编号推导需求。无关联时为项目级，阻塞影响本项目全部版本 |
| bug.claim | dev/admin 或授权 Agent 领取待领取项，进入修复中。已预指派的缺陷核对原姓名和编号，仅原指派人可领。复测驳回可由原修复人直接再次 fix |
| bug.handoff | 真人修复人或 pm/admin 经核对交回原编号，解除预指派仅 pm/admin，见本页顶部的参数与状态限制。fromOwner 和 previousOwner 均为原修复人，fromOwnerId 为其成员编号，logs[].handoffId 对应交接编号。检测到常见委托令牌、Bearer 或私钥标识会拒绝写入 |
| bug.fix | 修复人填 {fix,code?,build?,evidence?}。fix 为必填变更与自测说明，建议带提交 code、构建 build 和独立证据 evidence。返回 fix、code、build、rounds[] 等 |
| bug.retest | qa/admin、报告人或独立验证 Agent 填 {pass:boolean,verdict,build?,round?}。verdict 必填复测结果与依据。可带当前构建与轮次校验。通过已关闭，驳回复测驳回，保留原 owner 及全部 rounds[{round,fix,code,build,evidence,by,time,pass?,verdict?,tester?,testedAt?}]。禁止本人复测 |
| bug.suspend / resume / cancel | pm/qa/admin 操作。挂起与撤销带 {reason}，恢复回原状态。挂起仍阻塞。仅已关闭和已撤销解除阻塞。第 3 线验收按此检查 req、task 关联 |

<a id="extra-6"></a>
### 版本和发布

| 命令 | 补充参数与返回 |
|---|---|
| version.create | pm/release/admin 填 {name,date,state?,note?,signers?:string[]}，如 1.7.0。date 为 ISO，未标时区按北京时间，signers 是需本人确认且可登录的真人成员名。新建默认进行中，可选草拟。第 3 线按版本 name 排期 |
| version.transition | {id,revision,state,reason?}，阶段、权限及再次登记要求见本页 R08 |
| version.notes | release/admin 填 {note}。须知纯文本，可用 Markdown。noteRevision 递增，当前 confirmations 清空，旧记录留存 |
| version.confirm | {noteRevision}，需本人确认当前须知。confirmations:[{by,noteRevision,time}]，默认至少一位 release/admin 确认，显式 signers 全员必签 |
| version.check | {id,releaseId?}，返回 {ready:boolean,checks:[{key,label,ok,detail,ids:string[]}],blockers:string[],...}，检查有效范围、验收、任务和证据、未结阻塞、当前须知和签收。已上线、复盘或指定本版发布编号时返回对应检查快照、archived=true 和 ready=false。只读 |
| version.preview | {id,defer?,replace?,addExecutors?,rollback?,flags?,migration?,rollbackEvidence?}。返回调整前后检查、增员试配、实际构建、回退目标、差异对照和未知项。只读 |
| version.release | release/admin 填 {id,revision,build,scopeRevision,rollbackChecked:true,published:true,noteRevision?,requirements?,visibleAt?,audience?,flags?,migration?,rollbackEvidence?}。新登记必须传最近一次 version.check 的范围修订。回退方案和实际发布事实均须本人以布尔值确认，附件不能替代勾选。服务端重算六项检查并保存两项确认、登记人、时间、构建和范围。需求与版本转已上线，采纳提案转待复盘。相同构建重试返回原档，不执行部署 |
| version.lookup | {code}，项目内按提交标识反查，返回 {matches:[{code,req,task,version,title,bug?,build?,...}]}，可多条，未命中为空数组 |

<a id="extra-7"></a>
### Skill

| 命令 | 补充参数与返回 |
|---|---|
| skill.type | {name} 新增类型，返回 {name}，data.skillTypes 为字符串数组 |
| skill.create | {name,slug,desc,type,scope,version?,permissions?:string[],source?}。scope 为 项目 或 全局（全局需 admin），默认版本 1.0.0，默认 permissions=[]。全局只表示目录可见性，不跨项目授权。创建和类型维护由 dev/pm/qa/release/admin 操作 |
| skill.update | 维护者或 admin 提交 {version,permissions?,desc?,source?,name?,type?,scope?}。版本变动须重新确认，旧授权失效 |
| skill.install | 技能 {id,revision,version,permissions?:string[]}，弹窗展示当前权限，非空权限列表原样传回。仅给本人授权。返回 installs[] 项 {id,skill,version,permissions,user,state:'已安装',revision,time,...} |
| skill.revoke | 传安装记录自身的 {id,revision}。本人或 admin 撤销，返回安装记录 state=已撤销 |
| skill.check | {id:安装记录id,permission?} 仅本人核验当前授权，成功返回安装记录。禁用、撤销、升级后旧授权失效。无执行器、无密钥 |

第 4 线进度、扩展动作与联调事项见 [质量与发布记录](DF-研发协作平台-开发记录.md#line-4)。

<a id="extra-8"></a>
### 跨线补充

- 已核对第 3、5 线。采纳通过 ctx.dispatch('requirement.create',...)，第 3 线返回新需求。版本核验读取 task.rounds 最后一轮的 pass、by、tester、code、build、evidence、verdict 及任务状态。项目级阻塞也参与验收与发布。
- Agent 仅在 5 的 guard 后调用，bug.create 需 report，bug.claim/fix 需 fix，bug.retest 需 verify。驳回保留原 owner，可原人直接再次 fix 或再 claim。复测不改 owner。修复轮次从 1 开始，复测可传 code/build/round。自动执行时 fix 另需 code、build、evidence，retest 另需 build、round。受托操作分别保存 issuedBy 和 testerIssuedBy。自动登记由 5 提供 source 与 key 对同源问题去重。
- installs[].user 为成员 name，userId 为稳定 ID，skill 为技能 id。授权仅限本项目本人，Agent 读取不得使用委托人的个人安装。files[].ids 为关联提案编号数组。

<a id="extra-9"></a>
### 联调补充 · 已实现

- bug.create 可传报告的 build、evidence，保存为 reportedBuild、reportEvidence。bug.reopen {id,revision,reason} 由 pm/qa/admin 重开已关闭或已撤销项，保留历次修复证据。对仍持有或冻结执行权的 Bug，先核对接管或交回，再挂起或撤销。
- 读取 version.check({id}) 时返回 requirements 和 scopeRevision。第 2 线在登记时原样附带这两个字段，服务器检查范围与证据是否在用户阅读后又有变化。无论是否附带，登记时都会重新检查。只登记整版。可登记 visibleAt（ISO 的实际用户可见时间）、audience、flags，未提供时不推算用户已可见。
- version.preview {id,defer?:需求编号[],replace?:需求编号[],addExecutors?:成员名[],rollback?:历史发布id}。pm/release/admin 只读，返回 before/after 两份 gate、dependencies、actual、rollback、unknown。延期仅从模拟范围移除，替换方案需重新验收，缺少证据的开关、迁移和工期不做推断。version.lookup 的 matches 含 round、build、release、releaseBuild，未登记时 release 为空。
- 发布明细在 releases[].details 中，保存签收需求、每个任务和当前独立验证轮次，bugs[] 保存关联缺陷与已通过的修复。提案 reviews[] 保留 result、decision、actual、evidence、limitations、nextReview、assessment 和 release。

<a id="extra-10"></a>
### Skill 补充

- DF-09 与执行端共用 [基础 Skill 定义](../../server/base-skills.ts)。[项目目录](../../server/catalog.ts) 查询时合并固定说明。协作空间的原始六项按来源标识、版本与原始内容核对，保留原编号、授权和用量。已有自定义来源优先，私有正文不会写进通用说明。新项目不复制旧项目记录。
- [接入与提醒](../../connector/README.md#watch) 使用 get_project_context 的 baseSkills 和 polling。只读检查用 list_tasks 的 watch 模式。仅在开发人员明确确认后由客户端定时运行。首轮建立基线，后续提醒新增、重新开放、转给本人或变为可领的事项。项目暂停时停止，单项暂停和未授权事项从提醒中排除。
- 基础说明可直接阅读。get_skill 与 record_skill_use 仍按当前项目、主体、版本、有效期和次数核验。单项检查只读，不创建执行权或运行记录，不调用 Worker。
- skill.disable / skill.enable {id,revision} 维护者或 admin 下架、恢复定义。技能 state 为 已发布 或 已下架。下架和切版本均将有效安装变为 需重新授权，恢复后仍需再次确认。skill.rollback {id,revision,version} 仅选历史版本。
- skill.grant 由 pm/admin 明确为有效 Agent 授予当前版本说明，参数同 install 另加 agentId。个人安装不委托给 Agent。grant 不改变 Agent 可用命令或项目权限，agent 的安装由授权 PM 或 admin 按安装编号和修订撤销。第 5 线按本人 ID、版本、授权状态裁剪。

#### Skill 使用和改进

- skill.use {id:安装记录编号,revision,task,permission?,cost?,costUnit?}。执行人在进行中或待返工的本人任务登记使用，按任务交付轮次去重，保存当次版本，返回安装记录。成本为非负数，有成本时填单位。skill.stats {id:技能编号,version?} 按项目和技能版本读使用次数 uses、已验证数 verified、首次通过 firstPass、返工数 reworked、覆盖任务 tasks 和分单位 costs，缺测保留未知。
- skill.suggest {id:技能编号,revision,bugs:string[],reason,version,desc?,permissions?}。新版本候选和关联缺陷写入 suggestions[]。skill.replay {id,revision,suggestion:建议编号,cases:[{bug,before:boolean,after:boolean,evidence}]}，维护者、qa 或 admin 追加新旧版本回放结果，不执行代码。
- skill.approve / skill.reject {id,revision,suggestion,reason}，维护者或 admin 人工决定。批准前所有关联案例需回放，当前版本必须仍为建议基线。以上修改命令返回技能实体。

<a id="extra-11"></a>
### 分页查询

沿用工作项约定，真人使用 proposal.list、bug.list、version.list、skill.list。参数均可选。page 从 1 开始，pageSize 默认 50，最大 200。通用 q、state、author。提案可按 period、priority、impact、cost、tag、source 和 sort（按优先级或按时间）筛。Bug 可按 req、task、owner、priority、block（布尔）和 version 筛。技能支持 scope、type。结果 {items,total,page,pageSize,groups}，total 和 groups 是全部匹配结果的总数与分组数，分页只作用于 items。Skill 按 type 分组，其余按 state。

<a id="extra-12"></a>
### 当前联调约定 · 查询与证据

- 按第 2 线页面的 periodMembers，proposal.list 的 period 同时匹配首发期和导入文件关联期。按提案编号去重后排序、计数、分页。支持同页面 matrix（如 高/中）和 star（布尔值，勾选时仅高优先级）。首发期和原文不改。批量采纳、调研和拒绝的参数沿用上表。
- bug.list 可传 state='待我处理'。结果根据调用人的实际角色、领取与复测责任和最新运行计算，groups 保留各缺陷原状态。待我处理不作为可写入的缺陷状态。
- 缺陷管理命令与项目快照共用最新执行权状态。真人复测驳回后，若原修复 Agent 的委托失效且运行显示已撤销，旧表单提交 bug.suspend 或 bug.cancel 返回 409。需先核对成果并通过 automation.requeue 交回，再按缺陷最新修订处理。交回不清除原修复证据或解除阻塞。
- bug.reopen 清空当前修复说明、提交、构建、自测、复测结论、复测人及领取人，历史 rounds 保留，下一轮编号接续递增。接管验证仅锁定当前被接管的构建轮次。页面使用项目快照中的最新运行，已结束的验证接管显示已交回，takenBy 保留供追溯。
- version.check 与 version.release 沿用六类检查。evidence 读取任务最后交付轮次的 checks，核对当前需求 scopeRevision、交付构建、独立验证人和条款覆盖。分次验证可由不同测试人完成。缺少明细或仍待复验时不放行。
- proposal.review 以同项目发布归档的 requirements 与 details[].source 校验原需求和提案。页面用 proposalRelease 检查同一发布记录的编号、需求范围和来源。关联缺失时提示核对并隐藏提交，有权评审者直接提交返回 409。nextReview 可空或填有效 YYYY-MM-DD，错误日期返回 400。reviews[] 记录 req、release、visibleAt。实测缺失、无证据或未记录用户可见时间均标为证据不足，保留 0 与人工决定，不从登记时间推算观察期。
- skill.grant 检查 Agent 及原委托人当前权限。skill.revoke 增加 revokedById。skill.stats 按使用对应的任务交付轮次计算。独立验证失败或 PM 预览退回均计返工，同轮计一次。未验证的退回不计已验证，仍需复验的旧结论暂不计已验证。首次通过仅统计首轮通过且未被退回的使用记录。授权切换不改历史版本的统计和费用。

<a id="automation"></a>
## 执行权、自动化与 MCP 接口

[服务模块](../../server/automation/) · [本机验收](DF-研发协作平台-开发记录.md#local)

[单轮费用 · 协调线页面和跨端测试](#automation-1) · [本轮 R14 / AF-02 · 第 2 线与协调线优先接入](#automation-2) · [前端与协调接口](#automation-3) · [服务端接口](#automation-4) · [外部客户端](#automation-5) · [已核对 3、4 的补充约定](#automation-6) · [已实现补充](#automation-7) · [持续取活和交接补充](#automation-8)

<a id="execution-context"></a>
### DF-R14 · 自动接续开发工作

沿用[自动化命令](../../server/automation/contract.ts)、[工作项交付](../../server/work/evidence.ts)和[连接器工具](../../connector/tools.ts)。本节承接归并前的自动化接口文档。03 线负责交付证据与验收约束，05 线负责本机适配与回执恢复，协调线负责按运行取数、项目事务、任务详情和联测。前置为现有项目、有效授权及可执行任务。无新数据库迁移。

| 时点 | HTTP 命令 | MCP 与 CLI 工具 | 结果 |
|---|---|---|---|
| 领取 | `automation.claim` 或 `automation.next` | `claim_task` 或 `claim_next` | 保留 run、lease、item，追加只读 context。自动取活无候选时仍返回 null |
| 开工和续租后复核 | `automation.context` | `get_execution_context` | 传 id、lease、workId、可选的原 snapshotId。返回当前 context 和表示原快照是否过期的 stale，不写事件、修订或回执 |
| 本轮开发结束 | `automation.report` | `report_delivery` | 仅限该任务的 develop 运行。返回 run 与 result。成功时 result 为交付任务摘要，未生成交付为 null，原因见 run.reason |
| 结果未知 | GET /api/projects/{projectId}/operations/{operationId} | `get_operation_result` | 用原项目、本人身份、原操作号查询。重试必须保留同一操作号和载荷。不同输入占用同一号返回 409 |

HTTP 统一向 `/api/projects/{projectId}/commands` 提交 type、operationId、payload，结果包装为 revision、result。MCP 和 CLI 写工具把 operationId 与参数同层传入。服务端每次重查项目成员、受托人、授权来源、工作项范围、执行权、期限和阻塞。撤权后不返回原正文。受限前置只给数量。仅回传本轮可读的关联缺陷、已解决且未被替代的决定、当前构建和有效的逐条验证。讨论、人员目录、旧审批、私有字段和执行权凭据不进入 context。

- context 包含 project、version、requirement、task、dependencies、hiddenDependencies、bugs、decisions、delivery、verification、scope 和 run。需求含 revision、title、desc、criteria、design、baseline，任务含 revision、title、desc、criteria、end、state。只有当前任务进入 task。contentId 绑定执行依据，snapshotId 再绑定运行修订与租期。续租或上报进度后先核对旧依据，只有 contentId 相同且运行修订与本人回执一致才可继续。快照已失效时原领取回执裁掉内容，返回 stale，不能读取的旧运行直接拒绝。
- 同一需求下并行工作时，其他任务的领取、局部等待或交付可以改变父项的展示修订与阶段。当前任务和绑定任务的缺陷仍核对本项及共同依据。改动标题末尾中文句号可继续，新增讨论、共同决定、验收条款和委托变化需重新核对。整条等待期间拒绝任务交付。新领取的关联缺陷还绑定对应任务修订，修订变化时拒绝旧执行端读写，转人工核对。升级前已发出的缺陷执行权沿用原校验，旧快照需重读。
- report 传运行 id、revision、lease，实际开发所用的 workId、workRevision、snapshotId，以及可选事实 code、build、evidence、environment、progress、next、risk、tests。tests.status 可取 passed、failed、unknown，summary 可省略。执行端只需输出一条 type 为 report 的终态及事实。本机 worker 补齐引用，执行端无权指定运行或修订。缺少 code、build、evidence 任一项或自测失败时只记异常和进度，结束本轮且不自动重试。其他缺项保持未知，既不推算也不沿用上轮。
- 成功时在同一项目事务内依次记进度、调用 task.deliver、结束本轮并保存原操作结果。运行完成仅表示本次提交结束，任务进入待联调。独立验证、缺陷拦截和产品验收仍由原规则决定。过期、失权、目标不符、旧修订或新增阻塞时拒绝写入。无法查证原操作结果时保留 OUTCOME_UNKNOWN 和原操作号，不另报失败。持锁期间只处理本地业务与数据库。
- 先升级服务端，再升级连接器。停用自动回写可切回原 submit_delivery 或人工流程。撤回执行权前核对外部进程和未交回成果。已写入的事实保留在原交付轮次和运行记录。未接托管代码库、远程构建或部署。

<a id="automation-1"></a>
### 单轮费用 · 协调线页面和跨端测试

- automation.policy 新增 maxCost?:number|null、costUnit?:string。设置时两者同传，金额为非负有限数，单位去首尾空白后 1～32 字符，按原样区分，不换算。两者均省略保留当前设置。清除传 {maxCost:null,costUnit:''}，也允许只传 maxCost:null。默认 policies[0].maxCost=null、costUnit=''，旧快照字段可能缺失。**0 是有效上限**，阻止领取新作业并冻结在途运行。单项限制的表单无须改动。
- run.cost:number|null 为本轮最近回报的累计实际费用，run.costUnit:string 为本轮单位，run.maxCost:number|null 为本轮上限。无报告时 cost=null 显示「未知」，已报 0 须显示 0。进度节点 milestones[] 同时保留 cost、costUnit。运行中收紧当前上限即复查，达到或超过上限或切换不兼容单位均冻结。放宽或清除只作用于后续轮次，旧轮次不自动恢复。
- automation.progress / MCP、CLI 工具 report_progress / worker 的 type=progress 事件新增可选 {cost:number,costUnit:string}，进度文字 progress 仍必填。费用成对出现，首报后单位不变，累计金额可持平、不可降低。未上报沿用原值。负值、缺单位等格式错误为 400，金额回退或单位不符为 409。费用达到上限时本条进度成功落库，返回 run.state='已暂停'，reason 含「费用上限」，清除执行权，禁止后续提交和自动重试。仍须人工核对后接管或交回。
- 按执行端真实回报停止后续授权。未知不折算成 0，不自动累加 Skill 使用成本，无法替供应商限费。原有时长、次数、并发和撤权规则保持生效。已用真实 PG、MCP、CLI 和适配器实测常规上报、触顶、超额、执行中下调上限、停止及同一缓冲区后续输出丢弃。

<a id="automation-2"></a>
### 本轮 R14 / AF-02 · 第 2 线与协调线优先接入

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

结合[项目命令约定](#objects)使用。时间均为 ISO 字符串，项目内用原对象 id，owner、agent 为成员 name。前端调用 act(type,payload)，由根加 operationId，返回下列实体。所有命令均按项目事务串行，失败整笔回滚，禁止吞掉子命令异常。

<a id="automation-3"></a>
### 前端与协调接口

- 仍用 issueAgent({name,capabilities,expiresAt})、revokeAgent(id)。根写 agents、members 和身份表，保留已撤销记录。写入 issuedBy（人类成员 id）和 issuedByName。仅 admin/pm 签发、撤销。禁止代理再次授权。撤销时在同事务调用 5 导出的 revokeRuns(ctx,agentId) 立即冻结未结束运行。GET、SSE、幂等结果重放也要重验授权。根在 GET 副本上调用 publicData(ctx)，每次 dispatch（含嵌套）先 guard(ctx,type,p)。
- capabilities（5 导出 CAPABILITIES）为字符串数组，精确枚举 plan 拆分需求、develop 开发子任务、fix 修复 Bug、verify 独立验证任务及 Bug、maintain 执行维护、report 报告 Bug。读取随上述权限按对象裁剪。无通配符，无 PM 验收/发布权限。前端支持多选。每位 Agent 单独签发，不共享令牌。
- automation.policy {id:'default',revision:0,mode:'manual'|'mixed'|'auto',paused?:boolean,leaseSeconds?:number,maxMinutes?:number,maxConcurrent?:number,maxRetries?:number,maxCost?:number|null,costUnit?:string,versions?:string[],ends?:string[],capabilities?:string[]} → policy。初始 policies=[]，默认 manual，首次 revision=0，之后传 policies[0].revision。空 versions/ends 不限，capabilities 缺省全选，空数组禁用。默认租约 120 秒、单轮 60 分钟、项目并发 4、重试 2 次、未设单轮费用上限。manual 停止新取活并冻结存量执行权，mixed 仅按编号主动领取，auto 可无人轮询。paused=true 冻结现有运行，解除后需核对再入队。修改规则按新权限重查。仅 admin/pm。
- automation.maintenance {source,key,title,desc?,dueAt?,version?,end?} → maintenance，按 source+key 在项目内去重，默认立即到期。admin/pm/dev。maintenance[] 有 id,title,desc,source,key,dueAt,version,end,owner,state,revision,updated,evidence?，状态 待领取/进行中/已完成。
- automation.pause / automation.takeover / automation.requeue 均传 {id:运行id,revision:运行修订,reason:string} → run。pause 立即冻结。takeover 与 requeue 必传 checked:true 表示人工已核对旧进程、工作区和未提交成果，可加 summary,next,risk,evidence。接管转给操作人，交回恢复同编号队列。admin/pm 可管理，dev/qa 可按岗位接管、交回本人的工作。automation.complete {id:维护项id,revision,evidence:string} 供接管人完成维护。
- runs[] 从末尾看最近。字段 id,revision,kind:'requirement'|'task'|'bug'|'maintenance',workId,title,action:'plan'|'develop'|'fix'|'verify'|'maintain',agentId,agent,issuedBy?,round,policyRevision,state,startedAt,updated,expiresAt,heartbeatAt,progress,next,risk,reason,cost,costUnit,maxCost,workspace?,endedAt?,takenBy?。state 为 运行中/已暂停/状态未知/已撤销/已接管/已交回/已失败/等待中/已完成。只有 运行中 消耗并发。心跳不更新业务进展。handoffs[] 包含 id,runId,workId,by,summary,next,risk,time。无页面能启动外部客户端。lease 不下发给前端，GET 只读派生超期状态。

<a id="automation-4"></a>
### 服务端接口

领取由 5 在同一事务内同步 ctx.dispatch('requirement.claim'|'task.claim'|'bug.claim',{id,revision})，复测不改原 owner。要求 3/4 在授权后允许 actor.kind='agent' 以本人身份进行下列技术动作，自身仍做对象级和状态校验。人类走原接口。5.guard 阻止第三方抢占已持有或冻结的执行权。接管/交回由 5 核对并变更原 owner、state 和修订并发事件，验证类不改开发 owner。字段见 [工作项](#work) 和 [扩展业务](#extra)。

- 需求拆分逐个 task.create {req,revision:当前父修订,title,desc,end,...}，依赖及验收标准按 work接口。任务 task.deliver/verify/assist/resume，产品等待 decision.create，需求 requirement.comment。任务归属者与独立测试者分开，驳回凭原 owner 重新进入队列。决定答复后仍核查其他等待、依赖、阻塞缺陷和当前归属。
- bug.create/claim/fix/retest，关联 req/task 由 5 核对，独立复测不可是修复者。驳回保留原修复者，复测结果按轮次追加。5 不代签或越过发布门槛。

<a id="automation-5"></a>
### 外部客户端

使用根的项目 GET 和 POST commands。Agent 业务写入统一通过下述 automation.* 进入，与人工使用同一条 ctx.dispatch 和数据库事务。Agent 禁止裸调其他模块、管理命令、指定其他身份或传入任意命令。GET 副本提供 queue（可领取和等待原因），只含授权上下文。

- automation.claim {kind,id,revision,action?,workspace?,resumeReason?} 或 automation.next {actions?:string[],workspace?} → {run,lease,item}，自动无活返回 null。workspace 仅本地别名。租约只通过首次结果和同一授权操作重试返回。
- 运行命令均带 {id:run.id,revision:run.revision,lease}。automation.renew 续租，automation.progress 加 {progress,next?,risk?,cost?,costUnit?}，automation.handoff 加 {summary,next,risk?,evidence?}，automation.fail 加 {reason,retryable?}，automation.release 加 {reason}。返回 run，后续用最新 revision。冻结、超期、失联或撤权后旧租约不可续、不可回写。
- automation.execute 另加 {command,payload}。command 为 plan（payload={revision:需求修订,tasks:[...]}）、task.deliver/verify/assist/integrate、decision.create、requirement.comment、bug.create/fix/retest、maintenance.complete。payload 为对应业务对象参数，必须带业务修订（创建例外）。返回 {run,result}。交付、验证、等待、拆分结束本轮并释放槽位。单独提测、追加讨论及报告缺陷保留本轮。技术动作与 PM 签收分别记录。
- MCP stdio、CLI、常驻执行端共享 HTTP 契约、操作标识和权限。连接器不接收平台下发命令行、凭据或路径。入口见 [连接器](../../connector/README.md)，实测见 [执行端记录](DF-研发协作平台-开发记录.md#line-5)。

<a id="automation-6"></a>
### 已核对 3、4 的补充约定

- plan.tasks 每个子项 {key,title,end,desc?,criteria?,resources?,dependsOn?}，key 在本次计划内唯一，dependsOn 填同计划的 key，服务端检查环并按顺序转为真实子任务 id。不能由 Agent 指派。已有拆分不重复进入计划队列。优先处理原修复者/开发者的驳回，独立验证用原 build 和 round，task.integrate 可选。持有执行权的 Agent 调用 requirement.comment 和 decision.create 填父修订。5 只允许对当前租约指向的单项发起决定。
- 对接 extra 的 bug.fix 要求 fix、code、build、evidence，bug.retest 要求 pass、verdict、build、round。使用 bug.create 需要同时有 report 和当前租约权限。skill 仅按本人有效安装版本、授权返回摘要。
- GET /api/projects/:id/operations/:operationId 按主体、项目和当前读取权限查操作结果。中断后可使用相同 operationId 和原内容重试，改内容会被拒绝。审计与 SSE 不传 lease、令牌。

<a id="automation-7"></a>
### 已实现补充

- 根提供 operations 查询。5 保留本人授权范围内已结束的 runs 供断线后核对结果。Agent 不读取未获授权的提案、文件、成员、私有安装和原始事件流。
- agent.heartbeat {mode:'interactive'|'scheduled'|'daemon'} 只更新该 Agent 的 clientMode 与 lastSeen 并返回 null。时间是最近联系点，不证明仍在工作。不能通过该命令启动客户端。
- automation.claim 和 automation.next 可带 resources:string[]。同一规则、接口等重叠时 run.conflicts 给出共同资源，范围外工作隐藏编号与执行人。task.integrate 传子任务 id、revision、evidence?，转待测试，仍在原验证轮次内。task.verify 需 build、round、pass、evidence，可传 criteria、code。bug.create 支持 key、build、evidence，自动关联当前任务与需求。提交后重读结果中的 run 修订。
- 技术协助 task.assist 会结束当前运行。收到协助后，原执行者可通过 automation.claim 传当前任务修订和 resumeReason，事务内调用 task.resume 并发放新租约。自动轮询不会代为解除求助。协作人或 PM 也可以通过工作项接口先解除，自动执行端再按原编号领取。
- 失败退避从 2 秒开始，按 2 倍递增，上限 300 秒。故障和复测驳回分别限次，超限交由人核对。过期不会自动转移执行权。运行中最近 20 个进度节点见 milestones，心跳不增加该列表。

<a id="automation-8"></a>
### 持续取活和交接补充

- automation.release 的 run.autoAfter 及本人 queue 项的 autoAfter 是本次交回后再次自动领取该项的最早时间。默认间隔 30 秒，仅对同一受托人和当前工作生效。其他人可立即领取。claimable 仍表示有权按编号领取，automation.next 自动跳过间隔内的项。人工核对后交回不附加该间隔。
- get_project_context 可选 includeRuns=false 省略 MCP 回包中的运行历史。get_work 返回当前职责可读的 handoffs，每条含 runId、workId、workRevision、round、action、kind、by、time、summary、next、risk、evidence、reason。旧记录缺少的字段不推测。任务的 assists 包含协助结果，rounds[].checks 保留历次条款验证依据。write_handoff 及本地 handoff 事件可选填 evidence，最长 4000 字符，只传可分享的证据。
- 人工验证接管仅约束当前提交和当前复验轮次，提测与部分验证不解除。结束时最新运行在读快照中显示已交回，保留 takenBy 和原历史。新交付或复验不继承旧轮次的专属验证权。只有整体通过才清零连续驳回计数。被驳回时原负责人委托已失效，需核对后交回，原轮次记录不改写。
- 验证端报告技术故障后，真人仍可按业务权限独立验证。部分条款通过时保留本轮限制。真人完成或驳回、开发再次提交、要求复验时，原验证故障及退避不阻止新工作，旧窗口不能据此接管新构建。验证端主动交回的 30 秒间隔也仅约束同一轮验证。自动驳回超限仍由管理者核对后交回。若验证端已交回，真人驳回时发现原开发者已撤权，管理者可从待处理的运行核对后解除原分配。原始提交、复测人与证据保留。
- 验证轮次标识仅在服务端使用。旧记录缺少该标识且工作仍待验证时，须在 workRevision 后有明确的新修复、新交付或复验证据，才解除旧轮次的限制。缺陷按修订对应的 bug.fix 日志核对，任务按同一编号更高修订的 task.deliver、task.invalidate 活动或后续交付、复验时间核对。仅工作修订增加或活动移出快照不会释放原接管。证据不足时保留原限制，核对后可按原有约定交回。请求参数不变。
- 有权成员对已关闭或已撤销的缺陷执行 bug.reopen 后，原编号和运行轮次接续，故障与返工次数重新计算。旧运行的退避、自动领取间隔和接管关系不延续。新运行领取前，上一轮的失败或接管在当前快照中显示已交回，旧管理请求返回 409。原始运行记录和修复证据保留。bug.suspend 与 bug.resume 不开启新一轮，运行中或冻结时仍须先核对交回。
- 本机 MCP 子进程意外退出时，连接器重连后按原 operationId 查回执。明确未入库时按原标识和相同内容重试。适配器在同一轮先提测再验证，或先讨论再操作当前需求时，可沿用输入时的业务修订，worker 会采用本轮自己已确认的中间回执修订。直接 MCP 或 CLI 调用仍使用最新修订。明确拒绝的业务写入只在原租约仍有效时报告失败，未确认结果不自动重跑适配器。

<a id="pm-plan"></a>
## DF-R21～32 · 四批联合验收

[产品要求](DF-研发协作平台-需求.md#pm) · [画面对照](../UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md#next) · [当前范围](DF-研发协作平台-协作接续.md)

以下为设计阶段确定的依赖和检查项。实际启用范围需逐项验证，未登记通过的接口不能用于安排自动执行。

| 里程碑 | 前置与任务 | 交付检查 |
|---|---|---|
| 一 · 单项目决策 | 基于 R01、R12、R14、R17 开展 R32、R21、R25、R26，接入 PM-01、03 | 用 PM-84 走通独立回答、裁决、收件、行为确认、复验和撤权 |
| 二 · 持续协作 | 在第一批与 R13、R15、R18 上开展 R23、R27、R22，接入 PM-02 | 两个隔离项目各建同号任务，验证跨产品查看、离线预演、中断、人工交接和恢复 |
| 三 · 方案取舍 | 依赖 R11、R23、R26，开展 R24、R28、R29，接入 PM-04、05 | 用同一用户任务比较现有路径和分支，验证组合重验、未关联变化与证据缺口 |
| 四 · 长期验证 | 依赖 R08、R19 和前三批，开展 R30、PM-06，联合回归 R31、R32 | 从目标到一次发布后复盘，覆盖缺测、实测为零、保护指标恶化和暂停后不再派活 |

每批分别记录 HTML 交互、正式页面、服务端权限与真实执行证据。联合验收需保留项目、构建、身份、操作轮次和可复查结果。设计样例中的计数、时长和效果不作为生产结论。

<a id="pm-api"></a>
## DF-R21～32 · 联调约定

以下是暂停时待核对的接口草案。已运行版本的命令见本册上方[工作项](#work)、[扩展业务](#extra)和[自动化](#automation)。

await portfolio() 返回 {projects:[{id,name,prefix,role,rows:[{id,type,title,revision,deadline?,timezone?,page?,targetId?,...}],error?:string}]}，仅含当前身份有权查看的项目。失败只在对应项目标 error。前端须实时更新，不把结果持久存储。跳转用 await switchProject(id) 后 navigate(page,targetId)。根提供 await receipt(operationId) 返回 {result,revision}，未找到为 404。act(type,payload,operationId?) 支持传原操作号。请求结果未知时抛出带 operationId 和 code='OUTCOME_UNKNOWN' 的错误。重发前核对原结果，键和载荷不变。

<a id="pm-3"></a>
### 场景、行为、承诺与本人待办

<details>
<summary>展开字段、动作与权限约束</summary>

#### 给 01、04、05 和协调线的接口

根注册 server/work/insight.ts 的 handle(ctx,type,p)、publicData(ctx)、portfolio(ctx)。**只读命令仅 insight.compare**，其余为写入，使用 act(type,payload,operationId?)。publicData 在 automation.publicData 前对已鉴权副本调用。人类从 data.insight 读取 {today,sessions:Session[],rules:Rule[],promises:Comparison[]}。id 均为字符串，成员传成员 id，时间传带时区 ISO，timezone 为 IANA 名称。写入仅返回 {id,revision}，成功后读取刷新快照，旧修订 409。记录含 by、byId、time。

##### 54、55 场景与裁决

- insight.open {req,revision:当前需求修订,title,deadline,timezone?,participants:成员id[],scenarios:[{title,role,condition,input,action,expected?,tasks?:任务编号[],criteria?:条款原文[],ruleIds?:行为id[]}]}。PM/admin 发起，至少两个不同的非样例成员。可邀请有效 plan/develop/verify 端。按当前需求和场景冻结。tasks 只填同需求任务。**05** 关联任务未决场景通过既有 task.pendingDecisions[] 阻塞，未关联任务不扩大停工范围。需求范围变更时解除旧场景等待并标过期。
- insight.answer {id:Session.id,revision,answers:[{scenario:场景id,answer:预期结果,basis:依据,violations?:冲突行为id[]}]}。仅受邀本人按全部场景一次提交，不可代答。**05** 请在允许的外部工具内转发该操作，及下方 insight.ack，按项目委托核对。将本线已裁剪的 data.insight.sessions 留给受邀 Agent，或用 server/work/insight.ts 的 agentSessions(ctx) 获取本人范围。不得原样返回库中 insight。
- insight.decide {id,revision,scenario,answerId:所选回答id,reason,equivalent?:boolean}。PM/admin 在收齐或到期后逐场景确认或改判。等义也须填写依据，冲突答案不可选。insight.follow {id,revision,scenario,action:'请补证'|'提交补证'|'转交'|'恢复裁决',reason,personId?:成员id}，补证请求、转交必传 personId，转交只给真人 PM/admin。insight.ack {id,revision,scenario} 仅收件本人。以上 id、revision 均属 Session。
- Session = {id,title,req,reqRevision,scopeRevision,revision,deadline,timezone,participants:[{id,name,kind}],submitted:string[],missing:string[],revealed:boolean,stale:boolean,canAnswer:boolean,scenarios:Scenario[],examples:Example[],...}。Scenario = {id,...创建字段,state:'收集中'|'一致'|'有分歧'|'未答齐'|'已裁决'|'补证中'|'已转交'|'已过期',answers:[{id,by,byId,time,answer,basis,violations:string[]}],canDecide:boolean,assignedId?,supplement?:{actorId,name,reason},followups:[],history:Example[],decision?:Example}。Example = {id,scenario,answerId,answer,reason,equivalent,by,byId,time,tasks,criteria,notices:[{actorId,name,time,acknowledgedAt?}]}。揭示前即使 PM 也只见自己的答案。场景同文一致仍可确认，裁决生成示例并通知，改判按实际变化要求复验。旧版仅历史可查。

##### 56、57 长期行为

- insight.ruleCreate {req,revision:当前需求修订,title,scope:功能范围,role,condition,must:必须结果,forbidden:禁止结果,positive:正例,negative:反例,method:验证方法,ownerId?:默认本人,tasks?:任务编号[],criteria?:条款原文[],featureId?:功能id} 保存草案。insight.ruleConfirm {id,revision} 生效。insight.ruleReplace {id,revision,reason,...需改变的定义字段} 以新修订替换，历史保留。三者限真人 PM/admin。
- insight.ruleSchedule {id,revision,task,build,verifierId,dueAt} 安排独立复验，insight.ruleCheck {id,revision,task,build,pass:boolean,evidence,bug?:缺陷编号} 由独立 qa/admin 核对当前实际交付。旧轮次、过期安排、交付本人无效。以上传 Rule 的 id、revision。**04** 发布检查可调用 server/work/insight.ts 的 ruleBlockers(ctx,reqId) 取未通过的长期行为编号 string[]，需求签收由 03 拦截。条件授权另见第 5 线。
- Rule = {id,revision,req,...定义字段,owner,ownerId,state:'草案'|'生效中',effectiveRevision,history:[],checks:[],schedules:[],targets:[{task,title,build,round,state:'已通过'|'冲突'|'待复验'|'缺证',verifierId?,dueAt?,evidence?,bug?,canCheck:boolean}],status:上述状态或'待确认'}。以当前交付构建为准，历史按 checks 查。空 tasks 表示该需求全部任务。

##### 46、47、61 今日与交接

- today = {pending:Row[],previews:Row[],reviews:Row[],completed:Row[],next:Row|null,brief,agents:[],nextReview:Row|null}。Row = {id,type,title,revision,deadline?,timezone?,page,targetId,owner,summary,next,ready:string[],blocked:string[],reasons:string[],pinned:boolean,req?,scenario?,time?}。type 取 decision / scenario / rule / branch / goal 等，page 沿用 pm-diff、pm-rule、pm-branches 等或 detail。portfolio(ctx) 返回本人 pending 数组，根加项目外层。insight.pin {id:Row.id,type:Row.type,revision:Row.revision,pinned:boolean} 只改变本人排序。旧决定仍通过 decision.resolve 等处理。
- brief 优先使用 05 的最近窗口，无窗口从真实交付汇总最近 24h。字段沿用 [离线与交接](#pm-5) 的 Brief。收件、最近实质进展分开。离线确认用 away.ack。

##### 69 PM-01

- data.insight.promises 每个需求一条 Comparison。也可只读 insight.compare {req,fromRevision?:此前需求修订,criteria?:候选条款原文[]}，省略时对照最近一次内容变化与现行条款。Comparison = {req,title,source,revision:当前需求修订,fromRevision,rows:[{id,kind:'放宽'|'遗漏'|'新增'|'措辞'|'证据变化',before,after,by,time,tasks:string[],criteria:string[],ruleIds:string[],impact,mark?:{choice,reason,by,time}}]}。
- insight.promiseReview {id:需求编号,revision:当前需求修订,rowId,choice:'保留原范围'|'补回原条款'|'接受新增'|'等义'|'重新验证'|'要求补证',reason,fromRevision?,criteria?}。后两项参数与比较请求保持一致，处理仅记录评审，绝不自动放宽长期行为或覆盖原条款。PM/admin 才能提交。

##### 补充对接

- **05、根** 按[执行端约定](#pm-5)导出 agentSessions(ctx)，只返回项目及单项权限内受邀端的 Session[]。请在 automation.publicData 清空数组之前调用。Agent 的 insight.answer、insight.ack 返回 null 供根回执重试，不产生执行权。人类写入返回 {id,revision}。05 若先完成 away.publicData，今日直接读取 data.awayBrief。
- **01** 无人作答、失去联系或全部选项冲突时，PM/admin 可 insight.close {id,revision,reason} 撤回本轮余下问题，释放本轮等待。未答不等于同意。可重开新场景。insight.ruleCreate 和 ruleReplace 可传 appliesTo:其他需求编号[]，跨版本对这些需求的任务复用同一行为，targets 按任务编号逐条提供，按行为与构建汇总见 builds:[{build,status,tasks:string[]}]。规则检查与安排可附 round:目标交付轮次、taskRevision:任务修订以核对旧页面。

##### 角色与实数校准

- 根请注册 insight（只读仅 insight.compare）。目前 03 服务已可导入，Agent 写入结果固定为 null。01 请在选人时过滤 m.disabled 和样例。账号停用、成员移除、登录角色变化均重新核对。长期行为安排和核对建议均携带目标的 round、taskRevision；同名构建重交或验证依据变化后必须提交 taskRevision。仅 PM/admin 可查承诺差异和项目交接。无离线窗口且最近 24 小时没有交付或运行时 brief=null，不会生成虚构统计。
- 项目自定义角色通过 actor.permissions 核验 insight；若根能在非持久化成员信息中提供权限，可进一步在指派前排除没有对应权限的自定义角色。当前项目成员快照仅有 profileId 与 profileName，提交时仍核对实际权限。

</details>

<a id="pm-4"></a>
### 产品功能、分支、回放和目标

<details>
<summary>展开字段、动作与权限约束</summary>

#### 给协调线和第 2 线

- server/extra/product.ts 导出同步 handle(ctx,type,p) 和 publicData(ctx)。根在 automation.publicData 前调用。**只读仅 product.replay、product.cost**。其余命令有审计与操作回执。所有命令只有一个点。以下省略 product. 前缀。所有更新都加 {id,revision}，子项操作用所属主记录的 id 和 revision。写入返回 {id,revision,state?,req?,branch?}，刷新读快照。日期 YYYY-MM-DD，时刻带时区 ISO，人员按成员 name，引用对象按 id，数字不传字符串，未知费用和实测传 null 或省略。
- data.product = {features,experiments,reuses,prunes,frames,goals,plans,checks,predictions}，各组均为数组，旧项目无数据返回空数组。主记录含创建参数、id、revision、by、byId、time、updated、history[]。真人项目成员可读。下文未注明的写操作限真人 pm/admin，候选构建独立核验。第 1、3 线可从 experiments、goals、checks、predictions 的 id/name/state/date 进入对应评审。
- 给第 5 线，Agent 无直接 product 写权限。请在 automation.execute 的有效授权内开放只传结果的嵌套 dispatch(ctx,command,{...payload,runId:r.id})，不结束原运行。product.discover 需 report，product.deliverBranch 需 develop，product.verifyBranch 需 verify，product.reportCheck 需 plan 或 develop，product.collectGoal 需 plan 或 develop。每项绑定真实 req 和有效运行，服务再次核对委托、执行者与依赖。不靠前端传角色或自报运行。请反馈接入情况。

#### 48～49 功能地图 features

- feature {name,module,owner,description,req?,parent?,roles?:string[],upstream?:string[],downstream?:string[],limits?,design?,api?,model?,bugs?:string[],release?,live?,evidence?,expiresAt?}。parent 和上下游为功能 id，release 是已有发布 id，live 是线上说明，没有发布只能建候选。快照另有 online:{release,version,build,visibleAt,description}|null、candidate:{req,title,version,stage,builds:string[]}|null、bugs:string[]、aliases:string[]、discoveries:[]、drafts:[]。
- discover {summary,evidence,build?,expiresAt?} 项目成员提交发现，进入待核实。confirmFeature {reason,name?,description?,release?,live?,evidence?,expiresAt?,api?,model?,design?,limits?,upstream?,downstream?,parent?,req?,bugs?,roles?} 仅负责人或管理员核实并留旧修订。changeFeature {kind:'改造'|'替换'|'拆分'|'下线',desc,title?} 真人生成待评估需求，drafts[] 记录原功能和 req，不改现网。

#### 50～53 产品分支 experiments

- experiment {name,req,reqRevision,baseline,script,sample,role,device,preview?,expiresAt?}。baseline 是已有发布 id，或未登记时填写独立基线构建名。返回快照含 build、state、branches[]、blind、choice、stale。branch {name,purpose,executor,verifier,environment,isolate:true,timebox:1～180 整数,limit:大于0且不超过100,costUnit?} 创建独立候选，默认 CNY。branches[] 含 id、上述参数、state、build、preview、expiresAt、risk、result、cost、minutes、rounds[]、available。
- startBranch {branch} 指定执行人领取。deliverBranch {branch,build,preview,expiresAt,result,evidence,risk,minutes,cost?:number|null,costSource?,failed?:boolean} 执行人提交，失败可只填 branch、failed、result、evidence、minutes。verifyBranch {branch,build,pass:boolean,evidence} 指定独立验证人核验。mix {与 branch 相同,parts:[{step,branch}],conflicts,resolution} 至少两个不同已通过来源，必须重新交付和验证。choose {branch,reason}，branch 可为候选 id、baseline 或 none。endExperiment {reason} 停止派活，recycle {branch,result,confirmed:boolean} 回填回收结果，未确认不算已回收。
- blind {id,revision} 启动本人盲评，快照 experiments[].blind={id,state,items:[{token,label,preview,tried?,note?}],first?,final?}，揭示前隐藏 branches 及基线信息。tryBlind {token,note} 每个样本记录体验。reveal {token,reason} 全部试完后首次选择并揭示，token 也可为 none。揭示后 items 增加 branch、name、executor、cost、risk、build。reviseBlind {token,reason} 改选，保留首次选择。盲评不自动采用。

#### 62～63 复用与精简 reuses、prunes

- reuse {proposal,task,success,release,features?:string[],steps:[{action,result,evidence}],options:[{kind:'现有路径'|'局部改动'|'独立开发',effort,maintenance,dependency,gap?,evidence?}]} 三方案各一项，steps 至少一条。decideReuse {choice:'复用'|'记录缺口'|'提交评估',reason,instructions?,gap?} 复用需操作说明，另两项只将 gap 转为待评估需求，返回 req。按原提案和缺口复用原关联，快照含 choice、reason、req、unreleased:string[]。
- prune {feature,reason,from,to,users?:number|null,only?:number|null,dependency?,alternative?,migration?,evidence?}。decidePrune {choice:'建议合并'|'建议下线'|'等待替代'|'补充证据'|'保留现状',reason,dependency?,alternative?,migration?,evidence?}。前两项须补全依据、依赖、替代路径和迁移。只记建议。

#### 64～65 变化回放 frames

- frame {feature,release,role,task,environment,kind:'新增'|'修改'|'移除'|'权限变化',steps:[{action,result,screen?,evidence}],req?,decision?,reason?,redacted:true}，release 为登记 id，role 为体验角色文字。真人 pm/admin、qa、release 可追加脱敏录制。非管理者只读自己项目角色对应录制。只读 replay {from,to,role,task?}（from、to 为时刻）→ {before,after,changes:[{feature,name,kind,req,decision,reason,state,before,after,comparable,reasons:string[],steps:[{action,before,after}]}],reasons:string[]}，顶层 before/after 为发布摘要或 null，变化行内为 frame 或 null。按功能去重。

#### 66～68 长期目标 goals

- goal {name,audience,owner,metric,unit?,base?,target,detail,source,guard,period:number,date,scope:'仅人工调查'|'调查、提交实验建议'|'调查、提交建议、验证样例',budget:number,costUnit?,stop,minSamples?:number,req?}，base、target 是含单位文本，period 是天数，budget 默认单位 CNY。快照含 state、round、rounds[]、values:number[]、spent:number|null、current:number|null、risk:boolean、next、collection:{id,state,owner,...}。
- collectGoal {base,evidence,samples:number,cost?:number} 负责人或管理人回填基线调查。suggestGoal {proposal,reason,cost?:number} 关联真实提案。decideGoal {approve:boolean,reason} 批准或拒绝，拒绝保留本轮。launchGoal {release,availableAt?,evidence} 只关联已采纳提案对应的真实发布。observeGoal {value?:number|null,samples:number,reading?,worse:boolean,evidence,cost?:number} 目标负责人或管理人提交观测。reviewGoal {choice:'继续观察'|'调整'|'停止'|'下一轮',reason,date?}，继续或调整须给新复盘日。pauseGoal {reason}，resumeGoal {reason,checked:true}。观测不足保留未知，保护指标恶化待复核，不自动发布。

#### 70～72 机会成本 plans、反例 checks、预测 predictions

- 只读 cost {version,req,executor,hours?:number|null,added?:[min,max],trial?:[min,max],estimates?:[{task,min,max}],replace?:string[],costs?:string[]}，version 为版本 id，req 为拟新增的需求 id，replace 为原任务 id。四个成本说明按方案顺序。返回 {version,req,executor,hours,parallel:string[],waiting:string[],scenarios:[{name:'直接插单'|'替换原项'|'小范围试验'|'维持现状',min,max,risk,delayed:string[],parallel:string[],waiting:string[],verifyMin,verifyMax,cost}],token}。未知时长是 null。saveCost {同 cost,token,choice:方案名} 重新验证，保存预演。
- check {proposal,name,investigator,minutes,scope,stop,threshold:number,samples:number,req?}。investigator 为真人成员名或关联需求上受托端名称。startCheck {id,revision}，reportCheck {coverage,unknown,examples:[{sample,issue,count:number,hit:boolean,evidence}]} 均限调查人。快照含 deadline、state、examples、covered、hits。decideCheck {choice:'关闭'|'缩小范围'|'改题'|'继续调查',reason}。超时无结果不能算通过，重新发起创建新调查。
- predict {proposal,name,low:number,high:number,confidence:'较低'|'中等'|'较高',backup,overturn,conditions,date,minSamples:number,period:number,base?:number,req?}，比例 0～100，period 观察天数。reviewPrediction {source:'体验样本'|'上线观察',release?,build?,samples?:number,actual?:number|null,evidence?,verdict:'证据不足'|'执行偏差'|'原假设失误'|'适用条件发生变化',reason,next,guardWorse?:boolean}。快照含 reviews[]、state、due，体验数据不能替代上线观测，next 为复看日期。

##### 接口补充

- 给 05，确认 product.startBranch（develop）、product.startCheck（plan/develop）也需经 automation.execute，其他五项如上。每次调用加 runId。另提供 product.ts 的 agentAssignments(ctx,run) 纯函数，仅在已核对租约后用原始 ctx 调用，返回 [{command,id,revision,req,branch?,name,...任务必要字段}]，不会泄露其他候选和盲评。适合 claim/execute 返回时附带，或按现有执行权单独读取。若走 snapshot 可用 agentAssignments(ctx,run) 逐个当前本人有效运行计算。不会从公开快照给 Agent 全量数据。
- 给 02，操作人中文名必须为非样例成员。startBranch、startCheck 由本人调用。collectGoal 可按额外字段 collector 指定采集人（创建 goal 时传，默认 owner）。branch 的 verifier 与 executor 不能相同。step.screen 是脱敏界面说明。回放支持 fromRelease/toRelease 限定已登记的发布 id，替代 from/to，缺可见时间会说明不可比。角色字符串建议普通成员、只读成员、项目管理员。实验基线有可用 preview 与 expiresAt 才可纳入盲评。正式输入和枚举以本页为准。

</details>

<a id="pm-5"></a>
### 条件授权、离线与交接

<details>
<summary>展开字段、动作与权限约束</summary>

供第 1、3 线及根接入。时间为带时区 ISO 8601，timeZone 为 IANA 名称，成员用 id，version 为版本名。仅项目真人 pm/admin 管理。根请在 server/projects.ts 接入 server/automation/away.ts 的 handle(ctx,type,p) 和 publicData(ctx)，**仅 away.preview、away.inspect 为只读命令**，在 automation.publicData(ctx) 之前对副本调用 away.publicData(ctx)。写命令仍带 operationId。公开快照字段均为可选，Agent 不获取管理数据。

#### 58 条件授权

- 试跑调用 away.trial {kind:'task'|'bug'|'requirement'|'maintenance',workId,revision:工作项修订,action:'develop'|'fix'|'verify'|'plan'|'maintain',agentId,expiresAt,allow:允许条件文字,exclude:排除条件文字,escalateTo:成员id,simulateNoGrant?:boolean}。保存独立试跑记录，不派活。建议按 data.automationQueue 中目标、修订和动作选项填写。返回 Rule {id,revision,state:'待启用'|'生效中'|'已撤回'|'已到期',cases:[{name:'命中'|'越界'|'过期'|'撤回',allowed:boolean,reason:string}],canEnable:boolean,kind,workId,action,agentId,version,allow,exclude,expiresAt,escalateTo,by,time,reason?}。以服务端当前委托和实际工作范围为准。
- away.enable {id,revision}，away.revoke {id,revision,reason} 均返回 Rule。data.awayRules 为 Rule[]。撤回或到期后目标动作需要重新试跑和授权，既有运行需核对。条件不增加任何项目能力。

#### 59、60 离线工作安排

- 配置 PlanInput = {startAt,endAt,timeZone,version?:版本名,scopes:('requirement'|'bug'|'verify'|'maintenance')[],maxConcurrent:number,maxMinutes:number,maxRetries:number,maxCost?:number|null,costUnit?:string,notify:'urgent'|'all',notifyIds:string[],stopConditions?:string[]}。四类依次为已确认需求（含拆分及开发）、普通缺陷、测试与返工、维护。时长 1～1440 分钟，重试 0～20，并发 1～128。预算同单位按本次窗口累计，未知单列。默认排除阻塞缺陷、签收、未决事项及未授权动作。
- away.preview {...PlanInput,simulateOffline?:boolean} 只读，返回 Preview {revision:number,token:string,ready:number,waiting:number,blocked:number,total:number,online:number,nextAt,nextReason,items:[{kind,workId,title,action,scope,status:'可领取'|'等待'|'受阻',reason,req?,revision}],groups:[{scope,ready,waiting,blocked,total}]}。只统计实际工作，签收另列 scope='accept'。模拟离线不能确认。确认时传 away.confirm {...PlanInput,revision:preview.revision,token:preview.token}，重新核对范围，过期 409。返回 Plan {id,revision,state:'已安排'|'进行中'|'已结束'|'已取消',by,time,...PlanInput}。同项目限一份未结束计划。
- away.end {id,revision,reason} 提前结束。data.awayPlans 为 Plan[]，data.awayPlan 为当前计划或 null，含 preview，data.awayAgents 为 [{id,name,online,lastSeen?,clientMode?,capabilities}]。空项目可以预演。离线无人领取保持排队。结束后停止计划派活，显式核对后再交回。

#### 46、61、75 交接与核查

- data.awayBrief 为最近一次已开始计划的交接或 null，data.awayBriefs 按新到旧排列。Brief {id:计划id,revision:计划修订,state,startAt,endAt,timeZone,submitted,passed,rework,bugsPassed,completed,pending,unknownCost,costs:[{cost,costUnit}],maxCost,costUnit,acknowledgedAt?,items:[{kind,workId,req?,title,action,runId?,round?,agent?,state,progress?,evidence?,build?,preview?,updated?,cost?,costUnit?}],timeline:[{time,title,detail}],alerts:[{workId,reason}]}。统计为数量，费用按单位分列。away.ack {id,revision} 本人确认交接，不签收产品。第 3 线可使用 server/automation/away.ts 导出 latestBrief(ctx)，仅 PM/admin 返回同结构。
- data.awayIncidents 为待核对运行数组，away.inspect {id:运行id} 只读返回 {id,revision,workId,kind,agent,state,reason,workspace,heartbeatAt,expiresAt,progress,checkedAt?,externalConfirmed:boolean}。刷新核对后沿用 automation.takeover 或 automation.requeue {id,revision,checked:true,reason,summary?,next?,evidence?}。未知命令查根原操作回执，未查明前不自动重派。
- 影响派活的分歧、行为与委托操作分别见[场景与承诺](#pm-3)和[产品与目标](#pm-4)。默认不新增 Agent 写权限。

#### 第 3、4 线和根的 Agent 接入

- 03 请导出 agentSessions(ctx) 只返回受邀 Agent 当前可见的 Session[]，供 automation.publicData(ctx) 组装 data.insight.sessions。请确保在裁剪其他数组前或对已裁剪对象重复调用仍成立。明确邀请后开放 insight.answer、insight.ack 直接命令，03 服务端再次核验受邀身份和可见场景。根请为这两种命令的原操作回执按当前邀请可见性处理（默认按运行 id 过滤会 403），或让 Agent 这两项写入结果固定为 null。MCP 工具 list_scenarios、answer_scenarios、ack_scenario。
- 04 的 product.discover、product.deliverBranch、product.verifyBranch、product.reportCheck、product.collectGoal 由 automation.execute 按当前工作与动作嵌套 dispatch，保留租约。请 04 在服务端核对 runId、req 和对应指派再返回 {id,revision}。如需 Agent 自己领取分支和调查，请明确 startBranch、startCheck 是否也必须通过此方式。若要给执行者下发当前可见的实验等信息，请提供按 run 鉴权的纯函数。默认工具仅提交本人已明确获发的编号与修订，不下发原始产品数据。
- 根请在管理命令查原操作回执时对 away.* 复核 pm/admin，避免同项目内降权后读旧管理结果。

#### 离线边界补充

- 预演中的在线按获委托、最近两分钟 daemon/scheduled 心跳计算。确认固化可见目标、动作、目标内容和合格委托，不把新对象或新增权限自动纳入。范围、修订或委托变化时重新预演。领取时仍重新检查依赖和排队条件。
- stopConditions 可选 blockingBug、pendingDecision、workerLost，分别表示出现阻塞缺陷、未决事项或执行权失联时全窗停止。默认只停受影响项。窗口按批准内容限制领取，不放宽原规则。窗口结束或提前返回后未交回的运行仍要核对。PM/admin 确认恢复原项目策略可调 away.resume {id,revision,checked:true,reason}，或另行确认新窗口。data.awayPlans 的 resumedAt 可判别已经恢复。
- 金额和单位成对填写。设预算时，存在尚未回报费用的作业则不再分派新的计费工作。例外信息在收件人的 data.awayAlerts 列出。无短信或外部推送。
- 已接收 04 补充，product.startBranch、product.startCheck 同样走本人有效租约。04 请在 product.ts 导出 agentAssignments(ctx,run)。将在领取、续期和执行中间步骤结果上附 assignments。Agent 必须在实际读到条件或窗口后用 acknowledge_scope 工具确认本轮收件（automation.ackAway，参数为普通租约加 scopeId）。worker 自动确认，不代签收或决定。旧的普通运行无需该动作。

</details>
