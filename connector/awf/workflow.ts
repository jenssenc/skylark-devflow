import {commands,commitId} from '../../server/automation/contract.ts'
import type {Json} from '../api.ts'
import {digest,unsafe} from './files.ts'

const delivery=commands['task.deliver'].pick({api:true,schema:true,basis:true})

// A build reference can constrain an authorized input, never add a commit.
// In particular the helper must not consume the requester's other history.
function inheritedCodes(flow:Json):string[]{
  if(flow.step==='develop'||flow.step==='fix')return [...(flow.previous??[]),...(flow.mergeInputs??[])]
  const help=flow.step==='assist'&&flow.assistance?.at(-1)
  return help?.kind==='change'&&help.supportTask&&help.supportCode&&!help.declined&&!help.withdrawn&&
    !help.receivedAt&&!help.result?[help.supportCode]:[]
}

// Derive the ordered input list from the step, never from the provenance
// hint. The same commit can occur in several roles. An explicitly required
// bundle (notably a failed test draft) must still be checked in that case.
export function sourceInputs(context:Json,itemCode?:string){
  const flow=context.workflow,step=flow.step
  const inputs=new Map<string,boolean>()
  function add(value:unknown,manual=false){
    const code=commitId.parse(value)
    inputs.set(code,manual&&inputs.get(code)!==false)
  }
  if(step==='integrate'){
    for(const source of flow.sources)add(source.code,source.manualSubmission===true)
  }else if(step==='review')add(flow.candidate.code)
  else if(step==='verify')add(itemCode,flow.manualSubmission===true)
  else if(step==='develop'||step==='fix'||step==='assist'){
    if(context.hiddenDependencies>0||flow.mergeInputs===null)throw unsafe()
    const manual=new Set<string>(Array.isArray(flow.manualInputs)?flow.manualInputs:[])
    const editing=step!=='assist'
    if(editing&&flow.failedTestDraft)add(flow.failedTestDraft)
    for(const dep of context.dependencies)add(dep.code,dep.manualSubmission===true)
    // Replay the conflicting inputs before the task's own submission. For
    // assistance, layer the helper's verified change on top of the task.
    if(!editing&&itemCode)add(itemCode,flow.manualSubmission===true)
    for(const code of inheritedCodes(flow))add(code,manual.has(code))
    if(editing&&itemCode)add(itemCode,flow.manualSubmission===true)
  }
  return inputs
}

// An AWF bundle is identified by both its Git head and its byte digest.
// A manual build identifier and a review's static site ID are not bundles.
export function sourceBuilds(context:Json,item:Json){
  const {workflow:flow}=context
  const builds=new Map<string,string>()
  const pin=({code,build,manualSubmission}:Json,required=false)=>{
    if(manualSubmission)return
    if(!code||typeof build!=='string'||!/^[0-9a-f]{64}$/.test(build)){
      if(required)throw unsafe()
      return
    }
    if(builds.has(code)&&builds.get(code)!==build)throw unsafe()
    builds.set(code,build)
  }
  if(flow.step==='integrate')for(const source of flow.sources)pin(source)
  if(['develop','fix','assist','verify'].includes(flow.step)){
    if(flow.step!=='verify')for(const dep of context.dependencies)pin(dep)
    if(!flow.manualSubmission)pin(item)
    // Old leases have no inputBuilds. Once provided, every inherited input
    // used by this step must agree with its original reader and bundle.
    if(flow.inputBuilds!==undefined&&flow.step!=='verify'){
      if(!Array.isArray(flow.inputBuilds))throw unsafe()
      const expected=new Set(inheritedCodes(flow)),seen=new Set<string>()
      const manual=new Set<string>(Array.isArray(flow.manualInputs)?flow.manualInputs:[])
      for(const ref of flow.inputBuilds){
        if(!ref||typeof ref.code!=='string')throw unsafe()
        if(!expected.has(ref.code))continue
        const human=ref.manualSubmission===undefined?false:ref.manualSubmission
        if(human!==manual.has(ref.code)||typeof ref.build!=='string'||!ref.build.trim())throw unsafe()
        pin(ref,true)
        seen.add(ref.code)
      }
      if(seen.size!==expected.size)throw unsafe()
    }
  }
  return builds
}

