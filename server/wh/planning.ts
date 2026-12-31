import {randomUUID} from 'node:crypto'
import type {FastifyReply, FastifyRequest} from 'fastify'
import {z} from 'zod'
import {fail,type Context} from '../core.ts'
import {transaction, type Database, type Connection} from '../db.ts'
import {digest} from '../identity.ts'
import {projectContext,store} from '../projects.ts'
import {operationId} from '../automation/contract.ts'
import {frozen,running} from '../automation/queue.ts'
import {permitsDuty} from '../../src/roles.ts'
import {
  axes, kinds, scopeNames, validDate, schedule, sheetsFor, planFilename, rangeName, personalAxis, workAxis, taskShare,
  type PlanData, type PlanFields, type PlanRequirement, type PlanResult, type PlanRow, type PlanSettings,
} from '../../src/wh/plan.ts'
import {
  stable,humanSession,loadAuthorizedProjects,lockMemberProject,previousWhOp,bumpProjectRevision,loadRuleMap,
  permsOf,type AuthorizedProject,
} from './index.ts'
import {settingsFor} from './config.ts'
import {currentShares,estimateDays,isoToLocalDate,round2,todayInTimezone} from './model.ts'
import {buildWorkbook} from './xlsx.ts'

const reader = {projectId:z.uuid(),expectedActorId:z.uuid().optional()}
const readSchema = z.strictObject(reader)
const writer = {...reader,operationId}
const revision = z.number().int().positive()
const unit = z.number().nonnegative().max(1095).refine(n=>Math.round(n*100)/100===n,'按人天填写，最多保留两位小数')
const goal = unit.positive()
const date = z.string().refine(validDate,'日期无效')
const optionalDate = z.union([z.literal(''),date])
const text = (max:number)=>z.string().trim().max(max).regex(/^[^\x00-\x1f]*$/)
const fields = z.strictObject({
  kind:z.enum(kinds), title:text(260), req:text(64), personId:z.uuid(),
  anchor:date, until:optionalDate, manual:z.boolean(), parallel:z.boolean(),
})
const configuration = z.strictObject({
  enabled:z.boolean(),planning:z.boolean(),apply:z.boolean(),revision:z.number().int().nonnegative(),
  target:goal,targets:z.record(z.string().regex(/^20\d{2}-(0[1-9]|1[012])$/),goal),calendar:z.record(date,z.boolean()),
})
const item = {...writer,id:z.uuid()}
const edit = {...item,revision}
const command = z.discriminatedUnion('action',[
  z.strictObject({...item,action:z.literal('create'),...fields.shape,entries:z.array(unit.nullable()).length(axes.length)}),
  z.strictObject({...edit,action:z.literal('patch'),patch:fields.partial()}),
  z.strictObject({...item,action:z.literal('cell'),axis:z.number().int().min(0).max(axes.length-1),before:unit.nullable(),personDays:unit.nullable()}),
  z.strictObject({...writer,action:z.literal('estimate'),req:text(64).min(1),entries:z.array(unit.nullable()).length(axes.length),before:z.array(unit.nullable()).length(axes.length).optional()}),
  z.strictObject({...edit,action:z.literal('remove')}),
  z.strictObject({...edit,action:z.enum(['apply','undo']),reqRevision:revision,before:optionalDate,after:optionalDate}),
  z.strictObject({...writer,action:z.literal('settings'),settings:configuration}),
])
const exportRequest = z.strictObject({...reader,revision:z.number().int().nonnegative(),expand:z.boolean(),query:z.strictObject({
  year:z.number().int().min(2000).max(2099),month:z.number().int().min(1).max(12),scope:z.enum(scopeNames),
  kind:z.union([z.enum(kinds),z.literal('')]),personId:z.union([z.uuid(),z.literal('')]),query:z.string().max(256),
})})
type Request = z.infer<typeof command>
type EstimateRequest = Extract<Request,{action:'estimate'}>
type ItemRequest = Exclude<Request,{action:'settings'}|EstimateRequest>
type Applied = {actorId:string;req:string;revision:number;reqRevision:number;before:string;after:string;configRevision:number}
interface Stored {
  id:string; creator_id:string; revision:number; fields:PlanFields & {followTestDate?:boolean}; contributions:PlanRow['entries']; applied:Applied|null
}
const conflict=(message='排期已在其他位置修改，请核对最新内容。'):never=>fail(409,message,'REVISION_CONFLICT')
function requirePlanning(settings:PlanSettings){
  if(!settings.enabled||!settings.planning)fail(403,settings.enabled?'估时与预排已关闭':'本项目的工时已关闭','WH_DISABLED')
}
const membersOf = (project:AuthorizedProject)=>project.data.members
  .filter(m=>m.kind==='human'&&!m.disabled&&!m.example).map(({id,name})=>({id,name}))

