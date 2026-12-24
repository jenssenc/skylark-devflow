// A tab can outlive a dialog or login. Retain only opaque operation IDs, never
// a payload, credentials, or an instruction to repeat a write after reload.
const prefix=(actor:string,project:string)=>'devflow.receipt.'+actor+'.'+project+'.'
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function rememberReceipt(actor:string|undefined,project:string,id:string,pending:boolean){
  if(!actor||!project||!uuid.test(id))return
  const key=prefix(actor,project)+id
  try{
    if(pending)sessionStorage.setItem(key,'1')
    else sessionStorage.removeItem(key)
  }catch{/* The original dialog still has its operation ID and payload. */}
}
export function pendingReceipts(actor:string,project:string):string[]{
  const key=prefix(actor,project)
  try{return Object.keys(sessionStorage).filter(k=>k.startsWith(key)).map(k=>k.slice(key.length)).filter(id=>uuid.test(id))}
  catch{return []}
}
