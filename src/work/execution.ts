import type {Entity,Requirement,Snapshot,Task} from './model'

export type Activity={
  run:Entity,agentId:string,agent:string,state:string,progress:string,next:string,reason:string,
  tab:12|13|0,time?:string,req?:Requirement,task?:Task,end?:string,version?:string
}
export const agentKey=(run:Entity)=>run.agentId||run.agent||''
const live=['运行中','已暂停','状态未知','已撤销','等待中','已失败']
// The queue can offer the independent review while the original task is already complete.
export function executionState(req:Requirement,now:number){
  const s=req.executionSummary
  if(!s)return ''
  const next=s.pending?.[0]
  if(!s.previewRestored&&req.stage==='待测试'&&s.verified===false&&s.active===0&&s.build&&s.preview&&Date.parse(s.expiresAt??'')>now&&
    next?.id===req.id&&next.step==='review'&&!next.waitingUpstream)return '组合版本待独立回归 · '+s.state
  return s.state
}
export function latestRuns(runs:Entity[]){
  const byWork=new Map<string,Entity>()
  for(const run of runs)byWork.set((run.kind||'task')+'/'+run.workId,run)
  return byWork
}
// Resolve once for the reading pane and its sidebar. Older runs can lack a
// kind. For typed runs a coincident work ID must never link another object.
export function requirementLinks(req:Requirement,data:Pick<Snapshot,'bugs'|'runs'|'handoffs'>,latest:Activity[]=[]){
  const tasks=new Set(req.tasks.map(t=>t.id))
  const bugs=data.bugs.filter(b=>b.req===req.id||tasks.has(b.task))
  const issues=new Set(bugs.map(b=>b.id))
  const runs=data.runs.filter(({kind,workId})=>{
    if(!kind)return workId===req.id||tasks.has(workId)||issues.has(workId)
    return kind==='requirement'?workId===req.id:kind==='task'?tasks.has(workId):kind==='bug'&&issues.has(workId)
  })
  const notes=new Map<string,Entity[]>()
  const manual:Entity[]=[]
  const runIds=new Set(runs.map(run=>run.id))
  for(const h of data.handoffs){
    if(!h.runId){
      if(h.kind==='task'&&tasks.has(h.workId))manual.push(h)
    }else if(runIds.has(h.runId)){
      const group=notes.get(h.runId)
      if(group)group.push(h)
      else notes.set(h.runId,[h])
    }
  }
  const parent=runs.findLast(run=>run.workId===req.id&&(!run.kind||run.kind==='requirement'))
  return {bugs,runs,manual,parent,notes,latestById:new Map(latest.map(entry=>[entry.run.id,entry]))}
}
// Renewal advances the lease revision and updated timestamp. Neither is a
// milestone. Only a progress report or a matching handoff has a progress time.
export function activity(run:Entity,handoff?:Entity,now=Date.now()):Activity{
  const expired=run.state==='运行中'&&Date.parse(run.expiresAt)<=now
  const status=expired?'状态未知':run.state
  const frozen=['已暂停','状态未知','已撤销'].includes(status)||status==='已失败'&&!run.retryAt
  const tab=frozen?13:live.includes(status)?12:0
  const progress=run.progress||''
  const milestone=run.milestones?.at(-1)
  const byHandoff=handoff?.runId===run.id&&handoff?.summary===progress&&(!milestone||handoff?.time>milestone.time)
  const reported=progress&&(byHandoff?handoff?.time:milestone?.progress===progress?milestone.time:undefined)
  const state=status==='运行中'&&!progress?'已领取':status==='已完成'?'本轮已结束':status
  const reason=expired?'执行权已到期，待核对成果':run.reason||''
  return {run,agentId:agentKey(run),agent:run.agent,state,tab,progress,next:run.next||'',reason,
    time:reported||(status!=='运行中'&&run.endedAt)||run.startedAt}
}
export function executionIndex(data:Snapshot,now=Date.now()){
  const reqs=new Map<string,Requirement>()
  const tasks=new Map<string,{task:Task,req:Requirement}>()
  for(const req of data.requirements){
    reqs.set(req.id,req)
    for(const task of req.tasks)tasks.set(task.id,{task,req})
  }
  const bugs=new Map<string,Entity>()
  for(const bug of data.bugs)bugs.set(bug.id,bug)
  const maintenance=new Map(data.maintenance.map(m=>[m.id,m]))
  const notes=new Map(data.handoffs.filter(h=>h.runId).map(h=>[h.runId,h]))
  const queued=new Map((data.automationQueue??[]).map(q=>[q.kind+'/'+q.id,q]))
  const latest=latestRuns(data.runs)
  const all:Activity[]=[], byRequirement=new Map<string,Activity[]>()
  for(const [key,run] of latest){
    const bug=run.kind==='bug'?bugs.get(run.workId):undefined
    const m=run.kind==='maintenance'?maintenance.get(run.workId):undefined
    const child=tasks.get(bug?bug.task:run.workId)
    const req=child?.req??reqs.get(bug?.req??run.workId)
    const row=activity(run,notes.get(run.id),now)
    row.req=req;row.task=child?.task;row.version=req?.version||m?.version;row.end=child?.task.end||m?.end
    const q=queued.get(key)
    if(run.state==='等待中'){
      const task=child?.task
      const blocked=!!(req?.hold||req?.pendingDecisions?.length||task?.pendingDecisions?.length||task?.helper||task?.state==='待协助')
      if(!blocked){
        row.state='等待重新领取'
        row.reason=q?.reason||'待执行端重新领取'
      }
    }
    if(run.state==='已失败'&&run.retryAt){
      row.state='等待重试'
      if(q&&['等待人工处理','等待人工核对'].includes(q.reason))row.tab=13
    }
    all.push(row)
    if(req){
      const entries=byRequirement.get(req.id)??[]
      entries.push(row);byRequirement.set(req.id,entries)
    }
  }
  // Surface blocked work first, then business activity, never sort by heartbeat.
  for(const rows of byRequirement.values())rows.sort((a,b)=>b.tab-a.tab||(b.time||'').localeCompare(a.time||''))
  return {all,byRequirement,latest,queued,reqs,tasks,bugs}
}
export function activityText(row:Activity) {
  const status=row.tab===13?'待接管 · '+row.state:row.state
  return [row.run.workId,status,row.reason,row.progress||(!row.reason?'尚未报告进展':''),row.next&&'下一步 '+row.next].filter(Boolean).join(' · ')
}
export function visibleActivity(rows:Activity[],agent?:string,takeover=false){
  return rows.filter(a=>(!agent||a.agentId===agent)&&(!takeover||a.tab===13))
}
