import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {useDevflow} from '../client'
import {SearchField} from '../ui'
import {Link} from './controls'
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
      {row.artifact&&<details open={!!digest}><summary>构建来源 · {row.artifact.sources.length} 项</summary>
        <small>产物摘要　{row.artifact.digest}<br/>目标基线　{row.artifact.base}<br/>清单摘要　{row.artifact.manifest}</small>
        {row.artifact.sources.map(s=><p key={s.id} className="noteText">{s.id} · 第 {s.round} 轮 · 构建 {s.build}<br/><small>提交　{s.code}</small></p>)}
      </details>}
    </div>)}
    <div className="row wrap">
      {!!pages.length&&<Link onClick={()=>setPages(pages.slice(0,-1))}>上一页</Link>}
      {next!==null&&<Link onClick={()=>setPages([...pages,next])}>更早的记录</Link>}
    </div>
  </>
}
export function DeliveryEvidence({summary:s,hostedOnly=false,orderId}:{summary:Summary,hostedOnly?:boolean,orderId?:string}){
  const results=s.results??[]
  const [history,setHistory]=useState<string>()
  const showHistory=!!orderId&&s.hasHostedRecords
  return <>
    {!hostedOnly&&!!results.length&&<details><summary>组合回归 · {results.filter(r=>r.pass===true).length} / {results.length} 条通过</summary>
      {results.map(row=>{
        return <p key={row.id} className="noteText">{row.pass===true?'通过':row.pass===false?'未通过':'待核实'} · {row.term||row.id}
          {row.evidence&&<small>　{row.evidence}</small>}</p>
      })}
    </details>}
    {!hostedOnly&&!!s.sources?.length&&<details><summary>交付内容 · {s.sources.length} 项</summary>
      {s.sources.map(row=><p key={row.id} className="noteText">{row.id} · {row.kind==='bug'?'修复':'开发'} · 第 {row.round} 轮　{row.title}
        <small>　提交 {row.code.slice(0,12)} · 构建 {row.build}</small>
        {row.verdict&&<small>　{row.tester||'独立复验'} · {row.verdict}</small>}</p>)}
    </details>}
    {(s.hosted?.length||s.hostedWait||showHistory)?<details onToggle={e=>{if(!e.currentTarget.open)setHistory(undefined)}}>
      <summary>代码审查、构建与部署{s.hostedWait?' · '+s.hostedWait:''}</summary>
      {showHistory&&<Link onClick={()=>setHistory(history===orderId?undefined:orderId)}>{history===orderId?'返回当前结果':'查看各轮记录'}</Link>}
      {showHistory&&history===orderId?<ReceiptHistory key={orderId} orderId={orderId}/>:<>
        {s.hosted?.toReversed().map((entry,i)=><p key={i} className="noteText">{stamp(entry.at,true)}　{entry.detail}</p>)}
        {!s.hosted?.length&&<p className="noteText">{s.hostedWait||'当前候选暂无托管记录'}</p>}
      </>}
    </details>:null}
  </>
}
export function CoordinationDetails({summary:s}:{summary:Summary}){
  return <>
    {s.coordination&&<details><summary>{s.coordination.task} · 等待协调端{({change:'核对协助',failure:'调整修复方案',dependency:'核对前置任务'})[s.coordination.kind]}</summary>
      <p className="noteText">{s.coordination.reason}</p></details>}
    {!!s.adjustments?.length&&<details><summary>协作与计划调整 · {s.adjustments.length} 次</summary>
      {s.adjustments.toReversed().map(a=><p key={a.id} className="noteText">{a.task} · {stamp(a.at,true)} · {a.by}　{a.reason}
        <small>　{[a.declined?'已退回请求':'',a.added.length?'新增 '+a.added.join('、'):'',a.reordered.length?'调整前置 '+a.reordered.join('、'):'',a.supportTask?'关联协助 '+a.supportTask:''].filter(Boolean).join(' · ')}</small>
        <br/>{a.evidence}</p>)}
    </details>}
  </>
}
