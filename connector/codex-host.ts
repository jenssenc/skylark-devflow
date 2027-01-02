import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {ApiError,type Json} from './api.ts'
import {z} from 'zod'

const unavailable=(phase='state')=>new ApiError(409,'CHAT_HOST_'+phase.toUpperCase().replaceAll('/','_'),'无法确认对话宿主状态，请核对宿主和原回合，禁止重复唤醒')
export const hostStops=z.enum(['CHAT_HOST_USAGE_LIMIT','CHAT_TURN_FAILED','CHAT_TURN_INTERRUPTED','CHAT_HOST_UNKNOWN','CHAT_BINDING'])
type Stop=z.infer<typeof hostStops>

// Do not propagate a provider error object, including its message, data or
// additionalDetails. Keep only the type and, on turn/start, the issued ID.
export class HostStop extends ApiError{
  readonly started?:string
  constructor(code:Stop,started?:string){
    super(409,code,{
      CHAT_HOST_USAGE_LIMIT:'专用对话已达到客户端用量上限。',
      CHAT_TURN_FAILED:'专用对话的本轮处理失败。',
      CHAT_TURN_INTERRUPTED:'专用对话的本轮处理已中断。',
      CHAT_HOST_UNKNOWN:'暂时无法确认专用对话的回合状态。',
      CHAT_BINDING:'对话身份、工作目录或专用对话设置与绑定不一致。',
    }[code])
    this.started=started
  }
}
function usageLimit(error?:Json){
  const info=error?.codexErrorInfo??error?.data?.codexErrorInfo
  return info==='usageLimitExceeded'||info==='usageCapReached'||
    !!info&&typeof info==='object'&&(Object.hasOwn(info,'usageLimitExceeded')||Object.hasOwn(info,'usageCapReached'))||
    typeof error?.message==='string'&&/\busage (?:limit\b|cap (?:has been )?reached\b)/i.test(error.message)
}
function stopped(turn:Json):Stop|undefined{
  if(turn.status==='interrupted')return 'CHAT_TURN_INTERRUPTED'
  if(turn.status==='failed')return usageLimit(turn.error)?'CHAT_HOST_USAGE_LIMIT':'CHAT_TURN_FAILED'
}
function errorKind(error:Json){
  // Provider errors may contain the prompt, home path or a private value.
  if(usageLimit(error))return 'USAGE_LIMIT'
  const reason=String(error.message??'')
  if(/writer|already running|locked|already active|in use/i.test(reason))return 'BUSY'
  if(/not found|does not exist|no rollout|not loaded/i.test(reason))return 'MISSING'
  if(/forbidden|denied|permission|unauthorized/i.test(reason))return 'DENIED'
  if(/corrupt|decode|invalid data/i.test(reason))return 'INVALID'
  return Number.isInteger(error.code)?'RPC_'+Math.abs(error.code):'ERROR'
}

