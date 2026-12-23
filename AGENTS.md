# Prototype Instructions

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.

## DevFlow · 项目与文档管理

- 先读 [项目说明](README.md) 和 [文档导航](docs/文档导航.md#project-codes)，确认当前任务、分支、工作区、并行写入者与受影响的消费入口。只改本次负责范围，历史安排不自动恢复暂停项。
- DF 负责研发协作平台的业务事实、权限和验收。UXD 负责前端设计、控件、交互和画面对照。同一需求只设一个主责，跨专项通过原任务编号和章节链接交接。保留原任务编号、依赖、顺序及验收门槛。
- 专项目录用 `代码-专项名称`，根目录只维护 `代码-专项名称-册名.md` 四册，一级标题用 `代码 · 专项名称 · 册名`。需求写业务目标、边界与验收，开发任务写分解、接口、设计、验证与实施约束，开发记录写阶段结果、版本、证据、问题与未验项，协作接续覆盖更新当前范围、归属、缺口和下一入口。进度按原门槛和证据维护，不凭代码量或画面数量估分。
- 专项补充、接口、评审、分线联调和验收结果归入对应章节。禁止另建一份平行需求、交接、进度或分线报告。新任务先查已有编号与职责，导航只做索引。修改时同步关联章节、链接、锚点和工具入口。当前协作边界见 [DF 协作接续](docs/DF-研发协作平台/DF-研发协作平台-协作接续.md#owners)。
- 归并前保全原稿，历史证据放在所属专项 `历史归档/`，不改写原件。近期记录保留一个月，较早阶段按月转入 `历史归档/开发过程/YYYY-MM.md`，未解决事项继续在现行册可查。尚未实施的远期方案可放 `未来规划/`，不承担当前任务和进度。

## DevFlow · 设计与还原

- **设计稿只有一份**，位于 [UXD 设计稿](docs/UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html)。沿用用户确认的原「通用设计总览」外框 HTML，包括顶栏、左侧目录、搜索、主题、尺寸、翻页和缩放。新增页面在[画面目录](docs/UXD-前端设计与工作体验/设计稿/设计源文件/画面目录.js)末尾连续追加。保留已有页码、次序、深链、样式和交互。不得为新功能、新阶段、PM 或单个页面另开画册、单独索引或预览项目。
- 修改同一目录的可编辑页面源码、样式与样例。HTML 原稿、资源和历史版本可追溯。总览、交互页和逐屏索引由 `npm run design` 同源生成，`npm run check:source`、`npm run test:design` 核对一致性。仅需导出画册时用 `node scripts/export.mjs`。更新设计同步 DF、UXD 受影响的原章节。设计演示、前端实页、业务验收和生产发布分别记录。
- 八张参考图决定原页面骨架，ZELO UXD 决定布局密度、控件、配色和交互。复用原组件和横向主导航，不自行重设计。用协作空间与列表导出作通用样例。提案按影响与投入交叉筛选，优先级和来源独立呈现，避免将特定公司的指标或流程设成通用规则。

## DevFlow · 产品方向

- DevFlow 保留现有人工研发流程，人与外部 Agent 在同一需求、任务、看板和 Bug 上协作、交接、接管。平台保持客户端和模型中立，不自研编程 Agent，核心流程不依赖平台配置模型密钥。
- 已确认的目标包括全自动开发工作流。一个真人 PM 可管理多个外部 Agent。获授权的执行端持续自动接需求、拆分、开发、维护更新、修复 Bug、测试返工、交付并回写进度，无需 PM 逐单发指令。保留人工和混合协作方式。
- 首选外部执行端通过 MCP 主动取活，CLI 和 API 复用同一套权限与业务规则。自动取活由常驻或定时运行的外部客户端驱动。平台主动调度和启动客户端属于后续可选能力，依赖客户端支持和明确委托。接入 MCP 本身不授予平台控制桌面会话的能力。
- 评估协作功能时，优先看 PM 和开发双方实际少做了哪些事、少等了几轮。尽量复用日常工作已产生的信息，避免为提效新增填表、重复汇报、逐项确认或额外的交接步骤。
