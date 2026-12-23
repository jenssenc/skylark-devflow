import {writeFile} from 'node:fs/promises'
import {transaction,type Database} from './db.ts'
import {createProject,hashPassword,secret} from './identity.ts'
import {emptyData,uid,type Actor} from './core.ts'

// This roster is only for the private --team launcher. It supplies no sample work.
const roster=[
  ['admin','平台管理员','admin'],['manager','项目管理员','admin'],['product','产品负责人','pm'],
  ['developer','研发','dev'],['tester','测试','qa'],['release','发布负责人','release'],['member','项目成员','member'],
] as const

export async function initializeLocalTeam(db:Database,port:number){
  await transaction(db,async conn=>{
    await conn.query('SELECT pg_advisory_xact_lock(714091121)')
    const {rows:[target]}=await conn.query('SELECT current_database() AS db, current_user AS owner, inet_server_addr() AS host')
    if(target.db!=='devflow_team'||target.owner!=='devflow_team'||target.host!==null)throw Error('团队工作区仅允许项目私有库')
    if((await conn.query('SELECT 1 FROM df_principal LIMIT 1')).rowCount)return
    const rows=roster.map(([username,name,role])=>({username,actor:{name,id:uid(),kind:'human',role} as Actor,key:secret()}))
    const root=rows[0].actor
    for(const {actor,username,key} of rows){
      await conn.query("INSERT INTO df_principal(id,name,kind,username,password_hash,platform_admin) VALUES($1,$2,'human',$3,$4,$5)",
        [actor.id,actor.name,username,await hashPassword(key),actor.id===root.id])
    }
    await conn.query('UPDATE df_skill_registry SET publisher_id=$1 WHERE publisher_id IS NULL',[root.id])
    const data=emptyData()
    data.members=rows.slice(1).map(row=>row.actor)
    const project=await createProject(conn,root,'DevFlow 研发','DF',data)
    for(const {actor,username} of rows.slice(1)){
      await conn.query('INSERT INTO df_member(project_id,principal_id,name,role) VALUES($1,$2,$3,$4)',[project.id,actor.id,actor.name,actor.role])
      await conn.query("INSERT INTO df_admin_event(actor_id,action,subject,detail,project_id) VALUES($1,'调整项目授权',$2,$3,$4)",
        [root.id,username,'首次初始化 · '+actor.name,project.id])
    }
    const content=['# DevFlow 研发工作区 · 本机初始账号','',port?'[进入团队工作区](http://127.0.0.1:'+port+'/)':'本机临时端口','',
      '仅在本机使用。通过个人中心修改密码后，原密码失效。请妥善保管此文件，勿提交到仓库或发送给他人。','',
      '| 职责 | 用户名 | 初始密码 |','|---|---|---|',...rows.map(({username,actor,key})=>'| '+actor.name+' | '+username+' | '+key+' |'),'']
    // Fail closed on a stale file. Never replace a previous installation's credentials.
    await writeFile(new URL('../.devflow/团队账号.md',import.meta.url),content.join('\n'),{mode:0o600,flag:'wx'})
  })
}
