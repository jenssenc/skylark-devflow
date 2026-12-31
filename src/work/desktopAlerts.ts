import {appUrl,BASE_PATH} from '../basePath.ts'
import type {InboxEntry} from './inbox.ts'

type Permission=NotificationPermission|'insecure'|'unsupported'
type Mode='off'|'mentions'|'all'
type Status={permission:Permission;mode:Mode;busy:boolean;feedback:string;temporary:boolean}
const titles={task:'收到任务通知',mention:'有人在讨论中 @ 你',discussion:'收到新讨论',date:'预计提测日有变更',
  reject:'收到需求否决通知',decision:'有决定待确认',supplement:'有决定待补证'}
const failed='无法显示桌面提醒。请检查系统通知设置，或换用支持桌面通知的浏览器。'
const focused=()=>document.visibilityState==='visible'&&document.hasFocus()
function permission():Permission{
  if(!window.isSecureContext)return 'insecure'
  if(typeof Notification!=='function'||typeof Notification.requestPermission!=='function')return 'unsupported'
  return Notification.permission
}
function readMode(key:string):Mode{
  try{
    const value=localStorage.getItem(key)
    if(value==='mentions'||value==='all')return value
  }catch{/* Storage may be disabled. */}
  return 'off'
}

/** A live project window, not a push subscription. The preference belongs to
 *  this account on this browser. Delivery and clicks also require the project. */
