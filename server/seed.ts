import {readFile} from 'node:fs/promises'
import {transaction,type Database} from './db.ts'
import {createProject,hashPassword,secret,username,password,display} from './identity.ts'
import {uid,emptyData,type Actor} from './core.ts'
import {sourceFingerprint} from './extra/proposals.ts'

async function sample(){
  const data=emptyData()
  const source=JSON.parse(await readFile(new URL('./sample.json',import.meta.url),'utf8'))
  const now=new Date().toISOString()
  data.nextNumber=401
  const people=source.members.slice(1).map((name:string,i:number)=>({name,role:['dev','release','pm','qa'][i],id:uid(),kind:'human',example:true}))
  const helpers=source.agents.map((name:string)=>({name,id:uid(),role:'agent',kind:'agent',example:true}))
  data.members=[...people,...helpers]
  data.versions=source.versions.map((v:any,i:number)=>({...v,id:uid(),revision:1,noteRevision:1,confirmations:[],signers:[],date:v.date.replaceAll('/','-').replace(/\s+/,'T')+':00+08:00',note:i?'已完成上一版本的验证和发布。':source.note,updated:now}))
  data.requirements=[...source.requirements,...source.pool].map((r:any)=>{
    const comments=Array.from({length:r.unread},(_,i)=>({id:uid(),by:!i&&r.discussion?source.agents[0]:source.members[1+i],body:!i&&r.discussion?r.discussion:i?'已补充验收场景，请核对。':'请核对「'+r.title+'」的验收范围。',time:now}))
    const tasks=r.tasks.map((t:any)=>({...t,desc:t.title,revision:1,updated:now,rounds:[],dependsOn:[],criteria:[]}))
    const logs=[{by:r.author,action:'创建需求 · '+r.id,time:now}]
    if(r.version)logs.push({by:r.author,action:'将需求排入 '+r.version,time:now},
      {by:r.owner||source.members[0],action:'更新需求状态为「'+source.stages[r.stage]+'」',time:now})
    return {...r,unread:undefined,discussion:undefined,tasks,comments,reads:{},revision:1,scopeRevision:1,stage:source.stages[r.stage],version:r.version||'',updated:now,state:r.version?'已排期':r.state,logs,criteria:r.criteria??[]}
  })
  data.bugs=source.bugs.map((b:any)=>({...b,task:b.task??'',updated:now,revision:1,...(b.id==='BUG-03'?{fix:'对导出列应用可见性过滤',code:'e84a93c',build:'example-1.7.0',round:1,rounds:[{round:1,fix:'对导出列应用可见性过滤',code:'e84a93c',build:'example-1.7.0',evidence:'演示数据，待独立复测',by:b.owner,time:now}]}:{rounds:[]})}))
  // The design supplies local month/day and time in the year of its active version.
  const year=source.versions[0].date.slice(0,4)
  data.proposals=source.ideas.map((p:any)=>{
    const time=new Date(year+'-'+p.time.replace(' ','T')+':00+08:00').toISOString()
    return {...p,impact:source.levels[p.impact]??'',cost:source.costs[p.cost]??'',priority:source.priorities[p.priority],source:source.sources[p.from],state:source.ideaStates[p.state],revision:1,period:String(p.period),time,updated:time}
  })
  data.files=Array.from(new Set(data.proposals.map(p=>p.period))).map(period=>{
    const rows=data.proposals.filter(p=>p.period===period)
    const items=rows.map(({id,title,desc,source,impact,cost,priority,tag})=>({externalId:id,title,desc,source,
      ...(impact?{impact}:{}),...(cost?{cost}:{}),priority,tag}))
    const ids=rows.map(p=>p.id)
    const id=uid()
    for(const row of rows){row.file=id;row.externalId=row.id}
    const content=JSON.stringify({period,items},null,2)
    return {id,revision:1,name:'项目建议 · 第 '+period+' 期.json',author:'宋知夏',period,time:rows[0].time,
      count:items.length,ids,itemIds:ids,items,content,fingerprint:sourceFingerprint(period,items,content)}
  })
  data.skills=source.skills.map((s:any)=>({...s,id:uid(),scope:s.scope==='全局'?'全局':'项目',permissions:['读取本项目需求、任务和公开说明'],revision:1,updated:now}))
  return data
}
export async function initialize(db:Database,localDemo:boolean){
  await transaction(db,async conn=>{
    await conn.query('SELECT pg_advisory_xact_lock(714091121)')
    if((await conn.query('SELECT 1 FROM df_principal LIMIT 1')).rowCount)return
    const login=localDemo?'demo':username.parse(process.env.DEVFLOW_ADMIN_USER)
    const name=localDemo?'林悦':display.parse(process.env.DEVFLOW_ADMIN_NAME??'管理员')
    const key=localDemo?secret():password.parse(process.env.DEVFLOW_ADMIN_PASSWORD)
    const actor:Actor={id:uid(),kind:'human',role:'admin',name}
    await conn.query('INSERT INTO df_principal (id,name,kind,username,password_hash,local_demo,platform_admin) VALUES($1,$2,$3,$4,$5,$6,true)',[actor.id,name,actor.kind,login,await hashPassword(key),localDemo])
    await conn.query('UPDATE df_skill_registry SET publisher_id=$1 WHERE publisher_id IS NULL',[actor.id])
    await createProject(conn,actor,'协作空间','PM',localDemo?await sample():emptyData())
    if(localDemo)await createProject(conn,actor,'新项目','NEW')
  })
}
