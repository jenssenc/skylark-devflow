import {useState} from 'react'
import {Alert,Checkbox} from '../ui'
import {useWork} from './context'
import {Fact,Reference,Sheet,useFields} from './controls'
import {canHandoff,dependencies,stamp,type Entity,type Requirement,type Task} from './model'
import {useExpiry} from './expiry'
import {brief} from './brief'
import {useRevision} from './revision'

export function HandoffNote({entry:h}:{entry:Entity}){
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
  const entries=data.handoffs.filter(h=>h.kind==='task'&&h.workId===task.id&&!h.runId).reverse()
  if(!entries.length)return null
  return <details className="work-more" open={task.state==='待领取'}><summary>人工交接 · {entries.length}</summary>
    {entries.map(h=><HandoffNote key={h.id} entry={h}/>)}</details>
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
