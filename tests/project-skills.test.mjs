import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {fixture,ref,ticket} from './fixture.mjs'
import {connect} from '../connector/session.ts'
import {matchingSkills,workTopics} from '../server/automation/skill-match.ts'
import {baseSkills,catalogDefaults,scenarioCheck,workGuides,withExecutionGuides} from '../server/base-skills.ts'
import {scenarioKeys} from '../src/skill-topics.ts'

const stepsOf=value=>value.baseSkills.flatMap(g=>g.instructions)
const matchesCheck=(value,key)=>stepsOf(value).filter(step=>step===scenarioCheck(key).instructions[0]).length
const sample={scope:'项目',type:'测试',name:'回归核对',slug:'recheck',version:'1.0.0',desc:'核对候选构建',permissions:[],
  triggers:['列序','空白导出'],instructions:['先固定筛选结果，再核对列序。','在同一构建验证空表头。']}
const grant=(skill,agent)=>({...ref(skill),version:skill.version,permissions:skill.permissions,agentId:agent.id})

const byRole=workRole=>({...sample,slug:'for-'+workRole,name:'约束 '+workRole,workRole,triggers:[],instructions:['检查 '+workRole+' 使用的环境']})

test('精简 Skill · 十四个环节按动作和工作证据匹配，不从附件、标题或角色名取得其他职责',()=>{
  const routes=[
    ['requirement','plan',{title:'修复和复测'},['technical-plan']],
    ['task','develop',{title:'代码评审',end:'前端'},['code-review','ux-review']],
    ['task','verify',{state:'待联调',title:'数据库迁移与接口对接'},['integration','data-change']],
    ['bug','fix',{title:'线上故障修复，重新部署候选到测试站'},['bug-fix','incident-response','test-deploy']],
    ['bug','verify',{title:'线上故障和测试环境部署',expect:'检查界面'},['ux-review']],
    ['task','develop',{title:'工作范围冲突'},['handoff']],
    ['requirement','accept',{title:'核对原条款'},['product-acceptance']],
    ['maintenance','maintain',{title:'版本发布与回滚'},['maintenance','release-rollback']],
    ['maintenance','maintain',{desc:'稳定性基线与知识维护'},['maintenance','performance','knowledge-care']],
    ['bug',undefined,{title:'自动巡检、技术拆分、线上故障、产品验收'},[]],
    ['task','develop',{title:'build schemaX',media:[{name:'代码审查'}]},[]],
  ]
  const catalog=catalogDefaults([])
  assert.equal(catalog.length,6)
  assert.equal(catalog.some(s=>scenarioKeys.includes(s.slug)),false)
  const supplements=scenarioKeys.map(byRole)
  const seen=new Set()
  for(const [kind,action,item,expected] of routes){
    const topics=workTopics(kind,action,item)
    assert.deepEqual(topics,expected)
    const selected=workGuides(kind,action,topics)
    assert.ok(selected.length<=2 && selected.every(g=>catalog.some(s=>s.slug===g.slug)))
    const context=withExecutionGuides({context:{run:{kind,action},guideTopics:topics}}).context
    assert.deepEqual(context.baseSkills.slice(1),selected)
    for(const key of scenarioKeys)assert.equal(matchesCheck(context,key),Number(expected.includes(key)),key)
    assert.equal(new Set(stepsOf(context)).size,stepsOf(context).length)
    assert.ok(stepsOf(context).join('').length<1000)
    assert.deepEqual(matchingSkills(supplements,item,undefined,action,topics).map(s=>s.workRole),expected)
    for(const topic of topics)seen.add(topic)
  }
  assert.equal(seen.size,14)
  assert.deepEqual(seen,new Set(scenarioKeys))
  for(const key of scenarioKeys){
    const check=scenarioCheck(key)
    assert.equal(matchesCheck({baseSkills:catalog},key),1)
    assert.equal(matchesCheck({baseSkills},key),0)
    assert.ok(catalog.find(s=>s.slug===check.guide).instructions.includes(check.instructions[0]))
  }
  const busy=workTopics('task','develop',{title:'代码审查、测试环境部署、联调、性能、数据库'},undefined,true)
  const composite={baseSkills:workGuides('task','develop',[...busy,...busy])}
  assert.equal(composite.baseSkills.length,2)
  for(const key of busy)assert.equal(matchesCheck(composite,key),1)
  assert.equal(matchesCheck(composite,'data-change'),1,'不能因多项匹配截掉数据迁移检查')
  assert.equal(matchingSkills(supplements,{},undefined,'develop',busy).length,4)
  const collision={slug:'code-review',name:'原自定义说明',instructions:['只对本人开放']}
  assert.equal(catalogDefaults([collision]).some(s=>s.slug===collision.slug),false)
  assert.equal(scenarioCheck(collision.slug).name,'独立代码审查')
})