export function desktopAlerts(actor:string,project:string,visit:(entry:InboxEntry)=>void){
  const preference='devflow.desktop:'+BASE_PATH+'/'+actor,scope=preference+'/'+project
  const listeners=new Set<()=>void>()
  let state:Status={permission:permission(),mode:readMode(preference),busy:false,feedback:'',temporary:false}
  let active=false,releaseFocus:(()=>void)|undefined
  let current:Map<string,InboxEntry>|undefined
  let popup:Notification|undefined,target:string|undefined
  const enabled=()=>active&&state.mode!=='off'&&permission()==='granted'
  const matches=(item:InboxEntry)=>state.mode==='all'||state.mode==='mentions'&&item.kind==='mention'
  function publish(patch:Partial<Status>){
    state={...state,...patch}
    listeners.forEach(listener=>listener())
  }
  function close(){
    const old=popup
    popup=undefined;target=undefined
    old?.close()
  }
  function syncFocus(){
    // A focused sibling displaying the same project suppresses OS banners.
    // Browser-held locks disappear automatically even if the tab crashes.
    if(!enabled()||!focused()){
      releaseFocus?.();releaseFocus=undefined
    }else if(navigator.locks&&!releaseFocus){
      const visible=new Promise<void>(resolve=>{releaseFocus=resolve})
      void navigator.locks.request(scope,{mode:'shared'},()=>visible).catch(()=>{releaseFocus=undefined})
    }
  }
  function apply(){
    const item=target&&current?.get(target)
    if(!enabled()||item&&!matches(item))close()
    if(state.mode==='off'){
      try{localStorage.removeItem(scope+'/seen')}catch{/* No persisted receipts. */}
    }
    syncFocus()
  }
  function save(mode:Mode){
    let temporary=false
    try{localStorage.setItem(preference,mode)}catch{temporary=true}
    publish({mode,temporary,permission:permission(),busy:false,feedback:''})
    apply()
  }
  function sync(){
    const now=permission(),mode=state.temporary?state.mode:readMode(preference)
    if(now!=='granted'&&mode!=='off'){save('off');return}
    if(now!==state.permission||mode!==state.mode){
      publish({permission:now,mode,feedback:''})
      apply()
    }else syncFocus()
  }
  function connect(){
    active=true
    sync()
    const storage=(event:StorageEvent)=>{if(!event.key||event.key===preference)sync()}
    const hide=()=>{active=false;releaseFocus?.();releaseFocus=undefined;close()}
    const resume=()=>{active=true;sync()}
    window.addEventListener('storage',storage)
    window.addEventListener('focus',sync)
    window.addEventListener('blur',syncFocus)
    window.addEventListener('pagehide',hide)
    window.addEventListener('pageshow',resume)
    document.addEventListener('visibilitychange',sync)
    let permissionState:PermissionStatus|undefined,disposed=false
    void navigator.permissions?.query?.({name:'notifications'}).then(result=>{
      if(!disposed){permissionState=result;result.addEventListener('change',sync)}
    }).catch(()=>{/* Recheck on focus in browsers without this permission descriptor. */})
    return ()=>{
      disposed=true;hide();current=undefined
      window.removeEventListener('storage',storage)
      window.removeEventListener('focus',sync)
      window.removeEventListener('blur',syncFocus)
      window.removeEventListener('pagehide',hide)
      window.removeEventListener('pageshow',resume)
      document.removeEventListener('visibilitychange',sync)
      permissionState?.removeEventListener('change',sync)
    }
  }
  async function enable(){
    if(!active||state.busy)return
    let now=permission()
    if(now==='default'){
      publish({busy:true,feedback:''})
      // Keep the request in the original click, before any asynchronous work.
      try{now=await Notification.requestPermission()}
      catch{if(active)publish({busy:false,permission:permission(),feedback:'未能申请通知权限，请检查网站设置。'});return}
    }
    if(!active)return
    if(now==='granted'&&permission()==='granted')save('mentions')
    else publish({busy:false,permission:permission(),feedback:now==='default'?'尚未授权，可稍后再开启。':''})
  }
  function show(entry?:InboxEntry,count=1){
    if(!enabled())return false
    const discussion=entry&&'comment' in entry
    try{
      // Use generic text, including on the lock screen. The existing sound
      // service owns the audio settings and de-duplicates across windows.
      const action=discussion?'点击查看原讨论':'点击查看未读通知'
      const title=entry?.kind==='mention'&&!discussion?'有人在正文中 @ 你':entry?titles[entry.kind]:'测试提醒'
      const next=new Notification('云雀 · '+title,{
        body:entry?(count>1?'共 '+count+' 条新提醒。':'')+action:'桌面提醒已开启。',
        tag:scope+(entry?'':'/test'),icon:appUrl('/brand/skylark-favicon.svg'),silent:true,lang:'zh-CN'
      })
      close();popup=next;target=entry?.key
      next.onclose=()=>{if(popup===next){popup=undefined;target=undefined}}
      next.onerror=()=>{if(popup===next){close();publish({feedback:failed})}}
      next.onclick=event=>{
        event.preventDefault()
        if(popup!==next||!enabled())return
        close();window.focus()
        const fresh=entry&&current?.get(entry.key)
        if(fresh&&matches(fresh))visit(fresh)
      }
      if(!entry)publish({feedback:'已向系统发送测试提醒。没看到时，请检查系统通知和专注模式。'})
      return true
    }catch{publish({feedback:failed});return false}
  }
  function update(entries:Map<string,InboxEntry>){
    const previous=current
    current=entries
    if(target&&!entries.has(target))close()
    if(!previous)return []
    const arrivals=Array.from(entries.values()).filter(entry=>!previous.has(entry.key))
    if(!arrivals.length||!enabled()||focused())return arrivals
    const batch=arrivals.filter(matches)
    if(!batch.length)return arrivals
    const deliver=()=>{
      if(!enabled()||focused())return
      const key=scope+'/seen'
      const seen=new Set<string>()
      try{
        const saved=JSON.parse(localStorage.getItem(key)??'[]')
        if(Array.isArray(saved))for(const id of saved.slice(-128))if(typeof id==='string')seen.add(id)
      }catch{/* The notification tag also replaces matching OS banners. */}
      const fresh=batch.filter(item=>current?.has(item.key)&&matches(item)&&!seen.has(item.key))
      const item=fresh.find(item=>item.kind==='mention')??fresh[0]
      if(!item||!show(item,fresh.length))return
      try{localStorage.setItem(key,JSON.stringify([...seen,...fresh.map(entry=>entry.key)].slice(-128)))}catch{/* private mode */}
    }
    if(navigator.locks){
      void navigator.locks.request(scope,{ifAvailable:true},lock=>{if(lock)deliver()}).catch(deliver)
    }else deliver()
    return arrivals
  }
  return {connect,update,sync,enable,save,test:()=>show(),getSnapshot:()=>state,
    subscribe:(notify:()=>void)=>{listeners.add(notify);return ()=>{listeners.delete(notify)}}}
}
export type DesktopAlerts=ReturnType<typeof desktopAlerts>
