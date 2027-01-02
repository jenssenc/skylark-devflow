import {join,isAbsolute} from 'node:path'
import {realpath} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {agentCommands,alias,id,note,revision,WORKFLOW_PROTOCOL} from '../../server/automation/contract.ts'
import {checksum} from '../../server/automation/provider.ts'
import {ApiError,checkedReceipt,definitiveRejection,type Config,type Json} from '../api.ts'
import type {Session} from '../session.ts'
import {capacity,reserve} from './capacity.ts'
import {exchange,checkProgram} from './delivery-program.ts'
import {absent,bindPrivateArea,checkExternalDirectory,checkJobParent,checkPrivateDir,contains,digest,loadJson,mutex,privateDir,saveJson,serviceAddress,unsafe} from './files.ts'
import {canonical} from './observations.ts'
import {checkAdvisor} from './advisory.ts'

const path=z.string().refine(isAbsolute)
const action=z.enum(['requirement.edit','requirement.schedule'])
const intakeGrant={'requirement.edit':'request','requirement.schedule':'schedule'} as const
const observedAction=z.enum([...action.options,'proposal.review','requirement.restore','decision.resolve','task.rework',
  'task.feedback','requirement.accept','requirement.reopenAccept'])
const observe=z.array(observedAction).min(1).max(observedAction.options.length).refine(values=>new Set(values).size===values.length)
const advisor=fileURLToPath(new URL('./advisor.mjs',import.meta.url))
const policy=z.strictObject({enabled:z.literal(true),url:z.url(),project:z.uuid(),agentId:z.uuid(),worker:alias,
  expiresAt:z.iso.datetime({offset:true}),program:path,identityFile:path,sha256:checksum,stateDir:path,
  timeoutMs:z.int().min(1000).max(300000).default(60000),intervalSeconds:z.int().min(15).max(1800).default(60),
  actions:z.array(action).max(2),observe:observe.optional(),versions:z.array(id).max(64),ends:z.array(id).min(1).max(64),
  scope:z.array(id).min(1).max(1000).optional(),capacity:capacity.optional(),instructions:note})
// An observer needs a private ledger for the same principal's previous
// operation, but no analyzer, client identity or execution slot.
const observer=policy.pick({enabled:true,url:true,project:true,agentId:true,worker:true,expiresAt:true,
  intervalSeconds:true,stateDir:true,scope:true}).extend({actions:z.tuple([]).default([]),observe})
const registration=z.union([policy,observer]).refine(cfg=>cfg.actions.length>0||!!cfg.observe)
const observedItem=z.object({id,revision,key:z.string(),action:observedAction,
  mode:z.enum(['available','suggest','human']),requirementId:id.optional()})
const intake={id,revision,key:z.string(),action}
const entry=z.object({...intake,mode:z.literal('available'),context:z.object({title:z.string(),
  desc:z.string(),criteria:z.array(note),ends:z.array(id),version:z.literal(''),versions:z.array(id),
  // Unknown, absent and explicit null have different authorization meanings.
  maxCost:z.number().nonnegative().nullish().catch(undefined),costUnit:z.string().nullish().catch(undefined),
  expiresAt:z.iso.datetime({offset:true}).nullish().catch(undefined)})})
// Only the platform's intake notice is useful here. A suggestion carries no
// authority to acquire its text, start an adviser or send a message.
const notice=z.object({...intake,mode:z.enum(['suggest','human']),reason:z.string().trim().min(1).max(256)
  .refine(s=>!/[\r\n]|dfa_[a-z0-9_-]{20,}|Bearer\s+|PRIVATE KEY/i.test(s))})
const queueItem=z.discriminatedUnion('mode',[entry,notice])
const reply=z.strictObject({protocol:z.literal('awf-product/1'),operationId:id,requestDigest:checksum,evidence:note,
  proposal:z.strictObject({desc:note.optional(),criteria:z.array(note).min(1).max(32).optional(),ends:z.array(id).min(1).max(64).optional(),version:id.optional()}).optional()})
const blocked=reply.pick({protocol:true,operationId:true,requestDigest:true}).extend({blocked:z.enum(['interactive','startup','incomplete'])})
const blockReason={interactive:'产品分析客户端需要本机交互审批，未提交结果',startup:'产品分析客户端未能启动，请核对本机登记和登录状态',
  incomplete:'产品分析未返回完整结果，已保留原作业'}
