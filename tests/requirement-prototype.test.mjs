import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture,ref} from './fixture.mjs'
import {interactiveSource,stepSample} from '../src/work/prototypeRuntime.ts'

const action='requirement.prototype'
test('查单回到另一个筛选步骤保留关键字和所选订单，其他预览保持原样',()=>{
  const saved={page:'retail_store_orders',filters:{keyword:'样例'},item:'MS-1',n:2,more:false}
  const raw=JSON.stringify(saved)
  const search=stepSample(raw,'retail_find')
  assert.deepEqual(JSON.parse(search),{...saved,page:'retail_find',more:true})
  assert.deepEqual(JSON.parse(stepSample(search,'retail_store_orders')),saved)
  assert.equal(stepSample(raw,'retail_settings'),raw)
  assert.equal(stepSample('旧版示例','retail_find'),'旧版示例')
  assert.equal(stepSample(undefined,'retail_find'),undefined)
})

test('查单先按所选订单初始化建单时间，不把无关样例带进操作日志',()=>{
  const html='<html data-view="retail_order_detail"><head></head><body></body></html>'
  const open=(item,placed,page='retail_find')=>interactiveSource(html,'retail_order_detail',undefined,'id=MS-1',
    JSON.stringify({page,item,placed})).split('<head>')[0]
  assert.match(open('MS-1','2024-05-06 09:45'),/createTime=2024-05-06\+09%3A45/)
  assert.doesNotMatch(open('MS-2','2024-05-06 09:45'),/createTime/)
  assert.doesNotMatch(open('MS-1','2024-05-06 09:45','retail_new_order'),/createTime/)
  assert.doesNotMatch(open('MS-1','未知'),/createTime/)
})

const empty={prototypeBody:'',prototypes:[]}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mP8z8BQzwAEjDAGACcBA/+7X6I5AAAAAElFTkSuQmCC','base64')
async function upload(f,user,name='方案.html',body='<!doctype html><p>方案</p>'){
  const response=await fetch(f.url+'/api'+f.base+'/attachments',{
    method:'POST',headers:{...user,'content-type':'application/octet-stream','x-file-name':encodeURIComponent(name)},body,
  })
  assert.equal(response.status,200)
  const {url}=await response.json()
  return {name,url}
}

test('提案采纳后原型随需求入池，待评估时仅产品负责人可修订，来源与原稿保留',async t=>{
  const f=await fixture(t)
  const author=await f.newUser('idea-design','提案成员','dev')
  const file=await upload(f,author,'原稿.html')
  const supplemental=await upload(f,f.pm,'后续步骤.html')
  const original={title:'保留列表筛选',desc:'从详情返回列表',prototypeTitle:'列表和返回',prototypes:[file],
    prototypeRules:[{item:'返回',value:'保留筛选项'}],prototypeCopy:[{item:'按钮',value:'返回列表'}]}
  const p=await f.act('proposal.create',original,author)
  assert.equal(p.state,'待审核')
  assert(!p.req)
  assert.equal(p.prototypes[0].url,file.url)
  assert.equal((await f.view()).data.requirements.length,0)
  await f.call(file.url.slice(4),undefined,author,409,'DELETE')
  await f.command('requirement.create',{title:'临时记录',source:p.id},f.pm,403)
  const pick={...ref(p),prototypes:[supplemental],prototypeTitle:'提交时带入的标题'}
  const op=randomUUID()
  const adopted=await f.act('proposal.adopt',pick,f.pm,200,op)
  assert.deepEqual(await f.act('proposal.adopt',pick,f.pm,200,op),adopted)
  const {data}=await f.view()
  assert.equal(data.requirements.length,1)
  const row=data.requirements[0]
  assert.equal(adopted.req,row.id)
  assert.equal(row.source,p.id)
  assert.equal(row.state,'待评估')
  assert(!row.version&&!row.owner)
  for(const k of ['prototypeTitle','prototypes','prototypeRules','prototypeCopy'])assert.deepEqual(row[k],p[k],k)
  const change={...ref(row),prototypeBody:'新版',prototypes:[file,supplemental]}
  await f.command(action,change,author,403)
  const saved=await f.act(action,change)
  const view=(await f.view(author)).data
  assert.equal(view.requirements[0].prototypes.length,2)
  assert.equal(view.proposals[0].prototypes.length,1)
  assert.equal(view.proposals[0].desc,original.desc)
  assert.equal(saved.scopeRevision,row.scopeRevision)
  assert(!saved.version&&!saved.owner)
  await f.command(action,{...change,...empty},f.pm,409)
  const rejected=await f.act('requirement.reject',{...ref(saved),reason:'暂不排期'})
  await f.command(action,{...ref(rejected),...empty},f.pm,409)
})

