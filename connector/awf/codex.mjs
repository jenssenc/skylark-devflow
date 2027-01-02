import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {constants,createReadStream} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,writeFile,readFile,readdir,lstat,copyFile,link,rm,realpath} from 'node:fs/promises'
import {dirname,resolve,relative} from 'node:path'
import {hash,buildId,verifyPreview as checkPreview} from './preview.mjs'
import {restorePreview} from './preview-restore.ts'
import {model as invoke} from './clients.mjs'
import {checkComposition,deliveryBasis,planFor,sourceBuilds,sourceInputs,suggestionFor,supportIssue} from './workflow.ts'
import {confirmVerification,confirmWorktree,preparedPaths,waitStatus} from './transient.ts'
import {checkoutIdentity} from './files.ts'
import {checkSource} from './source.mjs'
import {sealWait,restoreWait} from './wait-draft.ts'
import {materialEvidence} from './materials.ts'
import {readBundle,readSite,previewKey} from './artifacts.ts'
import {canonical} from './observations.ts'

// This adapter has its own process group. Losing the Worker IPC link also
// stops the group if a model or tool produces no further output.
if(process.channel)process.once('disconnect',()=>{
  try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}
})
process.umask(0o077)

const config=JSON.parse(process.env.AWF_LOCAL)
const root=process.cwd(), cwd=resolve(root,'work')
// Monotonic, non-overlapping wall time of real local commands. Never count
// idle polling, credential probes, lease renewals or waiting for a PM.
let elapsed=0,activeSince
const active=()=>Math.floor(elapsed+(activeSince===undefined?0:performance.now()-activeSince))
async function measured(fn){
  if(activeSince!==undefined)return fn()
  activeSince=performance.now()
  try{return await fn()}finally{elapsed+=performance.now()-activeSince;activeSince=undefined}
}
const send=value=>{
  const activeMs=active()
  if(value.type==='progress'&&activeMs>0)value.activeMs=activeMs
  process.stdout.write(JSON.stringify(value)+'\n')
}
const exec=promisify(execFile)
// Commands and paths come exclusively from the local operator. No platform tokens,
// prompt text, model output or shell fragments in the environment or command line.
const env={PATH:process.env.PATH,LANG:'C.UTF-8',HOME:resolve(root,'home'),TMPDIR:resolve(root,'tmp'),
  CI:'1',PORT:'0',AWF_DATA_DIR:resolve(root,'data'),npm_config_cache:resolve(root,'npm-cache'),
  XDG_CACHE_HOME:resolve(root,'cache'),GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_ALLOW_PROTOCOL:'file',
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_AUTHOR_NAME:'AWF',GIT_AUTHOR_EMAIL:'local@invalid',
  GIT_COMMITTER_NAME:'AWF',GIT_COMMITTER_EMAIL:'local@invalid'}