const editFields=['desc','ends','criteria'] as const
const intent=z.object({id,revision,action,operationId:id,requestDigest:checksum,project:z.uuid(),agentId:z.uuid(),
  phase:z.enum(['analyzing','deferred','rejected','pending','confirmed']),pid:z.int().min(2).optional(),
  blocked:blocked.shape.blocked.optional(),
  productKey:agentCommands['automation.requirementEdit'].shape.productKey,
  fields:z.array(z.enum(editFields)).min(1).max(3).optional(),
  responseDigest:checksum.optional(),inputDigest:checksum.optional(),nextRevision:revision.optional()})
type Row=z.infer<typeof entry>
type Policy=z.infer<typeof policy>
type Registration=z.infer<typeof registration>
type Observed=z.infer<typeof observedItem>
const canAct=(cfg:Registration):cfg is Policy=>'program' in cfg&&cfg.actions.length>0
const hash=(data:unknown)=>digest(canonical(data))
const denied=()=>new ApiError(403,'PRODUCT_SCOPE','产品端授权、登记或可办理范围已变化')
const hold=(op:string)=>new ApiError(409,'PRODUCT_UNKNOWN','产品作业未确认，停止重复调用，请核对本机记录与原操作号',op)
const awaitingReceipt=(op:string)=>new ApiError(409,'PRODUCT_RECEIPT_PENDING','写入结果待确认，仅按原操作号查询回执',op)
const guardRequired='平台未启用 productGuard，请先核对平台和执行端版本。当前只能检查待办和查询原回执'
const projectCapped='项目已设置费用上限，产品分析端没有独立计量。当前仅可查看建议和查询原回执，请由有权人员办理'
const edit=agentCommands['automation.requirementEdit'].pick({id:true,revision:true,desc:true,criteria:true,ends:true})
const schedule=agentCommands['automation.requirementSchedule'].pick({id:true,revision:true,version:true})
// A matching ID alone cannot attest which version or fields were applied.
// Compare the returned values with the original request without recording
// the requirement text. Older edit journals only recorded the input digest.
function matchesReceipt(record:z.infer<typeof intent>,result:Json){
  const {id,revision,inputDigest,productKey}=record
  if(!inputDigest||result?.id!==id||!Number.isSafeInteger(result.revision)||result.revision<=revision)return false
  if(productKey!==undefined&&productKey!==JSON.stringify([id,revision,record.action]))return false
  // The server strips the guard before applying the business command. Rebuild
  // the exact original envelope, never add the guard to pre-upgrade receipts.
  const ref={id,revision,...(productKey!==undefined&&{productKey})}
  if(record.action==='requirement.schedule')
    return !!result.version&&hash(['schedule_requirement',{...ref,version:result.version}])===inputDigest
  const fields=record.fields?[record.fields]:[1,2,3,4,5,6,7].map(mask=>editFields.filter((_,index)=>mask&(1<<index)))
  return fields.some(keys=>keys.every(k=>Object.hasOwn(result,k))&&hash(['edit_requirement',{
    ...ref,...Object.fromEntries(keys.map(k=>[k,result[k]]))
  }])===inputDigest)
}
function proposal(row:Row,value:NonNullable<z.infer<typeof reply>['proposal']>,cfg:Policy){
  const {id,revision,context}=row
  if(row.action==='requirement.schedule'){
    const payload=schedule.parse({id,revision,...value})
    if(!context.desc.trim()||!context.ends.length||!context.criteria.length||!cfg.versions.includes(payload.version)||
      !context.versions.includes(payload.version))throw denied()
    return {command:'automation.requirementSchedule',method:'schedule_requirement',payload}
  }
  const payload=edit.parse({id,revision,...value})
  if(context.desc.trim()&&payload.desc!==undefined||context.ends.length&&payload.ends||context.criteria.length&&payload.criteria||
    !context.desc.trim()&&!payload.desc||!context.ends.length&&!payload.ends||!context.criteria.length&&!payload.criteria||
    payload.ends?.some(end=>!cfg.ends.includes(end))||[payload.ends,payload.criteria].some(values=>values&&new Set(values).size!==values.length))throw denied()
  return {command:'automation.requirementEdit',method:'edit_requirement',payload}
}
async function advisorHome(cfg:Policy,file:string,readOnly:boolean,serviceFiles:readonly string[]=[]){
  const excluded=[cfg.stateDir,file,cfg.identityFile,...serviceFiles,...(cfg.capacity?[cfg.capacity.directory]:[])]
  const client=await checkAdvisor(await loadJson(cfg.identityFile,true,65536),'product',cfg.project,cfg.agentId,excluded)
  await bindPrivateArea(client.clientHome,['product',serviceAddress(cfg.url),cfg.project,client.provider],readOnly||!cfg.capacity)
  return client
}
export async function productRegistration(file:string,serviceFiles:readonly string[]=[]){
  const cfg=registration.parse(await loadJson(path.parse(file),true,65536))
  if(cfg.actions.some(kind=>cfg.observe?.includes(kind)))
    throw new ApiError(400,'PRODUCT_ACTION_CONFLICT','同一动作不能同时配置在 observe 和 actions 中，请只选观察或办理')
  if(Date.parse(cfg.expiresAt)<=Date.now())throw denied()
  await checkPrivateDir(cfg.stateDir)
  await checkExternalDirectory(cfg.stateDir)
  if(!('program' in cfg)){
    if(await realpath(file)!==file||contains(cfg.stateDir,file))throw denied()
    await checkJobParent(file)
    return cfg
  }
  if(cfg.capacity&&(contains(cfg.stateDir,cfg.capacity.directory)||contains(cfg.capacity.directory,cfg.stateDir)||cfg.capacity.projectSlots>cfg.capacity.slots))throw denied()
  const excluded=[cfg.stateDir,...(cfg.capacity?[cfg.capacity.directory]:[])]
  await checkProgram(cfg,file,excluded)
  if(cfg.program===advisor){
    const client=await advisorHome(cfg,file,true,serviceFiles)
    if(Date.parse(client.expiresAt)<Date.parse(cfg.expiresAt))cfg.expiresAt=client.expiresAt
  }
  return cfg
}
async function authorize(file:string,client:Config,session:Session){
  const cfg=await productRegistration(file)
  const scope=await session.call('get_project_context',{includeRuns:false,includeBaseSkills:false})
  const caps=scope.agent?.capabilities
  if(cfg.project!==client.project||cfg.url!==client.url||scope.agent?.id!==cfg.agentId||scope.project?.id!==cfg.project||
     scope.policy?.mode!=='auto'||scope.policy.paused||Date.parse(cfg.expiresAt)<=Date.now()||!Array.isArray(caps)||
     cfg.actions.some(kind=>!caps.includes(intakeGrant[kind])))throw denied()
  const until=Math.min(...[cfg.expiresAt,scope.agent.expiresAt,scope.policy.expiresAt].filter(Boolean).map(t=>Date.parse(t)))
  if(scope.agent.revokedAt||!(until>Date.now()))throw denied()
  if(cfg.observe&&(scope.policy.paused!==false||
    !['propose','request','schedule','accept'].some(c=>caps.includes(c))))throw denied()
  return {cfg,protocol:scope.policy.protocol,capped:scope.policy.maxCost!=null||scope.agent.maxCost!=null,until,caps}
}
// Product analyses do not have a platform run or an independently settled
// meter. A zero ceiling is just as binding as any other non-null limit.
function limits(row:Row,until:number){
  const {maxCost,costUnit,expiresAt}=row.context
  if(maxCost===undefined||costUnit===undefined||expiresAt===undefined||maxCost===null&&costUnit!==null)
    return {reason:'平台未明确返回本项费用上限、单位和委托期限，请核对平台版本。当前只能查看待办和查询原回执'}
  if(maxCost!==null)return {reason:'产品分析端没有独立计量，不能处理带费用上限的待办'}
  const deadline=Math.min(until,expiresAt===null?Infinity:Date.parse(expiresAt))
  return deadline>Date.now()?{deadline}:{reason:'本项或产品委托已到期，等待更新授权'}
}
async function productGuard(session:Session,cfg:Policy){
  const contract=await session.call('get_workflow_contract',{}).catch(error=>{
    if(error instanceof ApiError&&[404,405].includes(error.status))return undefined
    throw error
  })
  if(!contract||contract.protocol!==WORKFLOW_PROTOCOL||contract.features?.productGuard!==true)return false
  if(contract.project!==cfg.project||contract.principal!==cfg.agentId||contract.paused!==false||contract.mode!=='auto')throw denied()
  return true
}
type Access=Awaited<ReturnType<typeof authorize>>
type Notices=Map<string,Pick<Observed,'action'|'mode'>>
type Scan={caps:readonly string[],scope?:Set<string>,until:number,items:Notices,complete:boolean}

