import {execFile} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {z} from 'zod'
import type {Json} from '../api.ts'
import {localConfiguration} from './settings.ts'
import {saveJson,unsafe} from './files.ts'
import {approvedPrograms,editable,routineProof,validateRoutine,type RoutineCheck} from './routine-policy.ts'
import {archiveBundle,routineRepo,type SourceFile} from './routine-repo.ts'

// This is a dedicated local adapter, not a general client or a release path.
// No task-supplied filename, executable, URL or shell argument is consumed.
process.umask(0o077)
if(process.channel)process.once('disconnect',()=>{
  try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}
})
const root=process.cwd(),file=process.env.AWF_ROUTINE_FILE!,pin=process.env.AWF_ROUTINE_PIN
const evaluator=fileURLToPath(new URL('./routine-evaluate.mjs',import.meta.url))
const emit=(v:Json)=>process.stdout.write(JSON.stringify(v)+'\n')
const record:Json={provider:'routine-worker',step:'maintain',started:new Date().toISOString(),checks:[]}
let measured=0
async function measure<T>(action:()=>Promise<T>){
  const start=performance.now()
  try{return await action()}finally{measured+=performance.now()-start}
}
const progress=(progress:string)=>emit({type:'progress',progress,...(measured>=1&&{activeMs:Math.floor(measured)})})
const command=(command:string,payload:Json)=>({type:'command',command,payload})
async function checkpoint(phase:'repair'|'regression'){
  if(!process.connected)throw unsafe()
  const answer=once(process,'message')
  emit({checkpoint:phase})
  if((await answer)[0]?.approved!==phase)throw unsafe()
}
async function inspect(checks:RoutineCheck[],files:SourceFile[],stage:string){
  // Execute only the shipped interpreter in a new restricted process. The
  // approved files are declarative data, never passed to eval or require.
  const output=await new Promise<string>((resolve,reject)=>{
    const worker=execFile(process.execPath,['--permission','--allow-fs-read='+evaluator,'--disable-proto=throw',
      '--disallow-code-generation-from-strings','--max-old-space-size=128',evaluator],
      {env:{LANG:'C'},timeout:15000,maxBuffer:8192,killSignal:'SIGKILL'},
      (err,text)=>err?reject(unsafe()):resolve(text))
    worker.stdin!.on('error',()=>reject(unsafe()))
    worker.stdin!.end(JSON.stringify({checks,files}))
  })
  const passed=z.array(z.boolean()).length(checks.length).parse(JSON.parse(output))
  const proof=routineProof(stage,checks,files,passed)
  record.checks.push(proof)
  const failed=proof.results.filter(r=>!r.pass)
  return {failed,evidence:stage+'共 '+checks.length+' 项，失败 '+failed.length+' 项。核对摘要 '+proof.hash+'。'}
}
let category='approval',reason='周期任务、本机批准或所需材料未核实，未确认完成'
async function execute(input:Json){
  const {context,item,workspace}=input,{run,workflow}=context
  const read=async()=>{
    const {settings:c,fingerprint}=await localConfiguration(file)
    if(pin!==fingerprint||join(c.root,workspace)!==root||run.workId!==item.id||run.workRevision!==item.revision||
       input.round!==context.scope.round||Date.parse(run.deadline)<=Date.now())throw unsafe()
    const target=validateRoutine(c,context,run,workspace)
    const programs=await approvedPrograms(c,file)
    return {c,target,programs}
  }
  const {c,target,programs}=await read()
  const {ruleId,occurrence,dueAt}=target,policy=c.routine!,{base}=c.profile
  const repo=routineRepo(root,c.source,base)
  const ref={id:item.id,revision:item.revision}
  const label='周期维护 '+ruleId+' 第 '+occurrence+' 期 · 模板 v'+workflow.template.version+'。'
  Object.assign(record,{id:run.id,workId:item.id,project:policy.project,round:input.round,workspace,contentId:context.contentId,
    template:workflow.template,ruleId,occurrence,dueAt,version:target.version,end:target.end,base,repository:c.profile.repository,
    programs:{check:policy.check.sha256,repair:policy.repair?.sha256,regression:policy.regression?.sha256}})
  if(!await saveJson(join(root,'job.json'),record,true))throw unsafe()
  progress('正在只读检查本期批准的本地基线')
  reason='批准的文件缺失、无法解析或超过范围，已停止检查'
  const sources=await measure(()=>repo.read(programs.files))
  category='environment'
  reason='周期维护检查程序未返回可核实结果'
  const first=await measure(()=>inspect(programs.checks,sources,'基线检查'))
  const checkEvidence=label+'基线 '+base+'。'+first.evidence
  const routine={ruleId,occurrence,checkEvidence}
  const suggest=(next:string,details='')=>command('maintenance.investigate',{...ref,evidence:checkEvidence+details,next})
  category='approval'
  reason='周期维护批准或登记已变化，请核对本期现场'
  await read()
  if(!first.failed.length)return command('maintenance.complete',{...ref,evidence:checkEvidence,routine:{...routine,check:'passed'}})
  if(!target.repair||!policy.repair)return suggest('本期只读检查发现问题，请按检查摘要核对并决定处理范围。')
  const failed=new Set(first.failed.map(r=>r.file)),changes=programs.changes
  if(changes.length!==failed.size||changes.some(row=>!failed.has(row.file)||!editable(row.file,row.text)||
    !sources.some(f=>f.file===row.file&&f.mode==='100644'&&f.sha256===row.before)))
    return suggest('失败文件或内容与预先批准的修复范围不符。涉及接口、迁移、代码或额外文件时请另行评审。')
  progress('本期检查未通过，正在核对已批准的修复范围')
  await checkpoint('repair')
  await read()
  if(!await saveJson(join(root,'repair-intent.json'),{id:run.id,ruleId,occurrence,base,check:record.checks[0].hash,
    program:policy.repair.sha256,changes:changes.map(({file,before,after})=>({file,before,after}))},true))throw unsafe()
  category='environment'
  reason='隔离修复或本地产物保存中断，请核对原作业，禁止直接重做'
  const artifact=await measure(()=>repo.repair(changes))
  const {code,build}=artifact
  Object.assign(record,{code,build})
  progress('已生成本地修复候选，正在独立回读原包')
  await checkpoint('regression')
  await read()
  reason='本地修复的父提交、改动范围或复验产物不一致，已保留现场'
  const fresh=await measure(()=>repo.verify(artifact,changes,programs.files))
  const again=await measure(()=>inspect([...programs.checks,...programs.regression],fresh,'独立回归'))
  await read()
  const change='隔离提交 '+code+'，本机候选包 '+build+'，修改 '+changes.length+' 个已批准文件。'
  if(again.failed.length)return suggest('原检查或追加的回归项仍有失败，未确认完成，请在原现场核对。',change+again.evidence)
  await measure(()=>archiveBundle(c.store,artifact))
  record.archived=true
  return command('maintenance.complete',{...ref,evidence:checkEvidence+change+again.evidence,
    routine:{...routine,check:'failed',repair:{code,build,evidence:change+'批准摘要 '+policy.repair.sha256},
      regression:{code,build,pass:true,evidence:again.evidence}}})
}

let terminal:Json
try{
  const chunks=[]
  for await(const chunk of process.stdin)chunks.push(chunk)
  terminal=await execute(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}catch{terminal={type:'fail',retryable:false,category,reason}}
if(measured>=1)record.activeMs=Math.floor(measured)
record.finished=new Date().toISOString()
record.outcome=terminal.command??terminal.type
if(!await saveJson(join(root,'evidence.json'),record,true))throw unsafe()
emit(terminal)
process.channel?.unref()
