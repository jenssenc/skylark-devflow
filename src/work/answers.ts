import {projectHistory} from './history.ts'
import {decisionQueue,parallel} from './brief.ts'
import {previewURL,type Person,type Snapshot,type Requirement} from './model.ts'
import type {Entry} from './history.ts'

export const questions=['谁在等我','哪些可以体验','为什么不能上线','昨天以来的变化','反复返工','可以并行做什么','哪些需要复验','找回归案例','Agent 为何不能领取']
export function answer(data:Snapshot,user:Person,query:string,now=Date.now()){
  const q=query.trim()
  if(!q)return
  const rows:Entry[]=[]
  const identifiers=new Set(q.toUpperCase().split(/[^A-Z0-9-]+/))
  const target=data.requirements.find(r=>identifiers.has(r.id))
  // A work number such as BUG-10 must not select version 1 or 10.
  const hint=q.replace(/[a-z][a-z0-9-]*-[0-9]+/gi,' ')
  const numbers=new Set(hint.match(/[0-9]+(?:[.][0-9]+)*/g))
  const version=data.versions.toSorted((a,b)=>b.name.length-a.name.length)
    .find(v=>/^[0-9.]+$/.test(v.name)?numbers.has(v.name):hint.includes(v.name))?.name
  const reqs=data.requirements.filter(r=>(!target||target===r)&&(!version||r.version===version))
  function add(req:Requirement,detail:string,extra:Partial<Entry>={}){
    rows.push({req,id:req.id,title:req.title,label:req.stage,category:'需求',details:[detail],date:req.updated,...extra})
  }
  if(/等我|待我决策|谁.*等待/.test(q)){
    for(const {d,ready} of decisionQueue(data,user)){
      const r=reqs.find(r=>r.id===d.req)
      if(r)add(r,d.by+' 提问，'+(d.informational?'不影响开发':'答复后预计可继续 '+ready+' 项'),{id:d.id,decision:d,title:d.title,category:'决策'})
    }
    for(const r of reqs)for(const task of r.tasks)if(task.helper===user.name)add(r,task.owner+' 请求协助 · '+task.reason,{id:task.id,title:task.title,task})
  }else if(/可.*体验|可.*预览/.test(q)){
    for(const r of reqs)for(const task of r.tasks){
      const d=task.rounds?.at(-1)
      if(d&&d.build===task.build&&previewURL(d.preview)&&(!d.expiresAt||Date.parse(d.expiresAt)>now)&&!task.pendingImpact&&['待联调','待测试','已完成'].includes(task.state))
        add(r,d.build+' · '+task.state+' · 可打开交付预览',{id:task.id,title:task.title,task,category:'构建'})
    }
  }else if(/上线|发布阻塞/.test(q)){
    for(const v of data.versions.filter(v=>v.state!=='已上线'&&(!version||v.name===version)&&(!target||target.version===v.name))){
      const ids=data.requirements.filter(r=>r.version===v.name).map(r=>r.id)
      const bugs=data.bugs.filter(b=>b.block&&!['已关闭','已撤销'].includes(b.state)&&(!b.req||ids.includes(b.req)))
      const pending=data.requirements.filter(r=>r.version===v.name&&r.stage!=='已验收')
      const missing=[...bugs.map(b=>b.id+' '+b.state),...pending.map(r=>r.id+' '+r.stage)]
      rows.push({category:'版本',id:v.id,title:v.name,label:v.state,route:'versions',details:[missing.length?'待处理 · '+missing.join('、'):'未发现未验收需求或阻塞缺陷，请打开版本核对发布检查']})
    }
  }else if(/昨天|变化|改了什么/.test(q)){
    const since=new Date(now);since.setHours(0,0,0,0);if(!q.includes('今天'))since.setDate(since.getDate()-1)
    for(const r of reqs){
      const logs=r.logs.filter(l=>Date.parse(l.time)>=+since&&!l.action.startsWith('发表讨论'))
      if(logs.length)add(r,logs.length+' 次更新 · '+logs.at(-1)!.action,{tab:2})
    }
  }else if(/返工|反复|修了|修复次数/.test(q)){
    const ids=new Set(q.toUpperCase().match(/\bBUG-\d+\b/g))
    for(const b of data.bugs){
      if(((target||version)&&!reqs.some(r=>r.id===b.req))||(ids.size&&!ids.has(b.id)))continue
      const failed=(b.rounds??[]).filter((x:Record<string,unknown>)=>x.pass===false)
      if(failed.length)rows.push({category:'缺陷',id:b.id,title:b.title,label:b.state,route:'bugs',details:[failed.length+' 轮未通过 · '+failed.at(-1).verdict]})
    }
  }else if(/并行|先做|可以继续/.test(q)){
    const work=parallel(data,user,target)
    for(const {r,t} of work.available.filter(x=>reqs.includes(x.r)))add(r,t.state+' · 可继续',{id:t.id,task:t,title:t.title})
    for(const {r,t,reason} of work.blocked.filter(x=>reqs.includes(x.r)))add(r,'等待 '+reason,{id:t.id,task:t,title:t.title})
  }else if(/回归案例|回归证据/.test(q)){
    return projectHistory(data,'回归案例',target?.id).filter(item=>item.category==='回归案例'&&(!version||item.req?.version===version))
  }else if(/复验|回归|破坏/.test(q)){
    for(const r of reqs)for(const task of r.tasks)if(task.pendingImpact||task.needsReview?.length)
      add(r,task.pendingImpact?'需人工核对影响':'需复验 · '+task.needsReview!.join('、'),{id:task.id,task,title:task.title})
  }else if(/agent.*(领|等待)|不能领取/i.test(q)){
    for(const row of data.automationQueue??[])if(!row.claimable&&row.reason){
      const r=reqs.find(r=>r.id===row.id||r.tasks.some(t=>t.id===row.id))
      if(r)add(r,row.reason,{id:row.id,task:r.tasks.find(t=>t.id===row.id),category:'执行队列'})
    }
  }else return
  return rows
}
