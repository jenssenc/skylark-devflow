import { setTimeout as sleep } from 'node:timers/promises'
import { api, ApiError, inboxSnapshot, type Api, type Config, type Json } from './api.ts'

type Inbox = ReturnType<typeof inboxSnapshot>

// A valid grant may have temporarily lost every project capability. One-off
// reads still return the server's empty inbox, but no listener stays active.
export function checkSubscription(snapshot:Json){
  if(snapshot.data.policies[0].paused)throw new ApiError(409,'PAUSED','项目已暂停，恢复后请重新订阅')
  if(!snapshot.data.agents[0].capabilities.length)throw new ApiError(403,'SCOPE_CHANGED','当前项目已收回可用能力，已停止监听')
}

// /events sends one data line per project revision and a heartbeat every
// 15 seconds. Its first frame closes the race between the baseline and SSE.
export async function* revisions(client:Api, timeout:number, listener:'mcp'|'cli'|'worker') {
  const connection=new AbortController()
  const expire=()=>connection.abort()
  let timer=setTimeout(expire,timeout)
  try {
    const reader=(await client.events(connection.signal,listener)).getReader()
    const decoder=new TextDecoder()
    let pending=''
    while(true){
      clearTimeout(timer)
      timer=setTimeout(expire,45_000)
      const {value,done}=await reader.read()
      if(done)return
      const lines=(pending+decoder.decode(value,{stream:true})).split('\n')
      pending=lines.pop()!
      if(pending.length>4096)throw new ApiError(400,'INVALID_EVENT','项目事件过长')
      for(const line of lines){
        if(!line.startsWith('data:'))continue
        if(line.length>4096)throw new ApiError(400,'INVALID_EVENT','项目事件过长')
        let revision:unknown
        try {revision=JSON.parse(line.slice(5)).revision} catch { /* invalid frame */ }
        if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1){
          throw new ApiError(400,'INVALID_EVENT','项目事件缺少有效修订')
        }
        yield revision
      }
    }
  } finally {
    clearTimeout(timer)
    connection.abort()
  }
}

// Queue ranking may change because of someone else's work. A reordered
// result or a project revision alone is not an inbox notification.
function signature({paused,mentions,decisions,items}:Inbox){
  const keys=(rows:Json[])=>rows.map(row=>JSON.stringify(row)).sort()
  return JSON.stringify([paused,keys(mentions),keys(decisions),keys(items)])
}

// The MCP subscription starts with an authenticated baseline. CLI listeners
// receive that baseline on stdout. Neither path acknowledges or claims work.
export async function listenInbox(options:Config, signal:AbortSignal, listener:'mcp'|'cli', emit:(inbox:Inbox)=>Promise<void>, baseline?:Json) {
  const client=api(options,signal)
  const initial=baseline??await client.snapshot('inbox')
  const first=inboxSnapshot(initial)
  signal.throwIfAborted()
  if(!first.paused)checkSubscription(initial)
  if(!baseline)await emit(first)
  if(first.paused)return
  let previous=signature(first), revision=initial.revision
  let retry=500
  while(!signal.aborted){
    const started=Date.now()
    try {
      for await(const changed of revisions(client,options.timeout??10_000,listener)){
        if(signal.aborted)return
        if(changed<=revision)continue
        const snapshot=await client.snapshot('inbox')
        const current=inboxSnapshot(snapshot)
        signal.throwIfAborted()
        if(current.agentId!==first.agentId)throw new ApiError(403,'SCOPE_CHANGED','Agent 身份已变更，已停止监听')
        if(!current.paused)checkSubscription(snapshot)
        if(snapshot.revision<changed)throw new ApiError(0,'TRANSPORT','收件箱快照未追上项目修订')
        revision=snapshot.revision
        const next=signature(current)
        if(next!==previous)await emit(current)
        previous=next
        if(current.paused)return
      }
    } catch(error) {
      if(signal.aborted)return
      if(error instanceof ApiError && error.status>0 && error.status<500 && ![408,429].includes(error.status))throw error
    }
    // Always re-read the first event after reconnect, even if the revision
    // repeats. The Agent's permissions may have changed while offline.
    revision=0
    if(Date.now()-started>=15_000)retry=500
    await sleep(retry,undefined,{signal})
    retry=Math.min(30_000,retry*2)
  }
}
