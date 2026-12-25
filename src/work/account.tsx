import {ProjectHistory} from './ProjectHistory'
import {PendingReceipts} from '../ReceiptStatus'
import {pendingReceipt} from './DecisionReceipts'
import {useEffect,useRef,useState} from 'react'
import {Palette} from 'lucide-react'
import {captureSoundScope,emitSoundEvent} from './appearance/soundService'
import {Bell,Blocks,Bot,Check,ChevronDown,ChevronRight,Folder,LogOut,Moon,Plus,Sun,UserPlus,Users} from 'lucide-react'
import {appUrl} from '../basePath'
import {Alert,Avatar,Input,Segmented,Checkbox,Select} from '../ui'
import {useDevflow} from '../client'
import type {Role} from '../types'
import {Btn,Count,Fact,Link,Sheet,Tool,Unread,Who,options} from './controls'
import {useWork} from './context'
import {canDecide,decisionAssignedTo,inTab,isPM,needsTransfer,permits,ref,roles,selectItem,stamp,unreadRejections} from './model'
import {mergeUpdates} from './updates'
import {useProgressAlerts} from './ProgressSummary'
import {testDateNotices} from '../wh/testDate'
import {Blocks as Skills,Bug,Columns3,Files,GitBranch,Inbox,Sparkles,SquareCheck} from 'lucide-react'

