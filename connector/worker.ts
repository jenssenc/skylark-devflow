import { settings } from './adapter.ts'
import { ApiError, safeError } from './api.ts'
import { connect } from './session.ts'
import { filters, loop } from './run.ts'

const controller = new AbortController()
process.once('SIGINT',()=>controller.abort())
process.once('SIGTERM',()=>controller.abort())
try {
  const local = await settings()
  const actions = filters()
  const pollMs = Number(process.env.DEVFLOW_POLL_MS ?? 1000)
  if (!Number.isSafeInteger(pollMs) || pollMs < 100 || pollMs > 30000) throw new ApiError(400,'CONFIG','轮询间隔应为 100 至 30000 毫秒')
  const session = await connect()
  try {
    await loop(session,local,{signal:controller.signal,once:process.argv.includes('--once'),actions,pollMs,
      emit:row=>console.log(JSON.stringify(row))})
  } finally { await session.close() }
} catch (error) {
  console.error(JSON.stringify(safeError(error)))
  process.exitCode=1
}
