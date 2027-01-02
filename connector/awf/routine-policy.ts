import {lstat} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {z} from 'zod'
import {commitId,id} from '../../server/automation/contract.ts'
import {ApiError,type Json} from '../api.ts'
import {checkProgram} from './delivery-program.ts'
import {contains,digest,loadBytes} from './files.ts'
import type {OrderConfig} from './settings.ts'

const sha256=z.string().regex(/^[0-9a-f]{64}$/)
const pinned=z.strictObject({program:z.string().refine(isAbsolute),sha256})
const instant=z.iso.datetime({offset:true})
export const routinePolicy=z.strictObject({enabled:z.literal(true),url:z.url(),project:z.uuid(),agentId:z.uuid(),expiresAt:instant,
  ruleId:id,version:id,end:id,check:pinned,repair:pinned.optional(),regression:pinned.optional()})
export type RoutinePolicy=z.infer<typeof routinePolicy>
export const routineRef=z.strictObject({ruleId:id,occurrence:z.int().positive(),dueAt:instant,repair:z.boolean(),version:id,end:id})
const binding=z.strictObject({ruleId:id,version:id,end:id,base:commitId})
// Literal Git tree entries only. Programs have no filesystem, process, network
// or credential access. They receive just the selected, bounded text blobs.
const file=z.string().max(240).regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_. -]*)*$/u)
  .refine(f=>f.normalize('NFC')===f&&!f.split('/').some(s=>/[. ]$/.test(s))&&
    !/(?:^|[/_.-])(?:secrets?|auth|passwords?|credentials?|keys?|tokens?|private|env|node_modules)(?:[/_.-]|$)|\.(?:key|pem|p12|pfx|crt|der)$/i.test(f))
const test=z.discriminatedUnion('test',[
  z.strictObject({file,test:z.enum(['nonempty','json','lf','final-newline','trim-lines'])}),
  z.strictObject({file,test:z.literal('sha256'),value:sha256}),
  z.strictObject({file,test:z.enum(['contains','excludes']),value:z.string().min(1).max(4096)}),
])
const program={protocol:z.literal('awf-routine/1'),scope:binding}
const checker=z.strictObject({...program,checks:z.array(test).min(1).max(128)})
const fixer=z.strictObject({...program,changes:z.array(z.strictObject({file,before:sha256,after:sha256,
  text:z.string().min(1).max(128000).refine(v=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(v)&&
    Buffer.from(v).toString('utf8')===v)})).min(1).max(16)})
export type RoutineCheck=z.infer<typeof test>
export type RoutineChange=z.infer<typeof fixer>['changes'][number]
// Use the same byte ordering when sealing a check and when reopening the
// journal. A resumed Worker only verifies proofs, never reruns a repair.
export function routineProof(stage:string,checks:RoutineCheck[],files:{file:string,sha256:string}[],passed:boolean[]){
  if(!checks.length||passed.length!==checks.length||passed.some(flag=>typeof flag!=='boolean'))throw denied()
  const sources=files.map(({file,sha256})=>({file,sha256}))
  const results=checks.map(({file,test},i)=>({file,test,pass:passed[i]}))
  const proof={stage,sources,results,program:digest(JSON.stringify(checks))}
  return {...proof,hash:digest(JSON.stringify(proof))}
}
const denied=()=>new ApiError(409,'ROUTINE_POLICY','请核对周期维护的本机批准范围、检查程序、修复依据及有效期')

