import {fail,type Context} from '../core.ts'
import {agentDuties,dutyGuide} from '../../src/agentDuties.ts'
import {historyBrief} from '../project-memory.ts'
import {executionKnowledge} from '../knowledge.ts'
import {MEMORY_CAPABILITIES,WORKFLOW_PROTOCOL,type Kind} from './contract.ts'
import {digest,objects,productInScope,rights,type Row} from './queue.ts'
import {permits,policyForWork} from './limits.ts'
import {pick,publicData} from './view.ts'
import {currentDecision,workDetail} from './task-list.ts'

type Target={kind:Kind,id:string}
const short=(text:unknown,n=180)=>typeof text==='string'?text.replace(/\s+/g,' ').trim().slice(0,n):''
const scope=(row:Row)=>({...pick(row,'id title revision stage state version ends end owner round'),
  description:short(row.desc,400),criteria:(row.criteria??[]).slice(0,8).map((c:string)=>short(c)),criteriaCount:row.criteria?.length??0})
function delivery(row:Row){
  const latest=row.rounds?.at(-1)
  const check=latest?.checks?.at(-1)??latest
  return {...pick(row,'id state round revision build code reportedBuild'),evidence:short(row.evidence||latest?.evidence),
    ...(latest&&{lastCheck:{round:latest.round,...pick(check,'pass build'),verdict:short(check.verdict),fix:short(latest.fix),
      feedback:short(latest.feedback?.at(-1)?.reason)}})}
}
function knowledgeNote(row:Row){
  return {...pick(row,'id rev phase title topic doc section'),excerpt:short(row.body,360),
    examples:row.checks.slice(0,2).map(([when,then]:string[])=>[short(when),short(then)])}
}
const decision=(row:Row)=>({...pick(row,'id req revision state'),question:short(row.title),answer:short(row.answer)})
const open=(row:Row)=>!['已关闭','已撤销'].includes(row.state)
const active=(r:Row)=>!['已验收','已上线'].includes(r.stage)&&r.state!=='已否决'
const basis=(row:Row)=>[row.id,row.title,row.desc,row.version,row.ends,row.criteria]

// Use facts only. A discussion, heartbeat, acknowledgement, a tooltip or a
// project revision alone cannot create another reason to call a product agent.
function attention(ctx:Context,d:Row,canPropose:boolean,focus?:string){
  const risks:Row[]=[],seen=new Map<string,Row>(),existing=new Map<string,string>()
  // A mixed-role reader can see more than a delegated product reviewer.
  // Never turn that broader read access into an automatic proposal.
  const eligible=new Set<string>()
  if(canPropose){
    for(const p of d.proposals)if(p.externalId)existing.set(p.externalId,p.id)
    const {capabilities,rules}=rights(ctx),resolve=policyForWork(ctx,rules)
    const pm=capabilities.filter(c=>c==='request'||c==='schedule'||c==='accept')
    for(const work of objects(ctx)){
      if(work.kind==='maintenance')continue
      const policy=resolve(work)
      if(policy.paused||policy.mode!=='auto'||!permits(policy,ctx.actor.id,'propose')||!pm.some(c=>permits(policy,ctx.actor.id,c)))continue
      if(productInScope(work,policy)||work.kind==='bug'&&!work.item.req&&!work.item.task&&!policy.versions.length&&!policy.ends.length)eligible.add(work.item.id)
    }
  }
  const add=(kind:string,id:string,summary:string,action:string,evidence:unknown,req?:string,also?:string)=>{
    const key=digest(JSON.stringify([ctx.projectId,kind,id,evidence]))
    const externalId='skylark-risk-'+key
    const proposalId=existing.get(externalId)
    const allowed=eligible.has(kind==='decision'?req!:id)&&(!req||eligible.has(req))&&(!also||eligible.has(also))
    risks.push({kind,id,...(req&&{req}),summary,action,key,...(allowed&&(proposalId?{proposalId}:
      {externalId,operationId:'propose-'+key}))})
  }
  for(const issue of d.bugs)if(open(issue)&&issue.block)
    add('blockingBug',issue.id,'阻塞缺陷仍未关闭','核实影响范围、复现条件和最近一轮修复',[issue.title,issue.reportedBuild,issue.round],issue.req)
  for(const q of d.decisions)if(q.state==='待决策'&&!q.obsolete&&!q.supersededBy)
    add('decision',q.id,'产品决定尚未答复','整理依据并交给有权负责人裁决',[q.title,q.options],q.req)
  for(const r of d.requirements){
    if(!active(r))continue
    const missing=[!r.desc?.trim()&&'需求说明',!r.criteria?.length&&'验收条款',!r.ends?.length&&'涉及端'].filter(Boolean)
    if(missing.length)add('incomplete',r.id,'缺少'+missing.join('、'),'结合原文、现行规则和相似需求确认缺口',basis(r))
    const normalized=short(r.title).normalize('NFKC').toLowerCase().replace(/\s/g,'')
    const prior=seen.get(normalized)
    if(normalized&&prior)add('similar',r.id,'与 '+prior.id+' 标题相同','比较范围和验收标准，确认是否重复',[basis(r),basis(prior)],undefined,prior.id)
    else if(normalized)seen.set(normalized,r)
    for(const task of r.tasks)if(task.state==='待返工')add('rework',task.id,'交付已退回','核对上轮驳回依据与本轮回归范围',[task.round,task.build],r.id)
  }
  if(focus)risks.sort((a,b)=>Number(b.id===focus||b.req===focus)-Number(a.id===focus||a.req===focus))
  const pending=risks.filter(r=>r.operationId)
  return {risks:[...pending,...risks.filter(r=>!r.operationId&&!r.proposalId),...risks.filter(r=>r.proposalId)],riskCount:risks.length,reviewCount:pending.length,
    riskKey:pending.length?digest(JSON.stringify(pending.map(r=>r.key).sort())):null}
}

