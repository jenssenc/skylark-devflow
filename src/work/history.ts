import {hit,type Snapshot,type Entity,type Requirement,type Task} from './model.ts'

export type Entry = {
  category: string, id:string, title:string, label:string, details:string[], date?:string,
  route?:string, req?:Requirement, task?:Task, decision?:Entity
}
const notes=(...values:unknown[])=>values.filter((v):v is string=>typeof v==='string'&&!!v.trim())
// Build this index from the current member's detached project view only. A
// switch of project destroys the whole view, including the query and results.
export function projectHistory(data:Snapshot,query:string){
  const rows:Entry[]=[]
  const requirements=new Map(data.requirements.map(r=>[r.id,r]))
  for(const p of data.proposals){
    rows.push({category:'提案',id:p.id,title:p.title,label:p.state,route:'ideas',date:p.updated,
      details:notes(p.req,p.desc,p.observation,p.reason,p.evidence)})
    for(const review of p.reviews??[])rows.push({category:'复盘',id:p.id,title:p.title,label:review.decision,route:'ideas',date:review.time,
      details:notes(p.req,review.assessment,review.result,review.evidence,review.limitations)})
  }
  for(const req of data.requirements){
    rows.push({category:'需求',id:req.id,title:req.title,label:req.version?req.stage:req.state,req,date:req.updated,
      details:notes(req.source,req.version,req.desc,req.design,req.baseline,...(req.criteria??[]),req.acceptance?.evidence,req.reason)})
    for(const task of req.tasks){
      for(const round of task.rounds??[])rows.push({category:'交付与验证',id:task.id,title:task.title,label:'第 '+round.round+' 轮',date:round.time,req,task,
        details:notes(req.id,round.code,round.build,round.evidence,round.verdict,...(round.checks??[]).map((c:any)=>c.verdict),
          ...(round.invalidations??[]).map((c:any)=>c.reason),...(round.feedback??[]).map((c:any)=>c.reason))})
    }
  }
  for(const decision of data.decisions){
    const req=requirements.get(decision.req)
    if(req)rows.push({category:'决策',id:decision.id,title:decision.title,label:decision.supersededBy?'已被 '+decision.supersededBy+' 替代':decision.state,
      req,decision,date:decision.resolvedAt||decision.time,details:notes(req.id,decision.answer,decision.rationale,decision.reason,decision.against,decision.evidence,
        decision.resolutionEvidence,decision.review,decision.supersedes,...(decision.options??[]))})
  }
  for(const b of data.bugs)rows.push({category:'缺陷',id:b.id,title:b.title,label:b.state,route:'bugs',date:b.updated,
    details:notes(b.req,b.task,b.desc,b.expect,...(b.rounds??[]).flatMap((r:any)=>[r.code,r.fix,r.verdict]))})
  for(const v of data.releases)rows.push({category:'发布',id:v.versionId,title:v.version,label:v.build,route:'versions',date:v.time||v.releasedAt,
    details:notes(...(v.requirements??[]),v.audience,v.flags,v.note)})
  return rows.filter(row=>hit(query,row.id,row.title,row.label,row.category,...row.details))
    .sort((a,b)=>(Date.parse(b.date||'')||0)-(Date.parse(a.date||'')||0))
}
