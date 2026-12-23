// Offline fixture only. The text in a task or Skill is never program input.
import assert from 'node:assert/strict'
import {writeFile,readFile} from 'node:fs/promises'
let text=''
for await (const chunk of process.stdin) text+=chunk
const {action,item,kind,decisions,requirement,handoffs,skills,workspace}=JSON.parse(text)
assert.equal(process.env.DEVFLOW_TOKEN,undefined)
assert.equal(JSON.parse(text).lease,undefined)
const emit=(command,payload)=>console.log(JSON.stringify({type:'command',command,payload}))
const ref={id:item.id,revision:item.revision}
if (action==='plan') {
  emit('plan',{revision:item.revision,tasks:[{key:'only',title:'空列表导出',end:'后端',criteria:['列序','空列表']}]})
} else if (action==='develop' && item.title==='空列表导出' && !decisions.length) {
  emit('decision.create',{task:item.id,req:requirement.id,revision:requirement.revision,title:'无数据时保留列名吗',options:['保留','省略']})
} else if (action==='verify') {
  assert.equal(handoffs.length,0)
  assert.equal(skills,undefined)
  const round=item.rounds.at(-1)
  const proof={...ref,build:round.build,round:round.round,pass:true}
  if (kind==='bug') {
    assert.equal(round.evidence,'隐藏列已过滤')
    emit('bug.retest',{...proof,verdict:'独立复核隐藏列已过滤'})
  } else {
    assert.ok(!item.pendingImpact)
    assert.deepEqual(JSON.parse(round.evidence),[['序号','名称']])
    assert.deepEqual(round.basis.map(b=>b.criterion),['列序','空列表'])
    assert.equal(round.basis[0].api,'v1')
    assert.equal(round.basis[1].api,'v2')
    emit('task.verify',{...proof,evidence:'独立复核空列表列名和列序'})
  }
} else if (action==='fix') {
  assert.ok(handoffs.some(h=>h.checked && !h.runId && h.evidence==='真人修复线索' && h.previousOwner))
  assert.ok(!text.includes('真人开发线索'))
  const fields=[{name:'序号',visible:true},{name:'内部',visible:false}]
  assert.deepEqual(fields.filter(f=>f.visible).map(f=>f.name),['序号'])
  emit('bug.fix',{...ref,code:'fix-1',build:'fix-build',fix:'按可见性过滤字段',evidence:'隐藏列已过滤'})
} else {
  assert.equal(action,'develop')
  if (item.title==='空列表导出') {
    assert.ok(decisions.some(row=>row.answer==='保留' && !row.obsolete && row.acknowledgedAt))
    assert.ok(!text.includes('真人修复线索'))
  } else {
    assert.equal(item.worktree,workspace)
    assert.ok(handoffs.some(h=>h.checked && !h.runId && h.evidence==='真人开发线索' && h.previousOwner))
    assert.ok(!text.includes('真人修复线索'))
  }
  const skill=skills.find(s=>s.name==='空列表检查')
  assert.ok(skill.permissions.includes('核对条款'))
  assert.equal(skill.desc,'验证空列表只输出列名')
  const header=['序号','名称']
  const rows=[]
  await writeFile('export.json',JSON.stringify([header,...rows]))
  const evidence=await readFile('export.json','utf8')
  assert.deepEqual(JSON.parse(evidence),[header])
  emit('skill.use',{skill:skill.id,version:skill.version,permission:'核对条款',cost:0,costUnit:'元'})
  console.log(JSON.stringify({type:'progress',progress:'已按检查清单验证空表头'}))
  emit('task.deliver',{...ref,code:'commit-1',build:'candidate-1',evidence,environment:'离线',api:'v1',schema:'s1',
    basis:[{criterion:'空列表',api:'v2'}]})
}
