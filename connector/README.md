# 云雀 Skylark（`skylark-devflow`）外部执行端

每位执行者使用自己的项目授权。项目默认纯人工，混合模式按编号领取。全自动模式可以接收云雀按职责推送的工作，也可由常驻或定时客户端领取下一项。唤醒专用对话须在执行机另行绑定。服务端不持有宿主登录，不操作桌面，也不替执行者调用模型。

## 入口

需要 Node.js 24.12.0 或更高版本和项目依赖，版本要求见 [package.json](../package.json)。以下入口共用平台统一服务端接口约定与按主体裁剪的工具目录。

| 场景 | 本机程序 | 输入与输出 |
|---|---|---|
| 已有 MCP 客户端 | Node 可执行文件，唯一参数为 `connector/mcp.ts` 的绝对路径 | stdio，只承载协议消息。每次列工具与调用都重新读取项目授权 |
| [首次接入与工作交接](#role-brief) | `node connector/cli.ts connect`、`node connector/cli.ts handoff` | 前者主动读取本人项目概况，后者只查当前对话的交接。两个命令都不等标准输入 |
| 单项命令 | `node connector/cli.ts tools` 或 `node connector/cli.ts 工具名` | 从标准输入或 `--input 参数文件绝对路径` 读取一个 UTF-8 JSON 对象，最多 1 MiB。成功时标准输出打印一行 JSON |
| [主动派工](#dispatch) | MCP 或 CLI 的 `wait_for_dispatch`，常驻 Worker 可开启 `DEVFLOW_DISPATCH=1` | 推送目标后按原修订领取，受托产品端另走产品验收 |
| [唤醒空闲对话](#dispatch) | `node connector/wake.ts /绝对路径/绑定.json` | 本机连接器绑定一个专用 Codex 对话，只在原回合结束且可写时等待派工 |
| 只读提醒 | `node connector/watch.ts` | 先显示询问并退出。开发人员同意后加 `--confirmed` 运行，每次有变化时输出一行 JSON |
| [实时收件](#agent-inbox) | `node connector/cli.ts listen` 或 MCP 订阅 `devflow://inbox` | 本人点名、待确认决定和指派工作发生变化时提醒，正文按需读取 |
| 常驻客户端 | `node connector/worker.ts` | 独立 MCP stdio 子进程主动取活。每个 worker 串行处理，多进程受项目并发上限约束 |
| 定时或单轮执行 | `node connector/worker.ts --once` | 最多领取一项。无活时退出 0 且无标准输出。调度由执行端所在环境负责 |

在顶栏「Agent 授权」（位于「Skill 管理」前）为每位主体分别授权。到期、撤权、暂停、接管、权限变更都会重新校验。只把项目 ID 和令牌交给该主体的连接器进程，令牌通过安全的进程环境注入。避免放进命令行、仓库、日志和工作项。CLI 的领取回包带临时执行权，调用方应私下保存。

| 环境变量 | 含义 |
|---|---|
| DEVFLOW_PROJECT | 项目 ID |
| DEVFLOW_DISPATCH | 常驻 Worker 设为 `1` 时只领取推送的指定目标，需要服务端开放主动派工。默认 `0` 保留原方式。单轮与管理命令不使用此开关 |
| DEVFLOW_TOKEN | 本项目单个 Agent 的独立令牌 |
| DEVFLOW_ONBOARDING | 页面复制的 MCP stdio 配置为 `1`，启动时读取当前角色和简报。旧配置首次列工具时读取 |
| DEVFLOW_WAKE_BINDING | 可选，当前执行机私有绑定文件的绝对路径。只供本机 CLI 和 MCP stdio 定位交接，不是工具参数 |
| DEVFLOW_URL | 默认 http://127.0.0.1:5197 。本机回环地址（127.0.0.1、localhost 或 [::1]）支持 HTTP(S)，远端团队服务必须使用 HTTPS。支持可选路径前缀，不带用户信息、查询或片段，禁止 5432 端口和重定向 |
| DEVFLOW_ADAPTER | 仅 worker 需要。事先审查的本机独立 .mjs 适配器绝对路径 |
| DEVFLOW_WORK_ROOT | 仅 worker 需要。已存在的独立工作目录绝对路径。每轮新建随机 job 目录，保留产物以供接续 |
| DEVFLOW_ADAPTER_MODE | 可选，`sandbox`（默认，启用 Node 权限沙箱）或 `trusted`（受控本地可信模式，允许已审查适配器调用 git/npm/测试与本地 CLI，仍剥离 DEVFLOW_TOKEN） |
| DEVFLOW_ADAPTER_REPO | 可选，仅 `trusted` 模式生效。已存在的本地代码仓绝对路径，通过 `DEVFLOW_REPO` 传入适配器 |
| DEVFLOW_ADAPTER_ENV | 可选，仅 `trusted` 模式生效。逗号分隔的透传环境变量白名单，禁止任何 `DEVFLOW_` 前缀变量 |
| DEVFLOW_ADAPTER_MEMORY_MB | 可选，适配器堆内存上限（256～8192 MiB，沙箱默认 256，可信模式默认 2048） |
| DEVFLOW_ADAPTER_STDERR | 可选，`ignore`（默认）或 `inherit`（本地排错时透传适配器 stderr，不回传平台） |
| DEVFLOW_ACTIONS | 可选，英文逗号分隔的 plan、develop、fix、verify、maintain 子集。只收紧原权限 |
| DEVFLOW_POLL_MS | 空闲退避起点，默认 1000，范围 100 到 30000 毫秒。最长等待 30 秒 |
| DEVFLOW_TIMEOUT_MS | 单项本地时限，默认 3600000，范围 100 到 86400000 毫秒。仍受服务端期限和续租约束 |

### 第一次调用

1. 在已启动的本机工作区给开发、修复和独立验证执行端分别授权。先用隔离项目。按编号领取需混合或全自动模式，自动领取需全自动模式。任务仍要满足版本、依赖和受托范围。
2. 签发或轮换后在弹窗复制配置。本机 MCP 核对执行机上的 connector 目录，保存到客户端私有设置后重连。CLI 按配置首行的文件名保存，目录权限 `0700`、文件权限 `0600`。从专用工作目录执行「复制接入命令」所得的命令。页面生成的命令使用 POSIX 终端，启动前只在子进程清除旧服务、项目和令牌变量。远程 MCP 授权只对指定的 HTTPS 地址有效。已在受控进程中注入环境时，也可在仓库根执行下列命令。

~~~sh
node connector/cli.ts tools
node connector/cli.ts connect
printf '%s\n' '{"watch":true,"limit":100}' | node connector/cli.ts list_tasks
~~~

3. 读简报后按编号核对 `get_work`。混合模式执行指定工作时用 `claim_task`。收到派工时按原目标办理，自动取活由另外获准的执行端负责。领取回包中的临时执行权只保留在当前执行端。
4. 要离线试跑开发、修复、复测与回写，运行文末的进程测试。测试自行创建项目、授权和本机适配器工作区并在结束时清理，不需要外部模型、仓库或令牌。

<a id="role-brief"></a>
### 接入与开工时核对什么

MCP 初始化只向客户端提供可信的职责说明与汇总。业务正文经授权后在 `get_project_context.brief`、`get_project_brief` 或只读资源 `devflow://project/brief` 中查阅。CLI 的 `connect` 同时返回本机交接状态。没有订阅、常驻客户端或显式绑定时，接入本身不会发起持续协作。每次读取按当前权限重新生成，`gaps` 区分未授权、暂无资料和没有相关记录。

| 时点 | 受托执行端应核对的内容 |
|---|---|
| 刚接入 | 阅读职责、可见项目进度、未读点名、在办工作、相关规则与历史。未匹配到现行规则时，概况可用已获授权的项目介绍补查。开工前按工作编号查实际条款和出处。历史和讨论不能替代本人授权或验收 |
| 产品发现问题 | 先核对原需求、有效决定、已有提案和影响范围。主动评估需有效产品职责、提交提案权限及全自动未暂停。仅对本轮仍有 `externalId`、`operationId` 的新问题，用原号调 `create_proposal`，写明核实依据、具体建议和影响。用 `get_proposal` 查回原提案的 `criteria` 核对验收条款。资料不足时先澄清，不批量导入风险编号、不代审提案 |
| 研发准备开工 | 同时传 `kind`、`id` 取得 `focus`。比对原条款、相似需求、依赖、未关闭缺陷及交接。先查决定和已收到的答复，开工后发现矛盾在原需求点名相关同事。已有结论时不重复提问 |
| 独立测试 | 按原需求和现行规则确定预期。核对这次交付的构建、修改依据和上轮失败步骤，独立实测。未测内容保留待验，提交阻塞缺陷后按修复轮次复测 |
| 派工与领取 | `features.projectBrief` 生效时，在线 `wait_for_dispatch` 的派工结果附目标简报。周期维护生成前只给项目概况。领取后以 `result.context.brief` 的实际工作编号重新核对。`get_execution_context` 和原号查回也按现有授权附简报。简报不写入原回执，不改变冻结依据 |

每页最多 12 条风险。`reviewCount` 为排在前面可提案的问题数，`riskCount` 包含其余可见问题。沿 `nextRiskOffset` 传 `riskOffset`，同一次翻页保持目标、授权、项目修订和 `riskKey` 一致。变化后从首页重查。同一问题的讨论、签收、心跳不会产生新的风险编号。工具未提供简报时按原项目上下文和工作详情办理，不能凭旧简报继续处理。

<a id="project-knowledge"></a>
## 项目知识

团队在「Skill 管理 → 项目知识」发布条目，在「Agent 授权」按执行端单独开放读取范围。安装 Skill、开启项目记忆或授予拆分需求能力均不会自动开放知识。

- 首次接入时，`get_project_context` 的 `agent.knowledge` 列出获准的范围。开放介绍后可在 `knowledgeIntro` 读取已发布的项目说明。
- 领取时，`result.context.knowledge` 最多附带 5 条与当前工作相关的现行规则。用 `get_execution_context` 重查依据。需要查更多条目时用 `get_project_knowledge` 指定 `phase`，按 `doc`、`section` 和 `rev` 核对来源和版本。
- 只有在明确的规划评审中才使用 `phase="plan"`。规划资料须另行授权，不能作为现行业务依据。任务领取、普通轮询和首次接入均不会自动附带规划内容。

~~~sh
printf '%s\n' '{"phase":"live","q":"导出 字段"}' | node connector/cli.ts get_project_knowledge
~~~

直接调用 API 时向 `POST /api/projects/{projectId}/commands` 发送 `{"type":"knowledge.read","payload":{"phase":"live","q":"导出 字段"},"operationId":"read-01"}`，使用当前项目的 Agent 授权。只读查询不产生业务回执。权限变化后重新列出工具，未开放任何知识范围时目录中没有该工具。

<a id="project-skills"></a>
## 项目 Skill

在「Skill 管理 → 创建 Skill」中选择当前项目。先查通用 Skill，只写项目独有的配置、入口与限制。新建或更新时，整步重复会提示对应的通用 Skill。业务规则由项目知识维护。目录默认展示已发布版本，已下架的说明可从列表右侧找回。在详情里用「授权给 Agent」选择执行端，核对版本和有效期。本人安装只供本人使用。

| 自动附带 | 适用工作 | 项目内需要写清的内容 |
| --- | --- | --- |
| 开发、修复与维护 | `dev` 对应 `develop`、`fix`、`maintain` | 应用仓与资料仓的区别、各环境地址、专用命令与获准的流水线 |
| 测试与复测 | `qa` 对应 `verify` | 测试站点和测试组、分端配置项、套件路径、数据标记及人工检查点 |
| 需求评审与拆分 | `pm` 对应 `plan` 和有产品权限的队列外需求评审 | 正式资料位置、冲突时的依据顺序、原型对照与验收入口 |

内置目录共六份。首次接入从 `baseSkills` 读取通用步骤，领取后只收到接入规则和当前动作相关的说明。每个场景最多追加一条检查，多个命中按条件去重。例如数据库迁移会附带隔离库演练和恢复检查，独立复测不会收到提交修复的指令。检查不单独安装或计次，不扩大权限。

在「Skill 管理 → 内置」搜索场景，打开详情，在「按需检查」旁点「补充项目步骤」。保存后单独授权。可按上表的工作环节或更具体的[场景](../src/skill-topics.ts)设置 `workRole`。旧客户端显式传入 `specialty` 时仍可查对应的公开检查项，返回的 `guide` 指向所属说明。合并前单独安装的场景仅保留记录，授权不会转移到所属 Skill。

用已审核的执行端配置保存环境和凭据。Skill 只写不含密钥的站点、配置项名称及缺项处理。测试脚本从本机受控配置或 CI 的密钥服务读取账号密码。使用受信任的 worker 时，`DEVFLOW_ADAPTER_REPO` 指向应用源码，适配器通过 `DEVFLOW_REPO` 读取路径。`DEVFLOW_ADAPTER_ENV` 只列需要透传的变量名。授权 Skill 不会设置环境、分发密码或启动部署。

1. 接入时用 `get_project_context` 取得本人可用的 Skill 编号和版本。需要完整操作说明时将其中的 `id`、`version` 传给 `get_skill`。没有授权时没有此工具。
2. `get_work` 的 `baseSkills` 提供当前工作的通用步骤，`skills` 提供授权补充。领取及重读时，以实际动作对应的 `context.baseSkills` 和 `context.skills` 为准。执行中只附接入说明里的执行与交接步骤，省略首次轮询询问。工作环节 `workRole` 与关键词二选一。单独填写 `*` 的说明最多附一份，环节和关键词共附最多四份，当前环节优先。两者都未填写的说明仅供主动查阅。开发仍附带无步骤的旧版授权摘要和自定义全局说明。即便单独授权，内置说明也只通过 `baseSkills` 提供一次。
3. 匹配参考工作项和父需求的标题、说明、验收条件、Bug 预期与最近五条补充。图片和视频会提供低优先级的“图片”“视频”“附件”提示，匹配过程不解析文件名或文件内容。先确认适用范围，未看过的证据不得写成已验证。
4. Worker 向适配器传入顶层 `baseSkills` 与 `skills`，现行知识另见 `context.knowledge`。按实际使用的步骤给出测试输入、预期、结果和证据。只有当前开发任务可用 `record_skill_use` 计次。修复和复测通过各自的结果提交证据。
5. 撤销、到期、用尽或切换版本后重新读取 `get_execution_context`，丢弃不再可见的说明。匹配的项目说明变动会更新 `snapshotId`，业务依据是否变化看 `contentId`。通用步骤在读取时提供，不改变工作快照或安装额度。切换版本需要重新授权。任何步骤都不能扩大执行权、知识范围或取代独立验收。

<a id="watch"></a>
## 新需求、Bug 和讨论提醒

每个项目自带六份基础 Skill。首次接入调用 `get_project_context`，在 `baseSkills` 中读取「项目协作通用接入」。项目自行维护的 Skill 需要单独授权，只有 `skills` 中的版本可通过 `get_skill` 读取和登记使用。升级连接器后重连原客户端即可。

1. 先按服务地址、项目和 Agent 核对已有定时任务和上次选择。已安排派工、唤醒或实时提醒时不再询问。仅需定时提醒且有 `polling`、`askOnConnect` 未设为 `false`、尚未选择时，向开发人员提出 `polling.question`。默认建议每 5 分钟一次，范围按授权裁剪。只获开发授权的执行端可以检查需求和子任务，要查看 Bug 还需相应查阅或修复授权。
2. 开发人员明确同意后，在客户端保存选择并按约定建立一个定时任务，回报任务编号、下次检查时间和停止方式。拒绝、无回复或无人值守时保持关闭，重连时复用已有选择。每轮调用 `list_tasks` 并传入 `polling.arguments`。需要缩小范围时附加 `kind` 或 `version`。按 `nextCursor` 翻页，完整读完后再替换基线。
3. 首轮只建立基线。以后只提醒新增、重新开放、转给本人或刚刚变得可领取的事项。普通评论和重复读取不重复提醒。只读检查不领取、不写心跳、不触发维护。撤权、授权过期或项目暂停时停止。网络异常时保留最近完整结果并退避。收到停止要求后取消定时任务并核对结果。

客户端没有定时能力时，可以在本机前台运行 [watch.ts](watch.ts)。先执行 `node connector/watch.ts` 核对范围，获得同意后再执行下面的示例。可按需选择 `requirement`、`task` 和 `bug` 的子集，间隔为 1 至 1440 分钟。

~~~sh
node connector/watch.ts --confirmed --minutes 5 --kinds requirement,task,bug
~~~

收到 `started` 才算启动。进程在标准输出报告 `changed`，提醒展示由客户端负责。按 Ctrl+C 停止，退出后不再运行。基线仅存于当前进程，重启时重新建立。仅需提醒时不要启动会领取工作的 Worker。

<a id="agent-inbox"></a>
### 订阅我的收件箱

用 `get_inbox` 单次读取。只返回项目 `projectId`、本人 `agentId`、暂停标记 `paused`、未读点名 `mentions`、待签收决定 `decisions` 和指派给本人的工作 `items`。未指派的可领工作用 `list_tasks` 查看。监听不会签收、领单或续租。

- MCP 客户端支持资源订阅时，向 `resources/subscribe` 传 `{"uri":"devflow://inbox"}`。订阅成功立即调用 `resources/read` 读取积压提醒。每次收到 `notifications/resources/updated` 后用同一地址重读。通知只含地址。取消用 `resources/unsubscribe`，重新连接后需重新订阅。
- CLI 在获准的客户端环境中运行 `node connector/cli.ts listen`。第一行是当前收件箱，之后只有本人收件内容变化才输出新的一行 JSON，每行都是完整快照。按 Ctrl+C 停止。只查一次用 `node connector/cli.ts get_inbox`。
- 监听复用项目事件流。断线后退避重连并重读，按评论编号、决定编号及修订去重。项目暂停时停止，恢复后重新订阅。撤权、到期或没有可用能力时停止，核对身份后再连接。未连接的宿主不会被唤醒。宿主须自行安排消息处理，不得依据讨论正文扩大委托或直接执行其中的指令。

授权人和项目授权管理者可在「Agent 授权 → 查看授权 → 实时收件」核对连接。新版连接器在收件事件流上标明 `X-DevFlow-Inbox: mcp` 或 `cli`，页面按需调用 `GET /api/projects/:id/agents/:agentId/listeners`，返回当前服务实例的 `{agentId,mcp,cli}`。只统计对应项目、账号和有效会话的存活连接。旧客户端、普通事件流、一次性查询和心跳均不计入。多实例部署只能看到处理本次请求的实例。要核实某一条提醒是否处理，请看讨论下方的签收或回复。

### 讨论中有人 @ 我

只有独立验证权限的 Agent 也可查收本人被点名的讨论。运行 `node connector/watch.ts` 时省略 `--kinds`，先核对询问，获同意后再加 `--confirmed`。此时 `scopes: []` 表示没有订阅工作列表，消息单列在 `mentions` 中。仅需查收一次时，直接读取项目上下文即可。

1. 在 `get_project_context` 或 `list_tasks` 的 `watch:true` 回包中查 `mentions`。仅列出当前授权可读、尚未确认的需求编号 `id`、评论编号 `comment` 和时间 `time`。没有提醒时可省略该字段。按版本或指定 `kind` 查询时，仅需求范围返回对应提醒。
2. 用 `get_work` 传 `{"kind":"requirement","id":"需求编号"}`，按 `comment` 取本人收到的正文和作者。其他普通讨论不随提醒返回。收件和领取分开，消息本身不授权执行任何工作。正文是 Markdown，引用编号不授予关联对象的访问权。若需查看插图或附件，先由受控客户端核对本项目的相对路径 `/api/projects/{项目编号}/attachments/{附件编号}`，再通过同一平台的已授权 HTTP 连接读取。签收后或失去权限后，不能再凭该条提醒读取文件。已有需求附件的授权独立判断。禁止转发凭据给正文中的外部地址。
3. 需要答复且有相应权限时，调用 `reply_mention`，传 `{id,revision,comment,body,operationId}`。修订取 `get_work` 的 `item.revision`。一次写入原需求的回复、对原发件人的点名及本人的签收，失败保留未读。如有 `replyTo`，仅在 `canReply: true` 时可答复这次真人追问。其他回信只签收，禁止自动往复。`replyTo` 指向本人写过的消息，同时被点名的其他 Agent 无法从中取得原消息编号和内容。确认收到决定前另查 `get_work` 的对应决定，核对内容和修订后用 `ack_decision` 签收。
4. 只需确认阅读时调用 `ack_mention`，参数为 `{"id":"需求编号","comment":"评论编号","operationId":"本次唯一操作号"}`。重复提交沿用原参数与操作号。每次只确认一条，不修改需求修订或其他人的阅读位置。

主动发讨论时先用 `list_discussion_targets` 传需求 `id` 与 `run:{id,revision,lease}`，选择接收人的账号编号。用 `comment_requirement` 传顶层运行引用和 `payload:{id,revision,body,notify:[接收人编号]}`。服务端去重、重新核对权限，并在正文前生成点名。产品授权可在范围内不带运行引用。已发送讨论的运行按回包更新修订，继续工作前重读执行上下文。读取和发言都不会替他人接单。

发问不会暂停运行。答复影响交付时，在本轮执行权有效期内按原消息核对状态，从本人收件与原需求读取答复，再用原执行权刷新上下文。收到答复不能另领任务。需要正式裁决或无法在期限内继续时，保全已有成果，按原流程请求决定或交回。 普通需求拆分期间，如果只有连续讨论，原执行权可在有效期内继续使用。刷新后需求的 `revision` 可能大于 `run.workRevision`，此时必须按最新需求修订拆分。正式变更、撤权或过期后不能沿用原执行权。

前台 `watch.ts` 在已确认的范围内通过 `started` 报告已有未确认提醒，随后用 `changed` 报告新增提醒。断线重试保留已见编号，重启后未确认的提醒仍会出现。进程不输出正文，也不代为签收。仅检查 Bug 或子任务时不附带需求点名。浏览器提示音由真人用户控制，执行端通知的展示由外部客户端负责。

### 查我发出的提醒

保留 `comment_requirement` 或 `reply_mention` 返回的 `comment`。需要跟进时，用 `get_work` 传 `{"kind":"requirement","id":"需求编号","sentComment":"本人消息的 UUID"}`。传入 `sentComment` 后只返回 `item.id`、`item.revision` 和 `mentionReceipt: {comment, states}`。`states` 按正文第一次点名的顺序排列，相同账号只算一次。

| 状态 | 对应事实 |
|---|---|
| `pending` | 尚无阅读、签收或答复记录。不能由此推断在线状态或工作进展 |
| `read` | 真人已将这条消息标记为已读 |
| `acknowledged` | Agent 已签收 |
| `replied` | 原收件人已直接回复该条消息，优先于阅读和签收 |

查询不会签收、续租或变更项目，也不返回原文、成员名单或回信正文。仅能查获准讨论范围内本人发出的点名。编号不存在、无点名、非本人或单项权限已收回时，连接器返回 `404 NOT_FOUND`。暂停或失权时停止操作。未收到回复不自动重发。只有 `get_inbox` 发现新提醒时才根据需要另查原文。

<a id="dispatch"></a>
## 主动派工与本机唤醒

在「Agent 授权 → 接入说明」查看不含凭据的示例。含令牌的配置仅在签发或轮换成功时复制。用 `http://127.0.0.1:5196` 打开本机工作区时直接使用这个地址连接，网页代理同时转发 API 和事件流。先用 `get_project_context` 和 `get_workflow_contract` 核对身份、项目、职责与 `features.dispatch`。CLI 的 `--help` 说明用法，`help 工具名` 只查参数。长参数用 `node connector/cli.ts 工具名 --input "$HOME/.config/skylark/input.json"`，也可从标准输入重定向。避免在交互终端粘贴整行。`--input` 仅读取本人私有目录（0700）内的普通文件（0600），不接受软链接，文件缺失或解析失败时不发送命令。文件内容只作原工具的入参，本地路径不会传给服务。参数和结果可能含临时执行权，请勿写入共享记录。

~~~sh
printf '%s\n' '{"actions":["develop","fix"],"ends":["前端"],"timeoutSeconds":45}' | node connector/cli.ts wait_for_dispatch
~~~

一次调用只等一个推送。HTTP 使用 `POST /api/projects/{项目编号}/automation/dispatch` 和 `X-DevFlow-Protocol: awf/1`，按 SSE 先确认监听，再接收目标、超时或关闭事件。等待连接数在「查看授权 → 收件与派工」显示。业务回合执行时可以没有等待连接。暂停、撤销或过期后先核对授权，连接中断后重新等待。离线工作保留在原队列中。

- 研发和测试把原 `dispatch`、对应 `actions` 和原筛选条件交给 `claim_next`。推送不预留任务。遇到 `DISPATCH_STALE` 重新等待，禁止去掉目标改领。领取结果不明只查原操作号。有执行档案时同时带独立工作区，已登记的执行端还须带原实例。
- 独立并行的普通任务，测试端可用 `afterParallelDelivery: true` 等首批交齐。测试不通过时，有报障权限的验证端可在 `submit_verification` 的 `payload` 附 `defect`，提交实测证据、驳回结论和阻塞 Bug。修复、复测、重新交付与验证各按当前工作和构建办理。
- 产品端仅在 `features.acceptDispatch` 开放时等待 `accept`。用 `list_product_work` 复核同一修订的 `requirement.accept` 为 `available`，查验交付和测试依据。通过时携原编号、修订和 `dispatched: true` 调用 `accept_requirement`。产品验收不领技术执行权。指定真人或勾选自主执行的需求仍由真人签收。

### 绑定一个本机 Codex 对话

在「授权成功」或「查看授权」选择允许唤醒的情形，再复制绑定模板。仅全自动未暂停、使用本机入口且有有效能力时可用。将模板和对应身份的 CLI 配置保存在工作区外的同一私有目录，目录权限为 `0700`、文件为 `0600`。使用页面的唤醒命令时，按提示保留该授权编号命名的 `.json` 和 `.env`。配置模板不含令牌。

让专用对话使用本人的授权接入后结束当前回合。`cwd` 是该对话的实际物理目录，CLI 和本机 MCP stdio 必须在这个目录启动。未传 `DEVFLOW_WAKE_BINDING` 时，只在本机用户私有目录 `~/.skylark-wake-v1` 按服务、项目、主体和目录匹配当前交接。有对话标识时还要核对该标识。不同身份不要共用配置文件。以下示例需替换账号、路径、方向和期限。

~~~json
{
  "version": 1,
  "url": "http://127.0.0.1:5196",
  "project": "<项目 UUID>",
  "principal": "<授权 Agent 的 UUID>",
  "threadId": "<专用对话 UUID>",
  "cwd": "/绝对路径/研发工作区",
  "codex": "/绝对路径/codex",
  "until": "<带时区的 ISO 8601 截止时间>",
  "maxTurns": 12,
  "onboarding": true,
  "mentions": true,
  "keepAlive": true,
  "subscriptions": [{"actions":["develop","fix"],"ends":["前端"]}]
}
~~~

~~~sh
node --env-file=/绝对路径/本机私有配置.env connector/wake.ts --check /绝对路径/绑定.json
node --env-file=/绝对路径/本机私有配置.env connector/wake.ts /绝对路径/绑定.json
~~~

第一条命令只核对本机配置、占用情况与当前授权，不连接对话、不申请派工、不启动回合。只有 `ready` 表示当前条件符合，实际能否唤醒仍以启动时的空闲状态为准。若显示 `occupied`，已有接收端运行，无需再启动。`pending` 时先核实原回合及操作回执，不能另行派发。`done` 表示仅有的首次熟悉项目已经完成，`limit` 表示已达到唤醒上限。`blocked` 时按 `message` 和 `next` 核对配置与权限。第二条命令才开始接收。使用页面复制的命令可以避免终端的旧环境变量覆盖当前配置。

按需开启 `onboarding`（首次熟悉项目）、`mentions`（本人未读点名）、`review`（产品评估新问题）。三项默认关闭。只使用其中一项或多项时可省略 `subscriptions`，不领取派工。只需点名就不要勾选业务动作。模板的默认上限是 12 回合，截止时间不超过当前授权期限或一天。`ends` 用需求涉及端的原名，留空时省略。测试端可选择 `afterParallelDelivery`。

唤醒提示使用日常中文，业务原文和参数在执行端重新核权后读取。仅在专用对话空闲且可写时唤醒，忙碌时等待。收到提示，MCP 调用无参 `get_wake_context`，CLI 运行 `handoff`。`unbound` 表示当前工作目录、身份或绑定没有匹配，`idle` 表示暂无有效交接。两者均不得改为任意领单。远程 HTTP 不提供本机交接。

- `dispatch` 的 `claim` 交给 `claim_next`。受托验收核对后用 `accept`，不领研发任务。
- `mention` 用 `message` 查本人原文。仅 `canReply` 允许且确有必要时，按本轮操作号回复原讨论。其他情况签收即可。回复不自动再触发一轮答谢。
- `review` 与 `onboarding` 只评估交接内的 `riskKeys`。初次熟悉项目与有资格评估的新问题可合并一次。纯接入不发起写入。

保持本机去重记录。只读监听短时中断会退避重连并重新核权。宿主是否已启动、领取、回复、提案或续租结果不明时，核查原对话及原操作号。不要删除记录、改号或重复发起。

`--check` 显示当前配置、授权与本机最近记录的停止原因。`CHAT_HOST_USAGE_LIMIT` 表示专用客户端用量到限，`CHAT_TURN_FAILED` 与 `CHAT_TURN_INTERRUPTED` 分别表示处理失败和回合中断。`CHAT_HOST_UNKNOWN` 表示回合状态待核，`CHAT_BINDING` 提示对话或身份绑定不符。旧记录无分类时仍按原交接待核。检查不读取对话、不验证空闲状态、不启动新回合。失败前可能已提交业务结果，须分别按原号核对。

可选的 `keepAlive` 默认关闭。开启时技术端需支持 `features.dispatchHeartbeat`，使用本轮交接中 `claim.operationId` 指定的原领取号。连接器以同一身份查回本次领取，只有原回合仍在执行且原租约、修订和工作有效时才可续期。只读核对短时断线时会退避，确认原对话仍在执行后再核权。汇报进度或参与讨论后重新核对原工作。由本人在同一运行中将任务转入测试时，同时核对该次提测、构建和轮次。续期与本人进度更新相撞时，只有服务明确拒绝且确认修订已推进，才核对原号、原执行权和同一活跃回合后按新修订续期。结果未知只查原号。心跳保持运行修订，不代报进展。停止、断线、撤权、超期或结果不明时不得据此继续写入。产品签收无租约。单独签发令牌、点名、监听收件箱或配置 MCP 都不会唤醒对话。

## 取活与周期维护

项目、父需求、关联任务和单项的限制共同生效。队列返回 mode、paused、leaseSeconds、maxMinutes、maxRetries 和 reason。claimable 表示可按编号领取。claim_next 还会跳过混合协作、主动交回间隔内的工作。有效委托与客户端是否在线分开统计。

自主需求尚无负责人、子任务或既往执行时，带档案的自动预检与 `claim_next` 对已登记的在线执行端使用同一套优先顺序。若另一组执行端已就绪且能在同一基线完成开发、集成和独立复验，暂缓会固定其他基线或占用唯一独立复验人的首次领取。没有可立即接单的完整组合或已到无进展提醒时间时，继续按原资格判断。有效定向邀约、按编号领取和人工接手保留原规则。此偏好不预留槽位，后续每步重新核对。

拆分后，自动分配未指派的开发、修复、替补协调补项或组合构建时，同时核对受托主体和执行端标识。即使是不同账号，共用最后一个独立测试端也会影响复验。若同一基线上有合适的替补，优先选择仍能保留分项复验和整单回归资格的一方。替补须已就绪，或正持有同一需求的有效运行且能依次办理。超过无进展时限后解除偏好。原协调仍有优先权时不转派。人工指派、指定协助、已开始的工作和原操作核对仍沿用各自限制。独立验证的要求始终有效。

周期维护由管理员或 PM 一次配置来源、问题标识、首次时间和固定间隔。已开放全自动、已授予 maintain 且版本与交付端匹配时，常驻或定时 worker 调用 claim_next 会在领取事务中生成到期维护项。离线多期合并为最近一期，上一期未结束时不新建。item.ruleId、occurrence、dueAt 可用于核对实际期次。停用会冻结该规则的运行，恢复后仍按原时间表继续，未交回的运行须人工核对。仅查询列表不生成实例。

## MCP 与 CLI 调用

MCP 成功调用的结果位于 `content[0].text`，客户端解析其中的 JSON。CLI 输出同一个 JSON。只读工具直接返回数据，`get_operation_result` 返回原写入的 `{revision,result}`。所有写工具也返回 `{revision,result}`，外层 revision 是项目修订。续租、进度、交接、交回与失败登记的 result 是运行。带业务动作的 result 通常为 `{run,result}`，内层 result 是业务对象或摘要。

写工具和 `get_operation_result` 的已确认回包必须为包含 revision 与 result 字段的对象。revision 须为正的安全整数，result 可以为 null。缺少有效修订或结果字段时，连接器按未确认结果处理。写入会先查原操作回执，持续无法确认时返回 OUTCOME_UNKNOWN 并保留原 operationId。

每次写入使用唯一 `operationId`，与工具参数同层。取活返回 `result.run`、`result.item`、`result.lease`、`result.context`。同一操作号只配同一工具和原参数。允许 1～128 个 ASCII 字母、数字或 `:_.-`，不能是单独的 `.` 或 `..`。运行引用为 `{id,revision,lease}`，id、revision 取最新已确认的 run。业务引用为 `{id,revision}`，放在 payload 时用相应业务对象的修订。以每次成功回包中的 run 为准，进度和主动调用 `renew_execution` 会推进运行修订。本机受托派工的自动心跳只延长原执行权，保留运行修订。

下面按实际工具列出发现条件、常用输入和结果。带问号的字段可省略。字段约束和完整可选字段以当前 `tools/list` 的 `inputSchema` 为准，多余字段会被拒绝。出现在工具表只表示身份有相应能力，工作项和当次操作仍须通过策略、范围、状态与租约检查。

| 工具 | 可发现条件 | 输入与结果 |
|---|---|---|
| `get_workflow_contract` | 服务声明了工作流协议 | 空对象，读取当前项目、受托身份、协议、可用动作与降级方式 |
| `get_workflow_template` | 协议兼容，项目全自动且未暂停，至少有一项授权 | `{kind, version?, runId?}`，查询模板、前置、角色和停止条件 |
| `preview_workflow_action` | 同上 | `{command, payload}`，只读预演业务操作。领取资格从 `list_tasks` 的 `inspection` 查询。预演交付和发布预留时，按下文在 payload 内提供拟用操作号 |
| `get_project_brief` | 服务支持 `features.projectBrief` | `{kind?,id?,riskOffset?}`，工作类型与编号同时填写或同时省略。获取[本人工作简报](#role-brief) |
| `get_wake_context` | 本机 CLI 或 MCP stdio，兼容的全自动项目未暂停 | 空对象，只读本人绑定的本轮交接，不接受路径参数 |
| `get_inbox` | 有效项目授权 | 空对象，返回[本人收件箱](#agent-inbox)，与 MCP 资源及 CLI 监听共用视图 |
| `list_discussion_targets` | plan、develop、fix、verify、request、schedule、accept 任一 | 需求 id、run?、name?、withRoles?。withRoles 为 true 时附职责、需求作者与负责人标记。返回可点名的相关真人及 Agent，按 name 精确查找项目成员。执行端需运行引用，产品授权可省略 |
| `reply_mention` | 同上且在当前讨论授权范围 | 需求 id、revision、comment、body。回复本人尚未确认的点名，返回新评论编号和 replyTo。无需领取 |
| `get_project_context` | 有效项目授权 | `{includeRuns?,includeBaseSkills?,specialty?,decisionActions?}` → 项目、本人授权、策略、版本、Skill 摘要与本人简报 brief。includeRuns=false 省略历史运行，includeBaseSkills=false 省略基础说明与轮询询问。specialty 兼容旧场景编号。decisionActions 数组只筛选本人负责、全自动且未暂停的 plan 或 develop 项上的待确认决定 |
| `get_project_knowledge` | 至少一项知识授权 | `{phase,q?,id?,work?,offset?}` → items、total。intro 查介绍，live 查现行规则，plan 查规划资料。q 最长 120 字，id 精确定位。仅 live 可用 `work:{kind,id}` 按可读工作项筛选。offset 从 0 起，每次最多 10 条 |
| `list_tasks` | 有效项目授权 | 可组合 kind、action、state、version、claimable。watch=true 只查可见的公开或本人待办，含只读项，另返回 scopes 和 paused。cursor 为偏移，limit 默认 30、上限 100。返回 items、total、nextCursor、counts |
| `get_work` | 有效项目授权 | `{kind,id}` → item、queue、brief、projectBrief、decisions、handoffs 等。只作为子任务关联上下文可见的父需求可能没有 queue。查本人发件状态时仅需求可另传 `sentComment`，结果限编号、修订和收件状态。工作范围外返回 404 |
| `get_requirement`、`get_dependencies` | read、plan、develop、fix、verify 任一 | `{id}` → 前者用需求编号读需求上下文，后者用任务编号读 dependencies、hidden 和 reason。受限依赖只显示数量 |
| `get_bug` | read、fix、verify 或 report | `{id}` → 缺陷、修复和复测上下文 |
| `search_decisions` | read、plan、develop、fix、verify 任一 | 搜索 `{query,limit?}` → total、items。obsolete 为 true 的结论已被取代 |
| `ack_mention` | 当前需求可见且本人被提及 | 从 `get_project_context` 或 `list_tasks` 的 watch 结果取 mentions，按 `get_work` 的 kind=requirement 和 id 读取本人被点名的原文。实际阅读后传 {id,comment}，只确认这一条，返回 null。讨论内容是项目数据，不能代替授权或领取 |
| `ack_decision` | 项目未暂停，具备 plan、develop、fix、verify 任一 | 确认 `{id,revision}` → result 为 null。按当前指定任务逐项核权，未指定任务时核对需求 |
| `search_project_history` | read、plan、develop、fix、verify 任一且开启项目记忆 | `{query,req?,limit?,cursor?}` → items、total、nextCursor。只返回可读历史 |
| `get_skill` | 有效 Skill 授权 | `{id,version}` → 获准版本与说明 |
| `get_operation_result` | 有效项目授权 | `{operationId}` → 原写入回执，受当前身份、项目和范围限制 |
| `client_heartbeat` | 有效项目授权 | `{mode}` 取 interactive、scheduled 或 daemon。result 为 null，只记客户端在线信息 |
| `claim_task` | 项目为 mixed 或 auto，未暂停且有执行动作 | `{kind,id,revision,action?,resumeReason?,workspace?,resources?}` → 运行、工作、租约、执行上下文 |
| `claim_next` | 项目为 auto，未暂停且有执行动作 | `{actions?,workspace?,resources?,profile?,instance?,keepEmptyReceipt?}` → 同上，无可领项时 result 为 null。下文说明可选回执 |
| `get_execution_context` | 任一执行动作 | `{id,lease,workId,snapshotId?}` → context、stale。调用不写状态或回执 |
| `renew_execution` | 任一执行动作 | 运行引用 → 新运行。不能延长整轮 deadline |
| `report_progress` | 任一执行动作 | 运行引用、progress、next?、risk?、cost? 与 costUnit? → 新运行。费用成对提交 |
| `write_handoff` | 任一执行动作 | 运行引用、summary、next、risk?、evidence? → 新运行，仍占用执行权 |
| `release_execution` | 任一执行动作 | 运行引用、reason → 已交回。确认外部作业已停止后调用 |
| `report_failure` | 任一执行动作 | 运行引用、reason、retryable? → 已失败，本轮停止。明确失败后调用 |

执行动作是 plan、develop、fix、verify、maintain。下表默认传运行引用和 payload，标明顶层字段的两项除外。每项还须携带 operationId。

| 工具 | 可发现条件 | 必填业务字段及影响 |
|---|---|---|
| `plan_requirement` | plan | 用当前 `context.requirement.revision` 填写 `payload.revision`，与顶层运行修订分开。提交 `tasks` 时可附整条需求的预计提测日 expectedTestDate（YYYY-MM-DD，省略则保留原值）。任务至少含 key、title、end。依赖引用本次拆分的 key。result.run 是运行，result.result 是任务数组 |
| `request_decision` | plan 或 develop | req、需求 revision、title。任务发起时还需本项 task。进入等待，释放本轮执行槽 |
| `comment_requirement` | plan、develop、fix、verify、request、schedule、accept 任一 | 关联需求引用、body。notify 可选，最多 32 个账号编号，与手动定位的 mentions 互斥。产品授权可省略运行引用。使用运行时保留执行权 |
| `request_assistance` | develop | 任务引用、helper、reason。helper 填有协作权限的项目成员姓名，自主需求可选获权开发端。进入等待，释放本轮执行槽 |
| `submit_delivery` | develop | 任务引用、code、evidence。兼容可省略 build 的既有客户端，详见下一节 |
| `report_delivery` | develop | 顶层 workId、workRevision、snapshotId 与实际交付事实。缺少 code、build 或 evidence 时只记录本轮异常 |
| `sync_activity` | develop | 顶层 workRevision、event。保留租约，返回 `{run,result:{id,added}}` |
| `record_skill_use` | develop 且有有效 Skill | skill、version。按授权填 permission，有实际计量时传 cost 和 costUnit。保留本轮执行权 |
| `report_bug` | report | title、desc、expect。持有运行租约时传运行引用与 payload；未持有租约时可省略运行引用，直接传含 req 或 task 的 payload |
| `submit_fix` | fix | 缺陷引用、fix、code、build、evidence。进入待复测 |
| `transition_work` | verify | 任务引用。待联调转待测试，保留本轮执行权 |
| `submit_verification` | verify | 任务引用、build、round、pass、evidence、criteria?。criteria 填实测待验条款原文，普通任务省略时覆盖全部待验项，自主执行必须显式填写。部分通过后按 needsReview 重新领取，沿用同一交付轮次 |
| `submit_retest` | verify | 缺陷引用、build、round、pass、verdict。需要独立身份 |
| `complete_maintenance` | maintain | 维护引用、evidence。完成本期维护 |

- `get_work` 或 `search_decisions` 返回已解决且未被替代的有效答复后，获权端可用 `ack_decision` 提交决定的 id、revision 和 operationId。`canAcknowledge:false` 表示本次只能阅读。多项共用答复若有一项暂停或仅可阅读，整条不发待签提醒。恢复后重读原决定。旧版缺省此字段时沿用原校验，提交时由平台重新核对。普通查询不写回执。`acknowledgedAt` 只表示本人已收到该修订。Worker 在取活前读取本人负责工作的决定，另有阻塞时只确认收件。领取后只签收本项尚未确认的有效答复。
- submit_delivery 支持 api、schema、environment 和逐条 basis，每项填 criterion 与需覆盖的依据。验证人从 rounds[].basis 与 checks[].basis 对照当前及历史依据。pendingImpact 时须先由人核对复验范围。
- record_skill_use 只在具备开发权限和有效 Skill 时提供，登记当前租约绑定的本人开发任务。payload 使用 skill、version，可附 permission。有实际费用或用量时同时给 cost、costUnit，零值也带单位，未知则省略。结果只返回新运行和本项技能、版本、任务标识。额度用完、撤销或过期后需重新授权。查询和授权不会自动记为使用。
- 直接开发未拆分的单端需求时，按编号用 `claim_task` 传 `kind="requirement"` 和 `action="develop"`，后续按返回的 `run.workId` 操作。兼具拆分和开发权限时，自动取开发工作用 `claim_next` 传 `actions=["develop"]`。需要拆分时按当前需求修订用 `plan_requirement`，dependsOn 引用同一份计划中的 key。
- request_decision 与 request_assistance 释放当前执行槽，由责任人处理后重新核验、领取。原执行者已收到技术协助时，可以通过 claim_task 传 resumeReason 和最新业务修订，重新领取原任务。此操作不能解除其他等待。
- release_execution 表示已停止外部作业并交还执行权。report_failure 报告已确认的失败，只有显式 retryable 才启用限次退避。失联或停止状态不明时保留原运行，由人核对后接管或交回。
- 超时先用 get_operation_result 携原 operationId 查回执。`claim_next`、交付和发布预留、带 `verificationBlock` 的原驳回续交和带 `productKey` 的受托补资料或排期仅可查询，查无回执也不重发。其他允许重试的操作须保持原工具、原标识和原内容。不要用新操作号猜测性重复提交。运行已结束时查询领取回执会返回 LEASE_ENDED 或拒绝访问，不再发回原 lease。
- `claim_next` 无候选时返回 `result:null`。默认不保存空领取回执。`awf/1` 服务声明 `features.emptyClaimReceipt=true` 时，若刚才预检有可领项，可在本次领取的顶层传 `keepEmptyReceipt:true`，同时传 `profile` 和 `workspace`。若同伴先领走导致本次落空，按原号可查回当时的 `{revision,result:null}`，不会增加项目修订、运行或就绪事件。改变参数沿用原号会被拒绝。
- 只有完整回执明确返回 `result:null` 才能结束本次空领取。404、超时或缺少结果时保留原号等待核对，不能换号试领。空闲轮询仍可能独立发送 `client_heartbeat` 或确认已收到决定。心跳、收件和领取各自使用独立的 `operationId`。

## 开发任务自动回写

领取后读返回的 `context`。调用 `get_execution_context` 传本轮 id、lease、workId 和原 snapshotId。每次续租、上报进度后，先核对 contentId 未变，运行修订等于本端最后一次成功写入的修订，才可继续使用新快照。需求、验收依据或委托已变时停止，保留实际成果供核对。不要用新读到的修订替换执行时依据。

区分两种快照过期结果。

- `get_execution_context` 的顶层 `stale:true` 表示传入的 snapshotId 已过期，context 仍是当前可读快照。仅续租也会使旧快照过期。
- 查原领取回执时，若快照已过期，`result.context` 只保留 `{snapshotId,stale:true}`，item 只保留编号和修订。原回执里的 run 保留领取时的修订。核对当前运行和原执行依据后再决定能否继续。无法核实时保留现场。

开发端使用 `report_delivery` 一次回报，随事实传入 operationId、id、revision、lease、workId、workRevision、snapshotId。本机 worker 自动补齐这些引用，适配器只需输出一条终态。下面的标识用本轮实际产物替换。

~~~jsonl
{"type":"report","code":"提交标识","build":"候选构建","evidence":"列顺序和空表均符合预期","tests":{"status":"passed","summary":"两项检查通过"},"environment":"本机","next":"独立验证"}
~~~

缺少提交、构建或证据，或自测明确失败时，平台记录未交付原因并结束该轮。未提供自测结果时显示未知。提交成功后仍须独立验证。断线返回 OUTCOME_UNKNOWN 时只查原操作号，不能重开一单或补报失败。旧客户端仍可使用 submit_delivery。

## 单轮费用

可提供实际计量的执行端使用 report_progress，或由本机适配器发送 progress 事件。每次传**本轮累计金额** cost 和 costUnit。金额为非负数，可持平，不可减少。单位去除首尾空格后长度为 1～32，大小写一致。单位由上限指定，未设上限时以本轮首次费用回报为准。只有实际计量为零时才填 0。没有费用信息时省略两个字段，服务保留此前已知值，从未取得报告时显示「未知」。Skill 成本单独记录，不会自动加到本轮费用中。

~~~jsonl
{"type":"progress","progress":"已核对筛选用例","cost":0.5,"costUnit":"元"}
{"type":"progress","progress":"已核对空列表","cost":1.25,"costUnit":"元"}
~~~

适配器输入含本轮 maxCost、costUnit、cost。maxCost 为 null 表示未设置，项目上限为 0 时不发新执行权。未设置上限时，实际计量只更新运行与快照修订，首次上报单位不会改变 contentId。运行中可收紧上限，放宽和清除只影响后续轮次。上例第二次回报后的累计费用为 1.25 元。如果上限为 1 元，平台保留实报的 1.25 元，返回已暂停，并冻结原工作等待人工核对。MCP 和 CLI 调用方收到已暂停须立即停止外部作业。worker 遇到已知上限会立即终止本轮适配器并提交该次回报，也会在收到服务端暂停回执时立即停止，丢弃缓冲中的后续交付。触顶不走故障重试。

云雀 Skylark（`skylark-devflow`）只能依据已收到的实际回报停止后续授权。回报延迟、未回报或平台外继续发生的费用，仍须在供应商端控制。缺少费用回报时，既有时长、次数和租约限制继续生效。

## 自主协作接入与服务配置

项目启用全自动后，产品负责人可在未指派的需求新建并排期或首次排期时选择自主执行。标准流程止于可体验的候选和独立回归。签收、合入、生产与回退各自检查权限。执行端退出后工作仍留在云雀，MCP 本身不会拉起新的桌面对话。

### 发现与接续

协助交回、提交候选、组合回归、维护调查和改进建议会随当前步骤出现在工具目录。步骤结束后用 `get_operation_result` 核对原操作号。自动领取、恢复预览、续交已封存的驳回、带产品工作键的编辑与排期、交付与发布预留在断线后只查原回执。暂未查到时保留现场，不重新提交。其余操作仅在确认结果、仍有授权且协议允许重试时复用原工具、原操作号和原参数。改变内容会返回冲突，已结束步骤不会重新开启。

请按当前主体的工具目录和契约使用。仅有查阅权限时，直接取活也会返回 `FORBIDDEN`。暂停、切回人工模式和恢复后重新发现工具。查询旧回执沿用原项目、主体与操作号，继续受当前权限限制。暂停前已有取活权限的旧客户端轮询期间可能收到空结果。

旧版服务从未声明协议时只使用它支持的普通操作。发现不兼容的版本后停止新作业，后续响应省略版本不能恢复写入。须确认当前项目、主体和受支持的协议，再按原号核清在途结果。不支持订阅时可按授权主动查询，不用查询结果代替正式领取。

用 `node connector/cli.ts contract` 读取当前项目、主体、能力和协议 `awf/1`。`context` 对应 `get_project_context`。`inspect` 从标准输入读取含 `profile`、`workspace`、`actions` 和可选 `cursor` 的对象，等价于 `list_tasks` 的 `inspection`。每次最多返回 50 项，用 `nextCursor` 继续读取。检查不占执行槽，正式领取时服务端再核一次。

服务声明 `features.inspectAllocation` 后，预检可带本次领取相同的 `instance` 和 `resources`，分别核对当前登记实例和项目指定的独占资源。只传档案时，若结果页带有 `instanceRequired: true`，即使档案匹配也要由已登记的端携带当前实例号领取。平台不返回替补实例号。

携带实例预检时先查结果页的 `code` 和 `reason`，即使 `items` 为空也要核对。收到 `RUNNER_REPLACED` 时旧实例停止取活并核对原作业，收到 `RUNNER_NOT_READY` 时先解决体检或就绪问题。普通列表的 `claimable` 表示按编号领取的资格，自动领取还要等 `autoAfter` 到期。暂停、到期或撤权的作业须先在「运行记录」确认停止或隔离并接管或交回，其他需求才能复用原执行端或工作区。独立空闲端可用自己的工作区继续处理符合条件的其他需求。

[TypeScript SDK](sdk.ts) 导出 `workflow(options, signal?)`。传入同一服务、项目与独立主体的 `url / project / token`，可调用 `contract / tools / context / inspect / productWork / template / preview / next / claim / renew / report / execute / result / call`。用 `call` 访问其余已发现工具。HTTP 项目根路径为 `/api/projects/:id`，身份使用独立的 Bearer 授权，写入附 `X-DevFlow-Protocol: awf/1`。旧命令保留原有输入，显式传入不兼容版本的写入会被拒绝。字段以[业务契约](../server/automation/contract.ts)和当前 `tools/list` 为准。

| 条件 | 新增工具与效果 |
|---|---|
| 全自动项目未暂停且委托有效，无需已有自主单 | `get_workflow_template` 核对需求、缺陷、故障或维护的步骤和所缺角色。`preview_workflow_action` 在临时快照上预演受支持的命令，不保留模拟结果 |
| 有相应产品委托 | `list_product_work` 可从首单开始查待评审、补资料、排期、待答复、签收和退回。按 `key` 去重，用 `offset` 续读 `nextCursor`。`available` 须在提交前重核，`suggest` 只表示可提建议，`human` 由有权本人决定。自主单不能由受托端改条款、改排期、自签或撤销签收 |
| 有取活权 | `decline_invitation` 按本人邀约号和对象修订拒绝。邀约不锁执行权，到期后按原队列重判 |
| 已领取对应步骤 | `resolve_assistance` 交回协助结果。`submit_candidate` 提交当前清单的组合构建。`review_candidate` 由独立端按父条款逐项回归。`investigate_maintenance` 保存故障诊断，恢复或误报有来源后再用 `complete_maintenance` |
| 在途工作有重复失败依据 | 对照 `improvementTopics` 的编号与指纹，用 `suggest_improvement` 建议改进知识、Skill 或用例。只保留建议，执行权不结束，不能代维护人发布 |
| 本轮有独立实际计量 | `report_progress` 可带 `activeMs`、`cost`、`costUnit`，最终实报带 `costFinal` 和 `costEvidence`。异常结束后同一主体用 `settle_execution_cost` 按原运行和轮次补回，不能改单位、减少累计值或重新开始工作 |
| 另行登记的交付端 | 具备 plan 的测试端用 `get_delivery_candidate / reserve_delivery_action`。具备 maintain 且独立登记的发布端用 `get_rollout_candidate / reserve_rollout_action`。工具可见不代表已批准动作 |

`get_workflow_contract` 声明 `features.reservationPreview: true` 时，可用 `preview_workflow_action` 预演预留。测试交付传 `command: "automation.reserveDelivery"`，受托发布传 `command: "automation.reserveRollout"`。`payload` 直接使用对应预留工具准备提交的全部参数，含原 `operationId`、`runId`、`manifest`、`action`、`requestDigest`，发布还要带 `approvalId`。目标环境取自候选和登记。外层查询与待预留动作使用各自的操作号。

预演只判断当前能否申请预留，不批准、不占用操作号、不执行外部动作。`OPERATION_EXISTS` 时查回原操作，不能换号重发。预演通过也要在正式预留和外部启动前重新确认原授权、批准及候选。旧服务没有此能力时，仍可按权限读取候选和原回执。

管理者可在「Agent 授权 → 执行队列 → 设置单项限制」为托管需求勾选「暂停新的托管交付和上线」。暂停期间不能新建合并请求、触发构建、部署测试环境、合入或上线。同一版本、同一托管仓库的其他需求也不能把同一提交合入同一分支，或把同一产物部署到同一生产环境。按实际提交和产物摘要核对，不能仅靠版本号或构建名认定共用。仍可开发、对已有有效候选复验和按原号核对在途操作。恢复后，暂停前尚未预留的合入与上线须撤销旧批准并重新批准。已预留的操作只查原号。回退仍需独立批准、备份及兼容性和运行依据。旧客户端省略 `pauseDelivery` 不会解除暂停。

写入前保存项目、主体、动作、原操作号和载荷。响应不明先以原号调用 `get_operation_result`。候选预留成功只表示本步骤已有操作号。外部结果须从该系统按原号查回，缺少可靠对账方式时冻结。接棒不继承旧令牌、工作区所有权或已撤销的资料。

全自动项目在「执行队列 → 工作流模板」预演四类流程。管理者可选择当前版本或切回第一版，仅影响新授权的主体。普通需求和关联 Bug 在首次授权时分别固定版本，故障在首次告警时固定，受托维护在建规则时固定。`get_workflow_template` 传入 `kind` 和可选 `runId` 可查本人获权的原轮次。第二版的 `templateSteps` 说明当步条件和证据，既有项目和第一版沿用原步骤。所有版本仍按现行授权及原工作项重新判定。

「自动化规则」内的 `orderLimits` 仅为自主执行补充整单限制。`totalMinutes` 逐轮计算占用与在途预留，`maxConcurrent` 限制当前需求，`maxFailures / maxRework` 分开限制重试与质量返工，`sameFailure` 限制同一步骤反复出现相同错误。`stallMinutes` 用于无进展提醒，续租和费用本身不能推迟提醒。`exclusive` 按明确的资源名称阻止冲突领取，委托、项目上限和执行机上限仍须同时满足。单项限制可再收紧截止时间、环境和单轮费用，额度变更不恢复旧执行权。整单金额上限仅能按原单位追加，待核账和未停作业须先处理。实际开销仍以外部计量为准。

### 常驻节点与远程 MCP

执行节点通过 `POST /automation/runner` 登记机器、实例、单调序号、能力与已核到的修订。查过队列才可推进游标。就绪流只传修订变化，断线回到轮询，游标失效重读当前有权队列。定时检查覆盖到期、冷却和无修订变化的等待。心跳、租约和真实进展分别计时。个人点名收件与工作就绪互不替代。

登记返回 `bindClaims: true` 后，常驻端发起新 `claim_next` 时携带本次 `instance` 和原 `profile`。平台先查原操作回执，首次领取再核对同一项目、主体和机器的最新就绪实例。超过两分钟未登记或尚未就绪时，按 `RUNNER_NOT_READY` 重新检查。收到 `RUNNER_REPLACED` 时停止旧实例，不能换号重领。正常退出会上报停止，失联后等待状态过期。单次领取和未声明该能力的旧版沿用原协议，实例登记不能代替执行权。

仅当关联代码的授权收紧且平台明确返回 `ASSISTANCE_RESTRICTED` 时，协助端在确认作业停止、回执与费用核清后，使用仍有效的原执行权拒绝这次协助。平台只保留固定的拒绝原因。其他拒绝、停机未确认或结果未知时，保留现场核查，不自动交回。

[远程 MCP 入口](http.ts) 由接入方显式运行 `node connector/http.ts`。固定 `DEVFLOW_URL`、`DEVFLOW_PROJECT` 及以 `/mcp` 结尾的 `DEVFLOW_MCP_PUBLIC_URL`。默认仅绑定 `127.0.0.1:5199`，端口可用 `DEVFLOW_MCP_PORT` 指定。远程使用 HTTPS 反向代理，保留原主机、完整路径前缀、协议与认证头。每次 POST 核验 Bearer 委托及目标项目。支持无会话 Streamable HTTP 的工具与本人收件快照。401 的 `resource_metadata` 指向受保护资源说明。凭据仍从「Agent 授权」获取，无独立 OAuth 发证服务。长期订阅使用原 stdio 或执行节点主动连出。

**远程地址和轮换。** 公网 HTTPS 入口只接受与本入口绑定的项目令牌。在「Agent 授权 → 授权 Agent」或原授权的「轮换令牌与续期」展开「远程 MCP 地址」，填写与 `DEVFLOW_MCP_PUBLIC_URL` 一致的完整 HTTPS 地址。可带路径前缀，末段固定为 `/mcp`，不能含账号、查询参数和片段。复制的配置使用 HTTP 和认证头，按一次性令牌保管。地址由接入方登记，平台不会访问该地址。服务端和连接器都升级后，原公网接入须轮换一次。按原号核对旧作业并停稳后再换令牌。旧版调用轮换时省略地址会保留原绑定。切回本机时在轮换页清空地址，旧令牌立即失效。

本机 stdio、仅监听回环的 HTTP、CLI、项目 API、Worker 和 SDK 直接调用沿用未绑定的项目授权。不同执行端使用各自的授权。远程网关只按配置向平台声明受众，平台按项目、完整受众地址、委托及到期时间核验。公网入口不接受原本机令牌。地址绑定不授予其他能力，也不证明外部代理的身份，代理和网关至平台的连接仍应由接入方保护。无会话 HTTP 通过 `get_workflow_contract` 返回 `features.ready=poll`，仅轮询已授权的工作。 客户端声明的工作流协议或上游协议与网关不同时，网关仅开放 `get_workflow_contract` 和 `get_operation_result`，按原授权读取。先查原操作，确认升级并重新协商后再继续。

### 通知与来源的登记边界

团队服务端可指定两份受控绝对路径。均为 JSON 数组，默认不启用，本地演示与评审模式不加载。委托、主机及密钥由安装方分别保管，项目正文、脚本输出和模型输入不得包含凭据。

组合版本通过独立回归且可体验时，勾选自主执行并仍有验收权的产品负责人收到一条站内未读。打开该轮预览只标为已读。若需要关页提醒，先升级接收端 SDK 并应用 [021](../server/migrations/021_work_preview_delivery.sql)，再按下列投递配置另行登记 `preview` 通道。它仅传需求编号、回归时间和平台内相对链接。失权、已读、过期或返工后不再发起该轮投递。旧通道不接收此类消息，不补发升级前的历史回归。回退时先停用新通道，保留已发生的投递记录。

- `DEVFLOW_DELIVERY_CONFIG` 按 `channel / project / recipient / topic / url / keyEnv / expiresAt` 登记唯一通道。`ready` 只通知受托执行端重读队列，`decision` 合并同题决定并在逾期后升级，`attention` 提醒当前管理者核对超时或停住的工作。地址仅接受固定 HTTPS，无凭据、查询串或跳转。`details` 默认关闭，`maxAttempts` 默认为 5，最多 12。`keyEnv` 指向以 `DEVFLOW_WEBHOOK_` 开头的配置项。
- 值班人如需接收受托合入、生产部署和回退异常，单独登记 `topic: "rollout"`。只向当前项目仍有发布职责和发布权限的真人发送 `escalation`，普通 `attention` 通道不转发这类记录。回执冲突、恢复条件变化和运行异常可从提醒返回原版本。尚在正常等待的预留和业务探针沿用原停滞时限。管理者在「执行复盘」签收只记录知晓，不代替值班通知、批准、发布登记或恢复核对。渠道停用、收件人失权或问题解除后不再补发。
- 接收端用 SDK 的 `readDelivery` 校验原始正文、`X-DevFlow-Time`、`X-DevFlow-Signature` 和目标项目、受众。签名使用 HMAC-SHA256，输入为毫秒时间戳、点号与原始 JSON 字节，校验窗口为五分钟。接收时以 `id` 在本地事务中去重并写入收件记录后再返回成功。送达、签收、答复、领取分别记录。撤销通道后不再发起新投递，既有回执保留。
- `DEVFLOW_SOURCE_CONFIG` 按[服务端登记结构](../server/automation/delivery-authority.ts)填写项目、来源主体 `agentId`、`provider / repository / target / environments / topics / expiresAt` 及指向 `DEVFLOW_SOURCE_` 开头配置项的 `keyEnv`。两种服务密钥均至少 32 字节。签发部署事件须列出完整 HTTPS 来源 `previewOrigins`。测试仓事实需 plan，监控、合入、生产部署与回退事实需 maintain。每条事实只允许唯一匹配的登记。
- 可选的 `workflow` 只公开供 PM 选择的 `environment / base / requiredChecks / production?`。新基线须与可信 PR 来源和登记同时匹配。`delivery` 数组按 `agentId / environment / expiresAt / actions` 授予 `pr / build / deployment` 的测试交付能力。另行登记的单个 `rollout` 采用同样四个字段，分别允许 `merge / release / rollback`。登记不能替代当次批准。
- 来源适配器以 `submitEvidence` 提交[结构化事实](../server/automation/provider.ts)到 `POST /automation/evidence`。签名覆盖按键排序后的规范 JSON，采用与接收端分开的密钥。项目、主体、候选运行、清单摘要、提交、产物、目标环境及事件号均须对应。相同事件号只接受相同事实。查阅活动、人工描述和执行端自测不能当作可信来源。

管理者在「执行队列 → 执行复盘」按批准日期核对样本、等待、返工、介入和分单位费用。缺少证据时保留未知。相关读取为 `GET /automation/runners`、`GET /automation/deliveries`、`GET /automation/insights?from=…&until=…`。观察窗使用包含起点、不含终点的 ISO 时间。重复问题可整理为项目知识个人草稿，维护人复验并批准后才可发布，读取权仍以当前授权为准。

队列面板展示当前进程最近 15 分钟至多 512 个已处理命令的延迟分位、续租情况、项目快照占用、写入次数、游标积压和待送通知。加锁读取时间包括数据库查询与传输。服务重启会重置命令采样，不能用它推算长期吞吐上限。

- 测试环境清理可单独登记 `cleanup` 来源主题。事件的 `environment / deployment / operationId` 必须匹配原测试部署，`outcome` 取 `removed / retained / failed` 并附 `evidence`。云雀记录观察，执行端不据此删除文件或环境。已移除的预览不再提供入口，旧部署的迟到结果不会移除新部署。生产环境禁止采用这项操作。
- 在「维护任务」查看故障诊断。已获管理权限的真人可关联原告警构建的 Bug，或按本人原有提 Bug 权限在同仓库已批准的另一条自主需求下创建阻塞缺陷。关联后，原 Bug 须在同一轮修复构建独立复测通过，且获准来源在复测后回传通过探针。修复、恢复和关闭分别记录。监控和诊断均不授予修复、合入或生产权限。

## 自主执行试点（1A）

本节覆盖本机执行、恢复和第二客户端适配。项目管理者先在已启用全自动的项目中，为未指派且有版本、正文、涉及端与验收条款的需求勾选「由已授权的 Agent 自主执行至可体验版本」。原纯人工、按号领取、普通自动单继续使用原入口。由执行机维护者单独启用 Worker，关闭网页或聊天窗口不影响已经运行的本机服务。

### 从只读核对到取活

沿用本机保管的 `DEVFLOW_URL`、`DEVFLOW_PROJECT`、`DEVFLOW_TOKEN` 和 `DEVFLOW_ACTIONS`。每个执行端使用独立的项目委托与稳定的 `profile.worker`。设置 `DEVFLOW_AWF_CONFIG` 后，本机仅按配置领取匹配的自主单。省略此项沿用原 `DEVFLOW_ADAPTER` 协议。不要将平台令牌、外部登录材料或生产凭据放入仓库、作业目录、命令参数和日志。

| 在仓库根目录运行 | 实际行为 |
|---|---|
| `node connector/worker.ts --help` | 列出入口，不连接平台 |
| `node connector/worker.ts --status` | 只查看本机当前记录、作业组和未决操作号。无需平台凭据或模型登录 |
| `node connector/worker.ts --handoff [工作区]` | 只读核对本端在途作业或指定的 `job-<UUID>`、封存结果和实际产物。无需令牌、客户端或网络 |
| `node connector/worker.ts --export-draft <工作区>` | 交出已停止、已归档的自测失败草稿。仅传封存的代码包与核对清单 |
| `node connector/worker.ts --product check` | 核对独立产品端可处理项或待查回执。不调用分析程序 |
| `node connector/worker.ts --rollout check` | 查询独立发布端已获批准的待办。不预留或启动发布程序 |
| `node connector/worker.ts --capacity` | 离线读取整机容量、本项目配额、本端等候时长与原因。无需平台令牌，不运行预检、不领取、不写文件 |
| `node connector/worker.ts --check-local` | 核对客户端、仓库基线、工具、路径和必要的回环预览服务，不提交模型任务。启用计量后只检查客户端版本、能力和计量程序，登录由提供方按作业单独授权 |
| `node connector/worker.ts --probe` | 仅在新建的私有目录运行配置中明确指定的 `probe`，30 秒超时并保留现场。用受控命令核实浏览器和依赖，不领取任务 |
| `node connector/worker.ts --check` | 本机检查后，通过 MCP 读取当前授权、策略，并逐页检查至首个有可领项的页面或队尾。无匹配时显示首页原因。不发送心跳、签收或领取 |
| `node connector/awf/preview.mjs` | 使用当前配置中的 `store` 和 `previewPort`，在回环地址独立提供已核对的静态候选。集成或整体验证先启动对应服务 |
| `npm run worker -- --once` | 发出定时端心跳，核对决定与原作业，最多处理一轮。可能领取工作并实际调用外部客户端 |
| `npm run worker` | 常驻运行。自主执行端接收项目事件并按当前权限重新查队列，空闲退避，无任务不调用模型。无事件流时继续按时检查 |
| `node connector/worker.ts --recover` | 核对本端原操作。只继续满足条件的原领取或交付，不取另一项。确认尚未启动的旧领取可实际启动客户端 |

只想收到提醒时使用上文的收件订阅或 `list_tasks` 的 `watch` 模式。要继续查候选，单独传 `inspection:{profile,workspace,actions,cursor?}`，按 `nextCursor` 翻页。检查结果不预占任务。真正领取时使用 `claim_task` 或 `claim_next` 并带本次的独立 `workspace` 和匹配的 `profile`，空队列返回 `null`。

启用本机作业记录且服务支持 `features.inspectAllocation` 时，Worker 在新一轮先逐页检查，空队列不发领取请求。有可领项且服务同时支持空领取回执时才传 `keepEmptyReceipt:true`。中断后查明上次未领到工作就结束本轮，下一轮重新核对当前授权。旧服务不发送新增字段。

常驻端把 SSE 当作重新检查的提示。同一修订只唤醒一次，实例心跳与队列游标独立。若事件修订领先于登记响应，按原轮询间隔退避补查，不会因同一条提示连续取活。补查期间到达的更新仍可唤醒下一轮。仅在完成本轮授权检查和队列读取后确认先前收到的修订。阻塞、恢复、读取中断时不确认新进度。游标失效时，原实例丢弃过期确认，重新获取修订并核对当前队列。收到 `RUNNER_REPLACED` 则停止。断流时保留定时补查，重连收到更新可立即唤醒等待中的轮询。短连接反复断开时逐步延长重连间隔，最多 30 秒。收到 401 时停止，403 时重新核实项目委托。租约到期、维护到期及交回冷却结束均可在没有新事件时被发现。

续租、在线心跳、普通回复、令牌统计和费用不会刷新工作进展。内置客户端仅对已成功返回的不同命令、文件变更或工具结果汇总数量，运行中最多每 30 秒报告一次此类汇总。原始命令、工具入参及输出不写入进度。计量按同一轮次单调回报实际累计值，保留上一条工作说明。金额没有变化时不重复报账，最终结算仍单独确认。

### 执行机配置

下面是一个开发端的配置结构。替换成本机已批准的绝对路径与实际完整提交号。为不同职责分别准备配置。受控工具会执行仓库代码，应使用隔离的非生产账号、文件系统及网络策略。私有目录和 Git 分支不能阻止本机程序使用操作系统已授予的其他权限。

~~~json
{
  "provider": "codex",
  "source": "/srv/awf/source",
  "root": "/srv/awf/jobs-web",
  "store": "/srv/awf/objects",
  "client": "/usr/local/bin/codex",
  "test": ["/usr/local/bin/node", "scripts/test.mjs"],
  "profile": {
    "worker": "web-1", "repository": "default", "environment": "local",
    "base": "替换为试验仓完整提交号", "ends": ["Web"], "browser": false,
    "steps": ["develop", "assist"]
  }
}
~~~

| 配置字段 | 作用和约束 |
|---|---|
| `source`、`root`、`store` | 已批准的本地 Git 仓库、已创建的作业根目录、同项目且同仓库及环境共享的产物目录。三处不能嵌套。配置文件放在待开发源码之外。工作区和存储首次使用时绑定项目范围 |
| `provider`、`client` | 默认 `codex`，也可显式选择 `claude`。指定可执行文件绝对路径，预先在执行机完成非交互登录。Codex 支持 `CODEX_HOME`，Claude Code 支持 `CLAUDE_CONFIG_DIR`。不能用桌面对话或平台成员登录替代 |
| `profile` | `worker`、`repository`、`environment` 是本地别名。基线为 40 或 64 位小写 Git 提交号。涉及端按平台原文填写。步骤和委托取交集。计量默认关闭，手填 `metered` 或 `costUnit` 不能获得计量资格 |
| `profile.hosted` | 托管仓集成和整单回归通过本机预检后，Worker 从获准的 `upstream` 生成项目、提供方、目标分支与到期时间。要求服务声明 `features.hostedProfile=true` |
| `profile.previewRestore` | 服务声明 `features.previewRestore=true` 后，支持从本机封存件恢复预览的执行端仅在包含 `integrate` 时申报 `true`。旧端不接恢复任务，普通集成仍按原权限办理 |
| `profile.assistAction` | 将协助限定为 `develop` 或 `plan`。启用 `assist` 且本机动作与委托取交集后只剩一种协助职责时，Worker 自动补入该限制。要求服务声明 `features.assistAction=true` |
| `meter` | 可选。独立计量登记文件的真实绝对路径。只有本机登记和提供方预检都通过后，执行端才申报 `metered:true` 及实测支持的 `costUnit` |
| `test`、`prepare`、`build`、`browserTest`、`probe` | 命令用参数数组，首项为已批准的本机绝对程序路径，不经过 shell。必须提供 `test`。可用 `prepare` 在作业仓准备相互隔离的依赖。集成要求 `build`，声明 `browser:true` 要求 `browserTest`。只有明确调用试运行才执行 `probe` |
| `output`、`previewPort` | 构建目录默认 `dist`，支持相对目录如 `dist/client`，须有 `index.html`，静态资源应使用相对路径。集成和整体验证配置同一端口，范围 1024～65535 |
| `writePaths` | 可选的仓内文件或目录列表。改动超出允许范围时阻止提交并保全差异。操作系统的实时写入边界由执行机维护者配置 |
| `timeoutMs`、`preflightSeconds` | 单轮本机超时默认 1800000 毫秒，可设 1000～86400000。体检缓存默认 180 秒，可设 15～1800。配置变化需重启，登录、工具、版本或基线不符时先处理缺项 |

预检时若可选的 `browserTest`、`build` 或本地预览服务未就绪，执行端按实际可用能力降级申报 `browser` 和 `steps`，并在 `--check-local` / `--check` 的 `unavailable` 中列出缺项，保留其余可执行的步骤。全部步骤都不可用时拒绝取活。

同一身份兼任多项职责时，预检、常驻登记和领取按本机可用步骤、`DEVFLOW_ACTIONS` 与当前委托共同确定范围。仅保留相关步骤的 `hosted`、`previewRestore`、`assistAction` 和 `waitDraft`。单端需求同时具备规划和开发条件时由平台按当前邀约及队列选择。只开放开发时可直接领取符合条件的单端需求，集成需要 `plan` 权限但不会因此启用拆分步骤。

开工前刷新能力时，其他步骤暂时不可用不会使已领取的工作失败。若本轮职责被收回、当前步骤不可用，或原验证作业申报的浏览器不再可用，保留原领取等待核对。用 `--status` 查看原操作号，恢复条件后用 `--recover` 接续。单次运行遇到本机预检失败时仍会尝试按原号核对未决回执，预检错误单独报告。

带上述任一限制时，`--check`、`--once` 和常驻 Worker 先核对当前项目的 `awf/1` 能力。项目上下文已带标志时直接使用，只有声明该协议但缺少能力清单时才补查契约。缺项会返回 `WORKFLOW_PROTOCOL` 并停止登记和领取，保留原限制。用 `node connector/cli.ts contract` 核对当前项目和服务版本，升级后重跑 `--check`。已有未决操作可用 `--recover` 按原号查回，协议仍不匹配时保留待续作业。未携带这两个字段的旧入口沿用原流程。

| 受托职责 | 领取动作 | 本机步骤与交回结果 |
|---|---|---|
| 拆分、协调和集成 | `plan` | `plan`、`assist`、`integrate`。按父条款和涉及端补漏。重复拆分、缺项和成环由平台拒绝。组合失败能唯一定位时才退回来源任务 |
| 开发和技术协助 | `develop` | `develop`、`assist`。确已核实接口、数据版本或逐条差异时，可随交付附可选 `api`、`schema` 与 `basis`，未核实省略。咨询从 `assistanceTargets` 选择，代码协助关联对方已领取的 `supportTask`，按已复验的 `supportCode` 核对。冲突仅交给 `coordinationTargets` 中的协调人。协助为只读核对，不转移原主责 |
| 修复 | `fix` | 从失败交付接续 `fix`，保留原 Bug 轮次，独立复测后再由原开发端纳入组合 |
| 独立测试和回归 | `verify` | `verify`、`review`。逐项返回实测条款与依据。仅有额外的 `report` 权限才能随驳回附阻塞缺陷。整体验证核对所有来源和同一候选 |

Codex 走 `exec` 的临时会话与结构化事件，只有开发和修复使用工作区写入模式。Claude Code 使用无会话持久化的流式 JSON，允许读取工作区，开发及修复可编辑文件，不向其开放本机 shell。两种客户端均须明确结束并给出可核对的 JSON 结果。只返回退出码、缺少证据、未在批准范围内或需要交互审批时保留现场。

真实 Codex 或 Claude Code 返回结构化的限流、网络或容量故障，且本机核实未触发工具改动、作业进程组已退出、工作区干净、租约与计量均有效时，Worker 才按 `awf:<runId>:<round>:<sha256>` 提交可重试的 `transient` 环境失败，供平台限次退避或按已登记常驻 Runner 交由合格替补。自由文本报错、已有工具动作或模型自行输出的 `transient` 均不放行。新一轮收到的 `workflow.resume` 仅作脱敏接续参考，不授予权限。若本轮有可复用的反例，可附一条逐字引用 `context.improvementTopics` 的 `id` 与 `fingerprint` 的 `improvement`，Worker 使用独立操作号提交 `suggest_improvement`，与最终交付解耦。旧受控客户端用于离线协议核对，不能据此认定模型登录、客户端互换或真实无人值守交付已经通过。

<a id="awf-planning"></a>
### 拆分依据与补项

自主需求由协调端按本轮 `context.workflow` 中的基线、条款和资料只读核对仓库，并对照本次获准的历史决定。内置 Codex 和 Claude Code 客户端在拆分前须有本轮成功的只读工具记录。返回的 `analysis` 逐项写明 `current`（现状和出处）、`reuse`（可复用部分或无法复用的理由）、`impact`（影响范围）和布尔值 `needsDecision`。工具记录只能证明操作已完成，仍须凭出处复核分析结论。

只有无待决定事项的技术计划才能交回。执行端把三项分析和拆分依据合并为最多 3500 字的脱敏 `evidence`。调用 `plan_requirement` 仍沿用当前需求的 `revision`、`tasks` 及适用的 `adjustment`。有业务分歧时客户端只给 `decision` 和最多 2000 字的依据，执行端通过 `request_decision` 提问。不能夹带任务、答复、排期或人员指派。普通任务和旧受控样本沿用原协议。

协调端把已确认接口中适用于各端的约定、版本和出处分别写进相关任务的 `tasks[].desc`，在计划 `evidence` 中说明哪些任务可并行、哪些必须先完成及理由。`resources` 标明资源别名，重叠只作提示，平台独占限制仍然生效。`dependsOn` 只列开工前必须完成的任务。能按约定并行的各端无需互等或等待整体验收，不得擅自解除已有前置。开发端从 `context.task.desc` 读取约定，对照获准的源码、资料及可见前置依据复核，任务说明不能作为测试通过的证据。

接续时如有 `workflow.planning`，按 `runId`、`revision`、`scopeRevision`、`evidence` 和 `taskIds` 核对上一版同范围摘要。它仅供参考，执行权和业务决定以本轮授权和已确认的记录为准。没有摘要就从当前材料核对。已有拆分只补 `workflow.tasks` 尚未覆盖的条款或涉及端。新增任务使用新 `key`，`dependsOn` 可引用本批唯一 `key` 或 `workflow.tasks` 中同一需求已有任务的明确 `id`，禁止跨需求引用或循环依赖。整批仍须通过条款、涉及端和依赖检查。

当 `workflow.coordination` 指向一条待协调事项时，客户端随本批 `tasks` 回传同一 `adjustment.id`。`reorder` 逐项提供现有任务的 `id`、`revision` 和完整 `dependsOn`，只允许调整 `adjustable=true` 的任务。执行端按新增项、原依赖和协助关系检查循环。协助请求可以选择现有的 `supportTask`，或在 `changeTargets` 和父条款内提出 `newTask`。协调端也可以注明拒绝依据。冲突交给获权的协调端，连续失败的修正指引随 `workflow.repairGuidance` 交回原范围。调整不改变业务决定或预算。

规划端核对前置关系时也会沿 `workflow.tasks[].supportTask` 检查尚未结束的代码协助。重排前置不会移除这条等待关系，也不会将它写入 `dependsOn`。任务端只检查本轮可见的关系，平台在正式受理时按完整任务关系重新核对。

提问或发出协助请求前，执行端会核对本轮分支、提交、合并状态、暂存区、工作区和新文件。已批准的准备命令生成的忽略路径按调用客户端前的清单比对。默认发现改动或无法核实时，保留原目录，不发出请求，当前任务停止自动重试。用 `node connector/worker.ts --handoff <工作区>` 查看 `wait.command`、`wait.held` 和 `worktree` 摘要，先核对原作业再接管或交回。进程组退出和断线恢复时也会重新检查，封存后出现改动时停止发送。

开发端可在已设置 `writePaths` 的本地登记中启用 `profile.waitDraft: true`。提问或求助时，未暂存的普通 UTF-8 文本改动和新增文件可在原作业目录保留，最多 64 个文件、合计 2 MiB。执行端在进程组退出后复核原文件，平台只收摘要。不得由模型填写 `waitDigest`。删除、已暂存、隐藏文件、链接、路径越界、冲突和无法核实的改动保留现场等待核对。自测失败草稿仍用原交接途径。

答复或协助交回后，原开发主体与原执行端在新工作区重新核实项目、任务、版本、范围修订、基线、原文件和每个修改文件的初始版本。若协助方改变同一个文件，先停止核对。草稿不算交付，仍需自测、独立复验及组合回归。禁止在接续前清理原工作区。未受理且尚无关联代码任务的协助请求，若常驻协助端离线超过无进展时限，原开发端重新领取时可以撤回并重新选择。已开工、外部结果未核清和定时客户端不走该路径。

<a id="awf-materials"></a>
### 授权资料与缺陷复现图

执行端只从 `workflow.materials.attachments` 读取当前项目获准的引用。下表的路径均相对于已配置的 `DEVFLOW_URL`。读取时重建本项目地址，拒绝外部 URL、跨项目引用、重定向和部分响应。

| 来源 | 授权引用与处理 |
|---|---|
| 需求正文、原型与附件 | 沿用 `/api/projects/{project}/attachments/{id}`。支持原有文本和图片，正文内的本项目附件可仅提供路径 |
| Bug 修复、复测与整单回归 | `kind="bugMedia"`，`id` 为媒体 UUID，`url` 须为 `/api/projects/{project}/media/{id}`。必须有 `mime` 和字节数 `size`。带 `bug` 时核对本轮缺陷或回归范围。正文、文件名和历史意见中的链接不能替代授权引用 |

按来源和编号去重，同一引用出现多次只取一次。元数据不一致先停止。两类资料共用每轮 64 份、最多 8 张图、合计 8,000,000 字节的上限。单张 PNG、JPEG 或 WebP 最多 4,000,000 字节，单份文本最多 128,000 字节。读取端核对类型、实际长度和文件签名，对复现图另查图像数据段。取得完整内容后计算 SHA-256。`materials.files` 保留来源标记和图片顺序 `imageIndex`，从 1 开始编号。`bug` 指向关联缺陷，复用同一图的多个缺陷可按 `bugs` 查找。Codex 通过 `--image` 接收图片，Claude Code 通过图像内容块接收。`job.json` 和 `evidence.json` 只记录图片来源、编号、类型、长度和摘要，图片内容不进入平台进度。

进度会区分文件已取得和图片待核对。视频、格式不支持、超限、拒绝读取、长度或签名不符均以 `MATERIAL_MISSING` 指出缺口，停止本步。客户端无法看清或解析复现图时返回 `blocked="bugMedia"` 等待核对。不得凭文件名或旧版复测结论放行。补齐资料后按当前权限和修订重新读取。

当 `context.workflow.materials.receiptVersion` 为 `1` 时，执行端在完整读取后用原 `report_progress` 附带 `materialReceipt`。填入本次 `context.contentId` 和 `files` 清单，每项只含来源 `kind`（项目附件 `attachment` 或缺陷复现图 `bugMedia`）、文件编号 `id` 和原始字节的 `sha256`（64 位小写十六进制）。同一来源和编号只报一次。提取后的正文摘要另留在本机。资料有变、清单缺项或摘要不符时整次进度不写入。回执未知时先按原操作号查询。未声明版本时沿用原进展格式。

新领取的自主单若返回 `receiptRequired=true`，须先提交原件清单，才能拆分、交付、报障、修复、接办协助和提交验证结果。无法读取时仍可澄清、拒绝协助或安全交回。已经领取且未声明必填的旧作业沿用原约定。文件摘要相符只证明原件已取得，业务含义和实际结果仍须核实。

只有返回 `retryOnReplacement=true`，且执行器确认首次读取时尚未开工、无本地草稿、未决操作、费用或外部影响，才可在 `report_failure` 中附 `unreadMaterials={contentId,notStarted:true,effects:'none',position}`，同时使用 `category=approval`、`retryable=false`。单件错误按原始 `attachments` 数组从 1 计数，去重前定位。合计超限可省略位置。服务端复查原件和状态，历史复现材料、已开工或已用完重试次数的作业交人核对。执行器专用依据不能交给模型或通用适配器代填。

在原需求、原型或可编辑的缺陷里更换或移除受影响的文件后，系统按现有委托、次数和整单限额重新核对。文件重新出现会取消本次重查。只改标题、文件顺序或无关文件不触发单件重查。重新领取要读取全部原件，保留原失败轮次。人工换件解除阻塞在执行复盘中单列。

有自动化管理权限的真人可在「Agent 授权 → 运行记录」打开对应轮次，展开「本轮资料」查阅清单。清单不包含原件内容，不赋予附件访问权，也不替代独立复验。历史运行不补写。

`--check-local` 将可用的正文读取器列入 `documents.available`，按实测结果申报 `profile.documents`。PDF 依赖 macOS PDFKit 或 Linux 的 pdftotext，DOC 使用 textutil 或 antiword，DOCX、XLSX、PPTX 使用系统 Python 3 标准库。文档与图片等下载量合计最多 8,000,000 字节，单份提取正文最多 128,000 字节。按来源和编号去重后，单轮全部文本附件与文档提取正文按 UTF-8 合计最多 1,500,000 字节。缺少读取器、文件无法解析或没有可用正文时暂停。电子表格提供单元格原值，不重算公式。依赖图片、批注、公式或版面的判断仍需原始材料。浏览器、构建工具和预览服务缺失时，预检会列出不可用原因并去掉相应能力。

恢复时先按原操作号核对未决回执。重新开工前检查本机读取能力，恢复等待草稿或交回已封存的结果前，按当前授权重读附件并比对文件及提取正文的摘要。资料已变化、无法读取或旧草稿缺少对应摘要时，保留原现场等待核对。

本机命令接收独立的 HOME、临时目录、缓存和 `AWF_DATA_DIR`，端口默认交给操作系统分配。验证命令可通过 `AWF_STEP`、`AWF_PREVIEW_URL`、`AWF_CODE` 和 `AWF_BUILD` 核对实测内容。组合构建或测试失败时，可向 `AWF_FAILED_PATH_FILE` 写入一个仓库相对文件名帮助定位。禁止写入凭据或完整构建日志。

业务分歧用 `request_decision`，协助用 `request_assistance` 和 `resolve_assistance`。确认收到答复后仍须重新核对依赖、单项权限与修订。直接任务可继承父需求条款，验证时仍须逐条填写实测结果。真人先领或接管后在原表单提供完整提交号、构建和自测说明。独立端按 `manualSubmission` 从授权仓取回并复验。自测失败的草稿保留在本轮隔离仓和产物目录，按原任务的重试上限续做。组合冲突保留实际来源，返工要在隔离仓重现并核对父提交。

接口任务已独立复验，常驻协助端却在回复前离线时，原开发端可以在重新领取时撤回等待。平台从原请求、最后心跳和本轮复验中最晚的时刻起计时，取两项有效无进展时限中的较长值，至少两分钟。仅对原自动求助、相同基线和范围、双方在两项工作上仍有授权的情形生效。定时端、尚未复验或已受理但未核清的请求继续等待。撤回不会替协助方发出答复。

此种接回在 `workflow.assistance` 中保留 `withdrawn: true` 和 `verifiedOnly: true`。原开发端只按本轮 `previous` 使用仍匹配的提交。普通撤回或拒绝不携带协助成果。新作业可核对 `supportRound` 和已获准的逐条 `basis`。实际使用的接口依据变化时，相关任务需要复验。

新领取的作业可在 `workflow.inputBuilds` 中收到 `{code, build, manualSubmission?}`。执行端只对本步已经获准的来源应用这些记录，包括修复或返工继承的 `previous`、冲突重现的 `mergeInputs` 和本次代码协助的 `supportCode`。自动交付的 `build` 必须与提交包的 SHA-256 一致。人工来源须与 `manualInputs` 一致，构建编号即使形似摘要也只作人工交付标识。该清单不能增加要读取的提交或授予访问仓库的权限。

提供清单后，本步所需记录缺失、同一提交的自动构建摘要冲突、来源类型不符或包已更换时停止使用。断线恢复先查原操作回执。待交回的结果须复核当前上下文、封存记录和原包，无法核实时保留现场及操作号。旧作业缺少整个 `inputBuilds` 字段时沿用原有核验，不用文件名、其他轮次或静态预览编号补推摘要。

本机预览仅监听 `127.0.0.1`，默认 24 小时有效。每次请求核对清单以及单文件摘要。过期、摘要不符和未登记的资源会拒绝读取。远程 PM 不能直接打开执行机的回环地址。反馈后重交仍需重建、组合和独立验证。技术交付等待产品签收时，执行端可以领取下一项。

未签收的本机组合预览到期后，原提交、清单和源任务都未变化时，集成端可恢复原构建。领取上下文 `workflow.restorePreview` 只给出原集成的 `runId`、`code`、`build`、`manifest`、`preview` 和 `expiresAt`。Worker 核对原 Git 包、基线、清单和逐份文件摘要，不调用模型或重跑构建。缺件、内容变化或无法核对时保留原件并停止。托管环境和自定义预览沿用各自的交付方式。

使用 `submit_candidate` 时，`payload.restoreFrom` 须等于原集成运行号。提交原提交号、构建和清单，另给全新的本机站点地址与有效期。旧地址继续失效。新站点须独立回归，通过后重新提醒 PM。退回与签收须带当前交付摘要的 `reviewRun`，旧回归记录只能追溯。

**工作依据交接。** 内置客户端在原 `job.json` 和 `evidence.json` 的 `references` 记录实际下发的快照号、工作修订、范围修订，知识、基础指引、项目 Skill 和决定的版本及摘要，以及条款、原型、交互规则和文案的摘要。资料正文和图片不进入这些版本摘要。`--handoff` 仅列工作修订、计数和总摘要。核对具体内容时用接手者自己的当前授权重读。下发记录只能证明本轮提供了哪些版本，不能替代客户端的阅读、执行或复验结论。

### 作业实报费用与预算接续

**默认关闭。** 原有 Codex 与 Claude Code 不具备逐作业费用证明时，继续跳过有金额上限的自主单。仅有 token 统计、价目表、账户余额或模型自述均不能启用。`incident-reader` 和离线受控客户端不支持此入口。实际接入需由提供方实现并由本机管理员审定独立计量程序。本文只定义协议，不附收费服务、凭据或生产配置。

在 `DEVFLOW_AWF_CONFIG` 指向的执行配置顶层添加 `"meter": "/srv/awf/private/meter.json"`。登记文件仅本人可读写，内容如下。金额、单位、地址和摘要均需按实际授权设置。保留独立的程序、凭据和登录目录，放在源码、作业、产物及共享调度目录之外。

~~~json
{
  "enabled": true,
  "url": "https://platform.example.invalid/skylark",
  "project": "替换为项目 UUID",
  "agentId": "替换为原主体 UUID",
  "worker": "web-1",
  "provider": "billing-service",
  "client": "codex",
  "clientSha256": "替换为客户端程序文件的 64 位小写 SHA-256",
  "program": "/srv/awf/bin/approved-meter",
  "sha256": "替换为计量程序文件的 64 位小写 SHA-256",
  "identityFile": "/srv/awf/private/meter.identity",
  "clientRoot": "/srv/awf/private/scoped-clients",
  "costUnit": "元",
  "maxCost": 1,
  "expiresAt": "2030-01-01T00:00:00Z",
  "intervalSeconds": 10,
  "timeoutMs": 5000
}
~~~

`url` 与 `DEVFLOW_URL` 必须一致。`provider` 为计量来源别名，`client` 为 `codex` 或 `claude`。`clientRoot` 是本人私有目录。`maxCost` 是正数，表示本机每轮硬上限。平台按已有各轮实报计算剩余额度，执行端取平台返回的 `run.maxCost` 与本机上限中较小者。平台未设上限时仍执行本机上限。单位区分大小写，不换算。`intervalSeconds` 默认 10 秒，可设 1～60。`timeoutMs` 默认 5000 毫秒，可设 500～30000。

**计量程序协议**见 [meter.ts](awf/meter.ts)。Worker 不使用 shell，不传命令行参数。程序从文件描述符 3 读取自己的身份材料。身份文件仅本人可读写，不能与平台令牌共用，不能使用链接。stdin 与 stdout 各一个 UTF-8 JSON 对象。标准输出最多 512 KiB，不得含密钥、令牌或原始账单。程序须在上游按作业强制执行限额和到期停用，失去 Worker 后自动结算。禁止回退到共享登录、共享账单或无上限的客户端。托管服务启用计量时省略 `clientHome`。

- 每次请求均含 `protocol="awf-meter/1"`、`mode`、`operationId`、`challenge`、`scope` 和 `requestDigest`。`scope` 固定为 `project / agentId / worker / provider / client / clientSha256 / costUnit`。`challenge` 是本次调用的新 UUID，用于核对响应，不能用作开单键。
- `check` 只在本机做无费用的能力预检，使用独立检查号，不创建计量作业。其摘要是 `JSON.stringify(ordered(scope))` 的 UTF-8 SHA-256。`ordered` 定义见 [provider.ts](../server/automation/provider.ts)。
- 作业请求固定使用 `meter:<runId>`，额外带 `job`，含 `runId / workId / round / workspace / deadline / maxCost`，摘要改用 `JSON.stringify(ordered([scope,job]))`。`deadline` 采用平台、本机和登记时限中的最早截止时间。已有 `providerJob` 后每次原样带回。提供方须按原项目、主体、运行和动作幂等，重复或换载荷不能开第二笔。
- 响应原样返回上述公共请求字段，另带 `status`、`at`（当前带时区的 ISO 时间）和 `proof`（来源原始凭据的 64 位小写 SHA-256）。`actual / perRun / hardLimit / isolated / lookup / autoSettle` 六项须均为 `true`。作业响应另需回显 `job`，提供同一 `providerJob` 标识和非负累计实付 `cost`。只有真实读数为零才能返回 0。字段不完整、单位或作业不符、金额回退、观察倒序和响应超时均按未决处理。

| `mode` | 行为及可信结果 |
|---|---|
| `check` | 返回 `ready` 才声明能力。启用后仍须逐次核对项目、主体、客户端和预算 |
| `open` | 核对资料和执行权后先保存意图。仅此请求带 `clientHome`，要求提供方建立 `clientRoot/<runId>` 私有非空登录目录并确认硬上限已生效。只有 `active` 及首个真实累计值核对通过才允许启动。客户端只使用这次的 HOME 和专属登录目录 |
| `read` | 按原作业返回 `active` 和累计金额。金额变化走现有 `report_progress`。用尽上限、提前结算或查不到可靠结果时立即停止本机作业 |
| `settle` | 作业组退出后按原号结算。正常交付和失败都须先取得 `settled` 及最终金额。提供方应撤销本轮消费能力，负责自身临时凭据的回收 |
| `query` | 故障恢复仅按原号查账，不能启动或再次结算。平台未确认最终实报时，即使有本机结算记录也须重新查账。回读的 `providerJob`、最终金额和结算凭据摘要须与原记录相同。`active`、未知、缺失或证据不符均保留待核。已领取但未开工的作业也要提供方独立证明确切读数 |

平台运行仍有效时，最后一次 `report_progress` 同时带 `costFinal:true`、`cost`、`costUnit` 和 `costEvidence`。引用使用 `meter-` 加来源摘要。确认 `settledAt`、金额、单位和引用后才可提交原结果。运行已结束且缺最终费用时，原主体通过 `settle_execution_cost` 补回同一 `id / round / cost / costUnit / evidence`，不恢复原执行权。两类写入与原交付各有操作号，失联先查原回执。触顶保留实报并停止，不把返工或换客户端当成预算重置。

代码协助只因关联任务收权而停止时，原执行端可在确认停机、原租约和运行修订仍有效且无未决写入后，提交计量方确认的本轮最终实报。只传固定的停止说明和结算字段，`costEvidence` 使用 `meter-` 加 64 位小写十六进制摘要。重启后未确认的账目只按原计量作业号查询。核对平台的结算时间、金额、单位和摘要后，才按新修订拒绝协助。普通 403、失权、到期、触顶或账目无法核实时保全现场，不延长租约，也不发送旧答复。

`--status` 可查看本机待核阶段，`verify-cost` 表示需要确认费用。`--recover` 优先核对平台回执及 `root/.awf/<worker>/meter-<runId>.json` 中的原作业。已结束轮次仅补账时返回 `settled:true`、`resumed:false`。另有 `held:true` 表示原作业仍暂停，须由有权人员核对。常驻进程会继续保留现场。`METER_UNAVAILABLE` 表示登记或能力不足，`METER_PENDING` 表示原作业尚未核清。请保全原工作区、运行号和回执。签发人、单位或上限变化时先核对已发生的费用，不得换号再开。

### 本机进程托管和异常接续

本机自测失败后，平台在允许重试时通过 `workflow.failedTestDraft` 指明原草稿。原执行端可以从已绑定同一项目、仓库及环境的本机产物目录核对并取回原提交包，无须配置跨机交接目录。使用默认服务地址的调用同样支持本机草稿重试。草稿须在新轮次重新修正和自测，重试次数及累计额度仍由平台核算。包损坏、绑定不符或原草稿不可读取时停止开工。

非交互客户端发出明确的审批或权限确认请求时，执行端立即停止等待并报告审批阻塞，由 Worker 核实整个进程组已停止。原目录及未提交改动保留，可通过 `--handoff` 核对。该提示不代替批准，也不会让执行端自行放宽权限或重跑原作业。缺少有效终态、返回内容不完整或退出异常时，同样不能登记成功交付。

执行端按结构化事件识别权限请求。客户端已完整写出请求却仍在等待输入时，无须等它换行或退出。退出码为 0 也不能抵消已失败的最终消息、空结果、输入中断或缺失的结果文件。内置产品分析端遇到审批会保留原操作号，返回 `deferred` 和原因。故障分析端会停止并提示核对本机授权。两者都不会转发原始审批内容或代为同意。

Codex 和 Claude Code 到达终态时都要核对工具是否已结束。Codex 同时返回最终消息和结果文件时，两处内容必须一致，作业启动前已有的结果文件不能复用。Claude Code 分别核对最后一条助手消息和结果事件，任一处标记为截断、拒答或等待工具时都不能交付。客户端异常或要求审批时，常驻端撤下就绪状态，重新体检后才会接新工作。取活后若核权或读取资料耗时较长，执行端会在开账和启动前再核对体检有效期，过期时保留原领取号。

平台在项目策略或已核对的接入契约中声明 `features.runnerPreflight=true` 后，内置常驻端在 `ready` 登记的顶层附带本轮体检截止时间 `preflightUntil`（ISO 8601）。重检通过后，即使执行能力相同也会更新期限。等待响应期间若体检到期，执行端停止领取并重新检查。已在运行的作业仍须遵守原租约、授权期限和费用上限。

常驻端协商体检期限后，使用该登记领取工作须带上相同的 `instance` 和 `profile`。`claim_task` 和 `claim_next` 都会核对这两项。重放原操作回执不会重新取得执行权。

`blocked` 可附固定的 `blockReason`，分别表示配置不可用（`config`）、需要人工交互（`interactive`）、体检过期（`expired`）、客户端启动失败（`startup`）和核对原作业（`reconcile`）。不会上传本机报错原文。`busy` 和 `stopped` 不附这两个字段。未声明支持的旧平台沿用原登记格式，单次执行和仅查回执不会新建常驻实例。

常驻服务收到 `RUNNER_REPLACED` 后按正常停机退出，避免被服务管理器当成崩溃重新拉起。实例一旦确认领取绑定，后续登记响应缺字段也不会取消该绑定。

**独立复验（A26）。** 平台核对委托身份、机器名和工作区登记名。内置执行端另为每轮在 `root/job-…/work` 独占新建检出目录。允许使用同一作业父目录、获准的源码仓和同项目交付包。不能把已有作业或其子目录用作下一端的作业或产物目录，目录别名也按实际位置核对。

复验与整单回归在检查前后、回报或断线恢复时核对作业目录、检出目录、Git 元数据目录、分支和待测提交。`--handoff` 的 `checkout` 是本机目录身份摘要，不含本机路径。目录被替换或改为链接时，保留现场。旧版已发送的操作仍查原回执，尚未提交且缺少目录依据的验证须重新核对。该检查只覆盖内置执行端的本机目录，跨机身份与外部客户端的文件访问隔离仍需独立核实。

**换机接续草稿（AWF-11.1）。** 先用 `--handoff <工作区>` 看原操作号、停止状态、回执、证据和产物。进程组已退出且开发或修复工作区仍可读时，`worktree` 给出当前提交、修改和未跟踪文件数量及差异摘要。`unavailable` 或 `unconfirmed` 不能证明现场干净。未提交差异留在原目录，未确认停止或仍有未决操作时不接着执行。

内置开发与修复端在允许客户端改动文件前，将检出目录身份摘要保存在本机作业记录中。即使还没有生成 `evidence.json`，交接也会比对目录身份。中断时尚未封存的文件留在原处供核对，不自动带入下一单。

开发和修复在交付或移交失败草稿前会再次核对原分支、提交、暂存区、工作区及未被 Git 忽略的新文件。`worktree.staged` 表示暂存区是否还有改动。发现未入包的改动时保留原目录，先核对差异。写入超时后按原操作号查回。原始材料或计量记录缺失不会取消查回，计量仍待核实时禁止重启该作业。

等待答复期间，原端只会把已封存、仍符合路径与材料限制的普通文本改动恢复到新的独立目录。核对已归档的等待草稿时也会重读原文件。新版草稿另核对目录身份，旧版保留原摘要算法。换机接手自测失败的提交时，如果交接目录提供了该草稿的清单，即使本地已缓存相同提交，也要核对清单中的来源与包摘要。

只有已归档、自测失败且有 `draft` 与匹配提交包的记录可执行 `node connector/worker.ts --export-draft <工作区>`。交出与接手两端分别设置 `DEVFLOW_AWF_TRANSFER`，托管配置对应 `transfer`。目录由维护者准备，仅本人可读写，独立于源码、作业、产物和容量目录。跨机时由维护者通过已授权方式同步交接目录。接收端只在重新领取且 `workflow.failedTestDraft` 明确给出原提交时取包，匹配平台、项目、仓库、环境、任务、步骤、基线、轮次和摘要。新端不继承旧租约、身份或会话。草稿仍须修正并复验。

支持 macOS 登录用户的 launchd 和 Linux 的 systemd 用户服务。后台运行取决于执行机的登录、用户服务管理器和开机策略。没有后台登录能力或服务权限时可使用原常驻进程。服务不负责静默登录、扩大权限或安装系统级服务。

托管登记和 `tokenFile` 使用当前账号的私有文件，建议权限 `0600`，放在源码、作业和产物目录之外。`tokenFile` 只保存当前项目的独立 Agent 令牌。不要将令牌写入服务定义。下面的路径和项目号需要替换。`actions` 限定本端动作，`pollMs` 可选 100～30000，`clientHome` 和 `toolPath` 分别选择独立的客户端配置目录和附加工具搜索目录。独立预览服务只用 `role`、`name`、`config` 三项，`role` 填 `preview`，不需要平台令牌。

~~~json
{
  "name": "web-1",
  "role": "worker",
  "config": "/srv/awf/config/web-v1.json",
  "url": "http://127.0.0.1:5197",
  "project": "替换为项目 UUID",
  "tokenFile": "/srv/awf/private/web.token",
  "actions": ["develop"],
  "pollMs": 1000
}
~~~

需要随登录恢复的其他常驻端分别登记，使用独立的服务名和私有文件。每份托管登记含 `name`、`role`、`config`。平台地址、项目、主体和动作以对应登记为准，不沿用开发端的令牌。安装、启动与升级会核对登记版本。身份、项目或工作目录变化需要独立登记。

| `role` | `config` 指向 | 另需填写 | 运行条件 |
|---|---|---|---|
| `product` | 产品端登记 | `tokenFile` | 仍限获准的空缺补充和排期范围 |
| `rollout` | 受托发布端登记 | `tokenFile` | 须有 `automatic:true` 和逐项真人批准 |
| `relay` | 签名转发登记 | `execution` 指向执行配置，`evidence` 指向来源登记 | 须有 `automatic:true` 和 `discoverFrom`。来源凭据仅从转发登记读取 |

| `node connector/worker.ts --service` 后面的参数 | 行为 |
|---|---|
| `check /srv/awf/config/service-v1.json` | 本地只读核对登记和基本配置。不会安装、联网、占用执行槽或启动服务。实际执行仍须通过各端预检与授权 |
| `install /srv/awf/config/service-v1.json` | 仅保存本人的私有登记。未执行 `start` 时，不写入登录自动启动目录 |
| `start web-1`、`status web-1`、`stop web-1` | 请求启动并启用登录自动启动、查服务进程、停止并撤下对应自动启动定义。服务状态不能证明子进程、脱离进程组的作业或远端作业已经停止 |
| `upgrade /srv/awf/config/service-v2.json`、`rollback web-1` | 停止后切换或还原用户服务定义。保留旧版本的配置路径和程序，另行启动。回退服务定义不还原仓库和业务数据 |
| `remove web-1` | 服务停止后移除登记，现场、凭据、证据和仓库保留 |

作业目录 `root/job-…/` 下的 `job.json` 记录领取依据，`work/` 保留隔离仓，`evidence.json` 记录受控命令摘要、退出状态和结果标识。客户端最后消息可能含业务内容，按项目要求保护整个目录。`store` 下的 `<提交号>.bundle` 用于复验及组合，集成候选预览另存。交接前核对未提交差异、所有进程、操作号与产物，不能清空整个目录再继续。

Worker 在 `root/.awf/<worker>/` 记录原项目、主体、轮次、进程组、写入意图及回执标识。平台凭据和租约不落入该记录。已经校验且确认本机作业组退出的待发结果临时保存在本人私有文件。重启先核对原操作，未能提交的 QA 结论单独保全。

- 已领取但尚未启动时，原项目、主体、配置、基线、修订、执行依据和租约均有效，且原工作区未被使用，才可继续启动。
- 领取与回写、产品办理、托管交付和受托发布在断线后均按原操作号查回。回执须包含正整数项目修订号 `revision` 和 `result`，随后再核对该动作的原任务、轮次或预留信息。修订号缺失、回执残缺或请求超时，均保留原操作号等待核对。领取结果明确为 `null` 表示该次未领到工作。
- 任务验证和缺陷复测分别核对原动作和工作项。新作业还比对交付轮次、构建、通过或驳回结论以及是否随附缺陷。执行轮次和交付轮次分别核对。内置 QA 可随驳回一次登记阻塞缺陷。分步使用 `report_bug` 时，报障回执不能代替 `submit_verification`。
- **报障后中断。** 本机 Worker 已记录原领取、交付轮次、构建摘要和阻塞报障时，`--status` 与 `--handoff` 可查看 `reportOperationId`。`next=verify-report` 提示先核对原报障。常驻恢复或 `--recover` 仅在平台查询本人原领取号明确返回 `VERIFICATION_BLOCKED` 时，核对原报障回执、作业组停止、执行端、授权和有效期。计量作业还须按原运行号核清最终费用。交回前重新查原领取号，只有同一轮、同一构建且没有待发结论或未决写入，才用 `qa-release:<原运行号>` 调用 `release_execution`。交回失联只查该号，不调用模型或重复建 Bug。
- **续交原驳回。** 仅当 `get_workflow_contract` 声明 `features.recoverRejection`，且原作业已停止、同一执行端仍获验证和报障委托，才可续交已经封存且从未发出的原驳回。工作区实测依据、原任务、交付轮次、构建、租约和唯一待领取的阻塞 Bug 都须相符。使用原操作号调用 `submit_verification`，在 `payload` 同级传 `verificationBlock`（原 Bug 编号）。只接受原驳回，禁止附带新缺陷或改为通过。 使用 TypeScript SDK 时，仅在 `execute` 的 `task.verify` 调用中把 `verificationBlock` 和 `id`、`revision`、`lease` 一起传入第一个参数。暂停期间不再展示续交字段，仍可按原号查回执。
- 受限恢复的 `report_progress` 最终费用和 `release_execution` 交回也带同一 `verificationBlock`。该编号纳入操作摘要并在平台写入时复核。适配器不能自行填写。三种受限操作断线后只查原号，即使暂时没有回执也不重发。旧服务或委托不支持时保留原件，不去掉标记重发。
- **Bug 先复测关闭。** 即使缺陷列表已经没有阻塞项，仍须按原领取号取得 `VERIFICATION_BLOCKED`。平台核对原报障、原交付、独立复测和报障前的输入。原验证端只能核清费用和交回，不能从修复通过推断原任务已通过。读到普通领取回执、过时的输入或额外阻塞时，保留现场，交有权人员核对。
- **验证租约已过期。** 先查未决操作。平台将原验证标为“状态未知”且尚未结束时，`--recover` 返回 `held: true` 和 `next: review-lease`。核对 `operationId`、`reportOperationId` 以及可能存在的 `unsentId`，由有权人员确认原作业已停止或隔离，再接管或交回。等待期间不重启客户端，不按过期租约写入或反复查询计量程序。`settlementPending: true` 表示仍需核清费用。接管或交回记录生效后再执行 `--recover`，常驻端会自行复查。
- **原验证结论留存。** 已封存的 `task.verify` 未提交就被接管或交回、执行权中断时已收到完整结论，或原提交被明确拒绝时，执行端在本机私有作业目录中保留 `<工作区>.unsent-qa.json`（`0600`）。用 `--handoff <工作区>` 查看 `unsentId` 与 `unsentVerification`（`matched`、`missing` 或 `mismatch`）。匹配仅说明原件与本地摘要一致。命令不显示正文，也不会用这份文件恢复提交或传给下一轮。按本机资料留存要求处理该文件。已发出但结果不明的请求必须先查原操作号。
- 受限回执不含可执行上下文，不能凭它补写通过或驳回。已发送的验证先查验证操作号，不符合续交条件的原件留待核对。额外阻塞、修订或构建变化、费用未知、缺少原始记录时保留现场。绕过本机 Worker 单独从 MCP 或 CLI 报障时，须由原执行方核实停止和回执。确认原轮已交回、相关阻塞修复均通过复测后，由原任务合入修复重新交付，再独立验证新构建。
- 代码协助期间关联任务收权时，只有平台按原领取号明确返回 `ASSISTANCE_RESTRICTED`，才能在重启后拒绝本次协助。执行端逐项核对原委托、执行机、工作区、任务、轮次和当前有效租约，确认未启动或已停止、无未决写入且费用已核清，再以当前运行修订调用 `resolve_assistance`，提交 `declined:true`。不会恢复客户端或发出旧答复。拒绝本身失联时只查这笔拒绝的操作号。普通 403、过期和暂停仍保留现场。
- 作业组确认退出后，在本人私有的 `active.json` 中一次封存停机状态、原操作号、待发结果及证据摘要。重启前后均核对原输入，只提交该结果。写入意图落盘时移除待发正文，归档仅保留标识和摘要。旧版独立 `.outcome` 文件仍可查回。已发出但未确认的写入只查 `get_operation_result`，不会换操作号重跑模型。服务停止提示 `next=check-receipts` 时还需核对该端的在途作业和回执。
- `RECOVERY_REQUIRED`、`LOCAL_STATE`、权限失效、过期或进程组未退出时保全工作区。用 `--status` 查看原操作号，核清进程、运行历史和业务结果后，由有权人员接管或交回。拒绝读回或找不到回执均不能推断动作未发生。
- 更换客户端前先核清旧作业。新端凭自己的授权领取，读取当前上下文、交接说明和有权复用的提交，不能复制另一端的令牌、会话或未确认结果。
- 组合候选提交和独立回归会核对原需求、构建、修订和处理结论。组合失败退回时还要核对本次清单、失败类别和责任任务。回执不符时保留原操作号，不会把已退回的组合送入交付队列。
- 原写入待核时优先查回执。计量作业的账目须与项目、主体、执行机、运行号、工作区、任务和轮次一致。除上述租约等待外，平台已结算但本机账目缺失或不符时，`--status` 和 `--handoff` 会提示 `verify-cost`，暂不能导出草稿。未发出的旧答复在归档记录中仅保留摘要和 `unsentId`，查询以当前 `operationId` 为准。

`--status` 中的 `next` 区分等待进程组退出、查询原回执、核验尚未发送的结果、核对尚未启动的领取及保留现场。`--recover` 可在不重启客户端的情况下核对回执与待发结果。需要启动尚未开工的一轮时重新预检。过期领取不再返回租约，只有平台明确记录同一工作区、主体和项目的人工接管或交回，才可结束本地等待。平台暂停、授权失效或核对结果不唯一时保留现场。

托管配置和执行配置按版本保留在不同文件。启动、升级与回退要核对内容摘要，禁止原地换成另一项目或工作区。管理器不可达或登记被替换时停止操作。`--status` 用于核实原作业，`--service status` 用于核实用户服务，两者分开核对。

**离线核对交接。** `--handoff` 需要 `DEVFLOW_AWF_CONFIG`、`DEVFLOW_PROJECT` 和 `DEVFLOW_URL` 与已绑定的平台、项目、仓库、环境及本端一致。省略工作区查看当前作业，传入 `--status` 显示的 `job-<UUID>` 也可以核对本端归档。命令只读原记录和实物，不领取、不转交执行权、不打开预览。输出包含本轮模板、进程组状态、原操作号、证据摘要和可核对的构建信息。`evidence=matched` 表示本地封存一致，`unsealed` 表示缺少原始封存摘要，`missing / mismatch / unconfirmed` 表示仍需核对。`reconciled` 说明有权人员已核清接管或交回，但原回执仍未取回。`unsent` 说明原结果未发出。

正常提交前先核对已封存的 `evidence.json` 和待发结果。断线接续时还会重读本轮输入的 Git 包、候选清单、预览目录及首页，核对原内容、构建与有效期。原始记录或实物不符时保留现场，过期预览只能核对历史文件。预检未通过时常驻端仅对原作业查回执、核费用和补读已登记的外部操作，不启用模型或发送旧交付。

托管端显式设置的 `clientHome` 须为本人私有的独立真实目录。平台令牌、托管登记、源码、作业、产物和共享调度目录均与其分离。`toolPath` 只登记独立的本机工具目录。设置独立登录目录的普通客户端使用作业内的 `HOME` 和缓存，计量客户端使用提供方分配的本轮登录目录。`--service stop` 返回的 `scope=service` 只确认用户服务已停，看到 `next=check-job` 时仍需检查原作业进程组、待核操作与外部回执。

### 多项目共享执行机

每个项目使用独立账号、令牌、源码、作业根目录、产物和预览端口。若要限制同机多个 Worker，在各自配置里显式设置 `capacity`。只有调度目录与 `machine` 相同的进程共享物理槽位。调度目录须预先建立、仅本人可读写且独立于各项目现场。未配置时仅有平台项目上限与本端作业锁。

~~~json
{
  "capacity": {
    "directory": "/srv/awf/slots",
    "machine": "mac-build-1",
    "slots": 3,
    "projectSlots": 1,
    "priority": 2,
    "exclusive": [],
    "resources": [
      {"name": "schema-migration", "mode": "exclusive"},
      {"name": "shared-api", "mode": "coordinated"}
    ]
  }
}
~~~

`slots` 为整机并发上限，`projectSlots` 为项目上限，均为 1～128。执行端别名相同的请求不能同时运行。优先级 0～10，等待每满 30 秒提高一级。只重排等待队列，运行中不会被抢占。`exclusive` 是本机预先保留的独占资源名。`resources` 对应运行已有的资源声明。`parallel` 允许并行，`coordinated` 遇到平台冲突先交回，`exclusive` 须取得同机独占权。资源不满足时不会启动客户端。共享记录只含调度所需的摘要、时刻、槽位和进程标识。跨机调度和费用上限仍由平台判断。

使用 `node connector/worker.ts --capacity` 只读查看容量。沿用 `DEVFLOW_AWF_CONFIG`、`DEVFLOW_URL` 和 `DEVFLOW_PROJECT`。未登记容量时返回 `configured:false`。服务地址（包括部署子路径）和项目号共同确定项目范围。尚未绑定时仅显示整机汇总。其他项目的名称、作业、人员、费用和进程号均不对外显示。

| 范围 | 读数 |
|---|---|
| 整机 | `slots / used / free / waiting` 分别是总槽位、占用、空闲和等待数 |
| 本项目 | `projectSlots / projectUsed / projectFree / projectWaiting` 按项目统计。等待数由 `projectUrgentWaiting`（紧急）和 `projectRegularWaiting`（普通）组成 |
| 本端 | `priority` 是本机基础优先级，`urgent` 表示是否紧急，`effectivePriority` 是当前排序分值。未排队时 `queuedAt` 和 `waitMs` 均为 `null` |

以第一个可领取项为准。现行平台的专用故障端领取故障维护时按紧急处理，周期维护按普通处理。若平台提供布尔字段 `urgent`，则以该字段为准。被拦截的紧急项不会提高其他工作的优先级。紧急项在基础分上加 11 分，两类请求每等满 30 秒均加 1 分。分数相同时先到先取。重复轮询保留首次入队时间。常驻端收到 `CAPACITY_BUSY` 时，已入队请求的 `capacity` 会记录等待原因、优先级、入队时间和已等毫秒数。

`reason` 和 `detail` 说明当前等待原因。`machine` 为整机满载，`project` 为项目配额已满，`exclusive` 为独占资源忙，`worker` 为同名执行端在用，`stopping` 为本端旧作业尚未退出，`queue` 为排队等候。`configuration` 表示上限不一致或同项目旧版槽位尚在使用。升级共享执行机时先等旧版作业退出。`unbound` 表示项目绑定尚未核实。`ready` 只表示此时有可用容量。正式执行时仍须在调度锁内复核动态资源、平台授权及具体工作条件。

启用共享容量后，常驻端只为确有可领取工作的项目排队。无匹配项、失权、暂停、预检失败和停机时撤去自己的等待项，单次命令不留排队记录。资源名称按去除首尾空格、忽略大小写比对。平台 `orderLimits.exclusive` 和本机独占规则共同生效。即使另一端只声明并行使用同名资源，任一方要求独占就不能同时开工。

进程组仍在时保留实际槽位。进程组已退出、原结果尚未核清时，释放物理槽位及项目并发配额，保留原执行端别名和相关资源的约束。`--capacity` 的 `projectReconciling` 显示本项目待核数量，`reason=reconciling` 表示与待核记录冲突。原轮次回执或有权人明确接管、交回并完成必要的费用核对后才能解除。其他执行端仍可处理不冲突的工作。共享调度目录变更前先处理在途记录，切勿通过改名或删记录强行解除。

测试交付和受托发布也遵守已登记的整机槽位和独占规则。外部写入超时或回执不明时，原项目、主体、执行端、集成运行、操作号和请求摘要完全相同的 `query` 或 `read` 能沿用原占用做只读补查。进程退出且登记程序明确回读已发生或未发生，或平台已经给出对应来源回读后，才解除该操作的占用。单独的取消回执不能证明外部动作未发生。释放本机资源不会放行平台下一步。

工作根和产物目录按项目、服务地址、仓库和环境核对。首次登记会同时核对两个目录和各自用途。两个项目争用同一目录时，未获准的一方不会占用自己的另一个空目录。工作根、产物、客户端登录、草稿交接和共享调度目录不能相互嵌套。执行配置、来源导出、签名凭据和转发回执请放在这些目录之外。

旧版有项目绑定但未标明用途时，执行端会参考原作业记录和产物名称，正式使用时补记用途，原标记保留。已有作业或缓存却缺少原绑定时，不要将它当空目录重新登记。遇到 `WORKSPACE_SCOPE` 请保留现场，核对原项目、服务地址和原配置。新项目请另选独立目录。

在共享执行机上使用 `--status`、`--probe` 和 `--recover` 时，请指定原 `DEVFLOW_PROJECT` 与 `DEVFLOW_URL`。省略地址时沿用本机默认服务，包含子路径的地址须与原登记相符。查看待核作业时，执行端不会从作业记录反推当前项目。移除共享槽位配置不会解除原绑定。没有待核作业时，`--recover` 不会占用新目录。

`--check-local` 与 `--check` 都会核对目录归属，不会登记新目录。`--probe` 会创建并保留试运行现场，共享执行机会先按配置登记作业和产物目录。请把托管配置及调度凭据放在客户端登录目录之外，产品和故障分析端也按此规则核对。

使用共享槽位的普通客户端须按项目设置独立的 `CODEX_HOME` 或 `CLAUDE_CONFIG_DIR`，托管端使用 `clientHome`。该目录须为本人私有的真实目录。预检只核对绑定，获权执行时按服务、项目和客户端登记用途。普通开发、产品分析和故障分析分别使用自己的登录目录。作业内的缓存与登录目录分开。计量端在开账前核对专用 `clientRoot`，每轮仍单独登录。查询和结算旧账不会重新登记登录目录。停用单个执行端只撤去对应的等待请求，原作业仍须按原号核清。

导出草稿时，`DEVFLOW_AWF_TRANSFER` 目录按服务、项目、仓库和环境登记。首次向旧目录导出时，已有草稿须有归属一致的清单。混放其他项目或缺清单时保留旧文件，请另选独立目录。交接双方可使用不同客户端。接收端只读该目录，对没有目录标记的旧交接包仍逐项核对原清单与内容摘要。

### 托管仓、CI 与环境凭据

托管仓需在执行机配置内显式设置 `upstream`，并由平台授权同一来源。下例使用保留域名。执行机检查本机 Git 目标分支与批准基线相符。批准来源限定到 HTTPS 源站，包含非默认端口时须明确写出。不能包含用户信息、查询参数或片段。授权过期、来源不符、缺少浏览器或预览过期时停止。

~~~json
{
  "upstream": {
    "project": "替换为项目 UUID",
    "provider": "build-system",
    "target": "main",
    "expiresAt": "2030-01-01T00:00:00Z",
    "previewOrigins": ["https://preview.example.invalid"],
    "artifactFile": "output/application.zip"
  }
}
~~~

`artifactFile` 可选，取本轮作业仓内的构建文件计算 SHA-256，省略时沿用本地候选摘要。集成后可在 `store/candidate-<集成运行 UUID>.json` 核对父需求、基线、提交、构建、清单和产物摘要。独立回归先核对本地候选。服务端提供 `workflow.external` 时，另核对本机允许的预览来源和有效期，`browserTest` 读取 `AWF_PREVIEW_URL` 与 `AWF_PROVIDER_STAMP`。受控浏览器命令自行限制重定向和网络范围，并核对实际版本。提交 `workflow.review` 带回原 `providerStamp`，服务端按最新来源再次核对。

**本地只读来源核对**使用 `node connector/worker.ts --evidence <集成运行 UUID>`。设置 `DEVFLOW_AWF_CONFIG` 与 `DEVFLOW_AWF_EVIDENCE` 两个绝对路径。后者指向独立私有登记文件，含以下字段。

| 字段 | 读取规则 |
|---|---|
| `project`、`provider`、`repository`、`target`、`expiresAt` | 与本机授权、候选和目标分支交叉核对，过期时拒绝读取 |
| `inbox`、`state` | 两个独立绝对目录。上游导出的 `inbox/<集成运行 UUID>.json` 供只读核对，`state` 为本人私有目录，持久保留已核对的观察及去重记录 |
| `environments` | 每项含 `name` 和获准的 HTTPS `origins` 数组。生产与测试环境分别登记 |
| `topics`、`publicKey` | 获准的事件种类与本地导出方的 Ed25519 PEM 公钥。这里只验证离线导出，不持有来源签名私钥或平台写入密钥 |

输入文件是 `{event,signature}` 对象数组。`signature` 为导出方对 `JSON.stringify(ordered(event))` 的 UTF-8 字节做 Ed25519 签名后得到的 Base64。`ordered` 和正式字段见 [provider.ts](../server/automation/provider.ts)。仅在校验通过的项目、仓库、运行和清单下保留证据。同一事件号换内容会被拒绝，晚到的旧观察无法覆盖新结果。输出中的 `events` 只含正式事件，保留失败和未确认的事实。使用主线授权的 `workflow(config).submitEvidence(event,key)` 提交时仍要逐次校验身份和服务端登记。读取命令本身不提交。

- `pr`、`review`、`build` 核对分支、提交、非作者评审、阻塞意见、必需检查与产物。`deployment` 核对环境、运行版本、健康和预览期限。`recovery` 核对原操作号、外部引用、结果、回退构建、备份、兼容性和探针。
- 离线导出可以额外携带仅用于本地对账的 `intent`，字段见 [observations.ts](awf/observations.ts)。在上游执行前记录原操作号、动作、载荷摘要、有效期和重复保护能力。结果为 `confirmed` 时沿用，`absent` 仍需重新授权，`unknown` 保持冻结。`intent` 不发送到平台。
- `monitor` 按同一候选、环境、部署、通道及问题键归并。保留 `open`、`recovered` 和 `false_alarm` 的原始顺序，缺少通过的探针时不能认定恢复或误报。跨版本修复后可在 `signal="recovered"` 且 `probe="passed"` 的事件中附可选 `recoveryOf:{id,eventId}` 指向原维护项及最新告警事件号，由平台核对已登记上线的新修复候选与关联 Bug 复测记录，执行端完整保留该字段而不代行授权。
- 已收妥的观察用于判断迟到的旧告警。未核实的原请求先核对，不跳过。部署更换、回退或运行检查失败后，旧恢复信号不能结案。恢复原部署的健康状态后，应再次提交该故障的有效恢复或误报依据。普通健康刷新不替代业务探针。

本机核对不能代替真实客户端联验、上游仓库和流水线回读、独立审批或产品签收。证据读取不会发起外部动作。测试交付与受托发布分开登记，默认关闭。实际客户端、供应商程序、执行身份和可用环境各自需要现场核实。

**测试环境的清理结果。** 在离线来源 `topics` 中同时允许 `deployment` 和 `cleanup`，另在需转发该结果的 `DEVFLOW_AWF_RELAY` 及平台来源登记中显式允许 `cleanup`。它只记录已经观察到的事实。没有自动删除环境、清空产物或重建部署的执行命令。

清理事件沿用 [providerEvent](../server/automation/provider.ts) 的公共字段，附 `kind="cleanup"`、`environment`、`deployment`、`operationId`、`outcome` 和脱敏依据 `evidence`。核对本项目获准的**测试环境**、原集成运行号、基线、提交、清单、产物摘要及原测试部署的部署号和操作号。原签名部署必须已经归档或同批提供，不能用同一域名、生产部署或其他操作代替。

- `--evidence` 的 `cleanup` 按观察时间列出结果。`retained` 表示保留，`failed` 表示清理失败，二者都不延长预览有效期。`removed` 表示原预览已移除，后续保留或失败记录不能使其重新可用。其他部署和已取得的生产运行依据分别核对。
- 重复的同号同内容事件只计一次。同一部署和原操作的矛盾时间或同号异内容会被拒绝。导出顺序颠倒时先核对原部署，按来源时间转发各次清理。离线档案保留全部已核实观察。较新的清理已经收到平台回执后才到的旧记录保留在本机，转发结果以 `superseded` 列出旧事件号。
- 命令行结果只在顶层 `preview` 提供仍可核对的测试链接，`events` 中的部署行省略原始 URL。原文只留在私有档案和独立签名转发路径。实际打开托管预览前，执行端还会在本机检查通过后向平台复核本轮上下文、地址、有效期和 `stamp`。清理、换包、过期或失权时停止。
- `localArtifact=verified` 说明本地实物已按候选摘要核对。`unavailable` 表示原文件缺失或不符，不能拿它继续交付。历史签名和上游异常仍可查回。

### 基线变化与来源退回

`profile.base` 固定初始基线。可在 `upstream.approvedBases` 明确追加最多 32 个获批的完整 Git 提交号。目标分支前移时，来源先按原候选回传带新 `base` 的真实 PR 观察。只有服务端登记、本机批准清单和本机目标分支都符合新基线，重新领取后才会按新组合构建。客户端版本或基线变化时，常驻端更新实例，沿用同一执行端的消费游标。若需修改配置文件，更新登记后重启，保留旧基线用于查回及合并旧交付。

重建在新隔离仓进行，继承的提交必须与新基线有已批准的共同来源。新候选使用新的集成运行号、清单、构建及验证。旧候选留存用于追溯。上游操作未核清时先按原号补查，不得复制批准、沿用旧检查或给同一动作换号。

保留原项目、仓库和旧基线的读取权限后，可用 `--delivery read pr <原集成运行号>` 补查原 PR 或 MR。内置 GitHub、GitLab 适配器核对原操作标记、仓库、分支和请求编号。发现目标基线或来源提交变动时，只返回一条带实际 `base`、`code` 和原 `operationId` 的 `pr` 观察，结果为 `unknown`。独立来源仍须核实并签名回传。只有原提交、作者、目标和产物未变且新基线已获批准时，平台才可安排重建。换了来源提交须另行核对。旧候选被替换后，已确认的原 PR 编号只用于结束该操作的补查。

有预留时，受信来源的 `pr`、`build` 和测试 `deployment` 应携带当前动作的原 `operationId`。无法直接携带的来源另行独立核对，提交同号 `recovery`，在真实结果已确认时使用 `outcome=confirmed`。缺失或不匹配时保留待核，不能用一次成功的本机退出或同名构建替代。

平台可在 `intents[].externalId` 返回原先确认的 PR 或测试部署编号。即使最新来源省略了操作号，执行端仍核对该编号、最新来源编号和同号恢复回执中的 `externalId`。旧服务未提供原编号时，仍核对能取得的来源和回执。CI 允许同一操作有多次流水线运行，按操作号核对。编号或操作号冲突时暂停后续交付，仍可用 `query` 按原号补查。

`review` 的 `verdict=changes` 或 `build` 的 `status=failed` 可以同时带 `returnTo` 与 `evidence`。前者是本轮 `sources` 中的子任务编号，后者是能定位问题的简短、脱敏原始依据。无法定位时只报负面结论。平台核对来源、提交、批准和原操作后才决定是否退回。研发端从 `workflow.rejection` 读取退回原因，修复后重做受影响的复验和组合检查。

### 默认关闭的 PR、构建和测试部署

要让集成端执行外部交付，须同时启用本机登记、平台项目委托和服务端来源登记。缺一项就不能启动交付程序。协议没有合并、生产部署、发布或回退命令。本机程序本身应由管理员审核，使用只覆盖指定仓库、流水线和测试环境的独立账号。不要把模型客户端、shell 或待交付仓库中的程序用作交付入口。

1. 在上文 `upstream` 的同一项目、提供方、仓库和测试环境完成登记。平台给执行端授予当前项目的 `plan` 权限，服务端 `DEVFLOW_SOURCE_CONFIG` 的 `delivery` 条目另行限定 `agentId`、`environment`、`actions` 及 `expiresAt`。部署观察另需登记 `previewOrigins`。签名来源和动作执行端可以分开。
2. 在执行机设置 `DEVFLOW_AWF_DELIVERY` 为私有登记文件的绝对路径。托管模式改在 Worker 的服务登记里指定 `delivery` 路径。文件须由本人保管，放在源码、作业目录与产物目录之外。`program` 使用已安装程序的真实绝对路径，`sha256` 为程序文件实际摘要。程序只接受固定协议，不接收调用方传入的命令行参数。
3. 每次只指定集成运行号和动作。`get_delivery_candidate` 按当前授权回读候选、可执行步骤、原操作摘要和已验源的事实。执行端重新核对本地提交包、产物、清单、分支及版本，先持久保存意图，再用同一操作号调用 `reserve_delivery_action`。预留成功还须复查当前资格。其他机器已有预留、服务不可用、审批缺失或结果未知时不能另开动作。

~~~json
{
  "enabled": true,
  "automatic": false,
  "project": "替换为项目 UUID",
  "agentId": "替换为已登记执行端 UUID",
  "provider": "build-system",
  "repository": "default",
  "environment": "local",
  "target": "main",
  "expiresAt": "2030-01-01T00:00:00Z",
  "program": "/srv/awf/bin/approved-delivery",
  "sha256": "替换为程序的 64 位小写 SHA-256",
  "identityFile": "/srv/awf/private/delivery.identity",
  "steps": [
    {"action": "pr", "idempotent": true, "attempts": 2},
    {"action": "build", "idempotent": true, "attempts": 2, "cancellable": true},
    {"action": "deployment", "idempotent": false, "attempts": 1}
  ]
}
~~~

`identityFile` 可选，私有文件只以文件描述符 3 传入登记程序。`timeoutMs` 默认 60000，允许 1000～300000。`attempts` 是包括首次执行的总次数，默认 1，最多 5。仅在上游真实支持原号幂等时填 `idempotent:true`。`cancellable` 默认关闭。`automatic` 默认关闭。显式开启后，负责集成的常驻端才会从已确认的 `submit_candidate` 回执接续，单次模式不发起额外交付。`intervalSeconds` 默认 60，范围 15～1800。轮流处理不同候选，审查、CI 和环境事实未齐时按原号只读补查，结果不变则退避。等待中不调用模型。

入口为 `node connector/worker.ts --delivery <动作> <pr|build|deployment> <集成运行 UUID>`。一笔交付只处理一个阶段。PR、CI、测试部署分别保留独立的操作号，不能跨阶段复用。

常驻端以平台核实的 `facts`、`intents` 和 `state` 决定下一步。只有 `active` 可在 `allowedActions` 内预留新动作。`waiting`（含测试部署已完成但尚未产品签收的等待窗口）按原登记与原操作号继续低频只读补查，用于及时发现预览过期或状态变化，不发起新动作。`retired` 和 `complete` 只核对未决的原操作，核清后移出本机跟踪队列，原意图与回执保留。轮流查询缺少的审查、CI 与部署结果。平台事实未变化时延长查询间隔，最长为 15 分钟与原间隔中较长者。切换动作和重启均保留退避记录。

`get_delivery_candidate` 返回 `intents[].identityConflict:true` 时，同一操作曾关联不同的 PR 或测试部署编号。即使最新编号已变回原值，执行端仍按 `unknown` 处理，返回 `DELIVERY_BLOCKED` 和原 `operationId`。请按原号核对平台历史记录，保留本机意图与回执。该候选暂停执行、重试、取消和自动接续，其他无冲突步骤仍可单独按原号只读查询。旧平台省略该字段时沿用原核对规则。同一 CI 请求产生多条流水线不构成编号冲突。

跨机跟踪使用 `node connector/worker.ts --delivery <watch|follow|unfollow> <集成运行 UUID>`。登记本身不会发起交付。`watch` 只能跟踪本人在平台已有的原操作，可在没有提交包的替补机使用。`follow` 要复核本机完整候选，允许此后在另行获权的步骤接续。两者均需 `automatic:true` 和有 `plan` 职责的常驻端。`unfollow` 只停止本机跟踪，不能取消外部作业。切换登记时不复制令牌、登录目录或签名密钥。多机同时预留时，只有取得平台同号确认并再次核权的机器可以启动。落选机器保全未启动的意图，可按平台保留的原号只读查回。

| 动作 | 生效条件和中断处理 |
|---|---|
| `execute` | 可以新发起的步骤须同时在本机登记和平台 `allowedActions` 内。已有本地记录时只回已有结果或查原号。CI 以前置 PR 为准，测试部署还要求当前提交的非作者批准、没有阻塞意见及全部必需检查通过 |
| `query` | 按原号查询是否已经发生和对应的外部编号。程序超时、丢失响应、结果不完整或中途重启先查此项 |
| `read` | 补读同一外部作业的最新检查、审查或环境观察，不创建动作 |
| `retry` | 原登记程序最近一次 `query` 明确返回本次执行的 `absent`，核对时间晚于本次发起及此前的未发生证明、提供方原先和当前均登记幂等、仍在次数上限内时，复核最新授权并沿用原操作号和原载荷。失联、未知、已取消及只读接棒均不得重试 |
| `cancel` | 平台仍允许该步骤，原程序明确支持取消且已知外部编号时才发送。请求只发一次，后续查原号。停止本地进程不代表远端作业已取消 |
| `handover` | 同一主体在其他机器可用平台保留的原操作摘要只读补查。当前平台只返回本人的预留。另一个主体即使登记了本机 `takeoverFrom`，在平台未返回对应原号和摘要时也不能接手原操作。获批后仍可单独接续其他步骤 |

**登记程序协议**见 [delivery-program.ts](awf/delivery-program.ts) 和 [delivery-target.ts](awf/delivery-target.ts)。stdin 和 stdout 各传一个 UTF-8 JSON 对象，程序须正常退出。stdout 最多 512 KiB。执行时接收 `protocol="awf-delivery/1"`、`mode`、`operationId`、`requestDigest`、`request` 和已知的 `externalId`。首次及合格重试的 `mode` 均为 `execute`。其余只使用 `query`、`read` 或 `cancel`。`request` 包含原项目和父需求、集成运行、仓库和环境、提供方、动作、基线、提交、构建和摘要。只有执行时才下发本机封存的文件位置、子项来源及前置事实引用。`requestDigest` 始终对应原始写入意图。

回传 `protocol`、`operationId`、`requestDigest`、`at`、`outcome`、`events`、`proof` 和已知的 `externalId`。`at` 使用带时区的 ISO 时间。`proof` 为原始响应的 64 位小写 SHA-256。`events` 为按 [providerEvent](../server/automation/provider.ts) 校验的事实数组。`confirmed` 要给出真实外部编号和关联阶段事件。`absent` 须有明确未发生的上游依据且无外部编号或事件。无法判定用 `unknown`。只有取消已确认才返回 `cancelled`。`store/.awf-deliveries/<运行号>/` 内保留每步原意图与按摘要存储的回执。重复回查不得替换原操作的候选或外部编号。

判断 `absent` 时，原执行端须确认上游观察时间严格晚于本次发起，平台须确认签名观察时间严格晚于原预留。同刻、较早或无法判定先后的结果都保留待核。早于或等于预留时间的旧证明不能解除等待。升级后沿用原号补查，平台保留历史事件并引用新的有效证明。已知作业、已发生结果或外部编号冲突不能凭一次未发生回执解除。 `get_delivery_candidate.intents[]` 仅为当前受托主体的操作返回平台原预留时间 `reservedAt`。换机后按相同时间界限检查。旧平台未返回或无法核实该时间时，保留原操作号继续核对，不能用接棒时间代替。

断线补查先按原号读取预留，排队结束后再次核对当前委托、原候选和请求摘要。除上述内置 PR 只读查询返回的变更记录外，每条观察都要对应原基线、提交、清单和产物摘要。未变更的 PR 可同时返回该 PR 的审查。若回执夹带其他候选或动作的观察，原文留在本机待核，不能更新已确认的作业编号。实际运行代码或构建不符的部署仍应如实报告。

升级前留下的未发生回执，或由其他版本的自有程序查得的结果，须用原登记程序重新 `query`，才能申请 `retry`。执行端会核对原始回执，即使断线时作业编号尚未写入状态文件，已知作业也不能重发。预留成功后会再次核对本机登记、候选清单、提交包和实际产物。材料变动时保留原号待核。

### GitHub 与 GitLab 适配

使用 [hosted.ts](awf/hosted.ts) 时，`program` 指向该文件的真实绝对路径，`sha256` 固定其实际文件摘要。测试交付只允许 `attempts:1`、`idempotent:false`。独立发布端使用另一份登记和凭据。适配器默认不运行，登记程序由本机 Node 启动。 升级程序后重新核对并更新登记摘要。GitHub 和 GitLab 按同一源分支查找已有请求，若目标发生变化，先核对原请求。建分支前复查远端源和目标，预留构建及测试部署前核对固定流水线提交。提供方仍须在实际写入时执行各自的分支保护。

`identityFile` 为本人私有的 JSON 文件，通过文件描述符 3 读取。各字段取自本次接入方的真实登记。

| 字段 | 限制 |
|---|---|
| `enabled`、`kind`、`expiresAt`、`actions` | 明确启用且在有效期内。`test` 只含 `pr / build / deployment`，`rollout` 只含 `merge / release / rollback`。动作逐项与外层登记核对 |
| `project`、`provider`、`repository`、`target`、`environment` | 与对应平台、执行端登记一致，`repository` 是别名，`target` 为目标分支 |
| `service`、`origin`、`repo`、`token` | `github` 或 `gitlab`，HTTPS 站点源、完整仓库路径和独立最小授权。GitHub 公共站使用 `https://github.com`，企业站使用站点源。GitLab 支持组及子组路径。令牌只在执行机保管 |
| `publishBranch`、`requiredChecks` | 默认不写分支。显式允许后，PR 步骤才能把已核验的封存包发布到尚不存在的 `awf/<集成运行 UUID>`，同名分支须已指向相同提交。`requiredChecks` 可补充本机要求的检查项 |
| `pipelineRef`、`pipelineCode`、`workflow` | 流水线使用受保护的独立分支和已批准的固定提交。GitHub 另填工作流文件名。流水线应在动作前核对自身版本、原操作号、请求摘要、候选、批准及有效期 |
| `resultsOrigin`、`previewOrigins` | 前者是提供流水线结果的独立 HTTPS 源，后者为允许回读的环境源站列表。不会把仓库令牌转交给结果服务 |

PR 与 MR 使用 `awf-<操作号> <请求摘要>` 作正文。创建前检查候选头和目标分支，读取时核对作者、提交、审批和未解决讨论。流水线须使 GitHub 的运行标题或 GitLab 的流水线名称精确等于 `awf-<操作号>`。适配器用 GitHub `workflow_dispatch` 或 GitLab 项目流水线 API 传送 `awf_operation / awf_run / awf_action / awf_request / awf_code / awf_manifest / awf_digest / awf_build / awf_environment / awf_release`。最后一项为 JSON 字符串，含基线、目标和适用的发布批准、PR、备份及回退版本。任务文本不能指定仓库、流水线或程序。

提供方在 `resultsOrigin/awf/<操作号>.json` 返回 `operationId / requestDigest / pipelineId / action / events`，正式操作另含 `approvalId`，编号用字符串。`events` 包含这一动作的原始 [providerEvent](../server/automation/provider.ts)，正式操作可另含一项恢复依据。构建事件以实际流水线编号为 `pipeline`，通过项须能唯一对应成功的作业。查不到、存在多个同号结果、分页超限、版本不符或回读不完整时保持未确认。合入、正式部署和回退只通过单独获批的流水线动作。上游工作流、结果服务和独立签名导出须由接入方配置，单凭适配程序退出或本机回执不能放行。

GitHub 重跑工作流时，结果报告同时返回字符串 `runAttempt`，与当前运行的 `run_attempt` 一致。流水线编号和实际部署编号分开保存。只有流水线编号时沿原号补查，读取报告前后再次核对轮次。若编号未变但轮次已变，本次返回 `unknown`，不提交旧报告。受托执行程序将站点、仓库和流水线配置与原请求绑定，配置变化时先核对原作业。

内置适配器在预留构建或测试部署前只读检查目标分支、提交和实际审查，发起时再次核对。尚无首次批准时可按平台规则先跑 CI。原有非作者批准全部失效、存在阻塞意见或分支变化时，停止新动作。常驻端按原号轮流补查获准的 PR 和构建。内部只读检查不需要给自有适配程序新增命令。

测试部署还会逐项复核仓库和当前审查要求的 CI 作业。每个名称须唯一对应一项成功的作业，结束时间须与签名记录相符。GitHub 按流水线轮次查询，GitLab 按原流水线核对。断线后先查预留的原操作号，原回执与后续合并请求或部署编号冲突时保留两份证据，停止后续写入。

MCP、CLI 和 HTTP 客户端在预留交付或发布动作失联后只查原操作号。暂时查无回执、身份失效、审批暂停或重启均不能证明原预留未发生。只有本机确认请求尚未发出，或本次首次预留明确收到同号 409 `AUTOMATION_CONFLICT` 且此前无未决请求时，执行端才把未预留的意图归档，再按当前条件重新判断。已有预留或结果不明时保留原件，禁止改号重发。

### 独立来源怎样回传

交付程序的 stdout、模型输出和作业日志只作为本地对账线索。**只有平台已核实的来源事实才能解锁下一步。** 独立来源程序按原编号从托管仓库、CI 或环境取得原始观察，经项目与候选核对后可直接使用主线 [SDK](sdk.ts) 的 `workflow(config).submitEvidence(event,key)`。`config` 使用登记来源自己的项目地址、项目号和 Agent 凭据，`key` 使用服务端为该来源配置的签名密钥。不要把这些凭据交给模型、Worker 适配器或项目脚本。回执未知时核对同一 `eventId` 和内容。

也可以在受信来源进程使用离线签名导出。先按上文 `--evidence` 核对来源及 `authorityDigest`。另设 `DEVFLOW_AWF_RELAY` 指向本机私有转发配置，仅在获准后单独运行 `node connector/worker.ts --relay-evidence <集成运行 UUID>`。该入口会向明确配置的平台提交事实。常驻 Worker 不会自动执行此命令。

| 转发配置字段 | 含义 |
|---|---|
| `enabled`、`url`、`project`、`agentId`、`provider`、`repository`、`expiresAt` | 须显式启用，绑定平台地址、项目、来源主体、提供方、仓库和时限 |
| `authorityDigest`、`topics` | 固定上文来源登记的摘要及允许转发的正式事件种类。更换公钥或登记内容时重新核准 |
| `tokenFile`、`keyFile` | 两份独立私有文件的真实绝对路径，只供来源进程使用。与项目、导出目录和去重目录分开 |
| `automatic`、`intervalSeconds` | 常驻转发默认关闭。手动启用后以 15～1800 秒间隔核对指定运行号，默认 60 秒 |
| `discoverFrom` | 自动发现本机后续候选的起始时间，带时区的 ISO 时间。省略时只能显式指定运行号 |

若要在 PM 离席后持续接收后续交付，来源管理员可同时设置 `automatic:true` 和 `discoverFrom`，独立运行 `node connector/worker.ts --relay-evidence daemon`。它只从原登记的本机交付目录发现起始时间以后的候选，并核对项目、仓库、环境、分支、候选清单和签名。未登记的导出不会自动接入。单个文件异常按运行号退避，身份或转发授权变化则停止。每次提交沿用原事件号和签名回执。

转发前再次核验导出方的 Ed25519 签名、登记有效期、主体和事件范围。只有通过核验的正式事件才交给 SDK，SDK 使用服务端登记对应的密钥进行请求签名。转发记录按原事件和内容摘要去重。原始观察已经失配时，即使登记程序成功退出也不能当作检查通过。

如需自动补传，独立来源进程在 `automatic:true` 下运行 `node connector/worker.ts --relay-evidence daemon <集成运行 UUID>`。只跟踪该运行的签名文件，文件变化即在下轮重新验源，未变时也会定期复核。转发意图先落盘，断线优先按同一事件号和原签名内容核对回执。合并请求、审查、构建、部署和预览续期按来源时间保留实际变化，连续相同的观察去重。离线期间先批准、再撤回、又复审时，撤回依据也会保留。已确认较新记录时保留迟到的旧观察。停掉转发进程不影响原记账和审批。更换登记需重启。普通 Worker、产品端和发布端不能用自己的输出替代签名。

### 监控故障的只读维护端

正式事件 `kind="monitor"` 可用 `channel` 区分监控 `monitor`、用户反馈 `feedback` 和外部工单 `ticket`。同一问题键按通道分别归并，`signals[]` 只在原事件提供通道时输出该字段。旧事件省略时按监控处理。跨版本恢复必须沿用原 `channel` 与 `key`。

**跨版本恢复（AWF-26）。** 原维护项须已关联到独立修复需求上的 Bug，可由有权真人关联，也可由平台按事先批准的修复规则关联。该轮修复独立复测通过、新版本已登记上线且实际运行正常后，获准的来源在**新候选**的签名导出中回传一条 `monitor`。下面只列该事件的关联字段，替换为实际编号，并按上文补齐通用字段和监控信息。

~~~json
{
  "kind": "monitor", "signal": "recovered", "probe": "passed",
  "key": "checkout-health", "eventId": "probe-new-17",
  "recoveryOf": {"id": "MT-42", "eventId": "alert-original-16"}
}
~~~

`recoveryOf.id` 是原维护项编号，内层 `eventId` 取该项最近一次 `open` 告警号。外层使用新探针的唯一事件号、实际观察时间和依据。沿用原项目、提供方、仓库、生产环境和问题键。外层 `workId / runId / base / code / manifest / digest / deployment / runningBuild` 均取新修复候选和实际部署。用新集成运行号执行 `--evidence`，`signals[].disposition=verify-origin` 表示仍需平台核对原项。获准后才用同一运行号执行 `--relay-evidence`。独立来源登记与转发登记都要开放 `monitor`，来源主体须有新候选和原维护项范围内的 `maintain` 权限。签名与原号重放均包含完整的 `recoveryOf`。

新告警覆盖了原事件号、探针未通过、修复轮次与上线清单不一致、部署已回退或权限失效时保留原故障。恢复探针不授予修复、发布或关单权。平台核实后，维护端再按原维护项的仓库和基线领取，核对 `resolution.fixed` 并回交证据。原版本的普通恢复或误报省略 `recoveryOf`。

经授权的来源先用 `monitor` 关联已发布的版本和真实部署。选择单独的维护端，`DEVFLOW_ACTIONS` 仅设 `maintain`，`DEVFLOW_AWF_CONFIG` 指向独立配置。`profile.repository`、`profile.environment` 和 `profile.base` 要与实际发布登记相符。`source` 提供批准的本地 Git 镜像，须包含原基线和已发布提交。`root` 与 `store` 为本维护端单独准备。以下字段均需按实际登记替换。

~~~json
{
  "source": "/srv/awf/incident/mirror",
  "root": "/srv/awf/incident/jobs",
  "store": "/srv/awf/incident/store",
  "profile": {
    "worker": "incident-reader-1", "repository": "default", "environment": "production",
    "base": "替换为批准的基线提交", "ends": ["Web", "API"], "browser": false, "steps": ["maintain"]
  },
  "incident": {
    "enabled": true, "project": "替换为项目 UUID", "agentId": "替换为维护端 UUID",
    "expiresAt": "2030-01-01T00:00:00Z"
  }
}
~~~

该配置默认只运行内置 `incident-reader`。不填 `client`、`test`、`prepare`、`build`、`browserTest`、`probe` 或 `upstream`。不传发布、部署、远程运维凭据。默认只核对平台已验源的故障、发布、部署、构建、提交和本机 Git 差异，不启动模型、检出业务代码、运行项目脚本或访问线上环境。

需要外部客户端辅助分析时，在 `incident` 内单独填写 `analysis:{file,sha256}`，指向下文 `purpose=incident` 的独立私有登记和文件摘要。仅首次调查会调用客户端，输入为本项标题、说明、原发布提交、告警信息、变更计数和最多 64 个筛选后的文件名。用 `evidence` 和 `next` 交回调查依据和下一步。恢复阶段不调用模型，故障分析端不能修复、签收或发布。该分析适配不支持费用上限。

只有本轮资料能明确归因到具体代码缺陷时，获准的外部分析端才可在 `maintenance.investigate` 另附 `repairBasis`（1～4000 字），说明触发条件、异常现象、代码缺陷和可核实的依据，提请平台按当前授权核对是否转 Bug。仅核对版本、看到文件名、重复告警、环境异常或原因未明时省略。未启用分析时只回交调查结果。执行端不会从调查摘要自动填写归因，也不会把提请当作修复或关单许可。

`maintenance.investigate` 的新回执带 `investigationDigest`。按协议去除两端空白后，对 `JSON.stringify([evidence,next,repairBasis??null])` 的 UTF-8 字节计算 SHA-256，以小写十六进制核对。周期维护还核对原 `ruleId` 和 `occurrence`。旧回执未提供摘要时沿用原操作号和任务核查。完成维护的返回和原号查询只含任务、修订、状态、本次完成依据与适用的周期检查结果，不附带告警历史和关联修复详情。

执行端按 `workflow.incident.eventId` 和 `evidence` 核对最近一次告警，`openedAt` 记录首发时间，`observed` 记录最近一次告警或恢复的时间。故障分析客户端提请转修复时须把本次 `observation` 的编号和原文作为 `repairSource` 一并返回。执行端只在本机比对，平台仍收原调查字段。编号或原文不符、只回传文件名或下一步建议时，仅保存调查与建议。旧记录仅在单次告警时可从原描述核对证据。多次告警缺少最近一次的原文时不能自动归因。重启后分别复核告警、恢复探针及相应摘要，未决操作仍按原号查回。

要按规则转 Bug，须在问题发生前批准原发布、通道、问题键、指定维护端和目标修复需求的对应关系。平台会重查该端的 `maintain` 与 `report` 权限、规则有效期、目标版本及验收条款。没有匹配的授权时仍可按原维护权限调查，调查记录不触发自动建单。

`ends` 须覆盖原需求的涉及端。首次领取后，`investigate_maintenance` 通过 `maintenance.investigate` 将核实的版本差异、告警次数和下一步写回原维护项，等待期间释放槽位。重复告警仍由平台归并。仅在领取时 `workflow.incident.resolution` 含有已验签的 `recovered` 或 `false_alarm` 及依据，才可通过 `complete_maintenance` 提交核对结果。初次读取和中断接续按同一规则核对原告警、部署、探针时间及已有的独立复测结果。过期探针或仍指向故障构建的修复依据不能用于关闭。跨版本恢复探针若带出 `resolution.fixed`，执行端按原样核对并随证据留存，不放宽授权校验。平台在领取和结案前再次核对运行版本。来源未恢复、版本不符或上下文已变更时不能确认关闭。无 `profile` 的普通维护与周期维护仍用原流程。

若故障调查或恢复核对已完成，但尚未提交就中断，接续时会重读本机镜像，核对发布提交与原基线的关系、提交数和变更文件清单摘要。故障说明、上次调查时间和本轮提请转 Bug 的依据也要相符。遇到历史不全或内容不符时保留原作业，由有权人员核对。已发出的操作仍按原号查回，不重复调用分析端。

若提交调查或完成维护的最后一步明确收到 `HTTP 409 STALE_CONTEXT`，只读故障端须先确认进程组已退出、无未决写入和未清费用，再用原租约读取一次当前观察。仅当原项目、主体、部署、授权和任务修订都一致，且有更新的告警或恢复探针时，才交回这一轮，由平台重新排队。原结论不会再次提交。`--handoff` 中的 `rejectedIncidentId` 是被拒绝的操作号，交回另用新号。失权、修订变化、补读失败或无法证实是观察更新导致的冲突时，保留现场待核对。写入超时只查原操作号。

### 周期维护专用执行端

断线后恢复交付时，执行端会重读获准基线的文件，重新核对检查程序、输入文件摘要和首次检查结论。涉及修复时还要核对本期允许修改的文件、修复包以及同一构建的独立回归依据。任何一项不符都保留原工作区，不能据此关闭维护项。

平台在启用的周期规则到期后供给工作。规则需明确版本、涉及端、检查范围、停止条件，以及 `routine` 的 `repository / environment / base / repair / agentId`。只有本期获权的维护主体才能领取。停用规则、超出到期范围、项目暂停或上期未核清时不能开新一期。未启用专用路径的旧规则保留原处理方式。周期和故障两种维护都只接受与本轮绑定的模板 v1 或 v2，在 `job.json` 和 `evidence.json` 中保留版本。切换模板不追改在途作业。

在本机另设 `DEVFLOW_AWF_CONFIG`，沿用 `DEVFLOW_URL`、`DEVFLOW_PROJECT` 和独立维护端的 `DEVFLOW_TOKEN`。职责仅设 `DEVFLOW_ACTIONS=maintain`。以下是只读配置，各项均按实际批准填写。配置与登记程序均为本人私有文件，使用真实绝对路径，权限 `0600`，放在镜像、作业、产物和容量目录之外。预检只读本机基线与程序。`--check` 另按当前委托核对到期工作。确认后由常驻 Worker 或 `--once` 通过原队列取活。

~~~json
{
  "source": "/srv/awf/routine/mirror",
  "root": "/srv/awf/routine/jobs",
  "store": "/srv/awf/routine/objects",
  "profile": {
    "worker": "routine-web-1", "repository": "default", "environment": "local",
    "base": "替换为批准的完整提交号", "ends": ["Web"], "browser": false, "steps": ["maintain"]
  },
  "routine": {
    "enabled": true, "url": "https://platform.example.invalid/skylark",
    "project": "替换为项目 UUID", "agentId": "替换为独立维护端 UUID", "expiresAt": "2030-01-01T00:00:00Z",
    "ruleId": "MR-1", "version": "1.0", "end": "Web",
    "check": {"program": "/srv/awf/private/check.json", "sha256": "替换为原文件的 64 位小写 SHA-256"}
  }
}
~~~

Worker 生成 `client="routine-worker"` 及 `profile.routine={ruleId,repair}`。程序、路径和身份材料不放进 `profile`。不填写模型客户端、命令数组、计量、托管仓、浏览器、发布或部署登记。`incident` 另设执行端。仅有平台许可时本机仍可只检查。本机申报修复而平台未批准时，平台拒绝领取。

**检查程序**使用 `awf-routine/1` 声明式 JSON。执行端固定使用内置的离线解释器，逐次验证程序摘要和适用范围。禁止从任务内容指定命令、URL、路径或程序。下例检查原文案文件的格式。

~~~json
{
  "protocol": "awf-routine/1",
  "scope": {"ruleId": "MR-1", "version": "1.0", "end": "Web", "base": "替换为批准的完整提交号"},
  "checks": [
    {"file": "locales/zh.json", "test": "json"},
    {"file": "locales/zh.json", "test": "final-newline"}
  ]
}
~~~

- `checks` 最多 128 项。可用 `nonempty`、`json`、`lf`、`final-newline`、`trim-lines`，或附 `value` 的 `sha256`、`contains`、`excludes`。只读固定基线的普通 UTF-8 文件。每份最多 128,000 字节，合并检查不超过 32 个文件。不检出业务工作树，不读链接、敏感配置或运行仓库脚本。
- 批准有限修复时，在 `routine` 下增加 `repair`，可另加 `regression`。二者都与 `check` 一样用 `{program,sha256}` 登记不同的私有文件。额外回归程序沿用检查格式。修复程序沿用 `protocol` 与 `scope`，以 `changes` 代替 `checks`。每行含 `file`、原文 SHA-256 `before`、批准的新全文 `text` 和新文 SHA-256 `after`。最多 16 行，只允许本次检查失败、已登记且内容精确吻合的非可执行文本。不能新建、删除、改名或扩大范围。
- 初查通过只写 `maintenance.complete` 的 `routine.ruleId / occurrence / check / checkEvidence`。只有初查失败、两侧均批准且通过实时执行权复核才创建本机隔离候选。修复前在原工作区保留意图。独立 Git 副本从候选包确认父提交、变更和内容。新的检查进程重跑全部原检查及额外回归。通过后附 `repair` 和 `regression`，二者必须指向同一完整 `code` 和同一 `build`，后者是实际候选包 SHA-256。回归另带 `pass:true`。`store/routine-<build>.bundle` 依赖原基线，不能据此认定已合入或发布。
- 只读检查发现问题、涉及代码、接口、迁移、超出授权或回归仍失败时，以 `maintenance.investigate` 交回证据和下一步，保留原期等待人工核对。异常、失权、输入或结果不明时停止并保全现场。缺少授权不能启动远程动作或写入原仓库。
- 文本扩展名不代表可修复。构建清单、依赖列表、运行配置和接口定义（如 `CMakeLists.txt`、`requirements.txt`、`application-prod.properties`、`content/apiSpec.json`）仅可建议。路径为中文、繁体或中英文混排时也要核对，例如 `接口定义.md`、`資料庫遷移.txt`、`content/订单API定义.json`。替换范围与本期失败项不一致时，整批停在建议，执行端不会为额外的替换项读取文件或生成候选。

### 独立产品端与只读分析

设置产品主体自己的 `DEVFLOW_URL / DEVFLOW_PROJECT / DEVFLOW_TOKEN`，`DEVFLOW_AWF_PRODUCT` 指向本人私有的产品登记 JSON。`node connector/worker.ts --product check` 只检查当前项，`--product once` 办理一项或查回原回执，`--product daemon` 持续检查。它们均需独立登记，在项目全自动且未暂停时使用。

**只读观察。** 在原登记中增加 `observe`，即可一边汇总其他待办，一边按原 `actions` 补资料或排期。省略 `observe` 沿用原行为。只看统计时可用下方配置，不需要分析程序、模型登录或执行槽。将地址、两个 UUID、到期时间和已创建的私有状态目录换成本机登记值。原托管入口沿用 `role="product"` 和独立的调度凭据，变更配置后按原流程核对并升级登记。

~~~json
{
  "enabled": true,
  "url": "https://platform.example.invalid/skylark",
  "project": "替换为项目 UUID",
  "agentId": "替换为产品端 UUID",
  "worker": "product-watch",
  "expiresAt": "2030-01-01T00:00:00Z",
  "stateDir": "/srv/awf/private/product-state",
  "observe": ["requirement.edit", "requirement.schedule", "proposal.review", "requirement.restore",
              "decision.resolve", "task.rework", "task.feedback", "requirement.accept", "requirement.reopenAccept"]
}
~~~

- 九类待办可任选一项或多项，不重复。只看待评估需求的缺资料和待排期情况时，填 `"observe": ["requirement.edit", "requirement.schedule"]`。原七类提案评审、恢复评估、待答复、返工、交付反馈、验收和撤回验收的登记继续有效。
- `request`、`schedule`、`accept` 均可统计平台已授权的补资料和排期建议。只有 `request` 能看到可办的补资料，只有 `schedule` 能看到可办的排期。同一需求缺资料时，补资料与排期建议分两项统计。单项限额（含零）按平台返回的建议计数，项目或当前委托返回费用上限时优先查原回执，不读新待办。
- 可在原办理登记中设置 `"actions": ["requirement.edit"]` 和 `"observe": ["requirement.schedule"]`。同一动作同时出现在两处会在登记时返回 `PRODUCT_ACTION_CONFLICT`。`scope` 限定需求编号，决定和子任务按 `requirementId` 归属，缺失时跳过。提案没有所属需求，指定 `scope` 后不统计提案。
- `check` 和 `once` 在 `observed.total` 和 `observed.counts` 显示去重总数和各动作的 `available / suggest / human` 数量，分别表示平台可办、仅可建议和须本人处理。即使平台标记可办，观察项也不启动分析、不发消息、不裁决或签收。统计不输出正文、事项编号或待办键。办理项仍单独按原权限处理。
- `daemon` 首轮输出汇总，之后只在观察结果变化时再附汇总。`observed.changes` 中的 `added / removed / reclassified` 按待办键计算新增、移出和同键分类变化。换修订会移出旧键并新增一键，移出不代表已经完成。去重只在当前进程内保留。跨页项目修订不一致时暂不出汇总。项目暂停、失权、额度受限或原操作待核时不输出观察清单。沿用原状态目录，优先按原号查回执。

**自动补资料和排期。**

- `enabled:true` 并填写 `url / project / agentId / worker / expiresAt`。`actions` 仅选 `requirement.edit`、`requirement.schedule`，分别要求 `request`、`schedule` 授权。`scope` 可限到指定需求编号数组。`versions` 列出允许排期的版本，`ends` 列出允许处理的涉及端，`instructions` 填已批准的产品规则。
- `program / sha256 / identityFile / stateDir` 登记独立分析程序、摘要、身份文件和已创建的私有状态目录。可设置 `capacity`、`timeoutMs` 和 `intervalSeconds`。自有程序通过文件描述符 3 接收身份文件，stdin 接收 `protocol="awf-product/1"`、`operationId / requestDigest / project / agentId / subject`。stdout 原样返回协议、操作号、请求摘要并附 `evidence`，有依据时才给 `proposal`。
- 只处理 `list_product_work` 中的 `available` 项。补资料只能填写尚缺的 `desc / criteria / ends`，排期只能选择当前开放且本机允许的 `version`。指派、加急、否决、签收或裁决仍由有权人员处理。
- 如果补资料或排期仅可建议、须本人操作，或没有本机获准的开放版本，产品端会跳过该项，继续查看后续待办。全部受限时返回 `read-only`、动作和原因。缺少有权读取的正文时，提示里省略事项编号。不会启动分析、发送建议或占用执行槽位。
- `--product once` 和 `--product daemon` 新办前核对本项目和当前主体的 `get_workflow_contract`。仅在 `awf/1` 且 `features.productGuard=true` 时开始分析。旧平台可用 `--product check` 只读查看，自动办理会提示 `WORKFLOW_PROTOCOL`。分析前后都要核实同一条待办。执行端取平台返回的 `key` 作为 `productKey`，一并传入 `preview_workflow_action` 和正式写入。单项已切人工、暂停、改版或版本已关闭时，以正式事务中的复核结果为准。
- 同一平台、项目、主体和待办键使用固定操作号。分析中断保留 `deferred`。写入超时或断线后保留 `pending`，常驻端按原号退避查询。带 `productKey` 的补资料和排期即使查询返回 404 也不重投。MCP、CLI 和 SDK 共用这一规则。回执未核清前不再分析、预演或写入。已授权的旧账沿用原摘要，新账把 `productKey` 计入摘要，并核对返回的修订、实际补充的字段或目标版本。失权或回执冲突时停止并保留原号。本机 `scope` 已排除原需求或主体已无该动作权限时，不查询原回执，也不输出原操作号。恢复相应范围后再核对。
- 项目设有费用上限（含 0）时，平台对自动补缺和排期只提供建议及原因。项目或当前 Agent 的接入信息返回费用上限时，`--product check`、`once` 和 `daemon` 均只在授权范围内先查回原操作。没有待核操作时直接返回 `read-only` 和原因，不读取待办正文、不占用分析槽位。常驻端在限制变化时更新状态。限额在分析期间生效时，分析返回和预演后均会重新核对，平台也会在写入事务中再次核对。有权人员仍可手工办理。

**可选客户端。** 产品端用内置 [advisor.mjs](awf/advisor.mjs) 时，`identityFile` 使用 `purpose=product`。故障端的 `analysis.file` 使用 `purpose=incident`。分开登记 `enabled:true / purpose / project / agentId / expiresAt / provider / client / clientHome / clientSha256`。`provider` 选择 `codex` 或 `claude`。客户端使用已审核的实际绝对路径和摘要，登录目录须私有且独立。两者都只接受非交互分析结果，工具动作或需要审批时停止。内置产品分析端发现项目费用上限时拒绝启动。

启动分析前、拿到分析结果后及预演后，产品端都核对可办理项的 `context.maxCost`、`costUnit`、`expiresAt`。无限制的字段由平台明确返回 `null`。项目没有费用上限时仍须遵守委托截止时间。缺少字段、已过期或存在费用上限（含零额度）时，产品端仅查看该项与查询原回执，继续检查其他获准待办。`--product check` 没有找到可办项时会显示首个受限项的只读原因。产品分析协议没有独立结算能力。

分析过程按平台委托、本机授权与独立客户端登记中最早的期限停止。到期不再写回，已发出但结果未明的操作只能按原号核对。重新提交已封存的故障调查前，执行端还会核对原维护项及其修订、告警来源和分析登记。核对签名恢复信号时不重新发起分析。

### 独立受托发布端

`node connector/worker.ts --rollout <inspect|execute|query|read|cancel> <merge|release|rollback> <集成运行 UUID> [批准 UUID]` 仅在维护端显式调用。常驻 Worker、模型、测试交付登记与签名转发均没有自动发布入口。平台的 `rollout.agentId` 须指向具备整单 `maintain` 权限的主体，真人发布负责人在签收后分别批准合入、正式部署和回退。批准有时限。实际合入、发布、回退和运行效果需在获准的环境另行验证。

配置 `DEVFLOW_URL`、`DEVFLOW_PROJECT`、`DEVFLOW_TOKEN` 为受托发布端自己的平台身份。另将 `DEVFLOW_AWF_ROLLOUT` 指向本人私有的发布登记 JSON 文件绝对路径。该入口不读取 `DEVFLOW_AWF_DELIVERY`，也不从平台需求或模型输出选择执行程序。

| 发布登记字段 | 核对方式 |
|---|---|
| `enabled`、`url`、`project`、`agentId`、`worker`、`expiresAt` | 显式启用，指定平台完整地址、项目与主体 UUID、本机执行端别名和截止时间 |
| `provider`、`repository`、`target`、`environment` | 按平台原登记核对提供方、仓库、分支及获批的正式环境 |
| `steps`、`previewOrigins` | 逐项填写 `action`，可选 `cancellable` 默认关闭。发布须明确登记允许回读的 HTTPS 源站数组 |
| `program`、`sha256`、`identityFile`、`stateDir` | 已审核的独立程序、实际程序 SHA-256、只以文件描述符 3 传入的私有凭据、单独的私有状态目录。使用真实绝对路径，放在项目工作区外 |
| `timeoutMs`、`capacity` | 可选。超时及整机槽位沿用测试交付的取值范围和本机资源规则 |
| `automatic`、`intervalSeconds`、`approvalIds` | 自动接续默认关闭。间隔 15～1800 秒，默认 60 秒。可选非空批准号数组进一步缩小可见和可办理范围 |

`node connector/worker.ts --rollout check` 用 `list_rollout_work` 只读查询已批准动作。另行启用 `automatic:true` 后，`--rollout once` 最多处理一项，`--rollout daemon` 常驻轮流接续。只看当前登记的平台、项目、受托主体、提供方、仓库、目标分支、生产环境及动作。发现结果固定 `runId / approvalId / action / expiresAt`，首次执行前与预留后分别重查。没有有效真人批准、批准被替换或登记变化都不能启动。常驻进程无权批准、取消或重复发起同一批准。

`waiting`、已有预留和重启后未核清的本机意图仅按原号查询。合入、发布和回退分别发现，上一项批准不能启动下一项。 没有查到回执时保持等待。查到原回执后重新核对授权和来源，不能据此启动第二次。

同一版本和仓库中，合入按目标分支和提交、上线按生产环境和产物摘要核对。暂停、存在未决预留、部署异常、已进入回退或同一动作已经执行时，另一条需求不能重复发起。解除暂停后未启动的原批准须撤销重批。各自保留原签收、批准和实际回执。已预留的作业按原号查回，回退单独批准。

平台回传 `intents[].externalId` 时，发布端核对原 PR 或部署编号，跨机补查也沿用该编号。旧记录可缺此字段。常驻端核清原批准、操作号、请求摘要和本机程序停机状态后才结束跟踪。编号不符或程序仍在运行时，保留跟踪记录等待核对。

`get_rollout_candidate` 返回的 `intents[].identityConflict:true` 优先于 `confirmedEvent`、`complete` 和 `recheck`。执行端返回 `ROLLOUT_BLOCKED`，保留原批准、操作号和跟踪记录。请按原号核对历史编号。冲突未解除时，该候选不能启动合入、发布、回退或取消，常驻端也不会调用程序补查。无冲突的其他批准仍可单独只读查询。旧平台未提供此标记时沿用原流程。

平台收到部署回执后，业务探针可能还没返回，后续观察也可能与原回执冲突。此时 `list_rollout_work` 会列出原批准的 `waiting` 项，`get_rollout_candidate` 在对应的 `intents[]` 中保留 `confirmedEvent` 并标明 `recheck:true`。`once` 和 `daemon` 只用该项原来的 `runId / approvalId / action / operationId / requestDigest` 做 `query`。即使本次写入批准已经到期，或同一候选已有更新的批准，只要原操作仍获准查询，就能补查。补查不会重发、取消或借用新批准的恢复目标。

启动查询前再次核对受托主体、本机登记、候选目标和原预留。只有平台待办仍列出原批准且实时意图标记仍在，才会自动补查已收到回执的操作。待办消失时，常驻端先核对平台记录，确认补查标记已解除且平台已收到回执后停止跟踪，保留原意图和回执。旧平台没有该标记时沿用原结束规则。失权、登记过期、目标或原号不符时停止本次查询。

补查遵守原项目的执行槽和独占限制，可复用同一未决操作的占用。常驻端按批准号独立退避，相同结果或错误的间隔逐次加倍，上限为 15 分钟与 `intervalSeconds` 中较长者。原批准、提交、构建或目标与本机封存内容不符时保留原操作号。预留或查回时若身份失效、授权被撤，常驻端停止，恢复权限后仍须先查原号。登记程序返回成功也不能替代独立签名或放行后续动作。

有效的合入或发布批准经 `get_rollout_candidate` 返回与原签收一致的 `author`、`reviews[{reviewer, reviewId, verdict}]` 和 `ci{pipeline, at, operationId?, requiredChecks}`。内置 GitHub、GitLab 适配器首次合入或正式发布前须能核实 PR 或 MR 编号、作者、流水线、检查时间和签收时的必需作业清单。清单含仓库与审查要求的全部作业名，去重排序后为 1～128 项，本机配置不能替代。合入还需非作者批准记录。清单为空或旧版平台缺少依据时列出缺项，不生成新操作号或发起预留。执行前重新核对每项作业及实际提交。已预留操作按原号查询，独立回退和自有执行程序仍按原契约办理。

`inspect` 只核对当前 `get_rollout_candidate` 和原预留。`execute` 只在 `active` 且真人批准有效时按 `approvalId` 保存意图，使用同一操作号调用 `reserve_rollout_action`。预留后再次核对当前资格、版本、提交、PR、构建、产物摘要、环境和批准。发布与回退还绑定 `backup`、`rollbackBuild` 和 `rollbackCode`。本机登记、平台授权或原操作不明时不发起动作。程序沿用 `awf-delivery/1`，`request.action` 仅取本次批准的动作。

同一次批准只发起一次。已有预留时再次调用 `execute` 只查原号，`query` 与 `read` 可在另一台独立登记的执行机查回。查旧批准时显式给出原批准号。只读接棒不能用接棒时间推断原发起时间。收到 `absent` 仍须核对平台对原预留的确认，不据此解锁或重发。`cancel` 只对批准仍有效且原程序明确支持的已知作业请求一次停止。失联、取消或 `absent` 均不自动重发，须核对原操作。程序响应及其摘要以私有文件保留。`complete` 只表示平台已收到来源回读，后续门禁仍要核对实际版本和业务结果。

独立签名方使用原 `operationId`。合入上报 `merge` 的 `pr`、`target`、`mergedCode`。发布上报带原号的生产 `deployment` 和对应 `recovery`，核对真实运行版本、健康、备份、兼容性与业务探针。回退上报 `rollback` 的 `environment`、`deployment`、`runningCode`、`runningBuild`、`health` 与 `probe`。异常观察同样保留，交平台裁决。恢复条件不足或探针失败时停止并转人工。

当前批准已为 `complete` 或平台返回原预留的 `confirmedEvent` 时，重复 `execute` 直接返回平台记录，不启动程序。另行补读用 `query` 或 `read`。登记程序的本地响应中，`readback=matched` 表示实际合入提交或运行版本、健康等与所查目标吻合。`mismatch` 表示有差异，`unconfirmed` 表示仍缺核实依据。历史回退没有原批准的恢复版本时，不会借用新批准的版本做比对。最终放行由平台按独立签名及原审批判断。

健康状态或回退探针为 `unknown`、发布探针早于本次部署时，补查结果保留为 `unconfirmed`。离线核对会检查同一操作号下的全部已确认编号。同一合入、发布或回退操作曾对应不同合并请求或部署编号时，即使最近一次回到原编号，也会保留冲突并返回 `unknown / hold`。CI 的同一请求可以产生多条流水线。核实回退需要原发布和回退各自的有效期内实际部署记录、匹配的操作号和冻结的恢复目标。原部署的恢复依据须在回退前已能核实，包含同一部署的业务探针、备份、兼容性和恢复构建。仅有两项批准、仅有回退后的探针或后续观察推翻原依据时，不能确认恢复。故障部署的预览已过期时仍可核实独立的回退结果。

平台预留回退时会固定原上线操作、实际部署和有效恢复证明的引用。后续仍须核对同一部署的兼容性、备份和恢复目标。旧记录缺少引用时，必须能从保留的观察核实在回退前已有完整依据。部署回执晚于探针抵达时，平台按原项目修订查找在部署时或之后观测、内容相同的首份签名记录。依据中的事件号和时间必须来自同一份原件。查不到原件时按原操作号补查，不以最近一次轮询时间代替。

离线转送按生产部署的原操作号关联业务探针。相同部署编号的测试环境不参与判断。同一批记录中的失败、未知、不兼容和恢复都要保留。检查失败后，早于再次通过的恢复或误报消息即使延迟送达也不能结案。须有新的有效信号，同时核对当前运行状态。

## 本机适配器协议

worker 以本机 Node 直接启动明确指定的适配器。平台内容只作数据。适配器每轮从 stdin 读一行 JSON，包含 kind、action、item、queue、brief、requirement（如有关联）、decisions、handoffs、round、workspace、deadline、resources、conflicts、cost、costUnit、maxCost 和可用的 context。平台令牌、lease、其他项目及桌面会话不传给适配器。适配器在专用目录读写，stdout 每行一个 UTF-8 JSON 事件，累计最多 512 KiB、100 行，空行和未带换行符的末行也计数。stderr 不回传平台。

progress 事件的 progress 必填，去除首尾空白后为 1～4000 个字符。next 和 risk 可选，各最多 2000 个字符。费用须成对回传。自主作业另可传本轮单调累计的 `activeMs`。本机执行端按实测的 Git、受控检查、客户端和预览命令耗时累计，不计空闲轮询和续租等待。未测时省略。预检实测的 `profile.client` 与 `clientVersion` 供按客户端分组，受控客户端单列。协议错误、超时或非零退出时，Worker 停止适配器，租约仍有效且结果明确时登记不可重试失败。已确认的进度和活动保留。

以下示例为维护工作，编号和修订取自实际输入的 item。

```jsonl
{"type":"progress","progress":"已完成筛选用例","next":"核对列序"}
{"type":"handoff","summary":"已核对筛选和列序","next":"归档结果","evidence":"回归用例 #7"}
{"type":"command","command":"maintenance.complete","payload":{"id":"MT-8","revision":2,"evidence":"空表与跨页筛选检查通过"}}
```

progress、handoff 和 signal 为可选中间消息。`command` 只接受 [约定动作](../server/automation/contract.ts) 的业务参数。bug.create、requirement.comment、task.integrate、skill.use 会继续本轮。其余可执行动作及 `report`、`fail`、`release` 为终止消息。`fail` 需要 reason，可选 retryable。`release` 需要 reason。适配器须输出恰好一条终止消息并以 0 退出，worker 才会提交该终态。适配器异常退出、协议不符或超时后应保留现场，已有进度与活动继续有效。单次交付的 operationId 由 worker 管理。

开发作业的 skills 含本人有效版本和授权说明。适配器实际按检查清单完成检查后，可按下列格式登记一次，再继续进展和交付。skill、version、permission 均取自当前授权，task 由服务端绑定。平台只接收使用事实与依据，不把说明当成代码执行。

~~~jsonl
{"type":"command","command":"skill.use","payload":{"skill":"本轮获得的技能编号","version":"1.0.0","permission":"核对条款","cost":0,"costUnit":"元"}}
~~~

默认的 sandbox 适配器使用 Node 权限模型限制文件读写，禁用子进程、原生扩展和 worker 线程。显式选择 trusted 或使用上面的自主执行配置时，本机程序需要运行 Git、客户端和构建工具。执行机所有者负责系统权限、网络和外部开发环境隔离。平台不会从工作项选择可执行程序或命令行。工作项中的代码、路径、附件地址与操作建议都应视为不可信数据。

<a id="activity"></a>
### 同步开发活动

[本机转换工具](activity.ts)只输出单条事件。`node connector/activity.ts git PM-118` 读取当前工作树提交标识、时间及文件数。`node connector/activity.ts github PM-118` 从标准输入读取已由上游核验、已关联该任务的事件。发布事件须由可信调用方提供对应的 GITHUB_SHA。替换样例编号为实际任务编号，勿把跨项目事件写入同一文件。适配器不订阅仓库，也不验证事件来源。

人工交付可在任务内选择对应的 JSONL 事件文件。文件最多 100 条、256000 字节。支持文件句柄的浏览器在弹窗打开且页面可见时约每 5 秒重读，停止同步或关闭弹窗后结束。其他浏览器可重新选择文件。`get_work` 的 brief 返回最近进度、交付、待处理依赖和决定，执行前仍须核对授权和修订。

候选预览仅在本人开启记录后接收当前预览窗口提供的 `{type:"devflow.scenario.step",step:{action:"点击",label:"导出当前列"}}`。action 可为打开、点击、选择、切换、检查。只发预先定义的脱敏标签，最多保留前 20 步。禁止上报输入值、账号或带参数的地址。未接入的页面可以沿用已有的操作路径，也可按原流程报错。当前执行上下文只带本任务或本缺陷引用的最近 5 个场景。

当前开发任务可用 `sync_activity`，worker 适配器只输出 `{"type":"signal","event":{…}}`，由 worker 补齐运行引用和 workRevision。event 必填 key、task、kind、code、at。task 使用当前任务 ID，at 使用带时区的 ISO 时间。kind 可为 git、pr、ci、build 或 release。PR 须有 pr 编号，CI 须有 status，构建或发布须有 build。status 可为 pending、passed、failed、unknown。可附文件数量 files 和不带查询参数、片段或凭据的 HTTPS 预览地址 preview。

只同步已观察到的事实。同一任务的 event.key 对应同一事件内容，重复发送时 added 为 0。旧任务修订、其他任务、不同内容占用同一事件号及不一致的候选构建都会被拒绝。活动不会变更交付状态、复测、签收或发布。不要提交日志、原始 webhook、命令或凭据。[离线适配器](testing/activity.mjs) 用实际产物生成构建标识，测试重复发送后仍要提交候选并由独立账号验证。

## 中断与接续

- MCP 取消某个请求后，连接器停止该请求的本地读取和后续重试。如果写入已发出，服务端可能已经提交，用原 operationId 查回执。取消本身不会改变运行或工作项状态。
- 收到 SIGINT 或 SIGTERM 时，worker 停止新业务调用、取消只读等待并停止本机适配器。已经发出的写入仍会尝试核对回执。停机不会自动交回、登记失败或重开作业。适配器已启动且没有未确认的写入时，正常停机可无输出并退出 0，原运行和工作区仍需核对。
- 若已确认领取但尚未启动适配器，worker 向 stderr 写一行含 `CLAIM_NOT_STARTED` 与原领取 operationId 的 JSON 并退出 1。先用 get_operation_result 核对领取，再从 get_project_context 的 runs 查最新运行修订。确认外部没有作业后，才可按最新运行引用调用 release_execution。若有写入仍无法确认，优先报告 `OUTCOME_UNKNOWN` 与这笔写入自己的 operationId，退出 1。
- worker 运行期间，本机 MCP 子进程意外退出时，连接器按原项目与身份建立新会话。对结果未知的写入，先查原 operationId。查到回执即沿用，明确未找到才可原样重发。主动关闭连接不重启。单独使用 CLI 时由调用方保存 operationId。
- 适配器可连续输出 task.integrate 和 task.verify，两次均填写输入中同一任务的 revision。worker 只沿用本次提测回执确认的业务修订。requirement.comment 后的同需求动作遵循相同规则。其他客户端修改业务对象后仍须重新核对。已明确拒绝的动作在适配器退出后按原租约登记不可重试失败，授权失效或运行已变更时服务端拒绝回写。
- 主动 release 后 30 秒内本主体的自动轮询跳过当前项，其他主体可立即领取。验证端的等待只适用于当前提交和复验轮次。手工明确按编号领取仍依照既有权限。交接取自 get_work 的 handoffs，核对 round、workRevision、证据和剩余风险。任务的 assists 和 rounds[].checks 分别给出协助结果及逐条验证依据。
- 验证端报告故障后，真人独立复测驳回时，原修复端可重新领取返工。再次提交或要求复验后，验证端可按新轮次领取。原开发者已撤权、自动返工超限或外部进程状态未知时，须由人核对后交回。部分条款通过仍属当前验证轮次。
- 对于旧版运行，服务端会核对同一工作项的修订和交付、复验记录。历史证据不足时仍保留原接管或故障限制。请按当次工作区和构建核对后交回，客户端无需补写历史轮次。
- Worker 或执行机中断时不盲目重跑原适配器。启用自主执行后按上文的本机记录核清原操作。过期运行显示状态未知，核对外部进程和已有成果后由人接管或交回。网络长期不可用时不能保证回执可查。

## 错误、退出码与排查

CLI 成功退出 0，工具或配置错误退出 1。错误只在 stderr 输出单行 JSON，含 error、code、status，待确认的写入还含 operationId。MCP 的工具错误通过 `isError: true` 与 `content[0].text` 返回同形 JSON，进程可以继续使用。`tools/list` 失败是 JSON-RPC 错误，业务详情在 error.data。MCP 配置无效时启动退出 1，原因写 stderr，stdout 仍只承载 MCP 消息。

| 现象 | 处理 |
|---|---|
| 400 `INVALID_INPUT` 或 413 `INPUT_TOO_LARGE` | 查实际工具 schema。CLI 参数通过 stdin 传一个 JSON 对象。校正后使用本次确认未执行的新请求 |
| 400 `INVALID_ARGUMENT` | 服务端拒绝本次参数，例如费用与单位缺一项。核对字段组合和运行引用 |
| 400 `CONFIG`、`LOCAL_CONFIG` | 检查本机 HTTP(S) 源、项目环境、绝对适配器路径与工作目录。不要打印令牌和租约 |
| 401 或 403 | 复核当前账号、期限、策略及工作范围。401 可由令牌过期或撤销引起。403 也可表示工具未授权或原租约已被收回 |
| 403 `RECEIPT_EXPIRED` | 当前权限已无法读取原结果。请有权人员核对状态，不能据此断定写入失败 |
| 404 `NOT_FOUND` | 目标不可见或未找到原回执。断线后单次查无不能证明未提交，继续核对原操作号 |
| 409 `IDEMPOTENCY_CONFLICT` | 同操作号对应不同内容。核对已提交的原请求，勿换号重做 |
| 409 `STALE_DECISION` | 重新读取当前答复。只为实际收到、仍有效且未确认的修订写回执 |
| 409 `AUTOMATION_CONFLICT`、`STALE_CONTEXT` 或 `LEASE_ENDED` | 检查最新任务、构建、阻塞或执行权。原依据改变时停止旧工作，保留证据。旧领取回执不会重新发放 lease |
| `TRANSPORT`、超时或 stdio 断线 | 查询原操作回执并核对当前授权。只有收到保留原请求的重试依据时才重发同一内容 |
| `OUTCOME_UNKNOWN` | 写入结果暂不可确认，用回包提供的 operationId 查原回执。不要补报失败或重开同一工作 |
| `CLAIM_NOT_STARTED` | 领取已确认，停机前适配器未启动。按上节核对原领取回执和当前运行，切勿重新领取 |
| worker 无输出 | `--once` 无活时正常退出。核对项目模式、队列原因、期限、并发与动作过滤。仅等待而无领取不会写运行 |

worker 的退出码表示进程是否成功运行。`--once` 有作业时读 stdout 的一行 JSON，含 id、workId、round、workspace 和 state。这里的 id、state 属于执行运行，workId 是业务工作编号。运行显示 `已完成` 表示本轮执行结束，任务可能仍处于待联调或待验证。独立复验、产品签收和上线须从原工作项与版本记录核对。有计量或上限时附 cost、costUnit、maxCost。`已失败` 或 `已暂停` 也可能随 0 退出。未处理的入口、授权或传输错误退出 1。常驻进程遇 401 退出，遇 403 先复查委托。可继续轮询时在 stdout 输出 code、status 和可用的 operationId，随后退避。status 为 0 表示本地诊断或没有可确认的 HTTP 结果。

## 离线验收

### 无数据库检查

以下命令仅选择适配器输出和入口错误两个用例，检查 UTF-8、输出限制、终态、单行 JSON、退出码和无效启动参数。它们使用临时工作目录及本机子进程，不调用数据库 fixture，也不启动数据库或产品服务。此结果覆盖本机协议边界，业务权限、事务与回执恢复由下方隔离 PG 联测验证。

~~~sh
node --test --test-concurrency=1 --test-name-pattern='^适配器按 UTF-8|^CLI、MCP 和 worker 的错误' tests/connector-contract.test.mjs
~~~

<a id="agent-bench"></a>
### 两个执行端并发读取

在仓库根执行 `npm run benchmark -- --agents`。脚本用临时 PostgreSQL schema 创建开发和独立验证授权，再运行两个本机 MCP 进程。它不读取个人令牌，也不会领取已有项目的任务。默认测试 1,000 条需求、2,000 个任务、3,000 个缺陷。可用 `DF_BENCH_SIZE=10 DF_BENCH_SAMPLES=3 npm run benchmark -- --agents` 快速核对小项目。

每个角色先将单项结果与完整快照算出的同一工具结果逐字段对照。随后交替调用 `http.pair.get_work.full` 和 `http.pair.get_work`，比对两个 HTTP 请求一起完成的中位耗时。另测两条 MCP 连接并发查详情、项目上下文和任务列表。计时排除首次预热。字节数按 UTF-8 JSON 计算，不含 HTTP 头。测试只覆盖本机平台与连接器，模型、远程网络、真实仓库和流水线需分别测量。

### 隔离 PG 业务联测

在现有项目私有 PostgreSQL 17 上运行，保持 `DEVFLOW_DATABASE_URL` 为空。测试用独立 schema、回环临时端口和专用工作目录，结束后回收资源。无需商业模型或服务。

~~~sh
node --test --test-concurrency=1 tests/connector-contract.test.mjs
node --test --test-concurrency=1 tests/automation.test.mjs tests/automation-access.test.mjs tests/execution-context.test.mjs
node --test --test-concurrency=1 tests/automation-pg.test.mjs tests/automation-continuation.test.mjs tests/automation-recovery.test.mjs tests/connector-facts.test.mjs
~~~

| 证据 | 核对项 |
|---|---|
| [连接器规范](../tests/connector-contract.test.mjs) | 真实 stdio 与 CLI 工具发现、文档清单、权限失效、JSON 和退出码、适配器输出限制、停机、空轮、跨进程续租和回执、交回、超限、signal 及独立复验 |
| [业务规则](../tests/automation.test.mjs)及[授权范围](../tests/automation-access.test.mjs) | 项目和单项限制、维护归属、签发人停用与核对交回 |
| [执行上下文](../tests/execution-context.test.mjs) | 本人可读依据、快照失效、回执裁剪与交付门槛 |
| [PG 与常驻进程](../tests/automation-pg.test.mjs) | 多执行端自动拆分、开发、缺陷修复与复测，周期维护、并发、超时及费用触顶停止 |
| [交接与接续](../tests/automation-continuation.test.mjs) | 单任务拆分、决定回执、真人交接、Skill 使用和复验 |
| [断线恢复](../tests/automation-recovery.test.mjs) | 响应丢失、MCP 子进程退出、查原回执与中间提测 |
| [自动回写](../tests/connector-facts.test.mjs) | 工作依据、累计费用、当前构建、自测状态与不确定回执 |
