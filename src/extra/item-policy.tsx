import {Section} from '../work/Section'
import {useState} from 'react'
import {useDevflow} from '../client'
import {useExpiry} from '../work/expiry'
import {Alert, Input} from '../ui'
import {Btn, Choice, command, Empty, Fact, Link, Missing, Modal, Reference, Status, Table, Tick, type Dismiss} from './common'
import {activeGrants, agentState, can, capabilities, capabilityNames, dateTime, defaultPolicy, matches, modes} from './model'
import {itemPayload,limited,restrictions,sameTarget,workItems,workLabels,type Kind,type Limits,type QueueRow,type Target,type Work} from './automation-model'

export function QueueTable({rows,open,empty}:{rows:QueueRow[];open:(target:Target)=>void;empty:React.ReactNode}) {
  return <Table className="queueRows" cols={['工作项','操作','阶段','生效模式','符合条件','排队原因','操作入口']} empty={empty}>
    {rows.map(r=><tr key={r.kind+'/'+r.id+'/'+r.action}>
      <td className="summaryCol"><button className="textbtn" onClick={()=>open(r)}>{r.title}</button><small>{r.id} · {workLabels[r.kind]}</small></td>
      <td>{capabilities[r.action] || '—'}</td><td><Status state={r.state}/></td><td>{r.paused?'已暂停':modes[r.mode] || '—'}</td>
      <td>{r.eligibleCount ?? '—'} 个委托</td><td className="subject">{r.reason || (r.claimable?'可领取':'暂不可领')}</td>
      <td><Link onClick={()=>open(r)}>单项限制</Link></td>
    </tr>)}
  </Table>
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
    {p.maxMinutes!=null && <Fact label="单轮时长">{p.maxMinutes} 分钟</Fact>}
    {p.leaseSeconds!=null && <Fact label="租约">{p.leaseSeconds} 秒</Fact>}
    {p.maxRetries!=null && <Fact label="重试">{p.maxRetries} 次</Fact>}
    {p.by && <small>{p.by} · {dateTime(p.updated)} · 限制修订 {p.revision}</small>}
  </div>
}
function Editor({item,current,close}:Dismiss & {item:Work;current:Limits}) {
  const {data,project,notify,navigate,can:permit}=useDevflow()
  const [policy,set]=useState(current)
  const [reset,confirm]=useState(false)
  const [agents,selectAgents]=useState(!!policy.agentIds)
  const [actions,selectActions]=useState(!!policy.capabilities)
  const manager=can(project!,'pm') && permit('delegate')
  const defaults={...defaultPolicy,...data.policies[0]}
  const queue:QueueRow[]=(data.automationQueue ?? []).filter((w:QueueRow)=>sameTarget(w,item))
  const parents=(data.itemPolicies ?? []).filter((p:Limits)=>limited(p) && (p.kind==='requirement' && p.id===item.req || p.kind==='task' && p.id===item.task))
  const inherited=!limited(policy)
  const now=useExpiry(data.agents.map(a=>a.expiresAt))
  const eligible=new Set(activeGrants(data.members,data.agents,now).map(a=>a.id))
  const active=data.agents.filter(a=>eligible.has(a.id) || policy.agentIds?.includes(a.id))
  function reload(){set(current);confirm(false);selectAgents(!!current.agentIds);selectActions(!!current.capabilities)}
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
    <Section title="项目与上级限制">
      <Fact label="项目">{defaults.paused?'已暂停':modes[defaults.mode]} · 租约 {defaults.leaseSeconds} 秒 · 单轮 {defaults.maxMinutes} 分钟 · 重试 {defaults.maxRetries} 次</Fact>
      <Fact label="操作">{capabilityNames(defaults.capabilities)}</Fact>
      {parents.map((p:Limits)=><section key={p.kind+p.id}><b>{workLabels[p.kind]} {p.id}</b><LimitsSummary value={p}/></section>)}
    </Section>
    {reset && <Alert tone="warning" title="移除本项的单独限制">将重新按项目与上级规则判断资格。执行端仍需获得授权，冻结的工作需核对后交回。</Alert>}
    {!manager?<LimitsSummary value={current}/>:<fieldset className="ex-fieldset" disabled={reset} hidden={reset}><div className="fields">
      <small>仅收紧本项和关联工作的执行范围。各级规则取交集，数值取更低上限，留空继承。</small>
      <Tick name="paused" label="暂停本项自动执行" initial={policy.paused}/>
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
      <small>保存后重新核验当前运行，超出范围的执行权会冻结。{policy.by && '上次修改 '+policy.by+' · '+dateTime(policy.updated)}</small>
    </div></fieldset>}
  </Modal>
}
