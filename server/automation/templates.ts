import type { Context } from '../core.ts'
import {permitsDuty} from '../../src/roles.ts'
import type {Capability,TemplateKind} from './contract.ts'
import {versionTwo,selectedTemplate,recordedSteps,type Step,type Role} from './template-versions.ts'
import {activeAgent,conflict,deny,digest,findWork,incidentAccess,inScope,invalid,lastRuns,manager,policy,productInScope,rights,type Row,type Work} from './queue.ts'
import { feedbackWait } from './guard.ts'
import { isOpenVersion, permits, policyForWork, type EffectivePolicy } from './limits.ts'
import { blockers, canReceive, decisionDue, type Requirement } from '../work/model.ts'
import { evidenceCurrent } from '../work/basis.ts'
import { deliveryStatus, linkedIssues, repairConflict, signingConflict } from './autonomy.ts'

const node=(name:string,role:Role,command:string,after:string[],evidence:string,retry?:string):Step=>({name,role,command,after,evidence,retry})
const end=(n:Step)=>({...n,terminal:true})
// Versioned references to domain actions. Edges express prerequisites only.
// A retry returns through the real rejection and the same capped order.
const templates={
  requirement:[
    node('plan','plan','plan',[],'多端拆分覆盖父条款，单端可直接交付'),
    node('develop','develop','automation.report',['plan'],'有效提交、构建和自测'),
    node('verify','verify','task.verify',['develop'],'逐项用例、版本和实测结果','develop'),
    node('integrate','plan','workflow.integrate',['verify'],'来源清单、修复和组合构建','develop'),
    node('review','verify','workflow.review',['integrate'],'独立整体验证','develop'),
    end(node('accept','product','requirement.accept',['review'],'本人签收已验证候选','develop')),
  ],
  bug:[
    node('report','report','bug.create',[],'原失败场景和复现依据'),
    node('fix','fix','bug.fix',['report'],'原问题、修复提交和自测'),
    end(node('retest','verify','bug.retest',['fix'],'独立复测与回归','fix')),
  ],
  incident:[
    node('observe','operator','monitor.open',[],'受信来源与实际版本'),
    node('contain','release','version.approveRollout',['observe'],'获准范围及可恢复性'),
    node('investigate','maintain','maintenance.investigate',['observe'],'受影响对象和根因'),
    node('restore','operator','monitor.recovered',['contain','investigate'],'获准处置后的运行版本和业务探针'),
    end(node('close','maintain','maintenance.complete',['restore'],'复盘与恢复记录')),
  ],
  maintenance:[
    node('due','maintain','automation.next',[],'启用规则和首次到期时间'),
    end(node('finish','maintain','maintenance.complete',['due'],'检查结果、修复及回归依据，越界先请示')),
  ],
} as const
export type Template=TemplateKind
const roleNames:Record<string,string>={product:'产品签收人',release:'发布负责人',operator:'自动化管理者',
  develop:'开发',plan:'协调',fix:'修复',report:'缺陷报告',maintain:'维护',verify:'独立验证'}
