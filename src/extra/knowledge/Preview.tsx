import {BookOpen, Check, Eye, KeyRound, LockKeyhole} from 'lucide-react'
import {useDevflow, usePageState} from '../../client'
import {knowledgeLabels, knowledgeMatch, knowledgePhases, knowledgeReadable, rankKnowledge, taskKnowledgeLimit, type KnowledgePhase} from '../../knowledge'
import {SearchField, Select} from '../../ui'
import {Empty, Link, Seg, Status} from '../common'
import {agentState} from '../model'
import {Badge, Cases, Source, shortDate, useLibrary} from './shared'

const stages=[{value:'intro',label:'首次接入'},{value:'live',label:'领取任务'},{value:'plan',label:'规划评审'}]
export function Preview({now,requested}:{now:number;requested:string}){
  const {navigate,origin}=useDevflow()
  const {kb,session,active,available}=useLibrary()
  const [,view,initial]=origin?.page==='skills'?origin.id.split(':'):[]
  const target=view==='rule'||view==='edit'?initial:'intro'
  const start=kb.records.find(r=>r.id===target)??session.edits.get(target)??kb.drafts.find(d=>d.id===target)
  const [agent,choose]=usePageState('kb-agent',requested||session.agent||available[0]?.id||'')
  const [phase,switchTo]=usePageState<KnowledgePhase>('kb-phase',start?.phase??(target==='intro'?'intro':'live'))
  const [selection,select]=usePageState<Record<string,string>>('kb-reading',{[phase]:target})
  const [q,search]=usePageState('kb-find','')
  const grant=available.find(g=>g.id===agent)
  const enabled=active.find(g=>g.id===agent)
  const scope=enabled?.knowledge??[]
  // Both the selector and source dialog must be derived from the authorized set on every render, including revocation.
  const readable=kb.records.filter(r=>r.phase===phase&&knowledgeReadable(enabled,r))
  const filtered=q.trim()?readable.filter(r=>knowledgeMatch(r,q)):readable
  const matches=phase==='live'&&q.trim()?rankKnowledge(kb.records,enabled,{item:{title:q}}).slice(0,taskKnowledgeLimit):[]
  const chosen=selection[phase]
  const entry=chosen?filtered.find(r=>r.id===chosen):filtered[0]
  const unpublished=chosen&&target===chosen&&!kb.records.some(r=>r.id===chosen)
  const showOther=()=>select({...selection,[phase]:readable[0].id})
  const intro=phase==='intro',plan=phase==='plan'
  const rows=matches.length?matches:entry?[entry]:[]
  const other=!!chosen&&!entry&&readable.length>0&&!q.trim()&&!intro
  return <div className="kbLayout kbViewing">
    <aside className="panel kbIdentity">
      {available.length>0&&<Select label="选择外部 Agent" options={available.map(a=>({value:a.id,label:a.name}))} placeholder="请选择" value={grant?.id??''}
        onValueChange={id=>{session.agent=id;choose(id);search('')}}/>}
      <div className="row wrap">{grant&&<Status state={agentState(grant,now,!!enabled)}/>}<small>{enabled?'委托人 · '+(enabled.issuedByName||'—'):'无法读取'}</small></div>
      <div className="kbRights"><h4>知识读取范围</h4>{knowledgePhases.map(key=><div key={key}>
        {scope.includes(key)?<Check size={15} className="green"/>:<LockKeyhole size={15} className="muted"/>}{knowledgeLabels[key]}
      </div>)}</div>
      <Link onClick={()=>navigate('agents',grant?.id)}><KeyRound size={15}/>查看授权</Link>
    </aside>
    <article className="panel kbPaper kbReader">
      <div className="kbReadSwitch"><Seg label="预览场景" items={stages} value={phase} onChange={value=>{switchTo(value as KnowledgePhase);search('')}}/><small><Eye size={14}/> 只读预览</small></div>
      {!enabled?<Empty icon={LockKeyhole} title={grant||available.length?'授权不可用':'当前项目暂无 Agent 授权'} detail={grant?'当前执行端无法读取项目知识。':''}/>:
       unpublished?<Empty icon={LockKeyhole} title={intro?'项目介绍还未发布':'这条知识还未发布'} detail="草稿只在编辑区可见。" action="预览其他条目" onClick={other?showOther:undefined}/>:
       !scope.includes(phase)?<Empty icon={LockKeyhole} title={'未开放'+knowledgeLabels[phase]} detail="当前授权下没有可读条目。"/>:
       !readable.length||other?<Empty icon={LockKeyhole} title={chosen?'这条知识未向 Agent 开放':'暂无可读的'+knowledgeLabels[phase]} detail="当前条件下不可读取所选内容。" action="预览其他条目" onClick={other?showOther:undefined}/>:
       intro&&entry?<><h2>{entry.title}</h2><p className="kbText">{entry.body}</p><Cases row={entry}/>
         <div className="kbBottom"><BookOpen size={15}/>项目概览 · v{entry.rev} · {shortDate(entry)}<span className="grow"/><Source row={entry} preview/></div>
       </>:<>
         <div className="kbTaskSelect">
           <div className="search compact"><SearchField label={plan?'搜索规划资料':'搜索任务相关规则'} placeholder={plan?'搜索规划资料':'输入任务标题试读，或搜索规则'} value={q}
             onValueChange={value=>{search(value);select({...selection,[phase]:''})}}/></div>
           {!matches.length&&entry&&<Select key={agent+phase} label={plan?'评审内容':'查看现行规则'} options={filtered.map(r=>({value:r.id,label:r.title}))} value={entry.id} onValueChange={id=>select({...selection,[phase]:id})}/>}
         </div>
         {rows.length?<>
           <div className="kbReadTitle"><h3>{plan?'规划资料':matches.length?'按任务标题匹配':q.trim()?'按关键词查阅':'可查阅的规则'}</h3>
             {plan?<Badge phase="plan"/>:<span className="counter">{rows.length}</span>}</div>
           {matches.length>0&&<small>实际领取时还会参考任务说明和所属需求。</small>}
           {rows.map(row=><section className="kbReadItem" key={row.id}><b>{row.title}</b><p>{row.body}</p><Cases row={row}/>
             <div className="kbEvidence"><Source row={row} preview/><small>v{row.rev}</small></div>
           </section>)}
         </>:<Empty title="没有匹配的知识" detail="试试其他关键词。" onClick={()=>search('')}/>}
       </>}
    </article>
  </div>
}
