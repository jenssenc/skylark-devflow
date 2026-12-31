import type {Scenario} from '../../src/skill-topics.ts'
import type {Context} from '../core.ts'
import type {Capability,TemplateKind} from './contract.ts'
import type {Row,Work} from './queue.ts'

export type Role=Capability|'product'|'release'|'operator'
export type Step={name:string,role:Role,command:string,after:string[],evidence:string,retry?:string,terminal?:boolean,
  when?:string,skill?:Scenario,exception?:string,optional?:boolean}
export type Binding={kind:TemplateKind,version:number,selection?:number}
const step=(name:string,role:Role,command:string,after:string[],evidence:string,options:Partial<Step>={}):Step=>
  ({name,role,command,after,evidence,...options})
// Fixed domain actions, never instructions or executable expressions received
// over the wire. Conditional predecessors apply only on their selected branch.
export const versionTwo:Record<TemplateKind,Step[]>={
  requirement:[
    step('intake','product','requirement.schedule',[],'认可范围、版本、验收条款和执行目标',{when:'新建时排期或首次排期',exception:'缺资料留在原需求，不替本人决定'}),
    step('plan','plan','plan',['intake'],'条款、分工、依赖与拆分依据',{when:'多端或存在漏项',skill:'technical-plan'}),
    step('develop','develop','automation.report',['intake','plan'],'各端的实际提交、独立产物和实测依据',{when:'单端可直接开发，其余分支按依赖并行',skill:'integration',exception:'需业务取舍提请决定，技术问题请求协助，保留无关分支'}),
    step('verify','verify','task.verify',['develop'],'逐条用例、原构建、证据及独立验证人',{retry:'develop',exception:'阻塞缺陷走原 Bug 修复与复测，不重复返工'}),
    step('integrate','plan','workflow.integrate',['verify'],'同基线组合、已关闭修复、实际构建和预览',{skill:'integration',retry:'develop',exception:'只退回责任明确的分支，冲突原因未明转交协调人'}),
    step('pr','plan','automation.reserveDelivery',['integrate'],'原 PR、非作者审查、未解意见及全部必需检查',{when:'托管仓库',skill:'code-review',retry:'develop'}),
    step('deploy','plan','automation.reserveDelivery',['pr'],'同一提交和产物的测试部署、健康回读与预览期限',{when:'已登记测试环境',skill:'test-deploy',retry:'integrate'}),
    step('review','verify','workflow.review',['integrate','deploy'],'同一组合上所有父条款、跨端场景及修复回归',{skill:'integration',retry:'develop'}),
    step('accept','product','requirement.accept',['review'],'本人签收当前组合，原条款反馈可退回',{skill:'product-acceptance',retry:'develop',exception:'新范围只进提案'}),
    step('accepted','product','requirement.accept',['accept'],'已签收，无后续受托发布',{when:'未登记生产目标',terminal:true}),
    step('merge','release','version.approveRollout',['accept'],'保护分支、审批与实际合入提交',{when:'另行批准合入',optional:true,skill:'release-rollback'}),
    step('launch','release','version.approveRollout',['merge'],'独立生产批准、备份、兼容性和恢复候选',{when:'另行批准生产部署',optional:true,skill:'release-rollback'}),
    step('observe','maintain','automation.reserveRollout',['launch'],'运行版本、健康和业务探针',{when:'受托发布端已登记',optional:true,exception:'异常立即停止推广，结果未知只查原号'}),
    step('record','release','version.release',['observe'],'登记已核实的线上版本和实际效果',{when:'运行及业务均通过',terminal:true,optional:true}),
    step('rollback','release','version.approveRollout',['observe'],'独立回退批准、预期恢复版本及恢复探针',{when:'失败且已核实恢复条件',terminal:true,optional:true,skill:'release-rollback',exception:'兼容性或恢复状态不明时交值班人'}),
  ],
  bug:[
    step('report','report','bug.create',[],'关联原任务、问题标识、复现步骤和原始构建',{when:'受托报告或独立验证发现阻塞缺陷'}),
    step('reproduce','fix','automation.context',['report'],'复现材料、实际行为和预期结果',{skill:'bug-fix',exception:'缺材料保留现场，不能凭文件名通过'}),
    step('fix','fix','bug.fix',['reproduce'],'修复提交、独立产物及自测证据',{skill:'bug-fix'}),
    step('retest','verify','bug.retest',['fix'],'独立复测原用例并核对同一产物，驳回保留原轮',{retry:'fix'}),
    step('close','verify','bug.retest',['retest'],'原缺陷关闭，关联需求重新纳入修复后整单回归',{terminal:true}),
  ],
  incident:[
    step('observe','operator','monitor.open',[],'签名来源、同一故障和实际部署版本',{skill:'incident-response'}),
    step('investigate','maintain','maintenance.investigate',['observe'],'影响范围、诊断与后续建议',{skill:'incident-response',exception:'无法归因只做调查'}),
    step('contain','release','version.approveRollout',['observe'],'仅按获准恢复预案止损，保留操作号和回读',{when:'需要止损且单次授权有效',skill:'release-rollback'}),
    step('repair','operator','bug.create',['investigate'],'关联原故障的修复单、当前修复提交及独立复测',{when:'确需代码修复，另行核准',exception:'沿原 Bug 处理，诊断端不获写权'}),
    step('restore','operator','monitor.recovered',['observe','investigate','contain','repair'],'原故障恢复或误报的可信回读与通过的探针',{exception:'不能用信号消失代替恢复'}),
    step('close','maintain','maintenance.complete',['restore'],'复盘记录、恢复依据及复发跟踪',{terminal:true,skill:'incident-response'}),
  ],
  maintenance:[
    step('due','maintain','automation.next',[],'原规则启用、到期期次、指定执行端和基线',{skill:'maintenance'}),
    step('check','maintain','automation.context',['due'],'按本期规则检查并记录原结果',{skill:'maintenance'}),
    step('clean','maintain','maintenance.complete',['check'],'检查通过，留据结束本期',{when:'未发现问题',terminal:true}),
    step('repair','maintain','maintenance.complete',['check'],'仅在隔离副本修复，保留新提交和产物',{when:'发现问题且规则和本机均批准',exception:'超范围或未知结果不能自动写入'}),
    step('regression','maintain','maintenance.complete',['repair'],'从同一提交和保全产物重新检查',{exception:'回归失败交负责人核查'}),
    step('finish','maintain','maintenance.complete',['regression'],'记录原检查、修复、回归和本期期次',{terminal:true}),
    step('escalate','maintain','maintenance.investigate',['check'],'范围外仅回报现象、影响及建议，等待核对',{when:'无修复授权、变更接口、迁移或超范围',terminal:true,exception:'管理者核对后按原期交回或接管，不视为维护完成'}),
  ],
}