// The platform resolves item-specific grants. Apply local restrictions again
// to the metadata only. No subject, suggestion or item key leaves this scan.
function observeItem(scan:Scan,raw:unknown){
  const parsed=observedItem.safeParse(raw)
  if(!parsed.success)return
  const {id,revision,key,requirementId,action,mode}=parsed.data
  if(key!==JSON.stringify([id,revision,action]))return
  const child=action==='decision.resolve'||action.startsWith('task.')
  if(child!==!!requirementId)return
  // A proposal has no parent requirement, even when the identifiers coincide.
  if(scan.scope&&(action==='proposal.review'||!scan.scope.has(requirementId??id)))return
  if(action==='proposal.review'){
    if(!scan.caps.includes('propose'))return
  }else{
    if(!['request','schedule','accept'].some(cap=>scan.caps.includes(cap)))return
    // All three PM grants can see intake suggestions. Only the matching
    // grant can see that step as available, and it remains observation-only.
    if(mode==='available'&&(action==='requirement.edit'||action==='requirement.schedule')&&
       !scan.caps.includes(intakeGrant[action]))return
    if(action==='requirement.restore'&&!scan.caps.includes('request'))return
    if((action==='requirement.reopenAccept'||mode==='available'&&['task.feedback','requirement.accept'].includes(action))&&
       !scan.caps.includes('accept'))return
  }
  scan.items.set(digest(key),{action,mode})
}

