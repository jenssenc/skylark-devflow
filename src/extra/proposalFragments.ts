// Imports retain a per-row ID map, including multiple rows merged into a single
// proposal. Locate complete JSON objects without rewriting the stored document.
export function proposalFragments(content:string, links:readonly string[], id:string){
  if(!content||!links.includes(id))return []
  let document
  try{document=JSON.parse(content.replace(/^\uFEFF/,''))}catch{return []}
  const root=Array.isArray(document)
  const items=root?document:document?.items
  if(!Array.isArray(items)||items.length!==links.length||items.some(row=>!row||typeof row!=='object'||Array.isArray(row)))return []
  const rows:{start:number;end:number;index:number}[]=[]
  let depth=0, listDepth=0, itemStart=0, index=0, key=''
  for(const match of content.matchAll(/"(?:\\.|[^"\\])*"|[\[\]{}]/g)){
    const token=match[0]
    if(token[0]==='"'){
      if(depth===1&&!root)key=JSON.parse(token)
    }else if(token==='['||token==='{'){
      if(token==='['&&(root?depth===0:depth===1&&key==='items'))listDepth=depth+1
      if(token==='{'&&listDepth&&depth===listDepth)itemStart=match.index
      depth++
    }else{
      depth--
      if(token==='}'&&listDepth&&depth===listDepth){
        if(links[index]===id)rows.push({start:itemStart,end:match.index+1,index})
        index++
      }
      if(token===']'&&depth===listDepth-1)listDepth=0
    }
  }
  return index===items.length?rows:[]
}