function requirementsOf(project:AuthorizedProject,settings:PlanSettings):PlanRequirement[]{
  const {data,actor,perms}=project
  const manager=permitsDuty(actor,'plan','pm')
  const versions = new Map(data.versions.map(v=>[v.name,v]))
  const runs = new Map(data.runs.filter(r=>r.kind==='requirement').map(r=>[r.workId,r]))
  return data.requirements.map(r=>{
    const v=versions.get(r.version),run=runs.get(r.id)
    const held=run && (run.state===running||frozen.includes(run.state)||
      run.state==='已接管'&&run.action==='verify'&&run.takenBy!==actor.name)
    const canApply=settings.apply && perms.log && (manager||r.owner===actor.name) && !held &&
      r.state==='已排期' && !r.testSubmittedAt && !['待测试','已验收','已上线'].includes(r.stage) &&
      ['进行中','待发布'].includes(v?.state)
    return {id:r.id,title:r.title,revision:r.revision,stage:r.stage||r.state,release:isoToLocalDate(v?.date),canApply,
      owner:r.owner||'',submitted:!!r.testSubmittedAt,
      expectedTestDate:settings.apply?r.expectedTestDate??'':''}
  })
}
function asRow(project:AuthorizedProject,item:Stored,people:Map<string,string>,names:Map<string,string>,active=currentShares(project.data)):PlanRow {
  const {actor,perms}=project,owner=item.creator_id===actor.id||perms.admin
  const linked=item.fields.followTestDate?project.data.requirements.find(row=>row.id===item.fields.req):undefined
  const personId=linked?.claimedAt?[...people].find(([,name])=>name===linked.owner)?.[0]??item.fields.personId:item.fields.personId
  return {...item.fields,personId,targetDate:project.linkDates===false?undefined:linked?.expectedTestDate,id:item.id,creatorId:item.creator_id,revision:item.revision,
    title:names.get(item.fields.req)??item.fields.title,person:people.get(personId)??'已离开项目',
    entries:active(item.contributions),history:[],canEdit:perms.log&&(owner||personId===actor.id),canRemove:perms.log&&owner}
}
// A contributor only sees their own numbers and the combined contribution of everyone else.
function visibleRow(row:PlanRow,project:AuthorizedProject):PlanRow {
  if(project.perms.summary)return row
  const actor=project.actor.id
  const entries=row.entries.map(values=>{
    const visible:Record<string,number>={}
    const mine=(key:string)=>key===actor||key.startsWith('task:')&&key.endsWith(':'+actor)
    for(const [key,value] of Object.entries(values))if(mine(key))visible[key]=value
    const rest=Object.entries(values).filter(([id])=>!mine(id))
    if(rest.length)visible.others=rest.reduce((sum,[,n])=>sum+Math.round(n*100),0)/100
    return visible
  })
  return {...row,entries}
}
async function planRows(conn:Connection,project:AuthorizedProject,people:Map<string,string>,names:Map<string,string>,id?:string){
  const {rows}=await conn.query<Stored>(
    `SELECT id,creator_id,fields,contributions,revision,applied FROM df_wh_plan
      WHERE project_id=$1 AND removed_at IS NULL AND ($2::uuid IS NULL OR id=$2)
      ORDER BY created_at DESC,id`,[project.id,id??null])
  const active=currentShares(project.data)
  const items = new Map(rows.map(item=>[item.id,visibleRow(asRow(project,item,people,names,active),project)]))
  if(items.size){
    const history=await conn.query(
      `SELECT h.plan_id,h.revision,h.writer,h.description,h.created_at FROM df_wh_plan_change h
        JOIN df_wh_plan p ON p.project_id=h.project_id AND p.id=h.plan_id AND p.removed_at IS NULL
        WHERE h.project_id=$1 AND ($2::uuid IS NULL OR h.plan_id=$2) AND ($3::boolean OR h.actor_id=$4)
        ORDER BY h.revision DESC`,[project.id,id??null,project.perms.summary,project.actor.id])
    for(const h of history.rows)items.get(h.plan_id)?.history.push({writer:h.writer,description:h.description,revision:h.revision,time:h.created_at.toISOString()})
  }
  return [...items.values()]
}
async function loadPlan(db:Database,req:FastifyRequest,input:z.infer<typeof readSchema>,exportRevision?:number):Promise<PlanData>{
  return transaction(db,async conn=>{
    await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const access=await humanSession(conn,req)
    if(input.expectedActorId&&input.expectedActorId!==access.id)fail(403,'登录账号已变更，请刷新后再操作','ACCOUNT_CHANGED')
    const project=(await loadAuthorizedProjects(conn,access,input.projectId,db,true)).find(p=>p.id===input.projectId)
    if(!project)fail(404,'项目不可用','NOT_FOUND')
    const settings=await settingsFor(conn,project.id)
    const {log,admin,summary,export:download}=project.perms
    const permissions={log,admin,summary,export:summary&&download}
    if(!admin&&!log&&!summary)fail(403,'当前角色无权查看工时排期','ROLE_PERMISSION')
    if(!admin||exportRevision!==undefined)requirePlanning(settings)
    if(exportRevision!==undefined){
      if(!permissions.export)fail(403,'当前角色无权导出排期表','ROLE_PERMISSION')
      if(project.revision!==exportRevision)conflict('排期已更新，请核对最新预览后再下载。')
    }
    const rules=await loadRuleMap(conn,[project.id])
    const rule=rules.get(project.id)!
    const base={settings,permissions,projectName:project.name,today:todayInTimezone(rule.timezone),revision:project.revision}
    if(!settings.enabled||!settings.planning||(!log&&!summary))return {...base,rows:[],members:[],requirements:[]}
    project.linkDates=settings.apply
    const members=membersOf(project),requirements=requirementsOf(project,settings)
    const {rows:estRows}=await conn.query(
      'SELECT req_id,minutes,centidays,updated_at FROM df_work_hour_estimate WHERE project_id=$1',[project.id])
    const estByReq=new Map<string,number>()
    for(const r of estRows){
      const days=estimateDays({projectId:project.id,minutes:Number(r.minutes),centidays:r.centidays,
        updatedAt:r.updated_at?new Date(r.updated_at).toISOString():''},rules,new Map())
      estByReq.set(r.req_id,round2(days))
    }
    for(const item of requirements)if(estByReq.has(item.id))item.estimateDays=estByReq.get(item.id)
    const rows=await planRows(conn,project,new Map(members.map(m=>[m.id,m.name])),new Map(requirements.map(r=>[r.id,r.title])))
    return {...base,members,requirements,rows}
  })
}
export function getWhPlan(db:Database,req:FastifyRequest){
  return loadPlan(db,req,readSchema.parse(req.query))
}

