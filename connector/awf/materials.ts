import {crc32} from 'node:zlib'
import {MATERIAL_LIMITS as limits,materialReceipt as receiptSchema} from '../../server/automation/contract.ts'
import {ApiError, type Config, type Json} from '../api.ts'
import {documentType,readDocument} from './documents.ts'
import {digest} from './files.ts'

const textTypes=new Set(['text/plain','text/markdown','text/csv','text/html','application/json'])
const imageTypes=new Set(['image/jpeg','image/png','image/webp'])
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const unavailable=(reason:string,position?:number)=>Object.assign(
  new ApiError(409,'MATERIAL_MISSING','本步项目资料'+reason+'，请按原单提示核对'),position?{materialPosition:position}:{})
const contentType=(value:unknown)=>typeof value==='string'?value.split(';')[0].trim().toLowerCase():''

// Keep identity, bytes and the actual extracted text together. Neither the
// document body nor image data belongs in a wait locator or receipt.
export function materialEvidence(files:Json[]){
  return files.map(({id,kind,bug,bugs,mime,size,sha256,imageIndex,format,textSha256})=>
    ({id,kind,bug,bugs,mime,size,sha256,imageIndex,format,textSha256}))
}
export function materialStamp(files?:Json[]){
  return files?.length?digest(JSON.stringify(materialEvidence(files))):undefined
}

export type MaterialReceipt=ReturnType<typeof receiptSchema.parse>

// Called only on a complete session read, never on adapter output or the
// local evidence file. Inline references may have a URL but no separate id.
export function materialReceipt(context:Json,files:Json[]):MaterialReceipt|undefined{
  const materials=context.workflow?.materials
  if(materials?.receiptVersion!==1)return
  const invalid=()=>unavailable('原件清单与本轮读取结果不一致')
  if(context.stale||!context.project?.id||!Array.isArray(materials.attachments))throw invalid()
  const parsed=receiptSchema.safeParse({contentId:context.contentId,
    files:files.map(({id,kind='attachment',sha256})=>({id,kind,sha256}))})
  if(!parsed.success)throw invalid()
  const remaining=new Set(materials.attachments.map((ref:Json)=>ref.url))
  const prefix='/api/projects/'+context.project.id+'/'
  for(const {id,kind} of parsed.data.files){
    if(!remaining.delete(prefix+(kind==='bugMedia'?'media/':'attachments/')+id))throw invalid()
  }
  if(remaining.size)throw invalid()
  return parsed.data
}

export function materialProgress(files:Json[],structured:boolean,recovered=false){
  const media=files.filter(file=>file.kind==='bugMedia')
  const progress=media.length?'已取得 '+files.length+' 份授权资料，其中 '+media.length+' 张缺陷复现图待客户端核对':
    '已读取 '+files.length+' 份授权资料'
  const ordered=[...media,...files.filter(file=>file.kind!=='bugMedia')]
  const label=(file:Json)=>(file.kind==='bugMedia'?'缺陷复现图 ':'')+file.id
  if(structured){
    const action=recovered?'复核本轮交付依据':media.length?'核对缺陷复现图并继续执行':'核对资料并继续执行'
    const hint=files.length<=3?ordered.map(label).join('、'):'共 '+files.length+' 份，完整清单见运行记录中的「本轮资料」'
    return {progress,next:action+'（'+hint+'）'}
  }
  // Older platforms have only free text. Truncate at a line boundary.
  const list=ordered.map(file=>label(file)+' '+file.sha256).join('\n')
  const summary='共 '+files.length+' 份，完整清单见本轮执行上下文'
  const next=list.length<=1950?list:list.slice(0,list.lastIndexOf('\n',1950-summary.length-1))+'\n'+summary
  return {progress,next}
}
function validImage(mime:string,bytes:Buffer){
  if(mime==='image/png')return bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&bytes.toString('latin1',12,16)==='IHDR'
  if(mime==='image/jpeg')return bytes.length>4&&bytes.readUInt16BE()===0xffd8&&bytes.readUInt16BE(bytes.length-2)===0xffd9
  return mime==='image/webp'&&bytes.length>=20&&bytes.toString('latin1',0,4)==='RIFF'&&bytes.toString('latin1',8,12)==='WEBP'
}

