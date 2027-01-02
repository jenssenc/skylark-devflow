import {realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {z} from 'zod'
import {commitId,note,operationId} from '../../server/automation/contract.ts'
import {ApiError,type Json} from '../api.ts'
import {absent,bindWorkspace,checkPrivateDir,checkoutIdentity,digest,loadBytes,loadJson,missing,unsafe} from './files.ts'
import {readBundle,previewKey,readPreviewPage,readSite} from './artifacts.ts'
import {checkRestoration,PreviewError} from './preview-restore.ts'
import {checkBase} from './preflight.ts'
import {checksumFile} from './delivery-program.ts'
import {canonical} from './observations.ts'
import {approvedPrograms,editable,routineProof} from './routine-policy.ts'
import {routineRepo} from './routine-repo.ts'
import {localConfiguration,type OrderConfig,type OrderLocal} from './settings.ts'
import {confirmSubmission,confirmVerification,confirmWorktree,interruption,interruptionNotice} from './transient.ts'
import {assistanceFor,checkComposition,sourceBuilds,sourceInputs} from './workflow.ts'
import {worktreeSummary} from './recovery.ts'
import {meterStatus} from './meter.ts'
import {verifyWait} from './wait-draft.ts'
import {diagnosticPolicy,incidentChanges,incidentSnapshot} from './advisory.ts'

const work=z.string().regex(/^job-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
const sha=z.string().regex(/^[a-f0-9]{64}$/)
const wait=z.strictObject({command:z.enum(['decision.create','task.assist']),head:commitId,prepared:sha.optional(),digest:sha.optional(),held:z.boolean().optional()})
const instant=z.iso.datetime({offset:true})
const template=z.object({kind:z.enum(['requirement','bug','incident','maintenance']),version:z.union([z.literal(1),z.literal(2)])})
const blocked=(operationId?:string)=>new ApiError(409,'RECOVERY_REQUIRED','原工作区、依据、提交包或运行版本无法核对，已保留现场',operationId)
export type LocalRecord={project:string,agent:string,workspace:string,worker:string,run?:string,round?:number,contentId?:string,checkout?:string,browser?:boolean,
  workId?:string,step?:string,base?:string,template?:z.infer<typeof template>,evidenceHash?:string,ready?:{id:string,hash:string}}

export async function localEvidence(root:string,workspace:string){
  const dir=join(root,work.parse(workspace))
  if(await realpath(dir)!==dir)throw unsafe()
  const bytes=await loadBytes(join(dir,'evidence.json'),true,4*1024*1024)
  if(!bytes)return
  const value:Json=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes))
  return {value,hash:digest(bytes)}
}
function matches(row:LocalRecord,value:Json,hash:string){
  return (!row.evidenceHash||row.evidenceHash===hash)&&value.id===row.run&&value.workId===row.workId&&
    value.round===row.round&&value.contentId===row.contentId&&value.project===row.project&&value.step===row.step&&
    (!row.base||row.base===value.base)&&(!value.workspace||value.workspace===row.workspace)&&(!row.checkout||row.checkout===value.checkout)&&
    (!row.template||row.template.kind===value.template?.kind&&row.template.version===value.template?.version)
}

