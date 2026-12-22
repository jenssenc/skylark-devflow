import { api, safeError } from './api.ts'
import { callTool, listTools } from './tools.ts'

try {
  const client = api()
  const name = process.argv[2] || 'tools'
  let input = ''
  if (!process.stdin.isTTY && name !== 'tools') {
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length > 1024 * 1024) throw new Error('输入过长')
    }
  }
  const result = name === 'tools' ? await listTools(client) : await callTool(client,name,JSON.parse(input || '{}'))
  console.log(JSON.stringify(result))
} catch(error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