test('精简 Skill · 按适用条件和环节名同时检索内置说明及项目补充',async t=>{
  const f=await fixture(t)
  const created=await f.act('skill.create',{...byRole('code-review'),name:'项目差异清单',type:'测试'})
  const query=async(q,scope)=>(await f.act('skill.list',{q,scope})).items.map(s=>s.slug)
  assert.deepEqual(await query('独立复测除外','全局'),['branch-preview'])
  assert.deepEqual(await query('独立代码审查','项目'),[created.slug])
  assert.deepEqual(await query('代码审查时','项目'),[created.slug])
  assert.deepEqual((await query('独立代码审查')).sort(),[created.slug,'test-review'])
})

test('精简 Skill · 目录按需读取不授予项目版本，按修复环节补充、撤权、回执与独立复测',async t=>{
  const f=await fixture(t),a=await f.grant('多岗',['fix','verify']),b=await f.grant('复测',['verify'])
  const fix=await connect(a.config),qa=await connect(b.config)
  t.after(async()=>{await fix.close();await qa.close()})
  const get=specialty=>fix.call('get_project_context',{includeBaseSkills:false,includeRuns:false,specialty})
  const before=(await f.view()).revision
  const index=await fix.call('get_project_context',{})
  assert.equal(index.specialties,undefined)
  assert.equal(index.baseSkills.length,6)
  assert.equal(index.specialty,undefined)
  for(const key of scenarioKeys){
    const result=await get(key)
    assert.equal(result.specialties,undefined)
    assert.equal(result.baseSkills,undefined)
    assert.deepEqual(result.specialty,scenarioCheck(key))
    assert.equal(result.specialty.instructions.length,1)
    assert.ok(index.baseSkills.some(s=>s.slug===result.specialty.guide))
  }
  assert.equal((await f.view()).revision,before)
  assert.equal((await fix.list()).tools.some(t=>t.name==='get_skill'),false)
  await assert.rejects(()=>get('constructor'),{status:404})
  const guide=(await get('bug-fix')).specialty
  await f.command('skill.create',{...byRole('bug-fix'),instructions:[guide.instructions[0]]},f.pm,400)
  await f.act('skill.type',{name:'审查'})
  await f.command('skill.type',{name:'审查'},f.pm,409)
  const s=await f.act('skill.create',{...byRole('bug-fix'),type:'审查'})
  await assert.rejects(()=>get(s.slug),{status:404})
  const install=await f.act('skill.grant',grant(s,a.agent))
  await f.act('skill.grant',grant(s,b.agent))
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const bug=await f.act('bug.create',{title:'复测界面',desc:'显示不完整',expect:'显示完整'})
  const target={kind:'bug',id:bug.id}
  const detail=await fix.call('get_work',target)
  const op=randomUUID(),job=await fix.write('claim_next',{},op)
  const reload=()=>fix.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:bug.id,snapshotId:job.context.snapshotId})
  for(const value of [detail,job.context,(await reload()).context,(await fix.call('get_operation_result',{operationId:op})).result.context]){
    assert.equal(matchesCheck(value,'bug-fix'),1)
    assert.equal(matchesCheck(value,'ux-review'),1)
    assert.ok(value.baseSkills.find(g=>g.slug==='branch-preview').instructions.includes(guide.instructions[0]))
    assert.doesNotMatch(stepsOf(value).join(' '),/submit_retest|submit_verification|report_delivery/)
    assert.deepEqual(value.skills.map(g=>g.id),[s.id])
    assert.equal(value.guideTopics,undefined)
  }
  await f.act('skill.revoke',ref(install))
  const changed=await reload()
  assert.equal(changed.stale,true)
  assert.equal(changed.context.skills,undefined)
  assert.equal(matchesCheck(changed.context,'bug-fix'),1)
  const replay=(await fix.call('get_operation_result',{operationId:op})).result.context
  assert.deepEqual(replay,{snapshotId:job.context.snapshotId,stale:true})
  await fix.write('submit_fix',{...ticket(job),payload:{...ref(job.item),code:'commit',build:'candidate',fix:'恢复显示',evidence:'原路径回归'}})
  const retest=await qa.write('claim_next',{})
  assert.equal(retest.run.action,'verify')
  assert.equal(retest.context.skills,undefined)
  assert.deepEqual(retest.context.baseSkills.map(g=>g.slug),['workspace','test-review'])
  assert.equal(matchesCheck(retest.context,'ux-review'),1)
  assert.equal(matchesCheck(retest.context,'bug-fix'),0)
  assert.match(stepsOf(retest.context).join(' '),/submit_retest/)
  assert.doesNotMatch(stepsOf(retest.context).join(' '),/submit_fix|submit_verification/)
  assert.equal((await f.act('skill.stats',{id:s.id,version:s.version})).uses,0)
})

