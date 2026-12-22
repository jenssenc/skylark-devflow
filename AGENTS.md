# Prototype Instructions

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.

## DevFlow 设计阶段

- 项目独立存放于下载目录。用八张参考图决定页面骨架，ZELO UXD 决定细节并复用其组件。
- 先交付专项文档和可编辑的 HTML 设计稿。业务接口、真实数据、模型、凭据、部署均留到产品实现阶段。
- 修改设计后同步两份专项的任务、记录及接续，校验总览、交互稿、源码三者一致。
- 参考图只沿用页面结构和操作方式。提案按影响与实施成本交叉筛选，优先级、来源独立呈现。其他模块、说明、导入样例与验收清单也应适用于不同团队，避免把参考公司的客户分类、经营指标和专属流程做成默认规则。通用版参考稿与核对清单在 `docs/交付/通用设计/`，和原稿分开维护。

## DevFlow 产品方向与当前阶段

- DevFlow 保留现有人工研发流程，人与外部 Agent 在同一需求、任务、看板和 Bug 上协作、交接、接管。平台保持客户端和模型中立，不自研编程 Agent，核心流程不依赖平台配置模型密钥。
- 已确认的目标包括全自动开发工作流。一个真人 PM 可管理多个外部 Agent。获授权的执行端持续自动接需求、拆分、开发、维护更新、修复 Bug、测试返工、交付并回写进度，无需 PM 逐单发指令。保留人工和混合协作方式。
- 首选外部执行端通过 MCP 主动取活，CLI 和 API 复用同一套权限与业务规则。自动取活由常驻或定时运行的外部客户端驱动。平台主动调度和启动客户端属于后续可选能力，依赖客户端支持和明确委托。接入 MCP 本身不授予平台控制桌面会话的能力。
- 用户已明确开始产品开发，由协调对话与五个独立开发对话同步推进。第一优先按已有 45 个设计画面实现正式页面，沿用布局、密度、控件、主题和交互，通用化样例使用协作空间与列表导出。不要擅自重设计或把新 PM 概念替换进现有主导航。原设计稿独立保留。产品协作接口与写入范围见 `DEV-COORDINATION.md`。
