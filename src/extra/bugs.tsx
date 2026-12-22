import { useState } from 'react'
import { Bug as BugIcon, ChartNoAxesColumn, Plus, ShieldAlert } from 'lucide-react'
import { Alert, Input, Textarea } from '../ui'
import { useDevflow } from '../client'
import { Btn, Choice, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, ReqLink, SearchBox, Status, Strip, Table, Tick, Who, type Dismiss } from './common'
import { bugRights, bugStates, can, closed, dateTime, levels, matches, ref, unique, type Bug } from './model'

const defaultFilters = {tab:'全部',priority:'',owner:'',q:'',block:false}
export default function Bugs() {
  const {data,id,navigate,project,user} = useDevflow()
  const [f,set] = useState(defaultFilters)
  const change = (patch:Partial<typeof f>) => set({...f,...patch})
  const all = data.bugs as Bug[]
  const latest = new Map(data.runs.filter(r=>r.kind==='bug').map(r=>[r.workId,r] as const))
  const reqs = new Map(data.requirements.map(r=>[r.id,r] as const))
  const rows = all.filter(b=>{
    const r = reqs.get(b.req || '')
    return matches(f.q,b.id,b.title,b.req,b.task,b.author,b.owner,r?.version,r?.title,r?.tasks?.find((t:{id:string})=>t.id===b.task)?.title) &&
      (!f.priority || b.priority===f.priority) && (!f.block || b.block) && (!f.owner || b.owner===f.owner)
  })
  const group = (tab:string) => rows.filter(b=>tab==='全部' || (tab==='待我处理'?bugRights(b,project!.role,user!.name,latest.get(b.id)).mine:b.state===tab))
  const create = ()=>navigate('bugs','new')
  const close = ()=>navigate('bugs')
  const current = all.find(b=>b.id===id)
  const report = id==='new' || id.startsWith('new-')
  const preset = report?id.slice(4):''
  const parent = preset && data.requirements.find(r=>r.id===preset || r.tasks?.some((t:{id:string})=>t.id===preset))
  return <main className="workspace ex-page"><section className="panel inset">
    <Strip items={bugStates} value={f.tab} counts={bugStates.map(s=>group(s).length)} onChange={tab=>change({tab})}/>
    <div className="toolbar">
      <SearchBox label="搜索 Bug、任务、版本或成员" value={f.q} onChange={q=>change({q})}/>
      <Filter label="优先级" items={levels} value={f.priority} onChange={priority=>change({priority})}/>
      <Filter label="修复人员" items={unique(all.map(b=>b.owner))} width={130} value={f.owner} onChange={owner=>change({owner})}/>
      <Btn icon={ShieldAlert} aria-pressed={f.block} className={f.block?'chosen':''} onClick={()=>change({block:!f.block})}>只看阻塞</Btn>
      <span className="grow"/><Btn icon={Plus} variant="primary" onClick={create}>提交 Bug</Btn>
    </div>
    <Table className="bugTable" cols={['编号','问题','关联需求或任务','优先级','状态','修复人员','提报人','更新']} empty={all.length?<Empty onClick={()=>set(defaultFilters)}/>:<Empty icon={BugIcon} title="尚无 Bug" detail="记录复现步骤、实际表现与预期结果。" action="提交 Bug" onClick={create}/>}>
      {group(f.tab).map(b=><tr key={b.id}><td>{b.id}</td><td className="subject"><button className="textbtn" onClick={()=>navigate('bugs',b.id)}>{b.title}</button>
        <small>{b.block && <Pill hue={closed(b.state)?'gray':'red'} icon={ShieldAlert}>{closed(b.state)?'阻塞已解除':'阻塞'}</Pill>} {reqs.get(b.req || '')?.version}</small></td>
        <td><ReqLink id={b.req} task={b.task}/></td><td><span className="row"><ChartNoAxesColumn size={16} className={b.priority==='高'?'red':'orange'}/>{b.priority}</span></td>
        <td><Status state={b.state}/></td><td><Who name={b.owner}/></td><td><Who name={b.author}/></td><td>{dateTime(b.updated)}</td></tr>)}
    </Table>
  </section>
  {id && (report && (!preset || parent) ? <Report key={id} close={close} reset={()=>set(defaultFilters)} req={parent?parent.id:''} task={parent && preset!==parent.id?preset:''}/> : current ? <BugDetails key={id} current={current} close={close}/> : <Missing close={close}/>)}
  </main>
}