test('精简 Skill · 验收阶段和单项权限共同决定是否附产品验收步骤',async t=>{
  const f=await fixture(t),dev=await f.grant('研发',['develop']),qa=await f.grant('验证',['verify'])
  const reviewer=await f.grant('产品兼验收',['request','accept']),pm=await connect(reviewer.config)
  t.after(()=>pm.close())
  const supplement=await f.act('skill.create',byRole('product-acceptance'))
  await f.act('skill.grant',grant(supplement,reviewer.agent))
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await f.act('version.create',{name:'2.3',date:'2030-03-19'})
  const req=await f.act('requirement.create',{title:'产品验收安排',version:v.name,criteria:['可用'],ends:['前端']})
  const detail=()=>pm.call('get_requirement',{id:req.id})
  assert.equal((await detail()).skills,undefined)
  const run=await f.act('automation.next',{},dev.headers)
  await f.act('automation.execute',{...ticket(run),command:'task.deliver',payload:{...ref(run.item),code:'abc',build:'candidate',evidence:'完成自测'}},dev.headers)
  const check=await f.act('automation.next',{},qa.headers)
  assert.equal(matchesCheck(check.context,'integration'),1)
  await f.act('automation.execute',{...ticket(check),command:'task.verify',payload:{...ref(check.item),pass:true,round:1,build:'candidate',evidence:'独立测试'}},qa.headers)
  const ready=await detail()
  assert.equal(ready.item.stage,'待测试')
  assert.equal(matchesCheck(ready,'product-acceptance'),1)
  assert.doesNotMatch(stepsOf(ready).join(' '),/claim_task|plan_requirement/)
  assert.deepEqual(ready.skills.map(g=>g.id),[supplement.id])
  await f.act('automation.itemPolicy',{kind:'requirement',id:req.id,revision:0,capabilities:['request']})
  const limited=await detail()
  assert.equal(limited.skills,undefined)
  assert.equal(matchesCheck(limited,'product-acceptance'),0)
  assert.doesNotMatch(stepsOf(limited).join(' '),/accept_requirement|feedback_task/)
})

test('通用 Skill · 显式授权不重复发送正文，直接开发、回执和重读都按实际动作提供步骤',async t=>{
  const f=await fixture(t),agent=await f.grant('兼任开发与评审',['develop','plan']),c=await connect(agent.config)
  t.after(()=>c.close())
  const basics=(await f.view()).data.skills.filter(s=>s.builtin)
  const dev=await f.act('skill.create',byRole('dev'))
  const pm=await f.act('skill.create',byRole('pm'))
  for(const s of [...basics,dev,pm])await f.act('skill.grant',grant(s,agent.agent))
  const ctx=await c.call('get_project_context',{})
  assert.equal(ctx.baseSkills.length,6)
  const changelog=ctx.baseSkills.find(guide=>guide.slug==='workspace').instructions.find(step=>step.includes('更新记录'))
  assert.match(changelog,/重要功能.*Bug/)
  assert.match(changelog,/无写入权/)
  const steps=ctx.baseSkills.flatMap(g=>g.instructions)
  assert.equal(new Set(steps).size,steps.length)
  assert.deepEqual(ctx.baseSkills.filter(g=>g.instructions.some(s=>s.includes('轮询'))).map(g=>g.slug),['workspace'])
  assert.ok(ctx.baseSkills.every(g=>!g.instructions.join(' ').includes('for-dev')))
  const branch=basics.find(s=>s.slug==='branch-preview')
  assert.deepEqual((await c.call('get_skill',{id:branch.id,version:branch.version})).instructions,branch.instructions)
  const v=await f.act('version.create',{name:'1.9',date:'2030-03-10'})
  const req=await f.act('requirement.create',{title:'完善输入校验',version:v.name,ends:['前端']})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const preview=await c.call('get_work',{kind:'requirement',id:req.id})
  assert.deepEqual(preview.skills.map(s=>s.id),[pm.id])
  assert.deepEqual(preview.baseSkills.map(g=>g.slug),['docs-sync','review-helper'])
  assert.equal(matchesCheck(preview,'technical-plan'),1)
  const op=randomUUID(),job=await c.write('claim_next',{actions:['develop']},op)
  const detail=await c.call('get_work',{kind:'task',id:job.item.id})
  assert.deepEqual(detail.skills.map(s=>s.id),[dev.id])
  assert.deepEqual(detail.baseSkills.map(g=>g.slug),['branch-preview','docs-sync'])
  const fresh=await c.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:job.item.id,snapshotId:job.context.snapshotId})
  assert.equal(fresh.stale,false)
  const receipt=await c.call('get_operation_result',{operationId:op})
  for(const actual of [job.context,fresh.context,receipt.result.context]){
    assert.deepEqual(actual.skills,detail.skills)
    assert.equal(matchesCheck(actual,'ux-review'),1)
    assert.deepEqual(actual.baseSkills.slice(1),detail.baseSkills)
    assert.deepEqual(actual.baseSkills.map(s=>s.slug),['workspace','branch-preview','docs-sync'])
    const core=actual.baseSkills[0].instructions.join(' ')
    assert.ok(actual.baseSkills[0].instructions.includes(changelog))
    assert.match(core,/get_operation_result/)
    assert.match(core,/write_handoff/)
    assert.doesNotMatch(core,/轮询|watch=true/)
  }
})

