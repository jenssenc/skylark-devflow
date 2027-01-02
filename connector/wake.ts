import {randomUUID} from 'node:crypto'
import {access,constants,realpath,stat} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {z} from 'zod'
import {dispatchNotice,WORKFLOW_PROTOCOL,type DispatchTarget} from '../server/automation/contract.ts'
import {api,ApiError,config,definitiveRejection,type Json} from './api.ts'
import {checkPrivateDir,contains,digest,loadJson,mutex,saveJson,serviceAddress} from './awf/files.ts'
import {checkDispatchClaim} from './awf/journal.ts'
import {codexHost,HostStop,hostStops} from './codex-host.ts'
import {checkWakeRoute,forbidden,openWakeContext,wakeBinding,wakeTarget,fingerprint,reviewKeys,type WakeBinding,type WakeTarget} from './wake-context.ts'
import {collaboration,wakeKey,wakeMessage,type Offer} from './wake-collaboration.ts'

// An explicit local binding, outside the project being worked on. No provider
// URL, session id, executable, arguments or free text comes from the queue.
const renewal=z.strictObject({operationId:z.uuid(),subject:fingerprint,after:z.int().positive(),until:z.int().positive()})
const journal=z.strictObject({binding:z.string(),seen:z.array(z.string()).max(1000),hostStop:hostStops.optional(),
  assessed:z.array(fingerprint).max(12_000).optional(),
  pending:z.strictObject({key:z.string(),request:z.uuid(),turn:z.uuid().optional(),riskKeys:reviewKeys.optional(),
    route:z.strictObject({binding:fingerprint,target:wakeTarget}).optional(),renewal:renewal.optional()}).optional()})
type Local=z.infer<typeof journal>
const unknown=()=>new ApiError(409,'CHAT_UNRESOLVED','上一次唤醒结果未核清或原目标没有推进，请核对原会话和运行回执')
const emit=(event:string,fields:Json={})=>console.log(JSON.stringify({at:new Date().toISOString(),event,...fields}))

