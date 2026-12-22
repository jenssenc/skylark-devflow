import {spawn} from 'node:child_process'
import {resolve} from 'node:path'
const children=[]
let closing=false
function stop(code){
  if(closing)return
  closing=true
  for(const proc of children)if(proc.exitCode==null)proc.kill('SIGTERM')
  process.exitCode=code
}
function run(args,extra={}){
  const child=spawn(process.execPath,args,{stdio:'inherit',env:{...process.env,...extra}})
  children.push(child)
  child.on('exit',code=>stop(code??1))
}
run(['--env-file-if-exists=.env','--watch','server/main.ts'],{DEVFLOW_DEMO:process.env.DEVFLOW_DEMO??'1'})
run([resolve('node_modules/vite/bin/vite.js')])
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop(0))
