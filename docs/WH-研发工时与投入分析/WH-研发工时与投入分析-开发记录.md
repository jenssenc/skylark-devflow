# WH · 研发工时与投入分析 · 开发记录

[文档导航](../文档导航.md#project-codes) · [专项规则](../../AGENTS.md#product-governance) · [需求](WH-研发工时与投入分析-需求.md) · [开发任务](WH-研发工时与投入分析-开发任务.md) · [协作接续](WH-研发工时与投入分析-协作接续.md)

## 阶段记录

<a id="gantt"></a>
### 2026-12-24 · WH-11 需求看板甘特表实现与 WH-10 交互优化

完成 `WH-R14` 需求规格、第 89 屏设计稿与正式产品前端实现，并按用户反馈优化 `WH-10` 详情按钮位置与预计提测浮层日历。

- **需求与文档**　在[WH 需求](WH-研发工时与投入分析-需求.md#gantt)新增 `WH-R14`，明确版本范围、北京时间自然日窗口、风险口径、缺失日期处理与评审走查，同步登记[WH-11 任务](WH-研发工时与投入分析-开发任务.md#gantt)、协作接续、UXD 四册及导航索引。
- **统一画册与产品实现**　沿用原[画册外框](../UXD-前端设计与工作体验/设计稿/设计源文件/DevFlow-画册源码.html)（SHA-256 不变）顺接第 89 屏 `#wh-gantt`。产品端新增[日期口径模块](../../src/wh/ganttModel.ts)与[甘特表视图](../../src/wh/Gantt.tsx)，直接复用[需求甘特表.css](../UXD-前端设计与工作体验/设计稿/设计源文件/需求甘特表.css)，接入[需求看板](../../src/work/Board.tsx)、[路由](../../src/App.tsx)与[详情返回上下文](../../src/work/context.tsx)，支持 `#gantt` 与 `#wh-gantt` 访问、全部版本对照、只看风险、按周翻页、窗口外定位、历史版本自动锚定与返回焦点还原，无数据库迁移。
- **WH-10 交互优化**　在[需求详情](../../src/work/Iteration.tsx)中将「领取需求」移回下方操作栏首位，「预计提测」与「实际提测」放到「涉及范围」同行。将[选日控件](../../src/wh/TestDateField.tsx)改为点击直接弹出固定定位的紧凑日历浮层（顶部带今天、明天与清除，下方直接展示 UIArc 日历），点击列表单元格不再撑开表格列。
- **本机验证**　`npm run check`、`npm run build`、`npm run test:sites`（4/4）、`npm run docs:check`、`npm run check:source`、`npm run test:design`（6/6，含 89 屏浅深色与编辑源）、[甘特表单元测试](../../tests/wh-gantt.test.mjs)（3/3）、[甘特表真实 PG 浏览器测试](../../tests/wh-gantt.e2e.mjs)（1/1）及[提测日期端到端测试](../../tests/wh-test-date.e2e.mjs)（1/1）全部通过。
- **验证边界**　当前仅在本机隔离数据库与浏览器模拟视口核对，未在实体手机、读屏软件或生产团队库验证，尚未推送或发布。

<a id="test-date"></a>
### 2026-12-24 · WH-10 开发排期

确认需求层一个可选日期，复用 DF 的需求修订和工作台。02 列表用于排序和改期，从 14 选未领取需求核对快捷选日，20 沿用原待办。工时和月报不增加填写项。已从同一设计源导出 88 屏，文档和设计源检查通过。在浏览器中从 02 列表按日排序、修改 PM-84，进入 PM-89 领取并选择明天，详情正确显示。

- 业务依托 [DF 需求命令](../../server/work/requirements.ts)、[联调记录](../../server/work/model.ts)和项目事务。新增字段向后兼容，无数据库迁移。领取与选日同时保存。变更写入需求记录，铃铛按需求合并为最新一条未读，查阅只清本人。实际提测以最后一项联调或整单联调为准。返工后的新提测覆盖详情展示时间，历次记录可查。未走提测操作的旧单不补造时间。
- [WH 选日控件](../../src/wh/TestDateField.tsx)复用 UIARC 日历，按[日期规则](../../src/wh/testDate.ts)计算风险。手机上标题和日期并排。需求负责人或有排期权限的项目 PM、项目管理员可维护。Agent 有有效协调执行权时，在 plan_requirement 拆分中选填 expectedTestDate，不给子任务增加填项。
- [隔离 PG 与日期测试](../../tests/wh-test-date.test.mjs)覆盖跨日、无效日期、空值排序、重复提交、权限、并发、两个 PM 的已读隔离、联调与返工。[浏览器测试](../../tests/wh-test-date.e2e.mjs)使用两个身份验证实时同步和手机操作。[执行端测试](../../tests/automation.test.mjs)验证协调 Agent 连同拆分写入、无效日期及绕过执行权时拒绝。
- 2026-12-24 本机结果。文档链接、设计导出与同源校验、类型检查和前端构建通过。88 屏浅深两套和 88 个可编辑源画面核对通过，画册 5 项通过。工作项、工时、自动化、连接器、工作台模型及队列相关回归 106 项通过。改期、列表返回和角色浏览器等联合检查 16 项通过，两组结果含重复用例，不累计计数。
- 验证只在本机隔离项目和浏览器模拟视口进行，未使用团队数据，未对外推送或发布。

### 2026-12-24 · WH-01～09 全量复查与缺陷修复

对照[WH 需求](WH-研发工时与投入分析-需求.md)、[开发任务](WH-研发工时与投入分析-开发任务.md)及[76～87 交互源码](../UXD-前端设计与工作体验/设计稿/设计源文件/DevFlow-页面源码.html)逐文件复核后端、导出、前端与集成入口，定位并修复 14 项问题：

| 类别 | 修复内容与证据 |
|---|---|
| 服务端与导出 | `dateSchema` 增加真实日历校验（修复 `2026-02-31` 等非法日期触发 `500`）；修复「整月」导出（`entire: true`）仍将旧筛选带入 `每日工时` 与 `agentRuns` 的缺陷；导出校验新增 `expectedLocked`，拦截首次封存（`v1` 填报中→已封存）状态漂移；修复 `aggregateAgentRuns` 读取 `run.updated`/`checkedAt`、去重后合并并行历时并标注跨月未摊派；[工作簿生成器](../../server/wh/xlsx.ts) 将 `合计` 行移出 `<autoFilter>`，`月度汇总` 补齐 `未填工作日` 列、`需求投入` 补齐月度合计行，`scopeDesc` 补齐需求条件。 |
| 权限与回执恢复 | [api.ts](../../src/wh/api.ts) 新增 `canWh` 与按月生效规则计算函数，前后端授权口径统一；[ReceiptStatus.tsx](../../src/ReceiptStatus.tsx) 核对个人中心待核对操作号时兼容回查 `/api/wh/operations/:projectId/:operationId`；[InlineHours.tsx](../../src/wh/InlineHours.tsx)、[tasks.tsx](../../src/work/tasks.tsx)、[bugs.tsx](../../src/extra/bugs.tsx)、[Mine.tsx](../../src/work/Mine.tsx) 修复交付/修复/维护完成后工时失败时重试入口丢失、弹窗重载及规则未就绪丢工时问题。 |
| 前端 12 屏与入口 | [versions.tsx](../../src/extra/versions.tsx) 补齐设计稿「版本投入」按钮并直达 `#wh-versions/<version>`；跨项目同名需求下钻新增 `detailProjectId` 避免错位且返回保留原筛选；[WhDetail](../../src/wh/DetailEstimate.tsx) 切回单月结果时展示生效筛选提示与一键清除；[WhWeek](../../src/wh/Week.tsx) 跨月周表按各自月度折算人天与步长；[WhEntry/WhDraft](../../src/wh/Entry.tsx) 增加切日防陈旧提交及已忽略项恢复；[WhSettings](../../src/wh/ExportSettings.tsx) 规则生效月份锚定当前月并开放未来 2 个月选项。 |
| 回归验证 | `npm run check`、`tests/wh.test.mjs`（6/6 含非法日期、整月导出、首次封存冲突、`updated` 与跨月运行新断言）、`CI=1 npm run build`、`npm run test:sites`（4/4）、`tests/wh.e2e.mjs`（1/1）全部通过。 |

### 2026-12-24 · WH-01～09 本地全栈实现与验收

按[WH 需求](WH-研发工时与投入分析-需求.md)、[任务顺序](WH-研发工时与投入分析-开发任务.md#plan)及 [76～87 设计稿](../UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html#wh-week)完成数据库迁移、服务端接口、真实 Excel（`.xlsx`）工作簿生成与 12 个实页接入，复用[设计样式](../UXD-前端设计与工作体验/设计稿/设计源文件/工时.css)与 ZELO 控件。

| 检查 | 结果与复核入口 |
|---|---|
| 数据与权限 | [迁移 007](../../server/migrations/007_workhours.sql) 建立 `df_work_hour`、`df_work_hour_history`、`df_work_hour_rule`、`df_work_hour_month`、`df_work_hour_estimate`、`df_work_hour_op`。在[权限定义](../../server/permissions.ts)新增 `wh_log`、`wh_summary`、`wh_detail`、`wh_export`、`wh_admin` 五项细粒度许可，外部 Agent 访问全部 WH 接口返回 `403`。 |
| 服务端与导出 | [工时服务](../../server/wh/index.ts)、[口径模型](../../server/wh/model.ts)与[工作簿生成器](../../server/wh/xlsx.ts)支持单笔/多笔/批量写入与幂等回执、跨项目同日 24 小时上限（不泄露他项目名称）、修订冲突、封存冻结人天、重开原因与新报表版本、六表真实 `.xlsx` 生成（纯文本防公式注入、冻结表头、自动筛选与导出说明）。 |
| 前端 12 屏与入口 | [工时模块](../../src/wh/index.tsx)按 76～87 屏实现周表、登记、工作记录补录、五类统计报表、单需求投入、历史估时、Excel 导出预览与下载、规则与月度封存，并接入[我的任务](../../src/work/Mine.tsx)、[迭代详情](../../src/work/Iteration.tsx)、[需求评估](../../src/work/requirements.tsx)、[任务交付](../../src/work/tasks.tsx)与[Bug 修复](../../src/extra/bugs.tsx)；交付与工时分别使用独立操作号，互不重放。 |
| 隔离 PG 回归 | [WH 集成测试](../../tests/wh.test.mjs) 6/6 通过：覆盖一天多笔与幂等重放、PM-84 38h/36h/+58.3% 与 BUG-03 去重、规则边界与跨项目 24h 上限、五类自定义角色撤权与 Agent 拒绝、六表 `.xlsx` 解压复算与公式前缀转义、并发封存冲突、多币种 Agent 费用与历史估时中位数。 |
| 浏览器实页 | [WH 端到端测试](../../tests/wh.e2e.mjs)通过：覆盖 1440 桌面与 390px 窄屏浅深色、周表键盘录改、下钻返回、真实 `.xlsx` 下载、封存后锁定及返回原待办；并在本机 `5196` 实页核对周表、登记、五类统计与规则页无报错，已修正空选项下拉占位文案。 |
| 整仓校验 | `npm run docs:check`、`npm run check`、`npm run check:source`、`npm run build`、`npm run test:sites`（4/4）及 `tests/admin.test.mjs`、`tests/integration.test.mjs` 联动回归通过。 |

### 2026-12-24 · WH-R01～12 设计评审

以本机 main 的 be3b18d 和在途画稿为基线，接续 [76～87](WH-研发工时与投入分析-需求.md#screens)。[画册外框](../UXD-前端设计与工作体验/设计稿/设计源文件/DevFlow-画册源码.html)沿用原件。[交互 HTML 源码](../UXD-前端设计与工作体验/设计稿/设计源文件/DevFlow-页面源码.html)保留可复用控件、示例数据和计算逻辑，[独立样式](../UXD-前端设计与工作体验/设计稿/设计源文件/工时.css)仅供设计稿加载。

| 检查 | 结果与复核入口 |
|---|---|
| 顺序与外框 | [画册回归](../../tests/design.e2e.mjs)核对外框摘要、需求编号、75 翻到 76 和 87 回到 01。整册 87 屏浅色、深色与可编辑源码对照通过，原 46～75 连续操作通过。调整登记类型和统计截止月后，12 屏各三种渲染重新比对通过。 |
| 研发登记 | Chrome 从我的任务进入周表，样例 28 小时，新增 1.25 后为 29.25。输入 25 被拒绝且保留原值，补录 0.75 后合计 30。多笔格可查两次投入。 |
| 月表与预览 | 从人员汇总筛选林悦，预览工时明细与工作簿范围。切换 11 月显示已封存。12 月样例封存后周表禁止修改。 |
| 需求追溯 | 本机画册从 76 → 79 → 81 → 82，PM-84 累计 38 小时，点缺陷修复的 3 小时查到 3 条记录。 |
| 尺寸与来源 | 1440、1280 与 390 宽度检查画布溢出。窄屏周表保留事项列，初次进入可见当天。用 npm run design 导出，npm run check:source 检查可编辑源与离线稿，npm run docs:check 核对跨册链接。 |

## 问题、反例与复盘

演示身份可同时走查本人、管理者和月度管理员。页面内切换保留输入，刷新或在画册目录重新加载时恢复样例。样例只预览工作簿范围、表头与内容。生产数据、持久化、同步冲突、撤权、文件下载、调整后审计和月度封存事务均留待 [WH 实施验收](WH-研发工时与投入分析-开发任务.md#acceptance)。浏览器模拟窄屏，尚未在实体手机或读屏软件上验证。
