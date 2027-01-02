import {fail,type Context} from '../core.ts'
import type {Connection} from '../db.ts'
import {extractInlineAttachmentUrls,parseLocalAttachmentUrl} from '../attachments.ts'
import {agentCommands,MATERIAL_LIMITS as limits} from './contract.ts'
import type {Row} from './queue.ts'

const documentFormats=new Map([
  ['application/pdf','pdf'],['application/msword','doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation','pptx'],
])
export const documentFormat=(mime?:string)=>documentFormats.get(mime?.split(';')[0].trim().toLowerCase()??'')

// A receipt is mandatory on new leases with original files. Only a clean,
// unmetered first read can wait for a file replacement without a handback.
export function canWaitForMaterials(run:Row){
  return run.state==='运行中'&&!!run._materialBasis&&run._materialBasis===run._inputId&&run.automatic&&!!run.orderId&&!!run.worker&&
    !run._materialReceipt&&!run.command&&!run._retryDraft&&!run._resumeWait&&!run.metered&&!run.settledAt&&
    run.maxCost==null&&run.cost==null&&!run.progress&&!run.activeMs&&!run.firstProgressAt&&!run.milestones?.length
}

export const unreadAttachment='等待更换不可读的需求材料'
export const unreadMedia='等待更换不可读的缺陷复现材料'
export const awaitingReplacement=(reason:string)=>reason===unreadAttachment||reason===unreadMedia

export function orderFiles(saved:Row){
  return [...saved.attachments??[],...saved.prototypes??[]].map(a=>a.url as string)
    .concat(extractInlineAttachmentUrls(saved.desc),extractInlineAttachmentUrls(saved.prototypeBody))
}

// Inspect just the stored references. Unsaved uploads must belong to the
// submitter. Never open arbitrary links or invoke document tools in the API.
export async function materialReadiness(conn:Connection,ctx:Context,id?:string,uploads:string[]=[]){
  const saved=id&&ctx.data.requirements.find(r=>r.id===id)
  if(id&&!saved)return
  const urls=[...new Set(saved?orderFiles(saved):uploads)]
  if(!urls.length)return
  const ids=urls.map(url=>parseLocalAttachmentUrl(url)).map(ref=>ref?.projectId===ctx.projectId?ref.attachmentId:undefined)
  const {rows}=await conn.query<{id:string,name:string,mime:string,size:number,stored:number,bom:boolean}>(
    // TextDecoder strips one leading UTF-8 BOM. Avoid rejecting a valid batch
    // exactly at the decoded byte limit without fetching the bodies here.
    "SELECT id,name,mime,size,octet_length(bytes) AS stored,substring(bytes,1,3)=decode('efbbbf','hex') AS bom "+
    'FROM df_attachment WHERE project_id=$1 AND id=ANY($2::uuid[]) AND ($3 OR principal_id=$4)',
    [ctx.projectId,ids.filter(Boolean),!!saved,ctx.actor.id])
  const lookup=new Map(rows.map(row=>[row.id,row]))
  const warnings:string[]=[],documents:string[]=[]
  let bytes=0,images=0,textBytes=0
  for(const [i,key] of ids.entries()){
    if(!key){warnings.push('第 '+(i+1)+' 项为外部链接，需上传项目文件');continue}
    const file=lookup.get(key)
    if(!file||!file.stored||file.stored!==Number(file.size)){warnings.push('第 '+(i+1)+' 项不可用，请重新上传');continue}
    const mime=file.mime.split(';')[0].trim().toLowerCase()
    bytes+=file.stored
    if(['image/jpeg','image/png','image/webp'].includes(mime)){
      images++
      if(file.stored>limits.imageBytes)warnings.push(file.name+' 超过单图 4 MB')
    }else if(['text/plain','text/markdown','text/csv','text/html','application/json'].includes(mime)){
      textBytes+=file.stored-(file.bom?3:0)
      if(file.stored>limits.textBytes)warnings.push(file.name+' 超过文本读取上限')
    }else if(documentFormat(mime))documents.push(documentFormat(mime)!)
    else warnings.push(file.name+' 需要转为受支持的文档、文本或图片')
  }
  if(urls.length>limits.files)warnings.push('材料超过 '+limits.files+' 份')
  if(images>limits.images)warnings.push('图片超过 '+limits.images+' 张')
  if(bytes>limits.totalBytes)warnings.push('材料合计超过 8 MB')
  if(textBytes>limits.totalTextBytes)warnings.push('文本附件正文合计超过 1.5 MB，请精简或移除重复材料')
  return {count:urls.length,warnings,documents:[...new Set(documents)]}
}

// Under the project write lock, after replay lookup and before the progress
// transition. Nothing survives if the progress or cost checks then fail.
export async function recordMaterialReceipt(conn:Connection,ctx:Context,payload:unknown){
  const parsed=agentCommands['automation.progress'].safeParse(payload)
  if(!parsed.success||!parsed.data.materialReceipt)fail(400,'请核对本轮资料清单和文件摘要','INVALID_INPUT')
  const {id,revision,lease,materialReceipt:receipt}=parsed.data
  const run=ctx.data.runs.find(r=>r.id===id&&r.agentId===ctx.actor.id)
  if(!run?.orderId)fail(403,'请核对本轮资料读取权限','FORBIDDEN')
  const {context}=ctx.dispatch('automation.context',{id,lease,workId:run.workId})
  if(run.revision!==revision||run._inputId!==receipt.contentId||context.contentId!==receipt.contentId)
    fail(409,'执行依据已变化，请重新核对本轮资料','STALE_CONTEXT')
  // Match the complete authorized set before querying storage. Neither a file
  // ID from a different task nor a client-supplied path may widen this scope.
  const expected=new Set<string>()
  for(const ref of context.workflow?.materials?.attachments??[]){
    const media=ref.kind==='bugMedia'
    const key=media?ref.id:parseLocalAttachmentUrl(ref.url)?.attachmentId
    const path='/api/projects/'+ctx.projectId+(media?'/media/':'/attachments/')+key
    if(!key||ref.url!==path||ref.id!=null&&ref.id!==key)fail(409,'原资料引用已变化，请重新核对','STALE_CONTEXT')
    expected.add((media?'bugMedia':'attachment')+':'+key)
  }
  const {files}=receipt
  if(files.length!==expected.size||files.some(f=>!expected.delete(f.kind+':'+f.id)))
    fail(409,'请按本轮授权范围去重并报齐全部资料','MATERIAL_MISSING')
  const {rows}=await conn.query<{kind:string,id:string,sha256:string}>(
    `SELECT 'attachment' AS kind,id,sha256 FROM df_attachment WHERE project_id=$1 AND id=ANY($2::uuid[])
     UNION ALL SELECT 'bugMedia',id,sha256 FROM df_media WHERE project_id=$1 AND id=ANY($3::uuid[])`,
    [ctx.projectId,files.filter(f=>f.kind==='attachment').map(f=>f.id),files.filter(f=>f.kind==='bugMedia').map(f=>f.id)])
  const hashes=new Map(rows.map(row=>[row.kind+':'+row.id,row.sha256]))
  if(files.some(f=>hashes.get(f.kind+':'+f.id)!==f.sha256))fail(409,'资料已缺失或摘要不符，请重新读取','MATERIAL_MISSING')
  if(run._materialReceipt&&run._materialReceipt.contentId!==receipt.contentId)fail(409,'本轮已登记其他版本的资料','STALE_CONTEXT')
  run._materialReceipt??={...receipt,at:ctx.now,scopeRevision:context.requirement?.scopeRevision}
}