function summarize(items:Notices,prior?:Notices){
  let added=0,removed=0,reclassified=0
  const counts:Partial<Record<Observed['action'],Record<Observed['mode'],number>>>={}
  for(const [key,{action,mode}] of items){
    const totals=counts[action]??={available:0,suggest:0,human:0}
    totals[mode]++
    if(!prior?.has(key))added++
    else if(prior.get(key)?.mode!==mode)reclassified++
  }
  if(prior)for(const key of prior.keys())if(!items.has(key))removed++
  if(prior&&!added&&!removed&&!reclassified)return
  return {total:items.size,counts,...(prior&&{changes:{added,removed,reclassified}})}
}

async function* tasks(session:Session,cfg:Registration,signal:AbortSignal,scan?:Scan){
  let offset=0,version:unknown,consistent=true
  for(;;){
    signal.throwIfAborted()
    if(scan&&scan.until<=Date.now())throw denied()
    const page=await session.call('list_product_work',{offset})
    signal.throwIfAborted()
    if(!Array.isArray(page.items)||page.items.length>50)throw unsafe()
    if(!offset)version=page.revision
    else if(version!==page.revision)consistent=false
    for(const raw of page.items){
      if(scan&&cfg.observe?.includes(raw?.action)){
        observeItem(scan,raw)
        continue
      }
      if(!canAct(cfg)||!cfg.actions.includes(raw?.action))continue
      const parsed=queueItem.safeParse(raw)
      if(!parsed.success)continue
      const row=parsed.data
      if(cfg.scope&&!cfg.scope.includes(row.id)||row.key!==JSON.stringify([row.id,row.revision,row.action]))continue
      if(row.mode!=='available'){yield row;continue}
      if(row.context.ends.some(end=>!cfg.ends.includes(end)))continue
      row.context.versions=row.context.versions.filter(name=>cfg.versions.includes(name))
      if(row.action==='requirement.schedule'&&!row.context.versions.length){
        yield {id:row.id,revision:row.revision,action:row.action,key:row.key,mode:'suggest' as const,reason:'当前开放版本与本机允许排期的版本没有交集'}
        continue
      }
      yield row
    }
    if(page.nextCursor==null){
      // A change between pages could report an item as removed in error.
      // Suppress only this summary, never the independent intake candidate.
      if(scan)scan.complete=consistent
      return
    }
    if(!page.items.length||page.nextCursor!==offset+page.items.length)throw unsafe()
    offset=page.nextCursor
  }
}

