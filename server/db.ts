import pg from 'pg'
import {hoursAvailable} from './optional-hours.ts'
import {readFile,readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
export type Database = Pool
export type Connection = PoolClient
type SnapshotText={stamp:string,text:string,bytes:number}
const projectCaches=new WeakMap<Database,{entries:Map<string,SnapshotText>,bytes:number}>()
const MiB=1024*1024
export const projectStamp="coalesce(p.state_token::text,concat(p.tableoid,'/',p.xmin,'/',p.ctid,'/',p.revision))"

export function projectRead(pool:Database,id:string){
  let cache=projectCaches.get(pool)
  if(!cache){cache={entries:new Map(),bytes:0};projectCaches.set(pool,cache)}
  const {entries}=cache
  // Pin this request's original text while PostgreSQL checks the row stamp.
  // A concurrent refresh or eviction must not change what this request decodes.
  const previous=entries.get(id)
  return {
    stamp:previous?.stamp??null,
    decode(row:{id:string,stamp:string,state:string|null}){
      const text=row.state ?? (row.stamp===previous?.stamp ? previous.text : null)
      if(row.id!==id||typeof text!=='string')throw Error('项目快照不可用')
      const data=JSON.parse(text)
      if(entries.get(id)!==previous)return data
      const entry=row.state===null?previous!:{stamp:row.stamp,text,bytes:Buffer.byteLength(text)}
      if(previous){entries.delete(id);cache.bytes-=previous.bytes}
      if(entry.bytes<=8*MiB){
        entries.set(id,entry);cache.bytes+=entry.bytes
        while(entries.size>16||cache.bytes>32*MiB){
          const [old,removed]=entries.entries().next().value!
          entries.delete(old);cache.bytes-=removed.bytes
        }
      }
      return data
    }
  }
}
export const database=(config:pg.PoolConfig)=>new pg.Pool({...config,application_name:'devflow',max:12,connectionTimeoutMillis:5000,statement_timeout:15000})

// For plain READ COMMITTED queries only. Locks, stronger isolation and
// writes stay inside transaction(). Both paths always return the connection.
export async function readConnection<T>(db:Database,fn:(db:Connection)=>Promise<T>):Promise<T>{
  const conn=await db.connect()
  try{return await fn(conn)}finally{conn.release()}
}
export async function transaction<T>(db:Database,fn:(db:Connection)=>Promise<T>):Promise<T>{
  return readConnection(db,async conn=>{
  try {
    await conn.query('BEGIN')
    const result=await fn(conn)
    await conn.query('COMMIT')
    return result
  } catch(err) {
    await conn.query('ROLLBACK').catch(()=>undefined)
    throw err
  }
  })
}
export async function migrate(db:Database) {
  const directory=new URL('./migrations/',import.meta.url)
  await transaction(db,async conn=>{
    const {rows:[target]}=await conn.query("SELECT current_database() AS db, current_setting('server_version_num')::int AS ver")
    if(!/^devflow([_-][a-z0-9_-]+)?$/.test(target.db) || target.ver<170000) throw Error('需要独立 DevFlow 数据库和 PostgreSQL 17+')
    await conn.query('SELECT pg_advisory_xact_lock(714091120)')
    await conn.query('CREATE TABLE IF NOT EXISTS df_migration (name text PRIMARY KEY,checksum text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())')
    for(const file of (await readdir(directory)).filter(f=>f.endsWith('.sql')).sort()){
      if(!hoursAvailable()&&(file==='007_workhours.sql'||/^\d+_wh_/.test(file)))continue
      const sql=await readFile(new URL(file,directory),'utf8')
      const sum=createHash('sha256').update(sql).digest('hex')
      const {rows}=await conn.query('SELECT checksum FROM df_migration WHERE name=$1',[file])
      if(rows.length){if(rows[0].checksum!==sum) throw Error('迁移已执行，请追加新版本 '+file); continue}
      await conn.query(sql)
      await conn.query('INSERT INTO df_migration (name,checksum) VALUES ($1,$2)',[file,sum])
    }
  })
}
