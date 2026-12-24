import {useLayoutEffect,useRef,useState} from 'react'
import {Alert,Checkbox} from '../ui'
import {Checks,Fact,Link,Reference,Sheet,Status,useFields} from './controls'
import {useWork} from './context'
import {decisionImpact} from './relations'
import {DecisionReceipts} from './DecisionReceipts'
import {useExpiry} from './expiry'
import {canDecide,canDiscussRequirement,closed,decisionAssignedTo,decisionContext,isPM,lines,needsTransfer,permits,stamp,type Entity,type Requirement,type Task} from './model'
import {iso,useRevision} from './revision'

export function Decision({r,task,previous}:{r:Requirement,task?:Task,previous?:Entity}) {
  const {user,data,act,close,notify}=useWork()
  const rev=useRevision(r,data.requirements.find(x=>x.id===r.id),false,true)
  const {values:v,field}=useFields({title:previous?.title||'',options:previous?.options?.join('\n')||''})
  const choices=rev.base.tasks.filter(t=>t.state!=='已完成'&&(canDiscussRequirement(user,rev.base)||t.owner===user.name))
  const [ids,setIds]=useState<string[]>(task?[task.id]:choices.filter(t=>previous?.tasks?.includes(t.id)).map(t=>t.id))
  const [whole,setWhole]=useState(!!previous&&!previous.tasks?.length&&!previous.informational)
  const informational=!ids.length&&!whole
  async function submit(){
    if(lines(v.options).length===1)throw Error('可留空直接提问，提供备选时请填写至少两个不同方案')
    await act('decision.create',{req:r.id,revision:rev.base.revision,title:v.title,tasks:ids,informational,options:lines(v.options),reason:v.reason,against:v.against,evidence:v.evidence,dueAt:iso(v.dueAt),supersedes:previous?.id})
    close();notify('已提交产品决策请求')
  }
  return <Sheet title={previous?'重新提请决策':'请求决策'} close={close} label="提交决策请求" submit={submit} disabled={rev.changed||(informational&&(!canDiscussRequirement(user,r)||!!previous))}>
    {rev.notice}<Reference item={rev.base}/>{previous&&<Fact label="原决定">{previous.id} · {previous.answer}</Fact>}
    {field('title','需要决定什么','描述需要裁决的产品问题','text',true)}
    <details className="work-more"><summary>{whole?'整条需求等待答复':ids.length?'仅 '+ids.join('、')+' 等待答复':'不暂停开发 · 验收前需答复'} · 调整范围</summary>
      <div className="fields">
        {canDiscussRequirement(user,r)&&<Checkbox label="整条需求等待答复" checked={whole} onCheckedChange={v=>{setWhole(v===true);setIds([])}}/>}
        {!whole&&<Checks label="等待此决定的任务" items={choices.map(t=>({id:t.id,label:t.id+' · '+t.title}))} value={ids} onChange={setIds}/>}
      </div>
    </details>
    {informational&&(!canDiscussRequirement(user,r)||previous)&&<small>请选择需要等待的范围。</small>}
    <details className="work-more" open={previous?true:undefined}><summary>备选方案、依据与期限</summary><div className="fields">
    {field('options','备选方案','可留空直接提问，或每行一个方案','area')}
    {field('reason','背景与目标')}{field('against','反对意见')}{field('evidence','依据与证据版本')}{field('dueAt','最晚答复时间（北京时间）','','datetime-local')}</div></details>
  </Sheet>
}
export function Resolve({r,decision}:{r:Requirement,decision:Entity}) {
  const {user,data,act,close,notify,open,show,can,execution}=useWork()
  const members=data.members.filter(m=>!m.example&&!m.disabled)
  const live=data.requirements.find(x=>x.id===r.id)??r
  const rev=useRevision(decision,data.decisions.find(d=>d.id===decision.id))
  const [selected,setSelected]=useState<string[]>([])
  const [action,setAction]=useState('')
  const actionBar=useRef<HTMLDivElement>(null)
  const actionForm=useRef<HTMLElement>(null)
  const previousAction=useRef('')
  // The action and its form replace each other inside the same dialog.
  useLayoutEffect(()=>{
    if(action)actionForm.current?.querySelector<HTMLElement>('[role="combobox"],input:not([type="hidden"]),textarea')?.focus()
    else if(previousAction.current)actionBar.current?.querySelector<HTMLButtonElement>('button[value="'+previousAction.current+'"]')?.focus()
    previousAction.current=action
  },[action])
  const now=useExpiry([decision.revisitAt,rev.base.revisitAt])
  const allowed=(row:Entity)=>decisionAssignedTo(row,user)
  const paused=(row:Entity)=>!!row.supplement||Date.parse(row.revisitAt)>now
  const [related]=useState(()=>data.decisions.filter(o=>o.id!==decision.id&&o.state==='待决策'&&!o.supersedes&&
    allowed(o)&&!paused(o)&&!decision.supersedes&&o.title===decision.title&&o.options.length===decision.options.length&&o.options.every((s:string)=>decision.options.includes(s))))
  const [result,setResult]=useState<Entity>()
  const d=result||rev.base, solved=d.state==='已解决'
  const {field,values:v,choice}=useFields()
  const group=related.filter(o=>selected.includes(o.id))
  const stale=group.some(o=>data.decisions.find(item=>item.id===o.id)?.revision!==o.revision)
  const affected=decisionImpact(data.requirements,data.bugs,[d,...group],decisionContext(data,now,execution.latest))
  const blocked=affected.filter(t=>t.reasons.length).length
  async function submit(){
    if(action){
      await act('decision.manage',{...rev.ref,action,reason:v['reason'+action],
        person:['转交','请补证'].includes(action)?v['person'+action]:undefined,
        revisitAt:['请补证','推迟'].includes(action)?iso(v['when'+action]):undefined})
      close();notify('已保存 · '+action);return
    }
    if(!v.answer?.trim())throw Error(d.options.length?'请选择一个方案':'请填写答复')
    const answer={answer:v.answer,reason:v.reason,evidence:v.resolutionEvidence,review:v.review}
    if(selected.length){
      const decisions=[rev.ref,...group.map(o=>({id:o.id,revision:o.revision}))]
      const reply=await act('decision.resolveGroup',{decisions,...answer})
      setResult({...reply.decisions[0],ready:reply.ready,blocked:reply.blocked});notify('已答复 '+decisions.length+' 条请求')
      return
    }
    const reply=await act('decision.resolve',{...rev.ref,...answer})
    setResult(reply);notify('已保存决定')
  }
  const manage=allowed(d)&&!solved&&!closed(live)
  const resolve=manage&&!paused(d)
  const supply=can('discuss')&&d.supplement?.actorId===user.id&&!closed(live)
  const replace=!manage&&canDecide(user)&&!closed(live)&&needsTransfer(d,members)
  const actions=[...(replace||manage?['转交']:[]),...(supply?['提交补证']:[]),
    ...(manage?[...(paused(d)?['恢复裁决']:['请补证','推迟']),d.pinned?'取消置顶':'置顶']:[])]
  const recipients=members.filter(m=>m.kind==='human'&&(action==='请补证'?permits(m,'discuss'):canDecide(m)&&m.id!==d.assignedId))
  const actionValid=actions.includes(action)&&!!v['reason'+action]?.trim()&&
    (!['转交','请补证'].includes(action)||recipients.some(m=>m.name===v['person'+action]))
  return <Sheet title={resolve?'等待我决策':'产品决策'} close={close} submit={resolve||action?submit:close} label={action?'确认'+action:resolve?(selected.length?'一并答复 '+(selected.length+1)+' 条':'确认答复'):'完成'} disabled={action?rev.changed||!actionValid:resolve&&(rev.changed||stale||group.length>=50)}
    other={isPM(user)&&can('discuss')&&solved&&!d.supersededBy&&!closed(live)&&<Link onClick={()=>open({kind:'decision',req:live,decision:d})}>重新提请决策</Link>}>
    {!solved&&rev.notice}<Reference item={{id:d.id,title:d.title}}><Status s={d.state}/></Reference>
    <Fact label="所属需求"><Link onClick={()=>show(live)}>{r.id} · {live.title}</Link></Fact>
    <Fact label="发起人">{d.by} · {stamp(d.time,true)}</Fact>
    {(d.reason||live.desc)&&<Fact label="目标与背景">{d.reason||live.desc}</Fact>}
    {d.against&&<Fact label="反对意见">{d.against}</Fact>}
    {d.evidence&&<Fact label="决策依据">{d.evidence}</Fact>}
    {d.dueAt&&<Fact label="截止时间">{stamp(d.dueAt,true)}</Fact>}
    {d.assignedName&&<Fact label="指定裁决人">{d.assignedName}</Fact>}
    {d.supplement&&<Fact label="等待补证">{d.supplement.name} · {d.supplement.reason}</Fact>}
    {d.revisitAt&&<Fact label="复看时间">{stamp(d.revisitAt,true)}{Date.parse(d.revisitAt)<=now?' · 已到期':''}</Fact>}
    {d.followups?.map((item:any)=><Fact label={item.action} key={item.revision}>{item.by} · {stamp(item.time,true)} {item.person} {item.reason}</Fact>)}
    {d.supersedes&&<Fact label="原决定">{d.supersedes}</Fact>}{d.supersededBy&&<Alert tone="warning" title={'已被 '+d.supersededBy+' 替代'}/>}
    {d.options.length>0&&<Fact label="备选方案"><div className="noteText">{d.options.join('\n')}</div></Fact>}
    {solved?<>
      {d.grouped&&<Fact label="共同裁决">{d.grouped.join('、')}</Fact>}
      <Fact label="最终答复">{d.answer} · {d.resolvedBy} · {stamp(d.resolvedAt,true)}</Fact><Fact label="理由">{d.rationale||'未填写'}</Fact>
      <Fact label="证据与复看">{[d.resolutionEvidence,d.review].filter(Boolean).join(' · ')||'未填写'}</Fact>
      <Fact label="可继续">{d.ready?.join('、')||'无'}</Fact><Fact label="仍受阻">{d.blocked?.join('、')||'无'}</Fact>
      <DecisionReceipts decision={d}/>
    </>:<>
      <h3>{d.informational?'未暂停开发 · 验收前需答复':'影响范围 · '+affected.length+' 项'}</h3>
      {!!affected.length&&<small>预计可继续 {affected.length-blocked} 项，仍受阻 {blocked} 项。</small>}
      {affected.map(({req,task:t,reasons})=><Fact label={t.id} key={t.id}>{req.id!==d.req&&req.id+' · '}{t.title}<small>{reasons.length?'仍需处理 '+reasons.join('、'):'答复后预计可继续'}</small></Fact>)}
      {replace&&<Alert title="原裁决人已无法处理" tone="warning">请先明确转交给有裁决权限的产品负责人。</Alert>}
      {!action&&<div className="row wrap" ref={actionBar}>
        {actions.map(key=><button type="button" className="link" key={key} value={key} onClick={()=>setAction(key)}>{key}</button>)}
      </div>}
      {action&&<section className="fields ref" ref={actionForm}><div className="row"><b>{action}</b><span className="grow"/><Link onClick={()=>setAction('')}>返回决定</Link></div>
        {['转交','请补证'].includes(action)&&choice('person'+action,action==='转交'?'转交给':'补证责任人',recipients.map(m=>m.name))}
        {['请补证','推迟'].includes(action)&&field('when'+action,'复看时间（北京时间）','','datetime-local',true)}
        {field('reason'+action,action==='请补证'?'待核实的问题':action==='提交补证'?'补充证据':'处理理由','','area',true)}
        <small>仅处理这一条请求。{d.informational?'开发可继续。':'等待期间，关联任务仍保留阻塞。'}</small></section>}
      {resolve&&!action&&<><Checks label="一并答复相同问题" value={selected} onChange={setSelected} items={related.map(o=>({id:o.id,label:[o.id,o.req,data.requirements.find(i=>i.id===o.req)?.title,o.by].join(' · ')}))}/>
        {group.length>=50&&<Alert tone="warning" title="一次最多答复 50 条请求"/>}
        {group.map(o=><Fact key={o.id} label={o.id}>
          <p>{o.reason||'未提供背景'}</p><small>{[o.against,o.evidence,o.informational?'未暂停开发':(o.tasks||[]).join('、')||'整条需求'].filter(Boolean).join(' · ')}</small>
          {data.decisions.find(x=>x.id===o.id)?.revision!==o.revision&&<Alert title="请求已变化，请取消勾选或重新打开核对" tone="warning"/>}
        </Fact>)}
        {d.options.length?choice('answer','选择方案',d.options):field('answer','直接答复','写下结论','area',true)}
        {field('reason','裁决理由',group.length?'说明共同裁决理由':'可选','text',!!group.length)}
        <details className="work-more"><summary>证据与复看条件</summary><div className="fields">{field('resolutionEvidence','证据版本')}{field('review','复看条件')}</div></details></>}
    </>}
  </Sheet>
}
