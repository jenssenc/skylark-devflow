import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {api} from '../connector/api.ts'

async function endpoint(t,handle) {
  const server=createServer(async(request,response)=>{
    let raw=''
    for await (const chunk of request)raw+=chunk
    const body=raw?JSON.parse(raw):undefined
    const value=await handle(request.url,body)
    response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    const closed=once(server,'close')
    server.close();server.closeAllConnections()
    await closed
  })
  return api({url:'http://127.0.0.1:'+server.address().port,project:'receipt-test',token:'local-test-token'})
}

test('连接器拒绝无有效项目修订的回执，保留明确的空结果',async t=>{
  const responses=[{result:null},{revision:0,result:null},{revision:-1,result:null},
    {revision:1.5,result:null},{revision:'2',result:null},
    {revision:Number.MAX_SAFE_INTEGER+1,result:null},{revision:2},null,[],true]
  const client=await endpoint(t,()=>responses.shift())
  for(let index=0;index<10;index++)await assert.rejects(client.operation('receipt-'+index),{code:'TRANSPORT'})
  const confirmed=await endpoint(t,()=>({revision:2,result:null}))
  assert.deepEqual(await confirmed.operation('empty-result'),{revision:2,result:null})
})

test('写入回包修订不明时查询原回执，确认后不重复提交',async t=>{
  const writes=[],lookups=[]
  const client=await endpoint(t,(path,body)=>{
    if(path.endsWith('/commands')){writes.push(body);return {result:null}}
    lookups.push(path)
    return {revision:7,result:{id:'RUN-17',state:'运行中'}}
  })
  const operationId='receipt-recovery'
  assert.deepEqual(await client.command('automation.next',{},operationId),{revision:7,result:{id:'RUN-17',state:'运行中'}})
  assert.deepEqual(writes,[{type:'automation.next',payload:{},operationId}])
  assert.deepEqual(lookups,['/api/projects/receipt-test/operations/'+operationId])
})

test('写入和原回执持续返回不完整响应时保留未知结果及原操作号',async t=>{
  const writes=[],lookups=[]
  const client=await endpoint(t,(path,body)=>{
    if(body)writes.push(body)
    else lookups.push(path)
    return {revision:0,result:null}
  })
  const operationId='receipt-unknown'
  await assert.rejects(client.command('automation.next',{},operationId),{code:'OUTCOME_UNKNOWN',operationId})
  assert.equal(writes.length,1)
  assert.equal(lookups.length,3)
  assert.ok(lookups.every(path=>path.endsWith('/operations/'+operationId)))
})

test('读取空或标量响应返回传输错误，保留明确的正常 Agent 快照',async t=>{
  const malformed=await endpoint(t,()=>null)
  await assert.rejects(malformed.snapshot(),{code:'TRANSPORT'})
  const snapshot={user:{kind:'agent'},project:{id:'receipt-test'},data:{queue:[]}}
  const confirmed=await endpoint(t,()=>snapshot)
  assert.deepEqual(await confirmed.snapshot(),snapshot)
})

test('连接器允许远端 HTTPS 与干净子路径，拒绝远端明文 HTTP、路径穿越和数据库端口',async t=>{
  assert.throws(()=>api({url:'http://devflow.example.com',project:'p',token:'t'}),{code:'CONFIG'})
  assert.throws(()=>api({url:'http://10.0.0.5:5197',project:'p',token:'t'}),{code:'CONFIG'})
  assert.throws(()=>api({url:'https://devflow.example.com/../secret',project:'p',token:'t'}),{code:'CONFIG'})
  assert.throws(()=>api({url:'https://devflow.example.com:5432',project:'p',token:'t'}),{code:'CONFIG'})
  assert.throws(()=>api({url:'https://user:pass@devflow.example.com',project:'p',token:'t'}),{code:'CONFIG'})
  assert.doesNotThrow(()=>api({url:'https://devflow.example.com/team/',project:'p',token:'t'}))
  const paths=[]
  const server=createServer(async(req,res)=>{
    paths.push(req.url)
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({user:{kind:'agent'},project:{id:'sub'},data:{queue:[]}}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{const done=once(server,'close');server.close();server.closeAllConnections();await done})
  const prefixed=api({url:'http://127.0.0.1:'+server.address().port+'/devflow/',project:'sub',token:'tok'})
  const snap=await prefixed.snapshot()
  assert.equal(snap.project.id,'sub')
  assert.deepEqual(paths,['/devflow/api/projects/sub'])
})
