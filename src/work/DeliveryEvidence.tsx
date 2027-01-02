import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useDevflow} from '../client'
import {SearchField} from '../ui'
import {Link} from './controls'
import {useWork} from './context'
import {Section} from './Section'
import {stamp,type Requirement} from './model'

type Summary=NonNullable<Requirement['executionSummary']>
function ReceiptHistory({orderId}:{orderId:string}){
  const [filter,setFilter]=useState('')
  const digest=filter.trim().toLowerCase()
  return <>
    <div className="search compact"><SearchField label="按产物摘要筛选构建" placeholder="粘贴产物摘要查构建" value={filter} onValueChange={setFilter}/></div>
    {digest&&!/^[0-9a-f]{64}$/.test(digest)?<small>请输入完整的 64 位十六进制产物摘要</small>:
      <ReceiptPage key={digest} orderId={orderId} digest={digest}/>}
  </>
}
function ReceiptPage({orderId,digest}:{orderId:string,digest:string}){
  const {project,user,evidenceHistory}=useDevflow()
  const [pages,setPages]=useState<number[]>([])
  const before=pages.at(-1)
  const query=useQuery({queryKey:['project',user!.id,project!.id,'evidenceHistory',orderId,digest,before],
    queryFn:({signal})=>evidenceHistory(orderId,before,digest,signal),retry:false,staleTime:0,gcTime:0})
  const page=query.data
  if(query.isError||query.isPaused)return <p className="noteText">暂时无法读取交付记录。 <Link onClick={()=>void query.refetch()}>重新读取</Link></p>
  if(!page)return <p className="noteText">正在读取交付记录…</p>
  const next=page.nextCursor
  return <>
    <small>按收到回执的时间倒序排列。历史记录仅供追溯，放行以当前候选的检查结果为准。</small>
    {!page.items.length&&<p className="noteText">暂无可查的回执</p>}
    {page.items.map(row=><div key={row.revision} style={{overflowWrap:'anywhere'}}><p className="noteText">
      第 {row.round} 轮 · {row.detail}
      {row.at&&<><br/><small>{stamp(row.at,true)} · 提交 {row.code?.slice(0,12)} · 构建 {row.build}
        {row.author&&' · 作者 '+row.author}{row.reviewer&&' · 审查人 '+row.reviewer+' · 记录 '+row.reviewId}
        {row.expiresAt&&' · 回读有效至 '+stamp(row.expiresAt,true)}
        {row.returnTo&&' · 关联 '+row.returnTo}{row.evidence&&' · '+row.evidence}
        {!!row.failedChecks?.length&&' · 未通过或待核对 '+row.failedChecks.join('、')}
        {!row.matches&&' · 与本轮候选不一致'}</small></>}
    </p>
      {row.artifact&&<div className="delivery-source"><b>构建来源 · {row.artifact.sources.length} 项</b>
        <small>产物摘要　{row.artifact.digest}<br/>目标基线　{row.artifact.base}<br/>清单摘要　{row.artifact.manifest}</small>
        {row.artifact.sources.map(s=><p key={s.id} className="noteText">{s.id} · 第 {s.round} 轮 · 构建 {s.build}<br/><small>提交　{s.code}</small></p>)}
      </div>}
    </div>)}
    <div className="row wrap">
      {!!pages.length&&<Link onClick={()=>setPages(pages.slice(0,-1))}>上一页</Link>}
      {next!==null&&<Link onClick={()=>setPages([...pages,next])}>更早的记录</Link>}
    </div>
  </>
}
function ReviewHistory({orderId}:{orderId:string}){
  const {project,user,reviewHistory}=useDevflow()
  const [pages,setPages]=useState<number[]>([])
  const before=pages.at(-1)
  const query=useQuery({queryKey:['project',user!.id,project!.id,'reviewHistory',orderId,before],
    queryFn:({signal})=>reviewHistory(orderId,before,signal),retry:false,staleTime:0,gcTime:0})
  const data=query.data
  if(query.isError||query.isPaused)return <p className="noteText">暂时无法读取回归记录。 <Link onClick={()=>void query.refetch()}>重新读取</Link></p>
  if(!data)return <p className="noteText">正在读取回归记录…</p>
  const next=data.nextCursor
  return <>
    <small>按交付顺序倒排。历史结果只作追溯，验收以当前版本为准。</small>
    {data.items.map(row=><section key={row.position} className="delivery-round">
      <b>第 {row.round} 轮 · {row.restoredFrom?'恢复第 '+row.restoredFrom+' 轮预览 · ':''}{row.verdict}
        {row.feedbackTask?' · 产品退回 '+row.feedbackTask:row.signed?' · 产品已签收':''} · {stamp(row.at,true)}</b>
      <p className="noteText">构建　{row.build}<br/><small>提交　{row.code}<br/>清单　{row.manifest}
        {row.reviewRun&&<><br/>回归记录　{row.reviewRun}</>}</small></p>
      {row.returnTo&&<p className="noteText">退回 {row.returnTo}</p>}
      {row.checks.map(c=><p key={c.id} className="noteText">{c.pass===true?'通过':c.pass===false?'未通过':'待核实'} · {c.term||c.id}
        {c.evidence&&<small>　{c.evidence}</small>}</p>)}
    </section>)}
    <div className="row wrap">
      {!!pages.length&&<Link onClick={()=>setPages(pages.slice(0,-1))}>上一页</Link>}
      {next!==null&&<Link onClick={()=>setPages([...pages,next])}>更早的回归记录</Link>}
    </div>
  </>
}
function Checks({summary:s,exceptions=false}:{summary:Summary,exceptions?:boolean}){
  return (s.results??[]).filter(row=>!exceptions||row.pass!==true).map(row=><p key={row.id} className="noteText">
    {row.pass===true?'通过':row.pass===false?'未通过':'待核实'} · {row.term||row.id}
    {row.evidence&&<small>　{row.evidence}</small>}</p>)
}
function Sources({summary:s,requirement,compact=false}:{summary:Summary,requirement?:Requirement,compact?:boolean}){
  const {open,go,data,allowedPage}=useWork()
  const source=(row:NonNullable<Summary['sources']>[number])=>{
    if(!requirement)return row.id
    const task=row.kind==='task'&&requirement.tasks.find(t=>t.id===row.id)
    if(task)return <Link onClick={()=>open({kind:'task',req:requirement,task})}>{row.id}</Link>
    if(row.kind==='bug'&&allowedPage('bugs')&&data.bugs.some(b=>b.id===row.id))return <Link onClick={()=>go('bugs',row.id)}>{row.id}</Link>
    return row.id
  }
  if(compact){
    const row=s.sources?.[0]
    return row?<>　{row.kind==='bug'?'修复':'任务'} {source(row)} · 第 {row.round} 轮{row.verdict&&' · '+row.verdict}</>:null
  }
  return s.sources?.map(row=><p key={row.id} className="noteText">{source(row)} · {row.kind==='bug'?'修复':'开发'} · 第 {row.round} 轮　{row.title}
    <small>　提交 {row.code.slice(0,12)} · 构建 {row.build}</small>
    {row.verdict&&<small>　{row.tester||'独立复验'} · {row.verdict}</small>}</p>)
}
function Hosted({summary:s}:{summary:Summary}){
  return s.hosted?.toReversed().map((entry,i)=><p key={i} className="noteText">{stamp(entry.at,true)}　{entry.detail}</p>)
}
function hasRecords(s:Summary){
  return !!(s.coverage?.length||s.sources?.length||s.results?.length||s.hasReviewHistory||s.hosted?.length||
    s.hasHostedRecords||s.planning||s.intake||s.adjustments?.length||s.cleanup?.length)
}
// Keep action-critical information in place. Long receipts load on the existing Records tab.
export function DeliveryEvidence({summary:s,hostedOnly=false,onRecords,requirement}:{summary:Summary,hostedOnly?:boolean,onRecords?:()=>void,requirement?:Requirement}){
  const results=s.results??[],count=s.sources?.length??0
  return <>
    {!hostedOnly&&results.length>0&&<>
      {!onRecords&&<b>组合回归 · {results.filter(r=>r.pass===true).length} / {results.length} 条通过</b>}
      <Checks summary={s} exceptions={!!onRecords}/>
    </>}
    {onRecords&&!hostedOnly&&count===1&&<Sources summary={s} requirement={requirement} compact/>}
    {!hostedOnly&&count>0&&!onRecords&&<><b>交付内容 · {count} 项</b><Sources summary={s}/></>}
    {s.hostedWait&&<p className="noteText">代码审查、构建与部署 · {s.hostedWait}</p>}
    {!!s.hosted?.length&&(onRecords?<p className="noteText">{s.hosted.at(-1)?.detail}</p>:<Hosted summary={s}/>)}
    {onRecords&&hasRecords(s)&&<>　<Link onClick={onRecords}>查看交付记录{count>1?' · '+count+' 项交付':''}{s.planning?' · 拆分 '+s.planning.taskIds.length+' 项任务':''}</Link></>}
  </>
}
export function DeliveryArchive({r}:{r:Requirement}){
  const s=r.executionSummary
  if(!s||!hasRecords(s))return null
  return <div className="delivery-archive">
    {!!s.coverage?.length&&<Section title="验收条款与任务">{s.coverage.map(c=><p key={c.id} className="noteText">{c.term}　{c.work.length?c.work.map(t=>
      t.id+(t.round?' 第 '+t.round+' 轮':'')+(t.verified?' 已复验':' 待复验')).join('、'):'尚未分配'}</p>)}</Section>}
    {!!s.sources?.length&&<Section title={'交付内容 · '+s.sources.length+' 项'}><Sources summary={s} requirement={r}/></Section>}
    {!!s.results?.length&&<Section title="本轮组合回归"><Checks summary={s}/></Section>}
    {s.hasReviewHistory&&<Section title="历次交付与回归"><ReviewHistory key={r.id} orderId={r.id}/></Section>}
    {(s.hosted?.length||s.hasHostedRecords)?<Section title="代码审查、构建与部署">
      <Hosted summary={s}/>{s.hasHostedRecords&&<ReceiptHistory key={r.id} orderId={r.id}/>}
    </Section>:null}
    {s.planning&&<Section title={'拆分依据 · '+s.planning.taskIds.length+' 项任务'}><small>{s.planning.taskIds.join('、')}</small><p className="noteText">{s.planning.evidence}</p></Section>}
    {s.intake&&<Section title={'提交时的执行条件 · '+stamp(s.intake.at,true)}><p className="noteText">{s.intake.detail}</p></Section>}
    {!!s.adjustments?.length&&<Section title={'协作与计划调整 · '+s.adjustments.length+' 次'}>
      {s.adjustments.toReversed().map(a=><p key={a.id} className="noteText">{a.task} · {stamp(a.at,true)} · {a.by}　{a.reason}
        <small>　{[a.declined?'已退回请求':'',a.added.length?'新增 '+a.added.join('、'):'',a.reordered.length?'调整前置 '+a.reordered.join('、'):'',a.supportTask?'关联协助 '+a.supportTask:''].filter(Boolean).join(' · ')}</small>
        <br/>{a.evidence}</p>)}
    </Section>}
    {!!s.cleanup?.length&&<Section title="测试环境清理记录">{s.cleanup.map(c=><p key={c.deployment+c.at}>{stamp(c.at,true)} · {c.build} · {c.deployment} · {{removed:'已移除',retained:'已保留',failed:'清理失败'}[c.outcome]} · {c.evidence}</p>)}</Section>}
  </div>
}
export function CoordinationDetails({summary:s}:{summary:Summary}){
  const change=s.adjustments?.at(-1)
  const cleanup=new Map<string,NonNullable<Summary['cleanup']>[number]>()
  for(const record of s.cleanup??[]){
    const key=record.build+'/'+record.deployment
    if(!cleanup.has(key)||Date.parse(cleanup.get(key)!.at)<=Date.parse(record.at))cleanup.set(key,record)
  }
  return <>
    {s.coordination&&<p className="noteText">{s.coordination.task} · 等待协调端{({change:'核对协助',failure:'调整修复方案',dependency:'核对前置任务'})[s.coordination.kind]}　{s.coordination.reason}</p>}
    {!!s.materialIssues?.length&&<div>待补齐的需求材料 · {s.materialIssues.length} 项　请产品负责人核对原件
      {s.materialIssues.map((reason,i)=><p key={i} className="noteText">{reason}</p>)}</div>}
    {!s.verified&&change&&<p className="noteText">最近调整 · {change.task} · {change.by}　{change.reason}</p>}
    {Array.from(cleanup.values()).filter(c=>c.outcome==='failed').map(c=><p key={c.deployment+c.at} className="noteText">{c.deployment} 清理失败 · {c.evidence}　请联系环境负责人核对</p>)}
    {!s.verified&&s.pending?.map(p=><p key={p.id} className="noteText"><b>下一步 · {p.id}</b>　{p.waitingUpstream?p.condition:p.next+' · '+p.condition}
      {!p.waitingUpstream&&<small>　符合授权 {p.eligible} 个{p.reviewAt?' · '+stamp(p.reviewAt,true)+' 复查':''}
        {p.escalateAt?' · '+stamp(p.escalateAt,true)+' 仍未推进时联系':' · 请联系'}{p.recipient}</small>}</p>)}
    {!s.verified&&s.coverage?.map(c=>{
      const open=c.work.filter(t=>!t.verified)
      return c.work.length&&!open.length?null:<p key={c.id} className="noteText">{open.length?'待复验 · '+open.map(t=>t.id).join('、'):'尚未分配'}　{c.term}</p>
    })}
  </>
}
