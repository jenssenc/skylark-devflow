import type { Context } from '../core.ts'
import type { KnowledgeView } from '../../src/knowledge.ts'
import { linkedIssues } from './autonomy.ts'
import { conflict,deny,digest,type Row,type Work } from './queue.ts'

// A suggestion is a projection of the original facts. Its identity survives
// retries and added rounds, while the evidence fingerprint changes with them.
export function lessons(ctx:Context,req:Row){
  const problems=new Map<string,{title:string,sources:Set<string>,count:number,workId:string}>()
  function record(key:string,title:string,source:string,occurrences=1,workId:string=req.id){
    const entry=problems.get(key)??{title,sources:new Set<string>(),count:0,workId}
    if(!entry.sources.has(source))entry.count+=occurrences
    entry.sources.add(source)
    problems.set(key,entry)
  }
  for(const t of [...req.tasks,...linkedIssues(ctx,req)]){
    for(const d of t.rounds??[]){
      if(d.pass===false)record('verify/'+t.id,t.id+' 多轮验证未通过',t.id+' 第 '+d.round+' 轮',1,t.id)
      for(const f of d.feedback??[])record('return/'+t.id+'/'+digest(f.criterion),t.id+' 同一条款反复退回',t.id+' 第 '+d.round+' 轮',1,t.id)
    }
  }
  for(const candidate of req.autonomy.candidates){
    const back=candidate.providerReturn
    if(back)record('provider/'+back.id,back.id+' 多次被审查或构建退回','来源 '+back.eventId,1,back.id)
    for(const review of [...(candidate.reviewHistory??[]),candidate.review].filter(Boolean)){
      for(const check of review.checks??[])if(check.pass===false)record('clause/'+check.id,
        '组合回归重复失败 · '+check.id,'回归 '+review.runId)
    }
  }
  for(const run of ctx.data.runs){
    if(run.orderId===req.id&&(run.failedAt||run.state==='已失败')&&run.category)record(
      ['run',run.workId,run.step,run.category].join('/'),run.workId+' 同一步骤重复失败 · '+run.category,'运行 '+run.id,1,run.workId)
  }
  // Decisions are appended in creation order. Keep the original id for the
  // first set of options. A different choice or a reversal has its own basis.
  const firstChoices=new Map<string,string>()
  for(const d of ctx.data.decisions)if(d.req===req.id&&!d.informational&&d.title){
    const key='decision/'+digest(d.title.trim())
    const choices=digest(JSON.stringify([d.options.toSorted(),d.supersedes||'']))
    if(!firstChoices.has(key))firstChoices.set(key,choices)
    const group=firstChoices.get(key)===choices?key:key+'/'+choices
    // Only changes to the decision itself invalidate a saved replay. Pinning
    // the question or changing its position should not do so.
    const result=d.supersededBy?' · 已改判':d.state==='已解决'?' · 已解决':''
    record(group,'同题决定反复出现','决定 '+d.id+result)
  }
  for(const m of ctx.data.maintenance)if(m.incident?.req===req.id&&m.incident.resolution?.kind!=='false_alarm'){
    record('incident/'+m.id,m.id+' 同一故障多次触发',m.id+' · '+m.incident.occurrences+' 次',m.incident.occurrences,m.id)
  }
  const library:KnowledgeView|undefined=ctx.data.knowledge
  return [...problems].flatMap(([key,entry])=>{
    if(entry.count<2)return []
    const hash=digest(JSON.stringify([ctx.projectId,req.id,key]))
    const id=[hash.slice(0,8),hash.slice(8,12),'8'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-')
    const advice:Row|undefined=req.autonomy.suggestions?.[id]?.at(-1)
    const all=[...entry.sources].sort()
    if(advice)all.push('改进建议 '+advice.runId+' · '+advice.evidence)
    const fingerprint=digest(JSON.stringify([all,advice?.revision]))
    const draft=library?.drafts.find(d=>d.id===id&&d.authorId===ctx.actor.id)
    const published=library?.records.find(d=>d.id===id)
    const snapshot=(draft??published)?.lesson
    return [{id,req:req.id,workId:entry.workId,advice,title:entry.title.slice(0,140),count:entry.count,sources:all.slice(-20),fingerprint,
      rev:published?.rev??0,draftRev:draft?.draftRev??0,updated:!!snapshot&&fingerprint!==snapshot.fingerprint,
      recurrence:published?.lesson?Math.max(0,entry.count-published.lesson.count):null}]
  })
}

// The assignee can recommend an improvement on the current work only. Never
// send another person's draft, a historical decision body or editing rights.
export function topics(ctx:Context,w:Work){
  const req=w.req??(w.item.incident&&ctx.data.requirements.find(r=>r.id===w.item.incident.req))
  if(!req?.autonomy)return []
  return lessons(ctx,req).filter(s=>s.workId===w.item.id).map(s=>({id:s.id,title:s.title,count:s.count,fingerprint:s.fingerprint}))
}
export function improve(ctx:Context,w:Work,run:Row,p:Row){
  const req=w.req??(w.item.incident&&ctx.data.requirements.find(r=>r.id===w.item.incident.req))
  if(!req?.autonomy)return deny()
  const issue=topics(ctx,w).find(s=>s.id===p.id&&s.fingerprint===p.fingerprint)
  if(!issue)return conflict('建议来源已变化，请重新读取本次工作依据')
  const history:Row[]=(req.autonomy.suggestions??={})[issue.id]??=[]
  const last=history.at(-1)
  if(last?.byId===ctx.actor.id&&last.suggestion===p.suggestion&&last.evidence===p.evidence&&last.kind===p.kind)return {id:issue.id,revision:last.revision}
  const revision=history.length+1
  history.push({kind:p.kind,suggestion:p.suggestion,evidence:p.evidence,revision,byId:ctx.actor.id,runId:run.id,at:ctx.now})
  ctx.emit('workflow.improve',{id:w.item.id,revision:w.item.revision})
  return {id:issue.id,revision}
}
