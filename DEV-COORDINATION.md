# DevFlow 并行开发 · 共享契约

用户已明确启动开发，五条线共用本机 DevFlow 目录，无 Git。中文对接，先实现再验证。每个对话按用户要求调用 goals.create_goal 设定自己完整目标并持续到验收；不要另开对话。不要修改其他线的文件、不要自行安装依赖或改根配置、不要连接 5432、不要发布或操作外部仓库。协调人管依赖、基础服务、启动、联调、专项主文档、最终验收。各线以独立 docs/交付/<序号>.md 记接口、进度、验证和接续，契约优先于口头假设。

## 分工

1. 前端核心，仅写 src/work/** 和 src/App.tsx。负责登录、项目/成员与身份、顶栏、需求看板与列表、池、迭代、我的任务、公共状态、通知、PM 决策与预览交付。导出 App，无 props，从 ../client.tsx 使用 useDevflow（App 使用 ./client.tsx），引入 ./extra/index.tsx 的 Extra 默认导出，<Extra page={page}/> 处理 ideas/bugs/versions/skills/agents；核心页面用 board/list/pool/detail/mine。2 负责所有扩展页与其弹层。URL 仅用 #page 或 #page/id。保留横向导航，从个人或任务入口到 agents，勿加常驻侧栏。自己协调主区切换与弹窗。登出、切项目、添加成员使用下文接口。
2. 前端扩展，仅写 src/extra/**，默认导出 index.tsx 的 Extra({page}:{page:string})。负责提案与文件评审、Bug、版本、Skill、Agent 授权与维护、运行接管。组件只渲染主区和自己的弹窗，顶栏由 1 管。
3. 后端工作项，仅写 server/work/** 和 tests/work*.test.mjs。负责 requirement、task、decision、comment 等含版本排期、工作领取拆分协作、交付验收、证据及 PM 等；下列动作按契约实现。和 5 对接自动流程。
4. 后端其余业务，仅写 server/extra/** 和 tests/extra*.test.mjs。负责 proposal、bug、version、skill 事件与验收，复测、阻塞、发布登记、反查、复盘和授权。5 可调用 bug 操作。
5. 自动化与 MCP，仅写 server/automation/**、connector/**、tests/automation*.test.mjs。负责 automation、agent 命令、自动取活租约、接管/暂停/故障、进度事件、常驻外部客户端及真实 MCP stdio 工具。对接 3、4 使用相同对象与命令。根负责签发/撤销 Agent Token、验证与 REST 授权；5 负责自动运行策略与租约及 Agent 可见数据裁剪建议。无任意远程代码执行，无自研模型。外部进程用本机明确配置的适配器，在隔离工作目录调用；真实执行验收用离线临时项目和可控测试执行端，不触及用户的其他仓库。

## 所有前端

像素参考 docs/UXD-*/设计稿/设计源文件/DevFlow-页面源码.html、页面规范.css、交互设计稿及 public/design/page.html，采用当前场景数据.js 的通用化「协作空间」列表导出场景，去除专用商业指标。不要自己写入原始设计源和导出产物。根负责把页面规范.css 引入产品，配置 Vite 别名、title、主题、React 挂载、共享 client 及 UI 导出。直接 import {Button,Select,SearchField,Input,Textarea,Dialog,DialogContent,Segmented,Tabs,TabsList,TabsTrigger,Checkbox,Progress,Avatar,Alert,Toast,DataTableStatus,KanbanBoard,theme,t} from '../ui'，图标 lucide-react。可加仅自己前缀的 CSS，布局以现有 CSS 为准。App 在 ClientProvider 内，无需自己初始化。不要虚构成功、不要硬编码线上数据。后端统一动作，下文为精确契约。React 19 + TS strict，类型统一在 src/types.ts（根提供，可用 any 处理扩展字段）。

