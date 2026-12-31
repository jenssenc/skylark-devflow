import {useEffect,useState} from 'react'
import {Ban,CheckCircle2,History,LogOut,Plus,RefreshCw,Shield,ShieldCheck,UserPlus,Users} from 'lucide-react'
import {adminRequest,useDevflow} from './client'
import {Btn,Count,Empty,Fact,Link,Pick,SearchBox,Sheet,Strip,Table,Tool} from './work/controls'
import {Checkbox,Input,RoleFields,RolePicker,RoleScope,Select} from './ui'
import {stamp} from './work/model'
import './admin.css'

type Account={id:string;username:string;name:string;revision:number;platformAdmin:boolean;disabledAt:string|null;createdAt:string}
type Group=[string,string,string[]]
type Profile={id:string;name:string;revision:number;base:string;permissions:string[]}
type Project={id:string;name:string;prefix:string}
type Assignment={role:string;profileId?:string|null;profileRevision?:number|null}
type Membership=Assignment & {userId:string;projectId:string;roles?:Assignment[]}
const assignments=(member:Membership)=>member.roles??[member]
const assignmentKey=(assignment:Assignment)=>assignment.profileId??assignment.role
const assigned=(member:Membership,key:string)=>assignments(member).some(entry=>assignmentKey(entry)===key)
type Log={id:string;createdAt:string;actor:string;username:string;subject:string;action:string;detail:string;project?:string}
type Directory={users:Account[];memberships:Membership[];projects:Project[];profiles:Profile[];events:Log[];groups:Group[];bases:Record<string,string>}
const actions={disable:'停用账号',enable:'启用账号',signout:'退出全部会话',promote:'授予平台管理',demote:'撤销平台管理'}
const impacts={disable:'即刻停止登录，退出所有会话并撤销由该账号签发的 Agent 委托。项目关系和贡献历史保留。',enable:'恢复登录和原项目关系。此前已撤销的会话与 Agent 委托不会恢复。',signout:'此账号在所有设备上的会话都会失效。重新登录后可继续使用。',promote:'重新登录后，此账号可管理全部用户、项目授权和角色。此操作不会自动授予所有项目的内容访问权。',demote:'此账号将退出所有会话，重新登录后仅保留项目内已有权限。'}
type Change=keyof typeof actions
type Dialog={kind:'create'}|{kind:'access';person:Account}|{kind:'profile';profile?:Profile}|{kind:'delete';profile:Profile}|{kind:'account';person:Account;op:Change}|{kind:'details';person:Account}
const adminTabs=['','roles','audit']
const short=(a:Account)=>a.name+' · '+a.username
const roleLabels=(d:Directory):Record<string,string>=>({...d.bases,admin:'项目管理员'})
function nameOf(d:Directory,m:Membership){return assignments(m).map(entry=>d.profiles.find(r=>r.id===entry.profileId)?.name||roleLabels(d)[entry.role]).join('、')}
function projectName(d:Directory,id:string){const p=d.projects.find(p=>p.id===id);return p?p.name+' · '+p.prefix:'项目不可用'}
function roles(d:Directory,userId:string){return d.memberships.filter(m=>m.userId===userId)}
const profileGrant=(p:Profile)=>({role:p.base,profileId:p.id,permissions:p.permissions})
function summary(d:Directory,person:Account){return roles(d,person.id).map(m=>projectName(d,m.projectId)+' / '+nameOf(d,m)).join('，')}
function Editor({dialog:v,d:directory,close,save,open}:{dialog:Dialog;d:Directory;close:()=>void;save:(body:object)=>Promise<void>;open:(v:Dialog)=>void}){
  // Send the revision the admin reviewed, even if the directory refreshes in the background.
  const [d]=useState(directory)
  const profile=v.kind==='profile'?v.profile:undefined
  const [username,setUsername]=useState(''),[password,setPassword]=useState(''),[name,setName]=useState('')
  const [draft,setDraft]=useState(()=>({name:profile?.name??'',base:profile?.base??'member',permissions:profile?.permissions??[]}))
  const memberships=v.kind==='access'?roles(d,v.person.id):[]
  const initial=memberships.length===1?memberships[0]:undefined
  const [projectId,setProject]=useState(initial?.projectId??(d.projects.length===1?d.projects[0].id:''))
  const [selected,setRole]=useState<string[]>(()=>initial?assignments(initial).map(assignmentKey):[])
  const [remove,setRemove]=useState(false)
  const [confirmed,setConfirmed]=useState(false)
  const choices=Object.entries(roleLabels(d)).map(([value,label])=>({value,label}))
  if(v.kind==='create')return <Sheet title="新建账号" close={close} label="创建账号" submit={()=>save({action:'create',name,username,password})}>
    <Input label="姓名" value={name} onChange={e=>setName(e.target.value)} maxLength={32} required/>
    <Input label="用户名" value={username} onChange={e=>setUsername(e.target.value)} autoComplete="off" placeholder="3 至 40 位字母、数字、点、短横线或下划线" minLength={3} maxLength={40} required/>
    <Input type="password" label="初始密码" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="至少 10 位" minLength={10} maxLength={128} required/>
    <small>创建后从用户列表分配项目与角色。初始密码仅在此处填写一次。</small>
  </Sheet>
  if(v.kind==='profile'){
    const n=profile?d.memberships.filter(m=>assigned(m,profile.id)).length:0
    const unchanged=profile&&draft.name.trim()===profile.name&&draft.permissions.length===profile.permissions.length&&draft.permissions.every(k=>profile.permissions.includes(k))
    return <Sheet title={profile?'编辑角色':'新建角色'} close={close} label="保存角色" disabled={!draft.name.trim()||unchanged||n>0&&!confirmed}
      other={n>0&&<div className="df-role-sync"><Checkbox label={'确认同步更新 '+n+' 条项目授权，超出新范围的 Agent 委托将撤销'} checked={confirmed} onCheckedChange={x=>setConfirmed(x===true)}/></div>}
      submit={()=>save({action:'profile',id:profile?.id,revision:profile?.revision,...draft})}>
      <RoleFields value={draft} locked={!!profile} labels={d.bases} rules={d.groups} onChange={next=>{setDraft(next);setConfirmed(false)}}/>
    </Sheet>
  }
  if(v.kind==='delete')return <Sheet title="删除角色" close={close} label="确认删除" danger submit={()=>save({action:'deleteProfile',id:v.profile.id,revision:v.profile.revision})}><p>删除未分配的角色「{v.profile.name}」？历史操作记录会保留。</p></Sheet>
  const a=v.person
  if(v.kind==='details')return <Sheet title={'账号详情 · '+a.name} close={close}>
    <Fact label="用户名">{a.username}</Fact><Fact label="创建时间">{stamp(a.createdAt,true)}</Fact><Fact label="平台权限">{a.platformAdmin?'平台管理员':'普通用户'}</Fact>
    {roles(d,a.id).map(m=><div key={m.projectId} className="ref"><b>{projectName(d,m.projectId)} · {nameOf(d,m)}</b>
      {a.disabledAt?<p>账号已停用</p>:<RoleScope rules={d.groups} roles={assignments(m).map(entry=>({...entry,permissions:d.profiles.find(p=>p.id===entry.profileId)?.permissions}))}/>}
    </div>)}
    {!roles(d,a.id).length&&<small>尚未加入任何项目</small>}
    <div className="row wrap"><Btn icon={Shield} disabled={!!a.disabledAt} onClick={()=>open({kind:'account',person:a,op:a.platformAdmin?'demote':'promote'})}>{a.platformAdmin?actions.demote:actions.promote}</Btn>
      <Btn icon={LogOut} disabled={!!a.disabledAt} onClick={()=>open({kind:'account',person:a,op:'signout'})}>退出全部会话</Btn>
      <Btn icon={a.disabledAt?CheckCircle2:Ban} onClick={()=>open({kind:'account',person:a,op:a.disabledAt?'enable':'disable'})}>{a.disabledAt?'启用账号':'停用账号'}</Btn></div>
  </Sheet>
  if(v.kind==='account')return <Sheet title={actions[v.op]} close={close} label={'确认'+actions[v.op]} danger={v.op!=='enable'} submit={()=>save({action:'account',id:a.id,revision:a.revision,change:v.op})}>
    <strong>{short(a)}</strong><p>{impacts[v.op]}</p>
  </Sheet>
  const m=memberships.find(r=>r.projectId===projectId)
  const prev=m?assignments(m):[]
  const choicesForProject=[...choices.map(item=>({role:item.value,label:item.label})),...d.profiles.map(p=>({...profileGrant(p),label:p.name}))]
  const next=selected.map(value=>{
    const profile=d.profiles.find(item=>item.id===value)
    return {role:profile?.base??value,profileId:profile?.id??null,profileRevision:profile?.revision}
  })
  const same=prev.length===selected.length&&prev.every(entry=>selected.includes(assignmentKey(entry)))
  return <Sheet title={remove?'移出项目成员':'项目授权 · '+a.name+'（'+a.username+'）'} close={remove?()=>setRemove(false):close}
    other={!remove&&m&&<button type="button" className="df-role-remove" onClick={()=>setRemove(true)}>移出项目</button>}
    label={remove?'确认移出项目':'保存授权'} danger={remove} disabled={!projectId||(!remove&&(!selected.length||same))} submit={()=>save({action:'access',id:a.id,projectId,
    previous:m?prev.map(entry=>({role:entry.role,profileId:entry.profileId??null,profileRevision:entry.profileRevision??undefined})):null,
    next:remove?null:next})}>
    <div className="df-role-form">
      {remove?<div className="df-role-confirm"><b>确认将「{short(a)}」移出「{projectName(d,projectId)}」？</b>
        <p>该成员在本项目的 Agent 委托将撤销。贡献历史和其他项目的成员关系保留。</p></div>:<>
        <Select label="授权项目" value={projectId} placeholder="选择项目" options={d.projects.map(p=>({value:p.id,label:projectName(d,p.id)}))} onValueChange={id=>{
          const membership=memberships.find(entry=>entry.projectId===id)
          setProject(id);setRole(membership?assignments(membership).map(assignmentKey):[])
        }}/>
        {projectId&&<RolePicker key={projectId} rules={d.groups} choices={choicesForProject} selected={selected} previous={prev.map(assignmentKey)} onChange={setRole}/>}
      </>}
    </div>
  </Sheet>
}
export default function Admin(){
  const {user,id,navigate,notify,refresh,returnLabel,back}=useDevflow()
  const tab=Math.max(0,adminTabs.indexOf(id))
  const [term,setTerm]=useState(''),[status,setStatus]=useState(''),[d,setData]=useState<Directory>(),[problem,setProblem]=useState('')
  const [dialog,open]=useState<Dialog|null>(null),[nonce,reload]=useState(0)
  useEffect(()=>{
    let active=true
    const load=async()=>{try{const result=await adminRequest<Directory>();if(active){setData(result);setProblem('')}}catch(e:any){if(active){setData(undefined);open(null);setProblem(e.message);if(e.status===401||e.status===403)void refresh().catch(()=>{})}}}
    void load()
    const timer=setInterval(load,30000)
    return ()=>{active=false;clearInterval(timer)}
  },[nonce,user?.id])
  async function save(body:object){
    try{await adminRequest(body)}catch(e:any){
      if(e.code==='REVISION_CONFLICT'){open(null);reload(n=>n+1);notify(e.message);return}
      if(e.status===401||e.status===403)reload(n=>n+1)
      throw e
    }
    open(null);notify('已保存更改');reload(n=>n+1);void refresh().catch(()=>{})
  }
  if(!d)return problem?<Empty title="无法读取平台管理" detail={problem} action="重新加载" onClick={()=>reload(n=>n+1)}/>:<div className="skeleton" role="status">正在读取账号与授权…</div>
  const matches=(s:string)=>s.toLowerCase().includes(term.trim().toLowerCase())
  const users=d.users.filter(a=>(!status||(a.disabledAt?'已停用':'正常')===status)&&matches(short(a)+' '+summary(d,a)+(a.platformAdmin?' 平台管理员':'')))
  const events=d.events.filter(e=>matches([e.actor,e.username,e.subject,e.detail,e.action,e.project].join(' ')))
  const profiles=d.profiles.filter(p=>matches(p.name+' '+d.bases[p.base]))
  const reset=()=>{setTerm('');setStatus('')}
  const empty=<Empty onClick={reset}/>
  return <main className="workspace df-admin">
    <div className="heading"><h1>平台管理</h1><span className="grow"/><Tool label="刷新账号与权限" icon={RefreshCw} onClick={()=>reload(n=>n+1)}/><Btn onClick={()=>{if(!back())navigate('board','','menu')}}>{returnLabel||'返回工作台'}</Btn></div>
    <section className="panel inset"><Strip labels={['用户管理','角色与权限','管理记录']} counts={[d.users.length,d.profiles.length]} active={tab} onChange={i=>{navigate('admin',adminTabs[i],'replace');reset()}}/>
      <div className="toolbar"><SearchBox label={['搜索姓名、用户名、项目或角色','搜索角色或基础职责','搜索操作人、对象或项目'][tab]} value={term} onChange={setTerm}/>
        {tab===0&&<Pick label="全部状态" values={['正常','已停用']} value={status} onChange={setStatus}/>}<span className="grow"/>
        {tab===0&&<Btn icon={UserPlus} variant="primary" onClick={()=>open({kind:'create'})}>新建账号</Btn>}
        {tab===1&&<Btn icon={Plus} variant="primary" onClick={()=>open({kind:'profile'})}>新建角色</Btn>}
        {tab===2&&<small className="row"><History size={16}/>最近 200 条管理操作</small>}
      </div>
      {tab===0&&<><Table cls="df-role-table df-directory" cols={['成员','用户名','平台权限','项目 / 角色','状态','操作']} empty={empty} rows={users.map(a=><tr key={a.id}>
        <td><div className="row"><Users size={15}/><strong>{a.name}</strong>{a.id===user?.id&&<small>本人</small>}</div></td><td>{a.username}</td>
        <td>{a.platformAdmin?<span className="row blue"><ShieldCheck size={15}/>平台管理员</span>:'普通用户'}</td>
        <td className="df-assigned">{roles(d,a.id).map(m=><div key={m.projectId}>{projectName(d,m.projectId)} / {nameOf(d,m)}</div>)}{!roles(d,a.id).length&&<small>未分配项目</small>}</td>
        <td><span className={'pill '+(a.disabledAt?'orange':'jade')}>{a.disabledAt?'已停用':'正常'}</span></td>
        <td>{a.id===user?.id?<small>个人中心修改密码</small>:<div className="row">{!a.disabledAt&&<Link onClick={()=>open({kind:'access',person:a})}>项目授权</Link>}<Link onClick={()=>open({kind:'details',person:a})}>账号管理</Link></div>}</td></tr>)}/>
        <div className="df-foot">共 {users.length} 个账号 · {d.projects.length} 个项目　外部 Agent 由各项目单独授权。</div></>}
      {tab===1&&<><div className="df-note">在「用户管理 → 项目授权」为成员分配一个或多个角色。修改自定义角色会同步影响使用它的项目。</div>
        <Table cls="df-role-table df-profiles" cols={['自定义角色','基础职责','权限与能力','项目授权','操作']} rows={profiles.map(p=>{
          const n=d.memberships.filter(m=>assigned(m,p.id)).length
          return <tr key={p.id}><td><b>{p.name}</b></td><td>{d.bases[p.base]}</td><td className="df-assigned"><RoleScope compact rules={d.groups} roles={[profileGrant(p)]}/></td><td><Count n={n}/></td><td><div className="row"><Link onClick={()=>open({kind:'profile',profile:p})}>编辑</Link>{n===0&&<Link onClick={()=>open({kind:'delete',profile:p})}>删除</Link>}</div></td></tr>})}
          empty={term?empty:<div className="df-enroll"><Shield size={18}/>尚未创建自定义角色</div>}/>
        <h3 className="df-base">内置角色</h3><Table cls="df-role-table df-profiles df-builtins" cols={['职责','权限与能力','项目授权']} rows={Object.entries(roleLabels(d)).filter(([,label])=>matches(label)).map(([k,label])=><tr key={k}><td><b>{label}</b></td><td className="df-assigned"><RoleScope compact rules={d.groups} roles={[{role:k}]}/></td><td>{d.memberships.filter(m=>assigned(m,k)).length}</td></tr>)}/></>}
      {tab===2&&<Table cols={['时间','操作人','操作','对象','项目','详情']} rows={events.map(e=><tr key={e.id}><td>{stamp(e.createdAt,true)}</td><td>{e.actor} · {e.username}</td><td>{e.action}</td><td>{e.subject}</td><td>{e.project||'全平台'}</td><td className="df-assigned">{e.detail}</td></tr>)} empty={term?empty:<div className="df-enroll">暂无管理操作</div>}/>}
    </section>
    {dialog&&<Editor key={dialog.kind} d={d} dialog={dialog} open={open} close={()=>open(null)} save={save}/>}
  </main>
}
