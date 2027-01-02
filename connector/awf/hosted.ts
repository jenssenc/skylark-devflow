import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {readFileSync,fstatSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {z} from 'zod'
import {alias,commitId,id,operationId} from '../../server/automation/contract.ts'
import {checksum,ordered,providerEvent,type ProviderEvent} from '../../server/automation/provider.ts'
import type {Json} from '../api.ts'
import {readBundle} from './artifacts.ts'

const action=z.enum(['pr','build','deployment','merge','release','rollback'])
const origin=z.url().refine(value=>new URL(value).protocol==='https:'&&new URL(value).origin===value)
const registration=z.strictObject({enabled:z.literal(true),service:z.enum(['github','gitlab']),origin,
  repo:z.string().regex(/^[\w-][\w.-]*(\/[\w-][\w.-]*)+$/),project:z.uuid(),provider:alias,repository:alias,
  target:z.string().regex(/^[\w-]+(?:[./][\w-]+)*$/),environment:alias,expiresAt:z.iso.datetime({offset:true}),
  actions:z.array(action).min(1),token:z.string().min(1).max(8192).regex(/^[!-~]+$/),
  publishBranch:z.boolean().default(false),
  workflow:z.string().regex(/^[\w-]+\.ya?ml$/).optional(),resultsOrigin:origin.optional(),
  previewOrigins:z.array(origin).default([]),requiredChecks:z.array(id).max(64).optional(),
  kind:z.enum(['test','rollout']),pipelineRef:z.string().regex(/^[\w-]+(?:[./][\w-]+)*$/).optional(),pipelineCode:commitId.optional(),
}).refine(p=>p.actions.every(a=>(p.kind==='rollout')===['merge','release','rollback'].includes(a))&&
  (!p.publishBranch||p.actions.includes('pr'))&&new Set(p.actions).size===p.actions.length&&
  (!p.actions.some(a=>a!=='pr')||p.resultsOrigin&&p.pipelineRef&&p.pipelineCode&&(p.service!=='github'||p.workflow))&&
  (!p.actions.some(a=>a==='release'||a==='deployment')||p.previewOrigins.length>0)&&
  (p.service!=='github'||p.repo.split('/').length===2))
type Binding={project:string,provider:string,repository:string,target:string,environment:string,steps:{action:string}[],previewOrigins?:string[]}
// Bind an intent to the actual host, repository and CI definition. Credential
// rotation and a renewed authorization do not change a job's destination.
function destination(cfg:z.infer<typeof registration>){
  const {service,origin,repo,kind,pipelineCode,pipelineRef,workflow,resultsOrigin}=cfg
  return hash({service,origin,repo,kind,pipelineCode,pipelineRef,workflow,resultsOrigin})
}
export function checkHosted(raw:unknown,p:Binding,kind:'test'|'rollout'){
  const cfg=registration.parse(raw)
  requireMatch(cfg.kind===kind&&p.project===cfg.project&&p.provider===cfg.provider&&p.repository===cfg.repository&&
    p.environment===cfg.environment&&p.target===cfg.target&&Date.parse(cfg.expiresAt)>Date.now()&&
    p.steps.every(step=>cfg.actions.some(a=>a===step.action))&&
    cfg.previewOrigins.every(origin=>p.previewOrigins?.includes(origin)))
  return destination(cfg)
}
const reviewer=z.object({reviewer:id,reviewId:id,verdict:z.enum(['approved','changes','pending'])})
export const reviewSnapshot=z.array(reviewer).max(127)
export const buildSnapshot=z.object({pipeline:id,operationId:operationId.optional(),at:z.iso.datetime({offset:true}),
  requiredChecks:z.array(id).min(1).max(128).refine(names=>new Set(names).size===names.length).optional()})
const request=z.object({project:z.uuid(),provider:alias,repository:alias,action,runId:z.uuid(),workId:id,environment:alias,
  target:id,base:commitId,code:commitId,manifest:checksum,digest:checksum,build:id,pr:id.optional(),approvalId:z.uuid().optional(),
  author:id.optional(),reviews:reviewSnapshot.optional(),ci:buildSnapshot.optional(),requiredChecks:z.array(id).max(64).optional(),
  expiresAt:z.iso.datetime({offset:true}).optional(),rollbackBuild:z.string().optional(),rollbackCode:z.string().optional(),
  backup:z.string().optional(),files:z.object({expiresAt:z.iso.datetime({offset:true}),bundle:z.string(),bundleDigest:checksum}).optional()})
const message=z.strictObject({protocol:z.literal('awf-delivery/1'),mode:z.enum(['execute','query','read','cancel','inspect']),operationId,
  hostedDigest:checksum.optional(),
  requestDigest:checksum,externalId:id.optional(),pipelineId:z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),request:z.record(z.string(),z.unknown())})