// The pending operation is not a second source of truth. Reopen its original
// bytes and, on recovery, the actual inputs it attested to before submission.
async function artifacts(c:OrderConfig,v:Json,history:boolean,inputs:boolean){
  const {store}=c
  const runId=z.uuid().parse(v.id)
  if(inputs)for(const source of v.inputs??[]){
    if(source.manual===true&&source.fromSource===true)await checkBase(c.source,commitId.parse(source.code),{PATH:process.env.PATH??'',LANG:'C'})
    else await readBundle(store,commitId.parse(source.code),sha.parse(source.build))
  }
  if(v.bundleDigest)await readBundle(store,commitId.parse(v.code),sha.parse(v.bundleDigest))
  if(v.provider==='routine-worker'&&v.archived)await readBundle(store,commitId.parse(v.code),sha.parse(v.build),true)
  if(v.previewKey){
    const site=await readSite(store,v.previewKey,{code:v.code,build:v.build,manifest:v.manifest,expiresAt:v.expiresAt},history)
    if(v.digest&&v.digest!==v.build&&await checksumFile(join(store,'artifact-'+runId))!==sha.parse(v.digest))throw unsafe()
    return site
  }
}
// A conflict can stop the merge at the responsible task. All other successful
// results must attest to every input in order, including any inherited fixes.
function verifyInputs(context:Json,item:Json,v:Json,terminal:Json){
  const flow=context.workflow,actual=v.inputs??[]
  if(!Array.isArray(actual))throw unsafe()
  if(!actual.length&&terminal.command==='task.resume'&&terminal.payload.declined===true)return
  const expected=sourceInputs(context,item.code)
  const builds=sourceBuilds(context,item)
  let count=0
  const conflict=terminal.rework&&terminal.category==='conflict'&&flow.step==='integrate'
  const failed=conflict&&flow.sources.find((s:Json)=>s.kind==='task'&&s.id===terminal.rework.task)
  if(conflict&&(!failed||terminal.rework.manifest!==flow.manifest||
    flow.sources.filter((s:Json)=>s.kind==='task'&&s.code===failed.code).length!==1))throw unsafe()
  for(const [code,manual] of expected){
    const entry=actual[count++]
    // A manually submitted verification saves its own checked bundle. Other
    // manual inputs are re-read from the approved source on recovery.
    const fromSource=manual&&flow.step!=='verify'
    if(entry?.code!==code||(entry.manual??false)!==manual||(entry.fromSource??false)!==fromSource||
       !fromSource&&!sha.safeParse(entry.build).success||
       !manual&&builds.has(code)&&builds.get(code)!==entry.build)throw unsafe()
    if(failed&&code===failed.code)break
  }
  if(actual.length!==count)throw unsafe()
  if(flow.step==='verify'&&(v.tested?.round!==item.round||v.tested.build!==item.build||
    !flow.manualSubmission&&actual[0]?.build!==item.build))throw unsafe()
}

async function verifyRoutine(c:OrderConfig,file:string,v:Json,terminal:Json,flow:Json,recovered:boolean){
  const target=flow.routine,policy=c.routine,summary=terminal.payload?.routine
  if(!target||!policy||v.provider!=='routine-worker'||v.repository!==c.profile.repository||v.ruleId!==target.ruleId||
    v.occurrence!==target.occurrence||v.dueAt!==target.dueAt||v.version!==target.version||v.end!==target.end||
    v.programs?.check!==policy.check.sha256||v.programs.repair!==policy.repair?.sha256||v.programs.regression!==policy.regression?.sha256||
    !Array.isArray(v.checks)||!v.checks.length||v.checks.length>2)throw unsafe()
  const {checks,regression,files,changes}=await approvedPrograms(c,file)
  const [first,again]=v.checks
  const sources=recovered?await routineRepo(c.root,c.source,c.profile.base).read(files):first.sources
  const proof=routineProof('基线检查',checks,sources,first.results.map((r:Json)=>r.pass))
  if(canonical(first)!==canonical(proof)||!terminal.payload.evidence.includes(proof.hash))throw unsafe()
  const failed=new Set(proof.results.filter(r=>!r.pass).map(r=>r.file))
  if(again){
    if(!target.repair||!policy.repair||!failed.size||changes.length!==failed.size||changes.some(change=>
      !failed.has(change.file)||!editable(change.file,change.text)||!proof.sources.some(s=>s.file===change.file&&s.sha256===change.before)))throw unsafe()
    const revised=proof.sources.map(s=>({file:s.file,sha256:changes.find(change=>change.file===s.file)?.after??s.sha256}))
    const rerun=routineProof('独立回归',[...checks,...regression],revised,again.results.map((r:Json)=>r.pass))
    if(canonical(again)!==canonical(rerun))throw unsafe()
  }
  if(terminal.command==='maintenance.investigate'){
    if(!failed.size||v.archived||summary||again&&again.results.every((r:Json)=>r.pass))throw unsafe()
    return
  }
  if(terminal.command!=='maintenance.complete'||!summary||summary.ruleId!==target.ruleId||summary.occurrence!==target.occurrence||
    !summary.checkEvidence.includes(proof.hash)||summary.check!==(failed.size?'failed':'passed'))throw unsafe()
  if(failed.size){
    if(!again||!v.archived||v.code!==summary.repair?.code||v.build!==summary.repair?.build||
      !summary.regression?.pass||summary.regression.code!==v.code||summary.regression.build!==v.build||
      !summary.regression.evidence.includes(again.hash)||!again.results.every((r:Json)=>r.pass))throw unsafe()
  }else if(again||v.archived||summary.repair||summary.regression)throw unsafe()
}

