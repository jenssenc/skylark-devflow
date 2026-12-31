import {z} from 'zod'
import {actions, id, kinds} from './contract.ts'
import {matchingSkills,workTopics} from './skill-match.ts'
import {workGuides} from '../base-skills.ts'

type Json = Record<string, any>
export const workQuery=z.strictObject({kind:z.enum(kinds),id,sentComment:z.uuid().optional()})
  .refine(row=>!row.sentComment||row.kind==='requirement',{path:['sentComment']})
export type WorkQuery=z.infer<typeof workQuery>
export const taskFilters=z.strictObject({
  kind:z.enum(kinds).optional(), action:z.enum(actions).optional(), version:id.optional(), state:id.optional(),
  watch:z.boolean().optional(), claimable:z.boolean().optional(), cursor:z.int().nonnegative().optional(), limit:z.int().min(1).max(100).optional(),
})
const flag=z.enum(['true','false']).transform(value=>value==='true')
const integer=z.string().regex(/^\d+$/).transform(Number)
export const taskQuery=taskFilters.extend({watch:flag.optional(),claimable:flag.optional(),cursor:integer.optional(),limit:integer.optional()}).pipe(taskFilters)

export function currentDecision(row:Json) {
  return row.state==='已解决' && typeof row.answer==='string' && !!row.answer.trim() && !row.obsolete && !row.supersededBy
}

export function workDetail(data: Json, kind: string, id: string) {
  const queued = data.queue.find((q:Json) => q.kind === kind && q.id === id)
  const req = kind === 'requirement'
    ? data.requirements.find((r:Json) => r.id === id)
    : kind === 'task'
      ? data.requirements.find((r:Json) => r.id === queued?.req || r.tasks?.some((t:Json) => t.id === id))
      : data.requirements.find((r:Json) => r.id === (queued?.req ?? data.bugs.find((b:Json) => b.id === id)?.req))
  const item = kind === 'requirement' ? req : kind === 'task' ? req?.tasks?.find((task:Json)=>task.id===id) :
    (kind === 'bug' ? data.bugs : data.maintenance).find((entry:Json)=>entry.id===id)
  if (!item) return null
  const decisions = data.decisions.filter((x:Json) => x.req === req?.id &&
    (kind === 'requirement' || (!x.tasks?.length && !x.task) || x.tasks?.includes(id) || x.task === id))
  const last=data.handoffs.findLast((x:Json)=>x.workId===id&&x.kind===kind)
  const latest=data.runs.findLast((x:Json)=>x.workId===id&&x.kind===kind)
  const summarizeRun=(r:Json)=>({id:r.id,agent:r.agent,action:r.action,state:r.state,round:r.round,
    progress:r.progress||'',next:r.next||'',risk:r.risk||'',reason:r.reason||'',
    heartbeatAt:r.heartbeatAt||'',expiresAt:r.expiresAt||'',updated:r.updated||''})
  const brief={current:item.state??item.stage,delivery:item.build??null,progress:latest?.progress||last?.summary||null,
    next:queued?.reason||latest?.next||last?.next||null,latestEvent:item.signals?.at(-1)?.event??null,
    ...(latest ? {run:summarizeRun(latest)} : {}),
    decisions:decisions.filter(currentDecision).map((x:Json)=>({id:x.id,answer:x.answer})),
    waiting:(item.dependencies??[]).filter((t:Json)=>t.state!=='已完成').map((t:Json)=>t.id)}
  let taskRuns:Record<string,Json>|undefined
  if(kind==='requirement' && req.tasks?.length && data.runs.length){
    const latestByTask=new Map<string,Json>()
    for(const run of data.runs)if(run.kind==='task')latestByTask.set(run.workId,run)
    taskRuns=Object.fromEntries(req.tasks.flatMap((task:Json)=>{
      const run=latestByTask.get(task.id)
      return run ? [[task.id,summarizeRun(run)]] : []
    }))
  }
  // A PM can review an unscheduled requirement outside the execution queue.
  const action=queued?.action ?? (kind==='requirement'?item.reviewStep:undefined)
  const parent=kind==='requirement'?undefined:req
  const handoff=data.handoffs.some((h:Json)=>h.kind===kind && h.workId===id && h.action===action)
  const topics=workTopics(kind,action,item,parent,handoff || (latest?.action===action && !!latest?.conflicts?.length))
  const guides=data.baseSkills ? workGuides(kind,action,topics) : []
  const skills=matchingSkills(data.skills ?? [],item,parent,action,topics)
  // Keep custom grants and legacy summaries. Built-ins are already routed
  // through baseSkills, even if the agent also has a metered installation.
  // Steps without a role or keywords are available only through get_skill.
  if(queued?.action==='develop')skills.push(...(data.skills ?? []).filter((s:Json)=>
    !s.builtin && !s.triggers?.length && (s.scope!=='项目' || !s.instructions?.length)))
  return {item, queue:queued ?? null,brief,...(data.mentions&&{mentions:data.mentions.filter((entry:Json)=>
    entry.source?entry.kind===kind&&entry.id===id:entry.id===req?.id)}), ...(req && kind !== 'requirement' ? {requirement:{id:req.id,revision:req.revision,
    title:req.title,desc:req.desc,version:req.version,criteria:req.criteria,ends:req.ends}} : {}),
    ...(taskRuns && Object.keys(taskRuns).length ? {taskRuns} : {}),
    ...(skills.length || queued?.action==='develop' ? {skills} : {}),
    ...(guides.length && {baseSkills:guides}),
    decisions, handoffs:data.handoffs.filter((x:Json) => x.workId === id && x.kind===kind)}
}

