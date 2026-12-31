// 第 97～102 屏。仅在当前标签页保留排期演示，独立于项目账号、授权和服务端数据。
// 预排和实际填报共用人天精度。先换成 0.01 人天的整数单位，再合计和分摊。
const whUnits=value=>Math.round(Number(value)*100)
const whSumDays=values=>values.reduce((sum,value)=>sum+whUnits(value),0)/100
const whItemLimit=1095
const whValidDays=(value,limit=whItemLimit)=>/^(?:\d+|\d*\.\d{1,2})$/.test(String(value))&&Number(value)<=limit
const whPlan=(()=>{
 const scopeNames=['按月','上半年','下半年','全年']
 const kinds=['需求','运维','其他'],roles=['前端','后端','测试','产品'],axes=[...roles,'未拆分']
 const mainIds=['wh-plan','wh-plan-year','wh-plan-edit','wh-plan-other']
 const state={on:true,enabled:true,apply:true,year:2026,month:12,scope:'按月',kind:'全部类型',person:'全部负责人',query:'',
  detailed:true,filters:false,targets:{},target:20,calendar:{},rows:[],serial:1,settings:null,download:null,removal:false,undo:null,
  writer:'林悦',expanded:null,creating:null,dates:null,active:null,feedback:'',error:'',pinned:null,volatile:false}
 // 一个岗位可有多人。本人的空白、明确的 0、其他人的估时分别保留。
 const blankEntries=()=>axes.map(()=>({}))
 const estimated=row=>row.entries.map(byPerson=>sum(Object.values(byPerson)))
 const currentRow=id=>state.creating?.id===id?state.creating:state.rows.find(r=>r.id===id)
 // 分开保存，旧样例中的数值不能直接当做人天。
 const storageKey='skylark.design.wh-plan.days.v2'
 function storePlan(){
  const {rows,serial,calendar,targets,target,writer}=state
  try{
   sessionStorage.setItem(storageKey,JSON.stringify({rows,serial,calendar,targets,target,writer}));state.volatile=false
  }catch{state.volatile=true}
 }
 function restorePlan(){
  try{
   const data=JSON.parse(sessionStorage.getItem(storageKey))
   if(!data||!Array.isArray(data.rows)||!data.rows.every(r=>r?.entries?.length===axes.length&&validDate(r.anchor))||!whPeople.includes(data.writer))return false
   const {rows,serial,calendar,targets,target,writer}=data
   Object.assign(state,{rows,serial,calendar,targets,target,writer})
   return true
  }catch{state.volatile=true;return false}
 }
 const pad=n=>String(n).padStart(2,'0')
 const key=(year,month)=>year+'-'+pad(month)
 const iso=(year,month,day)=>key(year,month)+'-'+pad(day)
 const toDay=value=>Date.parse(value+'T00:00:00Z')/86400000
 const toDate=day=>new Date(day*86400000).toISOString().slice(0,10)
 const offset=(value,n)=>toDate(toDay(value)+n)
 const weekDay=value=>new Date(value+'T00:00:00Z').getUTCDay()
 const md=value=>value?value.slice(5).replace('-','/'):'—'
 const fmt=(date,year=state.year)=>date&&+date.slice(0,4)!==year?date.replaceAll('-','/'):md(date)
 const sum=whSumDays
 const sumUnits=values=>values.reduce((a,b)=>a+b,0)
 const total=(items,field)=>sum(items.map(i=>i[field]))
 const groupMonths=(year,month,scope)=>scope==='按月'?[key(year,month)]:Array.from({length:scope==='全年'?12:6},(_,i)=>key(year,i+(scope==='下半年'?7:1)))
 const rangeName=({year,month,scope})=>year+' 年'+(scope==='按月'?' '+month+' 月':scope)
 const monthlyGoal=period=>state.targets[period]??state.target
 const reqFor=row=>row?.req?requirements.find(r=>r.id===row.req):null
 const titleFor=row=>reqFor(row)?.title||row.title
 const canApply=row=>{const r=reqFor(row);return !!r&&r.stage<8&&!r.testSubmittedAt}
 // 每个工作日安排 1 人天。周末默认休息，项目例外优先于样例日历。
 const holidays=new Map(),swaps=new Set(),calendarYears=new Set()
 function addCalendar(year,ranges,working){
  calendarYears.add(year)
  for(const [m,first,last,name] of ranges){
   for(let d=first;d<=last;d++)holidays.set(iso(year,m,d),name)
  }
  for(const date of working)swaps.add(year+'-'+date)
 }
 addCalendar(2026,[[1,1,3,'元旦'],[2,15,23,'春节'],[4,4,6,'清明节'],[5,1,5,'劳动节'],[6,19,21,'端午节'],[9,25,27,'中秋节'],[10,1,7,'国庆节']],
  ['01-04','02-14','02-28','05-09','09-20','10-10'])
 // 国办发明电〔2026〕10号 https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
 addCalendar(2027,[[1,1,3,'元旦'],[2,5,13,'春节'],[4,3,5,'清明节'],[5,1,5,'劳动节'],[6,9,9,'端午节'],[9,15,15,'中秋节'],[10,1,7,'国庆节']],
  ['01-31','02-14','05-08','09-26','10-09'])
 const yearHint='2026、2027 年以外仅预置元旦和双休。'
 const holiday=date=>holidays.get(date)||(date.endsWith('-01-01')?'元旦':'')
 const baseWork=date=>swaps.has(date)||(!holiday(date)&&![0,6].includes(weekDay(date)))
 const work=(date,calendar=state.calendar)=>calendar[date]??baseWork(date)
 const validDate=value=>/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(toDay(value))&&toDate(toDay(value))===value&&value>='2000-01-01'&&value<'2100-01-01'
 // 串行时按岗位工时占比分配余数，各月和各岗位合计均须等于整项估时。
 function share(units,amount){
  const all=sumUnits(units)
  if(amount===all)return units.slice()
  if(!all)return units.map(()=>0)
  const parts=units.map(v=>Math.floor(amount*v/all))
  const order=units.map((v,i)=>({i,rem:amount*v%all})).sort((a,b)=>b.rem-a.rem)
  for(let i=0,n=amount-sumUnits(parts);i<n;i++)parts[order[i].i]++
  return parts
 }
 function schedule(row,calendar=state.calendar){
  const values=estimated(row),personDays=sum(values),anchor=row.anchor
  if(!validDate(anchor))return {err:'请选择开始日期。'}
  if(row.manual&&(!validDate(row.until)||row.until<anchor))return {err:'结束日不能早于开始日。'}
  if(personDays>whItemLimit)return {err:'单项合计不能超过 '+whItemLimit+' 人天。'}
  const parallel=!row.manual&&row.parallel,load=parallel?Math.max(...values):personDays
  // 待估事项仍留在最早开始日所在月，后续任何人可直接补齐。
  const unknown=!calendarYears.has(+anchor.slice(0,4))
  if(!personDays&&!row.manual)return {row,start:anchor,end:'',days:[],personDays,values,breakdown:{},parallel,need:0,unknown}
  const need=Math.ceil(load),days=[]
  const limit=row.manual?toDay(row.until)-toDay(anchor):1830
  if(limit>1830)return {err:'请选择五年以内的预排区间。'}
  for(let n=0;n<=limit&&(row.manual||days.length<need);n++){
   const date=offset(anchor,n)
   if(work(date,calendar))days.push(date)
  }
  if(!days.length)return {err:'这段时间没有工作日，请调整日期或工作日历。'}
  if((!row.manual&&days.length<need)||days.at(-1)>='2100-01-01')return {err:'排期超过可用范围，请缩短工期。'}
  const start=row.manual?anchor:days[0],end=row.manual?row.until:days.at(-1)
  const rest=values.map(whUnits),breakdown={}
  days.forEach((date,index)=>{
   const left=days.length-index
   const use=n=>row.manual?Math.round(n/left):Math.min(n,100)
   const allot=parallel?rest.map(use):share(rest,use(sumUnits(rest)))
   const part=breakdown[date.slice(0,7)]??=[0,0,0,0,0]
   allot.forEach((v,i)=>{rest[i]-=v;part[i]+=v})
  })
  for(const month of Object.keys(breakdown))breakdown[month]=breakdown[month].map(v=>v/100)
  return {row,start,end,days,personDays,values,breakdown,need,parallel,over:need>days.length,unknown:unknown||!calendarYears.has(+end.slice(0,4))}
 }
 function sample(){
  const add=(req,kind,title,person,anchor,personDays,parallel=false)=>{
   const entries=blankEntries()
   if(Array.isArray(personDays))personDays.forEach((n,i)=>{if(n)entries[i][whPeople[whRoles.indexOf(axes[i])]]=n})
   else entries[4][whPeople[person]]=personDays
   state.rows.push({id:state.serial++,req,kind,title,person:whPeople[person],anchor,manual:false,until:'',parallel,entries,rev:1,history:[]})
  }
  add('PM-84','需求','',0,'2026-12-22',[1.5,1.5,0.5,0.5])
  add('PM-79','需求','',1,'2026-12-24',[0.5,1,0.25,0.25])
  add('PM-80','需求','',2,'2026-12-21',[1,1.75,0.5,0.25])
  add('PM-83','需求','',1,'2026-12-17',[1,1,0.5,0.5])
  add('PM-68','需求','',4,'2026-12-18',[0.5,0.5,0.5,0])
  add('','运维','生产环境证书轮换与巡检',2,'2026-12-28',1)
  add('','其他','一季度需求梳理与评审',3,'2026-12-29',[0,0,0,1])
  add('','运维','跨年备份与恢复演练',1,'2026-12-30',3)
  add('','运维','监控告警阈值复核',2,'2026-11-30',2)
  const themes=['工作区权限梳理','消息投递重试','移动端任务筛选','团队成员批量导入','项目操作记录检索','设备变更提醒','版本发布检查','任务依赖可视化','移动端附件预览','文档查阅权限','跨项目搜索优化']
  const upkeep=['归档数据校验','值班与故障演练','依赖版本升级','备份恢复测试','服务容量检查','监控指标调整','网关证书更新','慢查询治理','对象存储巡检','上线保障','告警通道巡检']
  themes.forEach((title,index)=>{
   const month=index+1,perRole=[7,6,7.5,7,7.25,6.75,7.5,6.5,7.25,6.25,6.75][index]
   add('','需求',title,index%2,iso(2026,month,1),[perRole,perRole,3,1.5],true)
   add('','运维',upkeep[index],2,iso(2026,month,9),[2,2,1.5,1,1.5,2,1.5,2,1.5,2,1.5][index])
  })
 }
 function inPeriod(plan,months){
  const values=axes.map((_,i)=>sum(months.map(m=>plan.breakdown[m]?.[i]||0)))
  return {...plan,parts:values,amount:sum(values)}
 }
 function report(options){
  const {year,month,scope,query,person,kind}=options
  const months=groupMonths(year,month,scope)
  const all=state.rows.map(row=>schedule(row)).filter(plan=>!plan.err).map(plan=>inPeriod(plan,months))
   .filter(p=>p.amount>0||(!p.personDays&&months.includes(p.start.slice(0,7))))
  all.sort((left,right)=>left.start.localeCompare(right.start)||left.end.localeCompare(right.end)||rowName(left.row).localeCompare(rowName(right.row),'zh-CN',{numeric:true}))
  const rows=all.filter(({row})=>(kind==='全部类型'||kind===row.kind)&&(person==='全部负责人'||person===row.person)&&
   [titleFor(row),row.req,row.person].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const summary=months.map(period=>{
   const data=rows.map(p=>inPeriod(p,[period])).filter(p=>p.amount>0||(!p.personDays&&p.start.startsWith(period)))
   const amount=total(data,'amount'),goal=monthlyGoal(period)
   return {period,data,amount,goal,missing:Math.max(0,sum([goal,-amount])),count:data.length}
  })
  const byRole=axes.map((_,i)=>sum(rows.map(p=>p.parts[i])))
  return {months,rows,all,summary,byRole,goal:total(summary,'goal'),sum:sum(byRole),missing:total(summary,'missing'),
   scoped:kind!=='全部类型'||person!=='全部负责人'||!!query.trim(),unknown:!calendarYears.has(year)||rows.some(p=>p.unknown)}
 }
 function updateState(next){Object.assign(state,next);refresh()}
 function gotoPlan(scope,month=state.month){
  finishCell();Object.assign(state,{month,scope,expanded:null,dates:null,pinned:null,error:'',feedback:''})
  const where=scope==='按月'?'wh-plan':'wh-plan-year'
  if(page!==where)go(where);else refresh()
 }
 const scopeFields=()=>Object.fromEntries(['year','month','scope','kind','person','query','detailed'].map(k=>[k,state[k]]))
 function enter(old,id){
  if(isHome(old))finishCell()
  if(!id.startsWith('wh-plan')){
   if(navId(id)!=='detail'||!isHome(boardBack?.view))state.undo=null
   return
  }
  if(state.undo?.r.expectedTestDate!==state.undo?.after)state.undo=null
  if(whPages.includes(old)&&isHome(id)&&!isHome(whTrail.at(-1)?.id))Object.assign(state,{year:2026,month:WH.month})
  if(!state.initialized){
   if(!restorePlan())sample()
   state.rows.filter(row=>row.kind!=='需求').forEach(registerWork)
   state.initialized=true
  }
  if(id==='wh-plan'||(!old&&isHome(id)))state.scope='按月'
  if(id==='wh-plan-year'&&state.scope==='按月')state.scope='全年'
  if(!old&&['wh-plan-edit','wh-plan-other'].includes(id)){
   const row=state.rows.find(r=>id==='wh-plan-edit'?r.req==='PM-84':r.kind==='运维')
   if(row){state.expanded=row.id;state.pinned=row.id;state.month=+row.anchor.slice(5,7);state.year=+row.anchor.slice(0,4)}
  }
  if(id==='wh-plan-export')state.download={...scopeFields(),sheet:'事项明细',expand:state.detailed,filtered:true}
  if(id==='wh-plan-settings')state.settings={year:state.year,month:state.month,calendar:{...state.calendar},target:String(state.target),
   targets:{...state.targets},on:state.on,enabled:state.enabled,apply:state.apply,err:''}
  if(!mainIds.includes(id))state.undo=null
 }
 const wpIds=['wh-plan-settings','wh-plan-export',...mainIds]
 const isHome=id=>mainIds.includes(id)
 const cleanFilters={query:'',person:'全部负责人',kind:'全部类型'}
 function leave(){whLeave(state.scope==='按月'?'wh-plan':'wh-plan-year')}
 function applyDate(plan){
  plan=schedule(currentRow(plan.row.id))
  if(!plan.personDays||!plan.end)return
  if(!state.on||!state.enabled||!state.apply||!canApply(plan.row))return
  const r=reqFor(plan.row),before=r.expectedTestDate||''
  if(before===plan.end)return
  r.expectedTestDate=plan.end
  state.undo={r,before,after:plan.end}
  log(r,'工时排期 · 预计提测日由 '+(before||'未设置')+' 改为 '+plan.end)
  refresh()
 }
 function undoDate(){
  const {r,before,after}=state.undo
  state.undo=null
  if(!state.apply||r.expectedTestDate!==after||r.testSubmittedAt||r.stage>=8)return say('需求已更新，请核对当前提测日')
  r.expectedTestDate=before;log(r,'撤销排期应用 · 预计提测日恢复为 '+(before||'未设置'));say('已恢复原预计提测日')
 }
 const nameFilter=()=>!state.query.trim()&&state.kind==='全部类型'&&state.person==='全部负责人'
 function periodPicker(ctx,set,full=true){
  const years=[...new Set([ctx.year-1,ctx.year,ctx.year+1,...calendarYears])].filter(n=>n>=2000&&n<=2099).sort((a,b)=>a-b)
  const move=n=>{
   const d=new Date(Date.UTC(ctx.year,ctx.month-1+n,1))
   if(ctx.scope==='按月')set({year:d.getUTCFullYear(),month:d.getUTCMonth()+1})
   else set({year:ctx.year+n})
  }
  return html`<div className="wpPeriod row wrap">
   ${full&&seg(scopeNames,ctx.scope,scope=>set({scope}),'报表周期')}
   <div className="wpDates row">
    ${btn('','ChevronLeft',()=>move(-1),'ghost','iconbtn',{'aria-label':ctx.scope==='按月'?'上个月':'上一年',disabled:ctx.year===2000&&(ctx.month===1||ctx.scope!=='按月')})}
    ${pick('年份',years.map(y=>({value:String(y),label:y+' 年'})),String(ctx.year),v=>set({year:+v}),106)}
    ${ctx.scope==='按月'&&pick('月份',Array.from({length:12},(_,i)=>({value:String(i+1),label:(i+1)+' 月'})),String(ctx.month),v=>set({month:+v}),84)}
    ${btn('','ChevronRight',()=>move(1),'ghost','iconbtn',{'aria-label':ctx.scope==='按月'?'下个月':'下一年',disabled:ctx.year===2099&&(ctx.month===12||ctx.scope!=='按月')})}
   </div>
  </div>`
 }
 const roleCells=n=>n||html`<span className="muted">—</span>`
 const progress=(amount,goal)=>html`<span className="wpBar" aria-hidden="true"><i style=${{width:Math.min(100,100*amount/goal)+'%'}}/></span>`
 function goals(summary){
  const missing=total(summary,'missing'),amount=total(summary,'amount'),goal=total(summary,'goal'),annual=summary.length>1
  const missingText=annual?summary.filter(m=>m.missing).length+' 个月未达标':'还差 '+missing+' 人天'
  return html`<div className="wpGoals row wrap" data-goal="">
   <span>${annual?'已排合计':'本月已排'} <b>${amount}</b> 人天</span>
   <button className="wpGoalLink" title="调整每月工时目标" onClick=${()=>go('wh-plan-settings')}>${annual?'合计目标':'目标'} ${goal} 人天</button>
   <span className=${missing?'orange':'wpDone'}>${missing?missingText:html`${ic('CircleCheck',15)} ${annual?'每月均达标':'已达标'}`}</span>
  </div>`
 }
 function monthsLine(summary){
  return html`<div className="wpMonths" style=${{'--wp-months':summary.length}}>${summary.map(({period,amount,goal,missing})=>{
   const n=+period.slice(-2)
   return html`<button key=${period} onClick=${()=>gotoPlan('按月',n)} aria-label=${'查看 '+n+' 月排期'} title=${'目标 '+goal+' 人天'}>
    <small>${n} 月</small><b>${amount} <small>人天</small></b>${progress(amount,goal)}
    <small className=${missing?'orange':''}>${missing?'差 '+missing+' 人天':'达标'}</small>
   </button>`
  })}</div>`
 }
 const stageHint=(p,r,blocked)=>{
  if(!r)return '—'
  if(!canApply(p.row))return r.testSubmittedAt?'已提测':stages[r.stage]
  const current=r.expectedTestDate,changed=p.personDays>0&&current!==p.end&&!blocked
  return html`<span className="row wpTest">${current?fmt(current):'未设置'}${changed&&state.apply&&btn('应用','',()=>applyDate(p),'ghost','wpApply',{'aria-label':r.id+' 应用为预计提测日',title:'应用 '+p.end+' 为预计提测日',size:'sm'})}</span>`
 }
 function planTable(results,monthOnly){
  const split=state.detailed,periodLabel=monthOnly?'本月':'本期'
  // 新建或调整中的行保持可见，防止改期或修正跨月工时时丢失输入焦点。
  const list=results.rows.slice()
  const pin=state.creating||currentRow(state.pinned)
  if(pin){
   const index=list.findIndex(p=>p.row===pin)
   if(index>=0)list.splice(index,1)
   list.unshift(inPeriod(schedule(pin),results.months))
  }
  const active=currentRow(state.active?.id??state.expanded)
  if(active&&!list.some(p=>p.row.id===active.id))list.unshift(inPeriod(schedule(active),results.months))
  const visible=split?axes:[axes[4]]
  const cols=['事项 / 负责人','预排日期',...visible.map(role=>role==='产品'?'产品 PM':role),periodLabel+'工时',...(state.apply?['预计提测']:[]),'']
  const rows=list.flatMap(p=>{
   const row=p.row,r=reqFor(row),display=titleFor(row),open=state.expanded===row.id,editing=cellIs(row,-1)
   const reveal=()=>toggleRow(row.id),withdrawn=!!state.dates&&state.dates.id===row.id
   const outside=row.rev&&!results.rows.some(n=>n.row===row)
   const input=html`<input className="wpTitleInput" aria-label="事项名称" placeholder=${row.kind==='需求'?'填写名称或关联需求':'填写事项名称'} maxLength="96" value=${editing?state.active.raw:row.title} ...${cellProps(row,-1)}/>`
   const line=html`<tr key=${row.id} className=${open?'wpOpen':''} data-pre=${row.req||row.id}>
    <td className="wpSubject">${!row.req&&(open||!row.rev)?input:html`<button title=${display} onClick=${reveal}>${display}</button>`}
     <small>${row.req||row.kind}<span>·</span>${row.person}${outside&&html`<span>·</span>未计入本期`}</small></td>
    <td className="wpRange"><button onClick=${reveal} title="调整排期"><span className="wpDateRange">${fmt(p.start)}${p.end?p.end===p.start?'':' – '+fmt(p.end):' 起'}</span></button>
     ${p.over&&html`<small className="orange">工期不足</small>`}</td>
    ${visible.map(name=>effortCell(p,axes.indexOf(name)))}
    <td className="wpNum wpAmount" data-label=${periodLabel+'工时'}><b>${p.amount}</b> 人天${p.personDays!==p.amount&&html`<small className="wpTotal">共 ${p.personDays} 人天</small>`}</td>
    ${state.apply&&html`<td className="wpDue" data-label="预计提测">${stageHint(p,r,withdrawn)}</td>`}
    <td className="wpAction">${btn('','ChevronDown',reveal,'ghost','iconbtn',{'aria-label':(open?'收起 ':'展开 ')+rowName(row),title:open?'收起':'排期设置与填报明细','aria-expanded':open,size:'sm'})}</td>
   </tr>`
   return open?[line,html`<tr className="wpDetail" key=${'detail'+row.id}><td colSpan=${cols.length}>${details(p)}</td></tr>`]:[line]
  })
  if(rows.length)rows.push(html`<tr className="whTotal" key="sum"><td colSpan="2">${results.scoped?'筛选合计':periodLabel+'合计'} · ${results.rows.length} 项</td>
   ${visible.map(name=>html`<td key=${name} className="wpRole">${roleCells(results.byRole[axes.indexOf(name)])}</td>`)}
   <td className="wpNum">${results.sum} 人天</td>${state.apply&&html`<td/>`}<td/></tr>`)
  const blank=results.scoped?empty('未找到排期','调整事项、负责人或关键词。','清除筛选',()=>resetRows(cleanFilters)):
   empty('本期还没有排期','可添加需求、运维或其他事项。','添加第一项',addRow,'CalendarDays')
  return table(cols,rows,'wpTable'+(split?' wpByRole':''),blank)
 }
 function membersTable(results,monthly){
  const totals=new Map()
  for(const plan of results.rows)plan.row.entries.forEach((axis,index)=>{
   const keys=Object.keys(axis).sort(),remaining=keys.map(name=>whUnits(axis[name]))
   for(const month of Object.keys(plan.breakdown).sort()){
    share(remaining,whUnits(plan.breakdown[month][index])).forEach((amount,slot)=>{
     remaining[slot]-=amount
     if(!amount||!results.months.includes(month))return
     const name=keys[slot],item=totals.get(name)||{name,direct:0,other:0,total:0}
     item[plan.row.kind==='需求'?'direct':'other']+=amount
     item.total+=amount
     totals.set(name,item)
    })
   }
  })
  if(!totals.size)return null
  const people=[...totals.values()].sort((left,right)=>right.total-left.total)
  return html`<details className="whMemberPlan"><summary>按成员核对${monthly?'本月':'本期'}预估 · ${people.length} 人</summary>
   ${table(['投入人','需求本体','子任务','运维与其他','合计（人天）'],people.map(item=>html`<tr key=${item.name}><td>${item.name}</td><td>${item.direct/100||'—'}</td><td>—</td><td>${item.other/100||'—'}</td><td>${item.total/100}</td></tr>`),'whNumbers')}
  </details>`
 }
 function planHome(){
  const results=report(state),monthOnly=state.scope==='按月'
  const summary=results.scoped?report({...state,...cleanFilters}).summary:results.summary
  const changed=state.undo,back=whTrail.length?'返回'+whTrail.at(-1).title:'我的工时'
  return html`<div className="wpHome whStack">
   <div className="heading wpHeading">
    <div className="row">${tool(back,'ArrowLeft',()=>whLeave('wh-week'))}<h1>工时排期</h1></div>
    <div className="row wpActions">${statusText()}${tool('排期设置','Settings','wh-plan-settings')}
     ${btn('导出','Download','wh-plan-export','secondary','',{'aria-label':'导出排期表'})}${primary('新增事项',addRow)}
    </div>
   </div>
   ${changed&&html`<div className="wpNotice panel" role="status">${ic('CircleCheck',16)} ${changed.r.id} 预计提测日已从 ${changed.before||'未设置'} 改为 ${changed.after}。
    ${link('撤销',undoDate)}${link('查看需求',()=>openReq(changed.r),'ArrowUpRight')}${right}${tool('收起提测提醒','X',()=>updateState({undo:null}))}</div>`}
   <section className="panel inset wpReport">
    <div className="wpStrip row wrap">
     ${periodPicker(state,patch=>{if(patch.scope)gotoPlan(patch.scope);else resetRows(patch)})}
     ${right}${goals(summary)}
     ${btn('','ListFilter',()=>updateState({filters:!state.filters}),'secondary','iconbtn wpFilterToggle'+(state.filters||results.scoped?' chosen':''),{'aria-label':'筛选',title:'筛选','aria-expanded':state.filters})}
    </div>
    ${!monthOnly&&monthsLine(summary)}
    ${!calendarYears.has(state.year)&&html`<div className="wpNotice">${ic('CalendarDays',15)} ${state.year} 年仅预置元旦和双休。${link('维护日历','wh-plan-settings')}</div>`}
    ${state.filters&&html`<div className="toolbar wpFilters">
     <div className="search compact"><${SearchField} label="搜索排期" placeholder="事项或需求编号" value=${state.query} onValueChange=${query=>resetRows({query})}/></div>
     ${pick('事项类型筛选',['全部类型',...kinds],state.kind,kind=>resetRows({kind}),116)}
     ${pick('负责人筛选',['全部负责人',...whPeople],state.person,person=>resetRows({person}),127)}
     ${right}<${Checkbox} label="显示岗位工时" checked=${state.detailed} onCheckedChange=${v=>updateState({detailed:!!v})}/>
    </div>`}
    ${results.scoped&&html`<div className="wpTally row wrap">${[state.query,state.kind==='全部类型'?'':state.kind,state.person==='全部负责人'?'':state.person].filter(Boolean).join(' · ')}　${results.rows.length} 项 · ${results.sum} 人天 ${link('清除筛选',()=>resetRows(cleanFilters))}</div>`}
    ${planTable(results,monthOnly)}
    ${membersTable(results,monthOnly)}
    <div className="whFoot row wrap"><small>单位为人天。${results.rows.some(p=>p.amount!==p.personDays)?'岗位填整项估时，合计只计本期工作日。':''}${results.scoped?'目标以全部事项为准。':''}${results.unknown&&calendarYears.has(state.year)&&yearHint}</small>${right}${monthOnly&&state.year===2026&&state.month>=10&&link('查看实际工时',()=>whGo('wh-people',{month:state.month}),'ArrowUpRight')}</div>
   </section>
  </div>`
 }

 // 单元格只更新本人在对应岗位的数值。姓名、负责人或其他岗位都不随工时变化。
 let saveTimer
 const rowName=row=>row.req||titleFor(row)||'新事项'
 const myValue=(row,i,writer)=>i===-1?row.title:String(row.entries[i][writer]??'')
 const cellIs=(row,i)=>state.active?.id===row.id&&state.active.index===i
 const setError=message=>{state.error=message;state.feedback='';refresh()}
 function saveRow(id,patch,description,writer=state.writer){
  const before=currentRow(id)
  if(!before)return false
  const draft=before===state.creating
  const row={...before,...patch}
  if(Object.keys(patch).every(k=>before[k]===patch[k]))return true
  const plan=schedule(row)
  if(plan.err){setError(plan.err);return false}
  if(!titleFor(row).trim()){
   if(!draft){setError('名称不能为空，已保留原名称。');return false}
   state.creating=row;state.error='';state.feedback='补上名称后自动保存';refresh();return true
  }
  if(row.req&&state.rows.some(r=>r.id!==id&&r.req===row.req)){setError('已有该需求的排期。');return false}
  const rev=row.rev+1
  row.rev=rev
  row.history=[{writer,description,rev,personDays:plan.personDays,start:plan.start,end:plan.end},...before.history]
  if(draft){state.rows.unshift(row);state.creating=null;state.pinned=id}
  else state.rows[state.rows.findIndex(r=>r.id===id)]=row
  if(!row.req&&row.kind!=='需求')registerWork(row)
  state.error='';state.feedback=writer+' · 已保存'
  storePlan();refresh();return true
 }
 function registerWork(row){
  const id='排-'+row.id,w=whCatalog.find(w=>w.id===id),k=row.kind==='运维'?5:6
  if(w)Object.assign(w,{title:row.title,kind:whKinds[k]})
  else whFind({id,title:row.title},null,k)
 }
 function beginCell(row,index,element){
  if(cellIs(row,index))return
  finishCell()
  const value=myValue(currentRow(row.id),index,state.writer)
  const cell=state.active={id:row.id,index,writer:state.writer,raw:value,dirty:false,invalid:false}
  state.error='';state.feedback='';refresh()
  // 从岗位合计切换成本人值后再全选，直接键入替换，避免把新数字追加到旧工时后面。
  if(index!==-1)queueMicrotask(()=>{
   if(state.active===cell&&!cell.dirty&&document.activeElement===element)element.select()
  })
 }
 function saveCell(){
  clearTimeout(saveTimer)
  const cell=state.active
  if(!cell?.dirty)return
  const {id,index:i,writer}=cell,row=currentRow(id)
  if(!row)return
  const v=cell.raw.trim(),prior=myValue(row,i,writer)
  if(v===prior){cell.dirty=false;state.feedback='';refresh();return}
  if(i===-1){
   if(!v){cell.invalid=true;setError('请填写事项名称。');return}
   cell.invalid=!saveRow(id,{title:v},prior?'名称改为「'+v+'」':'新增「'+v+'」',writer)
  }else{
   if(v&&!whValidDays(v)){cell.invalid=true;setError('按 0.01 人天递增，填写 0～'+whItemLimit+' 之间的数。');return}
   if(prior!==''&&v!==''&&+v===+prior){cell.dirty=false;state.feedback='';refresh();return}
   // 从最新行合并一个人的变更，其他人的份额和本行日期完全保留。
   const entries=row.entries.slice(),own={...entries[i]}
   if(v==='')delete own[writer]
   else own[writer]=Number(v)
   entries[i]=own
   cell.invalid=!saveRow(id,{entries},axes[i]+' '+(prior===''?'未填':prior+' 人天')+' → '+(v===''?'清除':Number(v)+' 人天'),writer)
  }
  if(!cell.invalid){cell.dirty=false;cell.saved=!!currentRow(id)?.rev}
 }
 function typeCell(row,i,event){
  if(!cellIs(row,i))beginCell(row,i,event.target)
  const cell=state.active
  clearTimeout(saveTimer)
  Object.assign(cell,{raw:event.target.value,dirty:true,invalid:false,saved:false})
  state.error='';state.feedback=''
  if(!event.nativeEvent?.isComposing)saveTimer=setTimeout(saveCell,360)
  refresh()
 }
 function finishCell(discard=false){
  if(!state.active)return
  clearTimeout(saveTimer)
  if(!discard)saveCell()
  else{state.error='';state.feedback=''}
  state.active=null
  refresh()
 }
 window.addEventListener('pagehide',()=>finishCell())
 function fieldKeys(event){
  if(event.isComposing||event.nativeEvent?.isComposing)return
  if(event.key==='Escape'){
   event.preventDefault();finishCell(true);event.currentTarget.blur();return
  }
  const step=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:event.key==='Enter'?(event.shiftKey?-1:1):0
  if(!step)return
  event.preventDefault()
  const el=event.currentTarget,table=el.closest('table')
  const same=[...table.querySelectorAll('input[data-axis="'+el.dataset.axis+'"]')]
  const next=same[same.indexOf(el)+step]
  saveCell()
  if(!state.active?.invalid){if(next)next.focus();else el.blur()}
 }
 const cellProps=(row,i)=>({
  'data-axis':i,autoComplete:'off',spellCheck:false,
  onFocus:e=>beginCell(row,i,e.currentTarget),onBlur:()=>{if(cellIs(row,i))finishCell()},
  onChange:e=>typeCell(row,i,e),onCompositionStart:()=>clearTimeout(saveTimer),onCompositionEnd:e=>typeCell(row,i,e),
  onKeyDown:fieldKeys,'aria-invalid':cellIs(row,i)&&state.active.invalid
 })
 function effortCell(plan,i){
  const row=plan.row,entries=row.entries[i],names=Object.keys(entries),total=plan.values[i]
  const who=state.writer,mine=entries[who],others=sum([total,-(mine||0)]),focused=cellIs(row,i)
  const value=focused?state.active.raw:names.length?String(total):''
  const breakdown=names.map(n=>n+' '+entries[n]+' 人天').join('、')
  const personal=focused&&state.active
  const note=personal?(personal.invalid?'请核对':others?'另有 '+others:personal.saved&&!state.volatile?'已存':'本人'):''
  const description=axes[i]+' · '+(breakdown||'未填')+'。'+(plan.amount!==plan.personDays?'本期 '+plan.parts[i]+' 人天。':'')+'只修改'+who+'的估时，按 0.01 人天递增。'
  const label=rowName(row)+' '+axes[i]+'估时'
  return html`<td key=${axes[i]} className="wpRole" data-label=${axes[i]} title=${description}>
   <label className=${'wpCell'+(focused?' wpFocus':'')+(focused&&state.active.invalid?' wpInvalid':'')}>
    <input type="text" inputMode="decimal" aria-label=${label} aria-description=${personal?.invalid?state.error:description} maxLength="9" placeholder=${focused?'我填':'—'} value=${value} ...${cellProps(row,i)}/>
    ${note&&html`<small aria-hidden="true">${note}</small>`}
   </label>
  </td>`
 }
 function statusText(){
  const a=state.active
  const total=a&&a.index>=0&&a.saved?estimated(currentRow(a.id))[a.index]:null
  const message=state.error||(a?.dirty?'输入中…':state.feedback)||(state.writer===whPeople[0]?'点格填人天，自动保存':'试填 · '+state.writer)
  return html`<span role="status" aria-live="polite" className=${'wpSave'+(state.error?' red':'')}>${!state.error&&!state.volatile&&message.endsWith('已保存')&&ic('Check',14)}${state.volatile&&!state.error?'仅当前页面暂存':message}${total!=null&&' · '+axes[a.index]+'共 '+total+' 人天'}</span>`
 }
 function toggleRow(id){
  finishCell()
  updateState({expanded:state.expanded===id?null:id,removal:false,dates:null,error:'',feedback:''})
 }
 function addRow(){
  finishCell()
  const kind=state.kind==='全部类型'?'需求':state.kind
  const m=groupMonths(state.year,state.month,state.scope)
  const start=m.includes(planDay.slice(0,7))?planDay:m[0]+'-01'
  const row=state.creating||{id:state.serial++,req:'',title:'',kind,anchor:start,until:'',manual:false,parallel:false,person:state.writer,entries:blankEntries(),rev:0,history:[]}
  updateState({...cleanFilters,creating:row,expanded:row.id,pinned:row.id,dates:null,removal:false,detailed:true,feedback:'',error:''})
  requestAnimationFrame(()=>document.querySelector('.wpTitleInput')?.focus())
 }
 function removeRow(row){
  if(row===state.creating)state.creating=null
  else{state.rows=state.rows.filter(r=>r.id!==row.id);storePlan()}
  updateState({expanded:null,removal:false,pinned:null,dates:null,error:'',feedback:''})
  if(row.rev)say('已移除预排，需求和已登记工时保留')
 }
 function changeDates(id,field,value){
  const row=currentRow(id),previous=state.dates?.id===id?state.dates:row
  const patch={manual:previous.manual,anchor:previous.anchor,until:previous.until,[field]:value}
  if(field==='manual'&&value)patch.until=schedule(row).end||row.anchor
  const next=schedule({...row,...patch})
  if(next.err){updateState({dates:{...patch,id,err:next.err},feedback:''});return}
  state.dates=null
  if(Object.keys(patch).every(k=>patch[k]===row[k])){refresh();return}
  saveRow(id,patch,'预排 '+next.start+(next.end?' 至 '+next.end:''))
 }
 function resetRows(patch){
  finishCell()
  updateState({expanded:null,dates:null,removal:false,pinned:null,error:'',feedback:'',...patch})
 }
 const wpInput=(label,value,change,props={})=>html`<${Input} label=${label} value=${value} onChange=${e=>change(e.target.value)} ...${props}/>`
 const wpSelect=(label,options,value,change)=>html`<${Select} label=${label} value=${value} options=${opt(options)} onValueChange=${change}/>`
 const wpEffort=(label,value,change,placeholder='0')=>wpInput(label,value,change,{inputMode:'decimal',placeholder})
 function details(plan){
  const row=plan.row,r=reqFor(row),draft=state.dates?.id===row.id?state.dates:row
  const options=[{value:'unlinked',label:'暂不关联'},...requirements.filter(r=>!state.rows.some(s=>s.id!==row.id&&s.req===r.id)).map(r=>({value:r.id,label:r.id+' · '+r.title}))]
  const linkReq=v=>{
   const req=v==='unlinked'?'':v
   saveRow(row.id,{req,title:row.title||r?.title||''},req?'关联 '+req:'解除需求关联')
  }
  const people=row.entries.flatMap((values,i)=>Object.entries(values).map(([name,value])=>axes[i]+' '+name+' '+value+' 人天'))
  const allocation=Object.entries(plan.breakdown).filter(([,v])=>sum(v))
  const release=versions.find(v=>v.name===r?.version)?.date.slice(0,10).replaceAll('/','-')
  return html`<div className="wpInside">
   <div className="wpOptions">
    ${!r&&wpSelect('事项类型',kinds,row.kind,kind=>saveRow(row.id,{kind},'改为'+kind))}
    ${row.kind==='需求'&&html`<div className="wpLinkReq">${wpSelect('关联需求',options,row.req||'unlinked',linkReq)}</div>`}
    ${wpSelect('负责人',whPeople,row.person,person=>saveRow(row.id,{person},'负责人改为'+person))}
    ${wpInput(draft.manual?'开始日期':'最早开始日',draft.anchor,v=>changeDates(row.id,'anchor',v),{type:'date'})}
    ${draft.manual&&wpInput('结束日期',draft.until,v=>changeDates(row.id,'until',v),{type:'date'})}
    ${seg(['自动排期','手动指定'],draft.manual?'手动指定':'自动排期',v=>changeDates(row.id,'manual',v==='手动指定'),'日期方式')}
    ${!draft.manual&&html`<${Checkbox} label="各岗位并行" checked=${row.parallel} onCheckedChange=${v=>saveRow(row.id,{parallel:!!v},v?'各岗位并行':'按总工时排期')}/>`}
   </div>
   ${draft.err?html`<span className="red" role="alert">${draft.err} 已保留原排期。</span>`:html`<div className="wpPreview row wrap">
    <small>${!plan.personDays?'填完工时自动排期':plan.days.length+' 个工作日 · 每个工作日 1 人天'}${allocation.length>1&&'　'+allocation.map(([period,v])=>period+'　'+sum(v)+' 人天').join('　/　')}</small>
    ${plan.over&&html`<small className="orange">预计需要 ${plan.need} 个工作日</small>`}
    ${state.apply&&r&&canApply(row)&&plan.personDays>0&&r.expectedTestDate!==plan.end&&html`<small>预计提测 ${r.expectedTestDate||'未设置'}</small>${link('应用为预计提测日',()=>applyDate(plan))}
     ${release&&plan.end>release&&html`<small className="orange">晚于 ${md(release)} 计划发版</small>`}`}
   </div>`}
   <div className="wpHistory row wrap">
    <small className="wpByWriter">${people.join('　·　')||'各自填本人的工时，同一岗位自动合计'}</small>
    ${row.history.length>0&&html`<details><summary>修改记录（${row.history.length}）</summary>
     ${row.history.map(h=>html`<div key=${h.rev}>${h.writer}　${h.description}　·　合计 ${h.personDays} 人天　${h.start}${h.end?' – '+h.end:''}</div>`)}
    </details>`}
    ${right}
    <div className="wpWriter" title="仅设计稿可切换成员试填">${pick('模拟填报人',whPeople.map(person=>({value:person,label:'试填 · '+person})),state.writer,writer=>{finishCell();updateState({writer,error:'',feedback:''});storePlan()},144)}</div>
    ${!row.rev?link('放弃新行',()=>removeRow(row),'X'):state.removal?html`<span>仅移除本条预排？</span>${link('取消',()=>updateState({removal:false}))}${btn('确认移除','',()=>removeRow(row),'secondary','red')}`:tool('移除预排','Trash2',()=>updateState({removal:true}))}
   </div>
  </div>`
 }
 function saveSettings(){
  const cfg=state.settings
  const active=cfg.on&&cfg.enabled
  const failed=state.rows.find(row=>schedule(row,cfg.calendar).err)
  const ok=n=>/^\d/.test(String(n).trim())&&whValidDays(String(n).trim())&&n>0
  if(active&&(!ok(cfg.target)||Object.values(cfg.targets).some(v=>!ok(v)))){
   cfg.err='目标须为 0.01～'+whItemLimit+' 人天，最多两位小数。';refresh();return
  }
  if(active&&failed){cfg.err='「'+titleFor(failed)+'」没有可用工作日，请先修订日期。';refresh();return}
  state.on=cfg.on
  if(cfg.on)state.enabled=cfg.enabled
  if(active){
   Object.assign(state,{calendar:{...cfg.calendar},apply:cfg.apply,target:+cfg.target,targets:Object.fromEntries(Object.entries(cfg.targets).map(([k,v])=>[k,+v]))})
   storePlan()
  }
  if(!state.on||!state.enabled){
   whTrail.length=0;go(!state.on?'mine':'wh-week');say(!state.on?'已关闭工时。可在个人中心的当前项目中恢复。':'已关闭预排，实际工时仍可登记。')
  }else{
   if(whTrail.at(-1)?.id==='account'||!whTrail.length){whTrail.length=0;go('wh-plan')}else leave()
   say('已更新排期设置，需求提测日保持不变')
  }
 }
 function planSettings(){
  const cfg=state.settings,period=key(cfg.year,cfg.month),enabled=cfg.on&&cfg.enabled
  const set=patch=>{Object.assign(cfg,patch,{err:''});refresh()}
  const toggle=(k,label,copy,disabled=false)=>html`<div className="wpFeature row"><div><b>${label}</b><small>${copy}</small></div>${right}
   <button role="switch" type="button" disabled=${disabled} aria-label=${label} aria-checked=${!disabled&&cfg[k]} className="mine-tab-switch" onClick=${()=>set({[k]:!cfg[k]})}><span aria-hidden="true"/></button>
  </div>`
  const days=Array.from({length:new Date(Date.UTC(cfg.year,cfg.month,0)).getUTCDate()},(_,i)=>period+'-'+pad(i+1))
  const lead=(weekDay(days[0])+6)%7
  const reset=()=>set({calendar:Object.fromEntries(Object.entries(cfg.calendar).filter(([d])=>!d.startsWith(period)))})
  const dayCell=date=>{
   const on=work(date,cfg.calendar),special=Object.hasOwn(cfg.calendar,date),sat=weekDay(date)%6===0
   const badge=special?'已调':holiday(date)|| (sat&&on?'补班':!on?'休':'')
   const click=()=>{const cal={...cfg.calendar};if(special)delete cal[date];else cal[date]=!on;set({calendar:cal})}
   return html`<button key=${date} aria-label=${date+' '+(on?'工作日':'休息日')} aria-pressed=${on} title=${(badge||'工作日')+' · 切为'+(on?'休息日':'工作日')} onClick=${click}
    className=${(on?'':'wpOff ')+(special?'wpChange':'')}><span>${+date.slice(-2)}</span><small>${badge}</small></button>`
  }
  const modified=state.rows.filter(row=>{const a=schedule(row),b=schedule(row,cfg.calendar);return a.start!==b.start||a.end!==b.end||JSON.stringify(a.breakdown)!==JSON.stringify(b.breakdown)})
  const cfgBack=()=>whLeave(state.on?(state.enabled?'wh-plan':'wh-week'):'mine')
  return html`<div className="wpSettings whStack">
   ${whHead('工作日历与开关',html`${btn(whTrail.length?'返回'+whTrail.at(-1).title:'返回排期表','ArrowLeft',cfgBack)}${btn('保存设置','Check',saveSettings,'primary')}`)}
   ${cfg.err&&html`<div className="red" role="alert">${cfg.err}</div>`}
   <div className=${enabled?'wpSettingsCols':'wpSwitches'}>
    <div className="whStack">
     ${whCard('项目功能',html`<div className="wpToggles">
      ${toggle('on','工时模块','关闭后隐藏工时和预排，保留原有记录。')}
      ${toggle('enabled','估时与预排','岗位估时、历史估时参考、工作日历和排期表导出。',!cfg.on)}
      ${toggle('apply','应用为预计提测日','允许手动应用预排结束日。',!enabled)}
     </div>`,pill('协作空间'))}
     ${!enabled?html`<small>领取、交付、修复 Bug 和手动修改提测日照常使用。</small>`:whCard('排期规则',html`<div className="whPad whStack">
      <div className="wpFormGrid">${wpEffort('每月目标（人天）',cfg.target,v=>set({target:v}))}
       ${wpEffort(cfg.month+' 月单独设置（人天）',String(cfg.targets[period]??''),v=>{const t={...cfg.targets};if(v==='')delete t[period];else t[period]=v;set({targets:t})},cfg.target||'沿用默认目标')}
      </div>
      <small>1 个工作日按 1 人天排期。单月目标随日历切换，留空沿用每月目标。</small>
      ${modified.length>0&&html`<div role="status" className="wpChangeHint">保存后重新计算 ${modified.length} 项预排，已有预计提测日不变。</div>`}
     </div>`)}
    </div>
    ${enabled&&whCard('工作日历',html`<div className="whPad whStack">
     <div className="row wrap">${periodPicker({...cfg,scope:'按月'},set,false)}${right}<span>${days.filter(d=>work(d,cfg.calendar)).length} 个工作日</span></div>
     <div className="wpCalendar">${whDays.map(d=>html`<small key=${d}>${d}</small>`)}${Array.from({length:lead},(_,i)=>html`<span key=${i}/>`)}${days.map(dayCell)}</div>
     <div className="row wrap"><small>点击日期切换休息日与工作日。</small>${right}${link('恢复本月默认',reset,'RotateCcw')}</div>
     <small className=${calendarYears.has(cfg.year)?'':'orange'}>${calendarYears.has(cfg.year)?'已预置中国大陆 '+cfg.year+' 年节假日和调休。':'本年仅预置元旦和双休，请补充其他假期与调休。'}</small>
    </div>`,calendarYears.has(cfg.year)&&link('查看国庆调休',()=>set({month:10})))}
   </div>
  </div>`
 }

 function sheetsFor(config,result){
  const {months,rows,summary,byRole,scoped}=result
  const rolesIn=config.expand?axes:[],split=values=>config.expand?values:[]
  const monthly=months.length===1,col=monthly?'本月人天':'本期人天'
  const goalCols=scoped?[]:['最低目标','缺口','达标']
  const monthlyCols=monthly?[]:months.map(m=>+m.slice(-2)+' 月')
  const totals=summary.map(m=>m.amount)
  const subtitle=[project,rangeName(config),scoped?[config.kind,config.person,config.query].filter(Boolean).join(' · '):'全部事项','单位为人天','样例'].join('　/　')
  const gapLabel=summary.filter(m=>m.missing>0).length
  const first={name:'月度汇总',headers:['月份','事项数','计划人天',...goalCols,...rolesIn],subtitle,
   rows:summary.map(m=>[m.period,m.count,m.amount,...(scoped?[]:[m.goal,m.missing,m.missing?'否':'是']),
    ...split(axes.map((_,i)=>sum(m.data.map(p=>p.parts[i]))))]),
   footer:['合计（去重）',rows.length,result.sum,...(scoped?[]:[result.goal,result.missing,gapLabel?'未达标 '+gapLabel+' 月':'全部达标']),...split(byRole)]}
  const second={name:'事项明细',headers:['编号','事项名称','类型','负责人','开始日期','结束日期','总人天',col,...rolesIn,...monthlyCols,...(state.apply?['预计提测日']:[])],subtitle,
   rows:rows.map(p=>[p.row.req||'',titleFor(p.row),p.row.kind,p.row.person,p.start,p.end,p.personDays,p.amount,...split(p.parts),
    ...(monthly?[]:months.map(m=>sum(p.breakdown[m]||[]))),...(state.apply?[reqFor(p.row)?.expectedTestDate||'']:[])]),
   footer:['合计',rows.length+' 项','','','','','',result.sum,...split(byRole),...(monthly?[]:totals),...(state.apply?['']:[])]}
  return [first,second]
 }
 function planExport(){
  const current=state.download,config={...current,...(!current.filtered?cleanFilters:{})}
  const result=report(config),sheets=sheetsFor(config,result),selected=sheets.find(s=>s.name===current.sheet)
  const name=project+'-'+rangeName(config).replaceAll(' ','')+'排期表-样例.xlsx'
  const set=patch=>{Object.assign(current,patch);refresh()}
  const download=()=>{
   const file=whSampleWorkbook(sheets),url=URL.createObjectURL(file),el=document.createElement('a')
   el.href=url;el.download=name;document.body.append(el);el.click();el.remove()
   setTimeout(()=>URL.revokeObjectURL(url),30000);say('已生成 Excel 样表，包含两张工作表')
  }
  const data=[...selected.rows,selected.footer]
  return html`<div className="wpExport whStack">
   ${whHead('导出排期表',html`${btn('返回排期表','ArrowLeft',leave)}${btn('下载 Excel 样表','Download',download,'primary','',{disabled:!result.rows.length})}`)}
   <section className="panel inset">
    <div className="wpStrip row wrap">${periodPicker(config,set)}${right}
     ${!nameFilter()&&seg(['当前筛选','全部事项'],config.filtered?'当前筛选':'全部事项',v=>set({filtered:v==='当前筛选'}),'导出范围')}
     <${Checkbox} label="包含岗位工时" checked=${current.expand} onCheckedChange=${v=>set({expand:!!v})}/></div>
    <div className="wpFile row wrap">${ic('FileText',17)}<b>${name}</b>${right}<span>${result.rows.length} 项 · ${result.sum} 人天</span></div>
    ${result.scoped&&html`<div className="wpNotice">${config.kind} · ${config.person} ${config.query}　筛选后仅统计对应事项，导出全部事项可对照项目目标。</div>`}
    ${strip(sheets.map(s=>s.name),[],sheets.indexOf(selected),i=>set({sheet:sheets[i].name}))}
    ${result.rows.length?table(selected.headers,data.map((line,i)=>html`<tr key=${i} className=${line===selected.footer?'whTotal':''}>${line.map((v,j)=>html`<td key=${j} className=${typeof v==='number'?'wpNum':''}>${v}</td>`)}</tr>`),'wpSheet'):
      empty('没有可导出的排期','选择其他周期，或先补充事项。','返回排期表',leave)}
    <div className="whFoot"><small>两张工作表会一起下载。${config.scope!=='按月'?'月度缺口按月累加，超额月份不抵扣其他月份。':''}岗位工时只计所选周期，起止日期保留完整排期。${result.unknown&&yearHint}</small></div>
   </section>
  </div>`
 }
 function inactive(){
  return empty(state.on?'估时与预排已关闭':'工时模块已关闭','项目设置中可以重新开启，原有记录会保留。','查看项目设置','wh-plan-settings','Settings2')
 }
 const views={'wh-plan':planHome,'wh-plan-year':planHome,'wh-plan-edit':planHome,'wh-plan-other':planHome,'wh-plan-settings':planSettings,'wh-plan-export':planExport}
 return {enter,isHome,views,get on(){return state.on},get planning(){return state.on&&state.enabled},
  render:id=>(id!=='wh-plan-settings'&&(!state.on||(!state.enabled&&(wpIds.includes(id)||id==='wh-estimate'))))?inactive():whViews[id]()}
})()