const git=(...args)=>measured(async()=>{
  const {stdout}=await exec('git',['-c','core.hooksPath=/dev/null',...args],{cwd,env,timeout:60000})
  return args.includes('-z')?stdout:stdout.trim()
})
const sha=value=>{if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))throw Error();return value}
const bundle=code=>resolve(config.store,sha(code)+'.bundle')
async function save(code){
  const tmp=resolve(config.store,randomUUID()+'.tmp')
  try{
    await git('bundle','create',tmp,'HEAD')
    try{await link(tmp,bundle(code))}catch(err){if(err.code!=='EEXIST')throw err}
  }finally{await rm(tmp,{force:true})}
}
async function artifactId(code){
  return (await readBundle(config.store,code)).build
}
async function apply(code,integrating=false,manual=false,expected){
  // A human can submit a commit in the approved repository before a Worker
  // has created a bundle. Never take a repository URL from the delivery.
  if(manual){
    await git('fetch','--no-tags','--no-recurse-submodules',config.source,sha(code))
    record.inputs.push({code,manual:true,fromSource:true})
  }
  else {
    const artifact=await readBundle(config.store,sha(code),expected)
    await git('fetch','--no-tags','--no-recurse-submodules',artifact.path,'HEAD')
    record.inputs.push({code,build:artifact.build})
  }
  if(await git('rev-parse','FETCH_HEAD')!==code)throw Error()
  // A task verified before a target advance may still be merged into the new
  // approved head. Never reset the worktree to the old base or join unrelated
  // histories. A merge conflict goes through the original source attribution.
  const base=config.profile.base
  const common=await git('merge-base',base,code)
  if(common!==base){
    let original
    for(const approved of config.upstream?.approvedBases??[]){
      if(approved===base)continue
      try{await git('merge-base','--is-ancestor',approved,common);original=approved;break}catch{/* try another local approval */}
    }
    if(!original)throw Error()
    ;(record.inherited??=[]).push({code,original,base})
  }
  await git('merge','--no-edit','--no-stat',integrating?'--no-ff':'--ff',code)
}
const command=(argv,extra={})=>measured(()=>runCommand(argv,extra))
async function runCommand(argv,extra){
  const child=spawn(argv[0],argv.slice(1),{cwd,env:{...env,...extra},shell:false,stdio:'ignore'})
  const [status,signal]=await once(child,'close')
  record.checks.push({step:extra.AWF_STEP??category,command:hash(JSON.stringify(argv)),status,signal})
  if(status!==0)throw signal?Object.assign(new Error(),{code:'INTERRUPTED'}):new Error()
}
async function preview(code){
  const key=randomUUID().replaceAll('-',''),dir=resolve(config.store,'preview-'+key),files=Object.create(null)
  const dist=resolve(cwd,config.output)
  if(!(await lstat(dist)).isDirectory()||await realpath(dist)!==dist)throw Error()
  await mkdir(dir,{mode:0o700})
  let total=0,count=0
  async function snapshot(path){
    const target=resolve(dir,'site',relative(dist,path))
    await mkdir(target,{mode:0o700})
    const entries=await readdir(path,{withFileTypes:true})
    for(const entry of entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      if(++count>10000)throw Error()
      if(entry.name.startsWith('.'))continue
      const from=resolve(path,entry.name)
      if(entry.isDirectory()){await snapshot(from);continue}
      const info=await lstat(from)
      if(!info.isFile()||info.nlink!==1||info.size>16777216||(total+=info.size)>134217728)throw Error()
      const dest=resolve(target,entry.name)
      await copyFile(from,dest)
      files[relative(dist,from)]=hash(await readFile(dest))
    }
  }
  await snapshot(dist)
  if(!files['index.html'])throw Error()
  const build=buildId(code,files),expiresAt=new Date(Date.now()+86400000).toISOString()
  const seal=record.source?{}:{runId:record.id,bundleDigest:record.bundleDigest}
  await writeFile(dir+'/manifest',JSON.stringify({code,build,expiresAt,files,manifest:record.manifest,...seal}),{mode:0o600,flag:'wx'})
  const url='http://127.0.0.1:'+config.previewPort+'/'+key+'/'
  await verifyPreview({preview:url,build,code})
  return {preview:url,build,expiresAt}
}
const verifyPreview=item=>checkPreview(config.store,config.previewPort,item,record.manifest)
async function reviewPreview(flow){
  if(!flow.external)return verifyPreview(flow.candidate)
  const key=previewKey(flow.candidate.preview,config.previewPort)
  await readSite(config.store,key,{...flow.candidate,manifest:flow.manifest},true)
}
async function checkHosted(context){
  if(!process.connected)throw Error()
  const approval=once(process,'message')
  send({checkpoint:'preview'})
  const [receipt]=await approval
  if(receipt?.approved!=='preview'||!(Date.parse(receipt.until)>Date.now()))throw Error()
  context.workflow.external.until=receipt.until
  return checkSource(config,context)
}
// Never send raw build logs to the platform. A trusted check may name a
// failed file, but only a unique change in the current inputs can own it.
async function failureOwner(flow,diagnostic){
  const tasks=flow.sources.filter(s=>s.kind==='task')
  if(tasks.length===1)return tasks[0]
  const info=await lstat(diagnostic).catch(()=>null)
  if(!info?.isFile()||info.nlink!==1||info.size>1024)return
  const path=(await readFile(diagnostic,'utf8')).trim()
  if(!/^[\p{L}\p{N}_. -]+(\/[\p{L}\p{N}_. -]+)*$/u.test(path)||path.split('/').some(part=>part.startsWith('.')))return
  const owners=[]
  for(const task of tasks){
    const changed=await git('diff','--name-only','-z',flow.base+'...'+sha(task.code),'--',path)
    if(changed.split('\0').includes(path))owners.push(task)
  }
  if(owners.length===1){failureDetail='，请核对 '+path;return owners[0]}
}
let category='environment',rework,draft,improvement,failureDetail=''
const record={provider:config.provider,client:config.version,checks:[],inputs:[]}
const model=input=>measured(()=>invoke(config,root,input,send,record))

