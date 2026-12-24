import { api, ApiError, safeError } from './api.ts'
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
try {
  const [name='tools',...extra]=process.argv.slice(2)
  if (!name || extra.length) throw new ApiError(400,'INVALID_INPUT','仅传一个工具名，工具参数请通过标准输入提交')
  const input=name==='tools' ? {} : await readArguments()
  const client=api()
  const result = name === 'tools' ? await listTools(client) : await callTool(client,name,input)
  console.log(JSON.stringify(result))
} catch(error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