// Report only local, fixed guidance. Host and service errors can contain
// paths, conversation text, identifiers or parts of a private configuration.
const guidance={
  CHAT_USAGE:['启动参数不完整。','请在唤醒命令末尾指定绑定文件。仅检查时，在文件路径前加 --check。'],
  CHAT_DIRECTORY:['无法使用绑定文件所在的目录。','请使用工作区外的个人私有目录，确认目录权限为 0700 且本人可读写。'],
  CHAT_FILE:['无法读取本机绑定。','请核对绑定文件路径、所有者和 0600 权限，确认已保存完整模板。'],
  CHAT_CONFIG:['绑定模板还未填写完整。','请核对项目、身份、对话编号、绝对路径、有效期和次数，至少选择一种唤醒情形。'],
  CHAT_CWD:['专用工作目录不可用。','请使用原对话的实际工作目录，避免使用软链接或将私有配置放在工作区内。'],
  CHAT_PROGRAM:['无法运行指定的 Codex 程序。','请核对本机程序的绝对路径和执行权限。'],
  CHAT_EXPIRED:['本机绑定已到期。','请先在「Agent 授权」确认委托有效，再设置新的绑定期限。'],
  CHAT_PROJECT:['项目或服务地址与绑定不一致。','请配对使用同一项目、同一份授权的命令行配置和绑定文件。'],
  CHAT_IDENTITY:['接入身份与专用对话绑定不一致。','请核对当前身份和环境变量，使用这份授权对应的配置。'],
  CHAT_POLICY:['本项目当前未开放自动唤醒。','请核对项目是否启用全自动协作、是否已暂停。人工和混合协作仍可使用原入口。'],
  CHAT_SCOPE:['本次接收范围超出当前授权。','请在「查看授权」确认可用动作，只保留获准的接收情形和职责。'],
  CHAT_REVIEW:['当前身份不能主动评估产品风险。','请核对产品职责和提交提案权限，或取消「评估新问题」。'],
  CHAT_BRIEF:['当前服务未开放项目简报。','请核对服务版本和可用职责，再启用首次了解项目、点名或风险提醒。'],
  CHAT_DISPATCH:['当前服务不支持所选派工方式。','请核对派工、产品验收和续期能力，使用与服务版本相符的绑定。'],
  CHAT_HOST_USAGE_LIMIT:['专用对话已达到客户端用量上限。','请先按原操作号核对已提交的工作。待额度恢复后，在原对话确认如何接续，避免重复办理。'],
  CHAT_TURN_FAILED:['专用对话的本轮处理失败。','请查看原对话和云雀的运行回执。已提交的结果可能仍然有效，请勿直接重试。'],
  CHAT_TURN_INTERRUPTED:['专用对话的本轮处理已中断。','请核对本轮已完成的步骤、未提交的改动和原操作回执，再决定如何接续。'],
  CHAT_HOST_UNKNOWN:['暂时无法确认专用对话的回合状态。','请确认原对话是否仍在处理或等待确认。核清原回合和操作回执前，请勿重新派工。'],
  CHAT_BINDING:['原对话与当前绑定或授权不一致。','请核对专用对话、工作目录、授权范围和有效期。'],
  CHAT_WORK_UNCONFIRMED:['无法确认当前工作仍与原领取记录一致，已停止自动续期。','请按原操作号核对工作项、修订和执行轮次，确认本轮已提交的结果后再接续。'],
  WORKER_BUSY:['这段对话或工作目录已有接收端在用。','请先核对原连接。不要重复启动，也不要删除占用记录。'],
  CHAT_UNRESOLVED:['上轮交接或处理结果尚未确认。','请先查看原对话和运行回执，保留原操作号与本机记录，避免重复办理。'],
  LOCAL_STATE:['原绑定的接续记录无法核实。','请保留现有记录，核对原对话、工作目录和授权后再接续。'],
  CONFIG:['缺少有效的接入配置。','请从同一份授权重新复制命令行配置和启动命令。'],
  UNAUTHENTICATED:['当前授权已失效。','请在「Agent 授权」核对有效期。轮换后请同步更新专用对话和接收端的配置。'],
  FORBIDDEN:['当前身份已无权接收这项工作。','请核对项目、角色、授权范围与自动化策略。'],
  TRANSPORT:['暂时无法连接到云雀。','请检查网络和项目服务地址。连接恢复后，先核对原回合。'],
  WORKFLOW_PROTOCOL:['服务与连接器不兼容。','请核对两端版本，保留原操作记录。'],
} as const
function issue(code:keyof typeof guidance){return new ApiError(409,code,guidance[code][0])}
const workUnconfirmed=()=>new ApiError(403,'CHAT_WORK_UNCONFIRMED',guidance.CHAT_WORK_UNCONFIRMED[0])
function explain(error:unknown){
  const raw=error instanceof ApiError?error.code:'CHAT_CONFIG'
  const code=Object.hasOwn(guidance,raw)?raw:error instanceof ApiError&&error.status===401?'UNAUTHENTICATED':
    error instanceof ApiError&&error.status===403?'FORBIDDEN':disconnected(error)?'TRANSPORT':
    /^CHAT_HOST_[A-Z0-9_]{1,48}$/.test(raw)?raw:'CHAT_UNRESOLVED'
  const [message,next]=Object.hasOwn(guidance,code)?guidance[code as keyof typeof guidance]:
    ['未能确认专用对话的状态。','请在原客户端查看对话是否仍在运行、等待确认或已停止。核清原回合前不要重复派工。']
  return {ok:false,status:'blocked',code,message,next}
}

function renewalSubject(run:Json){
  return digest(JSON.stringify([run.id,run.revision,run.kind,run.workId,run.action]))
}
function checkRenewal(row:z.infer<typeof renewal>,run:Json,principal:string){
  const until=Date.parse(run?.expiresAt)
  if(!run?.automatic||run.agentId!==principal||run.state!=='运行中'||renewalSubject(run)!==row.subject||
    !(until>row.after&&until<=row.until))throw unknown()
}

// Only observation requests may be retried. Never wrap turn/start or a
// renewal in this loop: neither a timeout nor a missing reply proves absence.
function disconnected(error:unknown){
  return error instanceof ApiError&&!error.operationId&&(
    error.status===0&&error.code==='TRANSPORT'||error.status===408||error.status===429||
    error.status>=500&&error.status<600)
}
export function retryDelay(attempt:number,remaining:number){
  const backoff=Math.min(30_000,1000*2**Math.min(attempt,5))
  return Math.min(remaining,Math.ceil(backoff*(0.8+Math.random()*0.2)))
}

