import {z} from 'zod'
import type {BodyMarks,BodyNotice} from '../../src/types.ts'
import {uid,type Context} from '../core.ts'
import {authorize} from '../permissions.ts'
import {bodyRecipient,checkedMentions} from '../automation/mentions.ts'
import type {Row,Work} from '../automation/queue.ts'
import {allow,check,stamp} from './model.ts'
import {commentReferences} from './discussion.ts'

const field=z.string().trim().max(128)
const scope=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('requirement'),id:field.optional(),version:field,owner:field,ends:z.array(field).max(64)}),
  z.strictObject({kind:z.literal('bug'),req:field,task:field,owner:field}),
])

function issueWork(ctx:Context,issue:Row):Work{
  const req=issue.req?ctx.data.requirements.find(r=>r.id===issue.req):undefined
  const task=issue.task?req?.tasks.find((t:Row)=>t.id===issue.task):undefined
  check((!issue.req||req)&&(!issue.task||task),'请核对关联需求与子任务')
  return {kind:'bug',item:issue,req,task}
}

// A draft can preview eligible IDs, but cannot create a work item, select a
// different parent for an existing record or grant any access to its text.
export function bodyTargets(ctx:Context,raw:unknown){
  allow(ctx.actor.kind==='human')
  authorize(ctx.actor,'discussion.targets')
  const draft=scope.parse(raw)
  const item={id:'draft',revision:1,owner:draft.owner,state:'待领取'}
  let work:Work
  if(draft.kind==='bug'){
    authorize(ctx.actor,'bug.create')
    work=issueWork(ctx,{...item,req:draft.req,task:draft.task})
  }else{
    authorize(ctx.actor,draft.id?'requirement.edit':'requirement.create',draft,ctx.data)
    const current=draft.id?ctx.data.requirements.find(r=>r.id===draft.id):undefined
    check(!draft.id||current,'未找到当前需求')
    const req=current?{...current,ends:[...new Set([...draft.ends,...current.tasks.map((t:Row)=>t.end)])]}:
      {...item,version:draft.version,ends:draft.ends,tasks:[],state:draft.version?'已排期':'待评估',stage:'待领取'}
    work={kind:'requirement',item:req,req}
  }
  return ctx.data.members.filter(member=>bodyRecipient(ctx,work,member)).map(member=>member.id)
}

const fields=z.strictObject({mentions:z.unknown().optional(),references:z.unknown().optional()})

// The old identity belongs to a selected token, never to matching free text.
// Moving it or editing a different paragraph must not reset the receipt.
export function saveBodyLinks(ctx:Context,kind:BodyNotice['kind'],row:Row,input:unknown,
  previous?:{desc:string,bodyMarks?:BodyMarks},append?:{index:number,detail:string}):BodyMarks|undefined{
  if(input===undefined&&!previous?.bodyMarks)return
  if(input!==undefined)allow(ctx.actor.kind==='human')
  const body=append?.detail??row.desc
  const prior=new Map(previous?.bodyMarks?.mentions?.map(m=>[m.id,previous.desc.slice(m.start+1,m.end)]))
  const raw=fields.parse(input??{})
  const {mentions}=checkedMentions(body,raw.mentions,id=>{
    const name=prior.get(id)
    if(name)return name
    const member=ctx.data.members.find(person=>person.id===id)
    const work:Work=kind==='bug'?issueWork(ctx,row):{kind,item:row,req:row}
    return member&&bodyRecipient(ctx,work,member)?member.name:undefined
  })
  const {references}=commentReferences(ctx,body,raw.references,mentions)
  const recipients=new Set(mentions?.map(m=>m.id))
  if(prior.size&&ctx.data.bodyNotices){
    ctx.data.bodyNotices=ctx.data.bodyNotices.filter(n=>n.kind!==kind||n.workId!==row.id||n.observation!==append?.index||recipients.has(n.recipientId))
  }
  for(const recipientId of recipients){
    if(prior.has(recipientId))continue
    ctx.data.bodyNotices??=[]
    ctx.data.bodyNotices.push({id:uid(),kind,workId:row.id,recipientId,...stamp(ctx),...(append&&{observation:append.index})})
  }
  if(mentions||references)return {...(mentions&&{mentions}),...(references&&{references})}
}
