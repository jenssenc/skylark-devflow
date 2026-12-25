# 云雀 Skylark（`skylark-devflow`）外部执行端

客户端主动读取和领取。每位执行者使用自己的项目授权。服务端不会启动客户端、访问桌面会话、替执行者调用模型或部署代码。项目默认纯人工，混合模式按编号领取，全自动模式允许常驻或定时客户端领取下一项。

## 入口

需要 Node.js 24.12.0 或更高版本和项目依赖，版本要求见 [package.json](../package.json)。以下入口共用 [接口约定](../docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#automation) 与按主体裁剪的工具目录。

| 场景 | 本机程序 | 输入与输出 |
|---|---|---|
| 已有 MCP 客户端 | Node 可执行文件，唯一参数为 `connector/mcp.ts` 的绝对路径 | stdio，只承载协议消息。每次列工具与调用都重新读取项目授权 |
| 单项命令 | `node connector/cli.ts tools` 或 `node connector/cli.ts 工具名` | 标准输入接收最多 1 MiB 的 UTF-8 JSON 对象。成功时标准输出打印一行 JSON |
| 只读提醒 | `node connector/watch.ts` | 先显示询问并退出。开发人员同意后加 `--confirmed` 运行，每次有变化时输出一行 JSON |
| 常驻客户端 | `node connector/worker.ts` | 独立 MCP stdio 子进程主动取活。每个 worker 串行处理，多进程受项目并发上限约束 |
| 定时或单轮执行 | `node connector/worker.ts --once` | 最多领取一项。无活时退出 0 且无标准输出。调度由执行端所在环境负责 |

在顶栏「Agent 授权」（位于「Skill 管理」前）为每位主体分别授权。到期、撤权、暂停、接管、权限变更都会重新校验。只把项目 ID 和令牌交给该主体的连接器进程，令牌通过安全的进程环境注入。避免放进命令行、仓库、日志和工作项。CLI 的领取回包带临时执行权，调用方应私下保存。

| 环境变量 | 含义 |
|---|---|
| DEVFLOW_PROJECT | 项目 ID |
| DEVFLOW_TOKEN | 本项目单个 Agent 的独立令牌 |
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
2. MCP 客户端选择 stdio，将 Node 可执行文件设为启动命令，参数设为本仓库 `connector/mcp.ts` 的绝对路径。由客户端安全注入上表的项目、地址和令牌。连接后调用 `tools/list`，再经 `tools/call` 调工具。CLI 可在仓库根用同一份环境检查连接。

~~~sh
node connector/cli.ts tools
node connector/cli.ts get_project_context
printf '%s\n' '{"watch":true,"limit":100}' | node connector/cli.ts list_tasks
~~~

3. 从列表取工作编号与修订，读取 `get_work`。只确认连接时到此为止。需要开始工作时再按授权使用 `claim_task`，或由 worker 取下一项。领取回包含敏感 lease，接入程序应保存在当前进程的私有状态中，避免打印到共享日志。
4. 要离线试跑开发、修复、复测与回写，运行文末的进程测试。测试自行创建项目、授权和本机适配器工作区并在结束时清理，不需要外部模型、仓库或令牌。

<a id="watch"></a>
## 新需求和 Bug 提醒

每个项目自带六份基础 Skill。首次接入调用 `get_project_context`，在 `baseSkills` 中读取「项目协作通用接入」。项目自行维护的 Skill 需要单独授权，只有 `skills` 中的版本可通过 `get_skill` 读取和登记使用。升级连接器后重连原客户端即可。

1. 先按服务地址、项目和 Agent 核对已有定时任务和上次选择。若有 `polling` 且尚未选择，向开发人员提出 `polling.question`。默认建议每 5 分钟一次，范围按授权裁剪。只获开发授权的执行端可以检查需求和子任务，要查看 Bug 还需相应查阅或修复授权。
2. 开发人员明确同意后，在客户端保存选择并按约定建立一个定时任务，回报任务编号、下次检查时间和停止方式。拒绝、无回复或无人值守时保持关闭，重连时复用已有选择。每轮调用 `list_tasks` 并传入 `polling.arguments`。需要缩小范围时附加 `kind` 或 `version`。按 `nextCursor` 翻页，完整读完后再替换基线。
3. 首轮只建立基线。以后只提醒新增、重新开放、转给本人或刚刚变得可领取的事项。普通评论和重复读取不重复提醒。只读检查不领取、不写心跳、不触发维护。撤权、授权过期或项目暂停时停止。网络异常时保留最近完整结果并退避。收到停止要求后取消定时任务并核对结果。

客户端没有定时能力时，可以在本机前台运行 [watch.ts](watch.ts)。先执行 `node connector/watch.ts` 核对范围，获得同意后再执行下面的示例。可按需选择 `requirement`、`task` 和 `bug` 的子集，间隔为 1 至 1440 分钟。

~~~sh
node connector/watch.ts --confirmed --minutes 5 --kinds requirement,task,bug
~~~

收到 `started` 才算启动。进程在标准输出报告 `changed`，提醒展示由客户端负责。按 Ctrl+C 停止，退出后不再运行。基线仅存于当前进程，重启时重新建立。仅需提醒时不要启动会领取工作的 Worker。

## 取活与周期维护

项目、父需求、关联任务和单项的限制共同生效。队列返回 mode、paused、leaseSeconds、maxMinutes、maxRetries 和 reason。claimable 表示可按编号领取。claim_next 还会跳过混合协作、主动交回间隔内的工作。有效委托与客户端是否在线分开统计。

周期维护由管理员或 PM 一次配置来源、问题标识、首次时间和固定间隔。已开放全自动、已授予 maintain 且版本与交付端匹配时，常驻或定时 worker 调用 claim_next 会在领取事务中生成到期维护项。离线多期合并为最近一期，上一期未结束时不新建。item.ruleId、occurrence、dueAt 可用于核对实际期次。停用会冻结该规则的运行，恢复后仍按原时间表继续，未交回的运行须人工核对。仅查询列表不生成实例。

## MCP 与 CLI 调用

MCP 成功调用的结果位于 `content[0].text`，客户端解析其中的 JSON。CLI 输出同一个 JSON。只读工具直接返回数据，`get_operation_result` 返回原写入的 `{revision,result}`。所有写工具也返回 `{revision,result}`，外层 revision 是项目修订。续租、进度、交接、交回与失败登记的 result 是运行。带业务动作的 result 通常为 `{run,result}`，内层 result 是业务对象或摘要。

写工具和 `get_operation_result` 的已确认回包必须为包含 revision 与 result 字段的对象。revision 须为正的安全整数，result 可以为 null。缺少有效修订或结果字段时，连接器按未确认结果处理。写入会先查原操作回执，持续无法确认时返回 OUTCOME_UNKNOWN 并保留原 operationId。

每次写入使用唯一 `operationId`，与工具参数同层。取活返回 `result.run`、`result.item`、`result.lease`、`result.context`。同一操作号只配同一工具和原参数。允许 1～128 个 ASCII 字母、数字或 `:_.-`，不能是单独的 `.` 或 `..`。运行引用为 `{id,revision,lease}`，id、revision 取最新已确认的 run。业务引用为 `{id,revision}`，放在 payload 时用相应业务对象的修订。以每次成功回包中的 run 为准，进度和续租也会推进运行修订。

下面按实际工具列出发现条件、常用输入和结果。带问号的字段可省略。字段约束和完整可选字段以当前 `tools/list` 的 `inputSchema` 为准，多余字段会被拒绝。出现在工具表只表示身份有相应能力，工作项和当次操作仍须通过策略、范围、状态与租约检查。

| 工具 | 可发现条件 | 输入与结果 |
|---|---|---|
| `get_project_context` | 有效项目授权 | `{includeRuns?,includeBaseSkills?,decisionActions?}` → 项目、本人授权、策略、版本、Skill 摘要。includeRuns=false 省略历史运行，includeBaseSkills=false 省略基础说明与轮询询问。decisionActions 数组只筛选本人负责、全自动且未暂停的 plan 或 develop 项上的待确认决定 |
| `list_tasks` | 有效项目授权 | 可组合 kind、action、state、version、claimable。watch=true 只查可见的公开或本人待办，含只读项，另返回 scopes 和 paused。cursor 为偏移，limit 默认 30、上限 100。返回 items、total、nextCursor、counts |
| `get_work` | 有效项目授权 | `{kind,id}` → item、queue、brief、decisions、handoffs 等。只作为子任务关联上下文可见的父需求可能没有 queue。工作范围外返回 404 |
| `get_requirement`、`get_dependencies` | read、plan、develop、fix、verify 任一 | `{id}` → 前者用需求编号读需求上下文，后者用任务编号读 dependencies、hidden 和 reason。受限依赖只显示数量 |
| `get_bug` | read、fix、verify 或 report | `{id}` → 缺陷、修复和复测上下文 |
| `search_decisions` | read、plan、develop、fix、verify 任一 | 搜索 `{query,limit?}` → total、items。obsolete 为 true 的结论已被取代 |
| `ack_decision` | plan、develop、fix、verify 任一 | 确认 `{id,revision}` → result 为 null |
| `search_project_history` | read、plan、develop、fix、verify 任一且开启项目记忆 | `{query,req?,limit?,cursor?}` → items、total、nextCursor。只返回可读历史 |
| `get_skill` | 有效 Skill 授权 | `{id,version}` → 获准版本与说明 |
| `get_operation_result` | 有效项目授权 | `{operationId}` → 原写入回执，受当前身份、项目和范围限制 |
| `client_heartbeat` | 有效项目授权 | `{mode}` 取 interactive、scheduled 或 daemon。result 为 null，只记客户端在线信息 |
| `claim_task` | 任一执行动作 | `{kind,id,revision,action?,resumeReason?,workspace?,resources?}` → 运行、工作、租约、执行上下文 |
| `claim_next` | 任一执行动作且项目为 auto | `{actions?,workspace?,resources?}` → 同上，无活时 result 为 null |
| `get_execution_context` | 任一执行动作 | `{id,lease,workId,snapshotId?}` → context、stale。调用不写状态或回执 |
| `renew_execution` | 任一执行动作 | 运行引用 → 新运行。不能延长整轮 deadline |
| `report_progress` | 任一执行动作 | 运行引用、progress、next?、risk?、cost? 与 costUnit? → 新运行。费用成对提交 |
| `write_handoff` | 任一执行动作 | 运行引用、summary、next、risk?、evidence? → 新运行，仍占用执行权 |
| `release_execution` | 任一执行动作 | 运行引用、reason → 已交回。确认外部作业已停止后调用 |
| `report_failure` | 任一执行动作 | 运行引用、reason、retryable? → 已失败，本轮停止。明确失败后调用 |

执行动作是 plan、develop、fix、verify、maintain。下表默认传运行引用和 payload，标明顶层字段的两项除外。每项还须携带 operationId。

| 工具 | 可发现条件 | 必填业务字段及影响 |
|---|---|---|
| `plan_requirement` | plan | 需求 revision、tasks，可附整条需求的预计提测日 expectedTestDate（YYYY-MM-DD，省略则保留原值）。任务至少含 key、title、end。依赖引用本次拆分的 key。result.run 是运行，result.result 是任务数组 |
| `request_decision` | plan 或 develop | req、需求 revision、title。任务发起时还需本项 task。进入等待，释放本轮执行槽 |
| `comment_requirement` | plan、develop、fix、verify 任一 | 关联需求引用、body。保留本轮执行权 |
| `request_assistance` | develop | 任务引用、helper、reason。helper 填有协作权限的真人成员姓名。进入等待，释放本轮执行槽 |
| `submit_delivery` | develop | 任务引用、code、evidence。兼容可省略 build 的既有客户端，详见下一节 |
| `report_delivery` | develop | 顶层 workId、workRevision、snapshotId 与实际交付事实。缺少 code、build 或 evidence 时只记录本轮异常 |
| `sync_activity` | develop | 顶层 workRevision、event。保留租约，返回 `{run,result:{id,added}}` |
| `record_skill_use` | develop 且有有效 Skill | skill、version。按授权填 permission，有实际计量时传 cost 和 costUnit。保留本轮执行权 |
| `report_bug` | report | title、desc、expect。持有运行租约时传运行引用与 payload；未持有租约时可省略运行引用，直接传含 req 或 task 的 payload |
| `submit_fix` | fix | 缺陷引用、fix、code、build、evidence。进入待复测 |
| `transition_work` | verify | 任务引用。待联调转待测试，保留本轮执行权 |
| `submit_verification` | verify | 任务引用、build、round、pass、evidence。需要独立身份，部分通过仍属同一验证轮次 |
| `submit_retest` | verify | 缺陷引用、build、round、pass、verdict。需要独立身份 |
| `complete_maintenance` | maintain | 维护引用、evidence。完成本期维护 |

- get_work 或 search_decisions 返回已解决且未被替代的有效答复后，显式调用 ack_decision，传决定的 id、revision 和 operationId。普通查询不写回执。acknowledgedAt 只表示本人已收到该修订。worker 在取活前读取本人负责工作的决定，另有阻塞时只确认收件。领取后再读取本项决定，仅对未确认的新答复写回执。产品答复、已收到、领取与进度分别记录。
- submit_delivery 支持 api、schema、environment 和逐条 basis，每项填 criterion 与需覆盖的依据。验证人从 rounds[].basis 与 checks[].basis 对照当前及历史依据。pendingImpact 时须先由人核对复验范围。
- record_skill_use 只在具备开发权限和有效 Skill 时提供，登记当前租约绑定的本人开发任务。payload 使用 skill、version，可附 permission。有实际费用或用量时同时给 cost、costUnit，零值也带单位，未知则省略。结果只返回新运行和本项技能、版本、任务标识。额度用完、撤销或过期后需重新授权。查询和授权不会自动记为使用。
- plan_requirement 按当前需求修订拆分任务，dependsOn 引用同一份计划中的 key。单项开发可只拆一个任务。request_decision 与 request_assistance 释放当前执行槽，由责任人处理后重新核验、领取。原执行者已收到技术协助时，可以通过 claim_task 传 resumeReason 和最新业务修订，重新领取原任务。此操作不能解除其他等待。
- release_execution 表示已停止外部作业并交还执行权。report_failure 报告已确认的失败，只有显式 retryable 才启用限次退避。失联或停止状态不明时保留原运行，由人核对后接管或交回。
- 超时先用 get_operation_result 携原 operationId 查回执。重发只允许原工具、原标识和原内容。不要用新操作号猜测性重复提交。运行已结束时查询领取回执会返回 LEASE_ENDED 或拒绝访问，不再发回原 lease。
- `claim_next` 无候选时返回 `result:null`，不创建运行，也不保存这次空领取的回执。worker 即使没有领到工作也可能写入。启动时和距上次心跳至少 60 秒的下一轮轮询会发送 client_heartbeat，符合条件时还会在领取前写入决定回执。心跳、确认收件和领取各用自己的 operationId。

## 开发任务自动回写

领取后读返回的 `context`。调用 `get_execution_context` 传本轮 id、lease、workId 和原 snapshotId。每次续租、上报进度后，先核对 contentId 未变，运行修订等于本端最后一次成功写入的修订，才可继续使用新快照。需求、验收依据或委托已变时停止，保留实际成果供核对。不要用新读到的修订替换执行时依据。

区分两种快照过期结果。

- `get_execution_context` 的顶层 `stale:true` 表示传入的 snapshotId 已过期，context 仍是当前可读快照。仅续租也会使旧快照过期。
- 查原领取回执时，若快照已过期，`result.context` 只保留 `{snapshotId,stale:true}`，item 只保留编号和修订。原回执里的 run 保留领取时的修订。核对当前运行和原执行依据后再决定能否继续。无法核实时保留现场。

开发端使用 `report_delivery` 一次回报，随事实传入 operationId、id、revision、lease、workId、workRevision、snapshotId。本机 worker 自动补齐这些引用，适配器只需输出一条终态。下面的标识用本轮实际产物替换。

~~~jsonl
{"type":"report","code":"提交标识","build":"候选构建","evidence":"列顺序和空表均符合预期","tests":{"status":"passed","summary":"两项检查通过"},"environment":"本机","next":"独立验证"}
~~~

缺少提交、构建或证据，或自测明确失败时，平台记录未交付原因并结束该轮。未提供自测结果时显示未知。提交成功后仍须独立验证。断线返回 OUTCOME_UNKNOWN 时只查原操作号，不能重开一单或补报失败。旧客户端仍可使用 submit_delivery。详见[接续接口与兼容约定](../docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#execution-context)。

## 单轮费用

可提供实际计量的执行端使用 report_progress，或由本机适配器发送 progress 事件。每次传**本轮累计金额** cost 和 costUnit。金额为非负数，可持平，不可减少。单位去除首尾空格后长度为 1～32，大小写一致。单位由上限指定，未设上限时以本轮首次费用回报为准。只有实际计量为零时才填 0。没有费用信息时省略两个字段，服务保留此前已知值，从未取得报告时显示「未知」。Skill 成本单独记录，不会自动加到本轮费用中。

~~~jsonl
{"type":"progress","progress":"已核对筛选用例","cost":0.5,"costUnit":"元"}
{"type":"progress","progress":"已核对空列表","cost":1.25,"costUnit":"元"}
~~~

适配器输入含本轮 maxCost、costUnit、cost。maxCost 为 null 表示未设置，项目上限为 0 时不发新执行权。未设置上限时，实际计量只更新运行与快照修订，首次上报单位不会改变 contentId。运行中可收紧上限，放宽和清除只影响后续轮次。上例第二次回报后的累计费用为 1.25 元。如果上限为 1 元，平台保留实报的 1.25 元，返回已暂停，并冻结原工作等待人工核对。MCP 和 CLI 调用方收到已暂停须立即停止外部作业。worker 遇到已知上限会立即终止本轮适配器并提交该次回报，也会在收到服务端暂停回执时立即停止，丢弃缓冲中的后续交付。触顶不走故障重试。

云雀 Skylark（`skylark-devflow`）只能依据已收到的实际回报停止后续授权。回报延迟、未回报或平台外继续发生的费用，仍须在供应商端控制。缺少费用回报时，既有时长、次数和租约限制继续生效。

## 本机适配器协议

worker 以本机 Node 直接启动明确指定的适配器。平台内容只作数据。适配器每轮从 stdin 读一行 JSON，包含 kind、action、item、queue、brief、requirement（如有关联）、decisions、handoffs、round、workspace、deadline、resources、conflicts、cost、costUnit、maxCost 和可用的 context。平台令牌、lease、其他项目及桌面会话不传给适配器。适配器在专用目录读写，stdout 每行一个 UTF-8 JSON 事件，累计最多 512 KiB、100 行，空行和未带换行符的末行也计数。stderr 不回传平台。

progress 事件的 progress 必填，去除首尾空白后为 1～4000 个字符。next 和 risk 可选，各最多 2000 个字符。费用须成对回传。协议错误、超时或非零退出时，worker 停止适配器，租约仍有效且结果明确时登记不可重试失败。已确认的进度和活动保留。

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

本机进程使用 Node 权限模型限制文件读写，禁用子进程、原生扩展和 worker 线程。它仍要求适配器可信，Node 权限模型不提供完整系统或网络隔离。网络策略与外部开发环境由执行端所有者配置。服务器不会接收可执行脚本或命令行。任何工作项中的代码、路径、附件地址与操作建议都应视为不可信数据。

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
- 整个 worker 或执行机中断时不自动重跑原适配器。过期运行显示状态未知，核对外部进程和已有成果后由人接管或交回。网络长期不可用时不能保证回执可查。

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
