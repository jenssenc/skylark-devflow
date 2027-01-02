import {Section} from '../work/Section'
import {useEffect,useState} from 'react'
import {useDevflow} from '../client'
import {Alert, Input, Textarea} from '../ui'
import {Choice, Fact, Link} from './common'
import {dateTime, observationGaps, type Proposal, type Release, type ReviewRecord} from './model'

export function ReleaseLink({release}:{release:Release}) {
  const {navigate}=useDevflow()
  return <Link arrow onClick={()=>navigate('versions',release.id)}>{release.version} · {release.build}</Link>
}

export function RecordedReview({review:r,builds}:{review:ReviewRecord;builds:Release[]}) {
  const release=builds.find(b=>b.id===r.release)
  return <section className="ref">
    <b>{r.decision} · {r.assessment || '未记录观测结论'}</b>
    <small>{r.by} · {dateTime(r.time)}{r.nextReview && ' · 下次复盘 '+r.nextReview}</small>
    {r.release && <Fact label="本次发布">{release?<ReleaseLink release={release}/>: '原登记不可用'}</Fact>}
    <p>{r.result}</p>
    {!!r.gaps?.length && <Fact label="缺少依据">{r.gaps.join('、')}</Fact>}
    <Fact label="实测">{r.actual ?? '无数据'}</Fact><Fact label="证据">{r.evidence || '未提供'}</Fact>
    {(r.guardrail || r.guardrailActual!=null || r.guardrailEvidence) && <>
      <Fact label="保护指标">{r.guardrail || '未约定'}</Fact>
      <Fact label="保护指标实测">{r.guardrailActual ?? '无数据'}</Fact>
      <Fact label="保护指标证据">{r.guardrailEvidence || '未提供'}</Fact>
    </>}
    <Fact label="因果证据">{r.causalEvidence || '未提供，不能仅凭观测判断因果'}</Fact>
    {r.limitations && <Fact label="限制">{r.limitations}</Fact>}
    {('baseline' in r || 'target' in r || 'window' in r) && <Section title="复盘时的约定">
      <Fact label="基线">{r.baseline ?? '未约定'}</Fact><Fact label="目标">{r.target ?? '未约定'}</Fact>
      <Fact label="观察期">{r.window || '未约定'}</Fact><Fact label="用户可见">{r.visibleAt?dateTime(r.visibleAt):'未记录'}</Fact>
    </Section>}
  </section>
}

type Draft = Record<string,string>
// Drafts stay with their own build, including the decision and the next review date.
export function ObservationFields({idea,release,onDraft}:{idea:Proposal;release:Release;onDraft?:(dirty:boolean)=>void}) {
  const [drafts,setDrafts]=useState<Record<string,Draft>>({})
  const draft=drafts[release.id] ?? {}
  useEffect(()=>{
    onDraft?.(Object.values(drafts).some(item=>Object.entries(item).some(([key,v])=>!!v&&(key!=='decision'||v!=='继续观察'))))
  },[onDraft,drafts])
  const set=(field:string,value:string)=>setDrafts(all=>({...all,[release.id]:{...all[release.id],[field]:value}}))
  const input=(name:string)=>({name,value:draft[name] ?? '',onChange:(e:{target:{value:string}})=>set(name,e.target.value)})
  const gaps=observationGaps(idea.guardrail,release.visibleAt,draft)
  return <>
    <Input label="实测结果" {...input('actual')} maxLength={1000} placeholder="未测请留空，零值请填 0"/>
    <Input label="复盘证据" {...input('evidence')} placeholder="观测来源、时间段与样本量"/>
    {idea.guardrail && <><Input label="保护指标实测值" {...input('guardrailActual')} maxLength={1000} placeholder={idea.guardrail}/>
      <Input label="保护指标证据" {...input('guardrailEvidence')} placeholder="观测来源、时间段与样本量"/></>}
    <Input label="因果证据" {...input('causalEvidence')} placeholder="如有对照实验，可填结论和报告位置"/>
    <Input label="观测限制" {...input('limitations')} placeholder="样本不足、覆盖范围或同期变化"/>
    {gaps.length>0?<Alert tone="warning" title="证据不足">尚缺{gaps.join('、')}。可记录现状，建议继续观察。</Alert>:
      <small>已填各项观测依据，仍需人工判断目标和保护指标是否满足。</small>}
    <Textarea {...input('result')} label="复盘说明" rows={3} required/>
    <Choice label="后续决定" name="decision" items={['继续观察','保留','调整','回退']} value={draft.decision || '继续观察'} onChange={v=>set('decision',v)}/>
    <Input {...input('nextReview')} type="date" label="下次复盘"/>
    <small>观察结果不能单独证明因果。{draft.decision && draft.decision!=='继续观察'?'提交后将结案。':'继续观察会保留待复盘状态。'}回退仅记录决定，不执行部署。</small>
  </>
}
