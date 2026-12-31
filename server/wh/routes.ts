import type {FastifyInstance} from 'fastify'
import type {Database} from '../db.ts'
import {settingsFor} from './config.ts'
import {getWhPlan,mutateWhPlan,exportWhPlan} from './planning.ts'
export {recordWorkEstimate} from './planning.ts'
import {getWhWeek,getWhEntries,getWhItemSummary,getWhOperation,mutateWhEntry,getWhReport,getWhSettings,saveWhRule,mutateWhMonth,saveWhEstimate,exportWhExcel,loadRequirementExportHours} from './index.ts'
export {loadRequirementExportHours}

export async function flags(db:Database,projectId:string) {
  const {enabled,planning,apply}=await settingsFor(db,projectId)
  return {installed:true,enabled,planning,apply}
}
export function mount(api:FastifyInstance,db:Database) {
  api.get('/api/wh/plan',req=>getWhPlan(db,req))
  api.post('/api/wh/plan',req=>mutateWhPlan(db,req))
  api.post('/api/wh/plan/export',(req,reply)=>exportWhPlan(db,req,reply))
  api.get('/api/wh/week',req=>getWhWeek(db,req))
  api.get('/api/wh/entries',req=>getWhEntries(db,req))
  api.get('/api/wh/item-summary',req=>getWhItemSummary(db,req))
  api.get('/api/wh/operations/:projectId/:operationId',req=>getWhOperation(db,req))
  api.post('/api/wh/entries',req=>mutateWhEntry(db,req))
  api.get('/api/wh/report',req=>getWhReport(db,req))
  api.get('/api/wh/settings',req=>getWhSettings(db,req))
  api.post('/api/wh/rules',req=>saveWhRule(db,req))
  api.post('/api/wh/months',req=>mutateWhMonth(db,req))
  api.post('/api/wh/estimates',req=>saveWhEstimate(db,req))
  api.post('/api/wh/export',(req,reply)=>exportWhExcel(db,req,reply))
}
