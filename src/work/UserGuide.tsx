import {
  ArrowUpRight,
  Blocks,
  BookOpen,
  CheckCircle2,
  Clock3,
  ShieldAlert,
  Users,
} from 'lucide-react'
import {isMotionReduced} from '@admin/app/motionPreferences'
import {Alert} from '../ui'
import {Link} from './controls'
import {canWh} from '../workHours'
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

function FlowSteps({steps}:{steps:[string,string][]}){
  return <ol className="guide-steps">{steps.map(([title,text],index)=><li key={title}>
    <span className="df-guide-num">{index+1}</span><div><b>{title}</b><p>{text}</p></div>
  </li>)}</ol>
}
function LifecycleDiagram(){
  return <div className="df-guide-canvas">
    <FlowSteps steps={[["AI 提案 · 评估想法","产品审核后采纳入池，证据不足可先调研。"],["需求池 · 安排版本","产品评估未排期需求。也可以直接新建需求，已有版本时可直接排期。"],["需求看板 · 领取交付","研发直接交付或拆分，独立验证通过后交给产品验收。"],["版本管理 · 登记上线","发布检查通过后登记。关联提案回到待复盘，对照上线结果结案或继续观察。"]]}/>
    <svg viewBox="0 0 920 278" role="img" aria-label="AI 提案、需求池、需求看板与版本发布闭环流程图">
      <DiagramDefs prefix="lc"/>

      <rect x="20" y="66" width="176" height="82" rx="12" className="dg-node dg-violet"/>
      <text x="108" y="96" textAnchor="middle" className="dg-title">AI 提案 (P-xxx)</text>
      <text x="108" y="116" textAnchor="middle" className="dg-sub">想法收集 · 影响×成本筛选</text>
      <text x="108" y="134" textAnchor="middle" className="dg-meta">待审核 / 待调研</text>

      <rect x="260" y="66" width="176" height="82" rx="12" className="dg-node dg-neutral"/>
      <text x="348" y="96" textAnchor="middle" className="dg-title">需求池 (未排期)</text>
      <text x="348" y="116" textAnchor="middle" className="dg-sub">先评估，再安排版本</text>
      <text x="348" y="134" textAnchor="middle" className="dg-meta">待评估 / 已否决</text>

      <rect x="500" y="66" width="184" height="82" rx="12" className="dg-node dg-blue"/>
      <text x="592" y="96" textAnchor="middle" className="dg-title">需求看板 &amp; 迭代记录</text>
      <text x="592" y="116" textAnchor="middle" className="dg-sub">已排期 · 直接交付或拆分</text>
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

      <text x="108" y="258" textAnchor="middle" className="dg-footnote">未采纳 · 保留原因</text>
      <text x="348" y="258" textAnchor="middle" className="dg-footnote">已否决 → 恢复评估 → 待评估</text>
      <text x="706" y="258" textAnchor="middle" className="dg-footnote">已采纳的提案先入池，选定版本后才上看板</text>
    </svg>
  </div>
}

