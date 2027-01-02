import {hasDuty,permitted,permitsDuty,permitsParticipation,delegatableCapabilities,type RoleInput} from '../roles.ts'
import type {WorkRole} from '../skill-topics.ts'
import {contributed} from '../work/coverage.ts'
import {releasedOrigin,type ReleasedRequirement} from '../work/proposalOrigin.ts'
export type Revision = {id: string; revision: number}
export const ref = ({id, revision}: Revision) => ({id, revision})
export const unique = (values: (string | undefined)[]) => [...new Set(values.filter((x): x is string => !!x))]
export const terms = (text: string) => unique(text.split(/[,，、\n]+/).map(x => x.trim()))
export const matches = (q: string, ...fields: unknown[]) => fields.join(' ').toLowerCase().includes(q.trim().toLowerCase())
export const can = hasDuty
export const dateTime = (value?: string) => {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Shanghai'}).format(date)
}
export function iso(value: string) {
  const date = new Date(value + '+08:00')
  if (!Number.isFinite(date.getTime())) throw new Error('请填写有效的北京时间')
  return date.toISOString()
}
export const ideaStates = ['待审核','待调研','已采纳','待复盘','已结案','未采纳','全部']
export const levels = ['高','中','低']
export const costs = ['小','中','大']
export const priorities = [...levels,'待评估']
export const sources = ['用户反馈','团队建议','问题复盘','数据分析']
export const periodLabel = (period?: string) => period ? (/^\d+$/.test(period) ? '第 ' + period + ' 期' : period) : '未分期'
export type Proposal = Revision & import('../work/prototypeAssets').PrototypeDocument & {
  title:string; desc:string; author:string; authorId?:string; state:string; source:string; period:string; file?:string
  impact?:string; cost?:string; priority?:string; tag?:string; reason?:string; req?:string
  observation?:string; evidence?:string; suggestion?:string; time?:string; created?:string; updated?:string; externalId?:string
  criteria?:string[]; design?:string; attachments?:{id?:string;name:string;url:string;size?:number;mime?:string}[]
  baseline?:Metric; target?:Metric; window?:string; guardrail?:string
  reviews?:ReviewRecord[];history?:{by:string;action:string;time:string;reason?:string;before?:Ratings;after?:Ratings}[];release?:string
}
type Ratings={impact?:string;cost?:string;priority?:string}
export const ratingsLabel=(r:Ratings)=>'影响 '+(r.impact || '待评估')+' · 成本 '+(r.cost || '待评估')+' · 优先级 '+(r.priority || '待评估')
type Metric = string | number | null
export type Observations = {actual?:Metric;evidence?:string;guardrailActual?:Metric;guardrailEvidence?:string;causalEvidence?:string}
export type ReviewRecord = Observations & {
  decision:string;result:string;assessment:string;time:string;by:string;limitations?:string;nextReview?:string
  release?:string;visibleAt?:string|null;gaps?:string[];baseline?:Metric;target?:Metric;guardrail?:string;window?:string
}
export function observationGaps(goal:string|undefined,visibleAt:string|null|undefined,values:Observations,now=Date.now()) {
  // Keep the draft hint consistent with proposal.review. Its persisted gaps remain authoritative.
  const missing=(v?:Metric)=>/^(?:|未测|未观测|未知|无数据|暂无数据|待采集|未提供|n\/?a|[-—]+)$/i.test(String(v ?? '').trim())
  const gaps:string[]=[]
  if (!visibleAt || !(Date.parse(visibleAt)<=now)) gaps.push('用户可见时间')
  if (missing(values.actual)) gaps.push('实测结果')
  if (missing(values.evidence)) gaps.push('复盘证据')
  if (goal?.trim()) {
    if (missing(values.guardrailActual)) gaps.push('保护指标实测值')
    if (missing(values.guardrailEvidence)) gaps.push('保护指标证据')
  }
  return gaps
}
export const blankFilters = {state:'待审核', q:'', author:'', tag:'', matrix:'', priority:'', source:'', period:'', star:false, sort:'按优先级'}
export type PeriodFile = {period:string;ids?:string[]}
// A period can have several files. Prefer its latest file time over the age of reused proposals.
export function periodLabels(files:{period:string;time?:string}[],items:{period:string;time?:string;created?:string}[]) {
  const dates=new Map<string,number>()
  const add=(key:string,stamp?:string)=>{
    const ms=Date.parse(stamp ?? '')
    if (key && Number.isFinite(ms) && ms>(dates.get(key) ?? -Infinity)) dates.set(key,ms)
  }
  for (const file of files) add(String(file.period),file.time)
  const dated=new Set(dates.keys())
  for (const i of items) if (!dated.has(String(i.period))) add(String(i.period),i.time || i.created)
  const format=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',timeZone:'Asia/Shanghai'})
  return new Map(Array.from(dates,([period,ms])=>{
    const parts=Object.fromEntries(format.formatToParts(ms).map(part=>[part.type,part.value]))
    return [period,periodLabel(period)+' · '+parts.month+' 月 '+parts.day+' 日']
  }))
}
export function periodMembers(files:PeriodFile[]) {
  const memberships=new Map<string, Set<string>>()
  for(const file of files) {
    const key=String(file.period ?? '')
    if(!key) continue
    const ids=memberships.get(key) ?? new Set<string>()
    for(const id of file.ids ?? []) ids.add(id)
    memberships.set(key,ids)
  }
  return memberships
}
export function periodCounts(items:Proposal[],memberships:Map<string,Set<string>>) {
  const counts=new Map<string,number>()
  const visible=new Set(items.map(i=>i.id))
  for(const [period,ids] of memberships) {
    let count=0
    for(const id of ids) if(visible.has(id)) count++
    counts.set(period,count)
  }
  for(const item of items) {
    const key=String(item.period ?? '')
    if (key && !memberships.get(key)?.has(item.id)) counts.set(key,(counts.get(key)??0)+1)
  }
  return counts
}
export function reviewable(i:Pick<Proposal,'author'|'authorId'>,user:{id:string;name:string},role:RoleInput) {
  return can(role,'pm') && !(i.authorId ? i.authorId===user.id : i.author===user.name)
}
export type Release = {
  id:string; versionId:string; version:string; build:string; visibleAt?:string | null; audience?:string
  requirements?:string[]; details?:ReleasedRequirement[];flags?:string;time?:string
}
type ProposalSource = Pick<Proposal,'id'|'req'|'release'>
export function proposalRelease(idea:ProposalSource,releases:Release[]) {
  const {req,release}=idea
  if (!req || !release) return
  // The release snapshot, including the original source, is the basis for review.
  return releases.find(r=>r.id===release && releasedOrigin(r,req,idea.id))
}
// Only include another build when it independently preserves the same original association.
export function proposalBuilds(idea:ProposalSource,releases:Release[]) {
  const original=proposalRelease(idea,releases)
  if (!original?.versionId) return []
  return releases.filter(r=>r.versionId===original.versionId && proposalRelease({...idea,release:r.id},[r]))
}
export function ideaList(items: Proposal[], f: typeof blankFilters, memberships?:Map<string, Set<string>>) {
  const inState = (item:Proposal)=>f.state === '全部' || item.state === f.state
  const selected = items.filter(inState)
  const matching = items.filter(i => matches(f.q,i.id,i.title,i.desc,i.author,i.tag,i.source) &&
    (!f.author || f.author === i.author) && (!f.tag || f.tag === i.tag) &&
    (!f.matrix || f.matrix === i.impact + '/' + i.cost) && (!f.priority || f.priority === (i.priority || '待评估')) &&
    (!f.source || i.source === f.source) && (!f.period || f.period === String(i.period ?? '') || memberships?.get(f.period)?.has(i.id)) &&
    (!f.star || i.priority === '高'))
  const rows = matching.filter(inState)
  const rank = (i: Proposal) => priorities.indexOf(i.priority || '待评估')
  const time = (i: Proposal) => Date.parse(i.created || i.time || i.updated || '') || 0
  rows.sort((a,b) => (f.sort === '按优先级' && rank(a) - rank(b)) || time(b) - time(a) || b.id.localeCompare(a.id, 'zh', {numeric:true}))
  return {selected,rows,matching}
}

