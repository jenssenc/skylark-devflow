import type {Connection,Database} from '../db.ts'
import {fail} from '../core.ts'
import {defaultSettings,type PlanSettings} from '../../src/wh/plan.ts'

export async function settingsFor(db:Connection|Database,id:string):Promise<PlanSettings>{
  const {rows:[r]}=await db.query('SELECT enabled,planning,apply,target,targets,calendar,revision FROM df_wh_config WHERE project_id=$1',[id])
  return r?{...r,target:r.target/100}:defaultSettings()
}
export async function ensureEnabled(conn:Connection,id:string){
  const cfg=await settingsFor(conn,id)
  if(!cfg.enabled)fail(403,'该项目的工时已关闭','WH_DISABLED')
  return cfg
}
