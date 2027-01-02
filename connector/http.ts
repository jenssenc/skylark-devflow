import Fastify from 'fastify'
import { pathToFileURL } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema,ListToolsRequestSchema,ListResourcesRequestSchema,ReadResourceRequestSchema,McpError,ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { WORKFLOW_PROTOCOL } from '../server/automation/contract.ts'
import { api, ApiError, inboxSnapshot, safeError } from './api.ts'
import { listTools, callTool } from './tools.ts'
import {briefResource,briefUri,orientation} from './arrival.ts'
import {remoteMcpResource} from '../src/mcpResource.ts'

// HTTP carries both reads and writes in POST. During protocol negotiation
// only expose the contract and the original, individually authorized receipt.
const recoveryTools=new Set(['get_workflow_contract','get_operation_result'])
function recoveryRequest(message:unknown){
  if(!message||typeof message!=='object'||!('method' in message))return false
  switch(message.method){
    case 'initialize':case 'notifications/initialized':case 'ping':case 'tools/list':return true
    case 'tools/call':{
      const request=CallToolRequestSchema.safeParse(message)
      return request.success&&recoveryTools.has(request.data.params.name)
    }
    default:return false
  }
}

// One approved upstream and project per listener. No server-owned Agent token,
// browser cookie forwarding, cross-request MCP session or executable input.
export function httpConnector(env=process.env){
  const port=Number(env.DEVFLOW_MCP_PORT??5199),project=env.DEVFLOW_PROJECT??''
  const url=env.DEVFLOW_URL??'',endpoint=URL.parse(env.DEVFLOW_MCP_PUBLIC_URL??'')
  if(!Number.isInteger(port)||port<1024||port>65535||!endpoint||!url||!project||endpoint.username||endpoint.password||
    endpoint.search||endpoint.hash||!/^\/(?:[A-Za-z0-9_-]+\/)*mcp$/.test(endpoint.pathname)||
    !(endpoint.protocol==='https:'||endpoint.origin==='http://127.0.0.1:'+port))throw Error('请固定项目、服务地址和 HTTPS MCP 入口')
  // Only a loopback-only listener may keep using a local project credential.
  // Bind public listeners to their configured resource, never a request header.
  const mcpResource=endpoint.protocol==='https:'?remoteMcpResource(env.DEVFLOW_MCP_PUBLIC_URL!):undefined
  if(endpoint.protocol==='https:'&&!mcpResource)throw Error('请核对 HTTPS MCP 完整地址')
  const gateway=Fastify({logger:false,bodyLimit:1024*1024,forceCloseConnections:true})
  const metadata='/.well-known/oauth-protected-resource'+endpoint.pathname
  const challenge='Bearer resource_metadata="'+endpoint.origin+metadata+'"'
  gateway.addHook('onRequest',async (req,res)=>{
    res.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff')
    if(req.host!==endpoint.host||(req.headers.origin&&req.headers.origin!==endpoint.origin)){
      return res.code(403).send({code:'ORIGIN'})
    }
  })
  gateway.get(metadata,async()=>({resource:endpoint.href,bearer_methods_supported:['header'],
    resource_name:'Skylark',workflow_protocol:WORKFLOW_PROTOCOL,authorization:'project-grant'}))
  const method=async()=>({jsonrpc:'2.0',id:null,error:{code:-32000,message:'仅支持无会话 POST'}})
  // Stateless transports do not advertise server-initiated subscriptions.
  for(const route of new Set(mcpResource?[endpoint.pathname]:['/mcp',endpoint.pathname])){
    gateway.route({method:['GET','DELETE'],url:route,handler:async(_req,res)=>res.header('Allow','POST').code(405).send(await method())})
    gateway.post(route,async(req,res)=>{
      const token=/^Bearer ([\w-]{1,512})$/i.exec(req.headers.authorization??'')?.[1]
      if(!token)return res.header('WWW-Authenticate',challenge).code(401).send({code:'UNAUTHENTICATED'})
      const protocol=req.headers['x-devflow-protocol']
      let reconcile=protocol!==undefined&&protocol!==WORKFLOW_PROTOCOL
      const stop=new AbortController()
      req.raw.once('aborted',()=>stop.abort())
      const upstream=api({url,project,token,mcpResource},stop.signal)
      const client={...upstream,async contract(){
        const info=await upstream.contract()
        // Streamable HTTP is stateless here, even if the project API has SSE.
        return {...info,features:{...info.features,ready:'poll'}} as typeof info
      }}
      let entry=''
      try{
        const info=await client.contract()
        if(info.project!==project||info.mcpResource!==mcpResource)throw new ApiError(409,'WORKFLOW_PROTOCOL','项目或接入地址不匹配')
        reconcile ||= info.protocol!==WORKFLOW_PROTOCOL
        if(reconcile&&!recoveryRequest(req.body))return res.code(409).send({code:'WORKFLOW_PROTOCOL'})
        if(!reconcile&&(req.body as {method?:string})?.method==='initialize')entry=await orientation(client,false,info)
      }catch(error){
        const status=error instanceof ApiError&&[401,403,404,409].includes(error.status)?error.status:503
        if(status===401)res.header('WWW-Authenticate',challenge)
        return res.code(status).send({code:status===503?'SERVICE_UNAVAILABLE':'ACCESS_DENIED'})
      }
      const rpc=new Server({name:'skylark-devflow',version:'1.0.0'},{capabilities:reconcile?{tools:{}}:{tools:{},resources:{}},
        instructions:reconcile?'协议版本不同，仅可核对接入契约及原操作回执。':entry+'获准自动办理且有 dispatch 时用 wait_for_dispatch 等待派工。技术动作以原 dispatch 调用 claim_next。产品 accept 核对 list_product_work 及交付后，按原修订带 dispatched=true 调用 accept_requirement。原操作结果未知先查 get_operation_result。'})
      const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
      rpc.setRequestHandler(ListToolsRequestSchema,async()=>{
        const tools=await listTools(client)
        return {tools:reconcile?tools.filter(t=>recoveryTools.has(t.name)):tools}
      })
      rpc.setRequestHandler(CallToolRequestSchema,async({params})=>{
        try{return {content:[{type:'text',text:JSON.stringify(await callTool(client,params.name,params.arguments??{}))}]}}
        catch(err){return {isError:true,content:[{type:'text',text:JSON.stringify(safeError(err))}]}}
      })
      const uri='devflow://inbox'
      if(!reconcile)rpc.setRequestHandler(ListResourcesRequestSchema,async()=>({resources:[{uri,mimeType:'application/json',name:'本人收件箱'},briefResource]}))
      if(!reconcile)rpc.setRequestHandler(ReadResourceRequestSchema,async({params})=>{
        if(params.uri===briefUri)return {contents:[{uri:briefUri,mimeType:'application/json',text:JSON.stringify(await client.brief())}]}
        if(params.uri!==uri)throw new McpError(ErrorCode.InvalidParams,'资源不可用')
        const inbox=inboxSnapshot(await client.snapshot('inbox'))
        return {contents:[{uri,mimeType:'application/json',text:JSON.stringify(inbox)}]}
      })
      res.raw.once('close',()=>{stop.abort();void rpc.close().catch(()=>undefined)})
      await rpc.connect(transport)
      res.hijack()
      res.raw.setHeader('cache-control','no-store')
      try{await transport.handleRequest(req.raw,res.raw,req.body)}catch{res.raw.destroy()}
    })
  }
  return {gateway,port}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {gateway,port}=httpConnector()
  await gateway.listen({host:'127.0.0.1',port})
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>void gateway.close())
}
