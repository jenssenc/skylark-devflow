import type {Task} from './model'

export const kinds={api:'接口',schema:'数据结构',environment:'环境'}
export type Kind=keyof typeof kinds
export const basisKinds=Object.keys(kinds) as Kind[]
export type Basis={criterion:string,code:string,build:string}&Record<Kind,string>
export type BasisChange={kind:Kind,from:string,to:string,state:string,reason:string,criteria:string[],by:string,time:string,before?:Basis[],after?:Basis[]}
export type Proof=Record<string,any>
export const withFallback=(terms:string[])=>terms.length?terms:['整体复核']
export const overrideKey=(kind:Kind,term:string)=>kind+'/'+term
export function deliveryBasis(terms:string[],values:Record<string,string>) {
  return withFallback(terms).flatMap(criterion=>{
    const specific=basisKinds.flatMap(key=>{
      const value=values[overrideKey(key,criterion)]?.trim()
      return value?[[key,value]]:[]
    })
    return specific.length?[{criterion,...Object.fromEntries(specific)}]:[]
  })
}
export function basisRows(d:Proof,terms:string[]):Basis[] {
  const stored=new Map<string,Basis>(d.basis?.map((b:Basis)=>[b.criterion,b]))
  return terms.map(criterion=>stored.get(criterion)??{
    criterion,code:d.code,build:d.build,api:d.api||'',schema:d.schema||'',environment:d.environment||''
  })
}
export function basisImpact(rows:Basis[],kind:Kind,from:string){
  const hit=rows.filter(r=>from&&r[kind]===from).map(r=>r.criterion)
  return {hit,uncertain:!hit.length||rows.some(row=>!row[kind])}
}
// Compare snapshots by the check order recorded in this delivery. Equal UTC
// timestamps occur when a change and its first verification share a transaction.
export function unchecked(t:Task,terms:string[],scope:number) {
  const d=t.rounds?.at(-1)
  if(!d)return terms
  const after=new Map<string,number>()
  for(const mark of d.invalidations??[])if(mark.scopeRevision===scope&&mark.afterChecks!=null){
    for(const term of mark.criteria??[])after.set(term,Math.max(after.get(term)??0,mark.afterChecks))
  }
  const current=new Map<string,Basis>(d.basis?.map((b:Basis)=>[b.criterion,b]))
  const valid=new Set<string>()
  if(d.basis&&(current.size!==terms.length||d.basis.length!==terms.length))return terms
  for(const [index,c] of (d.checks??[]).entries()){
    if(c.scopeRevision!==scope)continue
    if(c.pass!==true||c.build!==d.build||!c.by||!c.verdict||c.by===d.by||c.by===t.owner||c.byId&&c.byId===d.byId)return terms
    for(const term of c.criteria??[]){
      if(index<(after.get(term)??0))continue
      const row=current.get(term)
      if(d.basis&&(!row||row.code!==d.code||row.build!==d.build))return terms
      if(!row&&c.basis)return terms
      if(row&&index>=(d.basisFromCheck??0)){
        const snapshot=c.basis?.find((s:Basis)=>s.criterion===term)
        if(!snapshot||snapshot.code!==row.code||snapshot.build!==row.build||basisKinds.some(k=>row[k]!==snapshot[k]))return terms
      }
      valid.add(term)
    }
  }
  return terms.filter(term=>!valid.has(term))
}
