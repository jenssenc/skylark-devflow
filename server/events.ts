import type { ServerResponse } from 'node:http'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { activeAgent, policy, rights } from './automation/queue.ts'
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
  ticks: number
  channel?: 'mcp'|'cli'
}

const revisions = `SELECT input.position, p.revision,
    CASE WHEN principal.kind='human' THEN (SELECT revision FROM df_skill_registry) END AS catalog
  FROM unnest($1::text[],$2::uuid[],$3::uuid[]) WITH ORDINALITY AS input(digest,project_id,user_id,position)
  JOIN df_session session ON session.digest=input.digest AND session.principal_id=input.user_id
  JOIN df_principal principal ON principal.id=input.user_id AND principal.disabled_at IS NULL
  JOIN df_member member ON member.project_id=input.project_id AND member.principal_id=input.user_id AND member.active
  JOIN df_project p ON p.id=input.project_id
  WHERE session.revoked_at IS NULL AND session.expires_at>clock_timestamp()
    AND (session.project_id IS NULL OR session.project_id=input.project_id)`

function send(subscription:Subscription){
  const {response,revision,catalog}=subscription
  response.write('data: '+JSON.stringify({revision,catalogRevision:catalog})+'\n\n')
}

export function registerEvents(api:FastifyInstance,db:Database){
  const listeners=new Set<Subscription>()
  // A socket is evidence of an active listener on this instance only. Check
  // the original session again, since rotation can precede the next SSE tick.
  api.get('/api/projects/:id/agents/:agentId/listeners',req=>transaction(db,async conn=>{
    const {user,ctx}=await scope(conn,req,'access')
    if(user.kind!=='human')fail(403,'只有授权管理者和签发者可查看监听状态','FORBIDDEN')
    const {agentId}=z.object({agentId:z.uuid().toLowerCase()}).parse(req.params)
    const projectId=ctx.projectId.toLowerCase()
    const local:Subscription[]=[]
    for(const sub of listeners){
      if(sub.channel && sub.project===projectId && sub.user===agentId)local.push(sub)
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
    const counts={agentId,mcp:0,cli:0}
    if(!row.live.length||!row.members)return counts
    Object.assign(ctx.data,{agents:[grant],members:row.members,policies:row.policies??[]})
    const rules=policy(ctx)
    if(rules.paused||!activeAgent(ctx,agentId)||!rules.capabilities.some(cap=>grant.capabilities.includes(cap)))return counts
    const live=new Set(row.live)
    for(const sub of local){
      if(sub.channel&&live.has(sub.digest)&&listeners.has(sub)&&!sub.response.destroyed&&!sub.response.writableEnded)counts[sub.channel]++
    }
    return counts
  }))
  let timer:ReturnType<typeof setInterval>|undefined
  let checking=false
  async function poll(){
    if(checking)return
    checking=true
    const pending=Array.from(listeners)
    try{
      for(let offset=0;offset<pending.length;offset+=512){
        const batch=pending.slice(offset,offset+512)
        const {rows}=await db.query(revisions,[batch.map(sub=>sub.digest),batch.map(sub=>sub.project),batch.map(sub=>sub.user)])
        const valid=new Map(rows.map(row=>[Number(row.position)-1,row]))
        batch.forEach((sub,index)=>{
          if(!listeners.has(sub))return
          const row=valid.get(index)
          if(!row){sub.response.end();return}
          if(sub.response.writableNeedDrain){sub.response.destroy();return}
          const revision=Number(row.revision)
          const catalog=row.catalog==null?undefined:Number(row.catalog)
          if(revision!==sub.revision||catalog!==sub.catalog){
            sub.revision=revision
            sub.catalog=catalog
            send(sub)
          }else if(++sub.ticks%12===0)sub.response.write(': heartbeat\n\n')
        })
      }
    }catch{
      for(const sub of pending)if(listeners.has(sub))sub.response.end()
    }finally{checking=false}
  }
  api.addHook('preClose',async()=>{
    clearInterval(timer)
    for(const sub of listeners)sub.response.end()
    listeners.clear()
  })
  api.get('/api/projects/:id/events',async(req,reply)=>{
    const {revision,project,user,ctx}=await transaction(db,conn=>scope(conn,req,'access'))
    const channel=inboxChannel.parse(req.headers['x-devflow-inbox'])
    if(channel&&user.kind!=='agent')fail(403,'收件监听仅供当前受托 Agent 使用','FORBIDDEN')
    const access=channel&&rights(ctx)
    const response=reply.raw
    if(response.destroyed)return
    reply.hijack()
    const sub={response,revision,project:project.id.toLowerCase(),user:user.id,digest:sessionDigest(req),ticks:0,channel}
    response.once('close',()=>{
      listeners.delete(sub)
      if(!listeners.size){clearInterval(timer);timer=undefined}
    })
    response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-store','X-Accel-Buffering':'no'})
    send(sub)
    // A pause between baseline and connect must still deliver its revision so
    // the client can refresh to paused:true without registering a listener.
    if(access&&(access.rules.paused||!access.capabilities.length)){response.end();return}
    if(response.destroyed)return
    listeners.add(sub)
    timer??=setInterval(poll,1250)
  })
}