function graph(kind:Template,version:number):readonly Step[]{
  if(!Object.hasOwn(templates,kind)||![1,2].includes(version))invalid('没有该版本的工作流模板')
  const nodes:readonly Step[]=(version===1?templates:versionTwo)[kind]
  const known=new Set<string>(),completed=new Set<string>()
  // The catalog is topologically ordered. A retry points backwards and is
  // bounded by the live policy, never an unbounded dependency edge.
  for(const step of nodes){
    if(!step.role||known.has(step.name)||step.after.some(name=>!known.has(name))||step.retry&&!known.has(step.retry))
      invalid('任务依赖缺少前置或存在循环')
    known.add(step.name)
    if(step.terminal)completed.add(step.name)
  }
  for(const step of nodes.toReversed()){
    if(!completed.has(step.name))invalid('工作流存在不能到达终点的步骤')
    for(const name of step.after)completed.add(name)
  }
  if(!nodes.length)invalid('模板缺少明确终点')
  return nodes
}
// Templates may narrow a domain transition, never add a new permission.
// Unknown or mismatched historical references must not silently use v1.
export function checkTemplateStep(run:Row,work:Work){
  if(!run.template)return
  const expected=work.kind==='maintenance'?work.item.incident?'incident':'maintenance':work.kind==='bug'?'bug':'requirement'
  if(run.template.kind!==expected)conflict('原工作流类型与当前工作不一致')
  const nodes=graph(expected,run.template.version)
  const name=expected==='incident'?work.item.incident.resolution?'close':'investigate':
    expected==='maintenance'?'due':expected==='bug'?run.action==='fix'?'fix':'retest':
    run.step==='assist'?run.action==='plan'?'plan':'develop':run.step
  if(!nodes.some(n=>n.name===name&&n.role===run.action))conflict('原工作流版本未开放该执行步骤')
}
function eligible(ctx:Context,role:Role){
  if(role==='product')return ctx.data.members.filter(m=>canReceive(m,'requirement.accept')&&permitsDuty(m,'accept','pm'))
  if(role==='release')return ctx.data.members.filter(m=>canReceive(m,'version.release')&&permitsDuty(m,'publish','release'))
  if(role==='operator')return ctx.data.members.filter(m=>manager({...ctx,actor:m}))
  if(!policy(ctx).capabilities.includes(role))return []
  return ctx.data.agents.filter(a=>activeAgent(ctx,a.id)?.capabilities.includes(role))
}
function replay(ctx:Context,kind:Template,runId:string){
  const r=ctx.data.runs.find(row=>row.id===runId)
  if(!r||r.template?.kind!==kind)deny('无此模板的可见运行')
  if(!manager(ctx)){
    const access=rights(ctx),w=findWork(ctx,r),limits=policyForWork(ctx,access.rules)(w)
    if(r.agentId!==ctx.actor.id||!access.capabilities.includes(r.action)||limits.paused||limits.mode!=='auto'||
       !inScope(w,limits)||!permits(limits,ctx.actor.id,r.action)||!incidentAccess(ctx,w.item))deny()
  }
  return {id:r.id as string,workId:r.workId as string,round:r.round as number,step:(r.step??r.action) as string,
    version:r.template.version as number,selection:r.template.selection??0,policyRevision:r.policyRevision,
    startedAt:r.startedAt,endedAt:r.endedAt,state:r.state,command:r.command,outcome:r.outcome,reason:r.reason,
    maxCost:r.maxCost,costUnit:r.costUnit,deadline:r.deadline,attempts:r.failures,rejections:r.rejections,
    milestones:r.milestones?.map((m:Row)=>({time:m.time,revision:m.revision})),
    checkpoints:recordedSteps(r)}
}
export function templatePreview(ctx:Context,kind:Template,requested?:number,runId?:string){
  const active=selectedTemplate(ctx,kind),rules=policy(ctx)
  const original=runId?replay(ctx,kind,runId):undefined
  if(requested&&original&&requested!==original.version)invalid('运行已固定模板版本，不能以其他版本回放')
  const version=original?.version??requested??active.version
  const nodes=graph(kind,version)
  const roles=[...new Set(nodes.filter(n=>!n.optional).map(n=>n.role))]
  const missing:string[]=roles.filter(role=>!eligible(ctx,role).length)
  const authors=roles.filter(r=>['develop','fix','plan'].includes(r))
  if(!missing.length&&roles.includes('verify')&&!eligible(ctx,'verify').some(qa=>authors.every(role=>
    eligible(ctx,role).some(person=>person.id!==qa.id))))missing.push('verify')
  const ready=!missing.length&&rules.mode==='auto'&&!rules.paused&&rules.maxCost!==0
  return {kind,version,active:active.version,selection:active.selection??0,nodes:nodes.map(n=>({...n,roleLabel:roleNames[n.role]})),
    missing,missingNames:missing.map(role=>roleNames[role]),ready,original,
    revision:rules.revision,maxRetries:rules.maxRetries,maxMinutes:rules.maxMinutes,maxConcurrent:rules.maxConcurrent,maxCost:rules.maxCost,costUnit:rules.costUnit,
    stop:['委托失效','外部结果未知','业务口径未定','预算或轮次超限'],resume:'从原操作及当前工作项重核，未经批准不得代办签收或发布'}
}
export function templateAssessment(ctx:Context,kind:Template,version?:number,runId?:string){
  if(!manager(ctx))deny()
  const preview=templatePreview(ctx,kind,version,runId)
  const retained=ctx.data.runs.filter(r=>r.template?.kind===kind)
  const subjects=kind==='incident'?ctx.data.maintenance.filter(m=>m.incident):
    kind==='maintenance'?(ctx.data.maintenanceRules??[]):ctx.data.requirements.filter(r=>r.autonomy)
  const impact={runs:retained.length,subjects:subjects.length,active:retained.filter(r=>r.state==='运行中').length}
  const current=ctx.data.workflowTemplates?.[kind]
  const assessment=digest(JSON.stringify([ctx.projectId,kind,preview.version,preview.selection,preview.revision,preview.nodes,preview.missing,impact]))
  return {...preview,impact,assessment,selectedAt:current?.at as string|undefined,history:(current?.history??[]) as {version:number,at:string,revision:number}[]}
}
export type TemplateAssessment=ReturnType<typeof templateAssessment>
export function chooseTemplate(ctx:Context,p:Row){
  const current=templateAssessment(ctx,p.kind,p.version)
  if(p.revision!==current.selection||current.assessment!==p.assessment)conflict('适用范围、模板或权限已变化，请重新预演')
  if(!current.ready)conflict('当前模式、角色、独立性或费用条件不足，不能启用模板')
  if(current.active===current.version)conflict('此版本已在使用')
  const entries=ctx.data.workflowTemplates??={},prior=entries[p.kind]
  const {history,...previous}=prior??{}
  const next={version:p.version,revision:current.selection+1,at:ctx.now,byId:ctx.actor.id,policyRevision:current.revision,
    history:prior?[...(history??[]),previous]:[]}
  entries[p.kind]=next
  ctx.emit('automation.selectTemplate',{id:p.kind,revision:next.revision})
  return {kind:p.kind,version:next.version,revision:next.revision}
}

