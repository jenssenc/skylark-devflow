<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/skylark-bilingual-dark.svg">
  <img src=".github/media/skylark-bilingual-light.svg" alt="云雀 Skylark（Skylark DevFlow）" width="220">
</picture>

# 云雀研发平台（Skylark DevFlow）

**面向团队与多 Agent 协同的自动化研发工作台**

[![Version](https://img.shields.io/badge/Version-v0.2.3-0F766E.svg)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.12-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](package-lock.json)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000.svg)](server/api.ts)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg)](src/App.tsx)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1.svg)](server/migrations/)
[![MCP](https://img.shields.io/badge/MCP-stdio-7C3AED.svg)](connector/README.md)

**简体中文** · [English](README.en.md)

[核心定位](#core-positioning) · [实机工作流](#live-workflows) · [系统架构](#architecture) · [工程不变量](#invariants) · [快速启动](#quick-start) · [接入外部 Agent](#agent-connector)

</div>

---

<a id="core-positioning"></a>

## 为什么是云雀研发平台？

> **编程 Agent 解决代码生成；云雀（Skylark DevFlow）解决团队与多 Agent 如何安全、受控、可核验地完成从需求到上线的真实研发交付。**

传统研发管理工具只面向人工点选，很难接住高并发的自主执行端；零散的 Agent 脚本与对话工具擅长写代码，却缺少项目级权限边界、验收门禁、版本追溯与人工接管现场。**云雀（Skylark DevFlow）** 是一套 **客户端与模型中立的多人多 Agent 研发协作工作台**：真人 PM、研发、测试与获授权的外部 Agent（MCP / CLI / Worker）在同一张需求看板、任务队列、缺陷流转与版本发布门禁上协作；项目无需配置模型密钥，不接入任何 Agent 也可完整走完人工研发流程。

| 维度 | 传统研发管理工具 | 零散编程 Agent 脚本 | **云雀（Skylark DevFlow）** |
| :--- | :--- | :--- | :--- |
| **协作范式** | 人工逐项点选状态与手工同步进度 | 对话框 + 命令行孤岛，缺少全局看板与交接记录 | **Web 工作台 + 外部执行端（MCP / CLI / Worker）双模同台协作** |
| **模型与客户端** | 无原生 Agent 执行契约 | 绑定单一模型或厂商私有运行时 | **客户端与模型完全中立**，接入 Claude Code / Codex / Cursor 或自研适配器 |
| **权限与写库安全** | 仅校验人工界面操作 | 易越权改单、重复提交或覆盖他人成果 | **统一服务端 RBAC、按主体裁剪工具目录、修订乐观锁、租约与幂等回执** |
| **质量与人工兜底** | 纯人工推进，缺少自动化提效 | 缺少独立复测、产品验收与发布门禁 | **纯人工 / 混合 / 全自动渐进演进；交付与复验分离，随时暂停或人工接管** |

### 一库双态：同一套项目事实同时为人与外部 Agent 服务

| 视角 | 平台提供的正式能力 | 治理与运行边界 |
| :--- | :--- | :--- |
| **面向外部 Agent · 标准化执行契约** | 通过 **MCP stdio / CLI / Watch / 常驻或定时 Worker** 主动获取项目知识、需求上下文、任务队列与实时收件（`devflow://inbox`），按授权完成拆分、开发、求助、修复、独立复验与托管交付核对 | 服务端按项目、职责、知识范围、执行时限与并发预算实时裁剪工具目录；绝不拉起桌面会话、不代调模型；交付者不可自行完成独立复验 |
| **面向团队成员 · 完整研发工作台 GUI** | 覆盖需求池、AI 提案矩阵、需求看板（看板拖拽 / 列表 / 甘特表 / 放大窗口）、提测时间范围筛选与 `.xlsx` 导出、子任务编辑、Bug 大屏缩放预览、版本发布检查与可选工时模块 | 随时监督执行队列、答复决策、调整排期或人工接管；零 Agent 亦可作为完整人工研发管理平台独立运行 |

---

<a id="live-workflows"></a>

## 实机研发工作流

以下界面均截取自本地真实运行的工作区（内置「协作空间」样例项目，覆盖需求、提案、甘特表、多 Agent 授权与版本门禁）。

### 1. 需求看板、提测时间检索与一键导出 Excel

看板视图支持空白区按住鼠标左键左右拖拉、持久化记忆 **看板 / 列表 / 甘特表** 视图与一键放大窗口；工具栏提供 **提测时间区间筛选**（支持本周 / 下周 / 本月 / 自定义起止日期与跨全部版本查询）并一键导出真实 `.xlsx`（自动携带版本排期、预计/实际提测日、预估与实际工时及子任务明细）。

<p align="center">
  <img src=".github/media/skylark-board-overview.png" alt="云雀研发平台需求看板、提测时间筛选与 Excel 导出" width="100%">
</p>

### 2. 从需求拆解、排期追踪到多 Agent 授权与版本发布

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>需求详情、原型规则与子任务协作</strong></p>
      <p>支持 Markdown 富文本、<code>@</code> 提醒与 <code>#</code> 引用跳转、HTML 交互原型与规则对照、验收条款覆盖核查，以及子任务拆分与编辑（创建人、项目管理员或平台管理员可随时维护）。</p>
      <img src=".github/media/skylark-req-detail.png" alt="云雀需求详情、验收条款与右侧子任务协作" width="100%">
    </td>
    <td width="50%" valign="top">
      <p><strong>需求甘特表与提测排期追踪</strong></p>
      <p>按版本或跨全部版本查看预计提测日、实际提测节点与逾期/晚于发布风险，支持窗口放大与只看风险聚焦，并与可选工时排期模块松耦合联动。</p>
      <img src=".github/media/skylark-gantt.png" alt="云雀需求甘特表与提测风险排期视图" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p><strong>多 Agent 细粒度授权与执行队列</strong></p>
      <p>按项目签发独立执行端令牌，细粒度配置能力范围、项目知识可见层级、托管分支与并发限制，实时监控活跃运行、离线预检与人工接管入口。</p>
      <img src=".github/media/skylark-agent-auth.png" alt="云雀 Agent 授权、执行队列与接入配置" width="100%">
    </td>
    <td width="50%" valign="top">
      <p><strong>版本发布须知、检查门禁与上线登记</strong></p>
      <p>集中维护版本发布须知与多人签收、执行发布前检查（验收、独立验证、阻塞缺陷与回退核对）、运行只读版本预演与提交号反查，仅登记真实已发生的上线事实。</p>
      <img src=".github/media/skylark-versions.png" alt="云雀版本管理、发布须知与发布检查门禁" width="100%">
    </td>
  </tr>
</table>

---

<a id="architecture"></a>

## 系统架构

云雀采用四层清晰解耦架构：顶层双模协作入口共享统一的鉴权与契约治理平面，核心领域引擎由 Node 24 直接运行 TypeScript/Fastify 服务，工时模块支持按项目开关或物理移除，前端实页与 102 屏 UXD 设计总览同源校验。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/media/skylark-devflow-arch-dark.svg">
    <img src=".github/media/skylark-devflow-arch-light.svg" alt="云雀 Skylark DevFlow 分层架构图" width="100%">
  </picture>
</p>

---

<a id="invariants"></a>

## 核心工程不变量

| 工程不变量 | 具体实现与强制边界 |
| :--- | :--- |
| **人机同一业务规则** | 人工页面、MCP、CLI 与 Worker 全部走同一套服务端命令与权限检查；前端状态、模型输出与缓存绝不授予权限。项目无需配置模型密钥，无 Agent 时仍可完整走完人工流程。 |
| **严格职责分离与防自审** | 草稿、排期、开发交付、独立复测、产品验收与生产发布登记严格分离；同一主体（含同一签发人下的关联执行端）不可自交自验；关键决策与上线批准保留真人确认边界。 |
| **幂等回执与修订乐观锁** | 所有状态变更绑定 `operationId` 与载荷摘要，结合实体 `revision` 乐观锁与执行权租约（Lease Fencing）；网络断线、撤权或超时后按原操作号查询回执，禁止换键盲目重发。 |
| **双层治理与最小知识暴露** | 平台管理员与项目管理员权限分离（如项目级组件圆角仅平台管理员可设）；支持多选项目角色与自定义角色；外部 Agent 仅可读取获准范围内的项目知识、Skill 与媒体附件，凭据永不入库或回传日志。 |
| **工时可移除与设计同源** | 工时与排期模块（`server/wh/`、`src/wh/`）支持项目级关闭、`DEVFLOW_WH=off` 整实例停用或物理移除，核心领取、交付与手动提测日零依赖；102 屏 [设计总览](docs/UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html) 由单一源码导出并自动化比对。 |

---

## 仓库结构与技术栈

**Node.js 24.12+ · TypeScript 5.9 · Fastify 5 · React 19 · Vite 8 · TanStack Query · UIArc · Zod 4 · PostgreSQL 17 · MCP SDK**

```text
src/
  work/            # 需求看板、列表、甘特表、需求池、迭代记录、我的任务、讨论、个人中心与 Excel 导出
  extra/           # AI 提案、Bug 管理（富文本与大屏缩放图片预览）、版本管理、Skill 与 Agent 授权
  wh/              # 可选研发工时、按事项估时/实报、预排与报表（可独立关闭或移除）
  ImageZoomStage.tsx / MediaPreviewDialog.tsx / ui.tsx / client.tsx   # 共享交互、UIArc 桥接与 SSE 客户端
server/
  work/            # 需求、子任务（含拆分与编辑）、决策、讨论与交付依据引擎
  extra/           # 提案评审、缺陷全流程、版本检查门禁、发布预演与 Skill
  automation/      # Agent 队列、租约保护、自主拆分/协作/续领、托管交付与维护故障转修复
  wh/              # 可选工时与排期服务端（通过 optional-hours.ts 隔离）
  migrations/      # 顺序摘要校验 SQL 迁移（001～021）
  xlsx.ts / requirement-export.ts / knowledge.ts / permissions.ts / projects.ts
connector/
  mcp.ts / cli.ts / watch.ts / worker.ts / awf/   # 外部执行端 MCP stdio、CLI、监听与常驻/定时 Worker
docs/
  DF-* / UXD-* / WH-* / AWF-*                     # 四册专项文档与 102 屏唯一 UXD 设计总览
tests/
  *.test.mjs / *.e2e.mjs                          # 隔离 PG 集成测试、RBAC、连接器契约与 Playwright E2E
```

> **品牌与兼容约定**：仓库与产品品牌统一为 **云雀（Skylark）** / `skylark-devflow`；内部包名、环境变量前缀（`DEVFLOW_*`）、数据库表前缀（`df_*`）与既有存储键保持 `devflow` / `DevFlow` 兼容，保障存量数据与配置无缝升级。

---

<a id="quick-start"></a>

## 快速启动

前置依赖：**Node.js >= 24.12** · **npm** · **PostgreSQL 17**（macOS 或 Linux；若 PG 工具不在 `PATH`，通过 `DEVFLOW_PG_BIN` 指定）。

### 1. 本机一键开发体验

```bash
git clone https://github.com/jenssenc/skylark-devflow.git
cd skylark-devflow
npm ci
npm run dev
```

开发服务自动在 `.devflow/db17` 初始化项目私有 PostgreSQL 集群（Unix 套接字连接，不开启 TCP 监听），无需手动建库：

- **产品工作区**：http://127.0.0.1:5196/（API 服务运行于 `127.0.0.1:5197`，仅监听 `127.0.0.1`）
- **静态设计总览**：http://127.0.0.1:5196/design/index.html#board&mode=both

首次进入点击 **「进入本地工作区」** 即可体验预置的「协作空间」样例（推荐打开 `PM-84` 沿 `P-018`、`PM-118`、`BUG-03` 与 `1.7.0` 走一遍完整研发链路），也可在顶栏切换到 **「新项目」** 从空白开始。修改 `demo` 密码后会自动关闭免密入口。

### 2. 本机团队多账号与隔离样例模式

```bash
# 团队多账号联调（端口 5200，独立库 devflow_team，关闭免密登录）
npm run team

# 隔离样例核对（端口 5198，独立本机 schema，拒绝外接库及生产模式）
npm run review
```

团队模式首次初始化会将各测试角色账号清单写入 `.devflow/团队账号.md`（仅文件所有者可读写，切勿入库或截图外传），可分别用 `admin`、`manager`、`product`、`developer`、`tester`、`release`、`member` 登录核验权限差异。

### 3. 生产部署与数据边界

完整配置模板见 [.env.example](.env.example)。正式环境运行前先构建，再以单进程启动（默认关闭免密登录）：

```bash
npm ci
npm run build
NODE_ENV=production npm start
```

生产上线边界清单：
- **数据库与引导**：通过 `DEVFLOW_DATABASE_URL` 连接专用 PostgreSQL 17 库（库名以 `devflow` / `devflow_` / `devflow-` 开头，不带查询参数）；首次空库通过进程环境提供 `DEVFLOW_ADMIN_USER`、`DEVFLOW_ADMIN_PASSWORD`（10～128 位）初始化管理员后立即移除引导密码。
- **HTTPS 与子路径反代**：配置 HTTPS 的 `DEVFLOW_ORIGIN`（如需挂载子路径如 `/skylark`，同步设置 `DEVFLOW_BASE_PATH=/skylark`）；同机反向代理终止 TLS、透传外部 `Host`、关闭 `/api/projects/` 下 SSE 流缓冲；健康检查接口为 `GET /api/health`。
- **精简运行包与迁移**：按 [服务端运行清单](scripts/runtime-files.mjs) 打包服务端与 `dist/client/`；服务启动顺序校验 [server/migrations/](server/migrations/) 摘要，升级前先备份专用库并在隔离库演练迁移，禁止将演示库直接转为正式团队库。
- **可选模块与保留策略**：启动前设 `DEVFLOW_WH=off` 可整实例停用工时与排期；可通过 `DEVFLOW_UNUSED_UPLOAD_DAYS` 设定未引用附件的定时清理周期（默认永久保留）。

---

<a id="agent-connector"></a>

## 接入外部 Agent 执行端

在顶栏 **「Agent 授权」** 为每个外部执行端分别签发本项目独立令牌，并在需要时于「Skill 管理 → 项目知识」维护业务规则与「Agent 视角」预览：

1. **配置协作模式**：项目默认纯人工；混合模式允许执行端按编号领取；全自动模式允许常驻或定时 Worker 持续主动取活。
2. **接入 MCP 客户端（推荐）**：在 Claude Code、Codex、Cursor 等客户端添加 stdio MCP 服务，启动命令为 `node`，参数为 `connector/mcp.ts` 的绝对路径，并通过安全环境注入 `DEVFLOW_PROJECT`、`DEVFLOW_TOKEN` 与 `DEVFLOW_URL`（远端服务强制 HTTPS）。
3. **CLI 检查与监听**：
   ```bash
   node connector/cli.ts tools
   node connector/cli.ts get_project_context
   node connector/cli.ts listen
   ```
4. **常驻 / 定时 Worker**：配合已审查的本地适配器运行 `node connector/worker.ts`（或加 `--once` 配合外部定时器单轮执行），支持默认 `sandbox` 沙箱与受控 `trusted` 模式。

详细协议参数、实时收件、沙箱边界、托管交付与联验说明见 **[connector/README.md](connector/README.md)**（[项目知识读取](connector/README.md#project-knowledge) · [自主执行与预检](connector/README.md#awf-planning) · [双 MCP 并发基准](connector/README.md#agent-bench)）。

---

## 验证、工程命令与文档治理

### 常用工程命令

| 命令 | 用途 |
| :--- | :--- |
| `npm run check` | TypeScript 全量类型检查（`tsc --noEmit`） |
| `npm run build` | 构建浏览器产物 `dist/client/` 与静态资源托管契约（`dist/server/index.js`、`dist/.openai/hosting.json`） |
| `npm run test:unit` | 运行服务端、RBAC、工时、导出、连接器等单元与集成测试（隔离临时 PG schema） |
| `npm run test:sites` | 校验构建产物与 Sites 静态资源 Worker 契约 |
| `npm run test:design` | 校验 102 屏设计稿浅深主题、多档宽度与交互回归 |
| `npm run test:all` | 全量验收流水线：文档校验、类型、设计源、构建、全部单测与浏览器 E2E、45 画面对照报告（`.runtime/qa/index.html`） |
| `node --test tests/production.check.mjs` | 独立目录离线生产安装、非超级用户专用 PG、本机 HTTPS 登录、跨窗实时同步与重启验证 |
| `npm run benchmark` | 本地基准测试（加 `-- --agents` 测双 MCP 并发与快照对账） |
| `npm run design` / `npm run check:source` | 从唯一 UXD 源生成画册、交互稿与逐屏索引并核对一致性 |
| `npm run docs:new -- 代码 "专项名称"` | 按 [四册模板](templates/project/) 初始化新专项并登记索引（加 `--dry-run` 预览） |
| `npm run docs:check` | 离线校验专项代码、四册完整度、相对链接、显式锚点与设计画面编号 |
| `npm run db:stop` | 关闭本项目私有 PostgreSQL 集群（确保所有服务与测试停止后使用） |

### 协作规范与文档入口

- **治理规则**：所有协作者与 AI 开发助手共用 [AGENTS.md](AGENTS.md#product-governance)（[CLAUDE.md](CLAUDE.md) 同步引用）；新开专项与交接遵循 [立项规则](AGENTS.md#new-project) 与 [更新记录维护规范](AGENTS.md#platform-changelog)。
- **专项文档**：全部四册索引见 [docs/文档导航.md](docs/文档导航.md#project-codes)，涵盖 [DF · 研发协作平台](docs/DF-研发协作平台/DF-研发协作平台-需求.md)、[UXD · 前端设计与工作体验](docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-需求.md)、[WH · 研发工时与投入分析](docs/WH-研发工时与投入分析/WH-研发工时与投入分析-需求.md) 与 [AWF · 外部 Agent 自主协作工作流](docs/AWF-外部%20Agent%20自主协作工作流/AWF-外部%20Agent%20自主协作工作流-需求.md)。
- **设计总览与验收证据**：[102 屏设计总览](docs/UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html) · [逐屏画面索引](docs/UXD-前端设计与工作体验/设计稿/画面索引.md) · [本机验收与边界](docs/DF-研发协作平台/DF-研发协作平台-开发记录.md#local) · [需求验收对照](docs/DF-研发协作平台/DF-研发协作平台-开发记录.md#coverage)。
- **组件来源与许可**：界面复用 UIArc / ZELO 组件体系，映射与原许可见 [组件尺寸与映射](docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md#components) 与 [vendor/zelo/LICENSE](vendor/zelo/LICENSE)。
