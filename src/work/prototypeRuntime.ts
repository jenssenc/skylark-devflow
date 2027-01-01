const orderLists=['retail_store_orders','retail_find']

function orderSearch(sample?:string){
  if(!sample||sample.length>4096)return
  try{
    const saved=JSON.parse(sample)
    if(orderLists.includes(saved?.page))return saved
  }catch{/* Other previews can supply plain text. */}
}

// The same search is available in two attachments, one with filters expanded.
// Only a deliberate rail move changes the requested layout. Back keeps the original.
export function stepSample(sample:string|undefined,view:string|undefined){
  if(!view||!orderLists.includes(view))return sample
  const saved=orderSearch(sample)
  if(!saved)return sample
  const next=JSON.stringify({...saved,page:view,more:view==='retail_find'})
  return next.length<=4096?next:sample
}

// Observe the original Vue page without replacing its form, filters or selected record.
const bridge=String.raw`
const view=document.documentElement.dataset.view
const vm=document.getElementById('app')?.__vue_app__?._instance?.proxy
  ??document.getElementById('app')?._vnode?.component?.proxy
// These legacy number fields set aria-disabled only on mount. Reflect the
// actual input state after a rule section is unlocked, saved or cancelled.
const rules=view?.startsWith('retail_')&&document.querySelector('.legacy-settings')
if(rules){
  const syncField=input=>{
    if(input.matches('.store-rule-section input[role=spinbutton][aria-disabled]')){
      input.setAttribute('aria-disabled',String(input.disabled))
    }
  }
  rules.querySelectorAll('input[role=spinbutton]').forEach(syncField)
  new MutationObserver(changes=>changes.forEach(change=>syncField(change.target)))
    .observe(rules,{subtree:true,attributeFilter:['disabled']})
}
// The rail can point into a mounted page. Old standalone examples still
// navigate by file, as do independent operations such as pickup or payment.
function inlineSteps(keys,move){
  window.addEventListener('message',event=>{
    const key=event.data?.inlineStep
    if(event.source===parent&&keys.includes(key))move(key)
  })
  parent.postMessage({inlineSteps:keys},'*')
}
const report=previewStep=>parent.postMessage({previewStep},'*')
const list=${JSON.stringify(orderLists)}
if(list.includes(view)&&vm&&document.querySelector('.look .df-more')){
  inlineSteps(list,key=>{
    vm.searchPanelExpanded=key==='retail_find'
    window.scrollTo(0,0)
  })
  vm.$watch(()=>vm.searchPanelExpanded,more=>report(list[Number(more)]),{immediate:true,flush:'post'})
}
const order=['retail_order_detail','retail_snapshot','retail_audit'].includes(view)
const sheet=order?document.querySelector('.dossier'):view==='retail_settings'&&rules
if(sheet&&vm?.readAt&&sheet.querySelector('.jump-line')){
  const top=order?'retail_order_detail':'retail_settings'
  const anchors=order?{retail_snapshot:'sheet-snap',retail_audit:'sheet-audit'}:{
    retail_auth_rule:'store-transaction',retail_cross:'store-cross-city',retail_dispatch_rule:'store-dispatch',
    retail_rates:'store-hourly-daily',retail_early:'store-pickup-return',retail_cancel_rule:'store-cancellation',
  }
  const keys=Object.keys(anchors).filter(key=>document.getElementById(anchors[key]))
  inlineSteps([top,...keys],key=>{
    if(order)vm.snapshotVersionDialogVisible=false
    vm.readAt(anchors[key]||'')
    if(key==='retail_snapshot'&&vm.billingSnapshotItems?.length)vm.openSnapshotVersion(vm.billingSnapshotItems[0])
    report(key)
  })
  // readAt focuses the target before the click bubbles. Dialogs also restore
  // focus when they close, which must not move the rail back a step.
  sheet.addEventListener('click',event=>{
    if(event.target.closest('.jump-top'))report(top)
    if(event.target.closest('.jump-line button')){
      report(keys.find(key=>anchors[key]===document.activeElement?.id)||top)
    }
  })
}
function step(){
 switch(view){
 case 'marketing':case 'promotion_calendar':case 'promotion_rules':case 'rule_edit':
   return vm.ruleDialogVisible?'rule_edit':vm.detailVisible?'promotion_rules':vm.viewMode==='dashboard'?'promotion_calendar':'marketing'
 case 'vehicles':case 'vehicle_form':case 'vehicle_specs':case 'vehicle_opt':case 'vehicle_ops':
   return !vm.dialogVisible?'vehicles':vm.activeDialogTab==='SPACE'?'vehicle_specs':vm.activeDialogTab==='OPS'?(vm.isEdit?'vehicle_ops':'vehicle_opt'):'vehicle_form'
 case 'stations':case 'station_services':case 'station_form':case 'station_types':
   return vm.stationTypeManagerVisible?'station_types':vm.dialogVisible?'station_form':vm.stationViewMode==='capabilities'?'station_services':'stations'
 case 'vehicle_groups':case 'group_form':case 'brands':
   return vm.brandManagerVisible?'brands':vm.dialogVisible?'group_form':'vehicle_groups'
 case 'pricing':case 'price_plan':case 'price_detail':
   return vm.scheduleDialogVisible||vm.sharingScheduleDialogVisible?'price_plan':vm.viewDialogVisible||vm.sharingViewDialogVisible?'price_detail':'pricing'
 case 'service_products':case 'fee_form':case 'unified':
   return vm.dialogVisible?(vm.currentGroup?.isUnifiedMileage?'unified':'fee_form'):'service_products'
 case 'membership_plans':case 'plan_detail':return vm.dialogVisible?'plan_detail':'membership_plans'
 case 'member_review':case 'audit_detail':return vm.drawerVisible?'audit_detail':'member_review'
 case 'services':case 'service_form':return vm.serviceDialogVisible?'service_form':'services'
 case 'workbench':case 'workbench_todos':return vm.todoDialogVisible?'workbench_todos':'workbench'
 case 'alerts':case 'forced':return vm.important?'forced':'alerts'
 case 'official_vehicles':return vm.modals?.addVehicle?'official_vehicle_add':'official_vehicles'
 case 'system_rules':case 'push':case 'push_edit':case 'holidays':
   return vm.activeTab==='PUSH'?(vm.pushDialogVisible?'push_edit':'push'):vm.activeTab==='CALENDAR'?'holidays':'system_rules'
 }
}
if(vm)vm.$watch(step,key=>parent.postMessage({previewStep:key},'*'),{flush:'post'})
window.addEventListener('message',event=>{
  const key=event.data?.previewMove
  if(event.source!==parent||!key||!vm)return
  const current=step()
  if(['marketing','promotion_calendar','promotion_rules','rule_edit'].includes(current)){
    if(key==='promotion_rules'&&vm.ruleDialogVisible){vm.ruleDialogVisible=false;return}
    if(key==='rule_edit'&&vm.detailVisible){vm.openRuleDialog(null);return}
    if(key==='marketing'||key==='promotion_calendar'){
      vm.ruleDialogVisible=false;vm.detailVisible=false;vm.viewMode=key==='marketing'?'list':'dashboard';return
    }
  }
  if(['vehicle_form','vehicle_specs','vehicle_opt','vehicle_ops'].includes(current)){
    if(key==='vehicles'){vm.dialogVisible=false;return}
    if(key==='vehicle_form'||key==='vehicle_specs'||key===(vm.isEdit?'vehicle_ops':'vehicle_opt')){
      vm.activeDialogTab=key==='vehicle_specs'?'SPACE':key==='vehicle_form'?'BASIC':'OPS';return
    }
  }
  if(current==='workbench'&&key==='workbench_todos'){vm.todoDialogVisible=true;return}
  if(current==='workbench_todos'&&key==='workbench'){vm.todoDialogVisible=false;return}
  if(['system_rules','push','push_edit','holidays'].includes(current)&&['system_rules','push','holidays'].includes(key)){
    vm.pushDialogVisible=false;vm.activeTab=key==='push'?'PUSH':key==='holidays'?'CALENDAR':'MEMBER';return
  }
  parent.postMessage({previewLoad:key},'*')
})
if(view==='rankings')document.querySelector('.dashboard-employee')?.scrollIntoView()
if(view==='settings'||view==='one_way'||view==='cancel_settings'){
  document.addEventListener('click',event=>{
    const anchor=event.target.closest?.('a[href^="#"]')?.hash
    if(anchor?.startsWith('#sharing-'))parent.postMessage({previewStep:anchor==='#sharing-oneway-restrict'?'one_way':anchor==='#sharing-roundtrip-cancel'?'cancel_settings':'settings'},'*')
  })
}
`
const guard=String.raw`
document.addEventListener('submit',event=>event.preventDefault(),true)
document.addEventListener('click',event=>{
  const button=event.target.closest?.('button,input[type=submit]')
  if(document.documentElement.dataset.view==='telematics'&&button?.textContent.trim()==='查看車況'){
    const plate=button.parentElement.parentElement.innerText.match(/車輛:\s*([A-Z0-9-]+)/)?.[1]
    if(plate==='TCD-9900'){
      event.stopPropagation()
      parent.postMessage({previewTarget:'low_voltage',plate},'*')
      return
    }
  }
  if(button?.form&&button.type==='submit'&&!event.defaultPrevented){
    event.preventDefault()
    if(button.form.reportValidity())button.form.dispatchEvent(new SubmitEvent('submit',{cancelable:true,bubbles:true,submitter:button}))
    return
  }
  const link=event.target.closest?.('a[href],[data-preview-page]')
  if(!link||event.defaultPrevented)return
  const href=link.dataset.previewPage??link.getAttribute('href')
  if(link.download&&link.protocol==='blob:')return
  event.preventDefault()
  if(href.startsWith('#')){
    if(href.length>1)document.getElementById(href.slice(1))?.scrollIntoView()
    return
  }
  const local=href.replace(/^\.\//,'')
  if(local.startsWith('vehicle_console.html?')){
    const plate=new URLSearchParams(local.split('?')[1]).get('plate')
    parent.postMessage({previewTarget:'low_voltage',plate},'*')
  }else parent.postMessage({previewLink:local.split('?')[0]},'*')
},true)
window.addEventListener('message',event=>{
  if(event.source===parent&&event.data?.previewMissing===true)ElementPlus.ElMessage.info('此批原型未包含該頁面')
})
`
const layout=`
html[data-view^=retail_] .prototype-workspace{display:block!important;min-width:0!important}
html[data-view^=retail_] #app .prototype-main{flex:0 0 auto!important;min-height:100dvh!important;padding:12px!important}
html[data-view^=retail_] #app [data-page-content]{max-width:100%;min-width:0!important}
/* 原版门市规则在内嵌预览中仍有侧栏，按规则区的实际宽度安排标签和输入框。 */
html[data-view=retail_settings] .store-rule-section{container:store-rule / inline-size}
@container store-rule (max-width:1040px){
  .settings .store-rule-section .el-row>.el-col{flex:1 1 228px;min-width:0;max-width:100%}
  .settings .store-rule-section .el-form-item{display:block;margin-bottom:14px}
  .settings .store-rule-section .el-form-item>.el-form-item__label{width:100%!important;height:auto;line-height:1.55;margin-bottom:4px;justify-content:flex-start}
  .settings .store-rule-section .el-form-item__content{margin-left:0!important;flex-wrap:wrap}
  .settings .store-rule-section .el-input-number{flex-shrink:0;min-width:min(130px,100%)}
  .settings .store-rule-section .el-switch__label{white-space:nowrap}
}
@container store-rule (max-width:560px){
  .settings .store-rule-section :is(.grid-cols-2,.grid-cols-3){grid-template-columns:minmax(0,1fr)}
  .settings .store-rule-section .flex:not(.flex-col){flex-wrap:wrap;row-gap:6px}
  #store-cancellation table:has(.el-input-number) :is(thead,tbody){display:block}
  #store-cancellation table:has(.el-input-number) tr{display:grid;grid-template-columns:20px minmax(0,1fr) 24px;align-items:center}
  #store-cancellation table:has(.el-input-number) :is(th,td):first-child{grid-area:1/1/3/2}
  #store-cancellation table:has(.el-input-number) :is(th,td):last-child{grid-area:1/3/3/4}
  #store-cancellation table:has(.el-input-number) :is(td,th):nth-child(3){grid-column:2}
  #store-cancellation table td .el-input-number{min-width:108px}
}
html[data-view^=retail_] #sheet-audit:has(+.jump-end) .el-card__header .jump-top{display:none}
/* Hovering the last click must not pin a rule notice over the history button. */
html[data-view^=retail_] body:has(.legacy-settings) .el-message:not(:has(button,a,.el-message__closeBtn)){pointer-events:none}
/* Narrow order previews show a full log entry without horizontal panning. */
@media(max-width:740px){
  html[data-view^=retail_] #sheet-audit :is(.el-table__header-wrapper,colgroup){display:none}
  html[data-view^=retail_] #sheet-audit :is(.el-scrollbar__view,table,tbody){display:block;width:100%!important}
  html[data-view^=retail_] #sheet-audit tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 6px;padding:11px 12px;border-bottom:1px solid var(--skylark-border)}
  html[data-view^=retail_] #sheet-audit td{grid-column:1/-1;border:0;padding:0;min-width:0}
  html[data-view^=retail_] #sheet-audit td:nth-child(1){grid-area:1/2}
  html[data-view^=retail_] #sheet-audit td:nth-child(2){grid-area:1/1}
  html[data-view^=retail_] #sheet-audit td :is(.cell,.truncate){max-width:none;white-space:normal;overflow-wrap:anywhere;padding:0;line-height:1.5}
  html[data-view^=retail_] #sheet-audit td:nth-child(4) .cell::before{content:'經辦人　'}
  html[data-view^=retail_] #sheet-audit td:nth-child(5):not(:has(.truncate)){display:none}
  html[data-view^=retail_] #sheet-audit td:nth-child(5) .truncate::before{content:'備註　'}
}
html[data-view] body .el-overlay-dialog .el-dialog{display:flex;flex-direction:column;max-width:calc(100vw - 20px);max-height:calc(100dvh - 20px);margin:10px auto!important}
html[data-view] body .el-dialog>.el-dialog__body{min-height:0;overflow:auto;overscroll-behavior:contain}
html[data-view] body .el-dialog>:is(.el-dialog__header,.el-dialog__footer){flex:none}
html[data-view] body .el-drawer{max-width:100vw}
html[data-view] body .el-drawer__body{min-height:0;overflow:auto}
html[data-view] body .el-message{z-index:100000!important;max-width:98%}
html[data-view=rankings] .dashboard-main>.dashboard-cell:not(.dashboard-employee,.dashboard-vehicle){display:none!important}
html[data-view=rankings] .dashboard-main{display:flex!important;flex-direction:column!important;gap:14px!important}
html[data-view=rankings] .dashboard-main>.dashboard-cell:is(.dashboard-employee,.dashboard-vehicle){min-width:0!important;height:auto!important;max-height:none!important;flex:none!important}
@media(max-height:520px){
  html[data-view] body .el-dialog{padding:12px}
  html[data-view] body .el-dialog>.el-dialog__header{padding-bottom:8px}
  html[data-view] body .el-dialog>.el-dialog__footer{padding-top:8px}
}
html[data-view] body .vehicles .vehicles-list-panel{height:auto;min-height:min(100dvh,620px)}
html[data-view] body .vehicles .vehicles-table-wrap{flex:0 0 auto;height:max(460px,calc(100dvh - 216px))}
html[data-view] .stations-overlay .el-dialog__body>.flex.gap-6>div>*{flex-shrink:0}
html[data-view] .el-dialog__body>.el-form>.el-tabs>.el-tabs__header{position:sticky;top:0;z-index:5;background:var(--rp-bg)}
/* 门市作业的弹层随预览框变窄。只让表格、页签等自身滚动，主表单按阅读顺序展开。 */
@media(max-width:840px){
  html[data-view^=retail_] .order-detail-overlay .el-dialog__body>.flex-col:has(>.px-10){display:block;height:auto;max-width:100%}
  html[data-view^=retail_] .order-detail-overlay .el-dialog__body>.flex-col>.px-10{padding:8px 0;gap:4px}
  html[data-view^=retail_] .order-detail-overlay .px-10>.flex-1{display:none}
  html[data-view^=retail_] .order-detail-overlay .px-10>.items-center{flex:1;flex-direction:column;min-width:0;gap:3px;text-align:center}
  html[data-view^=retail_] .order-detail-overlay .px-10 .rounded-full{width:23px;height:23px;font-size:12px}
  html[data-view^=retail_] .order-detail-overlay .px-10 .flex-col>.uppercase{display:none}
  html[data-view^=retail_] .order-detail-overlay .px-10 .flex-col>.text-sm{font-size:12px;line-height:18px}
  html[data-view^=retail_] .order-detail-overlay .el-dialog__body>.flex-col>.gap-3{flex-wrap:wrap;gap:5px}
  html[data-view^=retail_] .order-detail-overlay .el-dialog__body>.flex-col>.gap-3 .truncate{white-space:normal}
  html[data-view^=retail_] .order-detail-overlay .el-dialog__footer .flex{flex-wrap:wrap;gap:6px}
  html[data-view^=retail_] .order-detail-overlay .el-dialog__footer .el-button{margin:0}
  html[data-view^=retail_] .dispatch-overlay.btt{height:96dvh!important}
  html[data-view^=retail_] .dispatch-overlay.btt .el-drawer__header{padding:10px 12px 0;margin-bottom:0}
  html[data-view^=retail_] .dispatch-overlay.btt .el-drawer__header>.flex{flex-wrap:wrap;gap:6px}
  html[data-view^=retail_] .dispatch-overlay.btt .el-drawer__header h3{font-size:15px;line-height:22px}
  html[data-view^=retail_] .dispatch-overlay.btt :is(.space-x-4,.space-x-6)>*{margin-inline:0}
  html[data-view^=retail_] .dispatch-overlay.btt .el-drawer__body>.space-x-6{display:grid;gap:10px;height:auto;padding-bottom:0}
  html[data-view^=retail_] .dispatch-overlay.btt .el-drawer__body>.space-x-6>div{min-width:0;padding:12px}
  html[data-view^=retail_] .rule-dialog .rule-form .el-form-item__content>.flex:has(.el-input-number){min-width:0;max-width:100%}
  html[data-view^=retail_] .rule-dialog .rule-form .el-input-number{flex-shrink:1;min-width:0}
  html[data-view^=retail_] .vehicles-overlay .el-drawer__body>.flex-col:has(.vehicle-detail-tabs){height:auto;display:block}
  html[data-view^=retail_] .vehicles-overlay .el-drawer__body .px-8.justify-between{padding:12px 14px;flex-wrap:wrap;gap:12px}
  html[data-view^=retail_] .vehicles-overlay .px-8.justify-between>.flex{flex-wrap:wrap;gap:8px;padding-right:0}
  html[data-view^=retail_] .vehicles-overlay .px-8 .gap-8 .flex{flex-wrap:wrap;gap:6px}
  html[data-view^=retail_] .vehicles-overlay .px-8 .grid{width:100%;min-width:0;padding:0;border:0;grid-template-columns:repeat(2,minmax(0,1fr))!important}
  html[data-view^=retail_] .vehicles-overlay .px-8 .el-button{margin:0;padding-inline:9px}
  html[data-view^=retail_] .vehicles-overlay .vehicle-detail-tabs{height:auto}
}
@media(max-width:670px){
  html[data-view] :is(.stations-overlay .el-dialog__body,.rule-form)>.flex.gap-6{display:grid;grid-template-columns:minmax(0,1fr);height:auto!important;max-height:none!important;gap:16px}
  html[data-view] :is(.stations-overlay .el-dialog__body,.rule-form)>.flex.gap-6>div{width:100%;min-width:0;overflow:visible;padding-inline:0;border:0}
  html[data-view] .rule-form .el-date-editor{min-width:0;max-width:100%}
  html[data-view] .rule-form .overflow-hidden:has(>table){overflow-x:auto}
  html[data-view] .workbench [data-business-content]>.custom-scroll{padding:0 2px}
  html[data-view] .workbench .card-shadow:has(>.flex.gap-10){padding:12px;gap:16px;align-items:stretch}
  html[data-view] .workbench .card-shadow>.flex.gap-10{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
  html[data-view] .workbench .card-shadow>.flex.gap-10>div:last-child{grid-column:1/-1}
  html[data-view] .workbench .card-shadow .text-3xl{font-size:21px}
  html[data-view] .workbench .todo-panel{grid-template-columns:minmax(0,1fr)}
  html[data-view] .el-dialog .el-row>.el-col:not(.el-col-24){max-width:100%;flex-basis:100%}
  html[data-view] body :is(.el-dialog__body,.el-drawer__body) :is(.grid-cols-2,.grid-cols-3,.grid-cols-4){grid-template-columns:minmax(0,1fr)}
  html[data-view] body .el-dialog__footer>.flex{flex-wrap:wrap;gap:4px}
}
`
export function interactiveSource(source:string,view:string,plate?:string,params?:string,sample?:string,steps:string[]=[]){
  const nonce=crypto.randomUUID()
  const policy="default-src 'none'; script-src 'nonce-"+nonce+"' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"
  const script=(body:string)=>'<script nonce="'+nonce+'">(()=>{'+body+'})()</script>'
  let html=source.replace(/@click=\\"window\.location\.href='([a-z_]+\.html)'\\"/g,'data-preview-page=\\"$1\\"')
    .replace(/window\.location\.href = .member_detail\.html\?id=\$\{member\.id\}./,"ElementPlus.ElMessage.info('此批原型未包含該頁面')")
    .replaceAll(' autofocus=""','')
  // The legacy readAt helper should scroll the embedded page, not the outer dialog.
  if(view.startsWith('retail_'))html=html.replace("target.scrollIntoView({block:'start'});target.focus({preventScroll:true})",
    "window.scrollBy(0,target.getBoundingClientRect().top-8);target.focus({preventScroll:true})")
  // Offer links only to the current record's reviewed retail steps. Never pass URLs.
  const available=steps.filter(step=>/^retail_[a-z0-9_]+$/.test(step))
  if(view.startsWith('retail_')&&available.length)html=html.replace('<html ','<html data-preview-steps="'+available.join(' ')+'" ')
  // Related screens restore their own example before mounting the form.
  if(sample&&sample.length<=4096&&['retail_new_order','retail_choose_group','retail_hold','retail_stations','retail_station_services','retail_workbench','retail_dispatch'].includes(view)){
    const encoded=new URLSearchParams({sample}).toString()
    html=html.replace('<html ','<html data-preview-sample="'+encoded+'" ')
  }
  if(view.startsWith('retail_')&&params){
    // Navigation never loads a supplied URL. Only example order values reach the local page.
    const query=new URLSearchParams()
    for(const [key,value] of new URLSearchParams(params)){
      if(['id','status','action','paymentStatus','billing','clientType','amount','mode','orderId','businessType','serviceMode','postChargeStatus','postChargeCount','postChargeAmount','pickupStoreStatus','pickupStationStatus','returnStoreStatus','returnStationStatus'].includes(key)&&/^[A-Za-z0-9._-]{1,64}$/.test(value))query.set(key,value)
      if(['vehiclePlate','vehicleModel','vehicleGroup','customerName','customerLevel','corporateName','corporateShortName','dispatchStatusText','vehicleStation','pickupLocation','returnLocation','pickupStationName','returnStationName'].includes(key)&&/^[\p{L}0-9 ().-]{1,60}$/u.test(value))query.set(key,value)
      if(['scheduleStart','scheduleEnd'].includes(key)&&/^\d{4}[-/]\d\d[-/]\d\d \d\d:\d\d$/.test(value))query.set(key,value)
    }
    // The first log and authorization entries are created before the list can
    // reply asynchronously. Use only the matching selection's creation time.
    const saved=view==='retail_order_detail'?orderSearch(sample):undefined
    if(query.has('id')&&saved?.item===query.get('id')&&typeof saved.placed==='string'&&/^\d{4}[-/]\d\d[-/]\d\d \d\d:\d\d$/.test(saved.placed)){
      query.set('createTime',saved.placed)
    }
    if(query.size)html=html.replace('<html ','<html data-preview-query="?'+query.toString().replaceAll('&','&amp;')+'" ')
  }
  if(view==='audit_detail'||view==='member_review'){
    html=html.replace(/https:\/\/placehold\.co\/(\d+)x(\d+)\/([a-f0-9]{6})\/([a-f0-9]{6})\?text=([A-Za-z+]+)/g,
      (_url,width,height,background,ink,label)=>{
        const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'"><rect width="100%" height="100%" fill="#'+background+'"/><text x="50%" y="50%" fill="#'+ink+'" font-family="sans-serif" font-size="22" text-anchor="middle" dominant-baseline="middle">'+label.replaceAll('+',' ')+'</text></svg>'
        return 'data:image/svg+xml,'+encodeURIComponent(svg)
      })
  }
  if(view==='official_vehicle_add')html=html.replace(/const goBack = \(\) => \{\s*\}/,"const goBack = () => parent.postMessage({previewTarget:'official_vehicles'},'*')")
  if(view==='low_voltage'&&plate&&/^[A-Z0-9-]{1,20}$/.test(plate)){
    html=html.replace("const queryPlate = urlParams.get('plate');",'const queryPlate = '+JSON.stringify(plate)+';')
    html=html.slice(0,html.lastIndexOf('<script>'))+'</body></html>'
  }
  return '<!doctype html>'+html.replaceAll('<script>','<script nonce="'+nonce+'">')
    .replace('<head>',()=>'<head><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="referrer" content="no-referrer">'+script(guard))
    .replace('</head>',()=>'<style>'+layout+'</style></head>')
    .replace(/<\/body><\/html>\s*$/,()=>script(bridge)+'</body></html>')
}
