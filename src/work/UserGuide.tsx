import {
  ArrowUpRight,
  Blocks,
  BookOpen,
  CheckCircle2,
  Clock3,
  ShieldAlert,
  Users,
} from 'lucide-react'
import {Alert} from '../ui'
import {Link} from './controls'
import {useWork} from './context'

function DiagramDefs({prefix}:{prefix:string}){
  return <defs>
    <marker id={prefix+'-arrow'} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--text-muted)"/>
    </marker>
    <marker id={prefix+'-arrow-blue'} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--blue)"/>
    </marker>
    <marker id={prefix+'-arrow-orange'} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--orange)"/>
    </marker>
    <marker id={prefix+'-arrow-red'} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--red)"/>
    </marker>
  </defs>
}

function LifecycleDiagram(){
  return <div className="df-guide-canvas">
    <svg viewBox="0 0 920 278" role="img" aria-label="AI 提案、需求池、需求看板与版本发布闭环流程图">
      <DiagramDefs prefix="lc"/>

      <rect x="20" y="66" width="176" height="82" rx="12" className="dg-node dg-violet"/>
      <text x="108" y="96" textAnchor="middle" className="dg-title">AI 提案 (P-xxx)</text>
      <text x="108" y="116" textAnchor="middle" className="dg-sub">想法收集 · 影响×成本筛选</text>
      <text x="108" y="134" textAnchor="middle" className="dg-meta">待审核 / 待调研</text>

      <rect x="260" y="66" width="176" height="82" rx="12" className="dg-node dg-neutral"/>
      <text x="348" y="96" textAnchor="middle" className="dg-title">需求池 (未排期)</text>
      <text x="348" y="116" textAnchor="middle" className="dg-sub">已立项 · 等待安排版本</text>
      <text x="348" y="134" textAnchor="middle" className="dg-meta">待评估 / 已否决</text>

      <rect x="500" y="66" width="184" height="82" rx="12" className="dg-node dg-blue"/>
      <text x="592" y="96" textAnchor="middle" className="dg-title">需求看板 &amp; 迭代记录</text>
      <text x="592" y="116" textAnchor="middle" className="dg-sub">已排期 · 拆任务开发验证</text>
      <text x="592" y="134" textAnchor="middle" className="dg-meta">待领取 → 进行中 → 已验收</text>

      <rect x="742" y="66" width="158" height="82" rx="12" className="dg-node dg-jade"/>
      <text x="821" y="96" textAnchor="middle" className="dg-title">版本管理上线</text>
      <text x="821" y="116" textAnchor="middle" className="dg-sub">发布检查 · 登记上线</text>
      <text x="821" y="134" textAnchor="middle" className="dg-meta">需求批量置为「已上线」</text>

      <line x1="196" y1="107" x2="254" y2="107" className="dg-line dg-line-blue" markerEnd="url(#lc-arrow-blue)"/>
      <text x="225" y="98" textAnchor="middle" className="dg-edge dg-edge-blue">采纳</text>

      <line x1="436" y1="107" x2="494" y2="107" className="dg-line dg-line-blue" markerEnd="url(#lc-arrow-blue)"/>
      <text x="465" y="98" textAnchor="middle" className="dg-edge dg-edge-blue">排期</text>

      <line x1="684" y1="107" x2="736" y2="107" className="dg-line dg-line-blue" markerEnd="url(#lc-arrow-blue)"/>
      <text x="710" y="98" textAnchor="middle" className="dg-edge dg-edge-blue">发版</text>

      <rect x="276" y="12" width="144" height="28" rx="14" className="dg-pill"/>
      <text x="348" y="30" textAnchor="middle" className="dg-meta">成员新建需求（无版本）</text>
      <line x1="348" y1="40" x2="348" y2="61" className="dg-line" markerEnd="url(#lc-arrow)"/>

      <rect x="506" y="12" width="172" height="28" rx="14" className="dg-pill"/>
      <text x="592" y="30" textAnchor="middle" className="dg-meta">PM 新建并直接选版本</text>
      <line x1="592" y1="40" x2="592" y2="61" className="dg-line" markerEnd="url(#lc-arrow)"/>

      <path d="M 821 148 L 821 218 L 108 218 L 108 154" className="dg-line dg-line-blue dg-dash" markerEnd="url(#lc-arrow-blue)"/>
      <rect x="250" y="203" width="420" height="28" rx="14" className="dg-pill dg-pill-blue"/>
      <text x="460" y="221" textAnchor="middle" className="dg-edge dg-edge-blue">关联需求正式上线后，原提案自动回到「待复盘」→「已结案 / 继续观察」</text>

      <text x="108" y="258" textAnchor="middle" className="dg-footnote">不采纳 →「未采纳」（保留原因）</text>
      <text x="348" y="258" textAnchor="middle" className="dg-footnote">否决 →「已否决」（通知提出人，可恢复）</text>
      <text x="706" y="258" textAnchor="middle" className="dg-footnote">提案采纳强制先入需求池，不可跳过池子直接排期</text>
    </svg>
  </div>
}

