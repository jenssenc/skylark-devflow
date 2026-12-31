import {permitsDuty} from '../roles'
import {useState} from 'react'
import {command} from '../client'
import {DiscussionMenu,Select,Textarea} from '../ui'
import {Link,Sheet,options} from './controls'
import {useWork} from './context'
import {executionHeld} from './relations'
import {canDiscussRequirement,canDeliverRequirement,canSplit,closed,decisionAssignedTo,ends,onHold,ownsRequirement,ref,scheduled,schedulingVersions,type Entity,type Requirement} from './model'

type Comment=Requirement['comments'][number]
const labels={任务:'转为子任务',决策:'请求决策',缺陷:'提交 Bug',协助:'请求协助',答复:'答复决策',验收条件:'加入验收条件',排期:'调整排期',交付依据:'关联交付依据'}
type Action={kind:keyof typeof labels,rows?:Entity[],optional?:boolean}

// Calculate the permitted targets once per thread. The menu and the dialog
// must agree on which of those targets this particular message can still use.
export function useDiscussionActions(r:Requirement){
  const {data,user,can,helpers}=useWork()
  const actions:Action[]=[]
  if(!can('discuss'))return actions
  const versions=schedulingVersions(data.versions)
  const active=scheduled(r)&&!closed(r)&&versions.includes(r.version),owner=canDiscussRequirement(user,r)
  if(active&&!onHold(r)&&canSplit(user,r)&&!executionHeld(data.runs.findLast(v=>v.workId===r.id),user.name))actions.push({kind:'任务'})
  if(active)actions.push({kind:'决策',optional:owner,rows:r.tasks.filter(t=>t.state!=='已完成'&&(owner||t.owner===user.name))})
  if(can('bug'))actions.push({kind:'缺陷',optional:true,rows:r.tasks})
  if(active&&helpers.length)actions.push({kind:'协助',
    optional:canDeliverRequirement(user,r)&&!executionHeld(data.runs.findLast(v=>v.workId===r.id),user.name),
    rows:r.tasks.filter(t=>t.owner===user.name&&!t.helper&&['进行中','待返工'].includes(t.state))})
  if(active&&can('decide'))actions.push({kind:'答复',rows:data.decisions.filter(d=>d.req===r.id&&d.state==='待决策'&&decisionAssignedTo(d,user))})
  if(can('request')&&r.stage!=='已上线'&&(permitsDuty(user,'request','pm')||(!r.version&&ownsRequirement(user,r)&&r.state==='待评估')))actions.push({kind:'验收条件'})
  if(permitsDuty(user,'plan','pm')&&r.state!=='已否决'&&r.stage!=='已上线'&&versions.some(v=>v!==r.version))actions.push({kind:'排期'})
  actions.push({kind:'交付依据',rows:r.tasks.filter(t=>t.build&&t.rounds?.length&&(t.owner===user.name||permitsDuty(user,'discuss','pm')))})
  return actions.filter(a=>!a.rows||a.optional||a.rows.length)
}

function available(action:Action,r:Requirement,c:Comment):Action|undefined{
  const {kind,rows,optional}=action
  if(kind==='验收条件'&&r.criteria?.includes(c.body))return
  if(!c.links?.length)return action
  if(!rows)return c.links.some(l=>l.kind===kind)?undefined:action
  // Mirrors discussion.convert. Linking the requirement leaves its individual
  // tasks available, and linking one task does not consume its siblings.
  const used=(id:string)=>c.links?.some(l=>l.key===kind+'/'+id)
  const remaining=rows.filter(t=>!used(t.id)),parent=optional&&!used('')
  if(remaining.length||parent)return {kind,rows:remaining,optional:parent}
}

export function DiscussionActions({r,c,actions}:{r:Requirement,c:Comment,actions:Action[]}){
  const [action,choose]=useState<Action>()
  const items=actions.flatMap(option=>{
    const next=available(option,r,c)
    return next?[{label:labels[next.kind],onSelect:()=>choose(next)}]:[]
  })
  return <>
    <DiscussionMenu items={items}/>
    {action&&<Convert initial={r} c={c} action={action} close={()=>choose(undefined)}/>}
  </>
}