const nav=[['board','需求看板',Columns3],['ideas','AI 提案',Sparkles],['pool','需求池',Inbox],['detail','迭代记录',Files],['mine','我的任务',SquareCheck],['bugs','Bug 管理',Bug],['versions','版本管理',GitBranch],['skills','Skill 管理',Skills]] as const
const Brand=({full=false}:{full?:boolean})=> <><img src={appUrl('/brand/skylark-white.svg')} alt=""/><span>云雀</span>{full&&<small className="brand-en">Skylark</small>}</>
export function Login(){
  const {login,error,dark,setDark,refresh}=useDevflow()
  const [local,setLocal]=useState(false)
  const [username,setUsername]=useState('')
  const [password,setPassword]=useState('')
  const [problem,setProblem]=useState('')
  const [busy,setBusy]=useState('')
  const [attempt,setAttempt]=useState(0)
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
  return <main className="work-login"><section className="panel"><div className="heading"><h1 className="brand"><Brand full/></h1><Tool label={dark?'切换浅色':'切换深色'} icon={dark?Sun:Moon} onClick={()=>setDark(!dark)}/></div>
    <form className="fields" onSubmit={e=>{e.preventDefault();void enter()}}>
      <Input label="用户名" autoComplete="username" required value={username} onChange={e=>setUsername(e.target.value)}/>
      <Input type="password" label="密码" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)}/>
      {(problem||error)&&<div role="alert"><Alert tone="danger" title={problem||String(error)}/><Link onClick={()=>{setProblem('');setAttempt(a=>a+1);void refresh().catch(e=>setProblem(e.message))}}>重试连接</Link></div>}
      <Btn variant="primary" type="submit" loading={busy==='password'} disabled={!!busy}>登录</Btn>
      {local&&<Btn icon={Folder} onClick={()=>void enter(true)} disabled={!!busy} loading={busy==='demo'}>进入本地工作区</Btn>}
    </form></section></main>
}
export function Header(){
  const {project,user,data,items,page,id,go,open,dark,setDark,loading,error,allowedPage,backFromDetail}=useWork()
  const ready=!!project&&!loading&&!error
  const active=page==='list'||page==='gantt'||page==='wh-gantt'?'board':page.startsWith('wh-')?'mine':page
  const unread=data.requirements.reduce((n,r)=>n+r.unread,0)
  const rejections=unreadRejections(data.requirements,user.id)
  const notifications=data.decisions.filter(d=>pendingReceipt(d,user.id)||permits(user,'discuss')&&d.supplement?.actorId===user.id)
  const dateNotices=testDateNotices(data.requirements,user)
  const rejected=rejections.length,answers=notifications.length
  const inbox=useRef<Set<string>|null>(null)
  useEffect(()=>{
    // Mirror the bell, never the global activity feed, on verified snapshots.
    if(!ready){inbox.current=null;return}
    const current=new Map<string,'notification'|'attention'>()
    for(const {req,notice} of dateNotices)current.set('date/'+req.id+'/'+notice.revision,'notification')
    for(const {req,notice} of rejections)current.set('reject/'+req.id+'/'+notice.revision,'attention')
    for(const d of notifications)current.set('decision/'+d.id+'/'+d.revision,d.supplement?'attention':'notification')
    for(const r of data.requirements)if(r.unread)for(const c of r.comments.slice(r.reads?.[user.id]??0)){
      if(c.by!==user.name)current.set('discussion/'+r.id+'/'+c.id,'notification')
    }
    const previous=inbox.current,scope=captureSoundScope()
    inbox.current=new Set(current.keys())
    if(scope&&previous)for(const [id,type] of current)if(!previous.has(id)){
      void emitSoundEvent({...scope,id,type});break
    }
  },[ready,data,user.id,user.name])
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
    const whTitles:Record<string,string>={'wh-week':'我的工时','wh-entry':'登记工时','wh-draft':'核对工作记录','wh-people':'工时统计','wh-calendar':'工时日历','wh-requests':'需求投入','wh-detail':'需求投入明细','wh-versions':'项目与版本投入','wh-analysis':'投入分析','wh-estimate':'历史估时参考','wh-export':'导出 Excel','wh-settings':'工时规则与月度封存'}
    const title=page==='admin'?'平台管理':page==='appearance'?'外观与音效':page==='account'?'个人中心':page==='agents'?'Agent 授权':whTitles[page]??nav.find(([name])=>name===active)?.[1]??'Agent 授权'
    document.title=[page==='list'?'需求列表':page==='gantt'||page==='wh-gantt'?'需求甘特表':title,project?.name,'云雀 Skylark'].filter(Boolean).join(' · ')
  },[page,project?.name])
  function item([key,name,Icon]:typeof nav[number]) {
    const n=key==='ideas'?data.proposals.filter(p=>p.state==='待审核').length:key==='mine'?items.filter(x=>inTab(x,0)).length:null
    const navigate=key==='board'&&active===key&&id?backFromDetail:()=>go(key)
    return <button key={key} className={'navitem '+(active===key?'active':'')} aria-current={active===key?'page':undefined} onClick={navigate}><Icon size={17} strokeWidth={1.75}/>{name}{ready&&n!==null&&<Count n={n}/>}</button>
  }
  return <header className="topbar work-header"><button className="brand" title="云雀 Skylark" aria-label="云雀 Skylark" onClick={()=>go('board')}><Brand/></button>
    <button className="project" title={project?.name} onClick={()=>open({kind:'project'})}><Folder className="blue" size={16}/><span>{project?.name||'选择项目'}</span><ChevronDown size={14}/></button>
    <nav className="topnav" aria-label="项目导航">{project&&nav.slice(0,7).map(item)}</nav><div className="account">{project&&allowedPage('agents')&&<button key="agents" className={'navitem '+(active==='agents'?'active':'')} aria-current={active==='agents'?'page':undefined} onClick={()=>go('agents')}><Bot size={17} strokeWidth={1.75}/>Agent 授权</button>}{project&&item(nav[7])}<i className="divider"/>
      {ready&&<button className="work-bell" aria-label={'通知，'+unread+' 条未读讨论'+(answers?'，'+answers+' 条待确认或补证':'')+(rejected?'，'+rejected+' 条需求否决通知':'')+(dateNotices.length?'，'+dateNotices.length+' 条提测日期通知':'')} title="通知" onClick={()=>open({kind:'notifications'})}><Bell size={16}/><Unread n={unread+answers+rejected+dateNotices.length}/></button>}
      <Tool label={dark?'切换浅色':'切换深色'} icon={dark?Sun:Moon} onClick={()=>setDark(!dark)}/>
      <button className={'person'+(active==='account'?' active':'')} aria-current={active==='account'?'page':undefined} aria-label="个人中心" onClick={()=>go('account')}><Avatar name={user.name} src={appUrl('/brand/profile.svg')} size="sm"/><span>{user.name}</span><ChevronDown size={14}/></button></div>
  </header>
}
const events:Record<string,string>={'requirement.create':'新建需求','requirement.edit':'更新需求','requirement.schedule':'排期','requirement.move':'调整阶段','requirement.accept':'产品验收','requirement.reject':'否决需求','requirement.restore':'恢复评估','requirement.claim':'领取需求','requirement.comment':'发表讨论','task.create':'拆分任务','task.claim':'领取任务','task.signal':'同步开发记录','task.reference':'补充依据','task.deliver':'提交联调','task.feedback':'预览退回','task.integrate':'完成联调','task.verify':'提交验证结论','task.invalidate':'要求复验','task.assist':'请求协助','task.resume':'解除协助','decision.create':'请求决策','decision.resolve':'答复决策','bug.create':'提交缺陷','bug.fix':'提交修复','bug.retest':'复测','version.release':'登记发布','proposal.adopt':'采纳提案'}
Object.assign(events,{'requirement.testDate':'更新预计提测日','decision.manage':'跟进决定','decision.ack':'确认收到决定','agent.ackDecision':'执行端确认收到决定',
  'task.resources':'更新工作范围','task.negotiate':'协商重叠','task.changeBasis':'更新交付依据','task.reviewImpact':'核对复验范围',
  'task.handoff':'交回开发任务','bug.handoff':'交回缺陷','proposal.review':'提交复盘'})
