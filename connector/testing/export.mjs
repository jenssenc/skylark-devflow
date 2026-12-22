// Offline acceptance adapter. Only the local test fixture is executable. All
// business text and submitted artifacts are consumed as plain data.
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

let text = ''
for await (const chunk of process.stdin) text += chunk
const {item,action,kind,workspace} = JSON.parse(text)
assert.equal(process.env.DEVFLOW_TOKEN,undefined)
assert.equal(process.env.DEVFLOW_PROJECT,undefined)
assert.equal(JSON.parse(text).lease,undefined)
assert.equal(process.cwd().split('/').at(-1),workspace)
assert.ok(!process.permission.has('child'))
const emit = event => console.log(JSON.stringify(event))
const command = (command,payload) => emit({type:'command',command,payload})
const ref = {id:item.id,revision:item.revision}
const hash = value => createHash('sha256').update(value).digest('hex')
emit({type:'progress',progress:'已核对隔离工作区',next:'执行列表导出检查'})
if (action === 'plan') {
  command('plan',{revision:item.revision,tasks:[
    {key:'columns',end:'前端',title:'保留列表列顺序',dependsOn:['fields']},
    {key:'fields',end:'后端',title:'仅导出有权读取的字段',criteria:['隐藏列不导出']},
  ]})
} else if (action === 'verify') {
  const last = item.rounds.at(-1)
  const output = JSON.parse(last.evidence)
  assert.equal(hash(last.evidence),last.build)
  const pass = JSON.stringify(output) === JSON.stringify([['序号','名称'],[2,'乙']])
  const proof = {...ref,round:last.round,build:last.build,pass}
  const verdict = pass ? '跨页筛选、可见字段与列序均符合预期' : '仍包含隐藏字段'
  if (kind === 'task') {
    if (!pass) command('bug.create',{title:'导出包含隐藏列',desc:verdict,expect:'仅保留有权访问的列',
      block:true,key:'hidden-column',build:last.build,evidence:verdict})
    command('task.verify',{...proof,evidence:verdict})
  } else command('bug.retest',{...proof,verdict})
} else {
  // Drive the real rejection path once per task/bug. The first candidate omits
  // the authorization filter, the second fixes it and reruns the regression.
  const filter = action === 'maintain' || item.rounds?.length || item.end === '前端'
  const src = [
    'export function exportRows(rows, fields) {',
    filter ? '  const keys = fields.filter(f => f.visible && f.allowed).map(f => f.name)' :
      '  const keys = fields.filter(f => f.visible).map(f => f.name)',
    '  return [keys, ...rows.filter(r => r.match).map(r => keys.map(k => r[k]))]',
    '}',
  ].join('\n')
  await writeFile('export.mjs',src)
  const { exportRows } = await import(new URL('file://' + process.cwd() + '/export.mjs'))
  const rows = [{名称:'甲',序号:1,内部:'A',match:false},{名称:'乙',序号:2,内部:'B',match:true}]
  const fields = [{name:'序号',visible:true,allowed:true},{name:'名称',visible:true,allowed:true},
    {name:'内部',visible:true,allowed:false},{name:'备注',visible:false,allowed:true}]
  const output = exportRows(rows,fields)
  assert.equal(output.length,2)
  assert.equal(exportRows([],fields).length,1)
  assert.deepEqual(output[1].slice(0,2),[2,'乙'])
  if (filter) assert.equal(output[1].length,2)
  await writeFile('export.json',JSON.stringify(output))
  const evidence = await readFile('export.json','utf8')
  const result = {...ref,evidence,code:hash(src),build:hash(evidence)}
  emit({type:'handoff',summary:'已写入导出模块并执行筛选和空表断言',next:'独立核对导出结果'})
  if (action === 'maintain') command('maintenance.complete',{...ref,evidence})
  else if (action === 'fix') command('bug.fix',{...result,fix:'修正字段过滤并重新运行导出'})
  else command('task.deliver',{...result,environment:'Node 24 离线项目'})
}
