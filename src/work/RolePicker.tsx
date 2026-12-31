import {ChevronDown,TriangleAlert} from 'lucide-react'
import {MultiSelect} from '@arc/multi-select/multi-select'
import {Checkbox} from '@arc/checkbox/checkbox'
import {Input} from '@arc/input/input'
import {Select} from '@arc/select/select'
import {bases,delegatableCapabilities,groups,permitsDuty,type RoleGrant,type RoleUser} from '../roles'
import {capabilities as capabilityLabels,capabilityNames} from '../extra/model'
import './role-picker.css'

type Choice=RoleGrant & {label:string}
type Rules=ReadonlyArray<readonly [string,string,readonly string[]]>
type PickerProps={
  choices?:Choice[]
  rules?:Rules
  selected:string[]
  previous?:string[]
  onChange:(list:string[])=>void
}
const projectChoices:Choice[]=Object.entries(bases).map(([role,label])=>({role,label}))
const keyOf=(entry:Choice)=>entry.profileId??entry.role

// Some permission groups cover several duties. Name only the relevant actions.
function permissionLabel(actor:RoleUser,key:string,name:string){
  if(key==='plan'&&!permitsDuty(actor,key,'pm'))return '子任务拆分与协调'
  if(key==='verify')return permitsDuty(actor,key,'qa')?'联调提测与独立验证':'联调提测与复核'
  if(key==='bug')return permitsDuty(actor,key,'pm','qa')?'提交缺陷与跟进状态':'提交缺陷'
  if(key==='publish')return permitsDuty(actor,key,'release')?'版本状态变更与登记上线':'版本状态变更'
  return name
}

// The role directory and editor show the same combined scope as the assignment form.
export function RoleScope({roles,rules=groups,selectedNames,compact=false}:{roles:RoleGrant[];rules?:Rules;selectedNames?:string;compact?:boolean}){
  const actor={kind:'human',roles}
  const capabilities=delegatableCapabilities(actor)
  const permissions=rules.filter(([key])=>permitsDuty(actor,key)).map(([key,name])=>permissionLabel(actor,key,name))
  if(roles.some(item=>item.role==='admin'))permissions.push('管理项目成员')
  const inline=compact&&permissions.length<=1
  return <details className="df-role-details">
    <summary>
      <span aria-live={compact?undefined:'polite'}>{inline?<span>{permissions[0]??'仅阅读'}</span>:<>项目权限 <b>{permissions.length}</b> 项</>}<span className="df-role-dot">·</span>Agent 能力 <b>{capabilities.length}</b> 项</span>
      <span className="df-role-toggle">明细 <ChevronDown size={14} aria-hidden/></span>
    </summary>
    <div className="df-role-scope">
      {selectedNames&&<div><b>已选角色</b><p>{selectedNames}</p></div>}
      {!inline&&<div><b>项目权限</b>
        {permissions.length?<ul>{permissions.map(text=><li key={text}>{text}</li>)}</ul>:<p>仅保留项目阅读权限</p>}
      </div>}
      <div><b>可委托给外部 Agent</b><p>{capabilityNames(capabilities)}</p></div>
    </div>
  </details>
}