const productKey=(item:Row,action:string)=>JSON.stringify([item.id,item.revision,action])
const unmeteredIntake='产品分析端未接入独立计量，有费用上限时仅可查看待办或由本人办理'
const humanTerms='此需求已指定真人验收，请由产品负责人确认验收条款'
function intake(ctx:Context,req:Row,limits:EffectivePolicy){
  const versions=ctx.data.versions.filter(v=>isOpenVersion(v)&&(!limits.versions.length||limits.versions.includes(v.name))).map(v=>v.name)
  const missing=['desc','criteria','ends'].filter(key=>key==='desc'?!req.desc?.trim():!req[key]?.length)
  const eligible=limits.mode==='auto'&&!limits.paused&&!req.version&&req.state==='待评估'&&!req.autonomy&&!req.owner&&
    !req.tasks?.length&&!req.hold&&!req.manualHold&&!req.pendingDecisions?.length&&
    !ctx.data.decisions.some(d=>d.req===req.id&&d.state==='待决策'&&!d.informational&&!d.supersededBy)
  return {versions,missing,eligible}
}

// Product daemons preflight outside the transaction. Re-evaluate the exact
// queue entry under the project lock, even for policy-only changes.
export function checkProductIntake(ctx:Context,req:Row,p:Row,action:'requirement.edit'|'requirement.schedule'){
  if(p.productKey===undefined&&p.criteria===undefined)return
  const limits=policyForWork(ctx,policy(ctx))({kind:'requirement',item:req,req})
  // A manual client and a daemon use the same request grant. An approved
  // obligation cannot disappear in a replacement list sent by either one.
  if(action==='requirement.edit'&&p.criteria!==undefined){
    const terms:string[]=req.criteria??[]
    const proposed=[...new Set(p.criteria)]
    if(limits.humanAcceptance&&(terms.length!==proposed.length||terms.some((t,i)=>t!==proposed[i])))deny(humanTerms)
    if(req.version&&terms.some(t=>!proposed.includes(t)))deny('请保留已排期需求的原验收条款，删改建议可提交到需求讨论')
  }
  if(p.productKey===undefined)return
  const {eligible,versions,missing}=intake(ctx,req,limits)
  if(!eligible||p.productKey!==productKey(req,action)||p.revision!==req.revision)
    conflict('产品待办已变化，请重新核对当前授权和工作项')
  // A new ceiling can take effect between analysis and the final write.
  // Product-key operations have no metered run. Leave ordinary edits alone.
  if(limits.maxCost!=null)conflict(unmeteredIntake)
  const fields=Object.keys(p).filter(k=>!['productKey','id','revision'].includes(k))
  if(action==='requirement.schedule'){
    if(missing.length||!versions.includes(p.version)||fields.length!==1||fields[0]!=='version')
      deny('受托排期只能为资料齐全的需求选择获准开放版本')
  }else if(!missing.length||fields.length!==missing.length||missing.some(k=>!p[k]?.length)||
    [p.ends,p.criteria].some(values=>values&&new Set(values).size!==values.length)){
    deny('受托补充只能填写当前缺少的说明、涉及端和验收条款')
  }
}