export function checkComposition(context:Json){
  const {workflow:flow,requirement}=context
  if(!['integrate','review'].includes(flow.step))return
  const tasks=new Set<string>(flow.tasks.map((task:Json)=>task.id))
  const seen=new Set<string>()
  if(!tasks.size||tasks.size!==flow.tasks.length||context.run.workId!==requirement.id||
     !Array.isArray(flow.sources)||!flow.sources.length)throw unsafe()
  const sources=flow.sources.map((source:Json)=>{
    const {kind,id,code,build,round,revision}=source
    const key=kind+'/'+id
    if(!['task','bug'].includes(kind)||!id||!build||!code||!Number.isSafeInteger(round)||round<1||
      !Number.isSafeInteger(revision)||revision<1||seen.has(key)||kind==='task'&&!tasks.delete(id))throw unsafe()
    seen.add(key)
    return [kind,id,code,build,round,revision]
  })
  const {id,version,scopeRevision,criteria}=requirement
  if(tasks.size||digest(JSON.stringify([id,version,scopeRevision,criteria,flow.base,sources]))!==flow.manifest)throw unsafe()
}

export function suggestionFor(context:Json,proposal:unknown){
  const parsed=commands['workflow.improve'].safeParse(proposal)
  if(!parsed.success||!Array.isArray(context.improvementTopics))return
  const {id,fingerprint}=parsed.data
  if(context.improvementTopics.some((topic:Json)=>topic.id===id&&topic.fingerprint===fingerprint))return parsed.data
}

export function deliveryBasis(input:Json,answer:Json){
  const {api,schema,basis}=answer
  if(api===undefined&&schema===undefined&&basis===undefined)return {}
  const supplied=delivery.parse({api,schema,basis})
  const terms=new Set<string>(input.item.criteria?.length?input.item.criteria:input.context.requirement.criteria)
  const seen=new Set<string>()
  const rows=supplied.basis?.filter(row=>{
    if(!terms.has(row.criterion)||seen.has(row.criterion))throw new Error('交付依据中的条款重复或不在本轮范围')
    seen.add(row.criterion)
    return row.api||row.schema||row.environment
  }).map(({criterion,api,schema,environment})=>({criterion,...(api&&{api}),...(schema&&{schema}),...(environment&&{environment})}))
  return {...(supplied.api&&{api:supplied.api}),...(supplied.schema&&{schema:supplied.schema}),...(rows?.length&&{basis:rows})}
}

// A pending code request is a second kind of dependency. Replacing ordinary
// prerequisites must never erase that edge, or persist it as a new prerequisite.
function waitingOn(task:Json,dependencies:string[]=task.dependsOn??[]){
  return task.supportTask?[...dependencies,task.supportTask]:dependencies
}
function dependencyIssue(graph:Map<string,string[]>,roots:Iterable<string>){
  const active=new Set<string>(),checked=new Set<string>()
  for(const start of roots){
    if(checked.has(start))continue
    const stack=[{key:start,index:0}]
    while(stack.length){
      const node=stack.at(-1)!,deps=graph.get(node.key)
      if(!deps)return '前置或协助任务不存在或指向不明确，请核对原任务编号和本批标识'
      if(node.index>=deps.length){checked.add(node.key);active.delete(node.key);stack.pop();continue}
      active.add(node.key)
      const ref=deps[node.index++]
      if(active.has(ref))return '任务调整或协助请求会形成循环依赖'
      if(!checked.has(ref))stack.push({key:ref,index:0})
    }
  }
}

export function supportIssue(flow:Json,task:string,support:string){
  if(task===support)return '任务不可向自身请求代码协助'
  // Older task-scoped contexts expose only the authorized contact list.
  // Never fetch sibling tasks to reconstruct links hidden by the platform.
  if(!flow.tasks)return
  const graph=new Map<string,string[]>(flow.tasks.map((t:Json)=>[t.id,waitingOn(t)]))
  graph.set(task,[support])
  return dependencyIssue(graph,[task])
}

export function assistanceFor(context:Json,request:Json){
  const {task,workflow,changeTargets,coordinationTargets,assistanceTargets}=context
  if(workflow.step!=='develop'||!task||request?.waitDigest!==undefined)return
  const result=commands['task.assist'].safeParse({...request,id:task.id,revision:task.revision})
  if(!result.success)return
  const {kind,helper,newTask,supportTask}=result.data
  if(!kind||(kind==='change'?!!newTask===!!supportTask:!!newTask||!!supportTask))return
  if(newTask){
    if(!changeTargets?.some((target:Json)=>target.owner===helper&&target.end===newTask.end)||
      new Set(newTask.criteria).size!==newTask.criteria.length||
      !newTask.criteria.every(term=>workflow.clauses.some((clause:Json)=>clause.text===term)))return
  }else{
    const targets=kind==='conflict'?coordinationTargets:assistanceTargets
    if(!targets?.some((target:Json)=>target.owner===helper&&(!supportTask||target.id===supportTask&&target.id!==task.id)))return
    if(supportTask&&supportIssue(workflow,task.id,supportTask))return
  }
  return result.data
}

