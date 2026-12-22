import {access,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('..',import.meta.url))
const output=resolve(root,'.runtime/qa')
const modules={board:'需求看板',ideas:'AI 提案',pool:'需求池',detail:'迭代记录',mine:'我的任务',bugs:'Bug 管理',versions:'版本管理',skills:'Skill 管理'}
const build=(await readFile(resolve(root,'dist/client/index.html'),'utf8')).match(/index-[a-zA-Z0-9_-]+[.]js/)?.[0]
if(!build)throw Error('没有找到前端构建标识')
for(const key of Object.keys(modules)){
  for(const name of [key,'dark-'+key,'mobile-'+key,'design/'+key+'-light','design/'+key+'-dark'])await access(resolve(output,name+'.png'))
}
const html=`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DevFlow · 页面核对</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#202124;background:#f6f7f9;font:14px/1.55 system-ui,sans-serif}header{border-bottom:1px solid #e0e3ea;background:white;padding:14px 2vw;display:flex;flex-wrap:wrap;align-items:center;gap:8px}h1{font-size:17px;margin:0 auto 0 0}nav{display:flex;flex-wrap:wrap;gap:6px;padding:14px 2vw 0}button,select{font:inherit;border:1px solid #dce0e8;border-radius:7px;background:white;padding:6px 12px;color:inherit;cursor:pointer}button[aria-pressed=true]{background:#235ff0;color:#fff;border-color:#235ff0}main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;padding:12px 2vw}figure{margin:0;min-width:0}figcaption{font-weight:600;margin-bottom:6px}img{display:block;max-width:100%;max-height:74vh;border:1px solid #dce0e8;border-radius:6px;margin-inline:auto}footer{padding:0 2vw 14px;color:#596375;font-size:13px}a{color:#1956dc}main.single{grid-template-columns:1fr}main.single img{max-height:none}@media(max-width:850px){main{grid-template-columns:1fr}}
</style>
<header><h1>DevFlow · 页面核对</h1><select id="mode" aria-label="对照方式"><option value="light">浅色对照</option><option value="dark">深色对照</option><option value="mobile">桌面与手机</option><option value="app">产品原图</option></select></header>
<nav aria-label="模块"></nav><main></main>
<footer>本机 Chromium 浏览器截图 · ${build} · 点击截图查看原尺寸。设计稿使用固定样例，产品使用独立测试项目，角色、当前选中项、日期和待办计数会有差异。</footer>
<script>
const names=${JSON.stringify(modules)},mode=document.querySelector('#mode'),main=document.querySelector('main'),nav=document.querySelector('nav')
let current='board'
for(const [id,label] of Object.entries(names)){
  const b=document.createElement('button');b.textContent=label;b.id=id;b.onclick=()=>{current=id;draw()};nav.append(b)
}
function draw(){
  for(const b of nav.children)b.setAttribute('aria-pressed',String(b.id===current))
  const key=current,m=mode.value
  const shots=m==='mobile'?[['桌面端 · 1536 × 960','dark-'+key],['手机端 · 390 × 844','mobile-'+key]]:
    m==='app'?[['产品页面 · 1536 × 960',key]]:[['通用设计稿','design/'+key+'-'+m],['产品页面',m==='dark'?'dark-'+key:key]]
  main.classList.toggle('single',shots.length===1);main.replaceChildren()
  for(const [kind,path] of shots){
    const fig=document.createElement('figure'),cap=document.createElement('figcaption'),a=document.createElement('a'),img=document.createElement('img')
    cap.textContent=kind;img.alt=names[key]+' · '+kind;a.href=img.src=path+'.png';a.target='_blank';a.rel='noopener';a.append(img);fig.append(cap,a);main.append(fig)
  }
}
mode.onchange=draw;draw()
</script></html>`
await writeFile(resolve(output,'index.html'),html)
console.log('页面核对 · '+build+' · 8 个模块，40 张截图 · .runtime/qa/index.html')