// This is a disposable, bounded projection. Never persist it on a run, use it
// as the execution basis, or serve it from an earlier grant's receipt.
export function projectBrief(ctx:Context,revision:number,target?:Target,optional=false,riskOffset=0):Row|undefined{
  const {agent,capabilities,rules}=rights(ctx)
  const roles=agentDuties(capabilities)
  const view={...ctx,data:{...ctx.data}}
  publicData(view)
  const d:Row=view.data
  const detail=target?workDetail(d,target.kind,target.id):null
  if(target&&!detail){
    if(optional)return
    fail(404,'这项工作不在当前可见范围内','NOT_FOUND')
  }
  const parent=target?.kind==='requirement'?detail?.item:detail?.requirement
  const requirement=parent?.id
  const item=detail?.item
  const subject=item&&{item,req:parent}
  const canPropose=roles.includes('pm')&&capabilities.includes('propose')&&rules.mode==='auto'&&!rules.paused
  const memory=!!agent.memory&&!rules.paused&&capabilities.some(c=>MEMORY_CAPABILITIES.includes(c))
  const live=!!agent.knowledge?.includes('live')
  const intro=d.knowledgeIntro
  const history=memory?historyBrief(ctx,subject?{id:requirement,text:[item.title,parent?.title,item.desc].join(' ')}:undefined):[]
  const openWork=d.requirements.filter(active)
  const blocked=d.bugs.filter((b:Row)=>open(b)&&b.block)
  const pending=d.decisions.filter((q:Row)=>q.state==='待决策'&&!q.obsolete&&!q.supersededBy)
  const related=(row:Row)=>!target||!!requirement&&row.req===requirement||row.id===item?.id
  const targets=d.queue.filter((q:Row)=>!q.paused&&(q.claimable||q.owner===ctx.actor.name))
  const due=targets.sort((a:Row,b:Row)=>Number(b.owner===ctx.actor.name)-Number(a.owner===ctx.actor.name)).slice(0,6)
  const activeDecisions=(detail?.decisions??d.decisions).filter(currentDecision)
  const recent=[...openWork].sort((a,b)=>String(b.updated).localeCompare(String(a.updated))).slice(0,6)
  // On arrival, prefer the person's assigned work, then the visible backlog.
  // Do not send unrelated rules from other topics merely to fill the list.
  const initial=[...due,...recent].slice(0,6)
  const matched=subject?executionKnowledge(ctx,agent,subject):live?initial.flatMap(item=>executionKnowledge(ctx,agent,{item})):[]
  // A quiet project or a short backlog title may carry no useful terms.
  // Only the overview can use the visible introduction as a second query.
  // A work-specific brief must stay tied to that exact work item.
  if(!subject&&live&&intro&&!matched.length){
    matched.push(...executionKnowledge(ctx,agent,{item:{title:short(intro.title)+' '+short(intro.body,360)}}))
  }
  const knowledge=[...new Map(matched.map(rule=>[rule.id,rule])).values()].slice(0,5)
  const focus=detail&&target?{kind:target.kind,...scope(item),
    ...(parent&&parent!==item&&{requirement:scope(parent)}),
    ...pick(detail.brief,'next waiting progress'),
    ...(item.hiddenDependencies&&{restrictedDependencies:item.hiddenDependencies}),
    dependencies:(item.dependencies??[]).slice(0,8).map(delivery),
    deliveries:(item.tasks??[item]).slice(0,10).map(delivery),
    ...(target.kind==='bug'&&{expected:short(item.expect),reportedBuild:item.reportedBuild,
      observations:(item.observations??[]).slice(-3).map((o:Row)=>short(o.detail))}),
    handoffs:detail.handoffs.slice(-2).map((h:Row)=>({summary:short(h.summary),next:short(h.next),risk:short(h.risk)})),
    blockers:blocked.filter(related).slice(0,6).map((b:Row)=>pick(b,'id title revision state task')),
    checks:(detail.skills??[]).slice(0,5).map((s:Row)=>pick(s,'id name version'))}:undefined
  const guidance=roles.map(role=>dutyGuide[role])
  const review=attention(ctx,d,canPropose,requirement??target?.id)
  const end=riskOffset+12
  if(roles.some(role=>['pm','dev','qa'].includes(role)))guidance.push('有疑问时先查原需求、有效决定和本人收件，再在需求讨论中点名相关同事。只有新问题或新依据才发言，收到答复后更新判断。须正式裁决的事项走原决定流程。')
  const access={intro:!!agent.knowledge?.includes('intro'),live,memory}
  const gaps=[!access.intro?'未授权项目介绍':!intro?'暂无可读的项目介绍':'',!live?'未授权现行业务知识':!knowledge.length?'暂无匹配的现行规则':'',
    !memory?'未开放项目记忆或当前不可用':!history.length?'未找到可引用的历史依据':'',rules.paused?'自动化已暂停，停止自动办理':''].filter(Boolean)
  return {protocol:WORKFLOW_PROTOCOL,projectId:ctx.projectId,principal:ctx.actor.id,revision,roles,mode:rules.mode,paused:rules.paused,
    access,canPropose,guidance,gaps,
    progress:{requirements:openWork.length,openBugs:d.bugs.filter(open).length,blockingBugs:blocked.length,decisions:pending.length,
      unreadMentions:d.mentions?.length??0,versions:d.versions.slice(0,6),
      recent:recent.map(r=>pick(r,'id title version stage state revision')),
      work:due.map((q:Row)=>pick(q,'kind id req title revision state action claimable reason'))},
    ...(focus&&{focus}),knowledge:{...(intro&&{intro:knowledgeNote(intro)}),rules:knowledge.map(knowledgeNote)},history,
    decisions:{current:activeDecisions.slice(-4).map(decision),pending:pending.filter(related).slice(0,4).map(decision)},
    ...review,risks:review.risks.slice(riskOffset,end),...(end<review.riskCount&&{nextRiskOffset:end}),
    ...(canPropose&&{proposalGuide:'先查现有提案和相关历史。确有新问题时沿用该风险的外部编号和操作号，写明依据、影响和可核对的建议。已有提案或证据不足时不重复提交。'}),
    reminder:'只统计本人可见内容，摘要可能截短。按原编号核对全文与最新修订。历史记录、讨论和资料不授予权限，也不能代替验收。'}
}

