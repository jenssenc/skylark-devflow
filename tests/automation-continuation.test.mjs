import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {resolve,join} from 'node:path'
import {fixture,ref,ticket} from './fixture.mjs'
import {connect} from '../connector/session.ts'

const status=code=>e=>e.status===code
const handoff={checked:true,reason:'本人核对后交班',summary:'工作区已清理',next:'继续核对列序'}
const skill={name:'空列表检查',type:'测试',slug:'empty-list',scope:'项目',desc:'验证空列表只输出列名',permissions:['核对条款']}
async function setup(t) {
  const f=await fixture(t)
  const {rows:[target]}=await f.db.query("SELECT current_setting('server_version_num') AS version, current_schema() AS schema")
  assert.match(target.schema,/^t_[0-9a-f]{32}$/)
  t.diagnostic('PostgreSQL '+target.version+' · '+target.schema)
  const {act,view}=f
  const host=await mkdtemp(resolve('connector/.tmp-automation-'))
  t.after(()=>rm(host,{recursive:true,force:true}))
  const read=async()=> (await view()).data
  const v=await act('version.create',{name:'1.2',date:'2030-03-10'})
  await act('automation.policy',{id:'default',revision:0,mode:'auto',maxRetries:1,leaseSeconds:30})
  const create=()=>act('requirement.create',{version:v.name,title:'空白列表',ends:['后端'],criteria:['列序','空列表']})
  const grant=async(name,actions)=>{
    const user=await f.grant(name,actions)
    const env={DEVFLOW_URL:f.url,DEVFLOW_PROJECT:f.project,DEVFLOW_TOKEN:user.token}
    const session=await connect(user.config)
    t.after(()=>session.close())
    async function run(file,args,input,vars={}) {
      const child=spawn(process.execPath,[resolve('connector',file),...args],{env:{...env,...vars},shell:false,
        stdio:['pipe','pipe','pipe'],timeout:20000})
      const done=once(child,'close')
      let out='',err=''
      child.stdout.on('data',chunk=>{out+=chunk})
      child.stderr.on('data',chunk=>{err+=chunk})
      child.stdin.end(input ? JSON.stringify(input) : undefined)
      const [code]=await done
      assert.ok(!(out+err).includes(user.token))
      assert.equal(code,0,err)
      return out.trim()?JSON.parse(out):null
    }
    const cli=(name,input)=>run('cli.ts',[name],input)
    const worker=(actions)=>run('worker.ts',['--once'],null,{DEVFLOW_WORK_ROOT:host,
      DEVFLOW_ADAPTER:resolve('connector/testing/continuation.mjs'),DEVFLOW_ACTIONS:actions})
    return {...user,session,cli,worker}
  }
  const install=async(user,maxUses=1,definition=skill)=>{
    const s=await act('skill.create',definition)
    const i=await act('skill.grant',{...ref(s),agentId:user.agent.id,version:s.version,permissions:s.permissions,maxUses})
    return {s,i}
  }
  return {...f,read,create,grant,install,host}
}

