import {Section} from './Section'
import {useState} from 'react'
import {Alert,Checkbox,Select} from '../ui'
import {useWork} from './context'
import {Fact,RecordLink,Reference,Sheet,useFields} from './controls'
import {canHandoff,canRedirect,canWork,dependencies,stamp,type Entity,type Requirement,type Task} from './model'
import {useExpiry} from './expiry'
import {brief} from './brief'
import {useRevision} from './revision'

function HandoffNote({entry:h}:{entry:Entity}){
  return <div className="work-overlap">
    <b>{h.workId} · {h.by} 交回{h.previousOwner&&h.previousOwner!==h.by?'（原负责人 '+h.previousOwner+'）':''}</b>
    <small>{stamp(h.time,true)} · 任务修订 {h.workRevision} · {h.reason}</small>
    <span className="noteText">{h.summary}</span><span className="noteText">下一步 · {h.next}</span>
    {h.evidence&&<small className="noteText">交接证据 · {h.evidence}</small>}
    {h.risk&&<small className="noteText">风险 · {h.risk}</small>}
  </div>
}
export function HandoffNotes({task}:{task:Task}){
  const {data}=useWork()
  return <HandoffList entries={data.handoffs.filter(h=>h.kind==='task'&&h.workId===task.id&&!h.runId)}/>
}
export function HandoffList({entries}:{entries:Entity[]}){
  if(!entries.length)return null
  // Different tasks can still have independent handoffs. Only move older notes for the same item.
  const latest=new Map<string,Entity>(),older:Entity[]=[]
  for(const h of entries.toReversed()){
    const key=h.kind+'/'+h.workId
    if(latest.has(key))older.push(h)
    else latest.set(key,h)
  }
  const note=(h:Entity)=><HandoffNote key={h.id} entry={h}/>
  return <Section title={<>人工交接 · {entries.length}</>}>
    {Array.from(latest.values(),note)}
    {older.length>0&&<RecordLink title={'往次交接 · '+older.length+' 条'}>{older.map(note)}</RecordLink>}
  </Section>
}
export function RedirectDialog({req,task,back}:{req:Requirement,task:Task,back:()=>void}){
  const {data,members,user,act,close,notify}=useWork()
  const rev=useRevision(task,req.tasks.find(t=>t.id===task.id))
  const [target,setTarget]=useState(task.owner?'pool':'')
  const [checked,confirm]=useState(false)
  const {field,values}=useFields()
  const choices=members.filter(m=>canWork(m)&&m.name!==task.owner)
  const next=choices.find(m=>m.id===target)
  const pool=target==='pool'&&!!task.owner
  const waiting=dependencies(req,task).length>0
  const available=canRedirect(data,user,req,rev.base)&&rev.base.owner===task.owner
  async function submit(){
    const saved=await act('task.reassign',{...rev.ref,owner:pool?'':next?.name,checked,reason:values.reason})
    close();notify(saved.id+(pool?' 已撤回指派，待领取':' 已指派给 '+saved.owner))
  }
  return <Sheet title={task.owner?'撤回或改派':'指派子任务'} close={back} submit={submit}
    disabled={!available||rev.changed||!!task.owner&&!checked||!pool&&!next} label={pool?'撤回指派':task.owner?'确认改派':'确认指派'}>
    {rev.notice}<Reference item={task}/>
    {!available&&<Alert title="任务归属或执行状态已变化，请重新打开" tone="warning"/>}
    <Fact label="原负责人">{task.owner||'未指派'}</Fact>
    <Select label="交给谁" placeholder="选择成员" value={target} onValueChange={setTarget}
      options={[...(task.owner?[{label:'公开待领取',value:'pool'}]:[]),...choices.map(m=>({value:m.id,label:m.name+(m.id===user.id?'（我）':'')}))]}/>
    <small>{waiting?'前置任务完成后才可领取。':pool?'撤回后，项目成员均可领取。':'指派后直接进入对方的「我进行中」。'}保留原任务、依赖和记录。</small>
    {task.owner&&<>{field('reason','交接说明','选填，说明进度或需要保留的工作')}
      <Checkbox label="已核对原负责人的工作和未提交成果" checked={checked} onCheckedChange={v=>confirm(v===true)}/></>}
  </Sheet>
}
export function HandoffDialog({req,task,back}:{req:Requirement,task:Task,back:()=>void}) {
  const {data,user,close,notify,act}=useWork()
  const rev=useRevision(task,req.tasks.find(t=>t.id===task.id))
  const t=rev.base
  const [checked,confirm]=useState(false)
  const grant=data.agents.find(a=>a.name===t.owner)
  const now=useExpiry([grant?.expiresAt])
  const allowed=task.owner===t.owner&&canHandoff(data,user,req,t)
  const wait=[req.hold?.stage,...req.pendingDecisions??[],...t.pendingDecisions??[],t.helper&&'等待 '+t.helper+' 协助',...dependencies(req,t)].filter(Boolean)
  const last=t.rounds?.at(-1)
  const summary=brief(data,req,t)
  const {field,values:v}=useFields({
    summary:[t.id+' · '+t.title,t.state,last&&'最近交付第 '+last.round+' 轮',...summary.lines].filter(Boolean).join(' · ').slice(0,4000),
    next:summary.next.slice(0,4000),
    evidence:[last?.code,last?.build].filter(Boolean).join(' · '),
  })
  async function submit(){
    const next=await act('task.handoff',{...rev.ref,checked,...v})
    close();notify(next.id+' 已交回 · '+next.state)
  }
  return <Sheet title={grant?'解除预指派':'交回共享队列'} label="确认交回" close={back} disabled={rev.changed||!allowed||!checked} submit={submit}>
    {rev.notice}<Reference item={t}/><Fact label="原负责人">{t.owner||'未指派'}</Fact>
    {grant&&allowed&&<Fact label="执行端授权">{grant.revokedAt?'已撤权':Date.parse(grant.expiresAt)<=now?'已过期':'有效'} · 尚未领取，无执行记录</Fact>}
    {!allowed&&<Alert tone="warning" title="当前归属或执行权已变更，请重新核对任务"/>}
    <small>交回后保留原任务、依赖和证据，解除个人工作树占用。后续由合资格成员或受托执行端领取。</small>
    {!!wait.length&&<Alert tone="warning" title="交回后仍需等待">{wait.join('、')}</Alert>}
    {field('reason','交回原因','说明为什么交回','text',true)}
    {field('summary','接续摘要','已完成的工作和未提交的变更','area',true)}
    {field('next','下一步','下一位执行者要继续的工作','text',true)}
    {field('evidence','交接证据','提交标识、测试报告或记录引用')}
    {field('risk','交接风险','待核对的问题')}
    <small>仅填写可在项目内共享的信息，请勿填写凭据。</small>
    <Checkbox label="已核对工作区及未提交成果" checked={checked} onCheckedChange={value=>confirm(value===true)}/>
  </Sheet>
}