test('通用 Skill · 双角色按编号直接开发，独立端只签实测条款，余项可继续验证',async t=>{
  const f=await fixture(t)
  const dev=await f.grant('研发兼拆分',['develop','plan']),qa=await f.grant('独立核对',['verify'])
  const a=await connect(dev.config),b=await connect(qa.config)
  t.after(async()=>{await a.close();await b.close()})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const v=await f.act('version.create',{name:'1.8',date:'2030-03-10'})
  const criteria=['保持列序','导出全部分页']
  const req=await f.act('requirement.create',{title:'导出列表',version:v.name,ends:['前端'],criteria})
  const preview=await a.call('get_work',{kind:'requirement',id:req.id})
  assert.equal(preview.queue.action,'plan')
  const job=await a.write('claim_task',{kind:'requirement',...ref(req),action:'develop'})
  assert.equal(job.run.action,'develop')
  assert.equal(job.item.req,req.id)
  const delivered=await a.write('report_delivery',{...ticket(job),workId:job.item.id,workRevision:job.item.revision,
    snapshotId:job.context.snapshotId,code:'export-1',build:'rc1',evidence:'导出两页数据，核对顺序和行数'})
  assert.equal(delivered.result.state,'待联调')
  const claim=()=>b.write('claim_next',{actions:['verify']})
  const verify=(receipt,term)=>b.write('submit_verification',{...ticket(receipt),payload:{...ref(receipt.item),
    round:receipt.item.round,build:receipt.item.build,criteria:[term],pass:true,evidence:'单项检查通过，'+term}})
  const first=await claim(),part=await verify(first,criteria[0])
  assert.equal(part.run.state,'已完成')
  assert.equal(part.result.state,'待测试')
  assert.deepEqual(part.result.needsReview,[criteria[1]])
  const remaining=await claim()
  assert.equal(remaining.item.round,first.item.round)
  assert.deepEqual(remaining.context.task.needsReview,[criteria[1]])
  const final=await verify(remaining,criteria[1])
  assert.equal(final.result.state,'已完成')
  assert.deepEqual(final.result.rounds[0].checks.map(c=>c.criteria),criteria.map(term=>[term]))
  const guidance=(context,slug)=>context.baseSkills.find(g=>g.slug===slug).instructions.join(' ')
  assert.match(guidance(preview,'review-helper'),/claim_task.*action.*develop/)
  assert.match(guidance(job.context,'docs-sync'),/ack_decision/)
  assert.match(guidance(job.context,'docs-sync'),/resumeReason/)
  assert.match(guidance(first.context,'test-review'),/submit_verification.*criteria.*needsReview/)
})

test('项目 Skill · 拒绝照抄内置步骤，保留项目补充、原版授权和同类自定义检查',async t=>{
  const f=await fixture(t,{sample:true})
  const base=(await f.view()).data.skills.find(s=>s.slug==='test-review')
  const s=await f.act('skill.create',byRole('qa'))
  const who=await f.grant('项目验证',['verify'])
  await f.act('skill.grant',grant(s,who.agent))
  const before=await f.view()
  const copy=base.instructions[0].replaceAll('。','。 ')
  for(const [type,input] of [
    ['skill.create',{...sample,instructions:[copy]}],
    ['skill.update',{...ref(s),version:'1.1.0',instructions:[...s.instructions,copy]}],
  ]){
    const rejection=await f.command(type,input,f.pm,400)
    assert.match(rejection.error,/测试与复测/)
  }
  assert.equal((await f.view()).revision,before.revision)
  assert.deepEqual((await f.view(who.headers)).data.skills.map(g=>g.id),[s.id])
  const updated=await f.act('skill.update',{...ref(s),version:'1.1.0',instructions:['联调环境只用 TEST_SITE 指定的站点。']})
  assert.deepEqual(updated.instructions,['联调环境只用 TEST_SITE 指定的站点。'])
  assert.deepEqual((await f.view(who.headers)).data.skills,[])
})

test('项目 Skill · 只允许引用测试环境变量名，拒绝在说明里粘贴凭据赋值',async t=>{
  const f=await fixture(t)
  const s=await f.act('skill.create',{...byRole('qa'),instructions:['由测试脚本使用 TEST_PASSWORD 和 CLIENT_PASSWORD_ENCRYPTED。']})
  for(const text of ['TEST_PASSWORD=example','CLIENT_PASSWORD_ENCRYPTED = example','"SERVICE_ACCESS_TOKEN": "example"','测试密码：example']){
    const result=await f.command('skill.update',{...ref(s),version:'2.0.0',instructions:[text]},f.pm,400)
    assert.doesNotMatch(JSON.stringify(result),/example/)
  }
  assert.equal((await f.act('skill.list',{q:'example'})).total,0)
})

test('项目 Skill · PM 评审未排期需求时可见项目约束，撤权立即生效',async t=>{
  const f=await fixture(t),a=await f.grant('评审端',['request','schedule','accept']),c=await connect(a.config)
  t.after(()=>c.close())
  const s=await f.act('skill.create',byRole('pm'))
  const r=await f.act('requirement.create',{title:'待评审',desc:'原需求',ends:['前端']})
  const read=async()=> (await c.call('get_work',{kind:'requirement',id:r.id})).skills
  assert.equal(await read(),undefined)
  const install=await f.act('skill.grant',grant(s,a.agent))
  assert.deepEqual((await read()).map(s=>s.workRole),['pm'])
  await f.act('skill.revoke',ref(install))
  assert.equal(await read(),undefined)
})

