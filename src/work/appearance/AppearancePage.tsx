import {useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react'
import {
  AudioLines,Building2,Check,ChevronRight,CircleDot,Eye,FileSpreadsheet,
  Monitor,Moon,MousePointer2,PanelTop,RotateCcw,Save,Search,
  SlidersHorizontal,Sun,TextCursorInput,User,X,
} from 'lucide-react'
import {ColorPicker} from '@arc/color-picker/color-picker'
import {Slider} from '@arc/slider/slider'
import {Switch} from '@arc/switch/switch'
import {applyArcThemeTokens} from '@admin/app/arcTokens'
import {ADMIN_DEFAULT_PRIMARY_COLOR,resolveAdminPrimaryColor} from '@admin/app/designTokens'
import {ADMIN_UI_CORNER_RADIUS_DEFAULTS as defaults,ADMIN_UI_CORNER_RADIUS_MIN as min,ADMIN_UI_CORNER_RADIUS_MAX as max} from '@rental-os/platform-contracts'
import type {AccountAppearance,ProjectRadii} from '../../types'
import {useDevflow} from '../../client'
import {Btn} from '../controls'
import {SettingsWorkspace} from './SettingsWorkspace'
import {MotionSettingCard,SoundSettingCard} from './FeedbackCards'
import type {Mode} from './preferences'
import styles from './AppearancePage.module.css'

const THEME_SWATCHES=[
  {color:'#2563EB',label:'蓝色'},
  {color:'#6D5BD0',label:'紫色'},
  {color:'#C43E78',label:'玫红'},
  {color:'#C86419',label:'暖橙'},
  {color:'#0D8A5B',label:'翡翠绿'},
  {color:'#0E7C94',label:'青蓝'},
  {color:'#353535',label:'石墨黑'},
] as const

const PICKER_SWATCHES=[
  ['blue',ADMIN_DEFAULT_PRIMARY_COLOR],
  ['neutral','#353535'],
  ['violet','#7747FF'],
  ['green','#0DB879'],
  ['amber','#F3AD20'],
  ['coral','#F15F55'],
  ['rose','#ED4E9D'],
].map(([id,color])=>({id,color}))

const initialRadii={...defaults,revision:0}

const RADIUS_GROUPS=[
  ['container','容器圆角','表格外框、卡片、弹窗和抽屉'],
  ['button','按钮圆角','操作按钮、选中菜单和分段选择'],
  ['input','输入框圆角','文本框、日期和选择器'],
] as const

const MODE_OPTIONS:{value:Mode;label:string;icon:ReactNode}[]=[
  {value:'light',label:'浅色',icon:<Sun size={15}/>},
  {value:'dark',label:'深色',icon:<Moon size={15}/>},
  {value:'system',label:'跟随系统',icon:<Monitor size={15}/>},
]

function colorNameFor(hex:string|null){
  const normalized=resolveAdminPrimaryColor(hex)
  const hit=THEME_SWATCHES.find(item=>item.color===normalized)
  return hit?hit.label:normalized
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
        if(document.activeElement===reloadButton.current)saveButton.current?.focus()
      }else{
        await save(draft);announce(label+'已保存')
      }
      edit(null);report('')
    }catch(e){report(e instanceof TypeError?'网络中断，请重新读取并核对保存结果。':e instanceof Error?e.message:'保存失败，请重试')}
    finally{pending(null)}
  }
  const errorNotice=(problem||conflict&&operation!=='save')&&<div className="df-pref-error" role="alert">
    {conflict?label+'已在其他页面更新。当前草稿已保留，重新读取会替换草稿。':problem}
    <Btn ref={reloadButton} size="sm" loading={operation==='reload'} disabled={operation==='save'} onClick={()=>void run(true)}>重新读取</Btn>
  </div>
  const statusText=<span className={styles.actionStatus} role="status">{!local&&feedback}</span>
  const saveBtn=<Btn ref={saveButton} variant="primary" icon={Save} loading={operation==='save'} aria-disabled={busy||conflict}
    onFocus={e=>{if(e.currentTarget.matches(':focus-visible'))e.currentTarget.scrollIntoView({block:'nearest'})}}
    onClick={()=>void run(false)}>保存{label}</Btn>
  return {draft,edit,busy,errorNotice,statusText,saveBtn}
}

function MiniModeThumb({scene}:{scene:'light'|'dark'}){
  return <div className={styles.modeThumb} data-scene={scene} aria-hidden="true">
    <div className={styles.modeThumbRail}>
      <span><i data-dot="accent"/><b/></span>
      <span><i data-dot="violet"/><b/></span>
      <span><i data-dot="jade"/><b/></span>
      <span><i/><b/></span>
    </div>
    <div className={styles.modeThumbCanvas}>
      <div className={styles.modeThumbTop}><b/><i/></div>
      <div className={styles.modeThumbRow}><i data-dot="accent"/><b/><em/></div>
      <div className={styles.modeThumbRow}><i data-dot="jade"/><b/><em/></div>
      <div className={styles.modeThumbRow}><i data-dot="violet"/><b/><em/></div>
    </div>
  </div>
}