function DevTaskDiagram(){
  return <div className="df-guide-canvas">
    <svg viewBox="0 0 920 302" role="img" aria-label="子任务流转与需求看板自动联动流程图">
      <DiagramDefs prefix="dt"/>

      <text x="20" y="24" className="dg-lane-label">子任务流转（开发 &amp; 测试日常主线）</text>

      <rect x="20" y="40" width="124" height="54" rx="10" className="dg-node dg-neutral"/>
      <text x="82" y="64" textAnchor="middle" className="dg-title">待领取</text>
      <text x="82" y="81" textAnchor="middle" className="dg-meta">已拆分 · 校验前置依赖</text>

      <rect x="188" y="40" width="136" height="54" rx="10" className="dg-node dg-blue"/>
      <text x="256" y="64" textAnchor="middle" className="dg-title">进行中</text>
      <text x="256" y="81" textAnchor="middle" className="dg-meta">研发实现 &amp; 自测</text>

      <rect x="374" y="40" width="132" height="54" rx="10" className="dg-node dg-blue"/>
      <text x="440" y="64" textAnchor="middle" className="dg-title">待联调</text>
      <text x="440" y="81" textAnchor="middle" className="dg-meta">填提交号 / 构建 / 证据</text>

      <rect x="556" y="40" width="136" height="54" rx="10" className="dg-node dg-violet"/>
      <text x="624" y="64" textAnchor="middle" className="dg-title">待测试</text>
      <text x="624" y="81" textAnchor="middle" className="dg-meta">独立身份验证（防自测）</text>

      <rect x="742" y="40" width="158" height="54" rx="10" className="dg-node dg-jade"/>
      <text x="821" y="64" textAnchor="middle" className="dg-title">已完成</text>
      <text x="821" y="81" textAnchor="middle" className="dg-meta">全部完成后等 PM 验收</text>

      <line x1="144" y1="67" x2="182" y2="67" className="dg-line dg-line-blue" markerEnd="url(#dt-arrow-blue)"/>
      <text x="163" y="58" textAnchor="middle" className="dg-edge">领取</text>

      <line x1="324" y1="67" x2="368" y2="67" className="dg-line dg-line-blue" markerEnd="url(#dt-arrow-blue)"/>
      <text x="346" y="58" textAnchor="middle" className="dg-edge">提交</text>

      <line x1="506" y1="67" x2="550" y2="67" className="dg-line dg-line-blue" markerEnd="url(#dt-arrow-blue)"/>
      <text x="528" y="58" textAnchor="middle" className="dg-edge">联调</text>

      <line x1="692" y1="67" x2="736" y2="67" className="dg-line dg-line-blue" markerEnd="url(#dt-arrow-blue)"/>
      <text x="714" y="58" textAnchor="middle" className="dg-edge">通过</text>

      <path d="M 624 94 L 624 140 L 256 140 L 256 100" className="dg-line dg-line-orange dg-dash" markerEnd="url(#dt-arrow-orange)"/>
      <rect x="352" y="126" width="196" height="26" rx="13" className="dg-pill dg-pill-orange"/>
      <text x="450" y="143" textAnchor="middle" className="dg-edge dg-edge-orange">验证驳回 / 预览退回 → 待返工</text>

      <path d="M 218 94 L 218 178" className="dg-line" markerEnd="url(#dt-arrow)"/>
      <rect x="20" y="182" width="268" height="44" rx="10" className="dg-node dg-orange"/>
      <text x="154" y="201" textAnchor="middle" className="dg-title">卡点分支 · 求助 / 决策</text>
      <text x="154" y="218" textAnchor="middle" className="dg-meta">请求协助→待协作 ｜ 请求决策→待发起人确认</text>

      <line x1="20" y1="244" x2="900" y2="244" className="dg-divider"/>
      <text x="20" y="264" className="dg-lane-label">需求看板列自动计算（从左到右按最高优先级命中）</text>

      <rect x="20" y="274" width="114" height="24" rx="6" className="dg-pill"/>
      <text x="77" y="290" textAnchor="middle" className="dg-meta">1. 人工暂停 hold</text>
      <line x1="134" y1="286" x2="148" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="150" y="274" width="118" height="24" rx="6" className="dg-pill dg-pill-orange"/>
      <text x="209" y="290" textAnchor="middle" className="dg-meta">2. 待发起人确认</text>
      <line x1="268" y1="286" x2="282" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="284" y="274" width="84" height="24" rx="6" className="dg-pill dg-pill-orange"/>
      <text x="326" y="290" textAnchor="middle" className="dg-meta">3. 待协作</text>
      <line x1="368" y1="286" x2="382" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="384" y="274" width="110" height="24" rx="6" className="dg-pill dg-pill-blue"/>
      <text x="439" y="290" textAnchor="middle" className="dg-meta">4. 进行中/返工</text>
      <line x1="494" y1="286" x2="508" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="510" y="274" width="84" height="24" rx="6" className="dg-pill dg-pill-blue"/>
      <text x="552" y="290" textAnchor="middle" className="dg-meta">5. 联调中</text>
      <line x1="594" y1="286" x2="608" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="610" y="274" width="84" height="24" rx="6" className="dg-pill"/>
      <text x="652" y="290" textAnchor="middle" className="dg-meta">6. 待测试</text>
      <line x1="694" y1="286" x2="708" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="710" y="274" width="190" height="24" rx="6" className="dg-pill dg-pill-jade"/>
      <text x="805" y="290" textAnchor="middle" className="dg-meta">7. PM 验收→已验收→已上线</text>
    </svg>
  </div>
}

