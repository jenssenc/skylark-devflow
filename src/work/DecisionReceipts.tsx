import {useState} from 'react'
import {Btn,Fact} from './controls'
import {useWork} from './context'
import {ref,stamp,type Entity} from './model'

type Person={actorId:string,name:string,kind:string,time:string,revision:number}

export function pendingReceipt(d:Entity,actorId:string){
  return d.state==='已解决'&&!d.supersededBy&&d.notices?.some((n:Person)=>n.actorId===actorId&&n.revision===d.revision)&&
    !d.receipts?.some((r:Person)=>r.actorId===actorId&&r.revision===d.revision)
}

export function DecisionReceipts({decision}:{decision:Entity}){
  const {data,act,user,notify}=useWork()
  const [busy,setBusy]=useState(false)
  const latest=data.decisions.find(item=>item.id===decision.id)
  const d=latest&&latest.revision>=decision.revision?latest:decision
  const receipts:Person[]=d.receipts??[]
  const notices:Person[]=d.notices??[]
  const people=new Map([...notices,...receipts].map(person=>[person.actorId,person]))
  const affected=new Set([d.req,...(d.ready??[]),...(d.blocked??[])])
  async function confirm(){
    if(busy)return
    setBusy(true)
    try{await act('decision.ack',ref(d));notify('已确认收到决定')}
    catch(e:any){notify(e.message)}finally{setBusy(false)}
  }
  return <>
    {decision.revision!==d.revision&&<small>此结论已更新，请重新打开查看最新决定。</small>}
    <Fact label="通知与回执">
      {!people.size&&<small>暂无收件记录</small>}
      {Array.from(people.values(),person=>{
        const receipt=receipts.find(r=>r.actorId===person.actorId)
        const run=person.kind==='agent'&&data.runs.findLast(r=>r.agentId===person.actorId&&affected.has(r.workId)&&
          r.milestones?.some((m:any)=>m.time>=d.resolvedAt&&m.progress))
        return <p key={person.actorId}>{person.name} · {receipt?'已确认收到 '+stamp(receipt.time,true):'已写入通知，待确认'}
          {person.kind==='agent'&&<small>{run?' · '+run.workId+' 进展 · '+run.milestones.at(-1).progress:' · 暂无答复后的进展回报'}</small>}
        </p>
      })}
      {decision.revision===d.revision&&pendingReceipt(d,user.id)&&<Btn size="sm" loading={busy} onClick={()=>void confirm()}>确认收到决定</Btn>}
    </Fact>
    <small>可继续与仍受阻按答复时的依赖计算。确认收到后，执行进展由责任人另行回报。</small>
  </>
}
