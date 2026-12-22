// Deterministic, offline process fixture for handoff and write interruption.
import assert from 'node:assert/strict'
let text=''
for await (const part of process.stdin) text+=part
const {item,kind,handoffs}=JSON.parse(text)
const send=(command,payload)=>console.log(JSON.stringify({type:'command',command,payload}))
const ref={id:item.id,revision:item.revision}
if(kind==='task') {
  assert.ok(handoffs.some(h=>h.evidence==='验证样例 #214'))
  assert.doesNotMatch(text,/仅供开发接续的字段映射/)
  send('task.integrate',ref)
  send('task.verify',{...ref,build:item.build,round:item.round,pass:true,evidence:'跨页与列序通过'})
} else {
  console.log(JSON.stringify({type:'handoff',summary:'列序正确',next:'记录检查结果',evidence:'用例 #7'}))
  if(item.key==='invalid') ref.revision++
  send('maintenance.complete',{...ref,evidence:'列序验证通过'})
}
