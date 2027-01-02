import {RecordLink} from '../work/controls'
import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useDevflow} from '../client'
import {Alert} from '../ui'
import {scenarios} from '../skill-topics'
import {Btn,Choice,command,Fact,Link,Modal,type Dismiss} from './common'
import {dateTime} from './model'

const names={requirement:'普通需求',bug:'普通 Bug',incident:'紧急故障',maintenance:'周期维护'}
const options=Object.entries(names).map(([value,label])=>({value,label}))
type Replay={kind:keyof typeof names,runId:string}
export function Templates({replay}:{replay?:Replay}){
  const [open,show]=useState(false)
  const trigger=replay?<Link onClick={()=>show(true)}>回放本轮模板</Link>:<Btn onClick={()=>show(true)}>工作流模板</Btn>
  return <>{trigger}{open&&<Preview replay={replay} close={()=>show(false)}/>}</>
}
function Preview({close,replay}:Dismiss&{replay?:Replay}){
  const {project,user,projectRevision,automationTemplate,notify}=useDevflow()
  const [kind,select]=useState<string>(replay?.kind??'requirement')
  const [version,set]=useState('2')
  const params:Record<string,string>=replay?{kind,runId:replay.runId}:{kind,version}
  const query=useQuery({queryKey:['project',user!.id,project!.id,'workflow-template',params,projectRevision],
    queryFn:({signal})=>automationTemplate(params,signal),staleTime:0,gcTime:0,retry:false})
  const d=query.isError||query.isPaused?undefined:query.data
  const run=d?.original,apply=!replay&&d?.ready&&d.version!==d.active
  return <Modal title={replay?'回放本轮模板':'工作流模板'} size="wide" close={close} submit={apply?'对新工作启用第 '+d.version+' 版':''}
    disabled={!apply||query.isFetching} onSubmit={()=>{
      if(!d||!apply)return
      return command('automation.selectTemplate',{kind,version:d.version,revision:d.selection,assessment:d.assessment},()=>{
        notify('已更新新工作的模板，已有任务保留原版');close()
      })
    }}>
    {!replay&&<div className="pair"><Choice name="kind" label="工作类型" items={options} value={kind} onChange={select}/>
      <Choice name="version" label="预演版本" items={[{value:'1',label:'第 1 版'},{value:'2',label:'第 2 版'}]} value={version} onChange={set}/></div>}
    {!d?(query.isLoading?<small>正在核对模板…</small>:<Alert title="暂时无法核对" tone="warning"><Link onClick={()=>void query.refetch()}>重新读取</Link></Alert>):<>
      {run?<><Fact label={names[d.kind]}>{run.workId} · 第 {run.round} 轮 · 模板第 {run.version} 版 · 规则修订 {run.policyRevision}</Fact>
        <Fact label="原始结果">{run.state} · {run.outcome||run.command||run.step}<small>{run.reason}</small>
          <small>{dateTime(run.startedAt)} 至 {run.endedAt?dateTime(run.endedAt):'尚无结束回执'} · 原截止 {dateTime(run.deadline)}</small></Fact></>:
        <><Fact label="当前项目">使用第 {d.active} 版 · {d.impact.subjects} 个原有{d.kind==='maintenance'?'规则':d.kind==='incident'?'故障':'自主需求'}、{d.impact.runs} 轮记录保留原版本，含 {d.impact.active} 轮在途工作。</Fact>
          {!d.ready&&<Alert title="当前无法启用" tone="warning">{d.missingNames.length?'缺少可独立履职的'+d.missingNames.join('、'):'请核对自动化开关、暂停状态和费用上限'}。</Alert>}
          <small>模板只影响新{d.kind==='incident'?'故障':d.kind==='maintenance'?'受托周期规则':'自主需求'}。切回旧版同样只影响新工作。启用不会领取、发版或扩大授权。</small></>}
      <Fact label={run?'当前限制':'执行限制'}>每轮至多 {d.maxMinutes} 分钟 · 最多重试 {d.maxRetries} 次 · 并发上限 {d.maxConcurrent}{d.maxCost!=null?' · 费用上限 '+d.maxCost+' '+d.costUnit:''}</Fact>
      <small>{run?'仅标记本轮有原记录的步骤。':'以下按可能路径预演，条件不满足的分支不会自动执行。'}{d.resume}。</small>
      {d.nodes.map((n,i)=><section className="ref" key={n.name}>
        <b>{i+1}. {n.roleLabel} · {n.evidence}</b>
        {run?.checkpoints?.includes(n.name)&&<small>本轮已记录</small>}
        <small>{[n.when,n.after.length?'前置步骤 '+n.after.map(id=>1+d.nodes.findIndex(s=>s.name===id)).join('、'):'开始',
          n.retry&&'驳回后回到第 '+(1+d.nodes.findIndex(s=>s.name===n.retry))+' 步',n.terminal&&'本分支结束',n.skill&&scenarios[n.skill].name].filter(Boolean).join(' · ')}</small>
        {n.exception&&<small>{n.exception}</small>}
      </section>)}
      <Fact label="停止条件">{d.stop.join('、')}</Fact>
      {!run&&!!d.history.length&&<RecordLink title={'此前选用的版本 · '+d.history.length+' 次'}>{d.history.toReversed().map(h=><p key={h.revision}>{dateTime(h.at)} · 第 {h.version} 版</p>)}</RecordLink>}
    </>}
  </Modal>
}