// Even a locally registered replacement must stay in non-executable, bounded
// content. Code, schema, API, dependencies and migrations require a decision.
export const privateData=/(?:dfa_[a-z0-9_-]{20,}|Bearer\s+[\w.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i
export function editable(name:string,text?:string){
  // 接口定义 and 数据库迁移 need no separators. Treat adjacent Han text as
  // a word boundary for mixed names such as 订单API定义 and 支付Schema.
  if(/接口|[迁遷]移|数据库|資料庫/u.test(name))return false
  const words=name.replace(/\p{Script=Han}+/gu,'-')
    .replace(/([A-Z]+)([A-Z][a-z])/g,'$1-$2').replace(/([a-z\d])([A-Z])/g,'$1-$2')
  if(text!==undefined&&privateData.test(text)||/(?:^|\/)CMakeLists\.txt$/i.test(name)||
     /(?:^|[/_. -])(?:requirements?|constraints?)(?:[/_. -]|$)/i.test(words)&&/\.txt$/i.test(name))return false
  if(/\.properties$/i.test(name)&&(
     /(?:^|[/_. -])(?:application|bootstrap|settings|gradle|maven|logging|log4j\d*)(?:[/_. -]|$)/i.test(words)||
     !/(?:^|\/)(?:messages?|translations?|strings?|labels?|i18n|l10n|locales?)(?:[/_. -]|$)/i.test(words)))return false
  return /\.(?:md|txt|csv|strings|properties|json)$/i.test(name)&&
    !/(?:^|[/_. -])(?:api|openapi|swagger|graphql|contracts?|interfaces?|schemas?|migrat\w*|database|db|sql|package|lock|config|manifest|tsconfig|workflows?|polic\w*|agents|claude)(?:[/_. -]|$)/i.test(name+'/'+words)&&
    (!name.toLowerCase().endsWith('.json')||/(^|\/)(?:locales?|i18n|translations?|copy|messages|content|l10n)\//i.test(name))
}
export async function approvedPrograms(c:OrderConfig,path:string){
  try{
    const p=c.routine
    if(!p||Date.parse(p.expiresAt)<=Date.now()||!c.profile.ends.includes(p.end)||p.regression&&!p.repair)throw denied()
    const excluded=[c.source,c.root,c.store,...(c.capacity?[c.capacity.directory]:[])]
    if(excluded.some(d=>contains(d,path)))throw denied()
    const used=new Set<string>()
    async function load<T extends typeof checker|typeof fixer>(ref:z.infer<typeof pinned>,schema:T):Promise<z.infer<T>>{
      if(used.has(ref.program))throw denied()
      used.add(ref.program)
      const stat=await lstat(ref.program)
      if(!stat.isFile()||stat.size>512*1024||stat.nlink!==1)throw denied()
      await checkProgram(ref,path,excluded,false)
      const bytes=await loadBytes(ref.program,true,512*1024)
      if(!bytes||digest(bytes)!==ref.sha256)throw denied()
      const result=schema.parse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes)))
      const {scope}=result
      if(scope.base!==c.profile.base||scope.ruleId!==p!.ruleId||scope.end!==p!.end||scope.version!==p!.version)throw denied()
      return result as z.infer<T>
    }
    const {checks}=await load(p.check,checker)
    const changes=p.repair?(await load(p.repair,fixer)).changes:[]
    const regression=p.regression?(await load(p.regression,checker)).checks:[]
    const initial=new Set(checks.map(row=>row.file))
    const files=[...new Set([...initial,...regression.map(row=>row.file)])]
    if(files.length>32||new Set(files.map(f=>f.toLowerCase())).size!==files.length||
       new Set(changes.map(row=>row.file)).size!==changes.length||changes.some(row=>
         row.before===row.after||digest(row.text)!==row.after||Buffer.byteLength(row.text)>128000))throw denied()
    // Read only the declared checks. A well-formed replacement for another
    // file can never match the failed set and goes to advice before repair.
    return {checks,changes,regression,files}
  }catch{throw denied()}
}
export function validateRoutine(c:OrderConfig,context:Json,run:Json,workspace:string){
  const p=c.routine,f=context.workflow,s=context.scope,r=context.run
  const target=routineRef.safeParse(f?.routine)
  if(!p||!target.success||!p.enabled||Date.parse(p.expiresAt)<=Date.now()||p.project!==context.project?.id||
     p.agentId!==s?.actorId||!s.capabilities?.includes('maintain')||f.step!=='maintain'||f.template?.kind!=='maintenance'||
     ![1,2].includes(f.template.version)||f.incident||f.base!==c.profile.base||f.repository!==c.profile.repository||f.environment!==c.profile.environment||
     r?.id!==run.id||r?.workId!==run.workId||r?.workRevision!==run.workRevision||r?.kind!=='maintenance'||r.action!=='maintain'||
     s.id!==r.id||s.workId!==r.workId||s.workRevision!==r.workRevision||s.workspace!==workspace||s.maxCost!=null||
     c.profile.steps.length!==1||c.profile.steps[0]!=='maintain'||c.profile.client!=='routine-worker'||
     c.profile.routine?.ruleId!==p.ruleId||c.profile.routine.repair!==!!p.repair)throw denied()
  const value=target.data
  if(value.ruleId!==p.ruleId||value.version!==p.version||value.end!==p.end||!c.profile.ends.includes(value.end)||
    Date.parse(value.dueAt)>Date.now()||value.repair&&!p.repair)throw denied()
  return value
}
