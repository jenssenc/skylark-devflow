import {useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {CopyButton} from '@arc/copy-button/copy-button'
import {Button} from './ui'
import {useDevflow} from './client'
import {pendingReceipts,rememberReceipt} from './pendingReceipts'
import {whOperation,canManageHours} from './workHours'

export function OperationNumber({id}:{id:string}){
  return <div className="row wrap receipt-number">
    <small>操作号 <span>{id}</span></small>
    <CopyButton variant="plain" label="复制操作号" value={id}/>
  </div>
}

function Receipt({id}:{id:string}){
  const {user,project,receipt,refresh}=useDevflow()
  const qc=useQueryClient()
  const [checking,setChecking]=useState(false)
  const [message,setMessage]=useState('')
  const [resolved,resolve]=useState(false)
  const [dismissed,dismiss]=useState(false)
  if(dismissed||!user||!project)return null
  const activeUser=user,activeProject=project
  async function lookup(){
    if(checking)return
    setChecking(true)
    try{
      let result:any
      try{
        result=(await receipt(id)).result
      }catch(first:any){
        // WH writes store idempotent receipts in df_work_hour_op rather than df_operation.
        if(whOperation&&(activeUser.workHours?.enabled||canManageHours(activeUser))&&first?.status===404&&first?.code==='NOT_FOUND'){
          result=(await whOperation(activeProject.id,id)).result
          rememberReceipt(activeUser.id,activeProject.id,id,false)
          await qc.invalidateQueries({queryKey:['wh']})
        }else{
          throw first
        }
      }
      resolve(true)
      const label=typeof result?.id==='string'?' · '+result.id:''
      setMessage('已提交'+label)
      try{await refresh()}catch{setMessage('已提交'+label+'，请刷新查看最新内容')}
    }catch(e:any){
      setMessage(e.code==='NOT_FOUND'?'尚未查到回执，请稍后核对。':e instanceof TypeError?'网络中断，请重试。':e.message)
    }finally{setChecking(false)}
  }
  return <section className="work-more">
    <OperationNumber id={id}/>
    <div role="status">{message}</div>
    {!resolved&&<div className="row wrap">
      <Button type="button" size="sm" variant="secondary" loading={checking} onClick={lookup}>核对原操作回执</Button>
      {message&&<Button type="button" size="sm" variant="ghost" disabled={checking} onClick={()=>{
        rememberReceipt(user.id,project.id,id,false);dismiss(true)
      }}>移除本页提醒</Button>}
    </div>}
  </section>
}
export function PendingReceipts({actor,project}:{actor:string,project:string}){
  const [ids]=useState(()=>pendingReceipts(actor,project))
  return ids.length?<><h3>本页待核对的提交</h3>{ids.map(id=><Receipt key={id} id={id}/>)}</>:null
}
