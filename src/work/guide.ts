import {scenarioText} from './scenario-data.ts'
import type {Requirement} from './model'

export type Guide={why:string,points:string[],heading:string,change:string,cases:string[][],acceptance:string}
export const caseColumns=['场景','操作条件','界面反馈','预期结果']

// The checklist and document consume the same scoped text. The examples never
// replace the actual criteria sent to the delivery and acceptance commands.
export function checklist(r:Requirement){
  const sections=['# '+r.id+' · '+r.title,r.desc]
  const g=r.guide
  if(g){
    const cell=(text:string)=>text.replaceAll('\\','\\\\').replaceAll('|','\\|').replace(/\r?\n/g,' ')
    const row=(values:string[])=>'| '+values.map(cell).join(' | ')+' |'
    sections.push('## 为什么做',g.why,g.points.map(s=>'- '+s).join('\n'),
      '## 改什么','### 1. '+g.heading,g.change,
      [row(caseColumns),row(caseColumns.map(()=>'---')),...g.cases.map(row)].join('\n'),
      '### 2. 验收条件',g.acceptance)
  }
  sections.push('## 验收条款',...(r.criteria??[]).map(c=>'- '+c),'## 子任务',
    ...r.tasks.map(t=>[t.id,t.title,t.state,t.code,t.build,t.evidence].filter(Boolean).join(' · ')))
  if(r.scenarios?.length)sections.push('## 操作场景',...r.scenarios.map(s=>[s.task+' · '+s.build+' · 第 '+s.round+' 轮',s.criterion,scenarioText(s)].filter(Boolean).join('\n')))
  return sections.filter(Boolean).join('\n\n')
}
