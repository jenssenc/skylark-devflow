import {RecordLink} from '../work/controls'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import type {AutomationInsights} from '../../server/automation/insights'
import {useDevflow,usePageState} from '../client'
import {Alert,Input,Textarea} from '../ui'
import {Btn,Choice,command,Fact,Link,Modal,Reference,Table,type Dismiss} from './common'
import {dateTime} from './model'
import {runnerBlocks} from './runner-status'

const runnerLabels:Record<string,string>={ready:'就绪',busy:'执行中',blocked:'当前不可接单',stopped:'已停止',expired:'联系已过期'}
const stepLabels:Record<string,string>={plan:'拆分',develop:'开发',assist:'协助',fix:'修复',verify:'复验',integrate:'集成',review:'组合回归',maintain:'维护'}
export function RunnerStatus({agent,rotation,paused}:{agent:string,rotation?:string,paused?:boolean}){
  const {user,project,automationRunners}=useDevflow()
  const query=useQuery({queryKey:['project',user!.id,project!.id,'runners',agent,rotation],
    queryFn:({signal})=>automationRunners(signal),staleTime:0,gcTime:0,refetchInterval:15000})
  if(query.isError||query.isPaused)return <Fact label="自主执行端"><Link onClick={()=>void query.refetch()}>暂时无法核对，重新检查</Link></Fact>
  const items=query.data?.items.filter(i=>i.agentId===agent)
  if(!items?.length)return <Fact label="自主执行端">{query.isFetching?'正在核对执行端…':'未登记专用 Worker。普通对话的派工连接单独统计。'}</Fact>
  return <>{items.map(i=><Fact key={i.id} label="自主执行端">
    {i.worker} · {paused?'项目已暂停':i.blockReason?runnerBlocks[i.blockReason]:runnerLabels[i.status]}
    {i.preflightUntil&&i.status==='ready'&&<small>本次体检有效至 {dateTime(i.preflightUntil)}，领取时重新核对。</small>}
    {!!i.profile.steps?.length&&<small>已声明 {i.profile.steps.map(s=>s==='assist'&&i.profile.assistAction?
      i.profile.assistAction==='plan'?'协调冲突':'开发协助':stepLabels[s]||s).join('、')}，领取时按实际授权核对</small>}
    <small>{i.profile.repository} · {i.profile.environment} · {i.profile.ends.join('、')} · {i.profile.browser?'可验证浏览器':'未声明浏览器'}</small>
    {i.profile.hosted&&i.profile.steps?.some(s=>s==='integrate'||s==='review')&&<small>
      托管分支 {i.profile.hosted.provider} / {i.profile.hosted.target} · 登记到期 {dateTime(i.profile.hosted.expiresAt)}
    </small>}
    {i.profile.client&&<small>{i.profile.client} {i.profile.clientVersion} · {i.profile.documents?.length?'可读 '+i.profile.documents.join('、').toUpperCase():'未声明文档读取能力'}</small>}
    <small>最近联系 {dateTime(i.checkedAt)} · {i.cursor==null?'等待首次检查':'已检查至项目修订 '+i.cursor}</small>
  </Fact>)}</>
}

type Sample=AutomationInsights['samples'][number]
type Suggestion=Sample['suggestions'][number]
type Attention=Sample['attention'][number]
const ratio=({value,part,total}:AutomationInsights['autonomy'])=>value==null?'无样本':
  (100*value).toFixed(1)+'%（'+part+' / '+total+'）'
const duration=(ms:number|null)=>ms==null?'无样本':ms>0&&ms<1000?Math.max(1,Math.round(ms))+' 毫秒':ms<60000?Math.round(ms/1000)+' 秒':(ms/60000).toFixed(1)+' 分钟'
const wait=(r:AutomationInsights['wait'])=>r.n?duration(r.medianMs)+' / '+duration(r.p95Ms)+' · '+r.n+' 轮':'无样本'
const latency=(r:AutomationInsights['health']['requests'])=>r.samples?r.p50Ms+' / '+r.p95Ms+' / '+r.p99Ms+' 毫秒 · '+r.samples+' 次':'无样本'
const day=(delta:number)=>new Date(Date.now()+8*3600000+delta*86400000).toISOString().slice(0,10)
const kinds:Record<string,string>={relay:'发生一次人工转述',noRelay:'已核实无转述',regression:'确认上线后回归',noRegression:'已完成观察，未发现回归'}
const deliveryState:Record<string,string>={sending:'正在发送',received:'对端已收到',retry:'等待重试',failed:'未送达',cancelled:'已取消'}
const topics:Record<string,string>={decision:'待决定',ready:'队列更新',escalation:'超时或阻塞提醒',preview:'组合版本可体验'}

