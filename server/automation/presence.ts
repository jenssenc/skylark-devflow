import type {ProjectData} from '../core.ts'

// Readiness belongs to the grant under which the instance last registered.
// Rotation advances receipt_floor in the project transaction. Use its revision
// even when the old and new heartbeats arrive within the same millisecond.
export const currentRunnerSql = 'FROM df_agent_runner JOIN df_member USING(project_id,principal_id) '+
  'WHERE active AND offered>=receipt_floor AND project_id=$1 '

// Heartbeats do not update the project revision. Queue reads, timed scans
// and notification delivery must overlay the same live presence snapshot.
export const presenceSql = `(SELECT COALESCE(jsonb_object_agg(ap.principal_id::text,
  jsonb_build_object('clientMode', ap.client_mode, 'lastSeen', ap.last_seen)), '{}'::jsonb)
  FROM df_agent_presence ap WHERE ap.project_id=p.id) AS presence`
export type Presence = Record<string,{clientMode:string,lastSeen:string}>
export function applyPresence(state:ProjectData,presence?:Presence){
  if(!presence)return
  for(const agent of state.agents??[]){
    const live=presence[agent.id]
    if(!live)continue
    const seen=Date.parse(live.lastSeen),stored=Date.parse(agent.lastSeen??'')
    if(!Number.isFinite(seen)||seen<stored)continue
    agent.clientMode=live.clientMode
    agent.lastSeen=new Date(seen).toISOString()
  }
}
