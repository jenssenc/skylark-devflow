import {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react'

type Page = {page:string,id:string}
export type NavigationMode = 'link'|'menu'|'replace'|'related'
const board = new Set(['board','list','gantt','wh-gantt'])
const reports = new Set(['wh-people','wh-requests','wh-calendar','wh-versions','wh-analysis'])
const labels:Record<string,string> = {
  board:'需求看板',list:'需求列表',gantt:'甘特表','wh-gantt':'甘特表',detail:'迭代记录',pool:'需求池',mine:'我的任务',
  ideas:'AI 提案',bugs:'Bug 管理',versions:'版本管理',agents:'Agent 授权',skills:'Skill 管理',account:'个人中心',admin:'平台管理',
  'wh-plan':'工时排期','wh-plan-year':'半年与全年排期','wh-plan-settings':'工作日历与开关','wh-plan-export':'导出排期表',
    'wh-week':'我的工时','wh-entry':'登记工时','wh-draft':'核对工作记录','wh-people':'工时统计','wh-requests':'需求投入表',
  'wh-detail':'需求投入明细','wh-estimate':'历史估时','wh-calendar':'工时日历','wh-versions':'版本投入','wh-analysis':'投入分析',
  'wh-settings':'工时规则','wh-export':'导出预览',appearance:'外观与音效'
}
const group = (page:string)=>board.has(page)?'board':reports.has(page)?'reports':page
export function pageLabel({page,id}:Page){
  if((board.has(page)&&id)||page==='detail'||(page==='mine'&&/^\d+:/.test(id)))return '需求详情'
  if(page==='pool'&&id)return '需求评估'
  if(page==='bugs'&&id)return '缺陷详情'
  if(page==='ideas'&&id)return '提案详情'
  if(page==='skills'&&id.startsWith('kb:'))return '项目知识'
  if(page==='account'&&id==='guide')return '使用手册'
  return labels[page]||'工作区'
}

const scrollers=['.canvas','.reading','.bodyScroll','.tasksAside','.reqscroll','.tableScroll','.whDialog','.ex-scroll','.work-scroll','.notify-feed','.notify-thread','.df-ac-body','.df-guide-canvas','.gx-scroll','.kbRail']
const actionSelector='button,a[href],[role="tab"],[data-card-id],[data-work-id]'
function focusName(element:Element){
  const stable=element.getAttribute('data-return-id')
  if(stable)return stable
  const key=element.closest('[data-return-key]')?.getAttribute('data-return-key')
  const label=element.getAttribute('data-notice')||element.getAttribute('data-card-id')||element.getAttribute('data-work-id')||element.getAttribute('aria-label')||element.textContent?.trim().slice(0,100)
  return key?key+'/'+label:label
}
export function capturePosition(){
  const active=document.activeElement?.closest(actionSelector)
  const name=active&&focusName(active)
  const modal=document.querySelector('[role="dialog"]')
  const dialog=!!modal
  const title=modal?.getAttribute('aria-labelledby')
  const dialogTitle=title&&document.getElementById(title)?.textContent?.trim()
  const positions=scrollers.flatMap(selector=>Array.from(document.querySelectorAll(selector),(element,index)=>({selector,index,top:element.scrollTop,left:element.scrollLeft})))
  const group=active?.closest<HTMLElement>('[data-gate-group]')
  const gate=group&&active?{
    key:group.dataset.gateGroup,id:active.getAttribute('data-gate-id'),
    row:[...group.querySelectorAll('[data-gate-id]')].indexOf(active),top:group.scrollTop,
  }:undefined
  return {name,dialog,dialogTitle,positions,gate}
}

export type BoardViewMode = 'board'|'list'|'gantt'
const BOARD_VIEW_KEY = 'devflow.boardView'
function parseBoardView(v:string|null):BoardViewMode|null {
  return v==='list'||v==='gantt'||v==='board'?v:null
}
export function readSavedBoardView(userId?:string):BoardViewMode {
  try {
    if(userId){
      const scoped=parseBoardView(localStorage.getItem(BOARD_VIEW_KEY+'.'+userId))
      if(scoped)return scoped
    }
    return parseBoardView(localStorage.getItem(BOARD_VIEW_KEY))??parseBoardView(sessionStorage.getItem(BOARD_VIEW_KEY))??'board'
  } catch { return 'board' }
}
export function saveBoardView(mode:BoardViewMode,userId?:string) {
  try {
    localStorage.setItem(BOARD_VIEW_KEY,mode)
    if(userId)localStorage.setItem(BOARD_VIEW_KEY+'.'+userId,mode)
    sessionStorage.setItem(BOARD_VIEW_KEY,mode)
  } catch {}
}

type Visit = Page & {
  key:string,depth:number,parent?:string,values:Map<string,unknown>,position?:ReturnType<typeof capturePosition>,label?:string,guard?:()=>void
}
export function readRoute(){
  const [page,part]=location.hash.slice(1).split('/')
  const key=history.state?.devflowVisit||crypto.randomUUID()
  const fallback=readSavedBoardView()
  try{return {page:page||fallback,id:part?decodeURIComponent(part):'',key}}catch{return {page:fallback,id:'',key}}
}

export function useNavigation(scope:string,restoreProject:()=>void){
  const [address,setAddress]=useState(readRoute)
  const requestedReturn=useRef<string|undefined>(undefined)
  const visits=useMemo(()=>new Map<string,Visit>(),[scope])
  const visit=useMemo<Visit>(()=>visits.get(address.key)??{...address,depth:0,values:new Map()},[visits,address])
  const origin=visit.parent?visits.get(visit.parent):undefined
  const syncRoute=useCallback(()=>{
    const next=readRoute()
    if(next.key!==visit.key)visit.position=capturePosition()
    setAddress(next)
  },[visit])
  useLayoutEffect(()=>{
    visits.set(visit.key,visit)
    if(!history.state?.devflowVisit)history.replaceState({devflowVisit:visit.key},'')
    let returning=false
    const restoreVisit=()=>{
      if(returning&&history.state?.devflowVisit===visit.key){returning=false;return}
      const destination=visits.get(history.state?.devflowVisit)
      // A form already handles explicit close/save. Only intercept the browser's own history step.
      const requested=destination&&requestedReturn.current===destination.key
      requestedReturn.current=undefined
      if(!requested&&visit.guard&&destination&&destination.depth!==visit.depth){
        // Restore the original visit before displaying the same discard prompt.
        returning=true
        history.go(visit.depth-destination.depth)
        visit.guard()
        return
      }
      syncRoute();restoreProject()
    }
    const hashChanged=()=>{if(!returning)syncRoute()}
    window.addEventListener('popstate',restoreVisit)
    window.addEventListener('hashchange',hashChanged)
    return ()=>{
      window.removeEventListener('popstate',restoreVisit)
      window.removeEventListener('hashchange',hashChanged)
    }
  },[visit,visits,syncRoute,restoreProject])
  const returnTo=useCallback((target?:Visit)=>{
    if(!target||history.state?.devflowVisit!==visit.key||target.depth>=visit.depth)return false
    requestedReturn.current=target.key
    history.go(target.depth-visit.depth)
    return true
  },[visit])
  const back=useCallback(()=>returnTo(origin),[origin,returnTo])
  const backTo=useCallback((page:string,id='')=>{
    let target=origin
    while(target&&(target.page!==page||target.id!==id))target=target.parent?visits.get(target.parent):undefined
    return returnTo(target)
  },[origin,returnTo,visits])
  const navigate=useCallback((page:string,id='',mode:NavigationMode='link')=>{
    if(mode!=='related'&&page===visit.page&&id===visit.id)return
    const returningToList=page===visit.page&&!id&&origin?.position?.dialog
    if(mode==='link'&&!returningToList&&origin?.page===page&&origin.id===id&&back())return
    const replace=mode==='replace'
    const same=group(page)===group(visit.page)
    const nested=mode==='related'||same&&(page==='skills'&&id.startsWith('kb:') || !!id&&!!visit.id&&['agents','bugs','ideas'].includes(page))
    const parent=mode==='menu'?undefined:replace||same&&!nested?visit.parent:visit.key
    const next:Visit={page,id,parent,key:crypto.randomUUID(),depth:visit.depth+(replace?0:1),values:new Map()}
    visit.position=capturePosition()
    visits.set(next.key,next)
    if(visits.size>100)visits.delete(visits.keys().next().value!)
    const hash='#'+page+(id?'/'+encodeURIComponent(id):'')
    if(replace)history.replaceState({devflowVisit:next.key},'',hash)
    else history.pushState({devflowVisit:next.key},'',hash)
    setAddress(next)
    return next
  },[visit,visits,origin,back])
  const dialogLabel=origin?.position?.dialog && (reports.has(origin.page)?'工时明细':
    ['versions','agents'].includes(origin.page)&&origin.position.dialogTitle)
  return {page:visit.page,id:visit.id,visit,origin,back,backTo,navigate,syncRoute,returnLabel:origin?'返回'+(origin.label||dialogLabel||pageLabel(origin)):''}
}

export function useVisitState<Value>(visit:Visit,key:string,initial:Value|(()=>Value)){
  const saved=()=>visit.values.get(key) as Value
  const [value,set]=useState<Value>(visit.values.has(key)?saved:initial)
  const [previous,change]=useState(visit)
  if(previous!==visit){
    change(visit)
    if(visit.values.has(key))set(saved)
  }
  useLayoutEffect(()=>{visit.values.set(key,value)},[visit,key,value])
  return [value,set] as const
}

export function restorePosition(saved:ReturnType<typeof capturePosition>){
  for(const {selector,index,top,left} of saved.positions){
    const el=document.querySelectorAll(selector)[index]
    if(el){el.scrollTop=top;el.scrollLeft=left}
  }
  if(saved.gate){
    // A requirement can occur in several check groups. Restore by group + item,
    // then fall back to its neighbour when the latest check resolved that item.
    const {key,id,row,top}=saved.gate
    const lists=Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"] [data-gate-group]'))
    const list=lists.find(node=>node.dataset.gateGroup===key)
    if(list)list.scrollTop=top
    const rows=Array.from(list?.querySelectorAll<HTMLElement>('[data-gate-id]')??[])
    const same=rows.find(item=>item.dataset.gateId===id)
    const target=same??rows[Math.min(row,rows.length-1)]??document.querySelector<HTMLElement>('[data-recheck]')
    if(target){
      target.scrollIntoView({block:'nearest',inline:'nearest'})
      target.focus({preventScroll:true})
    }
    return
  }
  if(saved.name){
    const scope=saved.dialog?'[role="dialog"]':'.canvas'
    const target=Array.from(document.querySelector(scope)?.querySelectorAll<HTMLElement>(actionSelector)??[])
      .find(el=>focusName(el)===saved.name&&el.getClientRects().length&&!el.matches(':disabled'))
    target?.focus({preventScroll:true})
  }
}

export function useRestorePosition(visit:Visit,loading:boolean){
  const saved=visit.position
  useLayoutEffect(()=>{
    if(!saved||loading)return
    let frame=0
    const restore=()=>{
      if(document.querySelector('.canvas .skeleton')||saved.dialog&&document.querySelector('[role="status"][aria-busy="true"]'))return
      // A linked evaluation reopens from the route in an effect. A frame
      // between the two portals must not consume the saved discussion link.
      if(saved.dialog&&(visit.values.has('resume')||saved.name?.startsWith('discussion/'))&&!document.querySelector('[role="dialog"]'))return
      if(saved.gate&&!document.querySelector('[role="dialog"] [data-recheck]'))return
      restorePosition(saved)
      delete visit.position
      observer.disconnect()
    }
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(restore)}
    const observer=new MutationObserver(schedule)
    observer.observe(document.body,{childList:true,subtree:true})
    schedule()
    return ()=>{cancelAnimationFrame(frame);observer.disconnect()}
  },[visit,loading,saved])
}