function Report({close,reset,req,task}:Dismiss & {reset:()=>void;req:string;task:string}) {
  const {data,act,notify} = useDevflow()
  const [parent,setParent] = useState(req)
  const tasks = data.requirements.find(r=>r.id===parent)?.tasks || []
  return <Modal title="提交 Bug" submit="提交 Bug" close={close} onSubmit={async f=>{
    const bug = await act('bug.create',{...f,block:!!f.block})
    notify('已提交 '+bug.id); reset(); close()
  }}>
    <Input name="title" label="问题标题" required maxLength={240} placeholder="一句话说明异常"/>
    <Choice label="关联需求" name="req" items={data.requirements.map(r=>({value:r.id,label:r.id+' · '+r.title}))} value={parent} onChange={setParent} empty="项目级问题"/>
    {!!tasks.length && <Choice key={parent} label="关联子任务" name="task" empty="仅关联需求" initial={parent===req?task:''} items={tasks.map((t:{id:string;title:string})=>({value:t.id,label:t.id+' · '+t.title}))}/>}
    <Textarea label="复现步骤与实际结果" name="desc" placeholder="操作环境、步骤和当前表现" rows={4} required/>
    <Input label="预期结果" name="expect" required placeholder="正确时应该看到什么"/>
    <div className="pair"><Choice label="优先级" name="priority" items={levels} initial="中"/><Tick name="block" label="阻塞上线"/></div>
    {!parent && <small>项目级问题标记阻塞后，会影响本项目所有版本。</small>}
    <details><summary>报告构建与证据</summary><div className="fields"><Input label="报告构建" name="build"/><Input name="evidence" label="证据引用"/></div></details>
  </Modal>
}