function ReleaseGateDiagram(){
  return <div className="df-guide-canvas">
    <svg viewBox="0 0 920 250" role="img" aria-label="Bug 修复与版本发布检查门禁流程图">
      <DiagramDefs prefix="rg"/>

      <text x="20" y="24" className="dg-lane-label">Bug 修复与独立复测</text>
      <rect x="20" y="40" width="96" height="50" rx="10" className="dg-node dg-neutral"/>
      <text x="68" y="62" textAnchor="middle" className="dg-title">提交 Bug</text>
      <text x="68" y="79" textAnchor="middle" className="dg-meta">关联需求/任务</text>

      <rect x="144" y="40" width="96" height="50" rx="10" className="dg-node dg-blue"/>
      <text x="192" y="62" textAnchor="middle" className="dg-title">修复中</text>
      <text x="192" y="79" textAnchor="middle" className="dg-meta">提交修复构建</text>

      <rect x="268" y="40" width="102" height="50" rx="10" className="dg-node dg-violet"/>
      <text x="319" y="62" textAnchor="middle" className="dg-title">待复测</text>
      <text x="319" y="79" textAnchor="middle" className="dg-meta">独立身份验证</text>

      <rect x="398" y="40" width="84" height="50" rx="10" className="dg-node dg-jade"/>
      <text x="440" y="62" textAnchor="middle" className="dg-title">已关闭</text>
      <text x="440" y="79" textAnchor="middle" className="dg-meta">解除阻塞</text>

      <line x1="116" y1="65" x2="138" y2="65" className="dg-line" markerEnd="url(#rg-arrow)"/>
      <line x1="240" y1="65" x2="262" y2="65" className="dg-line" markerEnd="url(#rg-arrow)"/>
      <line x1="370" y1="65" x2="392" y2="65" className="dg-line" markerEnd="url(#rg-arrow)"/>
      <path d="M 319 90 L 319 126 L 192 126 L 192 96" className="dg-line dg-line-orange dg-dash" markerEnd="url(#rg-arrow-orange)"/>
      <text x="256" y="120" textAnchor="middle" className="dg-edge dg-edge-orange">复测驳回</text>

      <rect x="20" y="152" width="462" height="72" rx="10" className="dg-node dg-red"/>
      <text x="38" y="177" className="dg-title">阻塞拦截规则 &amp; 代码反查</text>
      <text x="38" y="197" className="dg-sub">• 勾选「阻塞」且未关闭的缺陷，会直接阻止版本登记上线</text>
      <text x="38" y="214" className="dg-sub">• 在版本管理点「代码反查」，输入 commit 可一对多反查任务、需求、缺陷和构建</text>

      <line x1="504" y1="20" x2="504" y2="232" className="dg-divider"/>

      <text x="526" y="24" className="dg-lane-label">版本发布检查（全部通过才可登记上线）</text>
      <rect x="526" y="40" width="184" height="184" rx="12" className="dg-node dg-neutral"/>
      <text x="542" y="64" className="dg-title">5 项整版门禁</text>
      <text x="542" y="88" className="dg-sub">1. 发布范围完整</text>
      <text x="542" y="112" className="dg-sub">2. 需求全部已验收</text>
      <text x="542" y="136" className="dg-sub">3. 交付与独立验证有效</text>
      <text x="542" y="160" className="dg-sub">4. 阻塞缺陷清零</text>
      <text x="542" y="184" className="dg-sub">5. 发布须知已签收</text>
      <text x="542" y="210" className="dg-meta">任一项失败 → 拦截发布</text>

      <line x1="710" y1="128" x2="736" y2="128" className="dg-line dg-line-blue" markerEnd="url(#rg-arrow-blue)"/>
      <path d="M 482 188 L 520 188" className="dg-line dg-line-red dg-dash" markerEnd="url(#rg-arrow-red)"/>

      <rect x="742" y="46" width="158" height="172" rx="12" className="dg-node dg-jade"/>
      <text x="821" y="76" textAnchor="middle" className="dg-title">登记上线</text>
      <text x="821" y="96" textAnchor="middle" className="dg-meta">只记录事实，不触发部署</text>
      <line x1="758" y1="110" x2="884" y2="110" className="dg-divider"/>
      <text x="821" y="134" textAnchor="middle" className="dg-sub">生成不可变发布快照</text>
      <text x="821" y="158" textAnchor="middle" className="dg-sub">本版需求 → 已上线</text>
      <text x="821" y="182" textAnchor="middle" className="dg-sub">关联提案 → 待复盘</text>
      <text x="821" y="204" textAnchor="middle" className="dg-meta">支持同版多构建归档</text>
    </svg>
  </div>
}