// Preserve original file text separately. Parsed items never set authors, states or revisions.
export function parseProposals(original: string) {
  let raw: unknown
  try { raw = JSON.parse(original.replace(/^\uFEFF/,'')) } catch { throw new Error('无法读取 JSON，请检查文件格式') }
  const doc = raw as {items?: unknown; period?: unknown}
  const items = Array.isArray(raw) ? raw : doc?.items
  if (!Array.isArray(items) || !items.length) throw new Error('请提供包含提案的数组或含 items 数组的对象')
  if (items.length>300 || original.length>500_000) throw new Error('每份文件最多 300 条提案，原文不超过 50 万字符')
  if (doc.period!=null && typeof doc.period!=='string' && !Number.isSafeInteger(doc.period)) throw new Error('文件期次应为文本或整数')
  const fields:Record<string,number>={title:200,desc:8000,source:120,impact:32,cost:32,priority:32,tag:60,evidence:8000,observation:8000,suggestion:8000,externalId:200}
  const choices:Record<string,string[]>={impact:levels,cost:costs,priority:priorities}
  return {period:String(doc?.period ?? ''), items:items.map((item,index) => {
    const out: Record<string,string> = {}
    for (const [field,max] of Object.entries(fields)) {
      const value = item?.[field]
      if (value == null || value === '') continue
      if (typeof value !== 'string') throw new Error('第 ' + (index+1) + ' 条的 ' + field + ' 应为文本')
      out[field] = value.trim()
      if (out[field].length>max) throw new Error('第 '+(index+1)+' 条的 '+field+' 最多 '+max+' 个字符')
      if (out[field] && choices[field] && !choices[field].includes(out[field])) throw new Error('第 '+(index+1)+' 条的 '+field+' 应为 '+choices[field].join('、')+' 或留空')
    }
    if (!out.title || !out.desc) throw new Error('第 ' + (index+1) + ' 条需要填写 title 和 desc')
    return out
  })}
}

