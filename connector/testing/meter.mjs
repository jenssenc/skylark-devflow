// Offline fixture. Bill by completed checks so that the worker reports real
// counted units, without a provider, a model or an external account.
import assert from 'node:assert/strict'
import {access,writeFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
let text=''
for await (const chunk of process.stdin) text+=chunk
const {item,cost,maxCost,costUnit}=JSON.parse(text)
assert.equal(cost,null)
assert.equal(costUnit,'次')
assert.ok(maxCost>0)
assert.ok(!process.env.DEVFLOW_TOKEN)
await writeFile('meter.json',JSON.stringify({pid:process.pid,cost,maxCost,costUnit}))
let count=0
function check(input,expected) {
  const columns=input.filter(c=>c.visible).map(c=>c.name)
  assert.deepEqual(columns,expected)
  count++
  return {type:'progress',progress:'已检查 '+count+' 组可见列',cost:count,costUnit}
}
console.log(JSON.stringify(check([{name:'序号',visible:true},{name:'备注',visible:false}],['序号'])))
if (item.key==='lower') {
  // The test waits for the committed first reading before changing the cap.
  while (!await access('ready').then(()=>true,()=>false)) await sleep(25)
}
const report=check([],[])
const complete={type:'command',command:'maintenance.complete',payload:{id:item.id,revision:item.revision,evidence:'两组可见列检查通过'}}
// Include more output in the same chunk. The client must discard it when
// the progress receipt ends the lease, even before the process exits.
process.stdout.write(JSON.stringify(report)+'\n'+JSON.stringify(complete)+'\n')
if (item.key!=='under') {
  await sleep(60000)
  await writeFile('unexpected.txt','client failed to stop the adapter')
}
