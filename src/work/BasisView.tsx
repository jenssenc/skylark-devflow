import {Section} from './Section'
import {useState} from 'react'
import {Alert,Input,Select} from '../ui'
import {Checks,Fact,Reference,Sheet,useFields} from './controls'
import {useWork} from './context'
import {basisImpact,basisKinds,basisRows,kinds,overrideKey,withFallback,type Basis,type BasisChange,type Kind,type Proof} from './coverage'
import {stamp,type Task,type Requirement} from './model'
import {executionHeld,relations,reviewCriteria} from './relations'
import {useRevision} from './revision'

export function BasisFields({fields,terms,id}:{fields:ReturnType<typeof useFields>,terms:string[],id:string}) {
  const {field}=fields
  return <Section id={id} title="按条款记录交付依据"><div className="fields">
    <div className="pair">{field('api','接口版本','如 export-v2')}{field('schema','数据结构版本','如 fields-v2')}</div>
    {field('extraCriteria','补充验收条款','每行一条，交付时一并核验','area')}
    <small>默认使用共同的接口版本、数据结构版本和测试环境。仅需为有差异的条款填写下列内容。</small>
    {withFallback(terms).map(term=><Section key={term} className="work-basis-line" title={term}>
      <div className="df-triple">{basisKinds.map(kind=>{
        const key=overrideKey(kind,term)
        return <Input key={key} label={kinds[kind]} aria-label={kinds[kind]+' · '+term} value={fields.values[key]??''}
          placeholder={fields.values[kind]||'沿用共同依据'} onChange={e=>fields.set(key,e.target.value)}/>
      })}</div>
    </Section>)}
  </div></Section>
}
export function BasisLine({row}:{row:Basis}){
  return <div className="work-basis-line"><b>{row.criterion}</b>
    <small>提交 {row.code} · 构建 {row.build}</small>
    <small>{basisKinds.map(kind=>kinds[kind]+' '+(row[kind]||'未记录')).join(' · ')}</small>
  </div>
}
export function BasisList({rows,title='条款依据'}:{rows?:Basis[],title?:string}){
  return rows?.length?<Section className="work-basis" title={<>{title} · {rows.length}</>}>
    {rows.map(b=><BasisLine row={b} key={b.criterion}/>)}</Section>:null
}
export function BasisHistory({round:d}:{round:Proof}){
  return <><BasisList rows={d.basis} title="本轮条款依据"/>
    {d.changes?.map((c:BasisChange,i:number)=><div key={i} className="work-basis-line">
      <b>{c.state} · {kinds[c.kind]} {c.from||'原标识不明'} → {c.to}</b>
      <small>{c.by} · {stamp(c.time,true)} · {c.reason}</small>
      <small>{c.criteria?.length?'已定位 '+c.criteria.join('、'):'待确认影响范围'}</small>
      <BasisList title="变更前依据" rows={c.before}/><BasisList title="处理后依据" rows={c.after}/>
    </div>)}
  </>
}
export function ImpactAlert({change}:{change:BasisChange}){
  return <Alert title="交付依据变化，待人工复核" tone="warning">
    {kinds[change.kind]} {change.from||'原标识不明'} → {change.to} · {change.reason}
    <small>由 {change.by} 提报。先确认受影响条款，再独立验证。</small>
  </Alert>
}
export function BasisDialog({req,task,back}:{req:Requirement,task:Task,back:()=>void}){
  const {user,act,data,close,notify}=useWork()
  const live=req.tasks.find(t=>t.id===task.id)
  const rev=useRevision(task,live)
  const t=rev.base
  const pending=task.pendingImpact as BasisChange|undefined
  const d=t.rounds!.at(-1)!
  const [type,setType]=useState<Kind>('api')
  const [selected,setSelected]=useState<string[]>([])
  const {field,values:v}=useFields()
  const terms=reviewCriteria(req,t)
  const rows=basisRows(d,terms)
  const kind=pending?.kind??type
  const previous=[...new Set(rows.map(b=>b[kind]).filter(Boolean))]
  const [choice,setChoice]=useState<string>()
  const from=pending?.from??(choice===undefined?previous[0]||'':choice)
  const impact=basisImpact(rows,kind,from)
  const automatic=pending?impact.hit:[]
  const manual=selected.filter(term=>terms.includes(term)&&!automatic.includes(term))
  const chosen=[...automatic,...manual]
  const graph=relations(req.tasks,t.id)
  const run=data.runs.findLast(r=>r.workId===t.id)
  const locked=t.state!=='已完成'&&executionHeld(run,user.name)
  const stale=task.rounds?.at(-1)?.round!==d.round||task.build!==t.build||t.state!==task.state||
    JSON.stringify(t.pendingImpact)!==JSON.stringify(task.pendingImpact)||(!pending&&!!from&&!previous.includes(from))
  async function submit(){
    const common={...rev.ref,round:d.round,build:d.build,code:d.code,reason:v.reason}
    const saved=await (pending?act('task.reviewImpact',{...common,criteria:chosen}):act('task.changeBasis',{...common,kind,from,to:v.to}))
    close();notify(t.id+' · '+(saved.pendingImpact?'待人工复核':'需复验 '+saved.needsReview.length+' 条'))
  }
  return <Sheet title={pending?'人工复核影响':'记录依据变更'} close={back} label={pending?'确认复验范围':'提交变更'} submit={submit}
    disabled={rev.changed||locked||stale||!!pending&&!chosen.length}>
    {rev.notice}<Reference item={t}/><Fact label="当前交付">第 {d.round} 轮 · {d.build} · {d.code}</Fact>
    {(stale||locked)&&<Alert tone="warning" title="交付、执行权或复核内容已变化，请重新打开任务"/>}
    {pending?<><ImpactAlert change={pending}/>
      {!!automatic.length&&<Fact label="已确定复验">{automatic.join('、')}</Fact>}
      <Checks label="受影响条款" value={manual} onChange={setSelected} items={terms.filter(term=>!automatic.includes(term)).map(id=>({id,label:id}))}/>
    </>:<>
      <Select label="变更类型" value={kind} options={basisKinds.map(value=>({value,label:kinds[value]}))} onValueChange={v=>{if(v){setType(v as Kind);setChoice(undefined)}}}/>
      <div className="pair"><Select label="原标识" value={from?'='+from:'*'} options={[...previous.map(label=>({value:'='+label,label})),{value:'*',label:'影响不明，人工复核'}]} onValueChange={v=>{if(v)setChoice(v.slice(1))}}/>
        {field('to','新标识','变更后的版本或环境','text',true)}</div>
      {!!impact.hit.length&&<Fact label="命中条款">{impact.hit.join('、')}</Fact>}
      {impact.uncertain&&<Alert tone="warning" title="尚不能确定全部影响">提交后须人工复核影响范围，核对完成前不可验证通过。</Alert>}
    </>}
    <BasisList title="核对当前依据" rows={rows}/>
    {field('reason',pending?'复核结论':'变化原因',pending?'说明如何确定影响范围':'说明变化及影响','area',true)}
    <small>原验证记录会保留。{!pending&&req.acceptance&&'本次变更将撤回产品验收。'}{!pending&&!!graph.recheck.length&&'关联任务也需复验 '+graph.recheck.map(item=>item.id).join('、')}</small>
  </Sheet>
}
