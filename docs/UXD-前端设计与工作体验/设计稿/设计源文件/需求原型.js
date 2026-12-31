'use strict';
// 图片和说明都按作者输入的顺序排列，正文与原型分别保存。
const exportExample=requirements.find(r=>r.id==='PM-84');
if(exportExample)Object.assign(exportExample,exportIllustrations);
const protoAll=r=>r.prototypes||[];
const hasPrototype=r=>!!(protoAll(r).length||r.prototypeBody?.trim()||r.prototypeRules?.length||r.prototypeCopy?.length);
function protoChoose(r,id){change({prototype:{req:r.id,id}})}
function protoGo(r,id){req=r;go(id,true)}
function protoLink(url){
 try{const link=new URL(url);if(['http:','https:'].includes(link.protocol)&&!link.username&&!link.password)return link.href}catch{}
 return '';
}
function protoComments(r){
 if(r.comments)return r.comments;
 if(r.stage===6)return [{by:r.owner||r.author,body:r.discussion||r.guide?.why||r.title,time:'今天 10:32'}];
 return r.discussion?[{by:'前端助手',body:r.discussion,time:'今天 10:32'}]:[];
}
function protoDiscussion(r){
 const comments=protoComments(r),latest=comments.at(-1),pending=r.stage===6;
 if(!latest&&!pending)return null;
 return html`<section className=${'rpDiscussion'+(pending?' rpPending':'')}>
  <div className="row">${ic('MessageCircle',15,pending?'orange':'muted')}<b>${pending?'待讨论':'最新讨论'}</b>
   ${latest&&who(latest.by)}${right}${link(pending?'参与讨论':'查看讨论',()=>protoGo(r,'discussion'),'ArrowRight')}</div>
  ${pending&&html`<strong>${r.title}</strong>`}
  ${latest&&html`<div className="rpExcerpt">${latest.body}</div>`}
 </section>`;
}

// 画册自带的三个视图共用同一份筛选结果，步骤按钮和原型内部操作同步。
const protoColumnNames=['任务名称','负责人','状态'];
const protoProjects=['优化列表加载性能','支持按自定义字段筛选','导出功能适配列权限','补充导出结果的空数据提示','列表列选择器交互优化','导出文件命名规则优化','修复筛选条件重置问题'];
const protoRows=Array.from({length:62},(_,i)=>[protoProjects[i%7]+(i<7?'':' '+(1+Math.floor(i/7))),members[[0,0,1,0,4,1,0][i%7]],['进行中','进行中','待处理','待处理','已完成','进行中','已完成'][i%7]]);
function PrototypeDemo({state,move,scope,setScope,fields,setFields}){
 const done=state==='export-2',isList=state==='export-0';
 const action=(label,icon,fn,primary=true)=>btn(label,icon,fn,primary?'primary':'secondary','',{size:'sm'});
 const rows=scope==='all'?protoRows:protoRows.slice(0,20);

 const save=()=>download('工作列表.csv','\ufeff'+[protoColumnNames,...rows].map(row=>row.filter((_,i)=>fields.includes(protoColumnNames[i])).join(',')).join('\r\n'));
 return html`<div className="rpApp">
  <div className="rpWindow" inert=${!isList?true:undefined}>
   <b>工作列表</b>
   <div className="rpQuery"><span>${ic('Search',14)}搜索任务名称</span><span>状态　全部 ${ic('ChevronDown',13)}</span><span>优先级　全部 ${ic('ChevronDown',13)}</span><span>负责人　全部 ${ic('ChevronDown',13)}</span>
    ${right}${action('导出','Download',()=>move('export-1'),false)}</div>
   <table className="rpList"><thead><tr><th><i/>任务名称</th><th>负责人</th><th>状态</th></tr></thead>
    <tbody>${protoRows.slice(0,7).map(([name,owner,status])=>html`<tr key=${name}><td><i/>${name}</td><td>${owner}</td><td><span data-value=${status}>${status}</span></td></tr>`)}</tbody>
   </table>
   <div className="rpPageInfo">共 62 条 ${right}${ic('ChevronLeft',14)}<b>1</b>　2　 3　 4 ${ic('ChevronRight',14)}<span>20 条/页　⌄</span></div>
  </div>
  ${!isList&&html`<div className="rpVeil"><div className="rpConfirm">
   <div className="row"><b>${done?'文件已生成':'导出列表'}</b>${right}${tool('关闭导出','X',()=>move('export-0'))}</div>
   ${done?html`<div className="rpFile">${ic('Table2',22,'green')}<div>工作列表.csv<small>${rows.length} 条记录 · ${fields.length} 列</small></div></div>`:html`
    <div><strong>导出范围</strong><div className="rpChoices">
     ${[['all','全部筛选结果（62 条）'],['page','当前页（20 条）']].map(([v,label])=>html`<label key=${v}><input type="radio" name="scope" checked=${scope===v} onChange=${()=>setScope(v)}/>${label}</label>`)}
    </div></div>
    <div><strong>导出字段</strong><div className="rpColumns">
     ${protoColumnNames.map(k=>html`<button type="button" key=${k} disabled=${fields.length===1&&fields.includes(k)} aria-pressed=${fields.includes(k)} onClick=${()=>setFields(fields.includes(k)?fields.filter(x=>x!==k):[...fields,k])}>${k} ${ic(fields.includes(k)?'X':'Plus',12)}</button>`)}
     ${right}</div>
     <div className="rpHint">仅导出有权查看的可见列。</div></div>`}
    <div className="rpActions">${action(done?'返回列表':'取消','',()=>move('export-0'),false)}
     ${done?action('下载文件','',save):action('确认导出','',()=>move('export-2'))}</div>
  </div></div>`}
 </div>`;
}