// This adapter owns one stdio child. It cannot create chats, change the model,
// approve tools, interrupt the user, or send input to a different conversation.
export async function codexHost(binary:string,cwd:string,threadId:string,bindingFile?:string,signal?:AbortSignal){
  signal?.throwIfAborted()
  const env:NodeJS.ProcessEnv={}
  for(const key of ['HOME','USER','PATH','LANG','LC_ALL','SHELL','TMPDIR','CODEX_HOME','TERM']){
    if(process.env[key])env[key]=process.env[key]
  }
  // Scope the local handoff to this host. A project token, business text or
  // execution lease must never be inherited from the dispatch listener.
  if(bindingFile)env.DEVFLOW_WAKE_BINDING=bindingFile
  const app=spawn(binary,['app-server','--stdio'],{cwd,env,stdio:['pipe','pipe','ignore']})
  const lines=createInterface({input:app.stdout,crlfDelay:Infinity})
  let seq=0,dead=false,terminal:{id:string,reason?:Stop}|undefined
  // The pushed terminal event and the read projection can arrive in either
  // order. A short projection must not erase a more precise failure.
  function turnFailure(turn:Json){
    const recorded=terminal?.id===turn.id?terminal?.reason:undefined
    const observed=stopped(turn)
    if(recorded==='CHAT_HOST_USAGE_LIMIT'||observed==='CHAT_HOST_USAGE_LIMIT')return 'CHAT_HOST_USAGE_LIMIT'
    return observed??recorded
  }
  const requests=new Map<number,(result?:Json,reason?:string)=>void>()
  function disconnect(){
    dead=true
    signal?.removeEventListener('abort',disconnect)
    for(const reply of requests.values())reply()
    requests.clear()
  }
  signal?.addEventListener('abort',disconnect,{once:true})
  app.on('error',disconnect)
  app.on('exit',disconnect)
  app.stdin.on('error',disconnect)
  lines.on('close',disconnect)
  lines.on('line',line=>{
    if(dead)return
    let message:Json
    try{message=JSON.parse(line)}catch{return disconnect()}
    if(!message||typeof message!=='object'||Array.isArray(message))return disconnect()
    if(message.method){
      if(message.method==='turn/completed'&&message.params?.threadId===threadId){
        const turn=message.params.turn
        if(z.uuid().safeParse(turn?.id).success)terminal={id:turn.id,
          reason:turnFailure(turn)??(turn.status==='completed'?undefined:'CHAT_HOST_UNKNOWN')}
      }
      // An approval or user-input request needs an interactive owner. Do not
      // grant permissions on behalf of a background client.
      if(message.id!=null)app.stdin.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Interactive host required'}})+'\n')
      return
    }
    requests.get(message.id)?.(message.error?undefined:message.result,message.error?errorKind(message.error):undefined)
  })
  function ask(method:string,params:Json):Promise<Json>{
    signal?.throwIfAborted()
    if(dead)throw unavailable('closed')
    return new Promise((resolve,reject)=>{
      const id=++seq,timer=setTimeout(()=>requests.get(id)?.(),30_000)
      requests.set(id,(result,reason)=>{
        clearTimeout(timer)
        requests.delete(id)
        if(reason==='USAGE_LIMIT')reject(new HostStop('CHAT_HOST_USAGE_LIMIT'))
        else if(result)resolve(result)
        else reject(unavailable(reason?method+'_'+reason:method))
      })
      app.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    })
  }
  async function close(){
    disconnect()
    app.stdin.end()
    if(app.exitCode===null&&app.signalCode===null){
      const timer=setTimeout(()=>app.kill('SIGTERM'),5000)
      try{await new Promise<void>(resolve=>{if(app.exitCode!==null||app.signalCode!==null||!app.pid)resolve();else app.once('exit',()=>resolve())})}
      finally{clearTimeout(timer)}
    }
  }
  function check(thread:Json){
    if(typeof thread?.id!=='string'||typeof thread.cwd!=='string')throw new HostStop('CHAT_HOST_UNKNOWN')
    if(thread.id!==threadId||thread.cwd!==cwd||thread.ephemeral===true)throw new HostStop('CHAT_BINDING')
    if(!['active','idle','notLoaded','systemError'].includes(thread.status?.type))throw new HostStop('CHAT_HOST_UNKNOWN')
    return thread.status.type as string
  }
  const status=async()=>check((await ask('thread/read',{threadId,includeTurns:false})).thread)
  async function readTurn(expected?:string){
    let state=await status()
    if(state==='notLoaded')state=check((await ask('thread/resume',{threadId,excludeTurns:true})).thread)
    const {data}=await ask('thread/turns/list',{threadId,limit:1,itemsView:'notLoaded'})
    const last=data?.[0]
    if(!z.uuid().safeParse(last?.id).success||expected&&last.id!==expected)throw new HostStop('CHAT_HOST_UNKNOWN')
    // A thread-level systemError can still carry a precise turn failure.
    // Inspect the matching turn first, never a different conversation's error.
    const reason=turnFailure(last)
    if(reason)throw new HostStop(reason)
    if(state==='systemError'||state==='notLoaded'||!['completed','inProgress'].includes(last.status))throw new HostStop('CHAT_HOST_UNKNOWN')
    if(last.status==='inProgress'&&terminal?.id===last.id)state='changing'
    // thread/read and turns/list are two observations. An intervening start
    // is neither proof of idleness nor authority for a heartbeat.
    if(state==='idle'&&last.status==='inProgress')state='changing'
    return {state,turn:last.id as string,status:last.status as string}
  }
  async function current(expected?:string){
    if(expected&&terminal?.id===expected&&terminal.reason)throw new HostStop(terminal.reason)
    try{return await readTurn(expected)}catch(error){
      // The host can close immediately after reporting a failed turn while
      // thread/read or turns/list is still awaiting a response.
      if(!(error instanceof HostStop)&&expected&&terminal?.id===expected&&terminal.reason)throw new HostStop(terminal.reason)
      throw error
    }
  }
  try{
    await ask('initialize',{clientInfo:{name:'skylark_dispatch',title:'Skylark',version:'1.0.0'},capabilities:{experimentalApi:true}})
    app.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'initialized'})+'\n')
    await status()
  }catch(error){await close();throw error}
  return {
    close,current,connected:()=>!dead,
    canRenew:(turn:string)=>!dead&&terminal?.id!==turn,
    async start(text:string,requestId:string,previous:string,beforeSend:()=>Promise<void>){
      const latest=await current().catch(error=>{
        if(error instanceof ApiError&&error.code==='CHAT_HOST_THREAD_RESUME_BUSY')return null
        throw error
      })
      // Only a pre-send check can prove no request left this host. If a
      // user took the chat while the offer was checked, wait for a new one.
      if(!latest||latest.state==='active'||latest.state==='changing'||latest.turn!==previous)return null
      if(latest.state!=='idle'||latest.status!=='completed')throw unavailable()
      await beforeSend()
      const {turn}=await ask('turn/start',{threadId,clientUserMessageId:requestId,
        input:[{type:'text',text,text_elements:[]}]})
      if(!z.uuid().safeParse(turn?.id).success||turn.id===previous)throw new HostStop('CHAT_HOST_UNKNOWN')
      const reason=turnFailure(turn)
      if(reason)throw new HostStop(reason,turn.id)
      return turn.id as string
    },
    async completed(turn:string,signal:AbortSignal,onActive?:()=>Promise<void>){
      for(;;){
        signal.throwIfAborted()
        const last=await current(turn)
        if(last.state==='idle'&&last.status==='completed')return
        if(last.state==='active'&&last.status==='inProgress'&&onActive)await onActive()
        await delay(1500,undefined,{signal})
      }
    },
  }
}