useDevflow() 返回 {user,projects,project,data,loading,error,login,logout,switchProject,createProject,createMember,issueAgent,revokeAgent,act,refresh,notify,navigate,page,id,dark,setDark}。user 为 null 或 {id,name,role,kind:'human'|'agent'}，role 取 admin/pm/dev/qa/release/member/agent。project 为 null 或 {id,name,prefix,role}，projects 同形数组；data 非空且始终有下述数组。函数均返回 Promise，失败 throw Error 带 code/status，成功刷新状态。login(username,password)，logout()，switchProject(projectId)，createProject(name,prefix)，createMember({username,password,name,role})，issueAgent({name,capabilities:string[],expiresAt:ISO}) 返回 {token,agent}，revokeAgent(id)，act(type:string,payload?:any) 返回命令 result，refresh()。notify(message:string) 由根管 toast。navigate(page:string,id?:string)、setDark(bool) 同步，page 默认 board，id 空串。初始本机样例账号 demo，密码由根随机生成，登录页面用 GET /api/bootstrap 返回的 {localDemo:boolean}，为 true 时可显示「进入本地工作区」调用 login('demo','')，本地隔离模式专用。一般刷新不重置页面。

## 后端协议

Node 24 原生 TS，禁止 enum、参数属性等需转译语法，import 相对 .ts 后缀。3、4、5 都在自己目录下 index.ts 提供 export function handle(ctx:Context,type:string,p:any):any，同步修改 ctx.data 并返回 JSON 结果。import {fail,uid,nextId,type Context} from '../core.ts'，根提供 fail(status:number,message:string,code?:string):never，uid():string，nextId(data,prefix:string):string 返回如 PM-301、BUG-4；项目编号用 ctx.prefix。Context={data:ProjectData,actor:Actor,now:string,prefix:string,projectId:string,emit:(type:string,detail:any)=>void,dispatch:(type:string,p:any)=>any}。actor={id,name,role,kind,capabilities?:string[],expiresAt?:string}。跨模块同步调用 ctx.dispatch（如 4 采纳时调 requirement.create，3/4 需要 5 的保护由根在每次 dispatch 前调用 5 的 guard(ctx,type,p)）。所有命令根自动审计与持久化。3、4 负责对象级鉴权、状态约束和预期修订检查；5.guard 仅负责 Agent 的租约及授权，人工管理命令由 5.handle 自行验证，额外导出 publicData(ctx):void 用于返回前裁剪 5 私有数据（在副本上）。actor.kind=agent 时只允许授权的技术动作，不能 PM 签字或部署。默认 admin 为全部人类职责，不能代别人签字或自我独立复测。根负责 HTTP、真实 PG17 事务按项目锁行、一致快照、授权认证、幂等与事件。项目数据初版在 PG JSONB 事务内，由各模块修改同一对象。请求 POST /api/projects/:id/commands {type,payload,operationId} 返回 {result,revision}，GET /api/projects/:id 返回 {data,project,user,revision}，GET /api/session 返回 {user,projects}，均支持 Authorization: Bearer。失败 {error:string,code:string}。根启动 127.0.0.1:5197 API，5196 Web。测试使用 node --test tests/自己的文件.test.mjs，Node24 直接导入 .ts，可使用 mock Context。根负责完整构建、跨模块 PG 联测和浏览器。各线无需抢占端口或浏览器，前端可用已运行 5196 本机预览。

## ProjectData 字段

全部数组直接挂 data，平铺英文名，扩展字段允许；所有 id 与时间为 string，所有 owner/author/assignee 值采用成员的 **name**，同项目唯一；身份校验要核对当前 actor。人类与 Agent 都在 members:{id,name,role,kind}[]。data.nextNumber 为下一个工作编号。字段有空值时容错。record.revision 从 1 起递增，所有写入带 id、revision（创建除外）。状态均使用以下中文字符串。