function ProtoGallery({r,readOnly=false}){
 const entries=protoAll(r);
 const initial=entries.find(p=>p.id==='export-1')||entries[0];
 const active=(F.prototype?.req===r.id&&entries.find(p=>p.id===F.prototype.id))||initial;
 const [expanded,expand]=React.useState(false),[phone,resize]=React.useState(false);
 const [notes,note]=React.useState(0),[generation,reset]=React.useState(0),[scope,setScope]=React.useState('all');
 const [fields,setFields]=React.useState(protoColumnNames);
 const cursor=React.useRef(null);
 const index=entries.indexOf(active);
 const move=id=>protoChoose(r,id);
 const restart=()=>{resize(false);setScope('all');setFields(protoColumnNames);move(entries[0].id);reset(v=>v+1)};
 React.useLayoutEffect(()=>{
  const current=cursor.current,rail=current?.parentElement;
  if(rail)rail.scrollLeft=current.offsetLeft+(current.offsetWidth-rail.clientWidth)/2;
 },[index,expanded,entries.length]);
 const add=()=>!readOnly&&btn('添加原型','Plus',()=>protoGo(r,'prototype-add'),'secondary','rpAdd',{size:'sm',title:'补充原型与规则'});
 const preview=()=>{
  if(active.kind==='flow')return html`<${PrototypeDemo} key=${generation} state=${active.id} move=${move} scope=${scope} setScope=${setScope} fields=${fields} setFields=${setFields}/>`;
  if(active.kind==='link')return html`<div className="rpEmpty">${ic('Link2',20)}<b>${active.title}</b><a href=${active.url} className="link" target="_blank" rel="noopener noreferrer">打开原型 ${ic('ExternalLink',14)}</a></div>`;
  const policy='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">';
  return html`<iframe key=${active.id+generation} sandbox="" referrerPolicy="no-referrer" title=${active.title} srcDoc=${policy+active.source}></iframe>`;
 };
 const step=(label,icon,i)=>btn('',icon,()=>move(entries[i].id),'secondary','iconbtn',{size:'sm',title:label,'aria-label':label,disabled:!entries[i]});
 const viewer=active&&html`<div className="rpViewer">
  ${active.kind!=='link'&&html`<div className="row rpFrameTools">
   <div className="row rpDevices" role="group" aria-label="预览尺寸">
    ${btn('电脑端','Monitor',()=>resize(false),'ghost','',{size:'sm','aria-pressed':!phone})}
    ${btn('手机端','Smartphone',()=>resize(true),'ghost','',{size:'sm','aria-pressed':phone})}
   </div>${right}
   ${btn('重置','RotateCcw',restart,'ghost','rpReset',{size:'sm'})}
   ${btn(expanded?'退出全屏':'全屏',expanded?'Minimize2':'Maximize2',()=>expand(!expanded),'ghost','',{size:'sm'})}
  </div>`}
  <div className=${'rpCanvas'+(phone?' rpPhone':'')}><div className="rpStage rpLive">${preview()}</div></div>
  ${entries.length>1&&html`<nav className="rpNavigator" aria-label="原型步骤">
   <div className="rpSteps">${entries.map((p,i)=>html`<button key=${p.id} type="button" ref=${index===i?cursor:null} aria-current=${index===i?'step':undefined}
     title=${p.title} onClick=${()=>move(p.id)}>${i>0&&ic('ChevronRight',16)}<span>${String(i+1).padStart(2,'0')} ${p.title.replace(/\.html?$/i,'')}</span></button>`)}</div>
   ${step('上一步','ChevronLeft',index-1)}${step('下一步','ChevronRight',index+1)}
  </nav>`}
 </div>`;
 const rows=notes?r.prototypeCopy:r.prototypeRules;
 return html`<section className="rpGallery rpFull" aria-label="原型与规则">
  ${!hasPrototype(r)?html`<div className="rpEmpty">${ic('Image',25,'muted')}<b>还没有原型或规则说明</b>${add()}</div>`:html`
   <div className="row wrap rpHeading">
    <h3>${r.prototypeTitle||active?.title||r.title}</h3>
    ${active&&html`<span className="row rpKind">${active.kind==='link'?ic('Link2',15):ic('FileCode',15)}${active.kind==='link'?'原型链接':'HTML 原型'}</span>`}
    ${right}${add()}
   </div>
   ${expanded?html`<${Dialog} open=${true} onOpenChange=${expand}><${DialogContent} title=${r.prototypeTitle||r.title} className="modal rpLightbox" aria-describedby=${undefined}>${viewer}<//><//>`:viewer}
   <div className="rpNotes">${strip(['交互规则','界面文案'],[],notes,note)}
    ${!!rows?.length&&html`<table className="rpMatrix"><thead><tr><th>${notes?'位置':'规则项'}</th><th>${notes?'文案':'说明'}</th></tr></thead>
     <tbody>${rows.map(([k,v],i)=>html`<tr key=${i}><td>${k}</td><td>${v}</td></tr>`)}</tbody></table>`}
    ${!notes&&r.prototypeBody&&html`<${DemoMarkdown} content=${r.prototypeBody}/>`}
    ${!rows?.length&&(notes===1||!r.prototypeBody)&&html`<p className="muted">${notes?'暂无界面文案':'暂无交互规则'}</p>`}
   </div>`}
 </section>`;
}
function ProtoAside({r}){
 const [tab,setTab]=React.useState(0);
 const related=bugs.filter(b=>b.req===r.id);
 return html`<aside className="tasksAside">
  <div className="row rpAsideTabs">${strip(['子任务','关联 Bug'],[r.tasks.length,related.length],tab,setTab)}${right}
   ${(tab||!r.helper)&&tool(tab?'新建关联 Bug':'拆分子任务','Plus',()=>protoGo(r,tab?'report':'split'))}</div>
  ${tab?related.length?related.map(b=>html`<button type="button" className="subtask" key=${b.id} onClick=${()=>openBug(b)}>
    <div className="row"><span className="tile red">${ic('Bug')}</span><div><b>${b.title}</b><small>${b.id}　${b.block&&!bugResolved(b)?'阻塞上线':b.priority+'优先级'}</small></div></div>
    <div className="row">${who(b.owner)}${right}${status(b.state)}</div></button>`):html`<small className="rpNoBug">暂无关联 Bug</small>`:
   r.tasks.length?r.tasks.map(t=>html`<button className="subtask" key=${t.id} onClick=${()=>openTask(r,t)}>
    <div className="row"><span className=${'tile '+(t.end==='后端'?'jade':'blue')}>${ic(endIcons[ends.indexOf(t.end)]||'SquareCheck')}</span><div><b>${t.title}</b><small>${t.id}　/　${t.end}</small></div></div>
    ${t.helper&&html`<small>等待 ${t.helper} 协助</small>`}
    <div className="row">${who(t.owner)}${right}${status(t.state)}</div></button>`):r.helper?html`<small>等待 ${r.helper} 协助</small>`:btn('拆分子任务','Plus',()=>protoGo(r,'split'))}
 </aside>`;
}

