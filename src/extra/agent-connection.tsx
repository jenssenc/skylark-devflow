import {useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {CopyButton} from '@arc/copy-button/copy-button'
import {localConnector,useDevflow} from '../client'
import {agentDuties,dutyLabels} from '../agentDuties'
import {BASE_PATH} from '../basePath'
import {Checkbox,Input} from '../ui'
import {capabilities} from './model'

const loopback=/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/
export function serviceUrl(){
  const origin=typeof window==='undefined'?'':window.location.origin
  // The local web origin also proxies /api, including the dispatch stream.
  return loopback.test(origin)||origin.startsWith('https://')?origin+BASE_PATH:'https://<团队服务地址>'+BASE_PATH
}
const placeholder='/path/to/skylark-devflow/connector'
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'"
export function useConnector(enabled=true){
  const {user}=useDevflow()
  const query=useQuery({queryKey:['local-connector',user?.id],enabled:enabled&&user?.kind==='human'&&loopback.test(location.origin),
    queryFn:({signal})=>localConnector(signal),gcTime:0,staleTime:60000,retry:false})
  const [changed,set]=useState<string>()
  const path=(changed??query.data?.directory??'').trim().replace(/\/+$/,'')
  const valid=/^(?:\/|[A-Za-z]:[\\/])/.test(path)&&!/[\r\n]/.test(path)
  const directory=valid?path:placeholder
  const node=changed===undefined&&query.data?.node||'node'
  const entry=(file:string)=>directory+'/'+file+'.ts'
  const variable=!!changed&&path.length>0&&!valid
  const input=<div className="ex-remote-address">
    <small>{query.isFetching?'正在核对本机连接器…':query.data?.directory&&changed===undefined?'已使用本机连接器，可更换目录':'执行机上的连接器目录'}</small>
    <Input label="connector 目录的绝对路径" autoComplete="off" placeholder={placeholder} value={changed??query.data?.directory??''} onChange={e=>set(e.target.value)}/>
    {!valid&&<small>{variable?'请填写绝对路径。':'留空时请在执行机上替换示例路径。'}</small>}
  </div>
  return {node,entry,input,valid,invalid:variable,pending:query.isFetching&&changed===undefined}
}
type Connector=ReturnType<typeof useConnector>
export function mcpConfigText(c:Connector,projectId:string,token:string,resource?:string){
  if(resource)return JSON.stringify({mcpServers:{devflow:{type:'http',url:resource,headers:{Authorization:'Bearer '+token}}}},null,2)
  const env={DEVFLOW_URL:serviceUrl(),DEVFLOW_PROJECT:projectId,DEVFLOW_TOKEN:token,DEVFLOW_ONBOARDING:'1'}
  return JSON.stringify({mcpServers:{devflow:{command:c.node,args:[c.entry('mcp')],env}}},null,2)
}
// Only the private configuration contains a key. The startup command is
// safe for shell history and can be copied without the configuration.
function privateCommand(c:Connector,name:string,entry:string){
  // Node gives inherited settings priority over --env-file. Don't let an
  // already open shell silently connect as a different project or person.
  return 'env -u DEVFLOW_URL -u DEVFLOW_PROJECT -u DEVFLOW_TOKEN '+(c.node==='node'?'node':quote(c.node))+
    ' --env-file="$HOME/.config/skylark/'+name+'.env" '+quote(c.entry(entry))
}
export function cliStart(c:Connector,name='agent'){
  return privateCommand(c,name,'cli')+' connect'
}
export function cliConfigText(c:Connector,projectId:string,token:string,name='agent'){
  return ['# 保存到当前执行端的私有配置 ~/.config/skylark/'+name+'.env，权限 0600。每个身份使用独立文件。',
    '# 在专用工作目录执行下行命令。使用其他配置文件时同步替换文件路径。','# '+cliStart(c,name),
    'DEVFLOW_URL='+serviceUrl(),'DEVFLOW_PROJECT='+projectId,'DEVFLOW_TOKEN='+token].join('\n')
}
export function DutyPreview({actions,allowed}:{actions:string[];allowed?:string[]}){
  const active=actions.filter(a=>!allowed||allowed.includes(a))
  const roles=agentDuties(active)
  const hints=[roles.includes('pm')&&(active.includes('propose')?'有新依据时可提案':'补选「提交提案」可提交评估建议'),
    roles.includes('dev')&&'开发前核对需求、依赖和历史交付',roles.includes('qa')&&(active.includes('report')?'按验收条款独立复测并报告偏差':'补选「报告 Bug」可登记缺陷'),
    roles.includes('ops')&&'核对维护来源和影响范围',roles.includes('reader')&&(active.includes('propose')?'可提交提案，主动评估还需产品能力':'按授权查阅项目进展')]
  return <small aria-live="polite">{!actions.length?'选择动作后可预览接入职责。':!active.length?'所选动作暂未在项目规则中开放。':
    '接入职责 · '+roles.map(r=>dutyLabels[r]).join('、')+'。'+hints.filter(Boolean).join('。')+'。'}</small>
}

type BindingAgent={id:string;expiresAt:string;capabilities:string[]}
export function WakeTemplate({agent,allowed,connector,showPath=false}:{agent:BindingAgent;allowed?:string[];connector:Connector;showPath?:boolean}){
  const {project}=useDevflow()
  const [selected,set]=useState<string[]>([])
  const [range,setRange]=useState('')
  const [together,wait]=useState(false)
  const active=agent.capabilities.filter(c=>!allowed||allowed.includes(c))
  const choices=['plan','develop','fix','verify','maintain','accept'].filter(c=>active.includes(c))
  const actions=choices.filter(c=>selected.includes(c))
  const topics=Object.entries({onboarding:'首次熟悉项目',mentions:'收到点名',...(active.includes('propose')&&agentDuties(active).includes('pm')&&{review:'评估新问题'})})
  const listen=topics.filter(([key])=>selected.includes(key))
  const filter=actions.some(a=>['develop','fix','verify'].includes(a))
  const ends=[...new Set(range.split(/[,，、]/).map(e=>e.trim()).filter(Boolean))]
  const invalid=filter&&(ends.length>64||ends.some(e=>e.length>128)||!!range.trim()&&!ends.length)
  const ready=(actions.length>0||listen.length>0)&&!invalid
  const wake=privateCommand(connector,agent.id,'wake')
  const bindingFile=' "$HOME/.config/skylark/'+agent.id+'.json"'
  const commandsDisabled=!ready||!connector.valid||connector.pending
  const until=new Date(Math.min(Date.parse(agent.expiresAt),Date.now()+86400000)).toISOString()
  const binding={version:1,url:serviceUrl(),project:project!.id,principal:agent.id,threadId:'<专用对话 UUID>',cwd:'<专用工作目录绝对路径>',
    codex:'<Codex 可执行文件绝对路径>',until,maxTurns:12,...Object.fromEntries(listen.map(([k])=>[k,true])),
    ...(actions.some(a=>a!=='accept')&&{keepAlive:true}),subscriptions:actions.map(action=>({actions:[action],
      ...(ends.length&&['develop','fix','verify'].includes(action)&&{ends}),...(action==='verify'&&together&&{afterParallelDelivery:true})}))}
  const field=([key,label]:[string,string])=><Checkbox key={key} label={label} checked={selected.includes(key)}
    onCheckedChange={v=>set(old=>v===true?[...old,key]:old.filter(c=>c!==key))}/>
  return <div className="ex-remote-address"><b>绑定本机对话（选填）</b>
    <div className="ex-grant-scope">
      <small>选择允许唤醒这段对话的情形。只复制模板不会启动对话。</small>
      <div className="row wrap ex-grant-options">{topics.map(field)}</div>
      {!!choices.length&&<div className="row wrap ex-grant-options">{choices.map(c=>field([c,capabilities[c]]))}</div>}
      {filter&&<><Input label="接收方向（选填）" placeholder="与需求涉及端一致，多个用逗号隔开" value={range} onChange={e=>setRange(e.target.value)}/>
        <small role={invalid?'alert':undefined}>{invalid?'请填写 1 至 64 个方向，每个不超过 128 字。':'留空时接收授权范围内所有方向的开发、修复或测试工作。'}</small></>}
      {actions.includes('verify')&&<Checkbox label="无依赖的并行任务等首次交齐后再测试" checked={together} onCheckedChange={v=>wait(v===true)}/>}
      <small>模板最多唤醒 12 次，有效期最长一天。请填入已接入的专用对话编号、工作目录和 Codex 路径。MCP 和 CLI 都从该工作目录启动。</small>
      {ready&&<>
        {showPath&&connector.input}
        <small>将模板存为 ~/.config/skylark/{agent.id}.json，同目录下保存这份授权的 CLI 配置。目录权限设为 0700，两份文件均为 0600。</small>
        <small>检查命令会核对本机配置和授权，显示已记录的停止原因，不会打开对话。检查就绪后运行唤醒命令，连接器会等对话空闲再接收。两条命令均不含令牌。</small>
      </>}
      <div className="row wrap"><CopyButton label="复制绑定模板" disabled={!ready} value={JSON.stringify(binding,null,2)}/>
        <CopyButton label="复制检查命令" disabled={commandsDisabled} value={wake+' --check'+bindingFile}/>
        <CopyButton label="复制唤醒命令" disabled={commandsDisabled} value={wake+bindingFile}/></div>
    </div>
  </div>
}
