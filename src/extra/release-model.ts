import {type RoleInput,permitsDuty} from '../roles.ts'
import {can,eligibleMember,iso,ref,type Revision} from './model.ts'
import type {Member, ProjectData} from '../types.ts'

type Signature={by:string;byId?:string;time:string;noteRevision:number}
export type Version=Revision & {
  name:string;state:string;date:string;note:string;noteRevision:number;confirmations?:Signature[];signers?:string[];signerIds?:string[]
  release?:string;build?:string;history?:{from:string;to:string;by:string;time:string;reason?:string;release?:string;build?:string}[]
  noteHistory?:{note:string;noteRevision:number;confirmations:Signature[];by:string;time:string}[]
}
type ProbeResult='passed'|'failed'|'unknown'
export type RuntimeObservation={at:string,build:string,health:ProbeResult,probe:ProbeResult}
export type GateResult={
  ready:boolean;archived?:boolean;releaseId?:string;build?:string
  rollouts?:{id:string,runId:string,scopeRevision:string,action:'merge'|'release'|'rollback',reason:string,build:string,code:string,grantExpiresAt?:string,
    observations?:{acceptedAt?:string,deployment?:RuntimeObservation,rollback?:RuntimeObservation,registeredAt?:string,visibleAt?:string},
    lastResult?:{action:'merge'|'release'|'rollback',at:string,state:'confirmed'|'absent'|'review',operationId?:string},
    environment:string,target:string,rollbackBuild?:string,approval?:{id:string,expiresAt:string,started:boolean,revoked:boolean,operationId?:string}}[]
  checks:{key:string;label:string;ok:boolean;detail:string;ids:string[];recheckIds?:string[]}[]
  requirements:string[];scopeRevision:string;noteRevision:number
}
export type StageAction={state:string;label:string;description:string;repeat?:boolean}
type Manifest={id:string;versionId:string;build:string;requirements?:string[];details?:unknown[];confirmations?:Signature[];noteRevision?:number}
export const acceptsRelease=(v:Version)=>v.state==='进行中' || v.state==='待发布'
export function mayConfirm(v:Version,m:Member) {
  if(!acceptsRelease(v) || m.kind!=='human' || !eligibleMember(m))return false
  if(!v.signers?.length)return can(m,'release')
  const index=v.signers.indexOf(m.name)
  return index>=0 && (!v.signerIds || v.signerIds[index]===m.id)
}
export function currentConfirmations(v:Version,members:Member[]) {
  return (v.confirmations??[]).filter(c=>c.noteRevision===v.noteRevision && (!acceptsRelease(v) || members.some(m=>
    m.name===c.by && (c.byId ? m.id===c.byId : !v.signerIds) && mayConfirm(v,m))))
}
export function versionControls(v:Version,role:RoleInput,releases:Manifest[],members?:Member[]) {
  const manage=can(role,'pm','release')
  const publish=permitsDuty(role,'publish','release')
  const previous=releases.find(r=>r.versionId===v.id && r.id===v.release && r.build===v.build)
  const unavailable=(v.signers ?? []).filter((name,index)=>{
    if (!members || !previous) return false
    const signer=previous.confirmations?.find(c=>c.by===name && c.noteRevision===previous.noteRevision)
    const id=v.signerIds?.[index]??signer?.byId
    return !members.some(m=>m.kind==='human' && eligibleMember(m) && m.name===name && (!id || m.id===id))
  })
  const repeatable=!!(previous?.requirements?.length && previous.details?.length && !unavailable.length)
  const actions:StageAction[]=[]
  if (manage && v.state==='草拟') actions.push({state:'进行中',label:'开始版本',description:'将开放需求排期与须知签收。'})
  if (manage && v.state==='进行中') actions.push({state:'待发布',label:'转为待发布',description:'准备核对发布范围、独立验证和须知签收。登记前仍须通过发布检查。'})
  if (manage && v.state==='已上线') {
    if (publish && repeatable) actions.push({state:'待发布',label:'准备再次登记',repeat:true,description:'将清空本轮签收。上次登记与提案复盘保持不变，新构建需重新签收并核对全部发布条件。'})
    actions.push({state:'复盘',label:'归档复盘',description:'归档后不能再登记新构建。各次发布明细仍可查看，提案复盘需分别记录。'})
  }
  return {actions,repeatable,unavailable,edit:publish && (v.state==='草拟' || acceptsRelease(v)),publish:publish && acceptsRelease(v)}
}

// A new blocker or revised delivery may leave the version revision unchanged.
// This is only an invalidation hint. The release command uses the server's scopeRevision.
export function gateInputs(v:Version,data:Pick<ProjectData,'requirements'|'decisions'|'bugs'|'members'>&
  Partial<Pick<ProjectData,'agents'|'policies'|'itemPolicies'>>) {
  const scope=data.requirements.filter(r=>r.version===v.name)
  const reqs=new Set(scope.map(r=>r.id))
  const tasks:Revision[]=scope.flatMap(r=>r.tasks ?? [])
  const ids=new Set(tasks.map(t=>t.id))
  const signatures=new Set([...(v.signers ?? []),...(v.confirmations ?? []).map(c=>c.by)])
  // Hosted grants can change without editing the release. Ignore heartbeats,
  // budgets on unrelated work and all Agent settings for manual releases.
  const hosted=scope.filter(r=>r.executionSummary?.production)
  const controlled=new Set(hosted.flatMap(r=>[r.id,...(r.tasks??[]).map((t:Revision)=>t.id)]))
  for(const bug of data.bugs)if(controlled.has(bug.req)||controlled.has(bug.task))controlled.add(bug.id)
  const grants=hosted.length?[data.policies?.[0]?.revision,
    data.itemPolicies?.filter((p:Revision)=>controlled.has(p.id)).map(ref),
    data.agents?.filter(a=>a.capabilities?.includes('maintain')).map(a=>[a.id,a.expiresAt,a.revokedAt,a.disabled])]:undefined
  // Hosted observations may change without a requirement revision.
  return JSON.stringify([scope.map(ref),tasks.map(ref),grants,scope.flatMap(r=>r.executionSummary?.hosted?[r.executionSummary.hosted]:[]),
    data.bugs.filter(b=>(!b.req && !b.task) || reqs.has(b.req) || ids.has(b.task)).map(ref),
    data.decisions.filter(d=>reqs.has(d.req) && d.state==='待决策').map(ref),
    data.members.filter(m=>signatures.has(m.name)).map(m=>[m.id,m.name,m.role,m.roles,m.kind,eligibleMember(m)])])
}

export function releasePayload(v:Version,gate:GateResult,rows:Manifest[],fields:Record<string,string>) {
  if (!acceptsRelease(v) || !gate.ready || gate.archived || gate.noteRevision!==v.noteRevision) throw new Error('请重新检查当前版本与须知修订')
  const build=fields.build?.trim()
  if (!build) throw new Error('请填写实际发布构建')
  if (rows.some(r=>r.versionId===v.id && r.build===build)) throw new Error('该构建已登记，请查看原登记或填写新的构建标识')
  if (![fields.rollback,fields.published].every(s=>s==='yes'||s==='on')) throw new Error('请核对实际发布事实和回退步骤')
  return {...ref(v),build,scopeRevision:gate.scopeRevision,requirements:gate.requirements,noteRevision:gate.noteRevision,
    rollbackChecked:true,published:true,
    visibleAt:fields.visibleAt?iso(fields.visibleAt):undefined,audience:fields.audience,flags:fields.flags,
    migration:fields.migration,rollbackEvidence:fields.rollbackEvidence}
}
