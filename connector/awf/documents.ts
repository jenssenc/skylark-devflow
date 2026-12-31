import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {digest} from './files.ts'

const formats=new Map([
  ['application/pdf','pdf'],['application/msword','doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation','pptx'],
])
export const documentType=(mime:string)=>formats.get(mime)
const darwin=process.platform==='darwin'
const pdfKit=[
  'ObjC.import("PDFKit")',
  'const file=$.PDFDocument.alloc.initWithData($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile)',
  'if(!file.pageCount||file.isEncrypted||!file.allowsCopying||file.pageCount>256)throw Error()',
  'const pages=[]',
  'for(let i=0;i<file.pageCount;i++){const value=ObjC.unwrap(file.pageAtIndex(i).string);if(!value||!value.trim())throw Error();pages.push(value)}',
  'pages.join("\\n\\n")',
].join('\n')
const office=fileURLToPath(new URL('./ooxml.py',import.meta.url))
const bad=()=>new Error('资料无法取得完整正文')
function read(program:string,args:string[],bytes:Buffer,signal:AbortSignal){
  return new Promise<string>((resolve,reject)=>{
    signal.throwIfAborted()
    const child=execFile(program,args,{shell:false,signal,cwd:'/',timeout:10000,killSignal:'SIGKILL',
      env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:'/var/empty'},encoding:'buffer',maxBuffer:128000},(err,out)=>{
      if(err)return reject(bad())
      try{resolve(new TextDecoder('utf-8',{fatal:true}).decode(out))}catch{reject(bad())}
    })
    child.stdin?.on('error',()=>{}).end(bytes)
  })
}
export async function documentReaders(signal=new AbortController().signal){
  const empty=Buffer.alloc(0)
  const checked=await Promise.allSettled([
    darwin?read('/usr/bin/osascript',['-l','JavaScript','-e','ObjC.import("PDFKit"); if(!$.PDFDocument)throw Error()'],empty,signal):
      read('/usr/bin/pdftotext',['-v'],empty,signal),
    darwin?read('/usr/bin/textutil',['-help'],empty,signal):read('/usr/bin/antiword',['-h'],empty,signal),
    read('/usr/bin/python3',['-I','-S','-X','utf8',office,'check'],empty,signal).then(value=>{if(value.trim()!=='ooxml/1')throw bad()}),
  ])
  signal.throwIfAborted()
  const groups=[['pdf'],['doc'],['docx','xlsx','pptx']]
  return {available:groups.flatMap((group,index)=>checked[index].status==='fulfilled'?group:[]),
    unavailable:groups.flatMap((group,index)=>checked[index].status==='rejected'?group:[])}
}
export async function readDocument(mime:string,bytes:Buffer,signal:AbortSignal){
  const format=documentType(mime)
  if(!format||!bytes.length||bytes.length>8000000)throw bad()
  let text:string
  if(format==='pdf'){
    if(bytes.toString('ascii',0,5)!=='%PDF-'||!bytes.subarray(-1024).includes('%%EOF'))throw bad()
    text=darwin?await read('/usr/bin/osascript',['-l','JavaScript','-e',pdfKit],bytes,signal):
      await read('/usr/bin/pdftotext',['-enc','UTF-8','-','-'],bytes,signal)
    const pages=text.replace(/\f\s*$/,'').split('\f')
    if(pages.length>256||pages.some(page=>!page.trim()))throw bad()
    text=pages.join('\n\n')
  }else if(format==='doc'){
    if(bytes.readBigUInt64BE()!==0xd0cf11e0a1b11ae1n)throw bad()
    text=darwin?await read('/usr/bin/textutil',['-convert','txt','-format','doc','-encoding','UTF-8','-stdin','-stdout','-noload'],bytes,signal):
      await read('/usr/bin/antiword',['-m','UTF-8.txt','-'],bytes,signal)
  }else{
    if(bytes.readUInt32LE()!==0x04034b50)throw bad()
    text=await read('/usr/bin/python3',['-I','-S','-X','utf8',office,format],bytes,signal)
  }
  text=text.trim()
  if(!text||/[\0\ufffd]/.test(text)||Buffer.byteLength(text)>128000)throw bad()
  return {text,format,textSha256:digest(text)}
}