async function localSetup(b:WakeBinding,file:string,signal:AbortSignal){
  const dir=dirname(file)
  const options=config()
  const client=api(options,signal)
  const path=join(dir,b.threadId+'.state.json')
  const owner=digest(JSON.stringify([b.project,b.principal,b.url,b.cwd,b.threadId,b.codex]))
  const routeBinding=digest(JSON.stringify([file,b]))
  const record=await loadJson(path)
  const state=journal.safeParse(record===undefined?{binding:owner,seen:[]}:record)
  if(!state.success||state.data.binding!==owner)throw issue('LOCAL_STATE')
  const local:Local=state.data
  if(options.project!==b.project||client.serviceAddress!==serviceAddress(b.url))throw issue('CHAT_PROJECT')
  try{
    if(contains(b.cwd,dir)||await realpath(b.cwd)!==b.cwd||!(await stat(b.cwd)).isDirectory())throw issue('CHAT_CWD')
    await access(b.cwd,constants.R_OK|constants.X_OK)
  }catch{throw issue('CHAT_CWD')}
  try{
    if(!(await stat(b.codex)).isFile())throw issue('CHAT_PROGRAM')
    await access(b.codex,constants.X_OK)
  }catch{throw issue('CHAT_PROGRAM')}
  const actions=b.subscriptions.flatMap(r=>r.actions)
  const teamwork=collaboration(b,local)
  const expires=Date.parse(b.until)
  const waitingForWork=()=>local.seen.length<b.maxTurns&&(actions.length>0||teamwork.pending())
  function active(){
    signal.throwIfAborted()
    if(Date.now()>=expires)throw issue('CHAT_EXPIRED')
  }
  async function permit(){
    active()
    const info=await client.contract()
    active()
    if(info.protocol!==WORKFLOW_PROTOCOL)throw issue('WORKFLOW_PROTOCOL')
    if(info.principal!==b.principal||info.project!==b.project)throw issue('CHAT_IDENTITY')
    if(info.mode!=='auto'||info.paused!==false)throw issue('CHAT_POLICY')
    if(!actions.every(a=>a==='accept'?info.features?.acceptDispatch===true:info.actions?.includes(a)))throw issue('CHAT_SCOPE')
    if(actions.length&&info.features?.dispatch!==true||b.keepAlive&&actions.some(a=>a!=='accept')&&info.features?.dispatchHeartbeat!==true)
      throw issue('CHAT_DISPATCH')
    if(teamwork.pending()&&info.features?.projectBrief!==true)throw issue('CHAT_BRIEF')
    if(teamwork.pending()&&!info.capabilities?.length)throw issue('CHAT_SCOPE')
    if(b.review&&(!info.capabilities.includes('propose')||!['request','schedule','accept'].some(c=>info.capabilities.includes(c))))throw issue('CHAT_REVIEW')
    return info
  }
  return {client,options,path,routeBinding,local,actions,teamwork,expires,waitingForWork,active,permit}
}

