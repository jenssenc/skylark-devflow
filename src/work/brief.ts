import {executionHeld} from './relations.ts'
import {blockerIndex,dependencyLookup} from './blockers.ts'
import {canWork,isPM,scheduled,onHold,pendingDecisions,type Person,type Requirement,type Snapshot,type Task,type Entity} from './model.ts'

export const signalNames:Record<string,string>={git:'提交',pr:'PR',ci:'CI',build:'构建',release:'发布事件'}
export const testNames:Record<string,string>={passed:'通过',failed:'失败',pending:'进行中',unknown:'未知'}
export function signalText(s:Entity){
  const e=s.event
  return [signalNames[e.kind],e.pr&&'#'+e.pr,e.code,e.build,testNames[e.status],e.files!=null&&e.files+' 个文件'].filter(Boolean).join(' · ')
}
export function candidate(t:Task){
  const events:Entity[]=(t.signals??[]).filter((s:Entity)=>s.revision===t.revision).map((s:Entity)=>s.event)
  const latest=events.at(-1)
  if(!latest)return {code:'',build:'',preview:'',evidence:'',failed:false}
  const build=events.findLast(e=>e.code===latest.code&&e.kind==='build')
  const check=events.findLast(e=>e.code===latest.code&&e.kind==='ci'&&(!e.build||e.build===build?.build))
  const ready=build?.status==='passed'
  return {code:latest.code,build:ready?build.build:'',preview:ready?build.preview??'':'',
    evidence:check?.status==='passed'&&(!build||ready)?'CI 通过 · '+check.key+' · '+check.code:'',failed:check?.status==='failed'||build?.status==='failed'}
}
export function suggestions(source:ReturnType<typeof candidate>,edits:Record<string,string>):Record<string,string>{
  if(!source.code || (edits.code??source.code)!==source.code)return {}
  if((edits.build??source.build)!==source.build)return {code:source.code}
  const {code,build,preview,evidence}=source
  return {code,build,preview,evidence}
}
export function waits(data:Snapshot,r:Requirement,t:Task,blocks=blockerIndex(data.bugs),lookup=dependencyLookup<Task>()){
  if(!r.hold&&!t.helper&&!t.pendingImpact&&!r.pendingDecisions?.length&&!t.pendingDecisions?.length&&
    !t.dependsOn?.length&&!blocks.has(r.id,t.id))return []
  const missing:string[]=[]
  for(const id of t.dependsOn??[]){
    const dep=lookup(r.tasks,id)
    if(dep?.state!=='已完成')missing.push(id+' · '+(dep?.owner||'待领取')+(dep?.pendingDecisions?.length?' 等待 '+dep.pendingDecisions.join('、'):''))
  }
  const decisions=[...(r.pendingDecisions??[]),...(t.pendingDecisions??[])].map(id=>{
    const d=data.decisions.find(q=>q.id===id)
    return id+' · '+(d?.assignedName||'产品负责人')+' 答复'
  })
  const bugs=blocks.forTask(r.id,t.id).map(b=>b.id+' · '+(b.owner||'待领取')+' '+b.state)
  return [r.hold&&r.hold.owner+' · '+r.hold.stage,t.helper&&t.helper+' 协助',t.pendingImpact&&'复核影响',...decisions,...missing,...bugs].filter(Boolean) as string[]
}
export function brief(data:Snapshot,r:Requirement,t:Task){
  const run=data.runs.findLast(a=>a.workId===t.id)
  const dec=data.decisions.findLast(d=>d.req===r.id&&d.state==='已解决'&&d.answer&&!d.obsolete&&!d.supersededBy&&
    ((!d.tasks?.length&&!d.task)||d.tasks?.includes(t.id)||d.task===t.id))
  const bug=data.bugs.find(b=>b.req===r.id&&(!b.task||b.task===t.id)&&!['已关闭','已撤销'].includes(b.state))
  const last=t.rounds?.at(-1),handoff=data.handoffs.findLast(h=>h.workId===t.id)
  const waiting=waits(data,r,t)
  const lines=[run?.progress&&'最近进展 · '+run.progress,handoff&&'最近交回 · '+handoff.summary,
    t.signals?.length&&'最近同步 · '+signalText(t.signals.at(-1)),
    last&&[last.code,last.build,last.verdict||'尚无独立验证结论'].join(' · '),dec&&dec.id+' · '+dec.answer,bug&&bug.id+' · '+bug.title+' · '+bug.state].filter(Boolean) as string[]
  const next=waiting.length?'等待 '+waiting.join('、'):t.state==='待返工'?'核对退回依据并重新交付':t.state==='待测试'?'独立验证 '+(t.build||'当前构建'):
    t.state==='待联调'?'核对联调并提测':t.state==='已完成'?'已完成':run?.next||handoff?.next||'接续 '+t.title
  return {lines,next,waiting}
}
export function parallel(data:Snapshot,user:Person,only?:Requirement){
  const blocked:{r:Requirement,t:Task,reason:string}[]=[],available:{r:Requirement,t:Task}[]=[]
  const blocks=blockerIndex(data.bugs)
  const lookup=dependencyLookup<Task>()
  const latest=new Map(data.runs.map(run=>[run.workId,run]))
  const pm=isPM(user),worker=canWork(user)
  for(const r of only?[only]:data.requirements){
    if(!scheduled(r)||['待领取','已上线','已验收'].includes(r.stage))continue
    for(const t of r.tasks){
      if(t.state==='已完成')continue
      const reasons=waits(data,r,t,blocks,lookup)
      if(reasons.length){
        if(pm||r.owner===user.name||t.owner===user.name)blocked.push({r,t,reason:reasons.join('、')})
      }else if(worker&&['待领取','进行中','待返工'].includes(t.state)&&(!t.owner||t.owner===user.name)&&
          !onHold(r)&&!executionHeld(latest.get(t.id),user.name))available.push({r,t})
    }
  }
  return {blocked,available}
}
export function decisionQueue(data:Snapshot,user:Person){
  return pendingDecisions(data,user).map(({decision:d,ready})=>({d,ready}))
}
