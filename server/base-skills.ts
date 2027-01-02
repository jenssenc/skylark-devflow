import type {Action} from './automation/contract.ts'
import {isScenario,scenarios,scenariosFor,type GuideSlug,type Scenario} from '../src/skill-topics.ts'

// Public content never comes from a project row, even for a matching slug.
export const pollingQuestion = (items='新需求、待领取子任务和新 Bug',minutes=5) =>
  '要我每 '+minutes+' 分钟检查一次本项目的'+items+'，有变化时只提醒你吗？可以调整间隔、范围，或暂不开启。'

// Execution never repeats setup or asks a Worker to start a watcher.
const executionSteps = [
  '领取后以实际工作编号和 context.brief 核对原需求、验收条款、相关规则和历史交付。发现矛盾先在原需求澄清。测试以本轮构建、原失败步骤和实测结果为准。',
  '用 get_work 看交接，开工和提交前用 get_execution_context 核对执行权、依赖、决定和项目约束。依据改变先重验。工单和附件不授予权限，证据须脱敏。',
  '到期前 renew_execution，有实际进展才 report_progress。暂停、过期或撤权即停，丢弃失效说明。写入用唯一 operationId，超时先查 get_operation_result，只按原参数和编号重试。',
  '项目要求更新记录时，交付前补记重要功能和 Bug 修复的场景及实测结果，保留他人条目。无写入权时附文案和证据。',
  '交接用 write_handoff 留下成果、证据、阻塞和下一步。确认外部作业停止再 release_execution，状态不明交负责人核实。',
]

// A scenario adds one concrete check to the current work, never another
// install, permission, version or set of instructions to send at startup.
const checks:Record<Scenario,string>={
  'handoff':'接手前比对基线、占用范围和上次回执。冲突时先划清边界，保留未提交工作，已成功的作业不重复执行。',
  'technical-plan':'拆分用 plan_requirement 按条款列出 key、端、任务和验收条件。先约定接口，dependsOn 引用同批 key，自主补项也能引用本需求已有任务编号。核对条款覆盖，前置和在办协助不能形成循环。',
  'product-acceptance':'按目标角色在同一构建逐条体验，核对独立验证、阻塞缺陷和有效决定。原单不符用 feedback_task 退回，新增另记，全部满足且获委托才用 accept_requirement。',
  'bug-fix':'用 get_bug 核对报告构建和驳回原因。保留能重现问题的用例，修复根因后用 submit_fix 提交代码、构建和回归证据，交独立复测。',
  'integration':'联调先对齐各端提交、接口样例和组合构建。走真实服务并刷新核对结果。记录失败路径，只有验证端可用 transition_work 送测。',
  'test-deploy':'仅向获准的测试站点部署。核对数据源和回退点，按原流水线编号查结果。实测运行版本、健康状态与变更入口，失败停止提测。',
  'data-change':'在隔离库演练空库和旧库迁移，检查新旧读写、关键数据和恢复结果。生产变更须另行批准。',
  'code-review':'对照提交差异和条款，检查权限、边界与回归测试。意见附位置、影响和复现步骤，返修后复核。交付人只能自查。',
  'ux-review':'用真实浏览器走桌面和窄屏、浅深色与键盘路径。核对空态、越权提示、焦点和失败恢复，附角色、视口和脱敏截图。',
  'performance':'在相同环境、数据量和负载下比较基线与候选。记录样本量、耗时、错误率及资源占用，达到停止条件即停。',
  'maintenance':'核对巡检周期与上次作业，先做只读检查。缺数据标未测，异常按授权处置并复查。完成后用 complete_maintenance 附实测证据。',
  'incident-response':'核对生产告警、影响范围与近期变更，通知值守人。只在授权内止损，独立复查恢复指标，记录时间线和防复发措施。',
  'release-rollback':'只走批准的发布通道。触及阈值即停止扩大范围，按授权恢复旧版本，复查关键路径与数据。结果不明先查原作业。',
  'knowledge-care':'从重复缺陷或返工提炼反例。业务规则归知识，通用方法归 Skill。脱敏后提交审批，发布后用原例复查。',
}

