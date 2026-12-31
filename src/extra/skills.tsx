import {permitsDuty} from '../roles'
import {Section} from '../work/Section'
import { useLayoutEffect, useRef, useState } from 'react'
import { Blocks, BookOpen, ChartNoAxesColumn, ClipboardCheck, Code2, Files, Package, PackageCheck, PackagePlus, Plus, Rocket, Tags, type LucideIcon } from 'lucide-react'
import {generalRoles,isScenario,matchesSkill,scenarioKeys,scenarios,workRoles,workRoleWhen,type Scenario} from '../skill-topics'
import { useDevflow, usePageState } from '../client'
import { OtherMatches, ReturnLink } from '../work/controls'
import Knowledge from './knowledge'
import { useExpiry } from '../work/expiry'
import { Alert, Input, Textarea } from '../ui'
import { Btn, Choice, command, Empty, Fact, Filter, Link, Missing, Modal, Pill, Reference, Refresh, SearchBox, Seg, Status, Tick, Who, type Dismiss } from './common'
import { activeGrants, dateTime, installed, installState, installRequest, iso, mine, ref, terms, unique, type Install, type Skill } from './model'
import { Improve, Stats, Usage } from './skill-activity'

const icons:Record<string,LucideIcon> = {Code2,Blocks,Files,ChartNoAxesColumn,ClipboardCheck,Rocket,
  开发:Code2,通用:Blocks,产品:ChartNoAxesColumn,测试:ClipboardCheck,发布:Rocket}
