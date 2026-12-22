# DevFlow 外部执行端

客户端主动读取和领取。每位执行者使用自己的项目授权。服务端不会启动客户端、访问桌面会话、替执行者调用模型或部署代码。项目默认纯人工，混合模式按编号领取，全自动模式允许常驻或定时客户端领取下一项。

## 入口

需要 Node 24 和项目已安装的依赖。以下入口共用 [接口约定](../docs/交付/automation接口.md) 和同一个按主体裁剪的 MCP 工具目录。

| 场景 | 本机程序 | 输入与输出 |
|---|---|---|
| 已有 MCP 客户端 | Node 可执行文件，唯一参数为 connector/mcp.ts 的绝对路径 | stdio，仅协议消息。每次列工具与调用都重新读取当前项目授权 |
| 单项命令 | node connector/cli.ts tools 或 node connector/cli.ts 工具名 | 工具参数通过标准输入传入一个 JSON 对象。返回 JSON，失败时标准错误输出原因 |
| 常驻客户端 | node connector/worker.ts | 每个进程通过独立 MCP stdio 子进程主动取活，串行执行，多进程受项目并发上限约束 |
| 定时或单轮执行 | node connector/worker.ts --once | 最多领取一项，无活时退出。调度由外部运行环境负责 |

在「个人中心 → Agent 授权与运行」为每位主体分别授权。到期、撤权、暂停、接管、权限变更都会重新校验。只把项目 ID 和令牌交给该主体的连接器进程，令牌通过安全的进程环境注入。避免放进命令行、仓库、日志和工作项。CLI 的领取回包带临时执行权，调用方应私下保存。

| 环境变量 | 含义 |
|---|---|
| DEVFLOW_PROJECT | 项目 ID |
| DEVFLOW_TOKEN | 本项目单个 Agent 的独立令牌 |
| DEVFLOW_URL | 默认 http://127.0.0.1:5197 。仅接受本机 HTTP(S) 源，禁止重定向 |
| DEVFLOW_ADAPTER | 仅 worker 需要。事先审查的本机独立 .mjs 适配器绝对路径 |
| DEVFLOW_WORK_ROOT | 仅 worker 需要。已存在的独立工作目录绝对路径。每轮新建随机 job 目录，保留产物以供接续 |
| DEVFLOW_ACTIONS | 可选，英文逗号分隔的 plan、develop、fix、verify、maintain 子集。只收紧原权限 |
| DEVFLOW_POLL_MS | 空闲退避起点，默认 1000，范围 100 到 30000 毫秒。最长等待 30 秒 |
| DEVFLOW_TIMEOUT_MS | 单项本地时限，默认 3600000，范围 100 到 86400000 毫秒。仍受服务端期限和续租约束 |

## MCP 与 CLI 调用

读取 get_project_context 得到项目策略、本人授权、有效 Skill 版本和运行。空闲轮询传 includeRuns=false 可省略 MCP 返回中的运行历史。list_tasks 可按 kind、action、state、version 和 claimable 组合查询。cursor 为结果偏移，limit 默认 30，上限 100。get_work 读取单项和接续，另有 get_requirement、get_dependencies、get_bug、get_skill。受限依赖只返回数量。

写入要带稳定的 operationId。第一次领取使用 claim_task 的 kind、id、revision 或 claim_next 的可选 actions。领取返回 result 内的 run、item、lease。后续顶层 id、revision 指最新运行，业务参数放在 payload 中并使用目标对象的修订。每次更新后都应替换本地运行修订，包括心跳和中间进度。运行更新直接返回 result，业务动作返回 result.run 与 result.result。

- renew_execution 续租，report_progress 汇报事实，write_handoff 记录已做、未做和风险。过期后禁止续租或补交。
- plan_requirement 按当前需求修订拆分任务，dependsOn 引用同一份计划中的 key。单项开发可只拆一个任务。request_decision 与 request_assistance 释放当前执行槽，由责任人处理后重新核验、领取。原执行者已收到技术协助时，可以通过 claim_task 传 resumeReason 和最新业务修订，重新领取原任务。此操作不能解除其他等待。
- submit_delivery 交付候选，transition_work 可选提测，submit_verification 独立验证。report_bug 需同时持有 report 和当前工作执行权。submit_fix、submit_retest 用于修复和复测。complete_maintenance 提交维护证据。verify 不能验证自己的交付。
- release_execution 表示已停止外部作业并交还执行权。report_failure 报告已确认的失败，只有显式 retryable 才启用限次退避。失联或停止状态不明时保留原运行，由人核对后接管或交回。
- 超时先用 get_operation_result 携原 operationId 查回执，也可以按原内容和原标识重试。领取已结束时不再返回原 lease。空轮询无写入。不要用新标识猜测性重复交付。

