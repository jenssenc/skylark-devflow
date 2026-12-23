import test from 'node:test'
import assert from 'node:assert/strict'
import {web,session} from '../src/work/workspace.fixture.mjs'
import {ref,ticket} from './fixture.mjs'

test('自动回写 · 任务详情实时显示交付、未知项和未生成交付的原因', {timeout:50000}, async t=>{
  const open=await web(t)
  const f=await session(t)
  const {act,grant,view}=f
  const version=await act('version.create',{name:'1.0',date:'2030-01-10'})
  await act('automation.policy',{id:'default',revision:0,mode:'auto'})
  const {headers}=await grant('受托执行端',['develop'])
  const run=async(title,fields)=>{
    const req=await act('requirement.create',{title,version:version.name,criteria:['输出列一致']})
    const task=await act('task.create',{req:req.id,revision:req.revision,title,end:'客户端'})
    const job=await act('automation.claim',{kind:'task',...ref(task)},headers)
    const p=await open(f,'detail/'+task.id)
    const d=p.getByRole('dialog')
    await d.getByText('任务详情',{exact:true}).waitFor()
    assert.equal(await d.getByText('自动回写',{exact:true}).count(),0)
    const body={...ticket(job),workId:task.id,workRevision:job.item.revision,snapshotId:job.context.snapshotId,...fields}
    await act('automation.report',body,headers)
    // No navigation, refresh or confirmation after the external report.
    await d.getByText('自动回写',{exact:true}).waitFor()
    assert.ok(!(await d.innerText()).includes(job.lease))
    return {p,d,task:(await view()).data.requirements.find(r=>r.id===req.id).tasks[0]}
  }
  const delivered=await run('核对导出列',{code:'export-1',build:'artifact-71',evidence:'已核对导出列',tests:{status:'passed',summary:'两项列权限用例通过'},environment:'本机 PG 17'})
  const text=await delivered.d.innerText()
  assert.doesNotMatch(text,/已核对，使用修订|请先核对变化/)
  for(const label of ['artifact-71','执行端自测通过','两项列权限用例通过','本机 PG 17','下一步 未知','风险 未知'])assert.ok(text.includes(label),label)
  assert.equal(delivered.task.state,'待联调');assert.equal(delivered.task.rounds.length,1)
  await delivered.p.reload()
  await delivered.d.getByText('自动回写',{exact:true}).waitFor()
  assert.equal(await delivered.d.getByText('自动回写',{exact:true}).count(),1)
  await delivered.p.close()
  const incomplete=await run('核对缺失构建',{code:'export-2',evidence:'无有效产物'})
  assert.equal(incomplete.task.rounds.length,0)
  await incomplete.p.setViewportSize({width:390,height:844})
  const mobile=await incomplete.d.innerText()
  for(const label of ['执行端自测结果未知','未生成交付 · 缺少构建','构建 未知','无有效产物'])assert.ok(mobile.includes(label),label)
  assert.ok(await incomplete.d.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
})