// Each snapshot records the values *before* an edit and the actor who made it.
// Compare successive terms so that a later schedule or tag edit cannot hide
// who changed them. Initial completion of an empty backlog draft is allowed.
function changedAcceptanceTerms(req:Row,actorId:string){
  const history:Row[]=req.history??[]
  return history.some((old,i)=>{
    if(old.byId!==actorId||(!old.version&&!old.criteria?.length))return false
    const before=old.criteria??[],after=(history[i+1]??req).criteria??[]
    return before.length!==after.length||before.some((term:string,n:number)=>term!==after[n])
  })
}
// Signing accepts every delivery and its repairs. A requirement-level grant
// alone cannot sign for a hidden task, or the caller's own implementation.
export function agentSignoff(ctx:Context,req:Row,snapshot?:Row,automatic=false){
  if(req.autonomy||changedAcceptanceTerms(req,ctx.actor.id))return false
  const issues=linkedIssues(ctx,req)
  if(signingConflict(ctx,req,issues))return false
  return coversDelivery(ctx,req,'accept',snapshot,issues,automatic)
}
// Withdrawing a signoff or invalidating it through a child also affects the
// whole delivery. Check the acting grant, including the original repair links.
export function coversDelivery(ctx:Context,req:Row,cap:Capability,snapshot?:Row,issues=linkedIssues(ctx,req),automatic=false){
  const resolve=policyForWork(ctx,policy(ctx))
  const tasks=new Map<string,Row>(req.tasks.map((t:Row)=>[t.id,t]))
  const signed=new Map<string,Row>(snapshot?.bugs?.map((b:Row)=>[b.id,b]))
  if(snapshot&&(!snapshot.tasks?.length||snapshot.tasks.some((t:Row)=>!tasks.has(t.id))))return false
  function allowed(w:Work){
    const limits=resolve(w)
    // A scope change may invalidate an existing signature indirectly.
    return (!automatic||limits.mode==='auto')&&!limits.humanAcceptance&&!limits.paused&&inScope(w,limits)&&permits(limits,ctx.actor.id,cap)
  }
  if(!allowed({kind:'requirement',item:req,req}))return false
  for(const task of tasks.values())if(!allowed({kind:'task',item:task,req,task}))return false
  for(const item of issues){
    const original=signed.get(item.id)
    if(!original&&item.state!=='已关闭')continue
    if(original&&(original.task||'')!==(item.task||''))return false
    if(!allowed({kind:'bug',item,req,task:tasks.get(item.task)}))return false
    signed.delete(item.id)
  }
  return !signed.size
}