type Comparison=NonNullable<AutomationInsights['comparison']>
type Period=Comparison['current']
const periodFields:[string,(p:Period)=>string|number][]=[
  ['获准需求',p=>p.autonomy.total],['领取前撤回',p=>p.withdrawn+' 次'],
  ['当前未满足交付条件',p=>p.unfinished+(p.previouslyVerified?' 项中有 '+p.previouslyVerified+' 项曾通过整单回归':' 项')],
  ['失败轮次',p=>p.failed],['撤销 Bug',p=>p.cancelledBugs],['无人干预完成',p=>ratio(p.autonomy)],['严格全无人',p=>ratio(p.strict)],
  ['人工介入',p=>p.interventions+' 次'],['人工转述',p=>(p.relays||!p.missingRelay?p.relays+' 次':'待核实')+(p.missingRelay?' · '+p.missingRelay+' 项未核':'')],
  ['决定 / 签收 / 审批',p=>[p.decisions,p.signoffs,p.approvals].join(' / ')],
  ['领取等待',p=>wait(p.wait)],['首次进展',p=>wait(p.firstProgress)],['仍在等待',p=>p.waiting+' 项'],
  ['自动交接',p=>ratio(p.handoffs)+(p.pendingHandoffs?' · '+p.pendingHandoffs+' 次待核':'')],
  ['首次验证通过',p=>ratio(p.firstPass)],['首验未完 / 未开始',p=>p.pendingFirst+' / '+p.unstartedFirst+' 项'],
  ['平均返工',p=>p.rework.value==null?'无样本':p.rework.value.toFixed(2)+' 轮'],
  ['故障自动恢复',p=>ratio(p.recovery)],['证据完整',p=>ratio(p.evidence)],
  ['累计执行 / 自然历时',p=>p.runs===p.missingDuration?'无样本':p.executionMinutes+' / '+p.wallMinutes+' 分钟'+
    (p.missingDuration?' · '+p.missingDuration+' 轮缺起止时间':'')],
  ['有效工作时间',p=>(p.utilization.value==null?'无样本':(p.utilization.value*100).toFixed(1)+'%')+(p.missingTime?' · '+p.missingTime+' 轮缺计时':'')],
  ['实报费用',p=>p.cost.map(c=>c.total+' '+c.unit+(c.zeroRuns?'（含 '+c.zeroRuns+' 轮零费用）':'')).join(' · ')||(p.runs?'暂无实报':'无运行')],
  ['费用缺报',p=>p.runs?p.missingCost+' / '+p.runs+' 轮':'无运行'],['上线后回归',p=>ratio(p.regression)],
  ['待观察 / 未关闭故障',p=>p.pendingObservation+' / '+p.pendingIncidents+' 项'],
]
function ComparePeriods({current,previous}:Comparison){
  const date=(at:string,offset=0)=>new Date(Date.parse(at)+8*3600000+offset).toISOString().slice(0,10)
  return <div className="fields">
    <small>上期为 {date(previous.from)} 至 {date(previous.until,-1)}。两期均按批准日分组，按同一次查询的最新结果计算。领取等待和首次进展显示中位数、P95 和样本数。自然历时只计一次重叠的执行时间。</small>
    <Table cols={['指标','本期','上期']} empty={null} className="periodCompare">
      {periodFields.map(([label,value])=><tr key={label}><th scope="row">{label}</th>{[current,previous].map(p=>
        <td key={p.from}>{p.autonomy.total?value(p):'无样本'}</td>)}</tr>)}
    </Table>
  </div>
}

