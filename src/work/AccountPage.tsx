import {customRole,roleNames,hasDuty} from '../roles'
import {useRef,useState,type FormEvent} from 'react'
import {ArrowLeft,ArrowUpRight,Bell,Blocks,BookOpen,Clock3,Files,Folder,History,LockKeyhole,LogOut,Plus,Rocket,ShieldCheck,SlidersHorizontal,UserPlus,UserRound,Users} from 'lucide-react'
import {canManageHours,canWh} from '../workHours'
import {PendingReceipts} from '../ReceiptStatus'
import {useDevflow} from '../client'
import {appUrl} from '../basePath'
import {Alert,Avatar,Input} from '../ui'
import {AppearanceSettings} from './appearance/AppearancePage'
import {Btn,Count,Link,Who} from './controls'
import {useWork} from './context'
import {inTab,roles} from './model'
import {UserGuide} from './UserGuide'
import {PlatformChangelog} from './PlatformChangelog'
import {PLATFORM_NAME,PLATFORM_RELEASES,PLATFORM_VERSION} from './changelogData'

type Section='overview'|'guide'|'appearance'|'security'|'project'|'admin'|'changelog'

export function AccountPage(){
  const {project,user,data,items,version,id,loading,error,open,openMineGroup,go,navigate,logout,changePassword,confirmLeave,notify,allowedPage,inbox}=useWork()
  const {data:projectData,origin,returnLabel,back}=useDevflow()
  const skills=projectData.skills??[]
  const unread=project&&!loading&&!error?inbox.unread:0
  const notices=project&&!loading&&!error?inbox.total:0
  const isPlatformAdmin=user.platformAdmin===true
  const isProjectAdmin=!!project&&user.role==='admin'
  const editable=project?data.members.filter(m=>m.kind==='human'&&!m.example&&!m.disabled&&!customRole(m)&&m.role!=='admin'):[]
  const editableIds=new Set(editable.map(m=>m.id))
  const rootRef=useRef<HTMLElement>(null)
  const rawSection=(id||'overview') as Section
  const allowed=new Set<Section>(['overview','guide','appearance','security','changelog',...(project?['project' as const]:[]),...(isPlatformAdmin?['admin' as const]:[])])
  const section:Section=allowed.has(rawSection)?rawSection:'overview'
  const select=(next:Section)=>{
    if(next!==section)rootRef.current?.closest('.canvas')?.scrollTo({top:0,behavior:'instant'})
    navigate('account',next==='overview'?'':next)
  }

  const [current,setCurrent]=useState('')
  const [password,setPassword]=useState('')
  const [confirm,setConfirm]=useState('')
  const [pwError,setPwError]=useState('')
  const [savingPw,setSavingPw]=useState(false)

  async function submitPassword(event:FormEvent){
    event.preventDefault()
    if(savingPw)return
    if(!user.localDemo&&!current.trim()){setPwError('请输入当前密码');return}
    if(password.length<10){setPwError('新密码至少需要 10 位字符');return}
    if(password!==confirm){setPwError('两次输入的密码不一致');return}
    setPwError('')
    setSavingPw(true)
    try{
      await changePassword(current,password)
      setCurrent('');setPassword('');setConfirm('')
      notify('登录密码已更新，其他会话已退出')
    }catch(e){
      setPwError(e instanceof Error?e.message:'密码更新失败，请重试')
    }finally{
      setSavingPw(false)
    }
  }

  function signOut(){
    if(confirmLeave())void logout().catch((e:Error)=>notify(e.message))
  }

  const roleLabel=roleNames(user,roles)
  const navGroups=[
    {group:'个人',items:[
      {key:'overview' as Section,label:'概览与资料',icon:UserRound,badge:null as number|null},
      {key:'guide' as Section,label:'使用手册',icon:BookOpen,badge:null as number|null},
      {key:'appearance' as Section,label:'外观与音效',icon:SlidersHorizontal,badge:null as number|null},
      {key:'security' as Section,label:'账号与安全',icon:LockKeyhole,badge:null as number|null},
    ]},
    ...(project?[{group:'当前项目',items:[
      {key:'project' as Section,label:'项目、成员与通知',icon:Users,badge:notices||null},
    ]}]:[]),
    ...(isPlatformAdmin?[{group:'平台治理',items:[
      {key:'admin' as Section,label:'平台管理',icon:ShieldCheck,badge:null as number|null,tag:null as string|null},
    ]}]:[]),
    {group:'关于平台',items:[
      {key:'changelog' as Section,label:'更新记录',icon:Rocket,badge:null as number|null,tag:'平台 v'+PLATFORM_VERSION},
    ]},
  ]

  return <main ref={rootRef} className="workspace df-account df-appearance" data-account-page={section}>
    <div className="heading">
      <div>
        <h1>个人中心</h1>
        <small>将个人资料、外观与音效、账号安全、当前项目协作与平台治理清晰分区，按角色显示可用入口。</small>
      </div>
      <div className="row wrap">
        <Btn icon={ArrowLeft} onClick={()=>{if(!back())go('board',undefined,true)}}>{origin?.id ? returnLabel : '返回工作区'}</Btn>
      </div>
    </div>

    <div className="df-ac-shell">
      <aside className="panel df-ac-rail" aria-label="个人中心分区">
        {navGroups.map(group=><div key={group.group} className="df-ac-group">
          <h4>{group.group}</h4>
          {group.items.map(item=>{
            const Icon=item.icon
            const active=section===item.key
            return <button key={item.key} type="button" className={'df-ac-nav'+(active?' on':'')} aria-current={active?'page':undefined} onClick={()=>select(item.key)}>
              <Icon size={16} strokeWidth={1.75} aria-hidden/>
              <span>{item.label}</span>
              {item.badge!=null&&<Count n={item.badge}/>}
              {'tag' in item&&item.tag&&<span className="df-ac-ver">{item.tag}</span>}
            </button>
          })}
        </div>)}
      </aside>

      <div className="df-ac-main">
        {section==='overview'&&<div className="df-ac-stack">
          <section className="panel inset">
            <div className="df-ac-hero">
              <Avatar name={user.name} size="lg" src={appUrl('/brand/profile.svg')}/>
              <div className="df-ac-identity">
                <div className="row wrap">
                  <h2>{user.name}</h2>
                  <span className="pill blue">{roleLabel}</span>
                  {isPlatformAdmin&&<span className="pill violet">平台管理</span>}
                </div>
                <div className="df-ac-sub">
                  <span>当前项目：{project?.name??'尚未加入项目'}</span>
                  {project&&version&&<><span>·</span><span>项目版本 {version.name}</span></>}
                </div>
              </div>
              <div className="row wrap">
                <Btn icon={Folder} onClick={()=>open({kind:'project'})}>切换项目</Btn>
                <Btn icon={LogOut} onClick={signOut}>退出登录</Btn>
              </div>
            </div>
            {project&&!loading&&!error&&<div className="df-ac-stats">
              <button type="button" className="df-ac-stat" data-return-id="account-unread" onClick={()=>open({kind:'notifications'})}>
                <span>未读讨论</span><strong>{unread}</strong>
              </button>
              <button type="button" className="df-ac-stat" data-return-id="account-todos" onClick={()=>openMineGroup(0)}>
                <span>我的待办</span><strong>{items.filter(item=>inTab(item,0)).length}</strong>
              </button>
              <button type="button" className="df-ac-stat" onClick={()=>go('skills')}>
                <span>项目与全局 Skill</span><strong>{skills.length}</strong>
              </button>
              <button type="button" className="df-ac-stat" onClick={()=>select('project')}>
                <span>项目成员</span><strong>{data.members.length}</strong>
              </button>
            </div>}
          </section>

          {project&&<div className="df-ac-receipts panel"><PendingReceipts key={user.id+project.id} actor={user.id} project={project.id}/></div>}

          <div className="df-ac-two">
            <section className="panel">
              <div className="df-ac-head"><h3>个人与界面</h3></div>
              <div className="df-ac-pad df-ac-stack">
                <button type="button" className="df-ac-cardbtn" onClick={()=>select('guide')}>
                  <span className="tile violet"><BookOpen size={18}/></span>
                  <div>
                    <b>平台使用手册</b>
                    <small>一页看懂提案、需求池、看板联动、研发交付、发布检查与 Agent 协作逻辑</small>
                  </div>
                </button>
                <button type="button" className="df-ac-cardbtn" onClick={()=>select('appearance')}>
                  <span className="tile blue"><SlidersHorizontal size={18}/></span>
                  <div>
                    <b>外观与音效设置</b>
                    <small>显示模式、自由主题色与渐变质感、{isPlatformAdmin&&project?'组件圆角、':''}界面动效及 9 项音效试听</small>
                  </div>
                </button>
                <button type="button" className="df-ac-cardbtn" onClick={()=>select('security')}>
                  <span className="tile gray"><LockKeyhole size={18}/></span>
                  <div>
                    <b>{user.localDemo?'设置登录密码':'修改密码与账号安全'}</b>
                    <small>更新登录密码并立即退出其他已登录设备</small>
                  </div>
                </button>
              </div>
            </section>

            {project?<section className="panel">
              <div className="df-ac-head"><h3>当前项目协作</h3></div>
              <div className="df-ac-pad df-ac-stack">
                <button type="button" className="df-ac-cardbtn" onClick={()=>select('project')}>
                  <span className="tile blue"><Users size={18}/></span>
                  <div>
                    <b>成员角色与项目记忆</b>
                    <small>{project.name} 共 {data.members.length} 名成员，查看未读通知与历史决策交付记录</small>
                  </div>
                </button>
                <button type="button" className="df-ac-cardbtn" onClick={()=>go('skills')}>
                  <span className="tile jade"><Blocks size={18}/></span>
                  <div>
                    <b>Skill 目录与授权</b>
                    <small>查看项目与全局技能清单，核对申请范围与安装说明</small>
                  </div>
                </button>
              </div>
            </section>:<section className="panel">
              <div className="df-ac-head"><h3>项目空间</h3></div>
              <div className="df-ac-pad df-ac-stack">
                <button type="button" className="df-ac-cardbtn" onClick={()=>open({kind:'newProject'})}>
                  <span className="tile blue"><Plus size={18}/></span>
                  <div>
                    <b>新建项目</b>
                    <small>当前尚未加入任何项目，可创建新项目开始协作</small>
                  </div>
                </button>
              </div>
            </section>}
          </div>

          {isPlatformAdmin&&<section className="panel">
            <div className="df-ac-head">
              <h3>平台治理入口</h3>
              <span className="pill violet">仅平台管理员可见</span>
              <span className="grow"/>
              <Link icon={ArrowUpRight} onClick={()=>select('admin')}>查看平台治理分区</Link>
            </div>
            <div className="df-ac-pad">
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>用户管理、角色权限与管理审计记录</b>
                  <small>平台治理权限与项目内角色分开管理，仅平台管理员可见并可访问</small>
                </div>
                <div className="df-ac-lineval">
                  <Btn icon={ShieldCheck} onClick={()=>go('admin')}>打开平台管理</Btn>
                </div>
              </div>
            </div>
          </section>}
          <section className="panel">
            <div className="df-ac-pad">
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>{PLATFORM_NAME} v{PLATFORM_VERSION}</b>
                  <small>更新于 {PLATFORM_RELEASES[0].date} · 查看平台历次功能更新记录</small>
                </div>
                <div className="df-ac-lineval">
                  <Link icon={ArrowUpRight} onClick={()=>select('changelog')}>更新记录</Link>
                </div>
              </div>
            </div>
          </section>
        </div>}

        {section==='guide'&&<UserGuide/>}

        {section==='changelog'&&<PlatformChangelog/>}

        {section==='appearance'&&<section className="panel df-appearance-surface">
          <AppearanceSettings/>
        </section>}

        {section==='security'&&<div className="df-ac-stack">
          <section className="panel">
            <div className="df-ac-head">
              <h3>{user.localDemo?'设置登录密码':'修改密码'}</h3>
              <span className="grow"/>
              <span className={'pill '+(user.localDemo?'amber':'green')}>{user.localDemo?'本地免密中':'已设置密码'}</span>
            </div>
            <div className="df-ac-pad">
              <form className="df-ac-form" onSubmit={e=>void submitPassword(e)}>
                {user.localDemo?<Alert tone="warning" title="设置后关闭本地免密入口">以后请使用用户名 demo 和新密码登录。</Alert>:
                  <Input type="password" autoComplete="current-password" label="当前密码" placeholder="输入当前登录密码" value={current} onChange={e=>{setCurrent(e.target.value);setPwError('')}} required/>}
                <Input type="password" autoComplete="new-password" label="新密码" placeholder="至少 10 位" minLength={10} maxLength={128} value={password} onChange={e=>{setPassword(e.target.value);setPwError('')}} required/>
                <Input type="password" autoComplete="new-password" label="确认新密码" placeholder="再次输入新密码" value={confirm} onChange={e=>{setConfirm(e.target.value);setPwError('')}} required/>
                {pwError&&<div role="alert" className="red">{pwError}</div>}
                <div className="row wrap">
                  <Btn type="submit" variant="primary" icon={LockKeyhole} loading={savingPw}>保存密码</Btn>
                  <small>保存后将立即退出其他已登录设备</small>
                </div>
              </form>
            </div>
          </section>

          <section className="panel">
            <div className="df-ac-head"><h3>账号会话</h3></div>
            <div className="df-ac-pad">
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>当前登录账号 · {user.name}</b>
                  <small>退出登录后需要重新输入用户名和密码进入工作区</small>
                </div>
                <div className="df-ac-lineval">
                  <Btn icon={LogOut} onClick={signOut}>退出登录</Btn>
                </div>
              </div>
            </div>
          </section>
        </div>}

        {section==='project'&&project&&<div className="df-ac-stack">
          <section className="panel">
            <div className="df-ac-head">
              <h3>当前项目上下文</h3>
              <span className="grow"/>
              <Btn icon={Folder} onClick={()=>open({kind:'project'})}>切换项目</Btn>
              <Btn icon={Plus} onClick={()=>open({kind:'newProject'})}>新建项目</Btn>
            </div>
            <div className="df-ac-pad">
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>{project.name}</b>
                  <small>前缀 {project.prefix}{version?' · 当前版本 '+version.name:''} · 你的项目角色为「{roleLabel}」</small>
                </div>
                <div className="df-ac-lineval">
                  <Link icon={ArrowUpRight} onClick={()=>go('board')}>前往需求看板</Link>
                  {canWh(user,'wh_summary')&&<Link icon={Clock3} onClick={()=>go('wh-people')}>查看工时统计</Link>}
                  {canManageHours(user)&&<Link icon={SlidersHorizontal} onClick={()=>go('wh-plan-settings')}>工时开关</Link>}
                </div>
              </div>
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>通知与未读讨论</b>
                  <small>共 {notices} 条未读，其中 {unread} 条讨论。可直接回复讨论、核对提测改期和处理决定。</small>
                </div>
                <div className="df-ac-lineval">
                  <Btn icon={Bell} onClick={()=>open({kind:'notifications'})}>未读讨论与项目动态</Btn>
                </div>
              </div>
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>项目记忆</b>
                  <small>按关键词回查历史需求决策、交付记录、缺陷处理与版本复盘</small>
                </div>
                <div className="df-ac-lineval">
                  <Btn icon={Files} onClick={()=>open({kind:'history'})}>查询决策与交付记录</Btn>
                </div>
              </div>
            </div>
          </section>

          <section className="panel inset">
            <div className="df-ac-head">
              <h3>项目成员与角色</h3>
              <Count n={data.members.length}/>
              <span className="grow"/>
              {isProjectAdmin&&<div className="row wrap df-member-actions">
                {editable.length>0&&<Btn icon={Users} onClick={()=>open({kind:'access'})}>管理项目成员</Btn>}
                <Btn variant="primary" icon={UserPlus} onClick={()=>open({kind:'member'})}>添加成员</Btn>
              </div>}
              {!isProjectAdmin&&<small>仅项目管理员可增减成员与调整角色</small>}
            </div>
            {isProjectAdmin&&editable.length===0&&<div className="df-ac-hint">
              <small>当前列表仅有管理员、演示样例或外部执行端。点击「添加成员」加入新成员后，可直接在对应行调整角色或移出项目。</small>
            </div>}
            <div className="tableScroll">
              <table className="data df-ac-table df-role-table df-members">
                <thead><tr><th>成员</th><th>身份与状态</th><th>项目角色</th><th>操作</th></tr></thead>
                <tbody>
                  {data.members.map(m=><tr key={m.id}>
                    <td className="df-ac-nowrap"><Who name={m.name}/></td>
                    <td>
                      <div className="row wrap">
                        {m.id===user.id&&<span className="pill blue">本人</span>}
                        {m.example&&<span className="pill gray">样例</span>}
                        {m.disabled&&<span className="pill red">已停用</span>}
                        {(customRole(m)||m.disabled)&&<small>由平台管理员管理</small>}
                        {m.id!==user.id&&!m.example&&!m.disabled&&!customRole(m)&&<small>{m.kind==='agent'?'外部执行端':'项目成员'}</small>}
                      </div>
                    </td>
                    <td className="df-ac-roles"><span className={'pill '+(hasDuty(m,'pm')?'blue':'gray')}>{roleNames(m,roles)}</span></td>
                    <td className="df-ac-nowrap">
                      {isProjectAdmin&&editableIds.has(m.id)?<div className="row df-ac-ops">
                        <Link onClick={()=>open({kind:'access',memberId:m.id,remove:false})}>调整角色</Link>
                        <button type="button" className="link df-ac-danger-link" onClick={()=>open({kind:'access',memberId:m.id,remove:true})}>移出项目</button>
                      </div>:m.kind==='agent'?(allowedPage('agents')?<Link onClick={()=>go('agents')}>管理授权</Link>:<small>外部执行端</small>):
                      (customRole(m)||m.disabled)?(isPlatformAdmin?<Link onClick={()=>go('admin')}>平台管理</Link>:<small>由平台管理员管理</small>):
                      m.id===user.id?<small>当前本人</small>:
                      m.example?<small>演示样例</small>:
                      m.role==='admin'?(isPlatformAdmin?<Link onClick={()=>go('admin')}>平台管理</Link>:<small>项目管理员</small>):
                      <small>仅管理员可操作</small>}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="df-ac-head">
              <h3>技能授权</h3>
              <Count n={skills.length}/>
              <span className="grow"/>
              <Link icon={Blocks} onClick={()=>go('skills')}>查看 Skill 管理</Link>
            </div>
            <div className="df-ac-pad">
              <div className="df-ac-line">
                <div className="df-ac-linelabel">
                  <b>当前可用 {skills.length} 个 Skill</b>
                  <small>前往 Skill 目录浏览全局与项目技能，查看说明并核对授权范围</small>
                </div>
                <div className="df-ac-lineval">
                  <Btn icon={Blocks} onClick={()=>go('skills')}>查看 Skill 管理</Btn>
                </div>
              </div>
            </div>
          </section>
        </div>}

        {section==='admin'&&isPlatformAdmin&&<div className="df-ac-stack">
          <section className="panel">
            <div className="df-ac-head">
              <h3>平台治理</h3>
              <span className="pill violet">仅平台管理员可见</span>
              <span className="grow"/>
              <Btn variant="primary" icon={ShieldCheck} onClick={()=>go('admin')}>打开平台管理</Btn>
            </div>
            <div className="df-ac-pad df-ac-stack">
              <Alert tone="info" title="权限隔离">平台管理权限与项目内角色分别授予。普通项目管理员、产品和研发成员无法看到此分区，直接访问管理接口会返回 403。</Alert>
              <div className="df-ac-grid">
                <button type="button" className="df-ac-cardbtn" onClick={()=>go('admin')}>
                  <span className="tile blue"><Users size={18}/></span>
                  <div><b>用户管理</b><small>创建或停用平台账号、重置密码并配置所属项目成员身份</small></div>
                </button>
                <button type="button" className="df-ac-cardbtn" onClick={()=>go('admin','roles')}>
                  <span className="tile violet"><ShieldCheck size={18}/></span>
                  <div><b>角色与权限</b><small>新建或调整自定义角色，查看项目权限和可委托的 Agent 能力</small></div>
                </button>
                <button type="button" className="df-ac-cardbtn" onClick={()=>go('admin','audit')}>
                  <span className="tile gray"><History size={18}/></span>
                  <div><b>管理审计记录</b><small>按时间核对账号启停、角色变更与跨项目授权操作记录</small></div>
                </button>
              </div>
            </div>
          </section>
        </div>}
      </div>
    </div>
  </main>
}
