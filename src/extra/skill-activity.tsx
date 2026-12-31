import { useState } from 'react'
import { Alert, Input, Textarea } from '../ui'
import {regressions} from '../work/reuse'
import { useDevflow } from '../client'
import { Btn, Choice, command, Fact, Link, Modal, Reference, Tick, type Dismiss } from './common'
import { costFields, ref, terms, unique, type Install, type Skill } from './model'

export function Usage({skill,installation:i,close}:Dismiss & {skill:Skill;installation:Install}) {
  const {data,user,notify}=useDevflow()
  const tasks=data.requirements.flatMap(r=>r.tasks ?? []).filter(t=>t.owner===user!.name && ['进行中','待返工'].includes(t.state))
  return <Modal title="登记使用" submit={tasks.length?'确认登记':''} close={close} revision={i.revision} current={data.installs.find(x=>x.id===i.id)?.revision} onReload={close}
    onSubmit={f=>command('skill.use',{...ref(i),task:f.task,...costFields(f.cost,f.unit),permission:f.permission || undefined},()=>{
      notify('已登记本轮使用');close()
    })}>
    <Reference id={skill.version} title={skill.name}/>
    {tasks.length?<><Choice label="本人的任务" name="task" items={tasks.map(t=>({value:t.id,label:t.id+' · '+t.title}))}/>
      {!!i.permissions?.length && <Choice label="使用能力" name="permission" items={i.permissions} empty="不指定"/>}
      <div className="pair"><Input type="number" step="any" min={0} name="cost" label="成本" placeholder="未知请留空"/><Input name="unit" label="成本单位" maxLength={32} placeholder="填成本时必填，如 元、次"/></div>
      <small>按任务交付轮次去重，保留本次使用的版本。Skill 成本独立统计，不计入 Agent 单轮费用上限。</small></>:<p>暂无本人负责的进行中或待返工任务。</p>}
  </Modal>
}
export function Stats({skill,close}:Dismiss & {skill:Skill}) {
  const {act,project,navigate,data}=useDevflow()
  const versions=data.installs.filter(i=>i.skill===skill.id).map(i=>i.version)
  const [values,set]=useState<{
    uses:number; verified:number; pendingReview:number; pendingResult:number
    firstPass:number; firstPassBase:number; firstPassRate:number|null
    reworked:number; reworkBase:number; reworkRate:number|null
    costs:Record<string,number>; unknownCost:number; tasks:string[]
  }>()
  const rate=(value:number|null,count:number,base:number)=>value==null?'未知 · 暂无有效样本':
    value.toLocaleString('zh-CN',{style:'percent',maximumFractionDigits:1})+' · '+count+' / '+base
  return <Modal title="使用统计" submit="查询统计" cancel="返回" close={close} onSubmit={async f=>set(await act('skill.stats',{id:skill.id,version:f.version}))}>
    <Fact label="项目">{project!.name}</Fact>
    <Choice name="version" label="统计版本" items={unique([skill.version,...versions,...(skill.history?.map(h=>h.version) || [])])} onChange={()=>set(undefined)}/>
    {values && <><Fact label="登记使用">{values.uses} 次 · 已验证 {values.verified} 轮</Fact>
      <Fact label="首次通过率">{rate(values.firstPassRate,values.firstPass,values.firstPassBase)}</Fact>
      <Fact label="返工率">{rate(values.reworkRate,values.reworked,values.reworkBase)}</Fact>
      <Fact label="未计入比率">待复核 {values.pendingReview} 轮 · 暂无结果 {values.pendingResult} 轮</Fact>
      <small>仅统计开发任务显式登记的使用，阅读或自动附带不自动计次。首次通过率只看有结果的首轮，返工率统计所有有结果的使用轮次，验证失败或产品退回均计返工，同轮交接合并计一轮结果、成本按实记累加。</small>
      <Fact label="已知成本">{Object.entries(values.costs).map(([u,n])=>String(n)+' '+u).join('、') || '无记录'} · {values.unknownCost} 次未知</Fact>
      <Fact label="覆盖任务"><div className="row wrap">{values.tasks.length?values.tasks.map((task:string)=><Link arrow key={task} onClick={()=>navigate('detail',task)}>{task}</Link>):'尚无'}</div></Fact></>}
  </Modal>
}