function AgentFlowDiagram(){
  return <div className="df-guide-canvas">
    <svg viewBox="0 0 920 182" role="img" aria-label="人与外部 Agent 协同与接管流程图">
      <DiagramDefs prefix="ag"/>

      <rect x="20" y="34" width="174" height="72" rx="12" className="dg-node dg-violet"/>
      <text x="107" y="62" textAnchor="middle" className="dg-title">1. 项目内授权</text>
      <text x="107" y="81" textAnchor="middle" className="dg-sub">签发令牌 · 能力集 · 有效期</text>
      <text x="107" y="97" textAnchor="middle" className="dg-meta">支持人工 / 混合 / 全自动</text>

      <rect x="248" y="34" width="186" height="72" rx="12" className="dg-node dg-blue"/>
      <text x="341" y="62" textAnchor="middle" className="dg-title">2. 外部端领活</text>
      <text x="341" y="81" textAnchor="middle" className="dg-sub">MCP / CLI / Worker 取活</text>
      <text x="341" y="97" textAnchor="middle" className="dg-meta">颁发 lease 租约 + snapshotId</text>

      <rect x="488" y="34" width="186" height="72" rx="12" className="dg-node dg-blue"/>
      <text x="581" y="62" textAnchor="middle" className="dg-title">3. 执行并回写</text>
      <text x="581" y="81" textAnchor="middle" className="dg-sub">心跳续租 · 上报进度与费用</text>
      <text x="581" y="97" textAnchor="middle" className="dg-meta">复用同一任务/Bug 业务命令</text>

      <rect x="728" y="34" width="172" height="72" rx="12" className="dg-node dg-jade"/>
      <text x="814" y="62" textAnchor="middle" className="dg-title">4. 独立验收交付</text>
      <text x="814" y="81" textAnchor="middle" className="dg-sub">释放租约 · 等待独立测试</text>
      <text x="814" y="97" textAnchor="middle" className="dg-meta">不能自审自测</text>

      <line x1="194" y1="70" x2="242" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>
      <line x1="434" y1="70" x2="482" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>
      <line x1="674" y1="70" x2="722" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>

      <line x1="560" y1="106" x2="560" y2="125" className="dg-line dg-line-orange dg-dash" markerEnd="url(#ag-arrow-orange)"/>
      <rect x="260" y="130" width="352" height="32" rx="10" className="dg-pill dg-pill-orange"/>
      <text x="436" y="150" textAnchor="middle" className="dg-edge dg-edge-orange">需求变更(快照过期) / 超限 / 撤权 → 自动暂停</text>
      <line x1="612" y1="146" x2="686" y2="146" className="dg-line dg-line-orange dg-dash" markerEnd="url(#ag-arrow-orange)"/>
      <rect x="692" y="130" width="208" height="32" rx="10" className="dg-node dg-orange"/>
      <text x="796" y="150" textAnchor="middle" className="dg-title">转「我的任务 → 待接管」</text>
    </svg>
  </div>
}

