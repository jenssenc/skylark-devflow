import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { type FastifyInstance } from 'fastify'
import { fail, type ProjectData } from '../core.ts'
import { projectContext, scope } from '../projects.ts'
import { transaction, type Database } from '../db.ts'
import { checkDecision } from '../decision-notices.ts'
import { decisionDue } from '../work/model.ts'
import { activeAgent, manager, policy, type Row } from './queue.ts'
import {attention,rolloutAttention} from './attention.ts'
import {publisher} from './rollout-state.ts'
import {loadRunnerStatus} from './runners.ts'
import {previewNotice} from './autonomy.ts'
import {refreshTargets} from './delivery-authority.ts'
import {restoreIdentities} from './operation-identity.ts'
import {applyPresence,presenceSql,type Presence} from './presence.ts'

const destination=z.strictObject({
  channel:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),project:z.uuid(),recipient:z.uuid(),topic:z.enum(['decision','ready','attention','preview','rollout']),
  url:z.url().refine(s=>{const u=new URL(s);return !u.username&&!u.password&&!u.search&&!u.hash&&u.protocol==='https:'}),
  keyEnv:z.string().regex(/^DEVFLOW_WEBHOOK_[A-Z0-9_]+$/),expiresAt:z.iso.datetime({offset:true}),
  details:z.boolean().default(false),maxAttempts:z.int().min(1).max(12).default(5),
})
type Destination=z.infer<typeof destination>
type Message={id:string,topic:'decision'|'escalation'|'ready'|'preview',revision:number,data:Row,covered?:string[]}
const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const envelope=(d:Destination,m:Message)=>({version:1,id:m.id,project:d.project,recipient:d.recipient,topic:m.topic,...m.data})
// Resolve against the configured Skylark application root (including any
// deployment prefix). The link reopens the original object without a token.
const requirementLink=(project:string,req:string)=>'?project='+encodeURIComponent(project)+'#detail/'+encodeURIComponent(req)