// A media upload can contain just a recognized header. Require a complete
// container with an actual image data segment before sending it to a decoder.
function hasImageData(mime:string,b:Buffer){
  if(mime==='image/png'){
    if(b.readUInt32BE(8)!==13||!b.readUInt32BE(16)||!b.readUInt32BE(20))return false
    let data=false
    for(let start=8;start+12<=b.length;){
      const length=b.readUInt32BE(start),type=b.toString('latin1',start+4,start+8),end=start+8+length
      if(end+4>b.length||crc32(b.subarray(start+4,end))!==b.readUInt32BE(end))return false
      if(type==='IDAT'&&length)data=true
      if(type==='IEND')return length===0&&data&&end+4===b.length
      start=end+4
    }
    return false
  }
  if(mime==='image/jpeg'){
    let frame=false
    for(let start=2;start+4<b.length-2;){
      if(b[start++]!==0xff)return false
      while(b[start]===0xff)start++
      if(start+3>b.length-2)return false
      const marker=b[start++],length=b.readUInt16BE(start)
      if(length<2||start+length>=b.length-2)return false
      if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
        if(length<8||!b.readUInt16BE(start+3)||!b.readUInt16BE(start+5))return false
        frame=true
      }
      if(marker===0xda)return frame&&length>=8
      start+=length
    }
    return false
  }
  if(b.readUInt32LE(4)!==b.length-8)return false
  // An animation frame wraps optional alpha data and a real VP8 bitstream.
  // The frame header and ALPH chunk alone are not reproduction evidence.
  function webpFrame(start:number,end:number,container:boolean):boolean{
    let data=false
    while(start<end){
      if(start+8>end)return false
      const type=b.toString('latin1',start,start+4),size=b.readUInt32LE(start+4),payload=start+8
      start=payload+size+(size%2)
      if(start>end)return false
      if(type==='VP8 '){
        if(size<=10||b.readUIntBE(payload+3,3)!==0x9d012a||!(b.readUInt16LE(payload+6)&0x3fff)||!(b.readUInt16LE(payload+8)&0x3fff))return false
        data=true
      }else if(type==='VP8L'){
        if(size<=5||b[payload]!==0x2f)return false
        data=true
      }else if(type==='ANMF'){
        if(!container||size<=24||!webpFrame(payload+16,payload+size,false))return false
        data=true
      }
    }
    return data
  }
  return webpFrame(12,b.length,true)
}

// Only a fresh execution context may supply references. Bytes always come
// from this session, never from the manifest, a discussion or a previous run.
export function materialInputs(context:Json,run:Json,readers?:readonly string[]){
  const flow=context.workflow,materials=flow?.materials
  if(!materials)return
  if(materials.scopeRevision!=null&&materials.scopeRevision!==context.requirement?.scopeRevision)
    throw unavailable('清单与本轮需求范围版本不一致')
  const {attachments}=materials
  if(Object.hasOwn(materials,'files'))throw unavailable('清单只能包含资料引用')
  if(attachments==null)return
  if(!Array.isArray(attachments))throw unavailable('清单无法解析')
  const repair=run.kind==='bug'&&run.action===flow.step&&(flow.step==='fix'||flow.step==='verify')
  const review=run.kind==='requirement'&&run.action==='verify'&&flow.step==='review'
  const bugs=new Set<string>(review&&Array.isArray(context.bugs)?context.bugs.map((b:Json)=>b.id):[])
  for(const [index,ref] of attachments.entries()){
    if(!ref||typeof ref!=='object'||Array.isArray(ref)||ref.kind!=null&&!['attachment','bugMedia'].includes(ref.kind))
      throw unavailable('清单包含无法识别的来源',index+1)
    if(ref.kind!=='bugMedia'){
      const format=documentType(contentType(ref.mime))
      if(readers&&format&&!readers.includes(format))throw unavailable('缺少 '+format.toUpperCase()+' 正文读取工具',index+1)
      continue
    }
    if(!repair&&!review||ref.bug!==undefined&&(repair?ref.bug!==run.workId:!bugs.has(ref.bug)))
      throw unavailable('中的缺陷媒体不属于本轮修复、复测或整单回归范围',index+1)
  }
  return attachments.length?materials:undefined
}