// A zero exit from prepare is not a test result. Match the commands from
// the original, pinned configuration, including the browser step at pickup.
function verifyChecks(c:OrderConfig,row:LocalRecord,v:Json,terminal:Json){
  const integrate=terminal.command==='workflow.integrate'
  const verify=['task.verify','bug.retest','workflow.review'].includes(terminal.command)
  const delivery=terminal.type==='report'||terminal.command==='bug.fix'
  if(!integrate&&!verify&&!delivery&&!terminal.draft)return
  if(!integrate&&(v.exitCode!==0||v.blockReason||v.provider!==c.provider))throw unsafe()
  if(delivery&&(!note.safeParse((terminal.payload??terminal).evidence).success||
    terminal.type==='report'&&terminal.tests?.status!=='passed'))throw unsafe()
  if(!Array.isArray(v.checks)||!row.step)throw unsafe()
  const expected:[string,string[]|undefined][] = integrate?[['compile',c.build],['test',c.test]]:[[row.step,c.test]]
  if(verify&&(row.browser??c.profile.browser))expected.push([row.step,c.browserTest])
  const checks=v.checks
  if(checks[0]?.step==='prepare')expected.unshift(['prepare',c.prepare])
  if(checks.length!==expected.length)throw unsafe()
  for(const [i,[step,argv]] of expected.entries()){
    const check=checks[i]
    if(!argv||check?.step!==step||check.command!==digest(JSON.stringify(argv))||check.signal!=null||
      !Number.isSafeInteger(check.status)||check.status<0||step==='prepare'&&check.status!==0)throw unsafe()
  }
  if(terminal.draft&&checks.at(-1).status===0)throw unsafe()
}

// A restricted claim has no current execution context. Check only the
// original physical inputs and checks, without reconstructing a grant.
export async function verifyRejection(local:OrderLocal,row:LocalRecord,terminal:Json){
  try{
    const {settings:c,fingerprint}=await localConfiguration(local.file)
    if(fingerprint!==local.fingerprint||!c.profile.steps.includes('verify')||!row.base||
      !await bindWorkspace(c,row.project,local.platform,true))throw unsafe()
    if(c.upstream){
      if(!c.upstream.approvedBases.includes(row.base)||!(Date.parse(c.upstream.expiresAt)>Date.now()))throw unsafe()
      await checkBase(c.source,row.base,{PATH:process.env.PATH??'',LANG:'C'},c.upstream.target)
    }else if(c.profile.base!==row.base)throw unsafe()
    const proof=await localEvidence(c.root,row.workspace)
    if(!row.evidenceHash||!proof||!matches(row,proof.value,proof.hash))throw unsafe()
    const v=proof.value,p=terminal.payload,input=v.inputs?.[0]
    if(v.outcome!=='task.verify'||v.workspace!==row.workspace||v.tested?.build!==p.build||
      v.tested.round!==p.round||v.inputs?.length!==1||input?.code!==v.tested.code||input.fromSource||
      p.code!==undefined&&p.code!==v.tested.code||!input.manual&&input.build!==p.build||
      (terminal.improvement?digest(canonical(terminal.improvement)):undefined)!==v.improvement)throw unsafe()
    verifyChecks(c,row,v,terminal)
    await readBundle(c.store,commitId.parse(input.code),sha.parse(input.build))
    await confirmVerification(c.root,row.workspace,v.tested.code,sha.parse(v.checkout))
  }catch{throw blocked(row.ready?.id)}
}