async function run(b:WakeBinding,file:string,signal:AbortSignal){
  const {client,options,path,routeBinding,local,actions,teamwork,expires,waitingForWork,active,permit}=await localSetup(b,file,signal)
  const done=()=>emit(local.seen.length>=b.maxTurns?'limit':'done')
  // A one-off introduction stays complete across restarts. There is no
  // reason to reattach the host or open any listener once it is done.
  if(!local.pending&&!waitingForWork())return done()
  if(local.pending&&local.hostStop&&['CHAT_TURN_FAILED','CHAT_TURN_INTERRUPTED','CHAT_HOST_USAGE_LIMIT'].includes(local.hostStop))
    throw issue(local.hostStop)
  if(local.pending&&!local.pending.turn)throw unknown()
  // A single successful contract read is not evidence that the event stream
  // is back. Keep the retry count until the whole observation succeeds.
  async function observe<T>(read:()=>Promise<T>,lookupOnly=false){
    for(let attempt=0;;attempt++){
      active()
      try{
        const value=await read()
        active()
        if(attempt)emit('reconnected')
        return value
      }catch(error){
        if((!lookupOnly&&local.pending)||!disconnected(error))throw error
        active()
        const waitMs=retryDelay(attempt,expires-Date.now())
        emit('reconnecting',{waitMs})
        await delay(waitMs,undefined,{signal})
      }
    }
  }
  await observe(permit,true)
  const handoff=await openWakeContext(b,file)
  // Persist only a fixed local classification. A failed turn may have already
  // committed work. Preserve its request, renewal and routing coordinates.
  async function hostFailure(error:unknown):Promise<never>{
    if(signal.aborted)throw error
    const stop=error instanceof HostStop?error:error instanceof ApiError&&error.code.startsWith('CHAT_HOST_')?
      new HostStop('CHAT_HOST_UNKNOWN'):undefined
    if(!stop)throw error
    if(stop.started&&local.pending&&!local.pending.turn)local.pending.turn=stop.started
    local.hostStop=hostStops.parse(stop.code)
    await saveJson(path,local)
    throw stop
  }
  async function clearHostStop(){
    if(!local.hostStop)return
    delete local.hostStop
    await saveJson(path,local)
  }
  let host=await codexHost(b.codex,b.cwd,b.threadId,file,signal).catch(async error=>{
    try{return await hostFailure(error)}finally{await handoff.close()}
  })
  // An idle host can exit, or still see an older owner after a user finishes
  // in another client. Reattach only before journalling a turn/start intent.
  async function idle(){
    for(let retry=0;;retry++){
      active()
      try{return await host.current()}
      catch(error){
        // Another client still owns the original chat. Release the offer,
        // never steer that client or keep an old dispatch until it leaves.
        if(error instanceof ApiError&&error.code==='CHAT_HOST_THREAD_RESUME_BUSY')return
        if(local.pending||retry>=2||error instanceof HostStop||!(error instanceof ApiError)||!error.code.startsWith('CHAT_HOST_'))throw error
        emit('reattach',{code:error.code})
        await host.close()
        await delay(1200*(retry+1),undefined,{signal})
        active()
        host=await codexHost(b.codex,b.cwd,b.threadId,file,signal)
      }
    }
  }
  // Resolve only this turn's exact claim, under the same delegated identity.
  // No credential or lease is persisted. An absent receipt never triggers a
  // claim, and a restarted observer does not resume an old heartbeat.
  let denied:ApiError|undefined
  function heartbeat(d:DispatchTarget,request:string,turn:string){
    type Claim={id:string,kind:string,workId:string,lease:string,revision:number,workRevision:number,round:number,deadline:string,
      pickup?:string,delivery?:string,testing?:boolean}
    let next=0,attempt=0,limit=expires,claim:Claim|undefined
    let conflict:{revision:number,after:number}|undefined
    function deliveryKey(delivery?:Json){
      if(delivery&&Number.isSafeInteger(delivery.round)&&delivery.round>0&&delivery.build&&delivery.code)
        return digest(JSON.stringify([delivery.round,delivery.build,delivery.code]))
    }
    function pickupKey(ticket:Json){
      const r=ticket?.run,snapshot=ticket?.context?.snapshotId
      // A stale receipt strips the original text, but retains these immutable
      // fields. Keep only their in-memory digest, apart from the live lease.
      if(!ticket?.restricted&&r&&fingerprint.safeParse(snapshot).success)
        return digest(JSON.stringify([snapshot,r.id,r.agentId,r.workspace,r.round,r.kind,r.action,r.workId,r.workRevision,
          r.revision,r.deadline,r.expiresAt,r.automatic,r.state,ticket.item?.id,ticket.item?.revision]))
    }
    async function currentClaim(original:Claim,recheck=true):Promise<Json>{
      const {id,kind,workId,workRevision,round,lease,deadline}=original
      const {result}=await client.command('automation.context',{id,workId,lease})
      const context=result?.context,ref=context?.run,scope=context?.scope
      // A progress report can advance the run, never move this observer to
      // another object, lease round or agent. Use only the live projection.
      if(result?.restricted||result?.stale!==false||context?.stale!==false||context.project?.id!==b.project||
        scope?.actorId!==b.principal||scope.workspace!==''||scope.round!==round||scope.deadline!==deadline||
        !Array.isArray(scope.capabilities)||!scope.capabilities.includes(d.action)||
        ![ref,scope].every(v=>v?.id===id&&v.kind===kind&&v.workId===workId&&v.action===d.action)||
        ref.deadline!==deadline||scope.workRevision!==ref.workRevision||!Number.isSafeInteger(ref.revision)||ref.revision<original.revision||
        !(Date.parse(ref.expiresAt)<=Date.parse(deadline)))throw forbidden()
      const qa=kind==='task'&&d.action==='verify'
      const delivery=qa?deliveryKey(context.delivery):undefined
      if(original.delivery&&original.delivery!==delivery)throw workUnconfirmed()
      if(ref.workRevision!==workRevision){
        // Only an action recorded on this exact lease can move its item by
        // one revision. The state of a task alone is not proof of who moved it.
        const parent=context.requirement,base=parent?.discussionBase
        const discussion=kind==='requirement'&&d.action==='plan'&&parent?.id===workId&&
          (parent.revision===ref.workRevision||Number.isSafeInteger(parent.revision)&&parent.revision>ref.workRevision&&
            Number.isSafeInteger(base)&&base>0&&base<=workRevision)
        const command=qa&&!original.testing&&delivery&&context.task?.id===workId&&context.task.revision===ref.workRevision&&
          context.task.state==='待测试'?'task.integrate':
          discussion?'requirement.comment':undefined
        if(!command||ref.workRevision!==workRevision+1||ref.revision<=original.revision)throw workUnconfirmed()
        const view=await client.snapshot('overview')
        const run=view.data?.runs?.find((r:Json)=>r.id===id)
        if(view.user?.id!==b.principal||run?.agentId!==b.principal||run.workspace!=='')throw forbidden()
        if(run.round!==round||run.automatic!==true||run.state!=='运行中'||run.kind!==kind||run.workId!==workId||run.action!==d.action||
          run.deadline!==deadline||run.workRevision!==ref.workRevision||run.command!==command||run.outcome!==command||
          run.resultId!==workId)throw workUnconfirmed()
        if(recheck&&run.revision>ref.revision)return currentClaim(original,false)
        if(run.revision!==ref.revision||run.expiresAt!==ref.expiresAt)throw workUnconfirmed()
        original.workRevision=ref.workRevision
      }
      if(qa){
        original.delivery??=delivery
        original.testing||=context.task?.state==='待测试'
      }
      if(!(Date.parse(ref.expiresAt)>Date.now()))throw unknown()
      return context
    }
    async function readClaim(result:Json){
      const r=result?.run,item=result?.item,lease=result?.lease
      if(result?.restricted||r?.automatic!==true||r.state!=='运行中'||!r.id||!r.workId||!lease||
        r.agentId!==b.principal||r.workspace!==''||r.action!==d.action||item?.id!==r.workId||item.revision!==r.workRevision||
        ![r.round,r.revision,r.workRevision].every(n=>Number.isSafeInteger(n)&&n>0))throw forbidden()
      const original:Claim={id:r.id,kind:r.kind,workId:r.workId,lease,revision:r.revision,workRevision:r.workRevision,
        round:r.round,deadline:r.deadline,pickup:pickupKey(result)}
      if(!result.context?.stale){
        checkDispatchClaim(d,result,b.principal,'',request)
        if(r.kind==='task'&&d.action==='verify'){
          original.delivery=deliveryKey(item)??deliveryKey(result.context?.delivery)
          original.testing=item.state==='待测试'
        }
        return original
      }
      // GET of the original claim redacts item details when its snapshot has
      // changed. Never renew from this receipt alone or replay the claim.
      if(result.context.stale!==true||!fingerprint.safeParse(result.context.snapshotId).success)throw forbidden()
      const context=await currentClaim(original)
      let verified=item
      if(d.kind==='requirement'&&d.action==='develop'&&r.kind==='task'){
        if(context.task?.id!==r.workId||context.task.revision!==r.workRevision||context.requirement?.id!==d.id||
          !Number.isSafeInteger(context.requirement.revision))throw forbidden()
        verified={...item,req:context.requirement.id}
      }else if(d.kind==='maintenance'&&r.kind==='maintenance'&&d.id!==r.workId){
        // Ordinary scheduled work has no routine profile. Confirm the rule
        // and occurrence on the materialized item under this same run.
        const view=await client.snapshot('work',{kind:r.kind,id:r.workId})
        const detail=view.data?.detail,latest=detail?.brief?.run
        if(view.user?.id!==b.principal||latest?.id!==r.id||latest.round!==r.round||latest.state!=='运行中')throw forbidden()
        verified=detail.item
      }
      checkDispatchClaim(d,{run:r,item:verified,lease,context},b.principal,'',request)
      original.revision=context.run.revision
      return original
    }
    function schedule(r:Json){
      const start=Date.parse(r.heartbeatAt),span=Date.parse(r.expiresAt)-start
      if(!(span>0))throw forbidden()
      limit=Math.min(expires,Date.parse(r.expiresAt))
      next=start+span/3
    }
    return async()=>{
      if(Date.now()<next||Date.now()>=expires||local.pending?.renewal)return
      let read=true,lookingUpClaim=false,checkingLease=false,rejected=false
      try{
        // A transient failure while observing a live turn need not lose the
        // lease. Only retry a read on the next confirmed active-host tick.
        if(attempt||conflict)await permit()
        if(!claim){
          next=Date.now()+2500
          lookingUpClaim=true
          const {result}=await client.operation(request)
          lookingUpClaim=false
          checkingLease=true
          claim=await readClaim(result)
          read=false
          schedule(result.run)
          if(attempt)emit('reconnected',{turn})
          attempt=0
          return
        }
        const {id,lease}=claim
        if(conflict){
          // The previous write was explicitly rejected. Re-establish the
          // original receipt before considering a later revision, once only.
          if(!claim.pickup||Date.now()>=conflict.after)throw unknown()
          lookingUpClaim=true
          const {result}=await client.operation(request)
          lookingUpClaim=false
          if(result?.lease!==lease||pickupKey(result)!==claim.pickup)throw forbidden()
        }
        checkingLease=true
        const {run:ref}=await currentClaim(claim)
        read=false
        if(conflict&&(ref.revision<=conflict.revision||Date.parse(ref.expiresAt)!==conflict.after))throw unknown()
        claim.revision=ref.revision
        const last=await host.current(turn)
        if(last.turn!==turn||last.state!=='active'||last.status!=='inProgress'||!host.connected())throw unknown()
        active()
        const after=Date.parse(ref.expiresAt),until=Math.min(expires,Date.parse(ref.deadline))
        if(!(after>Date.now())||!Number.isFinite(until))throw unknown()
        if(attempt)emit('reconnected',{turn})
        attempt=0
        if(after>=until){next=Infinity;return}
        // Seal just the lookup coordinates, never a lease. On interruption
        // only the receipt for this exact extension can settle the turn.
        const pending=local.pending!
        const row=renewal.parse({operationId:randomUUID(),subject:renewalSubject(ref),after,until})
        pending.renewal=row
        await saveJson(path,local)
        // A terminal notification can arrive while persisting the intent.
        // This is the last synchronous check before the first network write.
        if(!host.canRenew(turn)||signal.aborted||Date.now()>=after){
          delete pending.renewal
          await saveJson(path,local)
          next=Infinity
          return
        }
        const {result:r}=await client.command('automation.renew',{id,revision:ref.revision,lease,
          dispatchHeartbeat:{dispatch:d,expiresAt:ref.expiresAt,until:b.until}},row.operationId).catch(async error=>{
          if(error instanceof ApiError&&definitiveRejection(error)){
            delete pending.renewal
            await saveJson(path,local)
            if(!conflict&&!error.operationId&&error.status===409&&error.code==='AUTOMATION_CONFLICT'&&
              claim?.pickup&&Date.now()<after){
              conflict={revision:ref.revision,after}
              rejected=true
            }
          }
          throw error
        })
        checkRenewal(row,r,b.principal)
        conflict=undefined
        delete pending.renewal
        await saveJson(path,local)
        schedule(r)
        emit('heartbeat',{turn,workId:r.workId,expiresAt:r.expiresAt})
      }catch(error){
        if(error instanceof HostStop)throw error
        if(rejected){next=0;return}
        if(!claim&&lookingUpClaim&&error instanceof ApiError&&error.status===404){attempt=0;return}
        if(read&&disconnected(error)&&!signal.aborted&&!local.pending?.renewal&&Date.now()<limit){
          const remaining=limit-Date.now()
          const waitMs=retryDelay(attempt++,Math.max(1,Math.ceil(remaining/3)))
          next=Date.now()+waitMs
          emit('reconnecting',{turn,waitMs})
          return
        }
        next=Infinity
        // A fast delivery or handback can end the lease before even the first
        // lookup. Only the original operation can distinguish this from loss
        // of access. An ended lease says nothing about the business outcome.
        const ended=(e:unknown)=>e instanceof ApiError&&e.status===409&&e.code==='LEASE_ENDED'&&!e.operationId
        const refused=checkingLease&&!local.pending?.renewal&&error instanceof ApiError&&
          [403,409].includes(error.status)&&!error.operationId&&!['CHAT_BINDING','CHAT_WORK_UNCONFIRMED'].includes(error.code)
        if((lookingUpClaim&&ended(error))||(refused&&await client.operation(request).then(()=>false,ended))){
          emit('leaseEnded',{turn,code:'LEASE_ENDED',...(claim&&{workId:claim.workId})})
          return
        }
        if(error instanceof ApiError&&[401,403].includes(error.status))denied=error
        emit('heartbeatStopped',{turn,code:error instanceof ApiError?error.code:'CHAT_UNRESOLVED',
          ...(local.pending?.renewal&&{operationId:local.pending.renewal.operationId})})
      }
    }
  }
  async function finish(target?:WakeTarget){
    const pending=local.pending!
    if(!pending.turn)throw unknown()
    const d=target?.kind==='dispatch'?target.dispatch:undefined
    const pulse=b.keepAlive&&d&&d.action!=='accept'?heartbeat(d,pending.request,pending.turn):undefined
    // If this observer restarted mid-turn, restore only the original local
    // routing information. Do not start a chat, renew, or replay a command.
    let checked=false
    const restore=async()=>{
      if(checked||!pending.route||pending.renewal)return
      checked=true
      const {binding,target:original}=pending.route
      if(binding!==routeBinding||wakeKey(original)!==pending.key)throw unknown()
      const offer=await observe(async()=>{
        const info=await permit()
        const candidate={target:structuredClone(original),revision:info.revision,trigger:'resume'}
        if(await teamwork.validate(client,candidate,info.features?.projectBrief===true))return candidate
      },true)
      if(!offer)return
      const latest=await host.current(pending.turn)
      if(latest.turn!==pending.turn||!host.connected())throw unknown()
      if(latest.state!=='active'||latest.status!=='inProgress')return
      active()
      await handoff.publish(pending.request,offer.target)
      emit('restored',{turn:pending.turn,request:pending.request,kind:original.kind})
    }
    await host.completed(pending.turn,signal,target?pulse:restore)
    await handoff.clear()
    if(pending.renewal){
      const id=pending.renewal.operationId
      const receipt=await observe(()=>client.operation(id),true).catch(()=>{throw unknown()})
      checkRenewal(pending.renewal,receipt.result,b.principal)
    }
    local.seen.push(pending.key)
    const reviewed=pending.riskKeys&&handoff.review(pending.request)
    if(pending.riskKeys&&reviewed){
      const page=await reviewed.keys()
      // A host completion is not a product decision. Suppress repeated
      // notifications, while allowing risks displaced from this page to be
      // discovered separately. Older hosts do not write a page receipt.
      const offered=pending.riskKeys.filter(key=>!page||page.includes(key))
      local.assessed=[...new Set([...(local.assessed??[]),...offered])]
      if(!page)emit('handoffUnconfirmed',{turn:pending.turn,request:pending.request})
    }
    delete local.pending
    delete local.hostStop
    await saveJson(path,local)
    await reviewed?.remove()
    emit('completed',{turn:pending.turn,request:pending.request})
    if(denied)throw denied
  }
  let afterNotice=false
  async function wait(revision:number):Promise<Offer|undefined>{
    const notice=teamwork.pending()?await teamwork.scan(client,'initial'):undefined
    // Busy conversations are serialized. Let a ready dispatch go first after
    // a message, and give unread messages the first look after a dispatch.
    if(notice&&(!afterNotice||!actions.length||teamwork.first()))return notice
    active()
    const stop=new AbortController()
    const limit=Math.min(notice?1:45,Math.max(1,Math.ceil((expires-Date.now())/1000)))
    const connection=AbortSignal.any([signal,stop.signal])
    try{
      const reader=api(options,connection)
      const waiting=b.subscriptions.map(async (route):Promise<Offer|undefined>=>{
        const item=await reader.waitForDispatch({...route,timeoutSeconds:limit})
        if(item.principal!==b.principal)throw forbidden()
        if(item.type==='timeout')return notice
        const dispatch=dispatchNotice.parse(item.dispatch)
        const target:WakeTarget={kind:'dispatch',dispatch,ends:route.ends,keepAlive:!!b.keepAlive}
        return {target,revision:item.revision,trigger:item.trigger,dispatchedAt:item.dispatchedAt}
      })
      if(teamwork.pending()&&!notice)waiting.push(teamwork.listen(reader,revision,connection))
      // A dispatch has its own timeout frame. Never race it with a local
      // timeout which would disguise a lost stream as a successful read.
      if(!actions.length)waiting.push(delay(limit*1000,notice,{signal:connection}))
      return await Promise.race(waiting)
    }finally{stop.abort()}
  }
  try{
    if(local.pending)await finish()
    let ready=false
    async function nextOffer(){
      const {revision,features}=await permit()
      // Check ownership before advertising a listener. A stopped turn may
      // still have a writer in another host. Do not consume work while busy.
      const previous=await idle()
      if(!previous||previous.state==='active'||previous.state==='changing'){
        ready=false
        emit('busy',{threadId:b.threadId})
        await delay(5000,undefined,{signal})
        return
      }
      if(previous.state!=='idle'||previous.status!=='completed')throw unknown()
      await clearHostStop()
      if(!ready)emit('ready',{threadId:b.threadId,principal:b.principal,project:b.project,previous:previous.turn,revision})
      ready=true
      active()
      const offer=await wait(revision)
      if(!offer)return
      const last=await idle()
      if(!last||last.state==='active'||last.state==='changing'||last.turn!==previous.turn){
        ready=false
        emit('busy',{threadId:b.threadId})
        await delay(15_000,undefined,{signal})
        return
      }
      if(last.state!=='idle'||last.status!=='completed')throw unknown()
      // Refresh the delegation *after* a possibly slow resume. A changed
      // project must make a new offer. A wake-up never reserves the work.
      const roles=await teamwork.validate(client,offer,features?.projectBrief===true)
      if(!roles)return
      const key=wakeKey(offer.target)
      if(local.seen.includes(key)){
        if(offer.target.kind==='dispatch')throw unknown()
        return
      }
      const current=await permit()
      if(current.revision!==offer.revision||!host.connected()){emit('stale',{kind:offer.target.kind});return}
      return {offer,last,key,roles}
    }
    while(waitingForWork()){
      const next=await observe(nextOffer)
      if(!next)continue
      const {offer,last,key,roles}=next,target=wakeTarget.parse(offer.target)
      active()
      const request=randomUUID()
      const text=wakeMessage(target,roles)
      const turn=await host.start(text,request,last.turn,async()=>{
        active()
        await handoff.prepare(request)
        local.pending={key,request,...('riskKeys' in target&&{riskKeys:target.riskKeys})}
        await saveJson(path,local)
        active()
      })
      if(turn===null){ready=false;emit('busy',{threadId:b.threadId});continue}
      local.pending!.turn=z.uuid().parse(turn)
      local.pending!.route={binding:routeBinding,target}
      await saveJson(path,local)
      active()
      await handoff.publish(request,target)
      emit('started',{request,previous:last.turn,turn,kind:target.kind,...(target.kind==='dispatch'&&{dispatch:target.dispatch}),
        trigger:offer.trigger,revision:offer.revision,dispatchedAt:offer.dispatchedAt})
      await finish(target)
      afterNotice=target.kind!=='dispatch'
    }
    done()
  }catch(error){return await hostFailure(error)}
  finally{try{await handoff.close()}finally{await host.close()}}
}

