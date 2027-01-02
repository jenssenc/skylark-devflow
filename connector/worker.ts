import { localConfiguration,orderSettings } from './awf/settings.ts'
import { settings } from './adapter.ts'
import { ApiError, config, safeError } from './api.ts'
import { connect } from './session.ts'
import { filters, loop, runOnce } from './run.ts'
import { runnerReplaced } from './runner.ts'

import {check,localCapacity,localStatus,probe} from './awf/diagnostics.ts'
import {handoff} from './awf/handoff.ts'
import {withoutPreview} from './awf/observations.ts'
import {manageService,serviceEnvironment} from './awf/service.ts'
import {deliver,followDelivery,type Mode} from './awf/delivery.ts'

const controller = new AbortController()
process.once('SIGINT',()=>controller.abort())
process.once('SIGTERM',()=>controller.abort())
const emit=(row:unknown)=>console.log(JSON.stringify(row))
const usage='常驻运行不带参数，单次运行仅传 --once。自主执行端可用 --help 查看本机管理命令'
async function main(args:string[]){
  const [mode,value,name]=args
  if(mode==='--help'){
    console.log([
      '云雀 Worker · 默认常驻，--once 单次领取。使用 DEVFLOW_AWF_CONFIG 显式选择本机自主执行配置。',
      'DEVFLOW_DISPATCH=1 常驻时只领取云雀推送的指定目标，需 awf/1 派工支持。省略或设为 0 沿用原取活方式。',
      '--check           仅检查本机配置、客户端、授权及可领取状态，不领取、不发送心跳',
      '--check-local     只检查本机配置与客户端，不连接平台',
      '--probe           仅在独立目录运行本机指定的 probe 命令',
      '--status          查看本端未决操作和原工作区，不连接平台',
      '--handoff [工作区] 只读核对此端当前作业或指定工作区的交接记录、证据及本地实物',
      '--export-draft <工作区> 将已归档且自测失败的代码包交给本机指定的私有交接目录',
      '--product <check|once|daemon> 使用独立产品端登记核对、单次或常驻办理低风险待办',
      '--capacity        只读查看整机及当前绑定项目的槽位、等待时长和原因，不连接平台',
      '--recover         核对原操作与费用、续交已封存结果或交回受限作业，仅确定未启动时可开工，不另领',
      '--evidence <集成运行号> 核对 DEVFLOW_AWF_EVIDENCE 登记的本机签名资料，不访问外部系统',
      '--relay-evidence <集成运行号> | daemon [集成运行号] 独立来源转发签名事实，自动发现须配置 discoverFrom',
      '--delivery <execute|query|read|retry|cancel|handover> <pr|build|deployment> <集成运行号>',
      '--delivery <watch|follow|unfollow> <集成运行号> 只读跟踪、登记接续或停止本机跟踪',
      '--rollout <inspect|execute|query|read|cancel> <merge|release|rollback> <集成运行号> [批准号]',
      '--rollout <check|once|daemon> 独立发布端只读发现、单次或常驻接续真人已批准的动作',
      '--service check|install|upgrade <私有配置文件绝对路径> 核对或登记执行、预览、产品、受托发布及签名回执服务',
      '--service start|stop|status|rollback|remove <服务名>',
    ].join('\n'))
    return
  }
  if(mode==='--service'&&args.length===3)return emit(await manageService(value,name))
  if(mode==='--product'&&args.length===2&&(value==='check'||value==='once'||value==='daemon')){
    const file=process.env.DEVFLOW_AWF_PRODUCT
    if(!file)throw new ApiError(400,'LOCAL_CONFIG','未启用独立产品端')
    const {product}=await import('./awf/product.ts')
    const options=config(),session=await connect(options,controller.signal)
    try{await product(session,options,file,value,controller.signal,emit)}finally{await session.close()}
    return
  }
  if(mode==='--export-draft'&&args.length===2){
    const {project,url}=config()
    const {exportDraft}=await import('./awf/drafts.ts')
    return emit(await exportDraft(process.env.DEVFLOW_AWF_CONFIG??'',project,url,value,process.env.DEVFLOW_AWF_TRANSFER??''))
  }
  if(mode==='--handoff'&&args.length<=2){
    const {project,url}=config()
    return emit(await handoff(process.env.DEVFLOW_AWF_CONFIG??'',project,url,value))
  }
  if(mode==='--relay-evidence'&&(args.length===2||args.length===3&&value==='daemon')){
    const {relayEvidence,followEvidence}=await import('./awf/relay.ts')
    if(value==='daemon')return await followEvidence(process.env,name,controller.signal,emit)
    return emit(await relayEvidence(process.env,value,controller.signal))
  }
  if(mode==='--rollout'&&(args.length===2||args.length===4||args.length===5)){
    const path=process.env.DEVFLOW_AWF_ROLLOUT
    if(!path)throw new ApiError(400,'LOCAL_CONFIG','未登记独立受托发布端')
    const {rollout,followRollouts}=await import('./awf/rollout.ts')
    const options=config(),session=await connect(options,controller.signal)
    try{
      if(args.length===2){
        if(value!=='check'&&value!=='once'&&value!=='daemon')throw new ApiError(400,'INVALID_INPUT','请核对发布端接续模式')
        return await followRollouts(session,options,path,value,controller.signal,emit)
      }
      return emit(await rollout(session,options,path,args.slice(1),controller.signal))
    }
    finally{await session.close()}
  }
  if(mode==='--delivery'&&(args.length===3||args.length===4)){
    const {DEVFLOW_AWF_CONFIG:file,DEVFLOW_AWF_DELIVERY:policy}=process.env
    if(!policy||!file)throw new ApiError(400,'LOCAL_CONFIG','本机未登记独立的交付配置和执行配置')
    const follow=args.length===3
    if(follow?!['watch','follow','unfollow'].includes(value):!['execute','query','read','retry','cancel','handover'].includes(value)||!['pr','build','deployment'].includes(name))
      throw new ApiError(400,'INVALID_INPUT','请核对交付动作和阶段')
    const options=config(),session=await connect(options,controller.signal)
    try{
      if(follow){
        const local={...await localConfiguration(file),file,delivery:policy,platform:options.url}
        return emit(await followDelivery(session,local,value as 'watch'|'follow'|'unfollow',name))
      }
      return emit(await deliver(session,file,policy,args[3],name,value as Mode,controller.signal,undefined,options.url))
    }
    finally{await session.close()}
  }
  if(mode==='--evidence'&&args.length===2){
    const {readEvidence}=await import('./awf/evidence.ts')
    const report=await readEvidence(process.env.DEVFLOW_AWF_CONFIG??'',process.env.DEVFLOW_AWF_EVIDENCE??'',value)
    return emit({...report,events:report.events.map(withoutPreview)})
  }
  const managed=mode==='--serve'&&(args.length===2||args.length===3&&/^[a-f0-9]{64}$/.test(name))
  const management=['--check','--check-local','--probe','--status','--capacity','--recover'].includes(mode)
  if(!managed&&args.length&&(args.length!==1||mode!=='--once'&&!management))throw new ApiError(400,'INVALID_INPUT',usage)
  const env=managed?await serviceEnvironment(value,name):process.env
  if(managed&&env.DEVFLOW_AWF_DAEMON_PIN){
    const pin=env.DEVFLOW_AWF_DAEMON_PIN
    if(env.DEVFLOW_AWF_RELAY){
      const {followEvidence}=await import('./awf/relay.ts')
      return await followEvidence(env,undefined,controller.signal,emit,pin)
    }
    const options=config(env),session=await connect(options,controller.signal)
    try{
      if(env.DEVFLOW_AWF_PRODUCT){
        const {product}=await import('./awf/product.ts')
        return await product(session,options,env.DEVFLOW_AWF_PRODUCT,'daemon',controller.signal,emit,pin)
      }
      if(env.DEVFLOW_AWF_ROLLOUT){
        const {followRollouts}=await import('./awf/rollout.ts')
        return await followRollouts(session,options,env.DEVFLOW_AWF_ROLLOUT,'daemon',controller.signal,emit,pin)
      }
      throw new ApiError(400,'SERVICE','独立端托管职责未确认')
    }finally{await session.close()}
  }
  if(management&&!env.DEVFLOW_AWF_CONFIG)throw new ApiError(400,'LOCAL_CONFIG','请指定本机 DEVFLOW_AWF_CONFIG')
  // Only the resident execution process opts in. Management commands and a
  // single scheduled pickup must keep their original acquisition semantics.
  const dispatch=management||mode==='--once'?'0':process.env.DEVFLOW_DISPATCH??'0'
  if(dispatch!=='0'&&dispatch!=='1')throw new ApiError(400,'CONFIG','DEVFLOW_DISPATCH 仅支持 0 或 1')
  if(mode==='--status')return emit(await localStatus(env.DEVFLOW_AWF_CONFIG!,env.DEVFLOW_PROJECT,config(env).url))
  if(mode==='--capacity'){
    const {project,url}=config(env)
    return emit(await localCapacity(env.DEVFLOW_AWF_CONFIG!,project,url))
  }
  // Both scheduled and resident workers can look up a pending receipt even
  // when local preflight is unavailable. The loop gates every new pickup.
  const deferred=mode==='--recover'||!management
  const local=await (env.DEVFLOW_AWF_CONFIG?orderSettings({...env,DEVFLOW_URL:config(env).url},deferred):settings(env)).catch(error=>{
    if (error instanceof ApiError)throw error
    throw new ApiError(400,'LOCAL_CONFIG','请核对本地适配器和工作目录是否存在且可访问')
  })
  const actions=local.awf?.settings.incident||local.awf?.settings.routine?['maintain']:filters(env)
  if(mode==='--check-local')return emit(await check(local.awf!,undefined,actions))
  if(mode==='--probe')return emit(await probe(local.awf!,controller.signal,actions))
  const pollMs=Number(env.DEVFLOW_POLL_MS??1000)
  if(!Number.isSafeInteger(pollMs)||pollMs<100||pollMs>30000)throw new ApiError(400,'CONFIG','轮询间隔应为 100 至 30000 毫秒')
  const session=await connect(config(env),controller.signal)
  try{
    if(mode==='--check')return emit(await check(local.awf!,session,actions))
    if(mode==='--recover')return emit(await runOnce(session,local,actions,controller.signal,undefined,true)??{resumed:false})
    try{await loop(session,local,{signal:controller.signal,once:mode==='--once',dispatch:dispatch==='1',actions,pollMs,emit})}
    catch(error){
      // launchd and systemd restart failed services. A superseded instance
      // must exit successfully or its successor will also be displaced.
      if(!managed||!runnerReplaced(error))throw error
      emit(safeError(error))
    }
  }finally{await session.close()}
}
try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
