import { useState } from 'react'
import { Blocks, ChartNoAxesColumn, ClipboardCheck, Code2, Files, Package, PackageCheck, PackagePlus, Plus, Rocket, Tags, type LucideIcon } from 'lucide-react'
import { useDevflow } from '../client'
import { useExpiry } from '../work/expiry'
import { Alert, Input, Textarea } from '../ui'
import { Btn, Choice, command, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, Refresh, SearchBox, Status, Tick, Who, type Dismiss } from './common'
import { activeGrants, can, dateTime, installed, installState, installRequest, iso, matches, mine, ref, terms, unique, type Install, type Skill } from './model'
import { Improve, Stats, Usage } from './skill-activity'

const icons:Record<string,LucideIcon> = {Code2,Blocks,Files,ChartNoAxesColumn,ClipboardCheck,Rocket,开发:Code2,通用:Blocks,产品:ChartNoAxesColumn,测试:ClipboardCheck,发布:Rocket}
const colors:Record<string,string>={开发:'jade',通用:'blue',产品:'jade',测试:'orange',发布:'blue'}
const color=(s:Skill)=>s.hue || (Object.hasOwn(colors,s.type)?colors[s.type]:'violet')
const permissions=(s:{permissions?:string[]})=>s.permissions?.join('、') || '无额外能力'
const filters = {q:'',type:'',scope:''}
type Detail = 'detail'|'install'|'grant'|'edit'|'disable'|'enable'|'rollback'|'revoke'|'use'|'stats'|'suggest'|'decision'|'replay'
type CatalogSkill = Skill & {shared?:boolean;listed?:boolean;builtin?:boolean;instructions?:string[]}
export default function Skills() {
  const {data,id,navigate,project,user,can:permit}=useDevflow()
  const now=useExpiry([...data.installs,...data.agents].map(row=>row.expiresAt))
  const [popup,open] = useState('')
  const [f,set] = useState(filters)
  const [initial,start] = useState<{id:string;view:Detail}>()
  const skills = data.skills as CatalogSkill[]
  const current = skills.find(s=>s.id===id)??skills.find(s=>s.slug===id)
  const scope = (s:Skill)=>s.scope==='全局'?'全局':project!.name
  const rows=skills.filter(s=>matches(f.q,s.name,s.desc,s.author,s.slug,s.source,s.instructions?.join(' ')) && (!f.scope || s.scope===f.scope) && (!f.type || s.type===f.type))
  const projectOnly=f.scope==='项目' && !f.q.trim() && !f.type
  const common = skills.find(s=>s.slug==='workspace' && s.state!=='已下架')
  const editor=permit('author')&&can(project!.role,'pm','dev','qa','release')
  const go=(s:Skill,view:Detail='detail')=>{start({id:s.id,view});navigate('skills',s.id)}
  const close=()=>{open('');start(undefined);if(id) navigate('skills')}
  const inspect=(s:Skill)=>go(s,installed(s,data.installs,user!,now)?'detail':'install')
  return <main className="workspace ex-page">
    <div className="heading"><h1>Skill 管理<span className="counter">{rows.length}</span></h1>
      <div className="row gap"><Btn icon={Tags} onClick={()=>open('types')}>类型管理</Btn>
        {editor && <Btn variant="primary" icon={Plus} onClick={()=>open('new')}>创建 Skill</Btn>}</div></div>
    <section className="panel intro row wrap"><span className="tile blue"><Package size={24}/></span><div><h3>云雀通用 Skill</h3>
      <small>{common?'基础操作说明随项目提供。项目 Skill 单独授权，定时检查由开发人员确认后开启。':'当前项目尚无可安装的通用 Skill。可在下方查看已有技能。'}</small></div>
      <span className="grow"/>{permit('skill')&&common && <Btn icon={PackagePlus} onClick={()=>inspect(common)}>{installed(common,data.installs,user!,now)?'管理通用 Skill':'安装通用 Skill'}</Btn>}
    </section>
    <div className="toolbar"><SearchBox label="搜索名称、说明、维护人或仓库" value={f.q} onChange={q=>set({...f,q})}/>
      <Filter label="全部类型" items={unique([...data.skillTypes,...skills.map(s=>s.type)])} value={f.type} onChange={type=>set({...f,type})}/>
      <Filter label="全部来源" items={['全局',{value:'项目',label:project!.name}]} value={f.scope} onChange={scope=>set({...f,scope})}/>
      <span className="grow"/><small>全局与本项目</small><Refresh/></div>
    <div className="skillgrid">{rows.map(s=>{
      const Icon = Object.hasOwn(icons,s.icon || s.type)?icons[s.icon || s.type]:Blocks
      const active=installed(s,data.installs,user!,now)
      const disabled=s.state==='已下架'
      return <section className="panel skillcard" key={s.id}><button className="skillinfo" onClick={()=>go(s)}>
        <div className="row"><span className={'tile '+color(s)}><Icon size={21}/></span><div className="skilltitle"><b>{s.name}</b><small>{scope(s)} · {s.slug}</small></div>
          <span className="grow"/><Pill hue={color(s)}>{s.type}</Pill></div><p>{s.desc}</p></button>
        <div className="row"><Who name={s.author}/><span className="grow"/>{disabled?<Status state="已下架"/>:permit('skill')&&<Btn icon={active?PackageCheck:PackagePlus} size="sm" className="installBtn" onClick={()=>inspect(s)}>{active?'已安装':'安装'}</Btn>}</div>
      </section>
    })}</div>
    {!rows.length && (skills.length && !projectOnly?<Empty onClick={()=>set(filters)}/>:<Empty icon={Blocks} title={projectOnly?'暂无项目 Skill':'暂无 Skill'} detail="创建后可供成员核对当前版本和授权范围。" action="创建 Skill" onClick={editor?()=>open('new'):undefined}/>)}
    {popup==='types' && <Types editor={editor} close={close}/>}
    {popup==='new' && <Edit close={close} done={()=>{set(filters);close()}}/>}
    {id && (current?<Details key={current.id} current={current} now={now} initial={initial?.id===id?initial.view:'detail'} close={close}/>:<Missing close={close}/>)}
  </main>
}
function Types({close,editor}:Dismiss & {editor:boolean}) {
  const {data,notify}=useDevflow()
  return <Modal title="类型管理" submit={editor?'添加类型':''} close={close} onSubmit={f=>command('skill.type',f,()=>{notify('已添加类型');close()})}>
    {unique([...data.skillTypes,...data.skills.map(s=>s.type)]).map(type=><Fact key={type} label={type}>{data.skills.filter(s=>s.type===type).length} 个 Skill</Fact>)}
    {editor && <Input label="新类型名称" name="name" required maxLength={60} placeholder="例如 文档"/>}
  </Modal>
}
function Edit({close,done,skill,current}:Dismiss & {done:()=>void;skill?:Skill;current?:Skill}) {
  const {data,notify,project,user}=useDevflow()
  const [scope,setScope]=useState(skill?.scope??'项目')
  return <Modal title={skill?'更新 Skill':'创建 Skill'} submit={skill?'发布新版本':'创建 Skill'} close={close} revision={skill?.revision} current={current?.revision} onReload={close} onSubmit={f=>{
    const payload={...f,permissions:terms(f.permissions)}
    return command(skill?'skill.update':'skill.create',skill?{...ref(skill),...payload}:payload,result=>{
      notify(result.name+' · '+result.version+' 已发布');done()
    })
  }}>
    <Input name="name" label="名称" required maxLength={120} defaultValue={skill?.name} placeholder="团队中的显示名称"/>
    {skill?<Fact label="来源标识">{skill.slug}</Fact>:<Input name="slug" required label="来源标识" maxLength={100} placeholder="例如 release-notes"/>}
    <div className="pair"><Choice name="type" label="类型" initial={skill?.type} items={data.skillTypes}/>
      <Choice name="scope" label="范围" value={scope} onChange={setScope} items={[{value:'项目',label:project!.name},...(user?.canPublishSkills?['全局']:[])]}/></div>
    {scope==='全局'&&<Alert title="全局目录" tone="warning">发布后，本站所有项目的成员可查看此版本的定义、维护人和申请能力。每个项目分别安装、授权和记录使用情况。</Alert>}
    <Textarea name="desc" label="说明" required defaultValue={skill?.desc} rows={3} placeholder="用简短的描述说明用途和适用对象"/>
    <details open={skill?true:undefined}><summary>版本、来源与申请能力{skill?'':' · 默认 1.0.0，无额外能力'}</summary><div className="fields">
      <Input name="version" required label={skill?'新版本号':'版本号'} placeholder={skill?'当前 '+skill.version:''} defaultValue={skill?'':'1.0.0'}/>
      <Input name="source" label="来源" maxLength={500} defaultValue={skill?.source} placeholder="公开标识或不带参数的 HTTPS 地址"/>
      <Textarea name="permissions" label="申请能力" rows={2} defaultValue={skill?.permissions?.join('、')} placeholder="用逗号或换行分隔，请勿填写私密值"/>
    </div></details>
    {skill && <Alert title="旧版授权将失效" tone="warning">新版本需要成员与受托执行端分别重新授权。</Alert>}
  </Modal>
}
function Details({current,initial,close,now}:Dismiss & {current:CatalogSkill;initial:Detail;now:number}) {
  const {project,data,user,act,notify,can:permit}=useDevflow()
  const [view,show]=useState<Detail>(initial)
  const [direct,setDirect]=useState(initial==='install')
  const [snapshot,set]=useState(current)
  const [record,setRecord]=useState<Install>()
  const [suggestion,choose]=useState<any>()
  const [test,report]=useState('')
  const s = view==='detail'?current:snapshot
  const active=s.state!=='已下架'
  const [agentId,selectAgent]=useState('')
  const owner=permit('author')&&!s.shared && (s.scope!=='全局'||user!.canPublishSkills) && (project!.role==='admin' || (s.authorId?s.authorId===user!.id:s.author===user!.name))
  const manager=permit('delegate')&&can(project!.role,'pm')
  const allActiveAgents=activeGrants(data.members,data.agents,now)
  const ownActiveAgents=allActiveAgents.filter(a=>a.issuedBy===user!.id)
  const mayGrantManager=manager&&permit('author')
  const mayGrantOwn=permit('skill')&&ownActiveAgents.length>0
  const mayGrant=mayGrantManager||mayGrantOwn
  const personal=installed(s,data.installs,user!,now)
  const ownAgentIds=new Set(data.agents.filter(a=>a.issuedBy===user!.id).map(a=>a.id))
  const grants=(data.installs as Install[]).filter(i=>i.skill===s.id && (mine(i,user!) || project!.role==='admin' || (i.kind==='agent' && (manager || ownAgentIds.has(i.userId??'')))))
  const candidateAgents=mayGrantManager?allActiveAgents:ownActiveAgents
  const agents=mayGrant?candidateAgents.filter(a=>!grants.some(i=>i.userId===a.id && installState(i,now)==='已安装')):[]
  const permissionsText=permissions(s)
  const card=<Reference id={s.slug} title={s.name}><Pill hue={color(s)}>{s.type}</Pill><Pill hue="blue">{s.version}</Pill></Reference>
  function go(target:Detail){setDirect(false);set(current);report('');show(target)}
  function back(){go('detail')}
  function commit(type:string,payload:Record<string,unknown>,message:string) {
    return command('skill.'+type,payload,()=>{notify(message);back()})
  }
  const base={close:back,revision:s.revision,current:current.revision,onReload:back}
  if (view==='edit') return <Edit skill={s} current={current} close={back} done={back}/>
  if (view==='stats') return <Stats skill={s} close={back}/>
  if (view==='use' && record) return personal?.id===record.id?<Usage skill={s} installation={record} close={back}/>:
    <Modal title="登记使用" cancel="返回详情" close={back}><Alert tone="warning" title="原授权已失效">请核对当前版本和授权记录，再重新安装。</Alert></Modal>
  if (view==='suggest' || view==='replay' || view==='decision') return <Improve {...base} skill={s} suggestion={suggestion} mode={view}/>
  if (view==='install' || view==='grant') {
    const grant=view==='grant'
    const selected=agents.find(a=>a.id===agentId)
    return <Modal {...base} close={direct?close:back} title={grant?'授权给 Agent':'安装确认'} submit={grant?'确认授权':'确认安装'} disabled={!active || (grant?!selected:!!personal)} onSubmit={f=>{
      if (!f.allow || (grant && (!selected || selected.id!==f.agentId))) throw new Error('请确认授权主体、项目和申请能力')
      return commit(view,{...installRequest(s,grant?f.agentId:undefined),expiresAt:f.expiresAt?iso(f.expiresAt):undefined,
        maxUses:f.maxUses?Number(f.maxUses):undefined},grant?'已授权指定执行端':'已为本人安装 '+s.name)
    }}>
      {card}<Fact label="授权项目">{project!.name} · {s.scope==='全局'?'全局':'项目'} Skill</Fact>
      {!grant && personal && <Alert title="当前版本已安装" tone="warning">本人已有有效授权。<Link onClick={back}>查看授权记录</Link></Alert>}
      {grant?<><Choice label="受托执行端" name="agentId" value={selected?.id??''} onChange={selectAgent} items={agents.map(a=>({value:a.id,label:a.name+' · '+dateTime(a.expiresAt)+' 到期'}))}/>
        {!selected && <Alert tone="warning" title="执行端授权状态已变化">{agents.length?'请重新选择受托执行端。':'暂无可以新增授权的执行端，请返回详情核对授权记录。'}</Alert>}</>:<Fact label="授权主体">{user!.name}</Fact>}
      <Fact label="来源">{s.author} · {s.source || s.slug}</Fact><Fact label="申请能力">{permissionsText}</Fact>
      <details><summary>授权期限与次数 · {grant?'默认随委托到期':'默认持续有效'}，不限次数</summary><div className="fields">
        <Input type="datetime-local" name="expiresAt" label="授权截止时间（北京时间）"/>
        <Input type="number" name="maxUses" label="登记次数上限" min={1} max={1000000} step={1} placeholder="留空不限次数"/>
        <small>按任务和交付轮次计数。用完后需重新授权。平台无法限制外部离线调用。</small>
      </div></details>
      <Alert title="安装范围">{s.builtin?'基础说明已公开。此操作只登记当前项目的版本授权，不会开启轮询或增加操作权限。':grant?'仅向所选执行端开放本版本说明，不扩大其受托动作。':'仅为本人登记本项目当前版本的授权。外部 Agent 需单独授权。'}可在详情撤销，不生成凭据或执行代码。</Alert>
      <Tick key={grant?selected?.id:personal?.id} label="我已核对项目、版本和申请的权限" name="allow" required/>
    </Modal>
  }
  if (view==='revoke' && record) return <Modal title="撤销 Skill 授权" close={back} danger submit="确认撤销" revision={record.revision} current={grants.find(i=>i.id===record.id)?.revision} onReload={back}
    onSubmit={()=>commit('revoke',ref(record),'已撤销授权')}>
    {card}<Fact label="授权主体">{record.user}</Fact><Fact label="授权能力">{permissions(record)}</Fact><p>撤销后，原安装授权将无法继续使用。</p>
  </Modal>
  if (view==='enable' || view==='disable' || view==='rollback') {
    const label={enable:'恢复上架',disable:'下架',rollback:'回退版本'}[view]
    return <Modal {...base} title={label} submit={'确认'+label} danger={view!=='enable'} onSubmit={f=>commit(view,{...ref(s),...f},'已'+label)}>
      {card}{view==='rollback' && <Choice name="version" label="回退到" items={unique(s.history?.map(h=>h.version) || []).filter(v=>v!==s.version)}/>}
      <Alert title="需要重新授权" tone="warning">下架或切换版本会使现有安装失效。恢复原版本不会自动恢复授权。</Alert>
    </Modal>
  }
  return <Modal title="技能详情" close={close} submit={!active||!permit('skill')?'':personal?'核验授权':'安装 Skill'} onSubmit={async()=>{
    if (!personal) return go('install')
    report('');const result=await act('skill.check',{id:personal.id});report('已核验 '+result.version+' · '+result.state)
  }} extra={mayGrant && active && <Btn disabled={!agents.length} title={agents.length?'为已授权的 Agent 分配此技能':'没有可新增授权的执行端'} onClick={()=>{selectAgent(agents[0].id);go('grant')}}>授权给 Agent</Btn>}>
    {card}<p>{s.desc}</p>
    {s.instructions && <details><summary>操作说明</summary><ol className="ex-skill-steps">{s.instructions.map(step=><li key={step}>{step}</li>)}</ol></details>}
    <Fact label="维护人"><Who name={s.author}/></Fact>
    <Fact label="来源">{s.scope==='全局'?'全局':project!.name} / {s.source || s.slug}</Fact><Fact label="当前版本">{s.version} · {s.state || '已发布'}</Fact>
    <Fact label="申请能力">{permissionsText}</Fact>
    {s.scope==='全局'&&<small>{s.builtin?'所有项目自带基础操作说明。授权和使用记录只属于当前项目。':s.shared?'此版本由全局目录提供。授权与使用统计仅限当前项目。':s.listed&&active?'已发布到本站全局目录。更新、回退或下架后，各项目均需重新授权。':'当前仅在本项目可见。由实例管理员发布新版本后可共享到全局目录。'}</small>}
    {test && personal && <div className="green" role="status">{test}</div>}
    {!!grants.length && <details open={!!personal}><summary>授权记录 · {grants.length}</summary>{grants.map(i=><div key={i.id} className="ex-record"><div className="row wrap"><Who name={i.user}/>{i.version}<Status state={installState(i,now)}/>
      {installState(i,now)==='已安装' && (mine(i,user!) || manager || (i.kind==='agent' && ownAgentIds.has(i.userId??''))) && <Link onClick={()=>{setRecord(i);go('revoke')}}>撤销授权</Link>}</div>
      <small>{dateTime(i.time)} · {permissions(i)}{i.expiresAt?' · 到期 '+dateTime(i.expiresAt):''}{i.maxUses?' · 已登记 '+(i.uses?.length??0)+' / '+i.maxUses+' 次':''}</small></div>)}</details>}
    <div className="row wrap">{permit('skill')&&personal && <Link onClick={()=>{setRecord(personal);go('use')}}>登记使用</Link>}
      <Link onClick={()=>go('stats')}>使用统计</Link>{permit('author')&&active && !s.shared && <Link onClick={()=>go('suggest')}>提出改进</Link>}
      {owner && <>{active && <Link onClick={()=>go('edit')}>更新版本</Link>}<Link onClick={()=>go(active?'disable':'enable')}>{active?'下架':'恢复上架'}</Link></>}
    </div>
    {!!s.history?.length && <details><summary>版本记录</summary>{s.history.map((h,i)=><section key={i} className="ex-record"><b>{h.version} · {h.name}</b><p>{h.desc}</p><small>{permissions(h)} · {h.by} · {dateTime(h.time)}</small></section>)}
      {owner && active && <Link onClick={()=>go('rollback')}>回退版本</Link>}</details>}
    {s.suggestions?.toReversed().map(a=><details key={a.id}><summary>{a.base} → {a.candidate.version} · {a.state}</summary>
      <p>{a.by} · {a.reason}</p><p>{a.candidate.desc}</p><small>候选权限 · {permissions(a.candidate)}</small>
      {a.replays?.map((replay:any,i:number)=><section key={i} className="ex-record"><b>{replay.by} · {dateTime(replay.time)}</b>
        {replay.cases.map((c:any)=><Fact key={c.bug} label={c.bug}>{c.before?'通过':'失败'} → {c.after?'通过':'失败'} · {c.evidence}</Fact>)}</section>)}
      {a.decision && <p>{a.decision.by} · {a.decision.reason}</p>}
      {active && ['待回放','待审批'].includes(a.state) && <div className="row wrap">{permit('author')&&(owner || project!.role==='qa') && a.base===s.version && <Link onClick={()=>{choose(a);go('replay')}}>补充回放</Link>}
        {owner && <Link onClick={()=>{choose(a);go('decision')}}>审批建议</Link>}</div>}
    </details>)}
  </Modal>
}
