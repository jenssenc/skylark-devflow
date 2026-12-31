import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { api, ApiError, config, safeError, type Json } from './api.ts'
import { watchList, watchQuestion, watchScopes } from './tools.ts'

function options(args:string[]) {
  const invalid=()=>new ApiError(400,'INVALID_INPUT','仅支持 --confirmed、--minutes 1 至 1440 和 --kinds requirement,task,bug 的非空子集')
  try {
    const {values}=parseArgs({args,options:{confirmed:{type:'boolean'},minutes:{type:'string'},kinds:{type:'string'}}})
    const minutes=Number(values.minutes??5)
    const kinds=values.kinds?.split(',')
    if(!Number.isInteger(minutes)||minutes<1||minutes>1440||kinds?.some(k=>!['requirement','task','bug'].includes(k)))throw invalid()
    return {confirmed:values.confirmed,minutes,kinds}
  } catch { throw invalid() }
}

// The reader is deliberately given no command, heartbeat or claim methods.
// One scoped snapshot per tick keeps the baseline consistent across large lists.
export async function watch(args:string[], read:()=>Promise<Json>, signal:AbortSignal,
  emit:(event:Json)=>void, wait=(ms:number)=>sleep(ms,undefined,{signal})) {
  const {confirmed,minutes,kinds}=options(args)
  const interval=minutes*60_000
  let identity:string|undefined, scopes:string[]|undefined
  let previous:Map<string,Json>|undefined, failures=0
  let seenMentions=new Set<string>()
  while(!signal.aborted){
    let snapshot:Json
    try { snapshot=await read() }
    catch(error){
      if(signal.aborted)return
      if(!previous || !(error instanceof ApiError) || (error.status>0 && error.status<500 && error.status!==429))throw error
      const delay=Math.min(interval*2**Math.min(++failures,4),Math.max(interval,3_600_000))
      emit({status:'retry',code:error.code,retryInMs:delay})
      await wait(delay)
      continue
    }
    if(signal.aborted)return
    failures=0
    const {user,data,project}=snapshot
    const agent=data.agents.find((a:Json)=>a.id===user.id)
    const current=project.id+'/'+user.id
    const allowed=watchScopes(agent?.capabilities??[])
    scopes??=kinds?[...new Set(kinds)]:allowed
    const includeMentions=!kinds||scopes.includes('requirement')||scopes.includes('bug')
    const mentionsOnly=!kinds&&!scopes.length&&agent?.capabilities?.includes('verify')
    if(data.policies[0]?.paused){emit({status:'stopped',reason:'paused'});return}
    if(!agent || (identity && identity!==current) || (!scopes.length&&!mentionsOnly) || scopes.some(k=>!allowed.includes(k))){
      throw new ApiError(403,'SCOPE_CHANGED','请重新核对项目、执行端和可查阅范围')
    }
    identity=current
    if(!confirmed){
      emit({status:'confirmation_required',project:project.id,agent:user.id,minutes,scopes,question:watchQuestion(scopes,minutes,includeMentions)})
      return
    }
    const rows=snapshot.view==='watch'?data.alerts.filter((row:Json)=>scopes!.includes(row.kind)):watchList(data,user.name,scopes)
    const latest=new Map<string,Json>()
    const changed:Json[]=[]
    for(const {kind,id,revision,state,claimable,owner} of rows){
      const key=kind+'/'+id, old=previous?.get(key)
      // A comment can increment the revision without generating a new todo.
      if(previous && (!old || old.state!==state || (!old.claimable && claimable) || (!old.owner && owner))){
        changed.push({kind,id,revision,state,claimable})
      }
      latest.set(key,{claimable,state,owner})
    }
    const mentions:Json[]=includeMentions?(data.mentions??[]).filter((entry:Json)=>!kinds||scopes!.includes(entry.kind??'requirement')):[]
    const arrived=mentions.filter(entry=>!seenMentions.has(entry.comment))
    seenMentions=new Set(mentions.map(entry=>entry.comment))
    const nextCheck=new Date(Date.now()+interval).toISOString()
    if(!previous)emit({status:'started',project:project.id,agent:user.id,minutes,scopes,baseline:rows.length,nextCheck,pid:process.pid,...(arrived.length&&{mentions:arrived})})
    else if(changed.length||arrived.length)emit({status:'changed',items:changed,nextCheck,...(arrived.length&&{mentions:arrived})})
    previous=latest
    await wait(interval)
  }
}

if(import.meta.main){
  const controller=new AbortController()
  process.once('SIGINT',()=>controller.abort())
  process.once('SIGTERM',()=>controller.abort())
  try {
    const client=api(config(),controller.signal)
    await watch(process.argv.slice(2),()=>client.snapshot('watch'),controller.signal,event=>console.log(JSON.stringify(event)))
  } catch(error){
    if(!controller.signal.aborted){console.error(JSON.stringify(safeError(error)));process.exitCode=1}
  }
}