// 原型只在需求详情中维护。保存前仅修改当前弹窗的副本。
const protoIsHtml=file=>/\.html?$/i.test(file?.name||'');
let prototypeSequence=0;
function appendSource(source){
 const entry={...source,id:'prototype-'+(++prototypeSequence)};
 update('prototypes',[...protoAll(form),entry]);
}
async function addPrototypeFiles(list){
 const files=Array.from(list),draft=form;
 for(const file of files){
  if(draft!==form||form.readingFile)return;
  if(!await attachPrototype(file))break;
 }
}
async function attachPrototype(file,title=file?.name){
 if(!file||form.readingFile)return;
 if(!protoIsHtml(file)||!file.size||file.size>20*1024*1024)return fail('请选择非空且不超过 20 MB 的 HTML 文件。');
 const draft=form;
 update('readingFile',true);
 try{
  const source=await file.text();
  if(form!==draft)return;
  appendSource({kind:'html',title,source});
  return true;
 }catch{if(form===draft)fail('文件无法预览，请确认文件内容后重试。')}
 finally{draft.readingFile=false;if(form===draft)refresh()}
}
function prototypeTable(key,label,headers){
 const rows=form[key]||[];
 const edit=(i,j,value)=>update(key,rows.map((row,index)=>i===index?row.map((v,k)=>k===j?value:v):row));
 return html`<div className="rpNoteFields" role="group" aria-label=${label}>
  <div className="row rpIntro"><b>${label}</b>${right}${link('添加'+headers[2],()=>update(key,[...rows,['','']]),'Plus')}</div>
  ${rows.map((row,i)=>html`<div className="rpNoteRow" key=${i}>
   ${row.map((v,j)=>html`<${Input} key=${j} aria-label=${headers[j]+(i+1)} placeholder=${headers[j]} value=${v} onChange=${e=>edit(i,j,e.target.value)}/>`)}
   ${tool('移除'+label+(i+1),'X',()=>update(key,rows.filter((_,index)=>index!==i)))}
  </div>`)}
 </div>`;
}
function prototypeFields(attachments=[]){
 const sources=protoAll(form);
 const chips=sources.filter(p=>p.kind!=='flow'||p.id==='export-0');
 const reusable=attachments.filter(a=>(protoLink(a.url)||protoIsHtml(a.file))&&!sources.some(p=>p.title===a.title));
 const useAttachment=a=>a.file?attachPrototype(a.file,a.title):appendSource({kind:'link',title:a.title,url:protoLink(a.url)});
 return html`<div className="rpCompose">
  <label className="rpName"><b>原型名称</b><${Input} aria-label="流程名称" placeholder="原型名称（选填）" value=${form.prototypeTitle} onChange=${e=>update('prototypeTitle',e.target.value)}/></label>
  <div className="reqSection rpSources">
   <div className="reqSectionHead"><b>交互原型</b><small>按添加顺序展示为步骤</small></div>
   ${sources.length>0&&html`<div className="row wrap rpFiles">${chips.map(p=>html`<span className="work-file-chip" key=${p.id}>
    ${ic(p.kind==='link'?'Link2':p.kind==='html'?'FileCode':'Monitor',15,'blue')}
    ${p.url?html`<a className="link" href=${p.url} target="_blank" rel="noopener noreferrer">${p.title}</a>`:html`<span>${p.kind==='flow'?'筛选列表 → 确认范围 → 下载文件':p.title}</span>`}
    ${tool(p.kind==='flow'?'移除整组导出流程':'移除原型 '+p.title,'X',()=>update('prototypes',sources.filter(x=>p.kind==='flow'?x.kind!=='flow':x.id!==p.id)))}
   </span>`)}</div>`}
   <div className="rpSourceRow">
    <${Input} aria-label="原型链接" placeholder="粘贴原型链接，如 https://…" value=${form.protoUrl||''} onChange=${e=>update('protoUrl',e.target.value)}/>
    ${form.protoUrl?.trim()&&html`<${Input} aria-label="原型名称" placeholder="名称（选填）" value=${form.protoTitle||''} onChange=${e=>update('protoTitle',e.target.value)}/>`}
    <label className="rpHtml" onDragOver=${e=>e.preventDefault()} onDrop=${e=>{e.preventDefault();addPrototypeFiles(e.dataTransfer.files)}}>
     ${ic('Upload',14)}${form.readingFile?'读取中…':'上传 HTML'}
     <input type="file" aria-label="上传 HTML 原型" multiple accept=".htm,.html" onChange=${e=>{addPrototypeFiles(e.target.files);e.target.value=''}}/>
    </label>
   </div>
   ${!!reusable.length&&html`<div className="row wrap rpReuse"><small>从需求附件选用</small>${reusable.map(a=>html`<button type="button" key=${a.id} className="link" onClick=${()=>useAttachment(a)}>${ic('Plus',13)}${a.title}</button>`)}</div>`}
  </div>
  ${prototypeTable('prototypeRules','交互规则',['规则项','说明','规则'])}
  ${prototypeTable('prototypeCopy','界面文案',['位置','文案','文案'])}
  <div className="row wrap rpIntro"><b>原型图与业务说明</b><small>可选</small></div>
  <${DemoMarkdownEditor} key="prototype" label="原型图与业务说明" showTemplate=${false} allowFiles=${false}
   placeholder="补充业务说明，按需粘贴或拖入图片。" value=${form.prototypeBody||''} onChange=${v=>update('prototypeBody',v)}/>
 </div>`;
}
function readPrototypeDraft(){
 const url=form.protoUrl?.trim();
 if(form.readingFile||url&&!protoLink(url)){
  fail(form.readingFile?'正在读取原型文件，请稍候。':'请填写有效的 http 或 https 原型链接。');
  return null;
 }
 const prototypes=[...protoAll(form)];
 if(url)prototypes.push({id:'prototype-'+(++prototypeSequence),kind:'link',url:protoLink(url),title:form.protoTitle?.trim()||new URL(url).host});
 const draft={prototypes,prototypeTitle:form.prototypeTitle?.trim()||'',prototypeBody:form.prototypeBody?.trim()||''};
 for(const key of ['prototypeRules','prototypeCopy']){
  const rows=form[key].map(row=>row.map(v=>v.trim())).filter(row=>row.some(Boolean));
  if(rows.some(row=>!row.every(Boolean))){fail('请填写完整的'+(key==='prototypeRules'?'交互规则':'界面文案')+'，或移除空行。');return null}
  draft[key]=rows;
 }
 return draft;
}
function prototypeAdd(r){
 const body=html`<div className="rpForm">
  <div className="row rpBelongs"><b>${r.id}</b><span>${r.title}</span></div>
  ${prototypeFields(r.attachments)}
 </div>`;
 return [body,'保存原型与规则',()=>{
  const draft=readPrototypeDraft();
  if(!draft)return;
  if(!hasPrototype(draft)&&!hasPrototype(r))return fail('请插入图片、填写说明或添加交互原型。');
  const selected=draft.prototypes.find(p=>!protoAll(r).includes(p));
  Object.assign(r,draft);
  if(selected)protoChoose(r,selected.id);
  log(r,'更新了原型与规则');
  if(pool.includes(r)){item=r;finish('poolitem','已保存原型与规则',true)}
  else finish('prototype','已保存原型与规则',true);
 }];
}
