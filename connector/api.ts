import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

export type Json = Record<string, any>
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
  async function request(endpoint: string, body?: string): Promise<Json> {
    let result: Json
    let response: Response
    try {
      const timer=AbortSignal.timeout(timeout)
      response = await fetch(path + endpoint, { method:body ? 'POST' : 'GET', redirect:'error', signal:signal?AbortSignal.any([signal,timer]):timer,
        headers:{ Authorization:'Bearer ' + token, ...(body ? {'Content-Type':'application/json'} : {}) }, body })
      result = await response.json() as Json
    } catch {
      signal?.throwIfAborted()
      throw new ApiError(0,'TRANSPORT','本地接口未返回可确认的结果，请核对同一操作标识')
    }
    if (!response.ok) throw new ApiError(response.status,result?.code ?? 'HTTP_ERROR',result?.error ?? '本地接口请求失败')
    if (!result || typeof result!=='object' || Array.isArray(result)) {
      throw new ApiError(0,'TRANSPORT','本地接口未返回有效对象')
    }
    return result
  }
  async function snapshot() {
    const result = await request('')
    if (result.user?.kind !== 'agent' || result.project?.id !== project || !Array.isArray(result.data?.queue)) {
      throw new ApiError(403,'FORBIDDEN','连接器仅接受当前项目的受托 Agent 身份')
    }
    return result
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
    const read=type==='automation.context' || type==='memory.search'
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
  return {snapshot,command,operation,project}
}
export type Api = ReturnType<typeof api>
