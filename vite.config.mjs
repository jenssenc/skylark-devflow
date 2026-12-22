import {defineConfig} from 'vite'
import ui from './ui.config.mjs'
const local={host:'127.0.0.1',strictPort:true,port:Number(process.env.DEVFLOW_WEB_PORT??5196),proxy:{'/api':{target:'http://127.0.0.1:'+(process.env.DEVFLOW_API_PORT??5197),changeOrigin:false}}}
export default defineConfig({
  optimizeDeps:{entries:["index.html"]},plugins:ui.plugins,resolve:ui.resolve,
  build:{outDir:'dist/client',rollupOptions:{output:{manualChunks(id){
    if(id.includes('/node_modules/framer-motion/')||id.includes('/node_modules/motion-'))return 'motion'
    if(id.includes('/node_modules/@radix-ui/'))return 'radix'
    if(id.includes('node_modules/react-dom/'))return 'react-dom'
    if(id.includes('/node_modules/markdown')||id.includes('/node_modules/react-markdown'))return 'markdown'
  }}}},
  server:{...local,fs:{deny:['.env','.env.*','**/.devflow/**','**/.git/**','**/*.{crt,pem,key}']}},preview:local
})
