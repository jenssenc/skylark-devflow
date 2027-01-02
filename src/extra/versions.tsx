import {DeliveryEvidence} from '../work/DeliveryEvidence'
import {useExpiry} from '../work/expiry'
import {permitsDuty} from '../roles'
import {Section,SectionLinks} from '../work/Section'
import { useEffect, useId, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import type { Root } from 'mdast'
import { ArrowUpRight, CheckCheck, ClipboardCheck, Clock3, GitCommitHorizontal, GitBranch, Pencil, Plus, Search, TriangleAlert } from 'lucide-react'
import { Alert, Input, Textarea } from '../ui'
import { command,useDevflow, usePageState } from '../client'
import { ReturnLink } from '../work/controls'
import {canWh} from '../workHours'
import { Btn, Choice, Empty, Fact, Filter, Link, Missing, Modal, Pill, Refresh, ReqLink, Status, Tick, errorText, type Dismiss } from './common'
import { can, dateTime, eligibleMember, iso, ref, versionSelection } from './model'

import { acceptsRelease, currentConfirmations, gateInputs, mayConfirm, releasePayload, versionControls, type GateResult, type RuntimeObservation, type StageAction, type Version } from './release-model'
import { Preview, ReleaseEvidence } from './version-preview'

type Popup = 'create'|'lookup'|'notes'|'confirm'|'gate'|'preview'|''|StageAction|{releaseId:string}

// Number a sequence of release sections for display only. Preserve explicitly numbered
// headings, source text, signed revisions, code blocks and archived evidence.
function releaseSteps() {
  return (root:Root)=>{
    const sections=root.children.filter(n=>n.type==='heading' && n.depth===2)
    if (sections.length<2 || !sections.every(n=>n.type==='heading' && n.children[0]?.type==='text' &&
      !/^(?:第.+步|[0-9一二三四五六七八九十]+[.、)） ]|step\s*\d)/i.test(n.children[0].value.trim()))) return
    sections.forEach((n,i)=>{if(n.type==='heading') n.children.unshift({type:'text',value:'第 '+(i+1)+' 步　'})})
  }
}
// Restrict Markdown to readable text, headings, lists and code. Do not load user-supplied resources.
function Notes({text}:{text:string}) {
  return <div className="ex-notes"><Markdown remarkPlugins={[releaseSteps]} allowedElements={['h1','h2','h3','h4','h5','h6','p','pre','code','strong','em','blockquote','ul','ol','li','br','hr','del']} unwrapDisallowed
    components={{h1:'h3',h2:'h3',h4:'h3',h5:'h3',h6:'h3'}}>{text}</Markdown></div>
}
export default function Versions() {
  const {data,project,user,id,navigate,can:permit}=useDevflow()
  const [popup,open] = usePageState<Popup>('versions.popup','')
  const [lookupCode,setLookupCode] = usePageState('versions.code','')
  const list = data.versions as Version[]
  // Pin the initially displayed version even if a new version arrives or this one is released.
  const [initial] = usePageState('versions.initial',()=>versionSelection(list,'')?.id)
  const record = data.releases.find(r=>r.id===id)
  const v = versionSelection(list,record?.versionId || id,initial)
  const manage = permit('version') && can(project!,'pm','release')
  const release = permit('publish') && permitsDuty(user!,'publish','release')
  const confirmations = v?currentConfirmations(v,data.members):[]
  const self = confirmations.some(c=>c.by===user!.name && (!c.byId || c.byId===user!.id))
  const maySign = v && mayConfirm(v,user!)
  const signed = confirmations.map(c=>c.by)
  const close=()=>{open('');setLookupCode('')}
  const select=(next:string)=>{close();navigate('versions',next)}
  const releases = data.releases.filter(r=>r.versionId===v?.id)
  const controls=v && versionControls(v,user!,releases,data.members)
  const selectedReleases = record?[record]:releases
  const phaseId=useId(),notesId=useId(),releaseListId=useId()
  const links:[string,string][]=[]
  if(selectedReleases.length)links.push([releaseListId,'发布登记 · '+selectedReleases.length])
  if(v?.history?.length)links.push([phaseId,'阶段记录 · '+v.history.length])
  if(v?.noteHistory?.length)links.push([notesId,'历史修订 · '+v.noteHistory.length])
  return <main className="workspace ex-page">
    <div className="toolbar version-tools"><ReturnLink/>{v && <Filter label="版本" items={list.map(x=>({label:x.name+' · '+x.state,value:x.id}))} value={v.id} onChange={select} all={false} width={232}/>}
      <span className="grow"/>{v && canWh(user,'wh_summary') && <Btn icon={Clock3} onClick={()=>navigate('wh-versions',v.name)}>版本投入</Btn>}<Btn icon={Search} onClick={()=>open('lookup')}>代码反查</Btn>
      {manage && <Btn icon={Plus} variant="primary" onClick={()=>open('create')}>新建版本</Btn>}<Refresh/>
    </div>
    {v?<section className="notice panel"><div className="row wrap"><TriangleAlert size={22} className="orange"/><h1>发布须知</h1><b className="version-target">项目版本 {v.name}</b>
      <Pill hue="orange">{acceptsRelease(v)?'上线前必须完成':v.state==='复盘'?'已归档':v.state}</Pill><span className="grow"/>
      {manage && <Btn icon={GitBranch} onClick={()=>open('preview')}>版本预演</Btn>}
      <Btn icon={ClipboardCheck} onClick={()=>open(record?{releaseId:record.id}:'gate')}>发布检查</Btn>
      {permit('version') && controls?.edit && <Btn icon={Pencil} onClick={()=>open('notes')}>编辑发布须知</Btn>}
    </div>
    <div className="row wrap ex-signatures"><small>计划发布 {dateTime(v.date)} · 须知修订 {v.noteRevision || 0}</small>
      {!!v.note && <small>已确认 {signed.join('、') || '暂无'} · 签收要求 {v.signers?.join('、') || '至少一位发布负责人或管理员'}</small>}
      {!!v.note && maySign && !self && <Link onClick={()=>open('confirm')}>确认须知</Link>}
      {permit('publish') && controls?.actions.map(a=><Link key={a.state} onClick={()=>open(a)}>{a.label}</Link>)}
    </div>
    {v.state==='已上线' && release && !controls?.repeatable && <small>{controls?.unavailable.length?'请先恢复原签收人的项目成员资格，再准备登记。缺少 '+controls.unavailable.join('、'):'缺少上次登记明细，暂不能准备下一次登记。'}</small>}
    {v.state==='待发布' && v.release && <small>上次构建 {v.build} 已登记。请核对新范围并重新签收本轮须知。</small>}
    {!!links.length&&<SectionLinks items={links}/>}
    {v.note?<Notes text={v.note}/>:<p>该版本还没有发布须知，请记录发布顺序、验收方法和回退步骤。</p>}
    {!!selectedReleases.length&&<Section title="发布登记" id={releaseListId}>
    {record && <div className="row wrap ex-signatures"><b>已定位构建 {record.build}</b><Link onClick={()=>select(v.id)}>查看全部登记 · {releases.length}</Link></div>}
    {selectedReleases.map(r=><section key={r.id} className="ex-record"><h3>发布登记 · {r.build}</h3><small>{r.by} · {dateTime(r.time)} · 须知修订 {r.noteRevision}</small>
      {r.reason && <Fact label="发布原因">{r.reason}</Fact>}
      <div className="row wrap"><Link onClick={()=>open({releaseId:r.id})}>查看登记时检查</Link>
        {r.previousRelease && releases.some(p=>p.id===r.previousRelease) && <Link arrow onClick={()=>select(r.previousRelease)}>上次发布</Link>}</div>
      <Fact label="用户可见">{r.visibleAt?dateTime(r.visibleAt):'未记录'}</Fact>{r.audience && <Fact label="覆盖人群">{r.audience}</Fact>}
      <ReleaseEvidence row={r}/>
      {r.rollbackChecked&&r.published&&<small>{r.by} 已核对本次回退方案、实际发布构建与范围</small>}
      <Section title="本次须知与签收"><small>须知修订 {r.noteRevision} · {r.signers?.join('、') || '发布负责人或管理员'}</small>
        {r.confirmations?.map((c:{by:string;time:string})=><Fact key={c.by} label={c.by}>{dateTime(c.time)}</Fact>)}
        <Notes text={r.note || '未留存须知'}/></Section>
      <Section title={<>发布范围与交付依据 · {r.requirements?.length || 0} 条需求</>}>
        {r.details?.map((req:any)=><section key={req.id}><b>{req.id} · {req.title}</b>　<ReqLink id={req.id}/>
          {req.acceptance?.by && <Fact label="产品验收">{req.acceptance.by} · {dateTime(req.acceptance.time)}</Fact>}
          {data.proposals.some(i=>i.id===req.source) && <>　<Link onClick={()=>navigate('ideas',req.source)}>提案复盘 {req.source}</Link></>}
          {req.tasks?.map((t:any)=><section className="ex-record" key={t.id}><b><ReqLink id={req.id} task={t.id}/> · {t.title}</b><small>提交 {t.code || '未记录'} · 构建 {t.build || '未记录'}</small>
            <Fact label="交付依据">{t.delivery?.evidence || '未记录'}</Fact><Fact label="独立验证">{t.delivery?.tester} · {t.delivery?.verdict || '未记录'}</Fact></section>)}</section>)}
        {r.bugs?.map((b:any)=><section className="ex-record" key={b.id}><Link arrow onClick={()=>navigate('bugs',b.id)}>{b.id} · {b.title}</Link><small>登记时 {b.state}{b.block?' · 阻塞项':''}</small>
          {b.fix && <Fact label="修复与复测">{b.fix.code} · {b.fix.build} · {b.fix.tester} · {b.fix.verdict}</Fact>}</section>)}
      </Section>
    </section>)}
    </Section>}
    {!!v.history?.length && <Section id={phaseId} title={<>阶段记录 · {v.history.length}</>}>
      {v.history.toReversed().map((entry,i)=><div key={i} className="ex-record"><b>{entry.from || '新建'} → {entry.to} {entry.build}</b>
        <small>{entry.by} · {dateTime(entry.time)}</small>{entry.reason && <span>{entry.reason}</span>}</div>)}
    </Section>}
    {!!v.noteHistory?.length && <Section id={notesId} title={<>历史修订 · {v.noteHistory.length}</>}>{v.noteHistory.toReversed().map(h=><Section key={h.noteRevision} title={<>修订 {h.noteRevision} · {h.by} · {dateTime(h.time)}</>}>
      <small>已确认 {h.confirmations?.map(c=>c.by).join('、') || '暂无'}</small><Notes text={h.note}/></Section>)}</Section>}
    </section>:id?<Missing close={()=>select('')}/>:<div className="panel"><Empty title="尚无版本" icon={GitBranch} detail="由产品或发布负责人创建版本后，即可排期并维护发布须知。" action="新建版本" onClick={manage?()=>open('create'):undefined}/></div>}
    {popup==='create' && <Create close={close} select={select}/>}
    {popup==='lookup' && <Lookup close={close} select={select} code={lookupCode} remember={setLookupCode}/>}
    {v && (popup==='notes' || popup==='confirm') && <Edit key={v.id} current={v} sign={popup==='confirm'} close={close}/>}
    {v && typeof popup==='object' && 'state' in popup && <Transition key={v.id} current={v} action={popup} close={close} select={select}/>}
    {v && (popup==='gate' || (typeof popup==='object' && 'releaseId' in popup)) && <Gate key={v.id} current={v} close={close} release={release}
      releaseId={typeof popup==='object'?popup.releaseId:undefined} confirm={!!v.note && !!maySign && !self} open={open}/>}
    {v && popup==='preview' && <Preview key={v.id} version={v} close={close}/>}
  </main>
}
function Create({close,select}:Dismiss & {select:(next:string)=>void}) {
  const {act,data,notify}=useDevflow()
  return <Modal title="新建版本" submit="新建版本" close={close} onSubmit={async (f,_,form)=>{
    const v=await act('version.create',{name:f.name,date:iso(f.date),state:f.state,note:f.note,signers:form.getAll('signers')})
    notify('已新建 '+v.name);select(v.id)
  }}>
    <div className="pair"><Input name="name" label="版本号" required placeholder="例如 1.8.0" maxLength={80}/>
      <Choice name="state" label="初始阶段" items={['进行中','草拟']}/></div>
    <Input name="date" label="计划发布时间（北京时间）" type="datetime-local" required/>
    <Textarea name="note" label="发布须知" placeholder="本次迭代的目标、验证顺序和回退路径" rows={4} maxLength={64000}/>
    <Section title="指定须知签收人"><small>不指定时，至少一位发布负责人或管理员需确认。指定后需全员确认。</small>
      <div className="pair">{data.members.filter(m=>m.kind==='human' && eligibleMember(m)).map(m=><Tick key={m.id} name="signers" value={m.name} label={m.name}/>)}</div></Section>
  </Modal>
}
function Transition({current,action,close,select}:Dismiss & {current:Version;action:StageAction;select:(id:string)=>void}) {
  const {act,notify}=useDevflow()
  const [v]=useState(current)
  return <Modal title={action.label} submit={'确认'+action.label} close={close} revision={v.revision} current={current.revision} onReload={close} onSubmit={async f=>{
    const updated=await act('version.transition',{...ref(v),state:action.state,reason:f.reason})
    notify(updated.name+' · '+updated.state);select(updated.id)
  }}>
    <Fact label="版本">{v.name} · {v.state} → {action.state}</Fact>
    <Alert title={action.label} tone={action.repeat || action.state==='复盘'?'warning':'info'}>{action.description}</Alert>
    {action.repeat && <Fact label="上次构建">{v.build}</Fact>}
    <Textarea rows={3} name="reason" label={action.repeat?'本次发布原因':'变更原因'} required={action.repeat} maxLength={2000}/>
  </Modal>
}
function Edit({current,sign,close}:Dismiss & {current:Version;sign:boolean}) {
  const {act,notify,user}=useDevflow()
  const [v,set]=useState(current)
  const [text,write]=useState(v.note || '')
  return <Modal title={sign?'确认发布须知':'编辑发布须知'} submit={sign?'本人确认':'保存须知'} dirty={!sign&&text!==(v.note||'')} close={close} revision={v.revision} current={current.revision} onReload={()=>{set(current);write(current.note||'')}} key={v.revision}
    onSubmit={async f=>{
      if (sign && !f.read) throw new Error('请先阅读并核对发布须知')
      await act(sign?'version.confirm':'version.notes',sign?{...ref(v),noteRevision:v.noteRevision}:{...ref(v),note:text})
      notify(sign?'已确认当前修订':'发布须知已更新，请重新确认');close()
    }}>
    <Fact label="当前版本">{v.name} · 修订 {v.noteRevision}</Fact>
    {sign?<><Notes text={v.note}/><Tick label={user!.name+' 已阅读须知并核对回退方案'} name="read" required/></>:<>
      <Textarea name="note" label="发布须知" required rows={10} maxLength={64000} value={text} onChange={e=>write(e.target.value)} placeholder="按执行顺序列出检查与回退步骤，支持 Markdown"/>
      <Section title={<>预览修订 {v.noteRevision+1}</>}><Notes text={text}/></Section>
      <Alert title="须知将生成新修订" tone="warning">原签收记录会保留，保存后需重新确认。</Alert></>}
    {v.revision!==current.revision && <Section title="对照最新须知"><Notes text={current.note}/></Section>}
  </Modal>
}
function Lookup({close,select,code,remember}:Dismiss & {select:(next:string)=>void;code:string;remember:(value:string)=>void}) {
  const {act,navigate}=useDevflow()
  const [matches,set]=useState<any[]>()
  const [restoring,restore]=useState(Boolean(code))
  const [error,fail]=useState('')
  const lookup=async (value:string)=>{
    fail('')
    const result=await act('version.lookup',{code:value})
    set(result.matches);remember(value)
  }
  const requested=useRef(false)
  useEffect(()=>{
    if(!code||requested.current)return
    requested.current=true
    void lookup(code).catch(reason=>fail(errorText(reason))).finally(()=>restore(false))
  },[])
  return <Modal title="代码反查" submit="查询" disabled={restoring} close={close} cancel="完成" onSubmit={form=>lookup(form.code)}>
    <Input label="提交标识" name="code" required maxLength={256} defaultValue={code} disabled={restoring} placeholder="输入完整提交编号" onChange={()=>{set(undefined);remember('');fail('')}}/>
    {restoring&&<p role="status" aria-busy="true">正在重新查询…</p>}
    {error&&<Alert tone="danger" title={error}/>}
    {matches?.map((m,i)=><div className="ref" key={[m.release,m.req,m.task,m.bug,m.round,i].join('/')}><div className="row wrap"><GitCommitHorizontal size={16}/>{m.code}
      {m.version && <Link arrow onClick={()=>select(m.release || m.version)}>{m.version}{m.releaseBuild && ' · '+m.releaseBuild}</Link>}</div>
      <b>{m.bug || m.task} · {m.title}</b><small>构建 {m.build || '未记录'} · 第 {m.round ?? '—'} 轮 · {m.releaseBuild?'已登记发布':'无对应发布记录'}</small>
      {m.bug && <Link arrow onClick={()=>navigate('bugs',m.bug)}>查看缺陷 {m.bug}</Link>}
      {m.task && <ReqLink id={m.req} task={m.task}/>}<ReqLink id={m.req} full/></div>)}
    {matches?.length===0 && <p>未找到关联记录，请核对提交标识。</p>}
  </Modal>
}
type Rollout=NonNullable<GateResult['rollouts']>[number]
const actions={merge:'合入目标分支',release:'生产部署',rollback:'恢复先前版本'}
const readings={passed:'通过',failed:'失败',unknown:'待核实'}
function RuntimeResult({label,sample}:{label:string,sample:RuntimeObservation}){
  return <small>{label} {sample.build} · 健康检查{readings[sample.health]} · 业务探针{readings[sample.probe]} · {dateTime(sample.at)}</small>
}
function ApprovalStatus({row,decide}:{row:Rollout,decide:(row:Rollout)=>void}){
  const {approval,lastResult,observations:o}=row
  const now=useExpiry([approval?.expiresAt,row.grantExpiresAt])
  const expired=!!approval&&!(Date.parse(approval.expiresAt)>now)
  const reason=row.reason||(row.grantExpiresAt&&Date.parse(row.grantExpiresAt)<=now?'发布委托已到期，请重新检查。':'')
  return <Fact label={row.id+' · '+(o?.rollback&&!approval?'托管发布':actions[row.action])}>
    {row.environment} · 候选构建 {row.build}
    {o&&<>
      <small>产品签收 {o.acceptedAt?dateTime(o.acceptedAt):'待核实'} · 发布登记 {o.registeredAt?dateTime(o.registeredAt):'未登记'} · 用户可见 {o.visibleAt?dateTime(o.visibleAt):'未记录'}</small>
      {o.deployment?<RuntimeResult label="部署回读" sample={o.deployment}/>:<small>暂无生产部署回执</small>}
      {o.rollback&&<RuntimeResult label="回退回读" sample={o.rollback}/>}
    </>}
    <small>候选运行 {row.runId}</small>
    {lastResult&&<small>{dateTime(lastResult.at)} · {actions[lastResult.action]} · {{confirmed:'已核对本次操作回执',absent:'来源确认未执行',review:'原操作结果需复核'}[lastResult.state]}</small>}
    {lastResult?.operationId&&<small>回执操作号 {lastResult.operationId}</small>}
    {approval?<>
      {approval.revoked?'已撤销':expired?'批准已到期':approval.started?'已保留操作号':'已批准至 '+dateTime(approval.expiresAt)}
      {approval.started?<small>{approval.operationId&&<>本次操作号 {approval.operationId}<br/></>}核对原操作号与实际运行结果，避免重复执行。</small>:
        expired?<small>请重新检查后核对是否需要再次批准。</small>:
        !approval.revoked&&!reason&&<small>等待独立发布端按本次批准接续。</small>}
      {!approval.revoked&&reason&&<small>{reason}</small>}
      {!expired&&!approval.revoked&&<Link onClick={()=>decide(row)}>撤销批准</Link>}
    </>:reason?<small>{reason}</small>:<Link onClick={()=>decide(row)}>核对并批准</Link>}
  </Fact>
}
function RolloutApproval({version,row,close,done}:Dismiss&{version:Version,row:Rollout,done:()=>void}){
  const {approval,action,scopeRevision,runId}=row
  const now=useExpiry([row.grantExpiresAt])
  const grantEnded=!!row.grantExpiresAt&&Date.parse(row.grantExpiresAt)<=now
  return <Modal title={(approval?'撤销批准 · ':'单项批准 · ')+actions[action]} close={close}
    submit={approval?'撤销批准':'仅批准本次操作'} disabled={!approval&&grantEnded} danger={!!approval||action!=='merge'} onSubmit={f=>{
      const reference={...ref(version),runId}
      if(approval)return command('version.revokeRollout',{...reference,approvalId:approval.id},done)
      if(!f.checked)throw Error('请核对当前候选和执行范围')
      const expiresAt=iso(f.expiresAt)
      if(Date.parse(expiresAt)<=Date.now())throw Error('批准有效期须晚于当前时间')
      if(row.grantExpiresAt&&Date.parse(expiresAt)>Date.parse(row.grantExpiresAt))throw Error('批准有效期不能超过发布委托的有效期')
      return command('version.approveRollout',{...reference,scopeRevision,action,checked:true,expiresAt,
        ...(action==='release'&&{backup:f.backup,rollbackBuild:f.rollbackBuild,rollbackCode:f.rollbackCode})},done)
    }}>
    <Fact label="发布范围">{version.name} · {row.id} · {row.target} · {row.environment}</Fact>
    <Fact label="已签收构建">{row.build}<small>{row.code}</small></Fact>
    <Fact label="候选运行">{runId}</Fact>
    {approval?<Alert tone="warning" title="停止授予新的执行权">{approval.started?'执行端已保留操作号。撤销后仍须核对外部作业和实际运行版本。':'撤销后需重新批准才能开始。'}</Alert>:<div className="fields">
      {action==='release'&&<><Input label="已核实备份编号" name="backup" maxLength={128} required/>
        <Input label="可恢复的构建" name="rollbackBuild" maxLength={128} required/>
        <Input label="恢复版本完整提交号" name="rollbackCode" maxLength={64} required/></>}
      {action==='rollback'&&<Fact label="恢复构建">{row.rollbackBuild}</Fact>}
      <Input type="datetime-local" label="批准有效期（北京时间）" name="expiresAt" required/>
      {row.grantExpiresAt&&<small>{grantEnded?'发布委托已到期，请返回重新检查。':'最晚可批准至 '+dateTime(row.grantExpiresAt)+'（北京时间）'}</small>}
      <Tick name="checked" required label={action==='merge'?'已核对合入目标、实际提交和审查结果':'已核对环境、版本、备份可恢复性与数据兼容性'}/>
      <small>批准只对本次操作有效。外部执行端回传实际结果后，才可继续检查。</small>
    </div>}
  </Modal>
}
function Gate({current,close,release,releaseId,confirm,open}:Dismiss & {current:Version;release:boolean;releaseId?:string;confirm:boolean;open:(p:Popup)=>void}) {
  const {act,notify,navigate,data,visit} = useDevflow()
  // Announce a changed destination within the active dialog, beside its actions.
  const [origin,clearOrigin]=useState(()=>visit.position?.gate)
  const [result,set] = useState<GateResult>()
  const [approval,decide]=useState<Rollout>()
  const [error,fail] = useState('')
  const [v,setVersion] = useState(current)
  const inputs=gateInputs(current,data)
  const [checkedInputs,remember]=useState(inputs)
  const changed=!!result && (!result.archived || !!result.rollouts?.length) && checkedInputs!==inputs
  const [draft,update]=useState<Record<string,string>>({})
  const input=(name:string)=>({name,value:draft[name] ?? '',onChange:(e:{target:{value:string}})=>update(d=>({...d,[name]:e.target.value}))})
  const requested = useRef(false)
  const checkId=useId()
  async function check() {
    if(result||error)clearOrigin(undefined)
    setVersion(current);remember(inputs);set(undefined);fail('')
    try {set(await act('version.check',{id:current.id,releaseId}))} catch (err) {fail(errorText(err))}
  }
  useEffect(()=>{if(!requested.current){requested.current=true;void check()}},[])
  const allow = release && !releaseId && result?.ready && !result.archived && acceptsRelease(v)
  // Archived checks stay read-only even when every check passed.
  const group=result?.checks.find(c=>c.key===origin?.key)
  const returnHint=result&&origin?.id&&!group?.ids.includes(origin.id)
    ? group?.ids.length?'原检查项已变化，已定位到相邻项。':'原检查项已变化，已回到「重新检查」。'
    : ''
  const failedChecks=result?.checks.filter(check=>!check.ok)??[]
  const runtimeGap=!result?.archived&&result?.checks.find(c=>c.key==='runtime'&&!c.ok)?.detail
  if(approval)return <RolloutApproval version={v} row={approval} close={()=>decide(undefined)} done={()=>{decide(undefined);void check()}}/>
  return <Modal size="wide" title="发布检查" key={v.revision} close={close} disabled={changed} submit={allow?'登记上线':''} cancel="返回版本" revision={v.revision} current={current.revision} onReload={()=>{update({});void check()}}
    extra={<><small role="status" className="gate-return">{returnHint}</small><Btn data-recheck="" onClick={check} disabled={!error && !result}>重新检查</Btn>{confirm && !releaseId && acceptsRelease(current) && <Btn icon={CheckCheck} onClick={()=>open('confirm')}>确认须知</Btn>}</>}
    onSubmit={async f=>{
      if (!allow || !result || changed) return
      const r = await act('version.release',releasePayload(v,result,data.releases,f))
      notify('已登记 '+r.version+' · '+r.build);close();navigate('versions',v.id)
    }}>
    {error?<Alert title="读取检查结果失败" tone="danger">{error}</Alert>:!result?<p role="status" aria-busy="true">正在核对发布条件…</p>:<>
      {changed?<Alert tone="warning" title="发布条件有变化">相关工作或签收成员已更新，以下为上次结果。请重新检查并再次核对范围。</Alert>:
        <Alert title={result.archived?'已归档 · 登记时的检查结果':!acceptsRelease(v)?v.state+' · 当前检查仅供参考':result.ready?'发布条件已满足':'仍有事项阻止发布'} tone={result.ready?'success':!acceptsRelease(v) || result.archived?'info':'warning'}>
          <span className="gate-meta">版本 {v.name}{result.build && ' · '+result.build} · {result.requirements.length} 条需求 · 须知修订 {result.noteRevision}</span>
          {failedChecks.length>0&&<span className="gate-gaps"><span>未通过</span>{failedChecks.map(c=><span key={c.key} className="gate-gap-pill">{c.label}</span>)}</span>}
          {runtimeGap&&<span className="gate-meta">{runtimeGap}</span>}
        </Alert>}
      {!changed&&!result.archived&&data.requirements.filter(req=>req.version===v.name&&req.executionSummary?.hosted?.length).map(req=>
        <Fact key={req.id} label={req.id+' · 交付记录'}><DeliveryEvidence summary={req.executionSummary!} hostedOnly/></Fact>)}
      {!changed&&result.archived&&!!result.rollouts?.length&&<b>当前托管结果</b>}
      {!changed&&result.rollouts?.map(row=><ApprovalStatus key={row.runId} row={row} decide={decide}/>)}
      {allow && <><SectionLinks items={[[checkId,'核对发布范围与检查结果']]}/>
        <Input {...input('build')} label="实际发布构建" required maxLength={256}/>
        <Section title="可见时间与覆盖范围">
          <Input type="datetime-local" label="用户可见时间（北京时间）" {...input('visibleAt')}/>
          <div className="df-columns"><Input {...input('audience')} label="覆盖人群" maxLength={1000}/><Input {...input('flags')} label="开关状态" maxLength={1000}/>
            <Textarea {...input('migration')} label="迁移依据" maxLength={8000} rows={2}/><Textarea {...input('rollbackEvidence')} label="回退依据" maxLength={8000} rows={2}/></div>
        </Section>
        <Tick name="rollback" required label="已核对回退方案"/><Tick name="published" required label="已核对实际发布构建与范围，仅登记已发生的上线，不触发部署"/></>}
      <Section id={checkId} className="gate-section" title="检查结果"><CheckDetails result={result}/></Section>
      {!allow && release && !releaseId && !result.archived && acceptsRelease(v) && <div className="gate-rollback">
        <Tick name="rollback" label="已核对回退方案"/><small>本次核对仅供检查，重新检查后需再次确认。</small>
      </div>}
    </>}
  </Modal>
}