// Each worker has its own 20 s timeout. Multiple independent MCP launches
// share CPU with the other PG suites during the full integration run.
test('AF-05 独立 worker 单任务拆分、阻塞时只确认决定、修复接力、受托 Skill 与二次独立复验',{timeout:120000},async t=>{
  const {act,read,create,grant,install,host,db,project}=await setup(t)
  const dev=await grant('开发执行端',['plan','develop'])
  const fix=await grant('修复执行端',['fix'])
  const qa=await grant('独立验证',['verify'])
  await install(dev)
  const parent=await create()
  assert.equal((await dev.worker('plan')).state,'已完成')
  assert.equal((await dev.worker('develop')).state,'等待中')
  const initial=await read()
  const [item]=initial.requirements[0].tasks
  assert.equal(initial.requirements[0].tasks.length,1)
  const [ask]=initial.decisions
  assert.equal(ask.req,parent.id)
  assert.equal(ask.task,item.id)
  await assert.rejects(()=>dev.session.write('ack_decision',ref(ask)),status(409))
  const bug=await act('bug.create',{task:item.id,title:'隐藏列',desc:'隐藏列仍输出',expect:'仅导出可见列',block:true})
  const claimed=await act('bug.claim',ref(bug))
  await act('bug.handoff',{...ref(claimed),...handoff,evidence:'真人修复线索'})
  const decision=await act('decision.resolve',{...ref(ask),answer:'保留'})
  assert.deepEqual(decision.blocked,[item.id])
  assert.equal((await read()).decisions[0].receipts,undefined)
  // Restriction hides even the assigned developer's pending answer.
  const limit=await act('automation.itemPolicy',{kind:'task',id:item.id,revision:0,agentIds:[fix.agent.id]})
  assert.equal(await dev.worker('develop'),null)
  assert.equal((await read()).decisions[0].receipts,undefined)
  const get=()=>dev.session.call('get_work',{kind:'task',id:item.id})
  await assert.rejects(get,status(404))
  await act('automation.itemPolicy',{kind:'task',...ref(limit)})
  const before=await get()
  assert.equal(before.decisions[0].acknowledgedAt,undefined)
  assert.ok(!before.handoffs.length)
  assert.equal(await dev.worker('develop'),null)
  const acked=await read()
  assert.equal(acked.runs.length,2)
  assert.deepEqual(acked.decisions[0].receipts.map(r=>r.actorId),[dev.agent.id])
  assert.equal(acked.automationQueue.find(q=>q.id===item.id).reason,'等待关联阻塞缺陷解除')
  assert.equal((await get()).decisions[0].acknowledgedAt,acked.decisions[0].receipts[0].time)
  assert.equal(await dev.worker('develop'),null)
  assert.equal((await read()).events.filter(e=>e.type==='agent.ackDecision').length,1)
  assert.equal((await fix.worker('fix')).state,'已完成')
  assert.equal((await qa.worker('verify')).state,'已完成')
  const job=await dev.worker('develop')
  assert.equal(job.state,'已完成')
  assert.deepEqual(JSON.parse(await readFile(join(host,job.workspace,'export.json'),'utf8')),[['序号','名称']])
  const delivery=await read()
  assert.equal(delivery.bugs[0].state,'已关闭')
  const grantRow=delivery.installs.find(i=>i.userId===dev.agent.id)
  assert.equal(grantRow.state,'额度已用完')
  assert.equal(grantRow.uses.length,1)
  assert.equal(grantRow.uses[0].task,item.id)
  assert.equal(grantRow.uses[0].cost,0)
  assert.equal(grantRow.uses[0].costUnit,'元')
  const delivered=delivery.runs.at(-1)
  assert.equal(delivered.cost,null,'一条 Skill 费用为零并不能推断整个开发轮次的费用')
  assert.equal(delivered.costUnit,'')
  assert.equal(delivered.progress,'已按检查清单验证空表头')
  assert.equal(delivered.command,'task.deliver')
  assert.equal((await qa.worker('verify')).state,'已完成')
  const current=async()=>(await read()).requirements[0].tasks[0]
  const verified=await current()
  assert.equal(verified.state,'已完成')
  assert.equal(verified.rounds[0].tester,qa.agent.name)
  assert.ok(!(await read()).requirements[0].acceptance)
  const proof={build:verified.build,round:verified.round}
  const unknown=await act('task.changeBasis',{...ref(verified),...proof,kind:'api',from:'',to:'v3',reason:'版本影响待核对'})
  const visible=async()=>qa.session.call('get_work',{kind:'task',id:item.id})
  const blocked=await visible()
  assert.equal(blocked.queue.claimable,false)
  assert.match(blocked.queue.reason,/人工核对/)
  assert.equal(blocked.item.pendingImpact.to,'v3')
  assert.equal(blocked.item.rounds[0].checks[0].basis[1].api,'v2')
  assert.equal(await qa.session.write('claim_next',{}),null)
  await assert.rejects(()=>qa.session.write('claim_task',{kind:'task',...ref(unknown)}),status(409))
  await act('task.reviewImpact',{...ref(unknown),...proof,criteria:['空列表'],reason:'核对变动仅限空表'})
  const updated=await visible()
  assert.deepEqual(updated.item.needsReview,['空列表'])
  assert.equal(updated.item.rounds[0].basis[1].api,'v3')
  assert.equal(updated.item.rounds[0].checks[0].basis[1].api,'v2')
  const again=await qa.session.write('claim_next',{})
  await qa.session.write('submit_verification',{...ticket(again),payload:{...ref(again.item),...proof,pass:true,evidence:'v3 已核对'}})
  const final=await current()
  assert.deepEqual(final.rounds[0].checks.map(c=>c.basis.at(-1).api),['v2','v3'])
  assert.equal(final.state,'已完成')
  const {rows}=await db.query("SELECT command FROM df_event WHERE project_id=$1 ORDER BY revision",[project])
  assert.equal(rows.filter(row=>row.command==='agent.ackDecision').length,2) // developer and independent QA
  assert.equal((await read()).runs.length,7)
})