function DevTaskDiagram(){
  return <div className="df-guide-canvas">
    <FlowSteps steps={[["我的任务 · 领取","研发确认负责人和预计提测日，先处理前置任务。"],["开发交付 · 提测","提交构建和证据，需联调时先联调再交独立验证。"],["独立验证 · 按条款核对","退回后由研发返工再交付。通过后回原需求核对剩余条款。"],["需求详情 · 产品验收","完成全部验证并解除阻塞后，产品负责人核对交付，交给版本负责人发布。"]]}/>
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
      <text x="624" y="81" textAnchor="middle" className="dg-meta">由其他人独立验证</text>

      <rect x="742" y="40" width="158" height="54" rx="10" className="dg-node dg-jade"/>
      <text x="821" y="64" textAnchor="middle" className="dg-title">已完成</text>
      <text x="821" y="81" textAnchor="middle" className="dg-meta">通过所有条款，等产品验收</text>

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
      <text x="154" y="201" textAnchor="middle" className="dg-title">任务求助或指定任务等决定</text>
      <text x="154" y="218" textAnchor="middle" className="dg-meta">看板显示待协作，其他任务可继续</text>
      <rect x="308" y="182" width="282" height="44" rx="10" className="dg-node dg-orange"/>
      <text x="449" y="201" textAnchor="middle" className="dg-title">整条需求等待答复</text>
      <text x="449" y="218" textAnchor="middle" className="dg-meta">看板显示待发起人确认，等产品答复</text>
      <rect x="610" y="182" width="290" height="44" rx="10" className="dg-node dg-neutral"/>
      <text x="755" y="201" textAnchor="middle" className="dg-title">只提问，不暂停开发</text>
      <text x="755" y="218" textAnchor="middle" className="dg-meta">任务可继续，产品验收前要答复</text>

      <line x1="20" y1="244" x2="900" y2="244" className="dg-divider"/>
      <text x="20" y="264" className="dg-lane-label">多种情况同时出现时，看板优先显示左边的阶段。解除一项后，按剩余情况重新判断。</text>

      <rect x="20" y="274" width="114" height="24" rx="6" className="dg-pill"/>
      <text x="77" y="290" textAnchor="middle" className="dg-meta">1. 人工等待</text>
      <line x1="134" y1="286" x2="148" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="150" y="274" width="118" height="24" rx="6" className="dg-pill dg-pill-orange"/>
      <text x="209" y="290" textAnchor="middle" className="dg-meta">2. 待发起人确认</text>
      <line x1="268" y1="286" x2="282" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="284" y="274" width="84" height="24" rx="6" className="dg-pill dg-pill-orange"/>
      <text x="326" y="290" textAnchor="middle" className="dg-meta">3. 待协作</text>
      <line x1="368" y1="286" x2="382" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="384" y="274" width="110" height="24" rx="6" className="dg-pill dg-pill-blue"/>
      <text x="439" y="290" textAnchor="middle" className="dg-meta">4. 进行中</text>
      <line x1="494" y1="286" x2="508" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="510" y="274" width="84" height="24" rx="6" className="dg-pill dg-pill-blue"/>
      <text x="552" y="290" textAnchor="middle" className="dg-meta">5. 联调中</text>
      <line x1="594" y1="286" x2="608" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="610" y="274" width="84" height="24" rx="6" className="dg-pill"/>
      <text x="652" y="290" textAnchor="middle" className="dg-meta">6. 待测试</text>
      <line x1="694" y1="286" x2="708" y2="286" className="dg-line" markerEnd="url(#dt-arrow)"/>

      <rect x="710" y="274" width="190" height="24" rx="6" className="dg-pill dg-pill-jade"/>
      <text x="805" y="290" textAnchor="middle" className="dg-meta">7. 产品验收 → 登记上线</text>
    </svg>
  </div>
}

