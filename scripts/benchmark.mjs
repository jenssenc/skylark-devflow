import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {randomBytes,randomUUID} from 'node:crypto'
import {fixture} from '../tests/fixture.mjs'
import {connect} from '../connector/session.ts'
import {api} from '../connector/api.ts'
import {callTool} from '../connector/tools.ts'
import {emptyData} from '../src/types.ts'
import {filterQueue,matched,queue,pendingDecisions} from '../src/work/model.ts'
import {executionIndex,requirementLinks} from '../src/work/execution.ts'
import {gate} from '../server/extra/gate.ts'
import {parallel} from '../src/work/brief.ts'
import {relations} from '../src/work/relations.ts'
import {candidates} from '../server/automation/queue.ts'
import {publicData} from '../server/automation/view.ts'
import {workDetail} from '../server/automation/task-list.ts'
import {projectContext} from '../server/projects.ts'

const samples=Number(process.env.DF_BENCH_SAMPLES??7)
const size=Number(process.env.DF_BENCH_SIZE??4000)
assert.ok(Number.isInteger(samples)&&samples>=3&&samples<=100)
assert.ok(Number.isInteger(size)&&size>=10&&size<=20000)

function workload(count){
  const data=emptyData()
  const version='1.0.0'
  data.versions.push({id:'v1',name:version,state:'进行中',revision:1,date:'2030-02-01'})
  for(let index=0;index<count;index++){
    const id='LOAD-'+index
    const tasks=['前端','后端'].map((end,part)=>({id:'TASK-'+(2*index+part),title:end+'导出 '+index,
      end,owner:'',revision:1,state:'待领取',dependsOn:[],criteria:['导出列与筛选一致']}))
    data.requirements.push({id,version,revision:1,title:'导出筛选结果 '+index,desc:'按当前可见列导出',stage:'进行中',
      state:'已排期',tasks,logs:[],comments:[],ends:['前端','后端'],criteria:['导出列与筛选一致']})
    for(let part=0;part<3;part++){
      const blocked=index%10===0&&part===0
      data.bugs.push({id:'BUG-'+(3*index+part),req:id,task:tasks[0].id,title:'检查导出 '+index,
        revision:1,state:blocked?'待领取':'已关闭',block:true,owner:''})
    }
  }
  return data
}

function report(name,times,result){
  times.sort((left,right)=>left-right)
  console.log(JSON.stringify({name,medianMs:+times[Math.floor(times.length/2)].toFixed(3),maxMs:+times.at(-1).toFixed(3),result}))
}

async function measure(name,run,reference,prepare){
  const expected=await run()
  const cases=[{name,run,times:[]}]
  if(reference){
    assert.deepEqual(await reference(),expected,name)
    cases.push({name:name+'.full',run:reference,times:[]})
  }
  for(let trial=0;trial<samples;trial++){
    for(const sample of cases){
      if(prepare)await prepare()
      const start=performance.now()
      const value=await sample.run()
      sample.times.push(performance.now()-start)
      assert.deepEqual(value,expected,name)
    }
    if(reference)cases.reverse()
  }
  for(const sample of cases)report(sample.name,sample.times,expected)
}