- requirements:[{id,title,desc,author,owner,version,stage,state,urgent,tag,ends:string[],source,revision,updated,tasks,comments,logs}]。未排期 version=''，state='待评估'/'已否决'/'已排期'。stage='待领取'/'进行中'/'待协作'/'待发起人确认'/'受阻'/'待讨论'/'待完善'/'联调中'/'待测试'/'已验收'/'已上线'。version 值为版本 name。tasks:[{id,title,desc,end,owner,state,revision,code?,evidence?,updated?}]，任务 state='待领取'/'进行中'/'待协助'/'待联调'/'待测试'/'待返工'/'已完成'。comments:[{id,by,body,time}]，logs:[{by,action,time}]。decisions:[{id,req,task?,title,options:string[],state,answer?,revision,...}]。3 与 1 如需更多约定写 docs/交付/work接口.md（3 写），1 及时核对。
- bugs:[{id,title,desc,expect,req,task,priority,block,state,owner,author,revision,updated,fix?,verdict?,rounds?}]，stage 用 state='待领取'/'修复中'/'待复测'/'复测驳回'/'已关闭'/'已挂起'/'已撤销'。versions:[{id,name,state,date,note,noteRevision,revision,confirmations:[],...}]。proposals:[{id,title,desc,author,state,source,impact,cost,priority,period,revision,req?,reason?}]，state='待审核'/'待调研'/'已采纳'/'待复盘'/'已结案'/'未采纳'。skills:[{id,name,slug,desc,author,scope,type,version,revision,...}]，skillTypes:string[]，installs:[]，releases:[]，files:[]。4 与 2 的细节由 4 在 docs/交付/extra接口.md 尽早写清。
- agents:[{id,name,capabilities:string[],expiresAt,revokedAt?:string,kind:'agent',role:'agent'}]，runs:[]，policies:[]，handoffs:[]，events:[]，maintenance:[]。5 立即写 docs/交付/automation接口.md 给 2/3/4 及根，明确 action 授权枚举、运行字段、租约、接管接口及守卫。agent Token 由根维护在独立 PG 表，data 内无密钥。

## action 字典

所有 payload 为普通对象，默认创建传对象字段，更新/命令传 {id,revision,...相关字段}，创建或更新结果优先返回实体本身。
- 3: requirement.create/edit/schedule/reject/restore/claim/move/accept/comment/read，task.create(传 req=父编号,revision=父修订)/claim/deliver/assist/resume/verify，decision.create/resolve。任务命令 id=子任务编号，revision=子任务修订。支持 Agent 开发、拆分、修复和独立验证。其他补充见 work接口.md。
- 4: proposal.create/import/research/reject/adopt/review，bug.create/claim/fix/retest/suspend/resume/cancel，version.create/notes/confirm/check/release/lookup，skill.create/type/install/revoke 等。release 检查包括验收、证据、阻塞和当前须知确认，不能触发实际部署。
- 5: automation.* 和 agent.*，持续主动取活、租约、暂停、交接、进度、维护、授权。各增强动作及参数由对应接口文档补充，所有线主动交叉核对。根提供 GET /api/projects/:id/events 的 SSE，仅通知刷新。

## 已确认的实现参数

- 协调人已初始化独立 Git 仓库，负责统一 commit，其他线勿执行 Git 写入。创建项目限人类，prefix 大写英文字母开头的 2～10 位字母数字，名称 1～40。添加新成员限 admin，username 3～40 位 ASCII 字母数字或 ._-，密码 10～128，role 可用 pm/dev/qa/release/member，name 1～32。签发与撤销 Agent 限 pm/admin，有效期最长 90 天，过期时间 ISO，capabilities 按 5 提供。人类本地演示 demo 林悦为 admin，协作空间 PM，另有空项目。5 的 guard、publicData、revokeRuns 均由根调用，GET operations/:operationId 返回 {result,revision}。未授权禁止查询。

### 联调现状

API 5197 和 Web 5196 由协调线启动。登录和项目接口已就绪。操作记录支持按主体查询，version.preview/skill.stats 为只读，顶层与内部 dispatch 使用原引用，已通过真实 PG 与 MCP 采纳、拆分、返工及复盘联测。其他同时打开的项目对话如承担了通用化设计工作，可专注参考稿、设计源与独立通用化核对清单，避免改在建产品页面及协调人管理的项目入口、Git 与 API。设计导出已移除对 index.html 的覆盖。

requirement.list、proposal.list、bug.list、version.list、skill.list 及版本、技能只读查询已纳入只读集。页面支持 ?project=<项目 UUID>#detail/<编号> 隔离项目直链。协调人下一步在个人中心接入密码变更与既有账号加入项目，1 请保留相关代码。