function ReleaseGateDiagram(){
  return <div className="df-guide-canvas">
    <FlowSteps steps={[["Bug 管理 · 登记问题","关联需求或子任务，明确优先级与是否阻塞上线。"],["修复 · 独立复测","修复者提交依据，未参与修复且有验证权限的成员复测。失败退回修复。"],["版本管理 · 发布检查","有缺口时点对应项处理，返回重新检查。通过后再按权限登记上线。"]]}/>
    <svg viewBox="0 0 920 250" role="img" aria-label="Bug 修复与版本发布检查门禁流程图">
      <DiagramDefs prefix="rg"/>

      <text x="20" y="24" className="dg-lane-label">Bug 修复与独立复测</text>
      <rect x="20" y="40" width="96" height="50" rx="10" className="dg-node dg-neutral"/>
      <text x="68" y="62" textAnchor="middle" className="dg-title">待领取</text>
      <text x="68" y="79" textAnchor="middle" className="dg-meta">公开或预指派</text>

      <rect x="144" y="40" width="96" height="50" rx="10" className="dg-node dg-blue"/>
      <text x="192" y="62" textAnchor="middle" className="dg-title">修复中</text>
      <text x="192" y="79" textAnchor="middle" className="dg-meta">变更与自测</text>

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
      <text x="38" y="197" className="dg-sub">• 阻塞项挂起仍拦截上线，关闭或撤销才解除，重开后恢复阻塞</text>
      <text x="38" y="214" className="dg-sub">• 在版本管理点「代码反查」，输入 commit 可一对多反查任务、需求、缺陷和构建</text>

      <line x1="504" y1="20" x2="504" y2="232" className="dg-divider"/>

      <text x="526" y="24" className="dg-lane-label">版本发布检查（全部通过才可登记上线）</text>
      <rect x="526" y="40" width="184" height="184" rx="12" className="dg-node dg-neutral"/>
      <text x="542" y="64" className="dg-title">6 项发布检查</text>
      <text x="542" y="88" className="dg-sub">1. 发布范围完整</text>
      <text x="542" y="112" className="dg-sub">2. 需求全部已验收</text>
      <text x="542" y="136" className="dg-sub">3. 交付与独立验证有效</text>
      <text x="542" y="160" className="dg-sub">4. 阻塞缺陷清零</text>
      <text x="542" y="184" className="dg-sub">5. 已填写发布须知</text>
      <text x="542" y="208" className="dg-sub">6. 已确认当前须知</text>

      <line x1="710" y1="128" x2="736" y2="128" className="dg-line dg-line-blue" markerEnd="url(#rg-arrow-blue)"/>
      <path d="M 482 188 L 520 188" className="dg-line dg-line-red dg-dash" markerEnd="url(#rg-arrow-red)"/>

      <rect x="742" y="46" width="158" height="172" rx="12" className="dg-node dg-jade"/>
      <text x="821" y="76" textAnchor="middle" className="dg-title">登记上线</text>
      <text x="821" y="96" textAnchor="middle" className="dg-meta">核对回退方案和实际构建</text>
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
    <FlowSteps steps={[["授权 · 接入","签发令牌后复制 MCP 或 CLI 配置。接入时核对职责、项目简报和业务规则。"],["协作 · 交付","领取后核对原需求和相似交付。有疑问时回原讨论点名。独立测试按原条款验证，修复后复测。"],["异常 · 接管","在运行记录核对现场和执行权，按权限交回或接管，回原需求继续处理。"]]}/>
    <svg viewBox="0 0 920 182" role="img" aria-label="人与外部 Agent 协同与接管流程图">
      <DiagramDefs prefix="ag"/>

      <rect x="20" y="34" width="174" height="72" rx="12" className="dg-node dg-violet"/>
      <text x="107" y="62" textAnchor="middle" className="dg-title">1. 授权与接入</text>
      <text x="107" y="81" textAnchor="middle" className="dg-sub">选职责、知识和有效期</text>
      <text x="107" y="97" textAnchor="middle" className="dg-meta">复制 MCP 或 CLI 配置</text>

      <rect x="248" y="34" width="186" height="72" rx="12" className="dg-node dg-blue"/>
      <text x="341" y="62" textAnchor="middle" className="dg-title">2. 熟悉项目</text>
      <text x="341" y="81" textAnchor="middle" className="dg-sub">阅读简报、规则和历史</text>
      <text x="341" y="97" textAnchor="middle" className="dg-meta">接到工作后核对原需求</text>

      <rect x="488" y="34" width="186" height="72" rx="12" className="dg-node dg-blue"/>
      <text x="581" y="62" textAnchor="middle" className="dg-title">3. 协作与交付</text>
      <text x="581" y="81" textAnchor="middle" className="dg-sub">有疑问时在原讨论点名</text>
      <text x="581" y="97" textAnchor="middle" className="dg-meta">回报进度，提交交付依据</text>

      <rect x="728" y="34" width="172" height="72" rx="12" className="dg-node dg-jade"/>
      <text x="814" y="62" textAnchor="middle" className="dg-title">4. 独立验证</text>
      <text x="814" y="81" textAnchor="middle" className="dg-sub">按原条款测试本轮交付</text>
      <text x="814" y="97" textAnchor="middle" className="dg-meta">修复后复测，再交产品验收</text>

      <line x1="194" y1="70" x2="242" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>
      <line x1="434" y1="70" x2="482" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>
      <line x1="674" y1="70" x2="722" y2="70" className="dg-line dg-line-blue" markerEnd="url(#ag-arrow-blue)"/>

      <line x1="560" y1="106" x2="560" y2="125" className="dg-line dg-line-orange dg-dash" markerEnd="url(#ag-arrow-orange)"/>
      <rect x="260" y="130" width="352" height="32" rx="10" className="dg-pill dg-pill-orange"/>
      <text x="436" y="150" textAnchor="middle" className="dg-edge dg-edge-orange">需求有变、超出限额或撤权时，先核对再继续</text>
      <line x1="612" y1="146" x2="686" y2="146" className="dg-line dg-line-orange dg-dash" markerEnd="url(#ag-arrow-orange)"/>
      <rect x="692" y="130" width="208" height="32" rx="10" className="dg-node dg-orange"/>
      <text x="796" y="150" textAnchor="middle" className="dg-title">「我的任务 → 待接管」</text>
    </svg>
  </div>
}