type View = 'detail'|'retest'|'suspend'|'resume'|'cancel'|'reopen'
function BugDetails({current,close}:Dismiss & {current:Bug}) {
  const {act,notify,user,project,data,navigate} = useDevflow()
  const [view,setView] = useState<View>('detail')
  const [b,setRow] = useState(current)
  const last = b.rounds?.at(-1)
  const run = data.runs.findLast(r=>r.kind==='bug' && r.workId===b.id)
  const rights = bugRights(b,project!.role,user!.name,run)
  const locked = rights.locked
  const base = {revision:b.revision,current:current.revision,onReload:()=>{setRow(current);setView('detail')},close:view==='detail'?close:()=>setView('detail')}
  const reference = <Reference id={b.id} title={b.title}><Status state={b.state}/></Reference>
  async function commit(action:string, fields:object={}) {
    const result = await act('bug.'+action,{...ref(b),...fields})
    notify(b.id+' · '+result.state); close()
  }
  if (view==='retest') return <Modal key={view} {...base} title="复测结论" submit="通过并关闭" disabled={!rights.retest} extra={<Btn type="submit" disabled={!rights.retest || b.revision!==current.revision} variant="danger" value="return">退回修复</Btn>} onSubmit={(f,action)=>commit('retest',{pass:action!=='return',verdict:f.verdict,round:last?.round,code:last?.code,build:last?.build})}>
    {reference}{!rights.retest && <Alert title="执行权已变更" tone="warning">请返回缺陷详情核对最新运行和接管状态。</Alert>}<Fact label="预期结果">{b.expect}</Fact><Fact label="当前修复">第 {last?.round} 轮 · {last?.build || last?.code || '未标注构建'}</Fact>
    <Fact label="修复依据">{last?.evidence || last?.fix}</Fact>
    <Textarea name="verdict" label="复测结果与依据" placeholder="测试版本、设备、结果和证据位置" rows={4} required/>
  </Modal>
  if (view!=='detail') {
    const label = {suspend:'挂起',resume:'恢复',cancel:'撤销',reopen:'重新打开'}[view]
    return <Modal key={view} {...base} title={label+'缺陷'} submit={'确认'+label} danger={view==='cancel'} onSubmit={f=>commit(view,f)}>
      {reference}{view==='resume'?<Fact label="将恢复为">{b.previousState}</Fact>:<Textarea name="reason" label={label+'原因'} required rows={3}/>}
      {b.block && <Alert tone="warning" title="上线阻塞">{view==='cancel'?'撤销后将解除本条阻塞。':'该问题会继续阻塞上线，直到关闭或撤销。'}</Alert>}
    </Modal>
  }
  const primary = locked?'':rights.claim?'领取修复':rights.fix?(b.state==='复测驳回'?'重新提交复测':'提交复测'):rights.retest?'开始复测':''
  return <Modal key={b.revision} {...base} title="缺陷详情" submit={primary} disabled={rights.retest && !last?.evidence} onSubmit={f=>{
    if (rights.retest) return setView('retest')
    if (rights.claim) return commit('claim')
    if (rights.fix) return commit('fix',{...f,evidence:f.evidence || f.fix})
  }} extra={locked?null:rights.manage?<><Btn onClick={()=>setView(b.state==='已挂起'?'resume':'suspend')}>{b.state==='已挂起'?'恢复':'挂起'}</Btn><Btn onClick={()=>setView('cancel')}>撤销</Btn></>:closed(b.state) && can(project!.role,'pm','qa')?<Btn onClick={()=>setView('reopen')}>重新打开</Btn>:null}>
    {reference}
    {current.revision!==b.revision && <Fact label="最新状态">{current.state} · {current.owner || '未领取'}</Fact>}
    <Fact label="关联需求"><ReqLink id={b.req} full/></Fact>{b.task && <Fact label="关联任务"><ReqLink id={b.req} task={b.task}/></Fact>}
    <Fact label="修复人员"><Who name={b.owner}/></Fact><Fact label="提报人"><Who name={b.author}/></Fact>
    <Fact label="优先级">{b.priority}{b.block && (closed(b.state)?' · 阻塞已解除':' · 阻塞上线')}</Fact>
    <Fact label="实际表现">{b.desc}</Fact><Fact label="预期结果">{b.expect}</Fact>
    {b.reportedBuild && <Fact label="报告构建">{b.reportedBuild}</Fact>}{b.reportEvidence && <Fact label="报告依据">{b.reportEvidence}</Fact>}
    {rights.delegated && <Fact label="复测接管人">{run?.takenBy}</Fact>}
    {locked && <Alert tone="warning" title="执行权尚未交回">请先核对外部运行与接管状态，再处理缺陷。</Alert>}
    {run && <Fact label="外部执行"><Link arrow onClick={()=>navigate('agents',run.id)}>{run.agent} · {run.state}</Link><small>{run.progress || run.reason}</small></Fact>}
    {b.rounds?.map(r=><section key={r.round} className="ref"><div className="row wrap">第 {r.round} 轮 · {r.by} · {dateTime(r.time)}<Status state={r.pass==null?'待复测':r.pass?'已通过':'复测驳回'}/></div>
      <p>{r.fix}</p>{(r.code || r.build) && <small>提交 {r.code || '—'} · 构建 {r.build || '—'}</small>}
      {r.evidence && r.evidence!==r.fix && <Fact label="自测依据">{r.evidence}</Fact>}{r.verdict && <><small>{r.tester} · {dateTime(r.testedAt)}</small><p>{r.verdict}</p></>}
    </section>)}
    {!last && b.fix && <Fact label="修复记录">{b.fix}</Fact>}{!last && b.verdict && <Fact label="复测记录">{b.verdict}</Fact>}
    {b.state==='待复测' && !locked && !rights.delegated && !rights.retest && <small>由修复人之外的测试成员、报告人或有权验证的执行端复测。</small>}
    {rights.retest && !last?.evidence && <small>当前轮次缺少修复证据，暂不能复测。</small>}
    {b.logs?.filter(x=>x.reason).map((x,i)=><Fact key={i} label={x.to}>{x.reason}<small>{x.by} · {dateTime(x.time)}</small></Fact>)}
    {rights.fix && <><Textarea name="fix" label="修复说明" rows={4} required placeholder="填写变更和自测步骤及结果"/>
      <div className="pair"><Input label="修复提交" name="code"/><Input label="构建标识" name="build"/></div><Input name="evidence" label="验证依据" placeholder="留空使用修复说明"/></>}
  </Modal>
}
