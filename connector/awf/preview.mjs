// Serve only a sealed local candidate. A preview cannot execute its build command,
// proxy network requests or resolve paths from the operator's source repository.
import {createServer} from 'node:http'
import {readFile,realpath,lstat} from 'node:fs/promises'
import {resolve,extname,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {previewKey,readSite,readPreviewPage} from './artifacts.ts'
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json',
  '.ico':'image/x-icon','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif',
  '.webp':'image/webp','.avif':'image/avif','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm',
  '.webmanifest':'application/manifest+json','.mp3':'audio/mpeg','.wav':'audio/wav','.mp4':'video/mp4','.webm':'video/webm'}
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
export const buildId=(code,files)=>hash(JSON.stringify([code,files]))
async function checkedFile(path,limit){
  const info=await lstat(path)
  if(!info.isFile()||info.nlink!==1||info.size>limit||await realpath(path)!==path)throw Error()
  return readFile(path)
}
export async function verifyPreview(store,port,item,manifest){
  const key=previewKey(item.preview,port)
  const {index,expiresAt}=await readSite(store,key,{...item,manifest})
  await readPreviewPage(item.preview,item.code,item.build,index,expiresAt)
}
export function previewServer(store){
  const location=hash(store)
  return createServer(async(req,res)=>{
    const reject=()=>res.writeHead(404).end()
    try{
      if(req.headers.host!=='127.0.0.1:'+req.socket.localPort||!['GET','HEAD'].includes(req.method))return reject()
      if(req.url==='/ready')return res.writeHead(204,{'x-awf-store':location,'cache-control':'no-store'}).end()
      const match=/^\/([0-9a-f]{32})\/(.*)$/.exec(req.url.split('?')[0])
      if(!match)return reject()
      const dir=resolve(store,'preview-'+match[1])
      const name=decodeURIComponent(match[2])||'index.html'
      if(name.split('/').some(part=>!part||part.startsWith('.')||part.includes('\\')))return reject()
      const meta=JSON.parse((await checkedFile(dir+'/manifest',2*1024*1024)).toString('utf8'))
      const path=resolve(dir,'site',name),type=types[extname(name).toLowerCase()]
      if(!(Date.parse(meta.expiresAt)>Date.now())||!type||!Object.hasOwn(meta.files,name)||
        buildId(meta.code,meta.files)!==meta.build||!path.startsWith(dir+sep+'site'+sep))return reject()
      const bytes=await checkedFile(path,16777216)
      if(hash(bytes)!==meta.files[name]||!(Date.parse(meta.expiresAt)>Date.now()))return reject()
      const origin='http://127.0.0.1:'+req.socket.localPort+'/'+match[1]+'/'
      // Sandboxed module scripts have an opaque origin. Allow their local static
      // assets without granting same-origin storage or access to the Worker.
      res.writeHead(200,{'content-type':type,'content-length':bytes.length,'cache-control':'no-store','x-content-type-options':'nosniff',
        'content-security-policy':"sandbox allow-scripts; default-src "+origin+" data:; script-src "+origin+" 'unsafe-inline'; style-src "+origin+" 'unsafe-inline'; connect-src "+origin+"; form-action 'none'; base-uri 'none'; object-src 'none'",
        'access-control-allow-origin':'null','referrer-policy':'no-referrer','x-awf-code':meta.code,'x-awf-build':meta.build}).end(req.method==='HEAD'?undefined:bytes)
    }catch{reject()}
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const raw=await readFile(process.env.DEVFLOW_AWF_CONFIG,'utf8')
  if(process.argv[2]&&hash(raw)!==process.argv[2])throw Error('预览托管配置已变化，请核对服务版本')
  const {store,previewPort}=JSON.parse(raw)
  if(!Number.isInteger(previewPort)||previewPort<1024||previewPort>65535)throw Error('请配置本机预览端口')
  const server=previewServer(await realpath(store))
  server.on('error',()=>{console.error('本机预览服务无法启动，请核对端口和配置');process.exitCode=1})
  server.listen(previewPort,'127.0.0.1')
  const stop=()=>{server.close();server.closeAllConnections()}
  process.once('SIGTERM',stop);process.once('SIGINT',stop)
}