// Large sign-off, cross-task history and many independent pending decisions.
// Each run rebuilds its own indexes. Do not measure a memoized previous result.
async function scaling(count){
  const data=workload(count)
  const user={id:'owner',name:'负责人',kind:'human',role:'admin'}
  const v=data.versions[0]
  data.members.push(user,{id:'developer',name:'研发',kind:'human',role:'dev'})
  Object.assign(v,{noteRevision:1,note:'已复核',signers:[user.name],signerIds:[user.id],confirmations:[{byId:user.id,by:user.name,noteRevision:1}]})
  const delivery={round:1,by:'研发',code:'commit',build:'build',tester:'测试',evidence:'构建记录',pass:true,verdict:'通过'}
  for(const [i,r] of data.requirements.entries()){
    r.stage='已验收'
    for(const task of r.tasks){
      Object.assign(task,{state:'已完成',owner:'研发',code:'commit',build:'build',round:1,evidence:'构建记录',
        rounds:[{...delivery,checks:[{by:delivery.tester,build:delivery.build,scopeRevision:1,criteria:task.criteria,verdict:'通过',pass:true}]}]})
    }
    const bug=data.bugs[i*3]
    Object.assign(bug,{state:'已关闭',rounds:[{...delivery}]})
    r.acceptance={by:user.name,version:v.name,scopeRevision:1,tasks:r.tasks.map(t=>({id:t.id,...delivery})),bugs:[{id:bug.id,task:bug.task,...delivery}]}
  }
  const ctx=projectContext('load','LOAD',data,user)
  await measure('release.check',()=>{
    const result=gate(ctx,v)
    assert.equal(result.ready,true)
    return [result.requirements.length,result.scopeRevision]
  })
  const r=data.requirements[0]
  r.tasks=data.requirements.flatMap(req=>req.tasks)
  for(const bug of data.bugs)bug.req=r.id
  r.stage='进行中'
  data.requirements=[r]
  data.runs=r.tasks.map(task=>({id:'R'+task.id,workId:task.id,kind:'task',state:'已完成'}))
  data.handoffs=data.runs.map(run=>({id:'H'+run.id,runId:run.id,kind:'task',workId:run.workId}))
  const latest=executionIndex(data).byRequirement.get(r.id)
  await measure('iteration.links',()=>{
    const {bugs,runs,manual,latestById,notes}=requirementLinks(r,data,latest)
    let history=0,current=0
    for(const run of runs){
      history+=notes.get(run.id)?.length??0
      if(latestById.has(run.id))current++
    }
    assert.equal(history,r.tasks.length)
    assert.equal(current,r.tasks.length)
    return [bugs.length,runs.length,manual.length,history,current]
  })
  data.bugs=[]
  data.runs=[]
  for(const [index,t] of r.tasks.entries()){
    if(index%2===0)continue
    const id='D'+index
    Object.assign(t,{state:'待协助',pendingDecisions:[id],dependsOn:[r.tasks[index-1].id]})
    data.decisions.push({id,req:r.id,tasks:[t.id],state:'待决策'})
  }
  await measure('mine.decisions',()=>{
    const rows=pendingDecisions(data,user)
    assert.equal(rows.length,count)
    assert.ok(rows.every(row=>row.ready===1))
    return [rows.length,rows[0].decision.id,rows.at(-1).decision.id]
  })
}