const compareThree = [
  {
    name: 'AI 提案',
    scope: '未立项想法、反馈与调研（P-xxx）',
    entry: '单条新建，或按期导入 JSON',
    next: '采纳后入池，关联需求上线后待复盘',
  },
  {
    name: '需求池',
    scope: '未排进版本的需求，含已否决记录',
    entry: '采纳提案，或新建时不选版本',
    next: '待评估 → 选版本 → 看板。已否决可恢复评估',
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
    body: '需求和子任务各填自己的预计提测日和预估人天。直接指派的任务从「子任务计划」补填。交付时填实际完成时间和本人新增投入，拆分后的需求由领取人点「完成需求开发」。',
  },
  {
    step: '2',
    title: '自己交付，或拆分协作',
    body: '一个人做就点「提交交付」。多人做就拆任务。指派给真人且前置已完成时自动开工，其他任务等前置满足后领取。',
  },
  {
    step: '3',
    title: '提交联调，独立验证',
    body: '填写提交标识和自测说明。测试可从待联调直接验证。部分通过仍待测试，退回到「待我返工」，修好后在原任务重新提交。',
  },
  {
    step: '4',
    title: '验证通过后谁来收尾',
    body: '任务全完成后需求仍显示「待测试」。决定已答复、阻塞已解除且验证有效，PM 在「待我确认」验收。发布负责人登记后才显示「已上线」。',
  },
] as const

const roleMatrix = [
  ['产品 (PM)', '评审/采纳提案、排期加急、答复决策、产品验收、上线复盘', '不可自审提案'],
  ['研发 (Dev)', '拆任务、领活开发、请求协助/决策、提交联调、修复 Bug', '不能验证本人交付'],
  ['测试 (QA)', '独立验证子任务、提交缺陷、独立复测关闭或驳回 Bug', '不可验证自己提交'],
  ['发布负责人 (Release)', '维护发布须知、核对发布检查、登记已发生的上线事实', '阻塞未清不能登记'],
  ['成员 / 管理员', '成员可提需求、领取和交付。管理员管理项目与角色', '平台与项目权分离'],
] as const

