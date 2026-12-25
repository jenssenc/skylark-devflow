# 云雀 Skylark（`skylark-devflow`）

云雀（Skylark，Git 仓库名 `skylark-devflow`，代码与环境兼容标识沿用 `DevFlow` / `devflow`）是给产品、研发和测试共用的项目工作区。PM 把目标、版本与验收条件写在需求里，成员和获授权的外部 Agent 在同一张看板领取、协作、返工和交付。没有 Agent 时可以走完人工流程。项目无需配置推理模型。

[GitHub 仓库（skylark-devflow）](https://github.com/jenssenc/skylark-devflow) · [专项导航](docs/文档导航.md) · [技术架构](docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#architecture) · [验收与边界](docs/DF-研发协作平台/DF-研发协作平台-开发记录.md#local) · [接入外部执行端](connector/README.md) · [设计总览](docs/UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html)

```sh
git clone https://github.com/jenssenc/skylark-devflow.git
cd skylark-devflow
npm ci && npm run dev
```

## 本机团队工作区

[进入团队工作区](http://127.0.0.1:5200/) 使用专用 PostgreSQL 库 `devflow_team`。首次初始化生成的账号清单在本机 `.devflow/团队账号.md`，仅文件所有者可读写。密码变更后以本人设置为准。不要把清单放进仓库、截图或交付包。

用 `admin` 登录，从个人中心进入「平台管理」。在「用户管理」创建或停用账号、配置项目成员身份，在「角色与权限」选择基础职责并调整许可，在「管理记录」核对变更。项目管理权限与平台管理权限分别授予。可分别以 `manager`、`product`、`developer`、`tester`、`release`、`member` 登录核对当前项目可见的操作。

本机已有私有集群时，构建后用 `node server/main.ts --web --team` 启动。5196 开发入口与 5198 样例核对入口独立于团队库。团队入口不开放免密切换身份。

## 开专项与接续

所有开发助手共用 [AGENTS.md](AGENTS.md#product-governance)。先查[现有专项及原任务](docs/文档导航.md#project-codes)，按[立项规则](AGENTS.md#new-project)决定补充原项或开新专项。已有专项直接读需求、开发任务和协作接续，按编号查证据。

新专项用 `npm run docs:new -- 代码 "专项名称"` 创建[四册](templates/project/)并登记索引。末尾加 `--dry-run` 只预览。`npm run docs:check` 离线核对代码、命名、四册、导航、现行文档的本地链接及画面定位，已接入 `test:all`。检查不访问网络，也不判定需求归属和业务完成度。

## 本机体验

[新版样例详情](http://localhost:5198/#detail/PM-84) 可直接核对多页导出、列顺序、空结果和权限变化四行示例。它在独立的本机数据库 schema 中保存账号和项目，原工作区保留已有修改。两者均可写入，测试另用一次性数据。核对范围见 [需求验收对照](docs/DF-研发协作平台/DF-研发协作平台-开发记录.md#coverage)。

本机开发入口为 [工作区](http://127.0.0.1:5196/)，[设计总览](http://127.0.0.1:5196/design/index.html#board&mode=both) 只使用静态样例。演示库首次进入选择「进入本地工作区」。在「协作空间」打开 PM-84 可查看列表导出需求，沿 P-018、PM-118、BUG-03 和 1.7.0 查看关联。想从空白开始，可在顶栏选择「新项目」。

- **产品**　在需求池创建需求，或在 AI 提案中采纳入池，安排版本，给出验收条件。到「我的任务」查看待决策问题，个人中心可回查决定、交付与复盘。
- **研发和测试**　从迭代记录拆分、领取、求助、提交构建，在不同身份下复核。按需求产品验收，按整版检查阻塞与签收。版本管理只登记已发生的发布事实。
- **外部 Agent**　在顶栏「Agent 授权」（位于「Skill 管理」前）按项目、能力和期限分别授权。默认纯人工。混合模式可按编号领取，全自动模式由运行中的客户端持续取活。连接器当前只访问本机 HTTP(S) 服务，平台不启动桌面会话。交付者不能自行完成独立复测。可按工作项收紧权限，并对单轮时长、重试、并发与已回报的费用设限。费用未知时不会按零计费。

本机演示写入会保留。样例中的成员与助手只用于展示。修改 demo 密码会关闭免密入口。新项目用于隔离业务数据，需要独立账户体系时应使用单独的空库。

## 工程环境

使用 Node.js 24.12+、npm、PostgreSQL 17 和 macOS 或 Linux。Node 直接运行 TypeScript 服务。安装使用锁文件，前端构建在 `dist/client/`。数据库程序目录可通过 DEVFLOW_PG_BIN 指定。配置见 [.env.example](.env.example)，密钥应由进程环境提供，不入库。

| 命令 | 用途 |
|---|---|
| `npm ci` | 从 package-lock.json 安装固定依赖 |
| `npm run dev` | 开发服务与 API。默认端口 5196、5197，仅监听 127.0.0.1。新建本机库会放入样例 |
| `npm run review` | 构建并启动 localhost:5198 的隔离样例，拒绝外接库及生产模式 |
| `npm run build` | 输出浏览器包和 Sites 静态资源 Worker |
| `npm start` | 用一个 Fastify 进程提供构建后的产品与 API。使用 DEVFLOW_API_PORT，默认 5197。此命令默认关闭免密登录 |
| `npm run db:stop` | 关闭当前项目私有 PostgreSQL 集群。只在本项目所有服务和测试停止后使用 |
| `npm run test:all` | 类型检查、设计源校验、构建、项目测试、浏览器回归、服务冷启动。需系统 Chrome 或已安装的 Playwright Chromium。运行后打开 .runtime/qa/index.html 逐项对比 45 个画面、浅深设计、四档尺寸与手机实拍 |
| `npm run test:sites` | 在构建后检查静态托管契约。Sites Worker 只处理资源请求，完整产品还需要 Node 服务和数据库 |
| `node --test tests/production.check.mjs` | 构建后在独立目录离线安装运行依赖，以非超级用户连接专用 PG 库。用 OpenSSL 临时证书验证本机 HTTPS 同源登录、跨窗口实时同步和重启。需要现有 npm 缓存与浏览器 |
| `npm run design` | 从 UXD 同一份源生成画册、交互页、逐屏索引和新库样例，原始参考与现有数据库保持原样 |

### 数据与上线边界

1. 开发环境默认将集群放在 `.devflow/db17`，用项目目录内的 Unix 套接字连接，编号 55497。未启用 PostgreSQL TCP 监听。操作系统用户需能运行 initdb、pg_ctl、psql 和 createdb。自动化测试使用独立临时 schema，冷启动另建临时集群。不要把正式连接交给测试进程。
2. 正式模式需 NODE_ENV=production、DEVFLOW_DATABASE_URL 和 HTTPS 的 DEVFLOW_ORIGIN。专用库名用 devflow 或 devflow_、devflow- 开头的名称，连接地址不带查询参数。首次空库以 DEVFLOW_ADMIN_USER、DEVFLOW_ADMIN_PASSWORD 初始化，显示名可设 DEVFLOW_ADMIN_NAME。密码长度 10～128。完成首次初始化后移除引导密码。禁止对外暴露免密开发服务。
3. 部署时按[服务端运行清单](scripts/runtime-files.mjs)保留 server/、scripts/database.mjs、src/types.ts、src/work/scenario-data.ts、package.json 和 package-lock.json，安装锁定的生产依赖并带上 dist/client/。由同机反向代理终止 TLS，保留外部 Host，允许 /api/projects/ 下的事件流持续传输。健康检查 GET /api/health 同时访问数据库。构建和 CI 本机验收见 [记录](docs/DF-研发协作平台/DF-研发协作平台-开发记录.md#local)。
4. 数据库升级前备份专用库，在隔离库演练恢复与迁移。服务启动会依次执行 [迁移](server/migrations/)，已执行文件有摘要校验。新增改动用新序号。恢复时同时核对账号、项目、事件和操作回执，禁止把演示库直接切成团队共用库。

## 代码与设计

| 目录 | 责任 |
|---|---|
| [src/work](src/work/)、[src/extra](src/extra/) | 八个业务入口、协作和授权。共用 [请求与实时更新](src/client.tsx) 和 [ZELO 组件入口](src/ui.tsx) |
| [server](server/) | 身份、项目、事务和 HTTP。业务规则分为 [工作项](docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#work)、[提案与质量](docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#extra)、[自动化](docs/DF-研发协作平台/DF-研发协作平台-开发任务.md#automation) |
| [connector](connector/) | MCP stdio、CLI、常驻或定时客户端，适配器由执行方提供 |
| [tests](tests/) | 真实数据库、跨角色、进程中断、产物与浏览器测试，前端单元和工作台回归也在 src 下 |
| [UXD 设计稿](docs/UXD-前端设计与工作体验/设计稿/DevFlow-设计总览.html) | 01～89 共用原画册，含 39 个人中心重设计、76～87 与 89 [工时专项](docs/WH-研发工时与投入分析/WH-研发工时与投入分析-需求.md)及 88 [外部 Agent 与接入说明](docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-需求.md#agent-connect)，按[画面索引](docs/UXD-前端设计与工作体验/设计稿/画面索引.md)定位。生成方式见[导出与验收](docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md#criteria) |

项目使用独立 Git 仓库 `skylark-devflow`（`https://github.com/jenssenc/skylark-devflow`），默认分支 `main`。依赖、数据库、环境文件、日志和浏览器证据均保存在 Git 之外。组件来源和许可见 [尺寸与映射](docs/UXD-前端设计与工作体验/UXD-前端设计与工作体验-开发任务.md#components) 和 [vendor/zelo](vendor/zelo/)。