async function saveSettings(conn:Connection,project:AuthorizedProject,current:PlanSettings,next:PlanSettings){
  if(current.revision!==next.revision)conflict('工作日历或开关已更新，请重新核对。')
  if(JSON.stringify(stable(current.calendar))!==JSON.stringify(stable(next.calendar))){
    const {rows}=await conn.query<Stored>('SELECT * FROM df_wh_plan WHERE project_id=$1 AND removed_at IS NULL',[project.id])
    for(const row of rows){
      const plan=schedule(asRow(project,row,new Map(),new Map()),next.calendar)
      if(plan.err)fail(409,`「${plan.row.title}」${plan.err}`,'INVALID_CALENDAR')
    }
  }
  const revision=current.revision+1
  await conn.query(
    `INSERT INTO df_wh_config (project_id,enabled,planning,apply,target,targets,calendar,revision,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (project_id) DO UPDATE SET enabled=EXCLUDED.enabled,planning=EXCLUDED.planning,
        apply=EXCLUDED.apply,target=EXCLUDED.target,targets=EXCLUDED.targets,calendar=EXCLUDED.calendar,
        revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [project.id,next.enabled,next.planning,next.apply,Math.round(next.target*100),next.targets,next.calendar,revision,project.actor.id])
  return {...next,revision}
}

async function applyDate(conn:Connection,project:AuthorizedProject,settings:PlanSettings,row:PlanRow,
    applied:Applied|null,input:Extract<ItemRequest,{action:'apply'|'undo'}>){
  const req=requirementsOf(project,settings).find(r=>r.id===row.req)
  if(!req||!req.canApply)fail(403,'当前需求或成员不能变更预计提测日','ROLE_PERMISSION')
  const {before,after,reqRevision,revision}=input
  if(req.revision!==reqRevision || req.expectedTestDate!==before || before===after)conflict('需求已更新，请核对最新的预计提测日。')
  if(input.action==='apply'){
    const plan=schedule(row,settings.calendar)
    if(plan.err||!plan.total||!after||plan.end!==after)conflict('请核对当前排期的结束日。')
  }else if(!applied||applied.actorId!==project.actor.id||applied.req!==req.id||applied.revision!==revision||
    applied.reqRevision!==reqRevision||applied.after!==before||applied.before!==after||applied.configRevision!==settings.revision){
    conflict('无法撤销，请先核对原排期与提测日期。')
  }
  // Use the same domain command, checks, notifications and transaction as manual date edits.
  const ctx=projectContext(project.id,project.prefix,project.data,project.actor)
  const changed=ctx.dispatch('requirement.testDate',{id:req.id,revision:reqRevision,expectedTestDate:after})
  const result={id:row.id,reqRevision:changed.revision as number}
  const receipt:Applied|null=input.action==='apply'?{actorId:project.actor.id,req:req.id,revision,reqRevision:result.reqRevision,
    before,after,configRevision:settings.revision}:null
  await conn.query('UPDATE df_wh_plan SET applied=$3 WHERE project_id=$1 AND id=$2',[project.id,row.id,receipt])
  return {result,revision:await store(conn,ctx,'requirement.testDate',req.id)}
}
const label:Record<keyof PlanFields,string>={
  title:'事项名称',kind:'类型',req:'关联需求',personId:'负责人',anchor:'开始日期',until:'结束日期',manual:'手动指定',parallel:'各岗位并行',
}
const toFields=(row:Stored['fields'])=>({...(row.followTestDate?{followTestDate:true}:{}),kind:row.kind,title:row.title,personId:row.personId,req:row.req,
  anchor:row.anchor,until:row.manual?row.until:'',manual:row.manual,parallel:row.parallel})
function changes(before:PlanFields,after:PlanFields,people:Map<string,string>){
  const show=(field:keyof PlanFields,row:PlanFields)=>{
    const value=row[field]
    if(typeof value==='boolean')return value?'开':'关'
    if(field==='personId')return people.get(value)??'原成员'
    return value||'未设置'
  }
  return (Object.keys(label) as (keyof PlanFields)[]).filter(k=>before[k]!==after[k])
    .map(k=>label[k]+' '+show(k,before)+' → '+show(k,after)).join('，')
}
async function saveItem(conn:Connection,project:AuthorizedProject,settings:PlanSettings,input:ItemRequest):
  Promise<{result:PlanResult;revision?:number}>{
  const {actor}=project, {id}=input
  const people=new Map(membersOf(project).map(m=>[m.id,m.name]))
  const names=new Map<string,string>(project.data.requirements.map(r=>[r.id,r.title]))
  const {rows:[stored]}=await conn.query<Stored>(
    'SELECT * FROM df_wh_plan WHERE project_id=$1 AND id=$2 AND removed_at IS NULL',[project.id,id])
  let row:PlanRow,description:string
  if(input.action==='create'){
    if(stored)conflict('该事项已存在，请刷新。')
    row=asRow(project,{id,creator_id:actor.id,revision:1,fields:toFields(input),applied:null,
      contributions:input.entries.map(n=>n===null?{}:{[actor.id]:n})},people,names)
    description='新增'+row.kind+' · '+row.title
  }else{
    if(!stored)fail(404,'该事项已移除或不在当前项目','NOT_FOUND')
    row=asRow(project,stored,people,names)
    if(input.action==='cell'){
      // Compare only this user's original cell value. A teammate's concurrent edit must survive.
      const contributors=row.entries[input.axis]
      const previous=contributors[actor.id]??null
      if(previous!==input.before)conflict('你已在其他窗口修改了这个工时。')
      if(input.personDays===null)delete contributors[actor.id]
      else contributors[actor.id]=input.personDays
      const amount=(value:number|null)=>value===null?'未填':value+' 人天'
      description=axes[input.axis]+' '+amount(previous)+' → '+amount(input.personDays)
    }else{
      if(row.revision!==input.revision)conflict()
      if(input.action==='patch'){
        if(!row.canEdit)fail(403,'仅创建人、负责人或工时管理员可调整该事项','ROLE_PERMISSION')
        if(input.patch.req!==undefined&&input.patch.req!==row.req&&row.entries.some(values=>Object.keys(values).some(key=>key.startsWith('task:'))))
          conflict('已有子任务估时，不能更换所属需求。')
        const prev=toFields(row)
        if(['anchor','until','manual','req','personId'].some(field=>field in input.patch)){
          delete row.followTestDate
          delete row.targetDate
        }
        Object.assign(row,input.patch)
        row.title=names.get(row.req)??row.title
        description=changes(prev,toFields(row),people)
        if(!description)fail(400,'事项没有变化','NO_CHANGE')
      }else if(input.action==='remove'){
        if(!row.canRemove)fail(403,'仅创建人或工时管理员可移除预排','ROLE_PERMISSION')
        description='移除预排'
      }else return applyDate(conn,project,settings,row,stored.applied,input)
    }
    row.revision++
  }
  if(input.action!=='remove'){
    if(row.req&&(row.kind!=='需求'||!names.has(row.req)))fail(400,'请关联当前项目的需求','INVALID_REQUIREMENT')
    if(!row.title.trim())fail(400,'请填写事项名称或关联需求','INVALID_TITLE')
    if(!people.has(row.personId)&&stored?.fields.personId!==row.personId)fail(400,'请指定项目中的有效成员','INVALID_MEMBER')
    const {err}=schedule(row,settings.calendar)
    if(err)fail(400,err,'INVALID_SCHEDULE')
  }
  try{
    const fields=toFields(row)
    const contributions=JSON.stringify(row.entries)
    if(input.action==='create')await conn.query(
      `INSERT INTO df_wh_plan (project_id,id,creator_id,fields,contributions,revision)
        VALUES ($1,$2,$3,$4,$5,1)`,[project.id,id,actor.id,fields,contributions])
    else await conn.query(
      `UPDATE df_wh_plan SET fields=$3,contributions=$4,revision=$5,applied=NULL,
        removed_at=CASE WHEN $6 THEN clock_timestamp() ELSE NULL END WHERE project_id=$1 AND id=$2`,
      [project.id,id,fields,contributions,row.revision,input.action==='remove'])
  }catch(error){
    if((error as {code?:string}).code==='23505')conflict('该需求已有预排，请修改原有事项。')
    throw error
  }
  const {operationId:op,expectedActorId,projectId,...change}=input
  await conn.query(
    `INSERT INTO df_wh_plan_change (project_id,plan_id,revision,actor_id,writer,description,changes)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,[project.id,id,row.revision,actor.id,actor.name,description,change])
  const result:PlanResult={id}
  if(input.action!=='remove')result.row=(await planRows(conn,project,people,names,id))[0]
  return {result}
}