// The operator selects the exact recipient and HTTPS service outside the
// project. Text in a proposal, task or notification cannot select an address.
async function pending(db:Database,d:Destination,sourceFile?:string):Promise<Message[]>{
  if(Date.parse(d.expiresAt)<=Date.now())return []
  const {rows:[row]}=await db.query<{state:ProjectData,prefix:string,revision:string,head:string,presence?:Presence}>(
    'SELECT p.prefix,p.state,p.revision,'+(d.topic==='attention'?presenceSql+',':'')+
    '(SELECT max(revision) FROM df_work_outbox w WHERE w.project_id=p.id) AS head '+
    'FROM df_project p JOIN df_member m ON m.project_id=p.id AND m.active JOIN df_principal a ON a.id=m.principal_id '+
    'WHERE p.id=$1 AND m.principal_id=$2 AND a.disabled_at IS NULL',[d.project,d.recipient])
  const actor=row?.state.members.find(m=>m.id===d.recipient&&!m.disabled&&!m.example)
  if(!actor)return []
  const ctx=projectContext(d.project,row.prefix,row.state,actor),rules=policy(ctx)
  const key=[d.channel,d.project,d.recipient,d.topic]
  if(d.topic==='ready'){
    const grant=activeAgent(ctx,actor.id)
    if(!grant||rules.paused||rules.mode!=='auto'||!grant.capabilities.some((c:any)=>rules.capabilities.includes(c))||!row.head)return []
    const revision=Number(row.head)
    return [{id:hash([...key,revision]),topic:'ready',revision,data:{revision}}]
  }
  if(actor.kind!=='human')return []
  if(d.topic!=='decision')await restoreIdentities(db,d.project,row.revision,row.state)
  if(d.topic==='rollout'){
    // Separate opt-in and live release duty. A PM acknowledgement does not
    // stand in for notifying the on-call publisher of an outstanding effect.
    if(!publisher(actor))return []
    return rolloutAttention(ctx).map(({id,key:issue,step,at,reason,next,versionId})=>({
      id:hash([...key,issue]),topic:'escalation' as const,revision:Number(row.revision),
      data:{refs:[{req:id,step,at,href:versionId?'?project='+encodeURIComponent(d.project)+'#versions/'+encodeURIComponent(versionId):requirementLink(d.project,id),
        ...(d.details&&{reason,next})}]},
    }))
  }
  if(d.topic==='preview'){
    await refreshTargets(ctx,sourceFile)
    // Keep payloads stable across retries. Never forward a preview URL, code
    // or sign-off authority. Opening the requirement checks the current view.
    return row.state.requirements.flatMap(r=>{
      const notice=previewNotice(ctx,r)
      return notice?[{id:hash([...key,notice.id]),topic:'preview' as const,revision:Number(row.revision),
        data:{refs:[{req:r.id,at:notice.time,href:requirementLink(d.project,r.id)}]}}]:[]
    })
  }
  if(d.topic==='attention'){
    if(!manager(ctx))return []
    applyPresence(ctx.data,row.presence)
    await loadRunnerStatus(db,ctx)
    await refreshTargets(ctx,sourceFile)
    return attention(ctx).filter(i=>i.step!=='rollout'&&!i.acknowledgedAt).map(({id,workId,step,key:issue,revision,reason,next,at,recipient})=>({
      id:hash([...key,issue]),topic:'escalation' as const,revision:Number(row.revision),
      data:{refs:[{req:id,workId,revision,step,at,recipient,href:requirementLink(d.project,id),...(d.details&&{reason,next})}]},
    }))
  }
  // A partial answer must not notify the recipient about the remaining
  // decisions a second time. A deadline escalation is a separate delivery.
  const groups=new Map<string,{topic:'decision'|'escalation',group:string,entries:{item:Row,mark:string,revision:number}[]}>()
  const marks:string[]=[]
  for(const entry of row.state.decisions){
    if(entry.state!=='待决策')continue
    const req=row.state.requirements.find(r=>r.id===entry.req&&r.autonomy)
    if(!req||!decisionDue(ctx,req,entry))continue
    try {checkDecision(ctx,'decision.resolve',entry)}catch{continue}
    const group=hash([entry.title,[...entry.options].sort(),entry.supersedes||''])
    const topic=entry.dueAt&&Date.parse(entry.dueAt)<=Date.parse(ctx.now)?'escalation':'decision'
    const related=groups.get(topic+group)??{topic,group,entries:[]}
    // Keep the same decision revision for the receipt, payload and retry ID.
    // Pinning changes list order only. An answer must still reload the item.
    const change=entry.followups?.findLast((f:Row)=>!['置顶','取消置顶'].includes(f.action))
    const revision=change?.revision??(entry.followups?.length?1:entry.revision)
    const mark=hash([...key,topic,group,entry.id,revision])
    marks.push(mark)
    related.entries.push({item:entry,mark,revision});groups.set(topic+group,related)
  }
  if(!marks.length)return []
  const {rows}=await db.query<{covered:string[]}>(
    "SELECT covered FROM df_work_delivery WHERE project_id=$1 AND principal_id=$2 AND channel=$3 AND state='received' "+
    'AND cardinality(covered)>0 AND covered && $4::text[]',[d.project,d.recipient,d.channel,marks])
  const received=new Set(rows.flatMap(r=>r.covered))
  return [...groups.values()].flatMap(({topic,group,entries})=>{
    const unsent=entries.filter(e=>!received.has(e.mark))
    if(!unsent.length)return []
    const refs=unsent.map(({item:x,revision})=>({id:x.id,req:x.req,revision,dueAt:x.dueAt||null,
      tasks:x.tasks,scope:x.tasks?.length?'tasks':'requirement',href:requirementLink(d.project,x.req),
      ...(d.details&&{title:x.title,options:x.options})})).sort((a,b)=>a.id.localeCompare(b.id))
    return [{id:hash([...key,topic,group,refs.map(x=>[x.id,x.revision])]),topic,revision:Number(row.revision),data:{refs},
      covered:unsent.map(e=>e.mark)}]
  })
}