const hardRules = [
  ['独立验证不可自测', '提交代码或修复 Bug 的人（含 Agent）不能自己点验证通过/复测关闭。'],
  ['改需求要重核签收', '改正文、验收条款或版本后，旧验收失效。复验受影响的交付后，再做产品验收。'],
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
  const {project,user,go,open,allowedPage}=useWork()

  function jumpToSection(selector:string){
    const target=document.querySelector(selector)
    if(!target)return
    target.querySelector('h3')?.focus({preventScroll:true})
    target.scrollIntoView({behavior:isMotionReduced()?'instant':'smooth',block:'start'})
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
            <span>从新建需求到登记上线，用四张图看清当前谁在处理、下一步怎么做。</span>
          </div>
        </div>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('mine')}>我的任务</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('board')}>需求看板</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('detail')}>迭代记录</Link>
        </div>}
      </div>
      <nav className="df-guide-toc" aria-label="手册章节导航">
        {anchors.map(([href,label])=><button key={href} type="button" className="df-guide-chip" onClick={()=>jumpToSection(href)}>{label}</button>)}
      </nav>
    </section>

    <section id="guide-flow" className="panel" data-return-key="guide-flow">
      <div className="df-ac-head">
        <h3 tabIndex={-1}>1. 核心闭环：AI 提案 → 需求池 → 需求看板 → 上线复盘</h3>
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

    <section id="guide-dev" className="panel" data-return-key="guide-dev">
      <div className="df-ac-head">
        <h3 tabIndex={-1}>2. 研发日常流转 &amp; 看板自动联动</h3>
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
        <div className="df-guide-foot"><span>看到「待完善、待讨论、受阻」或手动设置的「待协作、待发起人确认」，由等待责任人或协调人点「解除等待」。需求或子任务求助后，双方都能在「我的任务 → 协助请求」找到。接收人可从铃铛打开，提交回复或选择「无法协助」。发起人可随时撤回。子任务负责人不回应时，需求负责人可在子任务里点「撤回或改派」。产品问题到「等我决定」答复。每次只解除对应的一项。</span></div>
      </div>
    </section>

    <section id="guide-release" className="panel">
      <div className="df-ac-head">
        <h3 tabIndex={-1}>3. Bug 闭环、代码反查与版本发布门禁</h3>
        <span className="grow"/>
        {project&&<div className="row wrap">
          <Link icon={ArrowUpRight} onClick={()=>go('bugs')}>Bug 管理</Link>
          <Link icon={ArrowUpRight} onClick={()=>go('versions')}>版本管理</Link>
        </div>}
      </div>
      <div className="df-ac-pad df-ac-stack">
        <ReleaseGateDiagram/>
        <div className="df-guide-foot"><span>首次上线前，已验收的修复换了构建，PM 先撤回验收，再核对新修复并重新验收。上线后重开的缺陷，修复并独立复测后按新构建登记，原发布记录保留。</span></div>
      </div>
    </section>

    <section id="guide-agent" className="panel">
      <div className="df-ac-head">
        <h3 tabIndex={-1}>4. 人与外部 Agent 协同，以及配套模块</h3>
        <span className="grow"/>
        {project&&allowedPage('agents')&&<Link icon={ArrowUpRight} onClick={()=>go('agents')}>Agent 授权</Link>}
      </div>
      <div className="df-ac-pad df-ac-stack">
        <AgentFlowDiagram/>
        <div className="df-guide-foot"><span>全自动项目可在「查看授权」绑定本机专用对话。选择「收到点名」后，云雀可唤醒空闲对话回到原讨论。点名不会分派工作。</span></div>
        <div className="df-guide-extras">
          <div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile jade"><Blocks size={16}/></span>
              <b>Skill 管理</b>
              <span className="grow"/>
              {project&&<Link icon={ArrowUpRight} onClick={()=>go('skills')}>打开 Skill 管理</Link>}
            </div>
            <p>接入后按职责阅读简报。项目知识提供现行规则和出处，项目记忆提供相似需求和历史交付，两项需分别授权。通用步骤随工作提供，无需安装。</p>
          </div>
          {(canWh(user,'wh_log')||canWh(user,'wh_summary'))&&<div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile blue"><Clock3 size={16}/></span>
              <b>工时与投入</b>
              <span className="grow"/>
              {project&&canWh(user,'wh_log')&&<Link icon={ArrowUpRight} onClick={()=>go('wh-week')}>我的工时</Link>}
              {project&&canWh(user,'wh_summary')&&<Link icon={ArrowUpRight} onClick={()=>go('wh-people')}>工时统计</Link>}
            </div>
            <p>需求详情点「投入」查看单条记录。「我的工时」可按人天补录。{user.workHours?.planning&&'打开「工时排期」，点岗位格填自己的预估人天。'}统计和导出范围由项目角色决定。</p>
          </div>}
          <div className="df-guide-extra">
            <div className="row wrap">
              <span className="tile gray"><Users size={16}/></span>
              <b>项目记忆</b>
              <span className="grow"/>
              {project&&<Link icon={ArrowUpRight} onClick={()=>open({kind:'history'})}>检索项目记忆</Link>}
            </div>
            <p>按关键词回查原始提案、产品决策、交付记录、发布快照与复盘结论。</p>
          </div>
        </div>
      </div>
    </section>

    <section id="guide-roles" className="panel">
      <div className="df-ac-head">
        <h3 tabIndex={-1}>5. 角色职责与 4 条必知硬规则</h3>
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
          点顶栏铃铛，按 <kbd>/</kbd> 搜索通知。「讨论」可查历史消息和本次会话的草稿。搜索跳过了前面的未读回复时，点「从首条查看」回到第一条未读。可就地回复，按 <kbd>Esc</kbd> 返回列表。
          「未读」可按类型筛选，批量已读只处理当前筛选中的讨论和提测通知。决定和否决通知需逐条处理。
        </Alert>

        <Alert tone="info" title="开启桌面提醒">
          从铃铛点「桌面提醒」并开启，在浏览器提示中选「允许」。默认仅提醒 @我，可改选「全部未读消息」。保留项目页面，切到其他窗口时会收到提醒。点击讨论提醒可查看原文。桌面隐藏姓名和正文。没看到提醒时先点「发送测试提醒」，再检查网站权限、系统通知和专注模式。
        </Alert>
        <Alert tone="info" title="提醒成员或 Agent">
          在需求讨论或通知回复里输入 <kbd>@</kbd>，从候选列表选择同事或 Agent，也可用方向键和回车选择。选中后名字会高亮。只有被选中的人或 Agent 收到提醒，其他项目成员仍能查看原文。
          在铃铛的「@我」里查看消息，点右上角的扬声器开关提示音。首次使用需先与页面交互，音量在「外观与音效」里调整。Agent 可点名同事或其他 Agent，也可在原讨论回复你。支持订阅的客户端能实时查收，其他客户端可主动查看收件箱。点名不会自动领取工作。
        </Alert>
        <Alert tone="info" title="跟进发出的提醒">
          在消息旁点「回复」会自动提醒原作者。取消回复会保留正文。点回信上方的摘要可以查看原话，点「返回刚才的消息」回到回复。
          在需求讨论里点「引用讨论」，可将原话转成子任务或 Bug。点留言下的编号可查看处理结果。
          在铃铛的「讨论」里选「我发出的 @」，可按姓名、需求或内容查找。选「未读或未签收」查看哪些提醒还在等对方确认。同一条消息提醒多人时分别显示结果。
          要检查 Agent 是否在监听，请在「Agent 授权」点「查看授权」，核对「实时收件」。看到监听连接后，仍需查看消息下方的签收或回复。发送中断时先点「核对发送结果」。
        </Alert>

        <div className="df-guide-foot">
          <CheckCircle2 size={15} className="blue" aria-hidden/>
          <span>平台不内置大模型，外部 Agent 仅在项目授权范围内通过 MCP / CLI / Worker 协作。</span>
        </div>
      </div>
    </section>
  </div>
}
