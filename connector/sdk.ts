import { createHmac, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { agentCommands, commands, operationId, WORKFLOW_PROTOCOL, type Command, type DispatchRequest } from '../server/automation/contract.ts'
import { api, ApiError, checkPickupFeatures, requireRejectionRecovery, supportsEmptyClaimReceipt, type Config, type Json } from './api.ts'
import { callTool, listTools } from './tools.ts'
import { revisions } from './inbox.ts'

export type Inspection=z.input<typeof agentCommands['automation.inspect']>
export type Claim=z.input<typeof agentCommands['automation.claim']>
export type Next=z.input<typeof agentCommands['automation.next']>
export type Lease=Pick<z.input<typeof agentCommands['automation.execute']>,'id'|'revision'|'lease'>
type ExecutionLease<C extends Command>=Lease&{verificationBlock?:C extends 'task.verify'?string:never}
export type ActionPayload<C extends Command>=z.input<typeof commands[C]>
const inspectionPage=z.object({revision:z.int().positive(),items:z.array(z.looseObject({id:z.string(),claimable:z.boolean()})).max(50),
  nextCursor:z.int().positive().nullable(),instanceRequired:z.boolean().optional(),
  code:z.enum(['RUNNER_REPLACED','RUNNER_NOT_READY']).optional(),reason:z.string().optional()})

// Use the same dynamic catalog and strict input schemas as stdio and CLI.
// Callers own the operation ID. A retry must reuse both it and the payload.
export function workflow(options:Config,signal?:AbortSignal){
  const client=api(options,signal)
  async function contract(){
    const state=await client.contract()
    if(state.project!==client.project||state.protocol!==WORKFLOW_PROTOCOL||!state.principal){
      throw new ApiError(409,'WORKFLOW_PROTOCOL','请核对接入项目、身份与协议版本')
    }
    return state
  }
  async function write(type:keyof typeof agentCommands,input:Json,operation:string){
    const info=await contract()
    if(type==='automation.claim'||type==='automation.next')checkPickupFeatures(input.profile,info)
    if(type==='automation.next'&&(input.dispatch||input.ends)&&info.features?.dispatch!==true)
      throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未开放主动派工，请保留原目标并核对协议')
    if(type==='automation.next'&&input.keepEmptyReceipt&&!supportsEmptyClaimReceipt(info))
      throw new ApiError(409,'WORKFLOW_PROTOCOL','当前服务未声明支持空领取回执，请按原号核对')
    if(type==='automation.execute'&&input.verificationBlock!==undefined)requireRejectionRecovery(info)
    if(type==='automation.execute'&&input.command==='workflow.integrate'&&input.payload?.restoreFrom)checkPickupFeatures({previewRestore:true},info)
    return client.command(type,agentCommands[type].parse(input),operationId.parse(operation))
  }
  const inspect=(input:Inspection)=>callTool(client,'list_tasks',{inspection:input})
  // Only acknowledge a complete, authorized snapshot. A missed event or a
  // change while paging requires a new read from the beginning.
  async function inspectAll(input:Omit<Inspection,'cursor'>){
    const items:Json[]=[]
    let first:z.infer<typeof inspectionPage>|undefined,cursor=0
    for(;;){
      const parsed=inspectionPage.safeParse(await inspect({...input,cursor}))
      if(!parsed.success)
        throw new ApiError(409,'WORKFLOW_PROTOCOL','无法确认队列修订，请保留提醒并核对服务版本')
      const page=parsed.data
      // Runner registration can change without advancing the project revision.
      // Never merge a page of previous offers with a rejected instance.
      if(first&&(page.code!==first.code||page.instanceRequired!==first.instanceRequired||page.reason!==first.reason||page.revision!==first.revision)){
        if(page.code)throw new ApiError(409,page.code,page.reason??'请核对当前执行实例')
        throw new ApiError(409,'STALE_CONTEXT','翻页期间队列已变化，请保留提醒并重新读取')
      }
      first??=page
      items.push(...page.items)
      if(page.nextCursor===null)return {items,revision:page.revision,...(page.instanceRequired&&{instanceRequired:true}),
        ...(page.code&&{code:page.code,reason:page.reason})}
      if(!page.items.length||page.nextCursor!==cursor+page.items.length)
        throw new ApiError(409,'WORKFLOW_PROTOCOL','队列分页不连续，请保留提醒并重新读取')
      cursor=page.nextCursor
    }
  }
  return {
    contract,tools:()=>listTools(client),context:()=>callTool(client,'get_project_context',{}),
    brief:client.brief,
    rolloutWork:(input:z.input<typeof agentCommands['automation.rolloutQueue']>)=>callTool(client,'list_rollout_work',input),
    productWork:(offset=0)=>callTool(client,'list_product_work',{offset}),
    template:(input:z.input<typeof agentCommands['automation.template']>)=>callTool(client,'get_workflow_template',input),
    preview:(input:z.input<typeof agentCommands['automation.preview']>)=>callTool(client,'preview_workflow_action',input),
    inspect,inspectAll,
    waitForDispatch:(input:DispatchRequest)=>callTool(client,'wait_for_dispatch',input),
    acceptDispatch:(input:Omit<z.input<typeof agentCommands['automation.requirementAccept']>,'dispatched'>,operation:string)=>
      callTool(client,'accept_requirement',{...input,operationId:operation,dispatched:true}),
    claim:(input:Claim,operation:string)=>write('automation.claim',input,operation),
    next:(input:Next,operation:string)=>write('automation.next',input,operation),
    renew:(lease:Lease,operation:string)=>write('automation.renew',lease,operation),
    executionContext:(input:z.input<typeof agentCommands['automation.context']>)=>callTool(client,'get_execution_context',input),
    progress:(input:z.input<typeof agentCommands['automation.progress']>,operation:string)=>write('automation.progress',input,operation),
    handoff:(input:z.input<typeof agentCommands['automation.handoff']>,operation:string)=>write('automation.handoff',input,operation),
    release:(input:z.input<typeof agentCommands['automation.release']>,operation:string)=>write('automation.release',input,operation),
    failure:(input:z.input<typeof agentCommands['automation.fail']>,operation:string)=>write('automation.fail',input,operation),
    settle:(input:z.input<typeof agentCommands['automation.settleCost']>,operation:string)=>write('automation.settleCost',input,operation),
    decline:(input:z.input<typeof agentCommands['automation.decline']>,operation:string)=>write('automation.decline',input,operation),
    report:(input:z.input<typeof agentCommands['automation.report']>,operation:string)=>write('automation.report',input,operation),
    execute:<C extends Command>(lease:ExecutionLease<C>,command:C,payload:ActionPayload<C>,operation:string)=>
      write('automation.execute',{...lease,command,payload:commands[command].parse(payload)},operation),
    result:(operation:string)=>client.operation(operationId.parse(operation)),
    submitEvidence:client.submitEvidence,
    call:async(name:string,input:Json={})=>{if('operationId' in input&&name!=='get_operation_result')await contract();return callTool(client,name,input)},
    changes:()=>revisions(client,options.timeout??10000,'worker'),
  }
}

const envelope=z.object({version:z.literal(1),id:z.string().regex(/^[0-9a-f]{64}$/),project:z.uuid(),recipient:z.uuid(),
  topic:z.enum(['ready','decision','escalation','preview'])})
type Recipient={key:string;project:string;principal:string}
// Authenticate the original bytes and match the intended audience. The
// receiver stores delivery.id in the same transaction as its local inbox.
export function readDelivery(body:string,time:string,signature:string,recipient:Recipient){
  if(Buffer.byteLength(body)>1048576||Buffer.byteLength(recipient.key)<32||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>300000||
    !/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature,'hex'),createHmac('sha256',recipient.key).update(time+'.'+body).digest())){
    throw new ApiError(403,'DELIVERY_SIGNATURE','通知签名或时间不可用')
  }
  const msg=envelope.passthrough().parse(JSON.parse(body))
  if(msg.project!==recipient.project||msg.recipient!==recipient.principal)throw new ApiError(403,'FORBIDDEN','通知受众不匹配')
  return msg
}

