import { randomUUID } from 'node:crypto'
import { createHmac } from 'node:crypto'
import { ordered,providerEvent,type ProviderEvent } from '../server/automation/provider.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { actions, briefQuery, dispatchRequest, id, kinds, policySchema, revision, WORKFLOW_PROTOCOL } from '../server/automation/contract.ts'
import { dispatchCloseCode, readDispatch } from './dispatch.ts'

export type Json = Record<string, any>
type View = 'tools' | 'tasks' | 'watch' | 'context' | 'brief' | 'overview' | 'work' | 'inbox'
export type Config = { url:string, project:string, token:string, timeout?:number, mcpResource?:string }
export function config(env = process.env): Config {
  return { url:env.DEVFLOW_URL || 'http://127.0.0.1:5197', project:env.DEVFLOW_PROJECT ?? '', token:env.DEVFLOW_TOKEN ?? '' }
}
export class ApiError extends Error {
  status: number
  code: string
  operationId?: string
  constructor(status: number, code: string, message: string, operationId?:string) {
    super(message)
    this.status = status
    this.code = code
    this.operationId = operationId
  }
}
export const supportsPreviewRestore=(info?:Json)=>info?.protocol===WORKFLOW_PROTOCOL&&info.features?.previewRestore===true
export const supportsEmptyClaimReceipt=(info?:Json)=>info?.protocol===WORKFLOW_PROTOCOL&&info.features?.emptyClaimReceipt===true
export function requireRejectionRecovery(info:Json){
  if(info.protocol!==WORKFLOW_PROTOCOL||info.features?.recoverRejection!==true)
    throw new ApiError(409,'WORKFLOW_PROTOCOL','当前委托或服务未开放原驳回续交，请保留原件并按原号核对')
}
// A profile restriction is part of the requested work. Stripping a field to
// make a claim work on an older installation could change what gets claimed.
export function checkPickupFeatures(profile:Json|undefined,info:Json|undefined){
  const missing=[]
  if(profile?.hosted&&(info?.protocol!==WORKFLOW_PROTOCOL||info?.features?.hostedProfile!==true))missing.push('托管分支（hostedProfile）')
  if(profile?.assistAction&&(info?.protocol!==WORKFLOW_PROTOCOL||info?.features?.assistAction!==true))missing.push('协助职责（assistAction）')
  if(profile?.previewRestore&&!supportsPreviewRestore(info))missing.push('原构建预览恢复（previewRestore）')
  if(missing.length)throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未声明支持'+missing.join('、')+'。请升级服务并重新预检，原操作请按原号查询')
}
export const unknownOutcome = (operationId:string) => new ApiError(0,'OUTCOME_UNKNOWN',
  '写入结果尚未确认，请用原 operationId 查询回执，勿重复执行',operationId)
// A 404 can race the first transaction. A blind retry could also pick up
// unrelated work after a legacy empty claim that had no stored receipt.
export const lookupAfterDisconnect = (name:string,payload:Json) => payload.verificationBlock!==undefined||payload.dispatchHeartbeat!==undefined||
  name==='claim_next'||name==='automation.next'||name==='claim_task'||name==='automation.claim'||
  ['accept_requirement','automation.requirementAccept','comment_requirement','automation.requirementComment',
    'reply_mention','agent.replyMention','ack_mention','agent.ackMention','create_proposal','automation.proposalCreate'].includes(name)||
  name==='automation.execute'&&payload.command==='requirement.comment'||
  (payload.payload?.restoreFrom!==undefined&&['automation.execute','submit_candidate'].includes(name))||
  (payload.productKey!==undefined&&['automation.requirementEdit','automation.requirementSchedule','edit_requirement','schedule_requirement'].includes(name))||
  ['automation.reserveDelivery','automation.reserveRollout','reserve_delivery_action','reserve_rollout_action'].includes(name)
// A timeout may be raised by a proxy while the project transaction commits.
export const definitiveRejection=(error:ApiError)=>error.status>=400&&error.status<500&&
  error.status!==408&&error.code!=='OUTCOME_UNKNOWN'&&error.code!=='EVIDENCE_UNKNOWN'
