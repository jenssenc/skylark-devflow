import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { ApiError, api, config, type Config, type Json } from './api.ts'

export async function connect(options: Config = config()) {
  api(options) // validate local endpoint before spawning the server
  const client = new Client({name:'devflow-worker',version:'1.0.0'})
  const transport = new StdioClientTransport({command:process.execPath, args:[fileURLToPath(new URL('./mcp.ts',import.meta.url))],
    env:{DEVFLOW_URL:options.url,DEVFLOW_PROJECT:options.project,DEVFLOW_TOKEN:options.token}, stderr:'ignore'})
  try { await client.connect(transport) }
  catch (error) { await transport.close(); throw error }
  async function call(name:string,args:Json={}):Promise<Json> {
    const response = await client.callTool({name,arguments:args})
    const first = Array.isArray(response.content) ? response.content[0] : null
    if (!first || first.type !== 'text') throw new ApiError(0,'MCP_PROTOCOL','MCP 响应格式错误')
    const data = JSON.parse(first.text) as Json
    if (response.isError) throw new ApiError(data.status ?? 0,data.code,data.error)
    return data
  }
  async function write(name:string,p:Json,operationId:string=randomUUID()) {
    try { return (await call(name,{...p,operationId})).result }
    catch (error) {
      if (error instanceof ApiError && error.status && error.status < 500) throw error
      // Query the same authenticated operation before considering recovery. Do
      // not rerun the local adapter or guess the outcome of a lost response.
      try { return (await call('get_operation_result',{operationId})).result }
      catch { throw error }
    }
  }
  return { call, write, list:()=>client.listTools(), close:()=>client.close() }
}
export type Session = Awaited<ReturnType<typeof connect>>
