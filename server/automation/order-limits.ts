import type {Context} from '../core.ts'
import type {Policy} from './contract.ts'
import type {Row,Work} from './queue.ts'

// Occupied wall time is a per-run allowance, distinct from measured activity
// and human effort. Reserve each concurrent lease up to its actual deadline.
export function orderConsumption(runs:Row[],req:Row,asOf:number){
  let spent=0,reserved=0,missing=0,active=0,failures=0,same=0
  let rework=req.autonomy.candidates.filter((c:Row)=>c.providerReturn).length
  const errors=new Map<string,number>()
  for(const r of runs){
    const start=Date.parse(r.startedAt),running=r.state==='运行中'
    const end=running?asOf:Date.parse(r.endedAt)
    const deadline=Date.parse(r.deadline)
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||running&&!Number.isFinite(deadline))missing++
    else {
      spent+=Math.min(end,Number.isFinite(deadline)?Math.max(start,deadline):end)-start
      if(running)reserved+=Math.max(0,deadline-asOf)
    }
    if(running)active++
    if(r.outcome==='驳回')rework++
    else if(r.failedAt||r.state==='已失败'){
      failures++
      if(r.failureKey){
        const count=(errors.get(r.failureKey)??0)+1
        errors.set(r.failureKey,count);same=Math.max(same,count)
      }
    }
  }
  return {spent,reserved,missing,active,failures,rework,same}
}
export type Consumption=ReturnType<typeof orderConsumption>
export const balanceInUse='等待核对上一步实际费用'
export const exclusiveWait='独占资源仍在使用或原作业尚未核清'
export function cumulativeStop(rules:Policy,observed:Consumption){
  const l=rules.orderLimits
  if(!l)return ''
  if(l.totalMinutes&&observed.missing)return '整单缺少可核对的占用时间'
  if(l.totalMinutes&&observed.spent>=l.totalMinutes*60000)return '整单累计执行时长已达上限'
  if(l.sameFailure&&observed.same>=l.sameFailure)return '同一步骤反复出现相同错误，等待协调负责人核对'
  if(l.maxFailures!=null&&observed.failures>l.maxFailures)return '整单执行失败次数超限，等待人工核对'
  if(l.maxRework!=null&&observed.rework>l.maxRework)return '整单质量返工次数超限，等待人工核对'
  return ''
}
export function remainingTime(ctx:Context,req:Row,rules:Policy){
  const minutes=rules.orderLimits?.totalMinutes
  if(!minutes||!req?.autonomy)return Infinity
  const used=orderConsumption(ctx.data.runs.filter(r=>r.orderId===req.id),req,Date.parse(ctx.now))
  return used.missing?0:Math.max(0,minutes*60000-used.spent-used.reserved)
}
// Ordinary resource overlaps remain advisory. Only a project-approved exact
// label can block a new autonomous job. An expired lease is not proof of exit.
export function allocationReason(ctx:Context,w:Work,rules:Policy,resources:string[]=[]){
  // A metered order assigns the remaining balance to just one lease. The
  // project queue must show the same wait even before a worker comes online.
  if(w.req?.autonomy?.budget&&ctx.data.runs.some(r=>r.orderId===w.req!.id&&r.state==='运行中'))
    return balanceInUse
  const limits=rules.orderLimits
  if(!limits||!w.req?.autonomy&&!w.item.routine&&!w.item.incident)return ''
  if(w.req?.autonomy){
    if(limits.maxConcurrent&&ctx.data.runs.filter(r=>r.orderId===w.req!.id&&r.state==='运行中').length>=limits.maxConcurrent)return '整单并发额度已用完'
    if(remainingTime(ctx,w.req,rules)<1000)return '整单剩余时间已分配，等待在途工作交回或调整限额'
  }
  if(limits.exclusive?.length){
    const normalize=(s:string)=>s.trim().toLowerCase()
    const exclusive=new Set(limits.exclusive.map(normalize))
    const labels=new Set([...w.item.resources??[],...resources].map(normalize).filter(s=>exclusive.has(s)))
    if(labels.size&&ctx.data.runs.some(r=>['运行中','状态未知','已暂停','已撤销'].includes(r.state)&&
      r.resources?.some((name:string)=>labels.has(normalize(name)))))return exclusiveWait
  }
  return ''
}