// The file is preserved as supplied. Only the first occurrence of a new external ID creates a proposal.
export function importSummary(items:{externalId?:string}[],proposals:Pick<Proposal,'externalId'|'id'>[]) {
  const known=new Map(proposals.filter(p=>p.externalId).map(p=>[p.externalId,p.id]))
  const first=new Map<string,number>()
  let create=0,reuse=0,repeated=0
  const labels=items.map(({externalId},index)=>{
    const row=externalId && first.get(externalId)
    if (row) { repeated++;return '同文件第 '+row+' 条，合并计数' }
    if (externalId) first.set(externalId,index+1)
    const id=externalId && known.get(externalId)
    if (id) { reuse++;return '复用 '+id }
    create++;return '新建'
  })
  return {create,reuse,repeated,labels}
}

export function versionSelection<T extends {id:string;name:string;state:string}>(list:T[],route:string,initial='') {
  if (route) return list.find(v=>v.id===route) ?? list.find(v=>v.name===route)
  return list.find(v=>v.id===initial) ?? list.find(v=>v.state==='进行中') ?? list[0]
}
export const closed = (state: string) => ['已关闭','已撤销'].includes(state)
export const bugStates = ['全部','待我处理','待领取','修复中','待复测','复测驳回','已关闭','已挂起','已撤销']
export type BugMedia = { id: string; name: string; mime: string; kind: 'image' | 'video'; size: number }
export type Bug = Revision & {
  bodyMarks?:import('../types').BodyMarks
  title:string; desc:string; expect:string; state:string; priority:string; block:boolean; author:string
  authorId?:string; assignedTo?:string; assignedToId?:string; claimedAt?:string
  owner?:string; req?:string; task?:string; updated?:string; fix?:string; verdict?:string; code?:string
  scenario?:string; media?: BugMedia[]
  observations?: {by:string;time:string;build:string;detail:string;bodyMarks?:import('../types').BodyMarks;scenario?:string;media?:BugMedia[]}[]
  reportedBuild?:string; reportEvidence?:string; previousState?:string; logs?: {by:string;time:string;to:string;reason?:string;action?:string}[]
  reason?:string; build?:string; evidence?:string; rounds?: {round:number; fix:string; code?:string; build?:string; evidence?:string; media?:BugMedia[]; retestMedia?:BugMedia[]; by:string; byId?:string; time:string; pass?:boolean; verdict?:string; tester?:string; testerId?:string; testedAt?:string}[]
}
type BugWork = Partial<Pick<Bug,'id'|'state'|'owner'|'author'|'authorId'|'assignedTo'|'assignedToId'>> & {
  rounds?:{by?:string;byId?:string}[]
}
function independentReviewer(b:BugWork,role:RoleInput,me:string,userId?:string){
  const reporter=b.authorId && userId?b.authorId===userId:b.author===me
  return b.owner!==me && !contributed(b.rounds,me,userId) && (permitsDuty(role,'verify','qa') || reporter)
}
export function bugRights(b: BugWork, role:RoleInput, me: string, run?:Partial<Run>, userId?:string, permit:(key:string)=>boolean=()=>true) {
  const locked = !!run && ['运行中','状态未知','已暂停','已撤销'].includes(run.state??'')
  const delegated = run?.state==='已接管' && run.action==='verify' && run.takenBy!==me && b.state==='待复测'
  const reservedForMe=b.owner===me && (!b.assignedTo || b.assignedTo===me) && (!b.assignedToId || b.assignedToId===userId)
  const claim = permit('develop') && !locked && ((b.state==='待领取' && (!b.owner || reservedForMe)) || (b.state==='复测驳回' && !b.owner)) && can(role,'dev')
  const fix = can(role,'dev') && permit('develop') && !locked && (b.state==='修复中'||b.state==='复测驳回') && b.owner === me
  const retest = (permit('verify') || (typeof role!=='string'&&!!role.roles?.length&&permitsParticipation(role,'verify'))) && !locked && !delegated && b.state==='待复测' && independentReviewer(b,role,me,userId)
  const reporter = b.authorId && userId ? b.authorId === userId : b.author === me
  const edit = permit('bug') && !locked && !closed(b.state ?? '') && (permitsDuty(role, 'bug', 'pm', 'qa') || reporter)
  return {locked,delegated,claim,fix,retest,mine:claim || fix || retest, edit, manage:permit('bug') && !locked && permitsDuty(role,'bug','pm','qa') && !closed(b.state??'')}
}
type RepairMember = {kind:string;name:string;id?:string;role?:string;example?:boolean;disabled?:boolean;profileId?:string;permissions?:string[]}
type RepairGrant = {id:string;name:string;capabilities:string[];expiresAt:string;revokedAt?:string;issuedBy?:string;disabled?:boolean;example?:boolean}
export function eligibleMember(m:RepairMember,key?:string){
  return !m.disabled && !m.example && (!key || permitted(m,key))
}
export {delegatableCapabilities}
// Recheck the issuer's live capability ceiling on each snapshot, including role/profile changes.
export function activeGrants<T extends RepairGrant>(members:RepairMember[],agents:T[],now=Date.now()) {
  const issuers=new Map(members.filter(m=>m.kind==='human' && m.id).map(m=>[m.id!,delegatableCapabilities(m)]))
  const actors=new Map(members.filter(m=>m.kind==='agent' && m.role==='agent' && eligibleMember(m)).map(m=>[m.id,m.name]))
  return agents.filter(a=>{
    if (a.disabled || a.example || a.revokedAt || !(Date.parse(a.expiresAt)>now) || actors.get(a.id)!==a.name || !a.capabilities?.length) return false
    if (!a.issuedBy) return true
    const ceiling:readonly string[]|undefined=issuers.get(a.issuedBy)
    return !!ceiling?.length && a.capabilities.every(c=>ceiling.includes(c))
  })
}
export function repairCandidates(members:RepairMember[],agents:RepairGrant[],now=Date.now()) {
  const grants=new Set(activeGrants(members,agents,now).filter(a=>a.capabilities.includes('fix')).map(a=>a.id))
  return members.filter(m=>m.kind==='human'?eligibleMember(m,'develop') && permitsDuty(m,'develop','dev'):
    m.kind==='agent' && !!m.id && grants.has(m.id))
}
export function mayReturnBug(b:Pick<Bug,'state'|'owner'|'claimedAt'|'assignedTo'|'assignedToId'|'rounds'>,role:RoleInput,me:string,
  members:RepairMember[],run?:Pick<Run,'state'>,history?:{agents:RepairGrant[];hasRepairRun:boolean;now:number}) {
  if (!b.owner || (run && !['已完成','已交回'].includes(run.state))) return false
  const manager=permitsDuty(role,'plan','pm')
  const owner=members.find(m=>m.name===b.owner)
  const grant=history?.agents.find(a=>a.name===b.owner)
  if (b.state==='待领取') return manager && !run && !b.claimedAt && !b.rounds?.length && (!b.assignedTo || b.assignedTo===b.owner) &&
    (!b.assignedToId || !(owner || grant) || (owner || grant)?.id===b.assignedToId)
  if (!['修复中','复测驳回'].includes(b.state)) return false
  if (owner?.kind==='human') return manager || b.owner===me
  if (!manager || !history) return false
  if (!owner && !grant) return true
  return !history.hasRepairRun && !repairCandidates(members,history.agents,history.now).some(m=>m.name===b.owner)
}
export function bugHandoff(b:Revision,fields:Record<string,string>) {
  if (!fields.checked) throw new Error('请先核对现场、已有变更和未提交成果')
  const {reason,summary,next,evidence,risk}=fields
  if ([reason,summary,next,evidence].some(v=>!v?.trim())) throw new Error('请填写交回原因、接续摘要、下一步和可分享证据')
  return {...ref(b),checked:true,reason,summary,next,evidence,risk}
}
export const capabilities: Record<string,string> = {
  propose:'提交提案',request:'提出需求',schedule:'需求排期',plan:'建子任务',develop:'开发任务',verify:'独立验证',report:'报告 Bug',fix:'修复 Bug',accept:'产品验收',maintain:'执行维护',read:'查阅项目',
}
export const modes: Record<string,string> = {manual:'纯人工',mixed:'混合协作',auto:'全自动'}
export type OrderLimits={totalMinutes?:number,maxConcurrent?:number,maxFailures?:number,maxRework?:number,sameFailure?:number,stallMinutes?:number,exclusive?:string[]}
export const defaultPolicy = {orderLimits:undefined as OrderLimits|null|undefined,id:'default',revision:0,mode:'manual',paused:false,leaseSeconds:120,maxMinutes:60,maxConcurrent:4,maxRetries:2,maxCost:null as number|null,costUnit:'',capabilities:Object.keys(capabilities),versions:[] as string[],ends:[] as string[]}
export const capabilityNames = (list?:string[])=>list?.map(c=>capabilities[c] || c).join('、') || '无'
export const agentState = (agent:{expiresAt:string;revokedAt?:string},now=Date.now(),active=true)=>agent.revokedAt?'已撤销':
  !(Date.parse(agent.expiresAt)>now)?'已过期':active?'已授权':'已失效'
