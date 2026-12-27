import { orderSettings } from './awf/settings.ts'
import { settings } from './adapter.ts'
import { ApiError, config, safeError } from './api.ts'
import { connect } from './session.ts'
import { filters, loop } from './run.ts'

const controller = new AbortController()
process.once('SIGINT',()=>controller.abort())
process.once('SIGTERM',()=>controller.abort())
try {
  const args=process.argv.slice(2)
  if (args.length && (args.length!==1 || args[0]!=='--once')) throw new ApiError(400,'INVALID_INPUT','常驻运行不带参数，单次运行仅传 --once')
  const local = await (process.env.DEVFLOW_AWF_CONFIG?orderSettings():settings()).catch(error=>{
    if (error instanceof ApiError) throw error
    throw new ApiError(400,'LOCAL_CONFIG','请核对本地适配器和工作目录是否存在且可访问')
  })
  const actions = filters()
  const pollMs = Number(process.env.DEVFLOW_POLL_MS ?? 1000)
  if (!Number.isSafeInteger(pollMs) || pollMs < 100 || pollMs > 30000) throw new ApiError(400,'CONFIG','轮询间隔应为 100 至 30000 毫秒')
  const session = await connect(config(),controller.signal)
  try {
    await loop(session,local,{signal:controller.signal,once:args.length===1,actions,pollMs,
      emit:row=>console.log(JSON.stringify(row))})
  } finally { await session.close() }
} catch (error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