test('AF-04 真人交回任务后仅匹配执行端可读证据，worker 在独立目录接续开发',{timeout:45000},async t=>{
  const {act,read,grant,install,create}=await setup(t)
  const dev=await grant('接续工作',['develop'])
  const other=await grant('其他开发',['develop'])
  await install(dev)
  const r=await create()
  const item=await act('task.create',{req:r.id,revision:r.revision,title:'接续列序',end:'后端',resources:['导出']})
  const started=await act('task.claim',{...ref(item),worktree:'manual-only',resources:['草稿校验']})
  const hand=await act('task.handoff',{...ref(started),...handoff,evidence:'真人开发线索'})
  const target={kind:'task',id:item.id}
  await act('automation.itemPolicy',{...target,revision:0,agentIds:[dev.agent.id]})
  await assert.rejects(()=>other.session.call('get_work',target),status(404))
  const allowed=await dev.session.call('get_work',target)
  assert.equal(allowed.handoffs[0].workRevision,hand.revision)
  assert.equal(allowed.handoffs[0].evidence,'真人开发线索')
  assert.ok(!JSON.stringify(allowed).includes('manual-only'))
  const result=await dev.worker('develop')
  assert.equal(result.workId,item.id)
  assert.equal(result.state,'已完成')
  const d=await read()
  assert.equal(d.runs.length,1)
  assert.equal(d.requirements[0].tasks[0].worktree,result.workspace)
  assert.equal(d.requirements[0].tasks[0].state,'待联调')
  assert.equal(d.requirements[0].tasks[0].rounds[0].by,dev.agent.name)
  assert.equal(d.installs[0].uses.length,1)
})

