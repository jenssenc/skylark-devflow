// An offline evaluator for an operator-pinned data program. Each invocation
// gets fresh stdin only, with no project paths, platform access or credentials.
import {createHash} from 'node:crypto'
const input=[]
for await(const chunk of process.stdin)input.push(chunk)
const {checks,files}=JSON.parse(Buffer.concat(input).toString('utf8'))
const hash=s=>createHash('sha256').update(s).digest('hex')
const byName=new Map(files.map(f=>[f.file,f]))
function evaluate({file,test,value}){
  const source=byName.get(file)
  if(!source||hash(source.text)!==source.sha256)throw Error()
  const {text,sha256}=source
  switch(test){
    case 'nonempty':return !!text.trim()
    case 'json':try{JSON.parse(text);return true}catch{return false}
    case 'lf':return !text.includes('\r')
    case 'final-newline':return text.endsWith('\n')
    case 'trim-lines':return !/[\t ]$/m.test(text)
    case 'sha256':return sha256===value
    case 'contains':return text.includes(value)
    case 'excludes':return !text.includes(value)
    default:throw Error()
  }
}
process.stdout.write(JSON.stringify(checks.map(evaluate))+'\n')