// Keep the project editor's basic-member shortcut separate from platform templates.
export function RolePicker({choices,rules,selected,previous=[],onChange}:PickerProps){
  const entries=choices??projectChoices
  const values=selected.flatMap(key=>entries.find(choice=>keyOf(choice)===key)??[])
  const original=entries.filter(choice=>previous.includes(keyOf(choice)))
  const hasProfiles=entries.some(choice=>choice.profileId)
  const options=entries.map(choice=>({
    value:keyOf(choice),label:choice.label,
    group:hasProfiles?(choice.profileId?'自定义角色':'内置角色'):undefined,
    detail:choice.profileId?bases[choice.role as keyof typeof bases]:!choices&&choice.role==='member'?'仅基础权限':undefined,
  }))
  function change(list:string[]){
    if(!choices&&list.length>1&&list.includes('member')){
      onChange(list.at(-1)==='member'?['member']:list.filter(value=>value!=='member'))
    }else onChange(list)
  }
  const changed=previous.length>0&&(previous.length!==selected.length||previous.some(key=>!selected.includes(key)))
  // The server revokes all delegations on a single-duty replacement, even when the new ceiling is higher.
  const replace=original.length===1&&values.length===1&&original[0].role!==values[0].role
  const capabilities=changed&&values.length?delegatableCapabilities({kind:'human',roles:values}):[]
  const lost=changed&&original.length?delegatableCapabilities({kind:'human',roles:original}).filter(cap=>!capabilities.includes(cap)):[]
  const warning=replace?'更换单一职责会撤销该成员在本项目的全部 Agent 委托。':
    lost.length===1?'包含「'+capabilityLabels[lost[0]]+'」的 Agent 委托将撤销。':
    lost.length?'超出新权限范围的 Agent 委托将撤销。':''
  return <div className="df-role-picker">
    <MultiSelect label="项目角色" hint="可多选" options={options} value={selected} onValueChange={change}
      maxVisible={3} placeholder="选择项目角色" searchPlaceholder={hasProfiles?'搜索角色名称或基础职责':undefined}/>
    {changed&&values.length>0&&(warning?
      <div className="df-role-warning" role="status"><TriangleAlert size={15} aria-hidden/>{warning}</div>:
      <small role="status">已有 Agent 不会自动获得新增权限。</small>)}
    {selected.includes('admin')&&<small>项目管理员可管理本项目成员，不包含平台管理权限。</small>}
    {values.length>0?<RoleScope rules={rules} roles={values} selectedNames={values.length>3||values.some(item=>item.profileId)?values.map(item=>item.label).join('、'):undefined}/>:<small role="status">请至少选择一个角色</small>}
  </div>
}

type ProfileDraft={name:string;base:string;permissions:string[]}
type ProfileProps={
  value:ProfileDraft
  onChange:(next:ProfileDraft)=>void
  locked?:boolean
  labels?:Record<string,string>
  rules?:Rules
}

const sections=['需求与协作','版本与工具','研发工时']
function sectionOf(key:string){
  if(key.startsWith('wh_'))return '研发工时'
  return ['version','publish','skill','author','delegate'].includes(key)?'版本与工具':'需求与协作'
}

export function RoleFields({value,onChange,locked=false,labels=bases,rules=groups}:ProfileProps){
  const {base,name,permissions}=value
  const available=rules.filter(([, ,roles])=>roles.includes(base))
  const visibleCount=available.filter(([key])=>permissions.includes(key)).length
  const capabilities=delegatableCapabilities({kind:'human',role:base,profileId:'draft',permissions})
  return <div className="df-role-form df-profile-form">
    <div className="df-role-identity">
      <Input label="角色名称" value={name} onChange={e=>onChange({...value,name:e.target.value})} required maxLength={32}/>
      <Select label="基础职责" value={base} disabled={locked} options={Object.entries(labels).map(([value,label])=>({value,label}))}
        onValueChange={next=>{if(next!==base)onChange({name,base:next,permissions:[]})}}/>
    </div>
    <details className="df-role-details">
      <summary><span aria-live="polite">{visibleCount?'已选 '+visibleCount+' 项权限':'仅项目阅读权限'}<span className="df-role-dot">·</span>Agent 能力 <b>{capabilities.length}</b> 项</span>
        <span className="df-role-toggle">明细 <ChevronDown size={14} aria-hidden/></span></summary>
      <div className="df-role-scope"><div><b>可委托给外部 Agent</b><p>{capabilityNames(capabilities)}</p></div>
        <small>项目阅读权限始终保留。执行操作仍须满足任务归属、独立复验和本人签收条件。</small></div>
    </details>
    {sections.map(section=>{
      const items=available.filter(([key])=>sectionOf(key)===section)
      if(!items.length)return null
      const keys=items.map(([key])=>key)
      const count=keys.filter(key=>permissions.includes(key)).length
      const full=count===keys.length
      return <div className="df-role-group" key={section} role="group" aria-label={section}>
        <div className="row"><b>{section}</b><small>{count} / {keys.length}</small><span className="grow"/>
          <button type="button" className="link" aria-label={(full?'清空':'全选')+section}
            onClick={()=>onChange({...value,permissions:full?permissions.filter(key=>!keys.includes(key)):[...new Set([...permissions,...keys])]})}>
            {full?'清空':'全选'}
          </button>
        </div>
        <div className="df-grants">{items.map(([key,label])=><Checkbox key={key}
          label={permissionLabel({role:base},key,label)} checked={permissions.includes(key)}
          onCheckedChange={on=>onChange({...value,permissions:on===true?[...permissions,key]:permissions.filter(k=>k!==key)})}/>)}</div>
      </div>
    })}
  </div>
}
