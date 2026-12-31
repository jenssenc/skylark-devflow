import {isAutomationManager} from '../roles'
import {useState} from 'react'
import {useDevflow} from '../client'
import {Alert, Checkbox, Input, Textarea} from '../ui'
import {Choice, command, Fact, Link, Modal, Reference, Status, Table, Tick, type Dismiss} from './common'
import {activeGrants,dateTime,ref} from './model'
import {cadence,frequencies,maintenanceRequest,type Rule} from './automation-model'

export function NewMaintenance({close,done,recurring}:Dismiss & {done:(repeat:boolean)=>void;recurring:boolean}) {
  const {data,notify,user}=useDevflow()
  const manager=isAutomationManager(user!)
  const [frequency,change]=useState(manager && recurring?'daily':'once')
  const repeat=frequency!=='once'
  const [bind,setBind]=useState(false)
  const policy=data.policies[0]
  const canBind=manager&&repeat&&policy?.mode==='auto'&&!policy.paused&&policy.capabilities?.includes('maintain')
  const agents=canBind?activeGrants(data.members,data.agents,Date.now()).filter(a=>a.capabilities.includes('maintain')):[]
  const [choice,choose]=useState('')
  const targets=canBind?(data.executionTargets??[]).map((t:any)=>({repository:t.repository,environment:t.environment,base:t.source.base})):[]
  const target=targets.find((t:any)=>JSON.stringify(t)===choice)
  return <Modal title={repeat?'新建周期维护':'新建维护任务'} close={close} submit={repeat?'创建维护规则':'提交维护任务'} onSubmit={f=>{
    if(repeat&&bind&&(!canBind||choice&&!target))throw Error('维护范围或登记已变化，请重新核对')
    const {type,payload}=maintenanceRequest(repeat&&bind?{...f,...target,routine:'yes'}:f)
    return command(type,payload,item=>{
      notify((repeat?'已关联维护规则 ':'已关联维护任务 ')+item.id);done(repeat)
    })
  }}>
    <Input label="任务标题" name="title" maxLength={128} required/>
    <Textarea label="维护说明" name="desc" maxLength={2000} rows={3} placeholder="目标、范围、验证步骤与停止条件"/>
    <div className="pair"><Input label="来源" name="source" maxLength={128} required placeholder="例如 定期检查"/><Input label="问题标识" name="key" maxLength={128} required/></div>
    {manager && <Choice name="frequency" label="重复频率" items={frequencies} value={frequency} onChange={change}/>}
    {frequency==='custom' && <Input label="间隔（分钟）" name="intervalMinutes" type="number" min={1} max={525600} required/>}
    <Input type="datetime-local" label={repeat?'首次到期时间（北京时间，留空立即到期）':'计划时间（北京时间，留空立即到期）'} name="dueAt"/>
    <Choice label="所属版本" name="version" items={data.versions.filter(v=>['进行中','待发布'].includes(v.state)).map(v=>v.name)} empty="不限版本"/>
    <Input label="交付端" name="end" maxLength={128}/>
    {repeat&&(canBind||bind)&&<Checkbox label="指定外部执行端按期检查" checked={bind} onCheckedChange={v=>setBind(v===true)}/>}
    {repeat&&bind&&<>
      {!agents.length?<small>请先为维护端授予维护权限，再关联本规则。</small>:
        <Choice name="agentId" label="维护执行端" empty="选择获授权的维护端" items={agents.map(a=>({value:a.id,label:a.name}))}/>}
      {!!targets.length&&<Choice label="已登记的仓库与环境" name="target" items={targets.map((t:any)=>({value:JSON.stringify(t),
        label:t.repository+' / '+t.environment+' · '+t.base.slice(0,10)}))} empty="指定本地基线" value={choice} onChange={choose}/>}
      {!choice&&<><div className="pair"><Input label="仓库别名" name="repository" required defaultValue="default" maxLength={64}/>
        <Input label="环境别名" name="environment" required defaultValue="local" maxLength={64}/></div>
        <Input label="已批准的完整基线提交号" name="base" maxLength={64} required/></>}
      <Tick label="允许在隔离副本内修复并重新检查" name="repair"/>
      <small>默认只检查。仅在本机也批准时才生成修复候选，需重新验证相同产物。超出范围时提交建议，合入和发布仍需单独批准。</small>
    </>}
    {repeat?<Alert title="到期后由执行端领取">每个来源与问题标识只保留一条规则。到期后由获授权的常驻或定时客户端取活，上一期未完成时不重复创建。错过多期时仅处理最近一期。</Alert>:
      <small>相同来源和问题标识会复用已有记录。</small>}
  </Modal>
}
export function RuleTable({rows,open,empty}:{rows:Rule[];open:(id:string)=>void;empty:React.ReactNode}) {
  return <Table className="ruleRows" cols={['编号','维护规则','来源','重复频率','下次到期','状态','排队原因']} empty={empty}>
    {rows.map(r=><tr key={r.id} onClick={e=>{if((e.target as HTMLElement).closest('a,button,input,select,textarea'))return;open(r.id)}}><td>{r.id}</td><td className="summaryCol"><button className="textbtn" onClick={()=>open(r.id)}>{r.title}</button><small>{[r.end,r.version].filter(Boolean).join(' · ')}</small></td>
      <td>{r.source}<small>{r.key}</small></td><td>{cadence(r.intervalMinutes)}</td><td>{r.enabled?dateTime(r.nextDueAt):'—'}</td><td><Status state={r.enabled?'已启用':'已停用'}/></td>
      <td className="subject">{r.queueReason || '未记录'}</td></tr>)}
  </Table>
}
export function RuleDetail({current,close}:Dismiss & {current:Rule}) {
  const {data,user,notify,navigate}=useDevflow()
  const [selected,select]=useState<Rule>()
  const r=selected ?? current
  const label=r.enabled?'停用规则':'恢复规则'
  const jobs=data.maintenance.filter(m=>m.ruleId===r.id).reverse()
  return <Modal title={selected?label:'周期维护'} close={selected?()=>select(undefined):close} submit={isAutomationManager(user!)?(selected?'确认'+label:label):''} danger={r.enabled}
    revision={r.revision} current={current.revision} onReload={()=>select(undefined)} onSubmit={()=>{
      if (!selected) return select(current)
      return command('automation.ruleStatus',{...ref(r),enabled:!r.enabled},next=>{
        notify(r.id+' · '+(next.enabled?'已恢复':'已停用'));select(undefined)
      })
    }}>
    <Reference id={r.id} title={r.title}><Status state={r.enabled?'已启用':'已停用'}/></Reference>
    {selected && <Alert title={label} tone="warning">{r.enabled?'停用将阻止新领取并冻结该规则正在执行的工作，已完成记录会保留。':'按原周期恢复，停用期间不补跑。原先冻结的工作仍需人工核对后交回。'}</Alert>}
    {r.desc && <p>{r.desc}</p>}
    <Fact label="来源">{r.source} · {r.key}</Fact><Fact label="范围">{r.version || '不限版本'} · {r.end || '不限交付端'}</Fact>
    {r.routine&&<Fact label="受托检查">{data.agents.find(a=>a.id===r.routine?.agentId)?.name||'授权已变化'} · {r.routine.repair?'可在隔离副本中修复':'仅检查'}
      <small>{r.routine.repository} / {r.routine.environment} · {r.routine.base}</small></Fact>}
    <Fact label="执行周期">{cadence(r.intervalMinutes)} · 首次 {dateTime(r.dueAt)}</Fact>
    <Fact label="下次到期">{r.enabled?dateTime(r.nextDueAt):'已停用'}</Fact>
    <Fact label="排队原因">{r.queueReason || '未记录'}</Fact>
    <Fact label="创建人">{r.author} · 规则修订 {r.revision}</Fact>
    <small>到期后由外部执行端主动领取。错过多期只生成最近一期，上一期未完成时不重复生成。</small>
    <b>维护记录 · {jobs.length}</b>
    {jobs.map(m=><section className="ref" key={m.id}><Link arrow onClick={()=>navigate('agents',m.id)}>{m.id} · 第 {m.occurrence} 期 · {m.state}</Link>
      <small>到期 {dateTime(m.dueAt)} · {m.owner || '未领取'}</small>{m.evidence && <Fact label="完成证据">{m.evidence}</Fact>}</section>)}
  </Modal>
}