test('原型与规则 · 空提案入池可补第一步，提案创建校验项目、文件归属、类型和说明',async t=>{
  const f=await fixture(t)
  const reporter=await f.newUser('idea-author','建议成员','dev')
  const draft={title:'导出字段',desc:'按筛选范围导出'}
  const h=await upload(f,reporter)
  const picture=await upload(f,reporter,'页面.png',png)
  const another=await upload(f,f.pm)
  const foreign={...h,url:h.url.replace(f.project,f.projects[0].id)}
  for(const [fields,status] of [
    [{prototypes:[foreign]},403],[{prototypes:[another]},403],[{prototypes:[picture]},400],
    [{prototypes:[h,h]},400],[{prototypes:[h],prototypeRules:[{item:'',value:'规则'}]},400],
  ])await f.command('proposal.create',{...draft,...fields},reporter,status)
  const p=await f.act('proposal.create',draft,reporter)
  const {req}=await f.act('proposal.adopt',ref(p))
  const row=(await f.view()).data.requirements.find(r=>r.id===req)
  const proposalOnly={...ref(row),prototypeBody:'',prototypes:[another]}
  const saved=await f.act(action,proposalOnly)
  assert.equal(saved.prototypes[0].url,another.url)
  assert.equal(saved.state,'待评估')
  assert(!saved.version&&!saved.owner)
  await f.call(another.url.slice(4),undefined,f.pm,409,'DELETE')
})

test('待审核提案由原提交人修订原型，过期的评审不得采纳，采纳后只改需求',async t=>{
  const f=await fixture(t)
  const author=await f.newUser('draft-owner','提案提交人','pm')
  const first=await upload(f,author,'原步骤.html')
  const next=await upload(f,author,'核对结果.html')
  const foreign=await upload(f,f.pm,'他人草稿.html')
  const proposal=await f.act('proposal.create',{title:'核对结果',desc:'失败可回查',prototypes:[first]},author)
  const update='proposal.prototype'
  const payload={...ref(proposal),prototypeBody:'先查原记录',prototypes:[next],prototypeRules:[{item:'回查',value:'不重复提交'}]}
  await f.command(update,{...payload,prototypes:[]},f.pm,403)
  await f.command(update,{...payload,prototypes:[foreign]},author,403)
  const op=randomUUID()
  const revised=await f.act(update,{...payload,state:'已采纳',req:'伪造',desc:'改写'},author,200,op)
  assert.deepEqual(await f.act(update,{...payload,state:'已采纳',req:'伪造',desc:'改写'},author,200,op),revised)
  assert.equal(revised.state,'待审核')
  assert.equal(revised.desc,proposal.desc)
  assert.equal(revised.prototypeHistory[0].prototypes[0].url,first.url)
  assert.equal(revised.revision,proposal.revision+1)
  await f.call(first.url.slice(4),undefined,author,409,'DELETE')
  await f.command('proposal.adopt',ref(revised),author,403)
  await f.command('proposal.adopt',ref(proposal),f.pm,409)
  assert.equal((await f.view()).data.requirements.length,0)
  const adopted=await f.act('proposal.adopt',ref(revised))
  const row=(await f.view()).data.requirements.find(r=>r.id===adopted.req)
  assert.equal(row.prototypes[0].url,next.url)
  assert.equal(row.prototypeBody,payload.prototypeBody)
  assert.deepEqual(row.prototypeRules,payload.prototypeRules)
  await f.command(update,{...ref(adopted),...empty},author,409)
  const pending=await f.act('proposal.create',{title:'只补规则',desc:'保留原说明'},author)
  const notes=await f.act(update,{...ref(pending),...empty,prototypeRules:payload.prototypeRules},author)
  const research=await f.act('proposal.research',ref(notes))
  await f.command(update,{...ref(research),...empty},author,409)
  const {req}=await f.act('proposal.adopt',ref(research))
  assert.deepEqual((await f.view()).data.requirements.find(r=>r.id===req).prototypeRules,payload.prototypeRules)
  const legacy=await f.act('proposal.create',{title:'附件预览',desc:'沿用原步骤',attachments:[first]},author)
  const carried=await f.act('proposal.adopt',ref(legacy))
  assert.equal((await f.view()).data.requirements.find(r=>r.id===carried.req).prototypes[0].url,first.url)
  const removed=await f.act('proposal.create',{title:'保留附件',desc:'不再作为步骤',attachments:[next],prototypes:[next]},author)
  const cleared=await f.act(update,{...ref(removed),...empty},author)
  const onlyFile=await f.act('proposal.adopt',ref(cleared))
  const last=(await f.view()).data.requirements.find(r=>r.id===onlyFile.req)
  assert.equal(last.attachments[0].url,next.url)
  assert(!last.prototypes?.length)
})