function CheckDetails({result}:{result:GateResult}) {
  const {data,navigate}=useDevflow()
  const acceptance=result.checks.find(c=>c.key==='acceptance')
  const unresolved=acceptance?.ids ?? []
  // Use the check snapshot, even if a live update has since moved a requirement.
  const classified=new Set(acceptance?.recheckIds)
  const recheck=unresolved.filter(id=>classified.has(id))
  const waiting=unresolved.filter(id=>!classified.has(id))
  const combined=!!unresolved.length && !acceptance?.recheckIds
  const blocked=result.checks.find(c=>c.key==='bugs')?.ids ?? []
  const bugs=new Map(data.bugs.map(b=>[b.id,b]))
  const titles=new Map<string,string>()
  for(const r of data.requirements){
    titles.set(r.id,r.title)
    for(const task of r.tasks??[])titles.set(task.id,task.title)
  }
  const passedCount=result.checks.filter(c=>c.ok).length
  const totalCount=result.checks.length
  const sortedChecks=result.checks.toSorted((a,b)=>Number(a.ok)-Number(b.ok))
  const simpleChecks=sortedChecks.filter(c=>!c.ids.length && !(c.key==='bugs' && blocked.length))
  const detailChecks=sortedChecks.filter(c=>c.ids.length>0 && !(c.key==='bugs' && blocked.length))
  const itemRow=(id:string,title:string|undefined,onClick:()=>void)=>(
    <button type="button" key={id} className="gate-item" data-gate-id={id}
      onClick={event=>{event.currentTarget.focus({preventScroll:true});onClick()}}>
      <span className="gate-item-id">{id}</span>
      {title && <><span className="gate-item-sep"> · </span><span className="gate-item-title">{title}</span></>}
      <ArrowUpRight size={14} className="gate-item-arrow" aria-hidden/>
    </button>
  )
  const links=(ids:string[])=>ids.map(id=>itemRow(id,titles.get(id),()=>navigate('detail',id)))
  return <div className="gate-body">
    <div className="gate-kpis">
      <div className={'gate-kpi'+(waiting.length?' is-warn':' is-ok')}>
        <span className="gate-kpi-label">{combined?'待验收或复核':'待验收'}</span>
        <strong className="gate-kpi-value">{waiting.length} 条需求</strong>
      </div>
      {!!recheck.length && <div className="gate-kpi is-warn">
        <span className="gate-kpi-label">需复核签收</span>
        <strong className="gate-kpi-value">{recheck.length} 条需求</strong>
      </div>}
      <div className={'gate-kpi'+(blocked.length?' is-danger':' is-ok')}>
        <span className="gate-kpi-label">阻塞 Bug</span>
        <strong className="gate-kpi-value">{blocked.length} 个</strong>
      </div>
      <div className={'gate-kpi'+(passedCount===totalCount?' is-ok':'')}>
        <span className="gate-kpi-label">检查项通过</span>
        <strong className="gate-kpi-value">{passedCount} / {totalCount} 项</strong>
      </div>
    </div>

    {!!simpleChecks.length && <div className="gate-summary-list">
      {simpleChecks.map(c=><div key={c.key} className="gate-summary-row">
        <div className="gate-summary-main"><Status state={c.ok?'已通过':'待完善'}/><b>{c.label}</b></div>
        <span className="gate-summary-detail">{c.detail}</span>
      </div>)}
    </div>}

    <div className="gate-cards">
      {!!blocked.length && <section className="gate-card is-blocker">
        <div className="gate-card-head">
          <div className="gate-card-title"><Status state="待完善"/><b>阻塞缺陷</b></div>
          <span className="gate-card-count">{blocked.length} 个</span>
        </div>
        <div className="gate-list" data-gate-group="bugs">
          {blocked.map(id=>itemRow(id,bugs.get(id)?.title,()=>navigate('bugs',id)))}
        </div>
      </section>}

      {detailChecks.map(c=>{
        const label=c.ids.length && c.key==='acceptance'?'尚未通过 '+c.ids.length+' 条':
          c.ids.length && c.key==='evidence'?'缺少有效验证 '+c.ids.length+' 项':c.detail
        const summary=<><span className="gate-card-title"><Status state={c.ok?'已通过':'待完善'}/><b>{c.label}</b></span><span className="gate-card-count">{label}</span></>
        return <Section key={c.key} className="gate-card" title={summary}>
          <div className="gate-list" data-gate-group={c.key}>{c.key==='acceptance' && recheck.length ? <>
            <div className="gate-subhead">
              <b>需复核签收 · {recheck.length}</b>
              <small>这些需求已标记为已验收或已上线，本次检查未能确认签收有效。</small>
            </div>
            {links(recheck)}
            {!!waiting.length && <>
              <div className="gate-subhead"><b>待验收 · {waiting.length}</b></div>
              {links(waiting)}
            </>}
          </> : links(c.ids)}</div>
        </Section>
      })}
    </div>
  </div>
}