const compareThree = [
  {
    name: 'AI 提案',
    scope: '未立项想法、反馈与调研（P-xxx）',
    entry: '单条新建，或按期导入 JSON',
    next: '采纳 → 需求池；上线后自动回「待复盘」',
  },
  {
    name: '需求池',
    scope: '已立项但未排进版本的需求',
    entry: '提案采纳（必经），或成员直接新建',
    next: 'PM 排期选版本 → 进入需求看板',
  },
  {
    name: '需求看板',
    scope: '已排进具体版本、推进研发交付的需求',
    entry: '需求池排期，或 PM 指定版本直接新建',
    next: 'PM 验收 → 版本登记上线 → 已上线',
  },
] as const

const devRoutine = [
  {
    step: '1',
    title: '先看「我的任务」',
    body: '自动汇总你的跨版本待办（阻塞缺陷、协助、返工优先）；点「精简显示」隐藏空分组。',
  },
  {
    step: '2',
    title: '在需求详情拆任务',
    body: '从看板、列表或甘特表打开需求，按端拆任务并设置依赖。关闭详情会回到原位置。领取时可选提测日，多人共用一个日期，在列表改期会通知 PM。',
  },
  {
    step: '3',
    title: '领任务并带证据提交',
    body: '提交联调时填写提交号、构建号和验证说明，便于代码反查与发布核验。',
  },
  {
    step: '4',
    title: '卡点走协助或决策',
    body: '缺开发配合点「请求协助」，缺产品口径点「请求决策」，看板会自动标出卡点。',
  },
] as const

