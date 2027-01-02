import {ApiError,type Api,type Json} from './api.ts'
import {readWakeContext} from './wake-context.ts'
import {agentDuties} from '../src/agentDuties.ts'

// Only the two local entrypoints install this callback. No binding paths,
// login material or user-supplied routing arguments cross the tool boundary.
export function localHandoff(client:Api):Promise<Json>{return currentHandoff(client,true)}
async function currentHandoff(client:Api,recheck:boolean):Promise<Json>{
  const active=await readWakeContext(client,process.env.DEVFLOW_WAKE_BINDING)
  if(active.state!=='available')return active
  const {principal,projectId,claim,accept,mention}=active
  const ref=claim?.dispatch??mention??(accept&&{kind:'requirement',id:accept.id,revision:accept.revision})
  const idle={state:'idle'}
  const contract=await client.contract()
  if(contract.principal!==principal||client.project!==projectId||contract.project!==projectId||contract.mode!=='auto'||contract.paused)return idle
  if(active.riskKeys&&(!contract.capabilities?.includes('propose')||!agentDuties(contract.capabilities).includes('pm')))return idle
  if(claim&&(!contract.actions?.includes(claim.dispatch.action)||!contract.features?.dispatch||active.keepAlive&&!contract.features.dispatchHeartbeat))return idle
  if(accept&&!contract.features?.acceptDispatch)return idle
  // Older services retain their original exact dispatch. Never silently
  // substitute another work item if a grant, target or revision has changed.
  if(!contract.features?.projectBrief)return active.kind==='dispatch'?active:idle
  let brief:Json|undefined,message:Json|undefined
  if(mention){
    const v=await client.snapshot('work',{kind:mention.kind,id:mention.id}).catch(error=>{
      if(!(error instanceof ApiError)||error.status!==404)throw error
    })
    if(!v||v.user?.id!==principal||v.project?.id!==projectId)return idle
    const detail=v.data?.detail
    const row=detail?.mentions?.find((m:Json)=>(m.kind??'requirement')===mention.kind&&m.id===mention.id&&m.comment===mention.comment&&m.source===mention.source)
    if(!row||!row.body)return idle
    brief=detail.projectBrief
    message={by:row.by,body:row.body,revision:detail.item.revision,canReply:mention.kind==='requirement'&&!mention.source&&mention.canReply===true&&row.canReply===true}
  }else if((active.kind==='onboarding'||active.kind==='review')&&active.brief){
    // readWakeContext already verified this page against the pending keys.
    // Fetching the first page here would drop reviews beyond the first twelve.
    if(active.brief.revision!==contract.revision){
      if(recheck)return currentHandoff(client,false)
      throw new ApiError(409,'BRIEF_CHANGED','项目简报正在更新，请重新查看本轮交接。')
    }
    brief=active.brief
  }else{
    try{brief=await client.brief(ref?{kind:ref.kind,id:ref.id}:{})}
    catch(error){
      if(!(error instanceof ApiError)||error.status!==404)throw error
      // A routine only becomes a work item after the schedule is claimed.
      if(ref?.kind!=='maintenance')return idle
      brief=await client.brief()
    }
  }
  if(!brief||brief.paused||brief.mode!=='auto'||brief.principal!==principal||brief.projectId!==projectId)return idle
  if(ref&&brief.focus&&(brief.focus.kind!==ref.kind||brief.focus.id!==ref.id||ref.revision!==undefined&&brief.focus.revision!==ref.revision))return idle
  if(ref&&!brief.focus&&ref.kind!=='maintenance')return idle
  const riskKeys=active.riskKeys?.filter((key:string)=>brief!.canPropose&&brief!.roles.includes('pm')&&brief!.risks.some((r:Json)=>r.key===key&&r.externalId&&r.operationId))
  if(active.kind==='review'&&!riskKeys?.length)return idle
  const next=message?(message.canReply?'先查相关决定，再用原消息编号和本轮操作号答复。没有新依据时只签收。':'请核对原文，按本轮操作号签收。无需回信。'):
    claim?'核对原目标及依据后，将 claim 原样交给 claim_next。已尝试领取或结果不明时只查原操作回执。'+
      (['develop','plan'].includes(claim.dispatch.action)?'点名澄清后请在本轮核对答复和最新上下文，再按原执行权继续。答复不授予新执行权。':''):
    accept?'核对本轮交付、独立复测和产品待办。只有同一修订仍可受托签收时，才按 accept 办理。':
    riskKeys?.length?'仅评估本轮 riskKeys 指向的问题。先查原文和已有提案，有新依据才按原编号提交建议。':'请了解职责、项目现状和协作依据，不领取或代办。'
  return {...active,...(riskKeys&&{riskKeys}),brief,...(message&&{message,mention:{...mention,canReply:message.canReply}}),next}
}
