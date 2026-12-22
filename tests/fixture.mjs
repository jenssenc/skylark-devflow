import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {dbConfig,localDatabase} from '../scripts/database.mjs'
import {database,migrate} from '../server/db.ts'
import {initialize} from '../server/seed.ts'
import {createApi} from '../server/api.ts'

// Each invocation owns one unique disposable schema. No writes to the product schema.
export async function fixture(t,{sample=false}={}){
  if(process.env.DEVFLOW_DATABASE_URL && !/^\/devflow_test(?:_\w+)?$/.test(new URL(process.env.DEVFLOW_DATABASE_URL).pathname))throw Error('外接测试库必须是 devflow_test 或其专用后缀库')
  localDatabase()
  const tenant='t_'+randomUUID().replaceAll('-','')
  const admin=database(dbConfig())
  const db=database({...dbConfig(),options:'-c search_path='+tenant})
  const api=createApi(db,{localDemo:true})
  const dispose=async()=>{
    await api.close()
    await db.end()
    await admin.query('DROP SCHEMA IF EXISTS '+tenant+' CASCADE')
    await admin.end()
  }
  t?.after(dispose)
  await admin.query('CREATE SCHEMA '+tenant)
  await migrate(db);await migrate(db)
  await initialize(db,true)
  const url=await api.listen({host:'127.0.0.1',port:0})
  const call=async(path,body,headers={},expected=200,method=body===undefined?'GET':'POST')=>{
    const res=await fetch(url+'/api'+path,{headers:{...headers,...(body!==undefined?{'content-type':'application/json'}:{})},method,body:body===undefined?undefined:JSON.stringify(body)})
    const json=await res.json()
    assert.equal(res.status,expected,path+' '+(body?.type??'')+' '+(json.error??''))
    return {json,headers:res.headers}
  }
  async function login(username,password){
    const res=await call('/login',{username,password})
    return {cookie:res.headers.get('set-cookie').split(';')[0]}
  }
  const pm=await login('demo','')
  const {projects}=(await call('/session',undefined,pm)).json
  const project=projects[sample?0:1].id
  const base='/projects/'+project
  const view=async(headers=pm)=> (await call(base,undefined,headers)).json
  const command=async(type,payload={},headers=pm,status=200,operationId=randomUUID())=> (await call(base+'/commands',{type,payload,operationId},headers,status)).json
  const act=async(...args)=>(await command(...args)).result
  const grant=async(name,capabilities)=>{
    const {token,agent}=(await call(base+'/agents',{name,capabilities,expiresAt:new Date(Date.now()+3600000).toISOString()},pm)).json
    return {agent,token,headers:{authorization:'Bearer '+token},config:{url,project,token}}
  }
  const newUser=async(username,name,role)=>{
    const password=randomUUID()
    await call(base+'/members',{username,password,name,role},pm)
    return login(username,password)
  }
  return {url,db,call,login,pm,projects,project,base,view,command,act,grant,newUser,dispose}
}
export const ref=item=>({id:item.id,revision:item.revision})
export const ticket=t=>({...ref(t.run),lease:t.lease})
