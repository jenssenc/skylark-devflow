import {useId,type ReactNode} from 'react'
import './section.css'

// These shortcuts only move focus. They leave the entire form mounted and
// don't change the route (the application uses the URL hash for navigation).
export function SectionLinks({items}:{items:[string,string][]}) {
  return <nav className="df-section-links" aria-label="快速定位">
    <small aria-hidden="true">跳至</small>
    {items.map(([id,label])=><button type="button" key={id} className="link" aria-controls={id} onClick={()=>{
      const section=document.getElementById(id)
      section?.focus({preventScroll:true})
      section?.scrollIntoView({block:'start'})
    }}>{label}</button>)}
  </nav>
}

// A heading names the group. Fields, actions and history stay in reading and tab order.
export function Section({title,hint,children,className='',id}:{
  title:ReactNode;hint?:ReactNode;children:ReactNode;className?:string;id?:string
}) {
  const heading=useId()
  return <section className={'df-section '+className} role="group" aria-labelledby={heading} id={id} tabIndex={id?-1:undefined}>
    <div className="df-section-head">
      <h3 id={heading}>{title}</h3>
      {hint&&<small>{hint}</small>}
    </div>
    {children}
  </section>
}