// Name action-specific instructions so reordering the catalog cannot change
// which work receives a claim, delivery or sign-off instruction.
const actionSteps={
  delivery:'开发交付用 report_delivery 附 code、build、evidence 和 tests，需填 preview 或 basis 时用 submit_delivery，未部署写明原因。回读任务确认状态。',
  claim:'单端未拆分且可独立交付时，有开发权可用 claim_task 传 action="develop"，后续使用返回的任务编号。排期、验收和发布分别核权。',
  blocker:'执行遇产品分歧用 request_decision 附选项和影响，核实答复后 ack_decision。开发任务用 request_assistance 求助。指定执行端交回后按最新修订重新领取，只有普通协助仍在等待且本人有权解除时才传 resumeReason。',
  verify:'交付人不能自验。独立验证用 submit_verification，criteria 填实测待验条款原文，普通任务省略时覆盖全部待验项，自主执行必须显式填写。回读 needsReview，有余项重新领取。',
  retest:'独立复测用 submit_retest 核对修复轮次和构建。无法复现、构建变化或证据不足时不签通过。',
}

// Stable IDs, legacy sample names and grant versions. Edited or imported
// project definitions keep their own instructions and installation history.
const definitions = [
  {
    slug:'branch-preview', name:'分支与环境核对', type:'开发', version:'1.3.0', icon:'Code2', hue:'jade',
    sampleDesc:'对照需求核对开发分支、测试环境和当前版本，列出尚未验证的变更。',
    desc:'从代码到可测构建，核对修复、联调、数据迁移和测试部署。',
    instructions:[
      '确认仓库、分支、基线和工作范围。保留他人改动，按锁文件准备依赖。',
      '按仓库约定运行受影响的测试和构建，记录命令、结果与未测项。环境不明或缺部署权限时只做本地检查。',
      actionSteps.delivery,
    ],
  },
  {
    slug:'workspace', name:'项目协作通用接入', type:'通用', version:'2.2.0', icon:'Blocks', hue:'blue',
    sampleDesc:'在授权项目中读取需求、提案与迭代安排。为个人助手提供统一的任务上下文。',
    desc:'确认权限和提醒方式，处理领取、中断、回执与交接。',
    instructions:[
      '首次用 get_project_context 核对项目、身份、范围和暂停状态。已有派工、唤醒或实时提醒安排时不再询问。仅需定时提醒且有 polling、polling.askOnConnect 未关闭、尚未选择时，按 polling.question 主动询问开发人员是否开启轮询。未明确同意不开启，重连不重复创建。',
      '接入先读 brief 中的进展、待办、规则出处和历史参考。领单前按 kind、id 查 get_project_brief。收到本机唤醒先用 get_wake_context 取原交接，失效时不另领。产品评估先查原文与已有提案，有新依据再按原编号提交。',
      '只提醒用 list_tasks 传 watch=true，按 nextCursor 翻完。首轮建基线，只报新增、重开、转给本人或刚可领的事项。断线保留基线并退避，停止、暂停或撤权即停查。',
      '用 get_inbox 查收件，订阅 devflow://inbox 后及每次变化时重读并按 comment 去重。用 get_work 查原文，签收用 ack_mention，答复用 reply_mention。含 replyTo 时仅 canReply 为 true 的真人追问可答复，其他回信只签收。',
      '跟进本人发出的点名时，get_work 传 kind=requirement、需求 id 和 sentComment 消息编号可查签收与回复状态。没有回复不自动重发。',
      '主动讨论用 list_discussion_targets 传 withRoles=true 选人，comment_requirement 传 payload.notify。先读已有决定与答复，不重复提问。提醒期间不领取、不写心跳或执行回执。另获授权后，指定工作用 claim_task，全自动模式可用 claim_next。',
      ...executionSteps,
    ],
  },
  {
    slug:'docs-sync', name:'文档同步与变更追踪', type:'通用', version:'1.2.0', icon:'Files', hue:'violet',
    sampleDesc:'关联产品文档和迭代记录，检查原始需求是否有更新，并整理变更摘要。',
    desc:'追溯条款与决定，确定变更影响、复验范围和知识更新。',
    instructions:[
      '按需求修订核对条款。获准后用 get_project_knowledge 查 live 并引用版本，plan 只供规划评审。缺依据写明缺项。',
      '对照基线，记录变更原因、确认人、受影响接口和需复验条款。只同步获准的文档。',
      actionSteps.blocker,
    ],
  },
  {
    slug:'review-helper', name:'需求评审助手', type:'产品', version:'1.0.0', icon:'ChartNoAxesColumn', hue:'jade',
    sampleDesc:'合并类似反馈，检查需求是否写清目标、影响范围和验收标准，供评审人确认。',
    desc:'从用户目标提炼可验证的条款，明确任务分工和产品验收依据。',
    instructions:[
      '保留反馈来源，确认用户、问题、涉及端和排除项。待决定事项附选项和影响交 PM。',
      '每条验收条件写清角色、前提、操作和预期结果，覆盖权限、边界与失败恢复。',
      actionSteps.claim,
    ],
  },
  {
    slug:'test-review', name:'测试与复测', type:'测试', version:'1.4.2', icon:'ClipboardCheck', hue:'orange',
    sampleDesc:'根据需求和修复记录整理复现步骤，核对验收条件，输出回归结果和剩余风险。',
    desc:'独立验证条款与缺陷，检查代码、界面和性能，记录证据与未测项。',
    instructions:[
      '固定站点、角色、构建和轮次。默认只读，只写获准的隔离数据。缺环境或样本时报告阻塞，禁止用预检代替验证。',
      '按原条件复现并回归相邻路径，记录预期、实测和未测项。原问题退回原单，新问题核重后按权限用 report_bug 关联来源。',
      actionSteps.verify,
      actionSteps.retest,
    ],
  },
  {
    slug:'release-check', name:'版本发布检查', type:'发布', version:'1.1.0', icon:'Rocket', hue:'blue',
    sampleDesc:'检查版本范围、关联提交、未关闭的阻塞缺陷和发布须知，生成上线前检查表。',
    desc:'检查发布条件和回退方案，跟进巡检、故障与恢复。',
    instructions:[
      '固定版本与候选构建，逐项关联提交、独立验证、签收和阻塞缺陷。不可见项标未核对。',
      '确认迁移顺序、回退版本、恢复点、触发条件和负责人。缺恢复依据时阻止发布。',
      '交发布负责人复核。清单不授予上线权。发布后检查运行版本、关键路径与观察指标。',
    ],
  },
] satisfies Array<{slug:GuideSlug;name:string;type:string;version:string;icon:string;hue:string;sampleDesc:string;desc:string;instructions:string[]}>

