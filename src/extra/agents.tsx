import {Section,SectionLinks} from '../work/Section'
import { useId, useState } from 'react'
import {useQuery} from '@tanstack/react-query'
import {isAutomationManager} from '../roles'
import { Bot, CirclePause, Eye, EyeOff, HandHelping, KeyRound, Plus, RefreshCw, RotateCcw, Settings2, Wrench } from 'lucide-react'
import { CopyButton } from '@arc/copy-button/copy-button'
import { BASE_PATH } from '../basePath'
import { useDevflow, usePageState } from '../client'
import { JumpMenu, ReturnLink } from '../work/controls'
import { knowledgeLabels, knowledgePhases, type KnowledgePhase } from '../knowledge'
import { useExpiry } from '../work/expiry'
import { useWork } from '../work/context'
import { ownMaintenance } from '../work/model'
import { Alert, Checkbox, Input, Textarea } from '../ui'
import './knowledge-grants.css'
import { Btn, Choice, command, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, Refresh, SearchBox, Seg, Status, Strip, Table, Tick, Who, type Dismiss } from './common'
import { activeGrants, agentState, can, capabilities, capabilityNames, dateTime, defaultPolicy, delegatableCapabilities, filterRuns, iso, matches, modes, ref, runBudget, runCost, runRights, terms, unique, type Run } from './model'

import {ItemPolicy, QueueTable} from './item-policy'
import {NewMaintenance, RuleDetail, RuleTable} from './maintenance-rules'
import {type Kind, type QueueRow, type Rule, type Target} from './automation-model'