test('项目 Skill · 同一执行端按当前工作收到约束，标题不能把修复改成复测',async t=>{
  const f=await fixture(t)
  const dev=await f.grant('多角色端',['develop','plan','fix','verify']),qa=await f.grant('独立端',['fix','verify'])
  const fix=await connect(dev.config),verify=await connect(qa.config)
  t.after(async()=>{await fix.close();await verify.close()})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const bug=await f.act('bug.create',{title:'复测和拆分任务',desc:'交付后异常',expect:'恢复显示'})
  const target={kind:'bug',id:bug.id}
  const roles=['dev','qa','pm']
  for(const role of roles){
    const s=await f.act('skill.create',byRole(role))
    assert.equal(s.workRole,role)
    for(const {agent} of [dev,qa])await f.act('skill.grant',grant(s,agent))
  }
  const roleOf=value=>value.skills?.map(s=>s.workRole)
  const beforeFix=await fix.call('get_work',target)
  assert.deepEqual(roleOf(beforeFix),['dev'])
  assert.ok(beforeFix.baseSkills.some(s=>s.slug==='branch-preview'))
  assert.ok(beforeFix.baseSkills.some(s=>s.slug==='test-review'))
  const job=await fix.write('claim_next',{})
  assert.equal(job.run.action,'fix')
  assert.deepEqual(roleOf(job.context),['dev'])
  assert.deepEqual(job.context.baseSkills.map(g=>g.slug),['workspace','branch-preview','test-review'])
  assert.equal(matchesCheck(job.context,'bug-fix'),1)
  assert.ok(job.context.baseSkills[0].instructions.some(step=>step.includes('更新记录')))
  await fix.write('submit_fix',{...ticket(job),payload:{...ref(job.item),code:'commit',build:'candidate',fix:'恢复列表',evidence:'复现后修复'}})
  const beforeRetest=await verify.call('get_work',target)
  assert.deepEqual(roleOf(beforeRetest),['qa'])
  assert.deepEqual(beforeRetest.baseSkills.map(s=>s.slug),['test-review'])
  const retest=await verify.write('claim_next',{})
  assert.equal(retest.run.action,'verify')
  assert.deepEqual(roleOf(retest.context),['qa'])
  assert.deepEqual(retest.context.baseSkills.map(g=>g.slug),['workspace','test-review'])
  const current=await verify.call('get_execution_context',{id:retest.run.id,lease:retest.lease,workId:bug.id,snapshotId:retest.context.snapshotId})
  assert.deepEqual(roleOf(current.context),['qa'])
})

test('项目 Skill · 维护工作带上开发环境约束，下架后重读不再附带，恢复仍需重新授权',async t=>{
  const f=await fixture(t),a=await f.grant('维护端',['maintain','verify','plan']),c=await connect(a.config)
  t.after(()=>c.close())
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const s=await f.act('skill.create',byRole('dev'))
  for(const skill of [s,await f.act('skill.create',byRole('qa')),await f.act('skill.create',byRole('pm'))]) {
    await f.act('skill.grant',grant(skill,a.agent))
  }
  const entry=await f.act('automation.maintenance',{title:'检查测试环境',source:'周期检查',key:'env'})
  const detail=()=>c.call('get_work',{kind:'maintenance',id:entry.id})
  const before=await detail()
  assert.deepEqual(before.skills.map(s=>s.workRole),['dev'])
  assert.ok(before.baseSkills?.some(s=>s.slug==='branch-preview'))
  const job=await c.write('claim_next',{actions:['maintain']})
  assert.deepEqual(job.context.skills,before.skills)
  const disabled=await f.act('skill.disable',ref(s))
  const reload=()=>c.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:entry.id,snapshotId:job.context.snapshotId})
  assert.equal((await reload()).context.skills,undefined)
  const restored=await f.act('skill.enable',ref(disabled))
  assert.equal((await detail()).skills,undefined)
  await f.act('skill.grant',grant(restored,a.agent))
  assert.deepEqual((await reload()).context.skills,before.skills)
})

test('项目 Skill · 按工作附带与关键词、全局定义互斥，切换和回退恢复版本的原始条件',async t=>{
  const f=await fixture(t)
  for(const patch of [{workRole:'admin'},{scope:'全局'},{triggers:['*']},{instructions:[]}]){
    await f.act('skill.create',{...byRole('qa'),...patch},undefined,400)
  }
  const a=await f.act('skill.create',byRole('pm'))
  const b=await f.act('skill.update',{...ref(a),workRole:'',version:'1.1.0',triggers:['范围']})
  assert.equal(b.workRole,undefined)
  assert.deepEqual(b.triggers,['范围'])
  const back=await f.act('skill.rollback',{...ref(b),version:a.version})
  assert.equal(back.workRole,'pm')
  assert.deepEqual(back.triggers,[])
  const guides=['qa','pm','dev'].map(byRole)
  for(const [action,role] of Object.entries({plan:'pm',develop:'dev',maintain:'dev',fix:'dev',verify:'qa'})){
    assert.deepEqual(matchingSkills(guides,{},undefined,action).map(s=>s.workRole),[role])
  }
  assert.deepEqual(matchingSkills(guides,{title:'测试环境'}),[])
})

