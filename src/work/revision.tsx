import {useState} from 'react'
import {Alert} from '../ui'
import {Link} from './controls'
import {useWork} from './context'
import {ref,type Entity} from './model'

// Preserve the originally opened revision across SSE refreshes. Retrying against
// a later revision always requires an explicit comparison and acknowledgement.
export function useRevision<T extends Entity>(initial:T,current:T|undefined,claim=false,allowComments=false) {
  const {refresh,close,notify}=useWork()
  const [base,setBase]=useState(initial)
  const commentsOnly=allowComments && current?.discussionBase!=null && base.revision>=current.discussionBase && base.revision<=current.revision
  const changed=!commentsOnly && current?.revision!==base.revision
  const taken=claim && current && changed && (current.owner!==base.owner||current.state!==base.state||current.stage!==base.stage)
  const fields=['title','desc','owner','version','stage','state','urgent','tag','ends','criteria','build','code','helper','reason','tasks','options','scopeRevision','attachments','baseline','design','dependsOn','needsReview','answer','against','evidence','dueAt','worktree','resources','resourceUntil','resourceRevision','negotiations','expectedTestDate']
  const labels=['标题','说明','负责人','版本','阶段','状态','加急','标签','涉及端','验收条款','构建','提交','协作人','原因','关联任务','备选方案','范围修订','附件','线上基线','设计稿','前置任务','需复验','答复','反对意见','依据','答复期限','工作树别名','工作范围','占用截止','占用修订','协商记录','预计提测日']
  fields.push('prototypeBody','prototypes','prototypeTitle','prototypeRules','prototypeCopy')
  labels.push('原型图与业务说明','交互原型','原型名称','交互规则','界面文案')
  const show=(value:any):string=>Array.isArray(value)?value.map(item=>typeof item==='string'?item:item?.item && typeof item.value==='string'?item.item+' · '+item.value:item.url?item.name+' '+item.url:item.id+' '+item.state).join('、')||'无':typeof value==='boolean'?value?'是':'否':String(value||'无')
  const notice=changed && <div className="work-revision" role="alert">
    <Alert title={taken?'领取冲突':current?'内容或归属已变更':'此项已不可访问'} tone="warning">
      {taken?'当前负责人为 '+(current.owner||'未指派')+'，未覆盖其他成员的操作。':current?'修订 '+base.revision+' → '+current.revision+'，请先核对变化。填写的内容已保留。':'请返回后刷新项目。'}
    </Alert>
    {current && fields.map((key,i)=>show(base[key])!==show(current[key])&&<small key={key}>{labels[i]}　{show(base[key])} → {show(current[key])}</small>)}
    {current&&!taken?<Link onClick={()=>setBase(current)}>已核对，使用修订 {current.revision} 继续</Link>:<Link onClick={()=>void refresh().then(close).catch((e:Error)=>notify(e.message))}>刷新待办</Link>}
  </div>
  return {notice,changed,base,ref:ref(base),taken:taken?current:undefined}
}
export function iso(s:string|undefined){return s ? new Date(s+'+08:00').toISOString():undefined}
