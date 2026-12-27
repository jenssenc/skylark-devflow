// 唯一设计源在 UXD。总览、交互页和索引均从这里导出，--check 仅读取。
import {readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {Script} from 'node:vm'
import {strict as assert} from 'node:assert'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const base=fileURLToPath(new URL('../docs/UXD-前端设计与工作体验/设计稿/',import.meta.url))
const src=join(base,'设计源文件')
const read=f=>readFileSync(join(src,f),'utf8')
const readBrand=f=>'data:image/svg+xml;base64,'+readFileSync(join(src,'资源/brand',f)).toString('base64')
const assets=Object.fromEntries(readdirSync(join(src,'资源/brand')).filter(n=>n.endsWith('.svg')).map(n=>[n,readBrand(n)]))
const page='DevFlow-交互设计稿.html', gallery='DevFlow-设计总览.html'
function bundle(name){
 let text=read(name)
  .replaceAll('资源/brand/zelo-icon-white.svg',assets['zelo-icon-white.svg'])
  .replaceAll('资源/brand/skylark-favicon.svg',assets['skylark-favicon.svg'])
  .replaceAll("brand+'profile.svg'","assets['profile.svg']").replaceAll("brand+'zelo-icon-white.svg'","assets['zelo-icon-white.svg']")
  .replaceAll("brand+'skylark-white.svg'","assets['skylark-white.svg']")
  .replaceAll("brand+'assistant-'+portraits[i]+'.svg'","assets['assistant-'+portraits[i]+'.svg']")
  .replace("const brand='资源/brand/';",()=> 'const assets='+JSON.stringify(assets)+';')
  .replaceAll('DevFlow-页面源码.html',page)
 for(const name of readdirSync(join(src,'资源/需求配图')).filter(file=>file.endsWith('.png'))){
  const path='资源/需求配图/'+name
  if(text.includes(path))text=text.replaceAll(path,'data:image/png;base64,'+readFileSync(join(src,path)).toString('base64'))
 }
 for(const file of ['资源/zelo-ui.css','页面规范.css','扩展规范.css','经营.css','规则.css','工时.css','需求甘特表.css','账号与接入.css','项目知识.css','需求原型.css','工时排期.css']) text=text.replaceAll('<link rel="stylesheet" href="'+file+'">',()=>'<style>'+read(file)+'</style>')
 for(const file of ['资源/zelo-ui.js','画面目录.js','场景数据.js','需求原型.js','工时排期.js','排期样表.js','资源/画册图标.js']){
  const content=read(file);new Script(content,{filename:file})
  text=text.replaceAll('<script src="'+file+'"></script>',()=>'<script>'+content.replaceAll('</script','<'+String.fromCharCode(92)+'/script')+'</script>')
 }
 for(const js of text.matchAll(/<script>([^]*?)<[/]script>/g))new Script(js[1],{filename:name})
 assert(!text.includes('<script src=')&&!text.includes('href="资源/')&&!text.includes('src="资源/')&&!text.includes('<link rel="stylesheet"'))
 assert(!text.match(/星舟|海岬|上架|支付|买家|消费者|开发者|结算|订阅|续费|计费|天花板|估值|Tier [123]|先查|充值|客单|四个因子|XZ-|提案收益|把握度|复购率|付费率|覆盖基数|Capafy/),'检查残留业务文案 '+name)
 return text
}
const main=bundle('DevFlow-页面源码.html'),album=bundle('DevFlow-画册源码.html')
const screens=JSON.parse(read('画面目录.js').split(' = ')[1].trim().slice(0,-1))
assert.equal(screens.length,102);assert.equal(new Set(screens.map(x=>x[0])).size,screens.length)
assert.equal(screens[0][0],'board');assert.equal(screens[44][0],'loading');assert.equal(screens[45][0],'pm-today')
assert(screens.slice(0,45).every(([id])=>!id.startsWith('pm-')))
assert(screens.slice(45,75).every(([id,,,,nav,topic,req])=>id.startsWith('pm-')&&nav&&topic&&req))
assert(screens.slice(75,87).every(([id,,,,nav,topic,req],i)=>id.startsWith('wh-')&&nav&&topic&&req==='WH-R'+String(i+1).padStart(2,'0')))
assert.equal(screens[87][0],'agents');assert.equal(screens[87][4],'agents');assert.equal(screens[87][6],'UXD-R13')
assert.equal(screens[88][0],'wh-gantt');assert.equal(screens[88][4],'board');assert.equal(screens[88][6],'WH-R14')
assert.deepEqual(screens.slice(89,94).map(row=>row[0]),['knowledge','knowledge-rule','knowledge-sources','knowledge-edit','knowledge-preview'])
assert(screens.slice(89,94).every(row=>row[4]==='knowledge'&&row[6]==='UXD-R14'))
assert.deepEqual(screens.slice(94,96).map(row=>row[0]),['prototype','prototype-add'])
assert(screens.slice(94,96).every(row=>row[4]==='detail'&&row[6]==='UXD-R04'))
assert.deepEqual(screens.slice(96).map(row=>row[0]),['wh-plan','wh-plan-edit','wh-plan-other','wh-plan-year','wh-plan-export','wh-plan-settings'])
assert(screens.slice(96).every((row,i)=>row[4]==='mine'&&row[6]==='WH-R'+(15+i)))
const index=['# 云雀 Skylark（skylark-devflow）· 画面索引','','[打开设计总览](DevFlow-设计总览.html)　·　[开发与验收](../UXD-前端设计与工作体验-开发任务.md#screens)　·　[返回导航](../../文档导航.md)','','点击编号进入浅深对照，点击标题直接试用。01～'+screens.length+' 共用一份 [HTML 源文件](设计源文件/DevFlow-页面源码.html)。','','| 编号 | 模块 | 交互稿 | 需求 | 对照重点 |','|---|---|---|---|---|']
screens.forEach(([key,group,title,note,,,req],i)=>{
 assert(main.includes("'"+key+"'") && album.includes('"'+key+'"'),key)
 const ref=req?(req.startsWith('WH-')||req.startsWith('UXD-')?req:'DF-'+req):'UXD-R'+String(1+[4,9,13,19,23,27,32,37].filter(last=>i>=last).length).padStart(2,'0')
 index.push('| ['+String(i+1).padStart(2,'0')+']('+gallery+'#'+key+'&mode=both) | '+group+' | ['+title+']('+page+'#'+key+') | '+ref+' | '+note+' |')
})
for(const [path,text] of [[page,main],[gallery,album],['画面索引.md',index.join(String.fromCharCode(10))+String.fromCharCode(10)]]){
 if(process.argv.includes('--check'))assert.equal(readFileSync(join(base,path),'utf8')===text,true,path+' 与源码不同步')
 else writeFileSync(join(base,path),text)
}
console.log(screens.length+' 个唯一画面，通用文案、脚本语法、离线资源、总览及索引校验通过')
