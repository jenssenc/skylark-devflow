import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {createApi} from '../server/api.ts'
import {fixture} from './fixture.mjs'

test('Web · 同源发布包、独立登录、HTTPS Cookie 与关闭演示入口',async t=>{
  const {db,base,call,pm}=await fixture(t)
  const app=createApi(db,{secure:true,client:resolve('dist/client'),allowedOrigins:['https://devflow.example.com']})
  t.after(()=>app.close())
  const origin='https://devflow.example.com'
  const headers={host:'devflow.example.com',origin}
  const request=(url,extra={})=>app.inject({url,headers,...extra})
  const page=await request('/')
  assert.equal(page.statusCode,200)
  const links=Array.from(page.body.matchAll(/(?:src|href)="(\/(?:assets|brand)\/[^"\s]+)"/g),m=>m[1])
  assert.ok(links.some(h=>h.endsWith('.js'))&&links.some(h=>h.endsWith('.css')))
  assert.match(page.headers['content-type'],/^text\/html/)
  assert.equal(page.headers['x-frame-options'],'DENY')
  for(const url of links){
    const r=await request(url)
    assert.equal(r.statusCode,200,url);assert.ok(r.body.length>0)
    if(url.endsWith('.js'))assert.match(r.headers['content-type'],/javascript/)
    if(url.endsWith('.css'))assert.match(r.headers['content-type'],/^text\/css/)
    if(url.endsWith('.svg'))assert.match(r.headers['content-type'],/^image\/svg/)
  }
  assert.equal((await request('/assets/missing.js')).statusCode,404)
  assert.equal((await request('/design/page.html')).statusCode,404)
  assert.deepEqual((await request('/api/bootstrap')).json(),{localDemo:false})
  const username='local-test',password=randomUUID()
  await call(base+'/members',{username,name:'正式模式试用',password,role:'pm'},pm)
  const login=(name,key)=>request('/api/login',{method:'POST',payload:{username:name,password:key}})
  assert.equal((await login('demo','')).statusCode,401)
  const res=await login(username,password)
  assert.equal(res.statusCode,200)
  assert.ok(res.cookies[0].secure&&res.cookies[0].httpOnly)
  assert.equal(res.cookies[0].sameSite,'Strict')
  const cookie=res.headers['set-cookie'].split(';')[0]
  assert.equal((await request('/api'+base,{headers:{...headers,cookie}})).json().user.role,'pm')
  assert.equal((await request('/api/session',{headers:{...headers,cookie,origin:'https://other.example.com'}})).statusCode,403)
})
