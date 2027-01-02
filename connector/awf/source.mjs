// A service-selected preview URL is data. It is usable by a browser command only
// if a local operator authorized the exact HTTPS origin for the same repository.
export function allowedPreview(origins,text){
  if(typeof text!=='string'||/[\\\u0000-\u0020?#]/.test(text))return false
  const parsed=URL.parse(text)
  return !!parsed&&parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&
    (parsed.href===text||parsed.origin===text)&&origins.includes(parsed.origin)
}
export function checkSource(config,context){
  const {source,external,step,base,repository,environment,candidate}=context.workflow
  const approved=config.upstream
  const fail=()=>{throw Object.assign(new Error(),{category:'approval',summary:'托管仓、预览来源、验证工具或有效期未通过本机核对'})}
  if(!source){
    if(external||step==='review'&&!(Date.parse(candidate?.expiresAt)>Date.now()))fail()
    return
  }
  if(!approved||approved.project!==context.project.id||approved.provider!==source.provider||approved.target!==source.target||
     config.profile.repository!==repository||base!==source.base||base!==config.profile.base||environment!==config.profile.environment||
     !Array.isArray(source.requiredChecks)||!source.requiredChecks.length||Date.parse(approved.expiresAt)<=Date.now())fail()
  if(step!=='review'){if(external)fail();return}
  if(!candidate||!external||external.reason||!config.profile.browser||!config.browserTest||
    !/^[0-9a-f]{64}$/.test(external.stamp)||!(Date.parse(external.until)>Date.now())||
    !allowedPreview(approved.previewOrigins,external.preview))fail()
  return external.preview
}
