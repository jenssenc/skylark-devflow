import {z} from 'zod'
import {fail,type Context} from './core.ts'
import {MEMORY_CAPABILITIES} from './automation/contract.ts'
import {inScope,rights,type Row,type Work} from './automation/queue.ts'
import {permits,policyForWork} from './automation/limits.ts'
import {decisionView,itemView,pick} from './automation/view.ts'

const search=z.strictObject({query:z.string().trim().max(256),req:z.string().trim().min(1).max(128).optional(),
  cursor:z.int().nonnegative().optional(),limit:z.int().positive().max(50).optional()})

// An explicit history grant may outlive a queue entry. Check the current
// project policy and each work item independently on every read. Never return
// files, unrelated release notes, siblings' evidence or a raw project snapshot.
export function projectMemory(ctx:Context,input:unknown){
  const {agent,rules,capabilities}=rights(ctx)
  if(!agent.memory)fail(403,'委托未开放项目记忆','FORBIDDEN')
  if(rules.paused)fail(403,'项目自动化已暂停，已暂停读取项目记忆','FORBIDDEN')
  const {query,req:target,cursor=0,limit=20}=search.parse(input)
  const resolve=policyForWork(ctx,rules)
  function visible(w:Work){
    const policy=resolve(w)
    if(policy.paused || !inScope(w,policy))return false
    return capabilities.some(cap=>{
      if(!MEMORY_CAPABILITIES.includes(cap))return false
      return permits(policy,agent.id,cap)
    })
  }
  const rows:Row[]=[]
  function add(category:string,req:string,record:Row){
    const item={category,req,...record}
    if(!query||JSON.stringify(item).toLowerCase().includes(query.toLowerCase()))rows.push(item)
  }
  for(const req of ctx.data.requirements){
    if(target&&target!==req.id)continue
    const work={kind:'requirement',item:req,req} as const
    if(!req.version||req.state!=='已排期')continue
    const reqVisible=visible(work)
    const tasks:Row[]=req.tasks.filter((item:Row)=>visible({kind:'task',req,item,task:item}))
    // Allow multi-end requirements to surface their in-scope tasks even when the
    // project policy narrows `ends` to a subset of the requirement's ends.
    if(!reqVisible && !tasks.length)continue
    const ids=new Set(tasks.map(t=>t.id))
    add('需求',req.id,{...itemView(work),...pick(req,'scopeRevision design baseline'),
      ...(reqVisible&&req.guide&&tasks.length===req.tasks.length?{guide:pick(req.guide,'why heading change points cases acceptance')}:{})})
    for(const item of tasks)add('交付与验证',req.id,itemView({kind:'task',item,task:item,req},ids))
    const decisions=ctx.data.decisions.filter(d=>d.req===req.id).flatMap(d=>decisionView(d,ids))
    const visibleIds=new Set(decisions.map(d=>d.id))
    for(const d of decisions){
      const origin=ctx.data.decisions.find(x=>x.id===d.id)!
      if(origin.supersededBy)d.obsolete=true
      for(const key of ['supersedes','supersededBy'])if(visibleIds.has(origin[key]))d[key]=origin[key]
      add('决策',req.id,d)
    }
    // Proposal, design outcomes and reviews cover the entire requirement.
    if(!reqVisible || tasks.length!==req.tasks.length)continue
    const source=ctx.data.proposals.find(p=>p.req===req.id&&p.id===req.source)
    if(source)add('提案',req.id,pick(source,'id revision title state desc observation suggestion reason evidence target baseline window guardrail'))
    for(const release of ctx.data.releases){
      if(release.version!==req.version||!release.requirements?.includes(req.id))continue
      add('发布',req.id,pick(release,'id version build time visibleAt'))
      for(const review of source?.reviews??[]){
        if(review.release===release.id&&review.req===req.id)add('复盘',req.id,{id:source!.id,build:release.build,
          ...pick(review,'release time result decision actual assessment limitations evidence guardrailActual guardrailEvidence causalEvidence')})
      }
    }
  }
  const end=cursor+limit
  return {total:rows.length,items:rows.slice(cursor,end),nextCursor:end<rows.length?end:null}
}
