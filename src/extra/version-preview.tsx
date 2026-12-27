import {Section,SectionLinks} from '../work/Section'
import {useId,useLayoutEffect,useRef,useState} from 'react'
import {Alert, Input, Textarea} from '../ui'
import {useDevflow} from '../client'
import {Choice, Fact, Modal, ReqLink, Tick, type Dismiss} from './common'
import {dateTime} from './model'
import type {GateResult,Version} from './release-model'

type Evidence={flags?:string;migration?:string;rollbackEvidence?:string}
type Build=Evidence & {id:string;version:string;build:string;requirements:string[]}
type Comparison={key:string;label:string;before:string;after:string;detail?:string}
type Simulation={
  before:GateResult;after:GateResult;executors:string[];dependencies:{task:string;dependsOn:string}[];unknown:string[]
  actual:Build[];rollback?:Build & {removed:string[];restored:string[]};comparison?:Comparison[]
  capacity?:{before:number;after:number;assignments:{name:string;task:string;req:string;action:string}[];
    excluded:{name:string;reason:string}[];blocked:{task:string;reason:string}[]}
}
export function ReleaseEvidence({row}:{row:Evidence}) {
  return <><Fact label="开关状态">{row.flags || '未知'}</Fact>
    <Fact label="迁移依据">{row.migration || '未知'}</Fact>
    <Fact label="回退依据">{row.rollbackEvidence || '未知'}</Fact></>
}
function Compare({rows}:{rows:Comparison[]}) {
  return <div className="ex-compare">
    <div className="pair"><b>原计划</b><b>预演结果</b></div>
    {rows.map(r=><div className="ex-record" key={r.key}><b>{r.label}</b><div className="pair"><span>{r.before || '未知'}</span><span>{r.after || '未知'}</span></div>
      {r.detail && <small>{r.detail}</small>}</div>)}
  </div>
}
function ComparisonResult({result:r}:{result:Simulation}) {
  const {capacity:c,rollback}=r
  const checks=r.before.checks.map(b=>({key:b.key,label:b.label,before:b.detail,after:r.after.checks.find(a=>a.key===b.key)?.detail || '未知'}))
  const preview=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    preview.current?.focus({preventScroll:true})
    preview.current?.scrollIntoView({block:'start'})
  },[r])
  return <section ref={preview} tabIndex={-1} className="fields" aria-label="预演结果">
    <div className="row wrap" role="status"><b>计划 {r.before.requirements.length} 条 → 预演 {r.after.requirements.length} 条</b></div>
    {c && <section className="ref">
      <strong>并行任务 {c.before} → {c.after}</strong>
      {c.assignments.map(a=><Fact label={a.name} key={a.task+a.name}>{a.action} · <ReqLink id={a.req} task={a.task}/></Fact>)}
      {!!r.executors.length && !c.assignments.length && <small>本次没有新增可分配的任务。</small>}
      {c.excluded.map(row=><Fact key={row.name} label={row.name}>{row.reason}</Fact>)}
      {!!c.blocked.length && <Section title={<>暂不能安排 · {c.blocked.length} 项</>}>
        {c.blocked.map(row=><Fact key={row.task} label={row.task}>{row.reason}</Fact>)}</Section>}
      <small>仅试算工作分配，不代表已领取或可提前交付。</small>
    </section>}
    {r.comparison?.length?<Compare rows={r.comparison}/>:<Compare rows={checks}/>}
    {!!r.comparison?.length && <Section title={<>对照发布检查 · {checks.length} 项</>}><Compare rows={checks}/></Section>}
    {!!r.dependencies.length && <Fact label="任务依赖">{r.dependencies.map(d=>d.task+' 依赖 '+d.dependsOn).join('、')}</Fact>}
    {r.actual.length?r.actual.map(b=><Section key={b.id} title={<>实际构建 · {b.build}</>}><Fact label="登记范围">{b.requirements.join('、') || '未记录'}</Fact><ReleaseEvidence row={b}/></Section>):<Fact label="实际构建">未登记</Fact>}
    {rollback && <section className="ref"><b>回退到 {rollback.version} · {rollback.build}</b>
      <Fact label="移除需求">{rollback.removed.join('、') || '无'}</Fact><Fact label="恢复需求">{rollback.restored.join('、') || '无'}</Fact>
      <ReleaseEvidence row={rollback}/><small>以上为目标构建的登记依据，回退前仍需复核兼容性。</small></section>}
    {!!r.unknown.length && <Fact label="未知">{r.unknown.join('、')}</Fact>}
  </section>
}
export function Preview({version,close}:Dismiss & {version:Version}) {
  const {act,data}=useDevflow()
  const [result,set]=useState<Simulation>()
  const clear=()=>set(undefined)
  const scope=data.requirements.filter(r=>r.version===version.name)
  const scopeId=useId(),peopleId=useId(),rollbackId=useId()
  return <Modal title="版本预演" close={close} submit={result?'重新预演':'预演影响'} onSubmit={async (f,_,form)=>{
    const defer=form.getAll('defer'),replace=form.getAll('replace')
    if (defer.some(id=>replace.includes(id))) throw new Error('同一需求不能同时延期和替换')
    clear()
    set(await act('version.preview',{id:version.id,defer,replace,addExecutors:form.getAll('executors'),rollback:f.rollback,
      flags:f.flags,migration:f.migration,rollbackEvidence:f.rollbackEvidence}))
  }}>
    <Alert title={version.name+' · 只读预演'}>按当前项目记录试算。不会修改排期、执行人或发布登记。</Alert>
    {scope.length>3&&<SectionLinks items={[[scopeId,'延期与替换'],[peopleId,'增加执行者'],[rollbackId,'迁移与回退']]}/>}
    <div className="fields" onChange={clear}>
      {!!scope.length && <Section id={scopeId} title={<>延期或替换方案 · {scope.length} 条需求</>}>
        {scope.map(r=><div className="ex-record ex-preview-item" key={r.id} role="group" aria-label={r.id+' · '+r.title}><b>{r.id} · {r.title}</b><div className="row wrap"><Tick name="defer" label="延期" value={r.id} onChange={clear}/><Tick name="replace" label="替换方案" value={r.id} onChange={clear}/></div></div>)}
      </Section>}
      <Section id={peopleId} title="增加执行者"><div className="pair">{data.members.map(m=><Tick key={m.id} name="executors" label={m.name} value={m.name} onChange={clear}/>)}</div></Section>
      <Section id={rollbackId} title="模拟开关、迁移与回退依据">
        <Input name="flags" label="开关状态" maxLength={1000}/>
        <div className="df-columns"><Textarea name="migration" label="迁移依据" rows={2} maxLength={8000}/>
          <Textarea name="rollbackEvidence" label="回退依据" rows={2} maxLength={8000}/></div>
        <small>只用于本次试算。没有可核对的依据时请留空。</small>
      </Section>
      <Choice label="回退目标" name="rollback" empty="不模拟回退" items={data.releases.map(r=>({value:r.id,label:r.version+' · '+r.build+' · '+dateTime(r.time)}))} onChange={clear}/>
    </div>
    {result && <ComparisonResult result={result}/>}
  </Modal>
}
