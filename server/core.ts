import { randomUUID } from 'node:crypto'
import type { Actor, ProjectData } from '../src/types.ts'
export type { Actor, ProjectData, Role } from '../src/types.ts'
export { emptyData } from '../src/types.ts'
export interface Context {
  data: ProjectData
  actor: Actor
  now: string
  prefix: string
  projectId: string
  // Matched by the project transaction, never supplied by a work command.
  confirmedRunner?: string
  inspection?:{reason:string,code?:'RUNNER_REPLACED'|'RUNNER_NOT_READY',instanceRequired?:boolean}
  // A management read may explain a wait, but the instance list is not project data.
  runnerInstances?: Awaited<ReturnType<typeof import('./automation/runners.ts').runnerList>>
  // Ephemeral operator configuration. Never persisted in the project state.
  unavailableTargets?: Set<string>
  // A signed change of base may precede its registration on the execution host.
  rebuildTargets?: Map<string,{base:string,eventId:string,runId:string}>
  // Read-only preference for automatic pickup, never an assignment or a grant.
  pickupWait?: (candidate:import('./automation/queue.ts').Candidate, worker:string, base:string)=>string
  emit: (type:string, detail:any)=>void
  dispatch: (type:string,p:any)=>any
}
export function fail(status:number, message:string,code='REQUEST_FAILED'): never {
  throw Object.assign(new Error(message),{status,statusCode:status,code})
}
export function uid():string {return randomUUID()}
export function nextId(data:ProjectData,prefix:string):string {
  const found=new Set<string>()
  for(const key of ['requirements','proposals','bugs','decisions','maintenance','versions','releases','skills','files']) {
    for(const item of data[key] || []) {
      found.add(item.id)
      if(key==='requirements') for (const t of item.tasks || []) found.add(t.id)
    }
  }
  if(!Number.isSafeInteger(data.nextNumber)||data.nextNumber<1) data.nextNumber=1
  let id:string
  do { id=prefix+'-'+data.nextNumber++ } while(found.has(id))
  return id
}
