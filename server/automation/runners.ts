import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { transaction, type Connection, type Database } from '../db.ts'
import { fail, type Context } from '../core.ts'
import { scope } from '../projects.ts'
import { executionProfile } from './contract.ts'
import { activeAgent, manager, rights } from './queue.ts'

const update=z.strictObject({instance:z.uuid(),sequence:z.int().positive(),profile:executionProfile,
  status:z.enum(['ready','busy','blocked','stopped']),ack:z.int().nonnegative().optional()})

// The actor lock serializes this client's receipts without locking the business
// project. A later instance cannot acknowledge its predecessor's unseen work.
export function registerRunners(api:FastifyInstance,db:Database){
  api.post('/api/projects/:id/automation/runner',req=>transaction(db,async conn=>{
    const body=update.parse(req.body)
    const {ctx,revision}=await scope(conn,req,'heartbeat')
    const {capabilities,rules}=rights(ctx)
    const {profile,instance,sequence,ack}=body
    const key=[ctx.projectId,ctx.actor.id,instance]
    const enabled=!rules.paused&&rules.mode==='auto'&&capabilities.length>0
    const status=enabled||body.status==='stopped'?body.status:'blocked'
    const {rows:[prior]}=await conn.query(
      'SELECT worker,sequence,offered,profile=$4::jsonb AS matches FROM df_agent_runner WHERE project_id=$1 AND principal_id=$2 AND instance=$3',
      [...key,profile])
    if(prior&&(!prior.matches||Number(prior.sequence)>sequence))fail(409,'执行端实例已变化，请重新预检','RUNNER_STALE')
    if(ack!==undefined&&(!prior||ack>Number(prior.offered)||ack>revision))fail(409,'请从已读取的进度继续','RUNNER_CURSOR')
    if(!prior){
      await conn.query("DELETE FROM df_agent_runner WHERE project_id=$1 AND principal_id=$2 AND checked_at<now()-interval '7 days'",key.slice(0,2))
    }
    await conn.query(
      'INSERT INTO df_agent_runner(project_id,principal_id,instance,worker,profile,status,sequence,offered) VALUES($1,$2,$3,$4,$5,$6,$7,$8) '+
      'ON CONFLICT(project_id,principal_id,instance) DO UPDATE SET checked_at=clock_timestamp(),status=excluded.status,sequence=excluded.sequence,offered=excluded.offered '+
      'WHERE excluded.sequence>df_agent_runner.sequence',
      [...key,profile.worker,profile,status,sequence,revision])
    const cursorKey=[ctx.projectId,ctx.actor.id,profile.worker]
    if(ack!==undefined&&enabled)await conn.query(
      'INSERT INTO df_runner_cursor(project_id,principal_id,worker,revision) VALUES($1,$2,$3,$4) '+
      'ON CONFLICT(project_id,principal_id,worker) DO UPDATE SET revision=excluded.revision,checked_at=clock_timestamp() '+
      'WHERE excluded.revision>df_runner_cursor.revision',[...cursorKey,ack])
    const {rows:[checkpoint]}=await conn.query(
      'SELECT COALESCE((SELECT revision FROM df_runner_cursor WHERE project_id=$1 AND principal_id=$2 AND worker=$3),0) AS cursor, '+
      '(SELECT min(revision) FROM df_work_outbox WHERE project_id=$1) AS oldest, '+
      '(SELECT max(revision) FROM df_work_outbox WHERE project_id=$1 AND revision<=$4) AS latest',
      [...cursorKey,revision])
    const cursor=Number(checkpoint.cursor)
    // Cursor replay is a coalesced invitation to read the current authorized
    // queue. Historical IDs and descriptions never cross this endpoint.
    return {instance,revision,cursor,enabled,changed:enabled&&Number(checkpoint.latest)>cursor,
      resync:!prior||!cursor||cursor<Number(checkpoint.oldest)||cursor>revision}
  }))
  api.get('/api/projects/:id/automation/runners',req=>transaction(db,async conn=>{
    const {ctx}=await scope(conn,req,false,db)
    if(ctx.actor.kind!=='human'||!manager(ctx))fail(403,'仅自动化管理者可核对项目执行端','FORBIDDEN')
    return {items:await runnerList(conn,ctx)}
  }))
}

export async function runnerList(conn:Connection,ctx:Context){
  const {rows}=await conn.query(
    'SELECT r.principal_id,r.instance,r.worker,r.status,r.profile,r.checked_at,c.revision AS cursor, '+
    "r.checked_at>clock_timestamp()-interval '120 seconds' AS recent FROM df_agent_runner r "+
    'LEFT JOIN df_runner_cursor c USING(project_id,principal_id,worker) WHERE r.project_id=$1 ORDER BY r.checked_at DESC LIMIT 256',[ctx.projectId])
  const working=new Set(ctx.data.runs.filter(r=>r.state==='运行中'&&Date.parse(r.expiresAt)>Date.parse(ctx.now)).map(r=>r.worker))
  return rows.flatMap(row=>{
    const agent=activeAgent(ctx,row.principal_id)
    if(!agent)return []
    return [{id:row.instance,agentId:agent.id,worker:row.worker,status:!row.recent?'expired':working.has(row.worker)?'busy':row.status,
      profile:row.profile,checkedAt:row.checked_at,cursor:row.cursor===null?null:Number(row.cursor)}]
  })
}