export async function verifyResult(local:OrderLocal,row:LocalRecord,terminal:Json,context:Json,recovered:boolean,item:Json){
  const failure=terminal.type==='fail'&&!terminal.draft&&!terminal.rework&&!terminal.interruption
  try{
    const c=local.settings,proof=await localEvidence(c.root,row.workspace)
    // A failed start may have no evidence. It can report failure, never
    // elapsed work, without a matching sealed record.
    if(failure&&!row.evidenceHash)return
    if(!proof||!row.evidenceHash||!matches(row,proof.value,proof.hash)||row.ready?.hash!==digest(JSON.stringify(terminal)))throw unsafe()
    const v=proof.value,body=terminal.payload??terminal,flow=context.workflow
    if(v.outcome!==(terminal.command??terminal.type)||v.manifest!==flow.manifest||context.contentId!==row.contentId)throw unsafe()
    const activeMs:number|undefined=Number.isSafeInteger(v.activeMs)&&v.activeMs>0?v.activeMs:undefined
    if(failure)return {activeMs}
    if((terminal.improvement?digest(canonical(terminal.improvement)):undefined)!==v.improvement)throw unsafe()
    const {settings:current,fingerprint}=await localConfiguration(local.file)
    if(fingerprint!==local.fingerprint)throw unsafe()
    if(Object.hasOwn(flow,'restorePreview')||v.restoration!==undefined||v.restoreFrom!==undefined||body.restoreFrom!==undefined){
      // A restored site has no checkout or new test run. Its only admissible
      // result is the exact sealed copy under this lease and operation.
      if(!Object.hasOwn(flow,'restorePreview')||row.project!==context.project?.id||row.agent!==context.scope?.actorId||
        row.workspace!==context.scope.workspace||v.workspace!==row.workspace||v.restoreFrom!==flow.restorePreview?.runId||
        !await bindWorkspace(c,row.project,local.platform,true))throw unsafe()
      await checkRestoration(c,v,terminal,context)
      return {activeMs}
    }
    // Also covers a sealed result after a restart. Receipt lookups and
    // historical handoffs never manufacture a missing checkout identity.
    if(['task.verify','bug.retest','workflow.review'].includes(terminal.command)){
      await confirmVerification(c.root,row.workspace,commitId.parse(v.tested?.code),sha.parse(v.checkout))
    }else if(v.checkout&&await checkoutIdentity(c.root,row.workspace)!==v.checkout)throw unsafe()
    if(!c.routine&&!c.incident){
      verifyInputs(context,item,v,terminal)
      verifyChecks(current,row,v,terminal)
    }
    if(recovered&&terminal.command==='task.assist'){
      const {waitDigest,...request}=body
      if(request.id!==context.task?.id||request.revision!==context.task.revision||!assistanceFor(context,request))throw unsafe()
    }
    // Recheck after the entire process group has exited and again on recovery.
    // An old sealed question cannot attest to a later edit in the workspace.
    if(terminal.command==='decision.create'||terminal.command==='task.assist'){
      const saved=wait.parse(v.wait)
      if(saved.command!==terminal.command||saved.held||v.workspace!==row.workspace||saved.prepared&&!c.prepare)throw unsafe()
      if(saved.digest!==body.waitDigest)throw unsafe()
      if(saved.digest){
        if(row.step!=='develop'||flow.failedTestDraft)throw unsafe()
        await verifyWait(c,context,row.workspace,saved.head,saved.digest)
      }else await confirmWorktree(c.root,row.workspace,saved.head,saved.prepared)
    }
    if(flow.waitDraft&&canonical(v.resumedWait)!==canonical(flow.waitDraft))throw unsafe()
    if(terminal.interruption){
      const fault=interruption.parse(v.interruption)
      if(terminal.type!=='fail'||terminal.category!=='environment'||terminal.retryable!==false||terminal.draft||terminal.rework||
        v.category!=='environment'||v.provider!==c.provider||local.controlled||c.incident||c.routine||!row.run||!row.round||
        v.workspace!==row.workspace||!v.finished||v.code||v.bundleDigest||v.previewKey||v.digest||v.tested||v.toolResults||
        v.checks?.length!==0||flow.failedTestDraft||canonical(fault)!==canonical(terminal.interruption)||
        fault.head!==v.base&&!v.inputs?.some((entry:Json)=>entry.code===fault.head))throw unsafe()
      await artifacts(c,v,false,true)
      await confirmWorktree(c.root,row.workspace,fault.head)
      return {activeMs,notice:interruptionNotice(fault,row.run,row.round,proof.hash)}
    }
    if((c.routine||c.incident)&&(body.id!==row.workId||body.id!==context.run.workId||body.revision!==context.run.workRevision))throw unsafe()
    if(c.routine)await verifyRoutine(current,local.file,v,terminal,flow,recovered)
    if(terminal.command==='maintenance.investigate'){
      const basis=note.optional().parse(body.repairBasis)
      // An older, sealed attribution may cite the first description even
      // though several different opening signals share this maintenance ID.
      if(basis&&(!c.incident?.analysis||flow.incident?.resolution||
        flow.incident?.occurrences>1&&!flow.incident.evidence))throw unsafe()
      if((basis?digest(basis):undefined)!==v.analysis?.repairBasisDigest)throw unsafe()
    }
    if(c.incident){
      const incident=incidentSnapshot.parse(flow.incident)
      if(!incident.resolution&&c.incident.analysis){
        if(!v.analysis?.result||v.analysis.registration!==c.incident.analysis.sha256)throw unsafe()
        // Reopening a sealed investigation must not reuse a removed or
        // expired adviser grant. A receipt lookup never passes this gate.
        await diagnosticPolicy(c.incident,[c.source,c.root,c.store,...(c.capacity?[c.capacity.directory]:[])])
      }
      if(v.provider!=='incident-reader'||v.project!==c.incident.project||row.agent!==c.incident.agentId||
         v.description!==item.description||v.previous!==incident.investigation?.at||
         body.repairBasis!==undefined&&terminal.command!=='maintenance.investigate'||
         v.req!==incident.req||v.eventId!==incident.eventId||v.release!==incident.release||v.deployment!==incident.deployment||v.observed!==incident.observed||
         v.openedAt!==incident.openedAt||v.alertDigest!==(incident.evidence?digest(incident.evidence.trim()):undefined)||
         v.code!==incident.code||v.build!==incident.build||v.resolution!==incident.resolution?.eventId||
         (v.channel??'monitor')!==(incident.channel??'monitor')||v.occurrences!==incident.occurrences||
         v.probeDigest!==undefined&&(!incident.resolution||v.probeDigest!==digest(incident.resolution.evidence.trim()))||
         canonical(v.verifiedRepair)!==canonical(incident.verifiedRepair)||
         canonical(v.fixed)!==canonical(incident.resolution?.fixed)||
         (terminal.command==='maintenance.complete')!==!!incident.resolution)throw unsafe()
      if(recovered){
        const proof=await incidentChanges(c.source,flow.base,v.code)
        if(proof.changeDigest!==v.changeDigest||proof.commits!==v.commits||proof.files!==v.files)throw unsafe()
      }else await checkBase(c.source,commitId.parse(v.code),{PATH:process.env.PATH??'',LANG:'C'})
    }
    if(terminal.type==='report'||terminal.command==='bug.fix'){
      if(v.code!==body.code||v.build!==body.build||v.build!==v.bundleDigest||v.checks?.at(-1)?.status!==0)throw unsafe()
      if(v.deliveryBasis&&v.deliveryBasis!==digest(canonical({api:body.api,schema:body.schema,basis:body.basis})))throw unsafe()
    }
    if(terminal.draft&&(terminal.draft!==v.code||!v.bundleDigest))throw unsafe()
    if(terminal.draft||terminal.type==='report'||terminal.command==='bug.fix'){
      await confirmSubmission(c.root,row.workspace,commitId.parse(v.code))
    }
    if(['bug.retest','task.verify'].includes(terminal.command)&&(!v.tested||v.tested.code!==v.inputs?.[0]?.code||
       v.tested.build!==body.build||v.tested.round!==body.round||!v.checks?.length||
       body.pass&&v.checks.some((test:Json)=>test.status!==0)))throw unsafe()
    const review=terminal.command==='workflow.review',integrate=terminal.command==='workflow.integrate'
    if(review||integrate){
      checkComposition(context)
      if(canonical(v.sources)!==canonical(flow.sources))throw unsafe()
      if(v.code!==body.code||v.build!==body.build||v.manifest!==body.manifest||!v.previewKey||integrate&&!v.bundleDigest)throw unsafe()
      if(review&&(body.code!==flow.candidate?.code||body.build!==flow.candidate?.build||
        v.tested?.code!==body.code||v.tested?.build!==body.build||!v.checks?.length||
        body.checks.every((check:Json)=>check.pass)&&v.checks.some((check:Json)=>check.status!==0)))throw unsafe()
      if(integrate&&(!v.checks?.length||v.checks.some((check:Json)=>check.status!==0)))throw unsafe()
      if(review&&flow.external&&(flow.external.reason||flow.external.stamp!==body.providerStamp||
          !(Date.parse(flow.external.until)>Date.now())||!c.upstream?.previewOrigins.includes(new URL(flow.external.preview).origin)))throw unsafe()
      if(integrate&&body.artifactDigest!==v.digest)throw unsafe()
    }
    const hosted=!!(review&&flow.external)
    const site=await artifacts(c,v,hosted,recovered)
    if(site){
      // Bind the link and expiry on first submission as well as on recovery.
      const preview=review?flow.candidate:body
      if(previewKey(preview.preview,c.previewPort)!==v.previewKey||preview.expiresAt!==site.expiresAt)throw unsafe()
      if(recovered&&!hosted)await readPreviewPage(preview.preview,v.code,v.build,site.index,site.expiresAt)
    }
    return {activeMs}
  }catch(error){
    if(failure)return
    if(error instanceof PreviewError)throw new ApiError(409,'RECOVERY_REQUIRED',error.summary,row.ready?.id)
    throw blocked(row.ready?.id)
  }
}

