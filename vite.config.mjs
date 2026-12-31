import {defineConfig} from 'vite'
import ui from './ui.config.mjs'
import {existsSync, readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

// 开发地址和静态构建在本地存在 UXD 设计稿时优先复用同源样式，纯代码检出时回退到 src 内置样式。
const designRoot = new URL('./docs/UXD-前端设计与工作体验/设计稿/', import.meta.url)
const designCss = (name, fallback) => {
  const candidate = new URL('设计源文件/' + name, designRoot)
  return fileURLToPath(existsSync(candidate) ? candidate : new URL(fallback, import.meta.url))
}
const designFiles = new Map([['index.html', 'DevFlow-设计总览.html'], ['page.html', 'DevFlow-交互设计稿.html']])
function designFile(name) {
  const target = new URL(designFiles.get(name), designRoot)
  if (!existsSync(target)) return null
  const content = readFileSync(target, 'utf8')
  return name === 'index.html' ? content.replaceAll('DevFlow-交互设计稿.html', 'page.html') : content
}
const designPreview = {
  name: 'devflow-design-preview',
  configureServer(server) {
    server.middlewares.use('/design', (req, res, next) => {
      const path = req.url.split('?')[0]
      if (/^\/pm\/(index|page)\.html$/.test(path)) {
        res.writeHead(302, {Location: '/design/' + path.slice(4)}).end()
        return
      }
      const file = path === '/' ? 'index.html' : path.slice(1)
      if (!designFiles.has(file)) return next()
      const content = designFile(file)
      if (content === null) return next()
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'}).end(content)
    })
  },
  generateBundle() {
    for (const file of designFiles.keys()) {
      const content = designFile(file)
      if (content !== null) this.emitFile({type:'asset', fileName:'design/'+file, source:content})
    }
  }
}
const local={host:'127.0.0.1',strictPort:true,port:Number(process.env.DEVFLOW_WEB_PORT??5196),proxy:{'/api':{target:'http://127.0.0.1:'+(process.env.DEVFLOW_API_PORT??5197),changeOrigin:false}}}
// In the product, Arc controls must honor the browser override as well as the OS.
const motionPreference={
  name:'devflow-arc-motion',enforce:'pre',
  transform(code,id){
    if(!id.includes('/ui-arc/')||!id.endsWith('.tsx')||!code.includes('useReducedMotion'))return
    return 'import {usePrefersReducedMotion as useReducedMotion} from "@admin/lib/usePrefersReducedMotion";\n'+code.replace(', useReducedMotion','')
  }
}
const rawBase=(process.env.DEVFLOW_BASE_PATH??'').trim().replace(/\/+$/,'')
const base=rawBase&&rawBase!=='/'?(rawBase.startsWith('/')?rawBase:'/'+rawBase)+'/':'/'
export default defineConfig({
  base,
  optimizeDeps:{entries:["index.html"]},plugins:[designPreview,motionPreference,...ui.plugins],
  resolve:{...ui.resolve,alias:{
    ...ui.resolve.alias,
    '@design-page.css':designCss('页面规范.css','./src/styles/page-spec.css'),
    '@design-gantt.css':designCss('需求甘特表.css','./src/styles/gantt.css'),
    '@design-wh.css':designCss('工时.css','./src/styles/wh.css'),
    '@design-wh-planning.css':designCss('工时排期.css','./src/styles/wh-planning.css'),
    '@knowledge-layout.css':designCss('项目知识.css','./src/extra/knowledge/layout.css'),
  }},
  build:{outDir:'dist/client',rollupOptions:{output:{manualChunks(id){
    if(id.includes('/node_modules/framer-motion/')||id.includes('/node_modules/motion-'))return 'motion'
    if(id.includes('/node_modules/@radix-ui/'))return 'radix'
    if(id.includes('node_modules/react-dom/'))return 'react-dom'
  }}}},
  server:{...local,fs:{deny:['.env','.env.*','**/.devflow/**','**/.git/**','**/*.{crt,pem,key}']}},preview:local
})
