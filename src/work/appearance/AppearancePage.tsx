import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react'
import {Monitor,Moon,Sun,Save} from 'lucide-react'
import {RadioCards} from '@arc/radio-cards/radio-cards'
import {ColorPicker} from '@arc/color-picker/color-picker'
import {Slider} from '@arc/slider/slider'
import {Switch} from '@arc/switch/switch'
import {applyArcThemeTokens} from '@admin/app/arcTokens'
import {ADMIN_DEFAULT_PRIMARY_COLOR,resolveAdminPrimaryColor} from '@admin/app/designTokens'
import {ADMIN_UI_CORNER_RADIUS_DEFAULTS as defaults,ADMIN_UI_CORNER_RADIUS_MIN as min,ADMIN_UI_CORNER_RADIUS_MAX as max} from '@rental-os/platform-contracts'
import type {AccountAppearance,ProjectRadii} from '../../types'
import {Checkbox,Progress} from '../../ui'
import {useDevflow} from '../../client'
import {Btn} from '../controls'
import {SettingsWorkspace} from './SettingsWorkspace'
import {MotionSettingCard,SoundSettingCard} from './FeedbackCards'
import type {Mode} from './preferences'

const swatches=[['blue',ADMIN_DEFAULT_PRIMARY_COLOR],['neutral','#353535'],['violet','#7747FF'],['green','#0DB879'],['amber','#F3AD20'],['coral','#F15F55'],['rose','#ED4E9D']].map(([id,color])=>({id,color}))
const initialRadii={...defaults,revision:0}
const groups=[
  ['container','容器圆角','卡片、弹窗、抽屉、表格外框等大面','容器卡片'],
  ['button','按钮圆角','按钮、分段控件、页签、选中菜单项','按钮'],
  ['input','输入框圆角','输入框、选择器、日期、数字等录入控件','输入框示例'],
] as const

function Card({title,children}:{title:string;children:ReactNode}){
  return <section className="df-pref-card"><h2>{title}</h2><div>{children}</div></section>
}

// A background refetch can change the baseline, never the unsaved draft.
function useDraft<T extends {revision:number}>(saved:T,label:string,save:(d:T)=>Promise<T>,reload:()=>Promise<unknown>){
  const [local,edit]=useState<T|null>(null)
  const [feedback,announce]=useState('')
  useEffect(()=>{
    if(!feedback)return
    const timer=setTimeout(()=>announce(''),3600)
    return ()=>clearTimeout(timer)
  },[feedback])
  const [operation,pending]=useState<'save'|'reload'|null>(null)
  const busy=operation!==null
  const saveButton=useRef<HTMLButtonElement>(null)
  const reloadButton=useRef<HTMLButtonElement>(null)
  const [problem,report]=useState('')
  const draft=local??saved
  const conflict=draft.revision!==saved.revision
  async function run(read:boolean){
    if(busy||(!read&&conflict))return
    announce('')
    pending(read?'reload':'save')
    try{
      if(read){
        await reload();announce('已重新读取'+label)
        // The reload action disappears on success. Respect focus moved elsewhere during the request.
        if(document.activeElement===reloadButton.current)saveButton.current?.focus()
      }
      else {await save(draft);announce(label+'已保存')}
      edit(null);report('')
    }catch(e){report(e instanceof TypeError?'网络中断，请重新读取并核对保存结果。':e instanceof Error?e.message:'保存失败，请重试')}
    finally{pending(null)}
  }
  const actions=<>
    {(problem||conflict&&operation!=='save')&&<div className="df-pref-error" role="alert">{conflict?label+'已在其他页面更新。当前草稿已保留，重新读取会替换草稿。':problem}
      <Btn ref={reloadButton} size="sm" loading={operation==='reload'} disabled={operation==='save'} onClick={()=>void run(true)}>重新读取</Btn></div>}
    <div className="df-pref-save">
      <span role="status">{!local&&feedback}</span>
      <Btn ref={saveButton} variant="primary" icon={Save} loading={operation==='save'} aria-disabled={busy||conflict}
        onFocus={e=>{if(e.currentTarget.matches(':focus-visible'))e.currentTarget.scrollIntoView({block:'nearest'})}}
        onClick={()=>void run(false)}>保存{label}</Btn>
    </div>
  </>
  return {draft,edit,busy,actions}
}

