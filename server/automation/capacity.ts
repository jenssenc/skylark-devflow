import type { Context } from '../core.ts'
import type { Connection, Database } from '../db.ts'
import {activeAgent} from './queue.ts'
import {currentRunnerSql} from './presence.ts'

// Keep only bounded timing samples for the current service process. No project
// content, actor IDs, command payloads or traces are retained in this cache.
type Timing={at:number,action:string,elapsed:number,readWithLock:number,observedWait?:number,nearExpiry?:boolean,refused?:boolean}
const tracked=['automation.next','automation.claim','automation.renew','automation.progress','automation.execute','automation.report']
export type QueueObservation={pool:Database,observedWait?:number,nearExpiry?:boolean}
export function observeQueue(pool:Database,type:string):QueueObservation|undefined{
  if(tracked.includes(type))return {pool}
}
// Sampling is optional. Never enqueue behind a busy pool or wait for a
// diagnostic query on the request path. Only inspect this transaction's PID
// while it is trying to read the project row, not the contents of any query.
export function watchProjectLock(conn:Connection,observation?:QueueObservation){
  const pid=(conn as Connection&{processID?:number}).processID
  if(!observation||!pid)return
  const {pool}=observation
  let done=false,busy=false
  const timer=setInterval(()=>{
    if(done||busy||pool.waitingCount||pool.idleCount<2)return
    busy=true
    void pool.query('SELECT extract(epoch FROM clock_timestamp()-min(waitstart))*1000 AS elapsed '+
      'FROM pg_locks WHERE pid=$1 AND NOT granted AND waitstart IS NOT NULL',[pid]).then(({rows})=>{
      const ms=Number(rows[0]?.elapsed)
      if(!done&&Number.isFinite(ms)&&ms>0)observation.observedWait=Math.max(observation.observedWait??0,ms)
    }).catch(()=>{}).finally(()=>{busy=false})
  },100)
  timer.unref()
  return ()=>{done=true;clearInterval(timer)}
}
export function renewalWindow(ctx:Context,id:string,arrival:number,observation?:QueueObservation){
  if(!observation||ctx.actor.kind!=='agent')return
  const run=ctx.data.runs.find(r=>r.id===id&&r.agentId===ctx.actor.id&&r.state==='运行中')
  if(!run)return
  const end=Date.parse(run.expiresAt),window=end-Date.parse(run.heartbeatAt??run.startedAt)
  observation.nearExpiry=window>0&&end-arrival<=window/3
}
const windows=new Map<string,Timing[]>()
const minutes=15,limit=512
const cutoff=()=>Date.now()-minutes*60000
export function sampleQueue(ctx:Context,type:string,started:number,readWithLock:number,observation?:QueueObservation,refused=false){
  if(ctx.actor.kind!=='agent'||!tracked.includes(type)||
    ctx.data.policies[0]?.mode!=='auto')return
  const data=windows.get(ctx.projectId)??[]
  data.push({at:Date.now(),action:type.slice(11),elapsed:performance.now()-started,readWithLock,
    observedWait:observation?.observedWait,nearExpiry:observation?.nearExpiry,refused})
  while(data.length>limit||data[0]?.at<cutoff())data.shift()
  windows.delete(ctx.projectId)
  if(windows.size>=128)windows.delete(windows.keys().next().value!)
  windows.set(ctx.projectId,data)
}
function latency(rows:Timing[],metric:'elapsed'|'readWithLock'|'observedWait'){
  const times=rows.map(row=>row[metric]).filter((t):t is number=>t!=null).sort((a,b)=>a-b)
  const p=(q:number)=>times.length?Math.round(times[Math.ceil(times.length*q)-1]*10)/10:null
  return {samples:times.length,p50Ms:p(.5),p95Ms:p(.95),p99Ms:p(.99)}
}
export async function queueHealth(conn:Connection,ctx:Context,revision:number){
  const data=(windows.get(ctx.projectId)??[]).filter(row=>row.at>=cutoff())
  // Count retained wakeups, not the difference between revision numbers.
  // Renewals advance a project but deliberately do not enqueue wakeups.
  const {rows:[storage]}=await conn.query(
    'SELECT pg_column_size(p.state) AS bytes,(SELECT count(*)::int FROM df_work_outbox WHERE project_id=p.id AND revision<=$2) AS retained,'+
    "(SELECT count(*)::int FROM df_event WHERE project_id=p.id AND revision<=$2 AND created_at>=now()-interval '15 minutes') AS writes,"+
    "(SELECT count(*)::int FROM df_work_delivery WHERE project_id=p.id AND state IN ('sending','retry')) AS pending "+
    'FROM df_project p WHERE p.id=$1',[ctx.projectId,revision])
  const {rows}=await conn.query(
    'SELECT w.principal_id,w.worker,w.last_seen,c.revision, '+
    '(SELECT count(*)::int FROM df_work_outbox o WHERE o.project_id=w.project_id AND o.revision>=w.receipt_floor '+
    'AND o.revision>coalesce(c.revision,0) AND o.revision<=$2) AS lag '+
    'FROM (SELECT project_id,principal_id,worker,receipt_floor,max(checked_at) AS last_seen '+currentRunnerSql+
    "AND checked_at>now()-interval '15 minutes' GROUP BY 1,2,3,4 ORDER BY last_seen DESC LIMIT 256) w "+
    'LEFT JOIN df_runner_cursor c ON (c.project_id,c.principal_id,c.worker)=(w.project_id,w.principal_id,w.worker) '+
    'AND c.revision>=w.receipt_floor ORDER BY lag DESC',[ctx.projectId,revision])
  return {minutes,limit,storage:{bytes:Number(storage.bytes),retained:Number(storage.retained),writes:Number(storage.writes),pending:Number(storage.pending)},
    requests:latency(data,'elapsed'),renewals:latency(data.filter(s=>s.action==='renew'),'elapsed'),lockRead:latency(data,'readWithLock'),
    lockWait:latency(data,'observedWait'),nearExpiry:latency(data.filter(s=>s.nearExpiry),'elapsed'),
    refusedRenewals:data.filter(s=>s.action==='renew'&&s.refused).length,
    backlog:rows.filter(x=>activeAgent(ctx,x.principal_id)).map(x=>({worker:x.worker as string,at:x.last_seen as string,
      cursor:x.revision==null?null:Number(x.revision),events:Number(x.lag)}))}
}
