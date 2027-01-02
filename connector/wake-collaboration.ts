import {ApiError,inboxSnapshot,type Api,type Json} from './api.ts'
import {revisions} from './inbox.ts'
import {digest} from './awf/files.ts'
import {currentMention,forbidden,reviewPage,type Mention,type WakeBinding,type WakeTarget} from './wake-context.ts'

type History={seen:string[],assessed?:string[]}
export type Offer={target:WakeTarget,revision:number,trigger:string,dispatchedAt?:string}
export const welcome=digest('onboarding')
function messageKey(m:Omit<Mention,'canReply'>){return digest(JSON.stringify(['mention',m.kind,m.id,m.comment]))}
export function wakeKey(t:WakeTarget){
  switch(t.kind){
    // Keep the pre-existing dispatch identity, including its object revision.
    case 'dispatch':return digest(JSON.stringify(t.dispatch))
    case 'mention':return messageKey(t.mention)
    case 'onboarding':return welcome
    case 'review':return digest(JSON.stringify(['review',...t.riskKeys].sort()))
  }
}

// A title or even a comment that looks like a command stays in the authorized
// work view. Only a conventional display number is safe in an activation.
function reference(kind:string,id:string){
  const object=kind==='requirement'?'需求':kind==='task'?'任务':kind==='bug'?'缺陷':'维护事项'
  return /^[A-Za-z][A-Za-z0-9]{0,11}-[0-9]{1,12}(?:-[0-9]{1,8})?$/.test(id)?object+' '+id+' ':'这项'+object
}
const review='对照原需求、现行规则和已有提案核实风险。发现尚未覆盖的问题且依据充分时，请提交提案，说明影响、改进建议和验证办法。'
const roles:Record<string,string>={pm:'梳理需求缺口和待决事项',dev:'了解现有实现、近期改动和依赖',
  qa:'核对验收标准、交付版本和历史缺陷',ops:'核对近期发布、告警和恢复情况',reader:'了解当前进展和待确认事项'}
export function wakeMessage(t:WakeTarget,duties:string[]=[]){
  const start='请先查看本轮交接，'
  if(t.kind==='onboarding'){
    const work=Object.keys(roles).filter(k=>duties.includes(k)).map(k=>roles[k]).join('，')||roles.reader
    return '欢迎加入项目。'+start+'结合项目简报、业务规则和历史记录，'+work+'。'+
      (t.riskKeys?review:'本轮无需接单，请简要说明下一步和需要澄清的问题。')
  }
  if(t.kind==='review')return '项目有新的风险需要评估。'+start+review
  if(t.kind==='mention'){
    const {id,kind,source,canReply}=t.mention
    const place=source==='observation'?'复现记录':source?'说明':'讨论'
    return '同事在'+reference(kind,id)+'的'+place+'中提到了你。'+start+
      (canReply?'核对原文和相关决定。有新依据时请在原讨论中答复，说明依据和下一步。无需答复时请签收。':'核对原文和相关背景后签收即可，无需回信。')
  }
  const {id,kind,action}=t.dispatch,work=reference(kind,id)
  if(action==='accept')return work+'已提交产品验收。'+start+'逐条核对验收标准、交付内容和独立测试结果。只签收已获委托且符合要求的内容，需人工确认的事项请留给负责人。'
  const instructions={
    plan:'核对已有实现和相似需求，再明确分工、接口约定和必要的前置条件。业务取舍请交由负责人决定。',
    develop:'对照业务规则、相似需求和前置依赖判断方案是否合理。有疑问时，请在原需求讨论中 @ 产品负责人或相关同事。交付时请说明改动和自测结果。',
    fix:'根据原需求和复现步骤定位原因。修复后请提供构建版本和自测结果，供同事独立复测。',
    verify:kind==='bug'?'在本轮修复版本上重试原失败步骤，检查相关场景并记录复测结果。':
      '对照原需求、业务规则和验收标准逐条实测本轮交付。发现偏差时请说明复现步骤、预期和实际表现。',
    maintain:'核对维护范围、近期变更和最新记录，按授权检查并提供依据。超出范围的处理请先提出建议。',
  }
  const subject=work.trimEnd()
  const intent={plan:'请协调'+work+'的任务拆分',develop:'请接手'+work+'的开发',fix:'请修复'+subject,
    verify:(kind==='bug'?'请独立复测':'请独立验证')+subject,maintain:'请跟进'+subject}
  return intent[action]+'。先查看本轮交接，'+instructions[action]
}

