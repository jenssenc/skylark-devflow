import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fixture,ref} from './fixture.mjs'
import {initialize} from '../server/seed.ts'
import {parseProposals} from '../src/extra/model.ts'
import {projectHistory} from '../src/work/history.ts'

test('PG · 23 条独立样例、画面 14 场景和期次 JSON 与源数据一致，重启不覆盖编辑',async t=>{
  const {db,view,act}=await fixture(t,{sample:true})
  const source=JSON.parse(await readFile(new URL('../server/sample.json',import.meta.url),'utf8'))
  const {data}=await view()
  const rows=data.requirements.filter(r=>r.version)
  assert.equal(rows.length,23)
  assert.equal(new Set(rows.map(r=>r.desc)).size,23)
  for(const r of rows){
    const expected=source.requirements.find(s=>s.id===r.id)
    assert.deepEqual(r.guide,expected.guide)
    assert.deepEqual(r.criteria,expected.criteria)
    assert.ok(r.criteria.length>0&&r.guide.cases.every(row=>row.length===4))
    assert.equal(r.tasks.flatMap(task=>task.rounds).length,0)
  }
  const primary=rows.find(r=>r.id==='PM-84')
  assert.equal(primary.guide.cases.length,4)
  assert.equal(primary.comments[0].by,'前端助手')
  assert.equal(projectHistory(data,'筛选后共有 62 行')[0].id,primary.id)
  assert.equal(data.files.length,3)
  for(const file of data.files){
    assert.match(file.name,/期.json$/)
    const original=parseProposals(file.content)
    assert.equal(original.period,file.period)
    assert.deepEqual(original.items,file.items)
    assert.deepEqual(file.itemIds,original.items.map(row=>row.externalId))
    assert.ok(file.ids.every(id=>data.proposals.some(p=>p.id===id&&p.file===file.id)))
    const retry=await act('proposal.import',{...original,content:file.content,name:file.name})
    assert.ok(retry.duplicate)
    assert.equal(retry.file.id,file.id)
  }
  assert.equal((await view()).data.files.length,3)
  await act('requirement.edit',{...ref(primary),desc:'成员自己的说明'})
  const before=await view()
  await initialize(db,true)
  assert.deepEqual(await view(),before)
  t.diagnostic('23 条已排期需求，26 个场景，3 份期次 JSON 共 18 条，重启未修改已建项目')
})

test('PG · 否决通知只由提出人标记，独立于讨论和之后的否决，恢复保留原记录',async t=>{
  const {view,act,command,pm,newUser}=await fixture(t)
  const member=await newUser('author','需求提出人','member')
  const authorId=(await view(member)).user.id
  const row=await act('requirement.create',{title:'只导出项目成员可见字段',authorId:(await view()).user.id},member)
  const discussed=await act('requirement.comment',{...ref(row),body:'等待确认'},pm)
  const first=await act('requirement.reject',{...ref(discussed),reason:'需补列授权',recipientId:(await view()).user.id})
  const restored=await act('requirement.restore',ref(first))
  const second=await act('requirement.reject',{...ref(restored),reason:'尚无样例'})
  assert.deepEqual(second.rejections.map(n=>n.recipientId),[authorId,authorId])
  assert.ok(second.rejections[0].restoredAt)
  assert.equal(second.rejections[1].restoredAt,undefined)
  const receipt={...ref(second),rejectionRevision:first.revision}
  await command('requirement.readRejection',receipt,pm,403)
  await command('requirement.readRejection',{...receipt,revision:first.revision},member,409)
  const a=await act('requirement.readRejection',receipt,member)
  const b=await act('requirement.readRejection',receipt,member)
  assert.ok(a.rejections[0].readAt);assert.equal(a.rejections[1].readAt,undefined)
  assert.deepEqual(a,b);assert.equal(b.revision,second.revision);assert.equal(b.reads[authorId],undefined)
  const read=await act('requirement.read',ref(b),member)
  assert.equal(read.reads[authorId],1);assert.equal(read.rejections[1].readAt,undefined)
})

test('PG · 标签和加急保留示例，条款变化后只保留在历史，旧样例升级不改写快照',async t=>{
  const {view,act,db,project}=await fixture(t,{sample:true})
  const initial=(await view()).data.requirements.find(r=>r.id==='PM-84')
  const tag=await act('requirement.edit',{...ref(initial),tag:'补充标识',urgent:!initial.urgent})
  assert.deepEqual(tag.guide,initial.guide)
  const changed=await act('requirement.edit',{...ref(tag),criteria:['按新表头核对']})
  assert.equal(changed.guide,undefined);assert.deepEqual(changed.history[1].guide,initial.guide)
  const prior=await view()
  const matches=projectHistory(prior.data,'筛选后共有 62 行')
  assert.deepEqual(matches.map(m=>m.category),['历史修订'])
  const simulate=structuredClone(prior.data.requirements),old=simulate.find(r=>r.id===initial.id)
  old.guide=old.history[1].guide;delete old.history[1].guide
  await db.query("update df_project set state=jsonb_set(state,'{requirements}',$2::jsonb) where id=$1",[project,JSON.stringify(simulate)])
  assert.deepEqual((await view()).data.requirements,prior.data.requirements)
  const {rows:[stored]}=await db.query("select state->'requirements' as reqs from df_project where id=$1",[project])
  assert.deepEqual(stored.reqs,simulate)
})