// The session has validated the platform. Select a fixed local route by source
// kind and append a validated UUID. Never fetch a URL supplied as material.
export async function readMaterials(config:Config,materials:Json,signal:AbortSignal){
  if(!Array.isArray(materials.attachments))throw unavailable('清单无法解析')
  const base=config.url.replace(/\/+$/,'')+'/api/projects/'+config.project+'/'
  const files=new Map<string,Json>()
  let bytes=0,images=0,textBytes=0
  for(const [index,ref] of materials.attachments.entries()){
    signal.throwIfAborted()
    const media=ref?.kind==='bugMedia',route=media?'media/':'attachments/'
    const source=media&&typeof ref.bug==='string'&&/^[\w-]{1,64}$/.test(ref.bug)?ref.bug+' ':''
    // Position refers to the original manifest, before duplicate references
    // are collapsed. A total limit is a property of the whole set.
    const fail=(reason:string,batch=false)=>unavailable('第 '+(index+1)+' 项 '+source+(media?'缺陷复现媒体':'附件')+reason,
      batch?undefined:index+1)
    const prefix='/api/projects/'+config.project+'/'+route
    const id=typeof ref?.url==='string'&&ref.url.startsWith(prefix)&&ref.url.slice(prefix.length)
    if(!id||!uuid.test(id)||(media||ref.id!=null)&&ref.id!==id)throw fail('路径、项目或编号不符')
    const expected=contentType(ref.mime)
    if(media){
      if(expected.startsWith('video/'))throw fail('为视频，当前需要可核对的复现图片')
      if(!imageTypes.has(expected)||ref.mime!==expected)throw fail('仅支持 PNG、JPEG 和 WebP 图片')
      if(!Number.isSafeInteger(ref.size)||ref.size<1)throw fail('缺少有效的字节长度')
      if(ref.size>limits.imageBytes)throw fail('超过单图 '+limits.imageBytes+' 字节上限')
    }
    const match=(type:string,length:number)=>(ref.size==null||ref.size===length)&&(!ref.mime||expected===type)
    const key=route+id,prior=files.get(key)
    if(prior){
      if(!match(prior.mime,prior.size)||ref.sha256!=null&&ref.sha256!==prior.sha256)throw fail('重复引用的版本不一致')
      if(media&&ref.bug&&ref.bug!==prior.bug){
        prior.bugs=[...new Set([...(prior.bugs??(prior.bug?[prior.bug]:[])),ref.bug])]
      }
      continue
    }
    if(files.size>=limits.files)throw fail('超出单次 '+limits.files+' 份资料上限',true)
    if(media&&(images>=limits.images||bytes+ref.size>limits.totalBytes))throw fail('超出 '+limits.images+' 张图片或资料合计 '+limits.totalBytes+' 字节上限',true)
    try{
      const res=await fetch(base+key,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(config.timeout??10000)]),
        headers:{authorization:'Bearer '+config.token,'accept-encoding':'identity'}})
      const mime=contentType(res.headers.get('content-type')),isImage=imageTypes.has(mime)
      const document=!media&&documentType(mime)
      const size=res.headers.get('content-length')??'',length=Number(size)
      const issue=res.status!==200||res.headers.has('content-range')||res.headers.has('content-encoding')&&res.headers.get('content-encoding')!=='identity'?'无法按当前权限完整读取':
        !isImage&&!document&&(media||!textTypes.has(mime))?'格式不支持':
        !/^\d+$/.test(size)||!Number.isSafeInteger(length)||length<1||!match(mime,length)?'类型、长度或版本不匹配':
        length>(isImage?limits.imageBytes:document?limits.totalBytes:limits.textBytes)?'大小超过读取上限':''
      if(issue){await res.body?.cancel();throw fail(issue)}
      if(bytes+length>limits.totalBytes||isImage&&images>=limits.images){
        await res.body?.cancel();throw fail('大小或图片数量超过读取上限',true)
      }
      const reader=res.body?.getReader()
      if(!reader)throw fail('内容缺失')
      const content=Buffer.alloc(length)
      let offset=0
      for(;;){
        const {done,value}=await reader.read()
        if(done)break
        if(offset+value.length>length){await reader.cancel();throw fail('内容与长度不符')}
        content.set(value,offset);offset+=value.length
      }
      if(offset!==length)throw fail('未能完整读取')
      const sha256=digest(content)
      if(ref.sha256!=null&&ref.sha256!==sha256)throw fail('摘要与原资料不一致')
      const file={id,mime,sha256,size:length,...(media&&{kind:'bugMedia',...(ref.bug&&{bug:ref.bug})})}
      if(isImage){
        if(!validImage(mime,content)||!hasImageData(mime,content))throw fail('图片签名或内容无效')
        files.set(key,{...file,imageIndex:images+1,image:content.toString('base64')})
        images++
      }else if(document){
        const parsed=await readDocument(mime,content,signal).catch(()=>{throw fail('的 '+document+' 正文提取失败，请核对本机读取工具、加密、扫描页或正文大小')})
        files.set(key,{...file,...parsed})
      }else{
        const text=new TextDecoder('utf-8',{fatal:true}).decode(content)
        if(!text.trim()||text.includes('\0'))throw fail('正文无法解析')
        if(mime==='application/json')JSON.parse(text)
        files.set(key,{...file,text})
      }
      if(!isImage&&(textBytes+=Buffer.byteLength(files.get(key)!.text))>limits.totalTextBytes)throw fail('正文合计超出单轮 '+limits.totalTextBytes+' 字节上限',true)
      bytes+=length
    }catch(err){signal.throwIfAborted();if(err instanceof ApiError)throw err;throw fail('无法读取或解析')}
  }
  return [...files.values()]
}