const allTabs=['Agent 授权','运行记录','维护任务','周期维护','执行队列','接入说明'] as const
const actions: Record<string,string>={pause:'暂停运行',takeover:'人工接管',requeue:'交回队列'}
const kinds: Record<string,string>={task:'子任务',requirement:'需求',bug:'Bug',maintenance:'维护'}
type Agent = {id:string;name:string;capabilities:string[];expiresAt:string;issuedBy?:string;issuedByName?:string;revokedAt?:string;rotatedAt?:string;clientMode?:string;lastSeen?:string;memory?:boolean;knowledge?:KnowledgePhase[]}
type Popup = 'issue'|'policy'|'maintenance'|'item'|null
function serviceUrl() {
  if (typeof window==='undefined') return 'http://127.0.0.1:5197'
  const origin=window.location.origin
  if (!BASE_PATH && (origin==='http://127.0.0.1:5196' || origin==='http://localhost:5196')) return origin.replace(':5196',':5197')
  if (/^https:\/\//.test(origin) || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(origin)) return origin+BASE_PATH
  return 'http://127.0.0.1:5197'
}
function mcpConfigText(projectId:string,token:string) {
  return JSON.stringify({
    mcpServers:{
      devflow:{
        command:'node',
        args:['/path/to/skylark-devflow/connector/mcp.ts'],
        env:{DEVFLOW_URL:serviceUrl(),DEVFLOW_PROJECT:projectId,DEVFLOW_TOKEN:token},
      },
    },
  },null,2)
}
export default function Agents() {
  const {data,project,user,id,navigate,can:permit} = useDevflow()
  const agents = data.agents as Agent[]
  const runs = data.runs as Run[]
  const tasks = data.maintenance
  const rules:Rule[]=data.maintenanceRules ?? []
  const queue:QueueRow[]=data.automationQueue ?? []
  const [prefix,kind,workId]=id.split(':')
  const restriction=prefix==='policy' && kind && workId?{kind:kind as Kind,id:workId}:undefined
  const rule=rules.find(r=>r.id===id)
  const policy = {...defaultPolicy,...data.policies[0]}
  const [popup,open] = useState<Popup>(null)
  const [inspected,inspect]=usePageState('agent-id','')
  const now=useExpiry(agents.map(a=>a.expiresAt))
  const active=new Set(activeGrants(data.members,agents,now).map(a=>a.id))
  const status=(a:Agent)=>agentState(a,now,active.has(a.id))
  const mgr = !!user&&isAutomationManager(user)
  const maintain = mgr || (can(project!,'dev') && permit('develop'))
  const delegatable = delegatableCapabilities(user, project!.role)
  const visibleTabs = mgr ? [...allTabs] : (maintain || tasks.length ? [allTabs[0],allTabs[1],allTabs[2],allTabs[5]] : [allTabs[0],allTabs[1],allTabs[5]])
  const initialTab = id==='guide' ? allTabs[5]
    : mgr && restriction ? allTabs[4]
    : mgr && rule ? allTabs[3]
    : (maintain || tasks.length) && tasks.some(m=>m.id===id) ? allTabs[2]
    : runs.some(r=>r.id===id) ? allTabs[1] : allTabs[0]
  const {backFromRecord}=useWork()
  const [tab,show] = usePageState<string>('agent-tab',initialTab)
  const activeTab = visibleTabs.includes(tab as typeof allTabs[number]) ? tab : visibleTabs[0]
  const [q,search] = usePageState('agent-query','')
  const [name,filter] = usePageState('agent-filter','')
  const [state,choose] = usePageState('agent-state','')
  const reset=()=>{search('');filter('');choose('')}
  const switchTab=(next:string)=>{reset();show(next)}
  const openRecord=(key:string)=>navigate('agents',key)
  const openPolicy=({kind,id}:Target)=>openRecord('policy:'+kind+':'+id)
  const close=()=>{open(null);inspect('');if(id&&!backFromRecord())navigate('agents')}
  const showRuns=(a:Agent)=>{
    // Closing a deep link returns to its caller. Opening runs instead keeps that caller one step back.
    inspect('')
    if(id)navigate('agents','','replace')
    switchTab(allTabs[1]);filter(a.name)
  }
  const current = runs.find(r=>r.id===id)
  const item = tasks.find(m=>m.id===id)
  const ag = agents.find(a=>a.id===(inspected||id))
  const runList=filterRuns(runs,q,name,state)
  const maintenance=tasks.toReversed().filter(t=>matches(q,t.id,t.title,t.source,t.key,t.owner,t.version,t.end) && (!state || t.state===state))
  const grants=agents.filter(a=>matches(q,a.name,a.issuedByName,capabilityNames(a.capabilities)) && (!state || status(a)===state))
  const recurring=rules.toReversed().filter(r=>matches(q,r.id,r.title,r.key,r.source,r.end,r.version,r.queueReason) && (!state || state===(r.enabled?'已启用':'已停用')))
  const pending=queue.filter(r=>matches(q,r.id,r.title,r.reason,r.end,r.owner,r.version,capabilities[r.action]) && (!state || r.state===state))
  const states = activeTab===allTabs[3]?['已启用','已停用']:activeTab===allTabs[4]?unique(queue.map(r=>r.state)):activeTab===allTabs[0]?['已授权','已过期','已撤销','已失效']:unique((activeTab===allTabs[1]?runs:tasks).map(i=>i.state))
  const countsMap: Record<string,number|undefined> = {
    [allTabs[0]]:agents.length,[allTabs[1]]:runs.length,[allTabs[2]]:tasks.length,[allTabs[3]]:rules.length,[allTabs[4]]:queue.length,[allTabs[5]]:undefined,
  }
  const empty = <Empty onClick={reset}/>
  return <main className="workspace ex-page">
    <div className="heading"><h1>外部 Agent <span className="counter">{agents.length}</span></h1><div className="row wrap">
      <ReturnLink/>
      {mgr && <Btn icon={Settings2} onClick={()=>open('policy')}>自动化规则</Btn>}
      {delegatable.length>0 && <Btn icon={KeyRound} variant="primary" onClick={()=>open('issue')}>授权 Agent</Btn>}
    </div></div>
    <section className="panel intro row wrap"><span className="tile violet"><Bot size={24}/></span>
      {mgr ? <div><h3>{modes[policy.mode]} · {policy.paused?'已暂停':policy.mode==='manual'?'停止新取活':policy.mode==='mixed'?'按编号领取':'执行端主动取活'}</h3>
        <small>项目并发 {policy.maxConcurrent} · 单轮 {policy.maxMinutes} 分钟 · 重试 {policy.maxRetries} 次 · 运行中 {runs.filter(r=>r.state==='运行中').length}{policy.maxCost!=null&&' · 单轮上限 '+policy.maxCost+' '+policy.costUnit}</small>
        <small>自动取活需要常驻或定时运行的外部客户端。授权不会启动客户端。</small></div>
      : <div><h3>个人账号范围授权 · 外部 Agent</h3>
        <small>当前账号最高可授予：{capabilityNames(delegatable)}。受托 Agent 不会超出本人账号权限，同时受项目自动化规则约束。</small>
        <small>自动取活需由产品负责人或管理员配置自动化模式。授权不会启动外部客户端。</small></div>}
      <span className="grow"/>
      {maintain && <Btn icon={Plus} onClick={()=>open('maintenance')}>{mgr && activeTab===allTabs[3]?'新建周期维护':'新建维护任务'}</Btn>}
    </section>
    <section className="panel inset agent-results"><div className="row agent-tabs"><Strip items={visibleTabs} counts={visibleTabs.map(t=>countsMap[t])} value={activeTab} onChange={switchTab}/>
      <JumpMenu title="全部分组" caption="分组" labels={visibleTabs} counts={visibleTabs.map(t=>countsMap[t])} active={visibleTabs.findIndex(t=>t===activeTab)} onChange={i=>switchTab(visibleTabs[i])}/></div>
      {activeTab!==allTabs[5] && <div className="toolbar"><SearchBox label={activeTab===allTabs[0]?'搜索名称、授权人或能力':'搜索编号、标题或执行者'} value={q} onChange={search}/>
        <Filter label="全部状态" items={states} value={state} onChange={choose} width={134}/>
        {activeTab===allTabs[1] && <Filter label="执行端" items={unique(runs.map(r=>r.agent))} value={name} onChange={filter} width={144}/>}
        <span className="grow"/>{activeTab===allTabs[4] && mgr && <Btn icon={Settings2} onClick={()=>open('item')}>设置单项限制</Btn>}<Refresh/></div>}
      {activeTab===allTabs[5]?<ConnectGuide projectId={project!.id} projectName={project!.name} mode={mgr?modes[policy.mode]:'按项目规则生效'} canIssue={delegatable.length>0} onIssue={()=>open('issue')}/>:
      activeTab===allTabs[0]?<Table className="grantRows" cols={['Agent','授权能力','授权人','状态','到期时间','操作']} empty={agents.length?empty:<Empty icon={Bot} title="还没有授权 Agent" detail="为每个执行端单独指定能力和到期时间。" onClick={delegatable.length>0?()=>open('issue'):undefined} action="授权 Agent"/>}>
        {grants.map(a=><tr key={a.id}><td><Who name={a.name}/></td><td className="subject">{capabilityNames(a.capabilities)}</td><td>{a.issuedByName || '—'}</td><td><Status state={status(a)}/></td>
          <td>{dateTime(a.expiresAt)}</td><td><Link onClick={()=>inspect(a.id)}>查看授权</Link></td></tr>)}
      </Table>:activeTab===allTabs[1]?<Table className="runRows" cols={['工作项','执行端','操作','状态','进展与下一步','上次心跳','执行权到期']} empty={runs.length?empty:<Empty icon={Bot} title="还没有运行记录" detail="授权的外部客户端领取工作后，运行和接续会显示在这里。"/>}>
        {runList.map(r=><tr key={r.id}><td className="summaryCol"><button className="textbtn" onClick={()=>openRecord(r.id)}>{r.title || r.workId}</button><small>{r.workId} · 第 {r.round} 轮</small></td><td><Who name={r.agent}/></td><td>{capabilities[r.action]}</td><td><Status state={r.state}/></td>
          <td className="subject">{r.progress || r.reason || '尚未报告进展'}<small>{r.next}</small></td><td>{dateTime(r.heartbeatAt)}</td><td>{dateTime(r.expiresAt)}</td></tr>)}
      </Table>:activeTab===allTabs[3] && mgr?<RuleTable rows={recurring} open={openRecord} empty={rules.length?empty:<Empty title="暂无周期维护规则" detail="到期后，获授权的外部执行端会在取活时领取最近一期。" icon={Wrench}/>}/>:
        activeTab===allTabs[4] && mgr?<QueueTable rows={pending} open={openPolicy} empty={queue.length?empty:<Empty title="暂无排队工作" detail="可从项目已有的需求、子任务、缺陷与维护工作设置限制。" icon={Bot}/>}/>:
        <Table className="maintenanceRows" cols={['编号','维护任务','来源','计划时间','状态','执行者','更新']} empty={tasks.length?empty:<Empty icon={Wrench} title="还没有维护任务" detail="使用来源和问题标识关联同一项维护工作。" action="新建维护任务" onClick={maintain?()=>open('maintenance'):undefined}/>}>
        {maintenance.map(t=><tr key={t.id}><td>{t.id}</td><td className="subject"><button className="textbtn" onClick={()=>openRecord(t.id)}>{t.title}</button><small>{[t.ruleId && '第 '+t.occurrence+' 期',t.end,t.version].filter(Boolean).join(' · ')}</small></td><td>{t.source}<small>{t.key}</small></td><td>{dateTime(t.dueAt)}</td><td><Status state={t.state}/></td><td><Who name={t.owner}/></td><td>{dateTime(t.updated)}</td></tr>)}
      </Table>}
    </section>
    {popup==='issue' && <Issue delegatable={delegatable} status={status} close={()=>open(null)}
      done={()=>{close();switchTab(allTabs[0])}} inspect={a=>{switchTab(allTabs[0]);open(null);inspect(a.id)}}/>}
    {popup==='maintenance' && <NewMaintenance close={close} recurring={mgr && activeTab===allTabs[3]} done={repeat=>{close();switchTab(repeat && mgr?allTabs[3]:allTabs[2])}}/>}
    {popup==='policy' && mgr && <Policy current={policy} close={close}/>}
    {(popup==='item' || restriction) && mgr?<ItemPolicy key={id} target={restriction} close={close}/>:rule && mgr?<RuleDetail key={id} current={rule} close={close}/>:
      current?<RunDetail key={id} current={current} close={close}/>:item?<Maintenance key={id} current={item} close={close}/>:ag?
      <Grant key={ag.id} agent={ag} delegatable={delegatable} status={status} close={close} manager={mgr} runs={()=>showRuns(ag)}/>:inspected || (id && id!=='guide')?<Missing close={close}/>:null}
  </main>
}
function ConnectGuide({projectId,projectName,mode,canIssue,onIssue}:{projectId:string;projectName:string;mode:string;canIssue:boolean;onIssue:()=>void}) {
  const [kind,setKind]=useState<'mcp'|'cli'|'worker'>('mcp')
  const apiUrl=serviceUrl()
  const snippets:Record<'mcp'|'cli'|'worker',{title:string;code:string;note:string}>={
    mcp:{
      title:'MCP 客户端 stdio 配置（推荐）',
      code:mcpConfigText(projectId,'<从上方“授权 Agent”复制的一次性令牌>'),
      note:'把 args 换成本机 connector/mcp.ts 的绝对路径。先用 get_project_context 核对身份，再用 resources/subscribe 监听 devflow://inbox。开始监听和收到更新时用 get_inbox 查收。'
    },
    cli:{
      title:'CLI 查收与监听',
      code:`export DEVFLOW_URL="${apiUrl}"\nexport DEVFLOW_PROJECT="${projectId}"\nexport DEVFLOW_TOKEN="<一次性令牌>"\n\nnode connector/cli.ts tools\nnode connector/cli.ts get_project_context\nprintf '%s\\n' '{"watch":true,"limit":100}' | node connector/cli.ts list_tasks`,
      note:'用 node connector/cli.ts get_inbox 查一次。需要实时接收时运行 node connector/cli.ts listen，按 Ctrl+C 停止。监听不会领取工作。'
    },
    worker:{
      title:'常驻或定时 Worker',
      code:`export DEVFLOW_URL="${apiUrl}"\nexport DEVFLOW_PROJECT="${projectId}"\nexport DEVFLOW_TOKEN="<一次性令牌>"\nexport DEVFLOW_ADAPTER="/path/to/your-adapter.mjs"\nexport DEVFLOW_WORK_ROOT="/path/to/work-root"\n# 真实编码适配器如需执行 git/npm/测试，可显式开启受控可信模式：\n# export DEVFLOW_ADAPTER_MODE=trusted\n# export DEVFLOW_ADAPTER_REPO="/path/to/git-repo"\n\nnode connector/worker.ts --once   # 单轮执行；去掉 --once 常驻轮询`,
      note:'自动取活需在「自动化规则」切到全自动模式；全自动验证闭环需额外授权一名具备「独立验证」能力的执行端。'
    }
  }
  const current=snippets[kind]
  return <div className="ex-guide">
    <div className="ex-guide-head row wrap">
      <div>
        <strong>三步接入外部执行端 · {projectName}</strong>
        <small>当前模式：{mode} · 服务地址：{apiUrl} · 项目编号：{projectId}</small>
      </div>
      <span className="grow"/>
      <Seg label="接入方式" items={[{value:'mcp',label:'MCP'},{value:'cli',label:'CLI'},{value:'worker',label:'Worker'}]} value={kind} onChange={v=>setKind(v as 'mcp'|'cli'|'worker')}/>
    </div>
    <ol className="ex-guide-steps">
      <li>
        <b>1. 按本人权限范围签发一次性令牌</b>
        <span>点击右上角「授权 Agent」勾选所需能力与有效期（90 天内），Agent 最高仅可获得授权人自身账号的权限范围。到期前可原地「轮换令牌」，无需改名或中断归属。</span>
        {canIssue && <Link onClick={onIssue}>立即授权 Agent</Link>}
      </li>
      <li>
        <b>2. 写入客户端配置</b>
        <span>{current.title} — {current.note}</span>
        <div className="ex-guide-code">
          <pre className="ex-original" tabIndex={0}>{current.code}</pre>
          <CopyButton label="复制配置" value={current.code}/>
        </div>
      </li>
      <li>
        <b>3. 校验连通与权限边界</b>
        <span>本机回环地址支持 HTTP/HTTPS，远端团队部署必须使用 HTTPS。令牌通过进程环境变量注入，不写入仓库、日志或工作项。</span>
        <span>打开「查看授权 → 实时收件」核对 MCP 订阅或 CLI 监听。只查一次收件箱或上报心跳不会建立监听。</span>
      </li>
    </ol>
    <div className="ex-guide-rules">
      <span><b>单项目与权限上限</b>：令牌只对本项目生效，不能超过授权人当前角色和自定义权限。</span>
      <span><b>独立验证与人工审核</b>：交付者及本人签发的验证端不能自行复测；提交提案、提出需求、需求排期与产品验收可在授权时按需勾选，提案审核、产品裁决、发布与部署仍须真人操作。</span>
      <span><b>消息与回复</b>　用 get_work 查阅原文，可用 reply_mention 回复并签收，或用 ack_mention 只签收。客户端需保持连接才能实时收件，是否唤醒模型由客户端决定。</span>
      <span><b>即时撤权与轮换</b>：撤权立即冻结执行权；轮换原地失效旧令牌并保留原有工作归属。</span>
    </div>
  </div>
}
function Capabilities({initial=[],allowed}:{initial?:string[];allowed?:string[]}) {
  const entries = Object.entries(capabilities).filter(([name])=>!allowed || allowed.includes(name))
  return <div className="ex-check-grid">{entries.map(([name,label])=><Tick key={name} name="capabilities" value={name} label={label} initial={initial.includes(name)}/>)}</div>
}
const sameScope=(a:KnowledgePhase[]=[],b:KnowledgePhase[]=[])=>knowledgePhases.every(k=>a.includes(k)===b.includes(k))
const scopeSummary=(value:KnowledgePhase[]=[])=>knowledgePhases.filter(k=>value.includes(k)).map(k=>knowledgeLabels[k]).join('、') || '未开放'
function KnowledgeFields({value,change,preview}:{value:KnowledgePhase[];change:(value:KnowledgePhase[])=>void;preview?:()=>void}) {
  return <div className="ex-grant-scope" role="group" aria-label="项目知识">
    <div className="row wrap"><b>项目知识</b>{preview && <><span className="grow"/><Link onClick={preview}>Agent 视角</Link></>}</div>
    <div className="row wrap ex-grant-options">{knowledgePhases.map(key=><Checkbox key={key} label={knowledgeLabels[key]} checked={value.includes(key)}
      onCheckedChange={checked=>change(knowledgePhases.filter(k=>k===key?checked===true:value.includes(k)))}/>)}</div>
  </div>
}
function uncertain(error:unknown){
  const {status,code}=error as {status?:number;code?:string}
  return error instanceof TypeError || code==='SERVICE_ERROR' || code==='OUTCOME_UNKNOWN' || status===408 || (status!=null && status>=500)
}
function IssuedToken({title,grant,status,close}:{title:string;grant:{token:string;agent:{id:string;name:string;capabilities:string[];expiresAt:string}};status:(a:Agent)=>string;close:()=>void}) {
  const {project,data}=useDevflow()
  const [shown,reveal]=useState(false)
  const agents=data.agents as Agent[]
  const current=agents.find(a=>a.id===grant.agent.id)
  const state=current?status(current):'尚未核实'
  if(state!=='已授权')return <Modal key="inactive" title="核对 Agent 授权" cancel="返回列表" close={close}>
    <Reference id={project!.name} title={grant.agent.name}><Status state={state}/></Reference>
    <Alert title="令牌不可用" tone="warning">授权{state}，已停止显示和复制。请核对最新授权记录。</Alert><Refresh/>
  </Modal>
  return <Modal key="issued" title={title} cancel="完成" close={close}>
    <Reference id={project!.name} title={grant.agent.name}><Pill hue="violet">{dateTime(grant.agent.expiresAt)} 到期</Pill></Reference>
    <Fact label="项目编号">{project!.id}</Fact><Fact label="已授权">{capabilityNames(grant.agent.capabilities)}</Fact>
    <Fact label="项目知识">{scopeSummary(current?.knowledge)}</Fact>
    <Alert title="令牌仅本次可见" tone="warning">仅交给受托执行端，关闭后无法再查看。请勿写入工作项、聊天或公开日志。</Alert>
    {shown && <code className="ex-original" tabIndex={0}>{grant.token}</code>}
    <div className="row wrap">
      <Btn icon={shown?EyeOff:Eye} aria-expanded={shown} onClick={()=>reveal(!shown)}>{shown?'隐藏':'显示令牌'}</Btn>
      <CopyButton label="复制令牌" value={grant.token}/>
      <CopyButton label="复制 MCP 配置" value={mcpConfigText(project!.id,grant.token)}/>
    </div>
  </Modal>
}
function Issue({delegatable,close,done,status,inspect}:Dismiss & {delegatable:string[];done:()=>void;status:(a:Agent)=>string;inspect:(a:Agent)=>void}) {
  const {issueAgent,refresh,project,user,data}=useDevflow()
  const [grant,set] = useState<Awaited<ReturnType<typeof issueAgent>>>()
  const [pending,check]=useState<Parameters<typeof issueAgent>[0]>()
  const [knowledge,setKnowledge]=useState<KnowledgePhase[]>([])
  const agents=data.agents as Agent[]
  const allCapCount = Object.keys(capabilities).length
  const policyCaps = (data.policies[0]?.capabilities ?? defaultPolicy.capabilities) as string[]
  const disabledByPolicy = delegatable.filter(c=>!policyCaps.includes(c))
  if(pending){
    // Issuance has no command receipt. Match the project snapshot conservatively
    // and require the normal review before any revocation, even after a lost reply.
    const match=agents.find(a=>a.name===pending.name && a.issuedBy===user!.id && a.expiresAt===pending.expiresAt &&
      sameScope(a.knowledge,pending.knowledge) && !!a.memory===pending.memory && a.capabilities.length===pending.capabilities.length && pending.capabilities.every(c=>a.capabilities.includes(c)))
    return <Modal key="uncertain" title="核对 Agent 授权" cancel="返回列表" close={done}
      submit={match?'查看授权':'重新核对授权'} onSubmit={async()=>{if(match)inspect(match);else await refresh()}}>
      <Reference id={project!.name} title={pending.name}>{match && <Status state={status(match)}/>}</Reference>
      <Fact label="申请能力">{capabilityNames(pending.capabilities)}</Fact>
      <Fact label="项目知识">{scopeSummary(pending.knowledge)}</Fact>
      <Fact label="到期时间">{dateTime(pending.expiresAt)}</Fact>
      {match?<Alert title="一次性令牌无法恢复" tone="warning">项目中有一条与本次申请一致的授权。请核对授权和执行情况。{status(match)==='已授权' && '若令牌未送达，请先撤销这条授权，再用新名称签发。'}</Alert>:
        <Alert title="授权结果暂时未知" tone="warning">尚未查到与本次申请一致的授权。请先核对项目记录，避免重复签发。</Alert>}
    </Modal>
  }
  if(grant) return <IssuedToken title="Agent 已授权" grant={grant} status={status} close={done}/>
  return <Modal title="授权 Agent" close={close} submit="确认授权" onSubmit={async (f,_,form)=>{
    const selected=form.getAll('capabilities').map(String)
    if (!selected.length) throw new Error('请至少选择一项能力')
    const expiresAt=iso(f.expiresAt)
    if (Date.parse(expiresAt)<=Date.now() || Date.parse(expiresAt)>Date.now()+90*86400000) throw new Error('授权需在未来 90 天内到期')
    if(f.memory&&!selected.some(k=>['read','plan','develop','fix','verify','request','schedule','accept'].includes(k)))throw new Error('项目记忆需有查阅、建子任务、开发、修复、验证或产品管理能力')
    if(data.members.some(member=>member.name===f.name))throw new Error('项目中已有此名称，请使用可区分的执行端名称')
    const request={name:f.name,capabilities:selected,expiresAt,memory:!!f.memory,knowledge}
    try {
      const reply=await issueAgent(request)
      if(!reply.agent?.id || !reply.token)throw new TypeError('签发结果不完整')
      set(reply)
    } catch (error) {
      if(!uncertain(error))throw error
      check(request)
      await refresh().catch(()=>{})
    }
  }}>
    <Fact label="授权项目">{project!.name}</Fact><Input label="执行端名称" name="name" required maxLength={32} placeholder="可识别且不与已有成员重名"/>
    <Input type="datetime-local" label="到期时间（北京时间，90 天内）" name="expiresAt" required/>
    <b>允许执行的动作</b><Capabilities allowed={delegatable} initial={delegatable.length===1?delegatable:[]}/>
    {delegatable.length<allCapCount && <small>受本人当前账号权限范围限制，最高仅可授予以上能力。</small>}
    {!!disabledByPolicy.length && <small>注：项目「自动化规则」当前未勾选 {capabilityNames(disabledByPolicy)}，授予后需在「自动化规则」中启用才会向客户端开放。</small>}
    <KnowledgeFields value={knowledge} change={setKnowledge}/>
    <Tick label="允许查阅范围内的项目记忆" name="memory"/>
    <small>单独开放已排期和已上线需求、决定、交付、关联提案与复盘。仍按版本、交付端和单项限制筛选。</small>
    <Alert title="仅限本项目且不超过本人权限">执行端同时受项目自动化规则和当前工作范围约束。独立验证不可验证本人或本人签发端的变更；提案审核、产品裁决、发布与部署仍须真人操作。</Alert>
  </Modal>
}
function InboxListeners({agent}:{agent:Agent}){
  const {user,project,agentListeners}=useDevflow()
  // Connection lifetimes are independent of project revisions. Check only the
  // open grant, and discard counts on close, rotation, permission loss or error.
  const query=useQuery({queryKey:['project',user!.id,project!.id,'listeners',agent.id,agent.rotatedAt],
    queryFn:({signal})=>agentListeners(agent.id,signal),staleTime:0,gcTime:0,refetchInterval:5000})
  if(query.isError||query.isPaused)return <>暂时无法核对　<Link onClick={()=>void query.refetch()}>重新检查</Link></>
  if(!query.data)return <>正在核对收件连接…</>
  const {mcp,cli}=query.data
  return <><span role="status">{mcp+cli?[mcp&&'MCP 订阅 '+mcp,cli&&'CLI 监听 '+cli].filter(Boolean).join(' · '):'当前服务未检测到监听'}</span>
    <small>{mcp+cli?'只统计当前服务上的收件连接。请在讨论中查看签收与回复。':'使用新版连接器订阅 devflow://inbox 或运行 node connector/cli.ts listen。'}</small></>
}
function Grant({agent:a,delegatable,close,manager,runs,status}:Dismiss & {agent:Agent;delegatable:string[];manager:boolean;runs:()=>void;status:(a:Agent)=>string}) {
  const {revokeAgent,rotateAgent,notify,data,refresh,user,navigate} = useDevflow()
  const [unknown,verify]=useState(false)
  const [rotated,setRotated]=useState<Awaited<ReturnType<typeof rotateAgent>>>()
  const [mode,setMode]=useState<'view'|'revoke'|'rotate'>('view')
  const [draft,editScope]=useState<{before:KnowledgePhase[];value:KnowledgePhase[]}>()
  if (rotated) return <IssuedToken title="令牌已轮换" grant={rotated} status={status} close={close}/>
  const valid=agentState(a)==='已授权'
  const policyCaps=(data.policies[0]?.capabilities ?? defaultPolicy.capabilities) as string[]
  const blockedCaps=a.capabilities.filter(c=>!policyCaps.includes(c))
  const canManage=manager || a.issuedBy===user!.id
  const canRotate=canManage && !a.revokedAt && delegatable.length>0
  const checking=unknown && valid
  const active=status(a)==='已授权'
  const current=a.knowledge??[]
  const stale=!!draft && !sameScope(current,draft.before)
  // Keep the original scope across live updates so a second editor cannot silently undo a revocation.
  const change=(value:KnowledgePhase[])=>editScope(sameScope(value,current)?undefined:{before:draft?.before??current,value})
  const discard=()=>editScope(undefined)
  const conflict=stale && <Alert title="读取范围已更新" tone="warning">请先核对最新设置。<Link onClick={discard}>重新载入</Link></Alert>
  if (mode==='rotate' && canRotate) {
    const initialCaps=a.capabilities.filter(c=>delegatable.includes(c))
    return <Modal title="轮换令牌与续期" close={()=>{discard();setMode('view')}} submit="确认轮换" disabled={stale} onSubmit={async (f,_,form)=>{
      const selected=form.getAll('capabilities').map(String)
      if (!selected.length) throw new Error('请至少选择一项能力')
      const expiresAt=iso(f.expiresAt)
      if (Date.parse(expiresAt)<=Date.now() || Date.parse(expiresAt)>Date.now()+90*86400000) throw new Error('授权需在未来 90 天内到期')
      if (f.memory && !selected.some(k=>['read','plan','develop','fix','verify','request','schedule','accept'].includes(k))) throw new Error('项目记忆需有查阅、建子任务、开发、修复、验证或产品管理能力')
      const reply=await rotateAgent(a.id,{expiresAt,capabilities:selected,memory:!!f.memory,knowledge:draft?.value})
      notify('已轮换 '+a.name+' 的令牌')
      setRotated(reply)
    }}>
      <Reference id="保留原名称与归属" title={a.name}><Status state={status(a)}/></Reference>
      <Input type="datetime-local" label="新到期时间（北京时间，90 天内）" name="expiresAt" required/>
      <b>允许执行的动作</b><Capabilities allowed={delegatable} initial={initialCaps.length?initialCaps:delegatable.slice(0,1)}/>
      <KnowledgeFields value={draft?.value??current} change={change}/>{conflict}
      <Tick label="允许查阅范围内的项目记忆" name="memory" initial={!!a.memory}/>
      <Alert title="旧令牌将立即失效" tone="warning">轮换会吊销旧令牌并暂停该执行端正在运行的租约，同时保留原执行端编号、名称、任务归属及单项策略配置。</Alert>
    </Modal>
  }
  const confirm = mode==='revoke'
  const editable=canManage && active && !confirm && !checking
  const editing=editable && !!draft
  const preview=()=>navigate('skills','kb:preview:'+a.id)
  const revoke=async()=>{
    if(!valid || !canManage)return
    if(checking){await refresh();verify(false);setMode('view');return}
    if(!confirm)return setMode('revoke')
    try {await revokeAgent(a.id);notify('已撤销 '+a.name+' 的授权');close()}
    catch(error){
      if(!uncertain(error))throw error
      verify(true);setMode('view');await refresh().catch(()=>{})
    }
  }
  return <Modal title={confirm?'撤销授权':'Agent 授权'} close={confirm?()=>setMode('view'):close}
    submit={!editing && valid && canManage?(checking?'核对撤销结果':confirm?'确认撤销':'撤销授权'):''}
    danger={!checking}
    extra={!confirm && !editing && <>
      {canRotate && <Btn icon={RefreshCw} onClick={()=>setMode('rotate')}>轮换令牌</Btn>}
      <Link onClick={runs}>查看运行记录</Link>
    </>}
    onSubmit={(_,intent)=>{
      if(intent!=='knowledge.grant')return editing?undefined:revoke()
      if(!editable || !draft || stale)return
      return command('knowledge.grant',{agentId:a.id,knowledge:draft.value,before:draft.before},()=>{discard();notify('已更新项目知识读取范围')})
    }}>
    <Reference id="外部执行端" title={a.name}><Status state={status(a)}/></Reference>
    {canManage&&<Fact label="实时收件">{!active?'授权不可用':data.policies[0]?.paused?'项目已暂停，恢复后请重新订阅':<InboxListeners agent={a}/>}</Fact>}
    {status(a)==='已失效' && <Alert title="委托已失效" tone="warning">请核对执行端和授权人的项目成员资格及当前权限范围。</Alert>}
    <Fact label="委托人">{a.issuedByName || '—'}</Fact><Fact label="授权能力">{capabilityNames(a.capabilities)}</Fact>
    {valid && !!blockedCaps.length && <Alert title="部分能力尚未在项目自动化规则中开放" tone="warning">当前项目「自动化规则」未勾选：{capabilityNames(blockedCaps)}。请在「自动化规则」中勾选对应动作后，该执行端才可调用相关 MCP / CLI 工具。</Alert>}
    <Fact label="项目记忆">{a.memory?'允许查阅授权范围内的历史':'未单独授权'}</Fact>
    {editable?<div className="ex-grant-box">
      <KnowledgeFields value={draft?.value??current} change={change} preview={editing?undefined:preview}/>
      {conflict}
      {editing && !stale && <div className="row wrap"><Link onClick={discard}>取消修改</Link><span className="grow"/>
        <Btn type="submit" value="knowledge.grant" variant="primary">保存读取范围</Btn></div>}
    </div>:<Fact label="项目知识">{!active?'不可读取':canManage?scopeSummary(current):'仅授权人和项目管理者可查看'}</Fact>}
    {canManage&&<><Fact label="客户端">{a.clientMode==='daemon'?'常驻':a.clientMode==='scheduled'?'定时':a.clientMode==='interactive'?'仅交互调用':'尚未报告模式'}</Fact>
    <Fact label="最近联系">{dateTime(a.lastSeen)}<small>最近联系只反映心跳，实际进展以工作记录为准。</small></Fact></>}
    <Fact label="到期时间">{dateTime(a.expiresAt)}</Fact>
    {a.rotatedAt && <Fact label="上次轮换">{dateTime(a.rotatedAt)}</Fact>}
    {a.revokedAt && <Fact label="撤销时间">{dateTime(a.revokedAt)}</Fact>}
    {checking && <Alert title="撤销结果暂时未知" tone="warning">先核对当前授权状态，确认后再决定是否重试。</Alert>}
    {confirm && valid && <Alert title="请核对正在执行的工作" tone="warning">撤权会冻结执行权，但无法确认外部进程已停止，也不会回滚外部变更。请从运行记录核对并接续。</Alert>}
  </Modal>
}
function Policy({current,close}:Dismiss & {current:typeof defaultPolicy}) {
  const {notify,data}=useDevflow()
  const [policy,set]=useState(current)
  const [mode,switchMode]=useState(policy.mode)
  const actionsId=useId(),limitsId=useId(),budgetId=useId()
  const versions=unique([...data.versions.map(v=>v.name),...policy.versions])
  return <Modal key={policy.revision} title="自动化规则" close={close} submit="保存规则" revision={policy.revision} current={current.revision} onReload={()=>{set(current);switchMode(current.mode)}} onSubmit={(f,_,form)=>{
    const payload={id:'default',revision:policy.revision,mode,paused:!!f.paused,leaseSeconds:Number(f.leaseSeconds),
      maxMinutes:Number(f.maxMinutes),maxConcurrent:Number(f.maxConcurrent),maxRetries:Number(f.maxRetries),
      ...runBudget(f.maxCost,f.costUnit),versions:form.getAll('versions'),ends:terms(f.ends),capabilities:form.getAll('capabilities')}
    return command('automation.policy',payload,result=>{notify('规则已更新 · 修订 '+result.revision);close()})
  }}>
    <Choice label="协作模式" name="mode" items={Object.entries(modes).map(([value,label])=>({value,label}))} value={mode} onChange={switchMode}/>
    <small>{mode==='manual'?'停止外部执行端取活，保留人工流程。':mode==='mixed'?'执行端仅能按工作编号领取，人和 Agent 可协作。':'允许已授权的常驻或定时执行端主动取活并继续下一项。'}</small>
    <Tick initial={policy.paused} name="paused" label="暂停项目自动取活、项目记忆读取并冻结当前运行"/>
    <SectionLinks items={[[actionsId,'动作权限'],[limitsId,'范围与限额'],[budgetId,'单轮费用']]}/>
    <Section id={actionsId} title="允许的动作">
      <Capabilities initial={policy.capabilities}/>
      <small>只在每位 Agent 已获授权的范围内生效。全不选将禁用所有自动动作。</small>
    </Section>
    <Section id={limitsId} title="执行范围与限额">
      {!!versions.length && <Section title="限定版本" hint="不选表示不限"><div className="ex-check-grid">{versions.map(v=><Tick key={v} name="versions" value={v} label={v} initial={policy.versions.includes(v)}/>)}</div></Section>}
      <Input label="限定交付端" name="ends" defaultValue={policy.ends.join('、')} placeholder="多个端用逗号分隔，留空不限"/>
      <div className="pair"><Input label="租约（秒）" name="leaseSeconds" type="number" required min={5} max={3600} defaultValue={policy.leaseSeconds}/>
        <Input label="单轮时长（分钟）" name="maxMinutes" type="number" min={1} max={1440} defaultValue={policy.maxMinutes} required/>
        <Input label="项目并发上限" name="maxConcurrent" type="number" min={1} max={128} defaultValue={policy.maxConcurrent} required/>
        <Input label="重试上限" name="maxRetries" type="number" min={0} max={20} defaultValue={policy.maxRetries} required/></div>
    </Section>
    <Section id={budgetId} title="单轮费用" hint={policy.maxCost==null?'当前未设上限':'当前上限 '+policy.maxCost+' '+policy.costUnit}>
      <div className="pair"><Input label="单轮费用上限" name="maxCost" type="number" min={0} step="any" defaultValue={policy.maxCost??''} placeholder="留空不限"/>
        <Input label="费用单位" name="costUnit" maxLength={32} defaultValue={policy.costUnit} placeholder="与执行端一致"/></div>
      <small>按执行端回报的累计费用暂停本轮。填 0 将停止取活，清空两项可取消新一轮的上限。未上报时费用未知，仍按时长和次数控制。请在供应商端另设扣费限制。</small>
    </Section>
    <Alert tone="warning" title="规则会影响当前运行">暂停会冻结执行权并停止取活与项目记忆读取；如需彻底切断所有访问请撤销对应 Agent 令牌。恢复后需核对旧进程和未提交成果，再交回队列。</Alert>
  </Modal>
}
function Maintenance({current,close}:Dismiss & {current:any}) {
  const {user,notify,data,navigate} = useDevflow()
  const [m,set]=useState(current)
  const owned = ownMaintenance(data,user!,current)
  const mgr = !!user&&isAutomationManager(user)
  const runs = data.runs.filter(r=>r.kind==='maintenance' && r.workId===m.id)
  return <Modal title="维护任务" close={close} submit={owned?'完成维护':''} key={m.revision} revision={m.revision} current={current.revision} onReload={()=>set(current)}
    onSubmit={f=>owned?command('automation.complete',{...ref(m),evidence:f.evidence},()=>{notify('维护任务已完成');close()}):undefined}>
    <Reference id={m.id} title={m.title}><Status state={m.state}/></Reference><p>{m.desc}</p>
    <Fact label="来源">{m.source} · {m.key}</Fact><Fact label="计划时间">{dateTime(m.dueAt)}</Fact><Fact label="执行者"><Who name={m.owner}/></Fact>
    {m.ruleId && mgr && <Fact label="周期维护"><Link arrow onClick={()=>navigate('agents',m.ruleId)}>{m.ruleId} · 第 {m.occurrence} 期</Link></Fact>}
    {mgr && <Fact label="自动执行"><Link onClick={()=>navigate('agents','policy:maintenance:'+m.id)}>单项限制</Link></Fact>}
    {m.evidence && <Fact label="完成证据">{m.evidence}</Fact>}
    {runs.map(r=><Link arrow key={r.id} onClick={()=>navigate('agents',r.id)}>第 {r.round} 轮 · {r.agent} · {r.state}</Link>)}
    {owned && <Textarea name="evidence" label="完成依据" rows={4} required maxLength={4000} placeholder="记录变更、验证结果和证据引用"/>}
  </Modal>
}
export function RunDetail({current,close}:Dismiss & {current:Run}) {
  const {data,notify,user,project,can:permit}=useDevflow()
  const {go:navigate}=useWork()
  const [action,choose]=useState('')
  const [selected,freeze]=useState(current)
  const r = action?selected:current
  const work = r.kind==='bug'?data.bugs.find(b=>b.id===r.workId):r.kind==='maintenance'?data.maintenance.find(m=>m.id===r.workId):
    r.kind==='requirement'?data.requirements.find(req=>req.id===r.workId):data.requirements.flatMap(req=>req.tasks ?? []).find(t=>t.id===r.workId)
  const agent=data.agents.find(a=>a.id===r.agentId)
  const permitted=runRights(r,data.runs,project!,user!.name,work,permit,user!.id,agent?.issuedBy)
  const mgr=!!user&&isAutomationManager(user)
  const handoffs=data.handoffs.filter(h=>h.runId===r.id)
  const reference=<Reference id={r.workId+' · 第 '+r.round+' 轮'} title={r.title || kinds[r.kind]}><Status state={r.state}/></Reference>
  function start(key:string) {freeze(current);choose(key)}
  const jump=()=>navigate(r.kind==='bug'?'bugs':r.kind==='maintenance'?'agents':'detail',r.workId)
  if (action) return <Modal key={action+r.revision} title={actions[action]} close={()=>choose('')} submit={'确认'+actions[action]} disabled={action==='takeover'?!permitted.take:action==='pause'?!permitted.pause:!permitted.requeue} revision={r.revision} current={current.revision} onReload={()=>choose('')} onSubmit={f=>{
    if (action!=='pause' && !f.checked) throw new Error('请先核对原进程、工作区和未提交成果')
    const payload={...ref(r),reason:f.reason,...(action==='pause'?{}:{checked:true,summary:f.summary,next:f.next,risk:f.risk,evidence:f.evidence || undefined})}
    return command('automation.'+action,payload,res=>{notify(r.workId+' · '+res.state);choose('')})
  }}>
    {reference}<Fact label="执行端">{r.agent}</Fact><Fact label="工作区">{r.workspace || '未提供'}</Fact>
    <Alert title="外部进程状态需人工核对" tone="warning">冻结执行权无法保证外部客户端已停止。{action==='requeue'?'交回后可由其他执行端领取。':action==='takeover'?'接管后由本人继续处理，保留原交付与验证记录。':''}</Alert>
    <Textarea name="reason" rows={2} label="原因" required maxLength={4000}/>
    {action!=='pause' && <><Textarea label="接续摘要" name="summary" defaultValue={r.progress} placeholder="已做、未做、变更与风险" maxLength={2000}/>
      <Input label="下一步" name="next" defaultValue={r.next} maxLength={2000}/>
      <Input label="风险" name="risk" defaultValue={r.risk} maxLength={2000}/>
      <Textarea label="可分享证据" name="evidence" required={!!r.orderId} placeholder={r.orderId?'说明原作业怎样停止或隔离，如何核清已有成果和未决操作':'填写可复核的变更或测试结果，请勿粘贴凭据'} rows={2} maxLength={4000}/>
      <Tick label="已核对原进程、工作区和未提交成果" name="checked" required/></>}
  </Modal>
  return <Modal title="运行与接续" close={close} cancel="返回" extra={<>
    {permitted.pause && <Btn icon={CirclePause} onClick={()=>start('pause')}>暂停</Btn>}
    {permitted.requeue && <Btn icon={RotateCcw} onClick={()=>start('requeue')}>交回队列</Btn>}
    {permitted.take && <Btn icon={HandHelping} variant="primary" onClick={()=>start('takeover')}>人工接管</Btn>}
  </>}>
    {reference}<Link arrow onClick={jump}>查看{kinds[r.kind]} {r.workId}</Link>
    <Fact label="执行端">{r.agent} · {capabilities[r.action]}</Fact>
    {work && mgr && <Fact label="自动执行"><Link onClick={()=>navigate('agents','policy:'+r.kind+':'+r.workId)}>单项限制</Link></Fact>}
    <Fact label="委托人">{agent?.issuedByName || data.members.find(m=>m.id===r.issuedBy)?.name || '未记录'} · 规则修订 {r.policyRevision}</Fact>
    {r.takenBy && <Fact label="接管人">{r.takenBy}</Fact>}
    {work && <Fact label="工作状态">{work.stage || work.state}{work.owner && ' · '+work.owner}</Fact>}
    <Fact label="开始时间">{dateTime(r.startedAt)}</Fact><Fact label="最后心跳">{dateTime(r.heartbeatAt)}</Fact>
    <Fact label="执行权到期">{dateTime(r.expiresAt)}</Fact><Fact label="工作区">{r.workspace || '未提供'}</Fact>
    <Fact label="运行成本">{runCost(r)}{r.deadline && <small>本轮最晚截止 {dateTime(r.deadline)}</small>}</Fact>
    {!!r.resources?.length && <Fact label="声明范围">{r.resources.join('、')}</Fact>}
    {!!r.conflicts?.length && <Alert tone="warning" title="存在重叠范围，请核对协作顺序">{r.conflicts.map((c:any)=>[c.workId,c.agent,c.resources?.join('、')].filter(Boolean).join(' · ')).join('，')}</Alert>}
    <Fact label="最近进展">{r.progress || '尚未报告进展'}</Fact><Fact label="下一步">{r.next || '未提供'}</Fact>
    {r.risk && <Fact label="风险">{r.risk}</Fact>}{r.reason && <Fact label="原因">{r.reason}</Fact>}
    {r.endedAt && <Fact label="结束时间">{dateTime(r.endedAt)}</Fact>}
    {!!(r.failures || r.rejections) && <Fact label="重试情况">故障 {r.failures || 0} 次 · 验证退回 {r.rejections || 0} 次{r.retryAt && <small>最早重试 {dateTime(r.retryAt)}</small>}</Fact>}
    {!!r.milestones?.length && <Section title={<>进展记录 · 最近 {r.milestones.length} 条</>}>{r.milestones.toReversed().map((m:any)=><section key={m.revision} className="ex-record"><small>{dateTime(m.time)} · 修订 {m.revision}</small>
      <b>{m.progress}</b>{m.cost!=null&&<Fact label="累计费用">{runCost(m)}</Fact>}{m.next && <Fact label="下一步">{m.next}</Fact>}{m.risk && <Fact label="风险">{m.risk}</Fact>}</section>)}</Section>}
    {handoffs.map(h=><section key={h.id} className="ref"><b>交接 · {h.by}</b><small>{dateTime(h.time)}</small><p>{h.summary}</p>{h.next && <Fact label="下一步">{h.next}</Fact>}{h.risk && <Fact label="风险">{h.risk}</Fact>}{h.evidence && <Fact label="交接证据">{h.evidence}</Fact>}</section>)}
  </Modal>
}
