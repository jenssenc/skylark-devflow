import {permitsDuty} from '../src/roles.ts'
import {z} from 'zod'
import {fail,type Actor,type Context} from './core.ts'
import {publicData} from './automation/index.ts'
import {canReceive,record} from './work/model.ts'

const reference=z.strictObject({id:z.string().trim().min(1).max(128),revision:z.int().positive()})
const unavailable=()=>fail(404,'当前决定不可用','NOT_FOUND')

const manage=reference.extend({
  action:z.enum(['转交','请补证','提交补证','推迟','恢复裁决','置顶','取消置顶']),
  reason:z.string().trim().min(1).max(4000),person:z.string().trim().min(1).max(64).optional(),
  revisitAt:z.iso.datetime({offset:true}).optional(),
})
const humanPM=(m:Actor)=>permitsDuty(m,'decide','pm')&&canReceive(m,'decision.resolve')
const canSupply=(m:Actor)=>canReceive(m,'decision.manage',{action:'提交补证'})
function canDecide(ctx:Context,d:Record<string,any>,transfer=false){
  // An inactive assignee can be replaced explicitly. This does not silently
  // grant another PM the right to resolve an assigned decision.
  const replace=transfer && !ctx.data.members.some(m=>m.id===d.assignedId && humanPM(m))
  if(!humanPM(ctx.actor)||!ctx.data.members.some(m=>m.id===ctx.actor.id && humanPM(m))||
    (d.assignedId&&d.assignedId!==ctx.actor.id&&ctx.actor.role!=='admin'&&!replace)){
    fail(403,'此请求需由指定产品负责人或管理员处理','FORBIDDEN')
  }
}
export function checkDecision(ctx:Context,type:string,p:Record<string,any>){
  const refs=type==='decision.resolveGroup'?p.decisions:[p]
  if(!Array.isArray(refs))return
  for(const ref of refs){
    const d=ctx.data.decisions.find(d=>d.id===ref?.id)
    if(!d)continue
    canDecide(ctx,d)
    if(d.supplement||Date.parse(d.revisitAt)>Date.parse(ctx.now))fail(409,'请等待补证或先恢复裁决','DECISION_PENDING')
  }
}
export function manageDecision(ctx:Context,input:unknown){
  const {id,revision,action,reason,person,revisitAt}=manage.parse(input)
  const d=ctx.data.decisions.find(d=>d.id===id)
  const req=ctx.data.requirements.find(r=>r.id===d?.req)
  if(!req||!d)unavailable()
  if(d.state!=='待决策'||d.revision!==revision||['已验收','已上线'].includes(req.stage))fail(409,'请重新核对请求状态','STALE_DECISION')
  const actor=ctx.actor
  if(action!=='提交补证')canDecide(ctx,d,action==='转交')
  const target=ctx.data.members.find(m=>m.name===person)
  const conflict=()=>fail(409,'此决定已变化，请核对当前等待事项','STALE_DECISION')
  if(action==='转交'){
    if(!target||!humanPM(target))fail(400,'请指定本项目有裁决权限的在用产品负责人')
    d.assignedId=target.id;d.assignedName=target.name
  }else if(action==='请补证'||action==='推迟'){
    if(d.supplement)conflict()
    if(!revisitAt||Date.parse(revisitAt)<=Date.parse(ctx.now))fail(400,'请指定未来的复看时间')
    if(action==='请补证'){
      if(!target||!canSupply(target))fail(400,'请指定本项目有补证权限的在用成员')
      d.supplement={actorId:target.id,name:target.name,reason}
    }
    d.revisitAt=revisitAt
  }else if(action==='提交补证'||action==='恢复裁决'){
    if(action==='提交补证'&&(!d.supplement||actor.id!==d.supplement.actorId||!canSupply(actor)||
      !ctx.data.members.some(m=>m.id===actor.id&&canSupply(m))))fail(403,'仅指定成员可以提交补证','FORBIDDEN')
    if(!d.revisitAt&&!d.supplement)conflict()
    delete d.supplement;delete d.revisitAt
  }else d.pinned=action==='置顶'
  d.revision++
  d.followups??=[]
  d.followups.push({by:actor.name,byId:actor.id,time:ctx.now,action,reason,person,revisitAt,revision:d.revision})
  record(ctx,req,'decision.manage',action+' · '+d.id,{id:d.id,revision:d.revision})
  return d
}

// A project inbox entry can precede a client reconnect. Acknowledgement
// and subsequent work progress require separate evidence.
export function notifyDecision(ctx:Context,decision:Record<string,any>){
  const req=ctx.data.requirements.find(r=>r.id===decision.req)
  const owners=new Set([req.owner])
  for(const task of req.tasks){
    if(decision.ready.includes(task.id)||decision.blocked.includes(task.id))owners.add(task.owner)
  }
  decision.notices=ctx.data.members.filter(m=>m.id!==ctx.actor.id&&!m.example&&!m.disabled&&
    (m.id===decision.byId||owners.has(m.name))).map(m=>({actorId:m.id,name:m.name,kind:m.kind,
      time:ctx.now,revision:decision.revision}))
}

export function acknowledge(ctx:Context,type:string,input:unknown){
  if((type==='agent.ackDecision')!==(ctx.actor.kind==='agent'))fail(403,'请用本人身份确认','FORBIDDEN')
  const {id,revision}=reference.parse(input)
  if(ctx.actor.kind==='agent'){
    // Reuse the exact visibility rules of get_work / search_decisions on write.
    const view={...ctx,data:structuredClone(ctx.data)}
    publicData(view)
    if(!view.data.decisions.some(d=>d.id===id&&d.canAcknowledge!==false))unavailable()
  }
  const d=ctx.data.decisions.find(d=>d.id===id)
  if(!d)unavailable()
  if(ctx.actor.kind==='human'&&!d.notices?.some((n:any)=>n.actorId===ctx.actor.id))unavailable()
  if(d.state!=='已解决'||d.supersededBy||d.revision!==revision)fail(409,'请重新核对决定和修订','STALE_DECISION')
  d.receipts??=[]
  if(d.receipts.some((r:any)=>r.actorId===ctx.actor.id&&r.revision===revision))return false
  d.receipts.push({actorId:ctx.actor.id,name:ctx.actor.name,kind:ctx.actor.kind,revision,time:ctx.now})
  ctx.emit(type,{id,revision})
  return true
}