// Optional durable receiver for clients without their own transactional inbox.
// Persist only a reminder to refresh. A signed notification is never a claim,
// a decision receipt or a cached copy of potentially revoked content.
export function deliveryInbox(db:DatabaseSync,recipient:Recipient){
  const target={...recipient}
  const scope=[target.project,target.principal] as const
  db.exec(`CREATE TABLE IF NOT EXISTS df_delivery_inbox (
    project TEXT NOT NULL, recipient TEXT NOT NULL, slot TEXT NOT NULL,
    id TEXT NOT NULL, topic TEXT NOT NULL, revision INTEGER, pending INTEGER NOT NULL,
    PRIMARY KEY(project,recipient,slot), UNIQUE(project,recipient,id)
  ) STRICT`)
  // Each ready message supersedes all earlier invalidations for this subject.
  // Other topics can share a revision and must remain independently readable.
  const save=db.prepare(`INSERT INTO df_delivery_inbox(project,recipient,slot,id,topic,revision,pending) VALUES(?,?,?,?,?,?,1)
    ON CONFLICT(project,recipient,slot) DO UPDATE SET id=excluded.id,revision=excluded.revision,pending=1
    WHERE excluded.topic='ready' AND excluded.revision>df_delivery_inbox.revision`)
  const list=db.prepare(`SELECT id,topic,revision FROM df_delivery_inbox
    WHERE project=? AND recipient=? AND pending=1 ORDER BY rowid LIMIT 100`)
  const finish=db.prepare(`UPDATE df_delivery_inbox SET pending=0 WHERE project=? AND recipient=? AND id=? AND pending=1
    AND (topic<>'ready' OR revision<=?)`)
  return {
    receive(body:string,time:string,signature:string){
      const msg=readDelivery(body,time,signature,target)
      const ready=msg.topic==='ready'
      const rev=ready?z.int().positive().parse(msg.revision):null
      // Do not report success to the sender before the local commit.
      if(db.isTransaction)throw new Error('请使用独立收件连接，提交后才能确认送达')
      const stored=save.run(...scope,ready?'ready':msg.id,msg.id,msg.topic,rev)
      return {id:msg.id,added:stored.changes===1}
    },
    pending:()=>list.all(...scope) as {id:string,topic:z.infer<typeof envelope>['topic'],revision:number|null}[],
    // An older refresh finishing late cannot clear a newer pending revision.
    confirm:(id:string,observedRevision=0)=>finish.run(...scope,id,z.int().nonnegative().parse(observedRevision)).changes===1,
  }
}
