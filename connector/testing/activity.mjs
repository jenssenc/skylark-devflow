// Offline adapter to correlate a build observation with a real output file.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

let text=''
for await (const chunk of process.stdin) text+=chunk
const {item,action,context}=JSON.parse(text)
assert.equal(action,'develop')
assert.equal(context.task.id,item.id)
assert.ok(!process.env.DEVFLOW_TOKEN)
const encode=value=>createHash('sha256').update(value).digest('hex')
const src='export default row=>Object.keys(row).filter(k=>!k.startsWith("_"))'
await writeFile('columns.mjs',src)
const {default:columns}=await import(pathToFileURL(resolve('columns.mjs')).href)
const result=columns({名称:'甲',_隐藏:'乙'})
assert.deepEqual(result,['名称'])
await writeFile('columns.json',JSON.stringify(result))
const evidence=await readFile('columns.json','utf8'),code=encode(src),build=encode(evidence)
const send=data=>console.log(JSON.stringify(data))
const event={task:item.id,kind:'build',key:'local-build',at:new Date().toISOString(),code,build,status:'passed'}
send({type:'signal',event})
send({type:'signal',event})
send({type:'progress',progress:'实际核对一组输出',cost:1,costUnit:'次'})
send({type:'report',code,build,evidence,tests:{status:'passed',summary:'隐藏字段未输出'}})