test('项目 Skill · 标题、父需求和正文排序，关键词只按文本匹配，通用说明和专项数量有界',()=>{
  const s=(term)=>({...sample,triggers:[term]})
  const hints=[s('.+'),s('导出'),s('字段'),s('排序'),s('权限'),s('app'),s('表头'),s('*'),s('*')]
  const match=matchingSkills(hints,{title:'ＡＰＰ 表头',desc:'要求导出字段',expect:'排序',criteria:['权限']},{title:'调整排序权限'})
  assert.deepEqual(match.map(s=>s.triggers[0]),['*','app','表头','排序','权限'])
  assert.deepEqual(matchingSkills([s('.+'),{...s('*'),scope:'全局'}],{title:'普通工作'}),[])
  assert.deepEqual(matchingSkills([s('app'),s('UI'),s('API')],{title:'build happy rapid'}),[])
  assert.deepEqual(matchingSkills([s('app'),s('UI'),s('API')],{title:'公開APP，UI/界面，API 接口'}).length,3)
})

test('项目 Skill · 只匹配可见的最近五次补充与媒体类型，正文优先于附件',()=>{
  const skills=['早期记录','订单','附件','视频','图片','内部编号'].map(term=>({...sample,triggers:[term]}))
  const item={title:'加载异常',media:[{kind:'image',name:'内部编号.png'}],observations:[{detail:'早期记录'},
    ...Array(4).fill({}),{detail:'订单未刷新',media:[{kind:'video'}]}]}
  assert.deepEqual(matchingSkills(skills,item).map(s=>s.triggers[0]),['订单','附件','视频','图片'])
  assert.deepEqual(matchingSkills(skills,{title:'加载异常',media:[],observations:[]}),[])
})

test('项目 Skill · 工单未写附件时也能在修复端收到核对步骤，补充复现与领取快照一致',async t=>{
  const f=await fixture(t), agent=await f.grant('核对端',['fix'])
  const c=await connect(agent.config)
  t.after(()=>c.close())
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  for (const term of ['图片','补充复现']) {
    const s=await f.act('skill.create',{...sample,name:term,slug:term==='图片'?'image-check':'reproduce',triggers:[term]})
    await f.act('skill.grant',grant(s,agent.agent))
  }
  const issue=await f.act('bug.create',{title:'显示错误',desc:'点开后空白',expect:'出现表头'})
  const target={kind:'bug',id:issue.id}
  assert.equal((await c.call('get_work',target)).skills,undefined)
  const upload=await fetch(f.url+'/api/projects/'+f.project+'/media',{
    method:'POST',headers:{...f.pm,'content-type':'image/png','x-file-name':'example.png'},
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'),
  })
  assert.equal(upload.status,200)
  await f.act('bug.observe',{...ref(issue),build:'rc1',detail:'补充复现路径',mediaIds:[(await upload.json()).id]})
  const detail=await c.call('get_work',target)
  assert.deepEqual(detail.skills?.map(s=>s.name),['补充复现','图片'])
  assert.deepEqual((await c.write('claim_next',{})).context.skills,detail.skills)
})

test('项目 Skill · 留空关键词只可主动查阅，开发任务仍附带旧版授权摘要',async t=>{
  const f=await fixture(t)
  const a=await f.grant('开发端',['develop']), c=await connect(a.config)
  t.after(()=>c.close())
  const manual=await f.act('skill.create',{...sample,triggers:[]})
  const legacy=await f.act('skill.create',{...sample,slug:'before',triggers:[],instructions:[]})
  for (const skill of [manual,legacy]) await f.act('skill.grant',grant(skill,a.agent))
  const version=await f.act('version.create',{name:'1.2',date:'2030-03-10'})
  const req=await f.act('requirement.create',{version:version.name,title:'调整列序',ends:['前端']})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const guide=await c.call('get_skill',{id:manual.id,version:manual.version})
  assert.deepEqual(guide.instructions,sample.instructions)
  const detail=await c.call('get_work',{kind:'requirement',id:req.id})
  assert.deepEqual(detail.skills.map(s=>s.id),[legacy.id])
  const job=await c.write('claim_next',{})
  assert.equal(job.context.skills,undefined)
  const current=await c.call('get_work',{kind:'task',id:job.item.id})
  assert.deepEqual(current.skills,detail.skills)
})