// No token, model, write, or network is needed to inspect a local handoff.
// Only report whitelisted metadata for this already bound workspace.
export async function handoff(file:string,project:string,platform:string,workspace?:string){
  const {settings:c,fingerprint}=await localConfiguration(file)
  if(!project||!platform||!await bindWorkspace(c,project,platform,true))throw blocked()
  const dir=join(c.root,'.awf',c.profile.worker)
  const name=workspace?work.parse(workspace)+'.json':'active.json'
  if(!await checkPrivateDir(dir).catch(()=>null))throw blocked()
  const current=await loadJson<Json>(join(dir,'active.json'))
  const row=workspace&&workspace!==current?.workspace?await loadJson<Json>(join(dir,name)):current
  if(!row||row.version!==1||row.worker!==c.profile.worker||row.project!==project||workspace&&row.workspace!==workspace||
    (c.routine??c.incident)?.agentId&&(c.routine??c.incident)?.agentId!==row.agent)throw blocked()
  const key=work.parse(row.workspace),active=current?.workspace===key
  const costHeld=!!row.metered&&!(await meterStatus(dir,{project,agent:row.agent,worker:row.worker,workspace:key,
    run:row.run,workId:row.workId,round:row.round,settledAt:row.settledAt})).settled
  // An archived stop is historical. For an active record or an unconfirmed
  // exit, a still-observable process group always takes precedence.
  const inUse=(active||!row.stoppedAt)&&row.pid&&!absent(-row.pid)
  const stopped=!inUse&&(!!row.stoppedAt||!!row.pid)
  const reviewLease=active&&row.state==='状态未知'&&row.step==='verify'&&(row.reported||row.qaDelivery)
  const output:Json={workspace:key,active,configMatches:row.config===fingerprint,runId:z.uuid().optional().parse(row.run),
    round:z.int().positive().optional().parse(row.round),phase:z.enum(['claim','reserved','starting','running','stopped']).parse(row.phase),
    operationId:operationId.parse(row.pending?.id??row.ready?.id??row.reconciled?.id??row.last?.id??row.claimId),
    ...(row.rejectedIncident&&{rejectedIncidentId:operationId.parse(row.rejectedIncident.id)}),
    ...(row.reported&&{reportOperationId:operationId.parse(row.reported.id)}),
    ...(row.reconciled&&{reconciled:true}),...(row.unsent&&{unsent:true,unsentId:operationId.parse(row.unsent.id)}),
    ...(row.suggestion&&{suggestion:operationId.parse(row.suggestion.id)}),
    template:template.optional().parse(row.template),stopScope:'local-group',remote:'unchecked',
    stop:!stopped?'unconfirmed':row.stoppedAt?'confirmed':'group-exited',
    next:inUse?'wait-for-stop':row.pending?'lookup':reviewLease?'review-lease':costHeld?'verify-cost':!active?'archived':row.ready||row.unsent?.verification?'verify-outcome':row.reported?'verify-report':'hold'}
  if(row.unsent?.verification){
    const retained=await loadJson<Json>(join(dir,key+'.unsent-qa.json')).catch(()=>null)
    output.unsentVerification=retained===undefined?'missing':retained&&digest(JSON.stringify(retained))===row.unsent.hash?'matched':'mismatch'
  }
  if(!row.run||!stopped)return {...output,evidence:'unconfirmed'}
  if(row.checkout!==undefined)output.checkout=sha.parse(row.checkout)
  if(row.state!=='已完成')output.worktree=await worktreeSummary(c.root,row as LocalRecord)
  // Missing files can prevent resubmission but cannot erase the need to
  // look up an earlier write or verify a provider's final charges.
  const hold=row.pending||costHeld||reviewLease||row.unsent?.verification||row.reported&&!row.ready?output.next:'hold'
  try{
    const proof=await localEvidence(c.root,key)
    if(!proof)return {...output,evidence:'missing',next:hold}
    if(!matches(row as LocalRecord,proof.value,proof.hash))return {...output,evidence:'mismatch',next:hold}
    const v=proof.value
    let restored
    if(row.ready){
      const pending=Object.hasOwn(row.ready,'terminal')?row.ready.terminal:await loadJson<Json>(join(dir,key+'.outcome'))
      if(!pending||digest(JSON.stringify(pending))!==row.ready.hash)return {...output,evidence:'mismatch',next:hold}
      if(v.restoration||pending.payload?.restoreFrom)restored=await checkRestoration(c,v,pending)
      else if(output.configMatches&&!c.routine&&!c.incident)verifyChecks(c,row as LocalRecord,v,pending)
    }else if(v.restoration)restored=await checkRestoration(c,v)
    if(v.checkout){
      output.checkout=sha.parse(v.checkout)
      if((active||row.state==='已失败')&&await checkoutIdentity(c.root,key)!==v.checkout)throw unsafe()
    }
    if(row.ready&&['task.verify','bug.retest','workflow.review'].includes(v.outcome))
      await confirmVerification(c.root,key,commitId.parse(v.tested?.code),sha.parse(v.checkout))
    if(v.wait){
      const saved=wait.parse(v.wait)
      output.wait={command:saved.command,head:saved.head,held:!!saved.held,...(saved.digest&&{digest:saved.digest})}
      // A successful question can already be archived while its draft is
      // still the only copy of these edits. Verify the locator on handoff.
      if(row.ready||saved.digest){
        if(!output.worktree)output.worktree=await worktreeSummary(c.root,row as LocalRecord)
        if(!saved.held)try{
          if(saved.digest)await verifyWait(c,{project:{id:project},scope:{actorId:row.agent,round:row.round},
            run:{id:row.run,workId:row.workId},workflow:{base:row.base??v.base}},key,saved.head,saved.digest)
          else await confirmWorktree(c.root,key,saved.head,saved.prepared)
        }catch{
          output.wait.held=true
          throw unsafe()
        }
      }
    }
    const site=restored??await artifacts(c,v,true,true)
    if(v.interruption)await confirmWorktree(c.root,key,interruption.parse(v.interruption).head)
    const refs=v.references
    const draft=!active&&row.state==='已失败'&&row.last?.method==='report_failure'&&v.category==='test'&&
      v.outcome==='fail'&&v.code&&v.bundleDigest&&['develop','fix'].includes(v.step)&&!row.pending&&
      !costHeld&&row.stoppedAt&&row.evidenceHash&&row.config===fingerprint
    if((draft||row.ready&&['report','bug.fix'].includes(v.outcome))&&v.code)await confirmSubmission(c.root,key,v.code)
    return {...output,evidence:row.evidenceHash?'matched':'unsealed',sha256:proof.hash,
      ...(refs&&{references:{sha256:digest(canonical(refs)),workRevision:z.int().positive().parse(refs.workRevision),
        ...(refs.resume&&{resumedRound:z.int().positive().parse(refs.resume.round)}),
        skillVersions:refs.skills.length+refs.guides.length,knowledgeVersions:refs.knowledge.length,decisions:refs.decisions.length}}),
      ...(draft&&{draft:{workId:row.workId,step:v.step,base:commitId.parse(v.base)}}),
      ...(!row.evidenceHash&&active&&{next:hold}),code:commitId.optional().parse(v.code??v.tested?.code),build:sha.safeParse(draft?v.bundleDigest:v.build).data,
      checks:Array.isArray(v.checks)?v.checks.length:undefined,materials:Array.isArray(v.materials)?v.materials.length:undefined,
      ...(v.interruption&&{interruption:interruption.parse(v.interruption)}),
      ...(restored&&{restoreFrom:v.restoration.runId}),
      ...(site&&{preview:{files:site.files,expiresAt:instant.parse(site.expiresAt),expired:Date.parse(site.expiresAt)<=Date.now()}})}
  }catch(err){return {...output,evidence:missing(err)?'missing':'unconfirmed',next:hold}}
}
