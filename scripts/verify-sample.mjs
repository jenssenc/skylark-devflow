// 在 DevFlow 项目中运行。将设计样例转换为正式页面的字段，检查筛选结果与跨页关系。无网络和数据库访问。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {fileURLToPath} from 'node:url'
import {dirname,resolve} from 'node:path'
const base=resolve(dirname(fileURLToPath(import.meta.url)),'../docs/UXD-前端设计与工作体验/设计稿')
const read=path=>readFileSync(resolve(base,path),'utf8')
const keys=['requirements','pool','ideas','bugs','versions','skills','members','agents','stages','levels','costs','priorities','sources','ideaStates']
const data=structuredClone(runInNewContext(read('设计源文件/场景数据.js')+';({'+keys.join(',')+',walkthroughs,taskTabs,bugStates,tags,ends})',{}, {timeout:1000}))
const {ideas,requirements,pool,bugs,walkthroughs,ideaStates,levels,costs,priorities,sources}=data
const work=[...requirements,...pool]
const find=(rows,id)=>{const hits=rows.filter(r=>r.id===id);assert.equal(hits.length,1,id);return hits[0]}
for(const [id,group] of [['PM-84',requirements],['PM-118',find(work,'PM-84').tasks],['P-018',ideas],['BUG-03',bugs]])find(group,id)
for(const i of ideas.filter(x=>x.req)){
 const r=find(work,i.req);assert.equal(r.source,i.id);assert.equal(i.title,r.title);assert.equal(i.desc,r.desc)
}
for(const r of work){
 if(r.source.startsWith('P-'))assert.equal(find(ideas,r.source).req,r.id)
 if(r.version)assert.ok(data.versions.some(v=>v.name===r.version))
 if(r.version&&r.id!=='PM-84')assert.equal(walkthroughs[r.id.slice(3)]?.length,3,r.id)
 if(r.version){
  assert.ok(r.desc&&r.criteria.length&&r.guide.why&&r.guide.heading&&r.guide.change&&r.guide.acceptance,r.id)
  assert.ok(r.guide.cases.length&&r.guide.cases.every(row=>row.length===4&&row.every(Boolean)),r.id)
  if(r.id==='PM-84')assert.equal(r.guide.cases.length,4)
  else assert.deepEqual([r.guide.why,r.desc,r.criteria[0]],walkthroughs[r.id.slice(3)],r.id)
 }
}
for(const b of bugs){const parent=find(work,b.req);if(b.task)find(parent.tasks,b.task)}
const current=requirements.filter(r=>r.version==='1.7.0')
assert.equal(current.length,22);assert.equal(current.filter(r=>r.stage<9).length,19)
const counts=Object.fromEntries(data.stages.map((label,i)=>[label,current.filter(row=>row.stage===i).length]))
assert.deepEqual(counts,{待领取:5,待完善:1,进行中:6,待协作:1,待发起人确认:1,受阻:1,待讨论:1,联调中:1,待测试:2,已验收:2,已上线:1},'请同步核对清单中 1.7.0 各看板列的数量')
assert.deepEqual(bugs.filter(b=>b.block&&current.some(r=>r.id===b.req)).map(b=>b.id),['BUG-03'])
assert.equal(find(bugs,'BUG-03').task,'PM-118')
assert.equal(find(ideas,'P-018').req,'PM-84')
assert.equal(find(ideas,'P-021').req,'PM-98')
console.log('样例关联通过。23 条已排期需求、3 条未排期记录、18 条提案、3 个缺陷。')
if(process.argv.includes('--standalone'))process.exit(0)
const seed=JSON.parse(read('../../../server/sample.json'))
for(const key of keys)assert.deepEqual(data[key],seed[key],key+' 与正式项目的样例不同步')
const extra=await import('../src/extra/model.ts')
const workModel=await import('../src/work/model.ts')
for(const name of ['stages','tags','ends'])assert.deepEqual(workModel[name],data[name])
assert.deepEqual(workModel.tabs,data.taskTabs)
for(const name of ['levels','costs','priorities','sources','bugStates'])assert.deepEqual(extra[name],data[name])
assert.deepEqual(extra.ideaStates,[...ideaStates,'全部'])
const rows=ideas.map(i=>({...i,impact:levels[i.impact]??'',cost:costs[i.cost]??'',state:ideaStates[i.state],priority:priorities[i.priority],source:sources[i.from],period:String(i.period),time:'2026-'+i.time.replace(' ','T')+':00+08:00'}))
const filter=options=>extra.ideaList(rows,{...extra.blankFilters,...options}).rows.map(i=>i.id)
let tested=0
for(const state of [...ideaStates,'全部']){
 const selection=ideas.filter(x=>state==='全部'||ideaStates[x.state]===state)
 for(const [a,impact] of levels.entries())for(const [b,cost] of costs.entries()){
  const matrix=impact+'/'+cost
  for(const source of ['',...sources])for(const priority of ['',...priorities]){
   const expected=selection.filter(i=>i.impact===a&&i.cost===b&&(!priority||priorities[i.priority]===priority)&&(!source||sources[i.from]===source))
   expected.sort((x,y)=>x.priority-y.priority||y.time.localeCompare(x.time))
   assert.deepEqual(filter({state,matrix,source,priority}),expected.map(i=>i.id))
   tested++
  }
 }
}
assert.deepEqual(filter({priority:'待评估'}),['P-031','P-035'])
assert.deepEqual(filter({matrix:'高/中'}),['P-027','P-016'])
assert.deepEqual(filter({matrix:'高/中',source:'问题复盘'}),['P-016'])
assert.deepEqual(filter({star:true}),['P-026','P-027','P-016'])
assert.deepEqual(filter({state:'全部',q:'列表导出'}),['P-018'])
console.log('已比对 14 组初始数据、页面枚举及 '+tested+' 种提案筛选组合，另验待评估、高优先级和搜索。')