// PM work is discoverable without granting adoption, decisions or acceptance
// to callers who can only suggest. Do not return hidden task or bug bodies.
export function productQueue(ctx:Context,offset=0,dispatchable?:(work:Work)=>boolean){
  const {agent,capabilities,rules}=rights(ctx)
  if(rules.mode!=='auto'||rules.paused||!capabilities.some(c=>['propose','request','schedule','accept'].includes(c)))deny()
  const rows:Row[]=[],resolve=policyForWork(ctx,rules),runs=lastRuns(ctx)
  const add=(item:Row,action:string,mode:'suggest'|'human'|'available',reason:string,context?:Row,parent?:Row)=>{
    const key=productKey(item,action)
    const req=parent??(action.startsWith('requirement.')?item:undefined)
    // Use the existing discussion path. A comment alone must not generate
    // another suggestion for the very same business decision.
    const base=req?.logs?.at(-1)?.action==='发表讨论'?req.discussionBase??req.revision:req?.revision
    const suggestion=req&&mode!=='available'?{tool:'comment_requirement',payload:{id:req.id,revision:base},
      operationId:'suggest-'+digest(JSON.stringify([ctx.projectId,ctx.actor.id,req.id,base,item.id,item===req?base:item.revision,action]))}:undefined
    rows.push({key,id:item.id,revision:item.revision,action,mode,reason,...(parent&&{requirementId:parent.id}),
      ...(suggestion&&{suggestion}),...(context&&mode==='available'&&{context})})
  }
  if(!dispatchable&&!rules.paused&&capabilities.includes('propose'))for(const idea of ctx.data.proposals){
    if(!idea.req&&['待审核','待调研'].includes(idea.state))add(idea,'proposal.review','human','可提交建议，采纳由有权产品负责人处理')
  }
  for(const req of ctx.data.requirements){
    if(req.mergedInto)continue
    const w={kind:'requirement' as const,item:req,req},limits=resolve(w)
    const has=(action:Capability)=>capabilities.includes(action)&&permits(limits,ctx.actor.id,action)
    if(limits.paused||!(['request','schedule','accept'] as const).some(has)||!productInScope(w,limits))continue
    if(dispatchable&&(req.autonomy||req.state!=='已排期'||req.stage!=='待测试'||!has('accept')||!dispatchable(w)))continue
    if(req.state==='已否决'){
      if(has('request'))add(req,'requirement.restore','human','已否决，补充依据后由产品负责人决定是否恢复')
      continue
    }
    if(!req.version&&req.state==='待评估'){
      const {versions,missing,eligible}=intake(ctx,req,limits)
      // Only actionable intake rows carry the analysis inputs. Bound external
      // work by both the original delegation and the effective item policy.
      const until=Math.min(...[agent.expiresAt,ctx.actor.expiresAt,limits.expiresAt]
        .filter(Boolean).map(t=>Date.parse(t)))
      const details={title:req.title,desc:req.desc??'',criteria:req.criteria??[],ends:req.ends??[],version:req.version??'',versions,
        expiresAt:Number.isFinite(until)?new Date(until).toISOString():null,
        maxCost:limits.maxCost??null,costUnit:limits.maxCost==null?null:limits.costUnit}
      const incomplete=missing.length>0
      const edit=eligible&&has('request'),schedule=eligible&&!incomplete&&versions.length>0&&has('schedule')
      // Older clients may start analysis for every available item. Withhold
      // its inputs as well as the action until the limit is removed.
      if(limits.humanAcceptance&&missing.includes('criteria'))add(req,'requirement.edit','human',humanTerms)
      else if(incomplete)add(req,'requirement.edit',edit&&limits.maxCost==null?'available':'suggest',
        edit&&limits.maxCost!=null?unmeteredIntake:'自主执行前还缺需求说明、涉及端或验收条款',details)
      add(req,'requirement.schedule',schedule&&limits.maxCost==null?'available':'suggest',schedule&&limits.maxCost!=null?unmeteredIntake:
        incomplete?'先补齐需求说明、涉及端和条款，再重新核对版本':'排期前核实版本、涉及端和业务条件',details)
    }
    if(req.stage==='已验收'&&has('accept')){
      const eligible=!req.autonomy&&req.acceptance&&coversDelivery(ctx,req,'accept',req.acceptance)&&
        ctx.data.versions.some(v=>v.name===req.version&&isOpenVersion(v))
      add(req,'requirement.reopenAccept',eligible?'available':'human',eligible?'确需撤回签收时，核对当前版本及撤回依据':'请由有权的产品负责人核对原签收与版本')
    }
    if(['已验收','已上线'].includes(req.stage))continue
    if(!dispatchable)for(const d of ctx.data.decisions){
      if(!decisionDue(ctx,req,d))continue
      if((d.tasks?.length?d.tasks:d.task?[d.task]:[]).some((id:string)=>{
        const task=req.tasks.find((t:Row)=>t.id===id)
        if(!task)return true
        const child={kind:'task' as const,item:task,task,req},r=resolve(child)
        return r.paused||!inScope(child,r)||!capabilities.some(c=>['request','schedule','accept'].includes(c)&&permits(r,ctx.actor.id,c))
      }))continue
      add(d,'decision.resolve','human','正式答复由当前有权的产品负责人提交',undefined,req)
    }
    const {candidate:current,proof,ready}=req.autonomy?deliveryStatus(ctx,req):{candidate:undefined,proof:undefined,ready:false}
    if(!dispatchable)for(const task of req.tasks??[]){
      const child={kind:'task' as const,item:task,task,req},r=resolve(child)
      if(r.paused||!productInScope(child,r)||!capabilities.some(c=>['request','schedule','accept'].includes(c)&&permits(r,ctx.actor.id,c)))continue
      if(task.state==='待返工'){
        add(task,'task.rework','suggest','交付已退回，原开发端负责返工，产品端可补充原条款说明',undefined,req)
      }else if(!task.pendingImpact&&task.build&&task.rounds?.length&&['待联调','待测试','已完成'].includes(task.state)){
        const last=task.rounds.at(-1)
        const expires=req.autonomy?proof?.until??current?.expiresAt:last.expiresAt
        if(req.state!=='已排期'||!ctx.data.versions.some(v=>v.name===req.version&&isOpenVersion(v))||
          req.autonomy&&!ready||expires&&!(Date.parse(expires)>Date.parse(ctx.now))||!last.evidence||
          last.evidence!==task.evidence||last.code!==task.code||last.build!==task.build||last.round!==task.round)continue
        const wait=feedbackWait(ctx,task,runs)
        const mayReturn=!wait&&has('accept')&&permits(r,ctx.actor.id,'accept')
        add(task,'task.feedback',req.autonomy||limits.humanAcceptance?'human':mayReturn?'available':'suggest',
          limits.humanAcceptance?'本需求由真人产品负责人验收和退回':wait||'如发现偏差，按本轮构建、路径和原条款反馈',undefined,req)
      }
    }
    if(req.autonomy){
      if(ready)add(req,'requirement.accept','human','原需求已具备技术交付证据，产品负责人核对后签收或反馈')
    }else if(req.stage==='待测试'&&req.tasks?.length&&req.tasks.every((t:Row)=>t.state==='已完成')){
      const permitted=has('accept')&&agentSignoff(ctx,req,undefined,!!dispatchable)
      const eligible=permitted&&!req.hold&&!req.pendingDecisions?.length&&ctx.data.versions.some(v=>v.name===req.version&&isOpenVersion(v))&&
        !ctx.data.decisions.some(d=>d.req===req.id&&d.state==='待决策')&&!blockers(ctx,req as Requirement).length&&
        !linkedIssues(ctx,req).some(b=>b.state==='已关闭'&&repairConflict(b))&&
        (req as Requirement).tasks.every(t=>!t.helper&&!t.pendingDecisions?.length&&!t.needsReview?.length&&t.rounds?.at(-1)?.tester&&evidenceCurrent(req as Requirement,t))
      if(dispatchable&&!eligible)continue
      add(req,'requirement.accept',limits.humanAcceptance?'human':eligible?'available':'suggest',
        limits.humanAcceptance?'本需求由真人产品负责人验收和退回':eligible?'提交时将复查验收依据与授权':
        permitted?'请核对待决定、阻塞及验证依据':'请由独立且有完整验收权限的产品负责人签收')
      if(dispatchable)break
    }
  }
  return {items:rows.slice(offset,offset+50),nextCursor:offset+50<rows.length?offset+50:null}
}
