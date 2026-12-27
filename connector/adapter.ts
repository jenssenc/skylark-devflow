import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { isAbsolute, join } from 'node:path'
import { mkdir, stat, realpath } from 'node:fs/promises'
import { z } from 'zod'
import { agentCommands, commands, note, type executionProfile } from '../server/automation/contract.ts'
import { ApiError, type Json } from './api.ts'

export type Local = {
  adapter: string, root: string, timeoutMs: number, profile?:z.infer<typeof executionProfile>,
  mode?: 'sandbox' | 'trusted', repo?: string, memoryMb?: number,
  env?: Record<string, string>, stderr?: 'ignore' | 'inherit',
}
export async function settings(env = process.env): Promise<Local> {
  const adapter = env.DEVFLOW_ADAPTER ?? ''
  const root = env.DEVFLOW_WORK_ROOT ?? ''
  const timeoutMs = Number(env.DEVFLOW_TIMEOUT_MS ?? 3600000)
  const mode = (env.DEVFLOW_ADAPTER_MODE ?? 'sandbox') as 'sandbox' | 'trusted'
  const stderr = (env.DEVFLOW_ADAPTER_STDERR ?? 'ignore') as 'ignore' | 'inherit'
  const defaultMemory = mode === 'trusted' ? 2048 : 256
  const memoryMb = Number(env.DEVFLOW_ADAPTER_MEMORY_MB ?? defaultMemory)
  const repoRaw = env.DEVFLOW_ADAPTER_REPO ?? ''
  if (!isAbsolute(adapter) || !isAbsolute(root) || !adapter.endsWith('.mjs') || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 86400000 || !['sandbox','trusted'].includes(mode) || !['ignore','inherit'].includes(stderr) ||
      !Number.isSafeInteger(memoryMb) || memoryMb < 256 || memoryMb > 8192 ||
      !(await stat(adapter)).isFile() || !(await stat(root)).isDirectory()) {
    throw new ApiError(400,'LOCAL_CONFIG','请提供本机可信 .mjs 适配器、独立工作目录及有效超时与运行配置')
  }
  let repo: string | undefined
  if (repoRaw) {
    if (!isAbsolute(repoRaw) || !(await stat(repoRaw)).isDirectory()) {
      throw new ApiError(400,'LOCAL_CONFIG','DEVFLOW_ADAPTER_REPO 须为已存在的本机绝对目录路径')
    }
    repo = await realpath(repoRaw)
  }
  const forwarded: Record<string, string> = { LANG: 'C.UTF-8' }
  if (mode === 'trusted') {
    for (const key of ['PATH', 'HOME', 'USER', 'TMPDIR', 'SHELL', 'TERM']) {
      if (typeof env[key] === 'string') forwarded[key] = env[key]!
    }
    if (repo) forwarded.DEVFLOW_REPO = repo
    if (env.DEVFLOW_ADAPTER_ENV) {
      for (const raw of env.DEVFLOW_ADAPTER_ENV.split(',')) {
        const key = raw.trim()
        if (!key) continue
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /^DEVFLOW_/i.test(key)) {
          throw new ApiError(400,'LOCAL_CONFIG','DEVFLOW_ADAPTER_ENV 仅接受非 DEVFLOW_ 前缀的环境变量名')
        }
        if (typeof env[key] === 'string') forwarded[key] = env[key]!
      }
    }
  }
  return { adapter:await realpath(adapter), root:await realpath(root), timeoutMs, mode, repo, memoryMb, env:forwarded, stderr }
}
// Plain NDJSON only. Remote work text never becomes a path, argv, executable,
// shell expression or environment variable. A local adapter may emit several
// milestones, followed by exactly one terminal result after it stops writing.
const events = z.discriminatedUnion('type',[
  agentCommands['automation.progress'].omit({id:true,lease:true,revision:true}).extend({type:z.literal('progress')}),
  agentCommands['automation.signal'].pick({event:true}).extend({type:z.literal('signal')}),
  agentCommands['automation.handoff'].omit({id:true,lease:true,revision:true}).extend({type:z.literal('handoff')}),
  agentCommands['automation.fail'].omit({id:true,lease:true,revision:true}).extend({type:z.literal('fail')}),
  z.strictObject({type:z.literal('release'),reason:note}),
  agentCommands['automation.report'].omit({id:true,lease:true,revision:true,workId:true,workRevision:true,snapshotId:true})
    .extend({type:z.literal('report')}),
  z.strictObject({type:z.literal('command'),command:z.enum(Object.keys(commands) as (keyof typeof commands)[]),
    payload:z.record(z.string(),z.unknown())}),
])
export const continuing = new Set(['requirement.comment','bug.create','task.integrate','skill.use'])
const invalid = () => new ApiError(400,'ADAPTER_PROTOCOL','本地适配器输出不符合约定')
function parseEvent(line:string) {
  try {
    const event = events.parse(JSON.parse(line))
    if (event.type==='command') event.payload=commands[event.command].parse(event.payload)
    return event
  } catch {
    // Never propagate raw process output or validation details to callers.
    throw invalid()
  }
}
export async function runAdapter(local:Local, workspace:string, input:Json, signal:AbortSignal,
  onEvent:(event:Json)=>Promise<void>,onStart?:()=>void):Promise<Json> {
  if (!/^job-[a-f0-9-]{36}$/.test(workspace)) throw invalid()
  const cwd = join(local.root,workspace)
  await mkdir(cwd,{mode:0o700})
  signal.throwIfAborted()
  const mode = local.mode ?? 'sandbox'
  const memoryMb = local.memoryMb ?? (mode === 'trusted' ? 2048 : 256)
  const nodeArgs = mode === 'trusted'
    ? ['--disable-proto=throw', '--max-old-space-size=' + memoryMb, local.adapter]
    : ['--permission', '--allow-fs-read=' + local.adapter, '--allow-fs-read=' + cwd, '--allow-fs-write=' + cwd,
      '--disable-proto=throw', '--max-old-space-size=' + memoryMb, local.adapter]
  const childEnv: Record<string, string> = { LANG:'C.UTF-8', ...(local.env ?? {}) }
  if (mode === 'trusted' && local.repo) childEnv.DEVFLOW_REPO = local.repo
  for (const key of Object.keys(childEnv)) {
    if (/^DEVFLOW_/i.test(key) && key !== 'DEVFLOW_REPO') delete childEnv[key]
  }
  const child = spawn(process.execPath, nodeArgs, {
    cwd, detached:process.platform!=='win32',shell:false, env:childEnv, stdio:['pipe','pipe',local.stderr ?? 'ignore'],
  })
  // A client or a build may outlive its adapter and keep writing after a pause.
  const stop = () => {
    if (child.pid && process.platform!=='win32') {
      try { process.kill(-child.pid,'SIGKILL') } catch (err:any) { if(err.code!=='ESRCH') child.kill('SIGKILL') }
    } else if (child.exitCode===null && !child.signalCode) child.kill('SIGKILL')
  }
  const done = once(child,'close').then(([code])=>code === 0,()=>false)
  child.once('spawn',()=>onStart?.())
  signal.addEventListener('abort',stop,{once:true})
  if(signal.aborted)stop()
  child.stdin.on('error',stop)
  let terminal: Json | undefined, count=0
  async function parse(line: string) {
    // A single chunk may contain both the last meter reading and a delivery.
    // Cancellation discards the rest of that chunk as well as later output.
    signal.throwIfAborted()
    if (++count > 100) throw invalid()
    if (!line.trim()) return
    if (terminal) throw invalid()
    const event = parseEvent(line)
    if (event.type === 'command' && continuing.has(event.command)) return onEvent(event)
    if (event.type === 'progress' || event.type === 'handoff' || event.type==='signal') return onEvent(event)
    terminal=event
  }
  try {
    child.stdin.end(JSON.stringify(input) + '\n')
    const decoder = new TextDecoder('utf8',{fatal:true})
    function decode(chunk?:Buffer) {
      try { return decoder.decode(chunk,{stream:chunk!==undefined}) }
      catch { throw invalid() }
    }
    let pending = '', bytes = 0
    for await (const chunk of child.stdout) {
      bytes += chunk.byteLength
      if (bytes > 512 * 1024) throw invalid()
      const lines = (pending + decode(chunk)).split('\n')
      pending = lines.pop()!
      for (const line of lines) await parse(line)
    }
    pending += decode()
    if (pending) await parse(pending)
    if (!await done || !terminal) throw invalid()
    signal.throwIfAborted()
    return terminal
  } finally {
    signal.removeEventListener('abort',stop)
    stop()
    await done
  }
}
