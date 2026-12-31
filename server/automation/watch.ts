import type {FastifyInstance} from 'fastify'
import {transaction,type Database} from '../db.ts'
import type {Context,ProjectData} from '../core.ts'
import {isAutomationManager} from '../permissions.ts'
import {attention} from './attention.ts'
import {loadRunnerStatus} from './runners.ts'
import {applyPresence,presenceSql,type Presence} from './presence.ts'
import {refreshTargets} from './delivery-authority.ts'
import {restoreIdentities} from './operation-identity.ts'
import {policy,type Row} from './queue.ts'

// The project snapshot already determines every claim. Observe that same
// queue without a business identity, write permit, lease or model invocation.
async function observe(db:Database,id:string,sourceFile?:string){
  await transaction(db,async conn=>{
    const {rows:[lock]}=await conn.query("SELECT pg_try_advisory_xact_lock(hashtext('work-attention'),hashtext($1)) AS ok",[id])
    if(!lock.ok)return
    const {rows:[p]}=await conn.query<{state:ProjectData,prefix:string,revision:string,presence:Presence}>(
      'SELECT p.state,p.prefix,p.revision,'+presenceSql+' FROM df_project p WHERE p.id=$1',[id])
    const actor=p?.state.members.find(isAutomationManager)
    if(!actor)return
    applyPresence(p.state,p.presence)
    const forbid=():never=>{throw Error('巡检不执行项目命令')}
    const ctx:Context={actor,data:p.state,prefix:p.prefix,projectId:id,now:new Date().toISOString(),dispatch:forbid,emit:forbid}
    await restoreIdentities(conn,id,p.revision,p.state)
    await refreshTargets(ctx,sourceFile)
    await loadRunnerStatus(conn,ctx)
    const current=attention(ctx),keys=new Set(current.map(i=>i.key))
    const {rows:prior}=await conn.query('SELECT issue_key,requirement,work_id,step,acknowledged_at FROM df_work_attention WHERE project_id=$1 AND closed_at IS NULL',[id])
    const existing=new Map(prior.map(r=>[r.issue_key,r]))
    const rules=policy(ctx)
    for(const r of prior){
      if(keys.has(r.issue_key))continue
      const req=ctx.data.requirements.find(t=>t.id===r.requirement)
      const ack=req?.autonomy?.attention?.find((a:Row)=>a.key===r.issue_key)
      const why=!req?.autonomy?'已退出自主执行':rules.mode!=='auto'||rules.paused?'自动执行暂停':
        r.step==='rollout'?'发布核对条件已变化':req.hold||req.manualHold?'自动执行暂停':
        ['已上线','已验收'].includes(req.stage)?req.stage:current.some(t=>t.workId===r.work_id)?'已转入后续提醒':'原等待条件已变化'
      await conn.query('UPDATE df_work_attention SET closed_at=clock_timestamp(),closed_revision=$3,resolution=$4,acknowledged_at=COALESCE(acknowledged_at,$5) '+
        'WHERE project_id=$1 AND issue_key=$2 AND closed_at IS NULL',[id,r.issue_key,p.revision,why,ack?.at])
    }
    for(const i of current){
      const old=existing.get(i.key)
      if(old&&(!i.acknowledgedAt||old.acknowledged_at))continue
      await conn.query('INSERT INTO df_work_attention(project_id,issue_key,requirement,work_id,step,recipient,due_at,opened_revision,acknowledged_at) '+
        'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (project_id,issue_key) DO UPDATE SET acknowledged_at=excluded.acknowledged_at,'+
        'closed_at=NULL,closed_revision=NULL,resolution=NULL',[id,i.key,i.id,i.workId,i.step,i.recipient,i.at,p.revision,i.acknowledgedAt])
    }
  })
}

// Coalesce work across server replicas. Project changes are rechecked on
// display, acknowledgement and external delivery, independently of this scan.
export function registerWatch(api:FastifyInstance,db:Database,sourceFile?:string){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined
  async function tick(){
    try{
      const {rows}=await db.query("SELECT id FROM df_project WHERE state->'policies'->0->>'mode'='auto' "+
        "AND jsonb_path_exists(state,'$.requirements[*].autonomy') UNION SELECT project_id FROM df_work_attention WHERE closed_at IS NULL")
      for(const row of rows){
        if(stopped)break
        await observe(db,row.id,sourceFile).catch(()=>api.log.warn('自主执行巡检未完成，保留原待办'))
      }
    }catch{api.log.warn('自主执行巡检稍后重查')}
    finally{if(!stopped){timer=setTimeout(()=>{pending=tick()},60000);timer.unref()}}
  }
  api.addHook('onListen',async()=>{pending=tick()})
  api.addHook('preClose',async()=>{stopped=true;clearTimeout(timer);await pending})
}