type Improvement = Dismiss & {skill:Skill & {builtin?:boolean};suggestion:any;mode:'suggest'|'replay'|'decision';revision:number;current:number;onReload:()=>void}
export function Improve({skill:s,suggestion:a,mode,...base}:Improvement) {
  const {data,notify}=useDevflow()
  const decision=mode==='decision'
  const suggest=mode==='suggest'
  const approve=decision && a.state==='待审批' && a.base===s.version
  const editableSteps=!s.builtin && s.scope==='项目'
  const title=suggest?'提出改进':decision?'审批建议':'新旧版本回放'
  const submit=suggest?'提交建议':decision?(approve?'批准并发布':'退回建议'):'记录回放'
  const cases=a?.replays?.at(-1)?.cases || []
  const used=new Set(data.installs.filter(i=>i.skill===s.id&&i.version===s.version).flatMap(i=>(i.uses??[]).map((u:{task:string})=>u.task)))
  const repeated=suggest?data.bugs.filter(b=>used.has(b.task)&&b.rounds?.filter((r:{pass?:boolean})=>r.pass===false).length>=2).slice(0,5):[]
  const selected=new Set(repeated.map(b=>b.id))
  return <Modal title={title} submit={submit} {...base} danger={decision && !approve} extra={approve && <Btn variant="danger" type="submit" value="reject">退回建议</Btn>}
    onSubmit={(f,intent,form)=>{
      const action=decision?(approve && !intent?'approve':'reject'):mode
      const lines=suggest && editableSteps ? (f.instructions??'').split(/\r?\n/).map(line=>line.trim()).filter(Boolean) : undefined
      const stepPatch=lines && (lines.length || s.instructions?.length) ? {instructions:lines} : {}
      const payload=suggest?{bugs:form.getAll('bugs'),reason:f.reason,version:f.version,desc:f.desc,permissions:terms(f.permissions),...stepPatch}:decision?{suggestion:a.id,reason:f.reason}:
        {suggestion:a.id,cases:a.bugs.map((bug:string,i:number)=>{
          if (!f['before'+i] || !f['after'+i]) throw new Error('请填写 '+bug+' 两个版本的实际结论')
          return {bug,before:f['before'+i]==='通过',after:f['after'+i]==='通过',evidence:f['evidence'+i]}
        })}
      return command('skill.'+action,{...ref(s),...payload},()=>{notify('已记录'+title);base.close()})
    }}>
    <Reference id={s.version} title={s.name}/>
    {suggest?<><Input label="候选版本号" name="version" required/><Textarea label="候选说明" name="desc" defaultValue={s.desc} required/>
      {editableSteps && <Textarea label="候选操作步骤" name="instructions" rows={4} required={Boolean(s.workRole || s.triggers?.length)} defaultValue={s.instructions?.join('\n')} placeholder="每行一步，最多 16 步，共 6000 字。留空则不提供可执行步骤"/>}
      <Textarea label="候选授权项" name="permissions" defaultValue={s.permissions?.join('、')} rows={2}/>
      {repeated.length>0&&<small>这些缺陷关联使用过当前版本的任务，且复测至少两次未通过。已预选供复盘。</small>}
      <Textarea label="改进依据" name="reason" defaultValue={repeated.length?repeated.map(b=>b.id+' '+b.title+' · '+b.rounds.filter((r:{pass?:boolean})=>r.pass===false).length+' 次复测未通过').join('\n'):''} required rows={3}/>
      <b>关联需回放的缺陷</b>{data.bugs.length?<div className="fields ex-cases">{data.bugs.map(b=><Tick name="bugs" key={b.id} value={b.id} initial={selected.has(b.id)} label={b.id+' · '+b.title}/>)}</div>:<small>请先登记需要改进的缺陷。</small>}</>:<>
      <Fact label="候选版本">{a.base} → {a.candidate.version}</Fact><Fact label="候选说明">{a.candidate.desc}</Fact>
      {a.candidate.instructions && <Fact label="候选步骤">{a.candidate.instructions.length
        ? <ol className="ex-skill-steps">{a.candidate.instructions.map((step:string,i:number)=><li key={i}>{step}</li>)}</ol>
        : '清空操作步骤'}</Fact>}
      <Fact label="原授权">{s.permissions?.join('、') || '无'}</Fact><Fact label="候选授权">{a.candidate.permissions.join('、') || '无'}</Fact><Fact label="改进依据">{a.reason}</Fact>
      {decision?<>{cases.map((c:any)=><Fact label={c.bug} key={c.bug}>{c.before?'通过':'失败'} → {c.after?'通过':'失败'} · {c.evidence}</Fact>)}
        <Alert title={approve?'批准后将发布新版本':'当前仅可退回'} tone="warning">{approve
          ? '原安装授权将失效。成员和执行端必须重新确认新版权限。'
          : a.base!==s.version
            ? '当前基线已变更为 '+s.version+'，原建议基于 '+a.base+'，仅可退回后按最新版重新提交。'
            : '需在当前基线上完成全部关联缺陷的新旧版本回放后方可批准。'}</Alert>
        <Textarea label="审批依据" name="reason" rows={3} required/></>:<><small>记录实际回放结论，平台不会执行案例。</small>
        {a.bugs.map((id:string,i:number)=>{const bug=data.bugs.find(b=>b.id===id),verified=regressions(bug?.rounds??[]).at(-1)
          return <div key={id} className="fields ref"><b>{id} · {bug?.title}</b>
          {bug&&<small>原复现 · {bug.desc}<br/>预期 · {bug.expect}</small>}
          {verified&&<small>历史复测 · 第 {verified.round} 轮 · {verified.build||verified.code||'构建未标注'} · {verified.verdict}</small>}
          <div className="pair">
          <Choice name={'before'+i} label="原版本" items={['通过','失败']} empty="请选择"/><Choice name={'after'+i} label="候选版本" items={['通过','失败']} empty="请选择"/>
        </div><Input label="回放证据" name={'evidence'+i} required/></div>})}</>}
    </>}
  </Modal>
}