export function planFor(flow:Json,answer:Json,revision:number){
  const reject=(reason:string)=>({type:'fail',category:'coverage',retryable:true,reason})
  const request=flow.coordination
  const result=commands.plan.safeParse({revision,tasks:answer.tasks,...(answer.evidence&&{evidence:answer.evidence}),
    ...(answer.adjustment!==undefined&&{adjustment:answer.adjustment})})
  if(!result.success)return reject('拆分中缺少有效任务、职责或依据，请核对本批内容')
  const {tasks,adjustment,evidence}=result.data
  if(!request&&(adjustment||!tasks.length))return reject('没有对应的协调请求，请只提交待补的工作')
  const existing=new Map<string,Json>(flow.tasks.map((task:Json)=>[task.id,task]))
  if(request&&(!adjustment||adjustment.id!==request.id||!existing.has(request.task)||!evidence||
     !['change','dependency','failure'].includes(request.kind)))return reject('请按本轮协调请求提供对应的调整依据')
  if(adjustment?.decline){
    if(request.kind!=='change'||tasks.length||adjustment.supportTask||adjustment.reorder?.length)return reject('拒绝新增协助时不能同时修改技术计划')
    return {type:'command',command:'plan',payload:result.data}
  }
  const prior=new Map<string,string>()
  const covered=new Set<string>(),ends=new Set<string>()
  const titles=new Set<string>()
  const signature=(row:Json)=>JSON.stringify([row.end,row.title?.trim()])
  const terms=new Set<string>(flow.clauses.map((clause:Json)=>clause.text))
  for(const task of flow.tasks){
    titles.add(signature(task))
    for(const key of [task.id,task.key].filter(Boolean))prior.set(key,prior.has(key)&&prior.get(key)!==task.id?'':task.id)
    for(const term of task.direct?terms:task.criteria??[])covered.add(term)
    ends.add(task.end)
  }
  const additions=new Map(tasks.map(task=>[task.key,task]))
  if(additions.size!==tasks.length||tasks.some(task=>prior.has(task.key)))return reject('拆分标识重复，请保留已有任务并使用新的唯一标识')
  for(const task of tasks){
    if(!task.criteria?.length||task.criteria.some(term=>!terms.has(term))||flow.ends.length&&!flow.ends.includes(task.end))
      return reject('拆分须逐字引用当前条款，并限定在本需求涉及端内')
    if(request&&titles.has(signature(task)))return reject('同端已有同名工作，请复用原任务')
    titles.add(signature(task))
    if(!request&&ends.has(task.end)&&task.criteria.every(term=>covered.has(term)))return reject('只补充已有拆分未覆盖的条款或涉及端')
  }
  const resolve=(key:string)=>prior.get(key)??key
  const normalize=(refs:string[])=>[...new Set(refs.map(resolve))]
  const graph=new Map<string,string[]>()
  for(const [id,task] of existing)graph.set(id,waitingOn(task))
  for(const task of tasks){
    if(task.dependsOn)task.dependsOn=normalize(task.dependsOn)
    graph.set(task.key,task.dependsOn??[])
  }
  const edited=new Set<string>()
  for(const update of adjustment?.reorder??[]){
    const task=existing.get(update.id)
    if(task?.adjustable!==true||task.revision!==update.revision||edited.has(update.id))return reject('只允许调整本轮明确可改的未开工任务')
    update.dependsOn=normalize(update.dependsOn)
    if(JSON.stringify(update.dependsOn)===JSON.stringify(task.dependsOn??[]))return reject('调整的前置任务没有变化')
    edited.add(update.id)
    graph.set(update.id,waitingOn(task,update.dependsOn))
  }
  if(request?.kind==='dependency'&&!edited.has(request.task))return reject('需要先修正本轮指出的任务依赖')
  if(request?.kind==='change'){
    const ref=adjustment?.supportTask
    const support=ref&&(existing.get(ref)??additions.get(ref)),target=request.newTask
    if(!ref||ref===request.task||!support||!target||support.end!==target.end||
       !target.criteria.every((term:string)=>support.criteria?.includes(term)))return reject('协助任务必须匹配原请求的涉及端与验收条款')
    graph.set(request.task,[...graph.get(request.task)!,ref])
    edited.add(request.task)
  }else if(adjustment?.supportTask)return reject('仅代码协助可关联任务')
  const problem=dependencyIssue(graph,[...additions.keys(),...edited])
  if(problem)return reject(problem)
  for(const task of tasks){
    for(const term of task.criteria??[])covered.add(term)
    ends.add(task.end)
  }
  const gaps=[...terms].filter(term=>!covered.has(term)).length
  const missing=flow.ends.filter((end:string)=>!ends.has(end)).length
  if(gaps||missing)return reject('拆分缺少 '+gaps+' 条验收要求、'+missing+' 个涉及端，需要重新核对')
  return {type:'command',command:'plan',payload:result.data}
}