test('项目 Skill · 步骤和关键词随版本发布、回退与清空，不能带入全局目录',async t=>{
  const f=await fixture(t)
  for(const patch of [{scope:'全局'},{triggers:['*','列序']},{instructions:[]},{instructions:['  ']},{instructions:['a'.repeat(801)]},
    {instructions:Array(16).fill('a'.repeat(400))},{instructions:['token=not-a-credential']},{instructions:'bad'}]){
    await f.command('skill.create',{...sample,...patch},f.pm,400)
  }
  const original=await f.act('skill.create',{...sample,instructions:[],triggers:[]})
  const one=await f.act('skill.update',{...ref(original),version:'1.1.0',instructions:sample.instructions,triggers:sample.triggers})
  const v=await f.act('skill.update',{...ref(one),version:'1.2.0',desc:'新说明'})
  assert.deepEqual(v.instructions,sample.instructions)
  assert.deepEqual((await f.act('skill.list',{q:'空白导出'})).items.map(s=>s.id),[one.id])
  const a=await f.grant('检查端',['verify'])
  await f.act('skill.grant',grant(v,a.agent))
  await f.command('skill.update',{...ref(v),version:'1.3.0',scope:'全局'},f.pm,400)
  const plain=await f.act('skill.rollback',{...ref(v),version:original.version})
  assert.equal(plain.instructions,undefined)
  assert.equal(plain.triggers,undefined)
  assert.deepEqual((await f.view(a.headers)).data.skills,[])
  const back=await f.act('skill.rollback',{...ref(plain),version:one.version})
  assert.deepEqual(back.instructions,sample.instructions)
  assert.deepEqual(back.triggers,sample.triggers)
  assert.deepEqual((await f.view(a.headers)).data.skills,[])
  const blank=await f.act('skill.update',{...ref(back),version:'2.0.0',instructions:[],triggers:[]})
  assert.equal(blank.instructions,undefined)
  assert.equal(blank.triggers,undefined)
})

test('项目 Skill · MCP 修复和独立复测按本人授权匹配，撤回后旧领取回执不再返回步骤',async t=>{
  const f=await fixture(t)
  const owner=await f.grant('修复端',['fix']),qa=await f.grant('复测端',['verify'])
  const fix=await connect(owner.config),verify=await connect(qa.config)
  t.after(async()=>{await fix.close();await verify.close()})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const bug=await f.act('bug.create',{title:'导出异常',desc:'标题顺序错位',expect:'保留列序'})
  const target={kind:'bug',id:bug.id}
  const one=await f.act('skill.create',sample)
  const unrelated=await f.act('skill.create',{...sample,slug:'misc',triggers:['账单'],instructions:['只查账单']})
  const work=()=>fix.call('get_work',target)
  assert.equal((await work()).skills,undefined)
  await f.act('skill.grant',grant(unrelated,owner.agent))
  const installed=await f.act('skill.grant',grant(one,owner.agent))
  const found=await work()
  assert.deepEqual(found.skills.map(s=>s.id),[one.id])
  assert.deepEqual(found.skills[0].instructions,sample.instructions)
  assert.equal(found.skills[0].authorId,undefined)
  assert.equal((await fix.call('get_project_context',{})).skills.length,2)
  assert.ok(!(await fix.list()).tools.some(x=>['record_skill_use','get_project_knowledge'].includes(x.name)))
  const claimId=randomUUID()
  const job=await fix.write('claim_next',{},claimId)
  assert.deepEqual(job.context.skills,found.skills)
  assert.deepEqual((await fix.write('claim_next',{},claimId)).context.skills,found.skills)
  await f.act('skill.revoke',ref(installed))
  const latest=await fix.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:bug.id,snapshotId:job.context.snapshotId})
  assert.equal(latest.stale,true)
  assert.equal(latest.context.contentId,job.context.contentId)
  assert.equal(latest.context.skills,undefined)
  const replay=await fix.call('get_operation_result',{operationId:claimId})
  assert.equal(replay.result.context.stale,true)
  assert.equal(replay.result.context.baseSkills,undefined)
  assert.doesNotMatch(JSON.stringify(replay),/核对列序/)
  assert.equal((await work()).skills,undefined)
  await fix.write('submit_fix',{...ticket(job),payload:{...ref(job.item),code:'commit',build:'candidate',fix:'按可见列生成表头',evidence:'列序与选择一致'}})
  assert.equal((await verify.call('get_work',target)).skills,undefined)
  await f.act('skill.grant',grant(one,qa.agent))
  const test=await verify.write('claim_next',{})
  assert.equal(test.run.action,'verify')
  assert.deepEqual(test.context.skills,found.skills)
  await verify.write('submit_retest',{...ticket(test),payload:{...ref(test.item),round:1,build:'candidate',pass:true,verdict:'独立对照列序通过'}})
  assert.equal((await f.view()).data.bugs[0].state,'已关闭')
  assert.equal((await f.act('skill.stats',{id:one.id,version:one.version})).uses,0)
})

