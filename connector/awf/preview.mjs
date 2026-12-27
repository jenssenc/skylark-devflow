// This independent server never executes a build. Serve only the sealed, local static candidate.
import {createServer} from 'node:http'
import {readFile,realpath,stat} from 'node:fs/promises'
import {resolve,extname,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json',
  '.ico':'image/x-icon','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'}
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
export function previewServer(store){
  return createServer(async(req,res)=>{
    const reject=()=>res.writeHead(404).end()
    try{
      if(req.headers.host!=='127.0.0.1:'+req.socket.localPort||req.method!=='GET')return reject()
      if(req.url==='/ready')return res.writeHead(204).end()
      const match=/^\/([0-9a-f]{32})\/(.*)$/.exec(req.url.split('?')[0])
      if(!match)return reject()
      const dir=resolve(store,'preview-'+match[1])
      const name=decodeURIComponent(match[2])||'index.html'
      if(name.split('/').some(part=>!part||part.startsWith('.')||part.includes('\\')))return reject()
      const meta=JSON.parse(await readFile(dir+'/manifest','utf8'))
      const path=resolve(dir,'site',name),type=types[extname(name)]
      if(!(Date.parse(meta.expiresAt)>Date.now())||!type||!Object.hasOwn(meta.files,name)||
        !path.startsWith(dir+sep+'site'+sep)||await realpath(path)!==path||(await stat(path)).size>16777216)return reject()
      const bytes=await readFile(path)
      if(hash(bytes)!==meta.files[name])return reject()
      res.writeHead(200,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
        'content-security-policy':"sandbox allow-scripts; default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'",
        'referrer-policy':'no-referrer','x-awf-code':meta.code,'x-awf-build':meta.build}).end(bytes)
    }catch{reject()}
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {store,previewPort}=JSON.parse(await readFile(process.env.DEVFLOW_AWF_CONFIG,'utf8'))
  if(!Number.isInteger(previewPort)||previewPort<1024)throw Error('请配置本机预览端口')
  previewServer(await realpath(store)).listen(previewPort,'127.0.0.1')
}
