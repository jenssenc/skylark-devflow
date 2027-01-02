import {channel} from 'node:diagnostics_channel'
import type {FastifyReply,FastifyRequest} from 'fastify'
import {fail} from '../core.ts'
import {readConnection,type Database} from '../db.ts'
import {preparePickup,scope} from '../projects.ts'
import {dispatchRequest,WORKFLOW_PROTOCOL} from './contract.ts'
import {refreshTargets} from './delivery-authority.ts'
import {dispatchOffer} from './index.ts'
import {inspectionWait} from './runners.ts'

const activity=channel('devflow.dispatch')
const runnerErrors=new Set(['RUNNER_REPLACED','RUNNER_NOT_READY','DISPATCH_PAUSED'])
const closedCode=(error:any)=>runnerErrors.has(error?.code)?error.code:
  [401,403,404].includes(error?.statusCode)?'FORBIDDEN':'TRANSPORT'

// Pushes share the project event feed. Retain neither a DB connection nor a
// project snapshot while waiting. A notification conveys no execution right.
export function createDispatcher(db:Database,sourceFile?:string){
  // Avoid waking a whole fleet for the same item. The short local window only
  // affects hints. A lost push or another API replica cannot lock up a task.
  const offered=new Map<string,number>()
  const key=(project:string,kind:string,id:string,revision:number)=>JSON.stringify([project,kind,id,revision])
  return async function open(req:FastifyRequest,reply:FastifyReply){
    if(req.headers['x-devflow-protocol']!==WORKFLOW_PROTOCOL)fail(409,'请先核对派工协议','WORKFLOW_PROTOCOL')
    const input=dispatchRequest.parse(req.body)
    const {profile,instance,workspace,resources,actions,timeoutSeconds=45}=input
    if(profile&&actions.includes('accept'))fail(400,'产品签收不使用技术执行档案','INVALID_INPUT')
    if(instance&&!profile||profile&&!workspace)fail(400,'实例须携带执行档案，档案须指定独立工作区','INVALID_INPUT')
    const response=reply.raw
    const active=()=>!response.destroyed&&!response.writableEnded
    async function inspect(){
      return readConnection(db,async conn=>{
        const {ctx,user,revision}=await scope(conn,req,false,db)
        if(user.kind!=='agent')fail(403,'仅已授权的外部执行端可以等待派工','FORBIDDEN')
        if(profile){
          const status=await inspectionWait(conn,ctx,{profile,instance,workspace,actions,resources})
          if(status.reason||status.instanceRequired)fail(409,status.reason||'请由已登记的执行端等待派工',status.code||'RUNNER_NOT_READY')
        }
        await refreshTargets(ctx,sourceFile)
        await preparePickup(conn,ctx,input)
        const project=ctx.projectId.toLowerCase(),principal=user.id
        const time=Date.now()
        for(const [id,until] of offered){if(until>time)break;offered.delete(id)}
        const offer=dispatchOffer(ctx,input,c=>offered.has(key(project,c.kind,c.item.id,c.item.revision)))
        return {project,principal,revision,offer}
      })
    }
    const initial=await inspect()
    if(!active())return
    const {project,principal}=initial
    let revision=initial.revision
    const write=(message:Record<string,unknown>,last=true)=>{
      if(!active())return
      const frame='data: '+JSON.stringify(message)+'\n\n'
      if(last)response.end(frame)
      else response.write(frame)
      // The diagnostic stream intentionally excludes request headers, bodies,
      // work content, credentials and leases.
      if(activity.hasSubscribers)activity.publish({at:new Date().toISOString(),project,principal,...message})
    }
    function deliver(result:typeof initial,trigger:'initial'|'change'|'timer'){
      if(!active())return
      if(result.project!==project||result.principal!==principal)return close('FORBIDDEN')
      revision=result.revision
      if(!result.offer)return
      const {dispatch}=result.offer
      const id=key(project,dispatch.kind,dispatch.id,dispatch.revision)
      if(offered.has(id))return
      if(offered.size>=4096)offered.delete(offered.keys().next().value!)
      offered.set(id,Date.now()+15_000)
      write({type:'dispatch',revision,trigger,dispatchedAt:new Date().toISOString(),...result.offer})
    }
    function close(code:string){write({type:'closed',code})}
    // Coalesce rapid changes per connection. Never hold up inbox or browser
    // notifications while checking the current grant and matching the queue.
    let busy=false,pending=false
    async function refresh(changed:boolean){
      if(busy){pending=true;return}
      busy=true
      try{
        do{
          pending=false
          const next=await inspect()
          deliver(next,changed||revision!==next.revision?'change':'timer')
          changed=true
        }while(pending&&active())
      }catch(error){close(closedCode(error))}
      finally{busy=false}
    }
    reply.hijack()
    response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'private, no-store',
      'X-Accel-Buffering':'no','X-DevFlow-Protocol':WORKFLOW_PROTOCOL})
    write({type:'listening',protocol:WORKFLOW_PROTOCOL,project,principal,revision},false)
    deliver(initial,'initial')
    if(!active())return
    const timer=setTimeout(()=>write({type:'timeout',revision}),timeoutSeconds*1000)
    response.once('close',()=>clearTimeout(timer))
    return {project,user:principal,revision,dispatch:{refresh,close,actions}}
  }
}
export type DispatchStream=NonNullable<Awaited<ReturnType<ReturnType<typeof createDispatcher>>>>['dispatch']
