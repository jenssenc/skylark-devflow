import {useEffect,useRef,useState,useSyncExternalStore,type KeyboardEvent,type ReactNode} from 'react'
import {AnimatePresence,motion} from 'motion/react'
import {AtSign,BellRing,ChevronDown,Clock,Feather,Headphones,Info,Monitor,MousePointerClick,Orbit,PanelTop,Play,Sparkles,Volume1,Volume2} from 'lucide-react'
import {Switch} from '@arc/switch/switch'
import {Slider} from '@arc/slider/slider'
import {usePrefersReducedMotion} from '@admin/lib/usePrefersReducedMotion'
import {getMotionPreference,setMotionPreference,subscribeMotionPreference,type MotionPreference} from '@admin/app/motionPreferences'
import {Select} from '../../ui'
import {useDevflow} from '../../client'
import {Btn} from '../controls'
import {INTERACTION_SOUNDS,NOTIFICATION_SOUNDS,SOUND_LABELS,SOUND_PACKS,type SoundName} from './soundPacks'
import {soundPreferences} from './soundPreferences'
import {previewSound,unlockSoundFromGesture} from './soundService'
import styles from './AppearancePage.module.css'

const MOTION_OPTIONS:{value:MotionPreference;title:string;desc:string;tone?:'violet'|'jade';icon:ReactNode}[]=[
  {value:'system',title:'跟随系统',desc:'沿用设备的动态效果偏好。',icon:<Monitor size={18}/>},
  {value:'full',title:'完整动效',desc:'保留展开、移动和切换过程。',tone:'violet',icon:<Orbit size={18}/>},
  {value:'reduced',title:'减少动效',desc:'减少位移和缩放，保留状态变化。',tone:'jade',icon:<Feather size={18}/>},
]

const WAVEFORM_BARS=[
  18,28,22,42,30,56,36,26,68,48,86,60,44,76,92,54,
  38,62,74,46,34,82,96,52,36,48,64,42,28,34,24,18,
]

