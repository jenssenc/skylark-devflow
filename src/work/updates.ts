import type {QueueItem} from './model'

function rank(item:QueueItem){
  if(item.blocking||item.tab===13)return 0
  if(item.tab===11||item.tab===3||item.tab===6)return 1
  if(item.tab===1&&!item.owner)return 4
  if(item.tab===12)return 3
  return 2
}

// Sort only the aggregate. Preserve the domain order within each tier.
export function prioritize(items:QueueItem[]){
  return items.toSorted((a,b)=>rank(a)-rank(b))
}

export function mergeUpdates<T extends {id:string,type?:string,subject?:string}>(events:T[]){
  const groups=new Map<string,{event:T,count:number}>()
  for(const event of events.toReversed()){
    const area=event.type==='agent.ackDecision'?'decision':(event.type??'').split('.')[0]
    const key=area+'/'+(event.subject||event.id)
    const entry=groups.get(key)
    if(entry)entry.count++
    else groups.set(key,{event,count:1})
  }
  return [...groups.values()].slice(0,40)
}
