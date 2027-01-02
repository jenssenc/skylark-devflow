import {hasDuty} from '../roles.ts'
import type {Requirement,Person} from './model'

// Same UTC+8 calendar as the release toolbar. Date-only values never go through local time.
const dayMs=86400000
export function testDay(ms:number){
  return new Date(ms+8*3600000).toISOString().slice(0,10)
}
export function compareTestDates(a:Requirement,b:Requirement,order:1|-1){
  const x=a.expectedTestDate||'', y=b.expectedTestDate||''
  return x&&y?order*x.localeCompare(y):Number(!x)-Number(!y)
}
export function testDateStatus(r:Requirement,today:string,tomorrow:string,release?:string){
  const d=r.expectedTestDate
  const done=!!r.testSubmittedAt||['待测试','已验收','已上线'].includes(r.stage)
  if(!d)return {done,label:done?'—':'待确定',tone:'muted'}
  const date=d.slice(d.slice(0,4)===today.slice(0,4)?5:0).replaceAll('-','/')
  if(done)return {done,label:date,tone:''}
  const plan=release?Date.parse(release):NaN
  const risk=Number.isFinite(plan)&&d>testDay(plan)
  const late=d<today?(Date.parse(today)-Date.parse(d))/dayMs:0
  const text=d===today?'今天':d===tomorrow?'明天':date
  return {done,label:[text,late?'逾期 '+late+' 天':'',risk?'晚于发版':''].filter(Boolean).join(' · '),
    tone:late?'red':risk?'orange':d===today?'blue':''}
}

export function testDateNoticeActive(req:Pick<Requirement,'state'|'stage'|'testSubmittedAt'>){
  return req.state==='已排期'&&!req.testSubmittedAt&&!['待测试','已验收','已上线'].includes(req.stage)
}

export function testDateNotices(rows:Requirement[],user:Person){
  if(user.kind!=='human'||!hasDuty(user,'pm'))return []
  return rows.flatMap(req=>{
    const notice=req.testDateNotice
    return testDateNoticeActive(req)&&notice?.pending.includes(user.id)?[{req,notice}]:[]
  }).sort((a,b)=>b.notice.time.localeCompare(a.notice.time))
}