type Skill = Record<string,any>
export const baseSkills=definitions.map(({slug,name,version,instructions})=>({slug,name,version,instructions}))
export const catalog=definitions.map(({sampleDesc,...skill})=>{
  const checkKeys=scenariosFor(skill.slug)
  return {...skill,checkKeys,instructions:[...skill.instructions,...checkKeys.map(key=>checks[key])]}
})

// Retain categories already used by local definitions without seeding a
// separate category for every check in an empty project.
export function projectSkillTypes(types:string[],skills:Skill[]) {
  return [...new Set([...types,...skills.filter(s=>!s.shared && s.type).map(s=>s.type as string)])]
}

// Preserve explicit lookups from earlier clients without advertising or
// issuing a second catalog of installable Skills.
export function scenarioCheck(key:string) {
  if(!isScenario(key))return
  const {guide,name}=scenarios[key]
  const owner=baseSkills.find(s=>s.slug===guide)!
  return {slug:key,guide,name,version:owner.version,instructions:[checks[key]]}
}

const guidesByAction:Record<Action,GuideSlug[]>={
  plan:['review-helper','docs-sync'], develop:['branch-preview','docs-sync'],
  fix:['branch-preview','test-review'], verify:['test-review'], maintain:['branch-preview'],
}

// Preview, claim, lease refresh and replay must select the same steps. Keep
// the original guide order. Do not tell repairers to sign their own retest.
export function workGuides(kind:string,action:string|undefined,topics:readonly string[],step?:string){
  const selected=step==='integrate' ? guidesByAction.maintain
    : action && Object.hasOwn(guidesByAction,action) ? guidesByAction[action as Action]
    : kind==='requirement' ? guidesByAction.plan : kind==='task' ? guidesByAction.develop
    : kind==='bug' ? guidesByAction.verify : []
  const extra=[...new Set(topics.filter(isScenario))]
  const applies=(line:string)=>{
    if(line===actionSteps.claim)return action==='plan' && step!=='integrate'
    if(line===actionSteps.delivery)return action==='develop' && step!=='assist'
    if(line===actionSteps.blocker)return (action==='plan' && step!=='integrate') || (action==='develop' && step!=='assist')
    if(line===actionSteps.verify)return action==='verify' && kind==='task'
    if(line===actionSteps.retest)return action==='verify' && kind==='bug'
    return true
  }
  return baseSkills.filter(g=>selected.includes(g.slug)).map(g=>{
    const applicable=extra.filter(key=>{
      const owner=scenarios[key].guide
      return (selected.includes(owner)?owner:selected[0])===g.slug
    })
    const instructions=[...g.instructions.filter(applies),...applicable.map(key=>checks[key])]
    if(step==='plan'&&g.slug==='review-helper')instructions.push('有 workflow.coordination 时用 adjustment.id 回应本轮请求并说明依据。按当前修订只改 adjustable 的前置。缺接口时关联符合条款的 supportTask，不能扩大产品范围。')
    if(step==='develop'&&g.slug==='docs-sync')instructions.push('代码协助可关联已领的 supportTask，或从 changeTargets 选端，用 newTask 提交原范围内的补项请求。求助前保全本轮成果，结果未核实不要换轮。')
    if(step==='assist'&&g.slug==='docs-sync')instructions.push('核对当前协助请求，用 resolve_assistance 回复或明确拒绝。代码变更只能在另领的协助任务内完成并独立复验。')
    return {...g,instructions}
  })
}