// A snapshot proves which revisions were supplied. It cannot prove that a
// person or model understood the contents. Keep only references and hashes.
function references({context,skills=[],baseSkills=[]}){
  const fingerprint=data=>hash(canonical(data))
  const guide=entry=>({id:entry.id??entry.slug,version:entry.version,sha256:fingerprint(entry)})
  const {prototype,rules,copy}=context.workflow.materials??{}
  return {snapshotId:context.snapshotId,workRevision:context.run.workRevision,scopeRevision:context.requirement?.scopeRevision,
    knowledge:(context.knowledge??[]).map(entry=>({id:entry.id,rev:entry.rev,phase:entry.phase,sha256:fingerprint(entry)})),
    guides:baseSkills.map(guide),skills:skills.map(guide),
    prototype:prototype&&fingerprint(prototype),rules:rules&&fingerprint(rules),copy:copy&&fingerprint(copy),
    criteria:fingerprint(context.workflow.clauses??[]),
    ...(context.workflow.coordination&&{coordination:fingerprint(context.workflow.coordination)}),
    ...(context.workflow.repairGuidance&&{repairGuidance:fingerprint(context.workflow.repairGuidance)}),
    ...(context.workflow.resume&&{resume:{round:context.workflow.resume.round,sha256:fingerprint(context.workflow.resume)}}),
    decisions:context.decisions.map(decision=>({id:decision.id,revision:decision.revision,sha256:fingerprint(decision)}))}
}