async function binding(bindingFile:string){
  const file=resolve(bindingFile),dir=dirname(file)
  try{
    await checkPrivateDir(dir)
    await access(dir,constants.R_OK|constants.W_OK|constants.X_OK)
  }catch{throw issue('CHAT_DIRECTORY')}
  // A valid template can list 64 directions for each technical action.
  const value=await loadJson(file,true,262_144).catch(()=>{throw issue('CHAT_FILE')})
  if(value===undefined)throw issue('CHAT_FILE')
  const parsed=wakeBinding.safeParse(value)
  if(!parsed.success)throw issue('CHAT_CONFIG')
  const b=parsed.data
  if(Date.parse(b.until)<=Date.now())throw issue('CHAT_EXPIRED')
  return {b,file,lock:join(dir,b.threadId+'.lock')}
}

// One contract read. No local lock acquisition, subscription, host process,
// receipt write or claim. Occupancy can change before the actual launch.
export async function checkWake(bindingFile:string,signal:AbortSignal){
  try{
    const {b,file,lock}=await binding(bindingFile)
    const {local,actions,teamwork,permit,active}=await localSetup(b,file,signal)
    await permit()
    const occupied=await checkWakeRoute(b,file,lock)
    active()
    const summary={expiresAt:b.until,remainingTurns:Math.max(0,b.maxTurns-local.seen.length-Number(!!local.pending)),
      subscriptions:b.subscriptions.length,actions:[...new Set(actions)],onboarding:teamwork.first(),mentions:!!b.mentions,review:!!b.review,
      afterParallelDelivery:b.subscriptions.some(s=>s.afterParallelDelivery&&s.actions.includes('verify')),
      keepAlive:!!b.keepAlive&&actions.some(a=>a!=='accept')}
    if(occupied)return {...summary,...explain(issue('WORKER_BUSY')),status:'occupied'}
    if(local.hostStop)return {...summary,...explain(issue(local.hostStop)),status:local.pending?'pending':'blocked'}
    if(local.pending)return {...summary,...explain(unknown()),status:'pending'}
    if(!summary.remainingTurns)return {...summary,ok:false,status:'limit',code:'CHAT_LIMIT',message:'已用完本次绑定的唤醒次数。',
      next:'请先核对已完成的回合。需要继续接收时，再调整原绑定的次数上限。'}
    if(!actions.length&&!teamwork.pending())return {...summary,ok:false,status:'done',code:'CHAT_DONE',message:'已完成首次项目介绍。',
      next:'当前没有其他接收事项。如需接收点名或工作，请在原绑定中选择相应情形。'}
    return {...summary,ok:true,status:'ready',code:'OK',message:'本机配置与当前授权相符。',
      next:'请在专用对话结束当前回合后运行唤醒命令。启动时会再核对对话身份和空闲状态。'}
  }catch(error){signal.throwIfAborted();return explain(error)}
}

