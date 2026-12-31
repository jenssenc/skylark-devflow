import {Section} from './Section'
import {Alert} from '../ui'
import {useWork} from './context'
import {Btn,Fact,Link,Reference,Sheet,useFields} from './controls'
import {canDevelop,canPlan,closed,lines,overlaps,selectItem,stamp,type Requirement,type Task} from './model'
import {expired,localDeadline,scopeConflicts,scopeLabels} from './scopes'
import {executionHeld} from './relations'
import {useExpiry} from './expiry'
import {iso,useRevision} from './revision'

type Fields=ReturnType<typeof useFields>
export function scopeDraft(t:Task){
  return {worktree:t.worktree||'',resources:t.resources?.join('\n')||'',resourceUntil:expired(t)?'':localDeadline(t.resourceUntil)}
}
export function scopeInput(v:Fields['values'],t?:Task){
  if(v.worktree?.trim()&&!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(v.worktree.trim()))throw Error('工作树请使用项目别名，不要填写本机路径')
  const until=v.resourceUntil&&v.resourceUntil===localDeadline(t?.resourceUntil)?t?.resourceUntil:iso(v.resourceUntil)
  return {worktree:v.worktree?.trim()||'',resources:lines(v.resources),resourceUntil:until||''}
}
export function ScopeFields({fields:{field},simple=false}:{fields:Fields,simple?:boolean}){
  return <>{!simple&&field('worktree','工作树别名','使用项目内的别名，不填本机路径')}
    {field('resources','工作范围','每行一项，如 规则/导出权限、表/字段、接口/导出、组件/列表','area')}
    {!simple&&field('resourceUntil','预计占用截止（北京时间）','','datetime-local')}</>
}
function useScopeTime(){
  const {data}=useWork()
  return useExpiry(data.requirements.flatMap(r=>r.tasks.map(t=>t.resourceUntil)))
}
export function ProposedScope({values:v,task}:{values:Fields['values'],task?:Task}){
  const {data}=useWork()
  const now=useScopeTime()
  const rows=overlaps(data.requirements,task?.id||'',lines(v.resources),v.worktree,now)
  return rows.length?<Alert title="存在相同工作范围，请先与负责人核对" tone="warning">
    {rows.map(c=><p key={c.task.id}>{c.task.id} · {c.task.owner} · {c.common.join('、')}</p>)}
    <small>重叠只作提示，不改变前置关系。</small>
  </Alert>:null
}
export type ScopeAction={kind:'update'|'release'}|{kind:'negotiate',peer:Task}
function manages(r:Requirement,t:Task,user:ReturnType<typeof useWork>['user']){
  return !closed(r)&&t.state!=='已完成'&&(canPlan(user,r)||canDevelop(user)&&t.owner===user.name)
}
export function ScopeActions({req,task,edit}:{req:Requirement,task:Task,edit:(action:ScopeAction)=>void}) {
  const {user,data}=useWork()
  if(!manages(req,task,user)||executionHeld(data.runs.findLast(x=>x.workId===task.id),user.name))return null
  return <><Btn size="sm" onClick={()=>edit({kind:'update'})}>更新工作范围</Btn>
    {!!scopeLabels(task).length&&<Btn size="sm" onClick={()=>edit({kind:'release'})}>释放占用</Btn>}</>
}
export function ScopeSummary({req,task:t,edit}:{req:Requirement,task:Task,edit?:(action:ScopeAction)=>void}) {
  const {user,data,open}=useWork()
  const now=useScopeTime()
  const labels=scopeLabels(t)
  const history=t.resourceHistory??[]
  const conflicts=scopeConflicts(data.requirements,t,now)
  const active=conflicts.filter(c=>c.agreement?.state!=='已解除')
  const resolved=conflicts.filter(c=>c.agreement?.state==='已解除')
  const involved=manages(req,t,user)
  const ended=t.state==='已完成'||closed(req)
  function row({task:peer,common,agreement}:typeof conflicts[number]) {
    const parent=selectItem(data.requirements,peer.id).req!
    const allowed=edit&&(involved||manages(parent,peer,user))
    return <div key={peer.id} className="work-overlap">
      <div className="row wrap"><Link onClick={()=>open({kind:'task',req:parent,task:peer})}>{peer.id} · {peer.title}</Link>
        <span>{agreement?.state||'范围重叠'}</span></div>
      <small>{t.owner} 与 {peer.owner} · {common.join('、')}{peer.resourceUntil&&' · 至 '+stamp(peer.resourceUntil,true)}</small>
      {agreement&&<small>{agreement.by} · {agreement.reason}</small>}
      {allowed&&<Link onClick={()=>edit({kind:'negotiate',peer})}>{agreement?.state==='已解除'?'重新协商':'协商范围'} · {peer.id}</Link>}
    </div>
  }
  return <>
    {(labels.length>0||!!history.length)&&<Fact label="工作范围">{labels.join('、')||'已释放'}
      {!!labels.length&&<small>{ended?'任务已结束，不再占用':expired(t,now)?'占用已到期':!t.owner?'待领取后占用':t.resourceUntil?'预计占用至':'未设占用截止'} {!ended&&stampIf(t.resourceUntil)}</small>}
    </Fact>}
    {active.length>0&&<Alert title="工作范围重叠" tone="warning">{active.map(row)}<small>双方可约定先后顺序、共定接口或确认互不影响。</small></Alert>}
    {resolved.length>0&&<Section title={<>已解除的重叠 · {resolved.length}</>}>{resolved.map(row)}</Section>}
    {!edit&&<ScopeHistory task={t}/>}
  </>
}
export function ScopeHistory({task:t}:{task:Task}) {
  const history=t.resourceHistory??[],records=t.negotiations??[]
  return records.length||history.length?<Section title="占用与协商记录">
      {records.toReversed().map(a=><div className="work-overlap" key={a.id}>
        <b>{a.state} · {a.left.id} {a.left.owner} ↔ {a.right.id} {a.right.owner}</b>
        <small>{a.common.join('、')} · {a.by} · {stamp(a.time,true)}</small><span>{a.reason}</span>
      </div>)}
      {history.toReversed().map((h,i)=><div className="work-overlap" key={i}>
        <b>{h.reason} · {h.by} · {stamp(h.time,true)}</b>
        <small>{h.owner||'未指派'} · {scopeLabels(h).join('、')||'已释放'} {stampIf(h.resourceUntil)}</small>
      </div>)}
    </Section>:null
}
const stampIf=(s?:string)=>s?stamp(s,true):''