const roleMatrix = [
  ['产品负责人 (PM)', '评审/采纳提案、排期加急、答复决策、产品验收、上线复盘', '不可自审提案'],
  ['研发 (Dev)', '拆任务、领活开发、请求协助/决策、提交联调、修复 Bug', '不可自测自己交付'],
  ['测试 (QA)', '独立验证子任务、提交缺陷、独立复测关闭或驳回 Bug', '不可验证自己提交'],
  ['发布负责人 (Release)', '维护发布须知、核对发布检查、登记已发生的上线事实', '阻塞未清不能登记'],
  ['成员 / 管理员', '成员可提需求（进池）和讨论；管理员管成员角色与平台治理', '平台与项目权分离'],
] as const

const hardRules = [
  ['独立验证不可自测', '提交代码或修复 Bug 的人（含 Agent）不能自己点验证通过/复测关闭。'],
  ['改需求要重核签收', '修改需求正文、验收条件或涉及端后，旧验收会自动标为「需复核签收」。'],
  ['登记上线不触发部署', '「登记上线」只记录真实已发生的上线事实，生成不可变快照。'],
  ['防撞单与幂等保护', '写入带 revision + operationId，同时抢单仅一人成功，重试不重复写入。'],
] as const

const anchors = [
  ['#guide-flow', '1. 业务闭环图'],
  ['#guide-dev', '2. 研发交付与看板联动'],
  ['#guide-release', '3. Bug 与发布门禁'],
  ['#guide-agent', '4. Agent 与配套能力'],
  ['#guide-roles', '角色与硬规则'],
] as const

