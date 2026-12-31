import {permitsDuty} from '../../src/roles.ts'
import {type Context} from '../core.ts'
import {signal,objectRef} from '../automation/contract.ts'
import {allow,ensure,revision,check,stamp,taskById,checkExecution,active} from './model.ts'
import {z} from 'zod'

const batch=z.strictObject({...objectRef,events:z.array(signal).min(1).max(100)})
export function importSignals(ctx:Context,raw:unknown){
  const {id,revision:rev,events}=batch.parse(raw)
  const {r,t}=taskById(ctx,id)
  revision(t,rev)
  allow(ctx.actor.kind==='human'&&permitsDuty(ctx.actor,'develop','dev')&&t.owner===ctx.actor.name)
  active(ctx,r)
  checkExecution(ctx,t)
  return append(ctx,t,events)
}

// These are observations, never formal delivery, verification or release.
// A sequence is scoped to the task and work revision. Late hooks cannot move
// the current candidate to another commit, build, or task.
export function append(ctx:Context,t:Record<string,any>,events:z.infer<typeof signal>[],runId?:string){
  const rows=[...t.signals??[]]
  let added=0
  for(const event of events){
    check(event.task===t.id,'事件与当前任务不符')
    const prior=rows.find(row=>row.event.key===event.key)
    if(prior){
      ensure(JSON.stringify(signal.parse(prior.event))===JSON.stringify(event),'事件标识已用于其他内容')
      continue
    }
    check(!/dfa_[\w-]{16,}|bearer\s+|private key|(?:token|password|secret|密钥|密码)\s*[:=]/i.test(JSON.stringify(event)),'请移除凭据')
    const prev=rows.findLast(row=>row.revision===t.revision)
    ensure(!prev||Date.parse(event.at)>=Date.parse(prev.event.at),'事件早于当前记录')
    check(Date.parse(event.at)<=Date.parse(ctx.now)+60000,'事件时间晚于当前时间')
    if(['待联调','待测试','已完成'].includes(t.state))ensure(event.code===t.code&&(!event.build||event.kind==='release'||t.build===event.build),'事件不属于当前交付')
    if(prev && event.kind!=='git')ensure(prev.event.code===event.code,'请先同步对应的提交')
    if(event.kind==='git'&&prev&&event.code!==prev.event.code)ensure(!rows.some(s=>s.revision===t.revision&&s.event.code===event.code),'旧提交不能替代当前工作')
    if(['build','release'].includes(event.kind))check(!!event.build,'缺少构建标识')
    if(event.kind==='ci')check(!!event.status,'缺少 CI 结果')
    if(event.kind==='pr')check(!!event.pr,'缺少 PR 编号')
    const built=rows.findLast(s=>s.revision===t.revision&&s.event.code===event.code&&s.event.kind==='build')
    if(built && event.build && event.kind!=='release' && event.build!==built.event.build){
      ensure(event.kind==='build'&&!rows.some(s=>s.revision===t.revision&&s.event.build===event.build&&s.event.kind==='build'),'事件引用了另一构建')
    }
    if(event.preview){
      let u:URL
      try{u=new URL(event.preview)}catch{check(false,'预览地址格式无效')}
      check(u.protocol==='https:'&&!u.search&&!u.hash&&!u.username&&!u.password,'预览仅支持无凭据与参数的 HTTPS 地址')
    }
    rows.push({...stamp(ctx),revision:t.revision,runId,event});added++
  }
  if(added){
    t.signals=rows
    ctx.emit('task.signal',{id:t.id,revision:t.revision})
  }
  return {id:t.id,added}
}
