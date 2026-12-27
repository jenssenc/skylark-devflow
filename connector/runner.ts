import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { api, ApiError, type Config, type Json } from './api.ts'
import { revisions } from './inbox.ts'

type Status='ready'|'busy'|'blocked'|'stopped'
// Stream frames only invalidate a previous read. They never claim work,
// acknowledge a PM decision, or carry a stale task into an execution.
export function runnerSignals(options:Config,profile:Json,signal:AbortSignal){
  const instance=randomUUID(),client=api(options,signal)
  let sequence=0, consumed=0, offered=0, seen=0, lastSent=0, nextAck=0
  let status:Status='ready',connected=false,started=false,legacy=false,dirty=true
  let wake:(()=>void)|undefined
  const notify=()=>{dirty=true;wake?.()}
  async function listen(){
    let retry=500
    while(!signal.aborted&&!legacy){
      try{
        for await(const revision of revisions(client,options.timeout??10000,'worker')){
          if(signal.aborted)return
          connected=true
          retry=500
          if(revision<=seen)continue
          seen=revision
          if(revision>offered)notify()
        }
      }catch{ /* The timed read below stays active without a stream. */ }
      connected=false
      if(signal.aborted)return
      await sleep(retry,undefined,{signal}).catch(()=>undefined)
      retry=Math.min(30000,retry*2)
    }
  }
  async function publish(state:Status){
    if(legacy||signal.aborted)return
    const ack=nextAck>consumed?nextAck:undefined
    try{
      const reply=await client.runnerUpdate({profile,status:state,instance,sequence:++sequence,...(ack&&{ack})})
      if(reply.instance!==instance||!Number.isSafeInteger(reply.revision)||!Number.isSafeInteger(reply.cursor)||reply.revision<1){
        throw new ApiError(400,'RUNNER_ID','执行端实例或修订不匹配')
      }
      const previous=offered
      status=state;lastSent=Date.now();consumed=reply.cursor;offered=reply.revision
      if(previous&&reply.changed&&offered>previous)notify()
      if(!started){started=true;void listen()}
    }catch(error){
      if(signal.aborted)return
      if(error instanceof ApiError&&[404,405].includes(error.status)){legacy=true;return}
      if(error instanceof ApiError&&[401,403].includes(error.status))throw error
      // A missing acknowledgement is safe to repeat. Only a successful
      // fresh read moves nextAck forward, including after cursor expiry.
      lastSent=0
    }
  }
  let inspected=0
  async function prepare(state:Status='ready'){
    if(state!==status||dirty||lastSent+45000<=Date.now())await publish(state)
    if(state==='ready'){
      inspected=offered
      dirty=seen>offered
    }
  }
  async function settled(){
    if(!inspected)return
    nextAck=Math.max(nextAck,inspected)
    inspected=0
    if(status==='busy'||nextAck>consumed)await publish('ready')
  }
  async function wait(delay:number){
    if(signal.aborted)return
    if(legacy||!connected||status==='blocked'||!lastSent){await sleep(delay,undefined,{signal}).catch(()=>undefined);return}
    if(dirty)return
    await new Promise<void>(done=>{
      // Cooldowns, expiring leases and maintenance may become due without
      // any revision change. Keep a bounded fallback poll for those cases.
      const timer=setTimeout(finish,Math.min(30000,Math.max(1000,delay)))
      function finish(){clearTimeout(timer);wake=undefined;signal.removeEventListener('abort',finish);done()}
      wake=finish
      signal.addEventListener('abort',finish,{once:true})
    })
  }
  return {prepare,settled,wait}
}