async function saveEstimate(conn:Connection,project:AuthorizedProject,settings:PlanSettings,input:EstimateRequest,taskId?:string):
  Promise<{result:PlanResult;revision?:number}>{
  const {actor}=project
  const key=taskId?taskShare(taskId,actor.id):actor.id
  const reqObj=project.data.requirements.find(r=>r.id===input.req)
  if(!reqObj)fail(404,'未在当前项目找到该需求','NOT_FOUND')
  const members=membersOf(project)
  const people=new Map(members.map(m=>[m.id,m.name]))
  const names=new Map<string,string>(project.data.requirements.map(r=>[r.id,r.title]))
  const {rows:[stored]}=await conn.query<Stored>(
    `SELECT * FROM df_wh_plan WHERE project_id=$1 AND removed_at IS NULL AND fields->>'req'=$2`,
    [project.id,reqObj.id])
  const amount=(value:number|null)=>value===null?'未填':value+' 人天'
  if(stored){
    const row=asRow(project,stored,people,names)
    const diffs:string[]=[]
    for(let i=0;i<axes.length;i++){
      const contributors=row.entries[i]
      const previous=contributors[key]??null
      if(input.before&&previous!==input.before[i])conflict('你已在其他窗口修改了该需求的预估工时，请刷新核对。')
      const next=input.entries[i]
      if(previous===next)continue
      if(next===null)delete contributors[key]
      else contributors[key]=next
      diffs.push(`${axes[i]} ${amount(previous)} → ${amount(next)}`)
    }
    if(taskId)for(const values of row.entries)for(const old of Object.keys(values)){
      if(old.startsWith('task:'+taskId+':')&&old!==key){
        delete values[old]
        diffs.push('更新子任务负责人估时')
      }
    }
    if(!diffs.length)return {result:{id:row.id,row:(await planRows(conn,project,people,names,row.id))[0]}}
    const {err}=schedule(row,settings.calendar)
    if(err)fail(400,err,'INVALID_SCHEDULE')
    row.revision++
    await conn.query(
      `UPDATE df_wh_plan SET fields=$3,contributions=$4,revision=$5,applied=NULL WHERE project_id=$1 AND id=$2`,
      [project.id,row.id,toFields(row),JSON.stringify(row.entries),row.revision])
    const {operationId:op,expectedActorId,projectId,...change}=input
    await conn.query(
      `INSERT INTO df_wh_plan_change (project_id,plan_id,revision,actor_id,writer,description,changes)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [project.id,row.id,row.revision,actor.id,actor.name,(taskId?taskId+' · ':'')+'预估工时 · '+diffs.join('，'),change])
    return {result:{id:row.id,row:(await planRows(conn,project,people,names,row.id))[0]}}
  }
  if(input.before?.some(value=>value!==null))conflict()
  if(input.entries.every(v=>v===null))return {result:{}}
  const rule=(await loadRuleMap(conn,[project.id])).get(project.id)!
  const anchor=todayInTimezone(rule.timezone)
  const personId=members.find(m=>m.name===reqObj.owner)?.id??actor.id
  const id=randomUUID()
  const rowFields:Stored['fields']={kind:'需求',title:reqObj.title,req:reqObj.id,personId,anchor,until:'',manual:false,parallel:false,followTestDate:true}
  const contributions=input.entries.map(n=>n===null?{}:{[key]:n})
  const row=asRow(project,{id,creator_id:actor.id,revision:1,fields:rowFields,applied:null,contributions},people,names)
  const {err}=schedule(row,settings.calendar)
  if(err)fail(400,err,'INVALID_SCHEDULE')
  const parts=axes.map((axis,i)=>input.entries[i]===null?'':`${axis} ${input.entries[i]} 人天`).filter(Boolean)
  try{
    await conn.query(
      `INSERT INTO df_wh_plan (project_id,id,creator_id,fields,contributions,revision) VALUES ($1,$2,$3,$4,$5,1)`,
      [project.id,id,actor.id,rowFields,JSON.stringify(contributions)])
  }catch(error){
    if((error as {code?:string}).code==='23505')conflict('该需求已有预排，请刷新核对。')
    throw error
  }
  const {operationId:op,expectedActorId,projectId,...change}=input
  await conn.query(
    `INSERT INTO df_wh_plan_change (project_id,plan_id,revision,actor_id,writer,description,changes)
      VALUES ($1,$2,1,$3,$4,$5,$6)`,
    [project.id,id,actor.id,actor.name,(taskId?taskId+' · ':'')+'预估工时 · '+parts.join('，'),change])
  return {result:{id,row:(await planRows(conn,project,people,names,id))[0]}}
}

export async function recordWorkEstimate(conn:Connection,ctx:Context,type:string,payload:Record<string,unknown>){
  const {actor,projectId,data}=ctx
  const perms=permsOf(actor)
  if(!perms.log)fail(403,'无权填写项目排期','ROLE_PERMISSION')
  const settings=await settingsFor(conn,projectId)
  requirePlanning(settings)
  const input=z.strictObject({personDays:unit.nullable(),before:z.array(unit.nullable()).length(axes.length)}).parse(payload.workEstimate)
  const isTask=type.startsWith('task.')
  const row=data.requirements.find(item=>isTask?item.tasks.some((task:{id:string})=>task.id===payload.id):item.id===payload.id)
  const task=isTask?row?.tasks.find((item:{id:string})=>item.id===payload.id):undefined
  if(!row||(isTask?(!task||task.direct||task.owner!==actor.name):row.owner!==actor.name))fail(403,'请核对本人领取的事项','FORBIDDEN')
  const axis=personalAxis(input.before.map(value=>value===null?{}:{[actor.id]:value}),actor.id,workAxis(actor,task?[task.end]:row.ends))
  const entries=input.before.slice()
  entries[axis]=input.personDays
  const project={actor,perms,id:projectId,data,prefix:ctx.prefix,name:'',revision:0,linkDates:settings.apply}
  await saveEstimate(conn,project,settings,{action:'estimate',req:row.id,projectId,operationId:randomUUID(),entries,before:input.before},task?.id)
}

export async function mutateWhPlan(db:Database,req:FastifyRequest){
  const input=command.parse(req.body)
  const name='wh.plan.'+input.action
  const fingerprint=digest(JSON.stringify([name,stable(input)]))
  return transaction(db,async conn=>{
    const {project:locked,access}=await lockMemberProject(conn,req,input.projectId,input.expectedActorId,true)
    const project:AuthorizedProject=locked
    const current=await settingsFor(conn,project.id)
    project.linkDates=current.apply
    if(input.action==='settings'){
      if(!project.perms.admin)fail(403,'无权设置工时开关与日历','ROLE_PERMISSION')
    }else{
      requirePlanning(current)
      if(!project.perms.log)fail(403,'无权填写项目排期','ROLE_PERMISSION')
      if((input.action==='apply'||input.action==='undo')&&!current.apply)fail(403,'提测日期联动已关闭','WH_DISABLED')
    }
    const saved=await previousWhOp(conn,project.id,access.id,input.operationId,fingerprint)
    if(saved)return saved
    const change:{result:PlanResult;revision?:number}=input.action==='settings'?
      {result:{settings:await saveSettings(conn,project,current,input.settings)}}:
      input.action==='estimate'?
      await saveEstimate(conn,project,current,input):
      await saveItem(conn,project,current,input)
    const {result}=change
    const revision=change.revision??await bumpProjectRevision(conn,project.id,access.id,name,result.id??project.id)
    // Persist the acknowledgement, never a snapshot of other people's contributions or the calendar.
    const receipt:PlanResult={id:result.id,reqRevision:result.reqRevision}
    await conn.query(
      `INSERT INTO df_work_hour_op(project_id,principal_id,operation_id,fingerprint,command,project_revision,result)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,[project.id,access.id,input.operationId,fingerprint,name,revision,receipt])
    return {result,revision}
  })
}

