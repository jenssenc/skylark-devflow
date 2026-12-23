import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { isAbsolute, join } from 'node:path'
import { mkdir, stat, realpath } from 'node:fs/promises'
import { z } from 'zod'
import { agentCommands, commands, note, reportedCost } from '../server/automation/contract.ts'
import { ApiError, type Json } from './api.ts'

export type Local = { adapter: string, root: string, timeoutMs: number }
export async function settings(env = process.env): Promise<Local> {
  const adapter = env.DEVFLOW_ADAPTER ?? ''
  const root = env.DEVFLOW_WORK_ROOT ?? ''
  const timeoutMs = Number(env.DEVFLOW_TIMEOUT_MS ?? 3600000)
  if (!isAbsolute(adapter) || !isAbsolute(root) || !adapter.endsWith('.mjs') || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 100 || timeoutMs > 86400000 || !(await stat(adapter)).isFile() || !(await stat(root)).isDirectory()) {
    throw new ApiError(400,'LOCAL_CONFIG','请提供本机可信 .mjs 适配器、独立工作目录及有效超时时间')
  }
  return {adapter:await realpath(adapter),root:await realpath(root),timeoutMs}
}
// Plain NDJSON only. Remote work text never becomes a path, argv, executable,
// shell expression or environment variable. A local adapter may emit several
// milestones, followed by exactly one terminal result after it stops writing.
const events = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('progress'),progress:note,next:note.optional(),risk:note.optional(),...reportedCost}),
  agentCommands['automation.signal'].pick({event:true}).extend({type:z.literal('signal')}),
  agentCommands['automation.handoff'].omit({id:true,lease:true,revision:true}).extend({type:z.literal('handoff')}),
  z.strictObject({type:z.literal('fail'),reason:note,retryable:z.boolean().optional()}),
  z.strictObject({type:z.literal('release'),reason:note}),
  agentCommands['automation.report'].omit({id:true,lease:true,revision:true,workId:true,workRevision:true,snapshotId:true})
    .extend({type:z.literal('report')}),
  z.strictObject({type:z.literal('command'),command:z.enum(Object.keys(commands) as (keyof typeof commands)[]),
    payload:z.record(z.string(),z.unknown())}),
])
export const continuing = new Set(['requirement.comment','bug.create','task.integrate','skill.use'])
const invalid = () => new ApiError(400,'ADAPTER_PROTOCOL','本地适配器输出不符合约定')
export async function runAdapter(local:Local, workspace:string, input:Json, signal:AbortSignal,
  onEvent:(event:Json)=>Promise<void>):Promise<Json> {
  if (!/^job-[a-f0-9-]{36}$/.test(workspace)) throw invalid()
  const cwd = join(local.root,workspace)
  await mkdir(cwd,{mode:0o700})
  signal.throwIfAborted()
  const child = spawn(process.execPath,[
    '--permission','--allow-fs-read=' + local.adapter,'--allow-fs-read=' + cwd,'--allow-fs-write=' + cwd,
    '--disable-proto=throw','--max-old-space-size=256',local.adapter,
  ],{ cwd, shell:false, env:{ LANG:'C.UTF-8' }, stdio:['pipe','pipe','ignore'] })
  const stop = () => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL') }
  const done = once(child,'close').then(([code])=>code === 0,()=>false)
  signal.addEventListener('abort',stop,{once:true})
  child.stdin.on('error',stop)
  let terminal: Json | undefined
  async function parse(line: string) {
    // A single chunk may contain both the last meter reading and a delivery.
    // Cancellation discards the rest of that chunk as well as later output.
    signal.throwIfAborted()
    if (!line.trim()) return
    if (terminal) throw invalid()
    const event = events.parse(JSON.parse(line))
    if (event.type === 'command') {
      event.payload = commands[event.command].parse(event.payload)
      if (continuing.has(event.command)) return onEvent(event)
    }
    if (event.type === 'progress' || event.type === 'handoff' || event.type==='signal') return onEvent(event)
    terminal=event
  }
  try {
    child.stdin.end(JSON.stringify(input) + '\n')
    child.stdout.setEncoding('utf8')
    let pending = '', bytes = 0, count = 0
    for await (const chunk of child.stdout) {
      bytes += Buffer.byteLength(chunk)
      if (bytes > 512 * 1024) throw invalid()
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        if (++count > 100) throw invalid()
        await parse(line)
      }
    }
    await parse(pending)
    if (!await done || !terminal) throw invalid()
    signal.throwIfAborted()
    return terminal
  } finally {
    signal.removeEventListener('abort',stop)
    stop()
    await done
  }
}