async function execute(input){
  const {item,context}=input,flow=context.workflow,{step,base}=flow
  const restoring=Object.hasOwn(flow,'restorePreview')
  if(restoring){category='approval';failureDetail='，原预览、组合清单或本轮授权不一致，请核对原集成记录'}
  if(flow.resume&&(!Number.isSafeInteger(flow.resume.round)||flow.resume.round<1||flow.resume.round>=input.round||flow.resume.step!==step))throw Error()
  if(!config.profile.steps.includes(step)||base!==config.profile.base||config.profile.repository!==flow.repository||
      config.profile.environment!==flow.environment)throw Error()
  if(flow.template&&(![1,2].includes(flow.template.version)||flow.template.kind!==(input.kind==='bug'?'bug':'requirement'))){
    category='approval';failureDetail='，执行模板不受当前客户端支持';throw Error()
  }
  if(input.maxCost!=null||config.profile.metered){
    if(!config.profile.metered||!config.profile.costUnit||config.profile.costUnit!==input.costUnit||
       process.env.AWF_METER_RUN!==context.run.id||!process.env.AWF_METER_JOB||
       !Number.isFinite(input.maxCost)||input.maxCost<=0||!Number.isFinite(input.cost)||input.cost<0||input.cost>=input.maxCost||
       context.scope.maxCost!=null&&input.maxCost>context.scope.maxCost||!(Date.parse(input.deadline)>Date.now()))throw Error()
  }
  const external=checkSource(config,context)
  if(!restoring)checkComposition(context)
  if(resolve(config.root,input.workspace)!==root||context.scope.workspace!==input.workspace)throw Error()
  Object.assign(record,{id:context.run.id,round:input.round,workId:item.id,project:context.project.id,
    version:config.version,step,base,workspace:input.workspace,template:flow.template,contentId:context.contentId,manifest:flow.manifest,sources:flow.sources,
    references:references(input),...(restoring&&{restoreFrom:flow.restorePreview?.runId}),
    materials:flow.materials?.files&&materialEvidence(flow.materials.files),
    ...(flow.planning&&{planning:{runId:flow.planning.runId,revision:flow.planning.revision,
      scopeRevision:flow.planning.scopeRevision,taskIds:flow.planning.taskIds}}),
    decisions:context.decisions.map(({id,revision})=>({id,revision})),scopeRevision:flow.materials?.scopeRevision,
    ...(flow.source&&{source:flow.source,providerStamp:flow.external?.stamp})})
  await writeFile(resolve(root,'job.json'),JSON.stringify(record),{flag:'wx',mode:0o600})
  const ref={id:item.id,revision:item.revision},verdict={...ref,build:item.build,round:item.round}
  const terminal=(command,data)=>({type:'command',command,payload:data})
  // Recovery is a distinct, local-only path. Even a missing or unusable
  // original must never fall through to checkout, merge, build or a model.
  if(restoring){
    if(item.id!==context.run.workId||item.revision!==context.run.workRevision)throw Error()
    const {proof,payload}=await measured(()=>restorePreview(config,context,root))
    Object.assign(record,proof)
    return terminal('workflow.integrate',{...ref,...payload})
  }
  for(const dir of [cwd,env.HOME,env.TMPDIR,env.AWF_DATA_DIR])await mkdir(dir,{mode:0o700})
  send({type:'progress',progress:'已准备独立工作区 · '+step})
  await git('init','--quiet',...(base.length===64?['--object-format=sha256']:[]))
  await git('fetch','--no-tags','--no-recurse-submodules',config.source,sha(base))
  await git('checkout','-b','awf-'+input.workspace,base)
  record.checkout=await checkoutIdentity(config.root,input.workspace)
  if(step==='develop'||step==='fix'){
    if(!process.connected)throw Error()
    const receipt=once(process,'message')
    send({checkpoint:'checkout'})
    const [pinned]=await receipt
    if(pinned?.approved!=='checkout'||pinned.checkout!==record.checkout)throw Error()
  }
  if(context.hiddenDependencies>0||flow.mergeInputs===null){category='approval';throw Error()}
  const request=step==='assist'&&flow.assistance?.at(-1)
  if(step==='assist'&&(!request||request.declined||request.withdrawn||request.receivedAt||request.result)){
    category='approval';failureDetail='，当前协助请求已失效或缺少授权依据';throw Error()
  }
  if(request?.kind==='change'&&(!request.supportCode||!request.supportTask)){
    return terminal('task.resume',{...ref,reason:'无法读取当前授权内的已验证协助成果，请核对授权及交付依据',declined:true})
  }
  if(request?.kind==='change'){
    const issue=supportIssue(flow,item.id,request.supportTask)
    if(issue)return terminal('task.resume',{...ref,reason:issue,declined:true})
  }
  category='conflict'
  const inputs=sourceInputs(context,item.code)
  failureDetail='，请核对本轮来源的构建摘要和人工提交标记'
  const builds=sourceBuilds(context,item)
  failureDetail=''
  const sources=[...inputs.keys()]
  // Provenance selects the local reader only. Do not pass an extra list of
  // commits (including references for a different step) to either client.
  delete flow.manualInputs
  delete flow.inputBuilds
  for(const [code,manual] of inputs){
    const expected=code===flow.failedTestDraft?input.draftDigest:step==='verify'&&!manual?item.build:builds.get(code)
    if(!manual&&builds.has(code)&&builds.get(code)!==expected){
      failureDetail='，来源提交与本轮构建摘要冲突';throw Error()
    }
    try{await apply(code,step==='integrate',manual,expected)}catch(error){
      if(!manual&&expected&&error.code==='LOCAL_STATE'){
        failureDetail='，来源提交包与获准的提交号或构建摘要不符';throw error
      }
      const conflicts=await git('diff','--name-only','--diff-filter=U')
      if(step==='develop' && flow.mergeInputs?.length && code===item.code && conflicts && await git('rev-parse','MERGE_HEAD')===code){
        flow.mergeConflict=true
        continue
      }
      if(step==='integrate' && conflicts){
        const owners=flow.sources.filter(s=>s.kind==='task'&&s.code===code)
        if(owners.length===1)rework={task:owners[0].id,manifest:flow.manifest}
        else failureDetail='，无法从冲突提交确定唯一的返工任务'
      }
      throw error
    }
  }
  const head=await git('rev-parse','HEAD')
  if(['verify','review'].includes(step)&&head!==sources[0])throw Error()
  for(const code of sources)if(!flow.mergeConflict||code!==item.code)await git('merge-base','--is-ancestor',code,head)
  category='environment'
  let prepared
  if(config.prepare && !flow.mergeConflict){
    await command(config.prepare,{AWF_STEP:'prepare'})
    if(head!==await git('rev-parse','HEAD'))throw Error()
    try{prepared=preparedPaths(await git(...waitStatus))}catch{
      failureDetail='，准备依赖后出现未忽略的工作区变更';throw Error()
    }
  }
  if(step==='integrate'){
    const tasks=flow.sources.filter(s=>s.kind==='task')
    try{
      category='compile'
      await command(config.build,{AWF_FAILED_PATH_FILE:resolve(env.TMPDIR,'build-path')})
      category='test'
      await command(config.test,{AWF_FAILED_PATH_FILE:resolve(env.TMPDIR,'test-path')})
    }catch(error){
      if(error.code||error.errno)category='environment'
      else {
        const kind=category
        const file=resolve(env.TMPDIR,kind==='compile'?'build-path':'test-path')
        category='environment'
        let source=await failureOwner(flow,file)
        if(!source&&config.profile.steps.includes('plan')){
          // A coordinator may diagnose an ambiguous failure, never modify a
          // branch, mark a test passed or select a task outside this manifest.
          flow.integrationFailure={category:kind,manifest:flow.manifest}
          send({type:'progress',progress:'组合检查失败，协调端只读核对本轮来源'})
          const answer=await model(input)
          source=tasks.find(t=>t.id===answer.returnTo)
          if(source)failureDetail='，'+answer.evidence.slice(0,800)
        }
        if(source){category=kind;rework={task:source.id,manifest:flow.manifest}}
        else {category='conflict';failureDetail='，未能确定唯一返工任务'}
      }
      throw error
    }
    if(head!==await git('rev-parse','HEAD')||await git('status','--porcelain','--untracked-files=no'))throw Error()
    category='environment'
    await save(head)
    record.bundleDigest=await artifactId(head)
    const published=await measured(()=>preview(head))
    record.previewKey=previewKey(published.preview,config.previewPort)
    record.expiresAt=published.expiresAt
    checkSource(config,context)
    if(flow.source){
      const artifact=config.upstream.artifactFile
      record.digest=published.build
      if(artifact){
        const path=resolve(cwd,artifact),info=await lstat(path)
        if(!info.isFile()||info.nlink!==1||!info.size||await realpath(path)!==path)throw Error()
        const sealed=resolve(config.store,'artifact-'+record.id)
        await copyFile(path,sealed,constants.COPYFILE_EXCL)
        const checksum=createHash('sha256')
        for await(const chunk of createReadStream(sealed))checksum.update(chunk)
        record.digest=checksum.digest('hex')
      }
      // Only references to sealed inputs travel to the separate local reader.
      // The reader never uses a path, branch or program selected by a model.
      const candidate={project:record.project,repository:flow.repository,environment:flow.environment,
        workId:item.id,runId:record.id,base,code:head,manifest:flow.manifest,build:published.build,
        digest:record.digest,source:flow.source,sources:flow.sources,createdAt:new Date().toISOString(),
        bundleDigest:record.bundleDigest,previewKey:record.previewKey,file:!!artifact}
      await writeFile(resolve(config.store,'candidate-'+record.id+'.json'),JSON.stringify(candidate),{flag:'wx',mode:0o600})
    }
    return terminal('workflow.integrate',{...ref,manifest:flow.manifest,...published,code:head,
      ...(record.digest&&{artifactDigest:record.digest}),evidence:'已核对 '+flow.sources.length+' 项来源、组合构建、自测及预览版本'})
  }
  if(step==='verify'){
    if(flow.manualSubmission===true){
      await save(head)
      record.inputs[0]={code:head,build:await artifactId(head),manual:true}
    }else if(!item.build||record.inputs[0]?.build!==item.build)throw Error()
    record.tested={code:head,build:item.build,round:item.round}
  }
  if(step==='review'){
    for(const source of flow.sources)await git('merge-base','--is-ancestor',sha(source.code),head)
    await reviewPreview(flow)
    record.previewKey=previewKey(flow.candidate.preview,config.previewPort)
    record.expiresAt=flow.candidate.expiresAt
    record.tested={code:head,build:flow.candidate.build}
  }
  if(flow.waitDraft){
    try{
      if(flow.mergeConflict||step!=='develop'||flow.failedTestDraft)throw Error()
      await measured(()=>restoreWait(config,context,input.workspace,head,prepared))
      record.resumedWait=flow.waitDraft
      send({type:'progress',progress:'已核对并恢复原开发端第 '+flow.waitDraft.round+' 轮的未交付改动'})
    }catch{
      throw Object.assign(new Error(),{category:'approval',summary:'等待草稿与原工作区、当前资料、基线或授权不匹配，未启动客户端，请核对原轮次'})
    }
  }
  const edit=step==='develop'||step==='fix'
  if(step==='review'||step==='verify'){
    category='test'
    const results=[]
    const verifyDirectory=async()=>{
      try{await confirmVerification(config.root,input.workspace,head,record.checkout)}
      catch{throw Object.assign(new Error(),{category:'approval',summary:'独立验证目录、分支或待测提交已变化，已保留现场，请核对后重验'})}
    }
    await verifyDirectory()
    const check=async(name,args,extra)=>{
      try{await command(args,extra);results.push({name,passed:true})}
      catch(error){if(error.code||error.errno){category='environment';throw error};results.push({name,passed:false})}
      await verifyDirectory()
    }
    const runEnv={AWF_STEP:step,AWF_BUILD:flow.candidate?.build??item.build,AWF_CODE:head}
    await check('test',config.test,runEnv)
    if(config.profile.browser){
      // A signed cleanup, feedback or candidate replacement may have happened
      // during the local checks. Revalidate the exact hosted preview before use.
      if(external)await checkHosted(context)
      else checkSource(config,context)
      await check('browser',config.browserTest,{...runEnv,AWF_PREVIEW_URL:external??flow.candidate?.preview??'',
        ...(external&&{AWF_PROVIDER_STAMP:flow.external.stamp})})
      if(external)await checkHosted(context)
      else checkSource(config,context)
    }
    flow.controlledChecks=results
  }
  category='environment'
  send({type:'progress',progress:'调用外部客户端 · '+config.version})
  let answer
  try{answer=await model(input)}catch(error){
    if(error.interruption&&!config.controlled&&!record.checks.length&&!record.toolResults&&!record.previewKey&&!record.tested&&
      !flow.mergeConflict&&!flow.waitDraft&&!flow.failedTestDraft&&!draft&&!rework&&(head===base||sources.includes(head))&&
      head===await git('rev-parse','HEAD')&&!await git('status','--porcelain','--untracked-files=all','--ignored=matching')){
      record.interruption={...error.interruption,head}
    }
    throw error
  }
  const {evidence}=answer
  if(flow.controlledChecks?.some(c=>!c.passed) && (step==='review'?!answer.checks?.some(c=>c.pass===false):answer.pass!==false)){
    category='test';throw Error()
  }
  if(answer.decision||answer.assist){
    // A question ends the lease. Do not detach unsubmitted work from its
    // owner by treating a dirty or indeterminate checkout as a clean wait.
    record.wait={command:answer.decision?'decision.create':'task.assist',head,prepared}
    try{
      if(flow.mergeConflict||resolve(dirname(root),input.workspace)!==root)throw Error()
      if(step==='develop'&&config.profile.waitDraft&&!flow.failedTestDraft){
        record.wait.digest=await measured(()=>sealWait(config,context,input.workspace,head,prepared))
      }else await measured(()=>confirmWorktree(dirname(root),input.workspace,head,prepared))
    }catch{
      record.wait.held=true
      const action=answer.decision?'产品提问':'协助请求'
      throw Object.assign(new Error(),{category:'approval',summary:'工作区有改动或状态无法核实，未发送'+action+'。已保留原工作区，请核对后再交回或接管'})
    }
  }else if(!edit&&(head!==await git('rev-parse','HEAD')||await git('status','--porcelain','--untracked-files=no')))throw Error()
  const wait=record.wait?.digest?{waitDigest:record.wait.digest}:{}
  if(answer.decision && (step==='develop'||step==='plan'))return terminal('decision.create',{
    ...wait,req:context.requirement.id,revision:context.requirement.revision,...(step==='develop'&&{task:item.id}),
    title:answer.decision.title,options:answer.decision.options,reason:answer.decision.reason,evidence:evidence.slice(0,2000)})
  if(step==='develop'&&answer.assist)return terminal('task.assist',{...answer.assist,...ref,...wait})
  if(answer.improvement)improvement=suggestionFor(context,answer.improvement)
  if(step==='plan')return planFor(flow,answer,item.revision)
  if(step==='assist')return terminal('task.resume',{...ref,reason:evidence,declined:answer.declined===true})
  if(step==='review'){
    await reviewPreview(flow)
    if(!external)checkSource(config,context)
  }
  if(step==='review')return terminal('workflow.review',{...ref,manifest:flow.manifest,build:flow.candidate.build,code:head,
    ...(external&&{providerStamp:flow.external.stamp}),
    checks:answer.checks,...(answer.returnTo&&{returnTo:answer.returnTo})})
  if(step==='verify')return input.kind==='bug'?terminal('bug.retest',{...verdict,pass:answer.pass,verdict:evidence}):
    terminal('task.verify',{...verdict,pass:answer.pass,criteria:answer.criteria,evidence,...(answer.defect&&{defect:answer.defect})})
  if(!edit||head!==await git('rev-parse','HEAD'))throw Error()
  const basis=step==='develop'?deliveryBasis(input,answer):{}
  // Check the proposed paths before staging, including untracked files and
  // deletion of the original side of a rename.
  const pending=(await git('ls-files','-z','--modified','--others','--exclude-standard')).split('\0').filter(Boolean)
  const outside=p=>/(^|\/)(\.env($|\.)|\.(codex|claude)\/)|\.(key|pem)$/i.test(p)||
    config.writePaths&&!config.writePaths.some(dir=>p===dir||p.startsWith(dir+'/'))
  if(pending.some(outside)){category='approval';failureDetail='，改动超出本机批准路径';throw Error()}
  await git('add','--all')
  const changed=(await git('diff','--cached','--no-renames','--name-only','-z')).split('\0').filter(Boolean)
  const inherited=step==='develop'&&item.code && item.code!==head&&flow.previous?.length>0
  if(!changed.length&&!inherited&&!flow.mergeConflict)throw Error()
  if(changed.some(outside)){
    category='approval';failureDetail='，改动超出本机批准路径';throw Error()
  }
  if(flow.mergeConflict)await git('diff','--cached','--check')
  if(changed.length||flow.mergeConflict)await git('commit','--quiet','-m','本地隔离研发交付')
  const code=await git('rev-parse','HEAD')
  for(const source of sources)await git('merge-base','--is-ancestor',source,code)
  await save(code)
  record.bundleDigest=await artifactId(code)
  try{await command(config.test,{AWF_STEP:step,AWF_CODE:code,AWF_BUILD:record.bundleDigest})}catch(error){
    if(error.code||error.errno)throw error
    category='test'
    draft=code
    throw error
  }
  if(await git('status','--porcelain','--untracked-files=no')||code!==await git('rev-parse','HEAD'))throw Error()
  if(await artifactId(code)!==record.bundleDigest)throw Error()
  const facts={code,build:record.bundleDigest,evidence}
  if(step==='fix')return terminal('bug.fix',{...ref,...facts,fix:evidence})
  record.deliveryBasis=hash(canonical(basis))
  return {type:'report',...facts,...basis,environment:config.profile.environment,...(answer.risk&&{risk:answer.risk}),tests:{status:'passed',summary:'本地受控自测命令通过'}}
}
let terminal
try{
  const chunks=[]
  for await(const chunk of process.stdin)chunks.push(chunk)
  terminal=await execute(JSON.parse(Buffer.concat(chunks).toString()))
}catch(err){
  if(err.category)category=err.category
  const reason={environment:'本机环境、外部客户端结果或交付事实不完整，请核对隔离工作区',compile:'组合构建失败',
    test:'受控测试失败',approval:'外部作业等待确认或缺少必要资料',conflict:'来源提交不可用或组合冲突，保留工作区等待协调'}[category]
  terminal={type:'fail',reason:err.summary??reason+failureDetail,category,...(draft&&{draft}),...(rework&&{rework}),retryable:!rework&&(category==='test'||category==='compile')}
  if(record.interruption)terminal.interruption=record.interruption
}
const outcome=terminal.payload??terminal
if(improvement&&terminal.type!=='fail'){
  terminal.improvement=improvement
  record.improvement=hash(canonical(improvement))
}
// Final progress travels with the sealed evidence. Waiting for a progress
// receipt here could strand the result on stdout after the work has finished.
if(active()>0)record.activeMs=active()
Object.assign(record,{outcome:terminal.command??terminal.type,category:terminal.category,code:outcome.code??draft,
  build:outcome.build,finished:new Date().toISOString()})
await writeFile(resolve(root,'evidence.json'),JSON.stringify(record),{flag:'wx',mode:0o600})
send(terminal)
process.channel?.unref()
