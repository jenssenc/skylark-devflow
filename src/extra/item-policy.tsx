import {Section} from '../work/Section'
import {useState} from 'react'
import {useDevflow} from '../client'
import type {Requirement} from '../work/model'
import {useExpiry} from '../work/expiry'
import {Alert, Input} from '../ui'
import {Btn, Choice, command, Empty, Fact, Link, Missing, Modal, Reference, Status, Table, Tick, type Dismiss} from './common'
import {iso, activeGrants, agentState, can, capabilities, capabilityNames, dateTime, defaultPolicy, matches, modes} from './model'
import {channelLabel,incidentChannels,itemExpiryValue,itemPayload,limited,restrictions,sameTarget,workItems,workLabels,type Kind,type Limits,type QueueRow,type Target,type Work} from './automation-model'

export function QueueTable({rows,open,empty}:{rows:QueueRow[];open:(target:Target)=>void;empty:React.ReactNode}) {
  const [selected,select]=useState<QueueRow>()
  const {data,notify}=useDevflow()
  const current=selected&&rows.find(row=>row.kind===selected.kind&&row.id===selected.id&&row.action===selected.action)
  const available=current?data.agents.filter(a=>current.invitees?.includes(a.id)):[]
  const now=useExpiry(rows.map(r=>r.invitation?.expiresAt))
  return <><Table className="queueRows" cols={['工作项','操作','阶段','生效模式','符合条件','排队原因','操作入口']} empty={empty}>
    {rows.map(r=><tr key={r.kind+'/'+r.id+'/'+r.action} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea'))return;open(r)}}>
      <td className="summaryCol"><button className="textbtn" onClick={()=>open(r)}>{r.title}</button><small>{r.id} · {workLabels[r.kind]}</small></td>
      <td>{capabilities[r.action] || '—'}</td><td><Status state={r.state}/></td><td>{r.paused?'已暂停':modes[r.mode] || '—'}</td>
      <td>{r.eligibleCount ?? '—'} 个委托</td><td className="subject">{r.reason || (r.claimable?'可领取':'暂不可领')}</td>
      <td><Link onClick={()=>open(r)}>单项限制</Link>
        {!!r.invitees?.length&&r.claimable&&(r.invitation&&Date.parse(r.invitation.expiresAt)>now?
          <small>已邀请 {data.agents.find(a=>a.id===r.invitation!.agentId)?.name} · {dateTime(r.invitation.expiresAt)} 前</small>:
          <Link onClick={()=>select(r)}>优先邀请</Link>)}</td>
    </tr>)}
  </Table>
  {selected&&<Modal title="优先邀请执行端" close={()=>select(undefined)} submit="发送邀约" disabled={!available.length||current?.revision!==selected.revision}
    onSubmit={f=>{
      const grant=available.find(a=>a.id===f.agentId)
      const minutes=Number(f.minutes)
      if(!grant||!Number.isSafeInteger(minutes)||minutes<1||minutes>selected.maxMinutes)throw Error('请选择有效执行端和优先时长')
      const expiresAt=new Date(Math.min(Date.parse(grant.expiresAt),Date.now()+60000*minutes)).toISOString()
      return command('automation.invite',{id:selected.id,kind:selected.kind,action:selected.action,revision:selected.revision,agentId:grant.id,expiresAt},()=>{notify('已发出邀约');select(undefined)})
    }}>
    <Fact label={selected.id}>{selected.title}</Fact>
    <Choice name="agentId" label="执行端" items={available.map(a=>({value:a.id,label:a.name}))}/>
    <Input name="minutes" type="number" label="优先时长（分钟）" min={1} max={selected.maxMinutes} defaultValue={Math.min(5,selected.maxMinutes)} required/>
    <small>邀约不占执行名额。拒绝或到期后其他执行端可以自动领取，仍可人工或按编号领取。</small>
  </Modal>}</>
}

