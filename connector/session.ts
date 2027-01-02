import { readMaterials } from './awf/materials.ts'
import { runnerSignals } from './runner.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { ApiError, api, checkedReceipt, config, definitiveRejection, lookupAfterDisconnect, unknownOutcome, type Config, type Json } from './api.ts'

type Channel = { client: Client, transport: StdioClientTransport, ready: Promise<void> }
const disconnected = () => new ApiError(0,'MCP_DISCONNECTED','本机 MCP 连接中断')

export async function connect(options: Config = config(), shutdown?:AbortSignal) {
  api(options)
  const env = {DEVFLOW_URL:options.url,DEVFLOW_PROJECT:options.project,DEVFLOW_TOKEN:options.token}
  let active: Channel | undefined
  let closed = false
  const lifetime=new AbortController()
  // One replacement child per connection, even when multiple callers notice a
  // disconnect. A late close on the old process must not retire its successor.
  async function channel() {
    if (closed) throw new ApiError(410,'MCP_CLOSED','连接已主动关闭')
    if (!active) {
      const client = new Client({name:'devflow-worker',version:'1.0.0'})
      const transport = new StdioClientTransport({command:process.execPath, args:[fileURLToPath(new URL('./mcp.ts',import.meta.url))],
        env, stderr:'ignore'})
      client.onclose = () => { if (active?.client === client) active=undefined }
      active = {client,transport,ready:client.connect(transport)}
    }
    const c = active
    try { await c.ready }
    catch {
      if (active === c) active=undefined
      await c.transport.close()
      throw disconnected()
    }
    if (active !== c || closed) throw disconnected()
    return c
  }
  async function request<T>(fn:(client:Client)=>Promise<T>, retryRead:boolean, settle=false):Promise<T> {
    const signal=settle ? undefined : shutdown
    signal?.throwIfAborted()
    const c = await channel()
    signal?.throwIfAborted()
    try { return await fn(c.client) }
    catch(error) {
      if (retryRead) signal?.throwIfAborted()
      if (active === c && c.transport.pid) throw error
      if (retryRead && !closed) return request(fn,false,settle)
      throw disconnected()
    }
  }
  async function invoke(name:string,args:Json={},settle=false,waitSignal?:AbortSignal):Promise<Json> {
    const read = !Object.hasOwn(args,'operationId') || name === 'get_operation_result'
    // Stop waiting on reads during shutdown. An in-flight write is allowed
    // to settle or look up its receipt, with no new calls or MCP replay on stop.
    const waiting=name==='wait_for_dispatch'
    const signal=waiting?AbortSignal.any([lifetime.signal,...new Set([shutdown,waitSignal].filter(s=>s!==undefined))]):
      read && !settle ? shutdown : undefined
    // Reconnect a lost listener only after the daemon rechecks the grant,
    // machine and instance. An automatic read retry would reuse all three.
    const response = await request(client=>client.callTool({name,arguments:args},undefined,{signal}),read&&!waiting,settle)
      .catch(error=>{
        if(!waiting||error instanceof ApiError)throw error
        signal?.throwIfAborted()
        throw disconnected()
      })
    const first = Array.isArray(response.content) ? response.content[0] : null
    if (!first || first.type !== 'text') throw new ApiError(0,'MCP_PROTOCOL','MCP 响应格式错误')
    let data: Json
    try { data = JSON.parse(first.text) as Json }
    catch { throw new ApiError(0,'MCP_PROTOCOL','MCP 响应不是有效的 JSON') }
    if (response.isError) throw new ApiError(data.status ?? 0,data.code,data.error,data.operationId)
    return data
  }
  const call = (name:string,args?:Json,waitSignal?:AbortSignal) => invoke(name,args,false,waitSignal)
  async function write(name:string,p:Json,operationId:string=randomUUID()) {
    const input = {...structuredClone(p),operationId}
    for (let attempt=0;;attempt++) {
      try { return checkedReceipt(await call(name,input)).result }
      catch (error) {
        if (shutdown?.aborted && error===shutdown.reason) throw error
        if (error instanceof ApiError && definitiveRejection(error)) throw error
        // Keep the same lookup-only boundary here and in the HTTP client.
        // Reconnecting stdio must not replay a protected write.
        try { return checkedReceipt(await invoke('get_operation_result',{operationId},true)).result }
        catch (lookup) {
          if (!lookupAfterDisconnect(name,input) && !shutdown?.aborted && attempt===0 && error instanceof ApiError && error.code==='MCP_DISCONNECTED' &&
              lookup instanceof ApiError && lookup.status===404) continue
          throw unknownOutcome(operationId)
        }
      }
    }
  }
  async function close() {
    closed = true
    lifetime.abort()
    const c = active
    active = undefined
    if (c) await c.client.close()
  }
  await channel()
  return { call, write, readMaterials:(materials:Json,signal:AbortSignal)=>readMaterials(options,materials,signal), list:()=>request(client=>client.listTools(undefined,{signal:shutdown}),true), close,
    runner:(profile:Json,signal:AbortSignal)=>runnerSignals(options,profile,AbortSignal.any([signal,lifetime.signal])),
    get pid(){ return active?.transport.pid ?? null } }
}
export type Session = Awaited<ReturnType<typeof connect>>
