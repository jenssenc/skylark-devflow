import {useRef, useState} from 'react'
import {LockKeyhole, Plus, Trash2} from 'lucide-react'
import {useDevflow} from '../../client'
import {knowledgeFields, knowledgeReadable, lessonReview, type KnowledgeContent} from '../../knowledge'
import {Alert, Checkbox, Input, Select, Textarea} from '../../ui'
import {Btn, command, Empty, errorText, Link, Modal, Pill, Seg} from '../common'
import {Badge, Head, useLibrary, visibility, type WorkingCopy} from './shared'

const columns=(r:KnowledgeContent):Record<string,string>=>({
  标题:r.title,业务主题:r.topic,...(r.phase==='intro'?{}:{业务状态:r.phase==='plan'?'仅规划':'现行'}),正文:r.body,
  ...Object.fromEntries(r.checks.map(([a,b],i)=>['情形 '+(i+1),a+' · '+b])),
  来源文档:r.doc,对应章节:r.section,章节摘要:r.excerpt,'Agent 读取':visibility(r),
})
function diff(before:KnowledgeContent|undefined,after:KnowledgeContent){
  const old=before?columns(before):{}, next=columns(after)
  return Array.from(new Set([...Object.keys(old),...Object.keys(next)]))
    .filter(key=>(old[key]??'')!==(next[key]??''))
    .map(key=>({label:key,old:old[key],next:next[key]}))
}
function Changes({changes,compare=false}:{changes:ReturnType<typeof diff>;compare?:boolean}){
  return changes.map(({label,old,next})=><div key={label} className="kbDiff"><h4>{label}</h4>
    {old&&<div><small>{compare?'最新':'当前'}</small><p>{old}</p></div>}
    <div><small>{compare?'编辑中':'发布后'}</small><p>{next||'移除此项'}</p></div>
  </div>)
}
function Impact({before,after}:{before?:KnowledgeContent;after:KnowledgeContent}){
  const {active}=useLibrary()
  const readers=active.filter(a=>knowledgeReadable(a,after)).map(a=>a.name)
  const lost=before?active.filter(a=>knowledgeReadable(a,before)&&!knowledgeReadable(a,after)).map(a=>a.name):[]
  const scene={intro:'首次接入',live:'领取相关任务',plan:'规划评审'}[after.phase]
  return <small className="kbImpact" aria-live="polite">
    {lost.length>0&&lost.join('、')+'将无法再读取此条。'}
    {!after.allow?'仅项目成员可读。':readers.length?readers.join('、')+'可在'+scene+'时读取新版。':'当前没有 Agent 获得此范围的授权。'}
    {after.phase==='plan'&&'仅供规划评审，不随开发任务提供。'}
  </small>
}
function clean(r:KnowledgeContent):KnowledgeContent{
  return {...knowledgeFields(r),title:r.title.trim(),topic:r.topic.trim(),body:r.body.trim(),doc:r.doc.trim(),section:r.section.trim(),excerpt:r.excerpt.trim(),
    checks:r.checks.map(([a,b])=>[a.trim(),b.trim()])}
}
function validate(r:KnowledgeContent,draft:boolean){
  if(draft)return !r.title&&!r.body?'请先输入标题或正文。':''
  if(!r.title||!r.body)return '请填写标题和正文。'
  if(r.phase!=='intro'&&!r.topic)return '请填写业务主题。'
  if(r.checks.some(([a,b])=>!a||!b))return '请补全每种情形和对应处理方式。'
  if(r.allow&&(!r.doc||!r.section))return '向 Agent 开放前，请补充来源和章节。'
  return ''
}