const colors:Record<string,string>={开发:'jade',通用:'blue',产品:'jade',测试:'orange',发布:'blue'}
const color=(s:Skill)=>s.hue || (Object.hasOwn(colors,s.type)?colors[s.type]:'violet')
const permissions=(s:{permissions?:string[]})=>s.permissions?.join('、') || '无额外能力'
const filters = {q:'',type:'',scope:'',group:'全部',disabledOnly:false}
const order=['workspace','review-helper','branch-preview','test-review','release-check','docs-sync']
const roleOptions=Object.entries(generalRoles).map(([value,label])=>({value,label}))
type Detail = 'detail'|'install'|'grant'|'edit'|'supplement'|'disable'|'enable'|'rollback'|'revoke'|'use'|'stats'|'suggest'|'decision'|'replay'
type CatalogSkill = Skill & {shared?:boolean;listed?:boolean;builtin?:boolean;checkKeys?:Scenario[]}
const groupOf=(s:CatalogSkill)=>s.builtin ? '内置' : '自定义'
function liveInstallState(i:Install,skill:Skill|undefined,agents:{id:string;expiresAt:string;revokedAt?:string}[],activeIds:Set<string>,now:number) {
  const base=installState(i,now)
  if(base!=='已安装')return base
  if(skill && (skill.state==='已下架' || i.version!==skill.version))return '需重新授权'
  if(i.kind==='agent'){
    const agent=agents.find(a=>a.id===i.userId)
    if(agent?.revokedAt)return '已撤销'
    if(agent && !(Date.parse(agent.expiresAt)>now))return '已过期'
    if(agent && !activeIds.has(agent.id))return '已失效'
  }
  return base
}
export default function Skills() {
  const {data,id,navigate,project,user,can:permit,visit}=useDevflow()
  const now=useExpiry([...data.installs,...data.agents].map(row=>row.expiresAt))
  const [popup,open] = useState('')
  const [f,set] = usePageState('skill-filters',filters)
  const [initial,start] = useState<{id:string;view:Detail}>()
  const directory=useRef<HTMLElement>(null)
  const scopeKey=project!.id+'/'+user!.id
  // The navigation cache is in memory. On reload, retain only the catalog filters and position for this visit.
  const fromDirectory=useRef<{scope:string;top:number;filters:typeof filters}|undefined>(undefined)
  useLayoutEffect(()=>{
    if(id.startsWith('kb:')){
      const saved=history.state?.skillReturn
      if(saved?.scope===scopeKey&&typeof saved.filters?.q==='string')fromDirectory.current=saved
      else if(fromDirectory.current&&history.state?.devflowVisit===visit.key){
        history.replaceState({...history.state,skillReturn:fromDirectory.current},'')
      }
      return
    }
    const saved=fromDirectory.current
    if(id||!saved||saved.scope!==scopeKey)return
    if(f!==saved.filters){set(saved.filters);return}
    const canvas=directory.current?.closest('.canvas')
    if(canvas)canvas.scrollTop=saved.top
    directory.current?.querySelector<HTMLButtonElement>('.kbEntry')?.focus({preventScroll:true})
    fromDirectory.current=undefined
  },[visit,id,scopeKey,f,set])
  if(id.startsWith('kb:'))return <Knowledge now={now}/>
  const skills = data.skills as CatalogSkill[]
  const previous=id.replace(/^skylark-/,'')
  const current = skills.find(s=>s.id===id)??skills.find(s=>s.slug===id)??
    (isScenario(previous)?skills.find(s=>s.builtin && s.slug===scenarios[previous].guide):undefined)
  const scope = (s:Skill)=>s.scope==='全局'?'全局':project!.name
  const disabledOnly=!!f.disabledOnly && skills.some(s=>s.state==='已下架')
  const group=f.group==='基础'||f.group==='专业'?'内置':f.group||'全部'
  const allActiveAgents=activeGrants(data.members,data.agents,now)
  const activeAgentIds=new Set(allActiveAgents.map(a=>a.id))
  const byId=new Map(skills.map(s=>[s.id,s]))
  const granted=new Set((data.installs as Install[]).filter(i=>liveInstallState(i,byId.get(i.skill),data.agents,activeAgentIds,now)==='已安装').map(i=>i.skill))
  const matching=skills.filter(skill=>matchesSkill(skill,f.q) && (!f.scope||skill.scope===f.scope) && (!f.type||skill.type===f.type))
  const filtered=matching.filter(skill=>group==='全部'||group===groupOf(skill)||(group==='已授权'&&granted.has(skill.id)))
  const rows=filtered.filter(s=>(s.state==='已下架')===disabledOnly)
  const other=!rows.length&&!disabledOnly&&(f.q.trim()||f.type||f.scope)?matching.filter(skill=>skill.state!=='已下架'):[]
  const groups=unique(other.map(groupOf))
  const target=groups.length===1?groups[0]:'全部'
  const clear=()=>set({...filters,group,disabledOnly})
  const builtinOnly=rows.every(s=>s.builtin)
  if(builtinOnly)rows.sort((a,b)=>order.indexOf(a.slug)-order.indexOf(b.slug))
  const disabledCount=filtered.length-rows.length
  const projectOnly=f.scope==='项目' && group==='全部' && !f.q.trim() && !f.type && !disabledOnly && !disabledCount
  const noFilters=!f.scope && !f.type && !f.q.trim() && !disabledOnly && !disabledCount
  const common = skills.find(s=>s.builtin && s.slug==='workspace' && s.state!=='已下架')
  const editor=permitsDuty(user!,'author','pm','dev','qa','release')
  const go=(s:Skill,view:Detail='detail')=>{start({id:s.id,view});navigate('skills',s.id)}
  const close=()=>{open('');start(undefined);if(id) navigate('skills')}
  const inspect=(s:Skill)=>go(s,installed(s,data.installs,user!,now)?'detail':'install')
  return <main className="workspace ex-page skillDirectory" ref={directory}>
    <div className="heading"><h1>Skill 管理<span className="counter">{rows.length}</span></h1>
      <ReturnLink/>
      <div className="row gap"><Btn icon={BookOpen} className="kbEntry" onClick={()=>{
        fromDirectory.current={scope:scopeKey,top:directory.current?.closest('.canvas')?.scrollTop??0,filters:f}
        navigate('skills','kb:home')
      }}>项目知识</Btn><Btn icon={Tags} onClick={()=>open('types')}>类型管理</Btn>
        {editor && <Btn variant="primary" icon={Plus} onClick={()=>open('new')}>创建 Skill</Btn>}</div></div>
    <section className="panel intro row wrap"><span className="tile blue"><Package size={24}/></span><div><h3>云雀通用 Skill</h3>
      <small>内置步骤自动提供，无需安装。项目和全局自定义 Skill 按版本授权，不增加 Agent 的操作权限。</small></div>
      <span className="grow"/>{common && <Btn icon={BookOpen} onClick={()=>go(common)}>查看接入步骤</Btn>}
    </section>
    <div className="toolbar"><Seg label="Skill 分组" items={['全部','内置','自定义','已授权']} value={group} onChange={group=>set({...f,group,disabledOnly:false})}/>
      <SearchBox label="搜索名称、说明、维护人或仓库" value={f.q} onChange={q=>set({...f,q})}/>
      <Filter label="全部类型" items={unique([...data.skillTypes,...skills.map(s=>s.type)])} value={f.type} onChange={type=>set({...f,type})}/>
      <Filter label="全部来源" items={['全局',{value:'项目',label:project!.name}]} value={f.scope} onChange={scope=>set({...f,scope})}/>
      <span className="grow"/>{disabledOnly || disabledCount>0 ? <Link onClick={()=>set({...f,disabledOnly:!disabledOnly})}>{disabledOnly?'返回已发布':'已下架 '+disabledCount}</Link> : <small>全局与本项目</small>}<Refresh/></div>
    <div className={'skillgrid'+(rows.length===order.length && builtinOnly?' skill-builtins':'')}>{rows.map(s=>{
      const Icon = Object.hasOwn(icons,s.icon || s.type)?icons[s.icon || s.type]:Blocks
      const active=installed(s,data.installs,user!,now)
      const disabled=s.state==='已下架'
      return <section className="panel skillcard" key={s.id}><button className="skillinfo" onClick={()=>go(s)}>
        <div className="row"><span className={'tile '+color(s)}><Icon size={21}/></span><div className="skilltitle"><b>{s.name}</b><small>{s.builtin?groupOf(s):scope(s)} · {s.slug}</small></div>
          <span className="grow"/><Pill hue={color(s)}>{s.type}</Pill></div><p>{s.desc}</p></button>
        <div className="row"><Who name={s.author}/><span className="grow"/>
          {!disabled && granted.has(s.id) && !active && <Status state="已授权"/>}
          {disabled?<Status state="已下架"/>:s.builtin && !active ? <Link onClick={()=>go(s)} arrow>查看步骤</Link>
            :permit('skill')&&<Btn icon={active?PackageCheck:PackagePlus} size="sm" className="installBtn" onClick={()=>inspect(s)}>{active?'已安装':'安装'}</Btn>}
        </div>
      </section>
    })}</div>
    {!rows.length && (noFilters && group==='已授权'
      ? <Empty icon={PackageCheck} title="暂无有效授权" detail="这里只显示你有权查看的有效安装和 Agent 授权。阅读内置步骤无需安装。" action="查看全部 Skill" onClick={()=>set(filters)}/>
      : !skills.length || projectOnly || (noFilters && group==='自定义')
        ? <Empty icon={Blocks} title={projectOnly?'暂无项目 Skill':group==='自定义'?'暂无自定义 Skill':'暂无 Skill'} detail="创建后可供成员核对当前版本和授权范围。" action="创建 Skill" onClick={editor?()=>open('new'):undefined}/>
        : other.length?<OtherMatches current={group} target={target} count={other.length} result=".skillinfo" show={()=>set({...f,group:target,disabledOnly:false})} clear={clear}/>
        : <Empty onClick={clear}/>)}
    {popup==='types' && <Types editor={editor} close={close}/>}
    {popup==='new' && <Edit close={close} done={()=>{set(filters);close()}}/>}
    {id && (current?<Details key={current.id} current={current} now={now} query={isScenario(previous)?previous:f.q} initial={initial?.id===id?initial.view:'detail'} close={close} onCreated={s=>{set(filters);go(s)}}/>:<Missing close={close}/>)}
  </main>
}
function Types({close,editor}:Dismiss & {editor:boolean}) {
  const {data,notify}=useDevflow()
  return <Modal title="类型管理" submit={editor?'添加类型':''} close={close} onSubmit={f=>command('skill.type',f,()=>{notify('已添加类型');close()})}>
    {unique([...data.skillTypes,...data.skills.map(s=>s.type)]).map(type=><Fact key={type} label={type}>{data.skills.filter(s=>s.type===type).length} 个 Skill</Fact>)}
    {editor && <Input label="新类型名称" name="name" required maxLength={60} placeholder="例如 文档"/>}
  </Modal>
}
function Edit({close,done,skill,current,supplement}:Dismiss & {done:(s:Skill)=>void;skill?:Skill;current?:Skill;supplement?:Skill}) {
  const {data,notify,project,user}=useDevflow()
  const [scope,setScope]=useState(skill?.scope??'项目')
  const [type,setType]=useState<string>(skill?.type??supplement?.type??data.skillTypes[0])
  const [role,setRole]=useState<string>(skill?.workRole??supplement?.workRole??'')
  const builtins=[...(data.skills as CatalogSkill[])].filter(s=>s.builtin).sort((a,b)=>order.indexOf(a.slug)-order.indexOf(b.slug))
  const preferred=builtins.filter(s=>s.type===type).flatMap(s=>s.checkKeys??[])
  const conditions=unique([...preferred,...builtins.flatMap(s=>s.checkKeys??[]),...scenarioKeys]) as Scenario[]
  const options=[...roleOptions,...conditions.map(value=>({value,label:workRoles[value]}))]
  return <Modal title={skill?'更新 Skill':supplement?'补充项目步骤':'创建 Skill'} submit={skill?'发布新版本':'创建 Skill'} close={close} revision={skill?.revision} current={current?.revision} onReload={close} onSubmit={f=>{
    const payload={...f,permissions:terms(f.permissions),workRole:scope==='项目'?role:'',triggers:role?[]:terms(f.triggers??''),
      instructions:(f.instructions??'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean)}
    return command(skill?'skill.update':'skill.create',skill?{...ref(skill),...payload}:payload,result=>{
      notify(result.name+' · '+result.version+' 已发布');done(result)
    })
  }}>
    <Input name="name" label="名称" required maxLength={120} defaultValue={skill?.name} placeholder="团队中的显示名称"/>
    {skill?<Fact label="来源标识">{skill.slug}</Fact>:<Input name="slug" required label="来源标识" maxLength={100} placeholder="例如 release-notes"/>}
    <div className="pair"><Choice name="type" label="类型" value={type} onChange={setType} items={data.skillTypes}/>
      <Choice name="scope" label="范围" value={scope} onChange={setScope} items={[{value:'项目',label:project!.name},...(user?.canPublishSkills&&!supplement?['全局']:[])]}/></div>
    {scope==='全局'&&<Alert title="全局目录" tone="warning">本站所有项目的成员将看到此版本的定义、维护人和申请能力。此版本不保留项目关键词和操作步骤。安装、授权和使用记录仍按项目分开。</Alert>}
    <Textarea name="desc" label="说明" required defaultValue={skill?.desc} rows={3} placeholder="用简短的描述说明用途和适用对象"/>
    <fieldset hidden={scope!=='项目'} disabled={scope!=='项目'} style={{border:0,padding:0,margin:0,minWidth:0}}>
    <Section title="操作说明" hint="只补充本项目的特殊要求。业务规则放在项目知识，凭据只写配置项名称。">
      <div className={role?'':'pair'}>
        <Choice label="自动附带" name="workRole" value={role} onChange={setRole} items={options} empty="按关键词或仅查阅"/>
        <div hidden={!!role}><Input name="triggers" label="适用关键词" defaultValue={skill?.triggers?.join('、')} placeholder="留空供查阅，* 匹配全部"/></div>
      </div>
      <small>{role ? workRoleWhen(role)+'，自动附给已获当前版本授权的 Agent'+(isScenario(role)?'，类型仅用于目录分类。':'，具体场景优先于通用环节。')
        : '填写关键词按标题、正文、条款或近期复现匹配，填 * 匹配全部工作，留空则不自动附带、仅供已授权 Agent 用 get_skill 查阅。'}</small>
      <Textarea name="instructions" label="操作步骤" rows={4} required={!!role} defaultValue={skill?.instructions?.join('\n')} placeholder="例如测试站地址、测试组和项目专用命令。每行一步，最多 16 步，共 6000 字。"/>
    </Section>
    </fieldset>
    <Section title="版本、来源与申请能力">
      <div className="df-columns">
      <Input name="version" required label={skill?'新版本号':'版本号'} placeholder={skill?'当前 '+skill.version:''} defaultValue={skill?'':'1.0.0'}/>
      <Input name="source" label="来源" maxLength={500} defaultValue={skill?.source} placeholder="公开标识或不带参数的 HTTPS 地址"/>
      </div>
      <Textarea name="permissions" label="申请能力" rows={2} defaultValue={skill?.permissions?.join('、')} placeholder="留空表示无额外能力。用逗号或换行分隔，请勿填写私密值"/>
    </Section>
    {skill && <Alert title="旧版授权将失效" tone="warning">新版本需要成员与受托执行端分别重新授权。</Alert>}
  </Modal>
}
function Details({current,initial,query,close,now,onCreated}:Dismiss & {current:CatalogSkill;initial:Detail;query:string;now:number;onCreated:(s:Skill)=>void}) {
  const {project,data,user,act,notify,can:permit}=useDevflow()
  const [view,show]=useState<Detail>(initial)
  const [direct,setDirect]=useState(initial==='install')
  const [snapshot,set]=useState(current)
  const [record,setRecord]=useState<Install>()
  const [suggestion,choose]=useState<any>()
  const [test,report]=useState('')
  const s = view==='detail'?current:snapshot
  const checks=s.builtin ? s.checkKeys??[] : []
  const steps=s.instructions??[]
  const coreCount=steps.length-checks.length
  const active=s.state!=='已下架'
  const [agentId,selectAgent]=useState('')
  const editor=permitsDuty(user!,'author','pm','dev','qa','release')
  const owner=permit('author')&&!s.shared && (s.scope!=='全局'||user!.canPublishSkills) && (project!.role==='admin' || (s.authorId?s.authorId===user!.id:s.author===user!.name))
  const manager=permitsDuty(user!,'delegate','pm')
  const allActiveAgents=activeGrants(data.members,data.agents,now)
  const activeAgentIds=new Set(allActiveAgents.map(a=>a.id))
  const ownActiveAgents=allActiveAgents.filter(a=>a.issuedBy===user!.id)
  const mayGrantManager=manager&&permit('author')
  const mayGrantOwn=permit('skill')&&ownActiveAgents.length>0
  const mayGrant=mayGrantManager||mayGrantOwn
  const personal=installed(s,data.installs,user!,now)
  const ownAgentIds=new Set(data.agents.filter(a=>a.issuedBy===user!.id).map(a=>a.id))
  const visible=(data.installs as Install[]).filter(i=>mine(i,user!) || project!.role==='admin' || (i.kind==='agent' && (manager || ownAgentIds.has(i.userId??''))))
  const grants=visible.filter(i=>i.skill===s.id)
  // A retired stand-alone check never becomes a grant on its parent Skill.
  const prior=visible.flatMap(i=>{
    const key=checks.find(key=>'skylark-'+key===i.skill)
    return key?[{key,i}]:[]
  })
  const grantState=(i:Install)=>liveInstallState(i,s,data.agents,activeAgentIds,now)
  const candidateAgents=mayGrantManager?allActiveAgents:ownActiveAgents
  const agents=mayGrant?candidateAgents.filter(a=>!grants.some(i=>i.userId===a.id && grantState(i)==='已安装')):[]
  const permissionsText=permissions(s)
  const card=<Reference id={s.slug} title={s.name}><Pill hue={color(s)}>{s.type}</Pill><Pill hue="blue">{s.version}</Pill></Reference>
  function go(target:Detail){setDirect(false);set(current);report('');show(target)}
  function back(){go('detail')}
  function commit(type:string,payload:Record<string,unknown>,message:string) {
    return command('skill.'+type,payload,()=>{notify(message);back()})
  }
  const base={close:back,revision:s.revision,current:current.revision,onReload:back}
  if (view==='edit') return <Edit skill={s} current={current} close={back} done={back}/>
  if (view==='supplement') {
    const matched=checks.filter((key,i)=>[key,scenarios[key].name,scenarios[key].when,steps[coreCount+i]].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
    return <Edit supplement={{...s,workRole:matched.length===1?matched[0]:undefined}} close={back} done={onCreated}/>
  }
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
      <Section title="授权期限与次数" hint={grant?'截止时间留空随委托到期':'截止时间留空持续有效'}>
        <div className="df-columns">
        <Input type="datetime-local" name="expiresAt" label="授权截止时间（北京时间）"/>
        <Input type="number" name="maxUses" label="登记次数上限" min={1} max={1000000} step={1} placeholder="留空不限次数"/>
        </div>
        <small>按任务和交付轮次计数。用完后需重新授权。平台无法限制外部离线调用。</small>
      </Section>
      <Alert title="安装范围">{s.builtin?'内置步骤已公开。此操作只登记当前项目的版本授权，不会开启轮询或增加操作权限。':grant?'仅向所选执行端开放本版本说明，不扩大其受托动作。':'仅为本人登记本项目当前版本的授权。外部 Agent 需单独授权。'}可在详情撤销，不生成凭据或执行代码。</Alert>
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
    {steps.length ? <Section title="操作说明" hint={s.builtin?'随对应工作自动提供':s.workRole?'自动附带 · '+workRoles[s.workRole]:s.triggers?.length ? (s.triggers[0]==='*'?'适用于全部工作项':'适用关键词 · '+s.triggers.join('、')) : '仅主动查阅 · 不自动附带'}>
      <ol className="ex-skill-steps">{steps.slice(0,coreCount).map((step,i)=><li key={i}>{step}</li>)}</ol>
      {!s.builtin && <small>{s.workRole
        ? workRoleWhen(s.workRole)+'，向已获当前版本授权的 Agent 自动附带，环节与关键词补充同轮最多附 4 份。'
        : s.triggers?.length
          ? (s.triggers[0]==='*'
              ? '向已获当前版本授权的 Agent 在全部工作中自动附带，通用 * 补充同轮最多附 1 份。'
              : '匹配工作项或父需求的标题、说明、验收条款、Bug 预期与最近 5 条复现补充，向已获当前版本授权的 Agent 自动附带，同轮最多附 4 份，其余可用 get_skill 查阅。')
          : '未设置自动附带环节或关键词，领取工作时不会自动下发，已获当前版本授权的 Agent 可通过 get_skill 按需查阅。'}</small>}
    </Section> : !s.builtin && <Section title="操作说明" hint="无可执行步骤">
      <small>{s.scope==='全局'
        ? '全局自定义 Skill 仅共享公开说明与申请能力，不含项目操作步骤。授权后可通过 get_skill 查阅版本说明，或在开发任务中登记使用。'
        : '当前版本未填写操作步骤，领取工作时不会自动下发指令。授权后可通过 get_skill 查阅说明，或在开发任务中登记使用。'}</small>
    </Section>}
    {!!checks.length && <Section title="按需检查" hint={editor && <Link onClick={()=>go('supplement')}>补充项目步骤</Link>}>
      {checks.map((key,i)=><div key={key} className="ex-record">
        <div className="row wrap"><b>{scenarios[key].name}</b><small>{scenarios[key].when}</small></div>
        <p>{steps[coreCount+i]}</p>
      </div>)}
    </Section>}
    <Fact label="维护人"><Who name={s.author}/></Fact>
    <Fact label="来源">{s.scope==='全局'?'全局':project!.name} / {s.source || s.slug}</Fact><Fact label="当前版本">{s.version} · {s.state || '已发布'}</Fact>
    <Fact label="申请能力">{permissionsText}</Fact>
    {s.scope==='全局'&&<small>{s.builtin?'阅读和自动附带无需安装。仅在需要按当前项目登记使用与成本，或开放 get_skill 与 record_skill_use 时才需安装或授权，不增加操作权限。':s.shared?'此版本由全局目录提供。授权与使用统计仅限当前项目，更新或下架后需重新授权。':s.listed&&active?'已发布到本站全局目录。更新、回退或下架后，各项目均需重新授权。':'当前仅在本项目可见。由实例管理员发布新版本后可共享到全局目录。'}</small>}
    {!!prior.length && <Section title="原场景授权记录" hint="合并前的授权不自动转移">
      {prior.map(({key,i})=><div key={i.id} className="ex-record"><b>{scenarios[key].name} · {i.version}</b>
        <small>{i.user} · {dateTime(i.time)} · 已登记 {i.uses?.length??0} 次</small></div>)}
    </Section>}
    {test && personal && <div className="green" role="status">{test}</div>}
    {!!grants.length && <Section title={<>授权记录 · {grants.length}</>}>{grants.map(i=><div key={i.id} className="ex-record"><div className="row wrap"><Who name={i.user}/>{i.version}<Status state={grantState(i)}/>
      {grantState(i)==='已安装' && (mine(i,user!) || manager || (i.kind==='agent' && ownAgentIds.has(i.userId??''))) && <Link onClick={()=>{setRecord(i);go('revoke')}}>撤销授权</Link>}</div>
      <small>{dateTime(i.time)} · {permissions(i)}{i.expiresAt?' · 到期 '+dateTime(i.expiresAt):''}{i.maxUses?' · 已登记 '+(i.uses?.length??0)+' / '+i.maxUses+' 次':''}</small></div>)}</Section>}
    <div className="row wrap">{permit('skill')&&personal && <Link onClick={()=>{setRecord(personal);go('use')}}>登记使用</Link>}
      <Link onClick={()=>go('stats')}>使用统计</Link>{permit('author')&&active && !s.shared && <Link onClick={()=>go('suggest')}>提出改进</Link>}
      {owner && <>{active && <Link onClick={()=>go('edit')}>更新版本</Link>}<Link onClick={()=>go(active?'disable':'enable')}>{active?'下架':'恢复上架'}</Link></>}
    </div>
    {!!s.history?.length && <Section title="版本记录">{s.history.map((h,i)=><section key={i} className="ex-record"><b>{h.version} · {h.name}</b><p>{h.desc}</p><small>{permissions(h)} · {h.by} · {dateTime(h.time)}</small></section>)}
      {owner && active && <Link onClick={()=>go('rollback')}>回退版本</Link>}</Section>}
    {s.suggestions?.toReversed().map(a=><Section key={a.id} title={<>{a.base} → {a.candidate.version} · {a.state}</>}>
      <p>{a.by} · {a.reason}</p><p>{a.candidate.desc}</p><small>候选权限 · {permissions(a.candidate)}</small>
      {a.candidate.instructions && (a.candidate.instructions.length
        ? <ol className="ex-skill-steps">{a.candidate.instructions.map((step:string,i:number)=><li key={i}>{step}</li>)}</ol>
        : <small>候选版本清空操作步骤</small>)}
      {a.replays?.map((replay:any,i:number)=><section key={i} className="ex-record"><b>{replay.by} · {dateTime(replay.time)}</b>
        {replay.cases.map((c:any)=><Fact key={c.bug} label={c.bug}>{c.before?'通过':'失败'} → {c.after?'通过':'失败'} · {c.evidence}</Fact>)}</section>)}
      {a.decision && <p>{a.decision.by} · {a.decision.reason}</p>}
      {active && ['待回放','待审批'].includes(a.state) && <div className="row wrap">{permit('author')&&(owner || permitsDuty(user!,'author','qa')) && a.base===s.version && <Link onClick={()=>{choose(a);go('replay')}}>补充回放</Link>}
        {owner && <Link onClick={()=>{choose(a);go('decision')}}>审批建议</Link>}</div>}
    </Section>)}
  </Modal>
}
