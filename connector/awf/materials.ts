import {createHash} from 'node:crypto'
import {ApiError, type Config, type Json} from '../api.ts'

const textTypes=new Set(['text/plain','text/markdown','text/csv','text/html','application/json'])
const imageTypes=new Set(['image/jpeg','image/png','image/webp'])
const unavailable=()=>new ApiError(409,'MATERIAL_MISSING','本步的项目资料缺失、无权或无法解析，请核对资料后再交回')
// The session has validated the project URL. Rebuild the path from the project and a file ID.
// Never send a bearer token to an attachment-supplied host or follow redirects.
export async function readMaterials(config:Config,materials:Json,signal:AbortSignal){
  const prefix='/api/projects/'+config.project+'/attachments/'
  const result:Json[]=[]
  let bytes=0,images=0
  const seen=new Set<string>()
  for(const ref of materials.attachments){
    const id=ref.url?.startsWith(prefix) && ref.url.slice(prefix.length)
    if(!id||!/^[0-9a-f-]{36}$/.test(id)||ref.id&&id!==ref.id)throw unavailable()
    if(seen.has(id))continue
    if(seen.size>=64)throw unavailable()
    seen.add(id)
    try{
      const res=await fetch(config.url.replace(/\/+$/,'')+prefix+id,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(config.timeout??10000)]),
        headers:{authorization:'Bearer '+config.token}})
      const mime=res.headers.get('content-type')?.split(';')[0]??''
      const length=Number(res.headers.get('content-length')),isImage=imageTypes.has(mime)
      if(!res.ok||(!textTypes.has(mime)&&!isImage)||!Number.isSafeInteger(length)||length<1||
        (ref.size!=null && ref.size!==length)||length>(isImage?4000000:128000)||(bytes+=length)>8000000||isImage && ++images>8){
        await res.body?.cancel()
        throw unavailable()
      }
      const content=Buffer.from(await res.arrayBuffer())
      if(content.length!==length)throw unavailable()
      const sha256=createHash('sha256').update(content).digest('hex')
      const file={id,mime,sha256,size:length}
      if(isImage)result.push({...file,image:content.toString('base64')})
      else {
        const text=new TextDecoder('utf-8',{fatal:true}).decode(content)
        if(!text.trim()||text.includes('\0'))throw unavailable()
        if(mime==='application/json')JSON.parse(text)
        result.push({...file,text})
      }
    }catch{signal.throwIfAborted();throw unavailable()}
  }
  return result
}