export function UserGuide(){
  const {project,go,open,allowedPage}=useWork()

  function jumpToSection(selector:string){
    const target=document.querySelector(selector)
    if(target)target.scrollIntoView({behavior:'smooth',block:'start'})
  }

  return <div className="df-ac-stack df-guide">
    <section className="panel inset">
      <div className="df-ac-hero">
        <span className="tile blue"><BookOpen size={20}/></span>
        <div className="df-ac-identity">
          <div className="row wrap">
            <h2>云雀 Skylark 平台使用手册</h2>
            <span className="pill blue">业务逻辑说明</span>
            <span className="pill gray">开发协作指南</span>
          </div>
          <div className="df-ac-sub">
            <span>4 张流程图快速看懂云雀（Skylark）全链路业务：从想法提案、研发交付、测试拦截到版本上线与 Agent 协同。</span>
          </div>
        </div>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('mine')}>我的任务</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('board')}>需求看板</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('detail')}>迭代记录</Link>
        </div>}
      </div>
      <div className="df-guide-toc" aria-label="手册章节导航">
        {anchors.map(([href,label])=><button key={href} type="button" className="df-guide-chip" onClick={()=>jumpToSection(href)}>{label}</button>)}
      </div>
    </section>

    <section id="guide-flow" className="panel">
      <div className="df-ac-head">
        <h3>1. 核心闭环：AI 提案 → 需求池 → 需求看板 → 上线复盘</h3>
        <span className="grow"/>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('ideas')}>AI 提案</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('pool')}>需求池</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('board')}>需求看板</Link>
        </div>}
      </div>
      <div className="df-ac-pad df-ac-stack">
        <LifecycleDiagram/>
        <div className="tableScroll">
          <table className="data df-ac-table df-guide-table">
            <thead>
              <tr>
                <th>模块</th>
                <th>里面放什么</th>
                <th>怎么进来</th>
                <th>流向哪里</th>
              </tr>
            </thead>
            <tbody>
              {compareThree.map(row=><tr key={row.name}>
                <td className="df-ac-nowrap"><b>{row.name}</b></td>
                <td>{row.scope}</td>
                <td>{row.entry}</td>
                <td>{row.next}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section id="guide-dev" className="panel">
      <div className="df-ac-head">
        <h3>2. 研发日常流转 &amp; 看板自动联动</h3>
        <span className="grow"/>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('mine')}>我的任务</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('detail')}>迭代记录</Link>
        </div>}
      </div>
      <div className="df-ac-pad df-ac-stack">
        <DevTaskDiagram/>
        <ol className="df-guide-routine">
          {devRoutine.map(item=><li key={item.step} className="df-guide-routine-item">
            <span className="df-guide-num">{item.step}</span>
            <div>
              <b>{item.title}</b>
              <p>{item.body}</p>
            </div>
          </li>)}
        </ol>
      </div>
    </section>

    <section id="guide-release" className="panel">
      <div className="df-ac-head">
        <h3>3. Bug 闭环、代码反查与版本发布门禁</h3>
        <span className="grow"/>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('bugs')}>Bug 管理</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('versions')}>版本管理</Link>
        </div>}
      </div>
      <div className="df-ac-pad">
        <ReleaseGateDiagram/>
      </div>
    </section>

    <section id="guide-agent" className="panel">
      <div className="df-ac-head">
        <h3>4. 人与外部 Agent 协同，以及配套模块</h3>
        <span className="grow"/>
        {project&&allowedPage('agents')&&<Link icon={ArrowUpRight} onClick={()=>go('agents')}>Agent 授权</Link>}
      </div>
      <div className="df-ac-pad df-ac-stack">
        <AgentFlowDiagram/>
        <div className="df-guide-extras">
          <div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile jade"><Blocks size={16}/></span>
              <b>Skill 管理</b>
              <span className="grow"/>
              {project&&<Link icon={ArrowUpRight} onClick={()=>go('skills')}>前往</Link>}
            </div>
            <p>维护全局与项目技能规范，开发任务中可登记实际使用的受托技能。</p>
          </div>
          <div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile blue"><Clock3 size={16}/></span>
              <b>工时与投入</b>
              <span className="grow"/>
              {project&&<Link icon={ArrowUpRight} onClick={()=>go('wh-week')}>前往</Link>}
            </div>
            <p>独立按周登记/核对工时、统计需求与版本投入、按月封存并导出 Excel。</p>
          </div>
          <div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile gray"><Users size={16}/></span>
              <b>项目记忆</b>
              <span className="grow"/>
              {project&&<Link icon={ArrowUpRight} onClick={()=>open({kind:'history'})}>查询</Link>}
            </div>
            <p>按关键词回查原始提案、产品决策、交付记录、发布快照与复盘结论。</p>
          </div>
        </div>
      </div>
    </section>

    <section id="guide-roles" className="panel">
      <div className="df-ac-head">
        <h3>5. 角色职责与 4 条必知硬规则</h3>
        <span className="grow"/>
        <small>由服务端逐次校验，遇到 403 / 409 通常命中下列规则</small>
      </div>
      <div className="df-ac-pad df-ac-stack">
        <div className="tableScroll">
          <table className="data df-ac-table df-guide-table">
            <thead>
              <tr>
                <th>角色</th>
                <th>核心动作</th>
                <th>边界限制</th>
              </tr>
            </thead>
            <tbody>
              {roleMatrix.map(([role,can,limit])=><tr key={role}>
                <td className="df-ac-nowrap"><b>{role}</b></td>
                <td>{can}</td>
                <td>{limit}</td>
              </tr>)}
            </tbody>
          </table>
        </div>

        <div className="df-guide-rules">
          {hardRules.map(([title,detail])=><div key={title} className="df-guide-rule">
            <div className="row">
              <ShieldAlert size={16} className="blue" aria-hidden/>
              <b>{title}</b>
            </div>
            <p>{detail}</p>
          </div>)}
        </div>

        <Alert tone="info" title="快捷键与通知入口">
          在任意工作区按 <kbd>/</kbd> 可快速聚焦搜索框；顶栏铃铛集中提示未读讨论、待确认决策和需求否决通知。
        </Alert>

        <div className="df-guide-foot">
          <CheckCircle2 size={15} className="blue" aria-hidden/>
          <span>平台不内置大模型，外部 Agent 仅在项目授权范围内通过 MCP / CLI / Worker 协作。</span>
        </div>
      </div>
    </section>
  </div>
}