export function selectedTemplate(ctx:Context,kind:TemplateKind):Binding{
  const selection=ctx.data.workflowTemplates?.[kind]
  return selection?{kind,version:selection.version,selection:selection.revision}:{kind,version:1}
}
// Selection changes affect new subjects only. An unversioned subject predates
// selection and must remain on the original version across recovery and retry.
export function boundTemplate(w:Work):Binding|undefined{
  const {item,kind,req}=w
  if(kind==='maintenance')return item.template??{kind:item.incident?'incident':'maintenance',version:1}
  if(!req?.autonomy)return
  if(kind==='bug')return req.autonomy.bugTemplate??{kind:'bug',version:1}
  return req.autonomy.template??{kind:'requirement',version:1}
}

// A lease identifies the intended step. Only the business command proves it
// was actually attempted. In particular, a bug report is not a QA verdict.
export function templateCheckpoints(kind:TemplateKind,command:string,p:Row){
  if(kind==='maintenance'){
    if(command==='maintenance.investigate')return ['due','check','escalate']
    if(command==='maintenance.complete'&&p.routine)return p.routine.repair?['due','check','repair','regression','finish']:['due','check','clean']
  }
  if(kind==='incident'){
    if(command==='maintenance.investigate')return ['investigate']
    if(command==='maintenance.complete')return ['restore','close']
  }
  if(kind==='bug'){
    if(command==='bug.retest')return p.pass?['retest','close']:['retest']
    if(command==='bug.fix')return ['fix']
  }
  if(kind==='requirement'){
    if(command==='plan')return ['plan']
    if(command==='task.deliver')return ['develop']
    if(command==='task.verify')return ['verify']
    if(command==='workflow.integrate')return ['integrate']
    if(command==='workflow.review')return ['review']
  }
  return []
}

// Older runs also marked the lease step for comments, assistance and reports.
// Filter those claims on read. Never add inferred steps to a saved run.
export function recordedSteps(run:Row):string[]|undefined{
  if(!Array.isArray(run.templateCheckpoints))return
  const {kind}=run.template
  if(kind==='requirement'){
    const actual=templateCheckpoints(kind,run.command,{})
    return run.templateCheckpoints.filter((name:string)=>actual.includes(name))
  }
  if(kind==='bug'&&!['bug.fix','bug.retest'].includes(run.command))return []
  return run.templateCheckpoints
}
export function stepGuidance(run:Row){
  const ref=run.template as Binding|undefined
  if(ref?.version!==2||!Object.hasOwn(versionTwo,ref.kind))return
  const current=ref.kind==='maintenance'?['check','clean','repair','regression','finish','escalate']:
    ref.kind==='incident'?['investigate','restore','close']:ref.kind==='bug'?run.action==='fix'?['reproduce','fix']:['retest','close']:
    [run.step==='assist'?run.action==='plan'?'plan':'develop':run.step]
  return versionTwo[ref.kind].filter(n=>current.includes(n.name)).map(n=>({...n,after:[...n.after]}))
}