export async function exportWhPlan(db:Database,req:FastifyRequest,reply:FastifyReply){
  const input=exportRequest.parse(req.body)
  const data=await loadPlan(db,req,input,input.revision)
  const sheets=sheetsFor(data,input.query,input.expand)
  const {query}=input
  const owner=query.personId && (data.members.find(m=>m.id===query.personId)?.name??'原负责人')
  const scope=[query.kind,owner,query.query.trim()].filter(Boolean).join(' · ')||'全部事项'
  const subtitle=[data.projectName,rangeName(query),scope,'单位为人天'].join('　/　')
  const widths:Record<string,number>={'事项名称':45,'开始日期':16,'结束日期':16,'预计提测日':17,'负责人':17,'月份':21,'编号':14,'总人天':12,'达标':20}
  const buffer=buildWorkbook(sheets.map(({name,headers,rows,footer})=>({
    name,subtitle,headers,rows,footerRow:footer,autoFilter:true,freezeHeader:true,
    dateHeaders:['开始日期','结束日期','预计提测日'],
    columns:headers.map(h=>widths[h]??13),
  })))
  const filename=encodeURIComponent(planFilename(data.projectName,input.query))
  return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition',`attachment; filename="schedule.xlsx"; filename*=UTF-8''${filename}`)
    .header('Cache-Control','private, no-store').send(buffer)
}
