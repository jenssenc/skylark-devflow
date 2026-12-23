import {spawnSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('..',import.meta.url))
export function dbConfig() {
  const url=process.env.DEVFLOW_DATABASE_URL
  if(url) {
    const target=new URL(url)
    if(!['postgresql:','postgres:'].includes(target.protocol) || !/^\/devflow([_-][a-z0-9_-]+)?$/.test(target.pathname) || target.search) throw Error('请使用独立的 devflow 数据库，连接参数通过环境配置')
    return {connectionString:url}
  }
  const host=resolve(root,'.devflow')
  return {host,port:55497,database:'devflow',user:'devflow'}
}
function command(name,args,required=true) {
  const cmd=process.env.DEVFLOW_PG_BIN?resolve(process.env.DEVFLOW_PG_BIN,name):name
  const run=spawnSync(cmd,args,{encoding:'utf8',env:{...process.env,LC_ALL:'C',PGSERVICE:undefined,PGOPTIONS:undefined}})
  if(required && run.status!==0)throw Error(run.error?.message || run.stderr || run.stdout || name+' 执行失败')
  return run
}
export function localDatabase(mode='start') {
  const config=dbConfig()
  if(config.connectionString) return
  const {host,port,user,database}=config
  mkdirSync(host,{recursive:true,mode:0o700})
  if(realpathSync(host)!==host) throw Error('项目私有目录不支持符号链接')
  chmodSync(host,0o700)
  const cluster=resolve(host,'db17')
  if(!existsSync(resolve(cluster,'PG_VERSION'))) {
    if(mode==='stop') return
    if(!/\b17\./.test(command('initdb',['--version']).stdout)) throw Error('需要 PostgreSQL 17，请核对 DEVFLOW_PG_BIN')
    command('initdb',['-D',cluster,'--no-locale','-E','UTF8','--auth-local=trust','--auth-host=scram-sha-256','-U',user])
  }
  const up=command('pg_ctl',['-D',cluster,'status'],false).status===0
  if(mode==='stop') {
    if(up)command('pg_ctl',['-D',cluster,'stop','-m','fast','-w'])
    return
  }
  // Private, owner-only Unix socket. No listener, no use of the system cluster.
  if(!up) {
    if(!/^[\p{L}0-9/_. -]+$/u.test(host))throw Error('本地数据目录路径不支持特殊字符')
    command('pg_ctl',['-D',cluster,'-l',resolve(host,'postgres.log'),'-o',"-p "+port+" -k '"+host+"' -c listen_addresses='' -c unix_socket_permissions=0700",'start','-w'])
  }
  const args=['-h',host,'-p',String(port),'-U',user]
  const have=command('psql',[...args,'-X','-d','postgres','-Atc',"select 1 from pg_database where datname='devflow'"])
  if(!have.stdout.trim())command('createdb',[...args,database])
}
// Separate, non-superuser owner. No demo rows or credentials are copied.
export function teamDatabase(){
  const {host,port,user,connectionString}=dbConfig()
  if(connectionString)throw Error('团队工作区仅使用项目私有数据库')
  const args=['-h',host,'-p',String(port),'-U',user]
  const query=sql=>command('psql',[...args,'-XAt','-d','postgres','-c',sql]).stdout.trim()
  const owner='devflow_team'
  const existing=query("SELECT (rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole))::int FROM pg_roles WHERE rolname='devflow_team'")
  if(!existing)command('createuser',[...args,'--no-superuser','--no-createdb','--no-createrole',owner])
  else if(existing!=='1')throw Error('请核对团队数据库角色')
  if(!query("SELECT 1 FROM pg_database WHERE datname='devflow_team'"))command('createdb',[...args,'-O',owner,owner])
  return {host,port,user:owner,database:owner}
}
if(process.argv[1]===fileURLToPath(import.meta.url)) localDatabase(process.argv[2])
