// Offline test fixture. Only this fixed module is executed, never task text.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

let input=''
for await (const part of process.stdin) input+=part
const {context,item,requirement,action,kind,baseSkills}=JSON.parse(input)
assert.equal(process.env.DEVFLOW_TOKEN,undefined)
assert.equal(process.env.DEVFLOW_PROJECT,undefined)
assert.doesNotMatch(input,/"(?:lease|token|authorization|_leaseHash)":|dfa_[a-z0-9_-]{43}/i)
assert.equal(kind,'task')
assert.equal(action,'develop')
assert.deepEqual(baseSkills.map(s=>s.slug),['workspace','branch-preview','docs-sync'])
assert.equal(context.baseSkills,undefined)
assert.doesNotMatch(baseSkills[0].instructions.join(' '),/轮询|watch=true/)
assert.ok(context.contentId && context.snapshotId)
assert.equal(context.run.workId,item.id)
assert.equal(context.requirement.id,requirement.id)
assert.equal(context.task.id,item.id)
assert.equal(context.task.revision,item.revision)
const emit=event=>console.log(JSON.stringify(event))
const hash=body=>createHash('sha256').update(body).digest('hex')
const code='export const visible = fields => fields.filter(f => f.visible).map(f => f.name)'
await writeFile('columns.mjs',code)
const {visible}=await import(pathToFileURL(resolve('columns.mjs')).href)
const actual=visible([{name:'名称',visible:true},{name:'备注',visible:false}])
await writeFile('output.json',JSON.stringify(actual))
const evidence=await readFile('output.json','utf8')
const tests={status:'passed',summary:'隐藏字段已过滤'}
try {
  assert.deepEqual(actual,item.title==='自测失败' ? ['名称','备注'] : ['名称'])
} catch (error) {
  if (!(error instanceof assert.AssertionError)) throw error
  Object.assign(tests,{status:'failed',summary:'导出字段与预期不符'})
}
emit({type:'progress',progress:'本地导出检查结束',cost:1,costUnit:'次'})
const report={type:'report',code:hash(code),build:hash(evidence),tests,evidence,environment:'Node '+process.version,
  progress:'已核对输出文件',next:'独立验证',risk:'仅验证本地样本'}
if (item.title==='越权字段') report.workRevision=item.revision+1
if (item.title==='缺少构建') delete report.build
emit(report)