function ThemeModeChoices(){
  const {preference,setMode}=useDevflow()
  const radioRefs=useRef<(HTMLButtonElement|null)[]>([])
  const onKeyDown=(index:number,event:KeyboardEvent<HTMLButtonElement>)=>{
    const next=event.key==='Home'?0:event.key==='End'?MODE_OPTIONS.length-1
      :['ArrowRight','ArrowDown'].includes(event.key)?(index+1)%MODE_OPTIONS.length
      :['ArrowLeft','ArrowUp'].includes(event.key)?(index-1+MODE_OPTIONS.length)%MODE_OPTIONS.length
      :undefined
    if(next===undefined)return
    event.preventDefault()
    setMode(MODE_OPTIONS[next].value)
    radioRefs.current[next]?.focus()
  }
  return <section aria-label="显示模式">
    <h2 className={styles.sectionTitle}>显示模式</h2>
    <p className={styles.sectionDesc}>当前浏览器 · 即时生效</p>
    <div className={styles.modeGrid} role="radiogroup" aria-label="显示模式">
      {MODE_OPTIONS.map((option,index)=>{
        const checked=preference===option.value
        return <button key={option.value} ref={el=>{radioRefs.current[index]=el}} type="button" role="radio"
          aria-checked={checked} aria-label={option.label} tabIndex={checked?0:-1}
          className={styles.modeCard} onClick={()=>setMode(option.value)} onKeyDown={e=>onKeyDown(index,e)}>
          {option.value==='system'?<div className={styles.modeThumbSystem} aria-hidden="true">
            <div className={styles.modeThumbHalf}><MiniModeThumb scene="light"/></div>
            <div className={`${styles.modeThumbHalf} ${styles.modeThumbHalfDark}`}><MiniModeThumb scene="dark"/></div>
          </div>:<MiniModeThumb scene={option.value==='dark'?'dark':'light'}/>}
          <div className={styles.modeCardFoot}>
            <span className={styles.modeLabel}>{option.icon}<span>{option.label}</span></span>
            <span className={styles.radioDot} data-checked={checked||undefined} aria-hidden="true"/>
          </div>
        </button>
      })}
    </div>
  </section>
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

function AccountThemeColorCard({saved,canManageRadius,onSelectSection}:{saved:AccountAppearance;canManageRadius:boolean;onSelectSection:(key:string)=>void}){
  const {dark,preference,accentGradient,setAccentGradient,saveTheme,reloadTheme}=useDevflow()
  const {draft,edit,busy,errorNotice,statusText,saveBtn}=useDraft(saved,'主题色',d=>saveTheme(d.themeColor,d.revision),reloadTheme)
  const preview=useRef<HTMLDivElement>(null)
  const effectiveHex=resolveAdminPrimaryColor(draft.themeColor)
  useLayoutEffect(()=>{
    if(preview.current)applyArcThemeTokens(preview.current,dark,draft.themeColor)
  },[dark,draft.themeColor])
  const modeSummary=preference==='system'?'跟随系统':dark?'深色':'浅色'

  return <div className={styles.splitLayout}>
    <div className={styles.splitLeft}>
      <ThemeModeChoices/>
      <div className={styles.sectionDivider}/>
      <h2 className={styles.sectionTitle}>工作台主题色</h2>
      <p className={styles.sectionDesc}>个人账号 · 保存后同步到其他设备。业务状态色保持不变。</p>
      <div className={styles.swatchBar}>
        <div className={styles.swatchList} role="radiogroup" aria-label="预设主题色">
          {THEME_SWATCHES.map(swatch=>{
            const selected=effectiveHex===swatch.color
            return <button key={swatch.color} type="button" role="radio" aria-checked={selected}
              aria-label={swatch.label} title={`${swatch.label} (${swatch.color})`}
              className={styles.swatchBtn} style={{backgroundColor:swatch.color,color:swatch.color}}
              disabled={busy}
              onClick={()=>edit({...draft,themeColor:swatch.color===ADMIN_DEFAULT_PRIMARY_COLOR?null:swatch.color})}>
              {selected&&<Check size={14} strokeWidth={2.5} color="#ffffff" aria-hidden="true"/>}
            </button>
          })}
        </div>
        <div className="arc-color-field" inert={busy} onKeyDown={tabWithinPicker}>
          <ColorPicker label="主题色" allowAlpha={false} value={effectiveHex} defaultSwatches={PICKER_SWATCHES}
            onValueChange={hex=>edit({...draft,themeColor:resolveAdminPrimaryColor(hex)})}/>
        </div>
      </div>

      <div className={styles.gradientRow}>
        <div>
          <strong>主题色渐变质感</strong>
          <p>当前浏览器 · 即时生效。作用于主按钮、开关和进度条。</p>
        </div>
        <Switch aria-label="主题色渐变质感" checked={accentGradient} onCheckedChange={setAccentGradient}/>
      </div>

      {errorNotice}
      <div className={styles.actionFooter}>
        {statusText}
        <Btn icon={RotateCcw} disabled={busy} onClick={()=>edit({...draft,themeColor:null})}>恢复默认</Btn>
        {saveBtn}
      </div>
    </div>

    <aside className={styles.splitRight} aria-label="效果预览">
      <div className={styles.previewHeader}>
        <h3 className={styles.previewTitle}><Eye size={16} aria-hidden="true"/>效果预览</h3>
      </div>
      <div ref={preview} className={`${styles.liveListCard} arc-gradient-preview`}
        data-accent-gradient={accentGradient?'':undefined} aria-hidden="true">
        <div className={styles.liveListTop}>
          <span><FileSpreadsheet size={15}/>需求列表</span>
          <span className={styles.livePrimaryBtn}>+ 新建</span>
        </div>
        <div className={styles.liveSearchBar}>
          <span className={styles.liveSearchInput}><Search size={13}/>输入需求编号或标题</span>
          <SlidersHorizontal size={14} color="var(--text-muted)"/>
        </div>
        <div className={styles.liveRow}>
          <span className={styles.liveCheck} data-checked="true"><Check size={11} strokeWidth={2.8}/></span>
          <div className={styles.liveRowCopy}>
            <strong>列表导出保留当前筛选条件</strong>
            <small>前端 · 1.7.0</small>
          </div>
          <span className={styles.liveBadgeAccent}><i/>进行中</span>
        </div>
        <div className={styles.liveRow}>
          <span className={styles.liveCheck}/>
          <div className={styles.liveRowCopy}>
            <strong>补齐登录时的设备变更提醒</strong>
            <small>后端 · 1.7.0</small>
          </div>
          <span className={styles.liveBadgeSuccess}><i/>已验收</span>
        </div>
        <div className={styles.liveListFoot}>
          <span>共 2 条</span>
          <span className={styles.livePager}>‹ <b>1</b> ›</span>
        </div>
      </div>

      <div className={styles.schemeSummary}>
        <strong>当前方案</strong>
        <span>{`${modeSummary} · ${colorNameFor(draft.themeColor)}`}</span>
      </div>

      <div className={styles.shortcutList}>
        {canManageRadius&&<button type="button" className={styles.shortcutItem} onClick={()=>onSelectSection('radius')}>
          <span className={styles.symbol} data-tone="violet" aria-hidden="true"><CircleDot size={17}/></span>
          <span className={styles.shortcutCopy}>
            <strong>组件圆角</strong>
            <small>项目共用的容器和控件形状</small>
          </span>
          <ChevronRight size={15} color="var(--text-muted)" aria-hidden="true"/>
        </button>}
        <button type="button" className={styles.shortcutItem} onClick={()=>onSelectSection('sound')}>
          <span className={styles.symbol} data-tone="jade" aria-hidden="true"><AudioLines size={17}/></span>
          <span className={styles.shortcutCopy}>
            <strong>界面音效</strong>
            <small>交互反馈与通知提示音</small>
          </span>
          <ChevronRight size={15} color="var(--text-muted)" aria-hidden="true"/>
        </button>
      </div>
    </aside>
  </div>
}

function RadiiCard({saved}:{saved:ProjectRadii}){
  const {act,refresh,accentGradient}=useDevflow()
  const {draft,edit,busy,errorNotice,statusText,saveBtn}=useDraft(
    saved,'圆角设置',({revision,...values})=>act('project.radii',{...values,expectedRevision:revision}),refresh,
  )
  return <div>
    <div className={styles.radiusHeader}>
      <div>
        <h2 className={styles.sectionTitle}>组件圆角</h2>
        <p className={styles.sectionDesc} style={{marginBottom:0}}>当前项目 · 平台管理员保存后全员生效。头像、图标和开关保持原形。</p>
      </div>
      <div className={styles.radiusHeaderActions}>
        {statusText}
        <Btn icon={RotateCcw} disabled={busy} onClick={()=>edit({...draft,...defaults})}>恢复默认</Btn>
        {saveBtn}
      </div>
    </div>
    {errorNotice}
    <div className={styles.splitLayout}>
      <div className={styles.splitLeft}>
        {RADIUS_GROUPS.map(([kind,label,tip])=>{
          const Icon=kind==='container'?PanelTop:kind==='button'?MousePointer2:TextCursorInput
          return <div key={kind} className={styles.radiusBlock}>
            <div className={styles.radiusBlockHead}><Icon size={16} aria-hidden="true"/><span>{label}</span></div>
            <p className={styles.radiusBlockDesc}>{tip}</p>
            <div className={styles.radiusSliderRow}>
              <div>
                <Slider<number> className={styles.bareSlider} label={label} showValue={false} min={min} max={max}
                  disabled={busy} value={draft[kind]} format={value=>`${value} px`}
                  onValueChange={value=>edit({...draft,[kind]:value})}/>
                <div className={styles.radiusBounds}>
                  <span>{min} px</span>
                  <span>{max} px</span>
                </div>
              </div>
              <span className={styles.valueBadge}>{draft[kind]} px</span>
            </div>
          </div>
        })}
      </div>

      <aside className={styles.splitRight} aria-label="实际尺寸预览">
        <div className={styles.previewHeader}>
          <h3 className={styles.previewTitle}><Eye size={16} aria-hidden="true"/>实际尺寸预览</h3>
        </div>
        <p className={styles.sectionDesc}>编辑表单和看板卡片随设置同步变化。</p>
        <div className={styles.dialogPreview} style={{borderRadius:draft.container}}
          data-accent-gradient={accentGradient?'':undefined}>
          <div className={styles.dialogPreviewHead}>
            <strong>编辑需求</strong>
            <X size={16} aria-hidden="true"/>
          </div>
          <div className={styles.dialogPreviewBody}>
            <label>需求标题</label>
            <div className={styles.dialogPreviewInput} style={{borderRadius:draft.input}}>列表导出时保留当前筛选条件</div>
          </div>
          <div className={styles.dialogPreviewFoot}>
            <span className={styles.dialogBtnSecondary} style={{borderRadius:draft.button}}>取消</span>
            <span className={styles.dialogBtnPrimary} style={{borderRadius:draft.button}}>保存</span>
          </div>
        </div>
        <div className="cardbody" style={{borderRadius:draft.container}} role="group" aria-label="看板卡片预览">
          <div className="row"><span>PM-84</span><span className="grow"/>进行中</div>
          <strong>列表导出时保留当前筛选条件</strong>
          <div className="row cardfooter">前端<span className="grow"/>任务完成 1 / 3</div>
        </div>
        <div className={styles.radiusSummaryBar}>
          <span>容器 {draft.container} px</span>
          <span>按钮 {draft.button} px</span>
          <span>输入框 {draft.input} px</span>
        </div>
      </aside>
    </div>
  </div>
}

function Retry({label,retry}:{label:string;retry:()=>Promise<unknown>}){
  const {notify}=useDevflow()
  return <div role="alert" className="df-pref-error">无法读取{label}<Btn size="sm" onClick={()=>void retry().catch(e=>notify(e.message))}>重试</Btn></div>
}

export function AppearanceSettings({layout='auto'}:{layout?:'auto'|'compact'}){
  const {project,user,appearance,data,reloadTheme,refresh,error,loading}=useDevflow()
  const canManage=!!project&&user?.kind==='human'&&user.platformAdmin===true
  const [section,setSection]=useState('theme')
  return <SettingsWorkspace variant="tabs" layout={layout} value={section} onChange={setSection} sections={[
    {
      key:'theme',label:'主题与配色',description:'主题色需保存',icon:<User size={14}/>,
      content:appearance
        ?<AccountThemeColorCard saved={appearance} canManageRadius={canManage} onSelectSection={setSection}/>
        :<><ThemeModeChoices/><Retry label="主题色" retry={reloadTheme}/></>,
    },
    ...(canManage?[{
      key:'radius',label:'组件圆角',description:'项目共用 · 需保存',icon:<Building2 size={14}/>,
      content:loading?<p role="status">正在读取圆角设置…</p>:error?<Retry label="圆角设置" retry={refresh}/>:<RadiiCard key={project.id} saved={data.radii??initialRadii}/>,
    }]:[]),
    {key:'motion',label:'界面动效',description:'本机 · 即时',icon:<Monitor size={14}/>,content:<MotionSettingCard/>},
    {key:'sound',label:'界面音效',description:'本机 · 即时',icon:<Monitor size={14}/>,content:<SoundSettingCard/>},
  ]}/>
}

export function AppearancePage(){
  const {back,returnLabel,navigate}=useDevflow()
  return <main className="workspace df-appearance">
    <div className="heading"><h1>外观与音效</h1><Btn onClick={()=>{if(!back())navigate('account','appearance','menu')}}>{returnLabel||'返回个人中心'}</Btn></div>
    <section className="panel df-appearance-surface">
      <AppearanceSettings/>
    </section>
  </main>
}
