import { access, readFile, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { executionProfile } from '../../server/automation/contract.ts'
import { ApiError } from '../api.ts'
import type { Local } from '../adapter.ts'

const exec=promisify(execFile)
const command=z.array(z.string().min(1)).min(1).max(32)
const config=z.strictObject({
  profile:executionProfile, source:z.string(), root:z.string(), store:z.string(), client:z.string(),
  test:command, build:command.optional(), browserTest:command.optional(),
  previewPort:z.int().min(1024).max(65535).optional(),timeoutMs:z.int().min(1000).max(86400000).default(1800000),
})
// An administrator chooses a non-production repository and local toolchain out of band.
// The portal, a task description and model output must never supply these executables.
export async function orderSettings(env=process.env):Promise<Local>{
  if(process.platform==='win32')throw new ApiError(400,'LOCAL_CONFIG','此适配器需要支持进程组的执行环境')
  const file=env.DEVFLOW_AWF_CONFIG??''
  if(!isAbsolute(file))throw new ApiError(400,'LOCAL_CONFIG','请使用已批准的本机执行配置绝对路径')
  const c=config.parse(JSON.parse(await readFile(file,'utf8')))
  const paths=await Promise.all([c.source,c.root,c.store].map(async dir=>{
    if(!isAbsolute(dir)||!(await stat(dir)).isDirectory())throw Error('目录不可用')
    return realpath(dir)
  }))
  if(paths.some((p,i)=>paths.some((other,j)=>i!==j&&(p===other||p.startsWith(other+sep)))) ||
    (await realpath(file)).startsWith(paths[0]+sep))throw Error('源码、作业、产物须隔离')
  ;[c.source,c.root,c.store]=paths
  await access(c.root,constants.W_OK)
  await access(c.store,constants.W_OK)
  const clientEnv:Record<string,string>={LANG:'C.UTF-8'}
  for(const k of ['PATH','HOME','USER','TMPDIR','CODEX_HOME'])if(env[k])clientEnv[k]=env[k]!
  for(const program of [c.client,c.test[0],c.build?.[0],c.browserTest?.[0]])if(program){
    if(!isAbsolute(program))throw Error('请固定本地工具的绝对路径')
    await access(program,constants.X_OK)
  }
  if(c.profile.browser && !c.browserTest)throw Error('浏览器验证工具未配置')
  const probe={env:clientEnv,timeout:8000,maxBuffer:16384}
  const version=await exec(c.client,['--version'],probe)
  if(!/^codex-cli [0-9.]+/.test(version.stdout))throw Error('客户端不可用')
  const base=await exec('git',['-C',c.source,'rev-parse','--verify',c.profile.base+'^{commit}'],probe)
  if(base.stdout.trim()!==c.profile.base)throw Error('基线不可用')
  if(c.profile.steps.includes('review')&&!c.previewPort)throw Error('缺少预览端口')
  if(c.profile.steps.includes('integrate')){
    if(!c.build||!c.previewPort)throw Error('缺少构建或预览服务')
    const health=await fetch('http://127.0.0.1:'+c.previewPort+'/ready',{signal:AbortSignal.timeout(2000),redirect:'error'})
    if(health.status!==204)throw Error('预览服务未就绪')
  }
  return {adapter:fileURLToPath(new URL('./codex.mjs',import.meta.url)),root:c.root,profile:{...c.profile,metered:false},
    timeoutMs:c.timeoutMs,mode:'trusted',env:{...clientEnv,AWF_LOCAL:JSON.stringify({...c,version:version.stdout.trim()})}}
}