export function checkedReceipt(value:Json){
  if(!value||!Number.isSafeInteger(value.revision)||value.revision<1||!Object.hasOwn(value,'result'))
    throw new ApiError(0,'TRANSPORT','本地接口未返回有效回执')
  return value
}
export function safeError(error: unknown) {
  return error instanceof ApiError ? { error:error.message, code:error.code, status:error.status,
    ...(error.operationId && {operationId:error.operationId}) } :
    {error:'连接器处理失败，请核对本地设置和执行端协议',code:'CONNECTOR_ERROR',status:0}
}
// This is also the allowlist for resource reads and JSON Lines. Never relay
// the raw snapshot, event revision, or future fields such as message text.
const inboxView=z.object({
  view:z.literal('inbox'),project:z.object({id}),user:z.object({kind:z.literal('agent'),id}),revision,
  data:z.object({
    agents:z.tuple([z.object({id,capabilities:z.array(z.string())})]),
    policies:z.tuple([z.object({mode:policySchema.shape.mode,paused:z.boolean()})]),
    inbox:z.object({
      mentions:z.array(z.object({id,comment:id,time:z.string().min(1),kind:z.enum(['requirement','bug']).optional(),
        source:z.enum(['description','observation']).optional()})),
      decisions:z.array(z.object({id,req:id,revision})),
      items:z.array(z.object({kind:z.enum(kinds),id,state:id,action:z.enum(actions),mode:policySchema.shape.mode,claimable:z.boolean()})),
    }),
  }),
})
function checkedInbox(snapshot:Json) {
  const result=inboxView.safeParse(snapshot)
  if(!result.success || result.data.user.id!==result.data.data.agents[0].id){
    throw new ApiError(403,'FORBIDDEN','收件箱须为本人授权的精简视图，请核对服务版本和授权')
  }
  return result.data
}
export function inboxSnapshot(snapshot:Json) {
  const {project,user,data}=checkedInbox(snapshot)
  return {projectId:project.id,agentId:user.id,paused:data.policies[0].paused,...data.inbox}
}
function inboxError(status:number) {
  return new ApiError(status,status===401?'UNAUTHENTICATED':status===403?'FORBIDDEN':'HTTP_ERROR',
    '无法读取收件箱，请检查项目地址、服务与当前授权')
}
function dispatchClosed(code:z.infer<typeof dispatchCloseCode>) {
  const reason={FORBIDDEN:'派工授权已失效',RUNNER_REPLACED:'执行实例已被接替，请停止旧实例',
    RUNNER_NOT_READY:'执行实例尚未就绪，请重新预检',DISPATCH_PAUSED:'项目已暂停主动派工',TRANSPORT:'派工连接中断，请检查服务连接'}
  return new ApiError(code==='FORBIDDEN'?403:code==='TRANSPORT'?0:409,code,reason[code])
}
// Shared only by requests on the same stdio connection. This is a veto,
// never an authorization cache. The server still checks every write.
export type ProtocolState={incompatible?:boolean}
export function api(options: Config = config(), signal?:AbortSignal,protocol:ProtocolState={}) {
  const {url, project, token, timeout=10000} = options
  const base = URL.parse(url)
  const loopback = !!base && ['127.0.0.1','[::1]','localhost'].includes(base.hostname)
  const validProtocol = !!base && (loopback ? ['http:','https:'].includes(base.protocol) : base.protocol === 'https:')
  const cleanPath = base ? base.pathname.replace(/\/+$/,'') : ''
  const rawPath = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/,'')
  const validPath = !/\/\.{1,2}(?:\/|$)/.test(rawPath) && (!cleanPath || (/^\/(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/.test(cleanPath) && !cleanPath.split('/').some(s=>s==='.'||s==='..')))
  if (!base || !validProtocol || !validPath || base.username || base.password || base.search || base.hash || base.port === '5432' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(project) || !/^[a-zA-Z0-9_-]+$/.test(token)) {
    throw new ApiError(400,'CONFIG','需要本机或 HTTPS 的 DEVFLOW_URL、DEVFLOW_PROJECT 和独立 DEVFLOW_TOKEN')
  }
  const path = base.origin + cleanPath + '/api/projects/' + project
  const auth={Authorization:'Bearer '+token,...(options.mcpResource&&{'X-DevFlow-MCP-Resource':options.mcpResource})}
  function observeVersion(value:unknown){
    if(value!==undefined)protocol.incompatible=value!==WORKFLOW_PROTOCOL
  }
  function requireCompatible(){
    if(protocol.incompatible)throw new ApiError(409,'WORKFLOW_PROTOCOL','当前协议不兼容，请重新核对接入契约，原操作请按原号查询')
  }
  let principal:string|undefined
  let previousWatch:{tag:string,body:string}|undefined
  // Retry only reads across a brief service restart. Respect cancellation,
  // authentication failures and the original time budget before each retry.
  async function readThroughRestart(load:(remaining:number)=>Promise<Json>):Promise<Json>{
    const start=performance.now(),until=start+Math.min(timeout,8000)
    const waits=[180,420,900,1800,3200]
    for(let attempt=0;;attempt++){
      signal?.throwIfAborted()
      try{return await load(Math.max(1,Math.ceil(start+timeout-performance.now())))}
      catch(error){
        const pause=waits[attempt]
        if(!(error instanceof ApiError)||error.operationId||!(error.code==='TRANSPORT'||error.code==='REQUEST_TIMEOUT'||
          [502,503,504].includes(error.status))||!pause||performance.now()+pause>until)throw error
        await sleep(pause,undefined,{signal})
      }
    }
  }
  async function request(endpoint: string, body?: string, view?: View|'project-brief', signature?:{'X-DevFlow-Time':string;'X-DevFlow-Signature':string},readBudget?:number): Promise<Json> {
    if(body)requireCompatible()
    let result: Json
    let response: Response|undefined
    const prior=view==='watch'?previousWatch:undefined
    try {
      const timer=AbortSignal.timeout(readBudget??timeout)
      response = await fetch(path + endpoint, { method:body ? 'POST' : 'GET', redirect:'error', signal:signal?AbortSignal.any([signal,timer]):timer,
        headers:{ ...auth, ...(view && {'X-DevFlow-View':view}), ...(prior && {'If-None-Match':prior.tag}),
          ...(view&&['context','brief','overview','work'].includes(view)&&{'X-DevFlow-Brief':'1'}),
          ...(body ? {'Content-Type':'application/json','X-DevFlow-Protocol':WORKFLOW_PROTOCOL} : {}),...signature }, body })
      if(response.status===408){
        // Gateways can also send an empty or HTML timeout page.
        void response.body?.cancel().catch(()=>{})
        throw new ApiError(408,'REQUEST_TIMEOUT',readBudget?'读取超时，请稍后重新查看':'等待响应超时，请核对原操作')
      }
      if(view==='inbox' && !response.ok){
        void response.body?.cancel().catch(()=>{})
        throw inboxError(response.status)
      }
      if(view==='watch'){
        const tag=response.headers.get('etag')
        if(response.status===304 && prior && tag===prior.tag)return JSON.parse(prior.body)
        previousWatch=undefined
        const text=await response.text()
        result=JSON.parse(text)
        if(response.ok && tag && result?.view==='watch' && result.project?.id===project && result.user?.kind==='agent' && Array.isArray(result.data?.alerts)){
          previousWatch={tag,body:text}
        }
      }else result = await response.json() as Json
    } catch(error) {
      signal?.throwIfAborted()
      if(error instanceof ApiError)throw error
      if(response&&!response.ok&&response.status>=400&&response.status<500)
        throw new ApiError(response.status,'HTTP_ERROR','请求未获准，请核对项目、服务地址和当前授权')
      if(view==='inbox')throw new ApiError(0,'TRANSPORT','未读取到收件箱，请检查服务连接')
      throw new ApiError(0,'TRANSPORT',body&&!readBudget?'服务连接中断，请按原操作编号核对结果':'暂时无法读取项目，请检查服务连接')
    }
    if (!response.ok) {
      if(result?.code==='WORKFLOW_PROTOCOL')protocol.incompatible=true
      throw new ApiError(response.status,result?.code ?? 'HTTP_ERROR',result?.error ?? '本地接口请求失败')
    }
    if (!result || typeof result!=='object' || Array.isArray(result)) {
      throw new ApiError(0,'TRANSPORT','本地接口未返回有效对象')
    }
    return result
  }
  async function snapshot(view?: View, filters?: Json):Promise<Json> {
    const query=filters && (view==='tasks'||view==='work'||view==='overview'||view==='context'||view==='brief')
      ? new URLSearchParams(filters).toString() : ''
    const result = await readThroughRestart(ms=>request(query?'?'+query:'',undefined,view,undefined,ms))
    if(view==='inbox'){
      // Do not fall back to a full project on an older server.
      if(result.project?.id!==project)throw new ApiError(403,'FORBIDDEN','收件箱项目与当前授权不符')
      const inbox=checkedInbox(result)
      principal=inbox.user.id
      return inbox
    }
    const data=result.data
    const reduced=view && result.view===view && Array.isArray(data?.agents) && Array.isArray(data?.policies) &&
      (view==='watch'?Array.isArray(data.alerts):Array.isArray(data.skills) &&
        (view==='tools'||(view==='tasks'?Array.isArray(data.page?.items):
          view==='work'?result.target?.kind===filters?.kind && result.target?.id===filters?.id &&
            (data.detail===null || data.detail?.item?.id===filters?.id):
          Array.isArray(data.queue)&&Array.isArray(data.decisions)&&(view!=='overview'||Array.isArray(data.runs)))))
    if (result.user?.kind !== 'agent' || result.project?.id !== project || (!reduced && !(result.view===undefined && Array.isArray(data?.queue)))) {
      throw new ApiError(403,'FORBIDDEN','连接器仅接受当前项目的受托 Agent 身份')
    }
    observeVersion(data.policies?.[0]?.protocol)
    principal=result.user.id
    return result
  }
  async function brief(target:Json={}):Promise<Json>{
    const input=briefQuery.safeParse(target)
    if(!input.success)throw new ApiError(400,'INVALID_INPUT','请同时提供工作类型和编号，或留空查看项目概况')
    const {kind,id,riskOffset}=input.data
    const params=new URLSearchParams(kind&&id?{kind,id}:{})
    if(riskOffset!==undefined)params.set('riskOffset',String(riskOffset))
    const query=params.size?'?'+params:''
    const value=await readThroughRestart(ms=>request(query,undefined,'project-brief',undefined,ms))
    const b=value.data?.brief
    // Older services may ignore the projection header. Never return their full snapshot.
    if(value.view!=='project-brief'||value.project?.id!==project||value.user?.kind!=='agent'||
        !b||b.projectId!==project||!b.principal||b.principal!==value.user.id||principal&&b.principal!==principal||
        b.revision!==value.revision||!Array.isArray(b.roles)||!Array.isArray(b.risks)||
        (kind?(b.focus?.kind!==kind||b.focus?.id!==id):b.focus!==undefined))
      throw new ApiError(409,'WORKFLOW_PROTOCOL','项目简报与本次授权或工作不符，请核对服务版本')
    observeVersion(b.protocol)
    requireCompatible()
    principal=value.user.id
    return b
  }
  async function events(connection:AbortSignal, listener:'mcp'|'cli'|'worker') {
    const response=await fetch(path+'/events',{redirect:'error',signal:signal?AbortSignal.any([signal,connection]):connection,
      headers:{...auth,Accept:'text/event-stream',...(listener==='worker'?{'X-DevFlow-Ready':'1'}:{'X-DevFlow-Inbox':listener})}})
    if(!response.ok)throw inboxError(response.status)
    if(!response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')??'')){
      throw new ApiError(400,'STREAM_UNAVAILABLE','服务未返回项目事件流，请检查代理和服务版本')
    }
    return response.body
  }
  // A push is only a hint. Never run this POST through command retry or claim
  // on the caller's behalf. Allow the server's timeout frame time to arrive.
  async function waitForDispatch(input:Json):Promise<Json> {
    requireCompatible()
    const parsed=dispatchRequest.safeParse(input)
    if(!parsed.success)throw new ApiError(400,'INVALID_INPUT','请核对派工动作、执行范围和等待时长')
    const {actions,ends,timeoutSeconds=45}=parsed.data
    const controller=new AbortController()
    const connection=signal?AbortSignal.any([signal,controller.signal]):controller.signal
    const timer=setTimeout(()=>controller.abort(),timeoutSeconds*1000+5000)
    try {
      connection.throwIfAborted()
      const response=await fetch(path+'/automation/dispatch',{method:'POST',redirect:'error',signal:connection,
        headers:{...auth,'Content-Type':'application/json',Accept:'text/event-stream','X-DevFlow-Protocol':WORKFLOW_PROTOCOL},
        body:JSON.stringify(input)})
      const version=response.headers.get('X-DevFlow-Protocol')
      if(version!==null&&version!==WORKFLOW_PROTOCOL)protocol.incompatible=true
      requireCompatible()
      if(!response.ok){
        if(response.status===401)throw new ApiError(401,'UNAUTHENTICATED','请重新核对派工身份')
        if(response.status===403)throw dispatchClosed('FORBIDDEN')
        if(response.status===408)throw new ApiError(408,'REQUEST_TIMEOUT','派工连接超时，未收到派工结果')
        if(response.status===409){
          const value=await response.json().catch(()=>null)
          if(value?.code==='WORKFLOW_PROTOCOL')protocol.incompatible=true
          requireCompatible()
          const code=dispatchCloseCode.safeParse(value?.code)
          if(code.success)throw dispatchClosed(code.data)
        }
        throw new ApiError(response.status,'HTTP_ERROR','无法等待派工，请核对服务版本和授权范围')
      }
      if(response.status!==200||!response.body||!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type')??''))
        throw new ApiError(400,'STREAM_UNAVAILABLE','服务未返回派工事件流，请检查代理和服务版本')
      const result=await readDispatch(response.body,connection,first=>{
        if(first.protocol!==WORKFLOW_PROTOCOL)protocol.incompatible=true
        requireCompatible()
        if(first.project!==project.toLowerCase()||principal!==undefined&&first.principal!==principal)throw dispatchClosed('FORBIDDEN')
      })
      connection.throwIfAborted()
      if(result.type==='closed')throw dispatchClosed(result.code)
      requireCompatible()
      if(result.type==='dispatch'&&(!actions.includes(result.dispatch.action)||ends?.length&&result.end&&!ends.includes(result.end)))
        throw new ApiError(403,'FORBIDDEN','收到的派工超出本次等待范围')
      return result
    } catch(error) {
      if(signal?.aborted)throw new ApiError(0,'CANCELLED','已取消等待派工')
      if(controller.signal.aborted)throw new ApiError(408,'REQUEST_TIMEOUT','派工连接超时，未收到派工结果')
      if(error instanceof ApiError)throw error
      if(error instanceof z.ZodError||error instanceof SyntaxError)throw new ApiError(0,'DISPATCH_INVALID','派工事件格式无效，请核对服务版本')
      throw dispatchClosed('TRANSPORT')
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
  async function receipt(path:string,body?:string) {
    return checkedReceipt(await request(path,body))
  }
  const operation = (operationId: string) => receipt('/operations/' + encodeURIComponent(operationId))
  async function command(type: string, payload: Json, operationId: string = randomUUID()) {
    // Serialize exactly once. A lost response must never reissue work under a new id.
    const body = JSON.stringify({type,payload,operationId})
    const read=['automation.inspect','automation.context','automation.preview','automation.template','automation.productQueue','automation.deliveryCandidate','automation.rolloutCandidate','automation.rolloutQueue','memory.search','knowledge.read','agent.discussionTargets'].includes(type)
    if(read)return readThroughRestart(async ms=>checkedReceipt(await request('/commands',body,undefined,undefined,ms)))
    let send=true,lookupOnly=lookupAfterDisconnect(type,payload)
    for (let attempt=0;attempt<3;attempt++) {
      // A cancellation may arrive during authorization or backoff. Never
      // initiate another POST. An in-flight write may still commit remotely.
      signal?.throwIfAborted()
      if (send) {
        try { return await receipt('/commands',body) }
        catch(error) {
          if (!(error instanceof ApiError) || definitiveRejection(error)) throw error
          if(error.status===408||error.code==='OUTCOME_UNKNOWN')lookupOnly=true
        }
      }
      if (attempt<2) await sleep(100 * 2 ** attempt,undefined,{signal})
      try { return await operation(operationId) }
      catch (lookup) {
        if (!(lookup instanceof ApiError)) throw lookup
        send=!lookupOnly&&lookup.status===404
        if (lookup.status!==404&&definitiveRejection(lookup)) break
      }
    }
    throw unknownOutcome(operationId)
  }
  const runnerUpdate=(update:Json)=>request('/automation/runner',JSON.stringify(update))
  async function contract(){
    const info=await readThroughRestart(ms=>request('/automation/contract',undefined,undefined,undefined,ms))
    if(info.project!==project||!info.principal)throw new ApiError(409,'WORKFLOW_PROTOCOL','请核对接入项目和受托身份')
    observeVersion(info.protocol)
    principal=info.principal
    return info
  }
  async function submitEvidence(input:ProviderEvent,key:string){
    const data=providerEvent.parse(input)
    if(data.project!==project||Buffer.byteLength(key)<32)throw new ApiError(403,'FORBIDDEN','项目或来源配置无效')
    const time=String(Date.now()),body=JSON.stringify(ordered(data))
    const signature=createHmac('sha256',key).update(time+'.'+body).digest('hex')
    try{
      const result=await request('/automation/evidence',body,undefined,{'X-DevFlow-Time':time,'X-DevFlow-Signature':signature})
      if(result.eventId!==data.eventId||!Number.isSafeInteger(result.revision))throw unknownOutcome(data.eventId)
      return result
    }catch(error){
      if(error instanceof ApiError&&definitiveRejection(error))throw error
      throw new ApiError(0,'EVIDENCE_UNKNOWN','来源回执未知，仅可按原事件号与原始内容核对',data.eventId)
    }
  }
  return {snapshot,brief,command,operation,project,serviceAddress:base.origin+cleanPath,events,waitForDispatch,runnerUpdate,contract,submitEvidence}
}
export type Api = ReturnType<typeof api>