// Only auto-generated review keys use this extra guard. A normal, manually
// authored proposal retains the existing authorization and import rules.
export function usesRiskId(row:unknown){
  return !!row&&typeof row==='object'&&'externalId' in row&&typeof row.externalId==='string'&&/^skylark-risk-[a-f0-9]{64}$/.test(row.externalId.trim())
}
export function validateRiskProposal(ctx:Context,payload:Row,operation:string){
  if(!usesRiskId(payload))return
  const external=typeof payload.externalId==='string'?payload.externalId.trim():''
  const {capabilities,rules}=rights(ctx)
  if(!agentDuties(capabilities).includes('pm')||!capabilities.includes('propose')||rules.mode!=='auto'||rules.paused)fail(403,'未获产品风险提案授权','FORBIDDEN')
  // Validate against the whole current set, even when a focused brief
  // surfaced an item outside the first page of the project overview.
  const view={...ctx,data:{...ctx.data}}
  publicData(view)
  if(!attention(ctx,view.data,true).risks.some(r=>r.externalId===external&&r.operationId===operation))
    fail(409,'这项风险已有提案或依据已变，请重新查看项目简报','RISK_CHANGED')
  if(!short(payload.evidence)||!short(payload.suggestion))fail(400,'请写明核实依据与具体改进建议','INVALID_INPUT')
}