test('项目 Skill · 直接开发继承父需求关键词，登记最后一次额度后仍能提交交付',async t=>{
  const f=await fixture(t)
  const g=await f.grant('研发端',['develop']), c=await connect(g.config)
  t.after(()=>c.close())
  const s=await f.act('skill.create',sample)
  await f.act('skill.grant',{...grant(s,g.agent),maxUses:1})
  const v=await f.act('version.create',{name:'1.2',date:'2030-03-10'})
  const req=await f.act('requirement.create',{version:v.name,title:'下载',ends:['前端'],criteria:['保持列序']})
  await f.act('automation.policy',{id:'default',mode:'auto',revision:0})
  const preview=await c.call('get_work',{kind:'requirement',id:req.id})
  assert.deepEqual(preview.skills[0].instructions,s.instructions)
  const job=await c.write('claim_next',{})
  assert.equal(job.run.action,'develop')
  assert.deepEqual(job.context.skills,preview.skills)
  const work=await c.call('get_work',{kind:'task',id:job.item.id})
  assert.deepEqual(work.skills,preview.skills)
  const used=await c.write('record_skill_use',{...ticket(job),payload:{skill:s.id,version:s.version}})
  const {context}=await c.call('get_execution_context',{id:job.run.id,lease:job.lease,workId:job.item.id,snapshotId:job.context.snapshotId})
  assert.equal(context.skills,undefined)
  assert.equal(context.contentId,job.context.contentId)
  const delivered=await c.write('report_delivery',{...ref(used.run),lease:job.lease,workId:job.item.id,workRevision:job.item.revision,
    snapshotId:context.snapshotId,code:'commit',build:'candidate',evidence:'筛选并核对两次导出结果'})
  assert.equal(delivered.run.state,'已完成')
  assert.equal((await f.act('skill.stats',{id:s.id,version:s.version})).uses,1)
})

test('精简 Skill · 执行说明按动作与自主步骤裁剪，改进建议闭环可更新操作步骤并校验成本配对',async t=>{
  const ready=workGuides('requirement',undefined,['technical-plan'])
  const review=workGuides('requirement','review',[])
  const accept=workGuides('requirement','accept',['product-acceptance'])
  for(const guides of [ready,review,accept]){
    assert.doesNotMatch(guides.flatMap(g=>g.instructions).join('\n'),/request_decision|ack_decision|request_assistance|resumeReason|claim_task/)
  }
  const integrateTopics=workTopics('requirement','plan',{title:'多端集成'},undefined,false,'integrate')
  assert.deepEqual(integrateTopics,[])
  const integrateGuides=workGuides('requirement','plan',integrateTopics,'integrate')
  assert.deepEqual(integrateGuides.map(g=>g.slug),['branch-preview'])
  assert.doesNotMatch(integrateGuides[0].instructions.join('\n'),/plan_requirement|claim_task|report_delivery|transition_work/)
  const assistGuides=workGuides('task','develop',workTopics('task','develop',{title:'协助排查'},undefined,false,'assist'),'assist')
  assert.doesNotMatch(assistGuides.flatMap(g=>g.instructions).join('\n'),/report_delivery|request_decision|request_assistance/)
  const verifyText=baseSkills.find(g=>g.slug==='test-review').instructions.join('\n')
  assert.match(verifyText,/自主执行必须显式填写/)

  const f=await fixture(t)
  const bug=await f.act('bug.create',{title:'导出表头遗漏',desc:'首列缺失',expect:'保留首列'})
  const skill=await f.act('skill.create',sample)
  await f.command('skill.suggest',{...ref(skill),version:'1.1.0',bugs:[bug.id],reason:'缺少首列检查',instructions:[]},f.pm,400)
  const copied=catalogDefaults([])[0].instructions[0]
  await f.command('skill.suggest',{...ref(skill),version:'1.1.0',bugs:[bug.id],reason:'复制内置步骤',instructions:[copied]},f.pm,400)
  await f.command('skill.suggest',{...ref(skill),version:'1.1.0',bugs:[bug.id],reason:'带私密令牌',instructions:['api_key=secret']},f.pm,400)
  const suggested=await f.act('skill.suggest',{...ref(skill),version:'1.1.0',bugs:[bug.id],reason:'补充首列核对步骤',
    instructions:['先固定筛选结果，再核对首列与列序。','在同一构建验证空表头和首列导出。']})
  const suggestion=suggested.suggestions[0]
  assert.equal(suggestion.state,'待回放')
  assert.deepEqual(suggestion.candidate.instructions,['先固定筛选结果，再核对首列与列序。','在同一构建验证空表头和首列导出。'])
  const replayed=await f.act('skill.replay',{...ref(suggested),suggestion:suggestion.id,
    cases:[{bug:bug.id,before:false,after:true,evidence:'候选步骤已拦截首列遗漏'}]})
  const approved=await f.act('skill.approve',{...ref(replayed),suggestion:suggestion.id,reason:'回放验证有效'})
  assert.equal(approved.version,'1.1.0')
  assert.deepEqual(approved.instructions,['先固定筛选结果，再核对首列与列序。','在同一构建验证空表头和首列导出。'])

  const v=await f.act('version.create',{name:'1.3',date:'2030-04-10'})
  const req=await f.act('requirement.create',{version:v.name,title:'导出首列',ends:['前端'],criteria:['保留首列']})
  const dev=await f.newUser('dev1','研发一','dev')
  const task=await f.act('task.create',{req:req.id,revision:req.revision,end:'前端',title:'首列导出'})
  const claimed=await f.act('task.claim',ref(task),dev)
  const installed=await f.act('skill.install',{...ref(approved),version:approved.version,permissions:approved.permissions},dev)
  await f.command('skill.use',{...ref(installed),task:claimed.id,costUnit:'分钟'},dev,400)
  const used=await f.act('skill.use',{...ref(installed),task:claimed.id,cost:5,costUnit:'分钟'},dev)
  assert.equal(used.uses.length,1)
  assert.equal(used.uses[0].cost,5)
})
