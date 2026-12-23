import {isDeepStrictEqual} from 'node:util'
import {uid,type Context} from '../core.ts'
import {capture,type Scenario} from '../../src/work/scenario-data.ts'
import {allow,check,ensure,human,revision,stamp,taskById} from './model.ts'
import {reviewTerms} from './basis.ts'

export function lookupScenario(ctx:Context,value:unknown){
  check(typeof value==='string','场景编号无效')
  const row=ctx.data.requirements.flatMap(r=>r.scenarios??[]).find(s=>s.id===value) as Scenario|undefined
  check(row,'当前项目没有这条场景')
  return row
}
export function captureScenario(ctx:Context,raw:unknown){
  allow(human(ctx,'pm','qa','dev'))
  const p=capture.parse(raw),{r,t}=taskById(ctx,p.id)
  revision(t,p.revision)
  const d=t.rounds?.at(-1)
  ensure(r.stage!=='已上线'&&!t.pendingImpact&&['待联调','待测试','已完成'].includes(t.state)&&d&&d.round===p.round&&
    d.build===p.build&&d.code===p.code&&d.code===t.code&&t.build===p.build&&(r.scopeRevision??1)===p.scopeRevision,'构建或验收范围已变化，请重新打开交付','STALE_BUILD')
  ensure(!d.expiresAt || Date.parse(d.expiresAt)>Date.parse(ctx.now),'当前预览已过期','STALE_BUILD')
  check(reviewTerms(r,t,d).includes(p.criterion),'请选择当前交付的验收条件')
  check(p.steps.length||p.path,'当前场景缺少操作路径或步骤')
  const fields={req:r.id,task:t.id,round:p.round,scopeRevision:p.scopeRevision,build:p.build,code:d.code,criterion:p.criterion,
    steps:p.steps,path:p.path,device:p.device}
  const rows=r.scenarios??=[]
  // PostgreSQL JSONB can reorder the properties of a step. Compare values, including absent path and device.
  const existing=rows.find(s=>Object.entries(fields).every(([k,v])=>isDeepStrictEqual(s[k as keyof Scenario],v)))
  if(existing)return existing
  check(rows.length<100,'当前需求的场景已达 100 项，可复用已有场景')
  const scenario={...fields,...stamp(ctx),id:uid()}
  rows.push(scenario)
  ctx.emit('scenario.capture',{id:t.id,revision:t.revision})
  return scenario
}
