import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { api, ApiError, checkPickupFeatures, type Config, type Json } from './api.ts'
import { revisions } from './inbox.ts'
import { WORKFLOW_PROTOCOL, runnerBlocks, type RunnerBlock, type ExecutionProfile } from '../server/automation/contract.ts'
import type { Session } from './session.ts'
import type { OrderLocal } from './awf/settings.ts'

const incompatible=(reason:string)=>new ApiError(409,'WORKFLOW_PROTOCOL',
  reason+'，请用 node connector/cli.ts contract 核对项目和服务版本后重新运行 --check')

// A fresh legacy session can omit its version. Once a project has explicitly
// refused this protocol, an unversioned poll cannot restore write access.
const incompatibleSessions=new WeakSet<Session>()
export function protocolConflict(info:Json|undefined,session?:Session){
  if(info?.protocol===WORKFLOW_PROTOCOL){
    if(session)incompatibleSessions.delete(session)
    return
  }
  if(info?.protocol===undefined&&(!session||!incompatibleSessions.has(session)))return
  if(session)incompatibleSessions.add(session)
  return incompatible('平台声明的协议与本机 '+WORKFLOW_PROTOCOL+' 不兼容，原操作只可按原号查回')
}

// Check the effective profile before registration, inspection or assignment.
// A current project snapshot already declares the features. No heartbeat,
// lease renewal or SSE acknowledgement needs to fetch the contract.
export async function checkProfile(session:Session,view:Json,profile:ExecutionProfile|undefined,local?:OrderLocal){
  const {project,agent,policy}=view
  const conflict=protocolConflict(policy,session)
  if(conflict)throw conflict
  if(!profile)return
  // --recover defers client preflight until after receipt lookup. hosted
  // is normally derived by that preflight, never taken from the job text.
  const hosted=profile.hosted??(!local?.validUntil&&profile.steps.some(s=>s==='integrate'||s==='review')?local?.settings.upstream:undefined)
  if(!hosted&&!profile.assistAction&&!profile.previewRestore)return policy
  if(hosted&&hosted.project!==project.id)throw incompatible('托管仓登记不属于本项目')
  let info=policy
  if(policy.protocol===WORKFLOW_PROTOCOL&&!policy.features){
    try{info=await session.call('get_workflow_contract',{})}catch(error){
      if(error instanceof ApiError&&[404,405].includes(error.status))throw incompatible('平台未提供执行端契约')
      throw error
    }
    if(info?.project!==project.id||info?.principal!==agent.id)throw incompatible('契约项目或受托身份不匹配')
    const mismatch=protocolConflict(info,session)
    if(mismatch)throw mismatch
  }
  checkPickupFeatures({...profile,hosted},info)
  if(info.features.profile===false||info.paused===true||info.mode!==undefined&&info.mode!=='auto')
    throw incompatible('项目当前不接受自主执行端登记')
  return info
}

type Status='ready'|'busy'|'blocked'|'stopped'
// Negotiate only with this session's authenticated context (or the contract
// already checked above). Do not issue another request on each heartbeat.
export function runnerRegistration(state:Status,until?:number,reason?:RunnerBlock){
  if(until===undefined)return {status:state}
  if(state==='ready'){
    if(Number.isSafeInteger(until)&&until>Date.now()&&until<=8640000000000000)
      return {status:state,preflightUntil:new Date(until).toISOString()}
    return {status:'blocked' as const,blockReason:'expired' as const}
  }
  return state==='blocked'&&typeof reason==='string'&&Object.hasOwn(runnerBlocks,reason)?{status:state,blockReason:reason}:{status:state}
}
export const runnerReplaced=(error:unknown)=>error instanceof ApiError&&error.status===409&&error.code==='RUNNER_REPLACED'
  ? error : undefined
