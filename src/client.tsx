import {permitted} from './roles'
import {createContext, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref} from 'react'
import {QueryClient, QueryClientProvider, useQuery, useQueryClient} from '@tanstack/react-query'
import {appUrl} from './basePath'
import {useNavigation,useVisitState} from './navigation'
import {emptyData,type Actor,type Project,type Role,type ProjectData} from './types'
import {Toast} from './ui'
import {rememberReceipt} from './pendingReceipts'
import {GlobalInteractionSounds} from './work/appearance/GlobalInteractionSounds'
import {withResultSound} from './work/appearance/soundService'
import {useAppearance} from './work/appearance/preferences'
import type {KnowledgePhase} from './knowledge'
import type {AutomationInsights} from '../server/automation/insights'
import type {EvidencePage,ReviewPage} from '../server/automation/sources'
import type {ExecutionProfile,RunnerBlock} from '../server/automation/contract'
import type {TemplateAssessment} from '../server/automation/templates'
import type {AccountAppearance} from './types'

interface Session {user:Actor;projects:Project[];appearance?:AccountAppearance}
interface View {user:Actor;project:Project;data:ProjectData;revision:number;catalogRevision?:number;tag?:string}
export const adminRequest=<T,>(body?:unknown)=>request<T>('/admin',body)
export const localConnector=(signal:AbortSignal)=>request<{directory?:string;node?:string}>('/local-connector',undefined,signal)
const fresh=emptyData()
const cache = new QueryClient({defaultOptions:{queries:{retry:false,staleTime:15000}}})
class ApiError extends Error {
  status:number
  code:string
  constructor(status:number,code:string,message:string){super(message);this.status=status;this.code=code}
}
type Reply={result:any;revision:number}
function checkedReply(value:Reply){
  if(!Number.isSafeInteger(value.revision)||!Object.hasOwn(value,'result'))throw new TypeError('响应不完整')
  return value
}
function ambiguous(error:unknown){
  return error instanceof TypeError || (error instanceof ApiError && (error.status>=500 || error.status===408 || error.code==='SERVICE_ERROR'))
}
export function command(type:string,payload:Record<string,unknown>,done:(result:any)=>void){
  return {type,payload,done,operationId:crypto.randomUUID()}
}
export type PendingCommand=ReturnType<typeof command>
async function parse<T>(response:Response):Promise<T>{
  const data=await response.json().catch(()=>null)
  if(!response.ok||!data)throw new ApiError(response.status,data?.code??'SERVICE_ERROR',data?.error??'服务暂时不可用，请重试')
  return data
}
async function request<T>(path:string,body?:unknown,signal?:AbortSignal,method=body===undefined?'GET':'POST'):Promise<T>{
  return parse<T>(await fetch(appUrl('/api'+path),{method,body:body===undefined?undefined:JSON.stringify(body),headers:body===undefined?{}:{'Content-Type':'application/json'},credentials:'same-origin',signal}))
}
// Use the authenticated query's own in-memory value. Never put a project
// into a separate persistent cache or resurrect one removed on sign-out.
async function readProject(path:string,signal:AbortSignal,previous:View|undefined){
  const read=(tag?:string)=>fetch(appUrl('/api'+path),{credentials:'same-origin',signal,cache:'no-store',headers:tag?{'If-None-Match':tag}:{}})
  let response=await read(previous?.tag)
  if(response.status===304){
    if(previous?.tag&&response.headers.get('etag')===previous.tag)return previous
    response=await read()
  }
  const view=await parse<View>(response)
  return {...view,tag:response.headers.get('etag')??undefined}
}
const projectInUrl=()=>new URL(location.href).searchParams.get('project')
const selectedProject=()=>projectInUrl()??sessionStorage.getItem('devflow.project')??''
function rememberProject(id:string,reset=false){
  const url=new URL(location.href)
  if(id){url.searchParams.set('project',id);sessionStorage.setItem('devflow.project',id)}
  else {url.searchParams.delete('project');sessionStorage.removeItem('devflow.project')}
  if(reset)url.hash='board'
  if(reset&&id)history.pushState(null,'',url)
  else history.replaceState(reset?null:history.state,'',url)
}
function useService(notify:(text:string)=>void){
  const client=useQueryClient()
  const [chosen,setChosen]=useState(selectedProject)
  const restoreProject=useCallback(()=>setChosen(selectedProject()),[])
  const session=useQuery<Session|null>({queryKey:['session'],refetchInterval:q=>{
    const s=q.state.data
    // Without an accessible project there is no event stream to announce a new grant.
    return s&&(!s.projects.length||chosen&&!s.projects.some(p=>p.id===chosen))?5000:false
  },queryFn:async({signal}):Promise<Session|null>=>{
    try{return await request<Session>('/session',undefined,signal)} catch(e){if(e instanceof ApiError&&e.status===401)return null;throw e}
  }})
  const projects=session.data?.projects??[]
  const unavailable=!!(chosen&&projectInUrl()&&session.data&&!projects.some(p=>p.id===chosen))
  const project=projects.find(p=>p.id===chosen)??(unavailable?null:projects[0]??null)
  const projectId=project?.id??''
  useEffect(()=>{if(projectId)rememberProject(projectId)},[projectId])
  const base='/projects/'+projectId
  const key=['project',session.data?.user.id,projectId]
  const stream=useRef<EventSource|null>(null)
  const view=useQuery({queryKey:key,enabled:!!projectId,queryFn:({signal})=>readProject(base,signal,client.getQueryData<View>(key)),
    refetchInterval:()=>stream.current?.readyState===EventSource.OPEN?120000:45000})
  const revision=useRef(0)
  revision.current=view.data?.revision??0
  const catalog=useRef(0)
  catalog.current=view.data?.catalogRevision??0
  const userId=session.data?.user.id
  const appearance=session.data?.appearance
  const preferences=useAppearance(appearance?.themeColor,view.data?.data.radii)
  useEffect(()=>{
    if(!userId)return
    const sync=(e:StorageEvent)=>{if(e.key==='devflow.colorRevision.'+userId)void client.invalidateQueries({queryKey:['session']})}
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[client,userId])
  async function saveTheme(themeColor:string|null,expectedRevision:number){
    const saved=await withResultSound(()=>request<AccountAppearance>('/appearance',{accountId:userId,themeColor,expectedRevision}))
    client.setQueryData<Session|null>(['session'],current=>current?.user.id===userId&&current&&(!current.appearance||current.appearance.revision<saved.revision)?{...current,appearance:saved}:current)
    try{localStorage.setItem('devflow.colorRevision.'+userId,String(saved.revision))}catch{/* Other windows re-read on focus. */}
    return saved
  }
  async function reloadTheme(){return (await session.refetch({throwOnError:true})).data?.appearance}
  useEffect(()=>{
    if(view.data&&(view.data.project.role!==project?.role||JSON.stringify(view.data.project.roles?.map(entry=>entry.profileId??entry.role))!==JSON.stringify(project?.roles?.map(entry=>entry.profileId??entry.role))))void client.invalidateQueries({queryKey:['session']})
  },[client,view.data,project])
  // Open the stream after the first snapshot. Its initial revision must not
  // replace the retry screen with a second request after a failed first load.
  const hasSnapshot=!!view.data
  useEffect(()=>{
    if(!projectId||!hasSnapshot)return
    const es=new EventSource(appUrl('/api'+base+'/events'))
    stream.current=es
    es.onmessage=e=>{
      const update=JSON.parse(e.data)
      if(update.revision>revision.current||update.catalogRevision>catalog.current)void client.invalidateQueries({queryKey:['project',userId,projectId]})
    }
    es.onerror=()=>{void client.invalidateQueries({queryKey:['session']})}
    return ()=>{stream.current=null;es.close()}
  },[base,client,projectId,userId,hasSnapshot])
  useEffect(()=>{
    if(view.error instanceof ApiError&&[403,404].includes(view.error.status)){void client.invalidateQueries({queryKey:['session']})}
    if(view.error instanceof ApiError&&view.error.status===401){client.setQueryData(['session'],null);client.removeQueries({queryKey:['project']});client.removeQueries({queryKey:['wh']})}
  },[view.error,client])
  async function login(username:string,password:string){
    await request('/login',{username,password})
    client.removeQueries({queryKey:['project']})
    const result=await session.refetch({throwOnError:true})
    if(!result.data)throw new Error('无法建立登录会话')
  }
  async function logout(){
    await request('/logout',{})
    await client.cancelQueries();client.setQueryData(['session'],null);client.removeQueries({queryKey:['project']});client.removeQueries({queryKey:['wh']})
    setChosen('');rememberProject('',true);navigation.syncRoute()
  }
  async function switchProject(id:string){
    await client.cancelQueries({queryKey:['project']});await client.cancelQueries({queryKey:['wh']})
    client.removeQueries({queryKey:['project']});client.removeQueries({queryKey:['wh']});setChosen(id);rememberProject(id,true);navigation.syncRoute()
  }
  async function createProject(name:string,prefix:string){
    const created=await request<Project>('/projects',{name,prefix})
    await session.refetch({throwOnError:true});await switchProject(created.id);return created
  }
  async function refresh(){
    // A failed background session check may still have an old project cached.
    if(!projectId||session.error){
      const next=(await session.refetch({throwOnError:true})).data
      if(!projectId||next?.user.id!==userId||!next?.projects.some(p=>p.id===projectId))return
    }
    await view.refetch({throwOnError:true})
  }
  const changed=async()=>{await client.invalidateQueries({queryKey:key})}
  async function createMember(input:{username:string;password:string;name:string;role:Role|string;roles?:string[]}){
    const member=await request<Actor>(base+'/members',input);await changed();return member
  }
  async function changePassword(current:string,replacement:string){
    await request('/password',{current,replacement});await session.refetch()
  }
  async function changeAccess(input:Record<string,unknown>){
    await request(base+'/access',input);await changed()
  }
  async function issueAgent(input:{name:string;capabilities:string[];expiresAt:string;memory?:boolean;knowledge?:KnowledgePhase[];mcpResource?:string}){
    const issued=await request<{token:string;agent:Actor&{capabilities:string[];expiresAt:string;mcpResource?:string;rotatedAt?:string}}>(base+'/agents',input);await changed();return issued
  }
  async function rotateAgent(id:string,input:{expiresAt:string;capabilities?:string[];memory?:boolean;knowledge?:KnowledgePhase[];mcpResource?:string|null;previousMcpResource?:string|null}){
    const rotated=await request<{token:string;agent:Actor&{capabilities:string[];expiresAt:string;mcpResource?:string;rotatedAt?:string}}>(base+'/agents/'+encodeURIComponent(id)+'/rotate',input);await changed();return rotated
  }
  async function revokeAgent(id:string){await request(base+'/agents/'+encodeURIComponent(id),undefined,undefined,'DELETE');await changed()}
  async function agentListeners(id:string,signal:AbortSignal){
    const current=await request<{agentId:string,mcp:number,cli:number,dispatch?:number}>(base+'/agents/'+encodeURIComponent(id)+'/listeners',undefined,signal)
    if(current.agentId!==id||![current.mcp,current.cli,current.dispatch??0].every(n=>Number.isSafeInteger(n)&&n>=0))throw new Error('未能核对收件连接')
    return current
  }
  function automationInsights(from:string,until:string,signal:AbortSignal,compare=false){
    return request<AutomationInsights>(base+'/automation/insights?'+new URLSearchParams({from,until,...(compare&&{compare:'previous'})}),undefined,signal)
  }
  function automationRunners(signal:AbortSignal){
    return request<{items:{id:string,worker:string,agentId:string,status:string,profile:ExecutionProfile,checkedAt:string,
      preflightUntil?:string,blockReason?:RunnerBlock,cursor:number|null}[]}>(base+'/automation/runners',undefined,signal)
  }
  function automationReadiness(draft:Record<string,unknown>,signal:AbortSignal){
    return request<{detail:string,registeredEnds?:string[],materials?:{count:number,warnings:string[],documents:string[]}}>(base+'/automation/readiness',draft,signal)
  }
  function automationTemplate(params:Record<string,string>,signal:AbortSignal){
    return request<TemplateAssessment>(base+'/automation/templates?'+new URLSearchParams(params),undefined,signal)
  }
  function evidenceHistory(orderId:string,before:number|undefined,digest:string,signal:AbortSignal){
    const params=new URLSearchParams({orderId})
    if(before!==undefined)params.set('before',String(before))
    if(digest)params.set('digest',digest)
    return request<EvidencePage>(base+'/automation/evidence/history?'+params,undefined,signal)
  }
  function reviewHistory(orderId:string,before:number|undefined,signal:AbortSignal){
    const params=new URLSearchParams({orderId})
    if(before!==undefined)params.set('before',String(before))
    return request<ReviewPage>(base+'/automation/evidence/reviews?'+params,undefined,signal)
  }
  function automationDeliveries(signal:AbortSignal){
    return request<{items:{id:string,channel:string,topic:string,state:string,revision:number,attempts:number,updated_at:string,retry_at?:string|null}[]}>(base+'/automation/deliveries',undefined,signal)
  }
  async function receipt(operationId:string){
    const reply=checkedReply(await request<Reply>(base+'/operations/'+encodeURIComponent(operationId)))
    rememberReceipt(userId,projectId,operationId,false)
    return reply
  }
  async function act(type:string,payload:Record<string,any>={},operationId:string=crypto.randomUUID()):Promise<any>{
    const op={type,payload,operationId,expectedActorId:userId}
    try{
      const call=()=>request<Reply>(base+'/commands',op).then(checkedReply)
      const send=async()=>{
        try{
          return await call().catch(async(e:unknown)=>{
            if(!ambiguous(e))throw e
            try{return await receipt(operationId)}catch(check){
              if(check instanceof ApiError&&check.status===404&&check.code==='NOT_FOUND')return call()
              throw check
            }
          })
        }catch(e){
          if(ambiguous(e)){
            if(!quiet)rememberReceipt(userId,projectId,operationId,true)
            throw Object.assign(new Error('提交结果暂时未知，请先核对原操作回执'),{operationId,code:'OUTCOME_UNKNOWN'})
          }
          throw e
        }
      }
      const quiet=/[.](list|targets|read|readNotices|readRejection|readTestDate|ack|lookup|check|preview|stats|search|context)$/.test(type)
      const reply=await (quiet?send():withResultSound(send,operationId))
      if(!quiet)rememberReceipt(userId,projectId,operationId,false)
      if(reply.revision>(client.getQueryData<View>(key)?.revision??revision.current)){
        // The mention picker is itself a child query of this project. Asking
        // it to refresh itself here cancels the snapshot that revealed a revoke.
        if(type==='discussion.targets')await client.invalidateQueries({queryKey:key,exact:true},{cancelRefetch:false})
        else await changed()
      }
      return reply.result
    }catch(e){
      if(e instanceof ApiError){
        if(e.status===409)await changed()
        if(e.status===401){client.setQueryData(['session'],null);client.removeQueries({queryKey:['project']})}
      }
      throw e
    }
  }
  const failure=session.error??view.error
  const failureKind=unavailable||failure instanceof ApiError&&[403,404].includes(failure.status)?'denied':failure instanceof TypeError?'network':'service'
  const currentProject=view.data?.project??project
  const member=view.data?.user,account=session.data?.user
  const user=useMemo(()=>member?{...member,localDemo:account?.localDemo,platformAdmin:account?.platformAdmin}:account??null,[member,account])
  const navigation=useNavigation([userId,projectId,currentProject?.role,JSON.stringify(user?.roles),user?.profileId,user?.permissions?.join(',')].join('/'),restoreProject)
  const can=(key:string)=>!!user&&permitted(user,key)
  return {user,can,failureKind,project:currentProject,projectRevision:view.data?.revision??0,projects,data:view.data?.data??fresh,loading:session.isLoading||view.isLoading,error:unavailable?'当前项目不可用':session.error?.message??view.error?.message??'',login,logout,changeAccess,changePassword,switchProject,createProject,createMember,issueAgent,rotateAgent,revokeAgent,agentListeners,automationInsights,automationRunners,automationReadiness,automationTemplate,evidenceHistory,reviewHistory,automationDeliveries,act,receipt,refresh,notify,...navigation,...preferences,appearance,saveTheme,reloadTheme}
}
const Client=createContext<ReturnType<typeof useService>|null>(null)
const Names=createContext<{agents:Map<string,number>,me?:string}>({agents:new Map()})
export const useMemberNames=()=>useContext(Names)
function Messages({ref}:{ref:Ref<(text:string)=>void>}){
  const [message,setMessage]=useState({text:'',idx:0})
  useImperativeHandle(ref,()=>text=>setMessage(m=>({text,idx:m.idx+1})),[])
  const close=useCallback((open:boolean)=>{if(!open)setMessage(m=>({...m,text:''}))},[])
  return message.text?<Toast key={message.idx} open title={message.text} onOpenChange={close} duration={3600}/>:null
}
function State({children}:{children:ReactNode}){
  const messages=useRef<(text:string)=>void>(null)
  const api=useService(useCallback(text=>messages.current?.(text),[]))
  const names=useMemo(()=>{
    const agents=new Map<string,number>()
    let index=0
    for(const m of api.data.members)if(m.kind==='agent'){
      if(!agents.has(m.name))agents.set(m.name,index)
      index++
    }
    return {agents,me:api.user?.name}
  },[api.data.members,api.user?.name])
  const scope=api.user&&!api.error?api.user.id+'/'+(api.project?.id??''):null
  return <Client.Provider value={api}><GlobalInteractionSounds scope={scope}/><Names.Provider value={names}>{children}</Names.Provider><Messages ref={messages}/></Client.Provider>
}
export function ClientProvider({children}:{children:ReactNode}){return <QueryClientProvider client={cache}><State>{children}</State></QueryClientProvider>}
export function useDevflow(){const state=useContext(Client);if(!state)throw Error('缺少项目上下文');return state}
export function usePageState<Value>(key:string,initial:Value|(()=>Value)){
  return useVisitState(useDevflow().visit,key,initial)
}
