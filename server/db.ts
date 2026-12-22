import pg from 'pg'
import {readFile,readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
export type Database = Pool
export type Connection = PoolClient
export const database=(config:pg.PoolConfig)=>new pg.Pool({...config,application_name:'devflow',max:12,connectionTimeoutMillis:5000,statement_timeout:15000})

export async function transaction<T>(db:Database,fn:(db:Connection)=>Promise<T>):Promise<T>{
  const conn=await db.connect()
  try {
    await conn.query('BEGIN')
    const result=await fn(conn)
    await conn.query('COMMIT')
    return result
  } catch(err) {
    await conn.query('ROLLBACK').catch(()=>undefined)
    throw err
  } finally {conn.release()}
}
export async function migrate(db:Database) {
  const directory=new URL('./migrations/',import.meta.url)
  await transaction(db,async conn=>{
    const {rows:[target]}=await conn.query("SELECT current_database() AS db, current_setting('server_version_num')::int AS ver")
    if(!/^devflow([_-][a-z0-9_-]+)?$/.test(target.db) || target.ver<170000) throw Error('需要独立 DevFlow 数据库和 PostgreSQL 17+')
    await conn.query('SELECT pg_advisory_xact_lock(714091120)')
    await conn.query('CREATE TABLE IF NOT EXISTS df_migration (name text PRIMARY KEY,checksum text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())')
    for(const file of (await readdir(directory)).filter(f=>f.endsWith('.sql')).sort()){
      const sql=await readFile(new URL(file,directory),'utf8')
      const sum=createHash('sha256').update(sql).digest('hex')
      const {rows}=await conn.query('SELECT checksum FROM df_migration WHERE name=$1',[file])
      if(rows.length){if(rows[0].checksum!==sum) throw Error('迁移已执行，请追加新版本 '+file); continue}
      await conn.query(sql)
      await conn.query('INSERT INTO df_migration (name,checksum) VALUES ($1,$2)',[file,sum])
    }
  })
}