const dual=process.argv.includes('--agents')
const reportedSize=dual||process.argv.includes('--http')?Math.min(size,1000):size
console.log(JSON.stringify({node:process.version,samples,requirements:reportedSize,tasks:reportedSize*2,bugs:reportedSize*3}))
if(process.argv.includes('--scale')){
  await scaling(size)
}else if(!process.argv.includes('--http')&&!dual){
const data=workload(size)
const user={id:'owner',name:'负责人',kind:'human',role:'admin'}
data.members.push(user)
data.policies.push({mode:'auto'})
const ctx=projectContext('load','LOAD',data,user)
const items=queue(data,user)
await measure('board.default',()=>matched(data.requirements,{}).length)
await measure('board.search',()=>matched(data.requirements,{q:'TASK-91'}).length)
const searchIndex=new WeakMap()
await measure('board.search.indexed',()=>matched(data.requirements,{q:'TASK-91'},searchIndex).length)
await measure('mine.default',()=>filterQueue(items,{}).length)
await measure('mine.queue',()=>queue(data,user).length)
await measure('work.parallel',()=>{
  const {blocked,available}=parallel(data,user)
  return [blocked.length,available.length]
})
await measure('automation.candidates',()=>{
  const rows=candidates(ctx)
  return [rows.length,rows.filter(row=>row.reason==='等待关联阻塞缺陷解除').length]
})

const root=data.requirements[0]
const tasks=data.requirements.flatMap(parent=>parent.tasks)
root.tasks=tasks
data.requirements=[root]
data.bugs=[]
for(const [index,task] of tasks.entries()){
  if(index)task.dependsOn=[tasks[index-1].id]
}
const chain=projectContext('load','LOAD',data,user)
const chainQueue=()=>candidates(chain).filter(item=>item.reason==='前置任务未完成').length
assert.equal(chainQueue(),tasks.length-1)
assert.deepEqual(queue(data,user).map(item=>item.id),[tasks[0].id])
await measure('chain.mine',()=>queue(data,user).length)
await measure('chain.parallel',()=>parallel(data,user).blocked.length)
await measure('chain.candidates',chainQueue)
const executor={id:'lab',name:'依赖读取',kind:'agent',role:'agent',capabilities:['develop'],issuedBy:user.id,expiresAt:'2099-12-31T23:59:59Z'}
data.agents.push(executor)
data.members.push(executor)
let snapshot
const resetSnapshot=()=>{snapshot=projectContext('load','LOAD',structuredClone(data),executor)}
resetSnapshot()
await measure('chain.agent.snapshot',()=>{
  publicData(snapshot)
  const visible=snapshot.data.requirements[0].tasks
  assert.equal(visible.length,tasks.length)
  assert.equal(visible.at(-1).dependencies[0].id,tasks.at(-2).id)
  return visible.reduce((count,task)=>count+task.dependencies.length,0)
},undefined,resetSnapshot)
const projected=snapshot.data
projected.runs=tasks.map(task=>({kind:'task',workId:task.id,id:'RUN-'+task.id,progress:'处理中'}))
projected.runs.push({...projected.runs[0],id:'最新轮次',progress:'已提交'})
await measure('chain.agent.progress',()=>{
  const {taskRuns}=workDetail(projected,'requirement',root.id)
  assert.equal(taskRuns[tasks[0].id].id,'最新轮次')
  assert.equal(taskRuns[tasks.at(-1).id].progress,'处理中')
  assert.equal(Object.keys(taskRuns).length,tasks.length)
  return tasks.length
})
for(const task of tasks.slice(1))task.dependsOn=[tasks[0].id]
await measure('fanOut.relations',()=>relations(tasks,tasks[0].id).dependents.length)

}
if(dual){
  const app=await fixture()
  const clients=[]
  try{
    const {rows:[meta]}=await app.db.query('SELECT current_schema() AS schema')
    assert.match(meta.schema,/^t_[a-f0-9]{32}$/)
    const count=Math.min(size,1000)
    await app.act('automation.policy',{id:'default',revision:0,mode:'auto'})
    const developer=await app.grant('性能开发',['develop','fix','plan','maintain'])
    const verifier=await app.grant('性能验证',['verify'])
    const {requirements,bugs,versions}=workload(count)
    for(const parent of requirements){
      const task=parent.tasks[1]
      Object.assign(task,{state:'待测试',owner:developer.agent.name,round:1,code:task.id,build:task.id,evidence:'基准数据',
        rounds:[{round:1,by:developer.agent.name,byId:developer.agent.id,code:task.id,build:task.id,evidence:'基准数据',criteria:task.criteria}]})
    }
    await app.db.query('UPDATE df_project SET state=state || $2::jsonb WHERE id=$1',[app.project,{requirements,bugs,versions}])
    const roles=[developer,verifier]
    const jobs=roles.map((_,index)=>({kind:'task',id:requirements[1].tasks[index].id}))
    const actions=['develop','verify']
    const endpoints=roles.map(role=>api(role.config))
    for(const [index,role] of roles.entries()){
      const client=endpoints[index]
      const full=await client.snapshot()
      const reference={...client,snapshot:async()=>full}
      const fullBytes=Buffer.byteLength(JSON.stringify(full))
      const expected=await callTool(reference,'get_work',jobs[index])
      const tracked={...client,snapshot:async(mode,filters)=>{
        const response=await client.snapshot(mode,filters)
        const bytes=Buffer.byteLength(JSON.stringify(response))
        assert.equal(response.view,'work')
        assert.deepEqual(response.target,jobs[index])
        assert.ok(bytes<fullBytes && bytes<8192,actions[index]+' 应仅返回本次基准的单项详情')
        if(count>=100)assert.ok(bytes*20<fullBytes,actions[index]+' 单项详情退回整项目快照')
        console.log(JSON.stringify({role:actions[index],view:response.view,bytes,fullBytes}))
        return response
      }}
      assert.deepEqual(await callTool(tracked,'get_work',jobs[index]),expected)
      assert.equal(expected.queue.action,actions[index])
      clients.push(await connect(role.config))
    }
    console.log(JSON.stringify({clients:clients.length,requirements:count,tasks:count*2,bugs:count*3}))
    const readPair=async endpoints=>{
      const replies=await Promise.all(endpoints.map((client,index)=>callTool(client,'get_work',jobs[index])))
      return replies.map(reply=>[reply.item.id,reply.queue.action,reply.item.criteria.length])
    }
    const fullEndpoints=endpoints.map(client=>({...client,snapshot:()=>client.snapshot()}))
    await measure('http.pair.get_work',()=>readPair(endpoints),()=>readPair(fullEndpoints))
    await measure('mcp.pair.get_work',async()=>{
      const replies=await Promise.all(clients.map((client,index)=>client.call('get_work',jobs[index])))
      return replies.map(reply=>[reply.item.id,reply.queue.action,reply.item.criteria.length])
    })
    await measure('mcp.pair.get_project_context',async()=>{
      const replies=await Promise.all(clients.map(client=>client.call('get_project_context')))
      return replies.map(reply=>[reply.agent.name,reply.versions.length,reply.runs.length])
    })
    await measure('mcp.pair.list_tasks',async()=>{
      const replies=await Promise.all(clients.map((client,index)=>client.call('list_tasks',{action:actions[index],claimable:true,limit:10})))
      return replies.map(reply=>[reply.total,reply.items.length])
    })
  }finally{
    await Promise.allSettled(clients.map(client=>client.close()))
    await app.dispose()
  }
}
if(!process.argv.includes('--cpu')&&!process.argv.includes('--scale')&&!dual){
  const app=await fixture()
  try{
    const {rows:[meta]}=await app.db.query("SELECT current_schema() AS schema, current_setting('server_version_num') AS pg")
    assert.match(meta.schema,/^t_[a-f0-9]{32}$/)
    const count=Math.min(size,1000)
    const {user:owner}=await app.view()
    await app.act('automation.policy',{id:'default',revision:0,mode:'auto'})
    const executor=await app.grant('性能回归',['develop','fix','read'])
    const {requirements,bugs,versions}=workload(count)
    const {rows:[state]}=await app.db.query('UPDATE df_project SET state=state || $2::jsonb WHERE id=$1 RETURNING octet_length(state::text) AS bytes',
      [app.project,{requirements,bugs,versions}])
    if(owner.workHours?.enabled)await app.db.query(`INSERT INTO df_work_hour(id,project_id,principal_id,person_name,work_date,target_kind,target_id,target_title,req_id,work_kind,minutes)
      SELECT 'WH-'||n,$1,$2,$3,date '2026-10-01'+(n/$4::int),'requirement','LOAD-'||(n%$4::int),'导出','LOAD-'||(n%$4::int),'需求开发',1
      FROM generate_series(0,$4::int*12-1) AS n`,[app.project,owner.id,owner.name,count])
    console.log(JSON.stringify({pg:meta.pg,requirements:count,entries:owner.workHours?.enabled?count*12:0,bytes:state.bytes}))
    const mediaId=randomUUID()
    const media=randomBytes(8*1024*1024)
    await app.db.query(`INSERT INTO df_media(id,project_id,principal_id,name,mime,kind,size,sha256,bytes)
      VALUES($1,$2,$3,'sample.mp4','video/mp4','video',$4,'benchmark',$5)`,[mediaId,app.project,owner.id,media.length,media])
    await measure('http.range',async()=>{
      const response=await fetch(app.url+'/api'+app.base+'/media/'+mediaId,{headers:{...app.pm,range:'bytes=4096-8191'}})
      assert.equal(response.status,206)
      const chunk=Buffer.from(await response.arrayBuffer())
      assert.ok(chunk.equals(media.subarray(4096,8192)))
      return chunk.length
    })
    await measure('http.events',async()=>{
      const response=await fetch(app.url+'/api'+app.base+'/events',{headers:app.pm,signal:AbortSignal.timeout(10000)})
      assert.equal(response.status,200)
      const reader=response.body.getReader()
      try{
        const {value}=await reader.read()
        return JSON.parse(new TextDecoder().decode(value).split('\n')[0].slice(6)).revision
      }finally{await reader.cancel()}
    })
    await measure('http.snapshot',async()=>{
      const view=await app.view()
      return [view.data.requirements.length,view.data.automationQueue.length]
    })
    const full=await app.view(executor.headers)
    for(const mode of ['full','tools','tasks','watch','context','brief']){
      const query=mode==='tasks'?'?limit=2':''
      const headers=mode==='full'?executor.headers:{...executor.headers,'x-devflow-view':mode}
      await measure('http.agent.'+mode,async()=>{
        const response=await fetch(app.url+'/api'+app.base+query,{headers})
        assert.equal(response.status,200)
        const body=await response.bytes()
        const view=JSON.parse(new TextDecoder().decode(body))
        assert.equal(view.view??'full',mode)
        assert.equal(view.revision,full.revision)
        assert.deepEqual(view.data.agents[0].capabilities,full.data.agents[0].capabilities)
        if(mode==='tasks'){
          assert.equal(view.data.page.total,full.data.queue.length)
          assert.deepEqual(view.data.page.items,full.data.queue.slice(0,2))
        }
        if(mode==='watch')assert.equal(view.data.alerts.length,full.data.queue.length)
        if(mode==='context')assert.deepEqual(view.data.versions,full.data.versions)
        return {bytes:body.byteLength,rows:view.data.page?.items.length??view.data.alerts?.length??view.data.queue?.length??0}
      })
    }
    const watchHeaders={...executor.headers,'x-devflow-view':'watch'}
    const baseline=await fetch(app.url+'/api'+app.base,{headers:watchHeaders})
    const tag=baseline.headers.get('etag')
    assert.ok(tag)
    await baseline.bytes()
    await measure('http.agent.watch.unchanged',async()=>{
      const response=await fetch(app.url+'/api'+app.base,{headers:{...watchHeaders,'if-none-match':tag}})
      assert.equal(response.status,304)
      return {bytes:(await response.bytes()).byteLength,status:response.status}
    })
    await measure('http.heartbeat',async()=>(await app.command('agent.heartbeat',{mode:'daemon'},executor.headers)).revision)
    if(owner.workHours?.enabled){
      const beforeRead=process.argv.includes('--cold')?async()=>{
        await app.db.query('UPDATE df_project SET revision=revision+1 WHERE id=$1',[app.project])
      }:undefined
      const hours=(name,run)=>measure(name+(beforeRead?'.cold':''),run,undefined,beforeRead)
      const monthPath=app.url+'/api/wh/report?month=2026-10&projectId='+app.project
      const reports=[['','',count*12],['.preview','&preview=1',6],['.summary','&includeEntries=0',0]]
      const reference=await fetch(monthPath,{headers:app.pm}).then(response=>response.json())
      for(const [label,query,expectedEntries] of reports){
        const read=async()=>{
          const response=await fetch(monthPath+query,{headers:app.pm})
          assert.equal(response.status,200)
          const bytes=await response.bytes()
          return {json:JSON.parse(new TextDecoder().decode(bytes)),bytes:bytes.byteLength}
        }
        const {json}=await read()
        assert.deepEqual(json,{...reference,detailEntries:reference.detailEntries.slice(0,expectedEntries)})
        assert.equal(json.detailEntries.length,expectedEntries)
        await hours('http.hours'+label,async()=>{
          const {json,bytes}=await read()
          const {reqCount,entryCount,totalMinutes}=json.kpis
          return {reqCount,entryCount,totalMinutes,details:json.detailEntries.length,bytes}
        })
      }
      await hours('http.hours.detail',async()=>{
        const {json}=await app.call('/wh/report?month=2026-10&includeEntries=0&reqId=LOAD-1&projectId='+app.project,undefined,app.pm)
        assert.equal(json.detail.entries.length,12)
        assert.ok(json.detail.entries.every(entry=>entry.reqId==='LOAD-1'))
        return [json.kpis.reqCount,json.kpis.entryCount,json.detail.cumulativeMinutes,json.detailEntries.length]
      })
    }
  }finally{await app.dispose()}
}
