import { once } from 'node:events'
import { api, ApiError, config, safeError } from './api.ts'
import { listenInbox } from './inbox.ts'
import { callTool, listTools } from './tools.ts'

async function readArguments() {
  if (process.stdin.isTTY) return {}
  const chunks:Buffer[]=[]
  let bytes=0
  for await (const chunk of process.stdin) {
    bytes+=chunk.length
    if (bytes>1024*1024) throw new ApiError(413,'INPUT_TOO_LARGE','标准输入不能超过 1 MiB')
    chunks.push(chunk)
  }
  if (!bytes) return {}
  try {
    const args=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)))
    if (args && typeof args==='object' && !Array.isArray(args)) return args
  } catch {
    // Parse errors may include a fragment of the lease or another private field.
  }
  throw new ApiError(400,'INVALID_INPUT','标准输入须为一个 UTF-8 JSON 对象')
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
try {
  const [name='tools',...extra]=process.argv.slice(2)
  if (!name || extra.length) throw new ApiError(400,'INVALID_INPUT','仅传一个工具名，工具参数请通过标准输入提交')
  if(name==='listen')await listen()
  else {
    const input=['tools','contract','context'].includes(name) ? {} : await readArguments()
    const client=api()
    const result = name === 'tools' ? await listTools(client) : name==='contract'?await client.contract():
      await callTool(client,name==='context'?'get_project_context':name==='inspect'?'list_tasks':name,name==='inspect'?{inspection:input}:input)
    console.log(JSON.stringify(result))
  }
} catch(error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
