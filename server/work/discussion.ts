import {hasDuty} from '../../src/roles.ts'
import {z} from 'zod'
import type {Context} from '../core.ts'
import {allow,check,contentRevision,ensure,requirement,revision,stamp} from './model.ts'
import {discussionMentions} from '../automation/contract.ts'

export function commentReferences(ctx:Context,body:string,input:unknown,mentions:{start:number,end:number}[]=[]){
  if(input===undefined)return {}
  allow(ctx.actor.kind==='human')
  const parsed=discussionMentions.safeParse(input)
  check(parsed.success,'请从当前项目选择引用，每条最多引用 32 次')
  if(!parsed.data.length)return {}
  const ids=new Set(ctx.data.bugs.map(bug=>bug.id))
  for(const req of ctx.data.requirements){
    ids.add(req.id)
    for(const task of req.tasks)ids.add(task.id)
  }
  let previous=0
  for(const {id,start,end} of parsed.data){
    check(ids.has(id),'引用不在当前项目，请重新选择')
    check(start>=previous&&end<=body.length&&body.slice(start,end)==='#'+id&&
      !mentions.some(target=>target.start<end&&start<target.end),'引用位置与正文不符，请重新选择')
    previous=end
  }
  return {references:parsed.data}
}
const id=z.string().trim().min(1).max(128)
const input=z.strictObject({id,revision:z.int().positive(),comment:id,
  kind:z.enum(['任务','决策','答复','缺陷','验收条件','协助','排期','交付依据']),
  target:id.optional(),targetRevision:z.int().positive().optional(),end:id.optional(),helper:id.optional(),version:id.optional(),
  expected:z.string().trim().max(4000).optional(),answer:z.string().trim().max(1000).optional()})

// Resolve immutable source text on the server. Nested commands enforce the
// same grants, revisions and holds within the original project transaction.
export function convert(ctx:Context,raw:unknown){
  allow(ctx.actor.kind==='human')
  const p=input.parse(raw),r=requirement(ctx,p.id)
  contentRevision(r,p.revision)
  const c=r.comments.find(c=>c.id===p.comment)
  check(c,'未找到本需求的原讨论')
  const task=p.target&&p.kind!=='答复'?r.tasks.find(t=>t.id===p.target):undefined
  if(p.target && p.kind!=='答复'){
    check(task&&['协助','交付依据','决策','缺陷'].includes(p.kind),'请选择本需求的任务')
    revision(task,p.targetRevision)
  }
  const key=p.kind+'/'+(p.target??'')
  ensure(!c.links?.some(x=>x.key===key),'这条讨论已处理，请直接打开关联记录')
  const title=c.body.split('\n')[0].trim().slice(0,240)
  const parent={req:r.id,revision:r.revision}
  let result
  switch(p.kind){
    case '任务': result=ctx.dispatch('task.create',{...parent,title,end:p.end??(r.ends.length===1?r.ends[0]:'通用'),
      key:'discussion/'+c.id,desc:c.body===title?'':c.body});break
    case '决策': result=ctx.dispatch('decision.create',{...parent,title,reason:c.body===title?'':c.body,
      task:task?.id,informational:!task});break
    case '答复': {
      const decision=ctx.data.decisions.find(d=>d.req===r.id&&d.id===p.target)
      check(decision,'请选择同一需求的待决策问题')
      result=ctx.dispatch('decision.resolve',{id:decision.id,revision:p.targetRevision,answer:p.answer??c.body,evidence:'讨论 '+c.id});break
    }
    case '缺陷': result=ctx.dispatch('bug.create',{req:r.id,task:task?.id,title,desc:c.body,build:task?.build,
      expect:p.expected??(task?.criteria?.length?task.criteria:r.criteria)?.join('\n'),evidence:'讨论 '+c.id});break
    case '验收条件': {
      check(!r.criteria?.includes(c.body),'已是本需求的验收条件')
      result=ctx.dispatch('requirement.edit',{id:r.id,revision:r.revision,criteria:[...r.criteria??[],c.body]});break
    }
    case '排期': result=ctx.dispatch('requirement.schedule',{id:r.id,revision:r.revision,version:p.version});break
    case '协助': {
      check(task||!r.tasks.length,'请选择需要协助的任务')
      result=task?ctx.dispatch('task.assist',{id:task.id,revision:task.revision,reason:c.body,helper:p.helper})
        :ctx.dispatch('requirement.assist',{id:r.id,revision:r.revision,reason:c.body,helper:p.helper})
      break
    }
    case '交付依据': {
      check(task?.build&&task.rounds?.length,'请选择已有交付的任务')
      allow(task.owner===ctx.actor.name || hasDuty(ctx.actor,'pm'))
      result=task
      ctx.emit('task.reference',{id:task.id,revision:task.revision});break
    }
  }
  const entry={key,kind:p.kind,id:result.id,revision:result.revision,...stamp(ctx),
    ...(p.kind==='协助'?{requestId:task?task.assists?.at(-1)?.id:r.hold?.assistanceId}:{}),
    ...(p.kind==='交付依据'?{build:task!.build,round:task!.round}:{}),...(p.kind==='排期'?{version:r.version}:{})}
  c.links??=[]
  c.links.push(entry)
  return entry
}