// Events are hints. Re-read the authorized projection on connect and after
// each relevant change. No cursor is advanced merely by receiving a hint.
async function* changes(client:Api,revision:number,signal:AbortSignal){
  try{
    for await(const n of revisions(client,10_000,'cli')){
      if(n<=revision)continue
      revision=n
      yield n
    }
  }catch(error){
    signal.throwIfAborted()
    // revisions() has its own connection and heartbeat timeouts. Its abort
    // is a broken read, distinct from this binding being stopped or expired.
    if(!(error instanceof TypeError||error instanceof Error&&['AbortError','TimeoutError'].includes(error.name)))throw error
  }
  throw new ApiError(0,'TRANSPORT','项目通知连接中断，正在重新核对')
}

export function collaboration(b:WakeBinding,history:History){
  const first=()=>!!b.onboarding&&!history.seen.includes(welcome)
  const pending=()=>first()||!!b.mentions||!!b.review
  // Cache only the signature of an exhausted set, never an authorization or
  // project content. Other project activity need not rescan every page.
  let exhausted:string|undefined
  async function review(client:Api,expected?:string[]){
    if(!b.review)return {brief:await client.brief(),keys:[]}
    const seen=new Set(history.assessed)
    const page=await reviewPage(client,b.principal,key=>!seen.has(key)&&(!expected||expected.includes(key)),exhausted)
    if(!expected&&!page.keys.length)exhausted=page.brief.riskKey??undefined
    return page
  }
  function check(brief:Json){
    if(brief.projectId!==b.project||brief.principal!==b.principal||brief.paused!==false||brief.mode!=='auto'||
       b.review&&(!brief.roles.includes('pm')||brief.canPropose!==true))throw forbidden()
  }
  async function assessment(client:Api,trigger:string):Promise<Offer|undefined>{
    const {brief,keys}=await review(client)
    check(brief)
    const revision=brief.revision
    // The first review and the introduction consume just one turn. Removing
    // an already addressed risk must not wake the PM for the remaining ones.
    if(first())return {target:{kind:'onboarding',...(keys.length&&{riskKeys:keys})},revision,trigger}
    if(keys.length)return {target:{kind:'review',riskKeys:keys},revision,trigger}
  }
  async function inbox(client:Api,trigger:string):Promise<Offer|undefined>{
    const view=await client.snapshot('inbox')
    const box=inboxSnapshot(view)
    if(box.projectId!==b.project||box.agentId!==b.principal||box.paused||view.data.policies[0].mode!=='auto'||
      !view.data.agents[0].capabilities.length)throw forbidden()
    for(const row of box.mentions.slice().reverse()){
      const notice={kind:row.kind??'requirement',id:row.id,comment:row.comment,source:row.source}
      if(history.seen.includes(messageKey(notice)))continue
      const mention=await currentMention(client,b.principal,notice)
      if(mention)return {target:{kind:'mention',mention},revision:view.revision,trigger}
    }
  }
  async function scan(client:Api,trigger:string):Promise<Offer|undefined>{
    if(first())return assessment(client,trigger)
    if(b.mentions){const offer=await inbox(client,trigger);if(offer)return offer}
    if(b.review)return assessment(client,trigger)
  }
  async function listen(client:Api,revision:number,signal:AbortSignal):Promise<Offer>{
    for await(const changed of changes(client,revision,signal)){
      const offer=await scan(client,'change')
      if(offer&&offer.revision<changed)throw new ApiError(0,'TRANSPORT','收件箱仍在同步，正在重新核对')
      if(offer)return offer
    }
    throw forbidden()
  }
  // Re-read after a slow host resume. Never inject stale business text into
  // a turn. The local tool reads the current brief again at actual use.
  async function validate(client:Api,offer:Offer,projectBrief:boolean){
    const t=offer.target
    if(!projectBrief)return t.kind==='dispatch'?[]:undefined
    if(t.kind==='review'||t.kind==='onboarding'){
      const {brief,keys}=await review(client,t.riskKeys)
      check(brief)
      if(t.kind==='review'&&!keys.length)return
      if(keys.length)t.riskKeys=keys
      else if(t.kind==='onboarding')delete t.riskKeys
      offer.revision=brief.revision
      return brief.roles as string[]
    }
    const ref=t.kind==='mention'?t.mention:t.dispatch
    const brief=await client.brief({kind:ref.kind,id:ref.id}).catch(error=>{
      if(!(error instanceof ApiError&&error.status===404))throw error
      // A periodic rule only receives a work ID on pickup.
      if(t.kind==='dispatch'&&ref.kind==='maintenance')return client.brief()
    })
    if(!brief)return
    check(brief)
    if(brief.focus?(brief.focus.kind!==ref.kind||brief.focus.id!==ref.id||t.kind==='dispatch'&&brief.focus.revision!==t.dispatch.revision):
       ref.kind!=='maintenance')return
    if(t.kind==='mention'){
      const live=await currentMention(client,b.principal,t.mention)
      if(!live)return
      t.mention.canReply&&=live.canReply
    }
    return brief.roles as string[]
  }
  return {pending,first,scan,listen,validate}
}
