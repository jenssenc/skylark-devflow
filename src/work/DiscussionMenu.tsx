import {useRef} from 'react'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import {ChevronDown} from 'lucide-react'
import styles from '@arc/dropdown-menu/dropdown-menu.module.css'

// A comment may also live inside the evaluation dialog. Hand focus back to
// its trigger before opening the next dialog, never to an unmounted item.
export function DiscussionMenu({items}:{items:{label:string,onSelect:()=>void}[]}){
  const trigger=useRef<HTMLButtonElement>(null)
  const pending=useRef<(()=>void)|null>(null)
  if(!items.length)return null
  return <Dropdown.Root modal={false}>
    <Dropdown.Trigger ref={trigger} type="button" className="discussion-quote">引用讨论<ChevronDown aria-hidden size={13}/></Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content className={styles.menu+' discussion-menu'} align="end" sideOffset={4} collisionPadding={10} loop
      onCloseAutoFocus={event=>{
        const select=pending.current
        pending.current=null
        if(!select||!trigger.current?.isConnected)return
        event.preventDefault()
        trigger.current.focus({preventScroll:true})
        select()
      }}>
      {items.map(item=><Dropdown.Item className={styles.item} key={item.label} onSelect={()=>{pending.current=item.onSelect}}>{item.label}</Dropdown.Item>)}
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>
}