export async function wake(bindingFile:string,signal:AbortSignal){
  const {b,file,lock}=await binding(bindingFile)
  const release=await mutex(lock)
  // Expiry also bounds long reads and reconnect delays. A timeout must not
  // clear a pending start or open an extra turn in the original chat.
  const expiry=new AbortController()
  let timer:NodeJS.Timeout|undefined
  function arm(){
    const remaining=Date.parse(b.until)-Date.now()
    if(remaining<=0)expiry.abort(issue('CHAT_EXPIRED'))
    else timer=setTimeout(arm,Math.min(remaining,2_147_483_647)).unref()
  }
  try{
    arm()
    const stop=AbortSignal.any([signal,expiry.signal])
    stop.throwIfAborted()
    try{await run(b,file,stop)}catch(error){
      if(expiry.signal.aborted&&!signal.aborted)throw expiry.signal.reason
      throw error
    }
  }finally{clearTimeout(timer);await release()}
}

if(import.meta.main){
  const controller=new AbortController()
  for(const event of ['SIGINT','SIGTERM'] as const)process.once(event,()=>controller.abort())
  try{
    if(process.argv[2]==='--check'&&process.argv.length===4){
      const result=await checkWake(process.argv[3],controller.signal)
      emit('checked',result)
      if(!result.ok)process.exitCode=1
    }else if(process.argv.length===3&&!process.argv[2].startsWith('--'))await wake(process.argv[2],controller.signal)
    else throw issue('CHAT_USAGE')
  }catch(error){
    if(!controller.signal.aborted){
      emit(process.argv[2]==='--check'?'checked':'stopped',explain(error))
      process.exitCode=1
    }
  }
}
