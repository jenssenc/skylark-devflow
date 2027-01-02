import type { ServerResponse } from 'node:http'
import type { FastifyInstance } from 'fastify'
import pg from 'pg'
import { z } from 'zod'
import { activeAgent, policy, rights } from './automation/queue.ts'
import {createDispatcher,type DispatchStream} from './automation/dispatch.ts'
import { fail } from './core.ts'
import { transaction, type Database } from './db.ts'
import { sessionDigest } from './identity.ts'
import { isAutomationManager } from './permissions.ts'
import { scope } from './projects.ts'

const inboxChannel=z.enum(['mcp','cli']).optional()
type Subscription = {
  response: ServerResponse
  digest: string
  project: string
  user: string
  revision: number
  catalog?: number
  sent: number
  channel?: 'mcp'|'cli'
  runner?: boolean
  dispatch?: DispatchStream
}

const revisions = `SELECT input.position,ceil(extract(epoch FROM session.expires_at-clock_timestamp())*1000) AS ttl,
    CASE WHEN input.runner THEN COALESCE((SELECT max(revision) FROM df_work_outbox w WHERE w.project_id=p.id),1) ELSE p.revision END AS revision,
    CASE WHEN principal.kind='human' THEN (SELECT revision FROM df_skill_registry) END AS catalog
  FROM unnest($1::text[],$2::uuid[],$3::uuid[],$4::boolean[]) WITH ORDINALITY AS input(digest,project_id,user_id,runner,position)
  JOIN df_session session ON session.digest=input.digest AND session.principal_id=input.user_id
  JOIN df_principal principal ON principal.id=input.user_id AND principal.disabled_at IS NULL
  JOIN df_member member ON member.project_id=input.project_id AND member.principal_id=input.user_id AND member.active
  JOIN df_project p ON p.id=input.project_id
  WHERE session.revoked_at IS NULL AND session.expires_at>clock_timestamp()
    AND (session.project_id IS NULL OR session.project_id=input.project_id)`

function send(subscription:Subscription){
  const {response,revision,catalog}=subscription
  subscription.sent=Date.now()
  response.write('data: '+JSON.stringify({revision,catalogRevision:catalog})+'\n\n')
}

