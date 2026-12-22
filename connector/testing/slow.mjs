// Offline fixture for renewal, cancellation and timeout checks.
import {setTimeout as sleep} from 'node:timers/promises'
let text=''
for await (const part of process.stdin) text+=part
const {item}=JSON.parse(text)
console.log(JSON.stringify({type:'progress',progress:'检查中'}))
if (item.key !== 'fast') await sleep(30000)
console.log(JSON.stringify({type:'command',command:'maintenance.complete',payload:{id:item.id,revision:item.revision,evidence:'完成'}}))