export function runBudget(amount='',unit=''){
  const costUnit=unit.trim()
  const maxCost=amount.trim()===''?null:Number(amount)
  if(maxCost===null&&!costUnit)return {maxCost,costUnit}
  if(maxCost===null||!Number.isFinite(maxCost)||maxCost<0||!costUnit||costUnit.length>32)throw new Error('请同时填写非负的单轮费用上限和费用单位，或同时留空')
  return {maxCost,costUnit}
}
export function runCost({cost,costUnit,maxCost}:{cost?:number|null,costUnit?:string,maxCost?:number|null}){
  const actual=cost==null?'未知':String(cost)+(costUnit?' '+costUnit:'')
  return maxCost==null?actual:actual+' · 本轮上限 '+maxCost+' '+costUnit
}
export type Run = Revision & {cost?:number|null;costUnit?:string;maxCost?:number|null;state:string;workId:string;kind:string;agent:string;agentId:string;action:string;takenBy?:string;[k:string]:any}
export function filterRuns(runs:readonly Run[],query='',agent='',state='') {
  return runs.toReversed().filter(r=>matches(query,r.id,r.agent,r.title,r.workId,r.progress,r.reason,r.takenBy) &&
    (!agent || r.agent===agent) && (!state || r.state===state))
}
type WorkItem = BugWork & {state:string;stage?:string;tasks?:unknown[];verificationConflict?:boolean}
function canTransfer(r:Run,item:WorkItem) {
  if(r.routineId&&item.state==='待核对')return true
  if(r.orderId&&['review','integrate','assist'].includes(r.step))return true
  if (r.action==='verify') return ['待复测','待联调','待测试'].includes(item.state) ||
    (r.state==='已失败' && r.outcome==='驳回' && ['复测驳回','待返工'].includes(item.state))
  if (item.owner && item.owner!==(r.takenBy || r.agent)) return false
  if (r.kind==='requirement') return (!item.tasks?.length||!!r.orderId&&r.step==='plan') && item.state==='已排期' && !['已验收','已上线'].includes(item.stage || '')
  if (r.kind==='bug') return ['待领取','修复中','复测驳回'].includes(item.state)
  return ['待领取','进行中','待返工','待协助'].includes(item.state)
}
export function runRights(r:Run,runs:Run[],role:RoleInput,me:string,item?:WorkItem,permit:(key:string)=>boolean=()=>true,actorId?:string,agentIssuerId?:string) {
  const latest = runs.findLast(x=>x.kind===r.kind && x.workId===r.workId)
  const isLatest = latest?.id===r.id
  const manager = permitsDuty(role,'delegate','pm') && permit('delegate')
  const roleAllowed = r.action==='verify' ? permitsDuty(role,'verify','qa') && permit('verify') : r.action==='plan' ? permitsDuty(role,'plan','dev') && permit('plan') : permitsDuty(role,'develop','dev') && permit('develop')
  const issuerPause = !!actorId && !!agentIssuerId && actorId===agentIssuerId
  const permitted = isLatest && (manager || roleAllowed)
  const pause = isLatest && (manager || roleAllowed || issuerPause) && r.state==='运行中'
  const eligible = permitted && (!item || canTransfer(r,item))
  const available = eligible && ['运行中','已撤销','状态未知','已暂停','等待中','已失败'].includes(r.state)
  const independent = r.action!=='verify' || (item?.owner!==me && !item?.verificationConflict &&
    !contributed(item?.rounds,me,actorId) && r.outcome!=='驳回' && (r.kind!=='task'||roleAllowed))
  const canFinish = r.kind!=='bug' || (r.action==='verify'
    ? permit('verify') && independentReviewer(item??{},role,me,actorId)
    : permit('develop') && can(role,'dev'))
  const take = available && independent && canFinish && !(r.orderId&&['review','integrate','assist'].includes(r.step))
  const requeue = (available || (eligible && r.state==='已接管')) && (manager || r.takenBy===me)
  return {pause,take,requeue}
}
export type Skill = Revision & {
  name:string;slug:string;scope:string;type:string;desc:string;version:string;author:string;authorId?:string
  instructions?:string[];triggers?:string[];workRole?:WorkRole
  source?:string;state?:string;permissions?:string[];icon?:string;hue?:string;history?:any[];suggestions?:any[]
}
export type Install = Revision & {skill:string;user:string;userId?:string;kind?:string;state:string;version:string;permissions?:string[];time?:string;grantedById?:string;grantedBy?:string;expiresAt?:string;maxUses?:number;uses?:unknown[]}
export function mine(install:Install,user:{id:string;name:string}) {
  return install.userId ? install.userId===user.id : install.user===user.name
}
export function installState(i:Install,now=Date.now()) {
  if(i.state!=='已安装')return i.state
  if(i.expiresAt && !(Date.parse(i.expiresAt)>now))return '已过期'
  if(i.maxUses!=null && (i.uses?.length??0)>=i.maxUses)return '额度已用完'
  return i.state
}
export function installed(skill:Skill,installs:Install[],user:{id:string;name:string},now=Date.now()) {
  return installs.find(i=>i.skill===skill.id && mine(i,user) && installState(i,now)==='已安装' && i.version===skill.version && skill.state!=='已下架')
}
export function installRequest(s:Skill,agentId?:string) {
  return {...ref(s),version:s.version,permissions:[...(s.permissions || [])],...(agentId?{agentId}:{})}
}
export function costFields(cost:string,costUnit:string) {
  const raw=cost.trim(),unit=costUnit.trim()
  if (!raw && !unit) return {}
  if (!raw || Number(raw)<0 || !Number.isFinite(Number(raw)) || !unit) throw new Error('请同时填写非负成本和成本单位，或同时留空')
  return {cost:Number(raw),costUnit:unit}
}