export function registerEvents(api:FastifyInstance,db:Database,sourceFile?:string){
  const listeners=new Set<Subscription>()
  const openDispatch=createDispatcher(db,sourceFile)
  // A socket is evidence of an active listener on this instance only. Check
  // the original session again, since rotation can precede the next SSE tick.
  api.get('/api/projects/:id/agents/:agentId/listeners',req=>transaction(db,async conn=>{
    const {user,ctx}=await scope(conn,req,'access')
    if(user.kind!=='human')fail(403,'只有授权管理者和签发者可查看监听状态','FORBIDDEN')
    const {agentId}=z.object({agentId:z.uuid().toLowerCase()}).parse(req.params)
    const projectId=ctx.projectId.toLowerCase()
    const local:Subscription[]=[]
    for(const sub of listeners){
      if((sub.channel||sub.dispatch)&&sub.project===projectId&&sub.user===agentId)local.push(sub)
    }
    // The human access check above skips the project snapshot. Project only
    // this grant, and its two principals when there are connections to check.
    const {rows:[row]}=await conn.query(`SELECT a.item AS agent,
         CASE WHEN cardinality($3::text[])>0 THEN grants.policies END AS policies,
         CASE WHEN cardinality($3::text[])>0 THEN
           (SELECT jsonb_agg(member) FROM jsonb_array_elements(grants.members) AS member
            WHERE member->>'id' IN (a.item->>'id',a.item->>'issuedBy')) END AS members,
         ARRAY(SELECT s.digest FROM df_session s
           JOIN df_principal u ON u.id=s.principal_id AND u.kind='agent' AND u.disabled_at IS NULL
           JOIN df_member m ON m.project_id=s.project_id AND m.principal_id=u.id AND m.active AND m.role='agent'
           WHERE s.project_id=p.id AND s.principal_id=$2 AND s.digest=ANY($3::text[])
             AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()) AS live
       FROM df_project p CROSS JOIN LATERAL jsonb_to_record(p.state) AS grants(agents jsonb,members jsonb,policies jsonb)
       CROSS JOIN LATERAL jsonb_array_elements(grants.agents) AS a(item)
       WHERE p.id=$1 AND a.item->>'id'=$2::uuid::text`,[projectId,agentId,local.map(sub=>sub.digest)])
    const grant=row?.agent
    if(!isAutomationManager(user)&&grant?.issuedBy!==user.id)fail(403,'只有授权管理者和签发者可查看监听状态','FORBIDDEN')
    if(!grant||grant.example)fail(404,'没有此授权','NOT_FOUND')
    const counts:{agentId:string,mcp:number,cli:number,dispatch?:number}={agentId,mcp:0,cli:0}
    if(!row.live.length||!row.members)return counts
    Object.assign(ctx.data,{agents:[grant],members:row.members,policies:row.policies??[]})
    const rules=policy(ctx)
    if(rules.paused||!activeAgent(ctx,agentId)||!rules.capabilities.some(cap=>grant.capabilities.includes(cap)))return counts
    const live=new Set(row.live)
    for(const sub of local){
      if(!live.has(sub.digest)||!listeners.has(sub)||sub.response.destroyed||sub.response.writableEnded)continue
      if(sub.channel)counts[sub.channel]++
      if(sub.dispatch&&rules.mode==='auto'&&sub.dispatch.actions.some(a=>rules.capabilities.includes(a)&&grant.capabilities.includes(a)))
        counts.dispatch=(counts.dispatch??0)+1
    }
    return counts
  }))
  // One schema-scoped connection for all active streams, across API processes.
  // Notifications are hints only. A live access check always precedes sending.
  let watch:pg.Client|undefined
  let timer:ReturnType<typeof setTimeout>|undefined
  let listening=false,checking=false,again=false,next=Infinity
  function schedule(ms=60){
    if(!listeners.size)return
    if(checking){again=true;return}
    const at=Date.now()+ms
    if(timer&&next<=at)return
    if(timer)clearTimeout(timer)
    next=at
    timer=setTimeout(poll,ms)
  }
  async function disconnect(){
    const client=watch
    watch=undefined
    listening=false
    await client?.end().catch(()=>{})
  }
  async function subscribe(){
    if(watch||!listeners.size)return
    const client=watch=new pg.Client(db.options)
    const lost=()=>{
      if(watch!==client)return
      void disconnect()
      schedule(1250)
    }
    client.on('error',lost).once('end',lost)
    client.on('notification',()=>{if(watch===client)schedule()})
    try{
      await client.connect()
      const {rows:[{channel}]}=await client.query("SELECT 'df_change_' || current_schema()::regnamespace::oid AS channel")
      if(!/^df_change_[0-9]+$/.test(channel))throw Error('不可用的事件通道')
      await client.query('LISTEN '+channel)
      if(watch!==client)return
      listening=true
      // Cover commits between the baseline read and LISTEN, including reconnect.
      schedule()
    }catch{lost()}
  }
  function stop(){
    if(timer)clearTimeout(timer)
    timer=undefined
    return disconnect()
  }
  async function poll(){
    timer=undefined
    if(!listeners.size)return
    checking=true
    again=false
    let delay=15000
    const pending=Array.from(listeners)
    try{
      for(let offset=0;offset<pending.length;offset+=512){
        const batch=pending.slice(offset,offset+512)
        const {rows}=await db.query(revisions,[batch.map(sub=>sub.digest),batch.map(sub=>sub.project),batch.map(sub=>sub.user),batch.map(sub=>!!sub.runner)])
        const valid=new Map(rows.map(row=>[Number(row.position)-1,row]))
        batch.forEach((sub,index)=>{
          if(!listeners.has(sub))return
          const row=valid.get(index)
          if(!row){if(sub.dispatch)sub.dispatch.close('FORBIDDEN');else sub.response.end();return}
          if(sub.response.writableNeedDrain){sub.response.destroy();return}
          delay=Math.min(delay,Math.max(1,Number(row.ttl)))
          const revision=Number(row.revision)
          const catalog=row.catalog==null?undefined:Number(row.catalog)
          if(sub.dispatch){
            const changed=revision!==sub.revision
            const heartbeat=Date.now()-sub.sent>=15000
            if(changed||heartbeat)void sub.dispatch.refresh(changed)
            sub.revision=revision
            if(heartbeat){sub.response.write(': heartbeat\n\n');sub.sent=Date.now()}
          }else if((sub.runner?revision>sub.revision:revision!==sub.revision)||catalog!==sub.catalog){
            sub.revision=revision
            sub.catalog=catalog
            send(sub)
          }else if(Date.now()-sub.sent>=15000){
            sub.response.write(': heartbeat\n\n')
            sub.sent=Date.now()
          }
          delay=Math.min(delay,Math.max(1,15000-(Date.now()-sub.sent)))
        })
      }
    }catch{
      for(const sub of pending)if(listeners.has(sub))sub.response.end()
    }finally{
      checking=false
      if(!watch)void subscribe()
      schedule(again?60:listening?delay:Math.min(delay,1250))
    }
  }
  api.addHook('preClose',async()=>{
    for(const sub of listeners)sub.response.end()
    listeners.clear()
    await stop()
  })
  api.post('/api/projects/:id/automation/dispatch',async(req,reply)=>{
    const stream=await openDispatch(req,reply)
    if(!stream||reply.raw.destroyed||reply.raw.writableEnded)return
    const sub={...stream,response:reply.raw,digest:sessionDigest(req),sent:Date.now()}
    listeners.add(sub)
    reply.raw.once('close',()=>{
      listeners.delete(sub)
      if(!listeners.size)void stop()
    })
    void subscribe()
    schedule()
  })
  api.get('/api/projects/:id/events',async(req,reply)=>{
    const {revision,project,user,ctx}=await transaction(db,conn=>scope(conn,req,'access'))
    const channel=inboxChannel.parse(req.headers['x-devflow-inbox'])
    const runner=req.headers['x-devflow-ready']==='1'
    if(runner&&channel)fail(400,'个人收件与队列通知请分别订阅','INVALID_INPUT')
    if((channel||runner)&&user.kind!=='agent')fail(403,'收件监听仅供当前受托 Agent 使用','FORBIDDEN')
    const access=(channel||runner)&&rights(ctx)
    const response=reply.raw
    if(response.destroyed)return
    reply.hijack()
    const sub={response,revision,project:project.id.toLowerCase(),user:user.id,digest:sessionDigest(req),sent:0,channel,runner}
    response.once('close',()=>{
      listeners.delete(sub)
      if(!listeners.size)void stop()
    })
    response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-store','X-Accel-Buffering':'no'})
    send(sub)
    // A pause between baseline and connect must still deliver its revision so
    // the client can refresh to paused:true without registering a listener.
    if(access&&(access.rules.paused||!access.capabilities.length)){response.end();return}
    if(response.destroyed)return
    listeners.add(sub)
    void subscribe()
    schedule()
  })
}