export function MotionSettingCard(){
  const preference=useSyncExternalStore(subscribeMotionPreference,getMotionPreference,()=>'system' as const)
  const reduced=usePrefersReducedMotion()
  const [step,setStep]=useState<1|2|3>(1)
  const [playing,setPlaying]=useState(false)
  const timers=useRef<number[]>([])
  const radioRefs=useRef<(HTMLButtonElement|null)[]>([])

  useEffect(()=>()=>{timers.current.forEach(id=>window.clearTimeout(id))},[])

  const playDemo=()=>{
    timers.current.forEach(id=>window.clearTimeout(id))
    timers.current=[]
    setPlaying(true)
    setStep(1)
    const t1=window.setTimeout(()=>setStep(2),900)
    const t2=window.setTimeout(()=>setStep(3),1900)
    const t3=window.setTimeout(()=>setPlaying(false),2900)
    timers.current=[t1,t2,t3]
  }

  const onRadioKeyDown=(index:number,event:KeyboardEvent<HTMLButtonElement>)=>{
    const next=event.key==='Home'?0:event.key==='End'?MOTION_OPTIONS.length-1
      :['ArrowDown','ArrowRight'].includes(event.key)?(index+1)%MOTION_OPTIONS.length
      :['ArrowUp','ArrowLeft'].includes(event.key)?(index-1+MOTION_OPTIONS.length)%MOTION_OPTIONS.length
      :undefined
    if(next===undefined)return
    event.preventDefault()
    setMotionPreference(MOTION_OPTIONS[next].value)
    radioRefs.current[next]?.focus()
  }

  const tabs=[
    {key:'all',label:'全部任务'},
    {key:'running',label:'进行中'},
    {key:'pending',label:'待确认'},
  ]
  const activeTab=step===3?'pending':'running'
  const detailOpen=step>=2
  const progressWidth=step===1?52:step===2?64:84
  const duration=reduced?0:0.28

  return <div className={styles.splitLayout}>
    <div className={styles.splitLeft}>
      <h2 className={styles.sectionTitle}>动效偏好</h2>
      <p className={styles.sectionDesc}>控制切换页面、展开菜单和确认操作时的过渡效果。</p>
      <div className={styles.motionOptions} role="radiogroup" aria-label="动效偏好">
        {MOTION_OPTIONS.map((option,index)=>{
          const checked=preference===option.value
          return <button key={option.value} ref={el=>{radioRefs.current[index]=el}} type="button" role="radio"
            aria-checked={checked} aria-label={option.title} tabIndex={checked?0:-1}
            className={styles.motionCard} onClick={()=>setMotionPreference(option.value)}
            onKeyDown={event=>onRadioKeyDown(index,event)}>
            <span className={styles.symbol} data-tone={option.tone} aria-hidden="true">{option.icon}</span>
            <span className={styles.motionCopy}>
              <strong>{option.title}</strong>
              <span>{option.desc}</span>
            </span>
            <span className={styles.radioDot} data-checked={checked||undefined} aria-hidden="true"/>
          </button>
        })}
      </div>
      <p className={styles.infoFoot}>
        <Info size={14} aria-hidden="true"/>
        <span>仅在当前浏览器生效，无需保存。</span>
      </p>
    </div>

    <aside className={styles.splitRight} aria-label="反馈预览">
      <div className={styles.previewHeader}>
        <h3 className={styles.previewTitle}><PanelTop size={16} aria-hidden="true"/>反馈预览</h3>
        <Btn size="sm" icon={Play} disabled={playing} onClick={playDemo}>{playing?'演示中…':'播放预览'}</Btn>
      </div>
      <div className={styles.motionStage}>
        <div className={styles.motionMockCard}>
          <div className={styles.motionMockTabs}>
            {tabs.map(tab=><button key={tab.key} type="button" className={styles.motionMockTab}
              data-active={activeTab===tab.key||undefined}
              onClick={()=>setStep(tab.key==='pending'?3:1)}>
              {tab.label}
              {activeTab===tab.key&&<motion.span className={styles.motionMockTabBar} layoutId="motion-preview-tab" transition={{duration}}/>}
            </button>)}
          </div>
          <div className={styles.motionMockTask}>
            <div className={styles.motionMockTaskHead}>
              <span className={styles.motionMockStar} aria-hidden="true"><Sparkles size={15}/></span>
              <div className={styles.motionMockTaskCopy}>
                <strong>列表导出保留当前筛选与列顺序</strong>
                <span>前端助手正在核对 2 个验证场景</span>
              </div>
              <ChevronDown size={16} className={styles.motionMockChevron} data-open={detailOpen||undefined} aria-hidden="true"/>
            </div>
            <AnimatePresence initial={false}>
              {detailOpen&&<motion.div className={styles.motionMockDetail}
                initial={reduced?false:{opacity:0,height:0,marginTop:0}}
                animate={{opacity:1,height:'auto',marginTop:12}}
                exit={reduced?undefined:{opacity:0,height:0,marginTop:0}}
                transition={{duration}}>
                场景 A（跨页导出）：保留筛选与可见列 · 场景 B（隐藏列）：不导出无权限字段
              </motion.div>}
            </AnimatePresence>
            <div className={styles.motionProgressTrack}>
              <motion.div className={styles.motionProgressFill}
                animate={{width:`${progressWidth}%`}}
                transition={{duration:reduced?0:0.35}}/>
            </div>
          </div>
          <div className={styles.motionMockFoot}>
            <span className={styles.motionMockTime}><Clock size={14} aria-hidden="true"/>刚刚更新</span>
            <Btn size="sm" onClick={()=>setStep(prev=>(prev===3?1:((prev+1) as 1|2|3)))}>查看进度</Btn>
          </div>
        </div>
      </div>

      <div className={styles.motionSteps}>
        <button type="button" className={styles.motionStepBtn} data-active={step===1||undefined} onClick={()=>setStep(1)}>
          <span className={styles.motionStepNum}>1</span><span>页签切换</span>
        </button>
        <span className={styles.motionStepDash} aria-hidden="true"/>
        <button type="button" className={styles.motionStepBtn} data-active={step===2||undefined} onClick={()=>setStep(2)}>
          <span className={styles.motionStepNum}>2</span><span>展开详情</span>
        </button>
        <span className={styles.motionStepDash} aria-hidden="true"/>
        <button type="button" className={styles.motionStepBtn} data-active={step===3||undefined} onClick={()=>setStep(3)}>
          <span className={styles.motionStepNum}>3</span><span>进度变化</span>
        </button>
      </div>
      <p className={styles.motionCaption}>预览只演示界面变化，不会新建任务。</p>
    </aside>
  </div>
}

