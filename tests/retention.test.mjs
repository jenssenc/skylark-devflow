import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fixture} from './fixture.mjs'
import {expireTransient,uploadDays} from '../server/retention.ts'

test('清理 · 空配置保护草稿，天数必须是有效正整数',()=>{
  assert.equal(uploadDays(),undefined)
  assert.equal(uploadDays('90'),90)
  for(const value of ['0','-1',' ','1.5','10000','1d','NaN'])assert.throws(()=>uploadDays(value))
})

test('PG · 默认只清临时数据，保留业务回执、未过期会话、草稿及仍有引用的文件',async t=>{
  const f=await fixture(t),op=randomUUID()
  const {headers}=await f.grant('过期心跳',['read'])
  const create=()=>f.command('requirement.create',{title:'保留历史附件'},f.pm,200,op)
  const initial=await create()
  await f.command('agent.heartbeat',{mode:'daemon'},headers)
  await f.db.query("UPDATE df_operation SET created_at=now()-interval '1 year'")
  const actor=(await f.view()).user.id
  await f.db.query(`INSERT INTO df_session(digest,principal_id,expires_at,revoked_at) VALUES
    ('old',$1,now()-interval '5 days',NULL),('revoked',$1,now()+interval '1 day',now()-interval '3 days'),
    ('grace',$1,now()-interval '1 hour',NULL)`,[actor])
  const old=randomUUID(),recent=randomUUID(),history=randomUUID(),evidence=randomUUID(),media=randomUUID()
  await f.db.query(`INSERT INTO df_attachment(id,project_id,principal_id,name,mime,size,sha256,bytes,created_at)
    SELECT id,$1,$2,'file.txt','text/plain',1,'digest','x',CASE WHEN id=$4 THEN now() ELSE now()-interval '4 months' END
    FROM unnest($3::uuid[]) id`,[f.project,actor,[old,recent,history],recent])
  await f.db.query(`INSERT INTO df_media(id,project_id,principal_id,name,mime,kind,size,sha256,bytes,created_at)
    SELECT id,$1,$2,'file.png','image/png','image',1,'digest','x',now()-interval '4 months' FROM unnest($3::uuid[]) id`,
    [f.project,actor,[media,evidence]])
  await f.db.query(`UPDATE df_project SET state=jsonb_set(state,'{requirements,0,history}',$2)||$3::jsonb WHERE id=$1`,
    [f.project,JSON.stringify([{desc:'![核对](/api/projects/'+f.project+'/attachments/'+history.toUpperCase()+')'}]),
     JSON.stringify({bugs:[{rounds:[{retestMedia:[{id:evidence}]}]}]})])
  assert.deepEqual(await expireTransient(f.db),{sessions:2,heartbeats:1,uploads:0})
  assert.deepEqual(await create(),initial)
  assert.equal((await f.db.query("SELECT 1 FROM df_session WHERE digest='grace'")).rowCount,1)
  const files=async()=>new Set((await f.db.query('SELECT id FROM df_media UNION ALL SELECT id FROM df_attachment')).rows.map(r=>r.id))
  assert.deepEqual(await files(),new Set([old,recent,history,media,evidence]))
  const conn=await f.db.connect()
  try{
    await conn.query('BEGIN')
    await conn.query('SELECT 1 FROM df_project WHERE id=$1 FOR UPDATE',[f.project])
    assert.equal((await expireTransient(f.db,90)).uploads,0)
  }finally{await conn.query('ROLLBACK');conn.release()}
  assert.equal((await expireTransient(f.db,90)).uploads,2)
  assert.deepEqual(await files(),new Set([recent,history,evidence]))
  assert.equal((await expireTransient(f.db,90)).uploads,0)
})