async function stillAvailable(session:Session,client:Config,file:string,cfg:Policy,row:Row,deadline:number,signal:AbortSignal){
  const current=await authorize(file,client,session)
  if(current.protocol!==WORKFLOW_PROTOCOL||hash(current.cfg)!==hash(cfg))throw denied()
  if(current.capped)return false
  for await(const live of tasks(session,cfg,signal))if(live.key===row.key)
    return live.mode==='available'&&(limits(live,current.until).deadline??0)>=deadline&&hash(live)===hash(row)
  return false
}

async function turn(session:Session,client:Config,file:string,cfg:Registration,dir:string,signal:AbortSignal,check:boolean,access:Access,scan?:Scan){
  const pending=join(dir,'active.json')
  const previous=await loadJson(pending)
  const save=async(row:z.infer<typeof intent>)=>{
    await saveJson(join(dir,row.operationId+'.json'),row)
    await saveJson(pending,row)
    return {id:row.id,revision:row.revision,action:row.action,operationId:row.operationId,state:row.phase,nextRevision:row.nextRevision}
  }
  const confirmed=async(record:z.infer<typeof intent>,result:Json)=>{
    if(!matchesReceipt(record,result))throw hold(record.operationId)
    return save({...record,phase:'confirmed',nextRevision:result.revision})
  }
  if(previous){
    const prior=intent.parse(previous)
    if(prior.project!==cfg.project||prior.agentId!==cfg.agentId||
       prior.operationId!=='product-'+hash([cfg.url,cfg.project,cfg.agentId,JSON.stringify([prior.id,prior.revision,prior.action])]))throw unsafe()
    // The same principal may restart with a narrower local scope, whether
    // or not it also observes the queue. Keep the original pending key private.
    if(['pending','analyzing'].includes(prior.phase)&&
      (cfg.scope&&!cfg.scope.includes(prior.id)||!access.caps.includes(intakeGrant[prior.action])))
      return {state:'read-only',reason:'请先在原授权范围内核对未决产品作业'}
    // Switching to observation never grants access to the old subject or
    // ownership of an interrupted analysis. A pending write still goes first.
    const privateOnly=!canAct(cfg)||!cfg.actions.includes(prior.action)||access.capped
    if(prior.phase==='pending'){
      const receipt=await session.call('get_operation_result',{operationId:prior.operationId}).then(checkedReceipt).catch(error=>{
        if(privateOnly){
          if(error instanceof ApiError&&[401,403].includes(error.status))throw denied()
          return undefined
        }
        if(error instanceof ApiError){
          if(error.status===401||error.status===403)throw error
          // A receipt can lag a committed change. Poll only that original
          // key, without another analysis, preview or write.
          if(!definitiveRejection(error)||error.status===404||error.status===429)throw awaitingReceipt(prior.operationId)
        }
        throw hold(prior.operationId)
      })
      if(privateOnly){
        if(!receipt||!matchesReceipt(prior,receipt.result))return {state:'read-only',reason:'原操作结果尚未核清，仅按原号核对'}
        if(!check)await confirmed(prior,receipt.result)
        return {state:'read-only',receipt:true}
      }
      if(check)return {operationId:prior.operationId,state:prior.phase,receipt:matchesReceipt(prior,receipt?.result)}
      return confirmed(prior,receipt?.result)
    }
    if(privateOnly&&(prior.phase==='analyzing'||prior.pid&&!absent(-prior.pid)))
      return {state:'read-only',reason:'请在原产品端核对未完成的分析'}
    if(prior.pid&&!absent(-prior.pid))throw hold(prior.operationId)
    if(prior.phase==='analyzing'){
      if(check)return {operationId:prior.operationId,state:'interrupted'}
      return save({...prior,pid:undefined,phase:'deferred'})
    }
  }
  // Capped queues expose suggestions without the analysis context. Do not
  // report them as idle or let the cap hide an earlier write's receipt.
  if(access.capped)return {state:'read-only',reason:projectCapped}
  // Pending actions above are lookup-only, including old journals. Check the
  // live contract before allocating capacity or starting a new analysis.
  const guarded=canAct(cfg)&&access.protocol===WORKFLOW_PROTOCOL&&await productGuard(session,cfg)
  if(canAct(cfg)&&!guarded&&!check)throw new ApiError(409,'WORKFLOW_PROTOCOL',guardRequired)
  const status=guarded?{productGuard:true}:{productGuard:false,reason:guardRequired}
  let held:{id?:string,revision?:number,action:string,state:'read-only',productGuard:boolean,reason:string}|undefined
  let first:{row:Row,operationId:string,deadline:number}|undefined
  for await(const row of tasks(session,cfg,signal,scan)){
    if(first||!canAct(cfg))continue
    const {id,revision,action}=row
    if(row.mode!=='available'){
      // Without the authorized context we cannot verify the local end
      // filter. Explain the restriction without exposing the item identity.
      held??={action,state:'read-only',productGuard:guarded,reason:!guarded?guardRequired:scan?'当前项仅可建议或须由有权人员办理':row.reason}
      continue
    }
    const operationId='product-'+hash([cfg.url,cfg.project,cfg.agentId,row.key])
    if(await loadJson(join(dir,operationId+'.json')))continue
    const {deadline,reason}=limits(row,access.until)
    if(reason!==undefined){
      // One restricted item need not starve the next eligible one. Do not
      // persist a deferral: a grant can change without an item revision.
      held??={...(!scan&&{id,revision}),action,state:'read-only',productGuard:guarded,reason:guarded?reason:guardRequired}
      continue
    }
    first={row,operationId,deadline}
    if(!scan)break
  }
  if(access.until<=Date.now())throw denied()
  if(!canAct(cfg))return {state:'read-only'}
  if(!first)return held??{state:scan?.complete&&scan.items.size?'read-only':'idle',...status}
  const {row,operationId,deadline}=first
  const {id,revision,action,context}=row
  if(check)return {id,revision,action,state:guarded?'available':'read-only',...status}
  const {title,desc,criteria,ends,version,versions}=context
  const subject={id,revision,action,context:{title,desc,criteria,ends,version,versions},instructions:cfg.instructions,ends:cfg.ends}
  if(/dfa_[\w-]{20,}|Bearer\s+[\w.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(canonical(subject)))throw denied()
  const requestDigest=hash(subject),protocol='awf-product/1' as const
  const record:z.infer<typeof intent>={project:cfg.project,agentId:cfg.agentId,id,revision,action,operationId,requestDigest,phase:'analyzing'}
  const slot=cfg.capacity&&await reserve(cfg.capacity,cfg.project,cfg.worker,signal,false,cfg.url)
  let started=false
  try{
    const request={protocol,operationId,requestDigest,project:cfg.project,agentId:cfg.agentId,subject}
    signal.throwIfAborted()
    if(!await stillAvailable(session,client,file,cfg,row,deadline,signal))return {id,revision,action,state:'changed'}
    // Registration and receipt lookup never take ownership of a login.
    if(cfg.program===advisor)await advisorHome(cfg,file,false)
    signal.throwIfAborted()
    if(deadline<=Date.now())throw denied()
    await saveJson(pending,record)
    started=true
    // Bound the process group itself, not only acceptance of its answer.
    const raw=await exchange({...cfg,deadline},request,dir,signal,async pid=>{
      record.pid=pid
      await saveJson(pending,record)
      await slot?.started(pid)
      if(deadline<=Date.now())throw denied()
    })
    const response=cfg.program===advisor?z.union([reply,blocked]).parse(raw):reply.parse(raw)
    if(response.operationId!==operationId||response.requestDigest!==requestDigest)throw hold(operationId)
    if(deadline<=Date.now())throw denied()
    delete record.pid
    record.responseDigest=hash(response)
    if('blocked' in response){
      const saved=await save({...record,phase:'deferred',blocked:response.blocked})
      return {...saved,reason:blockReason[response.blocked]}
    }
    if(!response.proposal)return save({...record,phase:'deferred'})
    const {method,command,payload:fields}=proposal(row,response.proposal,cfg)
    // The key comes from the authorized queue, never the advisor.
    record.productKey=row.key
    const payload={...fields,productKey:row.key}
    record.inputDigest=hash([method,payload])
    if(method==='edit_requirement')record.fields=editFields.filter(k=>Object.hasOwn(payload,k))
    if(!await stillAvailable(session,client,file,cfg,row,deadline,signal))return save({...record,phase:'rejected'})
    const preview=await session.call('preview_workflow_action',{command,payload})
    if(preview.allowed!==true)return save({...record,phase:'rejected'})
    signal.throwIfAborted()
    if(!await stillAvailable(session,client,file,cfg,row,deadline,signal)||deadline<=Date.now())return save({...record,phase:'rejected'})
    signal.throwIfAborted()
    record.phase='pending'
    await saveJson(pending,record)
    if(signal.aborted||deadline<=Date.now())return await save({...record,phase:'rejected'})
    let result
    // Once pending is durable, a lost MCP reply is lookup-only. Do not let
    // the generic disconnect retry submit an intake action a second time.
    try{result=checkedReceipt(await session.call(method,{...payload,operationId})).result}catch(error){
      if(error instanceof ApiError){
        if(error.status===401||error.status===403)throw error
        if(!definitiveRejection(error))throw awaitingReceipt(operationId)
        if((!error.operationId||error.operationId===operationId)&&!['OPERATION_EXISTS','IDEMPOTENCY_CONFLICT','PRODUCT_UNKNOWN'].includes(error.code))
          return save({...record,phase:'rejected'})
      }
      throw hold(operationId)
    }
    return await confirmed(record,result)
  }catch(error){
    if(started&&record.phase==='analyzing'&&(!record.pid||absent(-record.pid))){
      const deferred=await save({...record,pid:undefined,phase:'deferred'})
      if(deadline<=Date.now()&&!signal.aborted&&!(error instanceof ApiError&&[401,403].includes(error.status)))
        return {...deferred,reason:'产品分析期间授权已到期，已停止本机作业，未提交结果'}
    }
    throw error
  }finally{await slot?.release()}
}

export async function product(session:Session,client:Config,file:string,mode:'check'|'once'|'daemon',signal:AbortSignal,emit:(value:unknown)=>void,pin?:string){
  const cfg=await productRegistration(file)
  if(pin&&hash(cfg)!==pin||cfg.project!==client.project||cfg.url!==client.url)throw denied()
  const root=join(cfg.stateDir,'product-'+hash([cfg.url,cfg.project,cfg.agentId]))
  let prior:Notices|undefined
  async function next(dir:string,check:boolean){
    const current=await authorize(file,client,session)
    if(hash(current.cfg)!==hash(cfg))throw denied()
    const scan:Scan|undefined=cfg.observe?{caps:current.caps,until:current.until,scope:cfg.scope&&new Set(cfg.scope),
      items:new Map(),complete:false}:undefined
    const row=await turn(session,client,file,cfg,dir,signal,check,current,scan)
    if(current.until<=Date.now())throw denied()
    if(!scan?.complete){
      prior=undefined
      return {row}
    }
    const observed=summarize(scan.items,prior)
    prior=scan.items
    return {row,observed}
  }
  if(mode==='check'){
    const {row,observed}=await next(root,true)
    emit(observed?{...row,observed}:row)
    return
  }
  const dir=await privateDir(root),unlock=await mutex(join(dir,'lock'))
  try{
    let idle=0,lastWait:string|undefined
    while(!signal.aborted){
      try{
        const {row,observed}=await next(dir,false)
        const waiting=row.state==='idle'||row.state==='read-only'?canonical(row):undefined
        if(observed||!waiting||waiting!==lastWait)emit(observed?{...row,observed}:row)
        idle=waiting?(!observed&&waiting===lastWait?Math.min(5,idle+1):1):0
        lastWait=waiting
      }catch(error){
        if(signal.aborted)return
        if(mode!=='daemon'||!(error instanceof ApiError)||error.status===401||error.status===403||
          error.code==='PRODUCT_UNKNOWN'||error.code==='WORKFLOW_PROTOCOL')throw error
        emit({code:error.code,status:error.status,...(error.operationId&&{operationId:error.operationId})})
        lastWait=undefined
        idle=Math.min(5,idle+1)
      }
      if(mode==='once')return
      const wait=Math.min(1800000,cfg.intervalSeconds*1000*2**Math.max(0,idle-1),Date.parse(cfg.expiresAt)-Date.now())
      if(wait<=0)throw denied()
      await delay(wait,undefined,{signal}).catch(err=>{if(!signal.aborted)throw err})
    }
  }finally{await unlock()}
}
