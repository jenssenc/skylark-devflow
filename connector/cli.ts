import { once } from 'node:events'
import {dirname,isAbsolute} from 'node:path'
import { api, ApiError, config, safeError, type Api, type Json } from './api.ts'
import {checkPrivateDir,loadBytes} from './awf/files.ts'
import { listenInbox } from './inbox.ts'
import { callTool, listTools } from './tools.ts'
import {localHandoff} from './local-handoff.ts'

const inputHelp='短参数可通过标准输入传入。长参数请保存到个人私有目录，用「工具名 --input 参数文件绝对路径」读取，避免终端截断。目录权限 0700，文件 0600。'
function parseArguments(bytes:Buffer){
  try {
    const args=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes))
    if(args&&typeof args==='object'&&!Array.isArray(args))return args
  } catch {
    // Parse errors may include a fragment of the lease or another private field.
  }
  throw new ApiError(400,'INVALID_INPUT','请提供一个 UTF-8 JSON 对象。字符串内的换行请写成 \\n 或用 JSON 工具编码。请求尚未发送。')
}
async function readArguments(file?:string) {
  // The local CLI alone interprets a file path. Never fall back to stdin or
  // an empty body when an expected file was missing or only partly written.
  if(file!==undefined){
    const invalid=()=>new ApiError(400,'INVALID_INPUT','无法读取参数文件。请使用本人私有目录中的绝对路径，核对文件权限和大小（最多 1 MiB）。请求尚未发送。')
    if(!isAbsolute(file))throw invalid()
    const data=await checkPrivateDir(dirname(file)).then(()=>loadBytes(file)).catch(()=>undefined)
    if(!data)throw invalid()
    return parseArguments(data)
  }
  if (process.stdin.isTTY) return {}
  const chunks:Buffer[]=[]
  let bytes=0
  for await (const chunk of process.stdin) {
    bytes+=chunk.length
    if (bytes>1024*1024) throw new ApiError(413,'INPUT_TOO_LARGE','标准输入不能超过 1 MiB')
    chunks.push(chunk)
  }
  if (!bytes) return {}
  return parseArguments(Buffer.concat(chunks))
}
async function listen() {
  const controller=new AbortController()
  const {signal}=controller
  const stop=()=>controller.abort()
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  process.stdout.once('error',stop)
  try {
    await listenInbox(config(),signal,'cli',async snapshot=>{
      if(!process.stdout.write(JSON.stringify(snapshot)+'\n'))await once(process.stdout,'drain',{signal})
    })
  } catch(error){
    if(!signal.aborted)throw error
  }
}
async function connect(client:Api){
  const result=await callTool(client,'get_project_context',{includeRuns:false,includeBaseSkills:false}) as Json
  result.inputHelp=inputHelp
  if(result.policy?.mode==='auto'&&!result.policy.paused){
    result.handoff=await localHandoff(client)
    result.next=result.handoff.state==='available'?result.handoff.next:'收到云雀提醒时，运行 handoff 查看本轮交接。'
  }
  return result
}
// Discovery must never execute a command, even if stdin contains a write.
const help=new Set(['--help','-h','help'])
async function describe(name?:string){
  if(!name)return {
    usage:'node connector/cli.ts 工具名，参数为一个 JSON 对象。'+inputHelp,
    environment:['DEVFLOW_URL','DEVFLOW_PROJECT','DEVFLOW_TOKEN'],
    commands:{connect:'首次接入读取职责、进度、项目知识和历史',handoff:'本机专用对话收到提醒后查看本轮交接。无需输入参数',
      get_project_brief:'查看项目简报。按工作查询时同时传 kind 和 id',tools:'列出当前身份可用的工具和参数',contract:'核对当前身份和授权范围',
      get_project_context:'读取当前项目与协作规则',help:'使用 help 工具名 查看参数，不会执行该工具',listen:'监听本人收件箱，不领取任务'},
  }
  const tool=(await listTools(api(),undefined,localHandoff)).find(t=>t.name===name)
  if(!tool)throw new ApiError(403,'FORBIDDEN','当前身份没有此工具，请用 tools 核对可用工具')
  return tool
}
try {
  const [command='tools',...extra]=process.argv.slice(2)
  const name=command==='list_tools'?'tools':command
  const describeTool=help.has(name)||help.has(extra[0])
  const noInput=['tools','contract','context','connect','handoff','listen'].includes(name)
  const fromFile=!describeTool&&!noInput&&extra.length===2&&extra[0]==='--input'
  if(!name||!fromFile&&extra.length>(describeTool?1:0))throw new ApiError(400,'INVALID_INPUT','请核对工具名和参数。'+inputHelp+'用 --help 查看用法或 help 工具名 查看字段。')
  if(describeTool)console.log(JSON.stringify(await describe(help.has(name)?extra[0]:name)))
  else if(name==='listen')await listen()
  else {
    const input=noInput?{}:await readArguments(fromFile?extra[1]:undefined)
    const client=api()
    const result = name === 'tools' ? await listTools(client,undefined,localHandoff) : name==='contract'?await client.contract():
      name==='connect'?await connect(client):name==='handoff'?await callTool(client,'get_wake_context',{},undefined,localHandoff):
      await callTool(client,name==='context'?'get_project_context':name==='inspect'?'list_tasks':name,name==='inspect'?{inspection:input}:input,undefined,localHandoff)
    console.log(JSON.stringify(result))
  }
} catch(error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
