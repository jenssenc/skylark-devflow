import {existsSync} from 'node:fs'
import type {FastifyInstance} from 'fastify'
import {fail,type Actor,type Context,type ProjectData} from './core.ts'
import type {Connection,Database} from './db.ts'

// 工时只通过此入口挂载。不安装模块时，核心应用不导入工时实现、不依赖工时表。
const entry=new URL('./wh/routes.ts',import.meta.url)
export async function recordWorkEstimate(conn:Connection,ctx:Context,type:string,payload:Record<string,unknown>){
  if(payload.workEstimate===undefined)return
  if(!hoursAvailable())fail(409,'工时模块已停用，请刷新后重试','WH_DISABLED')
  if(ctx.actor.kind!=='human'||!['requirement.claim','task.claim','task.plan'].includes(type))
    fail(403,'仅真人领取或调整本人工作时可提交估时','FORBIDDEN')
  const plugin=await import(entry.href)
  await plugin.recordWorkEstimate(conn,ctx,type,payload)
}
export interface RequirementExportHours {
  included:boolean
  taskScope:'all'|'self'|'none'
  byReq:Map<string,{estimateDays:number|null;actualDays:number;directDays:number;subtaskDays:number;bugDays:number}>
  byTask:Map<string,number>
}
export async function requirementExportHours(
  conn:Connection,
  projectId:string,
  actor:Actor,
  requirements:Array<{id:string;tasks?:Array<{id:string;direct?:boolean}>}>,
  data:ProjectData,
):Promise<RequirementExportHours>{
  const absentHours:RequirementExportHours={included:false,taskScope:'none',byReq:new Map(),byTask:new Map()}
  if(!hoursAvailable())return absentHours
  try{
    const plugin=await import(entry.href)
    return await plugin.loadRequirementExportHours(conn,projectId,actor,requirements,data)
  }catch{
    return absentHours
  }
}
export function hoursAvailable(){
  return !['0','false','off'].includes(process.env.DEVFLOW_WH?.toLowerCase()??'') &&
    existsSync(entry)&&existsSync(new URL('../src/wh/plan.ts',import.meta.url))
}
type Flags=NonNullable<Actor['workHours']>
interface Plugin {
  mount:(api:FastifyInstance,db:Database)=>void
  flags:(db:Database,projectId:string)=>Promise<Flags>
}
const absent:Flags={installed:false,enabled:false,planning:false,apply:false}
export function installHours(api:FastifyInstance,db:Database){
  let plugin:Plugin|undefined
  if(hoursAvailable())api.register(async app=>{
    const module:Plugin=await import(entry.href)
    module.mount(app,db)
    plugin=module
  })
  return async(projectId:string):Promise<Flags>=>{
    if(!plugin)return absent
    // 主页面不依赖可选模块的可用性。工时请求自身仍需核实访问权限与开关。
    try{return await plugin.flags(db,projectId)}catch{return absent}
  }
}
