import {useEffect, useState} from 'react'

// Refresh once at the nearest visible deadline, including tabs reopened from sleep.
export function useExpiry(deadlines:(string|undefined)[]) {
  const [,setTick]=useState(0)
  const now=Date.now()
  let until=Infinity
  for(const value of deadlines){
    if(!value)continue
    const deadline=Date.parse(value)
    if(deadline>now&&deadline<until)until=deadline
  }
  useEffect(()=>{
    if(!Number.isFinite(until))return
    const refresh=()=>setTick(n=>n+1)
    const timer=setTimeout(refresh,Math.min(2_147_483_647,Math.max(1,until-Date.now())))
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',refresh)}
  },[until,now])
  return now
}
