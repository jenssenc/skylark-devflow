import {permitsDuty} from '../roles'
import {Section} from './Section'
import {useState} from 'react'
import {Select,Textarea} from '../ui'
import {Link,Sheet,options} from './controls'
import {useWork} from './context'
import {canDiscussRequirement,canSplit,closed,decisionAssignedTo,ends,onHold,ownsRequirement,ref,scheduled,schedulingVersions,type Requirement} from './model'

type Comment=Requirement['comments'][number]
export function DiscussionActions({r,c}:{r:Requirement,c:Comment}){
  const {data,user,open,go,show,can}=useWork()
  const [action,choose]=useState('')
  const active=scheduled(r)&&!closed(r),owner=canDiscussRequirement(user,r)
  const items=[active&&!onHold(r)&&canSplit(user,r)&&'任务',active&&(owner||r.tasks.some(t=>t.owner===user.name&&t.state!=='已完成'))&&'决策',
    can('bug')&&'缺陷',active&&r.tasks.some(t=>t.owner===user.name&&!t.helper&&['进行中','待返工'].includes(t.state))&&'协助',
    active&&can('decide')&&data.decisions.some(d=>d.req===r.id&&d.state==='待决策'&&decisionAssignedTo(d,user))&&'答复',
    can('request')&&r.stage!=='已上线'&&(permitsDuty(user,'request','pm')||(!r.version&&ownsRequirement(user,r)&&r.state==='待评估'))&&'验收条件',
    permitsDuty(user,'plan','pm')&&r.state!=='已否决'&&r.stage!=='已上线'&&'排期',
    r.tasks.some(t=>t.build&&t.rounds?.length&&(t.owner===user.name||permitsDuty(user,'discuss','pm')))&&'交付依据']
    .filter((k):k is string=>!!k&&(k!=='任务'&&k!=='验收条件'&&k!=='排期'||!c.links?.some(l=>l.kind===k)))
  return <>
    {!!c.links?.length&&<div className="row wrap">{c.links.map((l,i)=><Link key={i} onClick={()=>{
      const task=r.tasks.find(t=>t.id===l.id),decision=data.decisions.find(d=>d.id===l.id)
      if(task)open({kind:'task',req:r,task})
      else if(decision)open({kind:'resolve',req:r,decision})
      else if(l.kind==='缺陷')go('bugs',l.id)
      else show(r)
    }}>{l.kind} · {l.id}{l.build?' · '+l.build:l.version?' · '+l.version:''}</Link>)}</div>}
    {can('discuss')&&!!items.length&&<Section className="work-inline" title="引用讨论"><div className="row wrap">{items.map(k=><Link key={k} onClick={()=>choose(k)}>{k==='任务'?'转为子任务':k==='缺陷'?'提交 Bug':k==='答复'?'答复决策':k==='验收条件'?'加入验收条件':k==='排期'?'调整排期':k==='交付依据'?'关联交付依据':'请求'+k}</Link>)}</div></Section>}
    {action&&<Convert initial={r} c={c} kind={action} close={()=>choose('')}/>}
  </>
}
function Convert({initial,c,kind,close}:{initial:Requirement,c:Comment,kind:string,close:()=>void}){
  const {data,user,act,helpers,notify}=useWork()
  const [r]=useState(initial)
  const [decisions]=useState(()=>data.decisions.filter(d=>d.req===r.id&&d.state==='待决策'&&decisionAssignedTo(d,user)))
  const rows=kind==='答复'?decisions:r.tasks.filter(t=>kind==='决策'?t.state!=='已完成'&&(canDiscussRequirement(user,r)||t.owner===user.name):
    kind==='协助'?t.owner===user.name&&!t.helper&&['进行中','待返工'].includes(t.state):kind==='交付依据'?t.build&&t.rounds?.length&&(t.owner===user.name||permitsDuty(user,'discuss','pm')):kind==='缺陷')
  const optional=kind==='缺陷'||kind==='决策'&&canDiscussRequirement(user,r)
  const [id,setId]=useState(optional?'':rows[0]?.id??'')
  const target=rows.find(t=>t.id===id)
  const [helper,setHelper]=useState(helpers.find(h=>c.body.includes('@'+h))??'')
  const [end,setEnd]=useState(ends.find(x=>c.body.includes(x))??(r.ends.length===1?r.ends[0]:'通用'))
  const [expected,setExpected]=useState<string>()
  const [answer,setAnswer]=useState<string>()
  const [version,setVersion]=useState('')
  const [op]=useState(()=>crypto.randomUUID())
  const [unknown,hold]=useState<Record<string,unknown>>()
  const expect=expected??(target?.criteria?.length?target.criteria:r.criteria)?.join('\n')??''
  const choices:string[]=kind==='答复'?target?.options??[]:[]
  const value=answer??(choices.length&&!choices.includes(c.body)?'':c.body)
  async function submit(){
    const payload={...ref(r),comment:c.id,kind,...(target&&{target:target.id,targetRevision:target.revision}),
      ...(kind==='任务'&&{end}),...(kind==='缺陷'&&{expected:expect}),...(kind==='答复'&&{answer:value}),
      ...(kind==='协助'&&{helper}),...(kind==='排期'&&{version})}
    try{
      const result=await act('discussion.convert',unknown??payload,op)
      close();notify('已关联 '+result.id+' · '+kind)
    }catch(e:any){if(e.code==='OUTCOME_UNKNOWN')hold(unknown??payload);throw e}
  }
  return <Sheet title={'引用讨论 · '+kind} close={close} label={unknown?'核对原提交':'确认'+kind} submit={submit} disabled={!unknown&&(kind==='协助'&&!helpers.includes(helper)||kind==='排期'&&!version||kind==='答复'&&!value||kind==='缺陷'&&!expect.trim())}>
    <small>{r.id} · {c.by}</small><p className="noteText">{c.body}</p>
    {unknown?<small>上次提交结果待核对，将沿用原内容和操作号查询。</small>:<>
    {!!rows.length&&<Select label={kind==='答复'?'待决策问题':'关联任务'} options={[...optional?[{value:'-',label:'仅关联需求'}]:[],...rows.map(t=>({value:t.id,label:t.id+' · '+t.title}))]} value={id||'-'} onValueChange={s=>{setId(s==='-'?'':s);setExpected(undefined);setAnswer(undefined)}}/>}
    {kind==='任务'&&<Select label="涉及端" options={options([end,'通用',...ends,...r.ends,'测试'])} value={end} onValueChange={setEnd}/>}
    {kind==='决策'&&<small>{id?'仅 '+id+' 等待答复':'开发可继续，验收前需答复'}</small>}
    {kind==='答复'&&(choices.length?<Select label="选择方案" options={options(choices)} value={value} onValueChange={setAnswer}/>:<Textarea label="确认答复" value={value} onChange={e=>setAnswer(e.target.value)}/>)}
    {kind==='协助'&&<Select label="协作人" options={options(helpers)} value={helper} onValueChange={setHelper}/>}
    {kind==='缺陷'&&<Textarea label="预期结果" required value={expect} onChange={e=>setExpected(e.target.value)}/>}
    {kind==='排期'&&<Select label="计划版本" value={version} options={options(schedulingVersions(data.versions).filter(v=>v!==r.version))} onValueChange={setVersion}/>}
    {kind==='交付依据'&&<small>补充到构建 {target?.build}，不改变验证结果。</small>}
    {(kind==='验收条件'||kind==='排期')&&!!r.tasks.length&&<small>变更范围后需要重新验证，原记录会保留。</small>}
    </>}
  </Sheet>
}
