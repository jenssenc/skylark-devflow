import {caseColumns,type Guide} from './guide'
import {Table} from './controls'

export function ScenarioGuide({g}:{g:Guide}){
  return <>
    <h2>为什么做</h2><p>{g.why}</p>
    {!!g.points.length&&<ul>{g.points.map((point,i)=><li key={i}>{point}</li>)}</ul>}
    <h2>改什么</h2><h3>1. {g.heading}</h3><p>{g.change}</p>
    <Table cls="rules work-cases" scrollLabel="需求场景与操作条件" cols={caseColumns} rows={g.cases.map((row,i)=><tr key={i}>
      {row.map((value,j)=><td key={j}>{value}</td>)}</tr>)}/>
    <h3>2. <span>验收条件</span></h3><p>{g.acceptance}</p>
  </>
}