function Notifications(){
  const {data,user,show,open,close,go,items,setMineTab,act,notify}=useWork()
  const rejected=unreadRejections(data.requirements,user.id)
  const [reading,setReading]=useState('')
  const [allAlerts,setAllAlerts]=useState(false)
  const [allUnread,setAllUnread]=useState(false)
  const [allRecent,setAllRecent]=useState(false)
  const pending=items.filter(x=>x.tab===11)
  const laterItems=data.decisions.filter(d=>d.state==='待决策'&&(permits(user,'discuss')&&d.supplement?.actorId===user.id||
    decisionAssignedTo(d,user)&&(d.supplement||Date.parse(d.revisitAt)>Date.now())||
    canDecide(user)&&!decisionAssignedTo(d,user)&&needsTransfer(d,data.members)))
    .flatMap(decision=>{const req=data.requirements.find(r=>r.id===decision.req);return req?[{decision,req}]:[]})
  const answerItems=data.decisions.filter(d=>pendingReceipt(d,user.id))
    .flatMap(decision=>{const req=data.requirements.find(r=>r.id===decision.req);return req?[{decision,req}]:[]})
  const pmAlerts=useProgressAlerts(isPM(user))
  const unread=data.requirements.filter(r=>r.unread)
  const recent=mergeUpdates(data.events.filter(e=>events[e.type]))
  const dateNotices=testDateNotices(data.requirements,user)
  const actionTotal=dateNotices.length+rejected.length+pending.length+laterItems.length+answerItems.length+pmAlerts.length+unread.length
  const visibleAlerts=allAlerts?pmAlerts:pmAlerts.slice(0,4)
  const visibleUnread=allUnread?unread:unread.slice(0,5)
  const visibleRecent=allRecent?recent:recent.slice(0,6)
  return <Sheet title="通知" close={close}>
    <div className="work-notify">
      {actionTotal===0&&recent.length===0?<div className="work-notify-blank">
        <div className="tile gray"><Bell size={18}/></div>
        <b>暂无通知</b>
        <span>未读讨论、待确认决定或阻塞提醒会显示在这里。</span>
      </div>:<>
        {actionTotal>0?<section className="work-notify-section">
          <div className="work-notify-head"><h3>待处理</h3><Count n={actionTotal}/></div>
          <div className="work-notify-list">
            {dateNotices.map(({req,notice})=><button key={'date/'+req.id} type="button" disabled={!!reading}
              className="work-notify-item work-notify-row" onClick={async()=>{
                setReading('date/'+req.id)
                try{
                  await act('requirement.readTestDate',{...ref(req),noticeRevision:notice.revision})
                  show(req,2)
                }catch(e){notify(e instanceof Error?e.message:'请刷新后查看最新提测日期')}
                finally{setReading('')}
              }}>
              <span className="work-notify-main">
                <span className="work-notify-top"><span className="work-notify-code">{req.id}</span><span className="work-notify-title">{req.title}</span></span>
                <span className="work-notify-meta">{notice.by} · 预计提测日 {notice.from||'待确定'} → {notice.to||'待确定'}</span>
              </span><ChevronRight size={14} aria-hidden/>
            </button>)}
            {rejected.map(({req,notice})=>{
              const key=req.id+'/'+notice.revision
              return <div key={'reject/'+key} className="work-notify-item work-notify-reject">
                <div className="work-notify-top">
                  <span className="work-notify-code">{req.id}</span>
                  <span className="work-notify-title">{req.title}</span>
                  <span className="work-notify-side"><span className="pill red">需求否决</span></span>
                </div>
                <p className="work-notify-reason noteText">{notice.reason}</p>
                <div className="work-notify-reject-foot">
                  <small>{notice.by} · {stamp(notice.time,true)}{notice.restoredAt?' · 此后已恢复评估':''}</small>
                  <span className="grow"/>
                  <Btn size="sm" disabled={!!reading} loading={reading===key} onClick={async()=>{
                    setReading(key)
                    try{await act('requirement.readRejection',{...ref(req),rejectionRevision:notice.revision});show(req,req.version?2:0)}
                    catch(e){notify(e instanceof Error?e.message:'请刷新后再查看通知')}
                    finally{setReading('')}
                  }}>查看 {req.id} 并标为已读</Btn>
                </div>
              </div>
            })}
            {pending.length>0&&<button type="button" className="work-notify-item work-notify-row" onClick={()=>{go('mine');setMineTab(11)}}>
              <span className="work-notify-main">
                <span className="work-notify-top"><span className="work-notify-title">等我决定</span></span>
                <span className="work-notify-meta">{pending.length} 项决策等待你的结论</span>
              </span>
              <span className="work-notify-side"><Count n={pending.length}/><ChevronRight size={14} className="work-notify-arrow" aria-hidden/></span>
            </button>}
            {laterItems.map(({decision,req})=>{
              const transfer=needsTransfer(decision,data.members)
              return <button type="button" key={'later/'+decision.id} className="work-notify-item work-notify-row" onClick={()=>open({kind:'resolve',req,decision})}>
                <span className="work-notify-main">
                  <span className="work-notify-top"><span className="work-notify-code">{decision.id}</span><span className="work-notify-title">{decision.title}</span></span>
                  <span className="work-notify-meta">{transfer?'原裁决人无法处理，需明确转交':(decision.supplement?.name||'推迟')+' · '+stamp(decision.revisitAt)}</span>
                </span>
                <span className="work-notify-side"><span className={'pill '+(transfer?'orange':'amber')}>{transfer?'待转交':decision.supplement?'待补证':'待复看'}</span></span>
              </button>
            })}
            {answerItems.map(({decision,req})=><button type="button" key={'answer/'+decision.id} className="work-notify-item work-notify-row" onClick={()=>open({kind:'resolve',req,decision})}>
              <span className="work-notify-main">
                <span className="work-notify-top"><span className="work-notify-code">{decision.id}</span><span className="work-notify-title">{decision.title}</span></span>
                <span className="work-notify-meta">{decision.resolvedBy} · {stamp(decision.resolvedAt)}</span>
              </span>
              <span className="work-notify-side"><span className="pill blue">待确认</span></span>
            </button>)}
            {visibleAlerts.map(item=><button type="button" key={item.key} className="work-notify-item work-notify-row" onClick={item.onClick}>
              <span className="work-notify-main">
                <span className="work-notify-top">{item.code&&<span className="work-notify-code">{item.code}</span>}<span className="work-notify-title">{item.title}</span></span>
                {item.meta&&<span className="work-notify-meta">{item.meta}</span>}
              </span>
              <span className="work-notify-side"><span className={'pill '+item.tone}>{item.badge}</span></span>
            </button>)}
            {pmAlerts.length>4&&<button type="button" className="work-notify-item work-notify-more" onClick={()=>setAllAlerts(v=>!v)}>
              {allAlerts?'收起部分提醒':'展开其余 '+(pmAlerts.length-4)+' 项提醒'}
            </button>}
            {visibleUnread.map(r=><button type="button" key={'unread/'+r.id} className="work-notify-item work-notify-row" onClick={()=>show(r,1)}>
              <span className="work-notify-main">
                <span className="work-notify-top"><span className="work-notify-code">{r.id}</span><span className="work-notify-title">{r.title}</span></span>
                <span className="work-notify-meta">未读讨论</span>
              </span>
              <span className="work-notify-side"><Unread n={r.unread}/></span>
            </button>)}
            {unread.length>5&&<button type="button" className="work-notify-item work-notify-more" onClick={()=>setAllUnread(v=>!v)}>
              {allUnread?'收起部分未读讨论':'展开其余 '+(unread.length-5)+' 条未读讨论'}
            </button>}
          </div>
        </section>:<div className="work-notify-calm"><Check size={15} aria-hidden/><span>暂无待处理通知</span></div>}
        {recent.length>0&&<section className="work-notify-section">
          <div className="work-notify-head">
            <h3>近期动态</h3>
            <Count n={recent.length}/>
            {recent.length>6&&<button type="button" className="work-notify-toggle" onClick={()=>setAllRecent(v=>!v)}>{allRecent?'收起':'查看全部'}</button>}
          </div>
          <div className="work-notify-list">
            {visibleRecent.map(({event:e,count})=>{
              const decision=data.decisions.find(d=>d.id===e.subject)
              const {req,task}=selectItem(data.requirements,decision?.req||e.subject)
              const bug=e.type.startsWith('bug.')?data.bugs.find(b=>b.id===e.subject):undefined
              const proposal=e.type.startsWith('proposal.')?data.proposals.find(p=>p.id===e.subject):undefined
              const version=e.type.startsWith('version.')?data.versions.find(v=>v.id===e.subject):undefined
              const route=e.type.startsWith('bug.')?'bugs':e.type.startsWith('proposal.')?'ideas':e.type.startsWith('version.')?'versions':''
              const state=decision?.answer||decision?.state||task?.state||req?.stage||bug?.state||proposal?.state
              const code=e.subject&&e.subject.length<20?e.subject:''
              const subjectTitle=decision?.title||task?.title||req?.title||bug?.title||proposal?.title||version?.name||''
              const meta=[e.by,state,count>1?'合并 '+count+' 条':''].filter(Boolean).join(' · ')
              const view=()=>{
                if(decision&&req)open({kind:'resolve',req,decision})
                else if(task&&req)open({kind:'task',req,task})
                else if(req)show(req,e.type==='requirement.comment'?1:0)
                else if(route)go(route,route==='versions'?version?.id:e.subject)
              }
              return <button type="button" key={e.id} className="work-notify-item work-notify-row work-notify-activity" disabled={!req&&!route} onClick={view}>
                <span className="work-notify-main">
                  <span className="work-notify-top">
                    {code&&<span className="work-notify-code">{code}</span>}
                    <span className="work-notify-title" title={events[e.type]+(subjectTitle?' · '+subjectTitle:'')}>{events[e.type]}{subjectTitle?' · '+subjectTitle:''}</span>
                  </span>
                  <span className="work-notify-meta">{meta}</span>
                </span>
                <span className="work-notify-time">{stamp(e.time)}</span>
              </button>
            })}
          </div>
        </section>}
      </>}
    </div>
  </Sheet>
}
export function Account({kind,memberId,removeMode}:{kind:string;memberId?:string;removeMode?:boolean}){
  const {page,project,projects,user,data,open,close,go,dark,setDark,logout,switchProject,createProject,createMember,changeAccess,changePassword,confirmLeave,notify}=useWork()
  const editable=data.members.filter(m=>m.kind==='human'&&!m.example&&!m.disabled&&!m.profileId&&m.role!=='admin')
  const initialMember=memberId?editable.find(m=>m.id===memberId):undefined
  const [name,setName]=useState(''),[prefix,setPrefix]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState('')
  const [role,setRole]=useState<Role>(initialMember?.role??'member')
  const [existing,setExisting]=useState(false)
  const [current,setCurrent]=useState('')
  const [confirm,setConfirm]=useState('')
  const [switching,setSwitching]=useState(false)
  async function change(id:string){
    if(project?.id===id)return close()
    if(!confirmLeave()||switching)return
    setSwitching(true)
    try{await switchProject(id);go('board')}catch(e:any){notify(e.message)}finally{setSwitching(false)}
  }
  const [selected,setSelected]=useState(initialMember?.id??'')
  const [remove,setRemove]=useState(!!removeMode)
  const person=editable.find(m=>m.id===selected)
  const rolePicker=<Fact label="项目角色"><Segmented label="项目角色" className="segments" options={['member','pm','dev','qa','release'].map(value=>({value,label:roles[value]}))} value={role} onValueChange={v=>setRole(v as Role)}/></Fact>
  switch(kind){
    case 'password':return <Sheet title={user.localDemo?'设置登录密码':'修改密码'} close={close} label="保存密码" submit={async()=>{
      if(password!==confirm)throw Error('两次输入的密码不一致')
      await changePassword(current,password);close();notify('登录密码已更新，其他会话已退出')
    }}>
      {user.localDemo?<Alert tone="warning" title="设置后关闭本地免密入口">以后请使用用户名 demo 和新密码登录。</Alert>:<Input type="password" autoComplete="current-password" label="当前密码" value={current} onChange={e=>setCurrent(e.target.value)} required/>}
      <Input type="password" autoComplete="new-password" label="新密码" value={password} minLength={10} maxLength={128} placeholder="至少 10 位" onChange={e=>setPassword(e.target.value)} required/>
      <Input type="password" autoComplete="new-password" label="确认新密码" value={confirm} onChange={e=>setConfirm(e.target.value)} required/>
    </Sheet>
    case 'access':return <Sheet title={remove?'移出项目成员':'管理项目成员'} close={close} danger={remove} disabled={!person||(!remove&&person.role===role)} label={remove?'确认移出项目':'更新角色'} submit={async()=>{
      if(!person)return
      await changeAccess(remove?{action:'remove',id:person.id,previous:person.role}:{action:'role',id:person.id,previous:person.role,role})
      if(page==='account')close();else open({kind:'members'})
      notify(remove?'已将 '+person.name+' 移出当前项目':'项目权限已更新')
    }}>
      <Fact label="成员"><Select label="成员" value={selected} options={editable.map(m=>({value:m.id,label:m.name+' · '+roles[m.role]}))} onValueChange={v=>{setSelected(v);setRole(editable.find(m=>m.id===v)?.role||'member');setRemove(false)}}/></Fact>
      {!remove&&rolePicker}
      <Checkbox label="移出当前项目" checked={remove} onCheckedChange={v=>setRemove(v===true)}/>
      {person&&(remove||person.role!==role)&&<Alert tone="warning" title="将同时撤销该成员在本项目的 Agent 委托">操作保留贡献历史和其他项目的成员关系。</Alert>}
    </Sheet>
    case 'history':return <ProjectHistory/>
    case 'notifications':return <Notifications/>
    case 'project':return <Sheet title="项目切换" close={close}>{projects.map(p=><button type="button" key={p.id} className="row projectrow" disabled={switching} onClick={()=>void change(p.id)}><Folder size={21} className="blue"/><b>{p.name}</b><small>{p.prefix} · {roles[p.role]}</small><span className="grow"/>{project?.id===p.id&&<Check size={18} className="blue"/>}</button>)}<Btn icon={Plus} onClick={()=>open({kind:'newProject'})}>新建项目</Btn></Sheet>
    case 'newProject':return <Sheet title="新建项目" close={close} label="创建项目" submit={async()=>{if(!confirmLeave())return;await createProject(name.trim(),prefix.trim().toUpperCase());go('board');notify('已创建项目')}}>
      <Input label="项目名称" value={name} maxLength={40} required onChange={e=>setName(e.target.value)}/><Input label="编号前缀" placeholder="如 PM" description="2 至 10 位英文字母或数字，以字母开头" required pattern="[A-Za-z][A-Za-z0-9]{1,9}" value={prefix} onChange={e=>setPrefix(e.target.value)}/></Sheet>
    case 'members':return <Sheet title="项目成员" close={close} other={user.role==='admin'&&<Btn variant="primary" icon={UserPlus} onClick={()=>open({kind:'member'})}>添加成员</Btn>}>
      {data.members.map(m=><div className="row" key={m.id}><Who name={m.name}/>{m.id===user.id&&<small>本人</small>}{m.example&&<small>样例</small>}{m.disabled&&<small className="red">已停用</small>}{(m.profileId||m.disabled)&&<small>由平台管理员管理</small>}<span className="grow"/><span>{m.profileName||roles[m.role]}</span></div>)}
      {user.role==='admin'&&editable.length>0&&<Link icon={Users} onClick={()=>open({kind:'access'})}>管理项目成员</Link>}</Sheet>
    case 'member':return <Sheet title="添加成员" close={close} label="添加成员" submit={async()=>{if(existing)await changeAccess({action:'link',username:username.trim(),name:name.trim(),role});else await createMember({name:name.trim(),username:username.trim(),password,role});setPassword('');if(page==='account')close();else open({kind:'members'});notify('已添加项目成员')}}>
      <Segmented label="账号来源" className="segments" options={options(['新建账号','已有账号'])} value={existing?'已有账号':'新建账号'} onValueChange={v=>{setExisting(v==='已有账号');setPassword('')}}/>
      <Input label="姓名" maxLength={32} required value={name} onChange={e=>setName(e.target.value)}/><Input label="用户名" required minLength={3} maxLength={40} placeholder="3 至 40 位英文、数字、点、下划线或短横线" autoComplete="off" value={username} onChange={e=>setUsername(e.target.value)}/>
      {!existing&&<Input type="password" label="初始密码" autoComplete="new-password" required minLength={10} maxLength={128} placeholder="至少 10 位" value={password} onChange={e=>setPassword(e.target.value)}/> }
      {rolePicker}</Sheet>
    default:return <Sheet title="个人中心" close={close} label="完成" submit={close} other={<Link icon={LogOut} onClick={()=>{if(confirmLeave())void logout().catch((e:Error)=>notify(e.message))}}>退出登录</Link>}>
      <div className="row"><Avatar name={user.name} size="lg" src={appUrl('/brand/profile.svg')}/><div className="work-account-identity"><h2>{user.name}</h2><small>{user.profileName||roles[user.role]} · {project?.name}</small></div></div>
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
