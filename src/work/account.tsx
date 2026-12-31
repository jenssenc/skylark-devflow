import {ProjectHistory} from './ProjectHistory'
import {PendingReceipts} from '../ReceiptStatus'
import {NotificationBell} from './Notifications'
import {useEffect,useState} from 'react'
import {Palette} from 'lucide-react'
import {Bell,Blocks,Bot,Check,ChevronDown,Folder,LogOut,Moon,Plus,Sun,UserPlus,Users} from 'lucide-react'
import {appUrl} from '../basePath'
import {Alert,Avatar,Input,Segmented,RolePicker,Select} from '../ui'
import {useDevflow} from '../client'
import {hoursInstalled} from '../workHours'
import {customRole,grants,roleNames,groups} from '../roles'
import {Btn,Count,Fact,JumpMenu,Link,Sheet,Tool,Unread,Who,options} from './controls'
import {useWork} from './context'
import {inTab,roles} from './model'
import {Blocks as Skills,Bug,Columns3,Files,GitBranch,Inbox,Sparkles,SquareCheck} from 'lucide-react'

const nav=[['board','需求看板',Columns3],['ideas','AI 提案',Sparkles],['pool','需求池',Inbox],['detail','迭代记录',Files],['mine','我的任务',SquareCheck],['bugs','Bug 管理',Bug],['versions','版本管理',GitBranch]] as const
const tools=[['agents','Agent 授权',Bot],['skills','Skill 管理',Skills]] as const
const Brand=({full=false}:{full?:boolean})=> <><img src={appUrl('/brand/skylark-white.svg')} alt=""/><span>云雀</span>{full&&<small className="brand-en">Skylark</small>}</>
export function Login(){
  const {login,error,dark,setDark,refresh}=useDevflow()
  const [local,setLocal]=useState(false)
  const [username,setUsername]=useState('')
  const [password,setPassword]=useState('')
  const [problem,setProblem]=useState('')
  const [busy,setBusy]=useState('')
  const [attempt,setAttempt]=useState(0)
  useEffect(()=>{document.title='云雀 Skylark · 多 Agent 自动化研发平台'},[])
  useEffect(()=>{
    const controller=new AbortController()
    fetch(appUrl('/api/bootstrap'),{signal:controller.signal,cache:'no-store'}).then(async r=>{
      if(!r.ok)throw Error('初始化失败')
      setLocal((await r.json()).localDemo===true)
    }).catch(()=>{if(!controller.signal.aborted)setProblem('无法连接工作区，请重试。')})
    return ()=>controller.abort()
  },[attempt])
  async function enter(demo=false){
    if(busy)return
    setBusy(demo?'demo':'password');setProblem('')
    try{await login(demo?'demo':username.trim(),demo?'':password)}catch(e:any){setProblem(e.message)}finally{setBusy('')}
  }
  return <main className="work-login"><section className="panel">
    <div className="work-login-head">
      <div className="heading"><h1 className="brand"><Brand full/></h1><Tool label={dark?'切换浅色':'切换深色'} icon={dark?Sun:Moon} onClick={()=>setDark(!dark)}/></div>
      <p className="work-login-sub">团队与多 Agent 协同的自动化研发工作台</p>
    </div>
    <form className="fields" onSubmit={e=>{e.preventDefault();void enter()}}>
      <Input label="用户名" autoComplete="username" required value={username} onChange={e=>setUsername(e.target.value)}/>
      <Input type="password" label="密码" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/>
      {(problem||error)&&<div role="alert"><Alert tone="danger" title={problem||String(error)}/><Link onClick={()=>{setProblem('');setAttempt(a=>a+1);void refresh().catch(e=>setProblem(e.message))}}>重试连接</Link></div>}
      <div className="work-login-actions">
        <Btn variant="primary" type="submit" loading={busy==='password'} disabled={!!busy}>登录</Btn>
        {local&&<Btn icon={Folder} onClick={()=>void enter(true)} disabled={!!busy} loading={busy==='demo'}>进入本地工作区</Btn>}
      </div>
    </form></section></main>
}
export function Header(){
  const {project,user,data,items,page,id,goMenu:go,open,dark,setDark,loading,error,allowedPage,backFromDetail,inbox:messages}=useWork()
  const ready=!!project&&!loading&&!error
  const active=page==='list'||page==='gantt'||page==='wh-gantt'?'board':page.startsWith('wh-')?'mine':page
  const {unread,rejections,decisions:notifications,dates:dateNotices,total}=messages
  const rejected=rejections.length,answers=notifications.length
  useEffect(()=>{
    const item=document.querySelector<HTMLElement>('.work-header .topnav .active')
    const rail=item?.parentElement
    if(!item||!rail)return
    // Keep the selected page visible after rotation without scrolling the workspace.
    const reveal=()=>{
      const bounds=rail.getBoundingClientRect(),rect=item.getBoundingClientRect()
      if(rect.left<bounds.left)rail.scrollLeft+=rect.left-bounds.left
      else if(rect.right>bounds.right)rail.scrollLeft+=rect.right-bounds.right
    }
    reveal()
    const observer=new ResizeObserver(reveal)
    observer.observe(rail)
    observer.observe(item)
    return ()=>observer.disconnect()
  },[active,project?.id,ready])
  useEffect(()=>{
    const whTitles:Record<string,string>={'wh-plan':'工时排期','wh-plan-year':'半年与全年排期','wh-plan-settings':'工作日历与开关','wh-plan-export':'导出排期表',
    'wh-week':'我的工时','wh-entry':'登记工时','wh-draft':'核对工作记录','wh-people':'工时统计','wh-calendar':'工时日历','wh-requests':'需求投入','wh-detail':'需求投入明细','wh-versions':'项目与版本投入','wh-analysis':'投入分析','wh-estimate':'历史估时参考','wh-export':'导出 Excel','wh-settings':'工时规则与月度封存'}
    const title=page==='admin'?'平台管理':page==='appearance'?'外观与音效':page==='account'?'个人中心':page==='agents'?'Agent 授权':whTitles[page]??[...nav,...tools].find(([name])=>name===active)?.[1]??'工作区'
    document.title=[page==='list'?'需求列表':page==='gantt'||page==='wh-gantt'?'需求甘特表':title,project?.name,'云雀 Skylark'].filter(Boolean).join(' · ')
  },[page,project?.name])
  const badges:Record<string,number|undefined>=ready?{ideas:data.proposals.filter(p=>p.state==='待审核').length,mine:items.filter(x=>inTab(x,0)).length}:{}
  const visibleTools=tools.filter(([key])=>key!=='agents'||allowedPage(key))
  const entries=[...nav,...visibleTools,['account','个人中心'] as const]
  function navigate(key:string){
    if(key==='board'&&active===key&&id)backFromDetail()
    else go(key)
  }
  function item([key,name,Icon]:typeof nav[number]|typeof tools[number]) {
    const n=badges[key]
    return <button key={key} className={'navitem '+(active===key?'active':'')} aria-current={active===key?'page':undefined} onClick={()=>navigate(key)}><Icon size={17} strokeWidth={1.75}/>{name}{n!=null&&<Count n={n}/>}</button>
  }
  return <header className="topbar work-header"><button className="brand" title="云雀 Skylark" aria-label="云雀 Skylark" onClick={()=>go('board')}><Brand/></button>
    <button className="project" title={project?.name} onClick={()=>open({kind:'project'})}><Folder className="blue" size={16}/><span>{project?.name||'选择项目'}</span><ChevronDown size={14}/></button>
    <nav className="topnav" aria-label="项目导航">{project&&nav.map(item)}</nav>
    <div className="account">{project&&visibleTools.map(item)}<i className="divider"/>
      {ready&&<NotificationBell><button className="work-bell" aria-label={'通知，'+unread+' 条未读讨论'+(answers?'，'+answers+' 条待确认或补证':'')+(rejected?'，'+rejected+' 条需求否决通知':'')+(dateNotices.length?'，'+dateNotices.length+' 条提测日期通知':'')+(messages.tasks.length?'，'+messages.tasks.length+' 条任务通知':'')+(messages.mentions?'，'+messages.mentions+' 条提到了你':'')} aria-haspopup="dialog" title={total?'通知 · '+total+' 条未读':'通知'}><Bell size={16}/><Unread n={total}/></button></NotificationBell>}
      <Tool label={dark?'切换浅色':'切换深色'} icon={dark?Sun:Moon} onClick={()=>setDark(!dark)}/>
      <button className={'person'+(active==='account'?' active':'')} aria-current={active==='account'?'page':undefined} aria-label="个人中心" title={user.name} onClick={()=>go('account')}><Avatar name={user.name} src={appUrl('/brand/profile.svg')} size="sm"/><span>{user.name}</span><ChevronDown size={14}/></button></div>
    {project&&<JumpMenu title="全部入口" labels={entries.map(([,label])=>label)} counts={entries.map(([key])=>badges[key])}
      active={entries.findIndex(([key])=>key===active)} onChange={i=>navigate(entries[i][0])}/>}
  </header>
}
export function Account({kind,memberId,removeMode}:{kind:string;memberId?:string;removeMode?:boolean}){
  const {page,project,projects,user,data,open,close,go,dark,setDark,logout,switchProject,createProject,createMember,changeAccess,changePassword,confirmLeave,notify}=useWork()
  const editable=data.members.filter(m=>m.kind==='human'&&!m.example&&!m.disabled&&!customRole(m)&&m.role!=='admin')
  const initialMember=memberId?editable.find(m=>m.id===memberId):undefined
  const [name,setName]=useState(''),[prefix,setPrefix]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState('')
  const [original,setOriginal]=useState(initialMember)
  const [chosen,setChosen]=useState<string[]>(initialMember?grants(initialMember).map(entry=>entry.role):['member'])
  const role=chosen[0]
  const [existing,setExisting]=useState(false)
  const [current,setCurrent]=useState('')
  const [confirm,setConfirm]=useState('')
  const [switching,setSwitching]=useState(false)
  async function change(id:string){
    if(project?.id===id)return close()
    if(!confirmLeave()||switching)return
    setSwitching(true)
    try{await switchProject(id)}catch(e:any){notify(e.message)}finally{setSwitching(false)}
  }
  const [selected,setSelected]=useState(initialMember?.id??'')
  const [remove,setRemove]=useState(!!removeMode)
  const person=editable.find(m=>m.id===selected)
  const previousRoles=original?grants(original).map(entry=>entry.role):[]
  const changed=chosen.length!==previousRoles.length||chosen.some(value=>!previousRoles.includes(value))
  const projectRules=hoursInstalled&&user.workHours?.enabled?groups:groups.filter(([key])=>!key.startsWith('wh_'))
  const rolePicker=<RolePicker key={selected} rules={projectRules} selected={chosen} previous={previousRoles} onChange={setChosen}/>
  switch(kind){
    case 'password':return <Sheet title={user.localDemo?'设置登录密码':'修改密码'} close={close} label="保存密码" submit={async()=>{
      if(password!==confirm)throw Error('两次输入的密码不一致')
      await changePassword(current,password);close();notify('登录密码已更新，其他会话已退出')
    }}>
      {user.localDemo?<Alert tone="warning" title="设置后关闭本地免密入口">以后请使用用户名 demo 和新密码登录。</Alert>:<Input type="password" autoComplete="current-password" label="当前密码" value={current} onChange={e=>setCurrent(e.target.value)} required/>}
      <Input type="password" autoComplete="new-password" label="新密码" value={password} minLength={10} maxLength={128} placeholder="至少 10 位" onChange={e=>setPassword(e.target.value)} required/>
      <Input type="password" autoComplete="new-password" label="确认新密码" value={confirm} onChange={e=>setConfirm(e.target.value)} required/>
    </Sheet>
    case 'access':return <Sheet title={remove?'移出项目成员':memberId&&original?'调整角色 · '+original.name:'管理项目成员'}
      close={remove&&!removeMode?()=>setRemove(false):close} danger={remove}
      other={!memberId&&!remove&&person&&<button type="button" className="df-role-remove" onClick={()=>setRemove(true)}>移出项目</button>}
      disabled={!person||(!remove&&(!chosen.length||!changed))} label={remove?'确认移出项目':'更新角色'} submit={async()=>{
      if(!person||!original)return
      const previous={id:person.id,previous:original.role,previousRoles}
      await changeAccess(remove?{action:'remove',...previous}:{action:'role',...previous,role,roles:chosen})
      if(page==='account')close();else open({kind:'members'})
      notify(remove?'已将 '+person.name+' 移出当前项目':'项目权限已更新')
    }}>
      <div className="df-role-form">
        {!memberId&&!remove&&<Select label="成员" placeholder="选择项目成员" value={selected} options={editable.map(m=>({value:m.id,label:m.name}))} onValueChange={v=>{
          const target=editable.find(m=>m.id===v)
          setSelected(v);setOriginal(target);setChosen(target?grants(target).map(entry=>entry.role):[])
        }}/>}
        {person?remove?<div className="df-role-confirm"><b>确认将「{person.name}」移出「{project?.name}」？</b>
          <p>该成员在本项目的 Agent 委托将撤销。贡献历史和其他项目的成员关系保留。</p></div>:rolePicker:
          (memberId||original)&&<small role="alert">成员权限已变化，请关闭后重新选择。</small>}
      </div>
    </Sheet>
    case 'history':return <ProjectHistory/>
    case 'project':return <Sheet title="项目切换" close={close}>{projects.map(p=><button type="button" key={p.id} className="row projectrow" disabled={switching} onClick={()=>void change(p.id)}><Folder size={21} className="blue"/><b>{p.name}</b><small>{p.prefix} · {roleNames(p,roles)}</small><span className="grow"/>{project?.id===p.id&&<Check size={18} className="blue"/>}</button>)}<Btn icon={Plus} onClick={()=>open({kind:'newProject'})}>新建项目</Btn></Sheet>
    case 'newProject':return <Sheet title="新建项目" close={close} label="创建项目" submit={async()=>{if(!confirmLeave())return;await createProject(name.trim(),prefix.trim().toUpperCase());notify('已创建项目')}}>
      <Input label="项目名称" value={name} maxLength={40} required onChange={e=>setName(e.target.value)}/><Input label="编号前缀" placeholder="如 PM" description="2 至 10 位英文字母或数字，以字母开头" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" value={prefix} onChange={e=>setPrefix(e.target.value)}/></Sheet>
    case 'members':return <Sheet title="项目成员" close={close} other={user.role==='admin'&&<Btn variant="primary" icon={UserPlus} onClick={()=>open({kind:'member'})}>添加成员</Btn>}>
      {data.members.map(m=><div className="row" key={m.id}><Who name={m.name}/>{m.id===user.id&&<small>本人</small>}{m.example&&<small>样例</small>}{m.disabled&&<small className="red">已停用</small>}{(customRole(m)||m.disabled)&&<small>由平台管理员管理</small>}<span className="grow"/><span>{roleNames(m,roles)}</span></div>)}
      {user.role==='admin'&&editable.length>0&&<Link icon={Users} onClick={()=>open({kind:'access'})}>管理项目成员</Link>}</Sheet>
    case 'member':return <Sheet title="添加成员" close={close} label="添加成员" disabled={!chosen.length} submit={async()=>{if(existing)await changeAccess({action:'link',username:username.trim(),name:name.trim(),role,roles:chosen});else await createMember({name:name.trim(),username:username.trim(),password,role,roles:chosen});setPassword('');if(page==='account')close();else open({kind:'members'});notify('已添加项目成员')}}>
      <div className="df-role-form">
      <Segmented label="账号来源" className="segments" options={options(['新建账号','已有账号'])} value={existing?'已有账号':'新建账号'} onValueChange={v=>{setExisting(v==='已有账号');setPassword('')}}/>
      <Input label="姓名" maxLength={32} required value={name} onChange={e=>setName(e.target.value)}/><Input label="用户名" required minLength={3} maxLength={40} placeholder="3 至 40 位英文、数字、点、下划线或短横线" autoComplete="off" value={username} onChange={e=>setUsername(e.target.value)}/>
      {!existing&&<Input type="password" label="初始密码" autoComplete="new-password" required minLength={10} maxLength={128} placeholder="至少 10 位" value={password} onChange={e=>setPassword(e.target.value)}/> }
      {rolePicker}</div></Sheet>
    default:return <Sheet title="个人中心" close={close} label="完成" submit={close} other={<Link icon={LogOut} onClick={()=>{if(confirmLeave())void logout().catch((e:Error)=>notify(e.message))}}>退出登录</Link>}>
      <div className="row"><Avatar name={user.name} size="lg" src={appUrl('/brand/profile.svg')}/><div className="work-account-identity"><h2>{user.name}</h2><small>{roleNames(user,roles)} · {project?.name}</small></div></div>
      <Fact label="界面外观"><div className="row wrap"><Segmented label="外观" className="segments" value={dark?'深色':'浅色'} options={options(['浅色','深色'])} onValueChange={v=>setDark(v==='深色')}/><Link icon={Palette} onClick={()=>go('appearance')}>外观与音效</Link></div></Fact>
      <Fact label="账号安全"><Link onClick={()=>open({kind:'password'})}>{user.localDemo?'设置登录密码':'修改密码'}</Link></Fact>
      {user.platformAdmin===true&&<Fact label="平台"><Link icon={Users} onClick={()=>go('admin')}>平台管理</Link></Fact>}
      {project&&<><PendingReceipts key={user.id+project.id} actor={user.id} project={project.id}/>
        <Fact label="项目成员"><Link icon={Users} onClick={()=>open({kind:'members'})}>成员与角色 <Count n={data.members.length}/></Link></Fact>
        <Fact label="通知"><Link icon={Bell} onClick={()=>open({kind:'notifications'})}>未读讨论与项目动态</Link></Fact>
        <Fact label="项目记忆"><Link icon={Files} onClick={()=>open({kind:'history'})}>查询决策与交付记录</Link></Fact>
        <Fact label="技能授权"><Link icon={Blocks} onClick={()=>go('skills')}>查看 Skill 管理</Link></Fact></>}
    </Sheet>
  }
}
