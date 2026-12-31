import {scenarioText} from './scenario-data.ts'
import {regressions} from './reuse.ts'
import {hit,type Snapshot,type Entity,type Requirement,type Task} from './model.ts'

export type Entry = {
  category: string, id:string, title:string, label:string, details:string[], date?:string,
  route?:string, req?:Requirement, task?:Task, decision?:Entity, links?:string[], tab?:number, commentId?:string
}
const notes=(...values:unknown[])=>values.flatMap(v=>typeof v==='number'?[String(v)]:typeof v==='string'&&v.trim()?[v]:[])
// Built only from the current member's project snapshot. Searching another
// term reuses these entries, but a new snapshot always replaces them.
export function projectEntries(data:Snapshot){
  const rows:Entry[]=[]
  const requirements=new Map(data.requirements.map(r=>[r.id,r]))
  for(const p of data.proposals){
    const req=requirements.get(p.req)
    rows.push({category:'提案',id:p.id,title:p.title,label:p.state,route:'ideas',date:p.updated,req,
      details:notes(p.req,p.desc,p.observation,p.reason,p.evidence,p.target,p.guardrail,p.window,p.author,p.source)})
    for(const review of p.reviews??[])rows.push({category:'复盘',id:p.id,title:p.title,label:review.decision,route:'ideas',date:review.time,
      req,details:notes(p.req,review.assessment,review.result,review.evidence,review.limitations,review.guardrail,
        review.guardrailEvidence,review.causalEvidence,review.actual,review.guardrailActual,review.by,
        data.releases.find(v=>v.id===review.release)?.build)})
  }
  for(const req of data.requirements){
    rows.push({category:'需求',id:req.id,title:req.title,label:req.version?req.stage:req.state,req,date:req.updated,
      details:notes(req.source,req.version,req.desc,req.design,req.baseline,...(req.criteria??[]),req.acceptance?.evidence,req.reason,
        ...(req.attachments??[]).map((a:any)=>a.name),req.guide?.why,req.guide?.change,
        ...(req.guide?.points??[]),...(req.guide?.cases??[]).flat(),req.guide?.acceptance)})
    for(const old of req.history??[])rows.push({category:'历史修订',id:req.id,title:old.title,label:'修订 '+old.revision,req,date:old.time,tab:2,
      details:notes(old.desc,old.version,old.design,old.baseline,...(old.criteria??[]),old.guide?.why,old.guide?.heading,old.guide?.change,...(old.guide?.points??[]),...(old.guide?.cases??[]).flat(),old.guide?.acceptance)})
    for(const comment of req.comments)rows.push({category:'讨论',id:req.id,title:req.title,label:comment.by,req,date:comment.time,tab:1,
      commentId:comment.id,details:notes(comment.body)})
    for(const s of req.scenarios??[])rows.push({category:'操作场景',id:s.task,title:s.criterion,label:s.build,req,date:s.time,
      task:req.tasks.find(t=>t.id===s.task),details:notes(req.id,s.code,s.build,scenarioText(s))})
    for(const task of req.tasks){
      // A task can be found before the first commit. Direct execution is
      // already represented by the requirement itself.
      if(!task.direct)rows.push({category:'子任务',id:task.id,title:task.title,label:task.state,date:task.updated,req,task,
        details:notes(req.id,task.end,task.owner,task.desc,...(task.criteria??[]))})
      for(const s of task.signals??[])rows.push({category:'开发记录',id:task.id,title:task.title,label:s.event.kind,date:s.time,req,task,
        details:notes(req.id,s.event.code,s.event.build,s.event.pr,s.event.status,s.by)})
      for(const round of task.rounds??[])rows.push({category:'交付与验证',id:task.id,title:task.title,label:'第 '+round.round+' 轮',date:round.time,req,task,
        details:notes(req.id,round.code,round.build,round.evidence,round.verdict,round.repo,round.environment,round.by,round.tester,
          ...(round.basis??[]).flatMap((b:any)=>[b.criterion,b.api,b.schema,b.environment]),
          ...(round.changes??[]).flatMap((c:any)=>[c.from,c.to,c.reason]),...(round.checks??[]).map((c:any)=>c.verdict),
          ...(round.invalidations??[]).map((c:any)=>c.reason),...(round.feedback??[]).map((c:any)=>c.reason))})
    }
  }
  for(const decision of data.decisions){
    const req=requirements.get(decision.req)
    if(req)rows.push({category:'决策',id:decision.id,title:decision.title,label:decision.supersededBy?'已被 '+decision.supersededBy+' 替代':decision.state,
      req,decision,date:decision.resolvedAt||decision.time,details:notes(req.id,decision.answer,decision.rationale,decision.reason,decision.against,decision.evidence,
        decision.resolutionEvidence,decision.review,decision.supersedes,...(decision.options??[]),
        ...(decision.followups??[]).map((a:any)=>a.reason))})
  }
  for(const b of data.bugs){
    for(const round of regressions(b.rounds??[]))rows.push({category:'回归案例',id:b.id,title:b.title,label:'第 '+round.round+' 轮 · 复测通过',route:'bugs',date:round.testedAt,
      req:requirements.get(b.req),details:notes(b.req,b.task,round.build,round.code,round.verdict,b.desc,b.expect)})
    rows.push({category:'缺陷',id:b.id,title:b.title,label:b.state,route:'bugs',date:b.updated,
    req:requirements.get(b.req),details:notes(b.req,b.task,b.desc,b.expect,...(b.observations??[]).flatMap((o:any)=>[o.build,o.detail]),...(b.rounds??[]).flatMap((r:any)=>[r.code,r.build,r.fix,r.verdict]))})
  }
  for(const v of data.releases)rows.push({category:'发布',id:v.id,title:v.version,label:v.build,route:'versions',date:v.time||v.releasedAt,
    links:v.requirements,details:notes(...(v.requirements??[]),v.audience,v.flags,v.note,v.migration,v.rollbackEvidence)})
  return rows.sort((a,b)=>(Date.parse(b.date||'')||0)-(Date.parse(a.date||'')||0))
}

export function searchEntries(rows:Entry[],query:string,related=''){
  const key=query.trim().toLowerCase()
  const exact:Entry[]=[],others:Entry[]=[]
  for(const row of rows){
    if(related&&row.req?.id!==related&&!row.links?.includes(related))continue
    if(key&&row.id.toLowerCase()===key)exact.push(row)
    else if(!key||hit(key,row.id,row.title,row.label,row.category,...row.details))others.push(row)
  }
  return exact.concat(others)
}

export function projectHistory(data:Snapshot,query:string,related=''){
  return searchEntries(projectEntries(data),query,related)
}
