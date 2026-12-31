import {test} from 'node:test'
import assert from 'node:assert/strict'
import {emptyData} from '../server/core.ts'
import {projectContext} from '../server/projects.ts'

test('编辑预排需求的说明不等于领取，已开始的任务仍按实际进度汇总',()=>{
  const data=emptyData()
  const actor={kind:'human',role:'pm',id:'product',name:'产品'}
  data.members=[actor]
  data.versions=[{name:'1.0',id:'version',state:'进行中',revision:1}]
  const ctx=projectContext('project','DF',data,actor)
  const r=ctx.dispatch('requirement.create',{version:'1.0',title:'预排',desc:'原文'})
  const task={id:'DF-2',end:'前端',state:'待领取',owner:'',assignedTo:'开发',revision:1,rounds:[],claimedAt:'2026-12-24T16:00:00Z'}
  r.tasks.push(task)
  const update=desc=>ctx.dispatch('requirement.edit',{id:r.id,revision:r.revision,desc})
  update('补充原型说明')
  assert.equal(r.stage,'待领取')
  assert.equal(r.history.at(-1).desc,'原文')
  assert.equal(r.scopeRevision,2)
  assert.equal(task.revision,2)
  assert.equal(task.assignedTo,'开发')
  Object.assign(task,{state:'进行中',owner:'开发',claimedAt:ctx.now})
  update('补充交互')
  assert.equal(r.stage,'进行中')
  task.state='待协助'
  update('补充限制')
  assert.equal(r.stage,'待协作')
})