export function ScopeEditor({action,task,back}:{action:ScopeAction,task:Task,back:()=>void}) {
  const {user,data,act,close,notify}=useWork()
  const current=selectItem(data.requirements,task.id)
  const rev=useRevision(task,current.task)
  const peer=action.kind==='negotiate'?action.peer:undefined
  const other=selectItem(data.requirements,peer?.id||'')
  const second=useRevision(peer||task,peer?other.task:current.task)
  const now=useScopeTime()
  const t=rev.base, release=action.kind==='release'
  const match=peer&&scopeConflicts(data.requirements,t,now).find(row=>row.task.id===peer.id)
  const held=executionHeld(data.runs.findLast(x=>x.workId===t.id),user.name)
  const canEdit=!!(current.req&&manages(current.req,t,user)&&(peer||!held)||peer&&other.req&&manages(other.req,second.base,user))
  const fields=useFields({...scopeDraft(task),state:'协商中'})
  const {field,values:v,choice}=fields
  const title=peer?'协商工作范围':release?'释放占用':'更新工作范围'
  const changed=rev.changed||!!peer&&(second.changed||!match)
  async function submit(){
    if(peer){
      await act('task.negotiate',{...rev.ref,peer:peer.id,peerRevision:second.ref.revision,state:v.state,reason:v.reason})
    }else {
      const draft=scopeInput(v,task)
      // Send only changed fields so that a concurrent edit, once reviewed,
      // cannot be lost through resubmission of an untouched default.
      const changes=Object.fromEntries(Object.entries(draft).filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(task[key]??(key==='resources'?[]:''))))
      if(!release&&!Object.keys(changes).length)throw Error('工作范围没有变化')
      await act('task.resources',{...rev.ref,...(release?{worktree:'',resources:[],resourceUntil:''}:changes),reason:v.reason})
    }
    close();notify(task.id+' · '+(peer?v.state:release?'占用已释放':'工作范围已更新'))
  }
  return <Sheet title={title} close={back} label={peer?'保存协商':release?'确认释放':'保存范围'} danger={release} disabled={changed||!canEdit} submit={submit}>
    <Reference item={t}/>{rev.notice}
    {peer?<><Fact label="协商双方">{t.id} · {t.owner}　与　{second.base.id} · {second.base.owner}</Fact>
      {second.notice}
      {match?<Fact label="重叠依据">{match.common.join('、')}<small>{match.agreement?.reason}</small></Fact>:<Alert tone="warning" title="当前占用已变化或到期，请重新核对"/>}
      {choice('state','协商结论',['协商中','已解除'])}
      {field('reason','协商说明','约定接口、处理顺序或解除依据','area',true)}
      <small>协商结论同时保留在两个任务。范围或负责人变化后将重新核对重叠。</small>
    </>:<>
      {release?<Alert title="释放以下工作范围" tone="warning">{scopeLabels(t).join('、')}。保留历史和当前任务归属。</Alert>:<><ScopeFields fields={fields}/><ProposedScope values={v} task={t}/></>}
      {field('reason',release?'释放原因':'变更原因','记录这次调整的原因','area',true)}
    </>}
    {!canEdit&&<Alert title="当前归属或状态不允许此操作" tone="warning"/>}
    <Btn size="sm" onClick={back}>返回任务</Btn>
  </Sheet>
}
