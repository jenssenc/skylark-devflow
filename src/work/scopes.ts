import type {Requirement, Task} from './model'

export type Scope = {worktree?:string, resources?:string[], resourceUntil?:string}
export type ScopeRecord = Scope & {id:string,owner:string,resourceRevision:number}
export type Agreement = {id:string,by:string,time:string,state:'协商中'|'已解除',reason:string,common:string[],left:ScopeRecord,right:ScopeRecord}
export const scopeLabels=(s:Scope)=>[...(s.worktree?['工作树/'+s.worktree]:[]),...s.resources??[]]
export const expired=(t:Scope,now=Date.now())=>!!t.resourceUntil&&!(Date.parse(t.resourceUntil)>now)
const normal=(s:string)=>s.trim().toLowerCase()
export function occupying(t:Task,now=Date.now()) {
  return !!t.owner && t.state!=='已完成' && !expired(t,now) && !!scopeLabels(t).length
}
// A worktree is its own namespace. A free-form label cannot impersonate it.
export function overlaps(reqs:Requirement[],id:string,resources:string[],worktree='',now=Date.now()) {
  const wanted=new Set(resources.map(normal).filter(Boolean))
  const tree=normal(worktree)
  if (!tree&&!wanted.size) return []
  return reqs.filter(r=>r.version&&r.state==='已排期'&&!['已验收','已上线'].includes(r.stage)).flatMap(r=>r.tasks
    .filter(t=>t.id!==id&&occupying(t,now)).flatMap(task=>{
      const common=(task.resources??[]).filter(v=>wanted.has(normal(v)))
      if (tree&&tree===normal(task.worktree??'')) common.unshift('工作树/'+task.worktree)
      return common.length?[{task,common:[...new Set(common)]}]:[]
    }))
}
const same=(side:ScopeRecord,t:Task)=>side.id===t.id&&side.owner===t.owner&&(side.resourceRevision??0)===(t.resourceRevision??0)
export function latestAgreement(t:Task,peer:Task) {
  const last=t.negotiations?.findLast(a=>a.left.id===peer.id||a.right.id===peer.id)
  if(last&&(same(last.left,t)&&same(last.right,peer)||same(last.right,t)&&same(last.left,peer)))return last
}
export function scopeConflicts(reqs:Requirement[],t:Task,now=Date.now()) {
  if(!occupying(t,now))return []
  return overlaps(reqs,t.id,t.resources??[],t.worktree,now).map(row=>({...row,agreement:latestAgreement(t,row.task)}))
}
export function localDeadline(until?:string) {
  if(!until||!Number.isFinite(Date.parse(until)))return ''
  return new Date(Date.parse(until)+8*3600_000).toISOString().slice(0,16)
}