export function SoundSettingCard(){
  const {notify}=useDevflow()
  const preferences=useSyncExternalStore(soundPreferences.subscribe,soundPreferences.getSnapshot)
  const [selected,setSelected]=useState<SoundName>('notification')
  const [activeWave,setActiveWave]=useState(14)
  const timerRef=useRef<number>(0)

  useEffect(()=>()=>window.clearTimeout(timerRef.current),[])

  // A change from silent to audible can be the only gesture before a notification.
  function update(patch:Parameters<typeof soundPreferences.update>[0]){
    soundPreferences.update(patch)
    unlockSoundFromGesture()
  }
  async function preview(name:SoundName){
    setSelected(name)
    if(preferences.volume===0){notify('当前音量为 0，请先调高音量再试听。');return}
    setActiveWave(WAVEFORM_BARS.length)
    window.clearTimeout(timerRef.current)
    timerRef.current=window.setTimeout(()=>setActiveWave(14),520)
    if(!await previewSound(name))notify('无法播放音效，请检查浏览器音频权限与输出设备后重试。')
  }

  const volumePercent=Math.round(preferences.volume*100)
  const isNotification=(NOTIFICATION_SOUNDS as readonly string[]).includes(selected)

  const renderSamples=(names:readonly SoundName[])=><div className={styles.soundSampleGrid}>
    {names.map(name=><button key={name} type="button" className={styles.soundSampleBtn}
      data-sound-preview={name} data-selected={selected===name||undefined}
      onClick={()=>void preview(name)}>
      <Play size={13} aria-hidden="true"/>
      <span>{SOUND_LABELS[name]}</span>
    </button>)}
  </div>

  return <div className={styles.splitLayout} data-sound-silent>
    <div className={styles.splitLeft}>
      <h2 className={styles.sectionTitle}>界面音效</h2>
      <p className={styles.sectionDesc}>所有调整在此浏览器立即生效。</p>

      <div className={styles.soundSubHead}>
        <Volume2 size={16} aria-hidden="true"/>
        <span>播放设置</span>
      </div>

      <div className={styles.soundFieldRow}>
        <span className={styles.soundFieldLabel}>音效方案</span>
        <div className={styles.soundPackWrap}>
          <Select label="音效方案" value={preferences.pack}
            options={SOUND_PACKS.map(pack=>({value:pack.id,label:pack.label}))}
            onValueChange={pack=>soundPreferences.update({pack})}/>
        </div>
      </div>

      <div className={styles.soundFieldRow}>
        <span className={styles.soundFieldLabel}>音量</span>
        <div className={styles.soundVolumeWrap}>
          <Volume1 size={16} aria-hidden="true"/>
          <div className={styles.soundVolumeSlider}>
            <Slider<number> className={styles.bareSlider} label="音量" showValue={false} min={0} max={100}
              value={volumePercent} format={value=>`${value}%`}
              onValueChange={value=>update({volume:value/100})}/>
          </div>
          <span className={styles.valueBadge} style={{minWidth:56}}>{volumePercent}%</span>
        </div>
      </div>

      <div className={styles.soundToggleList}>
        <div className={styles.soundToggleRow}>
          <span className={styles.symbol} aria-hidden="true"><MousePointerClick size={18}/></span>
          <div className={styles.soundToggleCopy}>
            <strong>交互音效</strong>
            <p>按钮、勾选、开关与页面跳转的轻微反馈。</p>
          </div>
          <Switch aria-label="交互音效" checked={preferences.interactionEnabled}
            onCheckedChange={interactionEnabled=>update({interactionEnabled})}/>
        </div>
        <div className={styles.soundToggleRow}>
          <span className={styles.symbol} data-tone="orange" aria-hidden="true"><BellRing size={18}/></span>
          <div className={styles.soundToggleCopy}>
            <strong>通知与结果音</strong>
            <p>收到普通讨论、需要确认的事项或保存结果后播放。</p>
          </div>
          <Switch aria-label="通知与结果音" checked={preferences.notificationEnabled}
            onCheckedChange={notificationEnabled=>update({notificationEnabled})}/>
        </div>
        <div className={styles.soundToggleRow}>
          <span className={styles.symbol} aria-hidden="true"><AtSign size={18}/></span>
          <div className={styles.soundToggleCopy}>
            <strong>@我的提示音</strong>
            <p>需求讨论中有人点名你时播放，多个窗口只响一次。</p>
          </div>
          <Switch aria-label="@我的提示音" checked={preferences.mentionEnabled} onCheckedChange={mentionEnabled=>update({mentionEnabled})}/>
        </div>
      </div>

      <p className={styles.infoFoot}>
        <Info size={14} aria-hidden="true"/>
        <span>音量为 0 时静音。</span>
      </p>
    </div>

    <aside className={styles.splitRight} aria-label="试听">
      <div className={styles.previewHeader}>
        <h3 className={styles.previewTitle}><Headphones size={16} aria-hidden="true"/>试听</h3>
        <span className={styles.previewMeta}>不会改变开关</span>
      </div>

      <div className={styles.soundPlayer}>
        <button type="button" className={styles.soundPlayBtn}
          aria-label={`试听 ${SOUND_LABELS[selected]}`}
          onClick={()=>void preview(selected)}>
          <Play size={18} fill="currentColor" aria-hidden="true"/>
        </button>
        <div className={styles.soundNowCopy}>
          <strong>{SOUND_LABELS[selected]}</strong>
          <span>{isNotification?'通知与结果音':'交互音'}</span>
        </div>
        <div className={styles.waveform} aria-hidden="true">
          {WAVEFORM_BARS.map((height,index)=>(
            <span key={index} className={styles.waveBar}
              data-active={index<activeWave||undefined}
              style={{height:`${Math.round(height*0.42)}px`}}/>
          ))}
        </div>
      </div>

      <h4 className={styles.soundGroupTitle}>交互音</h4>
      {renderSamples(INTERACTION_SOUNDS)}

      <div className={styles.sectionDivider}/>

      <h4 className={styles.soundGroupTitle}>通知与结果音</h4>
      {renderSamples(NOTIFICATION_SOUNDS)}

      <p className={styles.infoFoot}>
        <Info size={14} aria-hidden="true"/>
        <span>每次只播放一种声音。</span>
      </p>
    </aside>
  </div>
}