export function ExecutionInsights(){
  // Retain only the view controls on this navigation entry. Re-read evidence
  // and permissions on return, without reopening any confirmation action.
  const [show,set]=usePageState('insights.open',false)
  return <><Btn onClick={()=>set(true)}>执行复盘</Btn>{show&&<Report close={()=>set(false)}/>}</>
}
function Report({close}:Dismiss){
  const {project,user,navigate,automationInsights,automationDeliveries}=useDevflow()
  const [from,start]=usePageState('insights.from',()=>day(-29)),[through,end]=usePageState('insights.through',()=>day(0))
  const [selected,select]=usePageState('insights.order','')
  const [compare,toggleCompare]=usePageState('insights.compare',false)
  const [action,setAction]=useState<{sample:Sample;suggestion?:Suggestion;attention?:Attention}>()
  const key=['project',user!.id,project!.id]
  const valid=!!from&&!!through&&from<=through
  const query=useQuery({queryKey:[...key,'insights',from,through,compare],enabled:valid,
    queryFn:({signal})=>automationInsights(from+'T00:00:00+08:00',new Date(Date.parse(through+'T00:00:00+08:00')+86400000).toISOString(),signal,compare),staleTime:0,gcTime:0})
  const deliveries=useQuery({queryKey:[...key,'deliveries'],queryFn:({signal})=>automationDeliveries(signal),staleTime:0,gcTime:0,
    refetchInterval:query=>query.state.data?.items.some(i=>['retry','sending'].includes(i.state))?30000:false})
  const d=query.isError||query.isPaused?undefined:query.data
  const current=d?.samples.find(r=>r.id===selected)??d?.samples[0]
  const handoverRows=(rows:Sample['handoverRuns'])=>rows.map(h=><Fact key={h.id} label={h.workId+' · 第 '+h.round+' 轮'}>{h.from} {h.previousClient} → {h.to} {h.client}
            <small>{dateTime(h.at)} · {h.state}　<Link onClick={()=>navigate('agents',h.id,'related')}>查看运行</Link></small></Fact>)
  const deliveriesList=deliveries.data?.items??[]
  const failed=deliveriesList.filter(i=>i.state==='failed')
  const retrying=deliveriesList.filter(i=>i.state==='retry')
  const notificationRows=(items:typeof deliveriesList)=>items.map(item=><Fact label={item.channel} key={item.channel+item.id}>{topics[item.topic]??item.topic} · {deliveryState[item.state]} · {item.attempts} 次 · 修订 {item.revision} · {dateTime(item.updated_at)}
    {item.state==='retry'&&item.retry_at&&<small>最早于 {dateTime(item.retry_at)} 重试。原待办仍可在平台处理。</small>}
    {item.state==='failed'&&<small>请通知渠道维护人核对送达记录。原待办仍可在平台处理。</small>}
  </Fact>)
  if(action)return <Confirm {...action} close={()=>setAction(undefined)} done={()=>{setAction(undefined);void query.refetch()}}/>
  return <Modal size="wide" title="执行复盘" close={close}>
    <div className="fields"><div className="row wrap">
      <Input label="批准起日" type="date" value={from} onChange={e=>start(e.target.value)}/>
      <Input label="批准止日" type="date" value={through} onChange={e=>end(e.target.value)}/>
      <Btn disabled={!valid} onClick={()=>{void query.refetch();void deliveries.refetch()}}>更新</Btn>
      <Btn aria-pressed={compare} disabled={!valid&&!compare} onClick={()=>toggleCompare(v=>!v)}>{compare?'收起对比':'对比上一期'}</Btn>
    </div><small>按北京时间选取获准自主执行的需求，包含已暂停、失败和未结束项。结果截至 {dateTime(d?.asOf)}。</small>
    {!valid?<Alert tone="warning" title="请核对批准日期"/>:!d?<p role="status" aria-busy={query.isFetching}>{query.isFetching?'正在核对运行记录…':'暂时无法读取，请更新重试。'}</p>:<>
      {compare&&(d.comparison?<ComparePeriods {...d.comparison}/>:<small>暂时无法读取上期数据。</small>)}
      <Fact label="无人干预完成">{ratio(d.autonomy)} · 严格全无人 {ratio(d.strict)}
        <small>转述未核实 {d.missingRelay} 项 · 批准时间不明 {d.unknownApproval} 项。严格值另排除有产品决定、签收、追加预算或发布审批的需求。</small></Fact>
      {!!d.withdrawn?.length&&<div>领取前撤回 {d.withdrawn.length} 次，仍计入本批总数。<RecordLink title="撤回记录">
        {d.withdrawn.map((w,n)=><Fact label={w.id} key={n}>{dateTime(w.approvedAt)} 获准 · {dateTime(w.at)} 撤回</Fact>)}
      </RecordLink></div>}
      <Fact label="中位 / P95">领取 {wait(d.wait)} · 首次进展 {wait(d.firstProgress)}</Fact>
      <Fact label="自动交接">{ratio(d.handoffs)} · 故障自动恢复 {ratio(d.recovery)}<small>其中 {d.pendingHandoffs} 次交接尚缺转述核对，未计为成功。</small></Fact>
      <Fact label="首次验证通过">{ratio(d.firstPass)} · 平均返工 {d.rework.value==null?'无样本':d.rework.value.toFixed(2)+' 轮'}
        {d.pendingFirst!=null&&<small>已开始但未验完 {d.pendingFirst} 项。另有 {d.unstartedFirst} 项尚未开始验证，不计入分母。</small>}</Fact>
      <Fact label="证据完整">{ratio(d.evidence)} · 上线后回归 {ratio(d.regression)}
        <small>待观察 {d.pendingObservation} 项 · 未关闭故障 {d.pendingIncidents} 项。回归记录按严重程度分为 {d.severity.map(s=>s.label+' '+s.total+' 条').join('、')}。</small></Fact>
      <Fact label="有效工作时间">{d.utilization.value==null?'暂无完整计时':(d.utilization.value*100).toFixed(1)+'%'}</Fact>
      {d.health&&<div className="fields"><b>最近 {d.health.minutes} 分钟 · 待送通知 {d.health.storage.pending} 条 · 续租被拒 {d.health.refusedRenewals} 次</b>
        {d.health.backlog.map((r,i)=><Fact label={r.worker} key={i}>{r.cursor==null?'等待首次核对':'已核对至修订 '+r.cursor} · 尚未核对 {r.events} 条 · {dateTime(r.at)}</Fact>)}
        <RecordLink title="队列与通知耗时">
        <small>当前服务进程最近 {d.health.limit} 次取活、续租和回写，显示中位数、P95、P99。服务重启后重新累计。</small>
        <Fact label="命令处理">{latency(d.health.requests)}</Fact>
        <Fact label="其中续租">{latency(d.health.renewals)}</Fact>
        <Fact label="临近到期续租">{latency(d.health.nearExpiry)}<small>请求到达时已进入租约最后三分之一或已过期。续租被拒 {d.health.refusedRenewals} 次。</small></Fact>
        <Fact label="加锁并读取">{latency(d.health.lockRead)}<small>包括数据库查询与传输时间。</small></Fact>
        <Fact label="锁等待采样">{latency(d.health.lockWait)}<small>仅读取超过 100 毫秒且有空闲连接时采样。数值是采到的等待时长下限，未采到时保留无样本。</small></Fact>
        <Fact label="项目数据">快照 {(d.health.storage.bytes/1024).toFixed(1)} KiB · 写入 {d.health.storage.writes} 次 · 留存就绪事件 {d.health.storage.retained} 条 · 待送通知 {d.health.storage.pending} 条</Fact>
        </RecordLink>
      </div>}
      {current&&<><Choice label="按需求核对" name="requirement" items={d.samples.map(r=>({value:r.id,label:r.id+' · '+r.stage}))} value={current.id} onChange={select}/>
        <Fact label="原始记录"><Link arrow onClick={()=>navigate('detail',current.id)}>{current.id}</Link> · 人工介入 {current.interventions} 次 · 转述 {current.relays==null?'待核实':current.relays+' 次'} · 政策决定 {current.requiredDecisions} 次 · {current.signoff?'已签收':'未签收'}
          {!!current.verifiedRounds&&<small>整单回归通过 {current.verifiedRounds} 次。{current.delivered?'当前满足技术交付条件。':'当前待复核，'+current.deliveryBlock}</small>}
          <small>失败 {current.failed} 轮 · 需人工处理 {current.manualRecovery} 轮 · 首次验证未完 {current.pendingFirst} 项 · 缺完整计时 {current.missingTime} 轮</small>
          {!!current.signoffs&&(!current.signoff||current.signoffs>1)&&<small>本批曾签收 {current.signoffs} 次，撤回后仍保留签收记录。</small>}
          <small>阻塞 Bug {current.blocked} 项 · 已撤销 Bug {current.cancelled} 项 · 追加额度 {current.approvals} 次{!!current.rolloutApprovals&&' · 发布审批 '+current.rolloutApprovals+' 次'}</small>
          {current.unresolvedIncidents.map(id=><Link key={id} onClick={()=>navigate('agents',id,'related')}>核对故障 {id}</Link>)}
          {!!current.waitingMs.length&&<small>尚在等待 {current.waitingMs.map(duration).join('、')}</small>}</Fact>
        {(current.coordination>0||!!current.handoverRuns.length)&&<div className="fields"><b>调整计划 {current.coordination} 次 · 更换执行端 {current.handoverRuns.length} 次</b>
          {current.coordination>0&&<Link onClick={()=>navigate('detail',current.id)}>核对需求与计划调整</Link>}
          {handoverRows(current.handoverRuns.slice(-1))}
          {current.handoverRuns.length>1&&<RecordLink title={'更换执行端记录 · '+current.handoverRuns.length+' 次'}>
            {handoverRows(current.handoverRuns.toReversed())}
          </RecordLink>}
        </div>}
        {current.attention.map(i=><Fact key={i.key} label={i.workId+' · 待核对'}>{i.reason} · {i.next}
          {'versionId' in i&&i.versionId&&<small><Link arrow onClick={()=>navigate('versions',i.versionId)}>查看对应版本</Link></small>}
          <small>{i.recipient} · {dateTime(i.at)}　{i.acknowledgedAt?'已签收 '+dateTime(i.acknowledgedAt):<Link onClick={()=>setAction({sample:current,attention:i})}>签收提醒</Link>}</small></Fact>)}
        {!!current.closed?.length&&<RecordLink title={'已结束的执行提醒 · '+current.closed.length+' 条'}>
          {current.closed.map((i,n)=><Fact key={n} label={i.workId}>{i.resolution} · {dateTime(i.closedAt)}
            <small>{dateTime(i.dueAt)} 提醒{i.recipient} · {i.acknowledgedAt?dateTime(i.acknowledgedAt)+' 签收':'无签收记录'}</small></Fact>)}
        </RecordLink>}
        <Fact label="实报费用">{current.cost.map(c=>c.total+' '+c.unit+'（'+c.runs+' 轮，含零费用 '+c.zeroRuns+' 轮）').join(' · ')||'暂无实报'} · 缺报 {current.missingCost} 轮
          {!!current.timing?.runs&&<small>共 {current.timing.runs} 轮 · {current.timing.runs===current.timing.missing?'暂无可核对的执行时长':
            '累计执行 '+current.timing.executionMinutes+' 分钟 · 并行自然历时 '+current.timing.wallMinutes+' 分钟'}
            {!!current.timing.missing&&' · 缺少起止时间 '+current.timing.missing+' 轮'}</small>}
          {!!current.clients.length&&<small>执行端 {current.clients.join('、')}</small>}</Fact>
        {current.actions.map((e,i)=><Fact label={e.subject} key={e.revision??i}>{dateTime(e.at)} · {e.label??e.command}
          {e.revision!=null&&<small>项目修订 {e.revision}</small>}</Fact>)}
        {current.observations.map((o,i)=><Fact label={kinds[o.kind]} key={i}>{o.evidence}
          <small>{o.severity&&'严重程度 '+o.severity+' · '}{o.observedFrom?dateTime(o.observedFrom)+' 至 '+dateTime(o.observedUntil):dateTime(o.at)}</small></Fact>)}
        <div><Link onClick={()=>setAction({sample:current})}>补充转述或回归依据</Link></div>
        {current.suggestions.map(s=><Fact label="改进建议" key={s.id}>
          {s.title} · {s.count} 次 {s.recurrence!=null&&' · 发布后新增 '+s.recurrence+' 次'}
          {s.advice&&<p>Agent 建议 · {s.advice.suggestion}</p>}
          <small>{s.sources.join('、')}</small>
          {s.updated||!s.draftRev&&!s.rev?<Link onClick={()=>setAction({sample:current,suggestion:s})}>{s.updated?'更新草稿依据':'整理为知识草稿'}</Link>:
            <Link arrow onClick={()=>navigate('skills','kb:'+(s.draftRev?'edit:':'rule:')+s.id)}>{s.draftRev?'继续编辑草稿':'查看已发布知识'}</Link>}
        </Fact>)}
      </>}
    </>}
    {deliveries.isError||deliveries.isPaused?<small>通知投递状态暂不可用</small>:!!deliveriesList.length&&<div className="fields">
      <b>最近的外部通知 · 未送达 {failed.length} 条 · 等待重试 {retrying.length} 条</b>
      {notificationRows([...failed,...retrying])}
      <RecordLink title={'投递记录 · '+deliveriesList.length+' 条'}>
        <small>按最近更新列出，最多 100 条。收到通知后仍需在原工作项领取或答复。</small>
        {notificationRows(deliveriesList)}
      </RecordLink>
    </div>}
    </div>
  </Modal>
}
function Confirm({sample,suggestion,attention,close,done}:Dismiss&{sample:Sample;suggestion?:Suggestion;attention?:Attention;done:()=>void}){
  const {navigate,notify}=useDevflow()
  const [key]=useState(()=>crypto.randomUUID())
  const [outcome,selectOutcome]=useState('relay')
  if(attention)return <Modal title="签收执行提醒" close={close} submit="确认签收" onSubmit={()=>command('automation.ackAttention',{
    id:attention.id,revision:attention.revision,key:attention.key},done)}>
    <Reference id={attention.workId} title={attention.reason}/><small>{attention.step==='rollout'?
      '仅记录你已知晓。值班通知仍按登记投递，发布和回退需要单独批准。':'仅停止本次提醒。原工作仍需核对，执行权保持不变。'}</small>
  </Modal>
  if(suggestion){
    const {id,req,rev,draftRev,fingerprint,title,sources}=suggestion
    return <Modal title="整理改进建议" close={close} submit="保存到我的草稿" onSubmit={()=>command('knowledge.suggest',{id,req,rev,draftRev,fingerprint},()=>navigate('skills','kb:edit:'+id))}>
      <Reference id={req} title={title}/><p>{sources.join('、')}</p><small>保留已有正文，更新原问题依据。草稿仅本人可见，默认不向 Agent 开放。</small>
    </Modal>
  }
  return <Modal title="补充观察依据" close={close} submit="记录" onSubmit={({kind,evidence,severity})=>command('automation.observe',{
    id:sample.id,revision:sample.revision,key,kind,evidence,...(kind==='regression'&&severity&&{severity})},()=>{notify('观察依据已记录');done()})}>
    <Choice label="观察结果" name="kind" value={outcome} onChange={selectOutcome} items={Object.entries(kinds).filter(([k])=>sample.stage==='已上线'||['relay','noRelay'].includes(k)).map(([value,label])=>({value,label}))}/>
    {outcome==='regression'&&<Choice name="severity" label="严重程度" empty="待核实" items={['高','中','低']}/>}
    {['regression','noRegression'].includes(outcome)&&<small>本次记录从实际发布至当前的观察结果。</small>}
    <Textarea label="可核对的记录位置与结果" name="evidence" required maxLength={4000} rows={4}/>
  </Modal>
}
