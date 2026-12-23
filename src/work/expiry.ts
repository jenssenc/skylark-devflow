import {useEffect, useState} from 'react'

// Refresh once at the nearest visible deadline, including tabs reopened from sleep.
export function useExpiry(deadlines:(string|undefined)[]) {
  const [,setTick]=useState(0)
  const now=Date.now()
  let until=Infinity
  for(const s of deadlines)if(s&&Date.parse(s)>now)until=Math.min(until,Date.parse(s))
  useEffect(()=>{
    if(!Number.isFinite(until))return
    const refresh=()=>setTick(n=>n+1)
    const timer=setTimeout(refresh,Math.min(2_147_483_647,Math.max(1,until-Date.now())))
    document.addEventListener('visibilitychange',refresh)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',refresh)}
  },[until,now])
  return now
}
