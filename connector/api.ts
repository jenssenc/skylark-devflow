import { randomUUID } from 'node:crypto'
import { createHmac } from 'node:crypto'
import { ordered,providerEvent,type ProviderEvent } from '../server/automation/provider.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { actions, id, kinds, policySchema, revision, WORKFLOW_PROTOCOL } from '../server/automation/contract.ts'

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
// A profile restriction is part of the requested work. Stripping a field to
// make a claim work on an older installation could change what gets claimed.
export function checkPickupFeatures(profile:Json|undefined,info:Json|undefined){
  const missing=[]
  if(profile?.hosted&&(info?.protocol!==WORKFLOW_PROTOCOL||info?.features?.hostedProfile!==true))missing.push('托管分支（hostedProfile）')
  if(profile?.assistAction&&(info?.protocol!==WORKFLOW_PROTOCOL||info?.features?.assistAction!==true))missing.push('协助职责（assistAction）')
  if(missing.length)throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未声明支持'+missing.join('、')+'。请升级服务并重新预检，原操作请按原号查询')
}
export const unknownOutcome = (operationId:string) => new ApiError(0,'OUTCOME_UNKNOWN',
  '写入结果尚未确认，请用原 operationId 查询回执，勿重复执行',operationId)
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
  let previousWatch:{tag:string,body:string}|undefined
  async function request(endpoint: string, body?: string, view?: View, signature?:{'X-DevFlow-Time':string;'X-DevFlow-Signature':string}): Promise<Json> {
    if(body&&protocol.incompatible)throw new ApiError(409,'WORKFLOW_PROTOCOL','当前协议不兼容，请重新核对接入契约，原操作请按原号查询')
    let result: Json
    let response: Response
    const prior=view==='watch'?previousWatch:undefined
    try {
      const timer=AbortSignal.timeout(timeout)
      response = await fetch(path + endpoint, { method:body ? 'POST' : 'GET', redirect:'error', signal:signal?AbortSignal.any([signal,timer]):timer,
        headers:{ ...auth, ...(view && {'X-DevFlow-View':view}), ...(prior && {'If-None-Match':prior.tag}),
          ...(body ? {'Content-Type':'application/json','X-DevFlow-Protocol':WORKFLOW_PROTOCOL} : {}),...signature }, body })
      if(response.status===408){
        // Gateways can also send an empty or HTML timeout page.
        void response.body?.cancel().catch(()=>{})
        throw new ApiError(408,'REQUEST_TIMEOUT','等待响应超时，请核对原操作')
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
      if(view==='inbox')throw new ApiError(0,'TRANSPORT','未读取到收件箱，请检查服务连接')
      throw new ApiError(0,'TRANSPORT','本地接口未返回可确认的结果，请核对同一操作标识')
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
    const result = await request(query?'?'+query:'',undefined,view)
    if(view==='inbox'){
      // Do not fall back to a full project on an older server.
      if(result.project?.id!==project)throw new ApiError(403,'FORBIDDEN','收件箱项目与当前授权不符')
      return checkedInbox(result)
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
    return result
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
  async function receipt(path:string,body?:string) {
    return checkedReceipt(await request(path,body))
  }
  const operation = (operationId: string) => receipt('/operations/' + encodeURIComponent(operationId))
  async function command(type: string, payload: Json, operationId: string = randomUUID()) {
    // Serialize exactly once. A lost response must never reissue work under a new id.
    const body = JSON.stringify({type,payload,operationId})
    const read=['automation.inspect','automation.context','automation.preview','automation.template','automation.productQueue','automation.deliveryCandidate','automation.rolloutCandidate','automation.rolloutQueue','memory.search','knowledge.read','agent.discussionTargets'].includes(type)
    // The interrupted verifier has only one sealed verdict. A missing
    // receipt may race a commit, including for the closing cost or release.
    let send=true,lookupOnly=payload.verificationBlock!==undefined&&
      ['automation.execute','automation.progress','automation.release'].includes(type)
    for (let attempt=0;attempt<3;attempt++) {
      // A cancellation may arrive during authorization or backoff. Never
      // initiate another POST. An in-flight write may still commit remotely.
      signal?.throwIfAborted()
      if (send) {
        try { return await receipt('/commands',body) }
        catch(error) {
          if (!(error instanceof ApiError) || definitiveRejection(error)) throw error
          if(!read&&(error.status===408||error.code==='OUTCOME_UNKNOWN'))lookupOnly=true
          if (read && attempt===2) throw error
        }
      }
      if (attempt<2) await sleep(100 * 2 ** attempt,undefined,{signal})
      if (read) continue // Read commands never produce a stored operation.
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
    const info=await request('/automation/contract')
    if(info.project!==project||!info.principal)throw new ApiError(409,'WORKFLOW_PROTOCOL','请核对接入项目和受托身份')
    observeVersion(info.protocol)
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
  return {snapshot,command,operation,project,events,runnerUpdate,contract,submitEvidence}
}
export type Api = ReturnType<typeof api>
