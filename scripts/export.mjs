import React from 'react'
import * as icons from 'lucide-react'
import {renderToStaticMarkup} from 'react-dom/server'
import {readFileSync as read,writeFileSync as write,mkdirSync,readdirSync,copyFileSync} from 'node:fs'
import {Script} from 'node:vm'
const album = 'docs/UXD-前端设计与工作体验/设计稿/', source=album+'设计源文件/'
const readText=file=>read(source+file,'utf8');
const brands=Object.fromEntries(readdirSync('public/brand').map(file=>[file,'data:image/svg+xml;base64,'+read('public/brand/'+file).toString('base64')]))
const design='DevFlow-交互设计稿.html',review='DevFlow-设计总览.html'
function bundle(name){
 let text=readText(name).replaceAll('<link rel="icon" href="mark">','').replaceAll('../../../../public/brand/zelo-icon-white.svg',brands['zelo-icon-white.svg'])
 text=text.replaceAll('<link rel="stylesheet" href="资源/zelo-ui.css">',()=>'<style>'+readText('资源/zelo-ui.css')+'</style>')
 .replaceAll('<link rel="stylesheet" href="页面规范.css">',()=>'<style>'+readText('页面规范.css')+'</style>')
 .replaceAll("brand+'profile.svg'","assets['profile.svg']").replaceAll("brand+'zelo-icon-white.svg'","assets['zelo-icon-white.svg']")
 .replaceAll("brand+'assistant-'+portraits[i]+'.svg'","assets['assistant-'+portraits[i]+'.svg']")
 .replace("const brand='../../../../public/brand/';",()=> 'const assets='+JSON.stringify(brands)+';')
 for(const file of ['资源/zelo-ui.js','画面目录.js','场景数据.js']){
   const content=readText(file);new Script(content,{filename:file});
   text=text.replaceAll('<script src="'+file+'"></script>',()=>'<script>'+content.replaceAll('</script','<'+String.fromCharCode(92)+'/script')+'</script>')
 }
 for(const js of text.matchAll(/<script>([^]*?)<[/]script>/g))new Script(js[1],{filename:name});
 return text
}
const html=bundle('DevFlow-页面源码.html');write(album+design,html);
const sourceShell=bundle('DevFlow-画册源码.html');
const glyphs=Object.fromEntries([...sourceShell.matchAll(/data-ic="(.*?)"/g)].map(([,name])=>[name,renderToStaticMarkup(React.createElement(icons[name],{size:16,strokeWidth:1.75,'aria-hidden':true}))]));
write(source+'资源/画册图标.js','window.albumIcons='+JSON.stringify(glyphs));
const shell=sourceShell.replace('/*ICONS*/{}',()=>JSON.stringify(glyphs));write(album+review,shell)
mkdirSync('public/design',{recursive:true});copyFileSync(album+design,'public/design/page.html')
write('public/design/index.html',shell.replaceAll(design,'page.html'))
write('index.html',shell.replaceAll(design,'design/page.html'))
console.log('HTML 设计稿与总览已导出')
