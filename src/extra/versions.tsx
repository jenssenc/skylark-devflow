import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import { CheckCheck, ClipboardCheck, GitCommitHorizontal, GitBranch, Pencil, Plus, Search, TriangleAlert } from 'lucide-react'
import { Alert, Input, Textarea } from '../ui'
import { useDevflow } from '../client'
import { Btn, Choice, Empty, Fact, Filter, Link, Missing, Modal, Pill, Refresh, ReqLink, Status, Tick, errorText, type Dismiss } from './common'
import { can, dateTime, iso, ref, versionSelection, type Revision } from './model'

type Signature = {by:string; time:string; noteRevision:number}
type Version = Revision & { name:string; state:string; date:string; note:string; noteRevision:number; confirmations?:Signature[]; signers?:string[]; noteHistory?:{note:string;noteRevision:number;confirmations:Signature[];by:string;time:string}[] }
type Popup = 'create'|'lookup'|'notes'|'confirm'|'gate'|'preview'|''
const archived = (v:Version)=>!['进行中','待发布'].includes(v.state)

// Restrict Markdown to readable text, headings, lists and code. Do not load user-supplied resources.
function Notes({text}:{text:string}) {
  return <div className="ex-notes"><Markdown allowedElements={['h1','h2','h3','h4','h5','h6','p','pre','code','strong','em','blockquote','ul','ol','li','br','hr','del']} unwrapDisallowed
    components={{h1:'h3',h2:'h3',h4:'h3',h5:'h3',h6:'h3'}}>{text}</Markdown></div>
}
export default function Versions() {
  const {data,project,user,id,navigate}=useDevflow()
  const [popup,open] = useState<Popup>('')
  const list = data.versions as Version[]
  // Pin the initially displayed version even if a new version arrives or this one is released.
  const [initial] = useState(()=>versionSelection(list,'')?.id)
  const v = versionSelection(list,id,initial)
  const manage = can(project!.role,'pm','release')
  const release = can(project!.role,'release')
  const confirmations = v?.confirmations?.filter(c=>c.noteRevision===v.noteRevision) || []
  const self = confirmations.some(c=>c.by===user!.name)
  const maySign = v?.signers?.length?v.signers.includes(user!.name):release
  const signed = confirmations.map(c=>c.by)
  const close=()=>open('')
  const select=(next:string)=>{close();navigate('versions',next)}
  const releases = data.releases.filter(r=>r.versionId===v?.id)
  return <main className="workspace ex-page">
    <div className="toolbar">{v && <Filter label="版本" items={list.map(x=>({label:x.name+' · '+x.state,value:x.id}))} value={v.id} onChange={select} all={false} width={160}/>}
      <span className="grow"/><Btn icon={Search} onClick={()=>open('lookup')}>代码反查</Btn>
      {manage && <Btn icon={Plus} variant="primary" onClick={()=>open('create')}>新建版本</Btn>}<Refresh/>
    </div>
    {v?<section className="notice panel"><div className="row wrap"><TriangleAlert size={22} className="orange"/><h1>发布须知</h1>
      <Pill hue="orange">{archived(v)?'已归档':'上线前必须完成'}</Pill><span className="grow"/>
      {manage && <Btn icon={GitBranch} onClick={()=>open('preview')}>版本预演</Btn>}
      <Btn icon={ClipboardCheck} onClick={()=>open('gate')}>发布检查</Btn>
      {!archived(v) && release && <Btn icon={Pencil} onClick={()=>open('notes')}>编辑发布须知</Btn>}
    </div>
    <div className="row wrap ex-signatures"><small>计划发布 {dateTime(v.date)} · 须知修订 {v.noteRevision || 0}</small>
      {!!v.note && <small>已确认 {signed.join('、') || '暂无'} · 签收要求 {v.signers?.join('、') || '至少一位发布负责人或管理员'}</small>}
      {!archived(v) && !!v.note && maySign && !self && <Link onClick={()=>open('confirm')}>确认须知</Link>}</div>
    {v.note?<Notes text={v.note}/>:<p>该版本还没有发布须知，请记录发布顺序、验收方法和回退步骤。</p>}
    {!!v.noteHistory?.length && <details><summary>历史修订 · {v.noteHistory.length}</summary>{v.noteHistory.toReversed().map(h=><details key={h.noteRevision}><summary>修订 {h.noteRevision} · {h.by} · {dateTime(h.time)}</summary>
      <small>已确认 {h.confirmations?.map(c=>c.by).join('、') || '暂无'}</small><Notes text={h.note}/></details>)}</details>}
    {releases.map(r=><section key={r.id} className="ex-record"><h3>发布登记 · {r.build}</h3><small>{r.by} · {dateTime(r.time)} · 须知修订 {r.noteRevision}</small>
      <Fact label="用户可见">{r.visibleAt?dateTime(r.visibleAt):'未记录'}</Fact>{r.audience && <Fact label="覆盖人群">{r.audience}</Fact>}{r.flags && <Fact label="开关">{r.flags}</Fact>}
      <details><summary>发布范围与交付依据 · {r.requirements?.length || 0} 条需求</summary>
        {r.details?.map((req:any)=><section key={req.id}><ReqLink id={req.id} full/>
          {data.proposals.some(i=>i.id===req.source) && <>　<Link onClick={()=>navigate('ideas',req.source)}>提案复盘 {req.source}</Link></>}
          {req.tasks.map((t:any)=><section className="ex-record" key={t.id}><b><ReqLink id={req.id} task={t.id}/> · {t.title}</b><small>提交 {t.code || '未记录'} · 构建 {t.build || '未记录'}</small>
            <Fact label="交付依据">{t.delivery?.evidence || '未记录'}</Fact><Fact label="独立验证">{t.delivery?.tester} · {t.delivery?.verdict || '未记录'}</Fact></section>)}</section>)}
        {r.bugs?.map((b:any)=><section className="ex-record" key={b.id}><Link arrow onClick={()=>navigate('bugs',b.id)}>{b.id} · {b.title}</Link><small>登记时 {b.state}{b.block?' · 阻塞项':''}</small>
          {b.fix && <Fact label="修复与复测">{b.fix.code} · {b.fix.build} · {b.fix.tester} · {b.fix.verdict}</Fact>}</section>)}
      </details>
    </section>)}
    </section>:id?<Missing close={()=>select('')}/>:<div className="panel"><Empty title="尚无版本" icon={GitBranch} detail="由产品或发布负责人创建版本后，即可排期并维护发布须知。" action="新建版本" onClick={manage?()=>open('create'):undefined}/></div>}
    {popup==='create' && <Create close={close} select={select}/>}
    {popup==='lookup' && <Lookup close={close} select={select}/>}
    {v && (popup==='notes' || popup==='confirm') && <Edit key={v.id} current={v} sign={popup==='confirm'} close={close}/>}
    {v && popup==='gate' && <Gate key={v.id} current={v} close={close} release={release} confirm={!!v.note && maySign && !self} open={open}/>}
    {v && popup==='preview' && <Preview key={v.id} version={v} close={close}/>}
  </main>
}
function Create({close,select}:Dismiss & {select:(next:string)=>void}) {
  const {act,data,notify}=useDevflow()
  return <Modal title="新建版本" submit="新建版本" close={close} onSubmit={async (f,_,form)=>{
    const v=await act('version.create',{name:f.name,date:iso(f.date),note:f.note,signers:form.getAll('signers')})
    notify('已新建 '+v.name);select(v.id)
  }}>
    <Input name="name" label="版本号" required placeholder="例如 1.8.0" maxLength={80}/>
    <Input name="date" label="计划发布时间（北京时间）" type="datetime-local" required/>
    <Textarea name="note" label="发布须知" placeholder="本次迭代的目标、验证顺序和回退路径" rows={4} maxLength={64000}/>
    <details><summary>指定须知签收人</summary><small>不指定时，至少一位发布负责人或管理员需确认。指定后需全员确认。</small>
      <div className="pair">{data.members.filter(m=>m.kind==='human' && !m.example).map(m=><Tick key={m.id} name="signers" value={m.name} label={m.name}/>)}</div></details>
  </Modal>
}
function Edit({current,sign,close}:Dismiss & {current:Version;sign:boolean}) {
  const {act,notify,user}=useDevflow()
  const [v,set]=useState(current)
  const [text,write]=useState(v.note || '')
  return <Modal title={sign?'确认发布须知':'编辑发布须知'} submit={sign?'本人确认':'保存须知'} close={close} revision={v.revision} current={current.revision} onReload={()=>{set(current);write(current.note)}} key={v.revision}
    onSubmit={async f=>{
      if (sign && !f.read) throw new Error('请先阅读并核对发布须知')
      await act(sign?'version.confirm':'version.notes',sign?{...ref(v),noteRevision:v.noteRevision}:{...ref(v),note:text})
      notify(sign?'已确认当前修订':'发布须知已更新，请重新确认');close()
    }}>
    <Fact label="当前版本">{v.name} · 修订 {v.noteRevision}</Fact>
    {sign?<><Notes text={v.note}/><Tick label={user!.name+' 已阅读须知并核对回退方案'} name="read" required/></>:<>
      <Textarea name="note" label="发布须知" required rows={10} maxLength={64000} value={text} onChange={e=>write(e.target.value)} placeholder="按执行顺序列出检查与回退步骤，支持 Markdown"/>
      <details><summary>预览修订 {v.noteRevision+1}</summary><Notes text={text}/></details>
      <Alert title="须知将生成新修订" tone="warning">原签收记录会保留，保存后需重新确认。</Alert></>}
    {v.revision!==current.revision && <details><summary>对照最新须知</summary><Notes text={current.note}/></details>}
  </Modal>
}
function Lookup({close,select}:Dismiss & {select:(next:string)=>void}) {
  const {act,navigate}=useDevflow()
  const [matches,set]=useState<any[]>()
  return <Modal title="代码反查" submit="查询" close={close} cancel="完成" onSubmit={async f=>set((await act('version.lookup',{code:f.code})).matches)}>
    <Input label="提交标识" name="code" required maxLength={256} placeholder="输入完整提交编号" onChange={()=>set(undefined)}/>
    {matches?.map((m,i)=><div className="ref" key={i}><div className="row wrap"><GitCommitHorizontal size={16}/>{m.code}
      {m.version && <Link arrow onClick={()=>select(m.version)}>{m.version}</Link>}</div>
      <b>{m.bug || m.task} · {m.title}</b><small>构建 {m.build || '未记录'} · 第 {m.round ?? '—'} 轮 · {m.releaseBuild?'发布构建 '+m.releaseBuild:'无对应发布记录'}</small>
      {m.bug && <Link arrow onClick={()=>navigate('bugs',m.bug)}>查看缺陷 {m.bug}</Link>}
      {m.task && <ReqLink id={m.req} task={m.task}/>}<ReqLink id={m.req} full/></div>)}
    {matches?.length===0 && <p>未找到关联记录，请核对提交标识。</p>}
  </Modal>
}
type GateResult = {ready:boolean;archived?:boolean; checks:{key:string;label:string;ok:boolean;detail:string;ids:string[]}[]; requirements:string[]; scopeRevision:string; noteRevision:number}
function Gate({current,close,release,confirm,open}:Dismiss & {current:Version;release:boolean;confirm:boolean;open:(p:Popup)=>void}) {
  const {act,notify,navigate,data} = useDevflow()
  const [result,set] = useState<GateResult>()
  const [error,fail] = useState('')
  const [v,setVersion] = useState(current)
  const requested = useRef(false)
  async function check() {
    setVersion(current);set(undefined);fail('')
    try {set(await act('version.check',{id:current.id}))} catch (err) {fail(errorText(err))}
  }
  useEffect(()=>{if(!requested.current){requested.current=true;void check()}},[])
  const allow = release && result?.ready && !archived(v)
  return <Modal title="发布检查" key={v.revision} close={close} submit={allow?'登记上线':''} cancel="返回版本" revision={v.revision} current={current.revision} onReload={check}
    extra={<><Btn onClick={check} disabled={!error && !result}>重新检查</Btn>{confirm && !archived(current) && <Btn icon={CheckCheck} onClick={()=>open('confirm')}>确认须知</Btn>}</>}
    onSubmit={async f=>{
      if (!allow || !result) return
      if (!f.rollback || !f.published) throw new Error('请核对实际发布事实和回退步骤')
      const r = await act('version.release',{...ref(v),build:f.build,scopeRevision:result.scopeRevision,requirements:result.requirements,noteRevision:result.noteRevision,
        visibleAt:f.visibleAt?iso(f.visibleAt):undefined,audience:f.audience,flags:f.flags})
      notify('已登记 '+r.version+' · '+r.build);close();navigate('versions',v.id)
    }}>
    {error?<Alert title="读取检查结果失败" tone="danger">{error}</Alert>:!result?<p role="status">正在核对发布条件…</p>:<>
      <Alert title={result.archived?'已归档 · 登记时的检查结果':archived(v)?'已归档 · 当前检查仅供参考':result.ready?'发布条件已满足':'仍有事项阻止发布'} tone={result.ready?'success':archived(v)?'info':'warning'}>版本 {v.name} · {result.requirements.length} 条需求 · 须知修订 {result.noteRevision}</Alert>
      {result.checks.map(c=><div key={c.key}><div className="row wrap"><Status state={c.ok?'已通过':'待完善'}/><b>{c.label}</b></div><small>{c.detail}</small>
        {!!c.ids.length && <details open={!c.ok && c.ids.length<=5}><summary>关联记录 · {c.ids.length}</summary><div className="row wrap">{c.ids.map(id=>{
          const bug=c.key==='bugs' && data.bugs.find(b=>b.id===id)
          return <Link key={id} arrow onClick={()=>navigate(bug?'bugs':'detail',id)}>{bug?id+' · '+bug.title:id}</Link>
        })}</div></details>}</div>)}
      {allow && <><Input name="build" label="实际发布构建" required maxLength={256}/>
        <details><summary>可见时间与覆盖范围</summary><div className="fields"><Input type="datetime-local" label="用户可见时间（北京时间）" name="visibleAt"/><Input name="audience" label="覆盖人群"/><Input name="flags" label="开关状态"/></div></details>
        <Tick name="rollback" required label="已核对回退方案"/><Tick name="published" required label="已核对实际发布构建与范围，仅登记已发生的上线，不触发部署"/></>}
    </>}
  </Modal>
}
type Simulation = {
  before:GateResult;after:GateResult;executors:string[];dependencies:{task:string;dependsOn:string}[];unknown:string[]
  actual:{build:string;requirements:string[]}[];rollback?:{build:string;removed:string[];restored:string[]}
}
function Preview({version,close}:Dismiss & {version:Version}) {
  const {act,data}=useDevflow()
  const [result,set] = useState<Simulation>()
  const scope = data.requirements.filter(r=>r.version===version.name)
  return <Modal title="版本预演" close={close} submit={result?'重新预演':'预演影响'} onSubmit={async (f,_,form)=>{
    set(await act('version.preview',{id:version.id,defer:form.getAll('defer'),replace:form.getAll('replace'),addExecutors:form.getAll('executors'),rollback:f.rollback}))
  }}>
    <Alert title={version.name+' · 只读预演'}>按当前项目记录试算。不会修改排期、执行人或发布登记。</Alert>
    <div className="fields" onChange={()=>set(undefined)}>
      {!!scope.length && <details><summary>延期或替换方案 · {scope.length} 条需求</summary>
        {scope.map(r=><div className="ex-record" key={r.id}><b>{r.id} · {r.title}</b><div className="pair"><Tick name="defer" label="延期" value={r.id}/><Tick name="replace" label="替换方案" value={r.id}/></div></div>)}
      </details>}
      <details><summary>增加执行者</summary><div className="pair">{data.members.map(m=><Tick key={m.id} name="executors" label={m.name} value={m.name}/>)}</div></details>
      <Choice label="回退目标" name="rollback" empty="不模拟回退" items={data.releases.map(r=>({value:r.id,label:r.version+' · '+r.build}))} onChange={()=>set(undefined)}/>
    </div>
    {result && <section className="fields"><div className="pair"><b>原计划 · {result.before.requirements.length} 条</b><b>预演 · {result.after.requirements.length} 条</b></div>
      {result.before.checks.map(c=>{const after=result.after.checks.find(x=>x.key===c.key);return <div key={c.key}><b>{c.label}</b><div className="pair"><small>{c.detail}</small><small>{after?.detail}</small></div></div>})}
      <Fact label="依赖">{result.dependencies.map(d=>d.task+' 依赖 '+d.dependsOn).join('、') || '未记录'}</Fact>
      <Fact label="实际构建">{result.actual.map(r=>r.build+' · '+r.requirements.join('、')).join('，') || '未登记'}</Fact>
      {!!result.executors.length && <Fact label="拟增加">{result.executors.join('、')}</Fact>}
      {result.rollback && <Fact label="回退影响">{result.rollback.build} · 移除 {result.rollback.removed.join('、') || '无'} · 恢复 {result.rollback.restored.join('、') || '无'}</Fact>}
      <Fact label="未知">{result.unknown.join('、')}</Fact>
    </section>}
  </Modal>
}
