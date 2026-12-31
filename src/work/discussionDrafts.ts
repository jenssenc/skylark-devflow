import type {DiscussionDraft} from './discussionThread'

// One instance per mounted account/project workspace. The bell and the
// reading pane can edit the same thread without invalidating the workspace.
export function discussionDrafts(){
  const rows=new Map<string,DiscussionDraft>()
  const listeners=new Set<()=>void>()
  const empty:DiscussionDraft={text:'',mentions:[]}
  const get=(id:string)=>rows.get(id)??empty
  function subscribe(listener:()=>void){
    listeners.add(listener)
    return ()=>{listeners.delete(listener)}
  }
  function edit(id:string,change:(current:DiscussionDraft)=>DiscussionDraft|undefined){
    const next=change(get(id))
    if(next===rows.get(id))return
    if(next&&(next.text||next.post||next.replyTo))rows.set(id,next)
    else rows.delete(id)
    for(const listener of listeners)listener()
  }
  const dirty=()=>Array.from(rows.values()).some(d=>!!d.text.trim())
  return {get,subscribe,edit,dirty}
}
