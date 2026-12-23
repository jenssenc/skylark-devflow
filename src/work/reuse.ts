import {evidenceGap,reviewCriteria} from './relations.ts'
import type {Requirement,Task,Entity} from './model.ts'

type RecordTitle={title:string}
const plain=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const grams=(text:string)=>new Set([...text].slice(1).map((c,i)=>text[i]+c))
function similarity(a:string,b:string){
  if(a===b)return 1
  if(Math.min(a.length,b.length)<4)return 0
  if(a.includes(b)||b.includes(a))return Math.min(a.length,b.length)/Math.max(a.length,b.length)
  const x=grams(a),y=grams(b)
  return 2*[...x].filter(c=>y.has(c)).length/(x.size+y.size)
}
export function similar<T extends RecordTitle>(title:string,rows:T[],limit=3){
  const q=plain(title)
  if(q.length<4)return []
  return rows.flatMap(row=>{const score=similarity(q,plain(row.title));return score>=0.64?[{row,score}]:[]})
    .sort((a,b)=>b.score-a.score).slice(0,limit).map(({row})=>row)
}
export function differences(r:Requirement,bugs:Entity[]){
  const rows:{task:Task,reason:string}[]=[]
  const shared=new Map<string,{task:Task,value:string}[]>()
  const unresolved=bugs.filter(b=>b.reportedBuild&&!['已关闭','已撤销'].includes(b.state))
  for(const task of r.tasks){
    const d=task.rounds?.at(-1)
    if(!d)continue
    if(d.build!==task.build||d.code!==task.code||d.round!==task.round){
      rows.push({task,reason:'当前任务与最近一轮的提交或构建不一致'});continue
    }
    const pending=task.pendingImpact?'交付依据变化，影响范围待人工复核':evidenceGap(task,r.scopeRevision??1,r)
    if(d.pass===false&&d.verdict)rows.push({task,reason:d.build+' · 验证未通过 · '+d.verdict})
    else if(pending&&pending!==task.state)rows.push({task,reason:(task.build||'当前构建')+' · '+pending})
    const applicable=new Set(reviewCriteria(r,task))
    for(const basis of d.basis??[]){
      if(!applicable.has(basis.criterion))continue
      if(basis.code!==d.code||basis.build!==d.build){
        rows.push({task,reason:basis.criterion+' · 验收依据与交付不一致'});continue
      }
      for(const type of ['api','schema'] as const){
        // Compare only the same named contract under a shared acceptance term.
        // Different API names or free-form notes are independent evidence.
        const matched=/^([\w./-]+)@([\w.+-]+)$/.exec(basis[type]??'')
        if(!matched)continue
        const key=[basis.criterion,type,matched[1]].join('\0')
        if(!shared.has(key))shared.set(key,[])
        shared.get(key)!.push({task,value:matched[2]})
      }
    }
    for(const bug of unresolved)if(bug.task===task.id&&bug.reportedBuild===task.build){
      rows.push({task,reason:bug.id+' · 当前构建仍有未关闭缺陷'})
    }
  }
  for(const [key,items] of shared){
    if(new Set(items.map(i=>i.value)).size<2)continue
    const [term,kind,name]=key.split('\0')
    rows.push({task:items[0].task,reason:term+' · '+(kind==='api'?'接口':'数据结构')+' '+name+' 版本有差异 · '+items.map(i=>i.task.id+' '+i.value).join('、')})
  }
  return rows
}

type Round={round:number;build?:string;code?:string;by:string;byId?:string;pass?:boolean;verdict?:string;tester?:string;testerId?:string;testedAt?:string}
export function regressions(rounds:Round[]){
  return rounds.filter(r=>r.pass===true&&!!(r.build||r.code)&&!!r.by&&!!r.verdict&&!!r.tester&&r.tester!==r.by&&(!r.byId||r.testerId!==r.byId)&&!!r.testedAt)
}