export function Editor({id,restore}:{id:string;restore?:number}){
  const {kb,topics,go,session}=useLibrary()
  const {act,notify,navigate,back,project,origin}=useDevflow()
  const current=kb.records.find(r=>r.id===id)
  const draft=kb.drafts.find(d=>d.id===id)
  const old=restore&&current?kb.history[id]?.find(r=>r.rev===restore):undefined
  const intro=id==='intro'
  const cache=restore?id+':'+restore:id
  const latest=()=>{
    const row=old&&current?{...old,allow:current.allow,phase:current.phase,rev:current.rev}:draft??current
    const empty:KnowledgeContent={title:intro?project!.name:'',topic:'',phase:intro?'intro':'live',body:'',doc:'',section:'',excerpt:'',checks:[],allow:false}
    return {id,rev:row?.rev??0,draftRev:draft?.draftRev??0,...(row?knowledgeFields(row):empty)}
  }
  const [form,update]=useState<WorkingCopy>(()=>session.edits.get(cache)??latest())
  const [newTopic,createTopic]=useState(()=>!topics.some(t=>t.title===form.topic&&t.phase===form.phase)&&!!form.topic)
  const [feedback,report]=useState('')
  const [replay,setReplay]=useState('')
  const lesson=(draft??current)?.lesson
  const [modal,show]=useState<'review'|'discard'|'conflict'|null>(null)
  const [busy,setBusy]=useState(false)
  const submit=useRef<HTMLFormElement>(null)
  const close=()=>show(null)
  const home=current&&!intro?'rule:'+id:'home'
  const exit=()=>{session.edits.delete(cache);if(!origin?.id.startsWith('kb:')||!back())go(home)}
  if(!kb.manage||!intro&&!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)||restore!==undefined&&!old)return <section className="panel"><Empty icon={LockKeyhole} title={!kb.manage?'当前角色只能阅读项目知识':'该版本不可用'} action="返回概览" detail="" onClick={()=>go('home')}/></section>
  const changedDraft=form.draftRev!==(draft?.draftRev??0)
  const stale=changedDraft||form.rev!==(current?.rev??0)
  const ready=clean(form)
  const {evidenceChanged,needsReplay}=lessonReview(current,lesson,ready)
  const changes=diff(current,ready)
  if(evidenceChanged&&lesson&&current?.lesson)changes.push({label:'原问题依据',old:current.lesson.sources.join('、'),next:lesson.sources.join('、')})
  const concurrent=changedDraft&&draft?draft:undefined
  const further=current&&form.rev!==current.rev?current:concurrent??current
  const payload={id,rev:form.rev,draftRev:form.draftRev,content:ready}
  const patch=(fields:Partial<WorkingCopy>)=>{
    const value={...form,...fields}
    update(value);session.edits.set(cache,value);report('')
  }
  function confirm(){
    const message=validate(ready,false)
    if(message||!changes.length){report(message||'内容与当前版本相同。');return}
    show('review')
  }
  async function save(){
    const message=validate(ready,true)
    if(message)return report(message)
    if(busy||stale)return
    setBusy(true)
    try{
      await act('knowledge.draft',payload)
      session.edits.delete(id);session.edits.delete(cache)
      notify('草稿已保存')
      if(submit.current)exit()
    }catch(e){report(errorText(e))}finally{setBusy(false)}
  }
  function publish(result:{rev:number}){
    session.edits.delete(cache);session.edits.delete(id)
    notify('已发布 v'+result.rev)
    if(origin?.id==='kb:'+(intro?'home':'rule:'+id)&&!origin.values.get('kb-query')&&back())return
    navigate('skills','kb:'+(intro?'home':'rule:'+id),'replace')
  }
  const list=topics.filter(t=>t.phase===form.phase)
  const controls=<>
    {stale&&<Alert title={changedDraft?'草稿已在其他窗口更新':'已有更新的发布版本'} tone="warning">当前输入已保留。<Link onClick={()=>show('conflict')}>对照最新版</Link></Alert>}
    {feedback&&<div role="alert" className="red">{feedback}</div>}
  </>
  return <>
    <form ref={submit} className="panel kbPaper kbEditor" onSubmit={e=>{e.preventDefault();if(!stale&&!busy)confirm()}}>
      <Head title={intro?'编辑项目概览':current?'编辑规则':'新增知识'} action={form.phase==='plan'?<Badge phase="plan"/>:<Pill>草稿</Pill>}
        meta={current&&<small>{current.topic||'项目概览'} · 当前版本 v{current.rev}{old?' · 已载入 v'+old.rev+' 正文':''}</small>}/>
      <fieldset disabled={busy} className="ex-fieldset fields">
        {!intro&&<div className="kbTopicFields">
          <div><span>业务状态</span><Seg label="业务状态" items={[{label:'现行',value:'live'},{label:'仅规划',value:'plan'}]} value={form.phase}
            onChange={value=>{const phase=value==='plan'?'plan':'live';createTopic(!!form.topic&&!topics.some(t=>t.phase===phase&&t.title===form.topic));patch({phase,allow:false})}}/></div>
          {newTopic||!list.length?<div>
            <Input label="业务主题" maxLength={40} value={form.topic} placeholder="输入主题名称" onChange={e=>patch({topic:e.target.value})}/>
            {list.length>0&&<Link onClick={()=>{createTopic(false);patch({topic:list[0].title})}}>选择已有主题</Link>}
          </div>:<Select label="业务主题" value={form.topic?'topic:'+form.topic:''} placeholder="选择或新建主题"
            options={[...list.map(t=>({value:'topic:'+t.title,label:t.title})),{value:'new',label:'新建主题'}]}
            onValueChange={value=>{createTopic(value==='new');patch({topic:value.slice(6)})}}/>}
        </div>}
        <Input label="标题" value={form.title} maxLength={160} onChange={e=>patch({title:e.target.value})} placeholder={intro?project!.name:'用一句话说明这条规则'}/>
        <Textarea label={intro?'项目介绍':'规则正文'} rows={intro?6:4} value={form.body} maxLength={12000} onChange={e=>patch({body:e.target.value})} placeholder="写明适用条件和预期行为"/>
        {(!intro||form.checks.length>0)&&<div>
          {form.checks.map(([when,then],index)=><div key={index} className="kbPair kbCondition">
            <Input label={'情形'+(index+1)} placeholder="情形" maxLength={600} value={when} onChange={e=>patch({checks:form.checks.map((row,i)=>i===index?[e.target.value,then]:row)})}/>
            <Input label={'处理方式'+(index+1)} placeholder="处理方式" maxLength={600} value={then} onChange={e=>patch({checks:form.checks.map((row,i)=>i===index?[when,e.target.value]:row)})}/>
            <Btn icon={Trash2} size="sm" className="iconbtn" aria-label={'删除情形'+(index+1)} onClick={()=>patch({checks:form.checks.filter((_,i)=>i!==index)})}/>
          </div>)}
          {form.checks.length<30&&<Link onClick={()=>patch({checks:[...form.checks,['','']]})}><Plus size={15}/>添加情形与处理方式</Link>}
        </div>}
        <div className="kbPair">
          <Input label="来源文档" value={form.doc} maxLength={200} placeholder={form.allow?'开放给 Agent 时必填':'可选'} onChange={e=>patch({doc:e.target.value})}/>
          <Input label="对应章节" value={form.section} maxLength={300} placeholder={form.allow?'开放给 Agent 时必填':'可选'} onChange={e=>patch({section:e.target.value})}/>
        </div>
        <Textarea label="章节摘要" value={form.excerpt} rows={2} maxLength={4000} placeholder="可选，摘录与本条相关的依据" onChange={e=>patch({excerpt:e.target.value})}/>
        <Checkbox label={form.phase==='plan'?'允许有规划权限的 Agent 在规划评审时查阅':intro?'允许有项目介绍权限的 Agent 在首次接入时查阅':'允许有业务知识权限的 Agent 查阅'} checked={form.allow} onCheckedChange={v=>patch({allow:v===true})}/>
        {form.phase==='plan'&&<small>仅用于规划评审，不随日常开发任务提供。</small>}
        {draft&&!old&&!changedDraft&&<Link onClick={()=>show('discard')}>放弃草稿</Link>}
      </fieldset>
      <div className="footer kbActions">{controls}<div className="row wrap">
        <Btn disabled={busy} onClick={exit}>取消</Btn><span className="grow"/>
        <Btn disabled={stale} loading={busy} onClick={save}>保存草稿</Btn>
        <Btn type="submit" disabled={stale||busy} variant="primary">预览发布</Btn>
      </div></div>
    </form>
    {modal==='review'&&<Modal title="发布前核对" close={close} submit="确认发布" cancel="返回编辑" disabled={stale||!!needsReplay&&!replay.trim()}
      onSubmit={()=>command('knowledge.publish',{...payload,...(needsReplay&&{replay})},publish)}>
      <div className="kbModal fields"><div className="row wrap"><b>{ready.title}</b><Badge phase={form.phase}/></div>
        <div className="kbReadTitle"><span>{form.rev?'v'+form.rev+' 更新至 v'+(form.rev+1):'首次发布 · v1'}</span>{!!form.rev&&<small>共 {changes.length} 处修改</small>}</div>
        <Changes changes={changes}/><Impact before={current} after={ready}/>
        {lesson&&<div><b>原需求 {lesson.req} · {lesson.count} 次</b>
          {evidenceChanged&&current?.lesson?<p>请按最新依据回放原问题。规则仍适用时，可保留原文。</p>:<p>{lesson.sources.join('、')}</p>}</div>}
        {needsReplay&&<Textarea label="原问题回放依据" placeholder="填写复验版本、结果和记录位置" required rows={3} maxLength={1000} value={replay} onChange={e=>setReplay(e.target.value)}/>}
        {stale&&<Alert title="知识已更新" tone="warning">请返回编辑区核对最新版本。</Alert>}
      </div>
    </Modal>}
    {modal==='discard'&&<Modal title="放弃草稿" submit="确认放弃" danger close={close} disabled={changedDraft}
      onSubmit={()=>command('knowledge.discard',{id,rev:form.rev,draftRev:form.draftRev},()=>{notify('已放弃草稿');exit()})}>
      <p>清除本人保存的草稿及当前输入，已发布版本保持不变。</p>
    </Modal>}
    {modal==='conflict'&&<Modal title="对照最新版" close={close} submit="保留输入继续编辑" cancel="返回编辑" extra={<Link onClick={()=>{
      session.edits.delete(cache);update(latest());close()
    }}>放弃输入并重新载入</Link>} onSubmit={()=>{
      patch({rev:current?.rev??0,draftRev:draft?.draftRev??0,...(further?{allow:further.allow,phase:further.phase}:{allow:false})});close()
    }}>
      <div className="kbModal fields"><small>逐项核对后可保留当前输入，并沿用最新的业务状态和读取范围。</small>
        {further&&<b>{further===current?'已发布 v'+current.rev:'最新草稿'}</b>}
        <Changes changes={diff(further,form)} compare/>
        {concurrent&&concurrent!==further&&<><b>最新草稿</b><Changes changes={diff(concurrent,form)} compare/></>}
      </div>
    </Modal>}
  </>
}