function retryAfter(value:string|null,expiresAt:string,backoff:number){
  const now=Date.now(),limit=Date.parse(expiresAt)
  const parsed=!value?NaN:/^\d+$/.test(value)?now+Number(value)*1000:Date.parse(value)
  return new Date(Math.min(limit,Math.max(now+backoff*1000,Number.isNaN(parsed)?0:parsed)))
}

async function pollDestination(db:Database,d:Destination,signal:AbortSignal,configFile:string,sourceFile?:string){
  const secret=process.env[d.keyEnv]
  if(signal.aborted)return
  const keys=[d.project,d.recipient,d.channel]
  const messages=await pending(db,d,sourceFile)
  // Channel names are unique in one registration file. A removed or changed
  // topic cannot keep an obsolete retry alive. Preserve in-flight responses.
  await db.query("UPDATE df_work_delivery SET state='cancelled',updated_at=now() WHERE project_id=$1 AND principal_id=$2 AND channel=$3 "+
    "AND (state='retry' OR state='sending' AND next_at<=now()) AND (NOT(delivery_id=ANY($4)) OR "+
    "topic IN ('decision','escalation') AND (payload_sha256 IS NULL OR payload_details AND NOT $5))",
    [...keys,messages.map(m=>m.id),d.details])
  if(!messages.length||!secret||Buffer.byteLength(secret)<32)return
  await db.query("UPDATE df_work_delivery SET state='failed',updated_at=now() WHERE project_id=$1 AND principal_id=$2 AND channel=$3 "+
    "AND state IN ('sending','retry') AND attempts>=$4 AND next_at<=now()",[...keys,d.maxAttempts])
  const limited=await db.query('SELECT 1 FROM df_work_delivery WHERE project_id=$1 AND principal_id=$2 AND channel=$3 AND retry_after>now() LIMIT 1',keys)
  if(limited.rowCount)return
  for(const m of messages){
    if(signal.aborted)return
    const ref=[...keys,m.id]
    const scoped=m.topic==='decision'||m.topic==='escalation'
    // Multiple service instances race for one time-bounded send. A lost HTTP
    // response is retried with the exact same delivery ID and payload.
    const {rows:[job]}=await db.query(
      "INSERT INTO df_work_delivery(project_id,principal_id,channel,delivery_id,topic,revision,state,attempts,next_at,registry,covered,payload_sha256,payload_details) "+
      "VALUES($1,$2,$3,$4,$5,$6,'sending',1,now()+interval '60 seconds',$8,$9,$10,$11) ON CONFLICT(project_id,principal_id,channel,delivery_id) "+
      "DO UPDATE SET state='sending',attempts=df_work_delivery.attempts+1,next_at=now()+interval '60 seconds',updated_at=now(), "+
      'registry=excluded.registry,covered=excluded.covered '+
      "WHERE df_work_delivery.state IN ('sending','retry') AND df_work_delivery.next_at<=now() AND df_work_delivery.attempts<$7 "+
      "RETURNING attempts,payload_sha256,payload_details",
      [...ref,m.topic,m.revision,d.maxAttempts,hash(configFile),m.covered??[],scoped?hash(envelope(d,m)):null,scoped?d.details:null])
    if(!job)continue
    let state=job.attempts>=d.maxAttempts?'failed':'retry'
    const delay=Math.min(1800,10*2**job.attempts)
    let until:Date|null=null
    try{
      // Retry only the original projection, rebuilt under current permissions.
      // Never widen a retry or resend a changed body with the same ID.
      const projection=scoped?{...d,details:d.details&&job.payload_details===true}:d
      const current=(await pending(db,projection,sourceFile)).find(item=>item.id===m.id)
      const payload=current&&envelope(d,current)
      const live=z.array(destination).max(64).parse(JSON.parse(await readFile(configFile,'utf8'))).filter(x=>x.channel===d.channel)
      if(!payload||scoped&&hash(payload)!==job.payload_sha256||
        signal.aborted||live.length!==1||hash(live[0])!==hash(d)||Date.parse(d.expiresAt)<=Date.now())state='cancelled'
      else {
        const body=JSON.stringify(payload)
        const time=String(Date.now()),signature=createHmac('sha256',secret).update(time+'.'+body).digest('hex')
        const res=await fetch(d.url,{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(7000)]),
          headers:{'content-type':'application/json','x-devflow-time':time,'x-devflow-signature':signature,'idempotency-key':m.id},body})
        await res.body?.cancel().catch(()=>undefined)
        if(res.ok)state='received'
        else if(res.status===429||res.status===503)until=retryAfter(res.headers.get('retry-after'),d.expiresAt,delay)
        else if(res.status<500&&![408,429].includes(res.status))state='failed'
      }
    }catch{ /* Transport uncertainty remains visible. Never synthesize a human response. */ }
    await db.query("UPDATE df_work_delivery SET state=$5,updated_at=now(),retry_after=$8,next_at=coalesce($8::timestamptz,now()+make_interval(secs=>$6)) "+
      "WHERE project_id=$1 AND principal_id=$2 AND channel=$3 AND delivery_id=$4 AND attempts=$7 AND state='sending'",
      [...ref,state,delay,job.attempts,until])
    if(until)break
  }
}

