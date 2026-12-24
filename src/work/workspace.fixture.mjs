import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readFile,readdir} from 'node:fs/promises'
import {chromium} from 'playwright'
import {build} from 'vite'
import {fixture} from '../../tests/fixture.mjs'

const role=(p,name,kind='button')=>p.getByRole(kind,{name,exact:typeof name==='string'})
const click=(p,name,kind)=>role(p,name,kind).click()
const fill=(p,label,value)=>p.getByLabel(label,{exact:true}).fill(value)

export async function web(t,{expectedFailure=()=>false}={}){
  const bundle=await build({logLevel:'silent',configLoader:'native',build:{write:false,copyPublicDir:false}})
  const files=new Map((Array.isArray(bundle)?bundle[0]:bundle).output.map(a=>['/'+a.fileName,a.code||a.source]))
  for (const name of await readdir('public/brand')) if(name.endsWith('.svg'))files.set('/brand/'+name,await readFile('public/brand/'+name))
  files.set('/baseline.html','<!DOCTYPE html><meta charset=utf-8><p>原版导出</p>')
  files.set('/candidate.html',`<!DOCTYPE html><meta charset=utf-8><p>候选版本</p><button>试用导出</button><script>
    document.querySelector('button').addEventListener('click',()=>parent.postMessage({type:'devflow.scenario.step',step:{action:'点击',label:'导出当前列'}},'*'))
  </script>`)
  const browser=await chromium.launch({channel:process.env.DEVFLOW_BROWSER_CHANNEL||(existsSync('/Applications/Google Chrome.app')?'chrome':undefined)})
  const errors=[]
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[])})
  const open=async (f,route,account,context,alreadyLoggedIn=false)=>{
    const page=context
      ?await context.newPage()
      :await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
    f.pages.add(page)
    page.setDefaultTimeout(12000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('response',r=>{if(r.status()>=500&&!expectedFailure(r))errors.push(r.status()+' '+r.url())})
    await page.route('**/*',async request=>{
      const {origin,pathname}=new URL(request.request().url())
      if(origin!==f.url)return request.abort()
      if(pathname.startsWith('/api/'))return request.continue()
      const path=pathname==='/'?'/index.html':pathname
      const contentType=path.endsWith('.html')?'text/html; charset=utf-8':path.endsWith('.svg')?'image/svg+xml':path.endsWith('.js')?'text/javascript':'text/css'
      return request.fulfill({status:files.has(path)?200:404,contentType,body:files.get(path)||''})
    })
    await page.goto(f.url+'/?project='+f.project+'#'+route)
    if(!alreadyLoggedIn&&!account)await click(page,'进入本地工作区')
    else if(!alreadyLoggedIn) {
      await fill(page,'用户名',account.username);await fill(page,'密码',account.password);await click(page,'登录')
    }
    await page.locator('header.work-header').waitFor()
    return page
  }
  open.newContext=()=>browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'})
  return open
}

// An open SSE session can delay fixture disposal when an assertion fails.
export async function session(t,options){
  const f=await fixture(undefined,options)
  const {rows:[{schema}]}=await f.db.query('select current_schema() as schema')
  t.diagnostic('临时项目 '+schema)
  const pages=new Set()
  t.after(async()=>{
    try {await Promise.all([...pages].map(p=>p.close().catch(()=>{})))}
    finally {await f.dispose()}
  })
  return {...f,pages}
}
