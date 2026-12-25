import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { MotionGlobalConfig } from 'motion/react'
import { applyArcThemeTokens } from '@admin/app/arcTokens'
import { applyAdminRadiusTokens, applyAdminTypographyTokens } from '@admin/app/designTokens'
import { usePrefersReducedMotion } from '@admin/lib/usePrefersReducedMotion'
import type { ProjectRadii } from '../../types'

export type Mode='light'|'dark'|'system'
const scheme=window.matchMedia('(prefers-color-scheme: dark)')
function subscribeScheme(listener:()=>void){
  scheme.addEventListener('change',listener)
  return ()=>scheme.removeEventListener('change',listener)
}
const mode=(value:string|null):Mode=>value==='dark'||value==='system'?value:'light'
const gradient=(value:string|null)=>value!=='0'
function usePreference<T>(key:string,parse:(value:string|null)=>T){
  const [value,set]=useState(()=>{try{return parse(localStorage.getItem(key))}catch{return parse(null)}})
  useEffect(()=>{
    function sync(e:StorageEvent){if(e.key===key||e.key===null)set(parse(e.newValue))}
    window.addEventListener('storage',sync)
    return ()=>window.removeEventListener('storage',sync)
  },[key,parse])
  return [value,(raw:string)=>{
    try{localStorage.setItem(key,raw)}catch{/* Continue with this window's preference. */}
    set(parse(raw))
  }] as const
}

export function useAppearance(themeColor?:string|null,radii?:ProjectRadii){
  const [preference,writeMode]=usePreference('devflow.theme',mode)
  const [accentGradient,writeGradient]=usePreference('devflow.gradient',gradient)
  const systemDark=useSyncExternalStore(subscribeScheme,()=>scheme.matches)
  const dark=preference==='system'?systemDark:preference==='dark'
  const reduced=usePrefersReducedMotion()
  const choice=useRef(0)
  useEffect(()=>{
    function invalidate(e:StorageEvent){if(e.key==='devflow.theme'||e.key===null)choice.current++}
    window.addEventListener('storage',invalidate)
    return ()=>window.removeEventListener('storage',invalidate)
  },[])
  function setMode(next:Mode){
    if(next===preference)return
    const root=document.documentElement
    const order=++choice.current
    if(!document.startViewTransition||reduced||document.hidden||root.hasAttribute('data-theme-reveal')){writeMode(next);return}
    root.dataset.themeReveal=''
    const finish=()=>delete root.dataset.themeReveal
    try{
      // Keyboard changes or another tab may have overtaken the pending snapshot.
      const transition=document.startViewTransition(()=>{
        if(choice.current===order)flushSync(()=>writeMode(next))
      })
      transition.finished.then(finish,finish)
    }catch{finish();writeMode(next)}
  }
  useLayoutEffect(()=>{applyAdminTypographyTokens(document.documentElement)},[])
  useLayoutEffect(()=>{
    MotionGlobalConfig.skipAnimations=reduced
    if(reduced)(document as Document & {activeViewTransition?:ViewTransition}).activeViewTransition?.skipTransition()
  },[reduced])
  useLayoutEffect(()=>{
    const root=document.documentElement
    root.dataset.themeSwitching=''
    root.style.colorScheme=dark?'dark':'light'
    applyArcThemeTokens(root,dark,themeColor)
    root.toggleAttribute('data-accent-gradient',accentGradient)
    const timer=setTimeout(()=>delete root.dataset.themeSwitching,120)
    return ()=>{clearTimeout(timer);delete root.dataset.themeSwitching}
  },[dark,themeColor,accentGradient])
  useLayoutEffect(()=>{applyAdminRadiusTokens(document.documentElement,radii)},[radii])
  return {dark,preference,setMode,setDark:(value:boolean)=>setMode(value?'dark':'light'),
    accentGradient,setAccentGradient:(on:boolean)=>writeGradient(on?'1':'0')}
}
