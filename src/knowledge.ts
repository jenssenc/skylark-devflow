// All reading paths use the same scope names. No grant is implied by installing a Skill.
export const knowledgePhases = ['intro','live','plan'] as const
export type KnowledgePhase = typeof knowledgePhases[number]
export const knowledgeLabels = {intro:'项目介绍', live:'现行业务知识', plan:'规划资料'}
export interface KnowledgeContent {
  title:string
  topic:string
  phase:KnowledgePhase
  body:string
  checks:[string,string][]
  doc:string
  section:string
  excerpt:string
  allow:boolean
}
export interface KnowledgeEntry extends KnowledgeContent {
  id:string
  rev:number
  by:string
  date:string
  lesson?:{req:string;fingerprint:string;count:number;sources:string[];replay?:{evidence:string;byId:string;at:string}}
}
export interface KnowledgeDraft extends KnowledgeEntry {draftRev:number; authorId:string}
export interface KnowledgeView {
  records:KnowledgeEntry[]
  history:Record<string,KnowledgeEntry[]>
  drafts:KnowledgeDraft[]
  manage:boolean
}
export function knowledgeFields({title,topic,phase,body,checks,doc,section,excerpt,allow}:KnowledgeContent):KnowledgeContent{
  return {title,topic,phase,body,checks,doc,section,excerpt,allow}
}
// A recurrence can change the evidence without changing the rule. A pure
// withdrawal of access to the published rule must not wait for a new replay.
export function lessonReview(current:KnowledgeEntry|undefined,lesson:KnowledgeEntry['lesson'],content:KnowledgeContent){
  const evidenceChanged=!!lesson&&lesson.fingerprint!==current?.lesson?.fingerprint
  const withdrawal=!!current?.allow&&!content.allow&&!evidenceChanged&&
    JSON.stringify(knowledgeFields({...current,allow:false}))===JSON.stringify(knowledgeFields(content))
  return {evidenceChanged,needsReplay:!!lesson&&!withdrawal}
}
type KnowledgeGrant={knowledge?:readonly string[]}|undefined
export function knowledgeReadable(grant:KnowledgeGrant, entry:KnowledgeContent){
  return !!entry.allow && !!grant?.knowledge?.includes(entry.phase)
}
export function knowledgeMatch(entry:KnowledgeContent,query:string){
  const words=query.toLowerCase().trim().split(/\s+/u)
  const text=[entry.title,entry.topic,entry.body,entry.doc,entry.section,entry.excerpt,...entry.checks.flat()].join(' ').toLowerCase()
  return words.every(word=>text.includes(word))
}

// Preserve short compound names even when the dictionary splits them into
// single characters. Score only published material visible to this grant.
const noise=new Set(['功能','问题','开发','支持','需要','实现','优化','服务','操作','调整','修复','用户','项目','进行','可以','处理','页面','使用','相关','数据','显示','设置','状态','系统','测试','信息','流程','需求','任务','通过','更新','修改','增加','新增','情况','内容','如何','怎么','是否','哪些','失败','异常','无法','错误','返回','订单','详情','查询','检查','列表','点击','保存','客户端','app','bug'])
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase()
export function terms(value:string){
  const parts=new Set<string>()
  for(const chunk of normalize(value).match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9_-]+/gu)??[]){
    if(/^[a-z]/.test(chunk)){
      if(!noise.has(chunk))parts.add(chunk)
      continue
    }
    for(let i=0;i<chunk.length-1;i++){
      const pair=chunk.slice(i,i+2)
      if(noise.has(pair))continue
      parts.add(pair)
      if(i+2<chunk.length&&!noise.has(chunk.slice(i+1,i+3)))parts.add(chunk.slice(i,i+3))
    }
  }
  return parts
}
type SubjectText={title?:string;desc?:string;expect?:string}
export const taskKnowledgeLimit=5
// A published planning-only topic is an exclusion, never a source of execution
// rules. Resolve longer names first, so “跨境配送” doesn't also imply “配送”.
function workTopics(records:KnowledgeEntry[],title:string){
  const names=new Set<string>()
  for(const r of records){
    if(!r.allow||r.phase==='intro'||!r.topic)continue
    const name=normalize(r.topic)
    if(title.includes(name))names.add(name)
  }
  const named=new Set<string>()
  for(const name of [...names].sort((a,b)=>b.length-a.length)){
    if(!title.includes(name))continue
    named.add(name)
    title=title.replaceAll(name,' ')
  }
  return {named,remaining:title}
}

// The preview can supply just a title. Claims can also use details and a parent.
export function rankKnowledge(records:KnowledgeEntry[],grant:KnowledgeGrant,{item,req}:{item:SubjectText;req?:SubjectText}){
  if(!grant?.knowledge?.includes('live'))return []
  const live=records.filter(r=>r.phase==='live'&&knowledgeReadable(grant,r))
  if(!live.length)return []
  const title=normalize([item.title,req?.title].filter(Boolean).join(' '))
  const {named:topics,remaining}=workTopics(records,title)
  if(topics.size){
    const direct=live.filter(r=>topics.has(normalize(r.topic)))
    if(!direct.length)return []
    if(!remaining.trim()&&!item.desc&&!item.expect&&!req?.desc)return direct
  }
  // Score the question separately. A shared part of the topic name is not
  // evidence for a competing rule in another area.
  const focus=terms(remaining.slice(0,1200)),detail=terms([item.desc,item.expect,req?.desc].join(' ').slice(0,3000))
  const topicTerms=[...terms([...topics].join(' '))]
  const hits=live.map(r=>{
    const headline=terms(r.title),topic=terms(r.topic)
    const cases=normalize(r.checks.map(([when])=>when).join(' '))
    const text=normalize([r.body,r.doc,...r.checks.map(([,then])=>then)].join(' '))
    const named=topics.has(normalize(r.topic))
    let primary=0,secondary=0,category=0
    for(const token of focus){
      const specific=token.length>2
      if(headline.has(token))primary+=specific?7:4
      else if(topic.has(token))category+=specific?4:1
      else if(cases.includes(token))primary+=specific?5:2
      else if(secondary<6&&text.includes(token))secondary+=specific?3:1
    }
    // A common topic or a passing mention in the body should not outweigh
    // a direct title match. An exact topic also works on a very short ticket.
    for(const token of headline){
      if(!focus.has(token)&&detail.has(token))primary+=token.length>2?2:1
    }
    // A rule filed under another topic can still answer the question (e.g.
    // billing). A topic fragment alone cannot qualify it for inclusion.
    const related=named||topicTerms.some(token=>!topic.has(token)&&headline.has(token))
    if(named&&(!focus.size||primary>0))category=6
    else if(related&&primary>0)category+=2
    const score=primary+Math.min(category,6)+Math.min(secondary,6)
    return {r,score,related}
  })
  // Prefer evidence in the named area over a coincidental match elsewhere.
  const choices=hits.some(h=>h.related&&h.score>=6)?hits.filter(h=>h.related):hits
  choices.sort((a,b)=>b.score-a.score)
  // Long tickets need more than one coincidental pair. Don't fill spare
  // context slots with distant results when there's a strong match.
  const minimum=Math.max(focus.size>12?10:focus.size>5?6:4,choices[0].score*0.75)
  const ranked=choices.filter(h=>h.score>=minimum).map(h=>h.r)
  // A parent can qualify an otherwise exact task title (e.g. “自助账单导出”
  // above “账单导出”). Only fall back to an explicitly named live topic.
  const exact=normalize(item.title??'').trim()
  return ranked.length||!topics.has(exact)?ranked:live.filter(r=>normalize(r.topic)===exact)
}