// Stream frames only invalidate a previous read. They never claim work,
// acknowledge a PM decision, or carry a stale task into an execution.
export function runnerSignals(options:Config,profile:Json,signal:AbortSignal){
  const client=api(options,signal)
  let instance=randomUUID(),sequence=0,consumed=0,offered=0,seen=0,lastSent=0,nextAck=0,inspected=0
  let status:Status='ready',connected=false,started=false,legacy=false,dirty=true
  let resyncing=false
  let registered=false,bindClaims=false,replaced:ApiError|undefined
  let incompatibleVersion:ApiError|undefined
  let until:number|undefined,sentUntil:number|undefined,lastBlock:RunnerBlock|undefined
  function preflight(local:OrderLocal,info?:Json){
    incompatibleVersion??=protocolConflict(info)
    if(incompatibleVersion)throw incompatibleVersion
    // A missing feature flag on a subsequent read cannot relax a binding.
    if(until!==undefined||info?.protocol===WORKFLOW_PROTOCOL&&info.features?.runnerPreflight===true){
      until=local.validUntil
      legacy=false
    }
  }
  let streamDenied:ApiError|undefined
  let wake:(()=>void)|undefined
  const notify=()=>{dirty=true;wake?.()}
  async function listen(){
    let retry=500
    while(!signal.aborted&&!legacy){
      const opened=Date.now()
      try{
        for await(const revision of revisions(client,options.timeout??10000,'worker')){
          if(signal.aborted)return
          connected=true
          if(revision<=seen)continue
          seen=revision
          if(revision>offered)notify()
        }
      }catch(error){
        if(error instanceof ApiError&&[401,403].includes(error.status)){
          // Do not reconnect with the same denied credentials. Wake the
          // owner for an authorization check. Ordinary polling can continue
          // only if the platform still accepts this principal.
          connected=false
          streamDenied=error
          started=false
          notify()
          return
        }
      }
      connected=false
      if(signal.aborted)return
      // A proxy may send just the initial revision and close. Resetting on
      // that frame turns every short disconnect into a tight reconnect loop.
      if(Date.now()-opened>=15000)retry=500
      await sleep(retry,undefined,{signal}).catch(()=>undefined)
      retry=Math.min(30000,retry*2)
    }
  }
  async function publish(state:Status,reason?:RunnerBlock):Promise<void>{
    const stopping=state==='stopped'
    if(incompatibleVersion){if(stopping)return;throw incompatibleVersion}
    if(stopping?!registered:legacy||signal.aborted)return
    const registration=runnerRegistration(state,until,reason)
    state=registration.status
    if(state==='blocked')inspected=0
    // The daemon signal also cancels the event stream. Only the last
    // acknowledged instance may use a short independent shutdown request.
    const channel=stopping?api({...options,timeout:Math.min(2000,options.timeout??2000)}):client
    const ack=state==='ready'&&nextAck>consumed?nextAck:undefined
    try{
      const reply=await channel.runnerUpdate({profile,...registration,instance,sequence:++sequence,...(ack&&{ack})})
      const conflict=protocolConflict(reply)
      if(conflict)throw conflict
      if(reply.instance!==instance||!Number.isSafeInteger(reply.revision)||!Number.isSafeInteger(reply.cursor)||reply.revision<1||reply.cursor<0){
        throw new ApiError(400,'RUNNER_ID','执行端实例或修订不匹配')
      }
      const previous=offered,priorCursor=consumed
      registered=!stopping
      // A transient fallback to an older node must never weaken a binding
      // that this instance already negotiated with the platform.
      bindClaims ||= reply.bindClaims===true
      sentUntil=state==='ready'?until:undefined
      lastBlock=registration.blockReason
      status=reply.enabled===false&&state!=='stopped'?'blocked':state
      lastSent=Date.now();offered=reply.revision;consumed=reply.cursor<=offered?reply.cursor:0
      // Cursor retention or a new receipt floor can invalidate an old
      // inspection without lowering the project revision. Re-read the live
      // authorized queue before acknowledging the new offer. The server may
      // repeat resync until the first successful inspection is acknowledged.
      if(previous&&(offered<previous||consumed<priorCursor||reply.resync&&!resyncing)){
        nextAck=inspected=0
        if(offered<previous)seen=0
        notify()
      }
      resyncing=reply.resync===true
      if(previous&&reply.changed&&offered>previous)notify()
      if(status==='ready'&&until!==undefined&&until<=Date.now())return publish('blocked','expired')
      if(!started&&status==='ready'){started=true;void listen()}
    }catch(error){
      if(error instanceof ApiError&&error.code==='WORKFLOW_PROTOCOL'){
        incompatibleVersion=error
        notify()
        throw error
      }
      replaced=runnerReplaced(error)
      if(replaced){registered=false;notify();throw replaced}
      if(stopping)throw error
      if(signal.aborted)return
      if(error instanceof ApiError&&error.code==='RUNNER_NOT_READY'){
        inspected=lastSent=0
        throw error
      }
      if(error instanceof ApiError&&(profile.hosted||profile.assistAction||profile.previewRestore||until!==undefined)&&
        error.code!=='RUNNER_ID'&&[400,422].includes(error.status))throw incompatible('平台拒绝了本次执行端能力登记')
      if(error instanceof ApiError&&[404,405].includes(error.status)&&!bindClaims&&until===undefined){legacy=true;return}
      if(error instanceof ApiError&&[401,403].includes(error.status))throw error
      if(error instanceof ApiError&&['RUNNER_STALE','RUNNER_CURSOR','RUNNER_ID'].includes(error.code)){
        // A bad cursor is not permission to replace another instance. Drop
        // only the checkpoint and obtain a fresh offer under this same UUID.
        if(!bindClaims&&until===undefined&&error.code!=='RUNNER_CURSOR'){registered=false;instance=randomUUID();sequence=0}
        consumed=offered=seen=nextAck=inspected=0
        resyncing=false
        lastSent=0
        notify()
        if(error.code==='RUNNER_CURSOR'&&ack!==undefined)return publish(state)
      }
      // A missing acknowledgement is safe to repeat. Only a successful
      // fresh read moves nextAck forward, including after cursor expiry.
      lastSent=0
    }
  }
  function checkStream(){
    if(incompatibleVersion)throw incompatibleVersion
    if(replaced)throw replaced
    if(status==='stopped')throw new ApiError(409,'RUNNER_REPLACED','执行端实例已停止')
    if(!streamDenied)return
    const error=streamDenied
    streamDenied=undefined
    inspected=lastSent=0
    throw error
  }
  async function prepare(state:Status='ready',reason?:RunnerBlock){
    if(state==='stopped')return publish(state)
    if(state!=='busy')inspected=0
    checkStream()
    // An SSE frame can get ahead of the registration read. Spend its wake
    // once, then recheck a lagging offer on the bounded fallback poll. A
    // newer frame arriving during registration must still wake the next poll.
    const checking=seen
    if(state!==status||state==='ready'&&(dirty||checking>offered||until!==sentUntil||until!==undefined&&until<=Date.now())||
       state==='blocked'&&until!==undefined&&reason!==lastBlock||lastSent+45000<=Date.now())await publish(state,reason)
    if(state==='ready'&&status==='ready'&&lastSent){
      inspected=offered
      dirty=seen>Math.max(checking,offered)
    }
  }
  async function settled(){
    checkStream()
    if(!inspected)return
    nextAck=Math.max(nextAck,inspected)
    inspected=0
    if(status==='busy'||nextAck>consumed||until!==sentUntil||until!==undefined&&until<=Date.now())await publish('ready')
  }
  async function wait(delay:number,validUntil?:number){
    if(signal.aborted||streamDenied||replaced||status==='stopped')return
    const remaining=validUntil?Math.max(0,validUntil-Date.now()):Infinity
    if(legacy||status==='blocked'||!lastSent){await sleep(Math.min(remaining,delay),undefined,{signal}).catch(()=>undefined);return}
    if(dirty)return
    await new Promise<void>(done=>{
      // Even while the stream is down, its first frame on reconnect must
      // be able to wake the outstanding fallback poll immediately.
      // Cooldowns, expiring leases and maintenance may become due without
      // any revision change. Keep a bounded fallback poll for those cases.
      const timer=setTimeout(finish,Math.min(remaining,30000,connected?Math.max(1000,delay):delay))
      function finish(){clearTimeout(timer);wake=undefined;signal.removeEventListener('abort',finish);done()}
      wake=finish
      signal.addEventListener('abort',finish,{once:true})
    })
  }
  return {prepare,settled,wait,preflight,get replaced(){return replaced},get claimInstance(){
    checkStream()
    if(until!==undefined&&(!(until>Date.now())||sentUntil!==until))throw new ApiError(409,'PREFLIGHT_EXPIRED','体检期限已变化，请重新登记')
    if(legacy)return
    // No fallback to an unbound claim on a lost registration reply.
    if(!registered||!lastSent||status!=='ready')throw new ApiError(409,'RUNNER_NOT_READY','执行端登记尚未确认')
    return bindClaims?instance:undefined
  }}
}
