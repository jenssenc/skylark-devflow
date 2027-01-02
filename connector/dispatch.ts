import { z } from 'zod'
import { dispatchNotice, id, revision } from '../server/automation/contract.ts'

const listening = z.strictObject({
  type:z.literal('listening'), protocol:z.string(), project:z.uuid(), principal:z.uuid(), revision,
})
export const dispatchCloseCode = z.enum(['FORBIDDEN','RUNNER_REPLACED','RUNNER_NOT_READY','DISPATCH_PAUSED','TRANSPORT'])
const terminal = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('dispatch'), revision, trigger:z.enum(['initial','change','timer']),
    dispatch:dispatchNotice, end:id.optional(),dispatchedAt:z.iso.datetime({offset:true}).optional()}),
  z.strictObject({type:z.literal('timeout'), revision}),
  z.strictObject({type:z.literal('closed'), code:dispatchCloseCode}),
])
type Listening = z.infer<typeof listening>

// This stream carries one offer, not a subscription. Only a blank line commits
// a frame. In particular, EOF after a data line is not a server timeout.
export async function readDispatch(body:ReadableStream<Uint8Array>, signal:AbortSignal, check:(value:Listening)=>void) {
  const reader=body.getReader()
  const cancel=()=>{void reader.cancel().catch(()=>{})}
  signal.addEventListener('abort',cancel,{once:true})
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let rest='', data:string|undefined, first:Listening|undefined
  const limit=4096
  try {
    while(true){
      signal.throwIfAborted()
      const chunk=await reader.read()
      signal.throwIfAborted()
      if(chunk.done)throw new Error('派工连接提前结束')
      const lines=(rest+decoder.decode(chunk.value,{stream:true})).split('\n')
      rest=lines.pop()!
      for(const raw of lines){
        if(raw.length>limit)throw new SyntaxError('派工事件过长')
        const line=raw.endsWith('\r')?raw.slice(0,-1):raw
        if(line.startsWith(':'))continue
        if(line){
          if(data!==undefined||!line.startsWith('data:'))throw new SyntaxError('派工事件格式无效')
          data=line.slice(5)
          continue
        }
        if(data===undefined)continue
        const frame:unknown=JSON.parse(data)
        data=undefined
        if(!first){
          first=listening.parse(frame)
          check(first)
          continue
        }
        const result=terminal.parse(frame)
        if(result.type==='closed')return result
        if(result.revision<first.revision)throw new SyntaxError('派工修订已回退')
        return {...result,listeningRevision:first.revision,principal:first.principal}
      }
      if(rest.length>limit)throw new SyntaxError('派工事件过长')
    }
  } finally {
    signal.removeEventListener('abort',cancel)
    cancel()
    reader.releaseLock()
  }
}