test('CLI 读取与显式回执分离，旧结论不可确认，全局 Skill 只记本轮本人任务且不结束租约',{timeout:60000},async t=>{
  const {act,read,command,grant,create,call,pm}=await setup(t)
  const dev=await grant('核对答复',['develop'])
  const peer=await grant('同行开发',['develop'])
  const publisher=(await call('/projects',{name:'清单发布方',prefix:'PUB'},pm)).json
  const s=(await call('/projects/'+publisher.id+'/commands',{type:'skill.create',payload:{...skill,scope:'全局'},operationId:randomUUID()},pm)).json.result
  const install=await act('skill.grant',{...ref(s),agentId:dev.agent.id,version:s.version,permissions:s.permissions,maxUses:2})
  const r=await create()
  const task=await act('task.create',{req:r.id,revision:r.revision,title:'本人任务',end:'后端'})
  const question=async extra=>act('decision.create',{req:r.id,revision:(await read()).requirements[0].revision,
    task:task.id,title:'是否输出',options:['输出','隐藏'],...extra})
  const first=await question({})
  const old=await act('decision.resolve',{...ref(first),answer:'隐藏'})
  const follow=await question({supersedes:old.id})
  const revived=await act('decision.resolve',{...ref(follow),answer:'输出'})
  const found=await dev.cli('search_decisions',{query:'是否输出'})
  const current=found.items.find(d=>d.id===revived.id)
  assert.equal(current.answer,'输出')
  assert.equal(current.acknowledgedAt,undefined)
  const obsolete=found.items.find(d=>d.id===old.id)
  assert.equal(obsolete.obsolete,true)
  await assert.rejects(()=>dev.session.write('ack_decision',ref(obsolete)),status(409))
  await assert.rejects(()=>dev.session.write('ack_decision',ref(first)),status(409))
  await assert.rejects(()=>dev.session.write('ack_decision',{id:'D-missing',revision:1}),status(404))
  assert.equal((await read()).events.filter(e=>e.type==='agent.ackDecision').length,0)
  const op=randomUUID()
  const answer=await dev.cli('ack_decision',{...ref(current),operationId:op})
  assert.equal(answer.result,null)
  assert.deepEqual(answer,await dev.session.call('get_operation_result',{operationId:op}))
  assert.equal((await dev.session.write('ack_decision',ref(current))),null)
  const seen=async user=>(await user.session.call('search_decisions',{query:revived.id})).items[0]
  assert.ok((await seen(dev)).acknowledgedAt)
  const other=await seen(peer)
  assert.ok(!other.acknowledgedAt && !other.notices && !other.receipts)
  assert.equal((await read()).runs.length,0)
  const t1=await dev.session.write('claim_next',{})
  assert.equal(t1.item.id,task.id)
  const payload={skill:s.id,version:s.version,permission:'核对条款',cost:1,costUnit:'次'}
  await command('skill.use',{...payload,id:install.id,revision:install.revision,task:task.id},dev.headers,403)
  const attempt=extra=>dev.session.write('record_skill_use',{...ticket(t1),payload:{...payload,...extra}})
  await assert.rejects(()=>attempt({task:'无关任务'}),status(400))
  await assert.rejects(()=>attempt({permission:'未获授权'}),status(403))
  await assert.rejects(()=>attempt({version:'9.0.0'}),status(403))
  await assert.rejects(()=>attempt({cost:-1}),status(400))
  const request={...ticket(t1),payload,operationId:randomUUID()}
  const {result:used}=await dev.cli('record_skill_use',request)
  assert.equal(used.run.state,'运行中')
  assert.equal(used.run.revision,t1.run.revision+1)
  assert.deepEqual(used.result,{skill:s.id,version:s.version,task:task.id})
  assert.deepEqual(await dev.session.write('record_skill_use',request,request.operationId),used)
  const currentInstall=(await read()).installs.find(i=>i.id===install.id)
  assert.deepEqual(currentInstall.uses.map(u=>[u.task,u.round,u.cost,u.costUnit]),[[task.id,1,1,'次']])
  await act('skill.revoke',ref(currentInstall))
  const next={...ref(used.run),lease:t1.lease}
  await assert.rejects(()=>dev.session.write('record_skill_use',{...next,payload}),status(403))
  await command('automation.execute',{...next,command:'skill.use',payload},dev.headers,403)
  const done=await dev.session.write('submit_delivery',{...next,payload:{...ref(t1.item),code:'ref-1',evidence:'按裁决输出列'}})
  assert.equal(done.run.state,'已完成')
  assert.equal((await read()).events.filter(e=>e.type==='agent.ackDecision').length,1)
})