test('原型与规则 · 在已排期需求上独立保存、保留范围与验收、核对旧修订与历史引用',async t=>{
  const f=await fixture(t)
  const dev=await f.newUser('proto-dev','原型协作者','dev')
  const other=await f.newUser('proto-pm','另一产品负责人','pm')
  const {name:version}=await f.act('version.create',{name:'1.6',date:'2031-01-18'})
  const asset=await upload(f,dev)
  const pending=await f.act('requirement.create',{title:'调整查询条件',desc:'需求正文',attachments:[asset],criteria:['保留筛选条件']},dev)
  const link={name:'筛选页',url:'https://example.org/filter'}
  const draft={prototypeBody:'已选条件保留',prototypes:[asset,link]}
  await f.command(action,{...ref(pending),...draft},f.pm,409)
  const row=await f.act('requirement.schedule',{...ref(pending),version})
  const body=await upload(f,f.pm,'正文配图.png',png)
  const payload={...ref(row),...draft,prototypeBody:'选择日期\n\n![时间范围]('+body.url+')\n\n更换排序时保留日期。'}
  await f.command(action,payload,dev,403)
  await f.act('requirement.comment',{...ref(row),body:'请补充页面规则'},dev)
  const operationId=randomUUID()
  const saved=await f.act(action,payload,f.pm,200,operationId)
  const replay=await f.act(action,payload,f.pm,200,operationId)
  assert.deepEqual(saved,replay)
  assert.equal(saved.revision,row.revision+2)
  assert.equal(saved.comments.at(-1).body,'请补充页面规则')
  for(const k of ['desc','attachments','tasks','criteria','scopeRevision','owner','version','state','stage'])assert.deepEqual(saved[k],row[k],k)
  assert.equal(saved.prototypeBody,payload.prototypeBody)
  assert.match(saved.prototypes[0].mime,/^text\/html/)
  assert.deepEqual(saved.prototypes[1],link)
  assert.equal(saved.logs.at(-1).action,'更新了原型与规则')
  assert.equal((await f.command(action,{...ref(row),...empty},other,409)).code,'REVISION_CONFLICT')
  const edited=await f.act('requirement.edit',{...ref(saved),desc:'更换需求描述',...empty},other)
  assert.equal(edited.prototypeBody,saved.prototypeBody)
  assert.deepEqual(edited.prototypes,saved.prototypes)
  const revised=await f.act(action,{...ref(edited),...draft,prototypeBody:payload.prototypeBody+'\n\n可重置。'},other)
  const cleared=await f.act(action,{...ref(revised),...empty})
  assert.deepEqual(cleared.prototypes,[])
  assert.equal(cleared.prototypeBody,'')
  assert.equal(cleared.history.at(-1).prototypeBody,revised.prototypeBody)
  assert.equal(cleared.logs.at(-1).action,'清空了原型与规则')
  await f.call(body.url.slice(4),undefined,f.pm,409,'DELETE')
})