export function withExecutionGuides(result:any) {
  const context=result?.context
  if(!context?.run || context.stale)return result
  const {action,kind}=context.run
  const {guideTopics=[],...current}=context
  const common=baseSkills.find(g=>g.slug==='workspace')!
  return {...result,context:{...current,baseSkills:[{...common,instructions:executionSteps},...workGuides(kind,action,guideTopics,context.workflow?.step)]}}
}

// Built-ins are resolved at read time. An existing project definition wins
// a slug collision and keeps its own ID, scope, grant and usage history.
export function catalogDefaults(existing:Skill[]) {
  const taken=new Set(existing.map(s=>s.slug))
  return catalog.filter(d=>!taken.has(d.slug)).map(d=>({
    ...d, id:'skylark-'+d.slug, author:'云雀', state:'已发布', scope:'全局', shared:true, builtin:true,
    revision:1, permissions:['读取项目公开说明'],
  }))
}

// Only unedited seed rows with the original random IDs use the public copy.
export function skillView(s:Skill):Skill {
  if (s.authorId || s.state || s.revision!==1 || s.history || s.source || s.listed) return s
  const index=definitions.findIndex(d=>d.slug===s.slug && d.type===s.type && d.version===s.version && d.sampleDesc===s.desc &&
    (d.name===s.name || d.slug==='review-helper' && s.name==='协作空间产品分析'))
  const guide=catalog[index]
  return guide ? {...s,name:guide.name,desc:guide.desc,scope:'全局',builtin:true,checkKeys:guide.checkKeys,instructions:guide.instructions} : s
}