export function ItemPolicy({target,close}:Dismiss & {target?:Target}) {
  const {data}=useDevflow()
  const items=workItems(data)
  const [kind,change]=useState<Kind>('requirement')
  const [q,search]=useState('')
  const [chosen,select]=useState(target)
  const rows=items.filter(w=>w.kind===kind && matches(q,w.id,w.title,w.req,w.version))
  const rules:Limits[]=data.itemPolicies ?? []
  if (!chosen) return <Modal title="设置单项限制" close={close}>
    <Choice name="kind" label="工作类型" items={Object.entries(workLabels).map(([value,label])=>({value,label}))} value={kind} onChange={v=>{change(v as Kind);search('')}}/>
    <Input label="查找工作项" value={q} onChange={e=>search(e.target.value)} placeholder="输入编号或标题"/>
    <small>可选择已拆分的父需求。限制同时适用于关联工作，不能扩大项目授权。</small>
    <div className="ex-cases">{rows.map(w=><section key={w.id} className="ex-record">
      <Link onClick={()=>select(w)}>{w.id} · {w.title}</Link><small>{w.state} · {limited(restrictions(rules,w))?'已设限制':'继承上级'}</small>
    </section>)}{!rows.length && <Empty title="没有匹配的工作项" detail="请调整类型或搜索内容。"/>}</div>
  </Modal>
  const item=items.find(w=>sameTarget(w,chosen))
  if (!item) return <Missing close={close}/>
  return <Editor item={item} current={restrictions(rules,item)} close={close}/>
}