export function registerDelivery(api:FastifyInstance,db:Database,configFile?:string,sourceFile?:string){
  api.get('/api/projects/:id/automation/deliveries',req=>transaction(db,async conn=>{
    const {ctx}=await scope(conn,req,'access')
    if(ctx.actor.kind!=='human'||!manager(ctx))fail(403,'仅自动化管理者可核对投递状态','FORBIDDEN')
    return {items:(await conn.query("SELECT delivery_id AS id,channel,topic,state,revision,attempts,updated_at,CASE WHEN state='retry' THEN next_at END AS retry_at "+
      'FROM df_work_delivery WHERE project_id=$1 ORDER BY updated_at DESC LIMIT 100',[ctx.projectId])).rows}
  }))
  if(!configFile)return
  if(!isAbsolute(configFile))throw Error('投递配置须使用受控绝对路径')
  const stop=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined,work:Promise<void>|undefined
  async function tick(){
    try{
      // Re-read registration each cycle. Removing a channel stops future sends.
      const channels=z.array(destination).max(64).parse(JSON.parse(await readFile(configFile!,'utf8')))
      if(new Set(channels.map(c=>c.channel)).size!==channels.length)throw Error()
      // Reconcile only registrations owned by this file, even after restart.
      // An unreadable or incomplete configuration must not erase receipts.
      await db.query("UPDATE df_work_delivery d SET state='cancelled',updated_at=now() WHERE registry=$1 "+
        "AND (state='retry' OR state='sending' AND next_at<=now()) AND NOT EXISTS ("+
        'SELECT 1 FROM unnest($2::uuid[],$3::uuid[],$4::text[]) x(project,recipient,channel) '+
        'WHERE (d.project_id,d.principal_id,d.channel)=(x.project,x.recipient,x.channel))',
        [hash(configFile),channels.map(d=>d.project),channels.map(d=>d.recipient),channels.map(d=>d.channel)])
      for(const d of channels)if(!stop.signal.aborted)await pollDestination(db,d,stop.signal,configFile!,sourceFile).catch(()=>console.warn('工作通知处理失败，请核对投递记录'))
    }catch{console.warn('工作通知配置不可用，保留平台待办')}
    finally{if(!stop.signal.aborted)timer=setTimeout(()=>{work=tick()},30000)}
  }
  api.addHook('onListen',async()=>{work=tick()})
  api.addHook('preClose',async()=>{stop.abort();clearTimeout(timer);await work})
}
