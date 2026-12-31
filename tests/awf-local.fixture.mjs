import {promisify} from 'node:util'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {execFile,spawn} from 'node:child_process'
import {resolve} from 'node:path'
import {mkdir,mkdtemp,writeFile,rm,realpath} from 'node:fs/promises'
import {connect} from '../connector/session.ts'
import {runOnce,loop} from '../connector/run.ts'
import {orderSettings} from '../connector/awf/settings.ts'
import {previewServer} from '../connector/awf/preview.mjs'
const exec=promisify(execFile)

export async function localFixture(t,f){
  const controller=new AbortController(), workers=[]
  await mkdir('.runtime',{recursive:true})
  const dir=await realpath(await mkdtemp('.runtime/awf-sample-'))
  const root=resolve(dir,'jobs'),source=resolve(dir,'source'),store=resolve(dir,'objects')
  const server=previewServer(store)
  const sessions=[]
  t.after(async()=>{
    controller.abort()
    await Promise.allSettled(workers)
    await Promise.all(sessions.map(session=>session.close()))
    server.closeAllConnections()
    if(server.listening)await new Promise(done=>server.close(done))
    await rm(dir,{recursive:true,force:true})
  })
  for(const path of [root,source,store])await mkdir(path,{mode:0o700})
  const git=async(...args)=>(await exec('git',['-c','core.hooksPath=/dev/null','-C',source,...args])).stdout.trim()
  await git('init','--quiet')
  await writeFile(source+'/index.html','initial')
  await git('add','--all')
  await git('-c','user.name=Test','-c','user.email=test@invalid','commit','--quiet','-m','initial')
  const base=await git('rev-parse','HEAD')
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const client=dir+'/fixture.mjs'
  // A protocol double provides the decisions. All repository, build, domain and preview operations are real.
  await writeFile(client,'#!'+process.execPath+'\n'+[
    "import {writeFile,readFile} from 'node:fs/promises'",
    "if(process.argv[2]==='--version'){console.log('codex-cli 0.0.0-test');process.exit(0)}",
    "let text='';for await(const part of process.stdin)text+=part",
    "if(process.env.DEVFLOW_TOKEN||process.env.AWF_LOCAL||text.includes('dfa_'))throw Error()",
    "const input=JSON.parse(text.slice(text.indexOf('\\n')+1)),flow=input.context.workflow",
    "if(flow.materials.prototype.prototypeBody==='参照说明'&&flow.materials.files[0].text!=='<p>展示完成，保留入口</p>') throw Error()",
    "if(flow.failedTestDraft&&(await readFile('index.html','utf8'))!=='<main>完成</main>')throw Error()",
    "const updated=flow.failedTestDraft||flow.feedback?.at(-1)?.reason==='补充完成标记'||flow.integrationFailure?.category==='compile'",
    "if(flow.step==='plan'&&input.context.requirement.title==='补齐漏项'&&!flow.planningRetry){await writeFile(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({evidence:'首轮遗漏',tasks:[{title:'界面',key:'ui',end:'Web',criteria:['完成']}]}));process.exit(0)}",
    "if(flow.step==='plan'){await writeFile(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({evidence:'已检查端与条款',tasks:[{title:'界面',key:'ui',end:'Web',criteria:['完成']},{title:'接口',key:'api',end:'API',criteria:['范围']}]}));process.exit(0)}",
    "const api=input.context.task?.end==='API'",
    "if(flow.step==='develop'&&!flow.previous.length) await writeFile(api?'scope.json':'index.html',api?JSON.stringify({scope:'本人'}):updated?'<main>已完成</main>':'<main>完成</main>')",
    "if(input.context.requirement.title==='合并冲突'&&api&&flow.step==='develop'){if(flow.mergeConflict&&!(await readFile('index.html','utf8')).includes('<<<<<<<'))throw Error();await writeFile('index.html',flow.mergeConflict?'<main>完成 · 本人</main>':'<main>本人</main>')}",
    "if(flow.step==='fix') await writeFile('index.html',input.item.round?'<main>已完成</main>':'<main>完成中</main>')",
    "if(api||flow.tasks?.length===2){if(JSON.parse(await readFile('scope.json','utf8')).scope!=='本人')throw Error()}",
    "if(!api&&!(await readFile('index.html','utf8')).includes('完成'))throw Error()",
    "const pass=!flow.controlledChecks?.some(c=>!c.passed)",
    "const defect=!pass&&input.kind==='task'&&input.context.scope.capabilities.includes('report')?{title:'缺少已完成标记',desc:'打开首页未见已完成',expect:'显示已完成'}:undefined",
    "await writeFile(process.argv[process.argv.indexOf('--output-last-message')+1],JSON.stringify({evidence:'回读源码',pass,defect,criteria:[api?'范围':'完成'],checks:flow.clauses.map(c=>({id:c.id,pass,evidence:'已核对页面'}))}))",
  ].join('\n'),{mode:0o700})
  const testCmd=[process.execPath,'-e',"if(!require('fs').readFileSync('index.html','utf8').includes('完成'))process.exit(1)"]
  const config={client,root,source,store,previewPort:server.address().port,test:testCmd,
    build:[process.execPath,'-e',"const fs=require('fs');fs.mkdirSync('dist');fs.copyFileSync('index.html','dist/index.html')"]}

  async function attach(worker,role,steps,{browser=false,build=config.build,report=false,test=config.test,ends=['Web']}={}){
    const channel=process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':'')
    const runner=fileURLToPath(new URL('./awf-browser.fixture.mjs',import.meta.url))
    const browserTest=browser?[process.execPath,runner,channel||chromium.executablePath()]:undefined
    const grant=await f.grant(worker,report?[role,'report']:[role])
    const session=await connect(grant.config)
    sessions.push(session)
    const path=resolve(dir,worker+'.json')
    await writeFile(path,JSON.stringify({...config,browserTest,build,test,profile:{repository:'default',environment:'local',worker,base,ends,browser,steps}}))
    const local=await orderSettings({...process.env,DEVFLOW_AWF_CONFIG:path})
    const log=async (fn,name,...args)=>{
      try{return await fn(name,...args)}catch(error){t.diagnostic([name,error.code,error.message].join(' · '));throw error}
    }
    const endpoint={readMaterials:session.readMaterials,call:log.bind(null,session.call),write:log.bind(null,session.write)}
    const next=()=>runOnce(endpoint,local,[role],controller.signal)
    next.start=()=>workers.push(loop(endpoint,local,{signal:controller.signal,once:false,actions:[role],pollMs:180,
      emit:row=>{if(row.code)t.diagnostic(row.code)}}))
    // Exercise the standalone entry point as a separate process. Only the
    // disposable project's credentials go to this worker, never to its child.
    next.daemon=()=>{
      const child=spawn(process.execPath,['connector/worker.ts'],{stdio:'ignore',env:{
        PATH:process.env.PATH,HOME:dir,TMPDIR:dir,DEVFLOW_URL:f.url,DEVFLOW_PROJECT:f.project,
        DEVFLOW_TOKEN:grant.token,DEVFLOW_ACTIONS:role,DEVFLOW_POLL_MS:'150',DEVFLOW_AWF_CONFIG:path}})
      const stop=()=>{if(child.exitCode==null&&child.signalCode==null)child.kill('SIGTERM')}
      controller.signal.addEventListener('abort',stop,{once:true})
      workers.push(once(child,'close').then(()=>controller.signal.removeEventListener('abort',stop)))
      return child
    }
    return next
  }
  return {dir,git,source,store,attach,port:config.previewPort}
}
