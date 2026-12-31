// 离线画册用的小型 Excel 样表。浏览器直接打包，不需要服务端、外部脚本或网络。
function whSampleWorkbook(sheets){
 const ns='http://schemas.openxmlformats.org',ss=ns+'/spreadsheetml/2006/main',rel=ns+'/officeDocument/2006/relationships'
 const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.'
 const escape=v=>String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
 const col=n=>n>26?col(Math.floor((n-1)/26))+col((n-1)%26+1):String.fromCharCode(64+n)
 const format=name=>{
  const columns=name.headers.map((h,c)=>{
   const w=({'事项名称':45,'开始日期':16,'结束日期':16,'预计提测日':17,'月份':21,'编号':14,'总人天':12,'达标':20})[h]||13
   return '<col min="'+(c+1)+'" max="'+(c+1)+'" width="'+w+'" customWidth="1"/>'
  }).join('')
  const data=[[name.subtitle],name.headers,...name.rows,name.footer]
  const last=col(name.headers.length)
  const rows=data.map((values,index)=>{
   const cells=values.map((v,c)=>{
    const address=col(c+1)+(index+1),header=index<2||index===data.length-1
    const date=!header&&['开始日期','结束日期','预计提测日'].includes(name.headers[c])&&/^\d{4}-\d{2}-\d{2}$/.test(v)
    const value=date?Date.parse(v+'T00:00:00Z')/86400000+25569:v
    const style=header?(index===1?1:2):date?3:0
    const start='<c r="'+address+'" s="'+style+'"'
    // 所有自由文本都以纯文本单元格输出，包括以等号开头的名称。
    return typeof value==='number'?start+'><v>'+value+'</v></c>':start+' t="inlineStr"><is><t xml:space="preserve">'+escape(value)+'</t></is></c>'
   }).join('')
   return '<row r="'+(index+1)+'" ht="'+(index===0?28:22)+'" customHeight="1">'+cells+'</row>'
  }).join('')
  return '<worksheet xmlns="'+ss+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+columns+'</cols><sheetData>'+rows+'</sheetData><autoFilter ref="A2:'+last+(data.length-1)+'"/><mergeCells count="1"><mergeCell ref="A1:'+last+'1"/></mergeCells></worksheet>'
 }
 const relationships=entries=>'<Relationships xmlns="'+ns+'/package/2006/relationships">'+entries.map(([kind,path],i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/'+kind+'" Target="'+path+'"/>').join('')+'</Relationships>'
 const files={
  '[Content_Types].xml':'<Types xmlns="'+ns+'/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+[['workbook','sheet.main'],['styles','styles'],...sheets.map((_,i)=>['worksheets/sheet'+(i+1),'worksheet'])].map(([path,type])=>'<Override PartName="/xl/'+path+'.xml" ContentType="'+mime+type+'+xml"/>').join('')+'</Types>',
  '_rels/.rels':relationships([['officeDocument','xl/workbook.xml']]),
  'xl/workbook.xml':'<workbook xmlns="'+ss+'" xmlns:r="'+rel+'"><sheets>'+sheets.map((sheet,i)=>'<sheet name="'+escape(sheet.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>',
  'xl/_rels/workbook.xml.rels':relationships([...sheets.map((_,i)=>['worksheet','worksheets/sheet'+(i+1)+'.xml']),['styles','styles.xml']]),
  'xl/styles.xml':`<styleSheet xmlns="${ss}">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
  <fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/></font><font><b/><color rgb="FF173365"/><sz val="11"/></font></fonts>
  <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF2452AB"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF4FF"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">${[[0,0,0],[1,2,0],[2,3,0],[0,0,164]].map(([font,fill,num])=>'<xf xfId="0" fontId="'+font+'" fillId="'+fill+'" borderId="0" numFmtId="'+num+'" applyFill="1" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf>').join('')}</cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
 }
 sheets.forEach((s,i)=>files['xl/worksheets/sheet'+(i+1)+'.xml']=format(s,i))
 // ZIP 存储模式。文件均为 UTF-8，内容与预览共用同一份行列数据。
 const enc=new TextEncoder(),body=[],directory=[]
 let offset=0
 const header=(size,fields)=>{
  const bytes=new Uint8Array(size),data=new DataView(bytes.buffer)
  for(const [pos,v,len=2] of fields)if(len===4)data.setUint32(pos,v,true);else data.setUint16(pos,v,true)
  return bytes
 }
 for(const [path,text] of Object.entries(files)){
  const name=enc.encode(path),data=enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+text)
  let crc=-1
  for(const byte of data){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)}
  const attrs=[[4,20],[6,0x800],[12,0x5d98],[14,~crc,4],[18,data.length,4],[22,data.length,4],[26,name.length]]
  body.push(header(30,[[0,0x04034b50,4],...attrs]),name,data)
  directory.push(header(46,[[0,0x02014b50,4],[4,20],...attrs.map(([pos,v,len])=>[pos+2,v,len]),[42,offset,4]]),name)
  offset+=30+name.length+data.length
 }
 const n=directory.length/2,size=directory.reduce((total,part)=>total+part.length,0)
 const end=header(22,[[0,0x06054b50,4],[8,n],[10,n],[12,size,4],[16,offset,4]])
 return new Blob([...body,...directory,end],{type:mime+'sheet'})
}