export function assignedDecisions(data:Json, name:string, requested:readonly string[]) {
  if(!data.decisions.length)return []
  const assigned=new Map<string,Set<string>>()
  for(const item of data.queue){
    if(item.owner!==name || item.mode!=='auto' || item.paused ||
       (item.action!=='plan' && item.action!=='develop') || !requested.includes(item.action))continue
    const requirement=item.req??item.id
    const tasks=assigned.get(requirement)
    if(tasks)tasks.add(item.id)
    else assigned.set(requirement,new Set([item.id]))
  }
  return data.decisions.filter((row:Json)=>{
    const tasks=assigned.get(row.req)
    if(!tasks || row.canAcknowledge===false || row.acknowledgedAt || !currentDecision(row))return false
    return (!row.tasks?.length && !row.task) || tasks.has(row.task) || row.tasks?.some((id:string)=>tasks.has(id))
  })
}

function readableList(d: Json, watch=false): Json[] {
  const rows: Json[] = []
  const versions=new Map<string,string>()
  for (const r of d.requirements ?? []) {
    versions.set(r.id,r.version)
    if (watch && (r.state!=='已排期' || !r.version || ['已验收','已上线'].includes(r.stage))) continue
    if (!watch || r.watchable) rows.push({ kind:'requirement', id:r.id, title:r.title, revision:r.revision, state:r.stage ?? r.state,
      version:r.version ?? '', end:'', owner:r.owner ?? '', claimable:false, reason:'仅查阅授权' })
    for (const t of r.tasks ?? []) {
      if (watch && !t.watchable) continue
      rows.push({ kind:'task', id:t.id, req:r.id, title:t.title, revision:t.revision, state:t.state,
        version:r.version ?? '', end:t.end ?? '', owner:t.owner ?? '', claimable:false, reason:'仅查阅授权' })
    }
  }
  for (const b of d.bugs ?? []) {
    if (watch && !b.watchable) continue
    rows.push({ kind:'bug', id:b.id, ...(b.req ? {req:b.req} : {}), title:b.title, revision:b.revision, state:b.state,
      version:versions.get(b.req) ?? b.version ?? '', end:'', owner:b.owner ?? '', claimable:false, reason:'仅查阅授权' })
  }
  return rows
}
// A developer can have read access to Bugs but no permission to fix them.
// Use only the scoped snapshot and prefer the server's queue verdict over a
// read-only row. An alert must never become a claim or expose another inbox.
export function watchList(d:Json, name:string, scopes:string[]) {
  if (d.policies[0]?.paused) return []
  const rows = new Map<string,Json>()
  for (const item of [...readableList(d,true),...d.queue]) rows.set(item.kind+'/'+item.id,item)
  return [...rows.values()].filter(item=>scopes.includes(item.kind) && !item.paused &&
    (!item.owner || item.owner===name) && ['待领取','待返工','复测驳回'].includes(item.state))
}
export function watchScopes(capabilities:string[]) {
  const has = (...cs:string[]) => cs.some(c=>capabilities.includes(c))
  const read = has('read','report','request','schedule','accept')
  return [read || has('plan','develop') ? 'requirement' : '', read || has('develop') ? 'task' : '',
    read || has('fix') ? 'bug' : ''].filter(Boolean)
}

export function taskPage(data:Json, filters:Json, capabilities:string[], name:string) {
  const scopes=watchScopes(capabilities)
  const readOnly=!actions.some(action=>capabilities.includes(action))
  const source:Json[]=filters.watch ? watchList(data,name,scopes) :
    readOnly && filters.claimable!==true && !filters.action && !data.queue.length ? readableList(data) : data.queue
  const counts:Record<string,number>={requirement:0,task:0,bug:0,maintenance:0}
  const offset=filters.cursor??0, limit=filters.limit??30
  const items:Json[]=[]
  let total=0
  for(const row of source){
    if(filters.kind && row.kind!==filters.kind || filters.version && row.version!==filters.version ||
       filters.state && row.state!==filters.state || filters.action && row.action!==filters.action ||
       filters.claimable!==undefined && row.claimable!==filters.claimable)continue
    if(total>=offset && items.length<limit)items.push(row)
    counts[row.kind]++
    total++
  }
  const end=offset+limit
  let mentions=filters.watch?data.mentions:undefined
  if(mentions&&filters.kind)mentions=mentions.filter((entry:Json)=>(entry.kind??'requirement')===filters.kind)
  if(mentions&&filters.version){
    const visible=new Set(data.requirements.filter((req:Json)=>req.version===filters.version).map((req:Json)=>req.id))
    for(const issue of data.bugs??[])if(visible.has(issue.req)||issue.version===filters.version)visible.add(issue.id)
    mentions=mentions.filter((entry:Json)=>visible.has(entry.id))
  }
  return {items,total,nextCursor:end<total?end:null,...(filters.watch && {paused:!!data.policies[0]?.paused,scopes,...(mentions?.length&&{mentions})}),counts}
}
