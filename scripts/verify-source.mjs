import {strict as assert} from 'node:assert'
import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {runInNewContext} from 'node:vm'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('..',import.meta.url))
const folder='docs/UXD-前端设计与工作体验/设计稿/'
const read=path=>readFileSync(resolve(root,path),'utf8')
const generate=process.argv.includes('--sync')
execFileSync(process.execPath,['scripts/export.mjs',...(generate?[]:['--check'])],{cwd:root,stdio:'inherit'})
function match(path,expected){
  if(generate)writeFileSync(resolve(root,path),expected)
  else assert(read(path)===expected,path+' 内容与 UXD 设计不一致')
}
const source=folder+'设计源文件/'
for(const svg of readdirSync(resolve(root,'public/brand')).filter(name=>name.endsWith('.svg')))
  assert.equal(read('public/brand/'+svg),read(source+'资源/brand/'+svg))
const keys='requirements,pool,ideas,skills,bugs,versions,members,agents,stages,levels,costs,priorities,sources,ideaStates'
const {releaseSteps,...sample}=runInNewContext(read(source+'场景数据.js')+';({'+keys+',releaseSteps})',{}, {timeout:1000})
sample.note=releaseSteps.map(([title,body,code])=>['## '+title,body,code&&'~~~\n'+code+'\n~~~'].filter(Boolean).join('\n\n')).join('\n\n')+'\n\n'
match('server/sample.json',JSON.stringify(sample,null,2)+'\n')
execFileSync(process.execPath,['scripts/verify-sample.mjs'],{cwd:root,stdio:'inherit'})
const codes=new Set()
for(const req of [...sample.requirements,...sample.pool])for(const item of [req,...req.tasks]){
  assert(!codes.has(item.id),'样例编号重复 '+item.id);codes.add(item.id)
}
for(const source of ['vendor/zelo/LICENSE','vendor/zelo/packages/ui-arc/LICENSE','vendor/zelo/packages/platform-admin/src/components/kanban-board/SOURCE.md','vendor/zelo/packages/platform-admin/src/components/kanban-board/archive/provenance.json'])assert(existsSync(resolve(root,source)),source)
assert(read('index.html').includes('/src/main.tsx'))
assert(read('src/main.tsx').includes('@design-page.css')&&read('vite.config.mjs').includes("'页面规范.css'"),'前端样式入口应沿用 UXD 设计规范')
for(const [srcFile,destFile] of [
  ['页面规范.css','src/styles/page-spec.css'],
  ['需求甘特表.css','src/styles/gantt.css'],
  ['工时.css','src/styles/wh.css'],
  ['工时排期.css','src/styles/wh-planning.css'],
  ['项目知识.css','src/extra/knowledge/layout.css'],
]) match(destFile,read(source+srcFile))
console.log('已核对本机画册、通用样例、编号、图标、组件来源文件和产品入口')