const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(ordered(data))).digest('hex')
const encode=encodeURIComponent
function requireMatch(value:unknown):asserts value{if(!value)throw new Error('外部记录与本次交付不符')}
const numeric=(value:unknown)=>{
  requireMatch((typeof value==='string'||Number.isSafeInteger(value))&&/^[1-9]\d{0,15}$/.test(String(value)))
  return String(value)
}

export async function hosted(input:unknown,identity:unknown){
  const cfg=registration.parse(identity),msg=message.parse(input),job=request.parse(msg.request)
  const {project,provider,repository,workId,runId,base,code,manifest,digest,environment,target,build}=job
  const {protocol,mode,operationId:op,requestDigest}=msg,write=mode==='execute',production=cfg.kind==='rollout'
  const github=cfg.service==='github'
  const inspecting=mode==='inspect'
  if(inspecting)requireMatch(job.pr&&job.author&&(production?
    job.action==='merge'&&job.reviews||job.action==='release':
    (job.action==='build'||job.action==='deployment')&&job.reviews))
  if(msg.hostedDigest)requireMatch(msg.hostedDigest===destination(cfg))
  requireMatch(project===cfg.project&&provider===cfg.provider&&repository===cfg.repository&&environment===cfg.environment&&
    target===cfg.target&&cfg.actions.includes(job.action)&&production===['merge','release','rollback'].includes(job.action)&&
    production===!!job.approvalId&&(!(write||inspecting)||!msg.externalId&&!msg.pipelineId&&hash(msg.request)===requestDigest))
  requireMatch(!github||cfg.repo.split('/').length===2)
  if((write||inspecting)&&production&&job.action!=='rollback')requireMatch(job.ci?.requiredChecks?.length)
  const checkTime=()=>requireMatch(Date.parse(cfg.expiresAt)>Date.now()&&(!(write||inspecting||production&&mode==='cancel')||
    Date.parse((production?job.expiresAt:job.files?.expiresAt)??'')>Date.now()))
  checkTime()
  const root=github?cfg.origin+'/api/v3/repos/'+cfg.repo:
    cfg.origin+'/api/v4/projects/'+encode(cfg.repo)
  const api=github&&cfg.origin==='https://github.com'?'https://api.github.com/repos/'+cfg.repo:root
  const observations:string[]=[]
  async function read(path:string,body?:Json,report=false,graph=false):Promise<any>{
    checkTime()
    requireMatch(!body||graph&&github&&!path||write||mode==='cancel')
    const url=graph?(cfg.origin==='https://github.com'?'https://api.github.com/graphql':cfg.origin+'/api/graphql'):report?cfg.resultsOrigin+path:api+path
    const res=await fetch(url,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{accept:'application/json',...(body&&{'content-type':'application/json'}),
        ...(!report&&(github?{authorization:'Bearer '+cfg.token}:{'private-token':cfg.token}))},
      body:body?JSON.stringify(body):undefined})
    if(!res.ok){await res.body?.cancel();throw new Error('来源请求未确认')}
    const chunks:Buffer[]=[]
    let size=0
    if(res.body)for await(const chunk of res.body){requireMatch((size+=chunk.length)<=2_000_000);chunks.push(Buffer.from(chunk))}
    const bytes=Buffer.concat(chunks)
    observations.push(hash([path,res.status,createHash('sha256').update(bytes).digest('hex')]))
    return size?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)):null
  }
  async function pages(path:string,key?:string){
    const rows:Json[]=[]
    for(let page=1;page<=10;page++){
      const result=await read(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page)
      const list=key?result[key]:result
      requireMatch(Array.isArray(list))
      rows.push(...list)
      if(list.length<100)return rows
    }
    throw new Error('来源分页超出核对范围')
  }
  const common={project,provider,repository,workId,runId,base,code,manifest,digest}
  const events:ProviderEvent[]=[]
  // The pipeline identifies an in-flight job. The external ID identifies its
  // eventual effect (for example, a deployment), which may arrive much later.
  let pipeline=msg.pipelineId
  const outcome=(outcome:'confirmed'|'unknown'|'cancelled',externalId=msg.externalId)=>{
    requireMatch(!msg.externalId||msg.externalId===externalId)
    return {protocol,operationId:op,requestDigest,outcome,externalId,...(pipeline&&{pipelineId:pipeline}),at:new Date().toISOString(),events,proof:hash(observations)}
  }
  const marker='awf-'+op,branch='awf/'+runId
  async function publishBranch(){
    requireMatch(write&&cfg.publishBranch&&!production&&job.action==='pr'&&job.files&&target!==branch)
    const bundle=await readBundle(dirname(job.files.bundle),code,job.files.bundleDigest)
    requireMatch(bundle.path===job.files.bundle)
    const dir=await mkdtemp(join(process.cwd(),'source-'))
    try{
      const remote=cfg.origin+'/'+cfg.repo+'.git'
      const env={PATH:'/usr/bin:/bin',HOME:dir,LANG:'C',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',
        GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'file'}
      const git=(args:string[],runtime:NodeJS.ProcessEnv=env)=>promisify(execFile)('/usr/bin/git',[
        '-c','core.hooksPath=/dev/null','-c','http.followRedirects=false',...args],{
        cwd:dir,env:runtime,timeout:30000,maxBuffer:8192,killSignal:'SIGKILL'})
      await git(['init','--bare','--quiet',...(code.length===64?['--object-format=sha256']:[])])
      await git(['fetch','--quiet','--no-recurse-submodules','--no-tags',bundle.path,'HEAD'])
      requireMatch((await git(['rev-parse','FETCH_HEAD'])).stdout.trim()===code)
      await git(['merge-base','--is-ancestor',base,code])
      const auth=Buffer.from((github?'x-access-token:':'oauth2:')+cfg.token).toString('base64')
      const http={...env,GIT_ALLOW_PROTOCOL:'https',GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.'+remote+'.extraHeader',
        GIT_CONFIG_VALUE_0:'Authorization: Basic '+auth}
      // Preparing the bundle can outlive the target checked by the API. Read
      // both refs in one advertisement before creating the run's branch.
      const ref='refs/heads/'+branch,targetRef='refs/heads/'+target
      const refs=(await git(['ls-remote','--refs',remote,ref,targetRef],http)).stdout.trim().split('\n')
      requireMatch(refs.includes(base+'\t'+targetRef))
      if(refs.length!==1){requireMatch(refs.length===2&&refs.includes(code+'\t'+ref));return}
      checkTime()
      await git(['push','--no-verify','--quiet','--force-with-lease='+ref+':',remote,code+':'+ref],http)
    }finally{await rm(dir,{recursive:true,force:true})}
  }
  const branchCode=async(name:string)=>{
    const row=await read((github?'/branches/':'/repository/branches/')+encode(name))
    requireMatch(row.name===name)
    return commitId.parse(github?row.commit.sha:row.commit.id)
  }
  const path=github?'/pulls':'/merge_requests'
  function pullIdentity(row:Json,pr:string,merged=false){
    requireMatch(numeric(github?row.number:row.iid)===pr&&
      (merged?(github?row.merged===true:row.state==='merged'):row.state===(github?'open':'opened')))
    requireMatch(github?row.head.repo.full_name===cfg.repo&&row.base.repo.full_name===cfg.repo&&row.head.ref===branch&&
      row.base.ref===target:
      row.source_project_id!=null&&row.source_project_id===row.target_project_id&&row.source_branch===branch&&
      row.target_branch===target)
    const author=id.parse(github?row.user.login:row.author.username)
    requireMatch((!job.pr||job.pr===pr)&&(!job.author||job.author===author))
    return {...common,pr,target,author,code:commitId.parse(github?row.head.sha:row.sha)}
  }
  function pullDetails(row:Json,pr:string,merged=false){
    const pull=pullIdentity(row,pr,merged)
    requireMatch(pull.code===code&&(!github||merged||!row.base.sha||row.base.sha===base))
    return pull
  }
  async function confirmMerged(expected:string){
    const pr=numeric(job.pr),row=await read(path+'/'+pr)
    pullDetails(row,pr,true)
    // Later commits may have advanced the target. Only the original merged
    // PR/MR can attest to the effect of this particular merge operation.
    const merged=row.merge_commit_sha??(!github&&row.squash_commit_sha)
    if(merged)requireMatch(merged===expected)
    else requireMatch(!github&&row.sha===expected&&await branchCode(target)===expected)
  }
  async function readReviews(pr:string){
    const reviews=new Map<string,z.infer<typeof reviewer>>()
    let unresolved=0,blocked=false
    if(github){
      const [owner,name]=cfg.repo.split('/')
      const query='query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){state isDraft reviewDecision headRefName baseRefName headRefOid baseRefOid reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{isResolved}}}}}'
      const cursors=new Set<string>()
      let after:string|null=null
      for(;;){
        const graph=await read('',{query,variables:{owner,name,number:Number(pr),after}},false,true)
        const live=graph.data.repository.pullRequest,threads=live.reviewThreads
        requireMatch(!graph.errors?.length&&live.state==='OPEN'&&live.headRefName===branch&&live.baseRefName===target&&
          live.headRefOid===code&&live.baseRefOid===base&&
          Array.isArray(threads.nodes)&&threads.nodes.length<=100)
        // A later page may contain the only blocking thread. Never combine
        // pages from different heads, or treat a partial read as approval.
        blocked ||= live.isDraft===true||live.reviewDecision!=null&&live.reviewDecision!=='APPROVED'
        unresolved+=threads.nodes.filter((thread:Json)=>thread.isResolved!==true).length
        const page=threads.pageInfo
        if(page.hasNextPage===false)break
        requireMatch(page.hasNextPage===true&&threads.nodes.length&&typeof page.endCursor==='string'&&page.endCursor&&
          !cursors.has(page.endCursor)&&cursors.size<9)
        cursors.add(page.endCursor)
        after=page.endCursor
      }
      for(const review of await pages(path+'/'+pr+'/reviews')){
        if(review.commit_id!==code||!['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state))continue
        const reviewer=id.parse(review.user.login)
        // GitHub returns these in submission order. A dismissal supersedes
        // the earlier approval for this exact reviewer and commit.
        reviews.set(reviewer.toLowerCase(),{reviewer,reviewId:numeric(review.id),
          verdict:review.state==='APPROVED'?'approved':review.state==='CHANGES_REQUESTED'?'changes':'pending'})
      }
    }else{
      const approval=await read(path+'/'+pr+'/approvals')
      requireMatch((!approval.sha||approval.sha===code)&&Array.isArray(approval.approved_by)&&
        (approval.source_branch===undefined||approval.source_branch===branch)&&
        (approval.target_branch===undefined||approval.target_branch===target))
      blocked=approval.approved!==true
      for(const thread of await pages(path+'/'+pr+'/discussions')){
        unresolved+=thread.notes.filter((note:Json)=>note.resolvable&&note.resolved!==true).length
      }
      for(const {user} of approval.approved_by){
        const reviewer=id.parse(user.username)
        reviews.set(reviewer.toLowerCase(),{reviewer,reviewId:numeric(user.id),verdict:'approved'})
      }
    }
    // GitLab removes withdrawn approvals from approved_by. The old reviewer
    // identifies the slot to invalidate, never an additional live approval.
    for(const prior of job.reviews??[]){
      const key=prior.reviewer.toLowerCase()
      if(!reviews.has(key))reviews.set(key,{...prior,verdict:'pending'})
    }
    for(const review of reviews.values())if(blocked&&review.verdict==='approved')review.verdict='pending'
    requireMatch(await branchCode(branch)===code&&await branchCode(target)===base)
    return {reviews,unresolved}
  }
  async function confirmPull(){
    const pr=numeric(job.pr),row=await read(path+'/'+pr),pull=pullDetails(row,pr)
    requireMatch(!row.draft&&!row.work_in_progress)
    const {reviews,unresolved}=await readReviews(pr)
    const live=[...reviews.values()]
    requireMatch(!unresolved&&!live.some(r=>r.verdict==='changes'))
    const independent=(r:z.infer<typeof reviewer>)=>r.verdict==='approved'&&r.reviewer.toLowerCase()!==pull.author.toLowerCase()
    if(job.action==='build'){
      // CI may precede the first approval. If a signed approval existed,
      // at least one of those exact independent reviews must still stand.
      const prior=job.reviews?.filter(independent)??[]
      requireMatch(!prior.length||prior.some(r=>{
        const now=reviews.get(r.reviewer.toLowerCase())
        return now?.reviewId===r.reviewId&&independent(now)
      }))
      return
    }
    requireMatch(live.some(independent))
    if(job.reviews)requireMatch(job.reviews.length===live.length&&job.reviews.every(prior=>{
      const now=reviews.get(prior.reviewer.toLowerCase())
      return now?.reviewId===prior.reviewId&&now.verdict===prior.verdict
    }))
  }
  if(job.action==='pr'){
    requireMatch(mode!=='cancel'&&!pipeline)
    const owner=cfg.repo.split('/')[0]
    // A retargeted PR still occupies this run's source branch. Filtering by
    // target here would turn that change into permission to open a second PR.
    const rows=msg.externalId?[await read(path+'/'+numeric(msg.externalId))]:await pages(path+(github?
      '?state=all&head='+encode(owner+':'+branch):'?scope=all&state=all&source_branch='+encode(branch)))
    const ids=new Set(rows.map(row=>numeric(github?row.number:row.iid)))
    requireMatch(ids.size<=1)
    let row=rows[0]
    if(!row&&write){
      requireMatch(await branchCode(target)===base)
      if(cfg.publishBranch)await publishBranch()
      requireMatch(await branchCode(branch)===code&&await branchCode(target)===base)
      const title='AWF '+workId+' '+code.slice(0,12),description=marker+' '+requestDigest
      row=await read(path,github?{title,head:branch,base:target,body:description}:
        {title,source_branch:branch,target_branch:target,description,remove_source_branch:false})
    }
    if(!row)return outcome('unknown')
    const pr=numeric(github?row.number:row.iid)
    if(!github||rows.length>1){
      requireMatch((github?row.body:row.description)===marker+' '+requestDigest)
      row=await read(path+'/'+pr).catch(()=>undefined)
      if(!row)return outcome('unknown',pr)
    }
    if(!github&&!row.sha&&row.description===marker+' '+requestDigest&&row.source_branch===branch&&row.target_branch===target)
      return outcome('unknown',pr)
    const pull=pullIdentity(row,pr)
    requireMatch((github?row.body:row.description)===marker+' '+requestDigest)
    // Only an original-key lookup may describe drift. Keep the old run and
    // manifest, but never report their head or base in place of the live refs.
    const liveBase=await branchCode(target)
    requireMatch(!github||!row.base.sha||row.base.sha===liveBase)
    const changed=pull.code!==code||liveBase!==base
    if(changed)requireMatch(!write&&await branchCode(branch)===pull.code)
    const at=write?row.created_at:new Date().toISOString()
    events.push(providerEvent.parse({...pull,base:liveBase,kind:'pr',operationId:op,
      eventId:'pr-'+hash([op,pr,at,liveBase,pull.code]),at}))
    if(changed)return outcome('unknown',pr)
    if(mode==='read'){
      const {reviews,unresolved}=await readReviews(pr)
      const at=new Date().toISOString()
      for(const review of reviews.values()){
        const value={...pull,...review,kind:'review',unresolved,requiredChecks:cfg.requiredChecks??[]}
        if((row.draft||row.work_in_progress)&&value.verdict==='approved')value.verdict='pending'
        events.push(providerEvent.parse({...value,eventId:'review-'+hash([op,value,at]),at}))
      }
    }
    return outcome('confirmed',pr)
  }
  requireMatch(cfg.resultsOrigin&&(!github||cfg.workflow)&&cfg.pipelineRef&&cfg.pipelineCode)
  const ref=cfg.pipelineRef,workflow=github?'/actions/workflows/'+encode(cfg.workflow!):'/pipelines'
  const checkRun=(run:Json)=>{
    requireMatch(github?run.display_title===marker&&run.head_sha===cfg.pipelineCode&&run.head_branch===ref&&run.event==='workflow_dispatch'&&
      run.repository.full_name===cfg.repo&&run.path?.split('@')[0]==='.github/workflows/'+cfg.workflow:
      run.name===marker&&run.sha===cfg.pipelineCode&&run.ref===ref&&run.source==='api')
    return numeric(run.id)
  }
  const runPath=github?'/actions/runs/':'/pipelines/'
  const sameAttempt=(before:Json,after:Json)=>before.status===after.status&&(github?
    before.conclusion===after.conclusion&&before.run_attempt===after.run_attempt&&before.run_started_at===after.run_started_at:
    before.started_at===after.started_at&&before.finished_at===after.finished_at)
  // A rerun may retain the pipeline ID. Match every required job to the
  // attested attempt, including retries within a GitLab pipeline.
  async function checkJobs(state:Json,names:Iterable<string>,at:number){
    const required=new Set(names)
    if(!required.size)return
    const number=numeric(state.id)
    // Attempt-specific lookup also covers GitHub hosts which omit
    // run_attempt on individual job rows. Never mix two attempts.
    const attempt=github&&state.run_attempt!=null?numeric(state.run_attempt):undefined
    const path='/actions/runs/'+number+(attempt?'/attempts/'+attempt:'')+'/jobs'
    const jobs=github?await pages(path,'jobs'):await pages('/pipelines/'+number+'/jobs')
    for(const name of required){
      const matches=jobs.filter(j=>j.name===name)
      requireMatch(matches.length===1)
      const job=matches[0]
      requireMatch((github?job.conclusion:job.status)==='success')
      if(github){
        if(job.run_id!=null)requireMatch(numeric(job.run_id)===number)
        if(job.run_attempt!=null)requireMatch(numeric(job.run_attempt)===attempt)
      }else if(job.pipeline?.id!=null)requireMatch(numeric(job.pipeline.id)===number)
      const completed=github?job.completed_at:job.finished_at
      requireMatch(typeof completed==='string'&&Date.parse(completed)<=at+1000)
    }
  }
  async function confirmBuild(){
    requireMatch(job.ci)
    const number=numeric(job.ci.pipeline)
    const at=Date.parse(job.ci.at)
    const verifiedRun=async()=>{
      const ci=await read(runPath+number)
      requireMatch(numeric(ci.id)===number&&(github?ci.repository.full_name===cfg.repo&&ci.status==='completed'&&ci.conclusion==='success':ci.status==='success'))
      if(job.ci?.operationId)requireMatch((github?ci.display_title:ci.name)==='awf-'+job.ci.operationId)
      const started=github?ci.run_started_at:ci.started_at
      if(started)requireMatch(Date.parse(started)<=at+1000)
      if(github&&ci.run_attempt>1)requireMatch(started&&Date.parse(started)<=at)
      return ci
    }
    const ci=await verifiedRun()
    await checkJobs(ci,[...(job.requiredChecks??[]),...(job.ci.requiredChecks??[]),...(cfg.requiredChecks??[])],at)
    // A rerun may start during pagination, even if the old attempt's jobs
    // remain readable and individually successful under the same pipeline ID.
    requireMatch(sameAttempt(ci,await verifiedRun()))
  }
  async function confirmCandidate(){
    if(job.action==='release'){
      await confirmMerged(code)
      await confirmBuild()
      requireMatch(await branchCode(target)===code)
      return
    }
    await confirmPull()
    if(job.action!=='build')await confirmBuild()
    requireMatch(await branchCode(target)===base&&await branchCode(branch)===code)
  }
  // Fail before reserving a merge or promotion if the accepted combination
  // no longer passes. A successful inspection is never a dispatch receipt.
  if(inspecting){
    await confirmCandidate()
    requireMatch(await branchCode(ref)===cfg.pipelineCode)
    checkTime()
    return {protocol,operationId:op,requestDigest,inspected:true}
  }
  if(msg.externalId&&job.action==='build'){
    requireMatch(!pipeline||pipeline===numeric(msg.externalId))
    pipeline=numeric(msg.externalId)
  }
  // A previously pinned run is not evidence of uniqueness. Scan for the
  // original operation marker even on queries, tolerating page overlap only.
  const runs=github?await pages(workflow+'/runs?event=workflow_dispatch&branch='+encode(ref),'workflow_runs'):
    await pages('/pipelines?source=api&ref='+encode(ref)+'&name='+encode(marker))
  for(const entry of runs){
    if((github?entry.display_title:entry.name)!==marker)continue
    const candidate=checkRun(entry)
    requireMatch(!pipeline||pipeline===candidate)
    pipeline=candidate
  }
  if(!pipeline&&write){
    if(job.action!=='rollback')await confirmCandidate()
    else requireMatch(job.rollbackCode&&job.rollbackBuild&&job.backup&&job.rollbackCode!==code&&job.rollbackBuild!==build)
    requireMatch(await branchCode(ref)===cfg.pipelineCode)
    const fields={awf_operation:op,awf_run:runId,awf_action:job.action,awf_request:requestDigest,awf_code:code,
      awf_manifest:manifest,awf_digest:digest,awf_build:build,awf_environment:environment,
      awf_release:JSON.stringify({approvalId:job.approvalId,pr:job.pr,rollbackBuild:job.rollbackBuild,
        rollbackCode:job.rollbackCode,backup:job.backup,expiresAt:job.expiresAt??job.files?.expiresAt,base,target})}
    const accepted=github?await read(workflow+'/dispatches',{ref,inputs:fields}):
      await read('/pipeline',{ref,variables:Object.entries(fields).map(([key,value])=>({key,value}))})
    const created=github?accepted?.workflow_run_id:accepted?.id
    if(created!=null)pipeline=numeric(created)
    // A dispatch receipt can precede the list and report by several polls.
    // Return the durable locator now instead of risking it on an extra read.
    return outcome('unknown',job.action==='build'?pipeline:undefined)
  }
  if(!pipeline)return outcome('unknown')
  const state=await read(runPath+pipeline).catch(()=>undefined)
  if(!state)return outcome('unknown')
  requireMatch(checkRun(state)===pipeline)
  const status=github?state.conclusion:state.status
  if(mode==='cancel'){
    if(!['cancelled','canceled'].includes(status)){
      requireMatch(['pending','running','queued','in_progress','waiting','created','preparing'].includes(state.status))
      await read((github?'/actions/runs/':'/pipelines/')+pipeline+'/cancel',{})
      return outcome('unknown')
    }
    return outcome('cancelled')
  }
  if(!['success','failure','failed','cancelled','canceled','timed_out'].includes(status))
    return outcome('unknown',job.action==='build'?pipeline:msg.externalId)
  const report=await read('/awf/'+encode(op)+'.json',undefined,true).catch(()=>undefined)
  if(!report)return outcome('unknown',job.action==='build'?pipeline:msg.externalId)
  requireMatch(report.requestDigest===requestDigest&&report.pipelineId===pipeline&&report.operationId===op&&
    report.approvalId===job.approvalId&&report.action===job.action)
  // GitHub retains the run ID across reruns. A report from attempt 1 cannot
  // attest to attempt 2. First-attempt exports remain backwards compatible.
  if(github&&(report.runAttempt!=null||state.run_attempt>1))requireMatch(numeric(report.runAttempt)===numeric(state.run_attempt))
  const rows=z.array(providerEvent).min(1).max(2).parse(report.events)
  const started=github?state.run_started_at??state.created_at:state.started_at??state.created_at
  if(started)requireMatch(rows.every(event=>Date.parse(event.at)>=Date.parse(started)-1000))
  let externalId:string|undefined
  for(const event of rows){
    for(const [key,value] of Object.entries(common))requireMatch((event as Json)[key]===value)
    requireMatch('operationId' in event&&event.operationId===op)
    if(production&&event.kind==='recovery')continue
    requireMatch(!externalId)
    if(job.action==='build'&&event.kind==='build'){
      requireMatch(event.build===build&&event.pipeline===pipeline&&(event.status!=='passed'||status==='success')&&
        new Set(event.checks.map(check=>check.name)).size===event.checks.length)
      await checkJobs(state,event.checks.filter(check=>check.status==='passed').map(check=>check.name),Date.parse(event.at))
      externalId=pipeline
    }else if((job.action==='deployment'||job.action==='release')&&event.kind==='deployment'){
      requireMatch(event.environment===environment&&cfg.previewOrigins.includes(new URL(event.preview).origin)&&
        (event.health!=='passed'||status==='success'))
      externalId=event.deployment
    }else if(job.action==='rollback'&&event.kind==='rollback'){
      requireMatch(event.environment===environment&&(event.health!=='passed'||status==='success'))
      externalId=event.deployment
    }else if(job.action==='merge'&&event.kind==='merge'){
      requireMatch(event.pr===job.pr&&event.target===target)
      await confirmMerged(event.mergedCode)
      externalId=event.pr
    }else throw new Error('外部观察主题与本次动作不一致')
  }
  requireMatch(externalId)
  const probe=rows.find(event=>event.kind==='recovery')
  if(probe)requireMatch(probe.externalId===externalId&&probe.outcome!=='absent')
  // Report retrieval and paginated job reads can span a rerun of the same
  // pipeline. Keep its locator but never emit the prior attempt as current.
  const latest=await read(runPath+pipeline).catch(()=>undefined)
  if(!latest||checkRun(latest)!==pipeline||!sameAttempt(state,latest))
    return outcome('unknown',job.action==='build'?pipeline:msg.externalId)
  events.push(...rows)
  return outcome('confirmed',externalId)
}

async function main(){
  const stat=fstatSync(3)
  requireMatch(stat.isFile()&&stat.size>0&&stat.size<=65536)
  const identity=JSON.parse(readFileSync(3,'utf8'))
  let size=0
  const chunks:Buffer[]=[]
  for await(const data of process.stdin){requireMatch((size+=data.length)<=1024*1024);chunks.push(data)}
  const result=await hosted(JSON.parse(Buffer.concat(chunks).toString()),identity)
  process.stdout.write(JSON.stringify(result)+'\n')
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(()=>{process.exitCode=1})