## 本机适配器协议

worker 以本机 Node 直接启动明确指定的适配器。平台内容只作数据。每轮只读一行 JSON，包含 kind、action、item、queue、requirement（如有关联）、decisions、handoffs、round、workspace、deadline、resources 和 conflicts。平台令牌、lease、其他项目及桌面会话不传给适配器。适配器在专用目录读写，stdout 每行一个 JSON 事件，累计最多 512 KiB、100 行。stderr 不回传平台。

以下示例为维护工作，编号和修订取自实际输入的 item。

```jsonl
{"type":"progress","progress":"已完成筛选用例","next":"核对列序"}
{"type":"handoff","summary":"已核对筛选和列序","next":"归档结果","evidence":"回归用例 #7"}
{"type":"command","command":"maintenance.complete","payload":{"id":"MT-8","revision":2,"evidence":"空表与跨页筛选检查通过"}}
```

progress 和 handoff 为可选中间消息。command 只接受 [约定动作](../server/automation/contract.ts) 的业务参数。bug.create、requirement.comment、task.integrate 会继续本轮。其余可执行动作以及 {"type":"fail","reason":"检查失败","retryable":false}、{"type":"release","reason":"已核对工作区"} 为终止消息。必须恰好一个终止消息并以零退出才会提交该消息。适配器退出异常、协议不符或超时后保留现场并升级核对。单次交付的 operationId 由 worker 自动管理。

本机进程使用 Node 权限模型限制文件读写，禁用子进程、原生扩展和 worker 线程。它仍要求适配器可信，Node 权限模型不提供完整系统或网络隔离。网络策略与外部开发环境由执行端所有者配置。服务器不会接收可执行脚本或命令行。任何工作项中的代码、路径、附件地址与操作建议都应视为不可信数据。

## 中断与接续

- worker 运行期间，本机 MCP 子进程意外退出时，连接器按原项目与身份建立新会话。对结果未知的写入，先查原 operationId。查到回执即沿用，明确未找到才可原样重发。主动关闭连接不重启。单独使用 CLI 时由调用方保存 operationId。
- 适配器可连续输出 task.integrate 和 task.verify，两次均填写输入中同一任务的 revision。worker 只沿用本次提测回执确认的业务修订。requirement.comment 后的同需求动作遵循相同规则。其他客户端修改业务对象后仍须重新核对。已明确拒绝的动作在适配器退出后按原租约登记不可重试失败，授权失效或运行已变更时服务端拒绝回写。
- 主动 release 后 30 秒内本主体的自动轮询跳过当前项，其他主体可立即领取。验证端的等待只适用于当前提交和复验轮次。手工明确按编号领取仍依照既有权限。交接取自 get_work 的 handoffs，核对 round、workRevision、证据和剩余风险。任务的 assists 和 rounds[].checks 分别给出协助结果及逐条验证依据。
- 验证端报告故障后，真人独立复测驳回时，原修复端可重新领取返工。再次提交或要求复验后，验证端可按新轮次领取。原开发者已撤权、自动返工超限或外部进程状态未知时，须由人核对后交回。部分条款通过仍属当前验证轮次。
- 对于旧版运行，服务端会核对同一工作项的修订和交付、复验记录。历史证据不足时仍保留原接管或故障限制。请按当次工作区和构建核对后交回，客户端无需补写历史轮次。
- 整个 worker 或执行机中断时不自动重跑原适配器。过期运行显示状态未知，核对外部进程和已有成果后由人接管或交回。网络长期不可用时不能保证回执可查。

## 离线验收

测试入口为 tests/automation.test.mjs、tests/automation-pg.test.mjs 和 tests/automation-recovery.test.mjs。后两项复用协调线的独立 schema 与回环 API，在 connector 内建立测试专用临时工作目录。testing/export.mjs 仅用于本地验收，确定性地制造一次可复现的字段错误，再验证修复和退回。testing/slow.mjs 校验续租、停止和超时。testing/recovery.mjs 验证丢失响应和中间提测后的接续。这些测试脚本均只适用于受控的临时项目。