function LimitsSummary({value:p}:{value:Limits}) {
  const {data}=useDevflow()
  return <div className="ex-record">
    <Fact label="模式">{p.paused?'已暂停':modes[p.mode || ''] || '继承上级'}</Fact>
    <Fact label="执行端">{p.agentIds?.map(id=>data.agents.find(a=>a.id===id)?.name || '原执行端不可用').join('、') || (p.agentIds?'全部禁用':'继承上级')}</Fact>
    <Fact label="操作">{p.capabilities?capabilityNames(p.capabilities):'继承上级'}</Fact>
    {p.humanAcceptance&&<Fact label="产品验收">仅真人可修改验收条款、签收、撤回和退回</Fact>}
    {p.pauseDelivery&&<Fact label="托管交付">已暂停新交付和上线，仍可核对原操作</Fact>}
    {p.maxMinutes!=null && <Fact label="单轮时长">{p.maxMinutes} 分钟</Fact>}
    {p.leaseSeconds!=null && <Fact label="租约">{p.leaseSeconds} 秒</Fact>}
    {p.maxRetries!=null && <Fact label="重试">{p.maxRetries} 次</Fact>}
    {p.expiresAt && <Fact label="截止">{dateTime(p.expiresAt)}</Fact>}
    {p.environments && <Fact label="允许环境">{p.environments.join('、')}</Fact>}
    {p.maxCost!=null && <Fact label="单轮费用上限">{p.maxCost} {p.costUnit}</Fact>}
    {p.by && <small>{p.by} · {dateTime(p.updated)} · 限制修订 {p.revision}</small>}
  </div>
}
function Editor({item,current,close}:Dismiss & {item:Work;current:Limits}) {
  const {data,project,notify,navigate,can:permit}=useDevflow()
  const [policy,set]=useState(current)
  const [reset,confirm]=useState(false)
  const [routing,route]=useState<{revision:number,routeRevision:number,withdraw:boolean}>()
  const [raise,editBudget]=useState<{revision:number,limit:number,unit:string}>()
  const [agents,selectAgents]=useState(!!policy.agentIds)
  const [actions,selectActions]=useState(!!policy.capabilities)
  const manager=can(project!,'pm') && permit('delegate')
  const defaults={...defaultPolicy,...data.policies[0]}
  const req:Requirement|undefined=data.requirements.find(r=>r.id===(item.kind==='requirement'?item.id:item.req))
  const summary=req?.executionSummary
  const maintenance=item.kind==='maintenance'?data.maintenance.find(m=>m.id===item.id):undefined
  const envs=[summary?.environment,summary?.production,maintenance?.incident?.environment,maintenance?.routine?.environment].filter((x):x is string=>!!x)
  const {budget,consumption:used}=summary??{}
  const queue:QueueRow[]=(data.automationQueue ?? []).filter((w:QueueRow)=>sameTarget(w,item))
  const parents=(data.itemPolicies ?? []).filter((p:Limits)=>limited(p) && (p.kind==='requirement' && p.id===item.req || p.kind==='task' && p.id===item.task))
  const inherited=!limited(policy)
  const now=useExpiry([...data.agents.map(a=>a.expiresAt),summary?.repairRoute?.expiresAt])
  const eligible=new Set(activeGrants(data.members,data.agents,now).map(a=>a.id))
  const active=data.agents.filter(a=>eligible.has(a.id) || policy.agentIds?.includes(a.id))
  function reload(){set(current);confirm(false);selectAgents(!!current.agentIds);selectActions(!!current.capabilities)}
  const rule=summary?.repairRoute
  const expired=!!rule?.expiresAt&&Date.parse(rule.expiresAt)<=now
  const routed=!!rule&&!rule.revoked&&!rule.consumed&&!expired
  const sources=summary?.production?data.requirements.filter(r=>r.stage==='已上线'&&r.release&&r.executionSummary?.repository===summary.repository&&
    r.executionSummary?.production===summary.production&&r.executionSummary?.provider===summary.provider&&
    r.executionSummary?.target===summary.target&&r.id!==req?.id&&r.ends?.some((e:string)=>req?.ends.includes(e))):[]
  const monitors=active.filter(a=>permit('bug')&&eligible.has(a.id)&&a.capabilities?.includes('maintain')&&a.capabilities.includes('report'))
  if(routing&&manager&&req&&summary)return <Modal title={routing.withdraw?'撤销自动转修复':'批准一次自动转修复'} close={()=>route(undefined)}
    revision={routing.revision} current={req.revision} onReload={()=>route(undefined)} disabled={(rule?.revision??0)!==routing.routeRevision}
    submit={routing.withdraw?'撤销批准':'确认批准'} onSubmit={f=>{
      const source=sources.find(s=>s.id===f.source)
      if(!routing.withdraw&&(!source||!f.checked||!f.agentId||!f.criterion))throw Error('请核对来源、执行端、条款与有效期')
      return command('automation.repairRoute',{id:req.id,revision:routing.revision,routeRevision:routing.routeRevision,approval:routing.withdraw?null:
        {source:source!.id,release:source!.release,channel:f.channel,key:f.key,agentId:f.agentId,criterion:f.criterion,expiresAt:iso(f.expiresAt)}},()=>{
        notify(routing.withdraw?'已撤销后续转修复':'已批准一次自动转修复');route(undefined)
      })
    }}>
    <Reference id={req.id} title={req.title}/>
    {routing.withdraw?<Fact label="已批准来源">{channelLabel(rule?.channel)} · {rule?.source} · {rule?.key} · 截至 {dateTime(rule?.expiresAt)}</Fact>:<>
      <Choice label="已上线的来源需求" name="source" items={sources.map(r=>({value:r.id,label:r.id+' · '+r.title}))}/>
      <Choice label="问题来源" name="channel" items={incidentChannels}/>
      <Input label="来源中的问题编号" name="key" maxLength={128} required/>
      <Choice label="具备维护与报告权限的执行端" name="agentId" items={monitors.map(a=>({value:a.id,label:a.name}))}/>
      <Choice label="本次修复的验收条款" name="criterion" items={(req.criteria??[]).map(c=>({value:c,label:c}))}/>
      <Input type="datetime-local" name="expiresAt" label="有效期至（北京时间）" required/>
      <Tick name="checked" required label="仅允许匹配的新问题在查明代码缺陷后登记一个阻塞 Bug，沿用本需求的修复与独立复测流程"/>
      <small>限同仓库和生产环境。签收、发布和回退仍需分别批准。</small>
    </>}
  </Modal>
  if(raise&&manager&&budget&&req)return <Modal title="追加整单额度" close={()=>editBudget(undefined)} revision={raise.revision} current={req.revision}
    onReload={()=>editBudget(undefined)} submit="确认追加" onSubmit={f=>command('automation.orderBudget',{
      id:req.id,revision:raise.revision,prior:raise.limit,unit:raise.unit,limit:Number(f.limit),reason:f.reason,
    },()=>{notify('已追加整单额度，原运行状态保持不变');editBudget(undefined)})}>
    <Reference id={req.id} title={req.title}/>
    <Fact label="原上限">{raise.limit} {raise.unit}</Fact>
    <Fact label="各轮实报">{budget.actual==null?'待核清':budget.actual+' '+budget.unit}</Fact>
    <Input label={'新上限（'+raise.unit+'）'} name="limit" required min={raise.limit} type="number" step="any"/>
    <Input label="追加原因" name="reason" required/>
    <small>须先核清原作业和最终费用。追加仅影响后续领取，已冻结的执行权仍需核对。</small>
  </Modal>
  return <Modal key={policy.revision} title={reset?'恢复继承':'单项限制'} close={reset?()=>confirm(false):close} revision={policy.revision} current={current.revision} onReload={reload}
    submit={manager?(reset?'确认恢复继承':'保存单项限制'):''} extra={manager && !inherited && !reset && <Btn onClick={()=>confirm(true)}>恢复继承</Btn>}
    onSubmit={(f,_,form)=>{
      if (!manager) return
      const payload=itemPayload(policy,f,form,reset)
      if (!reset && !limited(payload) && !inherited) throw new Error('如需取消全部单项限制，请选择恢复继承')
      return command('automation.itemPolicy',payload,result=>{
        notify(item.id+' · '+(limited(result)?'单项限制已保存':'已恢复继承'));close()
      })
    }}>
    <Reference id={workLabels[item.kind]+' · '+item.id} title={item.title}><Status state={item.state}/></Reference>
    <Link arrow onClick={()=>navigate(item.kind==='bug'?'bugs':item.kind==='maintenance'?'agents':item.kind==='requirement' && !item.version?'pool':'detail',item.id)}>查看工作项</Link>
    {queue.map(row=><Fact key={row.action} label="当前队列">{row.paused?'已暂停':modes[row.mode]} · {row.reason || (row.claimable?'可领取':'暂不可领')}
      <small>符合条件的委托 {row.eligibleCount} 个。实际在线情况以客户端联系记录为准。</small></Fact>)}
    {manager&&!reset&&req&&item.kind==='requirement'&&(rule||summary?.production&&sources.length>0&&!['已上线','已验收'].includes(req.stage))&&
      <Fact label="自动转修复">{rule?.consumed?<Link onClick={()=>navigate('bugs',rule.consumed!.id)}>已转 {rule.consumed.id}</Link>:routed?channelLabel(rule.channel)+' · '+rule.source+' · '+rule.key+' · 截至 '+dateTime(rule.expiresAt):expired?'已过期':rule?.revoked?'已撤销':'未启用'}　
        {routed||monitors.length&&sources.length&&!['已上线','已验收'].includes(req.stage)?
          <Link onClick={()=>route({revision:req.revision,routeRevision:rule?.revision??0,withdraw:routed})}>{routed?'撤销批准':'批准一次'}</Link>:
          !monitors.length&&<small>{permit('bug')?'需同时具备维护和报告权限的执行端。':'批准人须具备缺陷登记权限。'}</small>}
      </Fact>}
    {used&&req&&<Section title={'整单投入 · '+req.id}>
      <Fact label="累计占用">{(used.spent/60000).toFixed(2)} 分钟{used.missing>0&&'，另有 '+used.missing+' 轮缺计时'} · 在途预留 {(used.reserved/60000).toFixed(2)} 分钟</Fact>
      <Fact label="执行情况">在途 {used.active} 轮 · 失败 {used.failures} 次 · 质量返工 {used.rework} 次 · 同类错误最多 {used.same} 次</Fact>
      {budget&&<><Fact label="整单实报">{budget.actual??'待核清'} / {budget.limit} {budget.unit}</Fact>
        {budget.history.map(h=><small key={h.at}>{dateTime(h.at)} · {data.members.find(m=>m.id===h.byId)?.name??'原管理者'} · {h.prior} → {h.limit} {h.unit} · {h.reason}</small>)}
        {manager&&!reset&&item.kind==='requirement'&&!['已验收','已上线'].includes(req.stage)&&
          <Link onClick={()=>editBudget({revision:req.revision,limit:budget.limit,unit:budget.unit})}>追加整单额度</Link>}</>}
    </Section>}
    <Section title="项目与上级限制">
      <Fact label="项目">{defaults.paused?'已暂停':modes[defaults.mode]} · 租约 {defaults.leaseSeconds} 秒 · 单轮 {defaults.maxMinutes} 分钟 · 重试 {defaults.maxRetries} 次</Fact>
      <Fact label="操作">{capabilityNames(defaults.capabilities)}</Fact>
      {parents.map((p:Limits)=><section key={p.kind+p.id}><b>{workLabels[p.kind]} {p.id}</b><LimitsSummary value={p}/></section>)}
    </Section>
    {reset && <Alert tone="warning" title="移除本项的单独限制">将重新按项目与上级规则判断资格。执行端仍需获得授权，冻结的工作需核对后交回。</Alert>}
    {!manager?<LimitsSummary value={current}/>:<fieldset className="ex-fieldset" disabled={reset} hidden={reset}><div className="fields">
      <small>仅收紧本项和关联工作的执行范围。各级规则取交集，数值取更低上限，留空继承。</small>
      <Tick name="paused" label="暂停本项自动执行" initial={policy.paused}/>
      {item.kind==='requirement'&&summary?.provider&&<>
        <input type="hidden" name="deliveryControl" value="1"/>
        <Tick name="pauseDelivery" label="暂停新的托管交付和上线" initial={policy.pauseDelivery}/>
        <small>开发和复验可继续。同一版本共用的合入和上线也会暂停，恢复后须重新批准。已发起的操作按原号核对，回退需单独批准。</small>
      </>}
      {item.kind==='requirement'&&(summary&&!policy.humanAcceptance?
        <small>自主需求由真人产品负责人签收、撤回和退回。</small>:
        <Tick name="humanAcceptance" label="仅由真人产品负责人修改验收条款、签收、撤回和退回" initial={policy.humanAcceptance}/>)}
      <Choice name="mode" label="协作模式上限" empty="继承上级" initial={policy.mode} items={Object.entries(modes).map(([value,label])=>({value,label}))}/>
      <Tick name="limitAgents" label="限定执行端" initial={!!policy.agentIds} onChange={selectAgents}/>
      <fieldset className="ex-fieldset ex-limits" disabled={!agents} aria-label="可选执行端">
        <small>{agents?'只允许选中的执行端。全不选将禁用全部执行端。':'沿用上级授权。勾选「限定执行端」后可单独指定。'}</small>
        <div className="ex-check-grid">{active.map(a=><Tick key={a.id} name="agentIds" value={a.id} label={a.name+(eligible.has(a.id)?'':' · '+agentState(a,now,false))} initial={policy.agentIds?.includes(a.id)}/>)}</div>
        {!active.length && <small>暂无可选执行端</small>}
      </fieldset>
      <Tick name="limitActions" label="限定允许的动作" initial={!!policy.capabilities} onChange={selectActions}/>
      <fieldset className="ex-fieldset ex-limits" disabled={!actions} aria-label="可选动作">
        <small>{actions?'只允许选中的动作。全不选将禁用全部自动动作。':'沿用上级授权。勾选「限定允许的动作」后可单独指定。'}</small>
        <div className="ex-check-grid">{Object.entries(capabilities).map(([key,label])=><Tick key={key} name="capabilities" value={key} label={label} initial={policy.capabilities?.includes(key)}/>)}</div>
      </fieldset>
      <div className="df-triple"><Input label="租约上限（秒）" name="leaseSeconds" type="number" min={5} max={3600} defaultValue={policy.leaseSeconds}/>
        <Input label="单轮上限（分钟）" name="maxMinutes" type="number" min={1} max={1440} defaultValue={policy.maxMinutes}/>
        <Input label="重试上限" name="maxRetries" type="number" min={0} max={20} defaultValue={policy.maxRetries}/></div>
      {!!envs.length&&defaults.mode==='auto'&&<>
        <Input type="datetime-local" name="itemExpiry" label="授权截止（北京时间）" defaultValue={itemExpiryValue(policy.expiresAt)}/>
        <small>限定允许的环境，留空沿用上级授权。</small>
        <div className="ex-check-grid">{envs.map(env=><Tick key={env} name="environments" value={env} label={env} initial={policy.environments?.includes(env)}/>)}</div>
        <div className="pair"><Input label="单轮费用上限" type="number" name="maxCost" step="any" min={0} defaultValue={policy.maxCost}/>
          <Input label="费用单位" name="costUnit" maxLength={32} defaultValue={policy.costUnit} placeholder={budget?.unit||defaults.costUnit}/></div>
        <small>要求实报时，只允许有相应计量能力的执行端领取。</small>
      </>}
      <small>保存后重新核验当前运行，超出范围的执行权会冻结。{policy.by && '上次修改 '+policy.by+' · '+dateTime(policy.updated)}</small>
    </div></fieldset>}
  </Modal>
}
