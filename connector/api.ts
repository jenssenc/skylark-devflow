import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { actions, id, kinds, policySchema, revision } from '../server/automation/contract.ts'

export type Json = Record<string, any>
type View = 'tools' | 'tasks' | 'watch' | 'context' | 'brief' | 'overview' | 'work' | 'inbox'
export type Config = { url:string, project:string, token:string, timeout?:number }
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
export const unknownOutcome = (operationId:string) => new ApiError(0,'OUTCOME_UNKNOWN',
  '写入结果尚未确认，请用原 operationId 查询回执，勿重复执行',operationId)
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
      mentions:z.array(z.object({id,comment:id,time:z.string().min(1)})),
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
export function api(options: Config = config(), signal?:AbortSignal) {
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
  let previousWatch:{tag:string,body:string}|undefined
  async function request(endpoint: string, body?: string, view?: View): Promise<Json> {
    let result: Json
    let response: Response
    const prior=view==='watch'?previousWatch:undefined
    try {
      const timer=AbortSignal.timeout(timeout)
      response = await fetch(path + endpoint, { method:body ? 'POST' : 'GET', redirect:'error', signal:signal?AbortSignal.any([signal,timer]):timer,
        headers:{ Authorization:'Bearer ' + token, ...(view && {'X-DevFlow-View':view}), ...(prior && {'If-None-Match':prior.tag}),
          ...(body ? {'Content-Type':'application/json'} : {}) }, body })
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
    if (!response.ok) throw new ApiError(response.status,result?.code ?? 'HTTP_ERROR',result?.error ?? '本地接口请求失败')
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
    return result
  }
  async function events(connection:AbortSignal, listener:'mcp'|'cli'|'worker') {
    const response=await fetch(path+'/events',{redirect:'error',signal:signal?AbortSignal.any([signal,connection]):connection,
      headers:{Authorization:'Bearer '+token,Accept:'text/event-stream',...(listener==='worker'?{}:{'X-DevFlow-Inbox':listener})}})
    if(!response.ok)throw inboxError(response.status)
    if(!response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')??'')){
      throw new ApiError(400,'STREAM_UNAVAILABLE','服务未返回项目事件流，请检查代理和服务版本')
    }
    return response.body
  }
  async function receipt(path:string,body?:string) {
    const response=await request(path,body)
    if (!Number.isSafeInteger(response.revision) || response.revision<1 || !Object.hasOwn(response,'result')) {
      throw new ApiError(0,'TRANSPORT','本地接口未返回有效回执')
    }
    return response
  }
  const operation = (operationId: string) => receipt('/operations/' + encodeURIComponent(operationId))
  async function command(type: string, payload: Json, operationId: string = randomUUID()) {
    // Serialize exactly once. A lost response must never reissue work under a new id.
    const body = JSON.stringify({type,payload,operationId})
    const read=type==='automation.inspect'||type==='automation.context' || type==='memory.search' || type==='knowledge.read' || type==='agent.discussionTargets'
    let send=true
    for (let attempt=0;attempt<3;attempt++) {
      // A cancellation may arrive during authorization or backoff. Never
      // initiate another POST. An in-flight write may still commit remotely.
      signal?.throwIfAborted()
      if (send) {
        try { return await receipt('/commands',body) }
        catch(error) {
          if (!(error instanceof ApiError) || (error.status && error.status < 500 && error.code!=='OUTCOME_UNKNOWN')) throw error
          if (read && attempt===2) throw error
        }
      }
      if (attempt<2) await sleep(100 * 2 ** attempt,undefined,{signal})
      if (read) continue // Read commands never produce a stored operation.
      try { return await operation(operationId) }
      catch (lookup) {
        if (!(lookup instanceof ApiError)) throw lookup
        send=lookup.status===404
        if (!send && lookup.status && lookup.status<500) break
      }
    }
    throw unknownOutcome(operationId)
  }
  const runnerUpdate=(update:Json)=>request('/automation/runner',JSON.stringify(update))
  return {snapshot,command,operation,project,events,runnerUpdate}
}
export type Api = ReturnType<typeof api>
