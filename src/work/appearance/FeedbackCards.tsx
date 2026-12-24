import {useState,useSyncExternalStore} from 'react'
import {AnimatePresence,motion} from 'motion/react'
import {Check,Play,Volume2} from 'lucide-react'
import {Switch} from '@arc/switch/switch'
import {Slider} from '@arc/slider/slider'
import {usePrefersReducedMotion} from '@admin/lib/usePrefersReducedMotion'
import {getMotionPreference,setMotionPreference,subscribeMotionPreference,type MotionPreference} from '@admin/app/motionPreferences'
import {Segmented,Select} from '../../ui'
import {useDevflow} from '../../client'
import {Btn} from '../controls'
import {INTERACTION_SOUNDS,NOTIFICATION_SOUNDS,SOUND_LABELS,SOUND_PACKS,type SoundName} from './soundPacks'
import {soundPreferences} from './soundPreferences'
import {previewSound,unlockSoundFromGesture} from './soundService'
import styles from './PreferencePreview.module.css'

export function MotionSettingCard(){
  const preference=useSyncExternalStore(subscribeMotionPreference,getMotionPreference)
  const reduced=usePrefersReducedMotion()
  const [preview,setPreview]=useState(false)
  return <section className="df-pref-card"><h2>界面动效</h2><div>
    <Segmented label="动效偏好" className="segments" value={preference} onValueChange={v=>setMotionPreference(v as MotionPreference)}
      options={[{value:'system',label:'跟随系统'},{value:'full',label:'完整动效'},{value:'reduced',label:'减少动效'}]}/>
    <p className="df-pref-note">仅保存在当前浏览器，立即生效。</p>
    <div className={styles.motionDemo}>
      <p>预览当前动效偏好</p>
      <Btn aria-expanded={preview} onClick={()=>setPreview(value=>!value)}>{preview?'收起预览':'播放预览'}</Btn>
      <AnimatePresence initial={false}>{preview&&<motion.div className={styles.sampleRow} initial={reduced?false:{opacity:0,y:8}}
        animate={{opacity:1,y:0}} exit={{opacity:0,y:reduced?0:4}} transition={{duration:reduced?0:.2}}><Check size={16}/>界面反馈预览</motion.div>}</AnimatePresence>
    </div>
  </div></section>
}
export function SoundSettingCard(){
  const {notify}=useDevflow()
  const preferences=useSyncExternalStore(soundPreferences.subscribe,soundPreferences.getSnapshot)
  // A change from silent to audible can be the only gesture before a notification.
  function update(patch:Parameters<typeof soundPreferences.update>[0]){
    soundPreferences.update(patch)
    unlockSoundFromGesture()
  }
  async function preview(name:SoundName){
    if(preferences.volume===0){notify('当前音量为 0，请先调高音量再试听。');return}
    if(!await previewSound(name))notify('无法播放音效，请检查浏览器音频权限与输出设备后重试。')
  }
  const samples=(names:readonly SoundName[])=><div className={styles.samples}>{names.map(name=><Btn key={name} size="sm" icon={Play}
    data-sound-preview={name} onClick={()=>void preview(name)}>{SOUND_LABELS[name]}</Btn>)}</div>
  return <section className="df-pref-card" data-sound-silent><h2><Volume2 size={17}/>界面音效</h2><div className="df-sound">
    <Select label="音效方案" className="df-sound-pack" value={preferences.pack} options={SOUND_PACKS.map(pack=>({value:pack.id,label:pack.label}))}
      onValueChange={pack=>soundPreferences.update({pack})}/>
    <div className={styles.soundRows}><div>
      <div><strong>交互音效</strong><p>按钮、勾选、开关与页面跳转的轻微反馈。</p></div>
      <Switch aria-label="交互音效" checked={preferences.interactionEnabled} onCheckedChange={interactionEnabled=>update({interactionEnabled})}/>
    </div><div>
      <div><strong>通知与结果音</strong><p>收到新讨论、需要确认的事项，或保存成功、失败时提醒。</p></div>
      <Switch aria-label="通知与结果音" checked={preferences.notificationEnabled} onCheckedChange={notificationEnabled=>update({notificationEnabled})}/>
    </div></div>
    <div className="df-volume"><Slider<number> className="arc-slider-field" label="音量" min={0} max={100} value={Math.round(preferences.volume*100)}
      format={value=>value+'%'} onValueChange={value=>update({volume:value/100})}/></div>
    <div className="df-samples">交互音试听{samples(INTERACTION_SOUNDS)}通知音试听{samples(NOTIFICATION_SOUNDS)}</div>
    <p className="df-pref-note">设置仅保存在当前浏览器，无需点击保存。试听不改变开关。音量为 0 时静音。</p>
  </div></section>
}
