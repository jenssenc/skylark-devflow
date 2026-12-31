import type {MentionValue} from '@arc/mention-input/mention-input'
import type {Requirement, Snapshot} from './model'

export type ReferenceKind='需求'|'Bug'|'子任务'
export type WorkReference={id:string,kind:ReferenceKind,title:string,state:string,version:string,owner:string,related:boolean,parent:string,updated:string}

export function projectReferences(data:Snapshot,current:Pick<Requirement,'id'|'version'>){
  const options:WorkReference[]=[]
  const requirements=new Map(data.requirements.map(req=>[req.id,req]))
  for(const req of data.requirements){
    options.push({id:req.id,kind:'需求',title:req.title,state:req.version?req.stage:req.state,version:req.version,
      owner:req.owner||req.author,related:false,parent:'',updated:req.updated??''})
    for(const task of req.tasks)options.push({id:task.id,kind:'子任务',title:task.title,state:task.state,version:req.version,
      owner:task.owner,related:req.id===current.id,parent:req.id,updated:task.updated??req.updated??''})
  }
  for(const bug of data.bugs){
    const req=requirements.get(bug.req)
    options.push({id:bug.id,kind:'Bug',title:bug.title,state:bug.state,version:bug.version||req?.version||'',
      owner:bug.owner||bug.author,related:!!current.id&&bug.req===current.id,parent:bug.req,updated:bug.updated??bug.time??''})
  }
  options.sort((left,right)=>Number(right.related)-Number(left.related)||
    Number(!!current.version&&right.version===current.version)-Number(!!current.version&&left.version===current.version)||
    right.updated.localeCompare(left.updated)||left.id.localeCompare(right.id,'zh',{numeric:true}))
  return new Map(options.map(item=>[item.id,item]))
}

function normalize(text:string){return text.normalize('NFKC').toLowerCase().replace(/[-_#]/g,'')}

export function searchReferences(rows:WorkReference[],query:string){
  const words=normalize(query).trim().split(/\s+/).filter(Boolean)
  if(!words.length)return rows
  const matches=[]
  for(const row of rows){
    const id=normalize(row.id),title=normalize(row.title)
    const info=normalize([row.kind,row.state,row.version,row.owner,row.parent,row.kind==='Bug'?'缺陷':''].join(' '))
    let score=0
    for(const word of words){
      const rank=id===word?100:id.replace(/^\D+/,'')===word?80:id.startsWith(word)?40:title===word?30:
        title.startsWith(word)?20:id.includes(word)?15:title.includes(word)?10:info.includes(word)?1:0
      if(!rank){score=0;break}
      score+=rank
    }
    if(score)matches.push({row,score})
  }
  return matches.sort((left,right)=>right.score-left.score).map(match=>match.row)
}

export function editDraft(draft:MentionValue,text:string,startHint=draft.text.length):MentionValue{
  const previous=draft.text
  if(previous===text)return draft
  let start=0,tail=0
  while(start<startHint&&start<previous.length&&previous[start]===text[start])start++
  while(tail<Math.min(previous.length,text.length)-start&&previous[previous.length-1-tail]===text[text.length-1-tail])tail++
  const end=previous.length-tail,delta=text.length-previous.length
  const original=previous.slice(start,end)
  const contained=original?text.slice(start,text.length-tail).indexOf(original):-1
  const mentions=draft.mentions.flatMap(mark=>{
    if(mark.end<=start)return [mark]
    if(mark.start>=end)return [{...mark,start:mark.start+delta,end:mark.end+delta}]
    if(contained<0||mark.start<start||mark.end>end)return []
    return [{...mark,start:mark.start+contained,end:mark.end+contained}]
  })
  return {text,mentions}
}

export function insertReference(draft:MentionValue,id:string,start:number,end:number){
  const token='#'+id
  const next=editDraft(draft,draft.text.slice(0,start)+token+' '+draft.text.slice(end),start)
  const mark={kind:'channel' as const,id,label:id,start,end:start+token.length}
  const mentions=next.mentions.filter(existing=>existing.end<=start||existing.start>=mark.end)
  return {text:next.text,mentions:[...mentions,mark].sort((left,right)=>left.start-right.start)}
}
