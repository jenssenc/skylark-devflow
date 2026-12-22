import {fileURLToPath} from 'node:url'
import {access} from 'node:fs/promises'
import {database,migrate} from './db.ts'
import {createApi} from './api.ts'
import {initialize} from './seed.ts'
import {dbConfig,localDatabase} from '../scripts/database.mjs'
const production=process.env.NODE_ENV==='production'
const localDemo=!production&&!process.env.DEVFLOW_DATABASE_URL&&process.env.DEVFLOW_DEMO==='1'
if(production&&!process.env.DEVFLOW_DATABASE_URL)throw Error('正式模式需要独立 DEVFLOW_DATABASE_URL')
const origins=process.env.DEVFLOW_ORIGIN?.split(',').map(s=>new URL(s.trim()).origin)??[]
if(production&&(!origins.length||origins.some(origin=>!origin.startsWith('https://'))))throw Error('正式模式需要 HTTPS 的 DEVFLOW_ORIGIN')
const client=process.argv.includes('--web')?fileURLToPath(new URL('../dist/client/',import.meta.url)):undefined
if(client)await access(client+'index.html')
localDatabase()
const db=database(dbConfig())
db.on('error',err=>console.error('PostgreSQL connection interrupted',err.name))
await migrate(db)
await initialize(db,localDemo)
const api=createApi(db,{localDemo,secure:production,allowedOrigins:origins,client})
const endpoint=await api.listen({host:'127.0.0.1',port:Number(process.env.DEVFLOW_API_PORT??5197)})
console.log((client?'DevFlow Web + API ':'DevFlow API ')+endpoint+(localDemo?' · 本机样例工作区':''))
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,async()=>{await api.close();await db.end()})