test('原型与规则 · 拒绝跨项目、他人未关联文件、错误类型或链接和重复项，失败保持原修订',async t=>{
  const f=await fixture(t)
  const dev=await f.newUser('proto-owner','开发同事','dev')
  const {name:version}=await f.act('version.create',{name:'1.7',date:'2031-01-28'})
  const row=await f.act('requirement.create',{title:'表格查询',version})
  const draft={...ref(row),...empty}
  const file=await upload(f,f.pm)
  const image=await upload(f,f.pm,'搜索.png',png)
  const privateFile=await upload(f,dev)
  const foreign=file.url.replace(f.project,f.projects[0].id)
  for(const [patch,code] of [
    [{prototypes:[privateFile]},403],[{prototypes:[{...file,url:foreign}]},403],
    [{prototypeBody:'![跨项目]('+foreign+')'},403],[{prototypes:[image]},400],
    [{prototypes:[file,file]},400],[{prototypes:[{name:'不可用',url:'file:///tmp/p.html'}]},400],
    [{prototypeBody:null},400],[{prototypes:null},400],[{},400],
  ])await f.command(action,{...draft,...patch},f.pm,code)
  assert.deepEqual((await f.view()).data.requirements.find(r=>r.id===row.id),row)
  const saved=await f.act(action,{...draft,prototypes:[file]})
  await f.call(file.url.slice(4),undefined,f.pm,409,'DELETE')
  await f.act(action,{...ref(saved),...empty})
  await f.call(file.url.slice(4),undefined,f.pm,409,'DELETE')
})

test('原型流程 · 结构化说明独立修订，旧客户端保留表格，清空留存历史，失败不覆盖',async t=>{
  const f=await fixture(t)
  const {name:version}=await f.act('version.create',{name:'1.8',date:'2031-01-28'})
  const fields={prototypeTitle:'导出列表',prototypeRules:[{item:'跨页',value:'保留筛选'}],prototypeCopy:[{item:'按钮',value:'确认导出'}]}
  const row=await f.act('requirement.create',{title:'导出',version,desc:'原需求',...fields})
  assert.equal(row.prototypeTitle,undefined)
  const draft={...empty,...fields,...ref(row)}
  const dev=await f.newUser('prototype-writer','研发人员','dev')
  await f.command(action,draft,dev,403)
  for(const patch of [
    {prototypeTitle:123},{prototypeRules:null},{prototypeCopy:'文本'},
    {prototypeRules:[{item:'',value:'不完整'}]}, {prototypeCopy:[{item:'按钮',value:' '}]},
    {prototypeCopy:Array(101).fill(fields.prototypeCopy[0])},
    {prototypeRules:[{item:'筛选',value:'x'.repeat(4001)}]},
  ])await f.command(action,{...draft,...patch},f.pm,400)
  assert.deepEqual((await f.view()).data.requirements.find(r=>r.id===row.id),row)
  const id=randomUUID()
  const saved=await f.act(action,draft,f.pm,200,id)
  assert.deepEqual(await f.act(action,draft,f.pm,200,id),saved)
  await f.command(action,{...draft,...ref(saved)},f.pm,400)
  await f.command(action,{...draft,prototypeCopy:[]},f.pm,409)
  const revised=await f.act(action,{...empty,...ref(saved),prototypeBody:'补充说明'})
  const read=(await f.view(dev)).data.requirements.find(r=>r.id===row.id)
  for(const [key,value] of Object.entries(fields)){
    assert.deepEqual(read[key],value)
    assert.deepEqual(read.history.at(-1)[key],value)
  }
  const updated=await f.act(action,{...ref(revised),...empty,prototypeCopy:[{item:'按钮',value:'下载'}]})
  assert.deepEqual(updated.prototypeRules,fields.prototypeRules)
  assert.equal(updated.prototypeCopy[0].value,'下载')
  const cleared=await f.act(action,{...ref(updated),...empty,prototypeTitle:'',prototypeRules:[],prototypeCopy:[]})
  assert.equal(cleared.history.at(-1).prototypeCopy[0].value,'下载')
  assert.deepEqual(cleared.prototypeRules,[])
  assert.deepEqual(cleared.prototypeCopy,[])
  assert.equal(cleared.logs.at(-1).action,'清空了原型与规则')
  assert.equal(cleared.scopeRevision,row.scopeRevision)
  assert.equal(cleared.desc,row.desc)
})
