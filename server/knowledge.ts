import {z} from 'zod'
import {fail,type Context} from './core.ts'
import {isAutomationManager} from './permissions.ts'
import {activeAgent, rights, type Row} from './automation/queue.ts'
import {knowledgeQuery} from './automation/contract.ts'
import {knowledgeFields,knowledgeMatch,knowledgePhases,knowledgeReadable,rankKnowledge,taskKnowledgeLimit,type KnowledgeDraft,type KnowledgeEntry,type KnowledgeView} from '../src/knowledge.ts'

export const knowledgeScope=z.array(z.enum(knowledgePhases)).max(3).refine(list=>new Set(list).size===list.length)
const changeScope=z.strictObject({agentId:z.uuid(),before:knowledgeScope,knowledge:knowledgeScope})
const text=(max:number)=>z.string().trim().max(max)
const term=text(600)
const contentSchema=z.strictObject({
  title:text(160),topic:text(40),phase:z.enum(knowledgePhases),body:text(12000),
  checks:z.array(z.tuple([term,term])).max(30),doc:text(200),section:text(300),excerpt:text(4000),allow:z.boolean(),
})
const ref=z.strictObject({id:z.union([z.literal('intro'),z.uuid()]),rev:z.int().nonnegative(),draftRev:z.int().nonnegative()})
const edit=ref.extend({content:contentSchema})
type Library=Omit<KnowledgeView,'manage'>
const library=(ctx:Context):Library=>ctx.data.knowledge??{records:[],history:{},drafts:[]}
const stale=()=>fail(409,'知识或草稿已更新，请核对最新版本。','STALE_KNOWLEDGE')
const deny=()=>fail(403,'当前身份无权进行此项知识操作。','FORBIDDEN')

// This runs on the detached human view. Editors only ever receive their own drafts.
export function knowledgeView(ctx:Context):KnowledgeView {
  const manage=isAutomationManager(ctx.actor)
  const {records,history,drafts}=library(ctx)
  return {records,history,manage,drafts:manage?drafts.filter(d=>d.authorId===ctx.actor.id):[]}
}

export function changeKnowledge(ctx:Context,type:string,payload:unknown){
  const {actor}=ctx
  if(actor.kind!=='human'||!ctx.data.members.some(m=>m.id===actor.id&&m.kind==='human'&&!m.disabled&&!m.example&&m.role===actor.role))deny()
  if(type==='knowledge.grant'){
    const {agentId,before,knowledge}=changeScope.parse(payload)
    const grant=activeAgent(ctx,agentId)
    if(!grant || !(isAutomationManager(actor)||grant.issuedBy===actor.id))return deny()
    const old=grant.knowledge??[]
    if(before.length!==old.length||before.some(key=>!old.includes(key)))fail(409,'读取范围已更新，请重新核对。','STALE_KNOWLEDGE')
    grant.knowledge=knowledge
    ctx.emit(type,{id:agentId})
    return {id:agentId,knowledge}
  }
  if(!isAutomationManager(actor))deny()
  if(!['knowledge.draft','knowledge.publish','knowledge.discard'].includes(type))fail(400,'未知知识操作','UNKNOWN_COMMAND')
  const lib=library(ctx)
  const {id,rev,draftRev}=type==='knowledge.discard'?ref.parse(payload):edit.parse(payload)
  const index=lib.records.findIndex(r=>r.id===id)
  const current=lib.records[index]
  const draftIndex=lib.drafts.findIndex(d=>d.authorId===actor.id&&d.id===id)
  const draft=lib.drafts[draftIndex]
  // Compare both versions while the caller holds the project row lock. Publishing
  // never erases a different author's draft, even for the shared introduction.
  if((draft?.draftRev??0)!==draftRev)stale()
  if(type==='knowledge.discard'){
    if(!draft)stale()
    lib.drafts.splice(draftIndex,1)
    return {id,rev:current?.rev??0,draftRev:0}
  }
  if((current?.rev??0)!==rev)stale()
  const {content}=edit.parse(payload)
  const {phase,title,topic,body,checks,doc,section,allow}=content
  if((phase==='intro')!==(id==='intro'))fail(400,'项目介绍与业务规则必须分别维护。','INVALID_INPUT')
  if(!title&&!body)fail(400,'请先填写标题或正文。','INVALID_INPUT')
  const value={...content,id,rev,by:actor.name,date:ctx.now}
  if(type==='knowledge.draft'){
    const saved:KnowledgeDraft={...value,draftRev:draftRev+1,authorId:actor.id}
    if(draft)lib.drafts[draftIndex]=saved
    else lib.drafts.push(saved)
    ctx.data.knowledge=lib
    return {id,rev,draftRev:saved.draftRev}
  }
  if(!title||!body||phase!=='intro'&&!topic)fail(400,'请填写标题、正文和业务主题。','INVALID_INPUT')
  if(checks.some(([when,then])=>!when||!then))fail(400,'请补全每种情形与处理方式。','INVALID_INPUT')
  if(allow&&(!doc||!section))fail(400,'向 Agent 开放前，请补充来源和章节。','INVALID_INPUT')
  const published={...value,rev:rev+1}
  if(current){
    if(JSON.stringify(knowledgeFields(current))===JSON.stringify(knowledgeFields(content)))fail(409,'与当前版本相同，无需发布。','UNCHANGED')
    ;(lib.history[id]??=[]).push(current)
    lib.records[index]=published
  }else lib.records.push(published)
  if(draft)lib.drafts.splice(draftIndex,1)
  ctx.data.knowledge=lib
  ctx.emit(type,{id,revision:published.rev})
  return {id,rev:published.rev,draftRev:0}
}

// Projection order is part of the execution snapshot. Never expose author names,
// earlier editions, private notes or other entries through a linked source.
function publishedEntry(r:KnowledgeEntry){
  const {id,rev,date,title,topic,phase,body,checks,doc,section,excerpt}=r
  return {id,rev,date,title,topic,phase,body,checks,doc,section,excerpt}
}
export function knowledgeIntro(ctx:Context,grant:Row){
  const info=library(ctx).records.find(r=>r.id==='intro'&&r.phase==='intro'&&knowledgeReadable(grant,r))
  return info&&publishedEntry(info)
}

export type Subject={item:Row;req?:Row}
export function executionKnowledge(ctx:Context,grant:Row,work:Subject){
  return rankKnowledge(library(ctx).records,grant,work).slice(0,taskKnowledgeLimit).map(publishedEntry)
}
export function readKnowledge(ctx:Context,payload:unknown,resolve:(target:{kind:'requirement'|'task'|'bug'|'maintenance',id:string})=>Subject|undefined){
  if(ctx.actor.kind!=='agent')deny()
  const {agent}=rights(ctx)
  const {phase,id,q,work,offset=0}=knowledgeQuery.parse(payload)
  if(!agent.knowledge?.includes(phase))deny()
  if(work&&phase!=='live')fail(400,'关联工作项只适用于现行业务知识。','INVALID_INPUT')
  let records=library(ctx).records
  if(work){
    const subject=resolve(work)
    if(!subject)return fail(404,'工作项不可用。','NOT_FOUND')
    records=rankKnowledge(records,agent,subject)
  }else records=records.filter(r=>r.phase===phase&&knowledgeReadable(agent,r))
  if(id||q)records=records.filter(r=>(!id||r.id===id)&&(!q||knowledgeMatch(r,q)))
  return {total:records.length,items:records.slice(offset,offset+10).map(publishedEntry)}
}
