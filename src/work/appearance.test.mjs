import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../../tests/fixture.mjs'
import {DEFAULT_SOUND_PREFERENCES,parseSoundPreferences,createSoundPreferencesStore} from './appearance/soundPreferences.ts'
import {SOUND_PACKS,INTERACTION_SOUNDS,NOTIFICATION_SOUNDS} from './appearance/soundPacks.ts'

const profile=async(f,headers=f.pm)=>(await f.call('/session',undefined,headers)).json

test('个人主题色 · 同账号复读、身份隔离、并发、重置、校验与撤权',async t=>{
  const f=await fixture(t)
  const user=await f.newUser('accent','配色成员','dev')
  const {user:{id:accountId},appearance}=await profile(f)
  assert.deepEqual(appearance,{themeColor:null,revision:0})
  const payload={accountId,expectedRevision:0,themeColor:'#C9a'}
  await f.call('/appearance',payload,{},401)
  await f.call('/appearance',payload,user,403)
  for(const themeColor of ['red','#abcdef88','url(x)',5,undefined])await f.call('/appearance',{...payload,themeColor},f.pm,400)
  const other=await f.login('demo','')
  assert.deepEqual((await f.call('/appearance',payload,f.pm)).json,{themeColor:'#CC99AA',revision:1})
  await f.call('/appearance',{...payload,themeColor:'#456'},other,409)
  assert.equal((await profile(f,other)).appearance.themeColor,'#CC99AA')
  assert.deepEqual((await profile(f,user)).appearance,appearance)
  assert.equal((await f.view(user)).user.themeColor,undefined)
  await f.call('/appearance',{...payload,themeColor:null,expectedRevision:1},other)
  assert.deepEqual((await profile(f)).appearance,{themeColor:null,revision:2})
  const {headers}=await f.grant('外观测试',['develop'])
  await f.call('/appearance',payload,headers,403)
  await f.call('/logout',{},other)
  await f.call('/appearance',payload,other,401)
})
test('项目圆角 · 只允许本项目管理员写入，共享读取、冲突、回执重放，隔离其他项目',async t=>{
  const f=await fixture(t)
  const pm=await f.newUser('radius','项目产品经理','pm')
  const {headers}=await f.grant('圆角测试',['plan'])
  const radii={button:4,input:20,container:13},payload={...radii,expectedRevision:0}
  const command='project.radii'
  for(const account of [pm,headers])await f.command(command,payload,account,403)
  for(const input of [3,21,7.1,null,'12',undefined])await f.command(command,{...payload,input},f.pm,400)
  assert.equal((await f.view()).data.radii,undefined)
  const id=crypto.randomUUID(),result=await f.command(command,payload,f.pm,200,id)
  assert.deepEqual(result,await f.command(command,payload,f.pm,200,id))
  await f.command(command,{...payload,input:8},f.pm,409)
  assert.deepEqual((await f.view(pm)).data.radii,{...radii,revision:1})
  const another=(await f.call('/projects/'+f.projects[0].id,undefined,f.pm)).json
  assert.equal(another.data.radii,undefined)
  assert.equal((await f.view()).revision,result.revision)
})
test('ZELO 音效一 · 九段音色、损坏配置、存储拒绝和静音偏好',()=>{
  assert.equal(INTERACTION_SOUNDS.length,5);assert.equal(NOTIFICATION_SOUNDS.length,4)
  for(const pack of SOUND_PACKS)assert.deepEqual(Object.keys(pack.sounds),[...INTERACTION_SOUNDS,...NOTIFICATION_SOUNDS])
  assert.deepEqual(parseSoundPreferences('{',null),DEFAULT_SOUND_PREFERENCES)
  assert.equal(parseSoundPreferences(null,null).mentionEnabled,true)
  assert.equal(parseSoundPreferences(null,'off').mentionEnabled,false)
  assert.equal(parseSoundPreferences(JSON.stringify({version:1,notificationEnabled:false}),null).mentionEnabled,false)
  assert.equal(parseSoundPreferences(JSON.stringify({version:1,notificationEnabled:false,mentionEnabled:true}),null).mentionEnabled,true)
  assert.deepEqual(parseSoundPreferences(JSON.stringify({version:1,volume:-1,pack:'unknown',notificationEnabled:'on'}),null),{...DEFAULT_SOUND_PREFERENCES,volume:0})
  const store=createSoundPreferencesStore(()=>{throw new Error('无存储')})
  store.update({interactionEnabled:false,volume:0})
  assert.deepEqual(store.getSnapshot(),{...DEFAULT_SOUND_PREFERENCES,interactionEnabled:false,volume:0})
})
