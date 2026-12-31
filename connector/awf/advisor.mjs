import {readFileSync,fstatSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {z} from 'zod'
import {model} from './clients.mjs'
import {digest,unsafe} from './files.ts'
import {checkAdvisor} from './advisory.ts'
import {checkClient} from './preflight.ts'
import {checksumFile} from './delivery-program.ts'

export async function advise(raw,purpose,project,agentId,subject,root,excluded=[]){
  const cfg=await checkAdvisor(raw,purpose,project,agentId,[root,...excluded])
  const env={PATH:process.env.PATH,LANG:'C.UTF-8',CI:'1',HOME:join(root,'home'),TMPDIR:join(root,'tmp'),
    [cfg.provider==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR']:cfg.clientHome,
    DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'}
  for(const name of ['home','tmp','work'])await mkdir(join(root,name),{mode:0o700})
  const info=await checkClient(cfg.client,cfg.provider,env,root)
  if(info.controlled||Date.parse(cfg.expiresAt)<=Date.now()||await checksumFile(cfg.client,true)!==cfg.clientSha256)throw unsafe()
  const source=JSON.stringify(subject)
  if(Buffer.byteLength(source)>512000||/dfa_[\w-]{20,}|Bearer\s+[\w.-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(source))throw unsafe()
  const facts={}
  let answer
  try{
    answer=await model({...cfg,profile:{},advisoryEnv:env},root,{subject,context:{workflow:{step:purpose}}},()=>{},facts)
  }catch{
    // Relay only fixed, locally observed classifications. Never forward a
    // tool request, model prose or raw client diagnostics to the operator.
    throw Object.assign(unsafe(),{blockReason:facts.blockReason??'incomplete'})
  }
  if(facts.toolResults||Date.parse(cfg.expiresAt)<=Date.now())throw unsafe()
  return {answer,version:info.version,input:digest(source),result:digest(JSON.stringify(answer))}
}

async function main(){
  process.umask(0o077)
  const info=fstatSync(3)
  if(!info.isFile()||info.size>65536)throw unsafe()
  const cfg=JSON.parse(readFileSync(3,'utf8'))
  const chunks=[]
  let size=0
  for await(const chunk of process.stdin){if((size+=chunk.length)>600000)throw unsafe();chunks.push(chunk)}
  const {protocol,operationId,requestDigest,project,agentId,subject}=JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if(protocol!=='awf-product/1')throw unsafe()
  let answer
  try{({answer}=await advise(cfg,'product',project,agentId,subject,process.cwd()))}
  catch(error){
    if(!['interactive','startup','incomplete'].includes(error.blockReason))throw error
    process.stdout.write(JSON.stringify({protocol,operationId,requestDigest,blocked:error.blockReason})+'\n')
    return
  }
  process.stdout.write(JSON.stringify({protocol,operationId,requestDigest,...z.strictObject({evidence:z.string(),proposal:z.record(z.string(),z.unknown()).optional()}).parse(answer)})+'\n')
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(()=>{process.exitCode=1})
