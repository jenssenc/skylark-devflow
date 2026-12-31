type Bug = {id:string,block?:boolean,state?:string,task?:string,req?:string}

type Dependency = {id:string,state:string}

export function dependencyLookup<T extends Dependency = Dependency>() {
  const parents=new WeakMap<readonly T[],Map<string,T>>()
  return (tasks:readonly T[],id:string)=>{
    let index=parents.get(tasks)
    if(!index){
      index=new Map()
      for(const task of tasks){
        if(task.state==='已完成'||!index.has(task.id))index.set(task.id,task)
      }
      parents.set(tasks,index)
    }
    return index.get(id)
  }
}

// One index per parent in this snapshot. Both pending decisions and dependency
// views retain the parent order, including legacy rows with a duplicate ID.
export function taskSelection<T extends Record<string,unknown>>(){
  const indexes=new WeakMap<T[],Map<string,number>>()
  return (tasks:T[],ids?:string[])=>{
    if(!ids?.length)return tasks
    let positions=indexes.get(tasks)
    if(!positions){
      positions=new Map()
      for(const [i,t] of tasks.entries())positions.set(t.id as string,i)
      indexes.set(tasks,positions)
    }
    const selected=new Set(ids)
    if(positions.size!==tasks.length || selected.size*4>=tasks.length)return tasks.filter(t=>selected.has(t.id as string))
    return [...selected].map(id=>positions.get(id)).filter(i=>i!==undefined).sort((a,b)=>a-b).map(i=>tasks[i])
  }
}

export function dependencies(parent:{tasks:readonly Dependency[]},task:{dependsOn?:string[]}) {
  if(!task.dependsOn?.length)return []
  const lookup=dependencyLookup()
  return task.dependsOn.filter(id=>lookup(parent.tasks,id)?.state!=='已完成')
}

export function isBlocking(bug:Bug){
  return !!bug.block && bug.state!=='已关闭' && bug.state!=='已撤销'
}

export function blockerIndex<T extends Bug>(bugs:readonly T[]){
  const project:number[]=[],requirements=new Map<string,number[]>(),tasks=new Map<string,number[]>()
  bugs.forEach((bug,position)=>{
    if(!isBlocking(bug))return
    const key=bug.task||bug.req
    if(!key){project.push(position);return}
    const buckets=bug.task?tasks:requirements
    const positions=buckets.get(key)
    if(positions)positions.push(position)
    else buckets.set(key,[position])
  })
  const has=(req:string,task:string)=>project.length>0||requirements.has(req)||tasks.has(task)
  function forTask(req:string,task:string){
    if(!has(req,task))return []
    const positions=project.concat(requirements.get(req)??[],tasks.get(task)??[])
    return positions.sort((left,right)=>left-right).map(position=>bugs[position])
  }
  return {has,forTask}
}