export function DiscussionLinks({r,c}:{r:Requirement,c:Comment}){
  const {data,open,go,show}=useWork()
  return <div className="row wrap discussion-links">{c.links?.map((l,i)=><Link key={l.key??i} onClick={()=>{
    const task=r.tasks.find(t=>t.id===l.id),decision=data.decisions.find(d=>d.id===l.id)
    if(task)open({kind:'task',req:r,task,requestId:l.requestId})
    else if(l.kind==='协助')open({kind:'reqAssist',req:r,requestId:l.requestId})
    else if(decision)open({kind:'resolve',req:r,decision})
    else if(l.kind==='缺陷')go('bugs',l.id)
    else show(r)
  }}>{l.kind} · {l.id}{l.build?' · '+l.build:l.version?' · '+l.version:''}</Link>)}</div>
}
function Convert({initial,c,action,close}:{initial:Requirement,c:Comment,action:Action,close:()=>void}){
  const {data,helpers,notify,finishDiscussionSchedule}=useWork()
  const [r]=useState(initial)
  const {kind,rows=[],optional}=action
  const [message]=useState(()=>document.activeElement?.closest('.discussion-message'))
  const versions=schedulingVersions(data.versions).filter(v=>v!==r.version)
  const [id,setId]=useState(optional?'':rows[0]?.id??'')
  const target=rows.find(t=>t.id===id)
  const [helper,setHelper]=useState(helpers.find(h=>c.body.includes('@'+h))??'')
  const [end,setEnd]=useState(ends.find(x=>c.body.includes(x))??(r.ends.length===1?r.ends[0]:'通用'))
  const [expected,setExpected]=useState<string>()
  const [answer,setAnswer]=useState<string>()
  const [version,setVersion]=useState('')
  const expect=expected??(target?.criteria?.length?target.criteria:r.criteria)?.join('\n')??''
  const choices:string[]=kind==='答复'?target?.options??[]:[]
  const value=answer??(choices.length&&!choices.includes(c.body)?'':c.body)
  function prepare(){
    const payload={...ref(r),comment:c.id,kind,...(target&&{target:target.id,targetRevision:target.revision}),
      ...(kind==='任务'&&{end}),...(kind==='缺陷'&&{expected:expect}),...(kind==='答复'&&{answer:value}),
      ...(kind==='协助'&&{helper}),...(kind==='排期'&&{version})}
    return command('discussion.convert',payload,result=>{
      close()
      if(kind==='排期'&&!scheduled(r))finishDiscussionSchedule(r,c.id)
      notify(kind==='协助'?'已通知 '+helper+'，可在「我的任务 → 协助请求」撤回。':'已关联 '+result.id+' · '+kind)
    })
  }
  return <Sheet title={'引用讨论 · '+kind} close={close} label={'确认'+kind} prepare={prepare}
    fallbackFocus={()=>message?.querySelector<HTMLElement>('.discussion-links .link:last-child')}
    disabled={kind==='协助'&&!helpers.includes(helper)||kind==='排期'&&!versions.includes(version)||kind==='答复'&&!value.trim()||kind==='缺陷'&&!expect.trim()}>
    <small>{r.id} · {c.by}</small><p className="noteText">{c.body}</p>
    {!!rows.length&&<Select label={kind==='答复'?'待决策问题':'关联任务'} options={[...optional?[{value:'-',label:'仅关联需求'}]:[],...rows.map(t=>({value:t.id,label:t.id+' · '+t.title}))]} value={id||'-'} onValueChange={s=>{setId(s==='-'?'':s);setExpected(undefined);setAnswer(undefined)}}/>}
    {kind==='任务'&&<Select label="涉及端" options={options([end,'通用',...ends,...r.ends,'测试'])} value={end} onValueChange={setEnd}/>}
    {kind==='决策'&&<small>{id?'仅 '+id+' 等待答复':'开发可继续，验收前需答复'}</small>}
    {kind==='答复'&&(choices.length?<Select label="选择方案" options={options(choices)} value={value} onValueChange={setAnswer}/>:<Textarea label="确认答复" value={value} onChange={e=>setAnswer(e.target.value)}/>)}
    {kind==='协助'&&<><Select label="协作人" options={options(helpers)} value={helper} onValueChange={setHelper}/>
      <small>对方会收到铃铛通知。等待期间暂停{target?'本任务':'本需求'}，可随时撤回。</small></>}
    {kind==='缺陷'&&<Textarea label="预期结果" required value={expect} onChange={e=>setExpected(e.target.value)}/>}
    {kind==='排期'&&(versions.length?<Select label="计划版本" value={versions.includes(version)?version:''} options={options(versions)} onValueChange={setVersion}/>:<small>当前没有其他可排期的版本。</small>)}
    {kind==='交付依据'&&<small>补充到构建 {target?.build}，不改变验证结果。</small>}
    {(kind==='验收条件'||kind==='排期')&&!!r.tasks.length&&<small>变更范围后需要重新验证，原记录会保留。</small>}
  </Sheet>
}