function ThemeModeChoices(){
  const {preference,setMode}=useDevflow()
  return <Card title="显示模式"><RadioCards aria-label="显示模式" value={preference} onValueChange={v=>setMode(v as Mode)} options={[
    {value:'light',label:'浅色',description:'清晰明亮的工作界面',icon:<Sun size={20}/>},
    {value:'dark',label:'深色',description:'适合低光环境',icon:<Moon size={20}/>},
    {value:'system',label:'跟随系统',description:'自动跟随设备外观',icon:<Monitor size={20}/>},
  ]}/><p className="df-pref-note">显示模式只保存在当前浏览器，选择后立即生效。</p></Card>
}
// Motion makes the draggable swatch wrappers tabbable. Keep Tab on real controls
// inside the open picker. Escape and 完成选色 restore focus to the trigger.
function tabWithinPicker(event:KeyboardEvent<HTMLDivElement>){
  if(event.key!=='Tab'||event.defaultPrevented||!(event.target instanceof HTMLElement))return
  const picker=event.target.closest('[role="dialog"]')
  if(!picker)return
  const stops=Array.from(picker.querySelectorAll<HTMLElement>('button,input,[role="slider"]'))
    .filter(node=>node.tabIndex>=0&&!node.matches(':disabled')&&!node.closest('[inert]')&&node.getClientRects().length)
  if(!stops.length)return
  event.preventDefault()
  const index=stops.indexOf(event.target)
  stops[(index+(event.shiftKey?-1:1)+stops.length)%stops.length]?.focus()
}
function AccountThemeColorCard({saved}:{saved:AccountAppearance}){
  const {dark,accentGradient,setAccentGradient,saveTheme,reloadTheme}=useDevflow()
  const {draft,edit,busy,actions}=useDraft(saved,'主题色',d=>saveTheme(d.themeColor,d.revision),reloadTheme)
  const preview=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    if(preview.current)applyArcThemeTokens(preview.current,dark,draft.themeColor)
  },[dark,draft.themeColor])
  return <Card title="工作台主题色">
    <p className="df-pref-note">先在下方预览，保存后同步到你的账号。其他成员的配色不变。</p>
    <div className="arc-color-field" inert={busy} onKeyDown={tabWithinPicker}>
      <ColorPicker label="主题色" allowAlpha={false} value={resolveAdminPrimaryColor(draft.themeColor)} defaultSwatches={swatches}
        onValueChange={hex=>edit({...draft,themeColor:resolveAdminPrimaryColor(hex)})}/>
      {draft.themeColor&&<Btn size="sm" onClick={()=>edit({...draft,themeColor:null})}>恢复系统色</Btn>}
      <span className="df-pref-note">颜色不使用透明度</span>
    </div>
    <div className="df-pref-gradient"><div><h3>主题色渐变质感</h3><p className="df-pref-note">开启后，主按钮、开关、复选框与进度条按主题色呈现光泽渐变。仅保存在当前浏览器，立即生效。</p></div>
      <Switch aria-label="主题色渐变质感" checked={accentGradient} onCheckedChange={setAccentGradient}/>
    </div>
    <div ref={preview} className="arc-gradient-preview" data-accent-gradient={accentGradient?'':undefined} inert>
      <Btn variant="primary" size="sm">主按钮效果</Btn><Checkbox checked label="已勾选"/><Progress value={68} aria-label="进度预览"/>
    </div>
    {actions}
  </Card>
}
function RadiiCard({saved}:{saved:ProjectRadii}){
  const {act,refresh}=useDevflow()
  const {draft,edit,busy,actions}=useDraft(saved,'圆角设置',({revision,...values})=>act('project.radii',{...values,expectedRevision:revision}),refresh)
  return <Card title="工作台圆角（分组）">
    <p className="df-pref-note">默认容器 12px，按钮和输入框 8px。头像、圆形图标和开关保留原形。保存后对当前项目全体成员生效。</p>
    <div className="df-radii">
      {groups.map(([kind,label,tip,sample])=>{
        const marks=[min,defaults[kind],...(kind==='container'?[]:[16]),max].map(value=>({value,label:value+'px'}))
        return <div key={kind}>
          <Slider<number> label={label} className="arc-slider-field" min={min} max={max} marks={marks} disabled={busy}
            value={draft[kind]} format={value=>value+'px'} onValueChange={value=>edit({...draft,[kind]:value})}/>
          <p className="df-pref-note">{tip}</p>
          <div className="df-radius-preview"><span data-radius={kind} style={{borderRadius:draft[kind]}}>{sample}</span>{draft[kind]}px</div>
        </div>
      })}
    </div>
    <div className="df-pref-reset"><Btn size="sm" disabled={busy} onClick={()=>edit({...draft,...defaults})}>恢复默认圆角</Btn></div>
    {actions}
  </Card>
}
function Retry({label,retry}:{label:string;retry:()=>Promise<unknown>}){
  const {notify}=useDevflow()
  return <div role="alert" className="df-pref-error">无法读取{label}<Btn size="sm" onClick={()=>void retry().catch(e=>notify(e.message))}>重试</Btn></div>
}
export function AppearanceSettings({layout='auto'}:{layout?:'auto'|'compact'}){
  const {project,user,appearance,data,reloadTheme,refresh,error,loading}=useDevflow()
  const canManage=project?.role==='admin'&&user?.kind==='human'
  return <SettingsWorkspace layout={layout} sections={[
    {key:'theme',label:'主题与配色',description:'账号与浏览器',content:<><ThemeModeChoices/>{appearance?<AccountThemeColorCard saved={appearance}/>:<Retry label="主题色" retry={reloadTheme}/>}</>},
    ...(canManage?[{key:'radius',label:'组件圆角',description:'项目共用',content:loading?<p role="status">正在读取圆角设置…</p>:error?<Retry label="圆角设置" retry={refresh}/>:<RadiiCard saved={data.radii??initialRadii}/>}]:[]),
    {key:'motion',label:'界面动效',description:'当前浏览器',content:<MotionSettingCard/>},
    {key:'sound',label:'界面音效',description:'当前浏览器',content:<SoundSettingCard/>},
  ]}/>
}
export function AppearancePage(){
  return <main className="workspace df-appearance">
    <div className="heading"><h1>外观与音效</h1></div>
    <AppearanceSettings/>
  </main>
}
