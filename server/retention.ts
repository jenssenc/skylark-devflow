import type {FastifyInstance} from 'fastify'
import {transaction,type Database} from './db.ts'

// A draft may exist only in a browser. Never infer abandonment from an
// upload's age unless the operator has explicitly chosen a retention period.
export function uploadDays(setting?:string){
  if(!setting)return
  if(!/^[1-9][0-9]{0,3}$/.test(setting))throw Error('DEVFLOW_UNUSED_UPLOAD_DAYS 需填写 1 至 9999 的整数天数')
  return Number(setting)
}

async function unusedFiles(db:Database,id:string,days:number){
  // Read without the project lock. Preserve any UUID mentioned anywhere in
  // the snapshot, including old revisions, inline links and retest evidence.
  const {rows:[project]}=await db.query('SELECT revision,state_token,state::text FROM df_project WHERE id=$1',[id])
  if(!project)return 0
  const refs=new Set(project.state.toLowerCase().match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/g))
  const candidates=await Promise.all((['df_attachment','df_media'] as const).map(async table=>{
    const {rows}=await db.query('SELECT id FROM '+table+' WHERE project_id=$1 AND created_at < now()-make_interval(days=>$2) ORDER BY created_at',[id,days])
    return {table,ids:rows.filter(row=>!refs.has(row.id)).slice(0,100).map(row=>row.id)}
  }))
  if(!candidates.some(batch=>batch.ids.length))return 0
  return transaction(db,async conn=>{
    // A draft may have been attached during the scan. Skip busy or changed
    // projects instead of deleting files on a stale observation.
    const check=await conn.query('SELECT 1 FROM df_project WHERE id=$1 AND revision=$2 AND state_token IS NOT DISTINCT FROM $3 FOR UPDATE SKIP LOCKED',
      [id,project.revision,project.state_token])
    if(!check.rowCount)return 0
    let count=0
    for(const {table,ids} of candidates)if(ids.length){
      const result=await conn.query('DELETE FROM '+table+' WHERE project_id=$1 AND id=ANY($2::uuid[]) AND created_at < now()-make_interval(days=>$3)',[id,ids,days])
      count+=result.rowCount??0
    }
    return count
  })
}

export async function expireTransient(db:Database,days?:number){
  if(days!==undefined)uploadDays(String(days))
  const sessions=await db.query(`DELETE FROM df_session WHERE digest IN (
    SELECT digest FROM df_session WHERE expires_at<now()-interval '1 day' OR revoked_at<now()-interval '1 day'
    ORDER BY expires_at LIMIT 5000 FOR UPDATE SKIP LOCKED)`)
  // Keep all business operation IDs and replies, even for former members.
  // Use the same one-day limit as live heartbeat deduplication for idle agents.
  const beats=await db.query(`DELETE FROM df_operation WHERE ctid IN (
    SELECT ctid FROM df_operation WHERE command='agent.heartbeat' AND created_at<now()-interval '1 day'
    ORDER BY created_at LIMIT 5000 FOR UPDATE SKIP LOCKED)`)
  let uploads=0
  if(days){
    const {rows}=await db.query(`SELECT p.id FROM df_project p WHERE
      EXISTS (SELECT FROM df_media WHERE project_id=p.id AND created_at<now()-make_interval(days=>$1)) OR
      EXISTS (SELECT FROM df_attachment WHERE project_id=p.id AND created_at<now()-make_interval(days=>$1))`,[days])
    for(const row of rows)uploads+=await unusedFiles(db,row.id,days)
  }
  return {sessions:sessions.rowCount,heartbeats:beats.rowCount,uploads}
}

export function registerRetention(api:FastifyInstance,db:Database){
  const days=uploadDays(process.env.DEVFLOW_UNUSED_UPLOAD_DAYS)
  let timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined,closed=false
  function schedule(){
    // 03:00 Beijing time, independent of the host time zone.
    const day=86400000,delay=day-(Date.now()+5*3600000)%day
    timer=setTimeout(()=>{
      active=expireTransient(db,days).then(counts=>{api.log.info(counts,'已清理过期会话和临时数据')})
        .catch(()=>api.log.warn('临时数据清理未完成，下次重试'))
        .finally(()=>{if(!closed)schedule()})
    },delay)
    timer.unref()
  }
  api.addHook('onListen',async()=>{schedule()})
  api.addHook('preClose',async()=>{closed=true;clearTimeout(timer);await active})
}