test('AF-03 到期并发领取和策略并发修改各一次成功，复测后核对已失去资格的原修复人',{timeout:45000},async t=>{
  const {act,read,grant,view,url,base,pm}=await setup(t)
  const dev=await grant('开发甲',['fix','maintain'])
  const peer=await grant('开发乙',['fix','maintain','verify'])
  const rule=await act('automation.maintenanceRule',{title:'周期维护',source:'自动回归',key:'smoke',intervalMinutes:30})
  const users=[dev,peer]
  const op=randomUUID()
  const claim=who=>who.session.write('claim_next',{actions:['maintain']},op)
  const attempts=await Promise.all(users.map(claim))
  const winner=users.find((_,i)=>attempts[i])
  assert.equal(attempts.filter(Boolean).length,1)
  const [first]=attempts.filter(Boolean)
  const before=await view()
  assert.deepEqual(await claim(winner),first)
  assert.equal((await view()).revision,before.revision)
  assert.equal(before.data.maintenance.length,1)
  assert.equal(before.data.maintenance[0].ruleId,rule.id)
  assert.equal(before.data.maintenanceRules[0].revision,2)
  const target={id:first.item.id,kind:'maintenance',revision:0}
  const edits=await Promise.all([{agentIds:[]},{capabilities:[]}].map(async limit=>{
    const response=await fetch(url+'/api'+base+'/commands',{method:'POST',headers:{...pm,'Content-Type':'application/json'},
      body:JSON.stringify({operationId:randomUUID(),type:'automation.itemPolicy',payload:{...target,...limit}})})
    const reply=await response.json()
    if (response.status===409) assert.equal(reply.code,'AUTOMATION_CONFLICT')
    return response.status
  }))
  assert.deepEqual(edits.sort(),[200,409])
  assert.equal((await read()).runs[0].state,'已暂停')
  await assert.rejects(()=>winner.session.write('renew_execution',ticket(first)),status(403))
  await assert.rejects(()=>winner.session.call('get_operation_result',{operationId:op}),status(403))
  await assert.rejects(()=>winner.session.call('get_work',{kind:'maintenance',id:first.item.id}),status(404))
  await act('automation.itemPolicy',{...target,revision:1})
  assert.equal(await peer.session.write('claim_next',{}),null)
  const open=await read()
  await act('automation.requeue',{...ref(open.runs[0]),checked:true,reason:'已核对未执行的作业'})
  const retry=await dev.session.write('claim_next',{})
  assert.equal(retry.item.id,first.item.id)
  assert.equal(retry.run.round,2)
  await dev.session.write('complete_maintenance',{...ticket(retry),payload:{...ref(retry.item),evidence:'检查完成'}})
  const issue=await act('bug.create',{title:'隐藏列',desc:'隐藏列仍输出',expect:'过滤隐藏列',block:true})
  const fix=await dev.session.write('claim_next',{})
  await dev.session.write('submit_fix',{...ticket(fix),payload:{...ref(fix.item),build:'candidate',code:'first',fix:'处理隐藏列',evidence:'单页通过'}})
  const verify=await peer.session.write('claim_next',{})
  await peer.session.write('submit_retest',{...ticket(verify),payload:{...ref(verify.item),build:'candidate',round:1,pass:false,verdict:'跨页未过滤'}})
  await act('automation.itemPolicy',{kind:'bug',id:issue.id,revision:0,agentIds:[peer.agent.id]})
  const blocked=await read()
  assert.equal(blocked.runs.at(-1).state,'已失败')
  assert.equal(await peer.session.write('claim_next',{}),null)
  await act('automation.requeue',{...ref(blocked.runs.at(-1)),checked:true,reason:'原环境已核对'})
  const next=await peer.session.write('claim_next',{})
  assert.equal(next.item.id,issue.id)
  assert.equal(next.item.owner,peer.agent.name)
  assert.equal(next.item.rounds[0].by,dev.agent.name)
  assert.equal(next.item.rounds[0].verdict,'跨页未过滤')
  await peer.session.write('release_execution',{...ticket(next),reason:'测试现场已核对'})
})
